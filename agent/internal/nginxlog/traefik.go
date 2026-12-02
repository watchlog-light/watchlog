// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"strconv"
	"strings"
	"time"
)

// Traefik's access log (1.7): the same reader, aggregator and rules as Nginx's (ADR-251),
// with a parser for each of Traefik's two formats. Measured on 2.11 and 3.6:
//   - json: every field below. A request Traefik answered itself (no server up, a rate
//     limit, no route) has OriginStatus 0 and no ServiceName or ServiceAddr; 2.11 writes
//     ServiceURL as an object, so the server is read from ServiceAddr.
//   - common: Nginx's combined line, then the request count, the router, the server's URL
//     and the duration in whole milliseconds. It has no host, no service, no time spent in
//     the backend and no retries.
//
// RequestPath carries the query string: it is cut before anything else, as Nginx's is.
// Headers are never read but the User-Agent, which is only classified.

// traefikJSON reads accessLog.format=json.
type traefikJSON struct{ has Has }

// TraefikJSON returns the parser of Traefik's JSON access log.
func TraefikJSON() Parser {
	return &traefikJSON{has: Has{RequestTime: true, UpstreamTimes: true, UpstreamAddr: true, Scheme: true,
		ProxyHost: true, RequestLength: true, Time: true, Router: true, Retries: true, Host: true}}
}

func (p *traefikJSON) Name() string { return "traefik-json" }
func (p *traefikJSON) Has() Has     { return p.has }

func (p *traefikJSON) Parse(line string, r *Record) bool {
	r.reset()
	s := strings.TrimSpace(line)
	if len(s) < 2 || s[0] != '{' {
		return false
	}
	var addr string
	origin, originDur := -1, -1.0
	ok := scanJSON(s, func(k, v string) {
		switch k {
		case "ClientHost":
			r.Addr = v
		case "RequestMethod":
			r.Method = v
		case "RequestPath":
			r.Path = cutQuery(v)
		case "RequestProtocol":
			r.Proto = v
		case "RequestHost":
			r.Host = v
		case "RequestScheme":
			r.Scheme = v
		case "DownstreamStatus":
			if n, err := strconv.Atoi(v); err == nil && n >= 100 && n <= 999 {
				r.Status = n
			}
		case "DownstreamContentSize":
			if n, err := strconv.ParseInt(v, 10, 64); err == nil {
				r.BytesOut, r.HasBytesOut = n, true
			}
		case "RequestContentSize":
			if n, err := strconv.ParseInt(v, 10, 64); err == nil {
				r.BytesIn, r.HasBytesIn = n, true
			}
		case "Duration":
			if n, err := strconv.ParseFloat(v, 64); err == nil {
				r.ReqTime, r.HasReqTime = n/1e9, true
			}
		case "OriginDuration":
			if n, err := strconv.ParseFloat(v, 64); err == nil {
				originDur = n / 1e9
			}
		case "OriginStatus":
			if n, err := strconv.Atoi(v); err == nil {
				origin = n
			}
		case "RouterName":
			r.Router = v
		case "ServiceName":
			r.Upstream = v
		case "ServiceAddr":
			addr = v
		case "RetryAttempts":
			r.Retries, _ = strconv.Atoi(v)
		case "entryPointName":
			r.Entry = v
		case "TLSVersion":
			r.TLSProto = "TLSv" + v
		case "TLSCipher":
			r.TLSCipher = v
		case "request_User-Agent":
			r.UA = v
		case "StartUTC":
			if t, err := time.Parse(time.RFC3339Nano, v); err == nil {
				r.Time = t
			}
		}
	})
	if !ok || r.Status == 0 || r.Method == "" && r.Router == "" && r.Path == "" {
		return false
	}
	// Traefik's own JSON log lines have "level" and "msg" but no status: not a request.
	if origin <= 0 && addr == "" {
		r.NoOrigin = true
		return true
	}
	if addr != "" {
		r.Tries = append(r.Tries, Try{Addr: addr, Status: origin, Connect: -1, Header: -1, Response: originDur})
	}
	return true
}

// traefikCLF reads accessLog.format=common (Traefik's default).
type traefikCLF struct{}

// TraefikCLF returns the parser of Traefik's common access log.
func TraefikCLF() Parser { return traefikCLF{} }

