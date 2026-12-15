// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/certs"
)

// record gathers what a check measured. The HTTP transport dials and traces on its own
// goroutines, which may outlive a request that timed out, so everything goes through a lock
// and the result is filled from it once.
type record struct {
	mu                           sync.Mutex
	dns, connect, tls, firstByte time.Duration
	cert                         *CertFacts
	dialErr                      error
}

func (r *record) add(d *time.Duration, v time.Duration) {
	r.mu.Lock()
	*d += v
	r.mu.Unlock()
}

func (r *record) setDialErr(err error) {
	r.mu.Lock()
	r.dialErr = err
	r.mu.Unlock()
}

func (r *record) takeDialErr() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	err := r.dialErr
	r.dialErr = nil
	return err
}

func (r *record) fill(res *Result) {
	r.mu.Lock()
	defer r.mu.Unlock()
	res.DNSMs, res.ConnectMs, res.TLSMs, res.FirstByteMs = ms(r.dns), ms(r.connect), ms(r.tls), ms(r.firstByte)
	res.Cert = r.cert
}

// ms is a duration in milliseconds, to the nanosecond: an answer is never 0, which means none.
func ms(d time.Duration) float64 {
	return float64(d) / float64(time.Millisecond)
}

func isRedirect(status int) bool {
	switch status {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther, http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		return true
	}
	return false
}

// checkHTTP runs an http or keyword check: a GET per hop, redirects followed by hand (each
// one checked and pinned like the first address), the status against the expected range,
// then, for a keyword, at most MaxBody bytes of the decoded body.
func (c *Checker) checkHTTP(ctx context.Context, m Monitor, res *Result, start time.Time) error {
	rec := &record{}
	defer rec.fill(res)
	t, err := c.Policy.parseURL(m.Target)
	if err != nil {
		return err
	}
	for {
		addrs, err := c.lookup(ctx, t.hostPort, rec)
		if err != nil {
			if res.Redirects > 0 {
				return redirectRefused(err)
			}
			return err
		}
		resp, err := c.roundTrip(ctx, t, addrs, rec)
		if err != nil {
			return err
		}
		res.Status = resp.StatusCode
		res.TotalMs = ms(time.Since(start))
		loc := resp.Header.Get("Location")
		if isRedirect(resp.StatusCode) && loc != "" {
			_ = resp.Body.Close()
			if res.Redirects >= MaxRedirects {
				return fail(ErrRedirect, fmt.Sprintf("more than %d redirects", MaxRedirects))
			}
			next, err := t.u.Parse(loc)
			if err != nil {
				return fail(ErrRedirect, "the redirect's Location is not a valid URL")
			}
			res.Redirects++
			t, err = c.Policy.checkURL(next)
			if err != nil {
				return redirectRefused(err)
			}
			continue
		}
		lo, hi := expectOf(m)
		if resp.StatusCode < lo || resp.StatusCode > hi {
			_ = resp.Body.Close()
			return fail(ErrStatus, "HTTP "+strconv.Itoa(resp.StatusCode))
		}
		if m.Kind != KindKeyword {
			// No keyword: not one byte of the body is read; closing it closes the connection.
			_ = resp.Body.Close()
			return nil
		}
		found, _, err := readKeyword(resp.Body, m.Keyword, MaxBody)
		_ = resp.Body.Close()
		res.TotalMs = ms(time.Since(start))
		if err != nil && !found {
			return err
		}
		res.Keyword = &found
		if !found {
			return fail(ErrKeyword, fmt.Sprintf("the keyword is not in the page's first %d MB", MaxBody>>20))
		}
		return nil
	}
}

// redirectRefused words a refused redirect hop.
func redirectRefused(err error) error {
	var ce *checkError
	if !errors.As(err, &ce) {
		return err
	}
	switch {
	case ce.kind == ErrBlocked && ce.on == onPort:
		return fail(ErrRedirect, "redirected to a refused port: "+ce.msg)
	case ce.kind == ErrBlocked && ce.on == onScheme:
		return fail(ErrRedirect, "redirected to a URL that isn't http or https")
	case ce.kind == ErrBlocked && ce.on == onUser:
		return fail(ErrRedirect, "redirected to a URL with a user name or password")
	case ce.kind == ErrBlocked:
		return fail(ErrRedirect, "redirected to an internal address")
	case ce.kind == ErrOther:
		return fail(ErrRedirect, "the redirect's Location is not a valid URL: "+ce.msg)
	}
	return err
}

