// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The formats WatchLog knows without reading a configuration (Kubernetes, ADR-251).
const (
	// Combined is Nginx's built-in format.
	Combined = `$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent"`
	// Ingress is ingress-nginx's default (log-format-upstream, controller 1.x).
	Ingress = `$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" $request_length $request_time [$proxy_upstream_name] [$proxy_alternative_upstream_name] $upstream_addr $upstream_response_length $upstream_response_time $upstream_status $req_id`
	// Recommended is the line the Connection tab offers: combined, then key=value pairs.
	Recommended = `$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" rt=$request_time uct=$upstream_connect_time uht=$upstream_header_time urt=$upstream_response_time ua="$upstream_addr" us="$upstream_status" cs=$upstream_cache_status sn="$server_name" rl=$request_length bs=$bytes_sent scheme=$scheme tls=$ssl_protocol uh="$proxy_host"`
)

// RecommendedLine is the configuration the Connection tab shows.
const RecommendedLine = `log_format watchlog '$remote_addr - $remote_user [$time_local] "$request" '
                    '$status $body_bytes_sent "$http_referer" "$http_user_agent" '
                    'rt=$request_time uct=$upstream_connect_time uht=$upstream_header_time '
                    'urt=$upstream_response_time ua="$upstream_addr" us="$upstream_status" '
                    'cs=$upstream_cache_status sn="$server_name" rl=$request_length '
                    'bs=$bytes_sent scheme=$scheme tls=$ssl_protocol uh="$proxy_host"';`

// Parser parses one access-log line into a Record.
type Parser interface {
	Parse(line string, r *Record) bool
	Has() Has
	Name() string
}

// field is what a variable fills.
type field uint8

const (
	fSkip field = iota
	fAddr
	fTimeLocal
	fTimeISO
	fMsec
	fRequest
	fMethod
	fURI
	fProto
	fStatus
	fBodyBytes
	fBytesSent
	fReqLen
	fReqTime
	fUpAddr
	fUpStatus
	fUpConnect
	fUpHeader
	fUpResponse
	fCache
	fServerName
	fHost
	fScheme
	fTLSProto
	fTLSCipher
	fUA
	fProxyHost
)

// vars maps Nginx's variable names to fields. Anything else (cookies, headers,
// $request_body, $args…) is skipped: the parser has nowhere to put it.
var vars = map[string]field{
	"remote_addr": fAddr, "time_local": fTimeLocal, "time_iso8601": fTimeISO, "msec": fMsec,
	"request": fRequest, "request_method": fMethod, "request_uri": fURI, "uri": fURI,
	"document_uri": fURI, "server_protocol": fProto, "status": fStatus,
	"body_bytes_sent": fBodyBytes, "bytes_sent": fBytesSent, "request_length": fReqLen,
	"request_time": fReqTime, "upstream_addr": fUpAddr, "upstream_status": fUpStatus,
	"upstream_connect_time": fUpConnect, "upstream_header_time": fUpHeader,
	"upstream_response_time": fUpResponse, "upstream_cache_status": fCache,
	"server_name": fServerName, "host": fHost, "http_host": fHost, "scheme": fScheme,
	"ssl_protocol": fTLSProto, "ssl_cipher": fTLSCipher, "http_user_agent": fUA,
	"proxy_host": fProxyHost, "proxy_upstream_name": fProxyHost,
}

// shortKeys are the key=value names of the recommended format, read after a combined
// prefix whatever their order (and the long names, for formats written by hand).
var shortKeys = map[string]field{
	"rt": fReqTime, "uct": fUpConnect, "uht": fUpHeader, "urt": fUpResponse, "ua": fUpAddr,
	"us": fUpStatus, "cs": fCache, "sn": fServerName, "rl": fReqLen, "bs": fBytesSent,
	"scheme": fScheme, "tls": fTLSProto, "cipher": fTLSCipher, "uh": fProxyHost,
}

func fieldOfKey(k string) field {
	if f, ok := shortKeys[k]; ok {
		return f
	}
	if f, ok := vars[k]; ok && f != fAddr && f != fUA && f != fRequest {
		return f
	}
	return fSkip
}

