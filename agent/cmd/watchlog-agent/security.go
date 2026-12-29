// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"log/slog"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/certs"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/network"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/procs"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/services"
	"github.com/watchlog-light/watchlog/agent/internal/config"
	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/inventory"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
	"github.com/watchlog-light/watchlog/agent/internal/runner"
	"github.com/watchlog-light/watchlog/agent/internal/security"
	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
	"github.com/watchlog-light/watchlog/agent/internal/security/known"
	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
	"github.com/watchlog-light/watchlog/agent/internal/security/programs"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
	"github.com/watchlog-light/watchlog/agent/internal/sender"
)

// securityParts are what Security looks with: the collectors that already read the machine.
type securityParts struct {
	On, EBPF bool
	Mode     config.Mode
	Paths    config.HostPaths
	Node     string
	DBus     string
	Groups   *procs.Collector   // servers
	Docker   *runtime.Collector // servers with Docker
	Pods     *podmap.Client     // Kubernetes nodes
	// Self is the agent's own container, which isn't looked at.
	Self string
	// Buffer is the agent's folder for what it couldn't send; what Security remembers lies beside it.
	Buffer string
	// Scoped says that the machine is a container sold as a server: only what it holds itself is
	// looked at (ADR-211).
	Scoped bool
	// Answers are the DNS answers programs get; nil when nobody reads them.
	Answers *dnsAnswers
}

// dnsAnswers hands the DNS answers that the network's collector reads to Security, once it is there.
type dnsAnswers struct {
	to atomic.Pointer[func(cgroup uint64, name string, addrs []netip.Addr)]
}

func (d *dnsAnswers) add(cgroup uint64, msg []byte) {
	if f := d.to.Load(); f != nil {
		if name, addrs := network.Answered(msg); name != "" {
			(*f)(cgroup, name, addrs)
		}
	}
}

// securityAgent is Security's part of the agent (SPEC §4.20).
type securityAgent struct {
	off    bool
	node   string
	look   *security.Looker
	visits *security.Visits
	doors  *ebpf.Doors
	guard  *ebpf.Guard
	own    *known.Own
}

// newSecurity wires the look of a server or a node; nothing in other modes.
func newSecurity(p securityParts) *securityAgent {
	if p.Mode != config.ModeServer && p.Mode != config.ModeNode {
		return nil
	}
	a := &securityAgent{off: !p.On, node: p.Node}
	if a.off {
		return a
	}
	root, proc := filepath.Join("/", procs.HostRoot(p.Paths.RootFS)), filepath.Join("/", procs.HostRoot(p.Paths.Proc))
	a.visits = &security.Visits{}
	db := &pkgs.Database{Root: root}
	a.look = &security.Looker{Node: p.Node, Root: os.DirFS(root), Proc: os.DirFS(proc), Visits: a.visits.Public,
		Holes: &security.Holes{Root: root, Packages: db, Log: slog.Default()}}
	a.look.Follow(root, os.DirFS(filepath.Join("/", procs.HostRoot(p.Paths.Sys))), db, changes.StatePath(p.Buffer))
	places := &security.Places{NetNS: func(pid int) uint32 { return security.NetNS(os.Readlink, proc, pid) },
		Cgroups: func() map[uint64]string {
			return security.CgroupPaths(filepath.Join(p.Paths.Sys, "fs", "cgroup"), network.Inode)
		}}
	places.HostNS = places.NetNS(1)
	a.visits.Where, a.visits.Next = places.Where, places.Next
	a.own = &known.Own{}
	// A door is named by its network namespace or its cgroup: without either, counting is no use.
	if p.EBPF && (places.HostNS != 0 || config.CgroupVersion(p.Paths) == "v2") {
		d, err := ebpf.StartDoors()
		if err != nil {
			slog.Info("connections aren't counted by the kernel: who visits a port is looked at every 15 seconds", "err", err)
		} else {
			a.doors, a.visits.Counts, a.look.Counted = d, d.Counts, true
		}
	}
	a.look.Own = func(addrs []netip.Addr) {
		a.own.Set(addrs)
		if a.doors == nil {
			return
		}
		// The counter only has to know those that look like somebody else's.
		if err := a.doors.SetOwn(slices.DeleteFunc(slices.Clone(addrs), func(a netip.Addr) bool { return !known.IsPublic(a) })); err != nil {
			slog.Debug("not every address of the machine is known to the kernel's counter", "err", err)
		}
	}
	// Before anybody is counted.
	if _, all := security.HostAddrs(a.look.Proc); len(all) > 0 {
		a.look.Own(all)
	}
	if p.Mode == config.ModeServer {
		a.server(p, places)
	} else {
		a.kubernetes(p, places, proc)
	}
	a.programs(p, root, proc, db)
	return a
}

