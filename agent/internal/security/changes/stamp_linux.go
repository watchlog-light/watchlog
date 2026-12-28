// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"syscall"
	"time"
)

// changeTime is when a file's content or its data last changed; unlike the other times, it can't
// be set.
func changeTime(st *syscall.Stat_t) time.Time {
	return time.Unix(int64(st.Ctim.Sec), int64(st.Ctim.Nsec)) //nolint:unconvert // 32 bits on some platforms
}
