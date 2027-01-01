// SPDX-License-Identifier: AGPL-3.0-only

package network

import (
	"io"
	"log/slog"
	"net/netip"
	"slices"
	"testing"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// A server's own ports (ADR-210): orders calling PostgreSQL on 127.0.0.1:5432 is an edge to
// the postgresql unit, also through the server's own address; any other loopback port is no
// edge, as before.
func TestResolveLocalPorts(t *testing.T) {
	r := NewResolver(nil, nil)
	r.SetLocal(map[uint16]Dest{
		5432: {Kind: DstWorkload, WorkloadKind: "Service", Workload: "postgresql@16-main.service"},
		8092: {Kind: DstWorkload, WorkloadKind: "ProcessGroup", Workload: "api"},
	}, []netip.Addr{netip.MustParseAddr("192.168.5.15")})
	cases := []struct {
		addr     string
		port     uint16
		workload string
		ok       bool
	}{
		{"127.0.0.1", 5432, "postgresql@16-main.service", true},
		{"::1", 8092, "api", true},
		{"192.168.5.15", 5432, "postgresql@16-main.service", true},
		{"127.0.0.1", 6000, "", false},
	}
	for _, c := range cases {
		d, ok := r.Resolve(netip.MustParseAddr(c.addr), c.port)
		if ok != c.ok || d.Workload != c.workload || (ok && d.Port != c.port) {
			t.Errorf("%s:%d → %+v %v", c.addr, c.port, d, ok)
		}
	}
	// Another machine's address on a local port is still external.
	if d, _ := r.Resolve(netip.MustParseAddr("8.8.8.8"), 5432); d.Kind != DstExternal {
		t.Errorf("8.8.8.8:5432 → %+v", d)
	}
}

// The server's own public address on a port nothing of its own listens on (Docker's AppArmor
// profile hides SSH's holder): an external /24, marked as this server's own. Its neighbours in
// the same /24 belong to strangers, so they are never marked (ADR-369).
func TestResolveOwnPublicAddress(t *testing.T) {
	r := NewResolver(nil, nil)
	r.SetLocal(nil, []netip.Addr{
		netip.MustParseAddr("203.0.113.7"), netip.MustParseAddr("2001:db8:1::7"),
		netip.MustParseAddr("172.17.0.1"), netip.MustParseAddr("100.64.0.9"),
		netip.MustParseAddr("127.0.0.1"), netip.MustParseAddr("fe80::1"), netip.MustParseAddr("fd00::1"),
	})
	for addr, own := range map[string]bool{"203.0.113.7": true, "::ffff:203.0.113.7": true, "203.0.113.8": false, "2001:db8:1::7": true, "2001:db8:1::8": false} {
		d, ok := r.Resolve(netip.MustParseAddr(addr), 22)
		if !ok || d.Kind != DstExternal || d.Own != own {
			t.Errorf("%s:22 → %+v %v, want own=%v", addr, d, ok, own)
		}
	}
	if got, want := r.publicNetworks(), []string{"2001:db8:1::/48", "203.0.113.0/24"}; !slices.Equal(got, want) {
		t.Errorf("publicNetworks = %v, want %v", got, want)
	}
	if got := NewResolver(nil, nil).publicNetworks(); len(got) != 0 {
		t.Errorf("without local addresses: %v", got)
	}
	var many []netip.Addr
	for i := range 20 {
		many = append(many, netip.AddrFrom4([4]byte{203, 0, byte(i), 7}))
	}
	r.SetLocal(nil, many)
	if got := r.publicNetworks(); len(got) != maxPublicNetworks {
		t.Errorf("%d networks, want at most %d", len(got), maxPublicNetworks)
	}
}

// The series: dst_own only on the own address, and the server's networks without an address.
func TestOwnAddressSeries(t *testing.T) {
	d := &fakeDrainer{flows: [][]ebpf.Flow{{
		{Cgroup: 1, Addr: netip.MustParseAddr("203.0.113.7"), Port: 22, Connects: 2, Failures: 2},
		{Cgroup: 1, Addr: netip.MustParseAddr("203.0.113.8"), Port: 22, Connects: 3},
	}}}
	c := New(d, func() (map[uint64]Owner, error) { return map[uint64]Owner{1: {ContainerID: "c"}}, nil }, slog.New(slog.NewTextHandler(io.Discard, nil)))
	c.Names = func(Owner) (Source, bool) { return Source{Container: "bash"}, true }
	c.Resolver = func() *Resolver {
		r := NewResolver(nil, nil)
		r.SetLocal(nil, []netip.Addr{netip.MustParseAddr("203.0.113.7")})
		return r
	}
	out, err := c.Collect()
	if err != nil {
		t.Fatal(err)
	}
	label := func(s metrics.Sample, name string) string {
		for _, l := range s.Labels {
			if l.Name == name {
				return l.Value
			}
		}
		return ""
	}
	got := map[string]float64{}
	nets := 0
	for _, s := range out {
		switch s.Name {
		case "watchlog_flow_connections_total":
			got[label(s, "dst")+" "+label(s, "dst_own")] = s.Value
		case "watchlog_host_public_network":
			nets++
			if label(s, "network") != "203.0.113.0/24" {
				t.Errorf("network = %q", label(s, "network"))
			}
		}
	}
	if got["203.0.113.0/24 true"] != 2 || got["203.0.113.0/24 "] != 3 || len(got) != 2 || nets != 1 {
		t.Errorf("series = %v, networks = %d", got, nets)
	}
}
