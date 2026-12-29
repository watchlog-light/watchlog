// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/procs"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/docker"
	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
	"github.com/watchlog-light/watchlog/agent/internal/security/known"
	"github.com/watchlog-light/watchlog/agent/internal/security/programs"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// machine is a small server: a public address, SSH with passwords, Redis for everyone,
// PostgreSQL for itself, a published container and one on the machine's own network.
func machine() (*Looker, *[]string) {
	proc := files(map[string]string{
		"1/net/fib_trie":       "Local:\n  +-- 0.0.0.0/0 3 0 5\n     |-- 127.0.0.1\n        /32 host LOCAL\n     |-- 203.0.113.20\n        /32 host LOCAL\n     |-- 203.0.113.255\n        /32 link BROADCAST\n",
		"1/net/if_inet6":       "fe80000000000000505555fffea18181 02 40 20 80     eth0\n00000000000000000000000000000001 01 80 10 80       lo\n",
		"sys/kernel/osrelease": "6.8.0-31-generic\n",
		"4001/status":          "Name:\tredis\nUid:\t999\t999\t999\t999\n",
		"4002/status":          "Name:\tnode\nUid:\t0\t0\t0\t0\n",
	})
	root := files(map[string]string{
		"etc/ssh/sshd_config": "PermitRootLogin yes\n",
		"etc/os-release":      "ID=ubuntu\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.5 LTS\"\n",
		"etc/ufw/ufw.conf":    "# off\nENABLED=no\n",
		"run/reboot-required": "*** System restart required ***\n",
	})
	id := strings.Repeat("ab", 32)
	asked := &[]string{}
	var mu sync.Mutex // several programs are asked at once
	return &Looker{Node: "web-1", Root: root, Proc: proc,
		Doors: func() ([]procs.Door, bool) {
			return []procs.Door{
				{Port: 22, Addrs: []string{"0.0.0.0", "::"}, By: procs.Workload{Kind: "Service", Name: "ssh.service"}, Exe: "sshd", Inode: 1},
				{Port: 5432, Addrs: []string{"127.0.0.1"}, By: procs.Workload{Kind: "Service", Name: "postgresql@16-main.service"}, Exe: "postgres", Inode: 2},
				{Port: 6379, Addrs: []string{"0.0.0.0"}, By: procs.Workload{Kind: "Service", Name: "redis-server.service"}, Exe: "redis-server", Inode: 3},
				{Port: 6390, Addrs: []string{"0.0.0.0"}, By: procs.Workload{Kind: "Service", Name: "docker.service"}, Exe: "docker-proxy", Inode: 4},
				{Port: 9100, Addrs: []string{"10.0.0.5"}, By: procs.Workload{Kind: "ProcessGroup", Name: "exporter"}, Exe: "exporter", Inode: 5},
				{Port: 8080, Addrs: []string{"::"}, Container: id, Exe: "node", Inode: 6},
			}, true
		},
		Containers: func() ([]runtime.Facts, bool) {
			return []runtime.Facts{
				{ID: "c1", Name: "cache", Image: "redis:7-alpine", PID: 4001, Ports: []docker.Port{{IP: "0.0.0.0", PublicPort: 6390, PrivatePort: 6379, Type: "tcp"}, {IP: "::", PublicPort: 6390, PrivatePort: 6379, Type: "tcp"}}},
				{ID: id, Name: "panel", Project: "tools", Image: "ghcr.io/acme/panel:3", PID: 4002, HostNetwork: true, Privileged: true,
					Mounts: []docker.Mount{{Source: "/var/run/docker.sock"}, {Source: "/etc/cron.d", RW: true}, {Source: "/etc", RW: false}, {Source: "/home/ana/secret-project", RW: true}}},
			}, true
		},
		Visits: func() map[uint16]time.Time {
			return map[uint16]time.Time{22: time.Unix(1_700_003_599, 0), 6379: time.Unix(1_600_000_000, 0)}
		},
		Counted: true,
		Units: func() (map[string]bool, bool) {
			return map[string]bool{"ufw.service": true, "nftables.service": false}, true
		},
		Ask: func(_ context.Context, kind, addr string) (string, error) {
			mu.Lock()
			*asked = append(*asked, kind+" "+addr)
			mu.Unlock()
			if strings.HasSuffix(addr, ":6379") {
				return LoginNone, nil
			}
			return LoginAsks, nil
		},
		Now: func() time.Time { return time.Unix(1_700_010_000, 0) },
	}, asked
}

