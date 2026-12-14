// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var loopback = netip.MustParseAddr("127.0.0.1")

// cloudPolicy is the Cloud policy with 127.0.0.1 let through, so test servers can answer; every
// other address keeps its class.
func cloudPolicy() *Policy {
	return &Policy{Classify: func(a netip.Addr) string {
		if a == loopback {
			return ""
		}
		return Classify(a)
	}}
}

// fakeDNS answers names from a table and counts every question.
type fakeDNS struct {
	mu      sync.Mutex
	answers map[string][]netip.Addr
	asked   []string
	// next, when set, answers instead (a resolver whose answer changes between calls).
	next func(host string, call int) []netip.Addr
}

func (f *fakeDNS) resolve(_ context.Context, host string) ([]netip.Addr, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, host)
	if f.next != nil {
		return f.next(host, len(f.asked)), nil
	}
	a, ok := f.answers[host]
	if !ok {
		return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
	}
	return append([]netip.Addr(nil), a...), nil
}

func (f *fakeDNS) calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.asked...)
}

// dialLog records every address a check connects to. rewrite stands in for a network the
// test machine doesn't have: 10.0.0.1 is "the internal server", reached on loopback, so a
// check that wrongly dialled it would really reach that server.
type dialLog struct {
	mu      sync.Mutex
	dials   []string
	rewrite map[string]string
}

func (d *dialLog) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	d.mu.Lock()
	d.dials = append(d.dials, addr)
	d.mu.Unlock()
	host, port, _ := net.SplitHostPort(addr)
	if to, ok := d.rewrite[host]; ok {
		addr = net.JoinHostPort(to, port)
	}
	var nd net.Dialer
	return nd.DialContext(ctx, network, addr)
}

func (d *dialLog) all() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.dials...)
}

// counted is a test server that counts the requests it got.
type counted struct {
	*httptest.Server
	hits atomic.Int64
}

func serve(t *testing.T, h http.HandlerFunc) *counted {
	t.Helper()
	c := &counted{}
	c.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.hits.Add(1)
		h(w, r)
	}))
	t.Cleanup(c.Close)
	return c
}

func portOf(t *testing.T, s *httptest.Server) string {
	t.Helper()
	u, err := url.Parse(s.URL)
	if err != nil {
		t.Fatal(err)
	}
	return u.Port()
}

func ok(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "fine") }

func TestHTTPCheckPinsTheCheckedAddress(t *testing.T) {
	var ua, host string
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		ua, host = r.UserAgent(), r.Host
		ok(w, r)
	})
	dns := &fakeDNS{answers: map[string][]netip.Addr{"shop.test": {loopback}}}
	dl := &dialLog{}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve, Dial: dl.dial, UserAgent: "WatchLog-Uptime/test"}
	target := "http://shop.test:" + portOf(t, srv.Server) + "/health"
	res := c.Check(context.Background(), Monitor{ID: "m1", Kind: KindHTTP, Target: target})
	if !res.OK || res.Status != 200 || res.ID != "m1" || res.AtMs == 0 {
		t.Fatalf("%+v", res)
	}
	if res.TotalMs <= 0 || res.ConnectMs <= 0 || res.FirstByteMs <= 0 {
		t.Errorf("timings %+v", res)
	}
	if ua != "WatchLog-Uptime/test" || host != "shop.test:"+portOf(t, srv.Server) {
		t.Errorf("User-Agent %q, Host %q", ua, host)
	}
	if got := dl.all(); len(got) != 1 || got[0] != "127.0.0.1:"+portOf(t, srv.Server) {
		t.Errorf("dials %v", got)
	}
	if got := dns.calls(); len(got) != 1 {
		t.Errorf("lookups %v", got)
	}
}

