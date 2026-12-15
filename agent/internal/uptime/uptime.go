// SPDX-License-Identifier: AGPL-3.0-only

// Package uptime checks one uptime monitor once (ADR-290): an HTTP(S) GET, a keyword on the
// page, a TCP connect or a ping. It is the one check engine of both checkers: WatchLog Cloud's
// prober, which checks public addresses under a strict Policy, and the integrations collector,
// which checks addresses inside the user's own network with none (a nil Policy).
//
// Every check resolves a name once, checks each address it got, and connects to exactly the
// address it checked: no second lookup, no proxy, no connection reuse. A response is read
// only as far as the check needs, and nothing of a body is kept or put in an error.
package uptime

import (
	"context"
	"crypto/x509"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/certs"
	"github.com/watchlog-light/watchlog/agent/internal/version"
)

// Monitor kinds.
const (
	KindHTTP    = "http"
	KindKeyword = "keyword"
	KindTCP     = "tcp"
	KindPing    = "ping"
)

// Error kinds of a failed check: what the backend groups, words and alerts on.
const (
	ErrTimeout        = "timeout"
	ErrRefused        = "refused"
	ErrReset          = "reset"
	ErrDNS            = "dns"     // the name doesn't resolve
	ErrBlocked        = "blocked" // the policy refused an address, port, scheme or name
	ErrTLS            = "tls"     // the handshake failed
	ErrCert           = "cert"    // the certificate is invalid: expired, not yet valid, wrong name, untrusted
	ErrStatus         = "status"  // the status is outside the expected range
	ErrKeyword        = "keyword" // the keyword isn't in the page's first MaxBody bytes
	ErrRedirect       = "redirect"
	ErrNoReply        = "no_reply"         // no echo reply to a ping
	ErrPingNotAllowed = "ping_not_allowed" // the host doesn't allow unprivileged ICMP sockets
	ErrHeaders        = "headers"          // the response headers are over MaxHeaderBytes
	ErrOther          = "error"
)

// Limits (ADR-290).
const (
	MaxURLLength   = 2048
	MaxRedirects   = 3
	MaxHeaderBytes = 64 << 10
	MaxBody        = 1 << 20 // read for a keyword, decompressed
	MaxKeyword     = 256
	MaxError       = 200
	DefaultTimeout = 10 * time.Second
	MaxTimeoutS    = 30
	DefaultMinOK   = 200
	DefaultMaxOK   = 399
)

// Monitor is one check to run, as the backend sends it.
type Monitor struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Target    string `json:"target"`     // URL for http/keyword; "host:port" for tcp; a host or IP for ping
	TimeoutS  int    `json:"timeout_s"`  // 1..30, default 10
	ExpectMin int    `json:"expect_min"` // HTTP status range, default 200..399 when both 0
	ExpectMax int    `json:"expect_max"`
	Keyword   string `json:"keyword,omitempty"` // KindKeyword only
}

// CertFacts are the facts of a presented certificate, under the agent's certificate names.
type CertFacts = certs.Facts

// Result is one check's outcome. Times are milliseconds.
type Result struct {
	ID          string     `json:"id"`
	AtMs        int64      `json:"at_ms"` // when the check started, unix ms
	OK          bool       `json:"ok"`
	ErrorKind   string     `json:"error_kind,omitempty"`
	Error       string     `json:"error,omitempty"`         // one short plain line, never body content
	Status      int        `json:"status,omitempty"`        // final HTTP status
	TotalMs     float64    `json:"total_ms,omitempty"`      // 0 when there was no answer
	DNSMs       float64    `json:"dns_ms,omitempty"`        // name lookups, every hop
	ConnectMs   float64    `json:"connect_ms,omitempty"`    // TCP connects, every hop
	TLSMs       float64    `json:"tls_ms,omitempty"`        // TLS handshakes, every hop
	FirstByteMs float64    `json:"first_byte_ms,omitempty"` // connection ready to first response byte, every hop
	Keyword     *bool      `json:"keyword_found,omitempty"`
	Redirects   int        `json:"redirects,omitempty"`
	Cert        *CertFacts `json:"cert,omitempty"` // HTTPS: the leaf the last server presented, also when it failed verification
}

