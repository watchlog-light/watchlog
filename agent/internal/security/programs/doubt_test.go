// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"fmt"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/security/known"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// What this file tests is where the agent has to say less than it seems to see: nobody is called
// a burglar, and nothing fine, for want of a look.

// shows writes a process as /proc has it: its flags, its threads, and what its program is.
func (m *machine) shows(pid int, state string, flags uint32, threads int, exe string) {
	m.t.Helper()
	dir := filepath.Join(m.Proc, fmt.Sprint(pid))
	if err := os.MkdirAll(dir, 0o750); err != nil {
		m.t.Fatal(err)
	}
	stat := fmt.Sprintf("%d (x) %s 1 1 1 0 -1 %d 0 0 0 0 5 5 0 0 20 0 %d 0 100 0 0", pid, state, flags, threads)
	if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(stat), 0o600); err != nil {
		m.t.Fatal(err)
	}
	if exe != "" {
		if err := os.Symlink(exe, filepath.Join(dir, "exe")); err != nil {
			m.t.Fatal(err)
		}
	}
}

// An agent that may look only at itself, or at some, has looked at nothing whole: what it doesn't
// see any more isn't over, and "fine" isn't said.
func TestWithoutTheRightToLook(t *testing.T) {
	m := newMachine(t)
	refused := map[string]bool{}
	m.link = func(name string) (string, error) {
		if refused[filepath.Base(filepath.Dir(name))] {
			return "", &fs.PathError{Op: "readlink", Path: name, Err: fs.ErrPermission}
		}
		return os.Readlink(name)
	}
	if err := os.Symlink("10", filepath.Join(m.Proc, "self")); err != nil {
		t.Fatal(err)
	}
	m.shows(2, "S", kthread, 1, "") // the kernel's own: nobody can read its program
	m.shows(10, "S", 0, 1, "/watchlog-agent")
	m.shows(20, "S", 0, 1, "/usr/bin/nginx")
	m.shows(21, "S", 0, 1, "/usr/bin/redis-server")
	refused["2"], refused["20"], refused["21"] = true, true, true
	look := func(want string, complete bool) {
		t.Helper()
		_, looked := m.Look()
		if _, all, _ := m.all(map[string]string{}); looked[PartPrograms] != want || all != complete {
			t.Errorf("%v, complete %v, want %s", looked, all, want)
		}
	}
	m.Can = ebpf.GuardCan{Files: true}
	look(whyStarted, false)
	refused["20"] = false // some it may see
	look(whyStarted, false)
	refused["21"] = false
	look(ok, true)
	m.Kernel = nil
	look(whySwept, true)
	refused["21"] = true
	look(whyNoEBPF, false)

	// The kernel's list can't be read: then nothing is known about hidden programs, and what it told
	// before goes on.
	m = newMachine(t)
	m.starts(30, "/tmp/.x", ebpf.ProgTemp, webCgroup)
	m.shows(30, "S", 0, 1, "")
	m.procs[procID{30, m.boot(), 1030}].stamp = "100"
	m.pass(2 * time.Minute)
	m.told()
	m.failing = true
	m.link = func(string) (string, error) { return "", fs.ErrPermission }
	m.pass(time.Minute)
	all, looked := m.Look()
	if p, there := find(all, "/tmp/.x"); looked[PartHidden] != whyKernel || looked[PartPrograms] != whyStarted || !there || p.Ended != 0 {
		t.Errorf("%v %+v", looked, all)
	}
	if err := os.RemoveAll(m.Proc); err != nil {
		t.Fatal(err)
	}
	if _, looked = m.Look(); looked[PartPrograms] != whyDenied {
		t.Errorf("no /proc: %v", looked)
	}
}