func TestOnePrivateAnswerRefusesTheCheck(t *testing.T) {
	dns := &fakeDNS{answers: map[string][]netip.Addr{"shop.test": {netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr("10.0.0.1")}}}
	dl := &dialLog{}
	c := &Checker{Policy: &Policy{}, Resolve: dns.resolve, Dial: dl.dial}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://shop.test/"})
	if res.OK || res.ErrorKind != ErrBlocked || res.Error != "shop.test resolves to 10.0.0.1, a private address" {
		t.Fatalf("%+v", res)
	}
	if len(dl.all()) != 0 {
		t.Errorf("dialled %v", dl.all())
	}
}

func TestIPLiteralsAreClassifiedWithoutALookup(t *testing.T) {
	dns := &fakeDNS{}
	dl := &dialLog{}
	c := &Checker{Policy: &Policy{}, Resolve: dns.resolve, Dial: dl.dial}
	cases := map[string]string{
		"http://10.0.0.1/":                    "10.0.0.1 is a private address",
		"http://[::ffff:169.254.169.254]/":    "::ffff:169.254.169.254 is a metadata address",
		"https://[64:ff9b::7f00:1]:8443/":     "64:ff9b::7f00:1 is a loopback address",
		"http://[2002:c0a8:101::1]/":          "2002:c0a8:101::1 is a private address",
		"http://[fe80::1%25eth0]/":            "fe80::1%eth0 is a link-local address",
		"http://100.100.100.200/latest/meta/": "100.100.100.200 is a metadata address",
	}
	for target, want := range cases {
		res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: target})
		if res.ErrorKind != ErrBlocked || res.Error != want {
			t.Errorf("%s: %s %q", target, res.ErrorKind, res.Error)
		}
	}
	tcp := c.Check(context.Background(), Monitor{Kind: KindTCP, Target: "[::1]:22"})
	if tcp.ErrorKind != ErrBlocked {
		t.Errorf("tcp: %+v", tcp)
	}
	if len(dns.calls()) != 0 || len(dl.all()) != 0 {
		t.Errorf("lookups %v, dials %v", dns.calls(), dl.all())
	}
}

func TestRefusedNamesPortsAndSchemesNeverResolve(t *testing.T) {
	dns := &fakeDNS{answers: map[string][]netip.Addr{}}
	dl := &dialLog{}
	c := &Checker{Policy: &Policy{}, Resolve: dns.resolve, Dial: dl.dial}
	for _, m := range []Monitor{
		{Kind: KindHTTP, Target: "http://localhost/"},
		{Kind: KindHTTP, Target: "http://grafana.internal/"},
		{Kind: KindHTTP, Target: "http://printer.local/"},
		{Kind: KindHTTP, Target: "http://router.home.arpa/"},
		{Kind: KindHTTP, Target: "http://intranet/"},
		{Kind: KindHTTP, Target: "http://x.test:25/"},
		{Kind: KindHTTP, Target: "https://x.test:445/"},
		{Kind: KindHTTP, Target: "ftp://x.test/"},
		{Kind: KindHTTP, Target: "http://admin:secret@x.test/"},
		{Kind: KindTCP, Target: "x.test:23"},
		{Kind: KindTCP, Target: "x.test:2323"},
		{Kind: KindPing, Target: "nas.local"},
	} {
		res := c.Check(context.Background(), m)
		if res.OK || res.ErrorKind != ErrBlocked {
			t.Errorf("%s: %+v", m.Target, res)
		}
	}
	if len(dns.calls()) != 0 || len(dl.all()) != 0 {
		t.Errorf("lookups %v, dials %v", dns.calls(), dl.all())
	}
}

func TestDNSFailure(t *testing.T) {
	dns := &fakeDNS{answers: map[string][]netip.Addr{}}
	c := &Checker{Policy: &Policy{}, Resolve: dns.resolve}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://gone.test/"})
	if res.ErrorKind != ErrDNS || res.Error != "gone.test does not resolve" {
		t.Fatalf("%+v", res)
	}
}

func TestIDNIsAskedAsPunycode(t *testing.T) {
	srv := serve(t, ok)
	dns := &fakeDNS{answers: map[string][]netip.Addr{"xn--bcher-kva.test": {loopback}}}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://Bücher.test:" + portOf(t, srv.Server) + "/"})
	if !res.OK {
		t.Fatalf("%+v", res)
	}
	if got := dns.calls(); len(got) != 1 || got[0] != "xn--bcher-kva.test" {
		t.Errorf("asked %v", got)
	}
}