// listField: values that are lists, one per upstream try ("a, b : c").
func listField(f field) bool {
	return f == fUpAddr || f == fUpStatus || f == fUpConnect || f == fUpHeader || f == fUpResponse
}

type token struct {
	lit string
	f   field
	v   bool // a variable
}

// textParser is a compiled log_format.
type textParser struct {
	name string
	toks []token
	has  Has
	// kv: after the tokens, read key=value pairs (the combined family).
	kv bool
	// up holds the list fields between Parse calls.
	up upLists
}

type upLists struct{ addr, status, connect, header, response string }

var varRe = regexp.MustCompile(`\$\{?([a-zA-Z0-9_]+)\}?`)

// Compile builds a parser from a log_format's text (the quoted parts joined, escape=json
// formats included). JSON formats get the JSON parser.
func Compile(name, format string) Parser {
	if strings.HasPrefix(strings.TrimSpace(format), "{") {
		return compileJSON(name, format)
	}
	p := &textParser{name: name}
	last := 0
	for _, m := range varRe.FindAllStringSubmatchIndex(format, -1) {
		if m[0] > last {
			p.toks = append(p.toks, token{lit: format[last:m[0]]})
		}
		f := vars[format[m[2]:m[3]]]
		p.toks = append(p.toks, token{f: f, v: true})
		p.has.mark(f)
		last = m[1]
	}
	if last < len(format) {
		p.toks = append(p.toks, token{lit: format[last:]})
	}
	return p
}

// CombinedKV parses the combined family: combined or main, then any key=value pairs
// (the recommended format, and hand-written ones like it), in any order.
func CombinedKV() Parser {
	p := Compile("combined", Combined).(*textParser)
	p.kv = true
	return p
}

func (h *Has) mark(f field) {
	switch f {
	case fReqTime:
		h.RequestTime = true
	case fUpConnect, fUpHeader, fUpResponse:
		h.UpstreamTimes = true
	case fUpAddr:
		h.UpstreamAddr = true
	case fCache:
		h.CacheStatus = true
	case fServerName:
		h.ServerName = true
	case fReqLen:
		h.RequestLength = true
	case fTLSProto:
		h.TLS = true
	case fScheme:
		h.Scheme = true
	case fProxyHost:
		h.ProxyHost = true
	case fTimeLocal, fTimeISO, fMsec:
		h.Time = true
	}
}

func (p *textParser) Name() string { return p.name }

// Has implements Parser. For the combined family it is what the last lines carried.
func (p *textParser) Has() Has { return p.has }

func (p *textParser) Parse(line string, r *Record) bool {
	r.reset()
	p.up = upLists{}
	rest := line
	toks := p.toks
	for i := 0; i < len(toks); i++ {
		t := toks[i]
		if !t.v {
			if !strings.HasPrefix(rest, t.lit) {
				return false
			}
			rest = rest[len(t.lit):]
			continue
		}
		var val string
		if i+1 < len(toks) && !toks[i+1].v {
			next := toks[i+1].lit
			// The last token of the combined family: its value ends at the closing quote
			// when key=value pairs follow.
			j := strings.Index(rest, next)
			if j < 0 {
				if i+2 == len(toks) && strings.TrimSpace(next) == "" {
					j = len(rest)
				} else {
					return false
				}
			}
			if listField(t.f) || strings.TrimSpace(next) == "" {
				for j > 0 && j < len(rest) && (rest[j-1] == ',' || strings.HasPrefix(rest[j:], " : ")) {
					k := strings.Index(rest[j+1:], next)
					if k < 0 {
						break
					}
					// Skip the separator itself (", " or " : ").
					if strings.HasPrefix(rest[j:], " : ") {
						k = strings.Index(rest[j+3:], next)
						if k < 0 {
							break
						}
						j = j + 3 + k
						continue
					}
					j = j + 1 + k
				}
			}
			val = rest[:j]
			rest = rest[j:]
		} else if i+1 < len(toks) {
			// Two variables with nothing between them: can't be split; skip the first.
			continue
		} else {
			val = rest
			if p.kv {
				if j := strings.IndexByte(rest, ' '); j >= 0 {
					val = rest[:j]
				}
			}
			rest = rest[len(val):]
		}
		if !p.set(t.f, val, r) {
			return false
		}
	}
	if p.kv && rest != "" {
		p.readKV(rest, r)
	}
	p.finish(r)
	return r.Status > 0
}

