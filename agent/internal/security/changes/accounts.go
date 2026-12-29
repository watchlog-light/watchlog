// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/fetch"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

const (
	maxAccounts = 5000
	// MaxKeys bounds the keys of a report.
	MaxKeys = 300
)

// User is an account that can log in. Its name leaves the machine only while it is new.
type User struct {
	ID    string `json:"id"`
	Name  string `json:"name,omitempty"`
	Since int64  `json:"since,omitempty"`
	// Pkg: it came with a package (a system account made while packages were installed).
	Pkg bool `json:"pkg,omitempty"`
	// By is who wrote it, when that was seen; also below.
	By *who.By `json:"by,omitempty"`
}

// Admin is an account with power over the machine: in a group that gives it, or with root's
// number ("uid0").
type Admin struct {
	ID    string  `json:"id"`
	Group string  `json:"group"`
	Name  string  `json:"name,omitempty"`
	Since int64   `json:"since,omitempty"`
	By    *who.By `json:"by,omitempty"`
}

// AuthorizedKey is an SSH key that opens an account: never the key itself, nor its comment.
type AuthorizedKey struct {
	ID    string `json:"id"`
	Name  string `json:"name,omitempty"` // the account's, while the key is new
	Root  bool   `json:"root,omitempty"` // it opens root's
	Type  string `json:"type"`
	Print string `json:"print"`
	Line  int    `json:"line"`
	// File is "authorized_keys" or "authorized_keys2" when the key is in the home's .ssh, and
	// nothing when sshd's settings have it elsewhere; only told while the key is new.
	File  string  `json:"file,omitempty"`
	Since int64   `json:"since,omitempty"`
	By    *who.By `json:"by,omitempty"`
}

type account struct {
	name, home, shell string
	uid, gid          int
}

// enters says whether somebody can get a shell with the account.
func (a account) enters() bool {
	switch path.Base(a.shell) {
	case "nologin", "false", "true", "sync", "halt", "shutdown":
		return false
	}
	return !limited(a.shell)
}

// adminGroups give power over the whole machine.
var adminGroups = []string{"sudo", "wheel", "admin", "docker", "lxd"}

// limitedPrograms give whoever is let in one thing to do, not a shell: git, files, a copy.
var limitedPrograms = []string{"internal-sftp", "sftp-server", "git-shell", "gitolite-shell", "gitolite", "gitea", "gogs", "forgejo",
	"gitlab-shell", "gitlab-sshd", "rrsync", "borg", "svnserve", "hg-ssh", "scponly", "rssh", "nologin", "false", "true", "echo"}

// NoShell says whether a command that is forced on a login gives no shell.
func NoShell(command string) bool { return limited(command) }

// limited says whether a forced command, or an account's shell, is one of those.
func limited(command string) bool {
	name, args := fetch.Program(strings.Fields(command))
	base := path.Base(name)
	return slices.Contains(limitedPrograms, base) || base == "rsync" && slices.Contains(args, "--server")
}

func readPasswd(root fs.FS) ([]account, error) {
	b, err := read(root, "etc/passwd")
	if err != nil {
		return nil, err
	}
	var out []account
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) < 7 || f[0] == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "+") || strings.HasPrefix(line, "-") {
			continue
		}
		uid, err1 := strconv.Atoi(f[2])
		gid, err2 := strconv.Atoi(f[3])
		if err1 != nil || err2 != nil {
			continue
		}
		out = append(out, account{name: f[0], uid: uid, gid: gid, home: f[5], shell: strings.TrimSpace(f[6])})
		if len(out) == maxAccounts {
			break
		}
	}
	return out, nil
}

type group struct {
	name    string
	gid     int
	members []string
}

func readGroups(root fs.FS) ([]group, error) {
	b, err := read(root, "etc/group")
	if err != nil {
		return nil, err
	}
	var out []group
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) < 4 {
			continue
		}
		gid, err := strconv.Atoi(f[2])
		if err != nil {
			continue
		}
		g := group{name: f[0], gid: gid}
		for _, m := range strings.Split(strings.TrimSpace(f[3]), ",") {
			if m != "" {
				g.members = append(g.members, m)
			}
		}
		out = append(out, g)
	}
	return out, nil
}

