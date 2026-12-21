// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"strings"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
	"github.com/watchlog-light/watchlog/agent/internal/nginxlog/conf"
)

// last returns each series' last value from a set of snapshots.
func last(samples []metrics.Sample) map[string]float64 {
	out := map[string]float64{}
	for _, s := range samples {
		k := s.Name + "{"
		for _, l := range s.Labels {
			k += l.Name + `="` + l.Value + `",`
		}
		out[k+"}"] = s.Value
	}
	return out
}

func sum(m map[string]float64, name string, match ...string) float64 {
	t := 0.0
	for k, v := range m {
		if !strings.HasPrefix(k, name+"{") && k != name {
			continue
		}
		ok := true
		for _, x := range match {
			if !strings.Contains(k, x) {
				ok = false
			}
		}
		if ok {
			t += v
		}
	}
	return t
}

// The counts per status code and per site equal a count of the same file's fields.
func TestCountsMatchTheFile(t *testing.T) {
	ls := lines(t, "timing.txt")
	p := Compile("watchlog", Recommended)
	a := NewAgg()
	want := map[string]float64{}
	wantSite := map[string]float64{}
	var r Record
	for _, l := range ls {
		f := strings.Fields(l)
		want[f[8]]++
		i := strings.Index(l, ` sn="`)
		site := l[i+5:]
		site = site[:strings.IndexByte(site, '"')]
		if site == "_" {
			site = "default"
		}
		wantSite[site]++
		if !p.Parse(l, &r) {
			t.Fatalf("not parsed: %s", l)
		}
		a.Add(&r, 1, time.Time{}, "")
	}
	got := last(a.Flush(time.Now()))
	for code, n := range want {
		if g := sum(got, "watchlog_nginx_requests_total", `code="`+code+`"`); g != n {
			t.Errorf("code %s: %v, file %v", code, g, n)
		}
	}
	for site, n := range wantSite {
		if g := sum(got, "watchlog_nginx_requests_total", `site="`+site+`"`); g != n {
			t.Errorf("site %s: %v, file %v", site, g, n)
		}
	}
	// Nothing sent carries a query string, a cookie or a user agent.
	for k := range got {
		for _, bad := range []string{"SECRET", "?", "Mozilla", "Cookie", "session="} {
			if strings.Contains(k, bad) {
				t.Fatalf("series %s carries %q", k, bad)
			}
		}
	}
	if sum(got, "watchlog_nginx_upstream_retries_total") == 0 || sum(got, "watchlog_nginx_cache_total", `status="HIT"`) == 0 {
		t.Errorf("retries or cache hits missing")
	}
	if sum(got, "watchlog_nginx_pattern_requests_total", `pattern="GET /products/{id}"`) == 0 {
		t.Errorf("no pattern /products/{id}")
	}
}

// The flow's pairs (1.6): per site they add up to the site's requests, per upstream to the
// upstream's, and "-" holds what Nginx answered itself.
func TestSiteUpstreamPairsAddUp(t *testing.T) {
	ls := lines(t, "timing.txt")
	p := Compile("watchlog", Recommended)
	a := NewAgg()
	var r Record
	for _, l := range ls {
		if !p.Parse(l, &r) {
			t.Fatalf("not parsed: %s", l)
		}
		a.Add(&r, 1, time.Time{}, "")
	}
	got := last(a.Flush(time.Now()))
	sites, ups := map[string]bool{}, map[string]bool{}
	for k := range got {
		if !strings.HasPrefix(k, "watchlog_nginx_site_upstream_requests_total") {
			continue
		}
		sites[labelOf(k, "site")] = true
		ups[labelOf(k, "upstream")] = true
	}
	if len(sites) == 0 || !ups["-"] || len(ups) < 2 {
		t.Fatalf("pairs: sites %v, upstreams %v", sites, ups)
	}
	for s := range sites {
		if g, w := sum(got, "watchlog_nginx_site_upstream_requests_total", `site="`+s+`"`), sum(got, "watchlog_nginx_requests_total", `site="`+s+`"`); g != w {
			t.Errorf("site %s: pairs %v, requests %v", s, g, w)
		}
	}
	for u := range ups {
		if u == "-" {
			continue
		}
		if g, w := sum(got, "watchlog_nginx_site_upstream_requests_total", `upstream="`+u+`"`), sum(got, "watchlog_nginx_upstream_requests_total", `upstream="`+u+`"`); g != w {
			t.Errorf("upstream %s: pairs %v, upstream requests %v", u, g, w)
		}
	}
	if g, w := sum(got, "watchlog_nginx_site_upstream_requests_total", `class="5xx"`), sum(got, "watchlog_nginx_requests_total", `code="5`); g == 0 || g > w {
		t.Errorf("5xx pairs %v, 5xx requests %v", g, w)
	}
}

