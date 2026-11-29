// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"strings"
	"time"
)

// Error-log causes (ADR-251). A line is classified, its site, upstream server and zone are
// taken, and the line is dropped: its request line, query string, client address and the
// upstream URL's path never leave this function.
const (
	CauseTimeout        = "upstream_timeout"
	CauseRefused        = "upstream_refused"
	CauseReset          = "upstream_reset"
	CauseUnreachable    = "upstream_unreachable"
	CauseNoLive         = "no_live_upstreams"
	CauseBigHeader      = "upstream_big_header"
	CausePrematureClose = "upstream_closed"
	CauseWorkerConns    = "worker_connections"
	CauseOpenFiles      = "too_many_open_files"
	CauseLimitReq       = "limit_req"
	CauseLimitConn      = "limit_conn"
	CauseBodyTooLarge   = "body_too_large"
	CauseSSLHandshake   = "ssl_handshake"
	CauseClientClosed   = "client_closed"
	CauseNotFound       = "file_not_found"
	CauseEmerg          = "emerg"
	CauseAlert          = "alert"
	CauseReload         = "reload"
	CauseOtherError     = "other_error"
)

// ErrorLine is what is kept of one error-log line.
type ErrorLine struct {
	Time  time.Time
	Level string
	Cause string
	// Detail: a failed start or reload's kind (emerg/alert), or "" .
	Detail string
	Site   string
	// Server is the upstream server's host:port; Zone the limit zone's name.
	Server string
	Zone   string
	// Upstream is the group a line names itself ("no live upstreams").
	Upstream string
}

var levels = []string{"emerg", "alert", "crit", "error", "warn", "notice", "info", "debug"}

// ParseError classifies one error-log line. ok is false for lines that aren't Nginx's
// (an entrypoint's, a controller's klog lines). loc is the zone of Nginx's local time
// (taken from the access log's offset); nil reads it as UTC.
func ParseError(line string, loc *time.Location) (e ErrorLine, ok bool) {
	// "2026/11/29 09:07:26 [error] 31#31: *36 message, client: …"
	if len(line) < 22 || line[4] != '/' || line[7] != '/' || line[10] != ' ' || line[19] != ' ' || line[20] != '[' {
		return e, false
	}
	end := strings.IndexByte(line[21:], ']')
	if end < 0 {
		return e, false
	}
	e.Level = line[21 : 21+end]
	known := false
	for _, l := range levels {
		if l == e.Level {
			known = true
		}
	}
	if !known {
		return e, false
	}
	if loc == nil {
		loc = time.UTC
	}
	if t, err := time.ParseInLocation("2006/01/02 15:04:05", line[:19], loc); err == nil {
		e.Time = t
	}
	msg := line[21+end+1:]
	// "31#31: *36 " — the pid, the thread and the connection number.
	if i := strings.Index(msg, ": "); i >= 0 && i < 24 {
		msg = msg[i+2:]
	}
	if strings.HasPrefix(msg, "*") {
		if i := strings.IndexByte(msg, ' '); i > 0 {
			msg = msg[i+1:]
		}
	}
	e.Site = msgField(msg, ", server: ")
	if up := msgField(msg, ", upstream: \""); up != "" {
		e.Server = hostPort(up)
	}
	e.Cause = cause(e.Level, msg, &e)
	// "no live upstreams" names the upstream group, not a server.
	if e.Cause == CauseNoLive {
		e.Upstream, e.Server = e.Server, ""
	}
	return e, true
}

// msgField returns the value after key, up to the next ", " or quote.
func msgField(msg, key string) string {
	i := strings.Index(msg, key)
	if i < 0 {
		return ""
	}
	v := msg[i+len(key):]
	if j := strings.IndexAny(v, ",\""); j >= 0 {
		v = v[:j]
	}
	if v == "_" || v == "" {
		return ""
	}
	return v
}

// hostPort keeps "10.0.3.14:3000" of "http://10.0.3.14:3000/path?query"; the path and
// the query are dropped here.
func hostPort(u string) string {
	if i := strings.Index(u, "://"); i >= 0 {
		u = u[i+3:]
	}
	if i := strings.IndexAny(u, "/?#"); i >= 0 {
		u = u[:i]
	}
	return u
}

func cause(level, msg string, e *ErrorLine) string {
	has := func(s string) bool { return strings.Contains(msg, s) }
	switch {
	case has("upstream timed out"):
		return CauseTimeout
	case has("no live upstreams"):
		return CauseNoLive
	case has("(111: Connection refused)") && has("upstream"):
		return CauseRefused
	case has("(104: Connection reset by peer)") && has("upstream"):
		return CauseReset
	case (has("(113: ") || has("(101: ") || has("(110: ")) && has("while connecting to upstream"):
		return CauseUnreachable
	case has("upstream prematurely closed connection"):
		return CausePrematureClose
	case has("upstream sent too big header"):
		return CauseBigHeader
	case has("worker_connections are not enough"):
		return CauseWorkerConns
	case has("(24: Too many open files)"):
		return CauseOpenFiles
	case has("limiting requests"):
		e.Zone = msgField(msg, "by zone \"")
		return CauseLimitReq
	case has("limiting connections"):
		e.Zone = msgField(msg, "by zone \"")
		return CauseLimitConn
	case has("client intended to send too large body"):
		return CauseBodyTooLarge
	case has("SSL_do_handshake() failed") || has("while SSL handshaking"):
		return CauseSSLHandshake
	case has("client prematurely closed connection") || has("client closed connection"):
		return CauseClientClosed
	case has("failed (2: No such file or directory)") && has("open()"):
		return CauseNotFound
	case has("signal 1 (SIGHUP) received") || has("reconfiguring"):
		return CauseReload
	case level == "emerg" || level == "alert" || level == "crit":
		e.Detail = emergDetail(msg)
		if level == "emerg" {
			return CauseEmerg
		}
		return CauseAlert
	case level == "error":
		return CauseOtherError
	}
	return ""
}

// emergDetail is the kind of a failed start or reload, from a fixed list.
func emergDetail(msg string) string {
	has := func(s string) bool { return strings.Contains(msg, s) }
	switch {
	case has("unknown directive"):
		return "unknown_directive"
	case has("host not found in upstream"):
		return "host_not_found"
	case has("bind() to"):
		return "bind_failed"
	case has("cannot load certificate") || has("PEM_read_bio") || has("SSL_CTX_use"):
		return "certificate"
	case has("unexpected") || has("is not terminated") || has("invalid number of arguments") || has("directive is not allowed"):
		return "syntax"
	case has("open()") && has("failed"):
		return "file"
	case has("still could not bind"):
		return "bind_failed"
	}
	return "other"
}
