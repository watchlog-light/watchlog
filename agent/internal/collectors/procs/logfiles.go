// SPDX-License-Identifier: AGPL-3.0-only

package procs

import (
	"bufio"
	"io/fs"
	"path"
	"strconv"
	"strings"
	"time"
)

// GroupInfo is a process group's unit and the rule that named it, from the last scrape.
func (c *Collector) GroupInfo(name string) (unit, by string, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, g := range c.groups {
		if g.name == name {
			return g.unit, g.by, true
		}
	}
	return "", "", false
}

// LastRun says when the run that last wrote to a group's log was over (ADR-338): the files carry
// no times of their own, but their last write (wrote) and the start of what runs now do. ok is
// false while an instance that already ran then is still alive: it may be the one that wrote.
// code is the group's last failed exit, as a shell counts it (128 and the signal), or -1.
// It scans /proc once, like a scrape; called only when somebody reads the group's log.
func (c *Collector) LastRun(name string, wrote time.Time) (over time.Time, code int, ok bool) {
	c.mu.Lock()
	code, known := c.lastExit[name]
	c.mu.Unlock()
	if !known {
		code = -1
	}
	pids, err := c.Reader.PIDs()
	if err != nil {
		return time.Time{}, code, false
	}
	b, err := fs.ReadFile(c.Reader.FS, path.Join(c.Reader.Root, "uptime"))
	if err != nil {
		return time.Time{}, code, false
	}
	now := c.now()
	first, _, _ := strings.Cut(string(b), " ")
	up, err := strconv.ParseFloat(first, 64)
	if err != nil {
		return time.Time{}, code, false
	}
	boot := now.Add(-time.Duration(up * float64(time.Second)))
	var hints Hints
	if c.Hints != nil {
		hints = c.Hints()
	}
	var rules []Rule
	if c.Rules != nil {
		rules = c.Rules()
	}
	procs := make(map[int]Proc, len(pids))
	for _, pid := range pids {
		if p, ok := c.Reader.Read(pid); ok {
			procs[pid] = p
		}
	}
	over = now
	for _, p := range procs {
		if InContainer(p.Cgroup) {
			continue
		}
		if n, _ := Name(p, procs[p.PPID].Comm, Unit(p.Cgroup), rules, hints); n != name {
			continue
		}
		start := boot.Add(time.Duration(p.StartTicks) * (time.Second / ticksPerSecond)) //nolint:gosec // ticks since boot: centuries away from an overflow
		if !start.After(wrote) {
			return time.Time{}, code, false
		}
		if start.Before(over) {
			over = start
		}
	}
	return over, code, true
}

// LogFiles are the files a process group's manager writes its output to (ADR-208's logs on
// demand): pm2's ~/.pm2/logs/<app>-out.log and -error.log, supervisord's stdout_logfile and
// stderr_logfile. Paths are relative to fsys (root is the host's root inside it); only
// files that exist are returned, as stream name → path.
func LogFiles(fsys fs.FS, root, group, by string) map[string]string {
	out := map[string]string{}
	switch by {
	case "pm2":
		homes := userHomes(fsys, root)
		// pm2 names the files after the app, its spaces and slashes as dashes.
		file := strings.NewReplacer(" ", "-", "/", "-").Replace(group)
		for _, home := range homes {
			for stream, suffix := range map[string]string{"stdout": "-out.log", "stderr": "-error.log"} {
				p := path.Join(home, ".pm2", "logs", file+suffix)
				if _, err := fs.Stat(fsys, p); err == nil {
					out[stream] = p
				}
			}
			if len(out) > 0 {
				return out
			}
		}
	case "supervisord":
		for stream, key := range map[string]string{"stdout": "stdout_logfile", "stderr": "stderr_logfile"} {
			p := supervisorSetting(fsys, root, "program:"+group, key)
			if auto := strings.ToUpper(p); auto == "" || auto == "AUTO" {
				if f := autoLog(fsys, root, group, stream); f != "" {
					out[stream] = f
				}
				continue
			} else if auto == "NONE" || auto == "SYSLOG" {
				continue
			}
			p = strings.TrimPrefix(strings.ReplaceAll(p, "%(program_name)s", group), "/")
			if _, err := fs.Stat(fsys, path.Join(root, p)); err == nil {
				out[stream] = path.Join(root, p)
			}
		}
	}
	return out
}

// autoLog is the newest of the files supervisord names itself (AUTO, its default) for a
// program: <childlogdir>/<program>-<stream>---<identifier>-<random>.log.
func autoLog(fsys fs.FS, root, program, stream string) string {
	dir := supervisorSetting(fsys, root, "supervisord", "childlogdir")
	if dir == "" {
		dir = "/tmp"
	}
	dir = path.Join(root, strings.TrimPrefix(dir, "/"))
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return ""
	}
	newest, at := "", time.Time{}
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), program+"-"+stream+"---") || !strings.HasSuffix(e.Name(), ".log") {
			continue
		}
		if i, err := e.Info(); err == nil && i.Mode().IsRegular() && (newest == "" || i.ModTime().After(at)) {
			newest, at = path.Join(dir, e.Name()), i.ModTime()
		}
	}
	return newest
}

// supervisorSetting is a setting of a section of supervisord's configuration, or "".
func supervisorSetting(fsys fs.FS, root, section, key string) string {
	var files []string
	for _, pattern := range []string{
		"etc/supervisor/supervisord.conf", "etc/supervisord.conf",
		"etc/supervisor/conf.d/*.conf", "etc/supervisord.d/*.ini", "etc/supervisord.d/*.conf",
	} {
		m, _ := fs.Glob(fsys, path.Join(root, pattern))
		files = append(files, m...)
	}
	for _, f := range files {
		file, err := fsys.Open(f)
		if err != nil {
			continue
		}
		in := false
		sc := bufio.NewScanner(file)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if strings.HasPrefix(line, "[") {
				in = strings.ReplaceAll(strings.Trim(line, "[]"), " ", "") == section
				continue
			}
			if !in {
				continue
			}
			if k, v, ok := strings.Cut(line, "="); ok && strings.TrimSpace(k) == key {
				_ = file.Close()
				v, _, _ = strings.Cut(v, " ;") // a comment
				return strings.TrimSpace(v)
			}
		}
		_ = file.Close()
	}
	return ""
}