func labelOf(series, name string) string {
	i := strings.Index(series, name+`="`)
	if i < 0 {
		return ""
	}
	v := series[i+len(name)+2:]
	return v[:strings.IndexByte(v, '"')]
}

// Snapshots carry their interval's end in log time, and a restart from saved state
// continues the counters.
func TestSnapshotsAtLogTimeAndRestore(t *testing.T) {
	a := NewAgg()
	base := time.Date(2026, 11, 29, 9, 0, 0, 0, time.UTC)
	r := Record{Status: 200, Method: "GET", Path: "/a", Time: base.Add(3 * time.Second)}
	a.Add(&r, 1, base, "x")
	r.Time = base.Add(20 * time.Second)
	a.Add(&r, 1, base, "x")
	out := a.Flush(base.Add(20 * time.Second))
	if len(out) == 0 || out[0].TimestampMs != base.Add(15*time.Second).UnixMilli() {
		t.Fatalf("first snapshot at %v", out)
	}
	st := a.State()
	b := NewAgg()
	b.Restore(st)
	r.Time = base.Add(40 * time.Second)
	b.Add(&r, 1, base, "x")
	got := last(b.Flush(base.Add(time.Hour)))
	if g := sum(got, "watchlog_nginx_requests_total", `site="x"`); g != 3 {
		t.Fatalf("after restore %v, want 3", g)
	}
}

func TestClientsSetting(t *testing.T) {
	for _, c := range []struct{ set, want string }{{ClientsOn, "203.0.113.7"}, {ClientsShorten, "203.0.113.0/24"}, {ClientsOff, ""}} {
		a := NewAgg()
		a.Clients = c.set
		r := Record{Status: 404, Method: "GET", Path: "/wp-login.php", Addr: "203.0.113.7", UA: "zgrab/0.x", Time: time.Unix(1_800_000_000, 0)}
		a.Add(&r, 1, time.Time{}, "s")
		got := last(a.Flush(time.Unix(1_800_000_100, 0)))
		n := sum(got, "watchlog_nginx_client_requests_total", `kind="404"`)
		for k := range got {
			if strings.Contains(k, "203.0.113.7") && c.want != "203.0.113.7" {
				t.Fatalf("%s: address sent: %s", c.set, k)
			}
		}
		if c.want == "" && n != 0 || c.want != "" && sum(got, "watchlog_nginx_client_requests_total", `client="`+c.want+`"`) != 1 {
			t.Fatalf("%s: %v", c.set, got)
		}
	}
	if Shorten("2001:db8:1234:5678::1") != "2001:db8:1234::/48" {
		t.Fatal(Shorten("2001:db8:1234:5678::1"))
	}
}

