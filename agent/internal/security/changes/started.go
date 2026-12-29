// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"errors"
	"io/fs"
	"path"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/jobs"
	"github.com/watchlog-light/watchlog/agent/internal/security/fetch"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

const (
	maxJobs  = 100
	maxUnits = 300
)

// Job is a line of a crontab, or a script cron starts, that gets something from elsewhere.
type Job struct {
	ID string `json:"id"`
	// Name is the job's derived name, as Scheduled jobs shows it (ADR-223), never its command.
	Name string `json:"name"`
	// Source is the crontab: /etc/crontab, a file of /etc/cron.d, or "user crontab".
	Source string `json:"source"`
	// How is fetch.Runs, fetch.Temp or fetch.Saves.
	How   string  `json:"how"`
	Since int64   `json:"since,omitempty"`
	By    *who.By `json:"by,omitempty"`
}

// Unit is something the server starts by itself that no package brought.
type Unit struct {
	Name string `json:"name"`
	// How says what it starts gets from elsewhere: fetch.Runs, fetch.Temp or "".
	How   string  `json:"how,omitempty"`
	Since int64   `json:"since,omitempty"`
	By    *who.By `json:"by,omitempty"`
}

// start is a line that starts something: of a crontab, a script cron starts or a unit. It stays on
// the machine.
type start struct{ text, job, unit string }

// Named is the crontab's line (by its ID) or the unit that names a file of the machine.
func (m *Machine) Named(file string) (job, unit string) {
	all := m.starts.Load()
	if all == nil {
		return "", ""
	}
	for _, s := range *all {
		if mentions(s.text, file) {
			return s.job, s.unit
		}
	}
	return "", ""
}

// mentions says whether a line has a path as a word of its own.
func mentions(text, file string) bool {
	part := func(c byte) bool {
		return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("_-./", c) >= 0
	}
	for from := 0; ; {
		i := strings.Index(text[from:], file)
		if i < 0 || file == "" {
			return false
		}
		i += from
		end := i + len(file)
		if (i == 0 || !part(text[i-1])) && (end == len(text) || !part(text[end])) {
			return true
		}
		from = i + 1
	}
}

// cronScripts are the folders whose scripts cron starts by their being there.
var cronScripts = []string{"etc/cron.hourly", "etc/cron.daily", "etc/cron.weekly", "etc/cron.monthly"}

// jobs looks at the crontabs.
func (m *Machine) jobs(s *State, looked map[string]string, now time.Time) {
	r := m.memory.look(PartCron, now)
	lines, denied := jobs.CrontabLines(m.Root)
	var starts []start
	add := func(j Job, text, file string) {
		j.ID = m.memory.hash("cron", j.Source+"\x00"+text)
		starts = append(starts, start{text: text, job: j.ID})
		if j.How == "" || len(s.Jobs) == maxJobs {
			return
		}
		see := r.see
		if j.How != fetch.Saves {
			see = r.stays
		}
		if j.Since, _ = see(j.ID, nil); j.Since > 0 {
			j.By = r.by(j.ID, file, m.Wrote)
		}
		s.Jobs = append(s.Jobs, j)
	}
	for _, l := range lines {
		how := fetch.Command(l.Command)
		// A package's own crontab is the distribution's.
		if how != "" && strings.HasPrefix(l.Source, "/etc/cron.d/") {
			if owned, _ := m.Packages.Owns(l.Source); owned {
				continue
			}
		}
		add(Job{Name: who.Name(l.Name), Source: who.Text(l.Source), How: how}, l.When+" "+l.Command, l.File)
	}
	for _, dir := range cronScripts {
		entries, err := fs.ReadDir(m.Root, dir)
		if err != nil {
			denied = denied || errors.Is(err, fs.ErrPermission)
			continue
		}
		for _, e := range entries {
			file := path.Join(dir, e.Name())
			if strings.HasPrefix(e.Name(), ".") || e.IsDir() {
				continue
			}
			if owned, _ := m.Packages.Owns(file); owned {
				continue
			}
			b, err := read(m.Root, file)
			if err != nil {
				denied = denied || errors.Is(err, fs.ErrPermission)
				continue
			}
			// A script does more than a line: only what it runs from elsewhere is told.
			how := fetch.Command(string(b))
			if how != fetch.Runs && how != fetch.Temp {
				how = ""
			}
			add(Job{Name: who.Name(e.Name()), Source: "/" + dir, How: how}, string(b), file)
		}
	}
	m.starts.Store(&starts)
	looked[PartCron] = ok
	if denied {
		looked[PartCron] = whyPartly
	} else {
		r.end()
	}
}

// started are the folders with a link for each unit that a target starts.
var started = []string{"etc/systemd/system"}

