// SPDX-License-Identifier: AGPL-3.0-only

package procs

import (
	"cmp"
	"net/netip"
	"os"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/containers"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
	"github.com/watchlog-light/watchlog/agent/internal/serverevents"
)

// Limit is the most process groups a server reports (ADR-208); the rest are one "other
// processes" group, and the count left out is a self-metric.
const Limit = 50

// OtherGroup holds the processes over the limit.
const OtherGroup = "other processes"

// waitingSent is how many connections wait to be accepted before a listener's queue is sent.
const waitingSent = 3

// GoneKeep is how long a group whose every instance exited is still reported (instances 0),
// so "a process group gone" can fire and resolve.
const GoneKeep = time.Hour

// ticksPerSecond is USER_HZ, the unit of /proc/<pid>/stat's times on Linux.
const ticksPerSecond = 100

// Exit is a process's end, from eBPF's sched_process_exit (ADR-210), when known.
type Exit struct {
	Code   int  // the exit status
	Signal int  // the terminating signal, 0 for a normal exit
	OOM    bool // killed by the kernel's OOM killer
}

// Collector groups processes and keeps each group's counters across scrapes.
type Collector struct {
	Reader *Reader
	// Hints returns pm2's and supervisord's names; called once a scrape.
	Hints func() Hints
	// Rules are the fleet's own rules (from the backend), already compiled.
	Rules func() []Rule
	// Exits, when set, returns what is known about processes that ended since the last call
	// (eBPF); a pid absent from it ended with an unknown status.
	Exits func() map[int]Exit
	// Events, when set, receives the groups' events (0.9.2): appearing and gone, failed exits,
	// crash loops, OOM kills and releases, by the group's name, never a pid.
	Events serverevents.Sink
	// SysFS is /sys as the agent sees it, for an OOM kill's limit (its cgroup's memory.max).
	SysFS string
	// SocketPaths, when set, are the unix socket paths whose listener is wanted (nginx's
	// targets, ADR-290); /proc/1/net/unix is read only while there are some, once a minute.
	SocketPaths func() []string
	// Public, when set, says which remote addresses are the internet's (Security, ADR-350): a
	// door then says whether one had a connection open to it.
	Public func(netip.Addr) bool
	// Self is the agent's own pid: it and its children are never grouped.
	Self  int
	Limit int
	Now   func() time.Time

	live    map[int]tracked
	groups  map[string]*group
	scanned bool
	// A service that is one binary (no group of its own): its newest process's executable
	// identity and how often it changed, a release (ADR-208, probable cause).
	unitExe      map[string]string
	unitReleases map[string]float64
	// Dropped is how many groups were folded into OtherGroup at the last scrape.
	Dropped int

	mu sync.Mutex
	// listeners and owners are the last scrape's listening ports and cgroup owners, for
	// the network collector (Listeners, Owners).
	listeners []Listener
	// scraped is true once a scrape has found the listening ports (none is an answer too).
	scraped bool
	owners  map[string]Workload
	// lastExit is each group's last failed exit code, as a shell counts it (LastRun).
	lastExit map[string]int
	// pidOwners: each process group's processes, for flows keyed by process (ADR-210).
	pidOwners map[int]Workload
	// apps and unitApps name the application of a process and of a unit (App).
	apps     map[int]string
	unitApps map[string]string
	// addrs are the addresses each listener is bound to (certificates are read there).
	addrs map[Listener][]string
	// doors are every listening port of the last scrape, with its holder when it is known.
	doors []Door
	// unixOwners: the workload listening on each wanted unix socket path; unixInodes and
	// unixAt the last read of /proc/1/net/unix.
	unixOwners map[string]Workload
	unixInodes map[uint64]string
	unixAt     time.Time
}

// UnixOwners are the workloads listening on the wanted unix sockets at the last scrape, by
// path (SocketPaths).
func (c *Collector) UnixOwners() map[string]Workload {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.unixOwners
}

// wantedUnix returns the listening unix sockets asked for, by inode, re-read once a minute.
func (c *Collector) wantedUnix() map[uint64]string {
	if c.SocketPaths == nil {
		return nil
	}
	if now := c.now(); c.unixInodes == nil || now.Sub(c.unixAt) >= time.Minute {
		want := map[string]bool{}
		for _, p := range c.SocketPaths() {
			want[p] = true
		}
		c.unixInodes, c.unixAt = map[uint64]string{}, now
		if len(want) > 0 {
			c.unixInodes = c.Reader.unixListening(want)
		}
	}
	return c.unixInodes
}

