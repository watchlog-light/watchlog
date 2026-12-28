// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"cmp"
	"errors"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
)

// The answers of SSH.Password and SSH.Root.
const (
	Yes  = "yes"
	No   = "no"
	Some = "some"
	Keys = "keys"
)

// maxIncludes bounds the files one configuration may bring in.
const maxIncludes = 64

// sshd is one pass over sshd's configuration as sshd reads it: the first value of a keyword wins,
// files named by Include are read in place, and what stands under Match holds for some logins only
// and wins over what stands above it.
type sshd struct {
	fsys fs.FS
	set  map[string]string
	// all are the values under "Match all", which hold for everyone.
	all map[string]string
	// methods are AuthenticationMethods' lists; names the lists of users and groups, which add up.
	methods []string
	names   map[string][]string
	matched map[string][]string
	block   string // the Match block a line stands in: "", blockAll or blockSome
	include bool
	files   int

	// lines are every setting as it is written, without comments and spacing; raw the first
	// arguments of each keyword that hold for everyone. match is the block a line stands in, and
	// forced those that force a command that gives no shell.
	lines  []confLine
	raw    map[string][]string
	match  matching
	forced []matching
}

// confLine is a line of the settings that says something, and the block it stands in.
type confLine struct{ key, value, block string }

// matching are a Match block's users and groups. other is true when it names something else too,
// such as an address: whom it is about can't be told from the name alone.
type matching struct {
	users, groups []string
	other         bool
}

func matchOf(args []string) matching {
	var m matching
	for i := 0; i+1 < len(args); i += 2 {
		switch strings.ToLower(args[i]) {
		case "user":
			m.users = strings.Split(args[i+1], ",")
		case "group":
			m.groups = strings.Split(args[i+1], ",")
		default:
			m.other = true
		}
	}
	return m
}

// is says whether the block is about an account.
func (m matching) is(user string, groups []string) bool {
	return !m.other && (m.users != nil || m.groups != nil) &&
		(m.users == nil || listed(m.users, []string{user})) && (m.groups == nil || listed(m.groups, groups))
}

// listed says whether one of the names fits a list of patterns, where "!" rules one out.
func listed(patterns, names []string) bool {
	in := false
	for _, p := range patterns {
		p, not := strings.CutPrefix(p, "!")
		for _, n := range names {
			if ok, err := path.Match(p, n); err == nil && ok {
				if not {
					return false
				}
				in = true
			}
		}
	}
	return in
}

const (
	blockAll  = "all"
	blockSome = "some"
)

func newSSHD(fsys fs.FS) *sshd {
	return &sshd{fsys: fsys, set: map[string]string{}, all: map[string]string{}, names: map[string][]string{}, matched: map[string][]string{}, raw: map[string][]string{}}
}

// ReadSSH reads the SSH server's settings below root; an error that is fs.ErrNotExist means there
// is no SSH server. What isn't set has sshd's own default.
func ReadSSH(fsys fs.FS) (*SSH, error) {
	s, err := readSSHD(fsys)
	if err != nil {
		return nil, err
	}
	return s.answer(), nil
}

// readSSHD reads every file of the settings.
func readSSHD(fsys fs.FS) (*sshd, error) {
	s := newSSHD(fsys)
	const main = "etc/ssh/sshd_config"
	if err := s.read(main, 0); err != nil {
		// SUSE and others keep the vendor's file under /usr.
		if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if err2 := s.read("usr/etc/ssh/sshd_config", 0); err2 != nil {
			return nil, err
		}
	}
	return s, nil
}

// watched are the settings whose change is told by name: who gets in and how.
var watched = []string{"port", "listenaddress", "passwordauthentication", "kbdinteractiveauthentication", "pubkeyauthentication",
	"authenticationmethods", "permitrootlogin", "permitemptypasswords", "usepam", "allowusers", "denyusers", "allowgroups", "denygroups",
	"authorizedkeysfile", "authorizedkeyscommand", "trustedusercakeys", "permituserenvironment", "allowtcpforwarding", "gatewayports",
	"permittunnel", "strictmodes", "forcecommand"}

