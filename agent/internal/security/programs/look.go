// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"errors"
	"io/fs"
	"log/slog"
	"math"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// The parts of a look, in Security's report (Report.Looked).
const (
	PartPrograms = "programs"
	PartReads    = "reads"
	PartWipes    = "wipes"
	PartEscapes  = "escapes"
	PartHidden   = "hidden"
	PartPools    = "pools"
	PartTor      = "tor"
)

// Why a part couldn't be looked at.
const (
	ok = "ok"
	// whyNoEBPF: the agent can't use eBPF here, so it doesn't see programs start or connect.
	whyNoEBPF = "no-ebpf"
	// whySwept: without eBPF, programs are looked at once a minute through /proc.
	whySwept = "swept"
	// whyStarted: only programs that started while the agent ran are seen (a node with ARM and a
	// Linux below 6.4).
	whyStarted = "started"
	// whyKernel: this Linux doesn't show it (on ARM it needs 6.4).
	whyKernel = "kernel"
	whyPartly = "partly"
	// whyList: the list wasn't fetched yet, or is too old to mean anything.
	whyList = "list-missing"
	// whyNoNames: DNS answers can't be read, and a pool is known by its name.
	whyNoNames = "no-names"
	whyDenied  = "denied"
	// whyBusy: so much happened at once that the kernel dropped some of it.
	whyBusy = "busy"
)

// missedBy are the parts that miss something when an event of a kind is dropped.
var missedBy = map[ebpf.GuardKind][]string{
	ebpf.GuardStart: {PartPrograms}, ebpf.GuardConnect: {PartPrograms}, ebpf.GuardScan: {PartPrograms},
	ebpf.GuardMark: {PartPools, PartTor, PartPrograms}, ebpf.GuardRead: {PartReads},
	ebpf.GuardDeleted: {PartWipes}, ebpf.GuardEmptied: {PartWipes}, ebpf.GuardEntered: {PartEscapes},
}

// Look goes through all processes and answers what is out of place, with how much could be seen.
func (w *Watch) Look() ([]Program, map[string]string) {
	now := w.now()
	looked := map[string]string{PartPrograms: ok, PartReads: ok, PartWipes: ok, PartEscapes: ok, PartPools: ok, PartTor: ok}
	w.homes(now)
	w.files(looked)
	all, complete, seen := w.all(looked)
	threads := make([]string, len(all))
	for i := range all {
		l := &all[i]
		if l.Any(odd) || l.Has(ebpf.ProgSocket|ebpf.ProgShell) {
			w.place(l.Cgroup, l.PID)
		}
		threads[i] = pretends(l.Comm, w.first(l.PID, l.Comm)) // here: a stuck process can hold this up
	}
	w.unsure()
	open := w.visits()
	w.relist(now)
	w.mu.Lock()
	defer w.mu.Unlock()
	w.begin()
	w.left(open, now)
	w.sweep(all, threads, complete, now)
	if complete && looked[PartHidden] == ok && !w.unlisted(all, seen, now) {
		looked[PartHidden] = whyDenied
	}
	w.scans(now)
	w.lists.states(now, looked)
	if w.NoNames {
		looked[PartPools] = whyNoNames
	}
	if w.Kernel == nil || w.deaf {
		for _, p := range []string{PartReads, PartWipes, PartEscapes, PartPools, PartTor} {
			looked[p] = whyNoEBPF
		}
		if looked[PartPrograms] == ok {
			looked[PartPrograms] = whySwept
		}
	} else {
		w.missed(now, looked)
	}
	w.forget(now, brief)
	for id, s := range w.sessions {
		if now.Sub(s.at) > 30*24*time.Hour {
			delete(w.sessions, id)
		}
	}
	for id, runs := range w.installs {
		if now.Sub(runs[len(runs)-1].to) > 30*keep {
			delete(w.installs, id)
		}
	}
	w.visitors = slices.DeleteFunc(w.visitors, func(v visitor) bool { return !v.closed.IsZero() && now.Sub(v.closed) > time.Hour })
	return w.report(now), looked
}

// missed says which parts of the look aren't whole because the kernel dropped events: more came in
// a second than are told, or there was no room. It stays said for a while.
func (w *Watch) missed(now time.Time, looked map[string]string) {
	lost := w.Kernel.Lost()
	for kind, n := range lost {
		if n > w.lost[kind] {
			for _, part := range missedBy[kind] {
				if w.busy[part].IsZero() {
					slog.Warn("more happened at once than the agent looks at: Security says so", "part", part)
				}
				w.busy[part] = now
			}
		}
	}
	w.lost = lost
	for part, at := range w.busy {
		switch {
		case now.Sub(at) >= soon:
			delete(w.busy, part)
		case looked[part] == ok || looked[part] == whyPartly:
			looked[part] = whyBusy
		}
	}
}