// ListenAddrs are the addresses a listener of the last scrape is bound to.
func (c *Collector) ListenAddrs(l Listener) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.addrs[l]...)
}

// Listeners are the TCP ports the server's workloads listened on at the last scrape.
// Scraped says whether a scrape has run, so Listeners is an answer, not "not looked yet".
func (c *Collector) Scraped() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.scraped
}

func (c *Collector) Listeners() []Listener {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.listeners
}

// Doors are all the TCP ports the machine listens on at the last scrape (Security): also those
// whose process can't be seen, and more than MaxPorts of one workload.
func (c *Collector) Doors() []Door {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.doors
}

// PidOwner is the process group a process belongs to (this scrape's), for flows keyed by
// process: the connections of pm2's apps, which share their unit's cgroup (ADR-210).
func (c *Collector) PidOwner(pid int) (Workload, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	w, ok := c.pidOwners[pid]
	return w, ok
}

// App is the application a process belongs to, for Security (ADR-355); for one that isn't known,
// that of its unit. "" says that the unit itself is the best name.
func (c *Collector) App(pid int, unit string) (name string, known bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if name, known = c.apps[pid]; !known {
		name, known = c.unitApps[unit]
	}
	return name, known
}

// managed are the rules by which a manager, or the owner, tells the apps of one unit apart.
var managed = map[string]bool{"rule": true, "pm2": true, "supervisord": true, "php-fpm": true}

// appsOf names the application of each process: its group outside every unit, a manager's app, or
// else what its unit's first process is ("" when that is the unit's own binary). So a stranger's
// program beside it, or a script it starts, never gives the unit another name.
func appsOf(all []processWithUnit) (byPID map[int]string, byUnit map[string]string) {
	unitOf := make(map[int]string, len(all))
	for _, n := range all {
		unitOf[n.p.PID] = n.unit
	}
	first := map[string]processWithUnit{}
	for _, n := range all {
		if n.unit == "" || unitOf[n.p.PPID] == n.unit {
			continue
		}
		f, ok := first[n.unit]
		if !ok || n.p.StartTicks < f.p.StartTicks || n.p.StartTicks == f.p.StartTicks && n.p.PID < f.p.PID {
			first[n.unit] = n
		}
	}
	byPID, byUnit = make(map[int]string, len(all)), make(map[string]string, len(first))
	for unit, n := range first {
		byUnit[unit] = ""
		if n.by != "exe" {
			byUnit[unit] = n.name
		}
	}
	for _, n := range all {
		if n.unit == "" || managed[n.by] {
			byPID[n.p.PID] = n.name
		} else {
			byPID[n.p.PID] = byUnit[n.unit]
		}
	}
	return byPID, byUnit
}

// Owners maps a cgroup path to the workload whose connections it holds: the one process
// group in it, else its unit (several groups in one unit, like pm2's apps, share the unit).
func (c *Collector) Owners() map[string]Workload {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.owners
}

type processWithUnit struct {
	p          Proc
	name, unit string
	by         string
}

type tracked struct {
	key        string
	startTicks uint64
	cpuTicks   uint64
	cgroup     string
}

type group struct {
	// For events: instances at the last scrape, since when it runs, its recent failed exits
	// (10 minutes), whether it is crash-looping, and whether its going was told.
	prevInstances int
	aliveSince    time.Time
	failedAt      []time.Time
	inLoop        bool
	goneTold      bool

	name, unit string
	by         string
	deadTicks  uint64
	starts     float64
	exits      map[string]float64
	oomKills   float64
	releases   float64
	exeID      string
	// exe is the base name of its newest process's executable (node, php-fpm8.2): the page's
	// "Runs". Never a path or an argument.
	exe      string
	exeStart uint64
	lastSeen time.Time
	// this scrape
	instances, threads int
	rss, pss           uint64
	openFiles          int
	// filesRatio is its fullest process's open files, as a share of that process's limit.
	filesRatio           float64
	liveTicks            uint64
	pssKnown, filesKnown bool
}

