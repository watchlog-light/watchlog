// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

const (
	// told is how long something new is told with its name, unless it is a sign of a break-in by
	// itself (stays).
	told = 8 * 24 * time.Hour
	// forget is how long something that is gone is remembered: put back after it, it is new.
	forget = 24 * time.Hour
	// byPackage is how long before something was seen a package may have been installed that
	// brought it.
	byPackage = 10 * time.Minute
)

// memory is what the machine had at the looks before, by hash: what isn't in it is new. It lives
// in the agent's own folder, so that a change made while the agent was off is seen too; without a
// folder that stays, it lasts as long as the agent runs.
type memory struct {
	path            string
	kept            kept
	loaded, changed bool
	salt            []byte
}

type kept struct {
	V    int    `json:"v"`
	Salt string `json:"salt"`
	// Parts are when each part was looked at first: what was there then is no news.
	Parts map[string]int64 `json:"parts"`
	Seen  map[string]*seen `json:"seen"`
	// Verified is when the core files had been compared with their packages for the first
	// time, and Other those that were otherwise already then.
	Verified int64           `json:"verified,omitempty"`
	Other    map[string]bool `json:"other,omitempty"`
	Wiped    []Wiped         `json:"wiped,omitempty"`
	// SSH and Sudo are how the settings were when nothing of them was new, and Files what their
	// files held then: for each part, a path's hash to its content's, after "=" where that was
	// what a package had brought.
	SSH   map[string]string            `json:"ssh,omitempty"`
	Sudo  *Counts                      `json:"sudo,omitempty"`
	Files map[string]map[string]string `json:"files,omitempty"`
	// Guards are the services that watched over the machine, with when each stopped (0: it runs).
	Guards map[string]int64 `json:"guards,omitempty"`
}

// seen is one thing: First is 0 when it was there from the beginning.
type seen struct {
	First int64 `json:"f,omitempty"`
	Last  int64 `json:"l"`
	Pkg   bool  `json:"p,omitempty"`
	// By is who wrote it, when that was seen.
	By *who.By `json:"b,omitempty"`
}

// StatePath is where the memory is kept, beside the agent's buffer.
func StatePath(bufferDir string) string {
	return filepath.Join(filepath.Dir(filepath.Clean(bufferDir)), "security.json")
}

// load reads what was kept; machineID salts the hashes, so that nobody can look a name up.
func (m *memory) load(machineID string) {
	if m.loaded {
		return
	}
	m.loaded = true
	if m.path != "" {
		if b, err := os.ReadFile(m.path); err == nil {
			_ = json.Unmarshal(b, &m.kept)
		}
	}
	if m.kept.V != 1 {
		m.kept = kept{V: 1}
	}
	if m.kept.Parts == nil {
		m.kept.Parts = map[string]int64{}
	}
	if m.kept.Seen == nil {
		m.kept.Seen = map[string]*seen{}
	}
	if machineID == "" { // without one, a number of its own
		if m.kept.Salt == "" {
			b := make([]byte, 16)
			_, _ = rand.Read(b)
			m.kept.Salt, m.changed = hex.EncodeToString(b), true
		}
		machineID = m.kept.Salt
	}
	m.salt = []byte("watchlog security " + machineID)
}

// hash is what leaves the machine instead of a name, a line or a file's content: the same for the
// same thing here, another one on every machine.
func (m *memory) hash(kind, text string) string {
	h := hmac.New(sha256.New, m.salt)
	h.Write([]byte(kind + "\x00" + text))
	return hex.EncodeToString(h.Sum(nil)[:8])
}

// round is one look at one part.
type round struct {
	*memory
	part  string
	now   time.Time
	first bool
	here  map[string]bool
}

// look begins a look at a part.
func (m *memory) look(part string, now time.Time) *round {
	r := &round{memory: m, part: part, now: now, here: map[string]bool{}}
	if _, before := m.kept.Parts[part]; !before {
		r.first = true
		m.kept.Parts[part], m.changed = now.Unix(), true
	}
	return r
}

// see takes something that is there, and answers since when it is told as new: 0 for something
// that has been there long enough, or from the beginning.
func (r *round) see(id string, pkg func() bool) (since int64, byPkg bool) {
	since, byPkg = r.stays(id, pkg)
	if since > 0 && r.now.Sub(time.Unix(since, 0)) >= told {
		since = 0
	}
	return since, byPkg
}

// stays is see for something that never counts as normal by being there for long.
func (r *round) stays(id string, pkg func() bool) (since int64, byPkg bool) {
	key := r.part + ":" + id
	r.here[key] = true
	s := r.kept.Seen[key]
	if s == nil {
		s = &seen{}
		if !r.first {
			s.First = r.now.Unix()
			s.Pkg = pkg != nil && pkg()
		}
		r.kept.Seen[key], r.changed = s, true
	} else if s.First > 0 && !s.Pkg && pkg != nil && r.now.Sub(time.Unix(s.First, 0)) < byPackage && pkg() {
		// What a package brings is there before the package database says so.
		s.Pkg, r.changed = true, true
	}
	if hour := r.now.Unix() / 3600 * 3600; s.Last < hour {
		s.Last, r.changed = hour, true
	}
	return s.First, s.Pkg
}

// by is who wrote the file that something new was found in. It is asked when the thing is found and
// remembered with it.
func (r *round) by(id, file string, wrote func(file string, found time.Time) *who.By) *who.By {
	s := r.kept.Seen[r.part+":"+id]
	if s == nil || s.First == 0 {
		return nil
	}
	if found := time.Unix(s.First, 0); s.By == nil && wrote != nil && r.now.Sub(found) < 2*time.Minute {
		if s.By = wrote("/"+file, found); s.By != nil {
			r.changed = true
		}
	}
	return s.By
}

// end forgets what has been gone for long.
func (r *round) end() {
	for key, s := range r.kept.Seen {
		if len(key) > len(r.part) && key[:len(r.part)+1] == r.part+":" && !r.here[key] && r.now.Sub(time.Unix(s.Last, 0)) > forget {
			delete(r.kept.Seen, key)
			r.changed = true
		}
	}
}

// save writes the memory when it changed.
func (m *memory) save() error {
	if !m.changed || m.path == "" {
		return nil
	}
	b, err := json.Marshal(m.kept)
	if err != nil {
		return err
	}
	tmp := m.path + ".new"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, m.path); err != nil {
		return err
	}
	m.changed = false
	return nil
}
