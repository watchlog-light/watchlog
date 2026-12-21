// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"math"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// Caps (ADR-251): everything past them is summed as "other".
const (
	MaxSites       = 20
	MaxPatterns    = 100
	MaxUpstreams   = 20
	MaxServers     = 50
	MaxClients     = 50
	MaxCachePat    = 20
	MaxCiphers     = 10
	MaxErrorSeries = 300
	// MaxRouters caps Traefik's routers (1.7).
	MaxRouters = 50
	// clientMap bounds the addresses tracked per site and hour (exact counts below it).
	clientMap = 1000
	// rerankEvery: how often the top lists may swap a key in.
	rerankEvery = 10 * time.Minute
)

// Client address settings (the org's Privacy setting, sent in the heartbeat's answer).
const (
	ClientsOn      = "on"
	ClientsShorten = "shorten"
	ClientsOff     = "off"
)

// Latency buckets of the site and upstream histograms (seconds).
var buckets = [...]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60}

var bucketLabels = func() []string {
	out := make([]string, len(buckets)+1)
	for i, b := range buckets {
		out[i] = strconv.FormatFloat(b, 'f', -1, 64)
	}
	out[len(buckets)] = "+Inf"
	return out
}()

// ctr is one cumulative series.
type ctr struct {
	name   string
	labels []string
	v      float64
}

// Agg turns records and error lines into series, one snapshot per interval of log time
// (each sample carries its interval's end as timestamp, so replayed or late lines land
// at their own time). It is not safe for concurrent use.
type Agg struct {
	Interval time.Duration
	// UpstreamOf names an upstream from a server address when the line doesn't
	// ($proxy_host missing): the configuration's upstream blocks. Optional.
	UpstreamOf func(addr string) string
	// Clients is ClientsOn, ClientsShorten or ClientsOff.
	Clients string

	ctrs     map[string]*ctr
	hists    map[string]*histo
	uaCache  map[string][2]string
	key      []byte
	patterns *Patterns
	sites    *topSet
	pats     *topSet
	ups      *topSet
	servers  *topSet
	cachePat *topSet
	ciphers  *topSet
	errN     int

	// This interval's gauges.
	patLat  map[[2]string]*sketch
	patMax  map[[2]string]float64
	srvLat  map[[2]string]*sketch
	clients map[string]*siteClients // by site, this hour
	hour    int64

	cur      int64 // the open interval (unix seconds / interval)
	lastRank time.Time
	out      []metrics.Sample
	// Format is what the last parsed lines carried.
	Has Has

	// Traefik (1.7): the same series named watchlog_traefik_*, plus its routers. A request
	// Traefik answered itself still counts for its service (learned from the router's
	// earlier lines), so a service with no server up shows on the flow.
	Traefik   bool
	routers   *topSet
	routerSvc map[string]string
	rtLat     map[string]*sketch
	rt        string // this record's router key

	// PHP-FPM (1.7): its error log and slow log, counted by the collector (phpfpm.go);
	// slow keeps the (pool, script, function) keys of the slow log.
	PHPFPM bool
	slow   *topSet
}

type siteClients struct {
	m   map[string]*client
	hll hll
}

type client struct {
	req   float64
	kinds [7]float64 // 2xx 3xx 404 403 429 4xx 5xx
	class [6]float64
	crawl string
	pats  map[string]float64
}

var kindNames = [7]string{"2xx", "3xx", "404", "403", "429", "4xx", "5xx"}
var classNames = [6]string{UABrowser, UAMobileApp, UACrawler, UAScript, UAMonitoring, UAEmpty}