// roundTrip sends one GET to a checked URL over a fresh transport that can only connect to
// the checked addresses: no proxy, no keep-alive, no cookies, HTTP/1.1, headers capped.
func (c *Checker) roundTrip(ctx context.Context, t urlTarget, addrs []netip.Addr, rec *record) (*http.Response, error) {
	want := net.JoinHostPort(t.u.Hostname(), strconv.Itoa(t.port))
	dial := func(ctx context.Context, _, addr string) (net.Conn, error) {
		// The transport asks for the URL's host; anything else is refused, so no other
		// connection can ever be made through this transport.
		if !strings.EqualFold(addr, want) {
			err := blocked("refused a connection the check didn't ask for")
			rec.setDialErr(err)
			return nil, err
		}
		conn, err := c.dialPinned(ctx, addrs, t.port, rec)
		if err != nil {
			rec.setDialErr(err)
		}
		return conn, err
	}
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	tr := &http.Transport{
		Proxy:                  nil,
		DialContext:            dial,
		DisableKeepAlives:      true,
		MaxResponseHeaderBytes: MaxHeaderBytes,
		Protocols:              protocols,
	}
	if t.u.Scheme == "https" {
		host := t.display()
		tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, err := dial(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			tc, err := c.handshake(ctx, conn, host, rec)
			if err != nil {
				_ = conn.Close()
				rec.setDialErr(err)
				return nil, err
			}
			return tc, nil
		}
	}
	defer tr.CloseIdleConnections()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, t.u.String(), nil)
	if err != nil {
		return nil, invalid("not a valid URL")
	}
	req.Header.Set("User-Agent", c.userAgent())
	req.Header.Set("Accept", "*/*")
	var mu sync.Mutex
	var ready time.Time
	trace := &httptrace.ClientTrace{
		GotConn: func(httptrace.GotConnInfo) {
			mu.Lock()
			ready = time.Now()
			mu.Unlock()
		},
		GotFirstResponseByte: func() {
			mu.Lock()
			at := ready
			mu.Unlock()
			if !at.IsZero() {
				rec.add(&rec.firstByte, time.Since(at))
			}
		},
	}
	req = req.WithContext(httptrace.WithClientTrace(ctx, trace))
	resp, err := tr.RoundTrip(req)
	if err != nil {
		// The dial's own error says more than the transport's wrapping of it.
		if derr := rec.takeDialErr(); derr != nil && !isTimeout(err) {
			return nil, derr
		}
		return nil, err
	}
	return resp, nil
}

// handshake runs TLS on a pinned connection with the host's name for SNI and verification.
// The chain is verified in VerifyConnection, so the facts of a certificate that fails are
// still kept, and an invalid certificate ends the handshake before any request is sent.
func (c *Checker) handshake(ctx context.Context, conn net.Conn, host string, rec *record) (net.Conn, error) {
	cfg := &tls.Config{
		ServerName: host, // not sent as SNI for an IP literal, still verified against its IP SANs
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"http/1.1"},
		// Verified below, as a browser would, after the facts are read.
		InsecureSkipVerify: true, //nolint:gosec // VerifyConnection verifies the chain and the name
		VerifyConnection: func(cs tls.ConnectionState) error {
			now := c.now()
			facts := certs.Describe(cs.PeerCertificates, c.Roots, host, now)
			if len(cs.PeerCertificates) > 0 {
				rec.mu.Lock()
				rec.cert = &facts
				rec.mu.Unlock()
			}
			return verifyChain(cs.PeerCertificates, c.Roots, host, now, facts)
		},
	}
	t0 := time.Now()
	tc := tls.Client(conn, cfg)
	err := tc.HandshakeContext(ctx)
	rec.add(&rec.tls, time.Since(t0))
	if err == nil {
		return tc, nil
	}
	var ce *checkError
	if errors.As(err, &ce) || isTimeout(err) || ctx.Err() != nil {
		return nil, err
	}
	var rh tls.RecordHeaderError
	if errors.As(err, &rh) {
		return nil, fail(ErrTLS, "TLS handshake failed: the server didn't answer with TLS")
	}
	_, line := classifyErr(err, 0)
	return nil, fail(ErrTLS, "TLS handshake failed: "+strings.TrimPrefix(line, "tls: "))
}