// adds are the keywords whose lines add up. Of every other one the first line wins.
var adds = map[string]bool{"port": true, "listenaddress": true, "allowusers": true, "denyusers": true, "allowgroups": true, "denygroups": true,
	"hostkey": true, "hostcertificate": true, "acceptenv": true, "subsystem": true, "include": true, "match": true}

// defaults are what sshd does when nothing is said (sshd_config(5)): writing it down, as many
// Ansible roles do, changes nothing.
var defaults = map[string]string{"addressfamily": "any", "allowagentforwarding": Yes, "allowstreamlocalforwarding": Yes, "allowtcpforwarding": Yes,
	"authenticationmethods": "any", "authorizedkeyscommand": "none", "authorizedkeysfile": ".ssh/authorized_keys .ssh/authorized_keys2",
	"authorizedprincipalscommand": "none", "authorizedprincipalsfile": "none", "banner": "none", "chrootdirectory": "none", "clientalivecountmax": "3",
	"clientaliveinterval": "0", "disableforwarding": No, "exposeauthinfo": No, "forcecommand": "none", "gatewayports": No, "gssapiauthentication": No,
	"hostbasedauthentication": No, "ignorerhosts": Yes, "ignoreuserknownhosts": No, "kbdinteractiveauthentication": Yes, "kerberosauthentication": No,
	"logingracetime": "120", "loglevel": "info", "maxauthtries": "6", "maxsessions": "10", "maxstartups": "10:30:100", "passwordauthentication": Yes,
	"permitemptypasswords": No, "permitrootlogin": "prohibit-password", "permittty": Yes, "permittunnel": No, "permituserenvironment": No,
	"permituserrc": Yes, "printlastlog": Yes, "printmotd": Yes, "pubkeyauthentication": Yes, "strictmodes": Yes, "syslogfacility": "auth",
	"tcpkeepalive": Yes, "trustedusercakeys": "none", "usedns": No, "usepam": No, "x11displayoffset": "10", "x11forwarding": No, "x11uselocalhost": Yes}

// text is what the settings mean, to be compared, and values the watched ones. A line that repeats
// what stands above it, or says what sshd does anyway, means nothing.
func (s *sshd) text() (string, map[string]string) {
	var lines []string
	set, ports := map[string]bool{}, 0
	for _, l := range s.lines {
		if l.key == "port" {
			ports++
		}
	}
	for _, l := range s.lines {
		if l.block == "" && !adds[l.key] {
			if set[l.key] {
				continue
			}
			set[l.key] = true
			if usual(l.key, l.value) {
				continue
			}
		}
		if ports == 1 && l.key == "port" && l.value == "22" {
			continue
		}
		lines = append(lines, l.key+" "+l.value)
	}
	values := map[string]string{}
	for _, k := range watched {
		v, set := s.raw[k]
		if names := s.names[k]; len(names) > 0 {
			v, set = names, true
		}
		if set {
			values[k] = strings.Join(v, " ")
			if len(v) == 1 {
				values[k] = strings.ToLower(v[0])
			}
			if usual(k, values[k]) || k == "port" && ports == 1 && values[k] == "22" {
				delete(values, k)
			}
		}
	}
	return strings.Join(lines, "\n"), values
}

// usual says whether a value is what sshd does without the line.
func usual(key, value string) bool {
	if key == "permitrootlogin" && strings.EqualFold(value, "without-password") {
		return true // its older name
	}
	def, known := defaults[key]
	return known && strings.EqualFold(value, def)
}

// keyFiles are where keys that open an account are looked for; none for sshd's default.
func (s *sshd) keyFiles() []string { return s.raw["authorizedkeysfile"] }