func (c *Collector) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// Collect scans /proc and returns the groups' series.
func (c *Collector) Collect() ([]metrics.Sample, error) {
	if c.live == nil {
		c.live, c.groups = map[int]tracked{}, map[string]*group{}
	}
	pids, err := c.Reader.PIDs()
	if err != nil {
		return nil, err
	}
	procs := make(map[int]Proc, len(pids))
	for _, pid := range pids {
		if p, ok := c.Reader.Read(pid); ok {
			procs[pid] = p
		}
	}
	var hints Hints
	if c.Hints != nil {
		hints = c.Hints()
	}
	var rules []Rule
	if c.Rules != nil {
		rules = c.Rules()
	}
	now := c.now()
	for _, g := range c.groups {
		g.instances, g.threads, g.rss, g.pss, g.openFiles, g.liveTicks = 0, 0, 0, 0, 0, 0
		g.filesRatio = 0
		g.pssKnown, g.filesKnown = false, false
	}

	// Name every process; then decide which unit-held groups are worth their own series.
	var all []processWithUnit
	perUnit := map[string]map[string]bool{}
	// Each unit's executables (base names, counted) and whether it is WatchLog's own: told by
	// the unit and the binary together, never by a process's name (a foreign process may be
	// called watchlog-agent). Counted before excluding the agent, so its own unit is known.
	unitBins := map[string]map[string]int{}
	ownUnits := map[string]string{}
	for _, p := range procs {
		if InContainer(p.Cgroup) {
			continue
		}
		if unit := Unit(p.Cgroup); unit != "" {
			if b := exeBase(p); b != "" {
				if unitBins[unit] == nil {
					unitBins[unit] = map[string]int{}
				}
				unitBins[unit][b]++
			}
			if OwnBinary(unit, p.Exe) {
				ownUnits[unit] = path.Base(p.Exe)
			}
		}
	}
	for _, p := range procs {
		if c.excluded(p) || InContainer(p.Cgroup) {
			continue
		}
		unit := Unit(p.Cgroup)
		parent := procs[p.PPID].Comm
		name, by := Name(p, parent, unit, rules, hints)
		all = append(all, processWithUnit{p, name, unit, by})
		if unit != "" {
			if perUnit[unit] == nil {
				perUnit[unit] = map[string]bool{}
			}
			perUnit[unit][name] = true
		}
	}

	seen := map[int]bool{}
	workloadOf := map[int]Workload{}
	newest := map[string]struct {
		start uint64
		exe   string
	}{}
	cgroupGroups := map[string]map[string]bool{}
	for _, n := range all {
		// Inside a unit, a group only by a manager's or user's rule, or when the unit holds
		// several: nginx's processes alone in nginx.service are the service itself.
		if n.unit != "" && n.by == "exe" && len(perUnit[n.unit]) == 1 {
			workloadOf[n.p.PID] = Workload{Kind: "Service", Name: n.unit}
			if n.p.ExeID != "" {
				if cur, ok := newest[n.unit]; !ok || n.p.StartTicks > cur.start {
					newest[n.unit] = struct {
						start uint64
						exe   string
					}{n.p.StartTicks, n.p.ExeID}
				}
			}
			continue
		}
		workloadOf[n.p.PID] = Workload{Kind: "ProcessGroup", Name: n.name}
		if cgroupGroups[n.p.Cgroup] == nil {
			cgroupGroups[n.p.Cgroup] = map[string]bool{}
		}
		cgroupGroups[n.p.Cgroup][n.name] = true
		key := n.unit + "\x00" + n.name
		g := c.groups[key]
		if g == nil {
			g = &group{name: n.name, unit: n.unit, by: n.by, exits: map[string]float64{}, aliveSince: now}
			c.groups[key] = g
			if c.scanned {
				c.event(g, serverevents.Appeared, serverevents.Normal, "started")
			}
		}
		p := n.p
		seen[p.PID] = true
		prev, known := c.live[p.PID]
		if known && prev.startTicks != p.StartTicks {
			c.ended(prev, Exit{Code: -1}) // the pid was reused
			known = false
		}
		if !known && c.scanned {
			g.starts++
		}
		c.live[p.PID] = tracked{key: key, startTicks: p.StartTicks, cpuTicks: p.CPUTicks, cgroup: p.Cgroup}
		g.instances++
		g.threads += p.Threads
		g.rss += p.RSSBytes
		if p.PSSBytes > 0 {
			g.pss += p.PSSBytes
			g.pssKnown = true
		}
		if p.OpenFiles >= 0 {
			g.openFiles += p.OpenFiles
			g.filesKnown = true
			if p.FilesLimit > 0 {
				g.filesRatio = max(g.filesRatio, float64(p.OpenFiles)/float64(p.FilesLimit))
			}
		}
		g.liveTicks += p.CPUTicks
		g.lastSeen = now
		if b := exeBase(p); b != "" && (g.exe == "" || p.StartTicks >= g.exeStart) {
			g.exe, g.exeStart = b, p.StartTicks
		}
		// A release: the group's executable replaced on disk (a new binary, a deploy).
		if p.ExeID != "" {
			if g.exeID != "" && g.exeID != p.ExeID {
				g.releases++
				c.event(g, serverevents.Release, serverevents.Normal, "its executable changed on disk: a new release")
			}
			g.exeID = p.ExeID
		}
	}

	var exits map[int]Exit
	if c.Exits != nil {
		exits = c.Exits()
	}
	for pid, t := range c.live {
		if seen[pid] {
			continue
		}
		e, ok := exits[pid]
		if !ok {
			e = Exit{Code: -1}
		}
		c.ended(t, e)
		delete(c.live, pid)
	}
	for key, g := range c.groups {
		c.lifecycle(g, now)
		if g.instances == 0 && now.Sub(g.lastSeen) > GoneKeep {
			delete(c.groups, key)
			c.mu.Lock()
			delete(c.lastExit, g.name)
			c.mu.Unlock()
		}
	}
	if c.unitExe == nil {
		c.unitExe, c.unitReleases = map[string]string{}, map[string]float64{}
	}
	for unit, n := range newest {
		if prev, ok := c.unitExe[unit]; ok && prev != n.exe {
			c.unitReleases[unit]++
			if c.Events != nil {
				c.Events.Add(serverevents.Service, unit, serverevents.Release, serverevents.Normal,
					"its executable changed on disk: a new release")
			}
		}
		c.unitExe[unit] = n.exe
	}
	c.scanned = true
	out := c.samples()
	// Counters still at zero aren't sent (ADR-208's budget).
	for unit, v := range c.unitReleases {
		out = append(out, metrics.New("watchlog_service_releases_total", v, "unit", unit))
	}
	out = append(out, unitExeSamples(unitBins, ownUnits)...)
	var boxed []Proc
	for _, p := range procs {
		if len(p.Sockets) > 0 && InContainer(p.Cgroup) {
			boxed = append(boxed, p)
		}
	}
	out = append(out, c.network(all, boxed, workloadOf, cgroupGroups)...)
	return out, nil
}