func TestLook(t *testing.T) {
	l, asked := machine()
	// The agent's own questions come from the machine's public address: whoever counts visitors has
	// to know it before.
	var own []netip.Addr
	l.Own = func(addrs []netip.Addr) {
		if own = addrs; len(*asked) > 0 {
			t.Error("asked before the machine's own addresses were told")
		}
	}
	r := l.Look(context.Background())
	if !slices.Contains(own, netip.MustParseAddr("203.0.113.20")) {
		t.Errorf("the machine's own addresses: %v", own)
	}
	want := []Port{
		{Port: 22, Bound: BoundAll, V6: true, Kind: known.KindSSH, By: &Owner{Kind: "service", Name: "ssh.service"}, PublicAt: 1_700_002_800},
		{Port: 5432, Bound: BoundLocal, Kind: known.KindPostgres, By: &Owner{Kind: "service", Name: "postgresql@16-main.service"}},
		{Port: 6379, Bound: BoundAll, Kind: known.KindRedis, By: &Owner{Kind: "service", Name: "redis-server.service"}, Login: LoginNone},
		{Port: 6390, Bound: BoundAll, V6: true, Kind: known.KindRedis, By: &Owner{Kind: "container", Name: "cache"}, Inside: 6379, Login: LoginAsks},
		{Port: 8080, Bound: BoundAll, V6: true, By: &Owner{Kind: "container", Name: "panel"}},
		{Port: 9100, Bound: BoundPrivate, By: &Owner{Kind: "process", Name: "exporter"}},
	}
	got, _ := json.Marshal(r.Ports)
	exp, _ := json.Marshal(want)
	if string(got) != string(exp) {
		t.Errorf("ports:\n got %s\nwant %s", got, exp)
	}
	if r.Public != "card" || *r.SSH != (SSH{22, Yes, Yes, false}) || *r.Firewall != (Firewall{Tool: "ufw"}) {
		t.Errorf("public %q, ssh %+v, firewall %+v", r.Public, r.SSH, r.Firewall)
	}
	if o := r.OS; o.ID != "ubuntu" || o.Version != "24.04" || o.Kernel != "6.8.0-31-generic" || o.Restart != "asked" {
		t.Errorf("os %+v", r.OS)
	}
	wantBoxes := []Container{
		{Name: "cache", Image: "redis"},
		{Name: "panel", Project: "tools", Image: "ghcr.io/acme/panel", Privileged: true, HostNetwork: true, Root: true, Socket: "docker", Writes: []string{"/etc/cron"}},
	}
	got, _ = json.Marshal(r.Containers)
	exp, _ = json.Marshal(wantBoxes)
	if string(got) != string(exp) {
		t.Errorf("containers:\n got %s\nwant %s", got, exp)
	}
	// Each program is asked on the machine's own address, never on its loopback.
	slices.Sort(*asked)
	if s := strings.Join(*asked, ","); s != "redis 203.0.113.20:6379,redis 203.0.113.20:6390" {
		t.Errorf("asked %s", s)
	}
	// The open one is asked again at the next look, the one that wants a login isn't.
	*asked = nil
	l.Look(context.Background())
	if s := strings.Join(*asked, ","); s != "redis 203.0.113.20:6379" {
		t.Errorf("asked again: %s", s)
	}
}