// unsure asks again for the places that weren't known when a program was seen: Docker's list and
// the node's pods are read a little later than a container starts.
func (w *Watch) unsure() {
	w.mu.Lock()
	ask := map[uint64]uint32{}
	for _, p := range w.procs {
		if !p.placed && !w.places[p.Cgroup].sure {
			ask[p.Cgroup] = p.PID
		}
	}
	w.mu.Unlock()
	for cgroup, pid := range ask {
		w.place(cgroup, pid)
	}
	w.mu.Lock()
	now := w.now()
	for _, p := range w.procs {
		w.locate(p, now)
	}
	w.mu.Unlock()
}

// all asks about every process, the best way this machine has. complete says that every process
// was seen, so one that isn't there is over; listed are the numbers /proc shows.
func (w *Watch) all(looked map[string]string) (list []ebpf.Looked, complete bool, listed []uint32) {
	pids, denied := w.pids()
	if w.Kernel != nil && w.Can.All {
		if list, err := w.Kernel.All(); err == nil {
			if looked[PartHidden] = ok; denied != nil {
				looked[PartHidden] = whyDenied
			}
			return list, true, pids
		}
		looked[PartHidden] = whyKernel
	}
	if denied != nil {
		looked[PartPrograms] = whyDenied
		return nil, false, nil
	}
	if w.Kernel != nil && w.Can.Look {
		for _, pid := range pids {
			if l, there := w.Kernel.Ask(func() error { _, err := w.stat(pid); return err }); there && l.PID == pid && l.Ino != 0 { // the kernel's own have no program
				list = append(list, l)
			}
		}
		return list, true, pids
	}
	// This agent may look at itself anywhere: only others say that it may look at all of them.
	own, _ := os.Readlink(filepath.Join(w.Proc, "self"))
	others, refused := 0, 0
	for _, pid := range pids {
		switch l, there, err := w.ask(pid); {
		case there:
			list = append(list, l)
			if strconv.FormatUint(uint64(pid), 10) != own {
				others++
			}
		case errors.Is(err, fs.ErrPermission):
			refused++
		}
	}
	complete = others > 0 && refused == 0
	switch {
	case complete && w.Kernel == nil:
		looked[PartPrograms] = whySwept
	case complete:
	case w.Kernel == nil:
		looked[PartPrograms] = whyNoEBPF
	default:
		looked[PartPrograms] = whyStarted
	}
	return list, complete, pids
}

const odd = ebpf.ProgTemp | ebpf.ProgMemory | ebpf.ProgGone | ebpf.ProgMiner | ebpf.ProgScanner | ebpf.ProgUpper

// sweep takes what every process is now: what runs goes on, what isn't there is over.
// threads are the kernel's threads they pretend to be.
func (w *Watch) sweep(all []ebpf.Looked, threads []string, complete bool, now time.Time) {
	minutes := now.Sub(w.swept)
	if w.swept.IsZero() {
		minutes = 0
	}
	here := map[procID]bool{}
	for i := range all {
		l := &all[i]
		id := procID{l.PID, l.Start, l.Ino}
		here[id] = true
		if l.Has(ebpf.ProgPackages) { // a long one: its start was told once
			w.installing(l.Cgroup, now)
		}
		p, thread := w.procs[id], threads[i]
		tied := l.Has(ebpf.ProgSocket | ebpf.ProgShell)
		listed := slices.ContainsFunc(l.Conns, func(c ebpf.Conn) bool {
			what, _ := w.lists.what(l.Cgroup, c.Addr, c.Port)
			return what != "" && what != ToCloud
		})
		if p == nil && !l.Any(odd) && thread == "" && !tied && !listed {
			continue
		}
		p = w.proc(l.Program, now)
		p.seen = now
		if thread != "" {
			p.kernel = thread
		}
		if tied && p.tied == nil {
			for _, c := range l.Conns { // which one it is tied to is its first
				p.tie(c.Addr, c.Port, w.inbound(c.LPort))
				break
			}
		}
		for _, t := range p.to {
			t.Open = false
		}
		for _, c := range l.Conns {
			if c.Established {
				w.connected(p, c.Addr, c.Port, true, now)
			}
		}
		w.cpu(p, now, minutes)
	}
	for id, p := range w.procs {
		// One that started after the list was asked for isn't in it.
		if here[id] || !p.ended.IsZero() || p.first.After(now) {
			continue
		}
		if !complete && p.stamp != "" && p.stamp == w.stamp(p.PID) {
			p.seen = now
			w.cpu(p, now, minutes)
			continue
		}
		p.ended, p.cpu = now, 0
		for _, t := range p.to {
			t.Open = false
		}
	}
	w.swept = now
}