// network works out the listening ports and the cgroup owners from this scrape. boxed are the
// containers' processes: a port of one on the machine's own network is a door of that container.
func (c *Collector) network(all []processWithUnit, boxed []Proc, workloadOf map[int]Workload, cgroupGroups map[string]map[string]bool) []metrics.Sample {
	inodes, visited := c.Reader.scan(c.Public)
	unixInodes := c.wantedUnix()
	var unixOwners map[string]Workload
	unixPIDs := map[string]int{}
	if len(unixInodes) > 0 {
		unixOwners = map[string]Workload{}
	}
	byWorkload := map[Workload]map[Listener]bool{}
	queues := map[Listener]int{}
	addrs := map[Listener][]string{}
	owners := map[string]Workload{}
	pidOwners := map[int]Workload{}
	apps, unitApps := appsOf(all)
	for _, n := range all {
		w, ok := workloadOf[n.p.PID]
		if !ok {
			continue
		}
		if w.Kind == "ProcessGroup" {
			pidOwners[n.p.PID] = w
		}
		door, as := Workload{Kind: "ProcessGroup", Name: apps[n.p.PID]}, "" // whose door it is
		if door.Name == "" {
			door = Workload{Kind: "Service", Name: n.unit}
		}
		if door.Name != w.Name {
			as = w.Name
		}
		for _, ino := range n.p.Sockets {
			if b, ok := inodes[ino]; ok {
				l := b.Listener
				l.Workload = w
				// systemd keeps the socket it opened for a service (ssh.socket): the service has it.
				if b.Name == "" || b.exe == "systemd" {
					b.Workload, b.as, b.exe = door, as, programOf(n.p)
					inodes[ino] = b
				}
				if byWorkload[w] == nil {
					byWorkload[w] = map[Listener]bool{}
				}
				byWorkload[w][l] = true
				queues[l] = max(queues[l], b.Queue)
				if b.Addr != "" && !slices.Contains(addrs[l], b.Addr) {
					addrs[l] = append(addrs[l], b.Addr)
				}
			} else if p, ok := unixInodes[ino]; ok {
				// Workers inherit the socket: the lowest pid (the master, as a rule) names it.
				if prev, taken := unixPIDs[p]; !taken || n.p.PID < prev {
					unixOwners[p], unixPIDs[p] = w, n.p.PID
				}
			}
		}
		if _, done := owners[n.p.Cgroup]; done {
			continue
		}
		switch groups := cgroupGroups[n.p.Cgroup]; {
		case len(groups) == 1:
			for name := range groups {
				owners[n.p.Cgroup] = Workload{Kind: "ProcessGroup", Name: name}
			}
		case n.unit != "":
			owners[n.p.Cgroup] = Workload{Kind: "Service", Name: n.unit}
		}
	}
	for _, p := range boxed {
		for _, ino := range p.Sockets {
			if b, ok := inodes[ino]; ok && b.container == "" {
				b.exe, b.container = programOf(p), ContainerID(p.Cgroup)
				inodes[ino] = b
			}
		}
	}
	listeners, open := sortedListeners(byWorkload), doors(inodes, visited)
	c.mu.Lock()
	c.listeners, c.owners, c.pidOwners, c.addrs, c.unixOwners = listeners, owners, pidOwners, addrs, unixOwners
	c.apps, c.unitApps = apps, unitApps
	c.doors = open
	c.scraped = true
	c.mu.Unlock()
	var out []metrics.Sample
	for _, l := range listeners {
		source := "service"
		if l.Kind == "ProcessGroup" {
			source = "process"
		}
		out = append(out, metrics.New("watchlog_listen_info", 1,
			"source", source, "workload", l.Name, "proto", l.Proto, "port", strconv.Itoa(int(l.Port))))
		// Sent only while some wait (ADR-339): a listener that keeps up has none, or one or two.
		if q := queues[l]; q >= waitingSent {
			out = append(out, metrics.New("watchlog_listen_queue", float64(q),
				"source", source, "workload", l.Name, "proto", l.Proto, "port", strconv.Itoa(int(l.Port))))
		}
	}
	return out
}

