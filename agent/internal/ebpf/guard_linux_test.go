// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package ebpf

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

// What the guard sees of harmless stand-ins (WATCHLOG_EBPF_TEST=1, as root): a program in a
// temporary folder, in memory only and with its file deleted, a shell on a connection, files
// with secrets, folders and logs that are touched, a step into the machine's mount namespace,
// many addresses in a minute.
func TestGuard(t *testing.T) {
	if os.Getenv("WATCHLOG_EBPF_TEST") != "1" {
		t.Skip("set WATCHLOG_EBPF_TEST=1")
	}
	t.Run("server", func(t *testing.T) { testGuard(t, false) })
	t.Run("node", func(t *testing.T) { testGuard(t, true) })
}

func testGuard(t *testing.T, node bool) {
	g, err := StartGuard(node)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	t.Logf("this kernel: %+v", g.Can)
	events := make(chan GuardEvent, 4096)
	go func() { _ = g.Read(func(e GuardEvent) { events <- e }) }()
	wait := func(t *testing.T, what string, is func(GuardEvent) bool) GuardEvent {
		t.Helper()
		deadline := time.After(5 * time.Second)
		for {
			select {
			case e := <-events:
				if is(e) {
					return e
				}
			case <-deadline:
				t.Fatalf("not seen: %s", what)
			}
		}
	}
	// allowed skips what a container that is set up like the agent may not do.
	allowed := func(t *testing.T, err error, out []byte) {
		t.Helper()
		if errors.Is(err, os.ErrPermission) || strings.Contains(strings.ToLower(string(out)), "not permitted") {
			t.Skipf("not allowed here: %v %s", err, out)
		}
		if err != nil {
			t.Fatalf("%v %s", err, out)
		}
	}
	// about is what the kernel says of a running process, asked as a server's or a node's agent does.
	about := func(t *testing.T, pid uint32) (Looked, bool) {
		t.Helper()
		if node {
			stat := "/proc/" + strconv.Itoa(int(pid)) + "/stat"
			return g.Ask(func() error { _, err := os.ReadFile(stat); return err }) //nolint:gosec // a process's numbers
		}
		all, err := g.All()
		if err != nil {
			t.Fatal(err)
		}
		for _, l := range all {
			if l.PID == pid {
				return l, true
			}
		}
		return Looked{}, false
	}
	names := map[string]NameKind{"sh": NameShell, "bash": NameShell, "dash": NameShell, "busybox": NameBox, "ebpf.test": NameServer}
	if err := g.SetNames(names); err != nil {
		t.Fatal(err)
	}
	if err := g.SetNames(map[string]NameKind{"a-name-that-is-too-long": NameShell}); err == nil {
		t.Error("a name the kernel can't hold is refused")
	}
	// Nothing is told before it is known whose processes these are.
	if err := exec.Command("sh", "-c", ": | sh").Run(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if n := len(events); n > 0 {
		t.Errorf("%d events before it began", n)
	}
	if err := g.Begin(); err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// The stand-in is this test's own binary, copied: it does what it is told and nothing else.
	copyTo := func(t *testing.T, w io.Writer) {
		t.Helper()
		f, err := os.Open(self) //nolint:gosec // this binary
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = f.Close() }()
		if _, err := io.Copy(w, f); err != nil {
			t.Fatal(err)
		}
	}
	start := func(t *testing.T, path, do string) *exec.Cmd {
		t.Helper()
		cmd := exec.Command(path, "-test.run=^TestGuardStandIn$") //nolint:gosec // a copy of this binary
		cmd.Env = append(os.Environ(), "WATCHLOG_STAND_IN="+do)
		if err := cmd.Start(); err != nil {
			if errors.Is(err, os.ErrPermission) {
				t.Skip("programs can't be started from here (noexec)")
			}
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		return cmd
	}
	// put copies the stand-in into a folder of its own below one, and answers its path.
	put := func(t *testing.T, below, name string, deeper ...string) string {
		t.Helper()
		dir, err := os.MkdirTemp(below, "wl-guard")
		if err != nil {
			t.Skip("can't write to " + below)
		}
		t.Cleanup(func() { _ = os.RemoveAll(dir) })
		at := filepath.Join(append([]string{dir}, deeper...)...)
		if err := os.MkdirAll(at, 0o700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(at, name)
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY, 0o700) //nolint:gosec // our own folder
		if err != nil {
			t.Fatal(err)
		}
		copyTo(t, f)
		_ = f.Close()
		return path
	}
	asks := g.Can.All || node && g.Can.Look
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { _, _ = io.Copy(io.Discard, c); _ = c.Close() }()
		}
	}()
	there := netip.MustParseAddrPort(ln.Addr().String())

	t.Run("a program in a temporary folder and whom it talks to", func(t *testing.T) {
		dir, err := os.MkdirTemp("/tmp", "wl-guard")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = os.RemoveAll(dir) }()
		path := filepath.Join(dir, ".x")
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY, 0o700) //nolint:gosec // our own folder
		if err != nil {
			t.Fatal(err)
		}
		copyTo(t, f)
		_ = f.Close()
		cmd := start(t, path, "connect "+there.String())
		pid := uint32(cmd.Process.Pid) //nolint:gosec // a pid
		e := wait(t, "the start", func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == pid })
		if !e.Has(ProgTemp) || e.Any(ProgGone|ProgMemory|ProgShell) || e.Path() != path || e.Comm != ".x" {
			t.Errorf("started: %+v %s", e.Program, e.Path())
		}
		if len(e.Up) == 0 || e.Up[0].PID != uint32(os.Getpid()) || e.Up[0].Exe != filepath.Base(self)[:min(15, len(filepath.Base(self)))] { //nolint:gosec // a pid
			t.Errorf("by: %+v", e.Up)
		}
		c := wait(t, "its connection", func(e GuardEvent) bool { return e.Kind == GuardConnect && e.PID == pid })
		if c.Addr != there.Addr() || c.Port != there.Port() || c.Path() != path {
			t.Errorf("connects: %+v", c)
		}
		if node && !g.Can.Look || !node && !g.Can.All {
			t.Skip("this kernel doesn't answer about a running program")
		}
		l, ok := about(t, pid)
		for range 20 { // the event comes before the connection is there
			if len(l.Conns) > 0 && l.Conns[0].Established {
				break
			}
			time.Sleep(50 * time.Millisecond)
			l, ok = about(t, pid)
		}
		if !ok || l.PID != pid || !l.Has(ProgTemp) || l.Path() != path || l.Start != e.Start || l.Any(ProgGone) {
			t.Errorf("asked: %v %+v", ok, l)
		}
		if len(l.Conns) != 1 || l.Conns[0].Addr != there.Addr() || l.Conns[0].Port != there.Port() || !l.Conns[0].Established {
			t.Errorf("its connections: %+v", l.Conns)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if l, ok := about(t, pid); !ok || !l.Has(ProgGone|ProgTemp) || l.Path() != path || time.Since(time.Unix(l.Changed, 0)).Abs() > 5*time.Second {
			t.Errorf("with its file deleted: %v %+v %s", ok, l.Program, l.Path())
		}
	})
	t.Run("a program without a file", func(t *testing.T) {
		fd, err := unix.MemfdCreate("wl", 0)
		if err != nil {
			t.Fatal(err)
		}
		f := os.NewFile(uintptr(fd), "wl") //nolint:gosec // a file descriptor
		copyTo(t, f)
		cmd := start(t, "/proc/"+strconv.Itoa(os.Getpid())+"/fd/"+strconv.Itoa(fd), "wait")
		_ = f.Close()
		pid := uint32(cmd.Process.Pid) //nolint:gosec // a pid
		e := wait(t, "the start", func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == pid })
		if !e.Has(ProgMemory) || e.Any(ProgGone|ProgTemp) {
			t.Errorf("started: %+v", e.Program)
		}
	})
	t.Run("a shell on a connection", func(t *testing.T) {
		c, err := net.Dial("tcp4", there.String())
		if err != nil {
			t.Fatal(err)
		}
		f, err := c.(*net.TCPConn).File()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command("sh", "-c", "sleep 1; true")
		cmd.Stdin, cmd.Stdout = f, f
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait(); _ = f.Close(); _ = c.Close() }()
		pid := uint32(cmd.Process.Pid) //nolint:gosec // a pid
		e := wait(t, "the shell", func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == pid })
		if !e.Has(ProgShell|ProgSocket) || e.Addr != there.Addr() || e.Port != there.Port() || e.LPort != netip.MustParseAddrPort(c.LocalAddr().String()).Port() {
			t.Errorf("the shell: %+v", e)
		}
	})
	t.Run("busybox is what it was called as", func(t *testing.T) {
		dir, err := os.MkdirTemp("/tmp", "wl-box")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = os.RemoveAll(dir) }()
		box := filepath.Join(dir, "busybox")
		f, err := os.OpenFile(box, os.O_CREATE|os.O_WRONLY, 0o700) //nolint:gosec // our own folder
		if err != nil {
			t.Fatal(err)
		}
		copyTo(t, f)
		_ = f.Close()
		for _, name := range []string{"a-longer-name", "sh"} {
			shell := name == "sh"
			if err := os.Symlink(box, filepath.Join(dir, name)); err != nil {
				t.Fatal(err)
			}
			cmd := start(t, filepath.Join(dir, name), "wait")
			pid := uint32(cmd.Process.Pid) //nolint:gosec // a pid
			if e := wait(t, name, func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == pid }); e.Has(ProgShell) != shell || e.Comm != name || e.Path() != box {
				t.Errorf("%s: %+v", name, e.Program)
			}
			if node && !g.Can.Look || !node && !g.Can.All {
				continue
			}
			// Many others were looked at with the same memory: nothing of them may stay.
			if _, ok := about(t, uint32(os.Getpid())); !ok { //nolint:gosec // a pid
				t.Error("nothing about this test itself")
			}
			if l, ok := about(t, pid); !ok || l.Has(ProgShell) != shell || l.Comm != name {
				t.Errorf("%s, asked: %+v", name, l.Program)
			}
		}
	})
	t.Run("a shell a server starts", func(t *testing.T) {
		// This test plays the server: its name is on the list.
		if len(filepath.Base(self)) > 15 {
			t.Skip("the binary's name is too long")
		}
		if err := g.SetNames(map[string]NameKind{filepath.Base(self): NameServer}); err != nil {
			t.Fatal(err)
		}
		// A server that has only just started runs its start script's: nothing is told, and that
		// doesn't hide the one that comes later.
		if err := g.SetSettled(time.Hour); err != nil {
			t.Fatal(err)
		}
		early := exec.Command("sh", "-c", "sleep 0.1; true")
		if err := early.Run(); err != nil { // to its end: it is told a moment after it has started
			t.Fatal(err)
		}
		if err := g.SetSettled(0); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command("sh", "-c", "sleep 0.1; true")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = cmd.Wait() }()
		first, pid := uint32(early.Process.Pid), uint32(cmd.Process.Pid) //nolint:gosec // pids
		e := wait(t, "the shell", func(e GuardEvent) bool { return e.Kind == GuardStart && (e.PID == pid || e.PID == first) })
		if e.PID != pid || !e.Has(ProgShell|ProgByServer) || e.Any(ProgSocket) || e.Up[0].PID != uint32(os.Getpid()) { //nolint:gosec // a pid
			t.Errorf("the shell (%d, not %d): %+v", pid, first, e.Program)
		}
		// One with a new thread for each visitor has run as long as its first.
		python, err := exec.LookPath("python3")
		if err != nil {
			t.Skip("no python3 here")
		}
		if python, err = filepath.EvalSymlinks(python); err != nil {
			t.Fatal(err)
		}
		if err := g.SetNames(map[string]NameKind{filepath.Base(python): NameServer}); err != nil {
			t.Fatal(err)
		}
		if err := g.SetSettled(time.Second); err != nil {
			t.Fatal(err)
		}
		cmd = exec.Command(python, "-c", `import subprocess, threading, time
time.sleep(1.5)
t = threading.Thread(target=lambda: subprocess.run(["sh", "-c", "sleep 0.1; true"])); t.start(); t.join()`) //nolint:gosec // the machine's own python
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = cmd.Wait() }()
		pid = uint32(cmd.Process.Pid) //nolint:gosec // a pid
		wait(t, "the shell of a server's thread", func(e GuardEvent) bool {
			return e.Kind == GuardStart && e.Has(ProgShell|ProgByServer) && len(e.Up) > 0 && e.Up[0].PID == pid
		})
	})
	t.Run("a shell whose own parent is over", func(t *testing.T) {
		// What docker exec or kubectl exec leaves running goes to the container's first program.
		// The stand-in plays that one, and a server.
		if _, err := exec.LookPath("python3"); err != nil {
			t.Skip("no python3 here")
		}
		path := put(t, "/tmp", "wl-adopts")
		if err := g.SetNames(map[string]NameKind{filepath.Base(path): NameServer}); err != nil {
			t.Fatal(err)
		}
		if err := g.SetSettled(0); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(path, "-test.run=^TestGuardStandIn$") //nolint:gosec // a copy of this binary
		cmd.Env = append(os.Environ(), "WATCHLOG_STAND_IN=adopt")
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		server := uint32(cmd.Process.Pid) //nolint:gosec // a pid
		var left, its uint32
		t.Cleanup(func() {
			for _, pid := range []uint32{left, its} {
				if pid > 1 {
					_ = syscall.Kill(int(pid), syscall.SIGKILL)
				}
			}
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		})
		if _, err := fmt.Fscan(out, &left, &its); err != nil {
			t.Fatal(err)
		}
		// One in the server's own session is the server's, however it came down to it.
		e := wait(t, "the server's own", func(e GuardEvent) bool { return e.Kind == GuardStart && e.Has(ProgShell|ProgByServer) })
		if e.PID != its || e.Up[0].PID != server {
			t.Errorf("a shell of the server's session (%d, not %d): %+v", its, left, e.Program)
		}
		if !asks {
			return
		}
		if l, ok := about(t, left); !ok || !l.Has(ProgShell) || len(l.Up) > 0 {
			t.Errorf("the one left behind, asked: %+v", l.Program)
		}
		if l, ok := about(t, its); !ok || len(l.Up) == 0 || l.Up[0].PID != server {
			t.Errorf("the server's own, asked: %+v", l.Program)
		}
	})
	t.Run("an address on the list", func(t *testing.T) {
		if err := g.SetMarks(7, []netip.AddrPort{there}); err != nil {
			t.Fatal(err)
		}
		c, err := net.Dial("tcp4", there.String())
		if err != nil {
			t.Fatal(err)
		}
		_ = c.Close()
		e := wait(t, "the mark", func(e GuardEvent) bool { return e.Kind == GuardMark })
		if e.A != 7 || e.Addr != there.Addr() || e.PID != uint32(os.Getpid()) { //nolint:gosec // a pid
			t.Errorf("marked: %+v", e)
		}
		if err := g.SetMarks(7, nil); err != nil {
			t.Error(err)
		}
	})
	t.Run("a visitor at a watched port", func(t *testing.T) {
		if err := g.SetDoors([]uint16{there.Port()}); err != nil {
			t.Fatal(err)
		}
		c, err := net.Dial("tcp4", there.String())
		if err != nil {
			t.Fatal(err)
		}
		mine := netip.MustParseAddrPort(c.LocalAddr().String()).Port()
		e := wait(t, "the visitor", func(e GuardEvent) bool { return e.Kind == GuardDoor && e.A == 1 })
		if e.LPort != there.Port() || e.Port != mine || e.Addr != there.Addr() {
			t.Errorf("the visitor: %+v", e)
		}
		if _, err := c.Write([]byte("an order")); err != nil {
			t.Fatal(err)
		}
		_ = c.Close()
		if e := wait(t, "the end of the visit", func(e GuardEvent) bool { return e.Kind == GuardDoor && e.A == 0 && e.Port == mine }); e.LPort != there.Port() || e.Addr != there.Addr() || e.FileIno != 9 || len(e.Up) != 0 {
			t.Errorf("the end of the visit: %+v", e)
		}
		if err := g.SetDoors(nil); err != nil {
			t.Error(err)
		}
	})
	t.Run("a thread with a name of its own is its program", func(t *testing.T) {
		path := put(t, "/tmp", "many-threads")
		cmd := start(t, path, "thread "+there.String())
		pid := uint32(cmd.Process.Pid) //nolint:gosec // a pid
		e := wait(t, "the start", func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == pid })
		c := wait(t, "the thread's connection", func(e GuardEvent) bool { return e.Kind == GuardConnect && e.PID == pid })
		if c.Comm != "many-threads" || c.Start != e.Start || c.Path() != path {
			t.Errorf("the thread's: %+v, the program's: %+v", c.Program, e.Program)
		}
	})
	t.Run("a copy that was never started", func(t *testing.T) {
		if !asks {
			t.Skip("this kernel doesn't answer about a running program")
		}
		path := put(t, "/tmp", "two-of-it")
		cmd := exec.Command(path, "-test.run=^TestGuardStandIn$") //nolint:gosec // a copy of this binary
		cmd.Env = append(os.Environ(), "WATCHLOG_STAND_IN=fork "+there.String())
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		allowed(t, cmd.Start(), nil)
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		line, err := bufio.NewReader(out).ReadString('\n')
		n, err2 := strconv.ParseUint(strings.TrimSpace(line), 10, 32)
		if err != nil || err2 != nil {
			t.Fatal(line, err, err2)
		}
		t.Cleanup(func() { _ = syscall.Kill(int(n), syscall.SIGKILL) }) //nolint:gosec // a pid
		pid := uint32(n)
		if l, ok := about(t, pid); !ok || !l.Has(ProgTemp) || l.Path() != path {
			t.Fatalf("asked: %v %+v", ok, l.Program)
		}
		if c := wait(t, "the copy's connection", func(e GuardEvent) bool { return e.Kind == GuardConnect && e.PID == pid }); c.Path() != path {
			t.Errorf("connects: %+v", c.Program)
		}
	})
	t.Run("a process whose first thread has ended", func(t *testing.T) {
		if !asks {
			t.Skip("this kernel doesn't answer about a running program")
		}
		path := put(t, "/tmp", "headless")
		cmd := start(t, path, "headless")
		pid := uint32(cmd.Process.Pid) //nolint:gosec // a pid
		for range 50 {
			if b, _ := os.ReadFile("/proc/" + strconv.Itoa(cmd.Process.Pid) + "/stat"); strings.Contains(string(b), ") Z ") { //nolint:gosec // a process's numbers
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		l, ok := about(t, pid)
		if !ok || l.PID != pid || !l.Has(ProgTemp) || l.Path() != path || l.Comm != "headless" {
			t.Errorf("asked: %v %+v", ok, l.Program)
		}
		if node {
			return
		}
		all, err := g.All()
		if err != nil {
			t.Fatal(err)
		}
		if n := len(slices.DeleteFunc(all, func(l Looked) bool { return l.PID != pid })); n != 1 {
			t.Errorf("it is in the list %d times", n)
		}
	})
	t.Run("a path deeper than any program's", func(t *testing.T) {
		deep := strings.Split(strings.Repeat("a", 40), "")
		pid := uint32(start(t, put(t, "/tmp", ".deep", deep...), "wait").Process.Pid) //nolint:gosec // a pid
		if e := wait(t, "the start", func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == pid }); !e.Has(ProgTemp) || e.Any(ProgDeep) || !e.Cut() || e.Names[0] != ".deep" || e.Depth < 42 {
			t.Errorf("started: %+v", e.Program)
		}
		if !asks {
			return
		}
		pid = uint32(start(t, put(t, "/opt", "deep", deep...), "wait").Process.Pid) //nolint:gosec // a pid
		l, ok := about(t, pid)
		for i := 0; i < 20 && l.Comm != "deep"; i++ { // it is there a moment before its program is
			time.Sleep(50 * time.Millisecond)
			l, ok = about(t, pid)
		}
		if !ok || l.Any(ProgTemp|ProgDeep) || l.Depth < 42 {
			t.Errorf("in no temporary folder: %v %+v", ok, l.Program)
		}
	})
	t.Run("a flood of one kind hides no other", func(t *testing.T) {
		before := g.Lost()
		pid := uint32(start(t, put(t, "/tmp", "restless"), "many").Process.Pid) //nolint:gosec // a pid
		wait(t, "its first connection", func(e GuardEvent) bool { return e.Kind == GuardConnect && e.PID == pid })
		other := uint32(start(t, put(t, "/tmp", "other"), "wait").Process.Pid) //nolint:gosec // a pid
		wait(t, "another program's start", func(e GuardEvent) bool { return e.Kind == GuardStart && e.PID == other })
		time.Sleep(200 * time.Millisecond)
		if now := g.Lost(); now[GuardConnect] <= before[GuardConnect] || now[GuardStart] != before[GuardStart] {
			t.Errorf("lost before: %v, now: %v", before, now)
		}
	})
	t.Run("files with secrets, folders and logs", func(t *testing.T) {
		if !g.Can.Files || !g.Can.Logs {
			t.Skip("this kernel doesn't show opened files: " + g.Can.Why)
		}
		dir := t.TempDir()
		secret := filepath.Join(dir, "shadow")
		if err := os.WriteFile(secret, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		var st syscall.Stat_t
		if err := syscall.Stat(secret, &st); err != nil {
			t.Fatal(err)
		}
		if err := g.SetSecrets(map[FileID]uint8{{Ino: st.Ino, Name: "shadow"}: 3}); err != nil {
			t.Fatal(err)
		}
		if _, err := os.ReadFile(secret); err != nil { //nolint:gosec // our own file
			t.Fatal(err)
		}
		e := wait(t, "the read", func(e GuardEvent) bool { return e.Kind == GuardRead && e.FileIno == st.Ino })
		if e.A != 3 || e.PID != uint32(os.Getpid()) { //nolint:gosec // a pid
			t.Errorf("read: %+v", e)
		}
		// One that is opened to be written, too.
		both := filepath.Join(dir, "gshadow")
		if err := os.WriteFile(both, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := syscall.Stat(both, &st); err != nil {
			t.Fatal(err)
		}
		if err := g.SetSecrets(map[FileID]uint8{{Ino: st.Ino, Name: "gshadow"}: 2}); err != nil {
			t.Fatal(err)
		}
		f, err := os.OpenFile(both, os.O_RDWR, 0) //nolint:gosec // our own file
		if err != nil {
			t.Fatal(err)
		}
		_ = f.Close()
		if e := wait(t, "opened for both", func(e GuardEvent) bool { return e.Kind == GuardRead && e.FileIno == st.Ino }); e.A != 2 {
			t.Errorf("read: %+v", e)
		}
		if err := g.SetFolders(map[string]uint8{"wl-cron.d": 5}); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(filepath.Join(dir, "wl-cron.d"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "wl-cron.d", "job"), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		if e := wait(t, "the write", func(e GuardEvent) bool { return e.Kind == GuardWrote }); e.A != 5 || e.File != "job" {
			t.Errorf("wrote: %+v", e)
		}
		// The same program writes another one there.
		if err := os.WriteFile(filepath.Join(dir, "wl-cron.d", "second"), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		if e := wait(t, "the second write", func(e GuardEvent) bool { return e.Kind == GuardWrote }); e.File != "second" {
			t.Errorf("wrote: %+v", e)
		}
		if err := g.SetLogs([]string{"wl-guard.log"}); err != nil {
			t.Fatal(err)
		}
		log := "/var/log/wl-guard.log"
		if err := os.WriteFile(log, []byte("a line"), 0o600); err != nil {
			t.Skip("no /var/log to write to")
		}
		if err := os.Truncate(log, 0); err != nil {
			t.Fatal(err)
		}
		if e := wait(t, "the log cut", func(e GuardEvent) bool { return e.Kind == GuardEmptied }); e.File != "wl-guard.log" || e.A != 1 {
			t.Errorf("cut: %+v", e)
		}
		if err := os.Remove(log); err != nil {
			t.Fatal(err)
		}
		if e := wait(t, "the log deleted", func(e GuardEvent) bool { return e.Kind == GuardDeleted }); e.File != "wl-guard.log" || e.A != 1 {
			t.Errorf("deleted: %+v", e)
		}
		// What a container runtime clears away lies deeper: nobody's log but a container's.
		deeper := filepath.Join(dir, "fs", "var", "log")
		if err := os.MkdirAll(deeper, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(deeper, "wl-guard.log"), []byte("a line"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.RemoveAll(filepath.Join(dir, "fs")); err != nil {
			t.Fatal(err)
		}
		if e := wait(t, "a container's log deleted", func(e GuardEvent) bool { return e.Kind == GuardDeleted }); e.File != "wl-guard.log" || e.A != 0 {
			t.Errorf("deleted deeper: %+v", e)
		}
		// Where the logs have a disk of their own, its root has no name: the agent decides.
		if _, err := exec.LookPath("unshare"); err != nil {
			return
		}
		out, err := exec.Command("unshare", "-m", "sh", "-c", "mount -t tmpfs none /var/log && echo a line > /var/log/wl-guard.log && rm /var/log/wl-guard.log").CombinedOutput()
		allowed(t, err, out)
		if e := wait(t, "the log on its own disk", func(e GuardEvent) bool { return e.Kind == GuardDeleted }); e.File != "wl-guard.log" || e.A != 0 {
			t.Errorf("deleted on its own disk: %+v", e)
		}
	})
	t.Run("a step into the machine's mount namespace", func(t *testing.T) {
		if !g.Can.Enter {
			t.Skip("this kernel doesn't show it: " + g.Can.Why)
		}
		var st syscall.Stat_t
		if err := syscall.Stat("/proc/self/ns/mnt", &st); err != nil {
			t.Fatal(err)
		}
		if err := g.SetHost(uint32(st.Ino)); err != nil { //nolint:gosec // a namespace's number
			t.Fatal(err)
		}
		in, err := exec.LookPath("nsenter")
		if err != nil {
			t.Skip("no nsenter here")
		}
		cmd := exec.Command(in, "-t", strconv.Itoa(os.Getpid()), "-m", "true") //nolint:gosec // our own process
		cmd.SysProcAttr = &syscall.SysProcAttr{Cloneflags: syscall.CLONE_NEWNS}
		out, err := cmd.CombinedOutput()
		allowed(t, err, out)
		if e := wait(t, "the step", func(e GuardEvent) bool { return e.Kind == GuardEntered }); !strings.HasPrefix(e.Comm, "nsenter") && e.Comm != "busybox" {
			t.Errorf("entered: %+v", e)
		}
	})
	t.Run("many addresses in a minute", func(t *testing.T) {
		const port = 2323
		if err := g.SetScanPorts([]uint16{port}); err != nil {
			t.Fatal(err)
		}
		// A machine's own network is nobody else's.
		for i := range 80 {
			if c, err := net.DialTimeout("tcp4", netip.AddrPortFrom(netip.AddrFrom4([4]byte{127, 0, 7, byte(i + 1)}), port).String(), time.Second); err == nil {
				_ = c.Close()
			}
		}
		if s := g.Scans(); len(s) != 0 {
			t.Errorf("private addresses are counted: %+v", s)
		}
		// Addresses meant for examples (RFC 5737), in a network of its own where they lead back to it.
		for _, tool := range []string{"unshare", "ip"} {
			if _, err := exec.LookPath(tool); err != nil {
				t.Skip("no " + tool + " here")
			}
		}
		cmd := exec.Command("unshare", "-n", "sh", "-c", //nolint:gosec // this binary
			`ip link set lo up && ip route add local 198.51.100.0/24 dev lo && exec "$0" -test.run='^TestGuardStandIn$'`, self)
		cmd.Env = append(os.Environ(), "WATCHLOG_STAND_IN=scan "+strconv.Itoa(port))
		out, err := cmd.CombinedOutput()
		allowed(t, err, out)
		e := wait(t, "the scan", func(e GuardEvent) bool { return e.Kind == GuardScan })
		if e.Port != port || e.Names[0] != filepath.Base(self) {
			t.Errorf("scans: %+v %s", e, e.Path())
		}
		tried, answered := 0, 0
		for _, s := range g.Scans() {
			if s.Port == port {
				tried, answered = tried+s.Tried, answered+s.Answered
			}
		}
		if tried < 60 || answered != 0 {
			t.Errorf("tried %d, answered %d", tried, answered)
		}
	})
	t.Logf("events lost: %v", g.Lost())
}

// A program can end its first thread and go on with the others.
func init() {
	if os.Getenv("WATCHLOG_STAND_IN") != "headless" {
		return
	}
	go func() { time.Sleep(10 * time.Second); os.Exit(0) }()
	time.Sleep(100 * time.Millisecond)
	_, _, _ = syscall.Syscall(syscall.SYS_EXIT, 0, 0, 0) // init runs on the first thread
}

// elsewhere does something on a thread that isn't the process's first.
func elsewhere(f func()) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		runtime.LockOSThread()
		if unix.Gettid() == os.Getpid() {
			elsewhere(f)
			return
		}
		f()
	}()
	<-done
}

// forked copies this process as fork does; the copy waits, connects to an address and waits again.
func forked(to netip.AddrPort) uintptr {
	sa := unix.RawSockaddrInet4{Family: unix.AF_INET, Addr: to.Addr().As4()}
	binary.BigEndian.PutUint16((*[2]byte)(unsafe.Pointer(&sa.Port))[:], to.Port()) //nolint:gosec // two bytes
	first, then := unix.Timespec{Sec: 2}, unix.Timespec{Sec: 10}
	pid, _, _ := syscall.RawSyscall6(syscall.SYS_CLONE, uintptr(syscall.SIGCHLD), 0, 0, 0, 0, 0)
	if pid != 0 {
		return pid
	}
	// Only the kernel's own calls from here on: Go isn't at home in a copy.
	_, _, _ = syscall.RawSyscall(syscall.SYS_NANOSLEEP, uintptr(unsafe.Pointer(&first)), 0, 0) //nolint:gosec // a time
	fd, _, _ := syscall.RawSyscall(syscall.SYS_SOCKET, unix.AF_INET, unix.SOCK_STREAM, 0)
	_, _, _ = syscall.RawSyscall(syscall.SYS_CONNECT, fd, uintptr(unsafe.Pointer(&sa)), unsafe.Sizeof(sa)) //nolint:gosec // an address
	_, _, _ = syscall.RawSyscall(syscall.SYS_NANOSLEEP, uintptr(unsafe.Pointer(&then)), 0, 0)              //nolint:gosec // a time
	for {
		_, _, _ = syscall.RawSyscall(syscall.SYS_EXIT_GROUP, 0, 0, 0)
	}
}

// TestGuardStandIn is the program TestGuard starts.
func TestGuardStandIn(t *testing.T) {
	do, addr, _ := strings.Cut(os.Getenv("WATCHLOG_STAND_IN"), " ")
	switch do {
	case "connect":
		time.Sleep(200 * time.Millisecond)
		c, err := net.Dial("tcp4", addr)
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(10 * time.Second)
		_ = c.Close()
	case "scan":
		for i := range 80 {
			if c, err := net.DialTimeout("tcp4", "198.51.100."+strconv.Itoa(i+1)+":"+addr, time.Second); err == nil {
				_ = c.Close()
			}
		}
	case "wait":
		time.Sleep(10 * time.Second)
	case "thread":
		elsewhere(func() {
			_ = unix.Prctl(unix.PR_SET_NAME, uintptr(unsafe.Pointer(unsafe.StringData("another-name\x00"))), 0, 0, 0) //nolint:gosec // a name
			c, err := net.Dial("tcp4", addr)
			if err != nil {
				t.Error(err)
				return
			}
			time.Sleep(10 * time.Second)
			_ = c.Close()
		})
	case "adopt": // it is given what others leave behind: first one of another session, then its own
		if err := unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0); err != nil {
			t.Fatal(err)
		}
		for _, session := range []bool{true, false} {
			// No shell starts the shell: that one would be the server's.
			cmd := exec.Command("python3", "-c", `import os, time
pid = os.fork()
if pid: print(pid, flush=True); os._exit(0)
time.sleep(0.3)
os.execvp("sh", ["sh", "-c", "sleep 10; true"])`)
			cmd.SysProcAttr, cmd.Stdout, cmd.Stderr = &syscall.SysProcAttr{Setsid: session}, os.Stdout, os.Stderr
			if err := cmd.Run(); err != nil {
				t.Fatal(err)
			}
			time.Sleep(600 * time.Millisecond) // it is told at once, if at all
		}
		time.Sleep(10 * time.Second)
	case "fork":
		fmt.Println(forked(netip.MustParseAddrPort(addr)))
		time.Sleep(10 * time.Second)
	case "many":
		for port := range 200 {
			if c, err := net.Dial("tcp4", "127.0.0.2:"+strconv.Itoa(port+1)); err == nil {
				_ = c.Close()
			}
		}
		time.Sleep(10 * time.Second)
	default:
		t.Skip("run by TestGuard")
	}
}