// NewAgg returns an aggregator with 15-second intervals.
func NewAgg() *Agg {
	return &Agg{
		Interval: 15 * time.Second, Clients: ClientsOn,
		ctrs: map[string]*ctr{}, hists: map[string]*histo{}, uaCache: map[string][2]string{}, patterns: NewPatterns(),
		sites: newTop(MaxSites), pats: newTop(MaxPatterns), ups: newTop(MaxUpstreams),
		servers: newTop(MaxServers), cachePat: newTop(MaxCachePat), ciphers: newTop(MaxCiphers),
		patLat: map[[2]string]*sketch{}, patMax: map[[2]string]float64{}, srvLat: map[[2]string]*sketch{},
		clients: map[string]*siteClients{},
		routers: newTop(MaxRouters), routerSvc: map[string]string{}, rtLat: map[string]*sketch{},
		slow: newTop(MaxSlow),
	}
}

func (a *Agg) add(name string, w float64, labels ...string) {
	a.key = append(a.key[:0], name...)
	for _, l := range labels {
		a.key = append(a.key, 0)
		a.key = append(a.key, l...)
	}
	if c, ok := a.ctrs[string(a.key)]; ok {
		c.v += w
		return
	}
	ls := make([]string, len(labels))
	for i, l := range labels {
		ls[i] = cloneStr(l)
	}
	a.ctrs[string(a.key)] = &ctr{name: name, labels: ls, v: w}
}

// interval moves log time forward to t, closing finished intervals. A time ahead of the
// clock (a skewed or misread zone) counts now: nothing is stamped in the future.
func (a *Agg) interval(t, now time.Time) {
	if !now.IsZero() && t.After(now.Add(5*time.Second)) {
		t = now
	}
	iv := int64(a.Interval / time.Second)
	b := t.Unix() / iv
	if a.cur == 0 {
		a.cur = b
		return
	}
	if b > a.cur {
		a.snapshot(time.Unix((a.cur+1)*iv, 0))
		a.cur = b
	}
}

// SiteOf reduces a site name: "_" and "" are the default server, others are capped.
func siteOf(r *Record, fallback string) string {
	s := r.Site
	if s == "" {
		s = fallback
	}
	if s == "" && r.Host != "" {
		s = strings.ToLower(r.Host)
		if i := strings.IndexByte(s, ':'); i >= 0 {
			s = s[:i]
		}
	}
	if s == "" {
		// The format has no $server_name and the file isn't a server's own.
		return "-"
	}
	if s == "_" || s == "localhost" && r.Site == "localhost" {
		return "default"
	}
	return s
}

func classOf(status int) string {
	switch {
	case status == 499:
		return "499"
	case status >= 500:
		return "5xx"
	case status >= 400:
		return "4xx"
	case status >= 300:
		return "3xx"
	case status >= 200:
		return "2xx"
	}
	return "1xx"
}