// units looks at what starts with the server and isn't from a package.
func (m *Machine) units(s *State, looked map[string]string, now time.Time) {
	r := m.memory.look(PartUnits, now)
	found := map[string]Unit{}
	var starts []start
	if before := m.starts.Load(); before != nil {
		starts = slices.Clone(*before) // those of cron, from this look
	}
	add := func(u Unit, id, file, text string) {
		u.Name = who.Name(u.Name)
		if own(u.Name) || len(found) == maxUnits {
			return
		}
		if u.Since, _ = r.see(id, nil); u.Since > 0 {
			u.By = r.by(id, file, m.Wrote)
		}
		starts = append(starts, start{text: text, unit: u.Name})
		found[u.Name] = u
	}
	known := true
	var failed error
	for _, dir := range started {
		entries, err := fs.ReadDir(m.Root, dir)
		if err != nil {
			failed = err
			continue
		}
		for _, d := range entries {
			if !strings.HasSuffix(d.Name(), ".wants") && !strings.HasSuffix(d.Name(), ".requires") {
				continue
			}
			links, err := fs.ReadDir(m.Root, path.Join(dir, d.Name()))
			if err != nil {
				failed = err
				continue
			}
			for _, l := range links {
				if !slices.Contains([]string{".service", ".timer", ".socket", ".path"}, path.Ext(l.Name())) {
					continue
				}
				file := Resolve(m.Root, path.Join(dir, d.Name(), l.Name()))
				owned, sure := m.Packages.Owns(file)
				known = known && sure
				if owned || !sure {
					continue
				}
				how, text, snap := unitFile(m.Root, file)
				if service, is := strings.CutSuffix(file, ".timer"); is { // what the timer starts
					if h, t, _ := unitFile(m.Root, service+".service"); h != "" || t != "" {
						how, text = h, t
					}
				}
				if !snap {
					add(Unit{Name: l.Name(), How: how}, l.Name(), file, text)
				}
			}
		}
	}
	// Scripts of before systemd: it starts them all the same.
	for _, dir := range []string{"etc/rc2.d", "etc/rc3.d", "etc/rc5.d", "etc/rc.d/rc3.d", "etc/rc.d/rc5.d"} {
		links, err := fs.ReadDir(m.Root, dir)
		if err != nil {
			continue
		}
		for _, l := range links {
			if len(l.Name()) < 4 || l.Name()[0] != 'S' {
				continue
			}
			file := Resolve(m.Root, path.Join(dir, l.Name()))
			if owned, sure := m.Packages.Owns(file); !owned && sure {
				add(Unit{Name: path.Base(file)}, "init "+path.Base(file), file, "")
			}
		}
	}
	for _, f := range []string{"etc/rc.local", "etc/rc.d/rc.local"} {
		at := Resolve(m.Root, f)
		fi, err := fs.Stat(m.Root, at)
		if err != nil || fi.Mode()&0o111 == 0 || !fi.Mode().IsRegular() {
			continue
		}
		if owned, _ := m.Packages.Owns(at); owned {
			continue
		}
		if b, err := read(m.Root, f); err == nil && does(string(b)) {
			add(Unit{Name: "rc.local", How: dangerous(fetch.Command(string(b)))}, "rc.local "+m.memory.hash("unit", string(b)), at, string(b))
		}
	}
	m.starts.Store(&starts)
	for _, u := range found {
		s.Units = append(s.Units, u)
	}
	sort.Slice(s.Units, func(i, j int) bool { return s.Units[i].Name < s.Units[j].Name })
	switch {
	case failed != nil:
		looked[PartUnits] = why(failed)
	case !known:
		looked[PartUnits] = whyFormat
	default:
		looked[PartUnits] = ok
		r.end()
	}
}

// own are WatchLog's units, which the install script makes on a server without packages.
func own(name string) bool {
	return name == "watchlog-agent.service" || name == "watchlog-integrations.service"
}

// does says whether a script has a line that does something.
func does(text string) bool {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line != "" && line[0] != '#' && line != "exit 0" && line != "set -e" && !strings.HasPrefix(line, "touch /var/lock/subsys/") {
			return true
		}
	}
	return false
}

func dangerous(how string) string {
	if how == fetch.Saves {
		return ""
	}
	return how
}

// unitFile says what a unit's program does with something from elsewhere, the lines that start
// it, and whether it is one that snap made for an app it installed.
func unitFile(root fs.FS, file string) (how, starts string, snap bool) {
	b, err := read(root, file)
	if err != nil {
		return "", "", false
	}
	text := strings.ReplaceAll(string(b), "\\\n", " ")
	for _, line := range strings.Split(text, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok || !strings.HasPrefix(k, "Exec") {
			continue
		}
		v = strings.TrimLeft(strings.TrimSpace(v), "-@:+!")
		starts += v + "\n"
		snap = snap || strings.HasPrefix(v, "/usr/bin/snap run ")
		if h := dangerous(fetch.Command(v)); h != "" && how != fetch.Runs {
			how = h
		}
	}
	return how, starts, snap && strings.HasPrefix(path.Base(file), "snap.")
}
