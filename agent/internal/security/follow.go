// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"io/fs"
	"os"

	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
	"github.com/watchlog-light/watchlog/agent/internal/security/logins"
	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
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

// Tries are who was turned away, for a snapshot of their own; nil while there is nothing to say.
func (l *Looker) Tries() *logins.Tries {
	if l.Logins == nil {
		return nil
	}
	return l.Logins.Tries()
}