// excluded: the agent itself and its children.
func (c *Collector) excluded(p Proc) bool {
	self := c.Self
	if self == 0 {
		self = os.Getpid()
	}
	return p.PID == self || p.PPID == self
}

func (c *Collector) ended(t tracked, e Exit) {
	g := c.groups[t.key]
	if g == nil {
		return
	}
	g.deadTicks += t.cpuTicks
	if code := e.Code; code != 0 || e.Signal != 0 || e.OOM {
		if e.OOM {
			code = 137
		} else if e.Signal != 0 {
			code = 128 + e.Signal
		}
		c.mu.Lock()
		if c.lastExit == nil {
			c.lastExit = map[string]int{}
		}
		c.lastExit[g.name] = code
		c.mu.Unlock()
	}
	switch {
	case e.OOM:
		g.oomKills++
		g.exits["signal"]++
		c.event(g, serverevents.OOMKilled, serverevents.Warning, OOMText(c.SysFS, t.cgroup))
		c.failed(g)
	case e.Code < 0:
		g.exits["unknown"]++
	case e.Signal != 0:
		g.exits["signal"]++
		c.event(g, serverevents.FailedExit, serverevents.Warning, "killed by "+SignalName(e.Signal))
		c.failed(g)
	case e.Code == 0:
		g.exits["ok"]++
	default:
		g.exits["error"]++
		c.event(g, serverevents.FailedExit, serverevents.Warning, "exited with code "+strconv.Itoa(e.Code))
		c.failed(g)
	}
}

// event sends one of a group's events, when events are on.
func (c *Collector) event(g *group, reason, typ, message string) {
	if c.Events != nil {
		c.Events.Add(serverevents.Process, g.name, reason, typ, message)
	}
}

// crashLoopFails failed exits in crashLoopWindow are a crash loop (ADR-208).
const (
	crashLoopFails  = 3
	crashLoopWindow = 10 * time.Minute
)

