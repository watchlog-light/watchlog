// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"net"
	"net/netip"
	"path"
	"slices"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/procs"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
	"github.com/watchlog-light/watchlog/agent/internal/security/known"
	"github.com/watchlog-light/watchlog/agent/internal/security/logins"
	"github.com/watchlog-light/watchlog/agent/internal/security/programs"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

const (
	// MaxPorts, MaxContainers and MaxRoots bound a report.
	MaxPorts      = 128
	MaxContainers = 500
	MaxRoots      = 1000
	// askAgain is how often a program that wants a login, or didn't say, is asked again; one that
	// wants none is asked at every look, so that closing the door is seen at once.
	askAgain = 6 * time.Hour
	// publicMemory is how long a connection from a public address counts (ADR-350).
	publicMemory = 7 * 24 * time.Hour
)

// Looker looks at one machine. Every source is a function, so that a part that isn't there is nil.
type Looker struct {
	Node string
	// Root and Proc are the machine's root folder and /proc.
	Root, Proc fs.FS
	// Doors are the ports that listen; ok is false before the first look.
	Doors func() (doors []procs.Door, ok bool)
	// Containers are a server's running containers; nil without Docker. Self is the agent's own,
	// which isn't one of them.
	Containers func() (list []runtime.Facts, ok bool)
	Self       string
	// Own is told every address of the machine at each look, before any port is asked; nil leaves it out.
	Own func(addrs []netip.Addr)
	// Visits are when a public address last connected to each port of the machine.
	Visits func() map[uint16]time.Time
	// Counted says that the kernel counts connections, not a look every 15 seconds.
	Counted bool
	// Units are systemd's units that it knows, true when active; ok is false when it can't be asked.
	Units func() (active map[string]bool, ok bool)
	// Holes compares packages; nil leaves that part out.
	Holes *Holes
	// HostAddr is the machine's address from the agent's network namespace, where that is another
	// one (a docker run install, a pod).
	HostAddr string
	// Kubelet asks the node's kubelet; nil on a server.
	Kubelet func(ctx context.Context) (*Kubelet, error)
	// Roots are a node's containers that run as root; nil on a server, false before the node's
	// pods are known.
	Roots func() ([]PodContainer, bool)
	// Logins follows sshd's log, and Changes how the machine is set up; nil leaves them out.
	Logins  *logins.Watch
	Changes *changes.Machine
	// Programs follows what the machine's programs do; nil leaves them out.
	Programs *programs.Watch
	// Ask asks a program for its login; Ask when nil.
	Ask func(ctx context.Context, kind, addr string) (string, error)
	Now func() time.Time

	// sshd are sshd's settings as this look read them, or sshErr why it couldn't.
	sshd   atomic.Pointer[sshd]
	sshErr error

	mu      sync.Mutex
	asked   map[uint16]answer
	os      *OS
	kubelet *Kubelet
	askedK  time.Time
	// The kubelet's two sockets as this look sees them, and as they were when it was asked.
	sockets, askedAt [2]uint64
	made             map[string]*who.From // by a container's ID
}

// Off is the report of a machine where Security is turned off (WATCHLOG_SECURITY=false).
func Off(node string) Report {
	return Report{Source: "security", Node: node, V: Version, Off: true, Looked: map[string]string{}, Ports: []Port{}}
}

type answer struct {
	kind  string
	inode uint64
	login string
	at    time.Time
}

func (l *Looker) now() time.Time {
	if l.Now != nil {
		return l.Now()
	}
	return time.Now()
}

// OS is the distribution of the last look, for the list of holes to fetch.
func (l *Looker) OS() *OS {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.os
}

// Look makes the machine's report.
func (l *Looker) Look(ctx context.Context) Report {
	r := Report{Source: "security", Node: l.Node, V: Version, Looked: map[string]string{}, Ports: []Port{}}
	own, all := HostAddrs(l.Proc)
	if l.Own != nil {
		l.Own(all)
	}
	r.Public = publicCard(own)
	var containers []runtime.Facts
	if l.Containers != nil {
		list, ok := l.Containers()
		r.Looked[PartContainers] = OK
		if !ok {
			r.Looked[PartContainers] = WhyAbsent
		}
		containers = list
		r.Containers = l.containers(list)
	}
	l.ssh(&r)
	l.ports(ctx, &r, containers, own)
	var active map[string]bool
	if l.Units != nil {
		var asked bool
		active, asked = l.Units()
		r.Firewall, r.Looked[PartFirewall] = ReadFirewall(l.Root, active, asked)
	}
	l.changed(&r, active)
	if l.Programs != nil {
		var looked map[string]string
		r.Programs, looked = l.Programs.Look()
		r.Watch = l.Programs.Watched()
		maps.Copy(r.Looked, looked)
	}
	l.shut(&r)
	l.system(&r)
	if l.Kubelet != nil {
		l.askKubelet(ctx, &r)
	}
	if l.Programs != nil {
		l.Programs.SetDoors(takeOrders(&r))
	}
	if l.Roots != nil {
		roots, ok := l.Roots()
		r.Roots, r.Looked[PartRoots] = roots[:min(len(roots), MaxRoots)], OK
		if !ok {
			r.Looked[PartRoots] = WhyWaiting
		}
	}
	return r
}

