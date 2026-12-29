// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"encoding/hex"
	"errors"
	"io/fs"
	"maps"
	"net/netip"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// Settings are a program's settings as a hash of what they say, without comments and spacing, and
// the values of those that say who gets in.
type Settings struct {
	ID string `json:"id"`
	// Values are of a fixed list of settings: the value where it is a word of sshd's own or a
	// number, else a hash of it. They are compared here and never sent.
	Values map[string]string `json:"-"`
	// Since is when they changed, Pkg whether a package did it, and Moved those of the list that
	// aren't as they were before.
	Since int64    `json:"since,omitempty"`
	Pkg   bool     `json:"pkg,omitempty"`
	Moved []string `json:"moved,omitempty"`
}

// Rules are sudo's.
type Rules struct {
	ID string `json:"id"`
	Counts
	// Since is when they changed, Pkg whether a package did it, and Was how many there were before.
	Since int64   `json:"since,omitempty"`
	Pkg   bool    `json:"pkg,omitempty"`
	Was   *Counts `json:"was,omitempty"`
}

// Counts are how many rules there are, and how many of them ask for no password.
type Counts struct {
	N    int `json:"n"`
	Free int `json:"free"`
}

// Preload is a library that loads itself into every program that starts (/etc/ld.so.preload).
type Preload struct {
	ID string `json:"id"`
	// File is the first library's path, without the name of a home directory.
	File string `json:"file"`
	// Known: every library of it is a package's, or of a monitoring agent that works this way.
	Known bool  `json:"known,omitempty"`
	Since int64 `json:"since,omitempty"`
}

// DNS is what the machine asks for names.
type DNS struct {
	ID string `json:"id"`
	// Servers are named where everybody knows them, else a network (a /24), never an address.
	Servers []string `json:"servers"`
	// Given: the network handed them out (DHCP).
	Given bool  `json:"given,omitempty"`
	Since int64 `json:"since,omitempty"`
}

// Module is one of the kernel's that isn't its own.
type Module struct {
	Name  string `json:"name"`
	Since int64  `json:"since,omitempty"`
}

// ssh looks at sshd's settings.
func (m *Machine) ssh(s *State, looked map[string]string, now time.Time) {
	if m.SSH == nil {
		return
	}
	text, values, err := m.SSH()
	looked[PartSSHD] = why(err)
	if err != nil {
		return
	}
	s.SSH = &Settings{ID: m.memory.hash("sshd", text), Values: map[string]string{}}
	for k, v := range values {
		if !plain.MatchString(v) {
			v = "#" + m.memory.hash("sshd "+k, v)
		}
		s.SSH.Values[k] = v
	}
	files := map[string][]byte{}
	drops, _ := fs.Glob(m.Root, "etc/ssh/sshd_config.d/*.conf")
	for _, p := range append(drops[:min(len(drops), maxSettings)], "etc/ssh/sshd_config") {
		if b, err := read(m.Root, p); err == nil {
			files[p] = b
		}
	}
	r := m.memory.look(PartSSHD, now)
	// Debian's sshd_config is written by the package's own script, with no checksum to compare it
	// with; Red Hat's ciphers come from a package of their own.
	s.SSH.Since, s.SSH.Pkg = r.see(s.SSH.ID, func() bool {
		return m.fresh["openssh"] || m.fresh["crypto-policies"] || m.brought(PartSSHD, files)
	})
	r.end()
	before := &m.memory.kept.SSH
	if s.SSH.Since == 0 || s.SSH.Pkg || *before == nil {
		if !maps.Equal(*before, s.SSH.Values) {
			*before, m.memory.changed = s.SSH.Values, true
		}
		m.keep(PartSSHD, files)
		return
	}
	for k, v := range s.SSH.Values {
		if (*before)[k] != v {
			s.SSH.Moved = append(s.SSH.Moved, k)
		}
	}
	for k := range *before {
		if _, still := s.SSH.Values[k]; !still {
			s.SSH.Moved = append(s.SSH.Moved, k)
		}
	}
	sort.Strings(s.SSH.Moved)
}

