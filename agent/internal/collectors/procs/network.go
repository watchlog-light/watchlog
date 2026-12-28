// SPDX-License-Identifier: AGPL-3.0-only

package procs

import (
	"os"
	"path/filepath"
	"syscall"
)

// SameNetwork says whether two processes (their folders in /proc) are in one network namespace.
// Each namespace's net folder has files of its own, so the same file means the same namespace.
// Unlike the link ns/net this needs no right to look into the other process, which AppArmor's
// profile for containers refuses. Unknown counts as the same.
func SameNetwork(a, b string) bool {
	fa, err1 := os.Stat(filepath.Join(a, "net", "dev"))
	fb, err2 := os.Stat(filepath.Join(b, "net", "dev"))
	if err1 != nil || err2 != nil {
		return true
	}
	// The numbers alone: two mounts of /proc are two devices, so os.SameFile says no.
	sa, ok1 := fa.Sys().(*syscall.Stat_t)
	sb, ok2 := fb.Sys().(*syscall.Stat_t)
	return !ok1 || !ok2 || sa.Ino == sb.Ino
}