// internalNet is a public server whose handler redirects, and "the internal server" at
// 10.0.0.1 (really loopback, through the dial log's rewrite), which counts what reaches it.
func internalNet(t *testing.T, location func(internalPort string) string) (*counted, *counted, *fakeDNS, *dialLog) {
	t.Helper()
	internal := serve(t, ok)
	ip := portOf(t, internal.Server)
	public := serve(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, location(ip), http.StatusFound)
	})
	dns := &fakeDNS{answers: map[string][]netip.Addr{
		"shop.test":     {loopback},
		"internal.test": {netip.MustParseAddr("10.0.0.1")},
	}}
	dl := &dialLog{rewrite: map[string]string{"10.0.0.1": "127.0.0.1"}}
	return public, internal, dns, dl
}

func TestRedirectToARefusedAddressIsNotFollowed(t *testing.T) {
	for _, loc := range []func(string) string{
		func(p string) string { return "http://internal.test:" + p + "/admin" },
		func(p string) string { return "http://10.0.0.1:" + p + "/admin" },
		func(p string) string { return "http://[::ffff:10.0.0.1]:" + p + "/admin" },
	} {
		public, internal, dns, dl := internalNet(t, loc)
		c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve, Dial: dl.dial}
		res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://shop.test:" + portOf(t, public.Server) + "/"})
		if res.OK || res.ErrorKind != ErrRedirect || res.Error != "redirected to an internal address" || res.Status != http.StatusFound {
			t.Errorf("%s: %+v", loc("P"), res)
		}
		if n := internal.hits.Load(); n != 0 {
			t.Errorf("%s: the internal server got %d requests", loc("P"), n)
		}
		for _, d := range dl.all() {
			if strings.HasPrefix(d, "10.") || strings.HasPrefix(d, "[::ffff:10.") {
				t.Errorf("dialled %s", d)
			}
		}
	}
	// The same network in agent mode follows it: the rewrite really reaches the internal
	// server, so the zero above is the policy's doing.
	public, internal, dns, dl := internalNet(t, func(p string) string { return "http://internal.test:" + p + "/admin" })
	agent := &Checker{Resolve: dns.resolve, Dial: dl.dial}
	if res := agent.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://shop.test:" + portOf(t, public.Server) + "/"}); !res.OK || res.Redirects != 1 {
		t.Fatalf("agent mode: %+v", res)
	}
	if internal.hits.Load() != 1 {
		t.Fatalf("agent mode: internal hits %d", internal.hits.Load())
	}
}

func TestRedirectToARefusedPortOrScheme(t *testing.T) {
	for loc, want := range map[string]string{
		"http://shop.test:25/":        "redirected to a refused port: port 25 can't be checked from WatchLog Cloud",
		"gopher://shop.test/":         "redirected to a URL that isn't http or https",
		"http://u:p@shop.test/":       "redirected to a URL with a user name or password",
		"http://printer.local/":       "redirected to an internal address",
		"http://169.254.169.254/meta": "redirected to an internal address",
	} {
		srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Location", loc)
			w.WriteHeader(http.StatusMovedPermanently)
		})
		dns := &fakeDNS{answers: map[string][]netip.Addr{"shop.test": {loopback}}}
		c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve}
		res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://shop.test:" + portOf(t, srv.Server) + "/"})
		if res.ErrorKind != ErrRedirect || res.Error != want {
			t.Errorf("%s: %s %q", loc, res.ErrorKind, res.Error)
		}
	}
}

// hops redirects /r/N to /r/N+1 until /r/last, which answers.
func hops(last int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var n int
		_, _ = fmt.Sscanf(r.URL.Path, "/r/%d", &n)
		if n < last {
			http.Redirect(w, r, fmt.Sprintf("/r/%d", n+1), http.StatusTemporaryRedirect)
			return
		}
		ok(w, r)
	}
}