// maxSettings bounds how many files of settings are read.
const maxSettings = 200

// contents are files by the hashes of their path and of what they hold, after "=" where that is
// what their package brought.
func (m *Machine) contents(files map[string][]byte) map[string]string {
	db, err := m.Packages.Read()
	out := make(map[string]string, len(files))
	for p, b := range files {
		is := m.memory.hash("content", string(b))
		if err == nil {
			if h := hashOf(len(db.Settings[p])); h != nil {
				_, _ = h.Write(b)
				if hex.EncodeToString(h.Sum(nil)) == db.Settings[p] {
					is = "=" + is
				}
			}
		}
		out[m.memory.hash("path", p)] = is
	}
	return out
}

// keep remembers what these files hold, now that nothing of it is new.
func (m *Machine) keep(part string, files map[string][]byte) {
	is := m.contents(files)
	if maps.Equal(m.memory.kept.Files[part], is) {
		return
	}
	if m.memory.kept.Files == nil {
		m.memory.kept.Files = map[string]map[string]string{}
	}
	m.memory.kept.Files[part], m.memory.changed = is, true
}

// brought says whether packages made the settings what they are now: each file that isn't as it
// was is as its package brought it, and each that is gone was one of those. Somebody who installs
// a package first and changes the rules by hand right after it isn't excused by it.
func (m *Machine) brought(part string, files map[string][]byte) bool {
	was, is := m.memory.kept.Files[part], m.contents(files)
	changed := false
	for p, now := range is {
		if strings.TrimPrefix(was[p], "=") != strings.TrimPrefix(now, "=") {
			if now[0] != '=' {
				return false
			}
			changed = true
		}
	}
	for p, then := range was {
		if _, still := is[p]; !still {
			if then[0] != '=' {
				return false
			}
			changed = true
		}
	}
	return changed
}

// plain are the values that are sshd's own words, or a port.
var plain = regexp.MustCompile(`^(yes|no|prohibit-password|without-password|forced-commands-only|any|all|local|remote|clientspecified|none|[0-9]{1,5})$`)

// sudoers looks at who may do what as root.
func (m *Machine) sudoers(s *State, looked map[string]string, now time.Time) {
	b, err := read(m.Root, "etc/sudoers")
	if err != nil {
		looked[PartSudoers] = why(err)
		return
	}
	files := map[string][]byte{"etc/sudoers": b}
	texts := []string{string(b)}
	names, err := fs.ReadDir(m.Root, "etc/sudoers.d")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		looked[PartSudoers] = why(err)
		return
	}
	for _, n := range names {
		if n.IsDir() || strings.Contains(n.Name(), ".") || strings.HasSuffix(n.Name(), "~") {
			continue // sudo doesn't read them either
		}
		p := path.Join("etc/sudoers.d", n.Name())
		b, err := read(m.Root, p)
		if err != nil {
			looked[PartSudoers] = why(err)
			return
		}
		texts = append(texts, string(b))
		if len(files) < maxSettings {
			files[p] = b
		}
	}
	var all []string
	r := &Rules{}
	for _, t := range texts {
		for _, line := range strings.Split(strings.ReplaceAll(t, "\\\n", " "), "\n") {
			line = strings.Join(strings.Fields(line), " ")
			if line == "" || line[0] == '#' && !strings.HasPrefix(line, "#include") {
				continue
			}
			all = append(all, line)
			switch word, _, _ := strings.Cut(line, " "); {
			case strings.HasPrefix(word, "Defaults"), strings.HasSuffix(word, "_Alias"), strings.HasPrefix(word, "@include"), strings.HasPrefix(word, "#include"):
			default:
				r.N++
				if strings.Contains(line, "NOPASSWD") {
					r.Free++
				}
			}
		}
	}
	r.ID = m.memory.hash("sudoers", strings.Join(all, "\n"))
	s.Sudo, looked[PartSudoers] = r, ok
	round := m.memory.look(PartSudoers, now)
	r.Since, r.Pkg = round.see(r.ID, func() bool { return m.brought(PartSudoers, files) })
	round.end()
	before := &m.memory.kept.Sudo
	if r.Since == 0 || r.Pkg || *before == nil {
		if *before == nil || **before != r.Counts {
			*before, m.memory.changed = &Counts{N: r.N, Free: r.Free}, true
		}
		m.keep(PartSudoers, files)
		return
	}
	r.Was = *before
}

