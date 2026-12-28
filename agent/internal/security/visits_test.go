// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"bytes"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/docker"
	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
)

func text(t *testing.T, s []metrics.Sample) string {
	t.Helper()
	var b bytes.Buffer
	if err := metrics.WriteText(&b, s, time.UnixMilli(0)); err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, l := range strings.Split(b.String(), "\n") {
		if l != "" && !strings.HasPrefix(l, "#") {
			out = append(out, strings.TrimPrefix(strings.TrimSuffix(l, " 0"), "watchlog_port_connections_total"))
		}
	}
	slices.Sort(out)
	return strings.Join(out, "\n")
}

func TestVisits(t *testing.T) {
	id := strings.Repeat("c", 64)
	containers := func() ([]runtime.Facts, bool) {
		return []runtime.Facts{{ID: id, Name: "web", PID: 77, Ports: []docker.Port{{IP: "0.0.0.0", PublicPort: 8443, PrivatePort: 443, Type: "tcp"}}}}, true
	}
	published := func() []Published { return PublishedBy(containers) }
	const host, box, other = 1, 2, 3
	counts := map[ebpf.Door]uint64{
		{Cgroup: 10, NetNS: host, Port: 22, Public: true}: 3, {Cgroup: 10, NetNS: host, Port: 22}: 1,
		{Cgroup: 20, NetNS: box, Port: 443, Public: true}:  5,
		{Cgroup: 20, NetNS: box, Port: 9000}:               7, // not published
		{Cgroup: 30, NetNS: other, Port: 22, Public: true}: 9, // a machine inside the machine
	}
	paths := map[uint64]string{10: "/system.slice/ssh.service", 20: "/system.slice/docker-" + id + ".scope", 30: "/system.slice/docker-" + strings.Repeat("d", 64) + ".scope/kubepods/x"}
	for name, places := range map[string]*Places{
		"by namespace": {HostNS: host, NetNS: func(pid int) uint32 {
			if pid == 77 {
				return box
			}
			return 0
		}, Published: published},
		"by cgroup": {NetNS: func(int) uint32 { return 0 }, Cgroups: func() map[uint64]string { return paths }, Published: published},
	} {
		now := time.Unix(1_700_000_000, 0)
		v := &Visits{Counts: func() (map[ebpf.Door]uint64, error) { return counts, nil }, Where: places.Where, Now: func() time.Time { return now }}
		s, err := v.Collect()
		if err != nil {
			t.Fatal(err)
		}
		want := "{port=\"22\",from=\"private\"} 1\n{port=\"22\",from=\"public\"} 3\n{port=\"8443\",from=\"private\"} 0\n{port=\"8443\",from=\"public\"} 5"
		if got := text(t, s); got != want {
			t.Errorf("%s:\n%s", name, got)
		}
		if p := v.Public(); len(p) != 2 || p[22] != now || p[8443] != now {
			t.Errorf("%s: public %v", name, p)
		}
		// Nothing new: the counters stay, and so does the time.
		then := now
		now = now.Add(time.Minute)
		s, _ = v.Collect()
		if text(t, s) != want || v.Public()[22] != then {
			t.Errorf("%s: a quiet minute changed something", name)
		}
	}
}

func TestVisitsAfterTheKernelForgot(t *testing.T) {
	n := uint64(5)
	d := ebpf.Door{Port: 22, Public: true}
	v := &Visits{Counts: func() (map[ebpf.Door]uint64, error) { return map[ebpf.Door]uint64{d: n}, nil },
		Where: func(d ebpf.Door) (Target, bool) { return Target{Port: d.Port, Host: true}, true }}
	_, _ = v.Collect()
	n = 2
	s, _ := v.Collect()
	if got := text(t, s); !strings.Contains(got, `from="public"} 7`) {
		t.Errorf("got %s", got)
	}
}