// forces says whether an account's logins get no shell.
func (s *sshd) forces(user string, groups []string) bool {
	// GitLab and the like: their account's keys come from a program that ties each to git.
	if slices.Contains([]string{"git", "gitlab", "gitea", "forgejo", "gogs"}, user) && s.keysCommand() {
		return true
	}
	return slices.ContainsFunc(s.forced, func(m matching) bool { return m.is(user, groups) })
}

func (s *sshd) keysCommand() bool {
	return slices.ContainsFunc(s.lines, func(l confLine) bool {
		return l.key == "authorizedkeyscommand" && l.value != "none"
	})
}

func (s *sshd) answer() *SSH {
	out := &SSH{Port: 22, Include: s.include}
	if n, err := strconv.ParseUint(s.set["port"], 10, 16); err == nil && n > 0 {
		out.Port = uint16(n)
	}
	out.Password = s.password()
	out.Root = s.root(out.Password)
	return out
}

func (s *sshd) read(name string, depth int) error {
	b, err := fs.ReadFile(s.fsys, name)
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(b), "\n") {
		key, args := directive(line)
		if key != "" {
			s.lines = append(s.lines, confLine{key, strings.Join(args, " "), s.block})
		}
		switch key {
		case "":
		case "match":
			s.block, s.match = blockSome, matchOf(args)
			if len(args) == 1 && strings.EqualFold(args[0], "all") {
				s.block = blockAll
			}
		case "include":
			s.includes(args, depth)
		default:
			if len(args) == 0 {
				continue
			}
			s.take(key, args)
		}
	}
	return nil
}

// take keeps a keyword's value where it stands.
func (s *sshd) take(key string, args []string) {
	v := strings.ToLower(args[0])
	_, everyone := s.all[key]
	_, set := s.set[key]
	switch {
	case s.block == blockSome:
		if !everyone { // a "Match all" before it has already decided
			s.matched[key] = append(s.matched[key], v)
		}
		if key == "forcecommand" && changes.NoShell(strings.Join(args, " ")) {
			s.forced = append(s.forced, s.match)
		}
		return
	case key == "allowusers" || key == "denyusers" || key == "allowgroups" || key == "denygroups":
		s.names[key] = append(s.names[key], args...)
		return
	case s.block == blockAll && !everyone:
		s.all[key] = v
	case s.block == "" && !set:
		s.set[key] = v
	default:
		return
	}
	if s.block == blockAll || s.raw[key] == nil {
		s.raw[key] = args
	}
	if key == "authenticationmethods" {
		s.methods = args
	}
}

// includes reads the files of an Include line in the order of their names, as sshd does; a Match
// block opened in one ends with it.
func (s *sshd) includes(args []string, depth int) {
	if depth >= 16 {
		return
	}
	for _, a := range args {
		if !path.IsAbs(a) {
			a = path.Join("/etc/ssh", a)
		}
		if strings.HasPrefix(path.Clean(a), "/etc/ssh/sshd_config.d/") && s.block == "" {
			s.include = true
		}
		names, err := fs.Glob(s.fsys, strings.TrimPrefix(path.Clean(a), "/"))
		if err != nil {
			continue
		}
		for _, n := range names {
			if s.files++; s.files > maxIncludes {
				return
			}
			before, match := s.block, s.match
			_ = s.read(n, depth+1)
			s.block, s.match = before, match
		}
	}
}

// directive splits "Keyword value", "Keyword=value" and quoted values; comments give "".
func directive(line string) (string, []string) {
	line = strings.TrimSpace(line)
	if line == "" || line[0] == '#' {
		return "", nil
	}
	i := strings.IndexAny(line, " \t=")
	if i < 0 {
		return strings.ToLower(line), nil
	}
	key := strings.ToLower(line[:i])
	if key == "challengeresponseauthentication" || key == "skeyauthentication" {
		key = "kbdinteractiveauthentication" // its older names
	}
	rest := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line[i:]), "="))
	var args []string
	for rest != "" {
		if rest[0] == '#' {
			break
		}
		if rest[0] == '"' {
			end := strings.IndexByte(rest[1:], '"')
			if end < 0 {
				return key, args
			}
			args = append(args, rest[1:1+end])
			rest = strings.TrimSpace(rest[end+2:])
			continue
		}
		j := strings.IndexAny(rest, " \t")
		if j < 0 {
			args = append(args, rest)
			break
		}
		args = append(args, rest[:j])
		rest = strings.TrimSpace(rest[j:])
	}
	return key, args
}