// people looks at the accounts, the admins and the keys.
func (m *Machine) people(s *State, looked map[string]string, now time.Time) {
	all, err := readPasswd(m.Root)
	groups, err2 := readGroups(m.Root)
	if err != nil || err2 != nil {
		for _, p := range []string{PartUsers, PartAdmins, PartKeys} {
			looked[p] = why(errors.Join(err, err2))
		}
		return
	}
	brought := func() bool { return m.packaged(now) }

	r := m.memory.look(PartUsers, now)
	for _, a := range all {
		if !a.enters() {
			continue
		}
		u := User{ID: m.memory.hash("user", a.name)}
		var pkg bool
		u.Since, pkg = r.see(u.ID, func() bool { return a.uid > 0 && a.uid < 1000 && brought() })
		if u.Since > 0 {
			u.Name, u.Pkg, u.By = who.Name(a.name), pkg, r.by(u.ID, "etc/passwd", m.Wrote)
		}
		s.Users = append(s.Users, u)
	}
	r.end()
	looked[PartUsers] = ok

	r = m.memory.look(PartAdmins, now)
	add := func(name, group string) {
		a := Admin{ID: m.memory.hash("admin", group+"\x00"+name), Group: group}
		see := r.see
		if group == "uid0" {
			see = r.stays
		}
		if a.Since, _ = see(a.ID, nil); a.Since > 0 {
			file := "etc/group"
			if group == "uid0" {
				file = "etc/passwd"
			}
			a.Name, a.By = who.Name(name), r.by(a.ID, file, m.Wrote)
		}
		s.Admins = append(s.Admins, a)
	}
	for _, a := range all {
		if a.uid == 0 && a.name != "root" {
			add(a.name, "uid0")
		}
	}
	for _, g := range groups {
		if !slices.Contains(adminGroups, g.name) {
			continue
		}
		in := slices.Clone(g.members)
		for _, a := range all {
			if a.gid == g.gid && a.uid != 0 {
				in = append(in, a.name)
			}
		}
		slices.Sort(in)
		for _, name := range slices.Compact(in) {
			add(name, g.name)
		}
	}
	r.end()
	looked[PartAdmins] = ok

	m.keys(s, looked, now, all)
	m.remember(all, groups)
}

// Homes are the home folders of the accounts somebody can log in with, from the machine's root.
// One on another machine's disk is left out: looking there could hang.
func Homes(root, proc fs.FS) []string {
	all, err := readPasswd(root)
	if err != nil {
		return nil
	}
	mounts := farMounts(proc)
	var out []string
	for _, a := range all {
		h := path.Clean("/" + a.home)
		if a.enters() && h != "/" && !slices.Contains(out, h) && !far(mounts, h) && len(out) < maxHomes {
			out = append(out, h)
		}
	}
	return out
}

const maxHomes = 500

// People are the home folders that are called as the account whose they are, wherever they lie: a
// name of a person, which stays on the machine. Not those of the system's own accounts.
func People(root fs.FS) []string {
	all, err := readPasswd(root)
	if err != nil {
		return nil
	}
	var out []string
	for _, a := range all {
		h := path.Clean("/" + a.home)
		if a.uid >= 1000 && a.uid != nobody && path.Base(h) == a.name && !slices.Contains(out, h) && len(out) < maxHomes {
			out = append(out, h)
		}
	}
	return out
}

const nobody = 65534

// homeKeys are where sshd looks for an account's keys when its settings don't say.
var homeKeys = []string{".ssh/authorized_keys", ".ssh/authorized_keys2"}

// keys reads the files that say which keys open an account.
func (m *Machine) keys(s *State, looked map[string]string, now time.Time, all []account) {
	patterns := homeKeys
	if m.KeyFiles != nil {
		if set := m.KeyFiles(); len(set) > 0 {
			patterns = set
		}
	}
	r := m.memory.look(PartKeys, now)
	done := map[string]bool{}
	files, denied, more := 0, 0, false
	bound, mounts := map[string]bool{}, farMounts(m.Proc)
	for _, a := range all {
		for _, p := range patterns {
			file, there := expand(p, a)
			if !there || done[file] {
				continue
			}
			done[file] = true
			if far(mounts, "/"+file) {
				more = true // a home on another machine's disk: reading it could hang
				continue
			}
			b, err := read(m.Root, file)
			switch {
			case errors.Is(err, fs.ErrPermission):
				denied++
				continue
			case err != nil:
				continue
			}
			files++
			for n, line := range strings.Split(string(b), "\n") {
				k, tied, isKey := authorizedKey(line)
				if !isKey {
					continue
				}
				if tied {
					bound[a.name+"\x00"+k.Print] = true
					continue // it lets nobody in: git, a copy of files
				}
				if len(s.Keys) == MaxKeys {
					more = true
					break
				}
				k.ID, k.Line, k.Root = m.memory.hash("key", a.name+"\x00"+k.Print), n+1, a.uid == 0
				if k.Since, _ = r.see(k.ID, nil); k.Since > 0 {
					k.Name, k.By = who.Name(a.name), r.by(k.ID, file, m.Wrote)
					if base := path.Base(file); slices.Contains(homeKeys, ".ssh/"+base) && file == strings.TrimPrefix(path.Join(a.home, ".ssh", base), "/") {
						k.File = base
					}
				}
				s.Keys = append(s.Keys, k)
			}
		}
	}
	m.tied = bound
	switch {
	case denied > 0 && files == 0:
		looked[PartKeys] = whyDenied
	case denied > 0 || more:
		looked[PartKeys] = whyPartly
	default:
		looked[PartKeys] = ok
	}
	if denied == 0 {
		r.end()
	}
}

