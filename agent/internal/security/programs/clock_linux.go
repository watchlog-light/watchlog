// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package programs

import (
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Boot is how long ago the machine started, also counting while it slept: the clock /proc uses.
func Boot() time.Duration {
	var t unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_BOOTTIME, &t); err != nil {
		return 0
	}
	return time.Duration(t.Nano())
}

// changedAt is when a file last changed (Unix seconds): deleting it is a change.
func changedAt(st *syscall.Stat_t) int64 { return st.Ctim.Sec }
