// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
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
}

// securityAgent is Security's part of the agent (SPEC §4.20).
type securityAgent struct {
	off    bool
	node   string
	look   *security.Looker
	visits *security.Visits
	doors  *ebpf.Doors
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
	// A door is named by its network namespace or its cgroup: without either, counting is no use.
	if p.EBPF && (places.HostNS != 0 || config.CgroupVersion(p.Paths) == "v2") {
		d, err := ebpf.StartDoors()
		if err != nil {
			slog.Info("connections aren't counted by the kernel: who visits a port is looked at every 15 seconds", "err", err)
		} else {
			a.doors, a.visits.Counts, a.look.Counted = d, d.Counts, true
		}
	}
	if p.Mode == config.ModeServer {
		a.server(p, places)
	} else {
		a.kubernetes(p, places, proc)
	}
	return a
}

// server wires a server's sources.
func (a *securityAgent) server(p securityParts, places *security.Places) {
	if a.doors == nil {
		p.Groups.Public = known.IsPublic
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
		a.visits.Seen = func() []uint16 { return visited(reader.HostDoors(known.IsPublic)) }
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

// Close detaches the kernel program.
func (a *securityAgent) Close() {
	if a != nil && a.doors != nil {
		a.doors.Close()
	}
}
