// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"fmt"
	"net/netip"
	"strings"

	"golang.org/x/net/idna"
)

// Address classes, the words of the backend's egress policy (backend/src/lib/egress.ts,
// ADR-181). They go into error lines, so they read as English after "a ... address".
const (
	ClassLoopback      = "loopback"
	ClassPrivate       = "private"
	ClassLinkLocal     = "link-local"
	ClassShared        = "shared (CGNAT)"
	ClassMulticast     = "multicast"
	ClassUnspecified   = "unspecified"
	ClassDocumentation = "documentation"
	ClassMetadata      = "metadata"
	ClassReserved      = "reserved"
)

type v4Range struct {
	prefix netip.Prefix
	class  string
}

// v4Refused is egress.ts's V4_BLOCKED, in its order: the more specific (metadata) before
// the range that holds it. testdata/address-classes.json is shared with the backend's tests,
// so the two tables can't drift.
var v4Refused = []v4Range{
	{netip.MustParsePrefix("169.254.169.254/32"), ClassMetadata}, // AWS, GCP, Azure, OpenStack, DigitalOcean …
	{netip.MustParsePrefix("100.100.100.200/32"), ClassMetadata}, // Alibaba Cloud
	{netip.MustParsePrefix("192.0.0.192/32"), ClassMetadata},     // Oracle Cloud
	{netip.MustParsePrefix("0.0.0.0/8"), ClassUnspecified},
	{netip.MustParsePrefix("10.0.0.0/8"), ClassPrivate},
	{netip.MustParsePrefix("100.64.0.0/10"), ClassShared},
	{netip.MustParsePrefix("127.0.0.0/8"), ClassLoopback},
	{netip.MustParsePrefix("169.254.0.0/16"), ClassLinkLocal},
	{netip.MustParsePrefix("172.16.0.0/12"), ClassPrivate},
	{netip.MustParsePrefix("192.0.0.0/24"), ClassReserved},
	{netip.MustParsePrefix("192.0.2.0/24"), ClassDocumentation},
	{netip.MustParsePrefix("192.88.99.0/24"), ClassReserved},
	{netip.MustParsePrefix("192.168.0.0/16"), ClassPrivate},
	{netip.MustParsePrefix("198.18.0.0/15"), ClassReserved}, // benchmarking
	{netip.MustParsePrefix("198.51.100.0/24"), ClassDocumentation},
	{netip.MustParsePrefix("203.0.113.0/24"), ClassDocumentation},
	{netip.MustParsePrefix("224.0.0.0/4"), ClassMulticast},
	{netip.MustParsePrefix("240.0.0.0/4"), ClassReserved}, // and 255.255.255.255
}

func classifyV4(a netip.Addr) string {
	for _, r := range v4Refused {
		if r.prefix.Contains(a) {
			return r.class
		}
	}
	return ""
}

// v4At is the IPv4 address carried in groups at and at+1 of an IPv6 address.
func v4At(b [16]byte, at int) netip.Addr {
	return netip.AddrFrom4([4]byte(b[2*at : 2*at+4]))
}

// classifyV6 is egress.ts's classifyV6, rule for rule.
func classifyV6(a netip.Addr) string {
	b := a.As16()
	var g [8]uint16
	for i := range g {
		g[i] = uint16(b[2*i])<<8 | uint16(b[2*i+1])
	}
	zeroTo := func(n int) bool {
		for _, x := range g[:n] {
			if x != 0 {
				return false
			}
		}
		return true
	}
	switch {
	case zeroTo(8):
		return ClassUnspecified
	case zeroTo(7) && g[7] == 1:
		return ClassLoopback
	// IPv4-mapped (::ffff:a.b.c.d) and IPv4-translated (::ffff:0:a.b.c.d): the IPv4 decides.
	case zeroTo(5) && g[5] == 0xffff:
		return classifyV4(v4At(b, 6))
	case zeroTo(4) && g[4] == 0xffff && g[5] == 0:
		return classifyV4(v4At(b, 6))
	// IPv4-compatible (::a.b.c.d, deprecated): never a public destination.
	case zeroTo(6):
		return ClassReserved
	// NAT64's well-known prefix 64:ff9b::/96 reaches the IPv4 it carries.
	case g[0] == 0x64 && g[1] == 0xff9b && g[2] == 0 && g[3] == 0 && g[4] == 0 && g[5] == 0:
		return classifyV4(v4At(b, 6))
	case g[0] == 0x64 && g[1] == 0xff9b && g[2] == 1: // local-use NAT64, 64:ff9b:1::/48
		return ClassReserved
	// 6to4 (2002::/16) reaches the IPv4 in its next 32 bits.
	case g[0] == 0x2002:
		return classifyV4(v4At(b, 1))
	case g[0] == 0xfd00 && g[1] == 0x0ec2 && g[2] == 0 && g[3] == 0 && g[4] == 0 && g[5] == 0 && g[6] == 0 && g[7] == 0x254:
		return ClassMetadata // AWS's IPv6 metadata endpoint fd00:ec2::254
	case g[0]&0xfe00 == 0xfc00: // unique local fc00::/7
		return ClassPrivate
	case g[0]&0xffc0 == 0xfe80:
		return ClassLinkLocal
	case g[0]&0xffc0 == 0xfec0: // site-local, deprecated
		return ClassPrivate
	case g[0]&0xff00 == 0xff00:
		return ClassMulticast
	case g[0] == 0x2001 && g[1] == 0x0db8:
		return ClassDocumentation
	case g[0] == 0x3fff && g[1]&0xf000 == 0: // 3fff::/20
		return ClassDocumentation
	case g[0] == 0x0100 && g[1] == 0 && g[2] == 0 && g[3] == 0: // discard 100::/64
		return ClassReserved
	// 2001::/23: IETF protocol assignments (Teredo, ORCHID, benchmarking).
	case g[0] == 0x2001 && g[1] < 0x0200:
		return ClassReserved
	// Only global unicast (2000::/3) is a destination at all.
	case g[0]&0xe000 != 0x2000:
		return ClassReserved
	}
	return ""
}