// programs wires what the machine's programs do (ADR-355).
func (a *securityAgent) programs(p securityParts, root, proc string, db *pkgs.Database) {
	w := &programs.Watch{NoNames: p.Answers == nil, Own: a.own}
	paths := &cgroupPaths{dir: filepath.Join(p.Paths.Sys, "fs", "cgroup"), proc: proc}
	names := &security.Cgroups{Path: paths.of}
	if p.Docker != nil {
		names.Containers = p.Docker.Facts
	}
	if p.Pods != nil {
		names.Pods = p.Pods.Last
	}
	w.Place = names.Place
	if p.Groups != nil {
		w.App = func(pid uint32, unit string) (string, bool) { return p.Groups.App(int(pid), unit) }
		w.Listens = func(at who.Place) bool { return at.Boxed() || listens(p.Groups.Doors(), at) }
	}
	if p.EBPF {
		if g, err := startGuard(p); err != nil {
			slog.Info("programs are looked at once a minute, not seen as they start", "err", err)
		} else {
			a.guard, w.Kernel, w.Can = g, g, g.Can
		}
	}
	a.look.Guard(w, root, proc, db)
	if a.guard == nil {
		return
	}
	go func() {
		if err := a.guard.Read(w.Event); err != nil {
			slog.Warn("programs aren't seen as they start any more", "err", err)
			w.Deaf()
		}
	}()
	if p.Answers != nil {
		answer := w.Answer
		p.Answers.to.Store(&answer)
	}
}

// startGuard loads the kernel's part and tells it what it needs to know.
func startGuard(p securityParts) (*ebpf.Guard, error) {
	g, err := ebpf.StartGuard(p.Mode == config.ModeNode)
	if err != nil {
		return nil, err
	}
	if err := programs.Prepare(g); err != nil {
		g.Close()
		return nil, err
	}
	var roots []uint64
	if p.Scoped {
		root, err := selfCgroupRoot(p.Paths.Sys)
		if err != nil {
			g.Close() // somebody else's programs are nobody's business here
			return nil, err
		}
		roots = append(roots, root)
	}
	// The machine's own mount namespace is its first process's.
	first := func() (ebpf.Looked, bool) {
		if g.Can.All {
			all, _ := g.All()
			for _, l := range all {
				if l.PID == 1 {
					return l, true
				}
			}
			return ebpf.Looked{}, false
		}
		return g.Ask(func() error { _, err := os.ReadFile(filepath.Join(p.Paths.Proc, "1", "stat")); return err })
	}
	if l, ok := first(); ok {
		if err := g.SetHost(l.MntNS); err != nil {
			g.Can.Enter = false
		}
	} else {
		g.Can.Enter = false
	}
	if err := g.Begin(roots...); err != nil {
		g.Close()
		return nil, err
	}
	return g, nil
}

// listens says whether a service or a process group has a port.
func listens(doors []procs.Door, at who.Place) bool {
	for _, d := range doors {
		if d.By.Name == at.Name && (d.By.Kind == "ProcessGroup") == (at.Kind == who.Process) {
			return true
		}
	}
	return false
}

// cgroupPaths finds a cgroup's path by its number: from the process that is in it, or else among
// all of them, once a second at most.
type cgroupPaths struct {
	dir, proc string

	mu   sync.Mutex
	all  map[uint64]string
	read time.Time
}