// A program goes on when its first thread has ended, and /proc shows it only through the others.
func TestAProcessWhoseFirstThreadHasEnded(t *testing.T) {
	m := newMachine(t)
	m.Kernel = nil
	m.shows(40, "Z", 0, 3, "")
	m.shows(41, "Z", 0, 1, "")
	task := filepath.Join(m.Proc, "40/task")
	for _, tid := range []string{"40", "44"} {
		if err := os.MkdirAll(filepath.Join(task, tid), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/tmp/.y", filepath.Join(task, "44/exe")); err != nil {
		t.Fatal(err)
	}
	m.Boot = func() time.Duration { return 3 * time.Minute }
	if _, there := m.program("/tmp/.y"); !there {
		t.Error("it wasn't seen")
	}
	if m.stamp(40) == "" || m.stamp(41) != "" {
		t.Error("one still runs, the other is over")
	}
}

// Who started a program is what was above it when it started: its parent may end, and then the
// machine's first process is the parent of all that are left.
func TestWhoStartedItStays(t *testing.T) {
	m := newMachine(t)
	m.starts(50, "/usr/bin/dash", ebpf.ProgShell|ebpf.ProgSocket, webCgroup, by(49, "php-fpm"), func(e *ebpf.GuardEvent) { e.Addr, e.Port, e.LPort = outside, 443, 50000 })
	m.pass(time.Second)
	l := m.starts(51, "/tmp/.k", ebpf.ProgTemp, webCgroup, by(50, "dash"))
	l.Up = []ebpf.Up{{PID: 1, Exe: "systemd"}} // from now on
	m.stops(50)
	m.pass(2 * time.Minute)
	m.told()
	m.pass(time.Minute)
	if p, _ := m.program("/tmp/.k"); p.By != "dash" || p.Of != "/usr/bin/dash" {
		t.Errorf("%+v", p)
	}
	// Its number is used again by a program that started long after: that one isn't its child.
	m.pass(time.Hour)
	m.starts(52, "/tmp/.other", ebpf.ProgTemp, webCgroup, by(50, "bash"))
	m.pass(2 * time.Minute)
	if p, there := m.program("/tmp/.other"); !there || p.Of != "" {
		t.Errorf("%v %+v", there, p)
	}
}

// systemd starts a program with a visitor's connection only in a unit made for that visitor. The
// shell somebody put in a server's place has it as its parent, too, once its own is gone.
func TestAShellWithoutItsParent(t *testing.T) {
	m := newMachine(t)
	place := m.Place
	m.Place = func(c uint64, pid uint32) (who.Place, bool) {
		if c == unknownCgroup {
			return who.Place{Kind: who.Service, Name: "backup@3-203.0.113.61:22-198.51.100.9:50000.service"}, true
		}
		return place(c, pid)
	}
	for pid, c := range map[uint32]struct {
		cgroup uint64
		by     string
		told   bool
	}{60: {webCgroup, "systemd", true}, 61: {unknownCgroup, "systemd", false}, 62: {webCgroup, "xinetd", false}, 63: {webCgroup, "nginx", true},
		64: {webCgroup, "", true}, 65: {unknownCgroup, "", false}} {
		m.starts(pid, fmt.Sprintf("/usr/bin/sh%d", pid), ebpf.ProgShell|ebpf.ProgSocket, c.cgroup, by(1, c.by), func(e *ebpf.GuardEvent) {
			e.Addr, e.Port, e.LPort = outside, 50000, 22
			if c.by == "" {
				e.Up = nil
			}
		})
		if _, there := m.program(fmt.Sprintf("/usr/bin/sh%d", pid)); there != c.told {
			t.Errorf("by %s in %d: told %v", c.by, c.cgroup, there)
		}
	}
}

// A program whose own parent is over is given to one above it, which didn't start it: it is in the
// session of whoever did, a docker exec for example. One that leads a session of its own may be
// anybody's child.
func TestWhoStartedOneThatIsLeftBehind(t *testing.T) {
	m := newMachine(t)
	for pid, stat := range map[int]string{70: "1 70 70", 71: "70 71 70", 72: "70 72 69", 73: "70 73 73", 74: "68 74 69"} {
		m.shows(pid, "S", 0, 1, fmt.Sprintf("/usr/bin/p%d", pid))
		line := fmt.Sprintf("%d (x) S %s 0 -1 0 0 0 0 0 5 5 0 0 20 0 1 0 100 0 0", pid, stat)
		if err := os.WriteFile(filepath.Join(m.Proc, fmt.Sprint(pid), "stat"), []byte(line), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for pid, want := range map[uint32]string{71: "p70", 72: "", 73: "p70"} {
		l, there, err := m.ask(pid)
		if err != nil || !there {
			t.Fatalf("%d: %v %v", pid, there, err)
		}
		if got := l.Up; want == "" && len(got) > 0 || want != "" && (len(got) != 1 || got[0].Exe != want || got[0].PID != 70) {
			t.Errorf("%d was started by %+v, not by %q", pid, got, want)
		}
	}
	if l, _, _ := m.ask(74); len(l.Up) != 1 || l.Up[0].PID != 68 { // over by now, and nobody else took it yet
		t.Errorf("%+v", l.Up)
	}
}

// Perl opens the accounts' file by itself to look one up. Nothing makes it open a key.
func TestWhatPerlOpensByItself(t *testing.T) {
	m := newMachine(t)
	m.Look()
	perl := ebpf.Program{PID: 96, Ino: 6, Start: m.boot(), Names: []string{"perl", "bin", "usr"}, Depth: 3, Cgroup: webCgroup}
	m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: perl, A: 1})
	if all := m.told(); len(all) > 0 {
		t.Errorf("%+v", all)
	}
	m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: perl, A: 2})
	if p, _ := m.program("/usr/bin/perl"); len(p.Did) != 1 || p.Did[0].File != "ssh-key" {
		t.Errorf("a key: %+v", p)
	}
}