func TestRedirectLimit(t *testing.T) {
	srv := serve(t, hops(4))
	dns := &fakeDNS{answers: map[string][]netip.Addr{"shop.test": {loopback}}}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve}
	base := "http://shop.test:" + portOf(t, srv.Server)
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: base + "/r/0"})
	if res.OK || res.ErrorKind != ErrRedirect || res.Error != "more than 3 redirects" || res.Redirects != 3 {
		t.Fatalf("four redirects: %+v", res)
	}
	if srv.hits.Load() != 4 {
		t.Errorf("requests %d, want 4 (the fifth isn't sent)", srv.hits.Load())
	}
	res = c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: base + "/r/1"})
	if !res.OK || res.Redirects != 3 || res.Status != 200 {
		t.Fatalf("three redirects: %+v", res)
	}
}

func TestRelativeAndCrossHostRedirects(t *testing.T) {
	var cookie atomic.Value
	b := serve(t, func(w http.ResponseWriter, r *http.Request) {
		cookie.Store(r.Header.Get("Cookie"))
		ok(w, r)
	})
	bPort := portOf(t, b.Server)
	a := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			http.SetCookie(w, &http.Cookie{Name: "session", Value: "x"})
			http.Redirect(w, r, "next?x=1", http.StatusFound) // relative
		case "/next":
			http.Redirect(w, r, "http://other.test:"+bPort+"/final", http.StatusMovedPermanently)
		}
	})
	dns := &fakeDNS{answers: map[string][]netip.Addr{"shop.test": {loopback}, "other.test": {loopback}}}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://shop.test:" + portOf(t, a.Server) + "/"})
	if !res.OK || res.Redirects != 2 || b.hits.Load() != 1 {
		t.Fatalf("%+v, b hits %d", res, b.hits.Load())
	}
	if got := dns.calls(); strings.Join(got, ",") != "shop.test,shop.test,other.test" {
		t.Errorf("lookups %v, want one per hop", got)
	}
	if c, _ := cookie.Load().(string); c != "" {
		t.Errorf("a cookie was kept: %q", c)
	}
}

// A resolver that answers loopback first and an internal address after: the check asks once
// per hop and connects only to what it checked.
func TestRebindingCantMoveTheConnection(t *testing.T) {
	internal := serve(t, ok)
	srv := serve(t, ok)
	port := portOf(t, srv.Server)
	dns := &fakeDNS{next: func(_ string, call int) []netip.Addr {
		if call == 1 {
			return []netip.Addr{loopback}
		}
		return []netip.Addr{netip.MustParseAddr("10.0.0.1")}
	}}
	dl := &dialLog{rewrite: map[string]string{"10.0.0.1": "127.0.0.1"}}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve, Dial: dl.dial}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://rebind.test:" + port + "/"})
	if !res.OK {
		t.Fatalf("%+v", res)
	}
	if n := len(dns.calls()); n != 1 {
		t.Errorf("asked %d times, want once", n)
	}
	if got := dl.all(); len(got) != 1 || got[0] != "127.0.0.1:"+port {
		t.Errorf("dials %v", got)
	}
	if internal.hits.Load() != 0 || srv.hits.Load() != 1 {
		t.Errorf("hits: internal %d, server %d", internal.hits.Load(), srv.hits.Load())
	}

	// A redirect to the same name is a new hop: asked again, and now refused.
	redir := serve(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/again", http.StatusFound)
	})
	dns2 := &fakeDNS{next: dns.next}
	dl2 := &dialLog{rewrite: dl.rewrite}
	c = &Checker{Policy: cloudPolicy(), Resolve: dns2.resolve, Dial: dl2.dial}
	res = c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://rebind.test:" + portOf(t, redir.Server) + "/"})
	if res.ErrorKind != ErrRedirect || res.Error != "redirected to an internal address" {
		t.Fatalf("%+v", res)
	}
	if n := len(dns2.calls()); n != 2 {
		t.Errorf("asked %d times, want once per hop", n)
	}
	if got := dl2.all(); len(got) != 1 {
		t.Errorf("dials %v", got)
	}
}

