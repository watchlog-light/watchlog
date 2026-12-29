// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/security/known"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

const (
	// alive is how long a program has to run before it counts: an installer, a compiler or a test
	// runs from a temporary folder for a moment.
	alive = time.Minute
	// soon is how soon after a program's start its file has to be gone to be odd: an upgrade
	// deletes the file of one that has run for long.
	soon = 10 * time.Minute
	// settled is how old a server has to be before a shell it starts counts: a start script's
	// shells belong to the start.
	settled = 2 * time.Minute
	// keep is how long what is over is told.
	keep = 24 * time.Hour
	// brief is how long a program that isn't told is remembered after it ended.
	brief = 5 * time.Minute
	// lookback is how long before something new was found it may have been written.
	lookback = 11 * time.Minute
	// christened is how long a new application may take until its name is known.
	christened = time.Minute
	// anOrder is how many bytes a visitor has to send to have something made: those who only ask what
	// answers at a port send less.
	anOrder = 250

	maxProcs    = 4000
	maxWrites   = 300
	maxVisitors = 1000
	maxPlaces   = 4000
	maxRuns     = 60 // of package managers in one cgroup
	maxInstalls = 2000
	maxSessions = 4000
)

// Kernel is what the watch needs of ebpf.Guard.
type Kernel interface {
	All() ([]ebpf.Looked, error)
	Ask(read func() error) (ebpf.Looked, bool)
	Scans() []ebpf.Scan
	Lost() map[ebpf.GuardKind]uint64
	SetSecrets(files map[ebpf.FileID]uint8) error
	SetMarks(list uint8, addrs []netip.AddrPort) error
	SetDoors(ports []uint16) error
}

// Watch follows the programs of one machine. Every source is a function, so that one that isn't
// there is nil.
type Watch struct {
	// Kernel is nil where the kernel can't be asked; Can says what it shows.
	Kernel Kernel
	Can    ebpf.GuardCan
	// Proc is the machine's /proc, Root its root folder.
	Proc, Root string
	// Own are the machine's own addresses, which are nobody outside; nil knows none.
	Own *known.Own
	// Place names the cgroup of a process; sure is false while it has to be asked again.
	Place func(cgroup uint64, pid uint32) (p who.Place, sure bool)
	// App names the application of a process, or else that of its unit (a pm2 app, a script of
	// somebody's login); "" where the unit's own name is the best. Not known for what is too new.
	App func(pid uint32, unit string) (name string, known bool)
	// Listens says whether a place has a port that listens; nil when that can't be known.
	Listens func(who.Place) bool
	// Login is the SSH login that one of these processes of sshd let in.
	Login func(pids []uint32, at time.Time) (user, addr string, ok bool)
	// NoNames says that nobody hears the DNS answers, so a pool can't be told by its name.
	NoNames bool
	// Named is the crontab's line or the unit that names a file.
	Named func(file string) (job, unit string)
	// Packaged is when a package was last installed on the machine.
	Packaged func() time.Time
	Now      func() time.Time
	// Boot is the time since the machine started, also what it slept: a program's start is told in it.
	Boot func() time.Duration

	mu       sync.Mutex
	watched  Watched
	procs    map[procID]*proc
	sessions map[uint32]*session
	installs map[uint64][]span // when package managers ran in a cgroup
	places   map[uint64]placed
	writes   []write
	visitors []visitor
	logs     map[uint64]string // the system's logs by their files' numbers
	lists    lists
	doors    []uint16
	swept    time.Time
	missing  map[uint32]int // how many looks in a row /proc didn't show a process
	// How many events of each kind the kernel had dropped at the last look, when each part of the
	// look missed one last, and whether no events come any more.
	lost map[ebpf.GuardKind]uint64
	busy map[string]time.Time
	deaf bool

	marking  sync.Mutex                        // held while the kernel is told the pools' addresses
	telling  sync.Mutex                        // held while it is told the files with passwords and keys
	renewing bool                              // it is told them again in a moment
	link     func(name string) (string, error) // os.Readlink, for tests another
	later    func(d time.Duration, do func())  // time.AfterFunc, for tests another

	// people are the homes with a person's name, read when peopleAt says.
	people   []string
	peopleAt time.Time
}

