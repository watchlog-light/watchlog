// SPDX-License-Identifier: AGPL-3.0-only

// Package changes looks at how a machine is set up, for what somebody who got in would change to
// stay (SPEC §4.20, ADR-354): accounts, admin rights, SSH keys, jobs that download, services,
// libraries and modules that load themselves, the system's own programs, SSH's, sudo's and DNS
// settings, the login log and the services that watch over it. It only reads. What it sends says
// that something is there or changed, by a hash that means nothing elsewhere; a name only of what
// is new.
package changes

import (
	"io/fs"
	"strings"
	"sync/atomic"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// The parts of a look, in Security's report (Report.Looked).
const (
	PartUsers   = "users"
	PartAdmins  = "admins"
	PartKeys    = "keys"
	PartCron    = "cron"
	PartUnits   = "units"
	PartPreload = "preload"
	PartModules = "modules"
	PartFiles   = "files"
	PartSSHD    = "sshd"
	PartSudoers = "sudoers"
	PartLog     = "log"
	PartGuards  = "guards"
	PartDNS     = "dns"
)

// State is how a machine is set up, as part of its report.
type State struct {
	Users   []User          `json:"users"`
	Admins  []Admin         `json:"admins"`
	Keys    []AuthorizedKey `json:"keys"`
	Jobs    []Job           `json:"jobs"`
	Units   []Unit          `json:"units"`
	Preload *Preload        `json:"preload,omitempty"`
	Modules []Module        `json:"modules"`
	Files   []Replaced      `json:"files"`
	SSH     *Settings       `json:"ssh,omitempty"`
	Sudo    *Rules          `json:"sudo,omitempty"`
	Wiped   []Wiped         `json:"wiped"`
	Guards  Guards          `json:"guards"`
	DNS     *DNS            `json:"dns,omitempty"`
}

// Machine is one server or node. Every source that isn't there is nil.
type Machine struct {
	// Root, Proc and Sys are the machine's root folder, /proc and /sys.
	Root, Proc, Sys fs.FS
	Packages        *pkgs.Database
	// KeyFiles are sshd's AuthorizedKeysFile patterns, none for its default. Forced says whether
	// sshd forces a command that gives no shell on an account. SSH is what sshd's settings say, in
	// one text, and the values of those that matter.
	KeyFiles func() []string
	Forced   func(user string, groups []string) bool
	SSH      func() (text string, values map[string]string, err error)
	// Journal is when the journal's oldest line was written: zero without a journal. known is false
	// when it can't be told.
	Journal func() (oldest time.Time, known bool)
	// Memory is the file what was seen before is kept in; "" keeps it in memory.
	Memory string
	// Wrote is who wrote a file of the machine just before something new was found in it; nil
	// when that isn't seen.
	Wrote func(file string, found time.Time) *who.By

	memory    *memory
	fresh     map[string]bool
	core      map[string]*core
	marks     map[string]mark
	reach     time.Time
	tied      map[string]bool
	guardOn   map[string]time.Time
	guardFrom time.Time
	limits    atomic.Pointer[limits]
	starts    atomic.Pointer[[]start]
}

// Look looks at everything, and says for each part whether it could. units is what systemd says
// of its services, nil when it can't be asked.
func (m *Machine) Look(now time.Time, units map[string]bool) (State, map[string]string) {
	if m.memory == nil {
		m.memory = &memory{path: m.Memory}
	}
	id, _ := read(m.Root, "etc/machine-id")
	m.memory.load(strings.TrimSpace(string(id)))
	s := State{Users: []User{}, Admins: []Admin{}, Keys: []AuthorizedKey{}, Jobs: []Job{}, Units: []Unit{}, Modules: []Module{}, Files: []Replaced{}, Wiped: []Wiped{}, Guards: Guards{Stopped: []Stopped{}}}
	looked := map[string]string{}
	m.versions(now)
	m.people(&s, looked, now)
	m.jobs(&s, looked, now)
	m.units(&s, looked, now)
	m.preload(&s, looked, now)
	m.modules(&s, looked, now)
	m.files(&s, looked, now)
	m.ssh(&s, looked, now)
	m.sudoers(&s, looked, now)
	m.logs(&s, looked, now)
	m.guarded(&s, looked, now, units)
	m.dns(&s, looked, now)
	_ = m.memory.save() // without it, what is new is forgotten with the next start
	return s, looked
}

// versions notes which of the programs that bring settings got another version just now.
func (m *Machine) versions(now time.Time) {
	m.fresh = map[string]bool{}
	db, err := m.Packages.Read()
	if err != nil {
		return
	}
	r := m.memory.look("versions", now)
	for _, source := range []string{"openssh", "crypto-policies"} {
		if p, there := db.Version[source]; there {
			since, _ := r.see(m.memory.hash("version", source+" "+p.SourceVersion), nil)
			m.fresh[source] = since > 0 && now.Sub(time.Unix(since, 0)) < byPackage
		}
	}
	r.end()
}

// packaged says whether a package was installed, updated or removed just now.
func (m *Machine) packaged(now time.Time) bool {
	db, err := m.Packages.Read()
	return err == nil && now.Sub(db.Changed) < byPackage
}