// Classify says why an address isn't a public destination ("" when it is), with exactly the
// classes of the backend's egress policy.
func Classify(addr netip.Addr) string {
	switch {
	case !addr.IsValid():
		return ClassReserved
	case addr.Is4():
		return classifyV4(addr)
	}
	return classifyV6(addr)
}

// ClassifyString is Classify for an address as text, as egress.ts's blockReason takes it:
// brackets and an IPv6 zone are accepted, and what isn't an address at all is reserved.
func ClassifyString(s string) string {
	s = strings.TrimSuffix(strings.TrimPrefix(s, "["), "]")
	a, err := netip.ParseAddr(s)
	if err != nil || (a.Is4() && a.Zone() != "") {
		return ClassReserved
	}
	return Classify(a)
}

// RefusedPorts are the ports a Cloud check never connects to, on TCP monitors and in URLs
// (ADR-290): reflection services, telnet, SMTP and the worm-scan ports, which read as an attack
// in abuse reports or put WatchLog's address on blocklists, and 0, which isn't a port. The
// backend keeps a copy, tested against this one.
var RefusedPorts = []int{0, 7, 9, 13, 17, 19, 23, 25, 111, 135, 137, 138, 139, 445, 2323}

// Refused names: what only ever means something inside a network.
var refusedSuffixes = []string{".localhost", ".local", ".internal", ".home.arpa"}

// Policy is the Cloud checker's rules for what may be checked (ADR-290). A nil *Policy is
// agent mode: the user's own network, by their choice, with no address, port or name rules.
type Policy struct {
	// Classify decides an address's class ("" is public); nil is the package's Classify. Tests
	// let loopback through here so httptest servers can answer, as egress.ts's constructor
	// hook does.
	Classify func(netip.Addr) string
	// Refused are further prefixes never checked: WatchLog's own addresses, from config.
	Refused []netip.Prefix
	// Ports are the refused ports; nil is RefusedPorts.
	Ports []int
}

func (p *Policy) classify(a netip.Addr) string {
	if p.Classify != nil {
		return p.Classify(a)
	}
	return Classify(a)
}

// checkAddr refuses an address that isn't public or is one of WatchLog's own. host is how the
// target named it, for the error line.
func (p *Policy) checkAddr(host string, a netip.Addr) error {
	if p == nil {
		return nil
	}
	what := ""
	if class := p.classify(a); class != "" {
		what = "a " + class + " address"
	} else if p.ownAddress(a) {
		what = "one of WatchLog's own addresses"
	}
	if what == "" {
		return nil
	}
	if host == a.String() || host == "" {
		return blocked(fmt.Sprintf("%s is %s", a, what))
	}
	return blocked(fmt.Sprintf("%s resolves to %s, %s", host, a, what))
}

