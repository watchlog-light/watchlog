// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// dnsServer is a DNS server on 127.0.0.1 for the resolver's tests: it answers A queries with
// ip after delay (AAAA with no record), says "no such name", or never answers.
type dnsServer struct {
	ip       netip.Addr
	delay    time.Duration
	nxdomain bool
	silent   bool

	mu    sync.Mutex
	asked []string
}

func (f *dnsServer) start(t *testing.T) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	go func() {
		buf := make([]byte, 1500)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			go f.answer(pc, from, append([]byte(nil), buf[:n]...))
		}
	}()
	return pc.LocalAddr().String()
}

func (f *dnsServer) answer(pc net.PacketConn, to net.Addr, query []byte) {
	var p dnsmessage.Parser
	h, err := p.Start(query)
	if err != nil {
		return
	}
	q, err := p.Question()
	if err != nil {
		return
	}
	f.mu.Lock()
	f.asked = append(f.asked, q.Name.String())
	f.mu.Unlock()
	if f.silent {
		return
	}
	time.Sleep(f.delay)
	rh := dnsmessage.Header{ID: h.ID, Response: true, RecursionDesired: h.RecursionDesired, RecursionAvailable: true}
	if f.nxdomain {
		rh.RCode = dnsmessage.RCodeNameError
	}
	b := dnsmessage.NewBuilder(nil, rh)
	if b.StartQuestions() != nil || b.Question(q) != nil || b.StartAnswers() != nil {
		return
	}
	if !f.nxdomain && q.Type == dnsmessage.TypeA {
		rr := dnsmessage.ResourceHeader{Name: q.Name, Class: dnsmessage.ClassINET, TTL: 60}
		if b.AResource(rr, dnsmessage.AResource{A: f.ip.As4()}) != nil {
			return
		}
	}
	msg, err := b.Finish()
	if err != nil {
		return
	}
	_, _ = pc.WriteTo(msg, to)
}

func (f *dnsServer) names() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.asked...)
}

func dnsServers(t *testing.T, fs ...*dnsServer) []string {
	out := make([]string, len(fs))
	for i, f := range fs {
		out[i] = f.start(t)
	}
	return out
}

func isNotFound(err error) bool {
	var de *net.DNSError
	return errors.As(err, &de) && de.IsNotFound
}

// The case that made Cloud's monitors "slower than usual" (ADR-304): one public resolver
// answering in seconds, or not at all, must not show in a check's time.
func TestResolverTakesTheFastestAnswer(t *testing.T) {
	fast := &dnsServer{ip: netip.MustParseAddr("192.0.2.1")}
	slow := &dnsServer{ip: netip.MustParseAddr("192.0.2.2"), delay: 2 * time.Second}
	silent := &dnsServer{silent: true}
	resolve := NewResolver(dnsServers(t, silent, slow, fast)...)

	for range 3 { // each lookup asks every server, whichever was asked last time
		t0 := time.Now()
		addrs, err := resolve(context.Background(), "site.example.test")
		took := time.Since(t0)
		if err != nil {
			t.Fatal(err)
		}
		if len(addrs) != 1 || addrs[0] != fast.ip {
			t.Fatalf("got %v, want the fast server's %v", addrs, fast.ip)
		}
		if took > time.Second {
			t.Fatalf("the lookup took %v: it waited for a slow or silent server", took)
		}
	}
	for _, f := range []*dnsServer{fast, slow, silent} {
		if len(f.names()) == 0 {
			t.Fatal("every server is asked on every lookup")
		}
	}
}

func TestResolverOneNotFoundDoesNotDecide(t *testing.T) {
	// A filtering resolver says "no such name" for a site the others resolve.
	nx := &dnsServer{nxdomain: true}
	good := &dnsServer{ip: netip.MustParseAddr("192.0.2.7"), delay: 150 * time.Millisecond}
	resolve := NewResolver(dnsServers(t, nx, good, &dnsServer{silent: true})...)
	addrs, err := resolve(context.Background(), "site.example.test")
	if err != nil {
		t.Fatalf("one server's no-such-name decided the lookup: %v", err)
	}
	if len(addrs) != 1 || addrs[0] != good.ip {
		t.Fatalf("got %v, want %v", addrs, good.ip)
	}
}

func TestResolverTwoNotFoundsDecide(t *testing.T) {
	resolve := NewResolver(dnsServers(t, &dnsServer{nxdomain: true}, &dnsServer{silent: true}, &dnsServer{nxdomain: true})...)
	t0 := time.Now()
	_, err := resolve(context.Background(), "gone.example.test")
	if !isNotFound(err) {
		t.Fatalf("got %v, want not found", err)
	}
	if took := time.Since(t0); took > time.Second {
		t.Fatalf("took %v: it waited for the silent server", took)
	}
}

func TestResolverOneServerDecidesAlone(t *testing.T) {
	resolve := NewResolver(dnsServers(t, &dnsServer{nxdomain: true})...)
	if _, err := resolve(context.Background(), "gone.example.test"); !isNotFound(err) {
		t.Fatalf("got %v, want not found", err)
	}
	ok := &dnsServer{ip: netip.MustParseAddr("192.0.2.9")}
	addrs, err := NewResolver(dnsServers(t, ok)...)(context.Background(), "site.example.test")
	if err != nil || len(addrs) != 1 || addrs[0] != ok.ip {
		t.Fatalf("got %v, %v", addrs, err)
	}
}

func TestResolverFailsWhenEveryServerFails(t *testing.T) {
	resolve := NewResolver(dnsServers(t, &dnsServer{silent: true}, &dnsServer{silent: true})...)
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	t0 := time.Now()
	if _, err := resolve(ctx, "site.example.test"); err == nil {
		t.Fatal("no server answered, yet the lookup succeeded")
	}
	if took := time.Since(t0); took > 2*time.Second {
		t.Fatalf("took %v past the check's deadline", took)
	}

	// A no-such-name answer is the error when the others gave none.
	resolve = NewResolver(dnsServers(t, &dnsServer{nxdomain: true}, &dnsServer{silent: true}, &dnsServer{silent: true})...)
	ctx, cancel = context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if _, err := resolve(ctx, "gone.example.test"); !isNotFound(err) {
		t.Fatalf("got %v, want not found", err)
	}
}

func TestResolverAsksFullyQualifiedNames(t *testing.T) {
	f := &dnsServer{ip: netip.MustParseAddr("192.0.2.3")}
	if _, err := NewResolver(dnsServers(t, f)...)(context.Background(), "site.example.test"); err != nil {
		t.Fatal(err)
	}
	for _, n := range f.names() {
		if n != "site.example.test." {
			t.Fatalf("asked %q: only the name itself, fully qualified", n)
		}
	}
}
