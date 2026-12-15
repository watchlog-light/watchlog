// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"syscall"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"
)

// Ping (ADR-290): up to MaxEchoes echoes, EchoGap apart, within the monitor's timeout; one
// reply is up.
const (
	MaxEchoes = 3
	EchoGap   = time.Second
)

// IANA protocol numbers, for parsing replies.
const (
	protoICMP   = 1
	protoICMPv6 = 58
)

// packetConn is the ping socket: icmp.PacketConn, or a fake in tests.
type packetConn interface {
	ReadFrom(b []byte) (int, net.Addr, error)
	WriteTo(b []byte, dst net.Addr) (int, error)
	SetReadDeadline(t time.Time) error
	Close() error
}

// listenICMP opens an unprivileged ICMP socket ("udp4" or "udp6"): no raw socket and no
// capability, only what net.ipv4.ping_group_range allows.
func listenICMP(network, address string) (packetConn, error) {
	conn, err := icmp.ListenPacket(network, address)
	if err != nil {
		return nil, err
	}
	return conn, nil
}

// pingSocketErr words a socket that couldn't be opened: refused by the host (the sysctl
// doesn't include the process's group) is its own kind, so the page can offer TCP instead.
func pingSocketErr(err error) error {
	if errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES) {
		return fail(ErrPingNotAllowed, "this checker isn't allowed to ping (unprivileged ICMP sockets are off); use a TCP monitor")
	}
	_, line := classifyErr(err, 0)
	return fail(ErrOther, "can't open a ping socket: "+line)
}

func (c *Checker) checkPing(ctx context.Context, m Monitor, res *Result) error {
	rec := &record{}
	defer rec.fill(res)
	name, lit, err := c.Policy.parseHost(m.Target)
	if err != nil {
		return err
	}
	addrs, err := c.lookup(ctx, hostPort{name: name, lit: lit}, rec)
	if err != nil {
		return err
	}
	rtt, err := c.ping(ctx, addrs[0])
	if err != nil {
		return err
	}
	res.TotalMs = ms(rtt)
	return nil
}

// ping sends echoes to dst until one is answered or the time is up, and returns that echo's
// round trip.
func (c *Checker) ping(ctx context.Context, dst netip.Addr) (time.Duration, error) {
	network, laddr, proto := "udp4", "0.0.0.0", protoICMP
	var echo, reply icmp.Type = ipv4.ICMPTypeEcho, ipv4.ICMPTypeEchoReply
	if dst.Is6() {
		network, laddr, proto = "udp6", "::", protoICMPv6
		echo, reply = ipv6.ICMPTypeEchoRequest, ipv6.ICMPTypeEchoReply
	}
	listen := c.listen
	if listen == nil {
		listen = listenICMP
	}
	conn, err := listen(network, laddr)
	if err != nil {
		return 0, pingSocketErr(err)
	}
	defer func() { _ = conn.Close() }()

	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(DefaultTimeout)
	}
	// A random token in every echo: a reply is ours only when it carries it back (Linux
	// rewrites the echo's ID to the socket's own).
	token := make([]byte, 16)
	_, _ = rand.Read(token)
	id := int(binary.BigEndian.Uint16(token))
	to := &net.UDPAddr{IP: dst.AsSlice(), Zone: dst.Zone()}
	sent := map[int]time.Time{}
	buf := make([]byte, 1500)
	for seq := 0; seq < MaxEchoes && time.Now().Before(deadline); seq++ {
		msg := icmp.Message{Type: echo, Body: &icmp.Echo{ID: id, Seq: seq, Data: token}}
		b, err := msg.Marshal(nil) // the kernel fills ICMPv6's checksum
		if err != nil {
			return 0, err
		}
		at := time.Now()
		if _, err := conn.WriteTo(b, to); err != nil {
			if ctx.Err() != nil {
				break
			}
			return 0, err
		}
		sent[seq] = at
		wait := at.Add(EchoGap)
		if seq == MaxEchoes-1 || wait.After(deadline) {
			wait = deadline
		}
		for {
			_ = conn.SetReadDeadline(wait)
			n, peer, err := conn.ReadFrom(buf)
			if err != nil {
				if isTimeout(err) {
					break
				}
				return 0, err
			}
			got, ok := matchReply(buf[:n], proto, reply, token, peer, dst)
			if t, sentAt := sent[got]; ok && sentAt {
				return time.Since(t), nil
			}
		}
	}
	if len(sent) == 1 {
		return 0, fail(ErrNoReply, "no reply to 1 ping")
	}
	return 0, fail(ErrNoReply, fmt.Sprintf("no reply to %d pings", len(sent)))
}

// matchReply says which of our echoes a packet answers: an echo reply from dst carrying our
// token.
func matchReply(b []byte, proto int, reply icmp.Type, token []byte, peer net.Addr, dst netip.Addr) (int, bool) {
	if from, ok := peerAddr(peer); ok && from != dst.WithZone("") {
		return 0, false
	}
	m, err := icmp.ParseMessage(proto, b)
	if err != nil || m.Type != reply {
		return 0, false
	}
	e, ok := m.Body.(*icmp.Echo)
	if !ok || !bytes.Equal(e.Data, token) {
		return 0, false
	}
	return e.Seq, true
}

func peerAddr(a net.Addr) (netip.Addr, bool) {
	var ip net.IP
	switch p := a.(type) {
	case *net.UDPAddr:
		ip = p.IP
	case *net.IPAddr:
		ip = p.IP
	default:
		return netip.Addr{}, false
	}
	addr, ok := netip.AddrFromSlice(ip)
	return addr.Unmap(), ok
}
