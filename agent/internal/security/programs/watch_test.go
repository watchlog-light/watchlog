// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"encoding/json"
	"errors"
	"fmt"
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

// machine is a made-up one: a kernel, a clock and a /proc of files.
type machine struct {
	*Watch
	t       *testing.T
	at      time.Time
	running []ebpf.Looked
	scans   []ebpf.Scan
	marks   map[uint8][]netip.AddrPort
	doors   []uint16
	secrets map[ebpf.FileID]uint8
	dropped map[ebpf.GuardKind]uint64
	failing bool
	full    bool   // no room for the files with secrets
	during  func() // what happens while the kernel is asked
}

func (m *machine) All() ([]ebpf.Looked, error) {
	if m.failing {
		return nil, errors.New("no")
	}
	all := slices.Clone(m.running)
	if m.during != nil {
		m.during()
	}
	return all, nil
}
func (m *machine) Lost() map[ebpf.GuardKind]uint64      { return m.dropped }
func (m *machine) Ask(func() error) (ebpf.Looked, bool) { return ebpf.Looked{}, false }
func (m *machine) Scans() []ebpf.Scan                   { return m.scans }
func (m *machine) SetSecrets(f map[ebpf.FileID]uint8) error {
	m.secrets = f
	if m.full {
		return errors.New("no room")
	}
	return nil
}
func (m *machine) SetMarks(l uint8, a []netip.AddrPort) error { m.marks[l] = a; return nil }
func (m *machine) SetDoors(p []uint16) error                  { m.doors = p; return nil }
func (m *machine) pass(d time.Duration)                       { m.at = m.at.Add(d) }
func (m *machine) boot() time.Duration                        { return m.at.Sub(epoch) }
func (m *machine) stops(pid uint32) {
	m.running = slices.DeleteFunc(m.running, func(l ebpf.Looked) bool { return l.PID == pid })
}
func (m *machine) logs(kind ebpf.GuardKind, e ebpf.GuardEvent) { e.Kind = kind; m.Event(e) }
func (m *machine) program(path string) (Program, bool)         { return find(m.told(), path) }
func (m *machine) told() []Program                             { p, _ := m.Look(); return p }

var epoch = time.Date(2026, 12, 29, 0, 0, 0, 0, time.UTC)

const (
	webCgroup uint64 = iota + 100
	boxCgroup
	loginCgroup
	cronCgroup
	buildCgroup
	sshCgroup
	apiCgroup
	unknownCgroup
)

var outside = netip.MustParseAddr("198.51.100.9")