// cpu reads how much a process uses.
func (w *Watch) cpu(p *proc, now time.Time, since time.Duration) {
	ticks, there := w.ticks(p.PID)
	if !there {
		return
	}
	if since > 0 && p.ticks > 0 && ticks >= p.ticks {
		p.cpu = float64(ticks-p.ticks) / hertz / since.Seconds()
	}
	p.ticks = ticks
	if age := now.Sub(p.begun); age >= soon {
		p.hot = float64(ticks)/hertz >= 0.9*age.Seconds()
	}
}

// unlisted finds what the kernel has and /proc doesn't show. Three looks in a row: a process that
// starts or ends between the two lists is missing in one of them. When many are missing it is this
// agent that isn't shown them (a /proc mounted with hidepid): that is no answer.
func (w *Watch) unlisted(all []ebpf.Looked, listed []uint32, now time.Time) (answered bool) {
	shown := make(map[uint32]bool, len(listed))
	for _, pid := range listed {
		shown[pid] = true
	}
	covered := w.covered()
	next := map[uint32]int{}
	for i := range all {
		l := &all[i]
		if !shown[l.PID] || covered[l.PID] {
			next[l.PID] = w.missing[l.PID] + 1
		}
	}
	if len(next) > 10 && len(next)*10 > len(all) {
		w.missing = nil
		return false
	}
	for i := range all {
		if l := &all[i]; next[l.PID] >= 3 {
			w.proc(l.Program, now).hidden = true
		}
	}
	w.missing = next
	return true
}

// scans adds how many addresses the programs that try many tried.
func (w *Watch) scans(now time.Time) {
	if w.Kernel == nil {
		return
	}
	list := w.Kernel.Scans()
	for _, p := range w.procs {
		for i := range p.did {
			d := &p.did[i]
			if d.What != DidScan {
				continue
			}
			answered := 0
			for _, s := range list {
				if s.Cgroup == p.Cgroup && s.Port == d.Port {
					d.N, answered = max(d.N, s.Tried), max(answered, s.Answered)
				}
			}
			if answered*2 >= d.N { // most of them answer: it is at work, not trying doors
				d.What = ""
			}
		}
		p.did = slices.DeleteFunc(p.did, func(d Did) bool { return d.What == "" })
	}
}

// is says what is odd about a process, and whether that counts now.
func (w *Watch) is(p *proc) (is []string, counts, strong bool) {
	long := p.seen.Sub(p.begun) >= alive // seen running then: when it ended isn't known to the second
	if p.place.Kind == who.Build {
		long = false // an image's build runs what it just made, wherever it likes
	}
	name := ""
	if len(p.Names) > 0 {
		name = p.Names[0]
	}
	add := func(what string, when, sure bool) {
		is, counts, strong = append(is, what), counts || when, strong || when && sure
	}
	if p.Has(ebpf.ProgTemp) {
		add(IsTemp, long, false)
		if dotted(p.Path()) {
			add(IsDot, false, false)
		}
	}
	if p.fresh && (p.Has(ebpf.ProgTemp) || !w.there(p)) {
		add(IsGone, long, false)
	}
	if p.Has(ebpf.ProgMemory) {
		if ownMemory.MatchString(name) {
			add(IsRuntime, long, false)
		} else {
			add(IsMemory, long, true)
		}
	}
	if p.Has(ebpf.ProgUpper) && p.place.Boxed() && !w.installed(p) { // a machine can be a container too: then all of it may be newer than its image
		add(IsNew, long, false)
	}
	if p.Has(ebpf.ProgMiner) {
		add(IsMiner, long, true)
	}
	if p.Has(ebpf.ProgScanner) {
		add(IsScanner, true, false)
	}
	if p.kernel != "" {
		add(IsKernel, long, true)
	}
	if p.hidden {
		add(IsHidden, true, true)
	}
	if p.tied != nil && !w.helped(p) {
		add(IsTied, true, true)
	}
	if w.serves(p) {
		add(IsServer, true, false)
	}
	if p.tty {
		add(IsConsole, true, false)
	}
	for _, d := range p.did {
		if p.tells(d) {
			counts, strong = true, strong || d.What == DidLeave || d.What == DidScan
		}
	}
	for _, t := range p.to {
		if t.What != "" && p.asks(t) {
			counts, strong = true, strong || t.What == ToPool
		}
	}
	return is, counts, strong
}

