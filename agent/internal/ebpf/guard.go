// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package ebpf

import (
	"cmp"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/netip"
	"os"
	"runtime"
	"slices"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/cilium/ebpf"
	"github.com/cilium/ebpf/link"
	"github.com/cilium/ebpf/ringbuf"
	"golang.org/x/sys/unix"
)

// Guard sees what could be a break-in (guard.bpf.c, ADR-355): programs that start where none
// should, whom they talk to, and what they touch.
type Guard struct {
	// Can is what this kernel lets it see.
	Can GuardCan

	maps  map[string]*ebpf.Map
	colls []*ebpf.Collection
	links []link.Link
	rd    *ringbuf.Reader

	tasks  *link.Iter
	asks   chan ask
	done   chan struct{}
	close  sync.Once
	confMu sync.Mutex
	mu     sync.Mutex
	marks  map[uint8]map[guardMarkKey]bool
	files  map[guardFileKey]uint8
	doors  map[uint16]bool
}

type ask struct {
	read func() error
	to   chan<- *guardGuardLooked
}

// StartGuard loads and attaches the programs; Begin lets their events come. An error means none of
// it can be seen here; what only some kernels have is in Can. On a node, where the agent has a pid namespace of its own, it
// is asked about one process at a time (Ask); elsewhere about all of them (All).
func StartGuard(node bool) (*Guard, error) {
	spec, err := loadGuard()
	if err != nil {
		return nil, err
	}
	g := &Guard{maps: map[string]*ebpf.Map{}, done: make(chan struct{}), asks: make(chan ask),
		marks: map[uint8]map[guardMarkKey]bool{}, files: map[guardFileKey]uint8{}, doors: map[uint16]bool{}}
	if err := g.attach(spec, "on_start", "on_socket"); err != nil {
		g.Close()
		return nil, err
	}
	optional := func(names ...string) bool {
		err := g.attach(spec, names...)
		if err != nil && g.Can.Why == "" {
			g.Can.Why = err.Error()
		}
		return err == nil
	}
	g.Can.Files = optional("on_open")
	g.Can.Logs = optional("on_unlink", "on_truncate")
	if g.Can.Logs {
		_ = g.attach(spec, "on_ftruncate") // a hook of its own since 6.2
	}
	g.Can.Enter = optional("on_enter")
	if g.rd, err = ringbuf.NewReader(g.maps["events"]); err != nil {
		g.Close()
		return nil, err
	}
	if !node {
		if err := g.iterate(spec); err == nil {
			_, err = g.All() // from now on the programs know which pid namespace is meant
			g.Can.All = err == nil
		} else if g.Can.Why == "" {
			g.Can.Why = err.Error()
		}
		return g, nil
	}
	if optional("on_look") {
		ready := make(chan error, 1)
		go g.answer(ready)
		if err := <-ready; err == nil {
			g.Can.Look = true
		} else if g.Can.Why == "" {
			g.Can.Why = err.Error()
		}
	}
	return g, nil
}

// attach loads some of the programs, with the maps that are there already, and attaches them.
func (g *Guard) attach(spec *ebpf.CollectionSpec, names ...string) error {
	progs := map[string]*ebpf.ProgramSpec{}
	for _, n := range names {
		progs[n] = spec.Programs[n]
	}
	coll, err := ebpf.NewCollectionWithOptions(&ebpf.CollectionSpec{Maps: spec.Maps, Programs: progs, Types: spec.Types},
		ebpf.CollectionOptions{MapReplacements: g.maps})
	if err != nil {
		return explain(err)
	}
	links := make([]link.Link, 0, len(names))
	for _, n := range names {
		l, err := link.AttachTracing(link.TracingOptions{Program: coll.Programs[n]})
		if err != nil {
			for _, l := range links {
				_ = l.Close()
			}
			coll.Close()
			return explain(fmt.Errorf("attach %s: %w", n, err))
		}
		links = append(links, l)
	}
	if len(g.maps) == 0 {
		for n, m := range coll.Maps {
			g.maps[n] = m
		}
	}
	g.colls, g.links = append(g.colls, coll), append(g.links, links...)
	return nil
}