// Add counts one access-log record with weight w (1, or the sampling factor). now is
// used when the line has no time. site is the file's server when the format has no
// $server_name (an access_log inside a server block).
func (a *Agg) Add(r *Record, w float64, now time.Time, site string) {
	t := r.Time
	if t.IsZero() {
		t = now
	}
	a.interval(t, now)
	st := siteOf(r, site)
	st = a.sites.key(st, w)
	code := strconv.Itoa(r.Status)
	class := classOf(r.Status)
	a.add("watchlog_nginx_requests_total", w, "site", st, "code", code)
	if r.HasBytesOut {
		a.add("watchlog_nginx_bytes_total", float64(r.BytesOut)*w, "site", st, "dir", "out")
	}
	if r.HasBytesIn {
		a.add("watchlog_nginx_bytes_total", float64(r.BytesIn)*w, "site", st, "dir", "in")
	}
	method := r.Method
	switch method {
	case "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS":
	case "":
		method = "invalid"
	default:
		method = Other
	}
	a.add("watchlog_nginx_requests_by_total", w, "by", "method", "value", method)
	if p := r.Proto; p == "HTTP/1.0" || p == "HTTP/1.1" || p == "HTTP/2.0" || p == "HTTP/3.0" {
		a.add("watchlog_nginx_requests_by_total", w, "by", "proto", "value", p)
	}
	if r.Scheme == "http" || r.Scheme == "https" {
		a.add("watchlog_nginx_requests_by_total", w, "by", "scheme", "value", r.Scheme)
	}
	if r.HasReqTime {
		a.observe("watchlog_nginx_request_seconds", r.ReqTime, w, "site", st)
	}

	// URL pattern, with its method: "GET /orders/{id}".
	pat := method + " " + a.patterns.Of(r.Path)
	pk := a.pats.key(st+"\x00"+pat, w)
	if pk == Other {
		pat = Other
	}
	if a.Traefik {
		// Traefik's URL patterns say their router too (the page's routers and URLs).
		a.rt = "-"
		if r.Router != "" {
			a.rt = a.routers.key(r.Router, w)
		}
		a.add("watchlog_nginx_pattern_requests_total", w, "site", st, "pattern", pat, "class", class, "router", a.rt)
	} else {
		a.add("watchlog_nginx_pattern_requests_total", w, "site", st, "pattern", pat, "class", class)
	}
	if r.HasBytesOut {
		a.add("watchlog_nginx_pattern_bytes_total", float64(r.BytesOut)*w, "site", st, "pattern", pat)
		k := [2]string{st, pat}
		if float64(r.BytesOut) > a.patMax[k] {
			if _, ok := a.patMax[k]; !ok {
				k = [2]string{cloneStr(st), cloneStr(pat)}
			}
			a.patMax[k] = float64(r.BytesOut)
		}
	}
	if r.HasReqTime {
		a.add("watchlog_nginx_pattern_seconds_sum", r.ReqTime*w, "site", st, "pattern", pat)
		a.add("watchlog_nginx_pattern_seconds_count", w, "site", st, "pattern", pat)
		k := [2]string{st, pat}
		s := a.patLat[k]
		if s == nil {
			s = &sketch{}
			a.patLat[[2]string{cloneStr(st), cloneStr(pat)}] = s
		}
		s.add(r.ReqTime, w)
	}

	// Upstreams and their servers.
	up := ""
	if len(r.Tries) > 0 {
		up = r.Upstream
		if up == "" && a.UpstreamOf != nil {
			up = a.UpstreamOf(r.Tries[0].Addr)
		}
		if up == "" {
			up = r.Tries[0].Addr
		}
		up = a.ups.key(up, w)
		a.add("watchlog_nginx_upstream_requests_total", w, "upstream", up, "class", class)
		last := r.Tries[len(r.Tries)-1]
		if last.Response >= 0 {
			a.observe("watchlog_nginx_upstream_seconds", last.Response, w, "upstream", up)
		}
		if len(r.Tries) > 1 {
			a.add("watchlog_nginx_upstream_retries_total", w, "upstream", up)
			a.add("watchlog_nginx_pattern_retried_total", w, "site", st, "pattern", pat)
		}
		inBackend := 0.0
		for _, tr := range r.Tries {
			srv := a.servers.key(up+"\x00"+tr.Addr, w)
			if srv != Other {
				srv = tr.Addr
			}
			outcome := "ok"
			switch {
			case !strings.Contains(tr.Addr, ":") && !strings.HasPrefix(tr.Addr, "unix"):
				// Nginx logs the upstream's name when no server of it was live.
				srv, outcome = "", "no_live"
			case tr.Status == 504:
				outcome = "timeout"
			case tr.Status == 0 || tr.Status == 502 && tr.Header < 0:
				outcome = "failed"
			case tr.Status >= 500:
				outcome = "5xx"
			}
			a.add("watchlog_nginx_upstream_server_tries_total", w, "upstream", up, "server", srv, "outcome", outcome)
			for _, ph := range [3]struct {
				n string
				v float64
			}{{"connect", tr.Connect}, {"header", tr.Header}, {"response", tr.Response}} {
				if ph.v >= 0 {
					a.add("watchlog_nginx_upstream_phase_seconds_sum", ph.v*w, "upstream", up, "phase", ph.n)
					a.add("watchlog_nginx_upstream_phase_seconds_count", w, "upstream", up, "phase", ph.n)
				}
			}
			if tr.Response >= 0 {
				inBackend += tr.Response
				if outcome == "ok" || outcome == "5xx" {
					a.add("watchlog_nginx_upstream_server_seconds_sum", tr.Response*w, "upstream", up, "server", srv)
					a.add("watchlog_nginx_upstream_server_seconds_count", w, "upstream", up, "server", srv)
					k := [2]string{up, srv}
					s := a.srvLat[k]
					if s == nil {
						s = &sketch{}
						a.srvLat[[2]string{cloneStr(up), cloneStr(srv)}] = s
					}
					s.add(tr.Response, w)
				}
			}
			if tr.Connect == 0 {
				// A kept-alive connection: Nginx logs 0.000 when it reused one.
				a.add("watchlog_nginx_upstream_reused_total", w, "upstream", up)
			}
			if tr.Connect >= 0 {
				a.add("watchlog_nginx_upstream_server_connect_seconds_sum", tr.Connect*w, "upstream", up, "server", srv)
				a.add("watchlog_nginx_upstream_server_connect_seconds_count", w, "upstream", up, "server", srv)
			}
		}
		a.add("watchlog_nginx_pattern_upstream_seconds_sum", inBackend*w, "site", st, "pattern", pat, "upstream", up)
	} else if !a.Traefik && r.Upstream != "" {
		// Nginx answered for an upstream it never tried (1.23.0): ingress-nginx's 503 for a
		// Service with no endpoint names the upstream ($proxy_upstream_name) and logs no
		// address, so no try counted it and "Why it fails" missed it. Counted by upstream and
		// code; the flow below still says Nginx answered it.
		a.add("watchlog_nginx_answered_total", w, "upstream", a.ups.key(r.Upstream, w), "code", code)
	}
	// Which upstream answers each site (1.6, the page's flow): "-" when Nginx answered
	// itself (cache, static files, redirects, its own 4xx). Bounded by the site and upstream
	// caps; class is only "5xx" or "ok", so a pair has at most two series.
	flow, fc := up, "ok"
	if a.Traefik {
		flow = a.traefik(r, w, st, up, class, code)
	}
	if flow == "" {
		flow = "-"
	}
	if class == "5xx" {
		fc = "5xx"
	}
	a.add("watchlog_nginx_site_upstream_requests_total", w, "site", st, "upstream", flow, "class", fc)

	if r.Cache != "" {
		cs := strings.ToUpper(r.Cache)
		a.add("watchlog_nginx_cache_total", w, "site", st, "status", cs)
		if a.cachePat.key(st+"\x00"+pat, w) != Other {
			a.add("watchlog_nginx_pattern_cache_total", w, "site", st, "pattern", pat, "status", cs)
		}
	}
	if r.TLSProto != "" {
		a.add("watchlog_nginx_tls_requests_total", w, "site", st, "protocol", r.TLSProto)
		if r.TLSCipher != "" {
			a.add("watchlog_nginx_tls_cipher_requests_total", w, "cipher", a.ciphers.key(r.TLSCipher, w))
		}
	}

	uc, ok := a.uaCache[r.UA]
	if !ok {
		uc[0], uc[1] = Classify(r.UA)
		if len(a.uaCache) >= 4096 {
			clear(a.uaCache)
		}
		a.uaCache[cloneStr(r.UA)] = uc
	}
	uaClass, uaName := uc[0], uc[1]
	a.add("watchlog_nginx_ua_requests_total", w, "site", st, "class", uaClass, "name", uaName)
	a.client(st, r, w, uaClass, uaName, pat, t)
}