// takeOrders are the machine's ports where anyone can start something: Docker's without a login,
// and a kubelet's that asks nobody who they are.
func takeOrders(r *Report) []uint16 {
	var out []uint16
	for _, p := range r.Ports {
		if p.Bound != BoundLocal && (p.Kind == known.KindDocker && p.Login == LoginNone || p.Port == kubeletPort && r.Kubelet != nil && r.Kubelet.Anonymous) {
			out = append(out, p.Port)
		}
	}
	return out
}

// askKubelet asks as the programs are asked: often while it is open, seldom while it is closed.
// Its settings change only with a restart, and then its sockets are new ones: asked at once.
func (l *Looker) askKubelet(ctx context.Context, r *Report) {
	open := l.kubelet != nil && (l.kubelet.Anonymous || l.kubelet.ReadOnlyPort)
	if l.kubelet == nil || open || l.sockets != l.askedAt || l.now().Sub(l.askedK) >= askAgain {
		k, err := l.Kubelet(ctx)
		if err != nil || k == nil {
			r.Looked[PartKubelet] = WhyDenied
			return
		}
		l.kubelet, l.askedK, l.askedAt = k, l.now(), l.sockets
	}
	r.Kubelet, r.Looked[PartKubelet] = l.kubelet, OK
}

// shut marks the ports the machine's own firewall keeps closed to strangers. On a node, where
// systemd can't be asked, ufw's own file still says whether it is on.
func (l *Looker) shut(r *Report) {
	firewall := r.Firewall
	if l.Units == nil {
		firewall, _ = ReadFirewall(l.Root, nil, false)
	}
	gate := ReadGate(l.Root, firewall)
	for i := range r.Ports {
		p := &r.Ports[i]
		// Docker's published ports go around the firewall; whose port it is must be known.
		if p.Bound == BoundLocal || p.By == nil && l.Units != nil || p.By != nil && p.By.Kind == "container" {
			continue
		}
		p.Shut = gate(p.Port)
	}
}

func (l *Looker) ssh(r *Report) {
	s, err := readSSHD(l.Root)
	l.sshd.Store(s)
	l.sshErr = err
	switch {
	case err == nil:
		r.SSH, r.Looked[PartSSH] = s.answer(), OK
	case errors.Is(err, fs.ErrNotExist):
		r.Looked[PartSSH] = WhyAbsent
	default:
		r.Looked[PartSSH] = WhyDenied
	}
}

// changed is who logged in, and how the machine is set up. The setup comes first: it says whose
// logins give no shell.
func (l *Looker) changed(r *Report, active map[string]bool) {
	if l.Changes != nil {
		s, looked := l.Changes.Look(l.now(), active)
		r.Changes = &s
		maps.Copy(r.Looked, looked)
	}
	if l.Logins == nil {
		return
	}
	if r.Looked[PartSSH] == WhyAbsent {
		r.Looked[PartLogins] = WhyAbsent
		return
	}
	r.Logins, r.Looked[PartLogins] = l.Logins.Logins()
}

func (l *Looker) system(r *Report) {
	o, err := ReadOS(l.Root, l.Proc)
	if err != nil {
		r.Looked[PartOS] = WhyDenied
		return
	}
	r.OS, r.Looked[PartOS] = o, OK
	if l.Holes != nil {
		var waiting string
		r.Holes, r.Looked[PartPackages], r.Looked[PartKernel], waiting, r.List = l.Holes.Look(o)
		if waiting != "" {
			o.Restart, o.NewKernel = "kernel", waiting
		}
	}
	l.mu.Lock()
	l.os = o
	l.mu.Unlock()
}

// published is a container behind a port of the machine.
type published struct {
	runtime.Facts
	inside uint16
	addrs  []string
}

