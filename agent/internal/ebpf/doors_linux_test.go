// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package ebpf

import (
	"net"
	"net/netip"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"testing"
	"time"
)

// The program counts what a listening port took in: by port and network namespace, and whether it
// came from an address of the internet. A client's own side isn't counted. The public half needs
// a machine with such an address; its own is enough (WATCHLOG_EBPF_TEST=1, as root).
func TestDoors(t *testing.T) {
	if os.Getenv("WATCHLOG_EBPF_TEST") != "1" {
		t.Skip("set WATCHLOG_EBPF_TEST=1")
	}
	var ns syscall.Stat_t
	if err := syscall.Stat("/proc/self/ns/net", &ns); err != nil {
		t.Fatal(err)
	}
	d, err := StartDoors()
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	public4 := ownPublic(t, true)
	if public4 == "" && exec.Command("ip", "addr", "add", testAddr+"/32", "dev", "lo").Run() == nil {
		public4 = testAddr
		defer func() { _ = exec.Command("ip", "addr", "del", testAddr+"/32", "dev", "lo").Run() }()
	}
	for _, addr := range []string{"127.0.0.1", "::1", public4, ownPublic(t, false)} {
		if addr == "" {
			continue
		}
		port, public, clients := visit(t, addr, 3)
		if port == 0 {
			continue
		}
		t.Logf("%s: public %v", addr, public)
		counts := waitFor(t, d, port)
		for door, n := range counts {
			if clients[door.Port] && door.NetNS == uint32(ns.Ino) { //nolint:gosec // an inode of 32 bits
				t.Errorf("%s: a client's own side was counted: %+v", addr, door)
			}
			if door.Port != port {
				continue
			}
			if n != 3 || door.Public != public || door.NetNS != uint32(ns.Ino) || door.Cgroup == 0 { //nolint:gosec // as above
				t.Errorf("%s: %+v took %d", addr, door, n)
			}
		}
	}
}

// testAddr is a documentation's address, for a machine that has none of the internet's.
const testAddr = "203.0.113.77"

// A program that calls its own machine by the public address is nobody from the internet.
func TestDoorsOfOwnAddresses(t *testing.T) {
	if os.Getenv("WATCHLOG_EBPF_TEST") != "1" {
		t.Skip("set WATCHLOG_EBPF_TEST=1")
	}
	d, err := StartDoors()
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	addrs := []string{ownPublic(t, true), ownPublic(t, false)}
	if addrs[0] == "" {
		if err := exec.Command("ip", "addr", "add", testAddr+"/32", "dev", "lo").Run(); err != nil {
			t.Skip("no address of the internet here, and none can be added: ", err)
		}
		defer func() { _ = exec.Command("ip", "addr", "del", testAddr+"/32", "dev", "lo").Run() }()
		addrs[0] = testAddr
	}
	other := netip.MustParseAddr("198.51.100.77")
	for _, addr := range addrs {
		if addr == "" {
			continue
		}
		own := netip.MustParseAddr(addr)
		for _, step := range []struct {
			own    []netip.Addr
			public bool
		}{{nil, true}, {[]netip.Addr{other, own, {}}, false}, {[]netip.Addr{own}, false}, {[]netip.Addr{other}, true}} {
			if err := d.SetOwn(step.own); err != nil {
				t.Fatal(err)
			}
			port, public, _ := visit(t, addr, 1)
			if port == 0 || !public {
				continue // such an address can't be listened on here, or Docker's rules rewrite it
			}
			for door, n := range waitFor(t, d, port) {
				if door.Port == port && (door.Public != step.public || n != 1) {
					t.Errorf("%s with own %v: %+v took %d, want public %v", addr, step.own, door, n, step.public)
				}
			}
		}
	}
}

// visit listens on an address and connects to it from there n times: the port, whether the server
// saw an address of the internet (Docker's rules may have rewritten it) and the clients' ports.
// 0 where the machine doesn't have that kind of address.
func visit(t *testing.T, addr string, n int) (port uint16, public bool, clients map[uint16]bool) {
	t.Helper()
	l, err := net.Listen("tcp", net.JoinHostPort(addr, "0"))
	if err != nil {
		t.Logf("%s: %v", addr, err)
		return 0, false, nil
	}
	defer func() { _ = l.Close() }()
	clients = map[uint16]bool{}
	for range n {
		c, err := net.DialTimeout("tcp", l.Addr().String(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		clients[portOf(t, c.LocalAddr())] = true
		s, err := l.Accept()
		if err != nil {
			t.Fatal(err)
		}
		public = isPublic(netip.MustParseAddrPort(s.RemoteAddr().String()).Addr())
		_, _ = c.Close(), s.Close()
	}
	return portOf(t, l.Addr()), public, clients
}

func isPublic(ip netip.Addr) bool { return ip.IsGlobalUnicast() && !ip.IsPrivate() }

func waitFor(t *testing.T, d *Doors, port uint16) map[Door]uint64 {
	t.Helper()
	for end := time.Now().Add(2 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		counts, err := d.Counts()
		if err != nil {
			t.Fatal(err)
		}
		for door := range counts {
			if door.Port == port {
				return counts
			}
		}
		if time.Now().After(end) {
			t.Fatalf("port %d was never counted: %+v", port, counts)
		}
	}
}

func portOf(t *testing.T, a net.Addr) uint16 {
	t.Helper()
	_, s, err := net.SplitHostPort(a.String())
	if err != nil {
		t.Fatal(err)
	}
	p, err := strconv.ParseUint(s, 10, 16)
	if err != nil {
		t.Fatal(err)
	}
	return uint16(p)
}

// ownPublic is an address of this machine that isn't a private network's; "" without one.
func ownPublic(t *testing.T, v4 bool) string {
	t.Helper()
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range addrs {
		p, err := netip.ParsePrefix(a.String())
		if err != nil {
			continue
		}
		if ip := p.Addr(); ip.Is4() == v4 && isPublic(ip) {
			return ip.String()
		}
	}
	return ""
}