// Checker runs checks. The zero value is agent mode with the system resolver and roots.
type Checker struct {
	// Policy is the Cloud checker's rules; nil is agent mode.
	Policy *Policy
	// Resolve looks names up; nil is the system resolver. The prober passes NewResolver's.
	Resolve Resolver
	// UserAgent is sent on every request; "" is DefaultUserAgent().
	UserAgent string
	// Roots verify HTTPS certificates; nil is the system's.
	Roots *x509.CertPool
	// Now is the clock for the check's time and certificate validity; nil is time.Now.
	Now func() time.Time
	// Dial opens a TCP connection to an address that already passed the policy ("ip:port");
	// nil is a net.Dialer. Tests record dials here.
	Dial func(ctx context.Context, network, address string) (net.Conn, error)

	// listen opens the ping socket; nil is icmp.ListenPacket (tests swap it).
	listen func(network, address string) (packetConn, error)
}

// DefaultUserAgent names the checks and where their page is, so a site's owner can find out
// what they are and ask for them to stop.
func DefaultUserAgent() string {
	return "WatchLog-Uptime/" + version.Version + " (+https://watchlog.io/uptime-checks/)"
}

func (c *Checker) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Checker) userAgent() string {
	if c.UserAgent != "" {
		return c.UserAgent
	}
	return DefaultUserAgent()
}

// Check runs one monitor once. It always returns a result; a failed check says why in
// ErrorKind and Error.
func (c *Checker) Check(ctx context.Context, m Monitor) Result {
	start := c.now()
	res := Result{ID: m.ID, AtMs: start.UnixMilli()}
	if err := c.Policy.validate(m); err != nil {
		res.ErrorKind, res.Error = describe(err, 0)
		return res
	}
	timeout := timeoutOf(m)
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var err error
	switch m.Kind {
	case KindHTTP, KindKeyword:
		err = c.checkHTTP(ctx, m, &res, time.Now())
	case KindTCP:
		err = c.checkTCP(ctx, m, &res)
	case KindPing:
		err = c.checkPing(ctx, m, &res)
	}
	if err != nil {
		res.ErrorKind, res.Error = describe(err, timeout)
		return res
	}
	res.OK = true
	return res
}

func timeoutOf(m Monitor) time.Duration {
	if m.TimeoutS <= 0 {
		return DefaultTimeout
	}
	return time.Duration(m.TimeoutS) * time.Second
}

func expectOf(m Monitor) (int, int) {
	if m.ExpectMin == 0 && m.ExpectMax == 0 {
		return DefaultMinOK, DefaultMaxOK
	}
	return m.ExpectMin, m.ExpectMax
}

// ---------------------------------------------------------------- errors

// checkError is a failure whose kind and words are already known.
type checkError struct {
	kind, msg string
	// on says which rule refused, for a redirect's words.
	on string
}

// What a policy refusal was about.
const (
	onAddr   = "" // an address or a name
	onPort   = "port"
	onScheme = "scheme"
	onUser   = "user"
)

func (e *checkError) Error() string { return e.msg }

func fail(kind, msg string) error { return &checkError{kind: kind, msg: msg} }
func blocked(msg string) error    { return fail(ErrBlocked, msg) }
func invalid(msg string) error    { return fail(ErrOther, msg) }

// ---------------------------------------------------------------- validation

// ValidateTarget checks a monitor at save time, with the Cloud rules when cloud is set
// (WatchLog's own addresses are added by the prober's Policy at run time; a name's addresses
// are checked when it is looked up, at every check). The error reads as one plain line.
func ValidateTarget(m Monitor, cloud bool) error {
	var p *Policy
	if cloud {
		p = &Policy{}
	}
	return p.validate(m)
}

// ValidateTarget is the package's ValidateTarget under this policy (nil: agent mode).
func (p *Policy) ValidateTarget(m Monitor) error { return p.validate(m) }

func (p *Policy) validate(m Monitor) error {
	if m.TimeoutS != 0 && (m.TimeoutS < 1 || m.TimeoutS > MaxTimeoutS) {
		return invalid(fmt.Sprintf("the timeout must be 1 to %d seconds", MaxTimeoutS))
	}
	switch m.Kind {
	case KindHTTP, KindKeyword:
		if m.ExpectMin != 0 || m.ExpectMax != 0 {
			if m.ExpectMin < 100 || m.ExpectMax > 599 || m.ExpectMin > m.ExpectMax {
				return invalid("the expected status range must be within 100 to 599")
			}
		}
		if m.Kind == KindKeyword {
			if strings.TrimSpace(m.Keyword) == "" {
				return invalid("a keyword monitor needs a keyword")
			}
			if len(m.Keyword) > MaxKeyword || !utf8.ValidString(m.Keyword) {
				return invalid(fmt.Sprintf("the keyword must be at most %d characters of text", MaxKeyword))
			}
		}
		_, err := p.parseURL(m.Target)
		return err
	case KindTCP:
		_, err := p.parseHostPort(m.Target)
		return err
	case KindPing:
		_, _, err := p.parseHost(m.Target)
		return err
	}
	return invalid(fmt.Sprintf("unknown monitor kind %q", m.Kind))
}