// failed counts a failed exit toward a crash loop.
func (c *Collector) failed(g *group) {
	now := c.now()
	kept := g.failedAt[:0]
	for _, t := range g.failedAt {
		if now.Sub(t) < crashLoopWindow {
			kept = append(kept, t)
		}
	}
	g.failedAt = append(kept, now)
	if len(g.failedAt) >= crashLoopFails && !g.inLoop {
		g.inLoop = true
		c.event(g, serverevents.CrashLoop, serverevents.Warning,
			strconv.Itoa(len(g.failedAt))+" failed exits in 10 minutes")
	}
}

// lifecycle tells a group's going (every instance exited) and coming back, and the end of a
// crash loop (no failed exit for 10 minutes); once a scrape.
func (c *Collector) lifecycle(g *group, now time.Time) {
	switch {
	case g.instances == 0 && g.prevInstances > 0:
		// A group that ran at least 10 minutes is missed (the process.gone rule); a short one
		// ending is told plainly.
		typ := serverevents.Normal
		if now.Sub(g.aliveSince) >= 10*time.Minute {
			typ = serverevents.Warning
		}
		c.event(g, serverevents.Gone, typ, "every instance exited")
		g.goneTold = true
	case g.instances > 0 && g.prevInstances == 0 && g.goneTold:
		c.event(g, serverevents.Appeared, serverevents.Normal, "started again")
		g.goneTold = false
		g.aliveSince = now
	}
	if g.inLoop && (len(g.failedAt) == 0 || now.Sub(g.failedAt[len(g.failedAt)-1]) >= crashLoopWindow) {
		g.inLoop = false
		c.event(g, serverevents.CrashLoopEnded, serverevents.Normal, "no failed exit for 10 minutes")
	}
	g.prevInstances = g.instances
}

func (c *Collector) samples() []metrics.Sample {
	list := make([]*group, 0, len(c.groups))
	for _, g := range c.groups {
		list = append(list, g)
	}
	// The busiest first: CPU over the group's life, then memory, then the name.
	sort.Slice(list, func(i, j int) bool {
		ci, cj := list[i].deadTicks+list[i].liveTicks, list[j].deadTicks+list[j].liveTicks
		if ci != cj {
			return ci > cj
		}
		if list[i].rss != list[j].rss {
			return list[i].rss > list[j].rss
		}
		return list[i].unit+list[i].name < list[j].unit+list[j].name
	})
	limit := c.Limit
	if limit <= 0 {
		limit = Limit
	}
	c.Dropped = 0
	var out []metrics.Sample
	other := &group{name: OtherGroup, exits: map[string]float64{}}
	for i, g := range list {
		if i >= limit {
			c.Dropped++
			other.deadTicks += g.deadTicks
			other.liveTicks += g.liveTicks
			other.instances += g.instances
			other.threads += g.threads
			other.rss += g.rss
			continue
		}
		out = append(out, groupSamples(g)...)
	}
	if c.Dropped > 0 {
		out = append(out,
			metrics.New("watchlog_process_group_cpu_seconds_total", float64(other.deadTicks+other.liveTicks)/ticksPerSecond, "group", OtherGroup, "unit", ""),
			metrics.New("watchlog_process_group_memory_rss_bytes", float64(other.rss), "group", OtherGroup, "unit", ""),
			metrics.New("watchlog_process_group_instances", float64(other.instances), "group", OtherGroup, "unit", ""),
		)
	}
	out = append(out, metrics.New("watchlog_agent_process_groups_dropped", float64(c.Dropped)))
	return out
}

