// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"encoding/xml"
	"io/fs"
	"net/netip"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/security/known"
)

// Gate says whether the machine's own firewall keeps a TCP port closed to strangers. The rules in
// the kernel can't be read without a right the agent doesn't ask for (CAP_NET_ADMIN), but ufw and
// firewalld keep theirs in files. Whatever isn't understood counts as open: "closed" is said only
// when the files say so.
type Gate func(port uint16) bool

func allOpen(uint16) bool { return false }

// ReadGate reads the rules of the firewall that is on.
func ReadGate(root fs.FS, f *Firewall) Gate {
	if f == nil || !f.On {
		return allOpen
	}
	switch f.Tool {
	case "ufw":
		return ufwGate(root)
	case "firewalld":
		return firewalldGate(root)
	}
	return allOpen
}

// span is a range of ports.
type span struct{ from, to uint16 }

func (s span) has(p uint16) bool { return s.from <= p && p <= s.to }

// spans reads "80", "80,443" and "6000:6007" (6000-6007 with firewalld).
func spans(s, dash string) ([]span, bool) {
	var out []span
	for _, part := range strings.Split(s, ",") {
		a, b, isRange := strings.Cut(part, dash)
		if !isRange {
			b = a
		}
		from, err1 := strconv.ParseUint(a, 10, 16)
		to, err2 := strconv.ParseUint(b, 10, 16)
		if err1 != nil || err2 != nil {
			return nil, false
		}
		out = append(out, span{uint16(from), uint16(to)})
	}
	return out, true
}

// strangers says whether a source lets people in that the owner doesn't know: everybody, or a
// network so large that it is as good as that. One office's address isn't.
func strangers(source string) bool {
	switch source {
	case "", "any", "0.0.0.0/0", "::/0":
		return true
	}
	p, err := netip.ParsePrefix(source)
	if err != nil {
		a, err := netip.ParseAddr(source)
		return err != nil || a.IsUnspecified()
	}
	if p.Addr().Is4() {
		return p.Bits() < 16 && (known.IsPublic(p.Addr()) || p.Addr().As4()[0] == 0)
	}
	return p.Bits() < 32 && known.IsPublic(p.Addr())
}

// rule is one of ufw's, in the order they count.
type rule struct {
	all   bool // every port
	ports []span
	allow bool
}

// ufwGate reads ufw's own files: what comes in is refused unless a rule allows it.
func ufwGate(root fs.FS) Gate {
	defaults, err := fs.ReadFile(root, "etc/default/ufw")
	if err != nil {
		return allOpen
	}
	switch setting(string(defaults), "DEFAULT_INPUT_POLICY") {
	case "DROP", "REJECT":
	default:
		return allOpen
	}
	var lists [][]rule
	for _, f := range []string{"etc/ufw/user.rules", "etc/ufw/user6.rules"} {
		b, err := fs.ReadFile(root, f)
		if err != nil {
			return allOpen
		}
		rules, ok := ufwRules(string(b))
		if !ok {
			return allOpen
		}
		lists = append(lists, rules)
	}
	for _, f := range []string{"etc/ufw/before.rules", "etc/ufw/before6.rules", "etc/ufw/after.rules", "etc/ufw/after6.rules"} {
		b, err := fs.ReadFile(root, f)
		if err != nil || !ufwUntouched(string(b)) {
			return allOpen
		}
	}
	return func(port uint16) bool {
		for _, rules := range lists {
			for _, r := range rules {
				if r.all || slices.ContainsFunc(r.ports, func(s span) bool { return s.has(port) }) {
					if r.allow {
						return false
					}
					break // the first rule that fits counts
				}
			}
		}
		return true
	}
}