// A forwarder or a proxy on a port that usually is one of the asked programs': the program behind
// it is believed only when it lets the agent in.
func TestLookBehindAForwarder(t *testing.T) {
	l, asked := machine()
	door := func(port uint16, exe string, ino uint64) procs.Door {
		return procs.Door{Port: port, Addrs: []string{"0.0.0.0"}, By: procs.Workload{Kind: "ProcessGroup", Name: exe}, Exe: exe, Inode: ino}
	}
	l.Doors = func() ([]procs.Door, bool) {
		return []procs.Door{door(2375, "socat", 1), door(9200, "nginx", 2), door(5432, "app", 3), door(27017, "app", 4), door(8080, "app", 5)}, true
	}
	l.Containers = nil
	var mu sync.Mutex
	l.Ask = func(_ context.Context, kind, addr string) (string, error) {
		mu.Lock()
		*asked = append(*asked, kind)
		mu.Unlock()
		switch kind {
		case known.KindDocker:
			return LoginNone, nil
		case known.KindElasticsearch:
			return LoginAsks, nil // a website with a login
		case known.KindMongoDB:
			return "", errors.New("not MongoDB's answer")
		}
		return "", nil
	}
	r := l.Look(context.Background())
	var got []string
	for _, p := range r.Ports {
		got = append(got, fmt.Sprintf("%d %s/%s", p.Port, p.Kind, p.Login))
	}
	if s := strings.Join(got, ", "); s != "2375 docker/none, 5432 /, 8080 /, 9200 web/, 27017 /" {
		t.Errorf("ports %s", s)
	}
	slices.Sort(*asked)
	if s := strings.Join(*asked, ","); s != "docker,elasticsearch,mongodb,postgres" {
		t.Errorf("asked %s", s)
	}
	// Only the open door is asked again at the next look.
	*asked = nil
	if r = l.Look(context.Background()); strings.Join(*asked, ",") != "docker" || r.Ports[3].Kind != known.KindWeb {
		t.Errorf("asked again: %v, %+v", *asked, r.Ports[3])
	}
}

// On a cluster's node the program behind a port can't be seen: the port's number is a guess, said
// as one, until the program answers.
func TestAPortKnownOnlyByItsNumber(t *testing.T) {
	l := &Looker{Root: files(nil), Proc: files(nil), HostAddr: "10.0.0.9", Now: func() time.Time { return time.Unix(1_700_000_000, 0) },
		Doors: func() ([]procs.Door, bool) {
			var out []procs.Door
			for _, port := range []uint16{3306, 5432, 6379, 15672, 27017} {
				out = append(out, procs.Door{Port: port, Addrs: []string{"0.0.0.0"}, Inode: uint64(port)})
			}
			return out, true
		},
		Ask: func(_ context.Context, kind, _ string) (string, error) {
			switch kind {
			case known.KindPostgres:
				return LoginOther, nil
			case known.KindRedis:
				return LoginAsks, nil
			}
			return "", errors.New("no answer")
		}}
	for range 2 { // the second look has the answers of the first
		var got []string
		for _, p := range l.Look(context.Background()).Ports {
			got = append(got, fmt.Sprintf("%s %v", p.Kind, p.Usual))
		}
		if s := strings.Join(got, ", "); s != "mysql true, postgres false, redis false, admin:rabbitmq true, mongodb true" {
			t.Errorf("ports %s", s)
		}
	}
}

func TestLookWithoutSources(t *testing.T) {
	l := &Looker{Node: "n", Root: files(nil), Proc: files(nil), Doors: func() ([]procs.Door, bool) { return nil, false },
		Containers: func() ([]runtime.Facts, bool) { return nil, false }, Units: func() (map[string]bool, bool) { return nil, false }}
	r := l.Look(context.Background())
	for part, want := range map[string]string{PartPorts: WhyWaiting, PartContainers: WhyAbsent, PartSSH: WhyAbsent, PartFirewall: WhyNoSystemd, PartOS: WhyDenied} {
		if r.Looked[part] != want {
			t.Errorf("%s: %q, want %q", part, r.Looked[part], want)
		}
	}
}

func TestDialAddr(t *testing.T) {
	own := []netip.Addr{netip.MustParseAddr("127.0.0.1"), netip.MustParseAddr("fe80::1"), netip.MustParseAddr("10.0.0.5"), netip.MustParseAddr("2a01:4f8::1")}
	for _, c := range []struct {
		bound []string
		host  string
		want  string
	}{
		{[]string{"0.0.0.0"}, "", "10.0.0.5"}, {[]string{"0.0.0.0"}, "172.17.0.1", "172.17.0.1"}, {[]string{"127.0.0.1"}, "", ""},
		{[]string{"127.0.0.1", "10.0.0.5"}, "", "10.0.0.5"}, {[]string{"::", "203.0.113.4"}, "172.17.0.1", "203.0.113.4"},
	} {
		got, _ := (&Looker{HostAddr: c.host}).dialAddr(c.bound, own)
		if got != c.want {
			t.Errorf("%v: %q, want %q", c.bound, got, c.want)
		}
	}
}