// Read calls handle for every event, until Close.
func (g *Guard) Read(handle func(GuardEvent)) error {
	var rec ringbuf.Record
	for {
		if err := g.rd.ReadInto(&rec); err != nil {
			if errors.Is(err, ringbuf.ErrClosed) {
				return nil
			}
			return err
		}
		if len(rec.RawSample) < int(unsafe.Sizeof(guardGuardEvent{})) {
			continue
		}
		var raw guardGuardEvent
		if _, err := binary.Decode(rec.RawSample, binary.LittleEndian, &raw); err != nil {
			continue
		}
		handle(decodeGuard(&raw))
	}
}

func decodeGuard(raw *guardGuardEvent) GuardEvent {
	return GuardEvent{Kind: GuardKind(raw.Kind), Program: programOf(raw), A: raw.A,
		Addr: netip.AddrFrom16(raw.Addr).Unmap(), Port: raw.Port, LPort: raw.Lport,
		File: cString(raw.File[:]), FileIno: raw.FileIno}
}

func programOf(raw *guardGuardEvent) Program {
	p := Program{PID: raw.Tgid, UID: raw.Uid, Session: raw.Session, Cgroup: raw.Cgroup,
		Start: time.Duration(raw.StartNs), Ino: raw.Ino, Dev: raw.Dev, Flags: raw.Flags, Changed: int64(raw.Changed), //nolint:gosec // nanoseconds since boot
		Comm: cString(raw.Comm[:]), Depth: int(raw.Names)}
	for i := 0; i < min(p.Depth, len(raw.Name)); i++ {
		p.Names = append(p.Names, cString(raw.Name[i][:]))
	}
	for _, u := range raw.Up {
		if u.Pid == 0 && u.Exe[0] == 0 {
			break
		}
		p.Up = append(p.Up, Up{PID: u.Pid, Exe: cString(u.Exe[:])})
	}
	return p
}

// answer asks the kernel about processes, on one thread: the kernel answers that one only.
func (g *Guard) answer(ready chan<- error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	var st syscall.Stat_t
	if err := syscall.Stat("/proc/self/ns/pid", &st); err != nil {
		ready <- err
		return
	}
	if err := g.tell(func(c *guardGuardConf) {
		c.Tid, c.PidNs = uint32(unix.Gettid()), uint32(st.Ino) //nolint:gosec // a thread's id and a namespace's number
	}); err != nil {
		ready <- err
		return
	}
	look := func(read func() error) *guardGuardLooked {
		if read() != nil {
			return nil
		}
		var l guardGuardLooked
		if err := g.maps["looked"].Lookup(uint32(0), &l); err != nil {
			return nil
		}
		return &l
	}
	own := look(func() error { _, err := os.ReadFile("/proc/self/stat"); return err })
	if own == nil || own.E.Tgid != uint32(os.Getpid()) { //nolint:gosec // a pid
		ready <- errors.New("the kernel didn't answer about the agent itself")
		return
	}
	ready <- nil
	for {
		select {
		case a := <-g.asks:
			a.to <- look(a.read)
		case <-g.done:
			return
		}
	}
}

// Ask tells what a process is; read must read its /proc/<pid>/stat, and the caller compares the
// answer's PID with the one it asked for.
func (g *Guard) Ask(read func() error) (Looked, bool) {
	if !g.Can.Look {
		return Looked{}, false
	}
	to := make(chan *guardGuardLooked, 1)
	select {
	case g.asks <- ask{read: read, to: to}:
	case <-g.done:
		return Looked{}, false
	}
	raw := <-to
	if raw == nil {
		return Looked{}, false
	}
	return decodeLooked(raw), true
}

func decodeLooked(raw *guardGuardLooked) Looked {
	l := Looked{Program: programOf(&raw.E), MntNS: raw.MntNs}
	for i := 0; i < min(int(raw.Conns), len(raw.Conn)); i++ {
		c := raw.Conn[i]
		l.Conns = append(l.Conns, Conn{Addr: netip.AddrFrom16(c.Addr).Unmap(), Port: c.Port, LPort: c.Lport, Established: c.State == 1})
	}
	return l
}