// value is what holds for a login that no Match block but "Match all" is about.
func (s *sshd) value(key, def string) string {
	return cmp.Or(s.all[key], s.set[key], def)
}

// password says whether a password can log somebody in: by the password method, or by the
// keyboard-interactive one, where PAM asks for it.
func (s *sshd) password() string {
	if !s.passwordAlone() {
		return No
	}
	pam := s.value("usepam", No) == Yes
	kbd := func(v string) bool { return pam && v == Yes }
	if s.value("passwordauthentication", Yes) == Yes || kbd(s.value("kbdinteractiveauthentication", Yes)) {
		return Yes
	}
	for _, v := range s.matched["passwordauthentication"] {
		if v == Yes {
			return Some
		}
	}
	for _, v := range s.matched["kbdinteractiveauthentication"] {
		if kbd(v) {
			return Some
		}
	}
	return No
}

// passwordAlone says whether one of AuthenticationMethods' lists is a password and nothing else:
// "publickey,password" wants a key as well.
func (s *sshd) passwordAlone() bool {
	if len(s.methods) == 0 || strings.EqualFold(s.methods[0], "any") {
		return true
	}
	for _, list := range s.methods {
		alone := true
		for _, m := range strings.Split(strings.ToLower(list), ",") {
			m, _, _ = strings.Cut(m, ":")
			alone = alone && (m == "password" || m == "keyboard-interactive")
		}
		if alone {
			return true
		}
	}
	return false
}

// rootNamed says whether the lists of users and groups let root in: Yes, No, or Some for only
// from some addresses.
func (s *sshd) rootNamed() string {
	has := func(key string, names ...string) string {
		out := No
		for _, p := range s.names[key] {
			user, host, limited := strings.Cut(p, "@")
			for _, n := range names {
				if ok, err := path.Match(user, n); err == nil && ok {
					if !limited || host == "*" {
						return Yes
					}
					out = Some
				}
			}
		}
		return out
	}
	groups := append([]string{"root"}, rootGroups(s.fsys)...)
	if has("denyusers", "root") == Yes || has("denygroups", groups...) == Yes {
		return No
	}
	out := Yes
	if len(s.names["allowusers"]) > 0 {
		out = has("allowusers", "root")
	}
	if len(s.names["allowgroups"]) > 0 && has("allowgroups", groups...) == No {
		out = No
	}
	return out
}

// rootGroups are the groups /etc/group lists root in.
func rootGroups(fsys fs.FS) []string {
	b, _ := fs.ReadFile(fsys, "etc/group")
	var out []string
	for _, line := range strings.Split(string(b), "\n") {
		if f := strings.Split(line, ":"); len(f) == 4 && slices.Contains(strings.Split(f[3], ","), "root") {
			out = append(out, f[0])
		}
	}
	return out
}

// root says how root may log in. "yes" is with a password; prohibit-password (sshd's default) and
// forced commands are with a key only.
func (s *sshd) root(password string) string {
	grade := func(v string) string {
		switch v {
		case Yes:
			if password == No {
				return Keys
			}
			return Yes
		case No:
			return No
		}
		return Keys
	}
	named := s.rootNamed()
	if named == No {
		return No
	}
	out := grade(s.value("permitrootlogin", "prohibit-password"))
	if out == Yes && named == Some {
		return Some
	}
	if out != Yes {
		for _, v := range s.matched["permitrootlogin"] {
			if v == Yes && password != No {
				return Some
			}
		}
	}
	return out
}