// hostPort is a checked destination: a normalized name or an IP literal, and a port.
type hostPort struct {
	name string     // the punycode name; "" for a literal
	lit  netip.Addr // the literal, already checked
	port int
}

// display is the host as error lines name it.
func (h hostPort) display() string {
	if h.name != "" {
		return strings.TrimSuffix(h.name, ".")
	}
	return h.lit.String()
}

// urlTarget is a checked URL to request.
type urlTarget struct {
	u *url.URL
	hostPort
}

// parseURL checks a URL to request: http or https, no user info, at most MaxURLLength, a
// valid port, and the policy's name, literal and port rules.
func (p *Policy) parseURL(raw string) (urlTarget, error) {
	if len(raw) > MaxURLLength {
		return urlTarget{}, invalid(fmt.Sprintf("the URL is longer than %d characters", MaxURLLength))
	}
	u, err := url.Parse(raw)
	if err != nil {
		return urlTarget{}, invalid("not a valid URL")
	}
	return p.checkURL(u)
}

// checkURL is parseURL for a parsed URL (a redirect's Location, resolved). The URL returned
// carries the punycode name, so the request line and the Host header are ASCII.
func (p *Policy) checkURL(u *url.URL) (urlTarget, error) {
	if u.Scheme != "http" && u.Scheme != "https" {
		return urlTarget{}, &checkError{kind: ErrBlocked, msg: "only http and https URLs can be checked", on: onScheme}
	}
	if u.User != nil {
		return urlTarget{}, &checkError{kind: ErrBlocked, msg: "a URL with a user name or password can't be checked", on: onUser}
	}
	if u.Opaque != "" || u.Hostname() == "" {
		return urlTarget{}, invalid("the URL has no host")
	}
	if len(u.String()) > MaxURLLength {
		return urlTarget{}, invalid(fmt.Sprintf("the URL is longer than %d characters", MaxURLLength))
	}
	port := 80
	if u.Scheme == "https" {
		port = 443
	}
	if s := u.Port(); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || len(s) > 5 {
			return urlTarget{}, invalid(fmt.Sprintf("port %s is out of range", s))
		}
		port = n
	}
	if err := p.checkPort(port); err != nil {
		return urlTarget{}, err
	}
	name, lit, err := p.parseHost(u.Hostname())
	if err != nil {
		return urlTarget{}, err
	}
	out := *u
	if name != "" {
		out.Host = name
		if u.Port() != "" {
			out.Host = net.JoinHostPort(name, u.Port())
		}
	}
	out.Fragment, out.RawFragment = "", ""
	return urlTarget{u: &out, hostPort: hostPort{name: name, lit: lit, port: port}}, nil
}

// parseHostPort checks a TCP target, "host:port".
func (p *Policy) parseHostPort(target string) (hostPort, error) {
	host, ps, err := net.SplitHostPort(target)
	if err != nil {
		return hostPort{}, invalid("a TCP target is host:port")
	}
	port, err := strconv.Atoi(ps)
	if err != nil || len(ps) > 5 {
		return hostPort{}, invalid(fmt.Sprintf("port %s is out of range", ps))
	}
	if err := p.checkPort(port); err != nil {
		return hostPort{}, err
	}
	name, lit, err := p.parseHost(host)
	if err != nil {
		return hostPort{}, err
	}
	return hostPort{name: name, lit: lit, port: port}, nil
}

// describe turns an error into its kind and one plain line of at most MaxError characters.
func describe(err error, timeout time.Duration) (string, string) {
	kind, msg := classifyErr(err, timeout)
	return kind, shorten(msg)
}

func shorten(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) <= MaxError {
		return s
	}
	cut := MaxError - len("…")
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "…"
}

func timeoutLine(timeout time.Duration) string {
	if timeout <= 0 {
		return "timeout"
	}
	return fmt.Sprintf("timeout after %d s", int(timeout.Round(time.Second)/time.Second))
}