// instance is a unit that systemd starts for one connection (Accept=yes): sshd@7-198.51.100.9:22-….
var instance = regexp.MustCompile(`@[0-9]+-`)

// helped says whether a shell has a visitor's connection because the program that started it gives
// it one: that is what inetd is for. systemd does it only in a unit made for that connection, and
// where whoever started the shell is over, such a unit is all there is to ask.
func (w *Watch) helped(p *proc) bool {
	if !p.tied.In {
		return false
	}
	if len(p.Up) == 0 || p.Up[0].Exe == "systemd" {
		return instance.MatchString(w.places[p.Cgroup].Name)
	}
	return helpers[p.Up[0].Exe]
}

// tells says whether what a program did counts: only one in a container can step out of it.
func (p *proc) tells(d Did) bool { return d.What != DidLeave || p.place.Boxed() }

// asks says whether a connection counts: a machine asks the cloud for its own keys, a container
// asks for the machine's.
func (p *proc) asks(t *To) bool { return t.What != ToCloud || p.place.Boxed() }

// usualDots are hidden names that ordinary tools give their temporary folders: an AppImage's own
// mount, and what every program written in Rust makes by default.
var usualDots = regexp.MustCompile(`^\.(mount_.*|tmp[A-Za-z0-9]{6})$`)

// dotted says whether a program or its folder has a name that ls doesn't show, below the
// temporary folder.
func dotted(file string) bool {
	for part := range strings.SplitSeq(file, "/") {
		if len(part) > 1 && part[0] == '.' && !usualDots.MatchString(part) {
			return true
		}
	}
	return false
}

// installed says whether the program's file came while a package manager was at work in its
// container, and lies where packages go. That one ran there is no answer: the start script of
// nginx's image asks it about a file. How a file came that is older than the agent's watch nobody
// can say, and what was odd about it then was told by the agent before.
func (w *Watch) installed(p *proc) bool {
	at := time.Unix(p.Changed, 0)
	if p.Has(ebpf.ProgTemp) || len(p.Names) == 0 || p.Changed >= w.watched.Since && !slices.ContainsFunc(w.installs[p.Cgroup], func(r span) bool {
		return !at.Before(r.from.Add(-5*time.Second)) && !at.After(r.to.Add(brief))
	}) {
		return false
	}
	switch p.Names[len(p.Names)-1] {
	case "usr", "bin", "sbin", "lib", "lib64", "opt", "nix":
		return p.Depth <= len(p.Names)
	}
	return false
}

