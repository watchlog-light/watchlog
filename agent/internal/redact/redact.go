// SPDX-License-Identifier: AGPL-3.0-only

// Package redact removes credentials from health check commands, probe output and log lines
// before they leave the host (ADR-047), and email addresses from what a program wrote (ADR-345). It errs on the side of redacting too much;
// variable references such as $DB_PASSWORD are names, not secrets, and are kept.
package redact

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Mask replaces every redacted value.
const Mask = "***"

// value matches a secret value: up to whitespace, a quote or a separator. A value
// that is a shell variable reference ($X, ${X}) is matched by keep below instead.
const value = `[^\s'"&;,|]+`

// Each rule runs only when one of its hints occurs in the lower-cased text; most probe
// output contains none, which keeps redaction cheap (BenchmarkLine).
var rules = []struct {
	hints []string
	re    *regexp.Regexp
	repl  string
}{
	// Authorization-style headers: keep the scheme (Bearer, Basic, …), drop the credential.
	{[]string{"authorization"}, regexp.MustCompile(`(?i)\b((?:proxy-)?authorization\s*:\s*)((?:bearer|basic|token|digest|negotiate)\s+)?` + value), "${1}${2}" + Mask},
	{[]string{"api-key", "auth-token", "access-token"}, regexp.MustCompile(`(?i)\b((?:x-)?(?:api-key|auth-token|access-token)\s*:\s*)` + value), "${1}" + Mask},
	{[]string{"cookie"}, regexp.MustCompile(`(?i)\b(cookie\s*:\s*)[^'"]+`), "${1}" + Mask},
	// A URL whose user is an email address (smtp://jane@example.com:pass@mx.example.net).
	{[]string{"@"}, regexp.MustCompile(`(://)[^\s/'":@]+@[^\s/'":@]+:[^\s'"/@]+@`), "${1}" + Mask + ":" + Mask + "@"},
	// user:password@ in URLs (with or without a scheme); the user name stays.
	{[]string{"@"}, regexp.MustCompile(`((?:^|[\s'"=(/])[^\s'"/:@()]*):[^\s'"/@]+@`), "${1}:" + Mask + "@"},
	// curl/wget style -u user:pass, --user user:pass, --user=user:pass, -uuser:pass; a
	// quoted password may contain spaces. A value starting with "//" is a URL, not a password.
	{[]string{"-u"}, regexp.MustCompile(`((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=)?'[^\s':]+):[^']*'`), "${1}:" + Mask + "'"},
	{[]string{"-u"}, regexp.MustCompile(`((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=)?"[^\s":]+):[^"]*"`), "${1}:" + Mask + `"`},
	{[]string{"-u"}, regexp.MustCompile(`((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=)?[^\s'":/]+):[^\s'"/*][^\s'"]*`), "${1}:" + Mask},
	// mysql/mysqladmin -p<password> (attached form) and redis-cli -a <password>.
	{[]string{"mysql"}, regexp.MustCompile(`(\bmysql\w*\b[^|;&]*?\s-p)[^\s'"$|;&][^\s'"|;&]*`), "${1}" + Mask},
	{[]string{"redis-cli"}, regexp.MustCompile(`(\bredis-cli\b[^|;&]*?\s(?:-a|--pass)\s+)[^\s'"$|;&][^\s'"|;&]*`), "${1}" + Mask},
	// --password value / --password=value and similar flags.
	{[]string{"pass", "pwd", "secret", "token", "key"}, regexp.MustCompile(`(?i)((?:^|\s)--?(?:password|passwd|pass|pwd|secret|token|api-?key|access-?key|auth-token)(?:\s+|=))[^\s'"$-][^\s'"]*`), "${1}" + Mask},
	// key=value pairs in query strings and environment-style assignments.
	{[]string{"pass", "pwd", "secret", "token", "key", "credential"}, regexp.MustCompile(`(?i)\b([\w.-]*(?:password|passwd|pwd|secret|token|api_?key|apikey|access_?key|credential)[\w.-]*=)[^\s'"&;,|$][^\s'"&;,|]*`), "${1}" + Mask},
	// "key": "value" (JSON) and key: value (YAML, log fields), as container logs print
	// them (ADR-167); a quoted value may contain spaces. Variable references are kept.
	{[]string{"pass", "pwd", "secret", "token", "key", "credential"}, regexp.MustCompile(`(?i)("[\w.-]*(?:password|passwd|pwd|secret|token|api_?key|apikey|access_?key|credential)[\w.-]*"\s*:\s*")[^"$][^"]*`), "${1}" + Mask},
	{[]string{"pass", "pwd", "secret", "token", "key", "credential"}, regexp.MustCompile(`(?i)\b([\w.-]*(?:password|passwd|pwd|secret|token|api_?key|apikey|access_?key|credential)[\w.-]*:[ \t]*)[^\s'"&;,|${}\[\]][^\s'"&;,|]*`), "${1}" + Mask},
	// Well-known token formats.
	{[]string{"akia", "asia"}, regexp.MustCompile(`\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`), Mask},
	{[]string{"gh"}, regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{36,}\b`), Mask},
	{[]string{"xox"}, regexp.MustCompile(`\bxox[abprs]-[A-Za-z0-9-]{10,}`), Mask},
	{[]string{"eyj"}, regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`), Mask},
}

