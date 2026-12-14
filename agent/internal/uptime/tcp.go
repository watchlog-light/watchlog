// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
)

// checkTCP connects to a checked address and closes at once: nothing is sent, so a server
// sees a connection, not a request.
func (c *Checker) checkTCP(ctx context.Context, m Monitor, res *Result) error {
	rec := &record{}
	ok := false
	defer func() {
		rec.fill(res)
		if ok {
			res.TotalMs = res.ConnectMs
		}
	}()
	hp, err := c.Policy.parseHostPort(m.Target)
	if err != nil {
		return err
	}
	addrs, err := c.lookup(ctx, hp, rec)
	if err != nil {
		return err
	}
	conn, err := c.dialPinned(ctx, addrs, hp.port, rec)
	if err != nil {
		return err
	}
	_ = conn.Close()
	ok = true
	return nil
}