// placed is a cgroup's place, and whether that is its last word.
type placed struct {
	who.Place
	sure bool
}

// span is a time from its beginning to its end.
type span struct{ from, to time.Time }

type procID struct {
	pid   uint32
	start time.Duration
	ino   uint64
}

// proc is one process that is or did something odd.
type proc struct {
	ebpf.Program
	begun, ended time.Time
	seen         time.Time // when it was running last
	stamp        string    // its start as /proc writes it
	first        time.Time // when it was seen first
	place        who.Place
	placed       bool   // its place is decided: what is above it may end before it does
	fresh        bool   // its file was deleted soon after it started
	kernel       string // the kernel's thread it pretends to be
	hidden       bool
	server, tty  bool // a shell of a server that has run for a while; one somebody opened from outside
	runtime      bool // that server is an application's runtime
	made         *who.From
	tied         *Tied
	to           []*To
	did          []Did
	ticks        uint64
	cpu          float64
	hot          bool
	told         bool // it left the machine once
}

// session is what sshd started for a login: the processes of sshd above it, and whose it is.
type session struct {
	pids       []uint32
	at         time.Time
	user, addr string
	asked      int
	askedAt    time.Time
}

type write struct {
	at     time.Time
	folder uint64
	file   string
	by     ebpf.Program
}

type visitor struct {
	addr           netip.Addr
	port, door     uint16
	opened, closed time.Time
	there          time.Time // when the connection was last known to be open
	sent           uint64    // the bytes that came, once it is closed
}

func (w *Watch) now() time.Time {
	if w.Now != nil {
		return w.Now()
	}
	return time.Now()
}

func (w *Watch) readlink(name string) (string, error) {
	if w.link != nil {
		return w.link(name)
	}
	return os.Readlink(name)
}

func (w *Watch) begin() {
	if w.procs == nil {
		w.procs, w.sessions, w.installs = map[procID]*proc{}, map[uint32]*session{}, map[uint64][]span{}
		w.places, w.missing = map[uint64]placed{}, map[uint32]int{}
		w.lists.names = map[netip.Addr]map[uint64]answered{}
		w.busy = map[string]time.Time{}
		now := w.now()
		w.watched.Since = now.Unix()
		if w.Boot != nil {
			if up := w.Boot(); up > 0 {
				w.watched.Boot = now.Add(-up).Unix()
			}
		}
	}
}

// Watched is since when it has watched without a break; nil before the first look.
func (w *Watch) Watched() *Watched {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.procs == nil {
		return nil
	}
	at := w.watched
	return &at
}

// Deaf says that the kernel's events don't come any more: from now on programs are only looked at.
func (w *Watch) Deaf() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.deaf = true
}