// Text redacts credentials in s.
func Text(s string) string {
	lower := strings.ToLower(s)
	for _, r := range rules {
		for _, h := range r.hints {
			if strings.Contains(lower, h) {
				s = r.re.ReplaceAllString(s, r.repl)
				lower = strings.ToLower(s)
				break
			}
		}
	}
	return s
}

// MaskedEmail replaces an email address: that there was one stays visible.
const MaskedEmail = Mask + "@" + Mask

// email finds what looks like an address: a local part, "@" (or %40, as in a URL) and a domain
// that ends in letters. What stands before it tells a connection's user in a URL
// (postgres://app@db.internal) from an address, so it is part of the match.
var email = regexp.MustCompile(`(://)?([\p{L}\p{N}](?:[\p{L}\p{N}._+'~-]*[\p{L}\p{N}_+~-])?)(?:@|%40)((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+)(xn--[a-zA-Z0-9-]+|\p{L}{2,24})`)

// unitSuffix are the endings of a systemd unit's name: postgresql@15-main.service is no address.
var unitSuffix = map[string]bool{
	"service": true, "socket": true, "timer": true, "target": true, "mount": true,
	"automount": true, "slice": true, "scope": true, "device": true, "path": true, "swap": true,
}

// version is a domain that is a version number: chart.js@4.4.1.min.js is a file.
var version = regexp.MustCompile(`^v?\d+\.\d+`)

// Emails masks the email addresses in s (ADR-345).
func Emails(s string) string {
	if !strings.Contains(s, "@") && !strings.Contains(s, "%40") {
		return s
	}
	return email.ReplaceAllStringFunc(s, func(m string) string {
		p := email.FindStringSubmatch(m)
		if p[1] != "" || unitSuffix[p[4]] || version.MatchString(p[3]) {
			return m
		}
		return MaskedEmail
	})
}

// Output redacts what a program wrote (a log line, a health check's output, an error): the
// credentials, and the email addresses. Names and IP addresses stay.
func Output(s string) string { return Emails(Text(s)) }

// maxInput bounds the work per string; the daemon keeps at most 4 KiB of probe output.
const maxInput = 8 << 10

// Line redacts s, folds it onto one line (control characters and runs of
// whitespace become one space) and truncates it to at most max bytes on a UTF-8
// boundary, ending in "…" when cut.
func Line(s string, max int) string { return line(s, max, Text) }

// OutputLine is Line for what a program wrote: email addresses are masked too.
func OutputLine(s string, max int) string { return line(s, max, Output) }

func line(s string, max int, clean func(string) string) string {
	if len(s) > maxInput {
		s = s[:maxInput]
	}
	s = strings.Join(strings.FieldsFunc(clean(s), func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}), " ")
	if len(s) <= max {
		return s
	}
	const ellipsis = "…"
	cut := max - len(ellipsis)
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return strings.TrimRight(s[:cut], " ") + ellipsis
}
