// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"crypto/md5"  //nolint:gosec // dpkg's checksums are MD5
	"crypto/sha1" //nolint:gosec // old rpm packages' are SHA-1
	"crypto/sha256"
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"path"
	"sort"
	"syscall"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
)

// Replaced is a core program or library that isn't as its package brought it.
type Replaced struct {
	// ID is of the file and what it holds now.
	ID      string `json:"id"`
	File    string `json:"file"`
	Package string `json:"package"`
	// Watched: the agent had seen it as its package brought it. Only then Since says when it was
	// first seen otherwise.
	Watched bool  `json:"watched,omitempty"`
	Since   int64 `json:"since,omitempty"`
}

const (
	// readAtOnce bounds what one look reads: the first pass takes some minutes, and after it only a
	// file whose own times changed is read again.
	readAtOnce = 24 << 20
	// twice is how far apart two looks must find a difference, with the same package database: while
	// packages are installed, files are there before the database says so.
	twice      = 2 * time.Minute
	maxChanged = 50
)

// core is what is known of one file.
type core struct {
	sum     string // the package's
	stamp   string // the file's own times and size when it was read
	differs string // a hash of what it holds instead; "" when it is as it should be
	at      time.Time
	sure    bool
	watched bool
	good    bool // it was as it should be once
	gone    bool
}

// files compares the core programs with their packages' checksums.
func (m *Machine) files(s *State, looked map[string]string, now time.Time) {
	db, err := m.Packages.Read()
	if err != nil {
		looked[PartFiles] = why(err)
		if errors.Is(err, pkgs.ErrFormat) {
			looked[PartFiles] = whyFormat
		}
		return
	}
	if m.core == nil {
		m.core = map[string]*core{}
	}
	here := map[string]bool{}
	left, waiting, denied := int64(readAtOnce), 0, 0
	r := m.memory.look(PartFiles, now)
	for _, f := range db.Core {
		if here[f.Path] {
			continue
		}
		here[f.Path] = true
		c := m.core[f.Path]
		if c == nil {
			c = &core{good: m.memory.kept.Verified > 0 && !m.memory.kept.Other[m.memory.hash("path", f.Path)]}
			m.core[f.Path] = c
		}
		at := Resolve(m.Root, f.Path)
		fi, err := fs.Stat(m.Root, at)
		if err != nil || !fi.Mode().IsRegular() {
			c.gone = true
			continue
		}
		stamp := stampOf(fi)
		if c.sum == f.Sum && c.stamp == stamp && !c.gone && (c.differs == "" || c.sure) {
			continue
		}
		if c.sum == f.Sum && c.stamp == stamp && !c.gone {
			// It differed at the last look. Only what still does, with the same packages, counts.
			if now.Sub(c.at) >= twice && now.Sub(db.Changed) >= twice {
				c.sure, c.watched = true, c.good
			}
			continue
		}
		if left <= 0 {
			waiting++
			continue
		}
		sum, n, err := digest(m.Root, at, len(f.Sum))
		left -= n
		if err != nil {
			// A program that root itself may only run (sudo on Red Hat's), or that is being replaced.
			denied++
			c.stamp, c.sum, c.differs, c.gone = stamp, f.Sum, "", false
			continue
		}
		c.sum, c.stamp, c.gone, c.sure = f.Sum, stamp, false, false
		if sum == f.Sum {
			c.differs, c.good = "", true
			continue
		}
		c.differs, c.at = sum, now
	}
	for p := range m.core {
		if !here[p] {
			delete(m.core, p)
		}
	}
	other := map[string]bool{}
	for _, f := range db.Core {
		c := m.core[f.Path]
		if c == nil || c.gone || c.differs == "" {
			continue
		}
		if !c.good {
			other[m.memory.hash("path", f.Path)] = true
		}
		if !c.sure || len(s.Files) == maxChanged {
			continue
		}
		x := Replaced{ID: m.memory.hash("file", f.Path+"\x00"+c.differs), File: "/" + path.Clean(f.Path), Package: f.Package, Watched: c.watched}
		if since, _ := r.stays(x.ID, nil); x.Watched {
			x.Since = since
		}
		s.Files = append(s.Files, x)
	}
	sort.Slice(s.Files, func(i, j int) bool { return s.Files[i].File < s.Files[j].File })
	r.end()
	switch {
	case waiting > 0:
		looked[PartFiles] = whyWaiting
	case len(db.Core) == 0:
		looked[PartFiles] = whyFormat
	case denied > len(db.Core)/2:
		looked[PartFiles] = whyDenied
	default:
		looked[PartFiles] = ok
		if m.memory.kept.Verified == 0 {
			m.memory.kept.Verified, m.memory.kept.Other, m.memory.changed = now.Unix(), other, true
		}
	}
}

// stampOf changes with a file's content; the time its data about itself changed can't be set back.
func stampOf(fi fs.FileInfo) string {
	out := fmt.Sprint(fi.Size(), fi.ModTime().UnixNano())
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		out += fmt.Sprint(" ", st.Ino, changeTime(st).UnixNano())
	}
	return out
}

// hashOf is the kind of checksum that has this many hex digits, nil for none.
func hashOf(digits int) hash.Hash {
	switch digits {
	case 32:
		return md5.New() //nolint:gosec // dpkg's checksums are MD5
	case 40:
		return sha1.New() //nolint:gosec // old rpm packages' are SHA-1
	case 64:
		return sha256.New()
	case 128:
		return sha512.New()
	}
	return nil
}

// digest reads a file and answers its checksum of the kind that has this many hex digits.
func digest(root fs.FS, name string, digits int) (string, int64, error) {
	h := hashOf(digits)
	if h == nil {
		return "", 0, fs.ErrInvalid
	}
	f, err := root.Open(name)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = f.Close() }()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}