// traefik counts what only Traefik's lines carry: the router (host → router → service),
// the requests it answered itself, the retry middleware's attempts and each router's time.
// It returns the service for the flow.
func (a *Agg) traefik(r *Record, w float64, st, up, class, code string) string {
	svc := up
	if r.Router != "" && r.Upstream != "" && len(r.Tries) > 0 {
		if _, ok := a.routerSvc[r.Router]; !ok && len(a.routerSvc) < 4*MaxRouters {
			a.routerSvc[cloneStr(r.Router)] = cloneStr(r.Upstream)
		}
	}
	if svc == "" {
		name := r.Upstream
		if name == "" && r.Router != "" {
			name = a.routerSvc[r.Router]
		}
		if name != "" {
			svc = a.ups.key(name, w)
		}
	}
	rt := a.rt
	s := svc
	if s == "" {
		s = "-"
	}
	a.add("watchlog_nginx_route_requests_total", w, "site", st, "router", rt, "upstream", s, "class", class)
	if r.NoOrigin {
		a.add("watchlog_nginx_answered_total", w, "router", rt, "upstream", s, "code", code)
	}
	if r.Retries > 0 {
		a.add("watchlog_nginx_retry_attempts_total", float64(r.Retries)*w, "upstream", s, "router", rt)
	}
	if r.HasReqTime {
		a.add("watchlog_nginx_router_seconds_sum", r.ReqTime*w, "router", rt)
		a.add("watchlog_nginx_router_seconds_count", w, "router", rt)
		k := a.rtLat[rt]
		if k == nil {
			k = &sketch{}
			a.rtLat[cloneStr(rt)] = k
		}
		k.add(r.ReqTime, w)
	}
	return svc
}

