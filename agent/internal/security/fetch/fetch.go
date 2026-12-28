// SPDX-License-Identifier: AGPL-3.0-only

// Package fetch says what a scheduled command does with something from elsewhere: whether it runs
// what it downloads, saves it, or starts a program from a temporary folder (SPEC §4.20, ADR-354).
// The command stays on the machine, or in the Kubernetes API's answer; one word comes out.
package fetch

import (
	"path"
	"regexp"
	"slices"
	"strings"
)

// What a scheduled command does with something from elsewhere, the worst first.
const (
	// Runs: it runs what it downloads, or hands a shell to an address.
	Runs = "runs"
	// Temp: it runs a program from a folder everybody can write to.
	Temp = "temp"
	// Saves: it downloads a file.
	Saves = "saves"
)

// Command says what a shell command does with something from elsewhere, "" for nothing of the
// kind. The command is read on the machine; only this word leaves it (ADR-223, ADR-354).
func Command(line string) string { return worst(shell(line, 0)) }

// Args says the same of a program with its arguments, as a container or a unit starts it.
func Args(args []string) string {
	if len(args) == 0 {
		return ""
	}
	return worst(judge([]part{{words: args}}, 0))
}

func worst(found map[string]bool) string {
	for _, k := range []string{Runs, Temp, Saves} {
		if found[k] {
			return k
		}
	}
	return ""
}

// part is one simple command of a line.
type part struct {
	words []string
	// piped: it reads what the part before it writes.
	piped bool
	// into are the files its output goes to; inner the commands inside it: $(…), `…` and <(…), for
	// which its words have a placeholder.
	into, inner []string
}

const placeholder = "$()"

const maxDepth = 5

func shell(line string, depth int) map[string]bool {
	if depth > maxDepth || len(line) > 64<<10 {
		return nil
	}
	return judge(split(line), depth)
}

var (
	loaders      = map[string]bool{"curl": true, "wget": true, "fetch": true, "aria2c": true, "axel": true, "lwp-download": true, "tftp": true, "ftpget": true}
	shells       = map[string]bool{"sh": true, "bash": true, "dash": true, "ash": true, "zsh": true, "ksh": true, "csh": true, "tcsh": true, "fish": true}
	interpreters = map[string]bool{"python": true, "perl": true, "ruby": true, "php": true, "node": true, "lua": true}
	version      = regexp.MustCompile(`^(python|perl|ruby|php|node|lua)[0-9.]+$`)
	assignment   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)
	socket       = regexp.MustCompile(`/dev/(tcp|udp)/[^/]+/`)
	hidden       = regexp.MustCompile(`urlopen|urllib|requests\.get|https?://|LWP|b64decode|decode_base64|base64_decode`)
	execs        = regexp.MustCompile(`\b(exec|eval|system|popen|subprocess)\b`)
	// wrappers start another program: which of their options take a value, and how many words
	// come before the program.
	wrappers = map[string]struct {
		takes string
		skip  int
	}{
		"nohup": {}, "nice": {takes: "n"}, "ionice": {takes: "cnpt"}, "sudo": {takes: "ugCDhprT"}, "env": {takes: "uSC"}, "setsid": {},
		"timeout": {takes: "sk", skip: 1}, "flock": {takes: "wE", skip: 1}, "exec": {takes: "a"}, "time": {}, "command": {}, "chronic": {}, "busybox": {},
		"stdbuf": {takes: "ioe"}, "doas": {takes: "uC"}, "runuser": {takes: "ug"}, "systemd-cat": {takes: "tp"}, "xargs": {takes: "InPLsd"},
	}
	keywords = map[string]bool{"if": true, "then": true, "else": true, "elif": true, "fi": true, "do": true, "done": true, "while": true,
		"until": true, "!": true, "{": true, "}": true, "&&": true}
)