// ufwRules reads the lines ufw writes for itself above each of its rules:
// "### tuple ### allow tcp 5432 0.0.0.0/0 any 10.0.0.0/8 in".
func ufwRules(s string) ([]rule, bool) {
	var out []rule
	for _, line := range strings.Split(s, "\n") {
		t, ok := strings.CutPrefix(line, "### tuple ### ")
		if !ok {
			continue
		}
		f := strings.Fields(t)
		if len(f) < 7 {
			return nil, false
		}
		incoming := slices.ContainsFunc(f[6:], func(d string) bool { return d == "in" || strings.HasPrefix(d, "in_") })
		if strings.HasPrefix(f[0], "route:") || !incoming || f[1] != "tcp" && f[1] != "any" || !strangers(f[5]) {
			continue
		}
		action, _, _ := strings.Cut(f[0], "_") // "allow_log"
		r := rule{allow: action == "allow" || action == "limit"}
		if !r.allow && action != "deny" && action != "reject" {
			return nil, false
		}
		// Closed on one address of the machine: the others stay as they are.
		if !r.allow && f[3] != "0.0.0.0/0" && f[3] != "::/0" {
			continue
		}
		if f[2] == "any" {
			r.all = true
		} else if r.ports, ok = spans(f[2], ":"); !ok {
			return nil, false
		}
		out = append(out, r)
	}
	return out, true
}

// ufwUntouched says whether the rules around ufw's own let in no TCP port: they come with ufw and
// are the place where people write iptables rules by hand.
func ufwUntouched(s string) bool {
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "-A") && !strings.HasPrefix(line, "-I") || !strings.Contains(line, "-j ACCEPT") || !strings.Contains(line, "input") {
			continue
		}
		if strings.Contains(line, "-i lo") || strings.Contains(line, "ESTABLISHED") || strings.Contains(line, "-p udp") ||
			strings.Contains(line, "-p icmp") || strings.Contains(line, "-p ipv6-icmp") {
			continue
		}
		return false
	}
	return true
}

// setting is the value of KEY=value, without quotes; "" when it isn't there.
func setting(s, key string) string {
	for _, line := range strings.Split(s, "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok && strings.TrimSpace(k) == key {
			return strings.Trim(strings.TrimSpace(v), `"'`)
		}
	}
	return ""
}

// zone is one of firewalld's; service is one of the programs it knows by name.
type (
	zone struct {
		Target     string `xml:"target,attr"`
		Interfaces []struct {
			Name string `xml:"name,attr"`
		} `xml:"interface"`
		Sources  []zoneSource `xml:"source"`
		Services []zoneName   `xml:"service"`
		Ports    []zonePort   `xml:"port"`
		Forwards []zonePort   `xml:"forward-port"`
		Protocol []struct {
			Value string `xml:"value,attr"`
		} `xml:"protocol"`
		Rules []struct {
			Source   *zoneSource `xml:"source"`
			Services []zoneName  `xml:"service"`
			Ports    []zonePort  `xml:"port"`
			Forwards []zonePort  `xml:"forward-port"`
			Accept   *struct{}   `xml:"accept"`
		} `xml:"rule"`
	}
	zoneName struct {
		Name string `xml:"name,attr"`
	}
	zonePort struct {
		Port     string `xml:"port,attr"`
		Protocol string `xml:"protocol,attr"`
	}
	zoneSource struct {
		Address string `xml:"address,attr"`
		Invert  string `xml:"invert,attr"`
	}
	zoneService struct {
		Ports    []zonePort `xml:"port"`
		Includes []struct {
			Service string `xml:"service,attr"`
		} `xml:"include"`
	}
)

// firewalldGate reads firewalld's zones: what comes in is refused unless the zone of its
// interface allows it. Which zone an interface is in isn't always in these files, so a port is
// closed only when none of the zones it could be in opens it.
func firewalldGate(root fs.FS) Gate {
	conf, err := fs.ReadFile(root, "etc/firewalld/firewalld.conf")
	if err != nil {
		return allOpen
	}
	// Rules written past the zones: not read, so nothing is called closed.
	if _, err := fs.Stat(root, "etc/firewalld/direct.xml"); err == nil {
		return allOpen
	}
	if own, _ := fs.Glob(root, "etc/firewalld/policies/*.xml"); len(own) > 0 {
		return allOpen
	}
	name := setting(string(conf), "DefaultZone")
	if name == "" {
		name = "public"
	}
	zones := map[string]*zone{}
	if zones[name] = readZone(root, name); zones[name] == nil {
		return allOpen
	}
	files, err := fs.Glob(root, "etc/firewalld/zones/*.xml")
	if err != nil {
		return allOpen
	}
	for _, f := range files {
		n := strings.TrimSuffix(path.Base(f), ".xml")
		if z := readZone(root, n); z == nil {
			return allOpen
		} else if n == name || z.outside() {
			zones[n] = z
		}
	}
	var opened []span
	for _, z := range zones {
		spans, all := z.opens(root)
		if all {
			return allOpen
		}
		opened = append(opened, spans...)
	}
	return func(port uint16) bool {
		return !slices.ContainsFunc(opened, func(s span) bool { return s.has(port) })
	}
}