// agents that load themselves into every program, by their library's path.
var agents = regexp.MustCompile(`^/opt/(dynatrace|datadog-packages|datadog|appdynamics|newrelic|instana|splunk)/|/lib(oneagentproc|snoopy|appdynamics|_?dd|launcher\.preload)[a-z0-9_.-]*\.so`)

var home = regexp.MustCompile(`^(/home|/var/home|/export/home|/Users)/[^/]+`)

// preload looks at /etc/ld.so.preload.
func (m *Machine) preload(s *State, looked map[string]string, now time.Time) {
	r := m.memory.look(PartPreload, now)
	b, err := read(m.Root, "etc/ld.so.preload")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		looked[PartPreload] = why(err)
		return
	}
	var libs []string
	for _, line := range strings.Split(string(b), "\n") {
		line, _, _ = strings.Cut(line, "#")
		libs = append(libs, strings.FieldsFunc(line, func(r rune) bool { return r == ' ' || r == '\t' || r == ':' || r == '\r' })...)
	}
	looked[PartPreload] = ok
	if len(libs) > 0 {
		file := libs[0]
		for _, h := range People(m.Root) {
			if rest, in := strings.CutPrefix(file, h+"/"); in {
				file = path.Join(path.Dir(h), "*", rest)
			}
		}
		p := &Preload{ID: m.memory.hash("preload", strings.Join(libs, "\n")), File: short(home.ReplaceAllString(file, "$1/*")), Known: true}
		for _, lib := range libs {
			owned, _ := m.Packages.Owns(Resolve(m.Root, lib))
			p.Known = p.Known && (owned || agents.MatchString(lib))
		}
		see := r.stays
		if p.Known {
			see = r.see
		}
		p.Since, _ = see(p.ID, nil)
		s.Preload = p
	}
	r.end()
}

// short bounds a text that comes from the machine.
func short(s string) string {
	return who.Cut(who.Text(s), 200)
}

// modules looks at the kernel's modules that aren't its own: out of its tree, or not signed.
// Every NVIDIA, ZFS or DKMS driver is one.
func (m *Machine) modules(s *State, looked map[string]string, now time.Time) {
	b, err := fs.ReadFile(m.Proc, "modules")
	if err != nil {
		looked[PartModules] = why(err)
		return
	}
	r := m.memory.look(PartModules, now)
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		// name size refs users state address (OE)
		if len(f) >= 7 && strings.HasPrefix(f[6], "(") && strings.ContainsAny(f[6], "OEF") && len(s.Modules) < 200 {
			mod := Module{Name: short(f[0])}
			mod.Since, _ = r.see(m.memory.hash("module", mod.Name), nil)
			s.Modules = append(s.Modules, mod)
		}
	}
	r.end()
	sort.Slice(s.Modules, func(i, j int) bool { return s.Modules[i].Name < s.Modules[j].Name })
	looked[PartModules] = ok
}

// leases are where the machine's network programs write what DHCP gave them; NetworkManager writes
// only the outcome, so there the servers that stand in none of its settings are DHCP's.
var (
	leases    = []string{"run/systemd/netif/leases/*", "var/lib/dhcp/*.lease*", "var/lib/dhclient/*.lease*", "run/dhclient*.lease*"}
	nmState   = "run/NetworkManager/resolv.conf"
	nmSetting = []string{"etc/NetworkManager/system-connections/*", "etc/NetworkManager/conf.d/*", "etc/sysconfig/network-scripts/ifcfg-*"}
)