func (l *Looker) ports(ctx context.Context, r *Report, containers []runtime.Facts, own []netip.Addr) {
	doors, ok := l.Doors()
	if !ok {
		r.Looked[PartPorts] = WhyWaiting
		return
	}
	r.Looked[PartPorts], r.Looked[PartVisits] = OK, OK
	if !l.Counted {
		r.Looked[PartVisits] = WhySampled
	}
	boxes := map[uint16]*published{}
	for _, c := range containers {
		for _, p := range c.Ports {
			if p.PublicPort == 0 || p.Type != "tcp" {
				continue
			}
			b := boxes[p.PublicPort]
			if b == nil {
				b = &published{Facts: c, inside: p.PrivatePort}
				boxes[p.PublicPort] = b
			}
			b.addrs = append(b.addrs, p.IP)
		}
	}
	byID := map[string]runtime.Facts{}
	for _, c := range containers {
		byID[c.ID] = c
	}
	inode := map[uint16]uint64{}
	addrs := map[uint16][]string{}
	add := func(p Port, at []string, ino uint64) {
		p.Bound, p.V6 = boundTo(at), slices.Contains(at, "::")
		inode[p.Port], addrs[p.Port] = ino, at
		r.Ports = append(r.Ports, p)
	}
	for _, d := range doors {
		if b := boxes[d.Port]; b != nil {
			continue // Docker's own proxy holds it: the container is told below
		}
		p := Port{Port: d.Port}
		image := ""
		if c, ok := byID[d.Container]; ok {
			p.By, image = &Owner{Kind: "container", Name: c.Name}, c.Image
		} else if d.By.Name != "" {
			p.By = ownerOf(d)
		}
		unit := ""
		if d.By.Kind == "Service" {
			unit = d.By.Name
		}
		p.Kind, p.Usual = known.KindOf(d.Exe, unit, image, d.Port, 0)
		if r.SSH != nil && r.SSH.Port == d.Port && (d.Exe == "" || d.Exe == "systemd") {
			p.Kind, p.Usual = known.KindSSH, false // ssh.socket: systemd listens for it
		}
		add(p, d.Addrs, d.Inode)
	}
	for port, b := range boxes {
		p := Port{Port: port, Inside: b.inside, By: &Owner{Kind: "container", Name: b.Name}}
		p.Kind, p.Usual = known.KindOf("", "", b.Image, port, b.inside)
		add(p, b.addrs, uint64(b.PID)) //nolint:gosec // a pid
	}
	l.sockets = [2]uint64{inode[kubeletPort], inode[kubeletReadOnly]}
	now := l.now()
	var visits map[uint16]time.Time
	if l.Visits != nil {
		visits = l.Visits()
	}
	for i := range r.Ports {
		p := &r.Ports[i]
		if t := visits[p.Port]; !t.IsZero() && now.Sub(t) < publicMemory && p.Bound != BoundLocal {
			p.PublicAt = t.Truncate(time.Hour).Unix()
			if r.Public == "" {
				r.Public = "reached"
			}
		}
	}
	sort.Slice(r.Ports, func(i, j int) bool { return r.Ports[i].Port < r.Ports[j].Port })
	if len(r.Ports) > MaxPorts {
		// The widest first: a port only the machine itself reaches matters least.
		sort.SliceStable(r.Ports, func(i, j int) bool { return width(r.Ports[i].Bound) > width(r.Ports[j].Bound) })
		r.Ports = r.Ports[:MaxPorts]
		sort.Slice(r.Ports, func(i, j int) bool { return r.Ports[i].Port < r.Ports[j].Port })
	}
	l.askLogins(ctx, r.Ports, inode, addrs, own)
}

func width(bound string) int {
	return slices.Index([]string{BoundLocal, BoundPrivate, BoundPublic, BoundAll}, bound)
}

func ownerOf(d procs.Door) *Owner {
	if d.By.Kind == "ProcessGroup" {
		return &Owner{Kind: "process", Name: d.By.Name, As: d.As}
	}
	return &Owner{Kind: "service", Name: d.By.Name, As: d.As}
}

