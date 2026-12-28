// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"errors"
	"io/fs"
	"path"
	"strings"
	"syscall"
	"time"
)

// Wiped is a log of who logged in that lost what it held, though nothing rotated it.
type Wiped struct {
	// File is "wtmp", "auth.log", "secure" or "journal".
	File string `json:"file"`
	At   int64  `json:"at"`
}

// loginLogs hold who logged in. btmp isn't one of them: it holds the wrong ones, and admins empty
// it when guessers have filled the disk.
var loginLogs = []string{"var/log/wtmp", "var/log/auth.log", "var/log/secure"}

// mark is how a log was at the last look.
type mark struct {
	ino  uint64
	size int64
	at   time.Time
}

// logs looks for a login log that was emptied.
func (m *Machine) logs(s *State, looked map[string]string, now time.Time) {
	if m.marks == nil {
		m.marks = map[string]mark{}
	}
	found := 0
	var denied error
	for _, f := range loginLogs {
		before, had := m.marks[f]
		fi, err := fs.Stat(m.Root, f)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			denied = err
			continue
		}
		at := mark{at: now}
		if err == nil {
			found++
			at.size = fi.Size()
			if st, ok := fi.Sys().(*syscall.Stat_t); ok {
				at.ino = uint64(st.Ino) //nolint:unconvert // Ino is uint32 on some platforms
			}
			m.marks[f] = at
		} else {
			delete(m.marks, f)
		}
		if !had || before.size == 0 {
			continue
		}
		// The same file, or another one in its place (an editor's), that holds less than before.
		if at.size < before.size && !m.rotated(f, before) {
			m.wiped(path.Base(f), now)
		}
	}
	if m.Journal != nil {
		if oldest, known := m.Journal(); known {
			if !oldest.IsZero() {
				found++
			}
			// It reached back for more than a day, and now it has just begun, or is gone.
			if !m.reach.IsZero() && now.Sub(m.reach) > 24*time.Hour && (oldest.IsZero() || now.Sub(oldest) < time.Hour) {
				m.wiped("journal", now)
			}
			m.reach = oldest
		}
	}
	kept := m.memory.kept.Wiped[:0]
	for _, w := range m.memory.kept.Wiped {
		if now.Sub(time.Unix(w.At, 0)) < told {
			kept = append(kept, w)
		}
	}
	m.memory.kept.Wiped = kept
	s.Wiped = append(s.Wiped, kept...)
	switch {
	case found > 0:
		looked[PartLog] = ok
	case denied != nil:
		looked[PartLog] = why(denied)
	default:
		looked[PartLog] = whyAbsent
	}
}

func (m *Machine) wiped(file string, now time.Time) {
	m.memory.kept.Wiped = append(m.memory.kept.Wiped, Wiped{File: file, At: now.Unix()})
	m.memory.changed = true
}

// rotated says whether logrotate (or whoever does its work) put the old lines beside the log: under
// another name, as a copy, or packed.
func (m *Machine) rotated(file string, before mark) bool {
	entries, err := fs.ReadDir(m.Root, path.Dir(file))
	if err != nil {
		return true // can't be told
	}
	base := path.Base(file)
	for _, e := range entries {
		rest, ok := strings.CutPrefix(e.Name(), base)
		if !ok || rest == "" || rest[0] != '.' && rest[0] != '-' {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		if st, ok := fi.Sys().(*syscall.Stat_t); ok {
			if uint64(st.Ino) == before.ino { //nolint:unconvert // Ino is uint32 on some platforms
				return true
			}
			// Made or filled since the last look, as far as the kernel's coarse clock can say.
			if fi.Size() > 0 && !changeTime(st).Before(before.at.Add(-10*time.Millisecond)) {
				return true
			}
		}
	}
	return false
}