// readZone reads a zone, the machine's own before the one firewalld came with.
func readZone(root fs.FS, name string) *zone {
	z := &zone{}
	return readXML(root, "zones/"+name+".xml", z)
}

func readXML[T any](root fs.FS, file string, into *T) *T {
	for _, dir := range []string{"etc/firewalld/", "usr/lib/firewalld/"} {
		b, err := fs.ReadFile(root, path.Clean(dir+file))
		if err != nil {
			continue
		}
		//nolint:gosec // G709: a file only root writes, into plain fields; a broken one is no answer.
		if xml.Unmarshal(b, into) != nil {
			return nil
		}
		return into
	}
	return nil
}

// outside says whether strangers can come through a zone: not when it is only for the machine's
// own bridges, or for some private networks.
func (z *zone) outside() bool {
	if len(z.Interfaces) > 0 {
		return slices.ContainsFunc(z.Interfaces, func(i struct {
			Name string `xml:"name,attr"`
		}) bool {
			return !slices.ContainsFunc([]string{"docker", "br-", "virbr", "podman", "cni", "veth", "lo"}, func(p string) bool { return strings.HasPrefix(i.Name, p) })
		})
	}
	if len(z.Sources) > 0 {
		return slices.ContainsFunc(z.Sources, func(s zoneSource) bool { return s.Invert != "" || strangers(s.Address) })
	}
	return true
}

// opens are the TCP ports a zone lets strangers use; all when that is every one, or can't be told.
func (z *zone) opens(root fs.FS) (out []span, all bool) {
	if z.Target == "ACCEPT" || slices.ContainsFunc(z.Protocol, func(p struct {
		Value string `xml:"value,attr"`
	}) bool {
		return p.Value == "tcp" || p.Value == "6"
	}) {
		return nil, true
	}
	add := func(ports []zonePort) {
		for _, p := range ports {
			if p.Protocol != "tcp" {
				continue
			}
			s, ok := spans(p.Port, "-")
			all = all || !ok
			out = append(out, s...)
		}
	}
	services := func(names []zoneName) {
		for _, n := range names {
			ports, ok := servicePorts(root, n.Name, 0)
			all = all || !ok
			add(ports)
		}
	}
	add(z.Ports)
	add(z.Forwards)
	services(z.Services)
	for _, r := range z.Rules {
		if r.Source != nil && r.Source.Invert == "" && (r.Source.Address == "" || !strangers(r.Source.Address)) {
			continue
		}
		add(r.Forwards)
		if r.Accept != nil {
			add(r.Ports)
			services(r.Services)
			// Accepts whatever comes, from anybody.
			all = all || len(r.Ports) == 0 && len(r.Services) == 0 && len(r.Forwards) == 0
		}
	}
	return out, all
}

// servicePorts are a service's ports, with those of the services it includes.
func servicePorts(root fs.FS, name string, depth int) ([]zonePort, bool) {
	s := &zoneService{}
	if depth > 4 || strings.Contains(name, "/") || readXML(root, "services/"+name+".xml", s) == nil {
		return nil, false
	}
	out := s.Ports
	for _, i := range s.Includes {
		more, ok := servicePorts(root, i.Service, depth+1)
		if !ok {
			return nil, false
		}
		out = append(out, more...)
	}
	return out, true
}