// Program is the program that a command's words start and what it is given, past wrappers,
// settings and shell words.
func Program(words []string) (name string, args []string) {
	for len(words) > 0 {
		w := words[0]
		if keywords[w] || assignment.MatchString(w) {
			words = words[1:]
			continue
		}
		wrap, ok := wrappers[path.Base(w)]
		if !ok {
			return w, words[1:]
		}
		words = words[1:]
		for len(words) > 0 && strings.HasPrefix(words[0], "-") && words[0] != "-" {
			o := words[0]
			words = words[1:]
			if o == "--" {
				break
			}
			if o == "-c" && (path.Base(w) == "flock" || path.Base(w) == "runuser") && len(words) > 0 {
				return "sh", append([]string{"-c"}, words...) // flock file -c 'command'
			}
			if len(o) == 2 && strings.ContainsRune(wrap.takes, rune(o[1])) && len(words) > 0 {
				words = words[1:]
			}
		}
		for range wrap.skip {
			if len(words) > 0 {
				words = words[1:]
			}
		}
		if path.Base(w) == "flock" && len(words) > 1 && words[0] == "-c" {
			return "sh", words
		}
	}
	return "", nil
}

func runsCode(base string) bool {
	return shells[base] || interpreters[base] || version.MatchString(base)
}

func temporary(p string) bool {
	p = path.Clean(p)
	for _, d := range []string{"/tmp/", "/var/tmp/", "/dev/shm/", "/run/shm/", "/run/user/"} {
		if strings.HasPrefix(p, d) {
			return true
		}
	}
	return false
}

func judge(parts []part, depth int) map[string]bool {
	found := map[string]bool{}
	add := func(m map[string]bool) {
		for k, yes := range m {
			found[k] = found[k] || yes
		}
	}
	l := line{found: found}
	loads := false // the pipe holds something from elsewhere
	for _, p := range parts {
		name, args := Program(p.words)
		base := path.Base(name)
		if !p.piped {
			loads = false
		}
		brings := false // one of its inner commands gives something it downloads
		for _, in := range p.inner {
			add(shell(in, depth+1))
			brings = brings || fetches(in, depth+1)
		}
		if slices.ContainsFunc(slices.Concat(p.words, p.into), socket.MatchString) {
			found[Runs] = true // bash -i >& /dev/tcp/…: a shell for whoever listens there
		}
		code := -1 // the argument that is code
		if shells[base] || base == "su" {
			code = slices.IndexFunc(args, cOption) + 1
		} else if runsCode(base) {
			code = slices.IndexFunc(args, inlineCode) + 1
		}
		s := script(args)
		switch {
		case brings && strings.HasPrefix(name, placeholder):
			found[Runs] = true // $(curl …)
		case base == "eval":
			found[Runs] = found[Runs] || brings
		case code > 0:
			switch text := strings.Join(args[code:min(code+1, len(args))], ""); {
			case brings && strings.HasPrefix(strings.TrimSpace(text), placeholder):
				found[Runs] = true // sh -c "$(curl …)"
			case shells[base] || base == "su":
				add(shell(text, depth+1))
			case hidden.MatchString(text) && execs.MatchString(text):
				found[Runs] = true // python -c "exec(urlopen(…).read())"
			}
			loads = false
		case runsCode(base) || base == "." || base == "source":
			switch {
			case s == "":
				found[Runs] = found[Runs] || loads // it reads the pipe
			case strings.HasPrefix(s, placeholder):
				found[Runs] = found[Runs] || brings // bash <(curl …)
			default:
				l.ran(s)
			}
			loads = false
		case loaders[base]:
			files, out := target(base, args)
			for _, f := range p.into {
				if f != "/dev/null" {
					files = append(files, f)
				}
			}
			loads = out && len(p.into) == 0
			l.save(files)
		case base == "base64" || base == "xxd" || base == "openssl" || base == "uudecode":
			// A command written so that nobody can read it.
			loads = loads || slices.ContainsFunc(args, func(a string) bool { return a == "-d" || a == "-D" || a == "--decode" || a == "-r" })
		case base == "cd":
			if len(args) > 0 {
				l.dir = args[0]
			}
		default:
			l.ran(name)
			if (loads || brings) && len(p.into) > 0 && p.into[0] != "/dev/null" {
				l.save(p.into) // curl … | gunzip > file
			}
		}
	}
	return found
}

