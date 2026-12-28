// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"net/netip"
	"slices"

	"github.com/watchlog-light/watchlog/agent/internal/security/known"
)

// What a port is bound to (Port.Bound).
const (
	BoundAll     = "all"
	BoundPublic  = "public"
	BoundPrivate = "private"
	BoundLocal   = "local"
)

// boundTo grades the addresses a port listens on by the widest of them.
func boundTo(addrs []string) string {
	widest := BoundLocal
	for _, s := range addrs {
		a, err := netip.ParseAddr(s)
		if err != nil {
			continue
		}
		switch a = a.Unmap(); {
		case a.IsUnspecified():
			return BoundAll
		case known.IsPublic(a):
			widest = BoundPublic
		case !a.IsLoopback() && widest == BoundLocal:
			widest = BoundPrivate
		}
	}
	return widest
}

// publicCard says which kind of public address the machine's cards have: "card" for an IPv4 one,
// "card6" for an IPv6 one only, which a port bound to IPv4 alone isn't open on, "" for none.
func publicCard(own []netip.Addr) string {
	if slices.ContainsFunc(own, func(a netip.Addr) bool { return a.Is4() && known.IsPublic(a) }) {
		return "card"
	}
	if slices.ContainsFunc(own, known.IsPublic) {
		return "card6"
	}
	return ""
}
