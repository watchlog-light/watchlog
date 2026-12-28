// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"io/fs"
	"os"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
	"github.com/watchlog-light/watchlog/agent/internal/security/logins"
	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
	"github.com/watchlog-light/watchlog/agent/internal/security/programs"
)

// Follow adds who logs in and what changes to the look. root is the machine's root folder, sys its
// /sys, and memory the file in the agent's own folder where what was seen before is kept.
func (l *Looker) Follow(root string, sys fs.FS, db *pkgs.Database, memory string) {
	l.Logins = &logins.Watch{Node: l.Node, Root: root, Now: l.Now}
	l.Changes = &changes.Machine{Root: os.DirFS(root), Proc: l.Proc, Sys: sys, Packages: db, Memory: memory, Journal: l.Logins.Journal,
		KeyFiles: func() []string {
			if s := l.sshd.Load(); s != nil {
				return s.keyFiles()
			}
			return nil
		},
		Forced: func(user string, groups []string) bool {
			s := l.sshd.Load()
			return s != nil && s.forces(user, groups)
		},
		SSH: func() (string, map[string]string, error) {
			s := l.sshd.Load()
			if s == nil {
				return "", nil, l.sshErr
			}
			text, values := s.text()
			return text, values, nil
		}}
	l.Logins.Limited = l.Changes.Limited
}

// Guard adds what the machine's programs do. proc is the machine's /proc by its path; kernel is nil
// where the kernel can't be asked, and then programs are looked at through /proc alone.
func (l *Looker) Guard(w *programs.Watch, root, proc string, db *pkgs.Database) {
	w.Root, w.Proc, w.Now, w.Boot = root, proc, l.Now, programs.Boot
	w.Login, w.Named = l.Logins.By, l.Changes.Named
	w.Packaged = func() time.Time {
		p, err := db.Read()
		if err != nil {
			return time.Time{}
		}
		return p.Changed
	}
	if w.Kernel != nil {
		l.Changes.Wrote = w.WroteFile
	}
	l.Programs = w
}

// Tries are who was turned away, for a snapshot of their own; nil while there is nothing to say.
func (l *Looker) Tries() *logins.Tries {
	if l.Logins == nil {
		return nil
	}
	return l.Logins.Tries()
}