func TestTriesASecondAddress(t *testing.T) {
	srv := serve(t, ok)
	dead, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_ = dead.Close()
	// The first answer refuses (a closed port, rewritten), the second answers.
	dns := &fakeDNS{answers: map[string][]netip.Addr{"shop.test": {netip.MustParseAddr("192.0.2.200"), loopback}}}
	_, deadPort, _ := net.SplitHostPort(dead.Addr().String())
	dl := &dialLog{}
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		if strings.HasPrefix(addr, "192.0.2.200:") {
			_, _ = dl.dial(ctx, network, "127.0.0.1:"+deadPort)
			return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connect: connection refused")}
		}
		return dl.dial(ctx, network, addr)
	}
	c := &Checker{Resolve: dns.resolve, Dial: dial}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://shop.test:" + portOf(t, srv.Server) + "/"})
	if !res.OK || len(dl.all()) != 2 {
		t.Fatalf("%+v, dials %v", res, dl.all())
	}
}

func TestPickTriesBothFamilies(t *testing.T) {
	a := func(s ...string) []netip.Addr {
		var out []netip.Addr
		for _, x := range s {
			out = append(out, netip.MustParseAddr(x))
		}
		return out
	}
	cases := []struct{ in, want []netip.Addr }{
		{a("2001:db8::1"), a("2001:db8::1")},
		{a("2001:db8::1", "2001:db8::2", "192.0.2.1"), a("2001:db8::1", "192.0.2.1")},
		{a("192.0.2.1", "192.0.2.2", "192.0.2.3"), a("192.0.2.1", "192.0.2.2")},
	}
	for _, c := range cases {
		if got := pick(c.in); fmt.Sprint(got) != fmt.Sprint(c.want) {
			t.Errorf("pick(%v) = %v", c.in, got)
		}
	}
}

func TestStatusRange(t *testing.T) {
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/down":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/missing":
			w.WriteHeader(http.StatusNotFound)
		case "/moved":
			w.WriteHeader(http.StatusNotModified)
		}
	})
	c := &Checker{}
	base := srv.URL
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: base + "/down"})
	if res.OK || res.ErrorKind != ErrStatus || res.Error != "HTTP 503" || res.Status != 503 || res.TotalMs <= 0 {
		t.Errorf("503: %+v", res)
	}
	if res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: base + "/missing", ExpectMin: 400, ExpectMax: 499}); !res.OK {
		t.Errorf("404 in 400..499: %+v", res)
	}
	if res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: base + "/moved"}); !res.OK || res.Status != 304 {
		t.Errorf("304 in the default range: %+v", res)
	}
	if res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: base + "/moved", ExpectMin: 200, ExpectMax: 299}); res.ErrorKind != ErrStatus {
		t.Errorf("304 outside 200..299: %+v", res)
	}
}

func TestKeyword(t *testing.T) {
	big := strings.Repeat("a", MaxBody)
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			_, _ = io.WriteString(w, "<html><h1>Welcome to the Shop</h1></html>")
		case "/late": // after the first MB
			_, _ = io.WriteString(w, big+"needle")
		case "/edge": // ends exactly at the first MB
			_, _ = io.WriteString(w, big[:MaxBody-6]+"needle")
		case "/across": // starts inside the first MB, ends after it
			_, _ = io.WriteString(w, big[:MaxBody-3]+"needle")
		}
	})
	c := &Checker{}
	check := func(path, kw string) Result {
		return c.Check(context.Background(), Monitor{Kind: KindKeyword, Target: srv.URL + path, Keyword: kw})
	}
	if res := check("/", "WELCOME to"); !res.OK || res.Keyword == nil || !*res.Keyword {
		t.Errorf("case-insensitive: %+v", res)
	}
	res := check("/", "Closed")
	if res.OK || res.ErrorKind != ErrKeyword || res.Keyword == nil || *res.Keyword || strings.Contains(res.Error, "Shop") {
		t.Errorf("missing: %+v", res)
	}
	if res := check("/late", "needle"); res.ErrorKind != ErrKeyword {
		t.Errorf("after 1 MB: %+v", res)
	}
	if res := check("/edge", "needle"); !res.OK {
		t.Errorf("ending at 1 MB: %+v", res)
	}
	if res := check("/across", "needle"); res.ErrorKind != ErrKeyword {
		t.Errorf("across 1 MB: %+v", res)
	}
}

