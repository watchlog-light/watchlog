// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// AppTraefik makes a Collector read Traefik's access log instead of Nginx's (1.7).
const AppTraefik = "traefik"

// FindTraefik lists the Traefik processes under proc: argv[0] is a "traefik" binary and
// its parent isn't one (a single process; there are no workers). Its command line is read
// here only for the access log's settings; it is never sent.
func FindTraefik(proc string) []Master {
	ents, err := os.ReadDir(proc)
	if err != nil {
		return nil
	}
	boot := bootTime(proc)
	isTraefik := map[int]bool{}
	var found []Master
	parents := map[int]int{}
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := readFile(filepath.Join(proc, e.Name(), "cmdline"))
		if err != nil || len(b) == 0 {
			continue
		}
		argv := strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
		if filepath.Base(argv[0]) != "traefik" {
			continue
		}
		isTraefik[pid] = true
		cg, _ := readFile(filepath.Join(proc, e.Name(), "cgroup"))
		m := Master{Pid: pid, Cmdline: strings.Join(argv, " "), Cgroup: string(cg)}
		if st, ok := readStat(proc, pid); ok {
			m.Start = boot.Add(time.Duration(st.start*1e9/clkTck) * time.Nanosecond)
			parents[pid] = st.ppid
		}
		found = append(found, m)
	}
	out := found[:0]
	for _, m := range found {
		if !isTraefik[parents[m.Pid]] {
			out = append(out, m)
		}
	}
	return out
}

// TraefikLog is what Traefik's static configuration says about its access log.
type TraefikLog struct {
	// On: accessLog is configured at all (Traefik writes none by default).
	On bool
	// Path is accessLog.filePath; empty means its standard output.
	Path string
	// Format is "json" or "common" (the default).
	Format string
}

var (
	flagRe = regexp.MustCompile(`(?i)--accesslog(?:\.(filepath|format))?(?:=(\S+))?`)
	cfgRe  = regexp.MustCompile(`(?i)--configfile[= ](\S+)`)
	// In traefik.yml / traefik.toml: the accessLog section and its two keys. The file is
	// Traefik's static configuration; only these keys are looked for.
	yamlSecRe = regexp.MustCompile(`(?im)^accessLog\s*:\s*(\{[^}]*\})?\s*$`)
	tomlSecRe = regexp.MustCompile(`(?im)^\[accessLog\]\s*$`)
	keyRe     = regexp.MustCompile(`(?im)^\s*(filePath|format)\s*[:=]\s*["']?([^"'\s,}]+)`)
	inlineRe  = regexp.MustCompile(`(?i)(filePath|format)\s*:\s*["']?([^"'\s,}]+)`)
)

// TraefikConfigFiles are where Traefik looks for its static configuration by default.
var TraefikConfigFiles = []string{"etc/traefik/traefik.yml", "etc/traefik/traefik.yaml", "etc/traefik/traefik.toml"}

// ReadTraefikLog reads the access log's settings from the command line, else from the
// static configuration file under root (the flag's file, or Traefik's default places).
func ReadTraefikLog(root, cmdline string) TraefikLog {
	var l TraefikLog
	for _, m := range flagRe.FindAllStringSubmatch(cmdline, -1) {
		switch strings.ToLower(m[1]) {
		case "":
			l.On = m[2] == "" || strings.EqualFold(m[2], "true")
		case "filepath":
			l.On, l.Path = true, m[2]
		case "format":
			l.On, l.Format = true, m[2]
		}
	}
	if l.On {
		return l
	}
	files := TraefikConfigFiles
	if m := cfgRe.FindStringSubmatch(cmdline); m != nil {
		files = []string{strings.TrimPrefix(m[1], "/")}
	}
	for _, f := range files {
		b, err := readFile(filepath.Join(root, f))
		if err != nil {
			continue
		}
		return parseTraefikConfig(string(b))
	}
	return l
}

func parseTraefikConfig(s string) TraefikLog {
	var l TraefikLog
	var body string
	if m := yamlSecRe.FindStringSubmatchIndex(s); m != nil {
		l.On = true
		if m[2] >= 0 {
			for _, k := range inlineRe.FindAllStringSubmatch(s[m[2]:m[3]], -1) {
				l.set(k[1], k[2])
			}
			return l
		}
		body = s[m[1]:]
		// The section ends at the next top-level key.
		if e := regexp.MustCompile(`(?m)^\S`).FindStringIndex(body[1:]); e != nil {
			body = body[:e[0]+1]
		}
	} else if m := tomlSecRe.FindStringIndex(s); m != nil {
		l.On = true
		body = s[m[1]:]
		if e := strings.Index(body, "\n["); e >= 0 {
			body = body[:e]
		}
	}
	for _, k := range keyRe.FindAllStringSubmatch(body, -1) {
		l.set(k[1], k[2])
	}
	return l
}

func (l *TraefikLog) set(k, v string) {
	switch strings.ToLower(k) {
	case "filepath":
		l.Path = v
	case "format":
		l.Format = v
	}
}

// traefikStreams returns the streams of a Traefik found at root: its access log file, or
// its standard output when that is what it writes to and the agent can read it (a
// container's Docker log). On a server, a standard output kept by systemd's journal
// can't be followed: the page then gives the one setting that writes a file.
func (c *Collector) traefikStreams(root, cmdline, dockerLog string) map[string]*stream {
	out := map[string]*stream{}
	l := ReadTraefikLog(root, cmdline)
	switch {
	case !l.On && dockerLog == "":
		out["off"] = &stream{kind: "access", shown: "accessLog off", state: "off"}
	case l.Path == "" || isStdout(filepath.Join(root, l.Path)):
		if dockerLog != "" {
			out[dockerLog] = &stream{path: dockerLog, shown: "stdout", wrap: WrapDocker, kind: "access", state: "reading"}
		} else {
			out["stdout"] = &stream{kind: "access", shown: "stdout", state: "stdout"}
		}
	default:
		p := filepath.Join(root, l.Path)
		s := &stream{path: p, shown: l.Path, kind: "access", wrap: WrapPlain, state: "reading"}
		if _, err := os.Stat(p); err != nil {
			s.state = "missing"
			if os.IsPermission(err) {
				s.state = "unreadable"
			}
		}
		out[p] = s
	}
	return out
}
