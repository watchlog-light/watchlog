// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux

package programs

import (
	"syscall"
	"time"
)

// Boot is 0 outside Linux.
func Boot() time.Duration { return 0 }

func changedAt(*syscall.Stat_t) int64 { return 0 }
