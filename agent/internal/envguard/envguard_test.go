// SPDX-License-Identifier: AGPL-3.0-only

// Package envguard holds only a test: nothing in the agent may read a process's environment or
// ask systemd for a unit's (ADR-340).
package envguard

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The ways to a process's environment (procfs, and the kernel's own pointers to it for eBPF), and
// to a unit's: every property of an interface at once, or those two by name.
var banned = regexp.MustCompile(`["/]environ\b|\benv_(start|end)\b|Properties\.GetAll|"(Pass)?Environment(Files)?"`)

func TestNothingReadsAnEnvironment(t *testing.T) {
	root := filepath.Join("..", "..")
	seen := 0
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "testdata" || d.Name() == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		// vmlinux.h is the kernel's own list of types.
		ext := filepath.Ext(p)
		if strings.HasSuffix(p, "_test.go") || (ext != ".go" && ext != ".c" && ext != ".h") || strings.HasPrefix(d.Name(), "vmlinux") {
			return nil
		}
		seen++
		b, err := os.ReadFile(p) //nolint:gosec // the agent's own sources
		if err != nil {
			return err
		}
		for i, line := range strings.Split(string(b), "\n") {
			code := line
			if c := strings.TrimSpace(line); strings.HasPrefix(c, "//") || strings.HasPrefix(c, "*") || strings.HasPrefix(c, "/*") {
				continue
			}
			if banned.MatchString(code) {
				t.Errorf("%s:%d reads an environment: %s", p, i+1, strings.TrimSpace(line))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if seen < 100 {
		t.Fatalf("only %d source files were looked at", seen)
	}
}
