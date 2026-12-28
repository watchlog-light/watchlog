// SPDX-License-Identifier: AGPL-3.0-only

package known

import "net/netip"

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