// verifyChain judges a presented chain as a browser would, in the order a person fixes it:
// the dates, the name, then the issuer.
func verifyChain(chain []*x509.Certificate, roots *x509.CertPool, host string, now time.Time, f CertFacts) error {
	if len(chain) == 0 {
		return fail(ErrTLS, "TLS handshake failed: the server presented no certificate")
	}
	leaf := chain[0]
	switch {
	case now.After(leaf.NotAfter):
		return fail(ErrCert, "certificate expired "+ago(now.Sub(leaf.NotAfter)))
	case now.Before(leaf.NotBefore):
		return fail(ErrCert, "certificate is not valid until "+leaf.NotBefore.UTC().Format("2006-01-02 15:04 UTC"))
	case leaf.VerifyHostname(host) != nil:
		return fail(ErrCert, fmt.Sprintf("certificate is for %s, not %s", nameList(f.Names), host))
	}
	inter := x509.NewCertPool()
	for _, c := range chain[1:] {
		inter.AddCert(c)
	}
	_, err := leaf.Verify(x509.VerifyOptions{Roots: roots, Intermediates: inter, CurrentTime: now, DNSName: host})
	if err == nil {
		return nil
	}
	var ua x509.UnknownAuthorityError
	var ci x509.CertificateInvalidError
	switch {
	case errors.As(err, &ua) && f.Chain == certs.ChainSelfSigned:
		return fail(ErrCert, "certificate is self-signed")
	case errors.As(err, &ua) && f.Chain == certs.ChainIncomplete:
		return fail(ErrCert, "certificate chain is incomplete: the server doesn't send its intermediate")
	case errors.As(err, &ua):
		return fail(ErrCert, "certificate signed by an unknown authority")
	case errors.As(err, &ci) && ci.Reason == x509.Expired:
		return fail(ErrCert, "a certificate in the chain has expired")
	}
	return fail(ErrCert, "certificate is not valid: "+strings.TrimPrefix(scrub(err.Error()), "x509: "))
}

// ago says how long ago something was, in the largest whole unit.
func ago(d time.Duration) string {
	unit := func(n int, one string) string {
		if n == 1 {
			return "1 " + one + " ago"
		}
		return strconv.Itoa(n) + " " + one + "s ago"
	}
	switch {
	case d >= 24*time.Hour:
		return unit(int(d/(24*time.Hour)), "day")
	case d >= time.Hour:
		return unit(int(d/time.Hour), "hour")
	}
	return unit(max(1, int(d/time.Minute)), "minute")
}

// nameList names a certificate's first names, for an error line.
func nameList(names []string) string {
	if len(names) == 0 {
		return "no name"
	}
	if len(names) <= 3 {
		return strings.Join(names, ", ")
	}
	return strings.Join(names[:3], ", ") + fmt.Sprintf(" and %d more", len(names)-3)
}

// readKeyword reads at most limit bytes of r, looking for keyword case-insensitively, and
// stops as soon as it is found. Nothing is kept: each read is searched with the end of the
// one before (so a match across two reads is found), then dropped.
func readKeyword(r io.Reader, keyword string, limit int64) (found bool, read int64, err error) {
	kw := bytes.ToLower([]byte(keyword))
	keep := len(kw) + utf8.UTFMax
	buf := make([]byte, keep+32<<10)
	lr := io.LimitReader(r, limit)
	have := 0
	for {
		n, rerr := lr.Read(buf[have:])
		if n > 0 {
			read += int64(n)
			w := buf[:have+n]
			if bytes.Contains(bytes.ToLower(w), kw) {
				return true, read, nil
			}
			have = min(keep, len(w))
			copy(buf, w[len(w)-have:])
		}
		if errors.Is(rerr, io.EOF) {
			return false, read, nil
		}
		if rerr != nil {
			return false, read, rerr
		}
	}
}