// gzipBomb is size zero bytes, then tail, gzipped.
func gzipBomb(t *testing.T, size int, tail string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	chunk := make([]byte, 1<<20)
	for i := 0; i < size/len(chunk); i++ {
		_, _ = zw.Write(chunk)
	}
	_, _ = io.WriteString(zw, tail)
	_ = zw.Close()
	return buf.Bytes()
}

func TestGzipBombStopsAtOneMB(t *testing.T) {
	bomb := gzipBomb(t, 64<<20, "needle")
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Encoding", "gzip")
		_, _ = w.Write(bomb)
	})
	start := time.Now()
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindKeyword, Target: srv.URL, Keyword: "needle"})
	if res.ErrorKind != ErrKeyword {
		t.Fatalf("%+v", res)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("took %s", d)
	}
	// The reader itself: decoded bytes stop at the limit.
	zr, err := gzip.NewReader(bytes.NewReader(bomb))
	if err != nil {
		t.Fatal(err)
	}
	found, read, err := readKeyword(zr, "needle", MaxBody)
	if found || err != nil || read != MaxBody {
		t.Fatalf("found %v, read %d, err %v", found, read, err)
	}
}

func TestReadKeywordAcrossReads(t *testing.T) {
	// One byte per read: the match spans many reads.
	r := io.MultiReader(strings.NewReader("xxNee"), strings.NewReader("D"), strings.NewReader("lEyy"))
	found, _, err := readKeyword(&oneByte{r}, "needle", 100)
	if !found || err != nil {
		t.Fatalf("found %v, err %v", found, err)
	}
	found, _, _ = readKeyword(strings.NewReader("ünïcødé straße"), "STRASSE", 100)
	if found {
		t.Error("ß isn't ss here: a plain lower-case match")
	}
	found, _, _ = readKeyword(strings.NewReader("ÜNÏCØDÉ"), "ünïcødé", 100)
	if !found {
		t.Error("unicode case")
	}
}

type oneByte struct{ r io.Reader }

func (o *oneByte) Read(p []byte) (int, error) { return o.r.Read(p[:1]) }

// A monitor without a keyword reads no body: a server that never finishes the body doesn't
// hold the check.
func TestNoKeywordReadsNoBody(t *testing.T) {
	done := make(chan struct{})
	var wrote atomic.Int64
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		chunk := bytes.Repeat([]byte("x"), 32<<10)
		for {
			select {
			case <-done:
				return
			case <-r.Context().Done():
				return
			default:
			}
			n, err := w.Write(chunk)
			wrote.Add(int64(n))
			if err != nil {
				return
			}
			w.(http.Flusher).Flush()
		}
	})
	t.Cleanup(func() { close(done) })
	start := time.Now()
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindHTTP, Target: srv.URL, TimeoutS: 10})
	if !res.OK || res.Keyword != nil {
		t.Fatalf("%+v", res)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("took %s", d)
	}
}

func TestHeadersOverTheLimit(t *testing.T) {
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Big", strings.Repeat("h", MaxHeaderBytes+1024))
		ok(w, r)
	})
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindHTTP, Target: srv.URL})
	if res.ErrorKind != ErrHeaders || res.Error != "the response headers are over 64 KB" {
		t.Fatalf("%+v", res)
	}
}

func TestTimeout(t *testing.T) {
	done := make(chan struct{})
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-done:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(done) })
	start := time.Now()
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindHTTP, Target: srv.URL, TimeoutS: 1})
	if res.ErrorKind != ErrTimeout || res.Error != "timeout after 1 s" || res.TotalMs != 0 {
		t.Fatalf("%+v", res)
	}
	if d := time.Since(start); d > 2500*time.Millisecond {
		t.Errorf("took %s", d)
	}
}

