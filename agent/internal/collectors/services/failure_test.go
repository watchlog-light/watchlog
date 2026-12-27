// SPDX-License-Identifier: AGPL-3.0-only

package services

import (
	"debug/elf"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// hostRoot is a server's files as the lab's broken units need them.
func hostRoot(t testing.TB) string {
	t.Helper()
	root := t.TempDir()
	write := func(path string, mode os.FileMode, body []byte) {
		full := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil { //nolint:gosec // a test directory
			t.Fatal(err)
		}
		if err := os.WriteFile(full, body, mode); err != nil {
			t.Fatal(err)
		}
	}
	write("etc/passwd", 0o644, []byte("root:x:0:0:root:/root:/bin/bash\nwww-data:x:33:33::/var/www:/usr/sbin/nologin\n"))
	write("etc/group", 0o644, []byte("root:x:0:\nwww-data:x:33:\n"))
	write("usr/bin/sh", 0o755, []byte("#!/usr/bin/sh\n"))
	write("opt/app/plain", 0o644, []byte("hello"))
	write("opt/app/script", 0o755, []byte("#!/usr/bin/nosuch -u\nprint(1)\n"))
	write("opt/app/good", 0o755, []byte("#!/bin/sh\nexit 203\n"))
	write("opt/app/s390", 0o755, elfHeader(elf.EM_S390))
	write("etc/app/app.env", 0o600, []byte("PASSWORD=never-read"))
	// /bin → /usr/bin, as on every current distribution, by an absolute link.
	if err := os.Symlink("/usr/bin", filepath.Join(root, "bin")); err != nil {
		t.Fatal(err)
	}
	return root
}

func elfHeader(m elf.Machine) []byte {
	h := make([]byte, 64)
	copy(h, elf.ELFMAG)
	h[4], h[5], h[6] = byte(elf.ELFCLASS64), byte(elf.ELFDATA2MSB), byte(elf.EV_CURRENT)
	binary.BigEndian.PutUint16(h[16:], uint16(elf.ET_EXEC))
	binary.BigEndian.PutUint16(h[18:], uint16(m))
	binary.BigEndian.PutUint32(h[20:], uint32(elf.EV_CURRENT))
	binary.BigEndian.PutUint16(h[52:], 64)
	return h
}

// Result, ExecMainCode and ExecMainStatus are those of real broken units on Ubuntu 24.04
// (systemd 255), recorded in the failure lab.
func TestUnusable(t *testing.T) {
	exit := func(code int32, s Setup) Props {
		return Props{Result: "exit-code", ExecMainCode: 1, ExecMainStatus: code, Setup: s}
	}
	for name, c := range map[string]struct {
		p          Props
		what, said string
	}{
		"no binary":       {exit(203, Setup{Execs: []string{"/opt/app/missing"}}), "exec", "/opt/app/missing"},
		"not executable":  {exit(203, Setup{Execs: []string{"/opt/app/plain"}}), "exec_denied", "/opt/app/plain"},
		"wrong CPU":       {exit(203, Setup{Execs: []string{"/opt/app/s390"}}), "exec_arch", "/opt/app/s390"},
		"no interpreter":  {exit(203, Setup{Execs: []string{"/opt/app/script"}}), "exec_interpreter", "/opt/app/script"},
		"second command":  {exit(203, Setup{Execs: []string{"/opt/app/good", "/opt/app/missing"}}), "exec", "/opt/app/missing"},
		"no directory":    {exit(200, Setup{WorkingDirectory: "/srv/nosuch"}), "directory", "/srv/nosuch"},
		"no user":         {exit(217, Setup{User: "nosuch"}), "user", "nosuch"},
		"no group":        {exit(216, Setup{Group: "nosuch"}), "group", "nosuch"},
		"no env file":     {Props{Result: "resources", Setup: Setup{EnvironmentFiles: []string{"/etc/app/app.env", "/etc/app/nosuch.env"}}}, "environment_file", "/etc/app/nosuch.env"},
		"start timeout":   {Props{Result: "timeout", ExecMainCode: 2, ExecMainStatus: 15, ExecStartUsec: 200, ActiveEnterUsec: 100}, "starting", ""},
		"a failed mount":  {Props{Result: "exit-code", Setup: Setup{Where: "/data"}}, "mount", "/data"},
		"a working group": {exit(216, Setup{Group: "www-data"}), "", ""},

		// Near misses: the same results, and nothing this server shows to be missing.
		"its own exit 203":    {exit(203, Setup{Execs: []string{"/opt/app/good"}}), "", ""},
		"its own exit 3":      {exit(3, Setup{Execs: []string{"/opt/app/missing"}}), "", ""},
		"a stop timeout":      {Props{Result: "timeout", ExecMainCode: 2, ExecMainStatus: 9, ExecStartUsec: 100, ActiveEnterUsec: 101}, "", ""},
		"in its own root":     {exit(203, Setup{Execs: []string{"/opt/app/missing"}, OwnRoot: true}), "", ""},
		"under /tmp":          {exit(203, Setup{Execs: []string{"/tmp/app"}}), "", ""},
		"a glob of env files": {Props{Result: "resources", Setup: Setup{EnvironmentFiles: []string{"/etc/app/*.conf"}}}, "", ""},
		"a numeric user":      {exit(217, Setup{User: "1234"}), "", ""},
		"killed":              {Props{Result: "signal", ExecMainCode: 2, ExecMainStatus: 9, Setup: Setup{Execs: []string{"/opt/app/missing"}}}, "", ""},
	} {
		t.Run(name, func(t *testing.T) {
			col := &Collector{Root: hostRoot(t)}
			code := 0
			if c.p.ExecMainCode != 0 {
				code = int(exitCode(c.p))
			}
			what, said := col.unusable(c.p, code)
			if what != c.what || said != c.said {
				t.Fatalf("want %q %q, got %q %q", c.what, c.said, what, said)
			}
		})
	}
}

// A unit in a restart loop: Result reads "success" while each try runs, and the failure is
// still told; ten minutes after the last one it isn't. A healthy unit has no series.
func TestFailureInfo(t *testing.T) {
	bus, cg := measured()
	now := time.Unix(1_794_900_000, 0)
	bus.props["orders.service"] = Props{Result: "exit-code", ExecMainCode: 1, ExecMainStatus: 203, NRestarts: 4, Setup: Setup{Execs: []string{"/opt/app/missing"}}}
	c := &Collector{Bus: bus, Cgroups: cg, Root: hostRoot(t), Now: func() time.Time { return now }}
	infos := func() string {
		ss, err := c.Collect()
		if err != nil {
			t.Fatal(err)
		}
		out := ""
		for _, s := range byName(ss)["watchlog_service_failure_info"] {
			out += fmt.Sprintf("%s %s %s %s %s;", label(s, "unit"), label(s, "result"), label(s, "code"), label(s, "what"), label(s, "name"))
		}
		return out
	}
	want := "orders.service exit-code 203 exec /opt/app/missing;"
	if got := infos(); got != want {
		t.Fatalf("failing: %q", got)
	}
	bus.props["orders.service"] = Props{Result: "success", NRestarts: 5}
	now = now.Add(9 * time.Minute)
	if got := infos(); got != want {
		t.Fatalf("between two tries: %q", got)
	}
	now = now.Add(2 * time.Minute)
	if got := infos(); got != "" {
		t.Fatalf("after it recovered: %q", got)
	}
}

func TestWantedMounts(t *testing.T) {
	for state, want := range map[string]bool{"failed": true, "active": false, "inactive": false} {
		if got := Wanted(UnitStatus{Name: "data.mount", LoadState: "loaded", ActiveState: state}); got != want {
			t.Errorf("%s mount: %v", state, got)
		}
	}
}

// Ten broken units among a hundred: what the look at the files costs a scrape.
func BenchmarkCollectFailing(b *testing.B) {
	bus := fakeBus{props: map[string]Props{}}
	for i := range 100 {
		name := fmt.Sprintf("app-%d.service", i)
		bus.units = append(bus.units, UnitStatus{Name: name, LoadState: "loaded", ActiveState: "active", SubState: "running"})
		p := Props{Result: "success"}
		if i%10 == 0 {
			p = Props{Result: "exit-code", ExecMainCode: 1, ExecMainStatus: 203, Setup: Setup{Execs: []string{"/opt/app/s390"}}}
		}
		bus.props[name] = p
	}
	c := &Collector{Bus: bus, Root: hostRoot(b)}
	b.ReportAllocs()
	for b.Loop() {
		if _, err := c.Collect(); err != nil {
			b.Fatal(err)
		}
	}
}