func newMachine(t *testing.T) *machine {
	t.Helper()
	m := &machine{t: t, at: epoch.Add(time.Hour), marks: map[uint8][]netip.AddrPort{}}
	places := map[uint64]who.Place{webCgroup: {Kind: who.Service, Name: "nginx.service"}, boxCgroup: {Kind: who.Container, Name: "shop", Project: "store"},
		loginCgroup: {Kind: who.Login}, cronCgroup: {Kind: who.Service, Name: "cron.service"}, buildCgroup: {Kind: who.Build}, sshCgroup: {Kind: who.Service, Name: "ssh.service"},
		apiCgroup: {Kind: who.Container, Name: "api", Project: "store"}}
	root := t.TempDir()
	for _, d := range []string{"proc/1", "etc", "var/log"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	m.Watch = &Watch{Kernel: m, Can: ebpf.GuardCan{All: true, Files: true, Logs: true, Enter: true}, Root: root, Proc: filepath.Join(root, "proc"),
		Now: func() time.Time { return m.at }, Boot: m.boot,
		Place: func(c uint64, _ uint32) (who.Place, bool) { p, ok := places[c]; return p, ok }}
	return m
}

// starts adds a running process, and tells of its start as the kernel would.
func (m *machine) starts(pid uint32, path string, flags uint32, cgroup uint64, change ...func(*ebpf.GuardEvent)) *ebpf.Looked {
	m.t.Helper()
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if flags&ebpf.ProgMemory != 0 {
		parts = []string{path}
	}
	slices.Reverse(parts)
	e := ebpf.GuardEvent{Program: ebpf.Program{PID: pid, Start: m.boot(), Ino: uint64(pid) + 1000, Flags: flags, Cgroup: cgroup, Comm: parts[0], Names: parts, Depth: len(parts),
		Session: noSession, Up: []ebpf.Up{{PID: 1, Exe: "systemd"}}}}
	for _, c := range change {
		c(&e)
	}
	dir := filepath.Join(m.Proc, fmt.Sprint(pid))
	if err := os.MkdirAll(dir, 0o750); err != nil {
		m.t.Fatal(err)
	}
	m.logs(ebpf.GuardStart, e)
	m.running = append(m.running, ebpf.Looked{Program: e.Program})
	return &m.running[len(m.running)-1]
}

func by(pid uint32, exe string) func(*ebpf.GuardEvent) {
	return func(e *ebpf.GuardEvent) { e.Up = []ebpf.Up{{PID: pid, Exe: exe}} }
}

func find(all []Program, path string) (Program, bool) {
	for _, p := range all {
		if p.Path == path {
			return p, true
		}
	}
	return Program{}, false
}

// An installer runs from a temporary folder for a moment; what stays there is told, with the
// outside addresses it is connected to, and again when it is over.
func TestAProgramThatStaysInATemporaryFolder(t *testing.T) {
	m := newMachine(t)
	m.Own = &known.Own{}
	m.Own.Set([]netip.Addr{netip.MustParseAddr("203.0.113.9")})
	m.starts(10, "/tmp/tmp.X1/install", ebpf.ProgTemp, loginCgroup)
	l := m.starts(11, "/tmp/.x", ebpf.ProgTemp, webCgroup)
	m.logs(ebpf.GuardConnect, ebpf.GuardEvent{Program: l.Program, Addr: outside, Port: 4444})
	m.logs(ebpf.GuardConnect, ebpf.GuardEvent{Program: l.Program, Addr: netip.MustParseAddr("10.0.0.7"), Port: 5432})
	// The server's own website, by its public address.
	m.logs(ebpf.GuardConnect, ebpf.GuardEvent{Program: l.Program, Addr: netip.MustParseAddr("203.0.113.9"), Port: 443})
	m.pass(40 * time.Second)
	if all := m.told(); len(all) != 0 {
		t.Fatalf("too early: %+v", all)
	}
	l.Conns = []ebpf.Conn{{Addr: outside, Port: 4444, Established: true}}
	m.stops(10)
	m.pass(time.Minute)
	all := m.told()
	p, ok := find(all, "/tmp/.x")
	if !ok || len(all) != 1 {
		t.Fatalf("told: %+v", all)
	}
	if !slices.Equal(p.Is, []string{IsTemp, IsDot}) || p.Where.Name != "nginx.service" || p.Ended != 0 || !p.Root || p.Since != epoch.Add(time.Hour).Unix() || p.By != "systemd" {
		t.Errorf("%+v", p)
	}
	if len(p.To) != 1 || p.To[0] != (To{Addr: "198.51.100.9", Port: 4444, Open: true, At: epoch.Add(time.Hour).Unix()}) {
		t.Errorf("only the outside address: %+v", p.To)
	}
	m.stops(11)
	m.pass(time.Minute)
	if p, _ = m.program("/tmp/.x"); p.Ended != m.at.Unix() || p.To[0].Open {
		t.Errorf("over: %+v", p)
	}
	m.pass(25 * time.Hour)
	if all := m.told(); len(all) != 0 {
		t.Errorf("a day later: %+v", all)
	}
}

// An upgrade deletes the file of a program that has run for long and puts a new one there; what
// deletes its own right after its start hides it.
func TestAProgramWhoseFileIsGone(t *testing.T) {
	m := newMachine(t)
	old := m.starts(20, "/usr/sbin/nginx", 0, webCgroup)
	m.pass(3 * time.Hour)
	old.Flags = ebpf.ProgGone
	if all := m.told(); len(all) != 0 {
		t.Fatalf("an upgrade: %+v", all)
	}
	quick := m.starts(21, "/usr/bin/quick", 0, webCgroup)
	m.pass(2 * time.Minute)
	quick.Flags = ebpf.ProgGone
	p, ok := m.program("/usr/bin/quick")
	if !ok || !slices.Equal(p.Is, []string{IsGone}) {
		t.Fatalf("deleted at once: %+v", p)
	}
	// The same path has a file again: a second upgrade right after the first.
	if err := os.MkdirAll(filepath.Join(m.Root, "usr/bin"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(m.Root, "usr/bin/quick"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if all := m.told(); len(all) != 0 {
		t.Errorf("there is a new one: %+v", all)
	}
}

func TestAProgramWithoutAFile(t *testing.T) {
	m := newMachine(t)
	m.starts(30, "memfd:k", ebpf.ProgMemory, webCgroup)
	m.starts(31, "memfd:runc_cloned:/proc/self/exe", ebpf.ProgMemory, webCgroup)
	m.pass(2 * time.Minute)
	all := m.told()
	if len(all) != 2 || all[0].Path != "" || !slices.ContainsFunc(all, func(p Program) bool { return p.Is[0] == IsMemory }) ||
		!slices.ContainsFunc(all, func(p Program) bool { return p.Is[0] == IsRuntime }) {
		t.Errorf("%+v", all)
	}
}

// A shell on a connection is told at once, however short; one that systemd starts for a visitor
// is a monitoring agent's.
func TestAShellOnAConnection(t *testing.T) {
	m := newMachine(t)
	on := func(a string, port, own uint16) func(*ebpf.GuardEvent) {
		return func(e *ebpf.GuardEvent) { e.Addr, e.Port, e.LPort = netip.MustParseAddr(a), port, own }
	}
	const shell = ebpf.ProgShell | ebpf.ProgSocket
	m.starts(40, "/usr/bin/bash", shell, webCgroup, by(39, "bash"), on("198.51.100.9", 4444, 51000))
	m.starts(41, "/usr/bin/dash", shell, webCgroup, by(1, "inetd"), on("192.0.2.9", 50000, 6556))
	m.starts(42, "/usr/bin/ksh", shell, webCgroup, by(38, "nc"), on("192.0.2.9", 50001, 7777))
	m.starts(43, "/usr/bin/zsh", shell, webCgroup, by(38, "nc"), on("127.0.0.1", 50001, 7777))
	m.stops(40)
	all := m.told()
	out, _ := find(all, "/usr/bin/bash")
	in, _ := find(all, "/usr/bin/ksh")
	if len(all) != 2 || out.Tied == nil || *out.Tied != (Tied{Addr: "198.51.100.9", Port: 4444}) || out.Ended == 0 || in.Tied == nil || !in.Tied.In || in.By != "nc" {
		t.Errorf("%+v", all)
	}
	// What the shell starts belongs to it, however short it runs.
	m.starts(44, "/dev/shm/k", ebpf.ProgTemp, webCgroup, by(42, "ksh"))
	m.stops(44)
	if p, ok := m.program("/dev/shm/k"); !ok || p.Of != "/usr/bin/ksh" {
		t.Errorf("its child: %+v", p)
	}
}

func TestAShellOfAServer(t *testing.T) {
	m := newMachine(t)
	const shell = ebpf.ProgShell | ebpf.ProgByServer
	m.Listens = func(p who.Place) bool { return p.Name == "nginx.service" }
	m.starts(50, "/bin/sh", shell, webCgroup, by(9, "php-fpm8.3"))
	m.starts(51, "/bin/bash", shell, cronCgroup, by(8, "python3")) // a script, nobody's server
	m.starts(52, "/bin/dash", shell, loginCgroup, by(8, "nginx"))  // somebody at work
	m.starts(53, "/bin/ash", shell, buildCgroup, by(8, "nginx"))
	m.stops(50)
	all := m.told()
	if len(all) != 1 || all[0].Path != "/bin/sh" || all[0].By != "php-fpm8.3" || all[0].Is[0] != IsServer {
		t.Errorf("%+v", all)
	}
	// A process group in somebody's login has a name of its own.
	m.App = func(pid uint32, _ string) (string, bool) { return "api", pid == 9 }
	m.starts(54, "/bin/zsh", shell, loginCgroup, by(9, "nginx"))
	if p, _ := m.program("/bin/zsh"); p.Where != (who.Place{Kind: who.Process, Name: "api"}) {
		t.Errorf("a process group: %+v", p.Where)
	}
}

// Where a program runs is said once: the application above it may be gone by the next look, and
// one that has only just started has no name yet.
func TestAProgramKeepsItsPlace(t *testing.T) {
	m := newMachine(t)
	apps, units := map[uint32]string{9: "api", 8: ""}, map[string]string{"nginx.service": ""}
	m.App = func(pid uint32, unit string) (string, bool) {
		if name, ok := apps[pid]; ok {
			return name, true
		}
		name, ok := units[unit]
		return name, ok
	}
	in := func(path string) who.Place {
		t.Helper()
		p, ok := m.program(path)
		if !ok {
			t.Fatalf("%s isn't told", path)
		}
		return p.Where
	}
	tied := func(up ...ebpf.Up) func(*ebpf.GuardEvent) {
		return func(e *ebpf.GuardEvent) {
			e.Addr, e.Port, e.Up = outside, 4444, append(up, ebpf.Up{PID: 1, Exe: "systemd"})
		}
	}
	api, nginx, cron := who.Place{Kind: who.Process, Name: "api"}, who.Place{Kind: who.Service, Name: "nginx.service"}, who.Place{Kind: who.Service, Name: "cron.service"}
	m.starts(50, "/bin/sh", ebpf.ProgShell|ebpf.ProgSocket, webCgroup, tied(ebpf.Up{PID: 9, Exe: "node"}))
	m.starts(51, "/bin/dash", ebpf.ProgShell|ebpf.ProgSocket, webCgroup, tied(ebpf.Up{PID: 8, Exe: "nginx"}))
	m.starts(52, "/bin/ash", ebpf.ProgShell|ebpf.ProgSocket, cronCgroup, tied(ebpf.Up{PID: 7, Exe: "node"}))
	m.starts(53, "/bin/zsh", ebpf.ProgShell|ebpf.ProgSocket, webCgroup, tied(ebpf.Up{PID: 60, Exe: "bash"})) // whoever started it is gone
	if a, b, c, d := in("/bin/sh"), in("/bin/dash"), in("/bin/ash"), in("/bin/zsh"); a != api || b != nginx || c != cron || d != nginx {
		t.Errorf("%+v %+v %+v %+v", a, b, c, d)
	}
	delete(apps, 9)
	apps[8], apps[7], units["nginx.service"] = "x.py", "job.js", "other"
	m.pass(30 * time.Second)
	if a, b, c, d := in("/bin/sh"), in("/bin/dash"), in("/bin/ash"), in("/bin/zsh"); a != api || b != nginx || c.Name != "job.js" || d != nginx {
		t.Errorf("later: %+v %+v %+v %+v", a, b, c, d)
	}
	// What never gets a name keeps its service, whatever the number stands for later.
	m.starts(54, "/bin/ksh", ebpf.ProgShell|ebpf.ProgSocket, cronCgroup, tied(ebpf.Up{PID: 6, Exe: "node"}))
	_ = in("/bin/ksh")
	m.pass(2 * time.Minute)
	_ = in("/bin/ksh")
	apps[6] = "another"
	if at := in("/bin/ksh"); at != cron {
		t.Errorf("much later: %+v", at)
	}
}

func TestWhatACalmMachineDoesIsNotTold(t *testing.T) {
	m := newMachine(t)
	m.starts(60, "/usr/lib/apt/methods/http", 0, webCgroup)
	m.starts(61, "/app/server", ebpf.ProgUpper, buildCgroup)
	m.starts(62, "/tmp/go-build1/b001/a.test", ebpf.ProgTemp, buildCgroup)
	// apt in a container, and then what it brought: also what it changed when it was at work long
	// after it started, and what runs only much later.
	came := func(at time.Time) func(*ebpf.GuardEvent) { return func(e *ebpf.GuardEvent) { e.Changed = at.Unix() } }
	m.starts(63, "/usr/bin/apt-get", ebpf.ProgPackages, boxCgroup)
	m.pass(10 * time.Second)
	m.starts(64, "/usr/bin/curl", ebpf.ProgUpper, boxCgroup, came(m.at))
	for range 9 {
		m.pass(time.Minute)
		_ = m.told()
	}
	late := m.at
	m.stops(63)
	m.pass(12 * time.Hour)
	m.starts(63, "/usr/bin/apt-get", ebpf.ProgPackages, boxCgroup)
	m.starts(79, "/usr/sbin/cron", ebpf.ProgUpper, boxCgroup, came(late))
	// A script that reads its own log, a server that reads its token.
	l := m.starts(65, "/usr/sbin/sshd", 0, sshCgroup)
	m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: l.Program, A: 1})
	m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: l.Program, A: ebpf.SecretToken})
	m.logs(ebpf.GuardEmptied, ebpf.GuardEvent{Program: ebpf.Program{PID: 66, Names: []string{"logrotate", "sbin", "usr"}, Depth: 3, Cgroup: cronCgroup}, File: "auth.log"})
	m.logs(ebpf.GuardDeleted, ebpf.GuardEvent{Program: ebpf.Program{PID: 67, Names: []string{"rm", "bin"}, Depth: 2, Cgroup: boxCgroup}, File: "btmp"})
	m.pass(5 * time.Minute)
	if all := m.told(); len(all) != 0 {
		t.Errorf("%+v", all)
	}
	// But a program that came another way isn't the image's. A machine that is a container itself
	// has no image anybody would compare it with.
	m.starts(68, "/opt/tool", ebpf.ProgUpper, apiCgroup, came(m.at))
	m.starts(69, "/opt/other", ebpf.ProgUpper, sshCgroup, came(m.at))
	m.pass(2 * time.Minute)
	if all := m.told(); len(all) != 1 || all[0].Path != "/opt/tool" || !slices.Equal(all[0].Is, []string{IsNew}) {
		t.Errorf("%+v", all)
	}
	// Nor does it matter that a package manager ran there: nginx's image asks apk about a file
	// whenever it starts.
	m.pass(time.Hour)
	m.starts(80, "/usr/bin/tool", ebpf.ProgUpper, boxCgroup, came(m.at))
	m.pass(2 * time.Minute)
	if _, ok := m.program("/usr/bin/tool"); !ok {
		t.Error("a program that came an hour after apt isn't told")
	}
}