// A container's first visitor comes before the agent's next look at the containers: he is counted
// then. A door that never gets a name is given up, and costs one reading of the cgroups a round.
func TestVisitsBeforeTheNameIsKnown(t *testing.T) {
	id := strings.Repeat("e", 64)
	var list []runtime.Facts
	reads := 0
	places := &Places{NetNS: func(int) uint32 { return 0 }, HostNS: 1, Published: func() []Published { return PublishedBy(func() ([]runtime.Facts, bool) { return list, true }) },
		Cgroups: func() map[uint64]string {
			reads++
			return map[uint64]string{5: "/system.slice/docker-" + id + ".scope"}
		}}
	counts := map[ebpf.Door]uint64{{Cgroup: 5, NetNS: 2, Port: 80, Public: true}: 3, {Cgroup: 6, NetNS: 3, Port: 1, Public: true}: 1, {Cgroup: 7, NetNS: 4, Port: 1, Public: true}: 1}
	v := &Visits{Counts: func() (map[ebpf.Door]uint64, error) { return counts, nil }, Where: places.Where, Next: places.Next}
	if s, _ := v.Collect(); len(s) != 0 || reads != 1 {
		t.Errorf("%d samples, the cgroups were read %d times", len(s), reads)
	}
	list = []runtime.Facts{{ID: id, Ports: []docker.Port{{IP: "0.0.0.0", PublicPort: 8080, PrivatePort: 80, Type: "tcp"}}}}
	s, _ := v.Collect()
	if got := text(t, s); !strings.Contains(got, `{port="8080",from="public"} 3`) || v.Public()[8080].IsZero() {
		t.Errorf("the first visitors are lost: %s", got)
	}
	for range 2 * patience {
		_, _ = v.Collect()
	}
	before := reads
	_, _ = v.Collect()
	if reads != before {
		t.Error("a door nobody can name is still asked about")
	}
}

func TestVisitsOfANode(t *testing.T) {
	a, b := strings.Repeat("a", 64), strings.Repeat("b", 64)
	const host, pod = 1, 2
	pods := &podmap.Map{Pods: []podmap.Pod{
		{Namespace: "ingress", WorkloadKind: "DaemonSet", Workload: "nginx", Containers: map[string]string{a: "nginx"}},
		{Namespace: "shop", WorkloadKind: "Deployment", Workload: "web", Containers: map[string]string{b: "web"}},
	}}
	paths := map[uint64]string{1: "/system.slice/kubelet.service", 2: "/kubepods.slice/cri-containerd-" + a + ".scope", 3: "/kubepods.slice/cri-containerd-" + b + ".scope"}
	v := &Visits{Where: (&Places{Cgroups: func() map[uint64]string { return paths }, Pods: func() *podmap.Map { return pods }, NetNS: func(int) uint32 { return 0 }}).Where}
	counts := map[ebpf.Door]uint64{{Cgroup: 1, NetNS: host, Port: 10250}: 1}
	v.Counts = func() (map[ebpf.Door]uint64, error) { return counts, nil }
	_, _ = v.Collect() // the kubelet's own door tells which network the node's is
	counts = map[ebpf.Door]uint64{{Cgroup: 1, NetNS: host, Port: 10250}: 1, {Cgroup: 2, NetNS: host, Port: 443, Public: true}: 4,
		{Cgroup: 2, NetNS: host, Port: 443}: 9, {Cgroup: 3, NetNS: pod, Port: 8080}: 6, {Cgroup: 3, NetNS: pod, Port: 9090, Public: true}: 2}
	s, _ := v.Collect()
	want := `{namespace="ingress",workload_kind="DaemonSet",workload="nginx",port="443",from="public"} 4
{namespace="shop",workload_kind="Deployment",workload="web",port="9090",from="public"} 2
{port="10250",from="private"} 1
{port="10250",from="public"} 0`
	if got := text(t, s); got != want {
		t.Errorf("of a workload only what the internet reaches is counted:\n%s", got)
	}
	// The ingress is on the node's own network: its port is the node's too. The pod's isn't.
	if p := v.Public(); len(p) != 1 || p[443].IsZero() {
		t.Errorf("public %v", p)
	}
}

func TestVisitsWithoutEBPF(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	v := &Visits{Seen: func() []uint16 { return []uint16{22} }, Now: func() time.Time { return now }}
	if s, _ := v.Collect(); len(s) != 0 {
		t.Error("a look every 15 seconds can't count")
	}
	if v.Public()[22] != now {
		t.Error("the visitor wasn't noticed")
	}
}