func closedPort(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	_ = l.Close()
	return addr
}

func TestRefusedConnection(t *testing.T) {
	addr := closedPort(t)
	c := &Checker{}
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://" + addr + "/"})
	if res.ErrorKind != ErrRefused || res.Error != "connection refused" {
		t.Errorf("http: %+v", res)
	}
	res = c.Check(context.Background(), Monitor{Kind: KindTCP, Target: addr})
	if res.ErrorKind != ErrRefused || res.TotalMs != 0 {
		t.Errorf("tcp: %+v", res)
	}
}

func TestResetBeforeAReply(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			buf := make([]byte, 4096)
			_, _ = conn.Read(buf)
			if tc, ok := conn.(*net.TCPConn); ok {
				_ = tc.SetLinger(0) // an RST, not a FIN
			}
			_ = conn.Close()
		}
	}()
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://" + l.Addr().String() + "/"})
	if res.ErrorKind != ErrReset {
		t.Fatalf("%+v", res)
	}
}

func TestNotHTTP(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			_, _ = io.WriteString(conn, "SSH-2.0-OpenSSH_9.6 secret-banner\r\n")
			time.Sleep(50 * time.Millisecond)
			_ = conn.Close()
		}
	}()
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://" + l.Addr().String() + "/"})
	if res.OK || strings.Contains(res.Error, "secret-banner") || strings.Contains(res.Error, "SSH") {
		t.Fatalf("%+v", res)
	}
}

func TestAgentModeReachesLoopback(t *testing.T) {
	srv := serve(t, ok)
	c := &Checker{} // no policy, the system resolver
	if res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: srv.URL}); !res.OK {
		t.Fatalf("literal: %+v", res)
	}
	if res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "http://localhost:" + portOf(t, srv.Server) + "/"}); !res.OK {
		t.Fatalf("localhost: %+v", res)
	}
	// The Cloud policy refuses the same address.
	cloud := &Checker{Policy: &Policy{}}
	if res := cloud.Check(context.Background(), Monitor{Kind: KindHTTP, Target: srv.URL}); res.ErrorKind != ErrBlocked {
		t.Fatalf("cloud: %+v", res)
	}
}

func TestTCP(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	got := make(chan int, 1)
	go func() {
		conn, err := l.Accept()
		if err != nil {
			return
		}
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		n, _ := conn.Read(make([]byte, 16))
		got <- n
		_ = conn.Close()
	}()
	_, port, _ := net.SplitHostPort(l.Addr().String())
	dns := &fakeDNS{answers: map[string][]netip.Addr{"db.test": {loopback}}}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve}
	res := c.Check(context.Background(), Monitor{Kind: KindTCP, Target: "db.test:" + port})
	if !res.OK || res.ConnectMs <= 0 || res.TotalMs != res.ConnectMs || res.Status != 0 {
		t.Fatalf("%+v", res)
	}
	if n := <-got; n != 0 {
		t.Errorf("the check sent %d bytes", n)
	}
}

// ---------------------------------------------------------------- TLS

type testCA struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
	pool *x509.CertPool
}

var serial atomic.Int64

func newCA(t *testing.T) *testCA {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(serial.Add(1)), Subject: pkix.Name{CommonName: "WatchLog Uptime Test CA", Organization: []string{"WatchLog Test"}},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return &testCA{cert, key, pool}
}

func (ca *testCA) leaf(t *testing.T, notBefore, notAfter time.Time, names ...string) tls.Certificate {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(serial.Add(1)), Subject: pkix.Name{CommonName: names[0]}, DNSNames: names,
		NotBefore: notBefore, NotAfter: notAfter, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca.cert, &key.PublicKey, ca.key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func serveTLS(t *testing.T, cert tls.Certificate) *counted {
	t.Helper()
	c := &counted{}
	c.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.hits.Add(1)
		ok(w, r)
	}))
	c.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
	c.Config.ErrorLog = log.New(io.Discard, "", 0) // the refused handshakes
	c.StartTLS()
	t.Cleanup(c.Close)
	return c
}