// client tracks the address: the busiest per site and hour (exact below clientMap a
// site, space-saving above), shortened or not at all as the setting says.
func (a *Agg) client(site string, r *Record, w float64, class, name, pat string, t time.Time) {
	if a.Clients == ClientsOff || r.Addr == "" {
		return
	}
	h := t.Unix() / 3600
	if h != a.hour {
		// A late line of the previous hour counts in the current one.
		if a.hour == 0 || h > a.hour {
			a.hour = h
			a.clients = map[string]*siteClients{}
		}
	}
	addr := r.Addr
	if a.Clients == ClientsShorten {
		addr = Shorten(addr)
	}
	sc := a.clients[site]
	if sc == nil {
		sc = &siteClients{m: map[string]*client{}}
		a.clients[cloneStr(site)] = sc
	}
	sc.hll.add(r.Addr)
	c := sc.m[addr]
	if c == nil {
		if len(sc.m) >= clientMap {
			mk, mv := "", math.MaxFloat64
			for k, v := range sc.m {
				if v.req < mv {
					mk, mv = k, v.req
				}
			}
			old := sc.m[mk]
			delete(sc.m, mk)
			c = &client{req: old.req}
		} else {
			c = &client{}
		}
		sc.m[cloneStr(addr)] = c
	}
	c.req += w
	k := 0
	switch {
	case r.Status >= 500:
		k = 6
	case r.Status == 404:
		k = 2
	case r.Status == 403:
		k = 3
	case r.Status == 429:
		k = 4
	case r.Status >= 400:
		k = 5
	case r.Status >= 300:
		k = 1
	}
	c.kinds[k] += w
	for i, n := range classNames {
		if n == class {
			c.class[i] += w
		}
	}
	if name != "" {
		c.crawl = name
	}
	if c.pats == nil {
		c.pats = map[string]float64{}
	}
	if _, ok := c.pats[pat]; ok || len(c.pats) < 5 {
		c.pats[cloneStr(pat)] += w
	}
}

// Shorten keeps an address's network: /24 for IPv4, /48 for IPv6.
func Shorten(addr string) string {
	ip, err := netip.ParseAddr(addr)
	if err != nil {
		return "invalid"
	}
	bitsN := 24
	if ip.Is6() && !ip.Is4In6() {
		bitsN = 48
	}
	p, err := ip.Unmap().Prefix(bitsN)
	if err != nil {
		return "invalid"
	}
	return p.String()
}

// histo is one histogram series set: bucket counts (not cumulative), sum and count.
type histo struct {
	name   string
	labels []string
	b      [len(buckets) + 1]float64
	sum    float64
}