// ownAddress says whether an address is in Refused, also written as an IPv6 form that carries
// the IPv4 (mapped, translated, NAT64, 6to4), as the classes are.
func (p *Policy) ownAddress(a netip.Addr) bool {
	bare := a.WithZone("")
	forms := []netip.Addr{bare, bare.Unmap()}
	if bare.Is6() {
		b := bare.As16()
		g := func(i int) uint16 { return uint16(b[2*i])<<8 | uint16(b[2*i+1]) }
		zero := func(from, to int) bool {
			for i := from; i < to; i++ {
				if g(i) != 0 {
					return false
				}
			}
			return true
		}
		switch {
		case zero(0, 4) && g(4) == 0xffff && g(5) == 0: // translated
			forms = append(forms, v4At(b, 6))
		case g(0) == 0x64 && g(1) == 0xff9b && zero(2, 6): // NAT64
			forms = append(forms, v4At(b, 6))
		case g(0) == 0x2002: // 6to4
			forms = append(forms, v4At(b, 1))
		}
	}
	for _, pre := range p.Refused {
		for _, f := range forms {
			if pre.Contains(f) {
				return true
			}
		}
	}
	return false
}

// checkPort refuses a port out of range in both modes, and a refused port in Cloud's.
func (p *Policy) checkPort(port int) error {
	if port < 0 || port > 65535 {
		return invalid(fmt.Sprintf("port %d is out of range", port))
	}
	if p == nil {
		if port == 0 {
			return invalid("port 0 is not a port")
		}
		return nil
	}
	ports := p.Ports
	if ports == nil {
		ports = RefusedPorts
	}
	for _, x := range ports {
		if x == port {
			return &checkError{kind: ErrBlocked, msg: fmt.Sprintf("port %d can't be checked from WatchLog Cloud", port), on: onPort}
		}
	}
	return nil
}

// checkName applies the name rules, Cloud only: a name that only means something inside a
// network is refused before it is ever looked up.
func (p *Policy) checkName(name string) error {
	if p == nil {
		return nil
	}
	bare := strings.TrimSuffix(name, ".")
	if bare == "localhost" {
		return blocked("localhost can't be checked from WatchLog Cloud")
	}
	if !strings.Contains(bare, ".") {
		return blocked(fmt.Sprintf("%s is not a public host name", name))
	}
	for _, s := range refusedSuffixes {
		if strings.HasSuffix(bare, s) {
			return blocked(fmt.Sprintf("%s names a host inside a network (%s)", name, s))
		}
	}
	// A top-level label of digits isn't a name; it is how an IPv4 address is written in the
	// shorthand some resolvers still accept (127.1).
	tld := bare[strings.LastIndexByte(bare, '.')+1:]
	if strings.Trim(tld, "0123456789") == "" {
		return blocked(fmt.Sprintf("%s is not a public host name", name))
	}
	return nil
}

// normalizeName turns a host name as typed into the one asked for: lower case, IDN as
// punycode, a trailing dot kept. Checked for the characters a host name has, so nothing else
// reaches a resolver or a request line.
func normalizeName(host string) (string, error) {
	dot := strings.HasSuffix(host, ".")
	name := strings.TrimSuffix(host, ".")
	if name == "" {
		return "", invalid("the host name is empty")
	}
	ascii := true
	for i := 0; i < len(name); i++ {
		if name[i] >= 0x80 {
			ascii = false
			break
		}
	}
	if !ascii {
		puny, err := idna.Lookup.ToASCII(name)
		if err != nil {
			return "", invalid(fmt.Sprintf("%s is not a valid host name", host))
		}
		name = puny
	}
	name = strings.ToLower(name)
	if len(name) > 253 {
		return "", invalid("the host name is longer than 253 characters")
	}
	for _, label := range strings.Split(name, ".") {
		if label == "" || len(label) > 63 {
			return "", invalid(fmt.Sprintf("%s is not a valid host name", host))
		}
		for i := 0; i < len(label); i++ {
			if !hostByte(label[i]) {
				return "", invalid(fmt.Sprintf("%s is not a valid host name", host))
			}
		}
	}
	if dot {
		name += "."
	}
	return name, nil
}

// hostByte says whether a byte may be in a (lower-case, ASCII) host name's label.
func hostByte(ch byte) bool {
	return ch >= 'a' && ch <= 'z' || ch >= '0' && ch <= '9' || ch == '-' || ch == '_'
}

// parseHost splits a target's host into an IP literal (brackets and a zone accepted) or a
// normalized name, and applies the policy's name and literal rules.
func (p *Policy) parseHost(host string) (name string, lit netip.Addr, err error) {
	bare := strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
	if a, perr := netip.ParseAddr(bare); perr == nil {
		if a.Is4() && a.Zone() != "" {
			return "", netip.Addr{}, invalid(fmt.Sprintf("%s is not a valid address", host))
		}
		return "", a, p.checkAddr("", a)
	}
	name, err = normalizeName(host)
	if err != nil {
		return "", netip.Addr{}, err
	}
	return name, netip.Addr{}, p.checkName(name)
}