// line is what a line did so far.
type line struct {
	found map[string]bool
	dir   string   // where it went with cd
	saved []string // the files it downloaded
}

func (l *line) at(name string) string {
	if name == "" || path.IsAbs(name) || l.dir == "" {
		return path.Clean(name)
	}
	return path.Join(l.dir, name)
}

func (l *line) save(files []string) {
	for _, f := range files {
		l.found[Saves] = true
		l.saved = append(l.saved, l.at(f))
	}
}

// ran is a program or a script the line starts.
func (l *line) ran(name string) {
	if name == "" || !strings.Contains(name, "/") && !slices.Contains(l.saved, l.at(name)) {
		return // found through PATH
	}
	if temporary(l.at(name)) {
		l.found[Temp] = true
	}
	if slices.Contains(l.saved, l.at(name)) {
		l.found[Runs] = true
	}
}

// cOption is -c alone or with others (bash -lc).
func cOption(a string) bool {
	return len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.HasSuffix(a, "c")
}

// inlineCode is an interpreter's option for code on its command line.
func inlineCode(a string) bool { return a == "-c" || a == "-e" || a == "-r" || a == "-E" }

// script is the file an interpreter is given; "" when it reads its input.
func script(args []string) string {
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "-" || a == "-s" {
			return ""
		}
		if a == "-m" {
			return "module"
		}
		if a == "-o" || a == "-O" {
			i++
			continue
		}
		if !strings.HasPrefix(a, "-") && !strings.HasPrefix(a, "+") {
			return a
		}
	}
	return ""
}

// fetches says whether a command's output is something it downloads.
func fetches(line string, depth int) bool {
	if depth > maxDepth {
		return false
	}
	for _, p := range split(line) {
		name, args := Program(p.words)
		if base := path.Base(name); loaders[base] {
			if _, out := target(base, args); out && len(p.into) == 0 {
				return true
			}
		}
		for _, in := range p.inner {
			if fetches(in, depth+1) {
				return true
			}
		}
	}
	return false
}

// target is where a download goes: the files, and whether it is written out.
func target(base string, args []string) (files []string, out bool) {
	var urls []string
	named, own, spider := false, false, false
	folder := ""
	value := func(i int, a, long, short string) (string, int, bool) {
		if v, ok := strings.CutPrefix(a, long+"="); ok {
			return v, i, true
		}
		if a == long && i+1 < len(args) {
			return args[i+1], i + 1, true
		}
		if len(a) > 1 && a[0] == '-' && a[1] != '-' {
			if at := strings.Index(a, short); at > 0 {
				if rest := a[at+1:]; rest != "" {
					return rest, i, true
				}
				if i+1 < len(args) {
					return args[i+1], i + 1, true
				}
			}
		}
		return "", i, false
	}
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch base {
		case "curl":
			if v, j, ok := value(i, a, "--output", "o"); ok {
				named, i = true, j
				files = append(files, v)
				continue
			}
			if v, j, ok := value(i, a, "--output-dir", "\x00"); ok {
				folder, i = v, j
				continue
			}
			if a == "--remote-name" || a == "--remote-name-all" || len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.Contains(a, "O") {
				own = true
			}
		default:
			if v, j, ok := value(i, a, "--output-document", "O"); ok {
				named, i = true, j
				files = append(files, v)
				continue
			}
			if v, j, ok := value(i, a, "--directory-prefix", "P"); ok {
				folder, i = v, j
				continue
			}
			spider = spider || a == "--spider"
		}
		if !strings.HasPrefix(a, "-") && (strings.Contains(a, "://") || strings.Contains(a, ".") && !strings.HasPrefix(a, "/")) {
			urls = append(urls, a)
		}
	}
	if spider {
		return nil, false
	}
	if !named && (own || base != "curl") {
		for _, u := range urls {
			u, _, _ = strings.Cut(u, "?")
			files = append(files, path.Join(folder, path.Base(u)))
		}
		named = len(files) > 0
	}
	kept := files[:0]
	for _, f := range files {
		switch f {
		case "-", "/dev/stdout":
			out = true
		case "/dev/null":
		default:
			kept = append(kept, path.Clean(f))
		}
	}
	return kept, out || !named && base == "curl"
}