// observe adds to a histogram (expanded to _bucket, _sum and _count in snapshots).
func (a *Agg) observe(name string, v, w float64, labels ...string) {
	a.key = append(a.key[:0], name...)
	for _, l := range labels {
		a.key = append(a.key, 0)
		a.key = append(a.key, l...)
	}
	h, ok := a.hists[string(a.key)]
	if !ok {
		ls := make([]string, len(labels))
		for i, l := range labels {
			ls[i] = cloneStr(l)
		}
		h = &histo{name: name, labels: ls}
		a.hists[string(a.key)] = h
	}
	i := len(buckets)
	for j, b := range buckets {
		if v <= b {
			i = j
			break
		}
	}
	h.b[i] += w
	h.sum += v * w
}

// AddError counts one classified error-log line.
func (a *Agg) AddError(e ErrorLine, w float64, now time.Time) {
	t := e.Time
	if t.IsZero() {
		t = now
	}
	a.interval(t, now)
	a.add("watchlog_nginx_error_lines_total", w, "level", e.Level)
	if e.Cause == "" {
		return
	}
	site := e.Site
	if site != "" {
		if site == "localhost" || site == "_" {
			site = "default"
		}
		site = a.sites.key(site, 0)
	}
	srv := e.Server
	up := e.Upstream
	if srv != "" && a.UpstreamOf != nil {
		up = a.UpstreamOf(srv)
	}
	if srv != "" && !a.servers.has(up+"\x00"+srv) && a.servers.key(up+"\x00"+srv, 0) == Other {
		srv = Other
	}
	labels := []string{"cause", e.Cause, "site", site, "upstream", up, "server", srv, "zone", e.Zone, "detail", e.Detail}
	a.key = append(a.key[:0], "watchlog_nginx_errors_total"...)
	for _, l := range labels {
		a.key = append(a.key, 0)
		a.key = append(a.key, l...)
	}
	if _, ok := a.ctrs[string(a.key)]; !ok {
		if a.errN >= MaxErrorSeries {
			labels = []string{"cause", e.Cause, "site", Other, "upstream", "", "server", "", "zone", "", "detail", e.Detail}
		} else {
			a.errN++
		}
	}
	a.add("watchlog_nginx_errors_total", w, labels...)
}

// Lines counts lines by log and result (parsed, skipped, unparsed, sampled_out).
func (a *Agg) Lines(log, result string, n float64) {
	a.add("watchlog_nginx_log_lines_total", n, "log", log, "result", result)
}

// Flush closes the open interval when its end has passed on the wall clock (2 s grace
// for lines still being written) and returns every finished snapshot.
func (a *Agg) Flush(now time.Time) []metrics.Sample {
	iv := int64(a.Interval / time.Second)
	if a.cur == 0 {
		a.cur = now.Unix() / iv
	}
	if end := (a.cur + 1) * iv; now.Unix() >= end+2 {
		a.snapshot(time.Unix(end, 0))
		a.cur = now.Unix() / iv
	}
	if now.Sub(a.lastRank) >= rerankEvery {
		a.lastRank = now
		for _, t := range []*topSet{a.sites, a.pats, a.ups, a.servers, a.cachePat, a.ciphers, a.routers, a.slow} {
			t.rerank()
		}
	}
	out := a.out
	a.out = nil
	if a.Traefik || a.PHPFPM {
		app := "watchlog_traefik_"
		if a.PHPFPM {
			app = "watchlog_phpfpm_"
		}
		for i := range out {
			if n, ok := strings.CutPrefix(out[i].Name, "watchlog_nginx_"); ok {
				out[i].Name = app + n
			}
		}
	}
	return out
}

func lbl(name string, v float64, ts int64, labels []string) metrics.Sample {
	s := metrics.New(name, v, dropEmpty(labels)...)
	s.TimestampMs = ts
	return s
}