// What a container runtime clears away has logs' names too, but not their place.
func TestWhatARuntimeClearsAway(t *testing.T) {
	m := newMachine(t)
	m.Look()
	runtime := ebpf.Program{PID: 95, Ino: 5, Start: m.boot(), Names: []string{"containerd", "bin", "usr"}, Depth: 3, Cgroup: webCgroup}
	m.logs(ebpf.GuardDeleted, ebpf.GuardEvent{Program: runtime, File: "syslog", FileIno: 7001})
	m.logs(ebpf.GuardDeleted, ebpf.GuardEvent{Program: runtime, File: "wtmp", FileIno: 7002})
	if all := m.told(); len(all) > 0 {
		t.Errorf("%+v", all)
	}
	m.logs(ebpf.GuardDeleted, ebpf.GuardEvent{Program: runtime, File: "wtmp", FileIno: 7003, A: 1})
	if p, _ := m.program("/usr/bin/containerd"); len(p.Did) != 1 || p.Did[0].File != "wtmp" {
		t.Errorf("one of the machine's own, which the agent hadn't seen yet: %+v", p)
	}
}

// The word that a visitor left can be lost: the machine's own list of connections says it too.
func TestAVisitorWhoLeftUnnoticed(t *testing.T) {
	m := newMachine(t)
	open := func(lines ...string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(m.Proc, "1/net"), 0o750); err != nil {
			t.Fatal(err)
		}
		text := "  sl  local_address rem_address   st\n" + strings.Join(lines, "\n") + "\n"
		if err := os.WriteFile(filepath.Join(m.Proc, "1/net/tcp"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const here = "   1: 3D7100CB:0947 096433C6:9C40 01 00000000:00000000" // 203.0.113.61:2375, 198.51.100.9:40000
	m.logs(ebpf.GuardDoor, ebpf.GuardEvent{A: 1, Addr: outside, Port: 40000, LPort: 2375})
	open(here, "   2: 3D7100CB:0947 096433C6:9C41 08 00000000:00000000")
	m.pass(time.Minute)
	m.Look()
	there := m.at
	m.pass(time.Minute)
	if f := m.Made(m.at); f == nil {
		t.Error("still there")
	}
	open()
	m.Look()
	if f := m.Made(there); f == nil || f.Addr != outside.String() {
		t.Errorf("when it was last seen: %+v", f)
	}
	if f := m.Made(m.at); f != nil {
		t.Errorf("after it left: %+v", f)
	}
	// Where the list can't be read nobody is said to have left.
	m.logs(ebpf.GuardDoor, ebpf.GuardEvent{A: 1, Addr: outside, Port: 40002, LPort: 2375})
	if err := os.RemoveAll(filepath.Join(m.Proc, "1/net")); err != nil {
		t.Fatal(err)
	}
	m.pass(time.Minute)
	m.Look()
	if f := m.Made(m.at); f == nil {
		t.Error("nobody can say that it left")
	}
}

// That an address is a pool's is known from an answer to the one who asked: nobody else is
// accused because of it, and not for ever.
func TestWhoAskedForAPool(t *testing.T) {
	m := newMachine(t)
	place := m.Place
	m.Place = func(c uint64, pid uint32) (who.Place, bool) {
		if c == unknownCgroup {
			return who.Place{Kind: who.Service, Name: "systemd-resolved.service"}, true
		}
		return place(c, pid)
	}
	m.Own = &known.Own{}
	m.Own.Set([]netip.Addr{netip.MustParseAddr("203.0.113.61")})
	if err := m.Take(Known{Date: "2026-12-28", Pools: []string{".mine.example", ".other.example"}, Relays: []string{"203.0.113.7:9001"}}); err != nil {
		t.Fatal(err)
	}
	pool, other := netip.MustParseAddr("203.0.113.50"), netip.MustParseAddr("203.0.113.51")
	talks := func(cgroup uint64, to netip.Addr) bool {
		what, _ := m.lists.what(cgroup, to, 443)
		return what == ToPool
	}
	m.Answer(boxCgroup, "eu.mine.example", []netip.Addr{pool, netip.MustParseAddr("203.0.113.61"), netip.MustParseAddr("10.0.0.7")})
	if !talks(boxCgroup, pool) || talks(webCgroup, pool) || len(m.marks[listPool]) != 1 {
		t.Errorf("marks: %+v", m.marks[listPool])
	}
	// Another program talks to the same address, for a reason of its own.
	m.logs(ebpf.GuardMark, ebpf.GuardEvent{Program: ebpf.Program{PID: 70, Ino: 70, Names: []string{"app", "opt"}, Depth: 2, Cgroup: webCgroup}, Addr: pool, Port: 443})
	if len(m.procs) != 0 {
		t.Errorf("it is kept: %v", m.procs)
	}
	// Through the machine's resolver nobody knows who asked, unless somebody did for itself.
	m.Answer(unknownCgroup, "eu.other.example", []netip.Addr{other})
	if !talks(webCgroup, other) || !talks(boxCgroup, other) {
		t.Error("asked through the resolver")
	}
	m.Answer(boxCgroup, "eu.other.example", []netip.Addr{other})
	if talks(webCgroup, other) || !talks(boxCgroup, other) {
		t.Error("it was the container")
	}
	m.pass(6 * 24 * time.Hour)
	m.Answer(boxCgroup, "eu.mine.example", []netip.Addr{pool})
	m.Look()
	m.pass(2 * 24 * time.Hour)
	m.Look()
	if !talks(boxCgroup, pool) || talks(boxCgroup, other) || len(m.marks[listPool]) != 1 {
		t.Errorf("after eight days: %+v", m.marks[listPool])
	}
	// Somebody who makes up names doesn't fill the memory, nor push out what is new.
	for i := range 3 * maxPoolAddrs {
		m.pass(time.Second)
		m.Answer(boxCgroup, fmt.Sprintf("x%d.mine.example", i), []netip.Addr{netip.AddrFrom4([4]byte{198, 18, byte(i >> 8), byte(i)})}) //nolint:gosec // two bytes
	}
	if n := len(m.lists.names); n > maxPoolAddrs || !talks(boxCgroup, netip.AddrFrom4([4]byte{198, 18, (3*maxPoolAddrs - 1) >> 8, (3*maxPoolAddrs - 1) & 255})) {
		t.Errorf("%d are kept", n)
	}
	// A pool that is off the list is none.
	if err := m.Take(Known{Date: "2026-12-29", Pools: []string{".other.example"}}); err != nil {
		t.Fatal(err)
	}
	if len(m.lists.names) != 0 {
		t.Errorf("%d are kept", len(m.lists.names))
	}
}

// What the kernel had to drop, or no longer tells, isn't "fine".
func TestWhatWasMissedIsSaid(t *testing.T) {
	m := newMachine(t)
	if err := m.Take(Known{Date: "2026-12-28", Pools: []string{".mine.example"}, Relays: []string{"203.0.113.7:9001"}}); err != nil {
		t.Fatal(err)
	}
	look := func(want map[string]string) {
		t.Helper()
		_, looked := m.Look()
		for _, p := range []string{PartPrograms, PartReads, PartWipes, PartEscapes, PartPools, PartTor} {
			if w := want[p]; looked[p] != w && (w != "" || looked[p] != ok) {
				t.Errorf("%s: %s, want %q", p, looked[p], w)
			}
		}
	}
	look(nil)
	m.dropped = map[ebpf.GuardKind]uint64{ebpf.GuardRead: 5, ebpf.GuardDoor: 3}
	look(map[string]string{PartReads: whyBusy})
	m.pass(5 * time.Minute)
	m.dropped = map[ebpf.GuardKind]uint64{ebpf.GuardRead: 5, ebpf.GuardMark: 1}
	look(map[string]string{PartReads: whyBusy, PartPools: whyBusy, PartTor: whyBusy, PartPrograms: whyBusy})
	m.pass(6 * time.Minute)
	look(map[string]string{PartPools: whyBusy, PartTor: whyBusy, PartPrograms: whyBusy})
	m.pass(6 * time.Minute)
	look(nil)
	m.full = true
	m.pass(10 * time.Minute)
	look(map[string]string{PartReads: whyPartly})
	m.Deaf()
	look(map[string]string{PartPrograms: whySwept, PartReads: whyNoEBPF, PartWipes: whyNoEBPF, PartEscapes: whyNoEBPF, PartPools: whyNoEBPF, PartTor: whyNoEBPF})
}

// Whose home a program lies in stays on the machine, also when the kernel tells only the end of
// its path; and of such a path nobody says that its file is gone.
func TestAPathThatWasCut(t *testing.T) {
	m := newMachine(t)
	m.people = []string{"/work/jane"}
	cut := func(names string, depth int) string {
		parts := strings.Split(names, "/")
		slices.Reverse(parts)
		return m.shown(ebpf.Program{Names: parts, Depth: depth})
	}
	for want, got := range map[string]string{
		"/…/d/e/f/g/h/x":  cut("jane/a/b/c/d/e/f/g/h/x", 11),
		"/…/g/x":          cut("g/x", 30),
		"/work/***/bin/x": cut("work/jane/bin/x", 4),
		"/work/janet/x":   cut("work/janet/x", 3),
	} {
		if got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
	long := strings.Repeat("n", ebpf.GuardNameLen)
	for i, path := range []string{"/opt/a/b/c/d/e/f/g/h/i/j/tool", "/opt/" + long, "/opt/tool"} {
		l := m.starts(uint32(70+i), path, ebpf.ProgGone, webCgroup) //nolint:gosec // small
		if l.Depth > 10 {
			l.Names = l.Names[:10]
		}
	}
	m.pass(2 * time.Minute)
	if all := m.told(); len(all) != 1 || all[0].Path != "/opt/tool" {
		t.Errorf("%+v", all)
	}
}

// Logs on a disk of their own are known by their numbers only, and a tool that keeps logs is
// known by more than its name.
func TestLogsOnTheirOwnDisk(t *testing.T) {
	m := newMachine(t)
	log := filepath.Join(m.Root, "var/log/auth.log")
	if err := os.WriteFile(log, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	id, err := fileID(log)
	if err != nil {
		t.Fatal(err)
	}
	m.Look()
	pid := uint32(80)
	wipes := func(path string, flags uint32, e ebpf.GuardEvent) bool {
		pid++
		parts := strings.Split(strings.Trim(path, "/"), "/")
		slices.Reverse(parts)
		e.Program = ebpf.Program{PID: pid, Ino: uint64(pid), Start: m.boot(), Flags: flags, Names: parts, Depth: len(parts), Cgroup: webCgroup}
		m.logs(ebpf.GuardEmptied, e)
		p, _ := m.program(path)
		return len(p.Did) == 1 && p.Did[0].What == DidWipe
	}
	if !wipes("/usr/bin/truncate", 0, ebpf.GuardEvent{File: "auth.log", FileIno: id.Ino}) {
		t.Error("the system's own log wasn't known by its number")
	}
	if wipes("/usr/bin/cp", 0, ebpf.GuardEvent{File: "auth.log", FileIno: id.Ino + 7}) {
		t.Error("somebody's own file of that name")
	}
	if !wipes("/usr/bin/tee", 0, ebpf.GuardEvent{A: 1, File: "syslog", FileIno: 99}) {
		t.Error("in the system's folder")
	}
	if wipes("/usr/sbin/logrotate", 0, ebpf.GuardEvent{A: 1, File: "auth.log", FileIno: id.Ino}) {
		t.Error("logrotate does its work")
	}
	if !wipes("/tmp/logrotate", ebpf.ProgTemp, ebpf.GuardEvent{A: 1, File: "auth.log", FileIno: id.Ino}) {
		t.Error("something in /tmp that calls itself logrotate")
	}
}

// A package's time that lies ahead excuses nobody.
func TestAPackageFromTheFuture(t *testing.T) {
	m := newMachine(t)
	var at time.Time
	m.Packaged = func() time.Time { return at }
	reads := func(name string) bool {
		m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: ebpf.Program{PID: 90, Ino: uint64(len(name)), Start: m.boot(), Names: []string{name, "bin"}, Depth: 2, Cgroup: webCgroup}, A: 1})
		_, there := m.program("/bin/" + name)
		return there
	}
	for i, c := range []struct {
		ago  time.Duration
		told bool
	}{{time.Hour, true}, {time.Minute, false}, {-10 * time.Second, false}, {-24 * time.Hour, true}} {
		at = m.at.Add(-c.ago)
		if got := reads(strings.Repeat("r", i+1)); got != c.told {
			t.Errorf("installed %v ago: told %v", c.ago, got)
		}
	}
}

// Whatever somebody does a million times, the agent's memory stays small.
func TestWhatIsKeptHasABound(t *testing.T) {
	m := newMachine(t)
	in := func(id uint32) func(*ebpf.GuardEvent) {
		return func(e *ebpf.GuardEvent) { e.Session = id }
	}
	m.starts(100, "/usr/bin/bash", ebpf.ProgShell|ebpf.ProgByLogin, loginCgroup, in(1), by(99, "sshd"))
	m.starts(101, "/tmp/.k", ebpf.ProgTemp, loginCgroup, in(1), by(100, "bash"))
	for i := range uint32(2*maxSessions + 10) {
		m.pass(time.Millisecond)
		m.logs(ebpf.GuardStart, ebpf.GuardEvent{Program: ebpf.Program{PID: 1000 + i, Flags: ebpf.ProgByLogin, Session: 10 + i, Names: []string{"sh"}, Depth: 1, Up: []ebpf.Up{{PID: 99, Exe: "sshd"}}}})
		m.logs(ebpf.GuardStart, ebpf.GuardEvent{Program: ebpf.Program{PID: 1000 + i, Flags: ebpf.ProgPackages, Cgroup: uint64(1000 + i), Names: []string{"apt"}, Depth: 1}})
	}
	if len(m.sessions) > maxSessions || len(m.installs) > maxInstalls {
		t.Errorf("%d logins, %d installs", len(m.sessions), len(m.installs))
	}
	if m.sessions[1] == nil || m.sessions[10+2*maxSessions+9] == nil || m.installs[uint64(1000+2*maxSessions+9)] == nil {
		t.Error("the newest are gone, or the login something odd was started in")
	}

	keys := func(dir string, n int, name string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(m.Root, dir), 0o750); err != nil {
			t.Fatal(err)
		}
		for i := range n {
			if err := os.WriteFile(filepath.Join(m.Root, dir, fmt.Sprintf(name, i)), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := os.WriteFile(filepath.Join(m.Root, "etc/passwd"), []byte("jane:x:1000:1000::/home/jane:/bin/bash\njoe:x:1001:1001::/home/joe:/bin/bash\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	keys("home/jane/.ssh", 3, "id_%d")
	if _, partly := m.secretFiles(); partly {
		t.Error("three keys are all of them")
	}
	keys("home/joe/.ssh", 100, "id_%d")
	if found, partly := m.secretFiles(); !partly || len(found) != 3+maxKeys {
		t.Errorf("%d found, partly %v", len(found), partly)
	}
	keys("home/jane/.ssh", maxNames+5, "socket-%d")
	if _, partly := m.secretFiles(); !partly {
		t.Error("more names than are read")
	}
}

// What starts while the kernel's list is read isn't in it, and isn't over.
func TestAProgramThatStartsDuringALook(t *testing.T) {
	m := newMachine(t)
	m.during = func() {
		m.pass(time.Millisecond)
		m.starts(110, "/usr/bin/nmap", ebpf.ProgScanner, webCgroup)
		m.during = nil
	}
	if p, there := m.program("/usr/bin/nmap"); !there || p.Ended != 0 {
		t.Errorf("it runs: %v %+v", there, p)
	}
	m.pass(time.Minute)
	m.stops(110)
	if p, _ := m.program("/usr/bin/nmap"); p.Ended == 0 {
		t.Errorf("it is over: %+v", p)
	}
	// One that was missing in a list goes on when it is in the next.
	m.starts(111, "/usr/bin/masscan", ebpf.ProgScanner, webCgroup)
	l := m.running[len(m.running)-1]
	m.stops(111)
	m.pass(time.Minute)
	m.told()
	m.running = append(m.running, l)
	m.pass(time.Minute)
	if p, _ := m.program("/usr/bin/masscan"); p.Ended != 0 {
		t.Errorf("it runs: %+v", p)
	}
}

// An agent that starts again has forgotten what it saw: it says since when it watches, and of a
// file that is older than that it doesn't say that nobody installed it.
func TestAfterItsOwnRestart(t *testing.T) {
	before := newMachine(t)
	if before.Watched() != nil {
		t.Error("it watches before the first look")
	}
	before.told()
	came := func(at time.Time) func(*ebpf.GuardEvent) {
		return func(e *ebpf.GuardEvent) { e.Changed = at.Unix() }
	}
	before.pass(time.Hour)
	before.starts(40, "/usr/bin/miner", ebpf.ProgUpper, boxCgroup, came(before.at))
	before.pass(2 * time.Minute)
	if p, ok := before.program("/usr/bin/miner"); !ok || !slices.Contains(p.Is, IsNew) {
		t.Fatalf("a program its image doesn't have: %+v", p)
	}
	since := before.Watched()

	m := newMachine(t)
	m.at = before.at.Add(time.Minute)
	m.running = before.running
	m.told()
	if now := m.Watched(); now.Since != m.at.Unix() || now.Since <= since.Since || now.Boot != epoch.Unix() || since.Boot != now.Boot {
		t.Errorf("watched since %+v, before since %+v", now, since)
	}
	m.pass(2 * time.Minute)
	m.starts(41, "/usr/bin/other", ebpf.ProgUpper, boxCgroup, came(m.at))
	m.pass(2 * time.Minute)
	var got []string
	for _, p := range m.told() {
		got = append(got, p.Path)
	}
	if !slices.Equal(got, []string{"/usr/bin/other"}) {
		t.Errorf("told after the restart: %v", got)
	}
}