// iterate loads the program that goes through the kernel's own list of processes.
func (g *Guard) iterate(spec *ebpf.CollectionSpec) error {
	coll, err := ebpf.NewCollectionWithOptions(&ebpf.CollectionSpec{Maps: spec.Maps, Types: spec.Types,
		Programs: map[string]*ebpf.ProgramSpec{"each_task": spec.Programs["each_task"]}}, ebpf.CollectionOptions{MapReplacements: g.maps})
	if err != nil {
		return explain(err)
	}
	g.colls = append(g.colls, coll)
	if g.tasks, err = link.AttachIter(link.IterOptions{Program: coll.Programs["each_task"]}); err != nil {
		return explain(err)
	}
	return nil
}

// All tells about every process of the machine, from the kernel's own list, whatever /proc shows.
func (g *Guard) All() ([]Looked, error) {
	if g.tasks == nil {
		return nil, errors.ErrUnsupported
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	r, err := g.tasks.Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()
	b, err := io.ReadAll(r)
	if err != nil {
		return nil, err
	}
	var raw guardGuardLooked
	size := binary.Size(raw)
	out := make([]Looked, 0, len(b)/size)
	for ; len(b) >= size; b = b[size:] {
		if _, err := binary.Decode(b, binary.LittleEndian, &raw); err != nil {
			return nil, err
		}
		out = append(out, decodeLooked(&raw))
	}
	return out, nil
}

// tell changes what the programs are told. The kernel's own word in it (level) isn't the agent's.
func (g *Guard) tell(change func(*guardGuardConf)) error {
	g.confMu.Lock()
	defer g.confMu.Unlock()
	var c guardGuardConf
	if err := g.maps["conf"].Lookup(uint32(0), &c); err != nil {
		return err
	}
	change(&c)
	return g.maps["conf"].Put(uint32(0), &c)
}

// key16 is a name as the kernel's maps hold it; false for one they can't.
func key16(name string) (k [16]byte, ok bool) {
	return k, copy(k[:15], name) == len(name) && name != ""
}

// SetNames tells the names of programs, once, before the first event matters.
func (g *Guard) SetNames(names map[string]NameKind) error { return putNames(g.maps["programs"], names) }

// SetFolders tells the names of the folders whose changes matter, each with a number.
func (g *Guard) SetFolders(names map[string]uint8) error { return putNames(g.maps["folders"], names) }

// SetLogs tells the names of the system's logs.
func (g *Guard) SetLogs(names []string) error {
	m := map[string]uint8{}
	for _, n := range names {
		m[n] = 1
	}
	return putNames(g.maps["logs"], m)
}

func putNames[V ~uint8](m *ebpf.Map, names map[string]V) error {
	for n, v := range names {
		k, ok := key16(n)
		if !ok {
			return fmt.Errorf("the name %q is longer than 15 characters", n)
		}
		if err := m.Put(k, uint8(v)); err != nil {
			return err
		}
	}
	return nil
}

// SetSecrets says which files hold passwords and keys, each with the number of its kind; those
// not named any more are forgotten. Where there is no room for all of them the lowest kinds go
// first, and the error says so.
func (g *Guard) SetSecrets(files map[FileID]uint8) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	next := make(map[guardFileKey]uint8, len(files))
	for f, kind := range files {
		next[guardFileKey{Ino: f.Ino, Name: word(f.Name)}] = kind
	}
	for k := range g.files {
		if _, still := next[k]; !still {
			_ = g.maps["secrets"].Delete(k)
			delete(g.files, k)
		}
	}
	keys := slices.SortedFunc(maps.Keys(next), func(a, b guardFileKey) int {
		return cmp.Or(cmp.Compare(next[a], next[b]), cmp.Compare(a.Ino, b.Ino))
	})
	var full error
	for _, k := range keys {
		if g.files[k] == next[k] {
			continue
		}
		if err := g.maps["secrets"].Put(k, next[k]); err != nil {
			full = err
			continue
		}
		g.files[k] = next[k]
	}
	return full
}