func TestHostAddrs(t *testing.T) {
	leaf := func(a string) string { return "     |-- " + a + "\n        /32 host LOCAL\n" }
	const head = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n"
	for _, c := range []struct {
		name  string
		files map[string]string
		want  string
		card  string
	}{
		{"a rented server with one single address", map[string]string{"1/net/fib_trie": leaf("127.0.0.1") + leaf("49.12.1.2") + leaf("172.17.0.1"),
			"1/net/route": head + "eth0\t00000000\t011FAC0A\t0003\t0\t0\t0\t00000000\t0\t0\t0\ndocker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n"},
			"127.0.0.1 49.12.1.2", "card"},
		{"a container network with public numbers", map[string]string{"1/net/fib_trie": leaf("10.0.0.5") + leaf("172.32.0.1"),
			"1/net/route": head + "eth0\t0000000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\nbr-0123456789ab\t000020AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n"},
			"10.0.0.5", ""},
		{"a load balancer's address on every node", map[string]string{"1/net/fib_trie": leaf("10.0.0.5") + leaf("49.12.1.9"), "1/net/dev": "  eth0: 1 2\nkube-ipvs0: 0 0\n",
			"1/net/route": head + "eth0\t0000000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n"}, "10.0.0.5", ""},
		{"IPv6 only", map[string]string{"1/net/fib_trie": leaf("10.0.0.5"), "1/net/if_inet6": "2a0104f8000000000000000000000001 02 40 00 80 eth0\n"},
			"10.0.0.5 2a01:4f8::1", "card6"},
	} {
		got, all := HostAddrs(files(c.files))
		if len(all) != strings.Count(c.files["1/net/fib_trie"], "LOCAL")+strings.Count(c.files["1/net/if_inet6"], "\n") {
			t.Errorf("%s: not every address of the machine: %v", c.name, all)
		}
		var s []string
		for _, a := range got {
			s = append(s, a.String())
		}
		if strings.Join(s, " ") != c.want || publicCard(got) != c.card {
			t.Errorf("%s: %v, card %q", c.name, s, publicCard(got))
		}
	}
}