// Event takes one of the kernel's.
func (w *Watch) Event(e ebpf.GuardEvent) {
	now := w.now()
	// The cgroup is there now; a container that ends soon has no name later.
	if e.Kind != ebpf.GuardDoor {
		w.place(e.Cgroup, e.PID)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.begin()
	switch e.Kind {
	case ebpf.GuardDoor:
		w.visit(e, now)
	case ebpf.GuardWrote:
		w.writes = append(w.writes, write{at: now, folder: e.FileIno, file: e.File, by: e.Program})
		if len(w.writes) > maxWrites {
			w.writes = slices.Delete(w.writes, 0, len(w.writes)-maxWrites)
		}
		w.renews(e)
	case ebpf.GuardStart:
		w.started(e, now)
	case ebpf.GuardConnect, ebpf.GuardMark:
		// An address on a list means nothing for somebody else than the one it was listed for.
		if what, _ := w.lists.what(e.Cgroup, e.Addr, e.Port); what == "" && e.Kind == ebpf.GuardMark && !e.Any(odd) && w.procs[procID{e.PID, e.Start, e.Ino}] == nil {
			return
		}
		w.connected(w.proc(e.Program, now), e.Addr, e.Port, false, now)
	case ebpf.GuardRead:
		w.read(e, now)
	case ebpf.GuardDeleted, ebpf.GuardEmptied:
		w.wiped(e, now)
	case ebpf.GuardEntered:
		w.proc(e.Program, now).does(Did{What: DidLeave, At: now.Unix()})
	case ebpf.GuardScan:
		w.proc(e.Program, now).does(Did{What: DidScan, Port: e.Port, N: 60, At: now.Unix()})
	}
}

// proc is what is kept about a process, made when it is new.
func (w *Watch) proc(e ebpf.Program, now time.Time) *proc {
	id := procID{e.PID, e.Start, e.Ino}
	p := w.procs[id]
	if p == nil {
		if len(w.procs) >= maxProcs {
			w.forget(now, 0)
		}
		p = &proc{begun: now, first: now, stamp: w.stamp(e.PID)}
		if w.Boot != nil && e.Start > 0 {
			if age := w.Boot() - e.Start; age > 0 {
				p.begun = now.Add(-age)
			}
		}
		w.procs[id] = p
	}
	if len(p.Up) > 0 { // who started it: what was above it may be over by now
		e.Up = p.Up
	}
	p.Program, p.ended = e, time.Time{}
	w.locate(p, now)
	if e.Has(ebpf.ProgGone) && !p.fresh {
		// When its file was deleted is written in the file; not always in a container's, where
		// only seeing it in time tells.
		at := time.Unix(e.Changed, 0)
		p.fresh = now.Sub(p.begun) <= soon || e.Changed > 0 && at.Sub(p.begun) <= soon && (at.After(p.begun) || !p.place.Boxed())
	}
	return p
}

// does notes what a program did; the same again only moves its time and its count.
func (p *proc) does(d Did) {
	for i := range p.did {
		o := &p.did[i]
		if o.What == d.What && o.File == d.File && o.Port == d.Port {
			o.At, o.N = max(o.At, d.At), max(o.N, d.N)
			return
		}
	}
	if len(p.did) < maxDid {
		p.did = append(p.did, d)
	}
}

func (w *Watch) started(e ebpf.GuardEvent, now time.Time) {
	if e.Has(ebpf.ProgByLogin) && len(e.Up) > 0 {
		pids := []uint32{e.Up[0].PID}
		if len(e.Up) > 1 {
			pids = append(pids, e.Up[1].PID)
		}
		if w.sessions[e.Session] == nil && e.Session != noSession {
			w.sessions[e.Session] = &session{pids: pids, at: now}
			w.oldSessions()
		}
	}
	if e.Has(ebpf.ProgPackages) {
		w.installing(e.Cgroup, now)
	}
	const own = ebpf.ProgTemp | ebpf.ProgMemory | ebpf.ProgGone | ebpf.ProgMiner | ebpf.ProgScanner | ebpf.ProgUpper
	tied, server := e.Has(ebpf.ProgSocket|ebpf.ProgShell), e.Has(ebpf.ProgShell|ebpf.ProgByServer) && len(e.Up) > 0
	console := e.Has(ebpf.ProgShell | ebpf.ProgInside | ebpf.ProgTTY)
	if !e.Any(own) && !tied && !server && !console {
		return
	}
	p := w.proc(e.Program, now)
	p.server, p.tty, p.runtime = server, console, server && runtimes.MatchString(e.Up[0].Exe)
	if console {
		p.made = w.made(now) // through the kubelet's or Docker's own open port
	}
	if tied {
		p.tie(e.Addr, e.Port, w.inbound(e.LPort))
	}
}

// noSession is the audit session of what no login started.
const noSession = ^uint32(0)

// installing notes that a package manager is at work in a cgroup.
func (w *Watch) installing(cgroup uint64, now time.Time) {
	runs := w.installs[cgroup]
	if n := len(runs); n > 0 && now.Sub(runs[n-1].to) <= brief {
		runs[n-1].to = now
		return
	}
	if len(runs) >= maxRuns {
		runs = slices.Delete(runs, 0, 1)
	}
	if len(runs) == 0 && len(w.installs) >= maxInstalls {
		oldest(w.installs, maxInstalls/10, func(_ uint64, r []span) time.Time { return r[len(r)-1].to })
	}
	w.installs[cgroup] = append(runs, span{now, now})
}

// oldSessions forgets logins when there are too many: those that started nothing that is kept, the
// oldest first.
func (w *Watch) oldSessions() {
	if len(w.sessions) <= maxSessions {
		return
	}
	needed := map[uint32]bool{}
	for _, p := range w.procs {
		needed[p.Session] = true
	}
	now := w.now()
	oldest(w.sessions, maxSessions/10, func(id uint32, s *session) time.Time {
		if needed[id] {
			return now // last of all
		}
		return s.at
	})
}

// oldest deletes the n oldest of a map.
func oldest[K comparable, V any](m map[K]V, n int, at func(K, V) time.Time) {
	type aged struct {
		key K
		at  time.Time
	}
	all := make([]aged, 0, len(m))
	for k, v := range m {
		all = append(all, aged{k, at(k, v)})
	}
	slices.SortFunc(all, func(a, b aged) int { return a.at.Compare(b.at) })
	for _, a := range all[:min(n, len(all))] {
		delete(m, a.key)
	}
}

// serves says whether a shell was started by a server at work, which an application's runtime is
// when its place has a port that listens.
func (w *Watch) serves(p *proc) bool {
	if !p.server || p.place.Kind == "" || p.place.Kind == who.Login || p.place.Kind == who.Build {
		return false
	}
	return !p.runtime || w.Listens == nil || w.Listens(p.place)
}

// locate says where a process runs, once for all: what is above it may end before it does.
func (w *Watch) locate(p *proc, now time.Time) {
	if p.placed {
		return
	}
	if at, sure := w.where(p.Program); at != (who.Place{}) {
		p.place, p.placed = at, sure || w.places[p.Cgroup].sure && now.Sub(p.first) > christened
	}
}

// where is the place a program runs in, by its application where that says more than the service or
// the login that holds it. sure is false while a container or a new application isn't known yet.
func (w *Watch) where(p ebpf.Program) (at who.Place, sure bool) {
	in := w.places[p.Cgroup]
	if w.App == nil || in.Kind == "" || in.Boxed() || in.Kind == who.Build {
		return in.Place, in.sure
	}
	unit := ""
	if in.Kind == who.Service {
		unit = in.Name
	}
	up := append(slices.Clone(p.Up), ebpf.Up{}) // and at last the unit itself
	for i, u := range up {
		if i < len(p.Up) && (names[u.Exe] == ebpf.NameShell || names[u.Exe] == ebpf.NameLogin || u.PID <= 1) {
			continue
		}
		if name, known := w.App(u.PID, unit); known && name != "" {
			return who.Place{Kind: who.Process, Name: name}, true
		} else if known {
			return in.Place, in.sure
		}
	}
	return in.Place, false
}

// tie notes the connection a shell is tied to. The machine's own addresses are nobody else's.
func (p *proc) tie(a netip.Addr, port uint16, in bool) {
	if a.IsValid() && !a.IsLoopback() && !a.IsUnspecified() {
		p.tied = &Tied{Addr: a.String(), Port: port, In: in}
	}
}

// connected notes an outside address a program talks to, or one on a list.
func (w *Watch) connected(p *proc, a netip.Addr, port uint16, open bool, now time.Time) {
	what, name := w.lists.what(p.Cgroup, a, port)
	if what == "" && !w.Own.Outside(a) {
		return
	}
	for _, t := range p.to {
		if t.Addr == a.String() && t.Port == port {
			t.Open, t.Name, t.What = open || t.Open, max(t.Name, name), max(t.What, what)
			return
		}
	}
	t := &To{Addr: a.String(), Port: port, Name: name, What: what, Open: open, At: now.Unix()}
	if len(p.to) < maxTo {
		p.to = append(p.to, t)
		return
	}
	// A full list gives up what is over and on no list, the oldest first.
	for i, o := range p.to {
		if o.What == "" && !o.Open {
			p.to = append(slices.Delete(p.to, i, i+1), t)
			return
		}
	}
}

func (w *Watch) read(e ebpf.GuardEvent, now time.Time) {
	name := ""
	if len(e.Names) > 0 {
		name = e.Names[0]
	}
	what := "token"
	if e.A == ebpf.SecretToken {
		if !tokenReaders.MatchString(name) {
			return
		}
	} else {
		s, ok := secrets[e.A]
		if !ok || s.readers.MatchString(name) && !e.Any(ebpf.ProgTemp|ebpf.ProgMemory|ebpf.ProgUpper) {
			return
		}
		what = s.what
	}
	// What a package brings and removes reads the accounts' file too. A time to come is no excuse.
	if w.Packaged != nil && what == "shadow" {
		if since := now.Sub(w.Packaged()); since < soon && since > -time.Minute {
			return
		}
	}
	w.proc(e.Program, now).does(Did{What: DidRead, File: what, At: now.Unix()})
}

func (w *Watch) wiped(e ebpf.GuardEvent, now time.Time) {
	name := ""
	if len(e.Names) > 0 {
		name = e.Names[0]
	}
	if keepers[name] && !e.Any(ebpf.ProgTemp|ebpf.ProgMemory|ebpf.ProgUpper) {
		return
	}
	file := e.File
	journal := !slices.Contains(systemLogs, file)
	own, known := w.logs[e.FileIno]
	if !known && !journal { // logrotate may have made it since the last look
		if id, err := fileID(filepath.Join(w.Root, "/var/log", file)); err == nil && id.Ino == e.FileIno {
			own = file
		}
	}
	if system := own == file || journal && strings.HasSuffix(own, ".journal"); !system {
		if e.A == 0 { // only its name says that it is a log of the system
			return
		}
		// A container's own log has the same name, and nobody misses it.
		if at := w.places[e.Cgroup].Place; at.Kind == "" || at.Boxed() || at.Kind == who.Build {
			return
		}
	}
	if journal {
		file = "journal"
	}
	w.proc(e.Program, now).does(Did{What: DidWipe, File: file, At: now.Unix()})
}

// visit notes who is connected to a watched port.
func (w *Watch) visit(e ebpf.GuardEvent, now time.Time) {
	if e.A == 1 {
		w.visitors = append(w.visitors, visitor{addr: e.Addr, port: e.Port, door: e.LPort, opened: now, there: now})
		if len(w.visitors) > maxVisitors {
			w.visitors = slices.Delete(w.visitors, 0, len(w.visitors)-maxVisitors)
		}
		return
	}
	for i := len(w.visitors) - 1; i >= 0; i-- {
		v := &w.visitors[i]
		if v.addr == e.Addr && v.port == e.Port && v.door == e.LPort && v.closed.IsZero() {
			v.closed, v.sent = now, e.FileIno
			return
		}
	}
}

// left closes the visits whose connection isn't open any more: the kernel's word of their end can
// be lost. open is nil when that can't be known, and before is when it was looked at.
func (w *Watch) left(open map[visit]bool, before time.Time) {
	if open == nil {
		return
	}
	for i := range w.visitors {
		v := &w.visitors[i]
		switch {
		case !v.closed.IsZero() || v.opened.After(before):
		case open[visit{v.addr, v.port, v.door}]:
			v.there = before
		default:
			v.closed, v.sent = v.there, anOrder // how much came isn't known
		}
	}
}

// Made answers which outside address was connected to one of the machine's watched ports when
// something was made there, and sent enough for an order.
func (w *Watch) Made(at time.Time) *who.From {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.made(at)
}

func (w *Watch) made(at time.Time) *who.From {
	for i := len(w.visitors) - 1; i >= 0; i-- {
		v := w.visitors[i]
		// Docker tells the time in whole seconds, and answers the one who asked when the thing is made.
		if w.Own.Outside(v.addr) && !v.opened.After(at.Add(2*time.Second)) && (v.closed.IsZero() || !v.closed.Before(at) && v.sent >= anOrder) {
			return &who.From{Addr: v.addr.String(), Port: v.door}
		}
	}
	return nil
}

// SetDoors says at which of the machine's ports the visitors matter: those that take orders from
// anyone.
func (w *Watch) SetDoors(ports []uint16) {
	w.mu.Lock()
	same := slices.Equal(w.doors, ports)
	w.doors = slices.Clone(ports)
	w.mu.Unlock()
	if !same && w.Kernel != nil {
		_ = w.Kernel.SetDoors(ports)
	}
}

// place names a cgroup, and remembers it after it is gone.
func (w *Watch) place(cgroup uint64, pid uint32) {
	if w.Place == nil || cgroup == 0 {
		return
	}
	w.mu.Lock()
	w.begin()
	sure := w.places[cgroup].sure
	w.mu.Unlock()
	if sure {
		return
	}
	at, sure := w.Place(cgroup, pid)
	if at.Kind == "" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.places) >= maxPlaces {
		clear(w.places)
	}
	w.places[cgroup] = placed{at, sure}
}

