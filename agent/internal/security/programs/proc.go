// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
)

// hertz is how many clock ticks a second has in /proc, on every Linux this agent runs on.
const hertz = 100

func (w *Watch) pids() ([]uint32, error) {
	d, err := os.Open(w.Proc)
	if err != nil {
		return nil, err
	}
	defer func() { _ = d.Close() }()
	names, err := d.Readdirnames(-1)
	if err != nil {
		return nil, err
	}
	out := make([]uint32, 0, len(names))
	for _, n := range names {
		if pid, err := strconv.ParseUint(n, 10, 32); err == nil {
			out = append(out, uint32(pid))
		}
	}
	return out, nil
}

func (w *Watch) file(pid uint32, name string) string {
	return filepath.Join(w.Proc, strconv.FormatUint(uint64(pid), 10), name)
}

// stat is what follows the name in a process's stat: state, parent, and so on.
func (w *Watch) stat(pid uint32) ([]string, error) {
	b, err := os.ReadFile(w.file(pid, "stat"))
	if err != nil {
		return nil, err
	}
	s := string(b)
	return strings.Fields(s[strings.LastIndexByte(s, ')')+1:]), nil
}

// ticks is the CPU time a process used.
func (w *Watch) ticks(pid uint32) (uint64, bool) {
	f, err := w.stat(pid)
	if err != nil || len(f) < 20 {
		return 0, false
	}
	u, _ := strconv.ParseUint(f[11], 10, 64)
	s, _ := strconv.ParseUint(f[12], 10, 64)
	return u + s, true
}

// age is how long a process has run.
func (w *Watch) age(pid uint32) (time.Duration, bool) {
	f, err := w.stat(pid)
	if err != nil || len(f) < 20 || w.Boot == nil {
		return 0, false
	}
	start, err := strconv.ParseUint(f[19], 10, 64)
	if err != nil {
		return 0, false
	}
	return w.Boot() - time.Duration(start)*(time.Second/hertz), true //nolint:gosec // ticks since boot
}

// stamp is a process's start as /proc writes it: together with its number it is that process and
// no other. Everybody may read it.
func (w *Watch) stamp(pid uint32) string {
	f, err := w.stat(pid)
	if err != nil || len(f) < 20 || f[0] == "Z" {
		return ""
	}
	return f[19]
}

// first is the first word of a process's command line, read only here and never told: what ps
// shows. Only one whose own name could be the kernel's, or that is in brackets, matters.
func (w *Watch) first(pid uint32, comm string) string {
	f, err := os.Open(w.file(pid, "cmdline"))
	if err != nil {
		return comm
	}
	defer func() { _ = f.Close() }()
	b := make([]byte, 64)
	n, _ := f.Read(b)
	if n == 0 || b[0] != '[' {
		return comm
	}
	return string(b[:n])
}

// inbound says whether a connection's own port is one a visitor came to: not one of those the
// kernel gives to outgoing connections.
func (w *Watch) inbound(port uint16) bool {
	low := uint64(32768)
	if b, err := os.ReadFile(filepath.Join(w.Proc, "sys/net/ipv4/ip_local_port_range")); err == nil {
		if f := strings.Fields(string(b)); len(f) == 2 {
			if n, err := strconv.ParseUint(f[0], 10, 16); err == nil {
				low = n
			}
		}
	}
	return uint64(port) < low
}

// covered are the processes something is mounted over in /proc, which hides them from everybody.
func (w *Watch) covered() map[uint32]bool {
	f, err := os.Open(w.file(1, "mountinfo"))
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	out := map[uint32]bool{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		v := strings.Fields(sc.Text())
		if len(v) < 5 {
			continue
		}
		if n, ok := strings.CutPrefix(v[4], "/proc/"); ok {
			n, _, _ = strings.Cut(n, "/")
			if pid, err := strconv.ParseUint(n, 10, 32); err == nil {
				out[uint32(pid)] = true
			}
		}
	}
	return out
}

// tempFolders are those anybody may write to and nothing stays in.
var tempFolders = []string{"/tmp/", "/var/tmp/", "/dev/shm/", "/run/shm/", "/run/user/"}

// ask is what /proc alone tells about a process, for a machine whose kernel can't be asked.
func (w *Watch) ask(pid uint32) (ebpf.Looked, bool) {
	var l ebpf.Looked
	f, err := w.stat(pid)
	if err != nil || len(f) < 20 {
		return l, false
	}
	exe, err := os.Readlink(w.file(pid, "exe"))
	if err != nil {
		return l, false // a kernel thread, or not ours to read
	}
	l.PID, l.Session = pid, noSession
	if b, err := os.ReadFile(w.file(pid, "comm")); err == nil {
		l.Comm = strings.TrimSpace(string(b))
	}
	start, _ := strconv.ParseUint(f[19], 10, 64)
	l.Start = time.Duration(start) * (time.Second / hertz) //nolint:gosec // ticks since boot
	var st syscall.Stat_t
	if err := syscall.Stat(w.file(pid, "exe"), &st); err == nil {
		l.Ino, l.Gone = st.Ino, changedAt(&st)
	} else {
		l.Ino = 1
	}
	if err := syscall.Stat(w.file(pid, ""), &st); err == nil {
		l.UID = st.Uid
	}
	if b, err := os.ReadFile(w.file(pid, "sessionid")); err == nil {
		if n, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 32); err == nil {
			l.Session = uint32(n)
		}
	}
	file, gone := strings.CutSuffix(exe, " (deleted)")
	if name, memory := strings.CutPrefix(file, "/memfd:"); memory {
		l.Flags, l.Names, l.Depth = ebpf.ProgMemory, []string{"memfd:" + name}, 1
	} else {
		if gone {
			l.Flags |= ebpf.ProgGone
		}
		for _, t := range tempFolders {
			if strings.HasPrefix(file, t) {
				l.Flags |= ebpf.ProgTemp
			}
		}
		parts := strings.Split(strings.Trim(file, "/"), "/")
		for i := len(parts) - 1; i >= 0; i-- {
			l.Names = append(l.Names, parts[i])
		}
		l.Depth = len(l.Names)
	}
	switch names[l.Names[0]] {
	case ebpf.NameMiner:
		l.Flags |= ebpf.ProgMiner
	case ebpf.NameScanner:
		l.Flags |= ebpf.ProgScanner
	case ebpf.NameShell:
		l.Flags |= ebpf.ProgShell
	}
	if up, err := strconv.ParseUint(f[1], 10, 32); err == nil && up > 0 {
		u := ebpf.Up{PID: uint32(up)}
		if exe, err := os.Readlink(w.file(u.PID, "exe")); err == nil {
			u.Exe = filepath.Base(exe)
		}
		l.Up = []ebpf.Up{u}
	}
	return l, true
}

var names = Names()

func exists(name string) bool {
	_, err := os.Lstat(name)
	return err == nil
}