// expand is the file AuthorizedKeysFile's pattern names for an account, from the root.
func expand(pattern string, a account) (string, bool) {
	if pattern == "none" || pattern == "" || a.home == "" {
		return "", false
	}
	p := strings.NewReplacer("%%", "%", "%h", a.home, "%u", a.name, "%U", strconv.Itoa(a.uid)).Replace(pattern)
	if !path.IsAbs(p) {
		p = path.Join(a.home, p)
	}
	p = strings.TrimPrefix(path.Clean(p), "/")
	return p, fs.ValidPath(p) && p != "."
}

// keyTypes are the kinds of keys sshd knows, by the name that is told.
var keyTypes = map[string]string{
	"ssh-ed25519": "ED25519", "ssh-rsa": "RSA", "ssh-dss": "DSA", "ecdsa-sha2-nistp256": "ECDSA", "ecdsa-sha2-nistp384": "ECDSA",
	"ecdsa-sha2-nistp521": "ECDSA", "sk-ssh-ed25519@openssh.com": "ED25519-SK", "sk-ecdsa-sha2-nistp256@openssh.com": "ECDSA-SK",
}

// authorizedKey reads a line of authorized_keys: options, the key's type, the key, a comment.
// tied says that the key can only run one command that gives no shell.
func authorizedKey(line string) (k AuthorizedKey, tied, isKey bool) {
	line = strings.TrimSpace(line)
	if line == "" || line[0] == '#' {
		return k, false, false
	}
	words := strings.Fields(line)
	options := ""
	if keyTypes[words[0]] == "" {
		quoted, end := false, len(line)
		for i := 0; i < len(line); i++ {
			if line[i] == '\\' && quoted {
				i++
			} else if line[i] == '"' {
				quoted = !quoted
			} else if !quoted && (line[i] == ' ' || line[i] == '\t') {
				end = i
				break
			}
		}
		options, words = line[:end], strings.Fields(line[end:])
	}
	if len(words) < 2 || keyTypes[words[0]] == "" {
		return k, false, false
	}
	blob, err := base64.StdEncoding.DecodeString(words[1])
	if err != nil {
		return k, false, false
	}
	sum := sha256.Sum256(blob)
	k.Type, k.Print = keyTypes[words[0]], "SHA256:"+base64.RawStdEncoding.EncodeToString(sum[:])
	if _, rest, forced := strings.Cut(options, `command="`); forced {
		command, _, _ := strings.Cut(strings.ReplaceAll(rest, `\"`, "'"), `"`)
		tied = limited(command)
	}
	return k, tied, true
}

// limits is what Limited answers from.
type limits struct {
	shell  map[string]string
	groups map[string][]string
	tied   map[string]bool
}

func (m *Machine) remember(all []account, groups []group) {
	l := &limits{shell: map[string]string{}, groups: map[string][]string{}, tied: m.tied}
	names := map[int]string{}
	for _, g := range groups {
		names[g.gid] = g.name
		for _, u := range g.members {
			l.groups[u] = append(l.groups[u], g.name)
		}
	}
	for _, a := range all {
		l.shell[a.name] = a.shell
		if g := names[a.gid]; g != "" {
			l.groups[a.name] = append(l.groups[a.name], g)
		}
	}
	m.limits.Store(l)
}

// Limited says whether a login gives no shell: the account has none or only git's, its key can
// only run one command, or sshd forces one on it (a server for files). Somebody who pushes code or
// fetches files isn't on the machine.
func (m *Machine) Limited(user, key string) bool {
	l := m.limits.Load()
	if l == nil {
		return false
	}
	if shell, known := l.shell[user]; known && !(account{shell: shell}).enters() {
		return true
	}
	if l.tied[user+"\x00"+key] {
		return true
	}
	if m.Forced == nil {
		return false
	}
	return m.Forced(user, l.groups[user])
}