// word is a name's first 7 letters as the kernel program compares them.
func word(name string) uint64 {
	var b [8]byte
	copy(b[:7], name)
	return binary.LittleEndian.Uint64(b[:])
}

// SetMarks replaces the addresses of one list; port 0 is any port.
func (g *Guard) SetMarks(list uint8, addrs []netip.AddrPort) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	next := make(map[guardMarkKey]bool, len(addrs))
	for _, a := range addrs {
		k := guardMarkKey{Addr: a.Addr().As16(), Port: a.Port()}
		next[k] = true
		if !g.marks[list][k] {
			if err := g.maps["marks"].Put(k, list); err != nil {
				return err
			}
		}
	}
	for k := range g.marks[list] {
		if !next[k] {
			_ = g.maps["marks"].Delete(k)
		}
	}
	g.marks[list] = next
	return nil
}

// SetDoors says at which of the machine's ports the visitors' addresses are wanted.
func (g *Guard) SetDoors(ports []uint16) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	next := map[uint16]bool{}
	for _, p := range ports[:min(len(ports), 16)] {
		next[p] = true
		if !g.doors[p] {
			if err := g.maps["doors"].Put(p, uint8(1)); err != nil {
				return err
			}
		}
	}
	for p := range g.doors {
		if !next[p] {
			_ = g.maps["doors"].Delete(p)
		}
	}
	g.doors = next
	return nil
}

// SetScanPorts says on which ports many addresses in a minute are counted.
func (g *Guard) SetScanPorts(ports []uint16) error {
	for _, p := range ports {
		if err := g.maps["scan_ports"].Put(p, uint8(1)); err != nil {
			return err
		}
	}
	return nil
}

// SetHost tells which mount namespace is the machine's own.
func (g *Guard) SetHost(mntNS uint32) error {
	return g.tell(func(c *guardGuardConf) { c.HostMnt = mntNS })
}

// SetSettled tells how long a server has to run before a shell it starts counts.
func (g *Guard) SetSettled(d time.Duration) error {
	return g.tell(func(c *guardGuardConf) { c.Settled = uint64(d) }) //nolint:gosec // never negative
}

// Begin lets the events come, once the kernel's part knows which processes the agent sees: with
// roots only those of programs below these cgroups (ADR-211).
func (g *Guard) Begin(roots ...uint64) error {
	const all, below = 1, 2
	on := uint32(all)
	for _, id := range roots[:min(len(roots), 16)] {
		on = below
		if err := g.maps["guard_roots"].Put(id, uint8(1)); err != nil {
			return err
		}
	}
	return g.tell(func(c *guardGuardConf) { c.On = on })
}

// Scans are the counts of the minutes the kernel still holds.
func (g *Guard) Scans() []Scan {
	var out []Scan
	var k guardScanKey
	var v guardScanVal
	it := g.maps["scans"].Iterate()
	for it.Next(&k, &v) {
		out = append(out, Scan{Cgroup: k.Cgroup, Port: k.Port, Minute: k.Minute, Tried: int(v.Tried), Answered: int(v.Answered),
			PID: v.Tgid, Comm: cString(v.Comm[:])})
	}
	return out
}

// Lost is how many events of each kind were dropped since the start: over a second's budget, or
// without room.
func (g *Guard) Lost() map[GuardKind]uint64 {
	out := map[GuardKind]uint64{}
	for kind := GuardStart; kind <= GuardScan; kind++ {
		var per []uint64
		if err := g.maps["lost"].Lookup(uint32(kind), &per); err != nil {
			continue
		}
		for _, v := range per {
			if v > 0 {
				out[kind] += v
			}
		}
	}
	return out
}

// Close detaches the programs.
func (g *Guard) Close() {
	g.close.Do(func() {
		close(g.done)
		if g.rd != nil {
			_ = g.rd.Close()
		}
		if g.tasks != nil {
			_ = g.tasks.Close()
		}
		for _, l := range g.links {
			_ = l.Close()
		}
		for _, c := range g.colls {
			c.Close()
		}
	})
}