// A container asks its gateway only when that is the server itself.
func TestServerAddr(t *testing.T) {
	leaf := func(a string) string { return "     |-- " + a + "\n        /32 host LOCAL\n" }
	const route = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n" +
		"eth0\t0000000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\ndocker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n"
	proc := files(map[string]string{"1/net/route": route,
		"1/net/fib_trie": leaf("127.0.0.1") + leaf("172.17.0.1") + leaf("10.0.0.5") + "     |-- 10.0.0.255\n        /32 link BROADCAST\n"})
	for _, c := range []struct{ name, gateway, want string }{
		{"Docker's bridge", "172.17.0.1", "172.17.0.1"},
		{"a router, on a macvlan network", "10.0.0.1", "10.0.0.5"},
		{"a network without a gateway", "", "10.0.0.5"},
	} {
		if got := ServerAddr(proc, c.gateway); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	if got := ServerAddr(files(nil), "10.0.0.1"); got != "" {
		t.Errorf("the server's addresses can't be read: %q", got)
	}
}

func TestPodRoots(t *testing.T) {
	a, b, c := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	proc := files(map[string]string{
		"10/cgroup": "0::/kubepods.slice/cri-containerd-" + a + ".scope\n", "10/status": "Uid:\t0\t0\t0\t0\n",
		"200/cgroup": "0::/kubepods.slice/cri-containerd-" + b + ".scope\n", "200/status": "Uid:\t1000\t1000\t1000\t1000\n",
		// Started later in b's container, by somebody who is root there.
		"300/cgroup": "0::/kubepods.slice/cri-containerd-" + b + ".scope\n", "300/status": "Uid:\t0\t0\t0\t0\n",
		"400/cgroup": "0::/kubepods.slice/crio-" + c + ".scope/container\n", "400/status": "Uid:\t0\t0\t0\t0\n",
		"1/cgroup": "0::/init.scope\n", "1/status": "Uid:\t0\t0\t0\t0\n",
	})
	pods := &podmap.Map{Pods: []podmap.Pod{
		{Namespace: "shop", Name: "web-1", WorkloadKind: "Deployment", Workload: "web", Containers: map[string]string{a: "nginx", b: "app"}},
		{Namespace: "shop", Name: "web-2", WorkloadKind: "Deployment", Workload: "web", Containers: map[string]string{c: "nginx"}},
	}}
	got := PodRoots(proc, pods)
	if len(got) != 1 || got[0] != (PodContainer{"shop", "Deployment", "web", "nginx"}) {
		t.Errorf("got %+v", got)
	}
}

func TestKubeletIsAskedSeldomWhileClosed(t *testing.T) {
	now, asked := time.Unix(1_700_000_000, 0), 0
	answer := &Kubelet{}
	l := &Looker{Root: files(nil), Proc: files(nil), Doors: func() ([]procs.Door, bool) { return nil, true }, Now: func() time.Time { return now },
		Kubelet: func(context.Context) (*Kubelet, error) { asked++; return answer, nil }}
	for range 3 {
		l.Look(context.Background())
		now = now.Add(time.Minute)
	}
	if asked != 1 {
		t.Errorf("closed: asked %d times in 3 minutes", asked)
	}
	answer, now = &Kubelet{Anonymous: true}, now.Add(askAgain)
	for range 3 {
		if r := l.Look(context.Background()); !r.Kubelet.Anonymous {
			t.Error("open, but not said")
		}
		now = now.Add(time.Minute)
	}
	if asked != 4 {
		t.Errorf("open: asked %d times", asked)
	}
}

// New settings need a restart, and a restarted kubelet listens on a new socket.
func TestARestartedKubeletIsAskedAtOnce(t *testing.T) {
	socket, answer, asked := uint64(1), &Kubelet{}, 0
	l := &Looker{Root: files(nil), Proc: files(nil), Now: func() time.Time { return time.Unix(1_700_000_000, 0) },
		Doors: func() ([]procs.Door, bool) {
			return []procs.Door{{Port: kubeletPort, Addrs: []string{"::"}, Inode: socket}}, true
		},
		Kubelet: func(context.Context) (*Kubelet, error) { asked++; return answer, nil }}
	l.Look(context.Background())
	l.Look(context.Background())
	if asked != 1 {
		t.Fatalf("the same kubelet: asked %d times", asked)
	}
	socket, answer = 2, &Kubelet{Anonymous: true}
	if r := l.Look(context.Background()); !r.Kubelet.Anonymous {
		t.Errorf("a restarted kubelet wasn't asked: %+v", r.Kubelet)
	}
}

// A frozen container is still there: it is told as frozen, so that a page can say what it does now.
func TestAFrozenContainerIsTold(t *testing.T) {
	l, _ := machine()
	l.Containers = func() ([]runtime.Facts, bool) {
		return []runtime.Facts{{ID: "a", Name: "calm", Image: "alpine:3"}, {ID: "b", Name: "frozen", Image: "alpine:3", Paused: true}}, true
	}
	r := l.Look(context.Background())
	if len(r.Containers) != 2 || r.Containers[0].Paused || !r.Containers[1].Paused {
		t.Errorf("%+v", r.Containers)
	}
}

// A look at a server with 60 ports, 60 containers and SSH's settings; it runs once a minute.
func BenchmarkLook(b *testing.B) {
	l, _ := machine()
	doors, _ := l.Doors()
	boxes, _ := l.Containers()
	for i := range 60 {
		doors = append(doors, procs.Door{Port: uint16(20000 + i), Addrs: []string{"0.0.0.0"}, By: procs.Workload{Kind: "ProcessGroup", Name: "app"}, Exe: "app", Inode: uint64(100 + i)}) //nolint:gosec // small
		boxes = append(boxes, runtime.Facts{ID: strings.Repeat("d", 60), Name: "box", Image: "ghcr.io/acme/app:1", PID: 4001})
	}
	l.Doors = func() ([]procs.Door, bool) { return doors, true }
	l.Containers = func() ([]runtime.Facts, bool) { return boxes, true }
	for b.Loop() {
		_ = l.Look(context.Background())
	}
}

// Who comes through a port that takes orders from anyone is remembered, and so is a container made
// meanwhile, for as long as it runs. What programs do is in the report beside the rest.
func TestAContainerMadeThroughAnOpenPort(t *testing.T) {
	l, _ := machine()
	doors, list := l.Doors, l.Containers
	l.Doors = func() ([]procs.Door, bool) {
		d, ok := doors()
		return append(d, procs.Door{Port: 2375, Addrs: []string{"0.0.0.0"}, By: procs.Workload{Kind: "Service", Name: "docker.service"}, Exe: "dockerd", Inode: 9}), ok
	}
	login := LoginNone
	l.Ask = func(_ context.Context, kind, _ string) (string, error) {
		if kind == known.KindDocker {
			return login, nil
		}
		return LoginAsks, nil
	}
	w := &programs.Watch{Now: l.Now}
	l.Programs = w
	r := l.Look(context.Background())
	if got := takeOrders(&r); !slices.Equal(got, []uint16{2375}) {
		t.Errorf("takes orders: %v", got)
	}
	if r.Looked[programs.PartPrograms] == "" || r.Looked[PartPorts] != OK {
		t.Errorf("looked: %v", r.Looked)
	}
	at := l.now()
	visit := func(open uint32, addr string) {
		w.Event(ebpf.GuardEvent{Kind: ebpf.GuardDoor, A: open, Addr: netip.MustParseAddr(addr), Port: 40000, LPort: 2375})
	}
	visit(1, "198.51.100.9")
	l.Containers = func() ([]runtime.Facts, bool) {
		c, ok := list()
		return append(c, runtime.Facts{ID: "c9", Name: "kinsta", Image: "alpine:3", Created: at.Unix()}, runtime.Facts{ID: "c8", Name: "old", Image: "alpine:3", Created: at.Unix() - 3600}), ok
	}
	from := func() map[string]*who.From {
		out := map[string]*who.From{}
		for _, c := range l.Look(context.Background()).Containers {
			if c.From != nil {
				out[c.Name] = c.From
				if c.Since != at.Unix() {
					t.Errorf("since: %+v", c)
				}
			}
		}
		return out
	}
	want := who.From{Addr: "198.51.100.9", Port: 2375}
	if got := from(); len(got) != 1 || got["kinsta"] == nil || *got["kinsta"] != want {
		t.Errorf("made by: %v", got)
	}
	// The door is closed and the visitor gone: the container stays what it is.
	visit(0, "198.51.100.9")
	login, at = LoginAsks, l.now()
	l.Now = func() time.Time { return at.Add(3 * time.Hour) }
	if got := from(); len(got) != 1 || got["kinsta"] == nil || *got["kinsta"] != want {
		t.Errorf("three hours later: %v", got)
	}
	r = l.Look(context.Background())
	if got := takeOrders(&r); len(got) != 0 {
		t.Errorf("a closed door: %v", got)
	}
}

// Whoever makes a container chooses its name, and one too long for the backend would keep the whole
// report from it.
func TestANameThatIsTooLong(t *testing.T) {
	long := strings.Repeat("ü", 100_000)
	list := func() ([]runtime.Facts, bool) {
		return []runtime.Facts{{ID: strings.Repeat("ab", 32), Name: long, Project: long, Image: "alpine:3"}}, true
	}
	l, _ := machine()
	l.Containers = list
	box := l.Look(context.Background()).Containers[0]
	if n := len([]rune(box.Name)); n != who.MaxName || box.Project != box.Name || !strings.HasSuffix(box.Name, "ü…") {
		t.Errorf("a name of %d letters: %.20s", n, box.Name)
	}
	at, _ := (&Cgroups{Containers: list, Path: func(uint64, uint32) string { return "/docker/" + strings.Repeat("ab", 32) }}).Place(1, 1)
	if at.Name != box.Name || at.Project != box.Project {
		t.Errorf("a program in it has another name: %.20s", at.Name)
	}
}