func (traefikCLF) Name() string { return "traefik-common" }
func (traefikCLF) Has() Has {
	return Has{RequestTime: true, UpstreamAddr: true, Time: true, Router: true}
}

// Parse reads
// `addr - user [time] "GET /p HTTP/1.1" 200 365 "ref" "ua" 886 "router@file" "http://web2:80" 3ms`.
func (traefikCLF) Parse(line string, r *Record) bool {
	r.reset()
	s := line
	sp := strings.IndexByte(s, ' ')
	if sp <= 0 {
		return false
	}
	r.Addr = s[:sp]
	lb := strings.IndexByte(s, '[')
	rb := strings.IndexByte(s, ']')
	if lb < 0 || rb < lb {
		return false
	}
	t, ok := parseTimeLocal(s[lb+1 : rb])
	if !ok {
		return false
	}
	r.Time = t
	rest := s[rb+1:]
	q, rest, ok := quoted(rest)
	if !ok {
		return false
	}
	splitRequest(q, r)
	f := strings.Fields(rest)
	if len(f) < 2 {
		return false
	}
	n, err := strconv.Atoi(f[0])
	if err != nil || n < 100 || n > 999 {
		return false
	}
	r.Status = n
	if b, err := strconv.ParseInt(f[1], 10, 64); err == nil {
		r.BytesOut, r.HasBytesOut = b, true
	}
	// Past status and size: "referer" "ua" count "router" "url" Nms.
	rest = rest[strings.Index(rest, f[1])+len(f[1]):]
	if _, rest, ok = quoted(rest); !ok {
		return false
	}
	ua, rest, ok := quoted(rest)
	if !ok {
		return false
	}
	r.UA = ua
	rest = strings.TrimLeft(rest, " ")
	if i := strings.IndexByte(rest, ' '); i > 0 {
		if _, err := strconv.Atoi(rest[:i]); err != nil {
			return false
		}
		rest = rest[i:]
	} else {
		return false
	}
	router, rest, ok := quoted(rest)
	if !ok {
		return false
	}
	url, rest, ok := quoted(rest)
	if !ok {
		return false
	}
	d := strings.TrimSpace(rest)
	if !strings.HasSuffix(d, "ms") {
		return false
	}
	if x, err := strconv.ParseFloat(d[:len(d)-2], 64); err == nil {
		r.ReqTime, r.HasReqTime = x/1000, true
	}
	if router != "-" {
		r.Router = router
	}
	if url == "-" || url == "" {
		r.NoOrigin = true
		return true
	}
	if h := hostPort(url); h != "" {
		r.Tries = append(r.Tries, Try{Addr: h, Status: -1, Connect: -1, Header: -1, Response: -1})
	}
	return true
}

// quoted returns the first "…" of s (after spaces) and what follows it.
func quoted(s string) (string, string, bool) {
	s = strings.TrimLeft(s, " ")
	if len(s) == 0 || s[0] != '"' {
		return "", s, false
	}
	for i := 1; i < len(s); i++ {
		if s[i] == '\\' {
			i++
			continue
		}
		if s[i] == '"' {
			return s[1:i], s[i+1:], true
		}
	}
	return "", s, false
}

// DetectTraefik picks Traefik's parser for a sample of a stream's lines: Traefik writes
// its own log on the same output, so the share needed is of the lines that look like
// requests, not of all of them.
func DetectTraefik(lines []string) Parser {
	var r Record
	for _, c := range []Parser{TraefikJSON(), TraefikCLF()} {
		n := 0
		for _, l := range lines {
			if c.Parse(l, &r) {
				n++
			}
		}
		if n > 0 {
			return c
		}
	}
	return nil
}

// IsInternalRouter: Traefik's own routers (its API, dashboard, ping and metrics).
func IsInternalRouter(r string) bool { return strings.HasSuffix(r, "@internal") }

// IsOwnProbe: WatchLog's agent asks Traefik's /api/version at each scrape for its version.
// With the API open the router is api@internal; with it closed Traefik answers 404 with no
// router, so the line would count as a request from a host named by Traefik's own address.
func IsOwnProbe(r *Record) bool {
	return r.Router == "" && r.Method == "GET" && r.Path == "/api/version"
}