func TestFalseNamesAndHiddenOnes(t *testing.T) {
	m := newMachine(t)
	m.starts(70, "/usr/bin/perl", 0, webCgroup)
	if err := os.WriteFile(filepath.Join(m.Proc, "70/cmdline"), []byte("[kworker/0:1]\x00"), 0o600); err != nil {
		t.Fatal(err)
	}
	m.starts(71, "/usr/bin/python3.12", 0, webCgroup) // Celery and others write their title in brackets
	if err := os.WriteFile(filepath.Join(m.Proc, "71/cmdline"), []byte("[celeryd: celery@web:MainProcess]"), 0o600); err != nil {
		t.Fatal(err)
	}
	hidden := m.starts(72, "/usr/bin/hide", 0, webCgroup)
	if err := os.RemoveAll(filepath.Join(m.Proc, "72")); err != nil {
		t.Fatal(err)
	}
	m.pass(2 * time.Minute)
	for i := range 3 {
		if _, ok := m.program("/usr/bin/hide"); ok != (i == 2) {
			t.Fatalf("look %d: %v", i, ok)
		}
	}
	if p, _ := m.program("/usr/bin/perl"); !slices.Equal(p.Is, []string{IsKernel}) {
		t.Errorf("%+v", p)
	}
	if _, ok := m.program("/usr/bin/python3.12"); ok {
		t.Error("a title in brackets is nobody's false name")
	}
	if hidden.PID != 72 {
		t.Fatal()
	}
	// Something mounted over a process's folder hides it from everybody.
	m.starts(73, "/usr/bin/under", 0, webCgroup)
	if err := os.WriteFile(filepath.Join(m.Proc, "1/mountinfo"), []byte("30 23 0:26 / /proc/73 rw - tmpfs tmpfs rw\n31 23 0:26 / /proc/sys/fs rw - tmpfs tmpfs rw\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	m.told()
	m.told()
	if p, _ := m.program("/usr/bin/under"); !slices.Contains(p.Is, IsHidden) {
		t.Errorf("covered: %+v", p)
	}
}

// A /proc that hides other people's processes from the agent says nothing about hidden ones.
func TestAProcThatHidesProcesses(t *testing.T) {
	m := newMachine(t)
	for pid := uint32(100); pid < 140; pid++ {
		m.starts(pid, "/usr/bin/hide", 0, webCgroup)
		if pid < 112 {
			if err := os.RemoveAll(filepath.Join(m.Proc, fmt.Sprint(pid))); err != nil {
				t.Fatal(err)
			}
		}
	}
	m.pass(2 * time.Minute)
	for range 4 {
		if all := m.told(); len(all) != 0 {
			t.Fatalf("%+v", all)
		}
	}
	if _, looked := m.Look(); looked[PartHidden] != whyDenied {
		t.Errorf("looked: %v", looked)
	}
}

func TestPoolsTorAndTheCloudsKeys(t *testing.T) {
	m := newMachine(t)
	if _, looked := m.Look(); looked[PartPools] != whyList || looked[PartTor] != whyList {
		t.Errorf("without lists: %v", looked)
	}
	if err := m.Take(Known{Date: "2026-12-28", Pools: []string{"pool.lab.example", ".mine.example"}, Relays: []string{"203.0.113.7:9001", "[2001:db8::7]:443", "nonsense"}}); err != nil {
		t.Fatal(err)
	}
	if len(m.marks[listTor]) != 2 || len(m.marks[listCloud]) == 0 {
		t.Errorf("marks: %+v", m.marks)
	}
	pool := netip.MustParseAddr("203.0.113.50")
	m.Answer(boxCgroup, "www.mine.example", []netip.Addr{netip.MustParseAddr("203.0.113.51")})
	m.Answer(boxCgroup, "shop.example", []netip.Addr{netip.MustParseAddr("203.0.113.52")})
	m.Answer(boxCgroup, "blocked.mine.example", []netip.Addr{netip.MustParseAddr("0.0.0.0"), netip.MustParseAddr("192.168.1.4")})
	if len(m.marks[listPool]) != 0 {
		t.Errorf("web pages are no pool: %+v", m.marks[listPool])
	}
	m.Answer(boxCgroup, "EU1.mine.example.", []netip.Addr{pool})
	if !slices.Equal(m.marks[listPool], []netip.AddrPort{netip.AddrPortFrom(pool, 0)}) {
		t.Errorf("marks: %+v", m.marks[listPool])
	}
	l := ebpf.Program{PID: 80, Ino: 5, Start: m.boot(), Names: []string{"miner", "opt"}, Depth: 2, Cgroup: boxCgroup}
	m.logs(ebpf.GuardMark, ebpf.GuardEvent{Program: l, Addr: pool, Port: 443})
	m.logs(ebpf.GuardMark, ebpf.GuardEvent{Program: l, Addr: netip.MustParseAddr("169.254.169.254"), Port: 80})
	l.PID, l.Names, l.Cgroup = 81, []string{"tor", "usr"}, webCgroup
	m.logs(ebpf.GuardMark, ebpf.GuardEvent{Program: l, Addr: netip.MustParseAddr("203.0.113.7"), Port: 9001})
	m.logs(ebpf.GuardMark, ebpf.GuardEvent{Program: l, Addr: netip.MustParseAddr("169.254.169.254"), Port: 80}) // the server itself may
	all, looked := m.Look()
	miner, _ := find(all, "/opt/miner")
	tor, _ := find(all, "/usr/tor")
	if len(miner.To) != 2 || miner.To[0].What != ToCloud && miner.To[1].What != ToCloud || !slices.ContainsFunc(miner.To, func(x To) bool { return x.What == ToPool && x.Name == "mine.example" }) {
		t.Errorf("%+v", miner)
	}
	if len(tor.To) != 1 || tor.To[0].What != ToTor {
		t.Errorf("%+v", tor)
	}
	if looked[PartPools] != ok || looked[PartTor] != ok {
		t.Errorf("%v", looked)
	}
	m.pass(40 * 24 * time.Hour)
	if _, looked = m.Look(); looked[PartTor] != whyList || looked[PartPools] != ok {
		t.Errorf("Tor's list is old: %v", looked)
	}
}

// A new account or password puts another file in the old one's place. The kernel hears of it at the
// next look, and before that when it told of the writing.
func TestAPasswordFileThatIsReplaced(t *testing.T) {
	m := newMachine(t)
	var soon []func()
	m.later = func(_ time.Duration, do func()) { soon = append(soon, do) }
	replace := func() ebpf.FileID {
		t.Helper()
		next, file := filepath.Join(m.Root, "etc/shadow+"), filepath.Join(m.Root, "etc/shadow")
		if err := os.WriteFile(next, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(next, file); err != nil {
			t.Fatal(err)
		}
		id, err := fileID(file)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	is := func(when string, id ebpf.FileID) {
		t.Helper()
		if len(m.secrets) != 1 || m.secrets[id] != 1 {
			t.Errorf("%s: %v, not %v", when, m.secrets, id)
		}
	}
	first := replace()
	m.Look()
	is("the first look", first)
	second := replace()
	m.pass(time.Minute)
	m.Look()
	is("a minute later", second)

	etc, err := fileID(filepath.Join(m.Root, "etc"))
	if err != nil {
		t.Fatal(err)
	}
	wrote := func(folder uint64, file string) {
		m.logs(ebpf.GuardWrote, ebpf.GuardEvent{Program: ebpf.Program{PID: 95, Names: []string{"useradd", "sbin", "usr"}, Depth: 3, Cgroup: loginCgroup}, A: uint32(folders["etc"]), File: file, FileIno: folder})
	}
	wrote(etc.Ino+1, "shadow+") // a container's
	wrote(etc.Ino, "hosts")
	if len(soon) != 0 {
		t.Error("only the machine's own passwords")
	}
	third := replace()
	wrote(etc.Ino, "gshadow+")
	wrote(etc.Ino, "shadow+")
	if len(soon) != 1 {
		t.Fatalf("%d times for one account", len(soon))
	}
	is("not yet", second)
	soon[0]()
	is("in a moment", third)
	fourth := replace()
	wrote(etc.Ino, "nshadow")
	if len(soon) != 2 {
		t.Fatal("not again")
	}
	soon[1]()
	is("the next time", fourth)
}

func TestReadingWipingLeavingAndTryingDoors(t *testing.T) {
	m := newMachine(t)
	if err := os.WriteFile(filepath.Join(m.Root, "var/log/auth.log"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(m.Root, "etc/shadow"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	m.Look()
	if len(m.secrets) != 1 {
		t.Errorf("secrets: %v", m.secrets)
	}
	id, err := fileID(filepath.Join(m.Root, "var/log/auth.log"))
	if err != nil {
		t.Fatal(err)
	}
	cat := ebpf.Program{PID: 90, Ino: 1, Start: m.boot(), Names: []string{"cat", "bin", "usr"}, Depth: 3, Cgroup: boxCgroup}
	m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: cat, A: 1})
	m.logs(ebpf.GuardRead, ebpf.GuardEvent{Program: cat, A: ebpf.SecretToken})
	m.logs(ebpf.GuardEmptied, ebpf.GuardEvent{Program: cat, File: "auth.log", FileIno: id.Ino}) // the machine's own, through a mount
	// One that logrotate has only just made, and a container's own of the same name.
	if err := os.WriteFile(filepath.Join(m.Root, "var/log/btmp"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if id, err = fileID(filepath.Join(m.Root, "var/log/btmp")); err != nil {
		t.Fatal(err)
	}
	m.logs(ebpf.GuardEmptied, ebpf.GuardEvent{Program: cat, File: "btmp", FileIno: id.Ino})
	m.logs(ebpf.GuardEmptied, ebpf.GuardEvent{Program: cat, File: "btmp", FileIno: id.Ino + 1000})
	m.logs(ebpf.GuardEmptied, ebpf.GuardEvent{Program: cat, File: "syslog", FileIno: id.Ino + 1001})
	m.logs(ebpf.GuardEntered, ebpf.GuardEvent{Program: cat})
	scan := ebpf.Program{PID: 91, Ino: 2, Start: m.boot(), Names: []string{"w", "opt"}, Depth: 2, Cgroup: boxCgroup}
	m.logs(ebpf.GuardScan, ebpf.GuardEvent{Program: scan, Port: 23})
	m.scans = []ebpf.Scan{{Cgroup: boxCgroup, Port: 23, Tried: 240, Answered: 3}}
	crawl := ebpf.Program{PID: 92, Ino: 3, Start: m.boot(), Names: []string{"admin", "opt"}, Depth: 2, Cgroup: webCgroup}
	m.logs(ebpf.GuardScan, ebpf.GuardEvent{Program: crawl, Port: 22})
	m.scans = append(m.scans, ebpf.Scan{Cgroup: webCgroup, Port: 22, Tried: 100, Answered: 97})
	all := m.told()
	p, _ := find(all, "/usr/bin/cat")
	at := m.at.Unix()
	if want := []Did{{What: DidLeave, At: at}, {What: DidRead, File: "shadow", At: at}, {What: DidRead, File: "token", At: at}, {What: DidWipe, File: "auth.log", At: at}, {What: DidWipe, File: "btmp", At: at}}; !slices.Equal(p.Did, want) {
		t.Errorf("%+v", p.Did)
	}
	if p, _ = find(all, "/opt/w"); len(p.Did) != 1 || p.Did[0].N != 240 || p.Did[0].Port != 23 {
		t.Errorf("%+v", p)
	}
	if _, there := find(all, "/opt/admin"); there {
		t.Error("most of them answer: that's work")
	}
}

// A container that is only seconds old has no name yet when its programs do something: it is asked
// for again, and what they did isn't lost. What nobody can place isn't told.
func TestAPlaceThatIsKnownLater(t *testing.T) {
	m := newMachine(t)
	place := m.Place
	known := false
	m.Place = func(c uint64, pid uint32) (who.Place, bool) {
		if !known {
			return who.Place{}, false
		}
		return place(c, pid)
	}
	l := m.starts(95, "/bin/busybox", 0, boxCgroup)
	m.logs(ebpf.GuardEntered, ebpf.GuardEvent{Program: l.Program})
	m.logs(ebpf.GuardMark, ebpf.GuardEvent{Program: l.Program, Addr: netip.MustParseAddr("169.254.169.254"), Port: 80})
	l = m.starts(96, "/usr/bin/nsenter", 0, sshCgroup) // a service with a mount namespace of its own
	m.logs(ebpf.GuardEntered, ebpf.GuardEvent{Program: l.Program})
	m.starts(97, "/bin/sh", ebpf.ProgShell|ebpf.ProgByServer, unknownCgroup, by(9, "node"))
	m.starts(98, "/bin/bash", ebpf.ProgShell|ebpf.ProgByServer, webCgroup, by(9, "node"))
	m.Listens = func(p who.Place) bool { return p.Name == "nginx.service" }
	if all := m.told(); len(all) != 0 {
		t.Errorf("before: %+v", all)
	}
	known = true
	all := m.told()
	if len(all) != 2 || all[0].Path != "/bin/bash" || all[1].Path != "/bin/busybox" || len(all[1].Did) != 1 || len(all[1].To) != 1 || all[1].Where.Name != "shop" {
		t.Errorf("after: %+v", all)
	}
}

// A container's name is worth one look: told without it and then with it, one program would be two.
func TestAProgramWaitsForItsContainersName(t *testing.T) {
	m := newMachine(t)
	place, known := m.Place, false
	m.Place = func(c uint64, pid uint32) (who.Place, bool) {
		if !known || c == unknownCgroup {
			return who.Place{Kind: who.Container}, false
		}
		return place(c, pid)
	}
	tied := func(e *ebpf.GuardEvent) { e.Addr, e.Port, e.Up = outside, 4444, []ebpf.Up{{PID: 9, Exe: "node"}} }
	m.starts(60, "/bin/sh", ebpf.ProgShell|ebpf.ProgSocket, boxCgroup, tied)
	m.starts(61, "/bin/ash", ebpf.ProgShell|ebpf.ProgSocket, unknownCgroup, tied)
	if all := m.told(); len(all) != 0 {
		t.Errorf("at once: %+v", all)
	}
	known = true
	m.pass(40 * time.Second)
	if all := m.told(); len(all) != 1 || all[0].Path != "/bin/sh" || all[0].Where.Name != "shop" {
		t.Errorf("with the next look: %+v", all)
	}
	m.pass(40 * time.Second)
	if p, ok := m.program("/bin/ash"); !ok || p.Where != (who.Place{Kind: who.Container}) {
		t.Errorf("one that nobody can name: %+v", p)
	}
}

// Who came through an open door, in whose login something was started, and who wrote a file.
func TestWhereItCameFrom(t *testing.T) {
	m := newMachine(t)
	m.Watch.SetDoors([]uint16{2375})
	if !slices.Equal(m.doors, []uint16{2375}) {
		t.Error("the kernel wasn't told")
	}
	door := func(open uint32, a string, sent uint64) {
		m.logs(ebpf.GuardDoor, ebpf.GuardEvent{A: open, Addr: netip.MustParseAddr(a), Port: 40000, LPort: 2375, FileIno: sent})
	}
	door(1, "198.51.100.9", 0)
	m.pass(3 * time.Second)
	made := m.at
	door(0, "198.51.100.9", 900)
	m.pass(time.Minute)
	door(1, "10.0.0.7", 0)
	if f := m.Made(made); f == nil || f.Addr != "198.51.100.9" || f.Port != 2375 {
		t.Errorf("made: %+v", f)
	}
	// Somebody was there before and after, and nobody when it was made; or only asked who answers.
	if f := m.Made(made.Add(20 * time.Second)); f != nil {
		t.Errorf("made when nobody was there: %+v", f)
	}
	door(1, "198.51.100.77", 0)
	door(0, "198.51.100.77", 180)
	if f := m.Made(m.at); f != nil {
		t.Errorf("a question isn't an order: %+v", f)
	}
	if f := m.Made(m.at); f != nil {
		t.Errorf("a private address: %+v", f)
	}
	// The machine that calls itself by its public address isn't somebody outside.
	m.Own = &known.Own{}
	m.Own.Set([]netip.Addr{netip.MustParseAddr("203.0.113.9")})
	door(1, "203.0.113.9", 0)
	if f := m.Made(m.at); f != nil {
		t.Errorf("the machine's own address: %+v", f)
	}

	asked := 0
	m.Login = func(pids []uint32, _ time.Time) (string, string, bool) {
		if asked++; asked == 1 || !slices.Contains(pids, 500) {
			return "", "", false // the log is read a little later
		}
		return "deploy", "198.51.100.9", true
	}
	in := func(e *ebpf.GuardEvent) { e.Session = 7 }
	m.starts(100, "/usr/bin/bash", ebpf.ProgShell|ebpf.ProgByLogin, loginCgroup, in, func(e *ebpf.GuardEvent) {
		e.Up = []ebpf.Up{{PID: 501, Exe: "sshd"}, {PID: 500, Exe: "sshd"}}
	})
	m.starts(101, "/tmp/.k/run", ebpf.ProgTemp, loginCgroup, in, by(100, "bash"))
	m.pass(2 * time.Minute)
	m.told()
	m.pass(time.Minute)
	if p, _ := m.program("/tmp/.k/run"); p.From == nil || *p.From != (who.From{User: "deploy", Addr: "198.51.100.9"}) || p.Where.Kind != who.Login {
		t.Errorf("%+v %+v", p, p.From)
	}

	m.Named = func(file string) (string, string) {
		if file == "/tmp/.y" {
			return "j1", ""
		}
		return "", ""
	}
	m.starts(102, "/tmp/.y", ebpf.ProgTemp, cronCgroup)
	m.pass(2 * time.Minute)
	if p, _ := m.program("/tmp/.y"); p.From == nil || p.From.Job != "j1" {
		t.Errorf("%+v", p)
	}

	keys := filepath.Join(m.Root, "root/.ssh")
	if err := os.MkdirAll(keys, 0o750); err != nil {
		t.Fatal(err)
	}
	id, err := fileID(keys)
	if err != nil {
		t.Fatal(err)
	}
	sh := ebpf.Program{PID: 103, Names: []string{"busybox", "bin"}, Depth: 2, Cgroup: boxCgroup}
	m.logs(ebpf.GuardWrote, ebpf.GuardEvent{Program: sh, File: "authorized_keys", FileIno: id.Ino})
	m.pass(40 * time.Second)
	if b := m.Wrote("/root/.ssh/authorized_keys", m.at); b == nil || b.Path != "/bin/busybox" || b.Where.Name != "shop" {
		t.Errorf("who wrote it: %+v", b)
	}
	if b := m.Wrote("/root/.ssh/authorized_keys", m.at.Add(time.Hour)); b != nil {
		t.Errorf("an hour later it was somebody else: %+v", b)
	}
	if b := m.Wrote("/etc/passwd", m.at); b != nil {
		t.Errorf("another folder: %+v", b)
	}
	etc, err := fileID(filepath.Join(m.Root, "etc"))
	if err != nil {
		t.Fatal(err)
	}
	wrote := func(name, file string, cgroup uint64) {
		m.logs(ebpf.GuardWrote, ebpf.GuardEvent{Program: ebpf.Program{PID: 104, Names: []string{name, "bin"}, Depth: 2, Cgroup: cgroup}, File: file, FileIno: etc.Ino})
	}
	// What others did in the same folder says nothing; what the file was made from does.
	wrote("dhclient", "resolv.conf", webCgroup)
	wrote("tool", "app.conf.d", webCgroup)
	if b := m.Wrote("/etc/passwd", m.at); b != nil {
		t.Errorf("another file of the folder: %+v", b)
	}
	wrote("sed", "sedAb12Cd", boxCgroup)
	if b := m.Wrote("/etc/passwd", m.at); b == nil || b.Path != "/bin/sed" {
		t.Errorf("one that was renamed to it: %+v", b)
	}
	wrote("useradd", "passwd+", buildCgroup)
	if b := m.Wrote("/etc/passwd", m.at); b == nil || b.Path != "/bin/useradd" {
		t.Errorf("one with its name: %+v", b)
	}
	wrote("vipw", "passwd.edit", webCgroup)
	if b := m.Wrote("/etc/passwd", m.at); b != nil {
		t.Errorf("two could have: %+v", b)
	}
	wrote("sh", "passwd", boxCgroup)
	if b := m.Wrote("/etc/passwd", m.at); b == nil || b.Path != "/bin/sh" {
		t.Errorf("the file itself: %+v", b)
	}
}

// Without eBPF, /proc alone says what runs now; without that, nothing can be said.
func TestWithoutTheKernel(t *testing.T) {
	m := newMachine(t)
	m.Kernel = nil
	_, looked := m.Look()
	if looked[PartPrograms] != whyNoEBPF || looked[PartReads] != whyNoEBPF || looked[PartHidden] != "" {
		t.Errorf("%v", looked)
	}
	dir := filepath.Join(m.Proc, "200")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/tmp/.z (deleted)", filepath.Join(dir, "exe")); err != nil {
		t.Fatal(err)
	}
	stat := "200 (.z) S 1 1 1 0 -1 0 0 0 0 0 5 5 0 0 20 0 1 0 100 0 0"
	if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(stat), 0o600); err != nil {
		t.Fatal(err)
	}
	m.Boot = func() time.Duration { return 3 * time.Minute }
	all, looked := m.Look()
	if p, ok := find(all, "/tmp/.z"); looked[PartPrograms] != whySwept || !ok || !slices.Contains(p.Is, IsGone) || p.Since != m.at.Add(time.Second-3*time.Minute).Unix() {
		t.Errorf("%v %+v", looked, all)
	}
}

// A node with an old kernel on ARM tells of starts alone: whether one still runs is asked of
// /proc, which shows everybody that much.
func TestOnlyStartsAreSeen(t *testing.T) {
	m := newMachine(t)
	m.Can = ebpf.GuardCan{}
	_, looked := m.Look()
	if looked[PartPrograms] != whyStarted {
		t.Errorf("%v", looked)
	}
	dir := filepath.Join(m.Proc, "210")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	stat := func(start string) {
		if err := os.WriteFile(filepath.Join(dir, "stat"), []byte("210 (.x) S 1 1 1 0 -1 0 0 0 0 0 5 5 0 0 20 0 1 0 "+start+" 0 0"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	stat("360000")
	m.starts(210, "/tmp/.x", ebpf.ProgTemp, boxCgroup)
	for range 3 {
		m.pass(time.Minute)
		if p, ok := m.program("/tmp/.x"); ok != (m.boot() >= time.Hour+time.Minute) || p.Ended != 0 {
			t.Errorf("it runs: %v %+v", ok, p)
		}
	}
	stat("400000") // the number is somebody else's now
	m.pass(time.Minute)
	if p, _ := m.program("/tmp/.x"); p.Ended == 0 {
		t.Errorf("it is over: %+v", p)
	}
}

// An agent that starts again still knows that a program's file was deleted right after the start,
// and one that a clean-up of /tmp took away after days isn't that.
func TestWhenAFileWasDeleted(t *testing.T) {
	m := newMachine(t)
	m.at = m.at.Add(30 * 24 * time.Hour)
	run := func(pid uint32, path string, cgroup uint64, age, gone time.Duration) {
		l := m.starts(pid, path, ebpf.ProgTemp|ebpf.ProgGone, cgroup)
		l.Start = m.boot() - age
		l.Changed = m.at.Add(-gone).Unix()
	}
	m.procs = nil
	run(220, "/tmp/a", webCgroup, 5*24*time.Hour, 5*24*time.Hour-time.Minute)
	run(221, "/tmp/b", webCgroup, 20*24*time.Hour, 10*24*time.Hour)
	run(222, "/tmp/c", webCgroup, 20*24*time.Hour, 20*24*time.Hour+time.Second) // deleted, then started
	run(223, "/tmp/d", boxCgroup, 20*24*time.Hour, 90*24*time.Hour)             // overlayfs may keep the image's time
	m.procs = nil                                                               // the agent saw none of them start
	all := m.told()
	for path, want := range map[string]bool{"/tmp/a": true, "/tmp/b": false, "/tmp/c": true, "/tmp/d": false} {
		if p, ok := find(all, path); !ok || slices.Contains(p.Is, IsGone) != want {
			t.Errorf("%s: %+v", path, p)
		}
	}
}

func TestWhatAnOldKernelDoesNotShow(t *testing.T) {
	m := newMachine(t)
	m.Can = ebpf.GuardCan{All: true}
	m.NoNames = true
	_, looked := m.Look()
	if looked[PartPrograms] != ok || looked[PartReads] != whyKernel || looked[PartWipes] != whyKernel || looked[PartEscapes] != whyKernel || looked[PartPools] != whyNoNames {
		t.Errorf("%v", looked)
	}
}

// A path is somebody else's text: it leaves without a person's name and without anything a
// screen would take for more than text.
func TestAPathIsOnlyText(t *testing.T) {
	for in, want := range map[string]string{
		"/home/jane/.cache/x":       "/home/***/.cache/x",
		"/data/home/jane/x":         "/data/home/***/x",
		"/home/x":                   "/home/x",
		"/tmp/a\nb\x1b[31m\u202e.x": "/tmp/a?b?[31m?.x",
		"/tmp/\xff":                 "/tmp/?",
		"/tmp/" + strings.Repeat("é", 600) + "/end": "/…" + strings.Repeat("é", maxPath-4) + "/end",
	} {
		if got := tell(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func TestAHiddenName(t *testing.T) {
	for file, want := range map[string]bool{
		".x": true, "a/.b/c": true, ".tmp/x": true, ".tmpfile/x": true, "..x": true,
		"x": false, "a.b/c": false,
		// An AppImage's own mount, and the folder every program written in Rust makes.
		".mount_NextclAbCdEf/usr/bin/nextcloud": false, ".tmpAb3dE9/rustup-init": false, ".tmpAb3dE9/.x": true,
	} {
		if got := dotted(file); got != want {
			t.Errorf("%s: %v", file, got)
		}
	}
}

func TestNamesThatAreTheKernelsOwn(t *testing.T) {
	for _, c := range []struct{ comm, first, want string }{
		{"kworker/u8:3", "kworker/u8:3", "kworker"}, {"perl", "[kworker/0:0]", "kworker"}, {"x", "[ksoftirqd/1]", "ksoftirqd"},
		{"bash", "-bash", ""}, {"python3", "[celeryd: a]", ""}, {"lxc-start", "[lxc monitor] /var/lib/lxc a", ""}, {"sshd", "sshd: root", ""},
		{"kswapd0", "x", "kswapd0"}, {"irqbalance", "/usr/sbin/irqbalance", ""}, {"migrationd", "migrationd", ""},
	} {
		if got := pretends(c.comm, c.first); got != c.want {
			t.Errorf("%q %q: %q, want %q", c.comm, c.first, got, c.want)
		}
	}
}

// However many programs somebody starts, the report stays small, and the worst are in it.
func TestAFloodOfPrograms(t *testing.T) {
	m := newMachine(t)
	for i := range 3 * maxProcs / 2 {
		m.logs(ebpf.GuardStart, ebpf.GuardEvent{Program: ebpf.Program{PID: uint32(1000 + i), Ino: uint64(i), Flags: ebpf.ProgTemp, Start: m.boot(), Names: []string{fmt.Sprint("x", i), "tmp"}, Depth: 2, Cgroup: webCgroup}}) //nolint:gosec // small
	}
	m.starts(5, "/usr/bin/bash", ebpf.ProgShell|ebpf.ProgSocket, webCgroup, by(4, "sh"), func(e *ebpf.GuardEvent) { e.Addr, e.Port, e.LPort = outside, 443, 50000 })
	for i := range 200 {
		m.starts(uint32(100_000+i), fmt.Sprint("/tmp/y", i), ebpf.ProgTemp, webCgroup) //nolint:gosec // small
	}
	m.pass(2 * time.Minute)
	all := m.told()
	if len(all) != MaxPrograms || !slices.ContainsFunc(all, func(p Program) bool { return p.Tied != nil }) {
		t.Errorf("%d programs", len(all))
	}
	if b, err := json.Marshal(all); err != nil || len(b) > 40_000 {
		t.Errorf("%d bytes, %v", len(b), err)
	}
	if len(m.procs) > maxProcs {
		t.Errorf("%d kept", len(m.procs))
	}
}

func TestAProgramThatUsesAWholeCore(t *testing.T) {
	m := newMachine(t)
	m.starts(300, "/opt/xmrig", ebpf.ProgMiner, webCgroup)
	used := func(ticks int) {
		stat := fmt.Sprintf("300 (xmrig) R 1 1 1 0 -1 0 0 0 0 0 %d 0 0 0 20 0 1 0 100 0 0", ticks)
		if err := os.WriteFile(filepath.Join(m.Proc, "300/stat"), []byte(stat), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	used(100)
	m.told()
	m.pass(time.Minute)
	used(5800)
	if p, _ := m.program("/opt/xmrig"); p.CPU != 100 || p.Hot {
		t.Errorf("after a minute: %+v", p)
	}
	m.pass(10 * time.Minute)
	used(5800 + 59_000)
	if p, _ := m.program("/opt/xmrig"); !p.Hot {
		t.Errorf("after eleven: %+v", p)
	}
}

func BenchmarkLook(b *testing.B) {
	m := &machine{at: epoch.Add(time.Hour), marks: map[uint8][]netip.AddrPort{}}
	m.Watch = &Watch{Kernel: m, Can: ebpf.GuardCan{All: true}, Proc: b.TempDir(), Now: func() time.Time { return m.at }, Boot: m.boot}
	for i := range 500 {
		m.running = append(m.running, ebpf.Looked{Program: ebpf.Program{PID: uint32(i + 1), Ino: 7, Names: []string{"nginx", "sbin", "usr"}, Depth: 3, Comm: "nginx"}, //nolint:gosec // small
			Conns: []ebpf.Conn{{Addr: outside, Port: 443, Established: true}}})
	}
	b.ReportAllocs()
	for b.Loop() {
		m.Look()
	}
}

// BenchmarkSecretFiles is what looking for the files with passwords and keys costs once a minute, on
// a machine with 100 people.
func BenchmarkSecretFiles(b *testing.B) {
	root := b.TempDir()
	put := func(file, content string) {
		if err := os.MkdirAll(filepath.Join(root, filepath.Dir(file)), 0o750); err != nil {
			b.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, file), []byte(content), 0o600); err != nil {
			b.Fatal(err)
		}
	}
	passwd := ""
	for i := range 100 {
		home := fmt.Sprintf("home/p%d", i)
		passwd += fmt.Sprintf("p%d:x:%d:%d::/%s:/bin/bash\n", i, 1000+i, 1000+i, home)
		for _, f := range []string{"id_ed25519", "id_ed25519.pub", "known_hosts", "authorized_keys", "config"} {
			put(filepath.Join(home, ".ssh", f), "")
		}
		put(filepath.Join(home, ".docker/config.json"), "")
	}
	put("etc/passwd", passwd)
	put("etc/shadow", "")
	w := &Watch{Root: root, Proc: filepath.Join(root, "proc")}
	b.ReportAllocs()
	for b.Loop() {
		if found, _ := w.secretFiles(); len(found) != 201 {
			b.Fatalf("%d found", len(found))
		}
	}
}
