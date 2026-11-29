// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"strings"
)

// URL patterns (ADR-251): the query string is already gone (cutQuery); each path segment
// that looks like an identifier becomes a placeholder, and a position under one prefix
// that keeps taking new values (user names, slugs) becomes {name} once it has had more
// than NameLimit of them. At most MaxSegments segments are kept.
const (
	MaxSegments = 6
	NameLimit   = 50
	// learnLimit bounds the prefixes the learner remembers.
	learnLimit = 2000
)

// Patterns reduces paths; it remembers, per prefix, the distinct values seen at the
// next position (bounded), so that a position of names collapses to {name}.
type Patterns struct {
	seen      map[string]map[string]struct{}
	collapsed map[string]bool
}

// NewPatterns returns an empty reducer.
func NewPatterns() *Patterns {
	return &Patterns{seen: map[string]map[string]struct{}{}, collapsed: map[string]bool{}}
}

// Of returns the pattern of a path ("/orders/{id}"); "(invalid)" for a target that
// isn't a path.
func (p *Patterns) Of(path string) string {
	if path == "" || path[0] != '/' {
		return "(invalid)"
	}
	if path == "/" {
		return "/"
	}
	var b strings.Builder
	b.Grow(len(path))
	rest := path[1:]
	n := 0
	for {
		var seg string
		i := strings.IndexByte(rest, '/')
		if i < 0 {
			seg, rest = rest, ""
		} else {
			seg, rest = rest[:i], rest[i+1:]
		}
		if n == MaxSegments {
			b.WriteString("/…")
			break
		}
		prefix := b.String()
		b.WriteByte('/')
		ph := Placeholder(seg)
		switch {
		case ph != "":
			b.WriteString(ph)
		case p.collapsed[prefix]:
			b.WriteString("{name}")
		default:
			if p.learn(prefix, seg) {
				b.WriteString("{name}")
			} else {
				b.WriteString(cleanSeg(seg))
			}
		}
		n++
		if i < 0 {
			break
		}
		if rest == "" {
			b.WriteByte('/')
			break
		}
	}
	return b.String()
}

// learn records seg under prefix and reports whether the position is now a name.
func (p *Patterns) learn(prefix, seg string) bool {
	m := p.seen[prefix]
	if m == nil {
		if len(p.seen) >= learnLimit {
			return false
		}
		m = map[string]struct{}{}
		p.seen[prefix] = m
	}
	if _, ok := m[seg]; ok {
		return false
	}
	if len(m) >= NameLimit {
		p.collapsed[prefix] = true
		delete(p.seen, prefix)
		return true
	}
	m[strings.Clone(seg)] = struct{}{}
	return false
}

// cleanSeg keeps a segment readable and bounded.
func cleanSeg(s string) string {
	if len(s) > 48 {
		return "{long}"
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] >= 0x7f {
			return "{name}"
		}
	}
	return s
}

// Placeholder says what an identifier-like segment becomes, or "" to keep it.
func Placeholder(s string) string {
	if s == "" {
		return ""
	}
	if strings.IndexByte(s, '@') > 0 && strings.IndexByte(s, '.') > 0 {
		return "{email}"
	}
	// A file keeps its extension: /assets/app.3f9a2c71.js → /assets/{file}.js
	if dot := strings.LastIndexByte(s, '.'); dot > 0 && dot < len(s)-1 && len(s)-dot <= 6 {
		base, ext := s[:dot], s[dot:]
		if !staticExt[strings.ToLower(ext[1:])] {
			return ""
		}
		if Placeholder(base) != "" || strings.ContainsAny(base, ".-_") && hasDigit(base) {
			return "{file}" + ext
		}
		return ""
	}
	switch {
	case isDigits(s):
		return "{id}"
	case isUUID(s):
		return "{uuid}"
	case strings.IndexByte(s, '@') > 0 && strings.IndexByte(s, '.') > 0:
		return "{email}"
	case isDate(s):
		return "{date}"
	case len(s) >= 16 && isHex(s):
		return "{hash}"
	case len(s) >= 16 && tokenLike(s):
		return "{token}"
	case len(s) >= 6 && mixedID(s):
		return "{id}"
	}
	return ""
}

func isDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') && (c < 'A' || c > 'F') {
			return false
		}
	}
	return true
}

func isUUID(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i := 0; i < 36; i++ {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if s[i] != '-' {
				return false
			}
		} else if !isHex(s[i : i+1]) {
			return false
		}
	}
	return true
}

// isDate: 2026-11-29 or 20261129.
func isDate(s string) bool {
	if len(s) == 10 && s[4] == '-' && s[7] == '-' {
		return isDigits(s[:4]) && isDigits(s[5:7]) && isDigits(s[8:])
	}
	return false
}

func allLetters(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && (c < '0' || c > '9') {
			return false
		}
	}
	return s != ""
}

func hasDigit(s string) bool { return strings.ContainsAny(s, "0123456789") }

// tokenLike: base64url-ish runs with digits and both cases, no word separators.
func tokenLike(s string) bool {
	digits, upper, lower := 0, 0, 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= '0' && c <= '9':
			digits++
		case c >= 'A' && c <= 'Z':
			upper++
		case c >= 'a' && c <= 'z':
			lower++
		case c == '_' || c == '-' || c == '=' || c == '~':
		default:
			return false
		}
	}
	return digits > 0 && (upper > 0 || lower > 0)
}

// mixedID: a short id with letters and at least as many digits ("a7f3k9", "INV-20391").
func mixedID(s string) bool {
	digits, letters := 0, 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= '0' && c <= '9':
			digits++
		case c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z':
			letters++
		case c == '-' || c == '_':
		default:
			return false
		}
	}
	return digits >= 3 && digits >= letters
}

// staticExt are the extensions of built assets whose names carry a hash.
var staticExt = map[string]bool{"js": true, "mjs": true, "css": true, "map": true, "png": true,
	"jpg": true, "jpeg": true, "gif": true, "svg": true, "webp": true, "avif": true, "ico": true,
	"woff": true, "woff2": true, "ttf": true, "otf": true, "json": true, "txt": true, "html": true,
	"xml": true, "pdf": true, "zip": true, "gz": true, "mp4": true, "webm": true, "mp3": true, "wasm": true}
