// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"regexp"
	"strings"
)

// jsonParser reads a flat JSON object per line (log_format … escape=json '{…}'). Keys
// map to fields through the format's template ("status": $status), or, without a
// configuration, by name (a key that is a variable's name, or a common alias).
type jsonParser struct {
	name string
	keys map[string]field
	has  Has
	// auto: keys are learned by name, not from a template.
	auto bool
	up   upLists
}

var jsonPairRe = regexp.MustCompile(`"([^"\\]+)"\s*:\s*"?\$\{?([a-zA-Z0-9_]+)\}?`)

func compileJSON(name, format string) Parser {
	p := &jsonParser{name: name, keys: map[string]field{}}
	for _, m := range jsonPairRe.FindAllStringSubmatch(format, -1) {
		if f, ok := vars[m[2]]; ok {
			p.keys[m[1]] = f
			p.has.mark(f)
		} else {
			p.keys[m[1]] = fSkip
		}
	}
	return p
}

// jsonAliases are keys seen in JSON formats people write, by what they hold.
var jsonAliases = map[string]field{
	"time": fTimeISO, "@timestamp": fTimeISO, "timestamp": fTimeISO,
	"method": fMethod, "uri": fURI, "path": fURI, "protocol": fProto,
	"user_agent": fUA, "useragent": fUA, "client": fAddr, "client_ip": fAddr, "remote_ip": fAddr,
	"bytes_out": fBytesSent, "bytes_in": fReqLen, "duration": fReqTime, "server": fServerName,
	"vhost": fServerName, "cache": fCache, "upstream": fUpAddr,
}

// JSONAuto reads JSON lines whose keys are Nginx's variable names (Kubernetes, where
// the format isn't read from a configuration).
func JSONAuto() Parser {
	return &jsonParser{name: "json", keys: map[string]field{}, auto: true}
}

func (p *jsonParser) Name() string { return p.name }
func (p *jsonParser) Has() Has     { return p.has }

func (p *jsonParser) field(k string) field {
	if f, ok := p.keys[k]; ok {
		return f
	}
	if !p.auto {
		return fSkip
	}
	f, ok := vars[k]
	if !ok {
		f = jsonAliases[k]
	}
	p.keys[k] = f
	p.has.mark(f)
	return f
}

func (p *jsonParser) Parse(line string, r *Record) bool {
	r.reset()
	p.up = upLists{}
	s := strings.TrimSpace(line)
	if len(s) < 2 || s[0] != '{' {
		return false
	}
	ok := scanJSON(s, func(k, v string) {
		f := p.field(k)
		if f == fSkip {
			return
		}
		// A JSON format may carry "time":"$time_local".
		if f == fTimeISO && len(v) == 26 && v[2] == '/' {
			f = fTimeLocal
		}
		setField(f, v, r, &p.up)
	})
	if !ok {
		return false
	}
	finishTries(&p.up, r)
	return r.Status > 0
}

// scanJSON walks a flat object, calling fn for each key with a string, number, bool or
// null value (nested values are skipped). Escapes are decoded only where present.
func scanJSON(s string, fn func(k, v string)) bool {
	i := 1
	n := len(s)
	skip := func() {
		for i < n && (s[i] == ' ' || s[i] == '\t' || s[i] == ',' || s[i] == '\n' || s[i] == '\r') {
			i++
		}
	}
	str := func() (string, bool) {
		if i >= n || s[i] != '"' {
			return "", false
		}
		i++
		start := i
		esc := false
		for i < n {
			c := s[i]
			if c == '\\' {
				esc = true
				i += 2
				continue
			}
			if c == '"' {
				v := s[start:i]
				i++
				if esc {
					v = unescape(v)
				}
				return v, true
			}
			i++
		}
		return "", false
	}
	for {
		skip()
		if i >= n {
			return false
		}
		if s[i] == '}' {
			return true
		}
		k, ok := str()
		if !ok {
			return false
		}
		for i < n && (s[i] == ' ' || s[i] == ':') {
			i++
		}
		if i >= n {
			return false
		}
		switch s[i] {
		case '"':
			v, ok := str()
			if !ok {
				return false
			}
			fn(k, v)
		case '{', '[':
			depth := 0
			for i < n {
				if s[i] == '{' || s[i] == '[' {
					depth++
				} else if s[i] == '}' || s[i] == ']' {
					depth--
					if depth == 0 {
						i++
						break
					}
				} else if s[i] == '"' {
					if _, ok := str(); !ok {
						return false
					}
					continue
				}
				i++
			}
		default:
			start := i
			for i < n && s[i] != ',' && s[i] != '}' && s[i] != ' ' {
				i++
			}
			fn(k, s[start:i])
		}
	}
}

func unescape(v string) string {
	var b strings.Builder
	for i := 0; i < len(v); i++ {
		c := v[i]
		if c != '\\' || i+1 >= len(v) {
			b.WriteByte(c)
			continue
		}
		i++
		switch v[i] {
		case 'n':
			b.WriteByte('\n')
		case 't':
			b.WriteByte('\t')
		case 'u':
			// \u00XX from escape=json; anything wider is kept as '?'.
			if i+4 < len(v) && v[i+1:i+3] == "00" {
				hi, lo := hexv(v[i+3]), hexv(v[i+4])
				if hi >= 0 && lo >= 0 {
					b.WriteByte(byte(hi<<4 | lo)) //nolint:gosec // hi and lo are 0-15
					i += 4
					continue
				}
			}
			b.WriteByte('?')
		default:
			b.WriteByte(v[i])
		}
	}
	return b.String()
}

func hexv(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

// Detect picks a parser for lines whose format isn't known from a configuration: the
// one that reads most of a sample (at least 80 %). Ingress-nginx's format is tried
// before combined, which would also read its first fields.
func Detect(lines []string) (Parser, int) {
	cands := []Parser{JSONAuto(), Compile("ingress-nginx", Ingress), CombinedKV()}
	var r Record
	best, bestN := Parser(nil), 0
	for _, c := range cands {
		n := 0
		for _, l := range lines {
			if c.Parse(l, &r) {
				n++
			}
		}
		if n > bestN {
			best, bestN = c, n
		}
	}
	if best == nil || bestN*5 < len(lines)*4 {
		return nil, bestN
	}
	return best, bestN
}