// askLogins asks the programs there is a question for, a few at a time.
func (l *Looker) askLogins(ctx context.Context, ports []Port, inode map[uint16]uint64, addrs map[uint16][]string, own []netip.Addr) {
	l.mu.Lock()
	before := l.asked
	l.mu.Unlock()
	next := map[uint16]answer{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, 4)
	now := l.now()
	ask := l.Ask
	if ask == nil {
		ask = Ask
	}
	for i := range ports {
		p := &ports[i]
		// A program that isn't asked may only pass on to one that is: a forwarder, a proxy. The
		// port says which one to ask for.
		kind, guess := p.Kind, false
		if !Asked(kind) {
			kind, guess = known.KindOfPort(p.Port), true
		}
		// A port only the machine reaches isn't a door, and isn't asked.
		if !Asked(kind) || p.Bound == BoundLocal {
			continue
		}
		if a, ok := before[p.Port]; ok && a.kind == kind && a.inode == inode[p.Port] &&
			a.login != LoginNone && now.Sub(a.at) < askAgain {
			p.told(kind, a.login, guess)
			mu.Lock()
			next[p.Port] = a
			mu.Unlock()
			continue
		}
		at, ok := l.dialAddr(addrs[p.Port], own)
		if !ok {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			login, err := ask(ctx, kind, net.JoinHostPort(at, strconv.Itoa(int(p.Port))))
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				if !guess {
					return // asked again at the next look
				}
				login = "" // another program, which didn't understand the question
			}
			p.told(kind, login, guess)
			next[p.Port] = answer{kind: kind, inode: inode[p.Port], login: login, at: now}
		}()
	}
	wg.Wait()
	l.mu.Lock()
	l.asked = next
	l.mu.Unlock()
}

// told takes an answer. When the port alone said whom to ask for, only being let in is believed:
// nothing else answers like that. Any other answer can be somebody else's.
func (p *Port) told(kind, login string, guess bool) {
	switch {
	case !guess:
		p.Login = login
		p.Usual = p.Usual && login == "" // it answered as one: not only its port says so
	case login == LoginNone:
		p.Kind, p.Login = kind, login
	}
}

// dialAddr is the machine's own address to ask a port on: one that isn't its loopback, because a
// program may trust that one alone (Redis's protected mode, pg_hba.conf's 127.0.0.1).
func (l *Looker) dialAddr(bound []string, own []netip.Addr) (string, bool) {
	all := false
	for _, s := range bound {
		a, err := netip.ParseAddr(s)
		if err != nil {
			continue
		}
		switch a = a.Unmap(); {
		case a.IsUnspecified():
			all = true
		case !a.IsLoopback():
			return a.String(), true
		}
	}
	if !all {
		return "", false
	}
	if l.HostAddr != "" {
		return l.HostAddr, true
	}
	for _, want4 := range []bool{true, false} {
		for _, a := range own {
			if a.Is4() == want4 && !a.IsLoopback() && !a.IsLinkLocalUnicast() {
				return a.String(), true
			}
		}
	}
	return "", false
}

// containers are what each running container may do to the machine.
func (l *Looker) containers(list []runtime.Facts) []Container {
	out := make([]Container, 0, len(list))
	for _, f := range list {
		if l.Self != "" && f.ID == l.Self {
			continue
		}
		c := Container{Name: who.Name(f.Name), Project: who.Name(f.Project), Image: known.ImageSource(f.Image), Privileged: f.Privileged, HostNetwork: f.HostNetwork, Paused: f.Paused,
			Since: f.Created, Root: f.PID > 0 && rootProcess(l.Proc, f.PID)}
		for _, m := range f.Mounts {
			if s := known.RuntimeSocket(m.Source); s != "" {
				c.Socket = s
				continue
			}
			if m.RW {
				if folder := known.SystemFolder(m.Source); folder != "" && !slices.Contains(c.Writes, folder) {
					c.Writes = append(c.Writes, folder)
				}
			}
		}
		sort.Strings(c.Writes)
		c.From = l.madeBy(f)
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out[:min(len(out), MaxContainers)]
}

// madeBy is the outside address behind a container, asked when the container is seen first and
// remembered while it runs.
func (l *Looker) madeBy(f runtime.Facts) *who.From {
	if l.Programs == nil || f.Created == 0 {
		return nil
	}
	from, asked := l.made[f.ID]
	if !asked {
		if l.made == nil || len(l.made) > 4*MaxContainers {
			l.made = map[string]*who.From{}
		}
		from = l.Programs.Made(time.Unix(f.Created, 0))
		l.made[f.ID] = from
	}
	return from
}

// NetNS is the inode of a process's network namespace, as the kernel's counters name it.
func NetNS(readlink func(string) (string, error), procRoot string, pid int) uint32 {
	s, err := readlink(path.Join(procRoot, strconv.Itoa(pid), "ns", "net"))
	if err != nil || len(s) < 7 {
		return 0
	}
	n, _ := strconv.ParseUint(s[5:len(s)-1], 10, 32) // net:[4026531840]
	return uint32(n)
}