// dropEmpty removes label pairs with an empty value.
func dropEmpty(l []string) []string {
	out := l[:0:0]
	for i := 0; i+1 < len(l); i += 2 {
		if l[i+1] != "" {
			out = append(out, l[i], l[i+1])
		}
	}
	return out
}

// snapshot writes every series at end.
func (a *Agg) snapshot(end time.Time) {
	ts := end.UnixMilli()
	keys := make([]string, 0, len(a.ctrs))
	for k := range a.ctrs {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		c := a.ctrs[k]
		a.out = append(a.out, lbl(c.name, c.v, ts, c.labels))
	}
	for _, h := range a.hists {
		acc := 0.0
		for i, n := range h.b {
			acc += n
			a.out = append(a.out, lbl(h.name+"_bucket", acc, ts, append(append([]string{}, h.labels...), "le", bucketLabels[i])))
		}
		a.out = append(a.out, lbl(h.name+"_sum", h.sum, ts, h.labels), lbl(h.name+"_count", acc, ts, h.labels))
	}
	for k, s := range a.patLat {
		for _, q := range [3]float64{0.5, 0.95, 0.99} {
			a.out = append(a.out, lbl("watchlog_nginx_pattern_seconds", s.quantile(q), ts,
				[]string{"site", k[0], "pattern", k[1], "quantile", strconv.FormatFloat(q, 'f', -1, 64)}))
		}
	}
	for k, v := range a.patMax {
		a.out = append(a.out, lbl("watchlog_nginx_pattern_bytes_max", v, ts, []string{"site", k[0], "pattern", k[1]}))
	}
	for k, s := range a.srvLat {
		a.out = append(a.out, lbl("watchlog_nginx_upstream_server_seconds", s.quantile(0.95), ts,
			[]string{"upstream", k[0], "server", k[1], "quantile", "0.95"}))
	}
	a.patLat = map[[2]string]*sketch{}
	a.patMax = map[[2]string]float64{}
	for k, s := range a.rtLat {
		a.out = append(a.out, lbl("watchlog_nginx_router_seconds", s.quantile(0.95), ts,
			[]string{"router", k, "quantile", "0.95"}))
	}
	a.srvLat = map[[2]string]*sketch{}
	a.rtLat = map[string]*sketch{}
	a.clientSnapshot(ts)
}

// clientSnapshot writes the busiest addresses of each site (this hour, cumulative).
func (a *Agg) clientSnapshot(ts int64) {
	if a.Clients == ClientsOff {
		return
	}
	hour := strconv.FormatInt(a.hour, 10)
	for site, sc := range a.clients {
		a.out = append(a.out, lbl("watchlog_nginx_clients_seen", sc.hll.count(), ts, []string{"site", site, "hour", hour}))
		type kv struct {
			k string
			c *client
		}
		all := make([]kv, 0, len(sc.m))
		for k, c := range sc.m {
			all = append(all, kv{k, c})
		}
		sort.Slice(all, func(i, j int) bool {
			return all[i].c.req > all[j].c.req || all[i].c.req == all[j].c.req && all[i].k < all[j].k
		})
		if len(all) > MaxClients {
			all = all[:MaxClients]
		}
		for _, e := range all {
			for i, n := range kindNames {
				if e.c.kinds[i] > 0 {
					a.out = append(a.out, lbl("watchlog_nginx_client_requests_total", e.c.kinds[i], ts,
						[]string{"site", site, "client", e.k, "hour", hour, "kind", n}))
				}
			}
			ci := 0
			for i := range e.c.class {
				if e.c.class[i] > e.c.class[ci] {
					ci = i
				}
			}
			top, tv := "", -1.0
			for p, v := range e.c.pats {
				if v > tv || v == tv && p < top {
					top, tv = p, v
				}
			}
			name := ""
			if classNames[ci] == UACrawler {
				name = e.c.crawl
			}
			a.out = append(a.out, lbl("watchlog_nginx_client_info", 1, ts,
				[]string{"site", site, "client", e.k, "hour", hour, "class", classNames[ci], "name", name, "pattern", top}))
		}
	}
}
