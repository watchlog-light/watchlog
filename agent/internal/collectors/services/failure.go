// SPDX-License-Identifier: AGPL-3.0-only

package services

import (
	"bufio"
	"debug/elf"
	"encoding/binary"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// Why a service last failed (ADR-337): one series per failing unit, from systemd's Result and,
// when systemd couldn't start it, from what the unit file names and this server doesn't have.
// Only paths: user names never leave the server; an environment file is looked for, never opened; of an executable only
// the first bytes are read; a command's arguments are never read.

// failureKeep is how long a failure is still told while the unit is being restarted: systemd's
// Result reads "success" again for the moment each new try runs.
const failureKeep = 10 * time.Minute

// systemd's own exit statuses (systemd.exec(5)): it couldn't set the process up.
const (
	exitChdir = 200
	exitExec  = 203
	exitGroup = 216
	exitUser  = 217
)

// Setup is what a unit file asks for before its process runs.
type Setup struct {
	// Execs are the commands' paths (ExecStartPre and ExecStart), without those whose failure
	// is ignored ("-/usr/bin/x"); never their arguments.
	Execs            []string
	EnvironmentFiles []string
	WorkingDirectory string
	User             string
	Group            string
	// OwnRoot is true when it runs in its own root or with names made for it (RootDirectory,
	// RootImage, DynamicUser): what this server has says nothing about it.
	OwnRoot bool
	// Where a mount unit mounts.
	Where string
}

type failure struct {
	result string
	code   int
	what   string
	name   string
	at     time.Time
}

// failing remembers why each unit failed and returns it while the unit still fails.
func (c *Collector) failing(r row) *failure {
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	if c.failures == nil {
		c.failures = map[string]*failure{}
	}
	unit := r.u.Name
	if r.p.Result != "" && r.p.Result != "success" {
		f := &failure{result: r.p.Result, at: now()}
		if r.p.ExecMainCode != 0 {
			f.code = int(exitCode(r.p))
		}
		f.what, f.name = c.unusable(r.p, f.code)
		c.failures[unit] = f
		return f
	}
	f := c.failures[unit]
	if f == nil {
		return nil
	}
	if now().Sub(f.at) > failureKeep {
		delete(c.failures, unit)
		return nil
	}
	return f
}

// forget drops what is remembered of units that are gone.
func (c *Collector) forget(rows []row) {
	if len(c.failures) == 0 {
		return
	}
	here := make(map[string]bool, len(rows))
	for _, r := range rows {
		here[r.u.Name] = true
	}
	for unit := range c.failures {
		if !here[unit] {
			delete(c.failures, unit)
		}
	}
}

func (f *failure) sample(unit string) metrics.Sample {
	code := ""
	if f.code != 0 {
		code = strconv.Itoa(f.code)
	}
	return metrics.New("watchlog_service_failure_info", 1,
		"unit", unit, "result", f.result, "code", code, "what", f.what, "name", f.name)
}

// unusable names what systemd couldn't use, when this server shows that it isn't there; both
// empty otherwise: a program may exit with one of systemd's codes for a reason of its own.
func (c *Collector) unusable(p Props, code int) (what, name string) {
	if p.Setup.Where != "" {
		return "mount", p.Setup.Where
	}
	if p.Result == "timeout" {
		// A stop that took too long is a timeout too: only a run that never became active
		// timed out while starting.
		if p.ExecStartUsec > 0 && p.ActiveEnterUsec < p.ExecStartUsec {
			return "starting", ""
		}
		return "", ""
	}
	if c.Root == "" || p.Setup.OwnRoot {
		return "", ""
	}
	switch {
	case p.Result == "resources":
		for _, f := range p.Setup.EnvironmentFiles {
			if !strings.ContainsAny(f, "*?[") && c.missing(f) {
				return "environment_file", f
			}
		}
	case p.Result != "exit-code" || p.ExecMainCode != 1:
	case code == exitExec:
		for _, f := range p.Setup.Execs {
			if w := c.badExec(f); w != "" {
				return w, f
			}
		}
	case code == exitChdir:
		if d := p.Setup.WorkingDirectory; strings.HasPrefix(d, "/") && c.missing(d) {
			return "directory", d
		}
	case code == exitUser:
		if u := p.Setup.User; named(u) && !c.known("passwd", u) {
			return "user", ""
		}
	case code == exitGroup:
		if g := p.Setup.Group; named(g) && !c.known("group", g) {
			return "group", ""
		}
	}
	return "", ""
}

// unseen are the places the agent sees its own of (PrivateTmp) or that change by the moment.
var unseen = []string{"/tmp/", "/var/tmp/", "/proc/", "/dev/", "/run/"}

func hidden(path string) bool {
	if !filepath.IsAbs(path) {
		return true
	}
	for _, u := range unseen {
		if strings.HasPrefix(path+"/", u) {
			return true
		}
	}
	return false
}

// resolve follows links inside the host's root: an absolute link's target is the host's.
func (c *Collector) resolve(path string) (string, fs.FileInfo, error) {
	for range 10 {
		full := filepath.Join(c.Root, path)
		st, err := os.Lstat(full)
		if err != nil || st.Mode()&fs.ModeSymlink == 0 {
			if err == nil {
				return full, st, nil
			}
			// A directory above it may be a link into the host's root (/bin → usr/bin).
			if dir, derr := os.Readlink(filepath.Dir(full)); derr == nil && filepath.IsAbs(dir) {
				path = filepath.Join(dir, filepath.Base(path))
				continue
			}
			return "", nil, err
		}
		to, err := os.Readlink(full)
		if err != nil {
			return "", nil, err
		}
		if filepath.IsAbs(to) {
			path = to
		} else {
			path = filepath.Join(filepath.Dir(path), to)
		}
		if hidden(path) {
			return "", nil, fs.ErrPermission
		}
	}
	return "", nil, fs.ErrPermission
}

// missing is true only when the path surely isn't there.
func (c *Collector) missing(path string) bool {
	if hidden(path) {
		return false
	}
	_, _, err := c.resolve(path)
	return errors.Is(err, fs.ErrNotExist)
}

// badExec says why a file can't be executed: it isn't there, it isn't executable, it is for
// another CPU, or the interpreter its first line names isn't there. "" when none of these.
func (c *Collector) badExec(path string) string {
	if hidden(path) {
		return ""
	}
	full, st, err := c.resolve(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "exec"
	}
	if err != nil {
		return ""
	}
	if st.IsDir() || st.Mode().Perm()&0o111 == 0 {
		return "exec_denied"
	}
	f, err := os.Open(full) //nolint:gosec // the unit's own executable, under the host root, read-only
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	head, _ := bufio.NewReaderSize(f, 256).Peek(256)
	switch {
	case strings.HasPrefix(string(head), elf.ELFMAG):
		// The header's machine field, little-endian on every CPU the agent runs on.
		if len(head) >= 20 && !runsHere(elf.Machine(binary.LittleEndian.Uint16(head[18:]))) {
			return "exec_arch"
		}
	case strings.HasPrefix(string(head), "#!"):
		line, _, _ := strings.Cut(string(head[2:]), "\n")
		if in := strings.Fields(line); len(in) > 0 && c.missing(in[0]) {
			return "exec_interpreter"
		}
	}
	return ""
}

// runsHere: the CPU runs this machine's code (a 64-bit CPU runs its 32-bit code too).
func runsHere(m elf.Machine) bool {
	switch runtime.GOARCH {
	case "amd64":
		return m == elf.EM_X86_64 || m == elf.EM_386
	case "arm64":
		return m == elf.EM_AARCH64 || m == elf.EM_ARM
	}
	return true
}

// named: a name, not a number (systemd takes any id, whether the server knows it or not).
func named(s string) bool {
	_, err := strconv.Atoi(s)
	return s != "" && err != nil
}

// known: the name is in the server's passwd or group file. True when it can't be read.
func (c *Collector) known(file, name string) bool {
	f, err := os.Open(filepath.Join(c.Root, "etc", file)) //nolint:gosec // /etc/passwd or /etc/group: names, no secrets
	if err != nil {
		return true
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if n, _, ok := strings.Cut(sc.Text(), ":"); ok && n == name {
			return true
		}
	}
	return sc.Err() != nil
}