// passing are names of files that are made to be renamed: sed -i's, mktemp's.
var passing = regexp.MustCompile(`^(sed\w{6}|\.?tmp\S*|\S+\.tmp|\.?\w{6,12})$`)

// wrote answers who wrote a file of the machine within the minutes before it was found: the one
// program that opened it to write, or one made on the way to it (passwd+, .passwd.swp), or one with
// a passing name that is gone from its folder. nil when that wasn't seen, or when more than one did.
func (w *Watch) wrote(file string, folder uint64, gone func(name string) bool, found time.Time) *who.By {
	w.mu.Lock()
	defer w.mu.Unlock()
	var last [3]*write // of the file itself, of one with its name in its own, of a passing one
	var many [3]bool
	for i := range w.writes {
		o := &w.writes[i]
		if o.folder != folder || o.at.After(found.Add(5*time.Second)) || found.Sub(o.at) > lookback {
			continue
		}
		near := 0
		switch {
		case o.file == file || len(file) > ebpf.GuardNameLen && o.file == file[:ebpf.GuardNameLen]:
		case len(file) > 3 && strings.Contains(o.file, file):
			near = 1
		case passing.MatchString(o.file) && gone(o.file):
			near = 2
		default:
			continue
		}
		if l := last[near]; l != nil && (l.by.Path() != o.by.Path() || l.by.Cgroup != o.by.Cgroup) {
			many[near] = true
		}
		last[near] = o
	}
	for near, o := range last {
		switch {
		case o == nil:
			continue
		case many[near]:
			return nil
		}
		at, _ := w.where(o.by)
		return &who.By{Path: w.shown(o.by), Where: at, From: w.from(o.by, "")}
	}
	return nil
}