// report groups the equal ones, and tells those that count: the strong first, then the newest.
func (w *Watch) report(now time.Time) []Program {
	type row struct {
		Program
		strong bool
		last   time.Time
		cpu    float64
		hot    bool
		over   time.Time
	}
	rows := map[string]*row{}
	// The strong ones first: what they started counts because of them.
	of := map[uint32][]*proc{}
	tellable := map[*proc][]string{}
	sure := map[*proc]bool{}
	for _, p := range w.procs {
		// A container that just started has its name by the next look, and until then it is nobody's.
		if p.place == (who.Place{Kind: who.Container}) && now.Sub(p.first) <= christened {
			continue
		}
		if is, counts, strong := w.is(p); counts {
			tellable[p], sure[p] = is, strong
			if strong {
				of[p.PID] = append(of[p.PID], p)
			}
		}
	}
	// Numbers are used again: a parent was there when its child began.
	parent := func(p *proc) string {
		for _, u := range p.Up {
			for _, o := range of[u.PID] {
				if u.PID != 0 && u.PID != p.PID && !o.begun.After(p.begun.Add(time.Second)) && (o.ended.IsZero() || !o.ended.Before(p.begun)) {
					return w.shown(o.Program)
				}
			}
		}
		return ""
	}
	for _, p := range w.procs {
		if _, there := tellable[p]; !there {
			if is, _, _ := w.is(p); len(is) > 0 && parent(p) != "" {
				tellable[p] = is
			}
		}
	}
	for p, is := range tellable {
		p.told = true
		q := Program{Path: w.shown(p.Program), Is: is, Where: p.place, Root: p.UID == 0, Since: p.begun.Unix(), Of: parent(p), Tied: p.tied}
		if q.Is == nil {
			q.Is = []string{}
		}
		if len(p.Up) > 0 {
			q.By, _, _ = strings.Cut(tell(p.Up[0].Exe), ":") // memfd:<whatever it called itself>
		}
		if p.Has(ebpf.ProgMemory) {
			q.Path = "" // it has none
		}
		if q.From = w.from(p.Program, p.Path()); q.From == nil {
			q.From = p.made
		}
		if q.Of == q.Path {
			q.Of = ""
		}
		key := strings.Join([]string{q.Path, q.Where.Key(), q.By, q.Of, strings.Join(is, " ")}, "\x01")
		if q.From != nil {
			key += "\x01" + q.From.User + "\x01" + q.From.Addr
		}
		if q.Tied != nil {
			key += "\x01" + q.Tied.Addr
		}
		r := rows[key]
		if r == nil {
			r = &row{Program: q, over: p.ended}
			rows[key] = r
		}
		r.strong = r.strong || sure[p]
		r.Since = min(r.Since, q.Since)
		if p.begun.After(r.last) {
			r.last = p.begun
		}
		if p.ended.IsZero() || r.over.IsZero() {
			r.over = time.Time{}
		} else if p.ended.After(r.over) {
			r.over = p.ended
		}
		r.cpu += p.cpu
		r.hot = r.hot || p.hot && p.ended.IsZero()
		for _, t := range p.to {
			if p.asks(t) {
				r.to(*t)
			}
		}
		for _, d := range p.did {
			if p.tells(d) {
				r.did(d)
			}
		}
	}
	out := make([]*row, 0, len(rows))
	for _, r := range rows {
		if !r.over.IsZero() {
			r.Ended = r.over.Unix()
		} else {
			r.CPU, r.Hot = int(math.Round(r.cpu*10))*10, r.hot
		}
		sort.Slice(r.To, func(i, j int) bool {
			a, b := r.To[i], r.To[j]
			if (a.What == "") != (b.What == "") {
				return a.What != ""
			}
			if a.Open != b.Open {
				return a.Open
			}
			return a.Addr < b.Addr || a.Addr == b.Addr && a.Port < b.Port
		})
		r.To = r.To[:min(len(r.To), maxTo)]
		sort.Slice(r.Did, func(i, j int) bool {
			a, b := r.Did[i], r.Did[j]
			return a.What+a.File < b.What+b.File || a.What+a.File == b.What+b.File && a.Port < b.Port
		})
		r.Did = r.Did[:min(len(r.Did), maxDid)]
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		switch {
		case a.strong != b.strong:
			return a.strong
		case (a.Ended == 0) != (b.Ended == 0):
			return a.Ended == 0
		case !a.last.Equal(b.last):
			return a.last.After(b.last)
		}
		return a.Path < b.Path
	})
	told := make([]Program, 0, min(len(out), MaxPrograms))
	for _, r := range out[:min(len(out), MaxPrograms)] {
		told = append(told, r.Program)
	}
	// In an order that stays, so that a report changes only when something did.
	sort.Slice(told, func(i, j int) bool {
		a, b := told[i], told[j]
		if a.Path != b.Path {
			return a.Path < b.Path
		}
		if k, l := a.Where.Key(), b.Where.Key(); k != l {
			return k < l
		}
		return a.Since < b.Since || a.Since == b.Since && a.By < b.By
	})
	return told
}

func (p *Program) to(t To) {
	for i := range p.To {
		o := &p.To[i]
		if o.Addr == t.Addr && o.Port == t.Port {
			o.Open, o.At = o.Open || t.Open, min(o.At, t.At)
			return
		}
	}
	p.To = append(p.To, t)
}

func (p *Program) did(d Did) {
	for i := range p.Did {
		o := &p.Did[i]
		if o.What == d.What && o.File == d.File && o.Port == d.Port {
			o.At, o.N = max(o.At, d.At), max(o.N, d.N)
			return
		}
	}
	p.Did = append(p.Did, d)
}

// there says whether the machine has a file at the program's path again: an upgrade put a new one
// in the old one's place. A container's files aren't looked at. Where the path isn't known whole
// nobody can say that the file is gone.
func (w *Watch) there(p *proc) bool {
	if p.Cut() || slices.ContainsFunc(p.Names, func(n string) bool { return len(n) >= ebpf.GuardNameLen }) {
		return true
	}
	if p.place.Boxed() || w.Root == "" {
		return false
	}
	return exists(path.Join(w.Root, p.Path()))
}