// resolvers are the ones everybody knows, by address.
var resolvers = map[string]string{
	"8.8.8.8": "Google DNS", "8.8.4.4": "Google DNS", "2001:4860:4860::8888": "Google DNS", "2001:4860:4860::8844": "Google DNS",
	"1.1.1.1": "Cloudflare", "1.0.0.1": "Cloudflare", "2606:4700:4700::1111": "Cloudflare", "2606:4700:4700::1001": "Cloudflare",
	"9.9.9.9": "Quad9", "149.112.112.112": "Quad9", "2620:fe::fe": "Quad9", "2620:fe::9": "Quad9",
	"208.67.222.222": "OpenDNS", "208.67.220.220": "OpenDNS", "185.12.64.1": "Hetzner", "185.12.64.2": "Hetzner",
	"2a01:4ff:ff00::add:1": "Hetzner", "2a01:4ff:ff00::add:2": "Hetzner", "169.254.169.253": "Amazon", "169.254.169.254": "the cloud's own",
	"168.63.129.16": "Azure",
}

// dns looks at whom the machine asks for names.
func (m *Machine) dns(s *State, looked map[string]string, now time.Time) {
	b, err := read(m.Root, "etc/resolv.conf")
	servers := nameservers(string(b))
	// systemd-resolved: the file names the machine itself, and the servers behind it stand
	// elsewhere. One that somebody put beside it is asked as well.
	if len(servers) == 0 || slices.ContainsFunc(servers, netip.Addr.IsLoopback) {
		if b, err2 := read(m.Root, "run/systemd/resolve/resolv.conf"); err2 == nil {
			servers, err = append(slices.DeleteFunc(servers, netip.Addr.IsLoopback), nameservers(string(b))...), nil
		}
	}
	if err != nil {
		looked[PartDNS] = why(err)
		return
	}
	looked[PartDNS] = ok
	if len(servers) == 0 {
		return
	}
	given, set := m.text(leases), m.text(nmSetting)
	outcome, _ := read(m.Root, nmState)
	nm := nameservers(string(outcome))
	d := &DNS{Given: true}
	var texts []string
	for _, a := range servers {
		texts = append(texts, a.String())
		if n := network(a); !slices.Contains(d.Servers, n) {
			d.Servers = append(d.Servers, n)
		}
		d.Given = d.Given && (address(given, a.String()) || slices.Contains(nm, a) && !address(set, a.String()))
	}
	sort.Strings(texts)
	d.ID = m.memory.hash("dns", strings.Join(slices.Compact(texts), " "))
	r := m.memory.look(PartDNS, now)
	d.Since, _ = r.see(d.ID, nil)
	r.end()
	s.DNS = d
}

// text is what the files of these patterns say, together.
func (m *Machine) text(globs []string) string {
	var out strings.Builder
	for _, g := range globs {
		files, _ := fs.Glob(m.Root, g)
		for _, f := range files[:min(len(files), 50)] {
			if b, err := read(m.Root, f); err == nil {
				out.Write(b)
				out.WriteByte('\n')
			}
		}
	}
	return out.String()
}

func nameservers(text string) []netip.Addr {
	var out []netip.Addr
	for _, line := range strings.Split(text, "\n") {
		f := strings.Fields(line)
		if len(f) < 2 || f[0] != "nameserver" {
			continue
		}
		if a, err := netip.ParseAddr(f[1]); err == nil && len(out) < 8 {
			out = append(out, a.Unmap().WithZone(""))
		}
	}
	return out
}

// address says whether a text holds an address as a word of its own.
func address(text, addr string) bool {
	for rest := text; ; {
		i := strings.Index(rest, addr)
		if i < 0 {
			return false
		}
		before, after := i == 0 || !within(rest[i-1]), i+len(addr) == len(rest) || !within(rest[i+len(addr)])
		if before && after {
			return true
		}
		rest = rest[i+len(addr):]
	}
}

func within(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F' || c == ':' || c == '.'
}

// network is how a name server is told: its name, this machine, or its network.
func network(a netip.Addr) string {
	if n := resolvers[a.String()]; n != "" {
		return n
	}
	if a.IsLoopback() {
		return "this server"
	}
	bits := 24
	if a.Is6() {
		bits = 48
	}
	p, err := a.Prefix(bits)
	if err != nil {
		return ""
	}
	return p.String()
}