// readKV reads ` key=value` and ` key="value"` pairs.
func (p *textParser) readKV(s string, r *Record) {
	for s != "" {
		s = strings.TrimLeft(s, " ")
		eq := strings.IndexByte(s, '=')
		sp := strings.IndexByte(s, ' ')
		if eq <= 0 || (sp >= 0 && sp < eq) {
			// A bare word ("$http_x_forwarded_for" of main): skip it, quoted or not.
			if strings.HasPrefix(s, `"`) {
				if e := strings.IndexByte(s[1:], '"'); e >= 0 {
					s = s[e+2:]
					continue
				}
				return
			}
			if sp < 0 {
				return
			}
			s = s[sp:]
			continue
		}
		key := s[:eq]
		s = s[eq+1:]
		var val string
		if strings.HasPrefix(s, `"`) {
			e := strings.IndexByte(s[1:], '"')
			if e < 0 {
				return
			}
			val, s = s[1:e+1], s[e+2:]
		} else {
			// A list value ("2.000, 1.209") runs while a comma ends the word.
			e := 0
			for {
				k := strings.IndexByte(s[e:], ' ')
				if k < 0 {
					e = len(s)
					break
				}
				e += k
				if e > 0 && s[e-1] == ',' || strings.HasPrefix(s[e:], " : ") {
					e++
					if strings.HasPrefix(s[e-1:], " : ") {
						e += 2
					}
					continue
				}
				break
			}
			val, s = s[:e], s[e:]
		}
		f := fieldOfKey(key)
		if f != fSkip {
			p.has.mark(f)
			p.set(f, val, r)
		}
	}
}

// set stores one value. It reports false only for a field that must be valid.
func (p *textParser) set(f field, v string, r *Record) bool {
	return setField(f, v, r, &p.up)
}

func setField(f field, v string, r *Record, up *upLists) bool {
	switch f {
	case fAddr:
		r.Addr = v
	case fTimeLocal:
		t, ok := parseTimeLocal(v)
		if ok {
			r.Time = t
		}
	case fTimeISO:
		if t, err := time.Parse(time.RFC3339, v); err == nil {
			r.Time = t
		}
	case fMsec:
		if x, err := strconv.ParseFloat(v, 64); err == nil {
			r.Time = time.UnixMilli(int64(x * 1000))
		}
	case fRequest:
		splitRequest(v, r)
	case fMethod:
		r.Method = v
	case fURI:
		r.Path = cutQuery(v)
	case fProto:
		r.Proto = v
	case fStatus:
		n, err := strconv.Atoi(v)
		if err != nil || n < 100 || n > 999 {
			return false
		}
		r.Status = n
	case fBodyBytes, fBytesSent:
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			// $bytes_sent (headers included) wins over $body_bytes_sent when both are there.
			if f == fBytesSent || !r.HasBytesOut {
				r.BytesOut, r.HasBytesOut = n, true
			}
		}
	case fReqLen:
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			r.BytesIn, r.HasBytesIn = n, true
		}
	case fReqTime:
		if x, err := strconv.ParseFloat(v, 64); err == nil {
			r.ReqTime, r.HasReqTime = x, true
		}
	case fUpAddr:
		up.addr = v
	case fUpStatus:
		up.status = v
	case fUpConnect:
		up.connect = v
	case fUpHeader:
		up.header = v
	case fUpResponse:
		up.response = v
	case fCache:
		if v != "-" {
			r.Cache = v
		}
	case fServerName:
		r.Site = v
	case fHost:
		r.Host = v
	case fScheme:
		r.Scheme = v
	case fTLSProto:
		if v != "-" {
			r.TLSProto = v
		}
	case fTLSCipher:
		if v != "-" {
			r.TLSCipher = v
		}
	case fUA:
		r.UA = v
	case fProxyHost:
		if v != "-" && v != "" {
			r.Upstream = v
		}
	}
	return true
}

func (p *textParser) finish(r *Record) { finishTries(&p.up, r) }