func (c *cgroupPaths) of(cgroup uint64, pid uint32) string {
	if b, err := os.ReadFile(filepath.Join(c.proc, strconv.FormatUint(uint64(pid), 10), "cgroup")); err == nil {
		if _, at, ok := strings.Cut(string(b), "0::"); ok {
			at, _, _ = strings.Cut(at, "\n")
			if id, ok := network.Inode(filepath.Join(c.dir, at)); ok && id == cgroup {
				return at
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if at, ok := c.all[cgroup]; ok {
		return at
	}
	if time.Since(c.read) < time.Second {
		return ""
	}
	c.all, c.read = security.CgroupPaths(c.dir, network.Inode), time.Now()
	return c.all[cgroup]
}

// server wires a server's sources.
func (a *securityAgent) server(p securityParts, places *security.Places) {
	if a.doors == nil {
		p.Groups.Public = a.own.Outside
		a.visits.Seen = func() []uint16 { return visited(p.Groups.Doors()) }
	}
	a.look.Doors = func() ([]procs.Door, bool) { return p.Groups.Doors(), p.Groups.Scraped() }
	if p.Docker != nil {
		containers := func() ([]runtime.Facts, bool) { return p.Docker.Facts() }
		places.Published = func() []security.Published { return security.PublishedBy(containers) }
		a.look.Containers, a.look.Self = containers, p.Self
	}
	bus := services.NewDBus(p.DBus)
	a.look.Units = func() (map[string]bool, bool) {
		units, err := bus.Units()
		if err != nil {
			return nil, false
		}
		out := map[string]bool{}
		for _, u := range units {
			if strings.HasSuffix(u.Name, ".service") && u.LoadState == "loaded" {
				out[u.Name] = u.ActiveState == "active"
			}
		}
		return out, true
	}
	a.look.HostAddr = serverAddr(p.Paths.Proc)
}

// serverAddr is where a docker run agent, which has a network of its own, reaches its server;
// "" for one that is on the server's own network.
func serverAddr(proc string) string {
	if procs.SameNetwork("/proc/self", filepath.Join(proc, "1")) {
		return ""
	}
	return security.ServerAddr(os.DirFS(filepath.Join("/", procs.HostRoot(proc))), certs.HostRoute("/proc/self/net/route"))
}

// kubernetes wires a node's.
func (a *securityAgent) kubernetes(p securityParts, places *security.Places, proc string) {
	reader := procs.NewHostReader(proc)
	a.look.Doors = func() ([]procs.Door, bool) { return reader.HostDoors(nil), true }
	if a.doors == nil {
		a.visits.Seen = func() []uint16 { return visited(reader.HostDoors(a.own.Outside)) }
	}
	a.look.HostAddr = os.Getenv("HOST_IP")
	a.look.Kubelet = func(ctx context.Context) (*security.Kubelet, error) { return security.AskKubelet(ctx, a.look.HostAddr) }
	if p.Pods == nil {
		return
	}
	places.Pods = p.Pods.Last
	a.look.Roots = func() ([]security.PodContainer, bool) {
		m := p.Pods.Last()
		if m == nil {
			return nil, false
		}
		return security.PodRoots(os.DirFS(proc), m), true
	}
}

// visited are the ports a public address has a connection open to.
func visited(doors []procs.Door) []uint16 {
	var out []uint16
	for _, d := range doors {
		if d.Public {
			out = append(out, d.Port)
		}
	}
	return out
}

// Sources are its metrics: how many connections each port accepted.
func (a *securityAgent) Sources() []runner.Source {
	if a == nil || a.off {
		return nil
	}
	return []runner.Source{{Name: "security", Collect: func() ([]metrics.Sample, error) { return a.visits.Collect() }}}
}

// Run sends the machine's report when it changes, and fetches the list of holes for its system.
func (a *securityAgent) Run(ctx context.Context, base string, snd *sender.Sender, log *slog.Logger) {
	if a == nil {
		return
	}
	ship := &inventory.Shipper{Send: snd.SendObjects, Log: log, What: "what Security sees", Since: "1.32"}
	if a.off {
		ship.Build = func(context.Context) any { return security.Off(a.node) }
		go ship.Run(ctx)
		return
	}
	a.look.Holes.Get = func(ctx context.Context, query, etag string) (int, []byte, string, error) {
		return snd.Get(ctx, base+"/ingest/v1/security-list?"+query, etag)
	}
	ship.Build = func(ctx context.Context) any {
		r := a.look.Look(ctx)
		if r.Looked[security.PartPorts] == security.WhyWaiting {
			return nil // the processes haven't been read yet: a few seconds
		}
		return r
	}
	go ship.Run(ctx)
	go a.look.Holes.Run(ctx, a.look.OS, 6*time.Hour)
	if a.guard != nil {
		go a.look.Programs.Run(ctx, 6*time.Hour, a.look.Holes.Get)
	}
	// Who is turned away changes all day on a public server, so it goes on its own: small, and
	// kept only until the next one.
	tries := &inventory.Shipper{Send: snd.SendObjects, Log: log, What: "who was turned away", Since: "1.33", Resend: time.Hour,
		Build: func(context.Context) any {
			if t := a.look.Tries(); t != nil {
				return t
			}
			return nil
		}}
	go tries.Run(ctx)
}

// Close detaches the kernel's programs.
func (a *securityAgent) Close() {
	if a == nil {
		return
	}
	if a.doors != nil {
		a.doors.Close()
	}
	if a.guard != nil {
		a.guard.Close()
	}
}
