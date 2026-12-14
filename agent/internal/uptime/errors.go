// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// classifyErr names a failure's kind and words. Errors of Go's HTTP client can quote what the
// server sent (a malformed status line); quoted parts are dropped, so nothing the server
// wrote reaches the line.
func classifyErr(err error, timeout time.Duration) (string, string) {
	var ce *checkError
	if errors.As(err, &ce) {
		return ce.kind, ce.msg
	}
	if isTimeout(err) {
		return ErrTimeout, timeoutLine(timeout)
	}
	switch {
	case errors.Is(err, context.Canceled):
		return ErrOther, "the check was cancelled"
	case errors.Is(err, syscall.ECONNREFUSED):
		return ErrRefused, "connection refused"
	case errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.ECONNABORTED), errors.Is(err, syscall.EPIPE):
		return ErrReset, "connection reset"
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return ErrReset, "the server closed the connection without a reply"
	case errors.Is(err, syscall.ENETUNREACH):
		return ErrOther, "network unreachable"
	case errors.Is(err, syscall.EHOSTUNREACH):
		return ErrOther, "host unreachable"
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "server response headers exceeded"):
		return ErrHeaders, "the response headers are over 64 KB"
	case strings.Contains(msg, "malformed HTTP"), strings.Contains(msg, "transport connection broken"):
		return ErrOther, "the reply is not HTTP"
	}
	return ErrOther, scrub(msg)
}

func isTimeout(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded) {
		return true
	}
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

var quoted = regexp.MustCompile(`"[^"]*"`)

// scrub drops quoted parts of an error line (what a server sent) and Go's package prefixes.
func scrub(msg string) string {
	msg = quoted.ReplaceAllString(msg, `"…"`)
	msg = strings.TrimPrefix(msg, "net/http: ")
	return msg
}