// from is the login that started a program, or the job or unit that names its file.
func (w *Watch) from(p ebpf.Program, file string) *who.From {
	if s := w.sessions[p.Session]; s != nil && p.Session != noSession {
		// Once a look: a long log is read over several.
		if now := w.now(); s.addr == "" && s.asked < 15 && w.Login != nil && !now.Equal(s.askedAt) {
			s.asked, s.askedAt = s.asked+1, now
			s.user, s.addr, _ = w.Login(s.pids, s.at)
		}
		if s.addr != "" {
			return &who.From{User: s.user, Addr: s.addr}
		}
	}
	if file != "" && w.Named != nil {
		if job, unit := w.Named(file); job != "" || unit != "" {
			return &who.From{Job: job, Unit: unit}
		}
	}
	return nil
}

// forget drops what is over and was never told, and with force also the oldest of the rest.
func (w *Watch) forget(now time.Time, after time.Duration) {
	for id, p := range w.procs {
		limit := after
		if p.told {
			limit = keep
		}
		if !p.ended.IsZero() && now.Sub(p.ended) > limit {
			delete(w.procs, id)
		}
	}
	if len(w.procs) < maxProcs {
		return
	}
	for id, p := range w.procs { // a flood: what nobody was told about goes first
		if !p.told && p.tied == nil {
			delete(w.procs, id)
		}
	}
	if len(w.procs) >= maxProcs {
		clear(w.procs)
	}
}