func TestPatterns(t *testing.T) {
	p := NewPatterns()
	for in, want := range map[string]string{
		"/":             "/",
		"/orders/12345": "/orders/{id}",
		"/orders/8f14e45f-ceea-467a-9575-0fbd8b2c1a2e/items": "/orders/{uuid}/items",
		"/v1/users/7f3a9c2e1b4d8f6a0c5e/profile":             "/v1/users/{hash}/profile",
		"/assets/app.3f9a2c71.js":                            "/assets/{file}.js",
		"/static/logo.png":                                   "/static/logo.png",
		"/reset/eyJhbGciOiJIUzI1NiJ9abc123XYZ":               "/reset/{token}",
		"/invoices/INV-20391":                                "/invoices/{id}",
		"/u/alice@example.com":                               "/u/{email}",
		"/a/b/c/d/e/f/g/h":                                   "/a/b/c/d/e/f/…",
		"/archive/2026-11-29/":                               "/archive/{date}/",
		"\x16\x03":                                           "(invalid)",
		"/search":                                            "/search",
	} {
		if got := p.Of(in); got != want {
			t.Errorf("%q → %q, want %q", in, got, want)
		}
	}
	// A position with many names collapses to {name}.
	for i := 0; i < 60; i++ {
		p.Of("/users/" + string(rune('a'+i%26)) + strings.Repeat("x", i/26+1))
	}
	if got := p.Of("/users/zed"); got != "/users/{name}" {
		t.Fatalf("names: %q", got)
	}
}

func TestUserAgentClasses(t *testing.T) {
	for ua, want := range map[string]string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36":                UABrowser,
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1": UABrowser,
		"ShopApp/4.2 (iPhone; iOS 18.1; Scale/3.00) CFNetwork/1568 Darwin/24.1.0":                                UAMobileApp,
		"Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8)":                                                           UAMobileApp,
		"Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)":                               UACrawler,
		"curl/8.5.0": UAScript, "python-requests/2.32.3": UAScript, "okhttp/4.12.0": UAScript,
		"Mozilla/5.0 zgrab/0.x": UAScript, "kube-probe/1.33": UAMonitoring, "": UAEmpty, "-": UAEmpty,
		"SomeNewBot/1.0": UACrawler,
	} {
		if got, _ := Classify(ua); got != want {
			t.Errorf("%q → %s, want %s", ua, got, want)
		}
	}
	if _, n := Classify("Mozilla/5.0 (compatible; bingbot/2.0)"); n != "Bingbot" {
		t.Fatal(n)
	}
}

func TestErrorClasses(t *testing.T) {
	want := map[string]int{}
	for _, l := range lines(t, "error.txt") {
		e, ok := ParseError(l, nil)
		if !ok {
			continue
		}
		want[e.Cause]++
		if strings.Contains(e.Server, "/") || strings.Contains(e.Server, "?") || strings.Contains(e.Site, " ") {
			t.Fatalf("kept too much: %+v", e)
		}
	}
	for _, c := range []string{CauseTimeout, CauseNoLive, CauseUnreachable, CauseRefused, CauseBigHeader,
		CauseWorkerConns, CauseLimitReq, CauseBodyTooLarge, CauseClientClosed, CauseReload} {
		if want[c] == 0 {
			t.Errorf("no %s in the lab's error log (%v)", c, want)
		}
	}
	for l, c := range map[string][3]string{
		`2026/11/29 09:07:26 [error] 31#31: *2739 limiting requests, excess: 6.000 by zone "api_per_ip", client: 192.0.2.7, server: api.lab, request: "GET /v1/orders/1?x=1 HTTP/1.1", host: "api.lab"`:                                                                                   {CauseLimitReq, "api.lab", "api_per_ip"},
		`2026/11/29 09:07:26 [error] 30#30: *2726 connect() failed (111: Connection refused) while connecting to upstream, client: 172.31.0.2, server: shop.lab, request: "GET /products/1?q=SECRET HTTP/1.1", upstream: "http://172.31.0.12:3000/products/1?q=SECRET", host: "shop.lab"`: {CauseRefused, "shop.lab", "172.31.0.12:3000"},
		`2026/11/29 09:07:26 [emerg] 1#1: unknown directive "proxy_pas" in /etc/nginx/conf.d/shop.conf:12`:                                                                                                                                                                                {CauseEmerg, "", ""},
		`2026/11/29 09:07:26 [crit] 30#30: *5 SSL_do_handshake() failed (SSL: error:0A000102:SSL routines::unsupported protocol) while SSL handshaking, client: 198.51.100.1, server: 0.0.0.0:443`:                                                                                        {CauseSSLHandshake, "0.0.0.0:443", ""},
		`2026/11/29 09:07:26 [alert] 30#30: *5 1024 worker_connections are not enough`:                                                                                                                                                                                                    {CauseWorkerConns, "", ""},
		`2026/11/29 09:07:26 [crit] 30#30: accept4() failed (24: Too many open files)`:                                                                                                                                                                                                    {CauseOpenFiles, "", ""},
	} {
		e, ok := ParseError(l, nil)
		if !ok || e.Cause != c[0] || e.Site != c[1] || (c[0] == CauseLimitReq && e.Zone != c[2]) || (c[0] == CauseRefused && e.Server != c[2]) {
			t.Errorf("%s → %+v", l[:60], e)
		}
		if c[0] == CauseEmerg && e.Detail != "unknown_directive" {
			t.Errorf("emerg detail %q", e.Detail)
		}
	}
	if _, ok := ParseError(`I1129 09:10:07.234114      14 event.go:377] Event(...)`, nil); ok {
		t.Error("klog line taken")
	}
}

