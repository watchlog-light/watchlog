// SPDX-License-Identifier: AGPL-3.0-only

package known

import (
	"net/netip"
	"sync/atomic"
)

// sharedNetwork is a provider's own network behind its NAT (RFC 6598): not the internet.
var sharedNetwork = netip.MustParsePrefix("100.64.0.0/10")

// IsPublic says whether an address is one of the internet's: not this machine's, a private
// network's, a link's, a provider's shared one or a group's.
func IsPublic(a netip.Addr) bool {
	a = a.Unmap()
	if a.Is4() && a.As4()[0] == 0 {
		return false
	}
	return a.IsValid() && a.IsGlobalUnicast() && !a.IsPrivate() && !a.IsLoopback() &&
		!a.IsLinkLocalUnicast() && !sharedNetwork.Contains(a)
}

// Own are the machine's own addresses, its bridges' and load balancers' too. A connection from or to
// one of them is the machine's talk with itself: a program that calls it by its public address
// sends from that same address. nil has none.
type Own struct {
	addrs atomic.Pointer[map[netip.Addr]bool]
}

// Set replaces them.
func (o *Own) Set(addrs []netip.Addr) {
	set := make(map[netip.Addr]bool, len(addrs))
	for _, a := range addrs {
		set[a.Unmap()] = true
	}
	o.addrs.Store(&set)
}

// Outside says whether an address is somebody else's on the internet.
func (o *Own) Outside(a netip.Addr) bool {
	if !IsPublic(a) {
		return false
	}
	if o == nil {
		return true
	}
	set := o.addrs.Load()
	return set == nil || !(*set)[a.Unmap()]
}
