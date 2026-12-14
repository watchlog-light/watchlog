// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"os"
	"sync"
	"syscall"
	"testing"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"
)

// fakeICMP is a ping socket that answers the echoes it is sent (after skip of them), as the
// kernel would hand replies to an unprivileged socket.
type fakeICMP struct {
	mu       sync.Mutex
	network  string
	skip     int // echoes left unanswered first
	from     net.Addr
	sent     []*icmp.Echo
	replies  chan []byte
	deadline time.Time
}

func newFakeICMP(skip int) *fakeICMP { return &fakeICMP{skip: skip, replies: make(chan []byte, 8)} }

func (f *fakeICMP) listen(network, _ string) (packetConn, error) {
	f.network = network
	return f, nil
}

func (f *fakeICMP) WriteTo(b []byte, dst net.Addr) (int, error) {
	proto, reply := protoICMP, icmp.Type(ipv4.ICMPTypeEchoReply)
	if f.network == "udp6" {
		proto, reply = protoICMPv6, ipv6.ICMPTypeEchoReply
	}
	m, err := icmp.ParseMessage(proto, b)
	if err != nil {
		return 0, err
	}
	echo := m.Body.(*icmp.Echo)
	f.mu.Lock()
	f.sent = append(f.sent, echo)
	answer := len(f.sent) > f.skip
	if f.from == nil {
		f.from = dst
	}
	f.mu.Unlock()
	if answer {
		out, _ := (&icmp.Message{Type: reply, Body: &icmp.Echo{ID: echo.ID, Seq: echo.Seq, Data: echo.Data}}).Marshal(nil)
		f.replies <- out
	}
	return len(b), nil
}

func (f *fakeICMP) ReadFrom(b []byte) (int, net.Addr, error) {
	f.mu.Lock()
	wait := time.Until(f.deadline)
	from := f.from
	f.mu.Unlock()
	select {
	case r := <-f.replies:
		return copy(b, r), from, nil
	case <-time.After(wait):
		return 0, nil, os.ErrDeadlineExceeded
	}
}

func (f *fakeICMP) SetReadDeadline(t time.Time) error {
	f.mu.Lock()
	f.deadline = t
	f.mu.Unlock()
	return nil
}

func (f *fakeICMP) Close() error { return nil }

func (f *fakeICMP) echoes() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent)
}

func TestPingAnswered(t *testing.T) {
	for _, target := range []string{"192.0.2.10", "2001:db8::10", "[2001:db8::10]"} {
		f := newFakeICMP(0)
		c := &Checker{listen: f.listen}
		res := c.Check(context.Background(), Monitor{Kind: KindPing, Target: target, TimeoutS: 5})
		if !res.OK || res.TotalMs <= 0 || f.echoes() != 1 {
			t.Errorf("%s: %+v, echoes %d", target, res, f.echoes())
		}
	}
}

func TestPingSecondEchoAnswered(t *testing.T) {
	f := newFakeICMP(1)
	dns := &fakeDNS{answers: map[string][]netip.Addr{"host.test": {netip.MustParseAddr("192.0.2.10")}}}
	c := &Checker{listen: f.listen, Resolve: dns.resolve}
	start := time.Now()
	res := c.Check(context.Background(), Monitor{Kind: KindPing, Target: "host.test", TimeoutS: 5})
	if !res.OK || f.echoes() != 2 {
		t.Fatalf("%+v, echoes %d", res, f.echoes())
	}
	// The second echo goes a second after the first, and its own round trip is the time.
	if d := time.Since(start); d < EchoGap || res.TotalMs > 500 {
		t.Errorf("took %s, rtt %.1f ms", d, res.TotalMs)
	}
}

func TestPingNoReplyWithinTheTimeout(t *testing.T) {
	f := newFakeICMP(MaxEchoes)
	c := &Checker{listen: f.listen}
	start := time.Now()
	res := c.Check(context.Background(), Monitor{Kind: KindPing, Target: "192.0.2.10", TimeoutS: 1})
	if res.ErrorKind != ErrNoReply || res.Error != "no reply to 1 ping" || res.TotalMs != 0 {
		t.Fatalf("%+v", res)
	}
	if d := time.Since(start); d > 1500*time.Millisecond {
		t.Errorf("took %s", d)
	}
}