func BenchmarkParseAndCount(b *testing.B) {
	l := `203.0.113.38 - - [29/Nov/2026:09:07:31 +0000] "GET /reports/64?x=SECRET HTTP/1.1" 504 570 "-" "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0" rt=5.212 uct=0.000, -, 0.001 uht=-, -, - urt=2.000, 1.209, 2.003 ua="172.31.0.11:3000, 172.31.0.12:3000, 172.31.0.10:3000" us="504, 502, 504" cs=- sn="shop.lab" rl=286 bs=728 scheme=http tls=- uh="checkout"`
	p := Compile("watchlog", Recommended)
	a := NewAgg()
	var r Record
	now := time.Now()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		p.Parse(l, &r)
		r.Time = now
		a.Add(&r, 1, now, "")
	}
}

// worker_processes auto on the first round (before any process scan) must not panic.
func TestExtraWithAutoWorkersBeforeAScan(t *testing.T) {
	c := New("server", t.TempDir(), "/", t.TempDir())
	in := &instance{agg: NewAgg(), streams: map[string]*stream{}, procs: map[int]*workers{},
		masters: []Master{{Pid: 4242}}, cfg: &conf.Config{Hash: "0123456789abcdef", WorkerProcesses: 0, WorkerConnections: 768}}
	_ = c.extra(in, time.Now())
}

// ingress-nginx's 503 for a Service with no endpoint names its upstream and logs no address
// (lines from ingress-nginx v1.12.1 on kind, 1.23.0): counted for that upstream as answered
// by Nginx itself, never as a request to it; the flow still says Nginx answered.
func TestIngressNoEndpointCountedForItsUpstream(t *testing.T) {
	ls := lines(t, "ingress-noendpoints.txt")
	p, n := Detect(ls)
	if p == nil || p.Name() != "ingress-nginx" || n != len(ls) {
		t.Fatalf("detect %v %d", p, n)
	}
	a := NewAgg()
	var r Record
	for _, l := range ls {
		if !p.Parse(l, &r) {
			t.Fatalf("not parsed: %s", l)
		}
		a.Add(&r, 1, time.Time{}, "")
	}
	got := last(a.Flush(time.Now()))
	if g := sum(got, "watchlog_nginx_answered_total", `upstream="nginx-e2e-cart-9898"`); g != 3 {
		t.Errorf("answered for cart: %v, want 3", g)
	}
	if g := sum(got, "watchlog_nginx_answered_total", `code="503"`); g != 3 {
		t.Errorf("answered 503s: %v, want 3", g)
	}
	if g := sum(got, "watchlog_nginx_upstream_requests_total", `upstream="nginx-e2e-cart-9898"`); g != 0 {
		t.Errorf("requests to cart: %v, want 0 (never tried)", g)
	}
	if g := sum(got, "watchlog_nginx_upstream_requests_total", `upstream="ngx-web-80"`); g != 1 {
		t.Errorf("requests to web: %v, want 1", g)
	}
	if g := sum(got, "watchlog_nginx_site_upstream_requests_total", `upstream="-"`); g != 3 {
		t.Errorf("flow to Nginx itself: %v, want 3", g)
	}
}