func TestTLS(t *testing.T) {
	ca := newCA(t)
	now := time.Now()
	dns := &fakeDNS{answers: map[string][]netip.Addr{"a.test": {loopback}, "b.test": {loopback}}}
	c := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve, Roots: ca.pool}

	valid := serveTLS(t, ca.leaf(t, now.Add(-time.Hour), now.Add(30*24*time.Hour), "a.test", "www.a.test"))
	res := c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://a.test:" + portOf(t, valid.Server) + "/"})
	if !res.OK || res.TLSMs <= 0 || res.Cert == nil {
		t.Fatalf("valid: %+v", res)
	}
	if res.Cert.Chain != "complete" || res.Cert.Names[0] != "a.test" || res.Cert.Issuer != "WatchLog Uptime Test CA" || res.Cert.IssuerOrg != "WatchLog Test" ||
		res.Cert.Fingerprint == "" || res.Cert.KeyType != "ECDSA" || len(res.Cert.NameMismatch) != 0 {
		t.Errorf("facts %+v", res.Cert)
	}

	expired := serveTLS(t, ca.leaf(t, now.Add(-90*24*time.Hour), now.Add(-49*time.Hour), "a.test"))
	res = c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://a.test:" + portOf(t, expired.Server) + "/"})
	if res.OK || res.ErrorKind != ErrCert || res.Error != "certificate expired 2 days ago" || res.Cert == nil || res.Cert.NotAfter >= now.Unix() {
		t.Errorf("expired: %+v %+v", res, res.Cert)
	}
	if expired.hits.Load() != 0 {
		t.Errorf("expired: the server got %d requests", expired.hits.Load())
	}

	wrong := serveTLS(t, ca.leaf(t, now.Add(-time.Hour), now.Add(24*time.Hour), "a.test"))
	res = c.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://b.test:" + portOf(t, wrong.Server) + "/"})
	if res.ErrorKind != ErrCert || res.Error != "certificate is for a.test, not b.test" || res.Cert == nil || fmt.Sprint(res.Cert.NameMismatch) != "[b.test]" {
		t.Errorf("wrong name: %+v %+v", res, res.Cert)
	}
	if wrong.hits.Load() != 0 {
		t.Errorf("wrong name: the server got %d requests", wrong.hits.Load())
	}

	untrusted := &Checker{Policy: cloudPolicy(), Resolve: dns.resolve, Roots: x509.NewCertPool()}
	res = untrusted.Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://a.test:" + portOf(t, valid.Server) + "/"})
	if res.ErrorKind != ErrCert || res.Error != "certificate signed by an unknown authority" || res.Cert == nil || res.Cert.Chain != "private" {
		t.Errorf("untrusted: %+v %+v", res, res.Cert)
	}
	if valid.hits.Load() != 1 {
		t.Errorf("valid server hits %d, want 1", valid.hits.Load())
	}
}

func TestTLSHandshakeFailure(t *testing.T) {
	// A plain HTTP server on an https URL: not TLS.
	srv := serve(t, ok)
	res := (&Checker{}).Check(context.Background(), Monitor{Kind: KindHTTP, Target: "https://" + srv.Listener.Addr().String() + "/"})
	if res.ErrorKind != ErrTLS || !strings.HasPrefix(res.Error, "TLS handshake failed") {
		t.Fatalf("%+v", res)
	}
	if res.Cert != nil {
		t.Errorf("cert %+v", res.Cert)
	}
}

func TestErrorLinesNeverCarryTheBody(t *testing.T) {
	srv := serve(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, "password=hunter2")
	})
	for _, kind := range []string{KindHTTP, KindKeyword} {
		res := (&Checker{}).Check(context.Background(), Monitor{Kind: kind, Target: srv.URL, Keyword: "hunter2"})
		if res.Error != "HTTP 500" {
			t.Errorf("%s: %+v", kind, res)
		}
	}
}