// split takes a shell line apart into its simple commands. What stands in $(…), `…` and <(…) is
// kept as it is written, beside the word it belongs to.
func split(s string) []part {
	var out []part
	var p part
	var cur strings.Builder
	quote, in, redirect := byte(0), false, false
	word := func() {
		if !in {
			return
		}
		w := cur.String()
		cur.Reset()
		in = false
		if redirect {
			redirect = false
			p.into = append(p.into, w)
			return
		}
		p.words = append(p.words, w)
	}
	end := func(pipe bool) {
		word()
		if len(p.words) > 0 || len(p.inner) > 0 {
			out = append(out, p)
		}
		p, redirect = part{piped: pipe}, false
	}
	nested := func(i int) int { // s[i] is the "(" of a $( or <(
		depth, q := 0, byte(0)
		for j := i; j < len(s); j++ {
			switch c := s[j]; {
			case q != 0:
				if c == q {
					q = 0
				}
			case c == '\'' || c == '"':
				q = c
			case c == '(':
				depth++
			case c == ')':
				if depth--; depth == 0 {
					p.inner = append(p.inner, s[i+1:j])
					return j
				}
			}
		}
		p.inner = append(p.inner, s[min(i+1, len(s)):])
		return len(s)
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		next := byte(0)
		if i+1 < len(s) {
			next = s[i+1]
		}
		switch {
		case quote == '\'':
			if c == '\'' {
				quote = 0
			} else {
				cur.WriteByte(c)
			}
		case c == '\\' && next != 0:
			i++
			if next != '\n' {
				cur.WriteByte(next)
				in = true
			}
		case c == '$' && next == '(':
			i, in = nested(i+1), true
			cur.WriteString(placeholder)
		case c == '`':
			j := strings.IndexByte(s[i+1:], '`')
			if j < 0 {
				j = len(s) - i - 1
			}
			p.inner = append(p.inner, s[i+1:i+1+j])
			i, in = i+1+j, true
			cur.WriteString(placeholder)
		case quote == '"':
			if c == '"' {
				quote = 0
			} else {
				cur.WriteByte(c)
			}
		case c == '\'' || c == '"':
			quote, in = c, true
		case c == '<' && next == '(' || c == '>' && next == '(':
			i, in = nested(i+1), true
			cur.WriteString(placeholder)
		case c == '#' && !in:
			for i+1 < len(s) && s[i+1] != '\n' {
				i++
			}
		case c == ' ' || c == '\t' || c == '\r' || c == '(' || c == ')':
			word()
		case c == ';' || c == '\n':
			end(false)
		case c == '|':
			switch next {
			case '|':
				i++
				end(false)
			case '&':
				i++
				end(true)
			default:
				end(true)
			}
		case c == '&' && next == '&':
			i++
			end(false)
		case c == '&' && next != '>' && !strings.HasSuffix(cur.String(), ">"):
			end(false)
		case c == '>' || c == '&' && next == '>':
			if w := cur.String(); in && strings.Trim(w, "0123456789") == "" {
				// 2>errors: not the output
				cur.Reset()
				in = false
				if w != "" && w != "1" {
					for i+1 < len(s) && (s[i+1] == '>' || s[i+1] == '&' || s[i+1] == ' ') {
						i++
					}
					for i+1 < len(s) && !strings.ContainsRune(" \t;|&\n", rune(s[i+1])) {
						i++
					}
					continue
				}
			}
			word()
			for i+1 < len(s) && (s[i+1] == '>' || s[i+1] == '&' || s[i+1] == '|') {
				i++
			}
			redirect = true
		case c == '<':
			word()
			for i+1 < len(s) && (s[i+1] == '<' || s[i+1] == ' ') {
				i++
			}
			for i+1 < len(s) && !strings.ContainsRune(" \t;|&\n", rune(s[i+1])) {
				i++
			}
		default:
			cur.WriteByte(c)
			in = true
		}
	}
	end(false)
	return out
}