// finishTries splits the upstream lists into tries. Groups (" : ", an internal redirect)
// are read as one list: each address is a try.
func finishTries(up *upLists, r *Record) {
	if up.addr == "" || up.addr == "-" {
		return
	}
	addrs := splitList(up.addr)
	st := splitList(up.status)
	ct := splitList(up.connect)
	ht := splitList(up.header)
	rt := splitList(up.response)
	for i, a := range addrs {
		if a == "-" || a == "" {
			continue
		}
		t := Try{Addr: a, Connect: -1, Header: -1, Response: -1}
		if i < len(st) {
			t.Status, _ = strconv.Atoi(st[i])
		}
		t.Connect = num(ct, i)
		t.Header = num(ht, i)
		t.Response = num(rt, i)
		r.Tries = append(r.Tries, t)
	}
}

func num(l []string, i int) float64 {
	if i >= len(l) {
		return -1
	}
	x, err := strconv.ParseFloat(l[i], 64)
	if err != nil {
		return -1
	}
	return x
}

// splitList splits "a, b : c" into [a b c].
func splitList(s string) []string {
	if s == "" {
		return nil
	}
	s = strings.ReplaceAll(s, " : ", ", ")
	parts := strings.Split(s, ",")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return parts
}

// splitRequest reads "GET /path?q HTTP/1.1". A target that isn't a path (a scanner's
// junk, a TLS handshake on a plain port) keeps an empty path: the pattern says invalid.
func splitRequest(v string, r *Record) {
	sp := strings.IndexByte(v, ' ')
	if sp <= 0 {
		r.Method = ""
		return
	}
	r.Method = v[:sp]
	target := v[sp+1:]
	if e := strings.LastIndexByte(target, ' '); e >= 0 && strings.HasPrefix(target[e+1:], "HTTP/") {
		r.Proto = target[e+1:]
		target = target[:e]
	}
	target = cutQuery(target)
	// An absolute URI (a proxy request): keep the path only.
	if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
		rest := target[strings.Index(target, "//")+2:]
		if k := strings.IndexByte(rest, '/'); k >= 0 {
			target = rest[k:]
		} else {
			target = "/"
		}
	}
	r.Path = target
}

// cutQuery drops everything from the first '?' or '#'.
func cutQuery(s string) string {
	if i := strings.IndexAny(s, "?#"); i >= 0 {
		return s[:i]
	}
	return s
}

var months = map[string]time.Month{"Jan": 1, "Feb": 2, "Mar": 3, "Apr": 4, "May": 5, "Jun": 6,
	"Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12}

// parseTimeLocal reads "29/Nov/2026:09:07:26 +0000" without time.Parse's cost.
func parseTimeLocal(s string) (time.Time, bool) {
	if len(s) != 26 || s[2] != '/' || s[6] != '/' || s[11] != ':' || s[20] != ' ' {
		return time.Time{}, false
	}
	d := atoi2(s[0:2])
	mo, ok := months[s[3:6]]
	y := atoi2(s[7:9])*100 + atoi2(s[9:11])
	h, mi, se := atoi2(s[12:14]), atoi2(s[15:17]), atoi2(s[18:20])
	oh, om := atoi2(s[22:24]), atoi2(s[24:26])
	if !ok || d < 0 || y < 0 || h < 0 || mi < 0 || se < 0 || oh < 0 || om < 0 {
		return time.Time{}, false
	}
	off := oh*3600 + om*60
	if s[21] == '-' {
		off = -off
	}
	t := time.Date(y, mo, d, h, mi, se, 0, time.UTC).Add(-time.Duration(off) * time.Second)
	return t, true
}

// Offset returns the UTC offset in seconds that a $time_local value carries.
func Offset(s string) (int, bool) {
	if len(s) != 26 {
		return 0, false
	}
	oh, om := atoi2(s[22:24]), atoi2(s[24:26])
	if oh < 0 || om < 0 {
		return 0, false
	}
	off := oh*3600 + om*60
	if s[21] == '-' {
		off = -off
	}
	return off, true
}

func atoi2(s string) int {
	if len(s) != 2 || s[0] < '0' || s[0] > '9' || s[1] < '0' || s[1] > '9' {
		return -1
	}
	return int(s[0]-'0')*10 + int(s[1]-'0')
}
