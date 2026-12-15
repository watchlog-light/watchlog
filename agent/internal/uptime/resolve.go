// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"sync/atomic"
	"time"
)

// Resolver looks a host name up to all its addresses.
type Resolver func(ctx context.Context, host string) ([]netip.Addr, error)

// SystemResolver asks the host's resolver, as the integrations collector does for every
// other target.
func SystemResolver(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// NewResolver asks only the given DNS servers ("1.1.1.1:53"), in turn, with Go's own
// resolver: the prober uses public resolvers, never the host's (ADR-290). Every name is asked
// as fully qualified, so no search domain of the host's resolv.conf is ever appended.
func NewResolver(servers ...string) Resolver {
	if len(servers) == 0 {
		return SystemResolver
	}
	var next atomic.Uint32
	r := &net.Resolver{
		PreferGo: true,
		// Go's resolver dials once per query and retries on failure; each dial takes the next
		// server, whatever the host's configuration names.
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			s := servers[int(next.Add(1)-1)%len(servers)]
			var d net.Dialer
			return d.DialContext(ctx, network, s)
		},
	}
	return func(ctx context.Context, host string) ([]netip.Addr, error) {
		if !strings.HasSuffix(host, ".") {
			host += "."
		}
		return r.LookupNetIP(ctx, "ip", host)
	}
}

// MaxAddrs is how many of a name's addresses a check tries.
const MaxAddrs = 2

// lookup resolves a destination once, checks every address it got under the policy (one
// refused answer refuses the check), and returns the addresses to connect to. Nothing looks
// the name up again: these are the only addresses the check connects to.
func (c *Checker) lookup(ctx context.Context, hp hostPort, rec *record) ([]netip.Addr, error) {
	if hp.name == "" {
		return []netip.Addr{hp.lit}, nil // checked when the target was parsed
	}
	resolve := c.Resolve
	if resolve == nil {
		resolve = SystemResolver
	}
	t0 := time.Now()
	addrs, err := resolve(ctx, hp.name)
	rec.add(&rec.dns, time.Since(t0))
	if err != nil {
		var de *net.DNSError
		if ctx.Err() != nil || (errors.As(err, &de) && de.IsTimeout) {
			return nil, context.DeadlineExceeded
		}
	}
	if err != nil || len(addrs) == 0 {
		return nil, fail(ErrDNS, fmt.Sprintf("%s does not resolve", hp.display()))
	}
	for i, a := range addrs {
		addrs[i] = a.Unmap() // the class of a mapped address is its IPv4's
		if err := c.Policy.checkAddr(hp.display(), addrs[i]); err != nil {
			return nil, err
		}
	}
	return pick(addrs), nil
}

// pick chooses the addresses to try: the first answer, then the first of the other family,
// so a checker without IPv6 (or IPv4) still reaches a host that has both.
func pick(addrs []netip.Addr) []netip.Addr {
	out := []netip.Addr{addrs[0]}
	for _, a := range addrs[1:] {
		if a.Is4() != addrs[0].Is4() {
			return append(out, a)
		}
	}
	if len(addrs) > 1 {
		out = append(out, addrs[1])
	}
	return out[:min(len(out), MaxAddrs)]
}

// dialPinned connects to one of the checked addresses, in order, splitting the time left
// between them. It is the only way a check opens a connection.
func (c *Checker) dialPinned(ctx context.Context, addrs []netip.Addr, port int, rec *record) (net.Conn, error) {
	dial := c.Dial
	if dial == nil {
		var d net.Dialer
		dial = d.DialContext
	}
	t0 := time.Now()
	var first error
	for i, a := range addrs {
		actx, cancel := ctx, context.CancelFunc(func() {})
		if left := len(addrs) - i; left > 1 {
			if dl, ok := ctx.Deadline(); ok {
				actx, cancel = context.WithDeadline(ctx, time.Now().Add(time.Until(dl)/time.Duration(left)))
			}
		}
		conn, err := dial(actx, "tcp", netip.AddrPortFrom(a, uint16(port)).String()) //nolint:gosec // port checked to be 1..65535
		cancel()
		if err == nil {
			rec.add(&rec.connect, time.Since(t0))
			return conn, nil
		}
		// A share of the time running out isn't the answer while another address can still
		// give a better one.
		if first == nil || (isTimeout(first) && ctx.Err() == nil) {
			first = err
		}
		if ctx.Err() != nil {
			break
		}
	}
	return nil, first
}