// groupSamples: counters still at zero (no exit, release or OOM kill yet) aren't sent, so
// a quiet group costs about 7 series, not 13 (ADR-208's budget); VictoriaMetrics counts a
// counter's first value when it appears, so increase() doesn't miss the first event.
func groupSamples(g *group) []metrics.Sample {
	l := []string{"group", g.name, "unit", g.unit}
	out := []metrics.Sample{
		metrics.New("watchlog_process_group_cpu_seconds_total", float64(g.deadTicks+g.liveTicks)/ticksPerSecond, l...),
		metrics.New("watchlog_process_group_memory_rss_bytes", float64(g.rss), l...),
		// The rule that named the group (pm2, php-fpm, script…), on one series: the page says it.
		metrics.New("watchlog_process_group_instances", float64(g.instances), append(l, "by", g.by, "exe", g.exe)...),
		metrics.New("watchlog_process_group_threads", float64(g.threads), l...),
	}
	for _, c := range []struct {
		name string
		v    float64
	}{{"watchlog_process_group_starts_total", g.starts}, {"watchlog_process_group_releases_total", g.releases},
		{"watchlog_process_group_oom_kills_total", g.oomKills}} {
		if c.v > 0 {
			out = append(out, metrics.New(c.name, c.v, l...))
		}
	}
	if g.pssKnown {
		out = append(out, metrics.New("watchlog_process_group_memory_pss_bytes", float64(g.pss), l...))
	}
	if g.filesKnown {
		out = append(out, metrics.New("watchlog_process_group_open_files", float64(g.openFiles), l...))
	}
	if g.filesRatio >= containers.FilesRatioSent {
		out = append(out, metrics.New("watchlog_process_group_open_files_ratio", g.filesRatio, l...))
	}
	for _, kind := range []string{"ok", "error", "signal", "unknown"} {
		if g.exits[kind] > 0 {
			out = append(out, metrics.New("watchlog_process_group_exits_total", g.exits[kind], append(l, "exit", kind)...))
		}
	}
	return out
}

// OwnBinary reports whether a unit's process is WatchLog's own agent or collector, installed
// by the script or a package: the unit and the binary must both be ours.
func OwnBinary(unit, exe string) bool {
	return (unit == "watchlog-agent.service" && exe == "/usr/bin/watchlog-agent") ||
		(unit == "watchlog-integrations.service" && exe == "/usr/bin/watchlog-integrations")
}

// exeBase is a process's executable's base name, or its command name when the path can't be
// read; never a path or an argument.
func exeBase(p Proc) string {
	if p.Exe != "" {
		return path.Base(p.Exe)
	}
	return ""
}

// programOf is the program a process runs, its own name where the executable can't be read.
func programOf(p Proc) string { return cmp.Or(exeBase(p), p.Comm) }

// unitExeSamples: one watchlog_service_exe_info per unit with processes, naming its most
// common executable (ties: the alphabetically first), own="true" for WatchLog's units, which
// name their own binary (not a journalctl the agent runs for a moment).
func unitExeSamples(bins map[string]map[string]int, own map[string]string) []metrics.Sample {
	units := make([]string, 0, len(bins))
	for u := range bins {
		units = append(units, u)
	}
	sort.Strings(units)
	out := make([]metrics.Sample, 0, len(units))
	for _, u := range units {
		best, n := "", 0
		for b, k := range bins[u] {
			if k > n || (k == n && b < best) {
				best, n = b, k
			}
		}
		l := []string{"unit", u, "exe", best}
		if bin, ok := own[u]; ok {
			l = []string{"unit", u, "exe", bin, "own", "true"}
		}
		out = append(out, metrics.New("watchlog_service_exe_info", 1, l...))
	}
	return out
}

// SignalName names a signal for an event ("SIGKILL (9)").
func SignalName(sig int) string {
	names := map[int]string{1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 4: "SIGILL", 6: "SIGABRT", 7: "SIGBUS",
		8: "SIGFPE", 9: "SIGKILL", 11: "SIGSEGV", 13: "SIGPIPE", 14: "SIGALRM", 15: "SIGTERM"}
	if n, ok := names[sig]; ok {
		return n + " (" + strconv.Itoa(sig) + ")"
	}
	return "signal " + strconv.Itoa(sig)
}

// OOMText says which limit an OOM kill hit: the nearest memory.max on its cgroup's path (its
// unit's MemoryMax, a slice's), else the kernel's own (the server ran out of memory).
func OOMText(sysfs, cgroup string) string {
	if sysfs != "" && cgroup != "" {
		for cg := path.Clean(cgroup); cg != "/" && cg != "."; cg = path.Dir(cg) {
			b, err := os.ReadFile(path.Join(sysfs, "fs", "cgroup", cg, "memory.max")) //nolint:gosec // a cgroup file under /sys
			if err != nil {
				continue
			}
			v := strings.TrimSpace(string(b))
			if n, err := strconv.ParseUint(v, 10, 64); err == nil && v != "max" {
				return "OOM-killed at its limit of " + mib(n) + " (" + path.Base(cg) + ")"
			}
		}
	}
	return "OOM-killed by the kernel: the server ran out of memory"
}

func mib(b uint64) string {
	return strconv.FormatUint(b/(1<<20), 10) + " MiB"
}