func TestPingIgnoresOtherReplies(t *testing.T) {
	stranger, _ := (&icmp.Message{Type: ipv4.ICMPTypeEchoReply, Body: &icmp.Echo{ID: 1, Seq: 0, Data: []byte("not ours")}}).Marshal(nil)
	if _, ok := matchReply(stranger, protoICMP, ipv4.ICMPTypeEchoReply, []byte("token"), nil, netip.MustParseAddr("192.0.2.1")); ok {
		t.Error("a reply without our token")
	}
	ours, _ := (&icmp.Message{Type: ipv4.ICMPTypeEchoReply, Body: &icmp.Echo{ID: 1, Seq: 2, Data: []byte("token")}}).Marshal(nil)
	from := &net.UDPAddr{IP: net.ParseIP("192.0.2.99")}
	if _, ok := matchReply(ours, protoICMP, ipv4.ICMPTypeEchoReply, []byte("token"), from, netip.MustParseAddr("192.0.2.1")); ok {
		t.Error("a reply from another host")
	}
	from = &net.UDPAddr{IP: net.ParseIP("192.0.2.1")}
	if seq, ok := matchReply(ours, protoICMP, ipv4.ICMPTypeEchoReply, []byte("token"), from, netip.MustParseAddr("192.0.2.1")); !ok || seq != 2 {
		t.Error("our reply")
	}
	request, _ := (&icmp.Message{Type: ipv4.ICMPTypeEcho, Body: &icmp.Echo{ID: 1, Seq: 2, Data: []byte("token")}}).Marshal(nil)
	if _, ok := matchReply(request, protoICMP, ipv4.ICMPTypeEchoReply, []byte("token"), nil, netip.MustParseAddr("192.0.2.1")); ok {
		t.Error("our own request")
	}
}

func TestPingNotAllowed(t *testing.T) {
	for _, errno := range []syscall.Errno{syscall.EPERM, syscall.EACCES} {
		refused := func(network, address string) (packetConn, error) {
			return nil, &net.OpError{Op: "listen", Net: network, Err: os.NewSyscallError("socket", errno)}
		}
		res := (&Checker{listen: refused}).Check(context.Background(), Monitor{Kind: KindPing, Target: "192.0.2.10"})
		if res.ErrorKind != ErrPingNotAllowed {
			t.Errorf("%v: %+v", errno, res)
		}
	}
	other := func(network, address string) (packetConn, error) {
		return nil, fmt.Errorf("socket: %w", syscall.EAFNOSUPPORT)
	}
	if res := (&Checker{listen: other}).Check(context.Background(), Monitor{Kind: KindPing, Target: "192.0.2.10"}); res.ErrorKind != ErrOther {
		t.Errorf("other: %+v", res)
	}
}

func TestPingPolicy(t *testing.T) {
	f := newFakeICMP(0)
	c := &Checker{Policy: &Policy{}, listen: f.listen}
	for _, target := range []string{"10.0.0.1", "169.254.169.254", "::1", "router.local"} {
		if res := c.Check(context.Background(), Monitor{Kind: KindPing, Target: target}); res.ErrorKind != ErrBlocked {
			t.Errorf("%s: %+v", target, res)
		}
	}
	if f.echoes() != 0 {
		t.Errorf("%d echoes sent", f.echoes())
	}
	if res := c.Check(context.Background(), Monitor{Kind: KindPing, Target: "1.1.1.1"}); !res.OK {
		t.Errorf("public: %+v", res)
	}
}

// A real echo to loopback where the machine allows unprivileged ICMP; skipped where it
// doesn't, so the suite never depends on it.
func TestPingLoopback(t *testing.T) {
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindPing, Target: "127.0.0.1", TimeoutS: 2})
	if res.ErrorKind == ErrPingNotAllowed {
		t.Skip("unprivileged ICMP isn't allowed here")
	}
	if !res.OK {
		t.Fatalf("%+v", res)
	}
}
