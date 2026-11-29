// SPDX-License-Identifier: AGPL-3.0-only

package conf

import (
	"errors"
	"fmt"
	"strings"
)

// The tokenizer follows ngx_conf_read_token: words, quoted strings, ";", "{", "}"
// and "#" comments. It never interprets anything; the parser builds a tree.

type tokKind int

const (
	tWord tokKind = iota
	tSemi
	tOpen
	tClose
	tEOF
)

type token struct {
	kind tokKind
	text string
	line int
}

type lexer struct {
	src  []byte
	pos  int
	line int
}

func newLexer(src []byte) *lexer { return &lexer{src: src, line: 1} }

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\r' || c == '\n' }

func (l *lexer) next() (token, error) {
	for l.pos < len(l.src) {
		c := l.src[l.pos]
		switch {
		case c == '\n':
			l.line++
			l.pos++
		case isSpace(c):
			l.pos++
		case c == '#':
			for l.pos < len(l.src) && l.src[l.pos] != '\n' {
				l.pos++
			}
		case c == ';':
			l.pos++
			return token{kind: tSemi, line: l.line}, nil
		case c == '{':
			l.pos++
			return token{kind: tOpen, line: l.line}, nil
		case c == '}':
			l.pos++
			return token{kind: tClose, line: l.line}, nil
		case c == '"' || c == '\'':
			return l.quoted(c)
		default:
			return l.word()
		}
	}
	return token{kind: tEOF, line: l.line}, nil
}

// unescape applies Nginx's escapes: \" \' \\ \t \r \n; any other pair is kept as is.
func unescape(b *strings.Builder, next byte) {
	switch next {
	case '"', '\'', '\\':
		b.WriteByte(next)
	case 't':
		b.WriteByte('\t')
	case 'r':
		b.WriteByte('\r')
	case 'n':
		b.WriteByte('\n')
	default:
		b.WriteByte('\\')
		b.WriteByte(next)
	}
}

func (l *lexer) quoted(q byte) (token, error) {
	start := l.line
	l.pos++
	var b strings.Builder
	for l.pos < len(l.src) {
		c := l.src[l.pos]
		switch {
		case c == '\\' && l.pos+1 < len(l.src):
			if l.src[l.pos+1] == '\n' {
				l.line++
			}
			unescape(&b, l.src[l.pos+1])
			l.pos += 2
		case c == q:
			l.pos++
			return token{kind: tWord, text: b.String(), line: start}, nil
		default:
			if c == '\n' {
				l.line++
			}
			b.WriteByte(c)
			l.pos++
		}
	}
	return token{}, fmt.Errorf("line %d: unterminated quoted string", start)
}

func (l *lexer) word() (token, error) {
	start := l.line
	var b strings.Builder
	for l.pos < len(l.src) {
		c := l.src[l.pos]
		switch {
		case c == '\\' && l.pos+1 < len(l.src):
			unescape(&b, l.src[l.pos+1])
			l.pos += 2
		case c == '{' && b.Len() > 0 && strings.HasSuffix(b.String(), "$"):
			// ${var}: the braces belong to the variable.
			end := strings.IndexByte(string(l.src[l.pos:]), '}')
			if end < 0 {
				return token{}, fmt.Errorf("line %d: unterminated ${", start)
			}
			b.Write(l.src[l.pos : l.pos+end+1])
			l.pos += end + 1
		case isSpace(c) || c == ';' || c == '{' || c == '}':
			return token{kind: tWord, text: b.String(), line: start}, nil
		default:
			b.WriteByte(c)
			l.pos++
		}
	}
	return token{kind: tWord, text: b.String(), line: start}, nil
}

// skipRaw consumes a raw block (Lua code) after its "{" up to the matching "}".
// It counts braces outside strings, Lua comments and [[long strings]].
func (l *lexer) skipRaw() error {
	start := l.line
	depth := 1
	s := l.src
	for l.pos < len(s) {
		c := s[l.pos]
		switch {
		case c == '\n':
			l.line++
			l.pos++
		case c == '"' || c == '\'':
			l.pos++
			for l.pos < len(s) && s[l.pos] != c {
				if s[l.pos] == '\\' {
					l.pos++
				} else if s[l.pos] == '\n' {
					l.line++
				}
				l.pos++
			}
			l.pos++
		case c == '-' && l.pos+1 < len(s) && s[l.pos+1] == '-':
			if l.pos+3 < len(s) && s[l.pos+2] == '[' && s[l.pos+3] == '[' {
				l.pos += 2
				l.skipLong()
				continue
			}
			for l.pos < len(s) && s[l.pos] != '\n' {
				l.pos++
			}
		case c == '[' && l.pos+1 < len(s) && s[l.pos+1] == '[':
			l.skipLong()
		case c == '{':
			depth++
			l.pos++
		case c == '}':
			depth--
			l.pos++
			if depth == 0 {
				return nil
			}
		default:
			l.pos++
		}
	}
	return fmt.Errorf("line %d: unterminated block", start)
}

// skipLong skips a Lua [[ ... ]] string; l.pos is at the first "[".
func (l *lexer) skipLong() {
	l.pos += 2
	for l.pos+1 < len(l.src) {
		if l.src[l.pos] == ']' && l.src[l.pos+1] == ']' {
			l.pos += 2
			return
		}
		if l.src[l.pos] == '\n' {
			l.line++
		}
		l.pos++
	}
	l.pos = len(l.src)
}

// directive is one parsed statement; block is non-nil for "name args { ... }".
type directive struct {
	name  string
	args  []string
	block []*directive
	file  string
	line  int
}

var errUnbalanced = errors.New("unexpected }")

// rawBlock reports directives whose block holds code, not directives.
func rawBlock(name string) bool {
	return strings.HasSuffix(name, "_by_lua_block") || strings.HasSuffix(name, "_lua_block") ||
		name == "perl_block" || strings.HasSuffix(name, "_by_njs_block")
}
