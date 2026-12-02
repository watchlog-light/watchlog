// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Lines written by Traefik 3.6 and 2.11 (json) and 3.6 (common) under load, with a service
// whose servers fail their health check, a rate limit and an unknown host.
func TestTraefikJSONReadsBothVersions(t *testing.T) {
	for _, f := range []string{"traefik-json-v3.txt", "traefik-json-v2.txt"} {
		p := TraefikJSON()
		var r Record
		seen := map[string]bool{}
		for _, l := range lines(t, f) {
			if !p.Parse(l, &r) {
				t.Fatalf("%s: not read: %s", f, l)
			}
			if IsInternalRouter(r.Router) {
				continue
			}
			if strings.Contains(r.Path, "?") || strings.Contains(r.Path, "secret") {
				t.Errorf("%s: query string kept: %q", f, r.Path)
			}
			if r.Time.IsZero() || r.Method != "GET" || r.Addr == "" || !r.HasReqTime {
				t.Errorf("%s: fields missing: %+v", f, r)
			}
			switch {
			case r.Status == 503 && r.Router == "cart@file":
				// No server up: Traefik answered, no service named, no server.
				if !r.NoOrigin || r.Upstream != "" || len(r.Tries) != 0 {
					t.Errorf("%s: no-server line: %+v", f, r)
				}
				seen["noserver"] = true
			case r.Status == 404 && r.Router == "":
				if !r.NoOrigin {
					t.Errorf("%s: no route not answered by Traefik", f)
				}
				seen["noroute"] = true
			case r.Status == 200:
				if r.Upstream == "" || len(r.Tries) != 1 || r.Tries[0].Status != 200 || r.Tries[0].Response <= 0 ||
					!strings.Contains(r.Tries[0].Addr, ":80") || r.Host == "" {
					t.Errorf("%s: served line: %+v", f, r)
				}
				seen["ok"] = true
			}
		}
		for _, k := range []string{"noserver", "noroute", "ok"} {
			if !seen[k] {
				t.Errorf("%s: no %s line", f, k)
			}
		}
	}
}

func TestTraefikCommonReadsItsLinesAndSkipsItsOwnLog(t *testing.T) {
	p := TraefikCLF()
	var r Record
	n, own := 0, 0
	for _, l := range lines(t, "traefik-common.txt") {
		if !p.Parse(l, &r) {
			own++
			continue
		}
		n++
		if strings.Contains(r.Path, "?") {
			t.Errorf("query string kept: %q", r.Path)
		}
		switch r.Status {
		case 503:
			if r.Router != "cart@file" || !r.NoOrigin {
				t.Errorf("no-server line: %+v", r)
			}
		case 404:
			if r.Router != "" || !r.NoOrigin {
				t.Errorf("no-route line: %+v", r)
			}
		case 200:
			if r.Router == "" || len(r.Tries) != 1 || r.Tries[0].Addr == "" || !r.HasReqTime || r.Time.IsZero() {
				t.Errorf("served line: %+v", r)
			}
		}
	}
	if n < 8 || own != 1 {
		t.Errorf("read %d, own %d", n, own)
	}
	if DetectTraefik(lines(t, "traefik-common.txt")).Name() != "traefik-common" {
		t.Error("common not detected")
	}
	if DetectTraefik(lines(t, "traefik-json-v2.txt")).Name() != "traefik-json" {
		t.Error("json not detected")
	}
	if DetectTraefik([]string{`time="2026-12-02T11:04:10Z" level=info msg="Configuration loaded"`}) != nil {
		t.Error("Traefik's own log taken for requests")
	}
}

// Counting: hosts → routers → services, a service with no server up still counted for its
// service (learned from the router's earlier lines), the requests Traefik answered itself,
// and every series named watchlog_traefik_*.
func TestTraefikCounts(t *testing.T) {
	a := NewAgg()
	a.Traefik = true
	p := TraefikJSON()
	var r Record
	now := time.Date(2026, 12, 2, 11, 6, 0, 0, time.UTC)
	for _, l := range lines(t, "traefik-json-v3.txt") {
		if p.Parse(l, &r) {
			r.Time = now.Add(-30 * time.Second)
			a.Add(&r, 1, now, "")
		}
	}
	m := last(a.Flush(now.Add(time.Minute)))
	for k := range m {
		if !strings.HasPrefix(k, "watchlog_traefik_") {
			t.Fatalf("series not renamed: %s", k)
		}
	}
	if sum(m, "watchlog_traefik_route_requests_total", `router="cart@file"`, `upstream="cart@file"`, `class="5xx"`) < 1 {
		t.Error("the no-server 503 isn't counted for its service")
	}
	if sum(m, "watchlog_traefik_answered_total", `code="503"`, `upstream="cart@file"`) < 1 {
		t.Error("answered by Traefik not counted")
	}
	if sum(m, "watchlog_traefik_answered_total", `code="404"`, `router="-"`) < 1 {
		t.Error("no route not counted")
	}
	if sum(m, "watchlog_traefik_site_upstream_requests_total", `site="shop.local"`, `upstream="cart@file"`, `class="5xx"`) < 1 {
		t.Error("the flow doesn't carry the failing service")
	}
	if sum(m, "watchlog_traefik_pattern_requests_total", `pattern="GET /product/{id}"`) < 1 {
		t.Error("URL pattern missing")
	}
	if sum(m, "watchlog_traefik_router_seconds", `router="shop@file"`, `quantile="0.95"`) <= 0 {
		t.Error("router p95 missing")
	}
	for k := range m {
		if strings.Contains(k, "secret") {
			t.Errorf("a literal left the machine: %s", k)
		}
	}
}

func TestTraefikRetriesAreCounted(t *testing.T) {
	a := NewAgg()
	a.Traefik = true
	now := time.Now()
	r := Record{Time: now, Method: "GET", Path: "/v1/x", Status: 200, Router: "api@file", Upstream: "catalog@file",
		Retries: 2, Tries: []Try{{Addr: "web1:80", Status: 200, Connect: -1, Header: -1, Response: 0.01}}}
	a.Add(&r, 1, now, "")
	m := last(a.Flush(now.Add(time.Minute)))
	if sum(m, "watchlog_traefik_retry_attempts_total", `upstream="catalog@file"`) != 2 {
		t.Errorf("retries: %v", m)
	}
}

func TestReadTraefikLogSettings(t *testing.T) {
	root := t.TempDir()
	write := func(p, s string) {
		_ = os.MkdirAll(filepath.Dir(filepath.Join(root, p)), 0o755)
		if err := os.WriteFile(filepath.Join(root, p), []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		cmd, file, body string
		want            TraefikLog
	}{
		{"traefik --accesslog=true --accesslog.format=json", "", "", TraefikLog{On: true, Format: "json"}},
		{"traefik --accessLog.filePath=/var/log/traefik/access.log", "", "", TraefikLog{On: true, Path: "/var/log/traefik/access.log"}},
		{"traefik", "etc/traefik/traefik.yml", "entryPoints:\n  web:\n    address: :80\naccessLog:\n  filePath: \"/var/log/traefik/access.log\"\n  format: json\nlog:\n  filePath: /var/log/traefik/traefik.log\n",
			TraefikLog{On: true, Path: "/var/log/traefik/access.log", Format: "json"}},
		{"traefik", "etc/traefik/traefik.yml", "accessLog: {}\n", TraefikLog{On: true}},
		{"traefik --configfile=/srv/t.toml", "srv/t.toml", "[entryPoints.web]\n  address = \":80\"\n[accessLog]\n  filePath = \"/srv/access.log\"\n[log]\n  filePath = \"/srv/t.log\"\n",
			TraefikLog{On: true, Path: "/srv/access.log"}},
		{"traefik", "etc/traefik/traefik.yml", "entryPoints:\n  web:\n    address: :80\n", TraefikLog{}},
	}
	for i, c := range cases {
		_ = os.RemoveAll(filepath.Join(root, "etc"))
		_ = os.RemoveAll(filepath.Join(root, "srv"))
		if c.file != "" {
			write(c.file, c.body)
		}
		if got := ReadTraefikLog(root, c.cmd); got != c.want {
			t.Errorf("%d: got %+v, want %+v", i, got, c.want)
		}
	}
}

func TestFindTraefikSkipsChildren(t *testing.T) {
	proc := t.TempDir()
	mk := func(pid, ppid int, argv string) {
		d := filepath.Join(proc, strconv.Itoa(pid))
		_ = os.MkdirAll(d, 0o755)
		_ = os.WriteFile(filepath.Join(d, "cmdline"), []byte(strings.ReplaceAll(argv, " ", "\x00")+"\x00"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "stat"), []byte(strconv.Itoa(pid)+" (x) S "+strconv.Itoa(ppid)+" 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 100 0"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "cgroup"), []byte("0::/system.slice/traefik.service\n"), 0o600)
	}
	mk(10, 1, "/usr/local/bin/traefik --configfile=/etc/traefik/traefik.yml")
	mk(11, 10, "/usr/local/bin/traefik healthcheck")
	mk(12, 1, "/usr/sbin/nginx -g daemon off;")
	got := FindTraefik(proc)
	if len(got) != 1 || got[0].Pid != 10 {
		t.Fatalf("found %+v", got)
	}
}

// The cost of one line, json and common (SPEC §6.1: printed by `make agent-bench`).
func BenchmarkTraefikJSON(b *testing.B) {
	l := `{"ClientAddr":"172.26.0.10:52744","ClientHost":"172.26.0.10","ClientPort":"52744","ClientUsername":"-","DownstreamContentSize":365,"DownstreamStatus":200,"Duration":219458,"OriginContentSize":365,"OriginDuration":190083,"OriginStatus":200,"Overhead":29375,"RequestAddr":"shop.local","RequestContentSize":0,"RequestCount":881,"RequestHost":"shop.local","RequestMethod":"GET","RequestPath":"/product/4672?x=secret","RequestPort":"-","RequestProtocol":"HTTP/1.1","RequestScheme":"http","RetryAttempts":0,"RouterName":"shop@file","ServiceAddr":"web2:80","ServiceName":"storefront@file","ServiceURL":"http://web2:80","StartLocal":"2026-12-02T11:04:45.536343418Z","StartUTC":"2026-12-02T11:04:45.536343418Z","entryPointName":"web","level":"info","msg":"","time":"2026-12-02T11:04:45Z"}`
	benchTraefik(b, TraefikJSON(), l)
}

func BenchmarkTraefikCommon(b *testing.B) {
	l := `172.26.0.10 - - [02/Dec/2026:11:04:39 +0000] "GET /product/9185?x=secret HTTP/1.1" 200 365 "-" "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0" 1 "shop@file" "http://web1:80" 3ms`
	benchTraefik(b, TraefikCLF(), l)
}

func benchTraefik(b *testing.B, p Parser, l string) {
	a := NewAgg()
	a.Traefik = true
	var r Record
	now := time.Now()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		p.Parse(l, &r)
		r.Time = now
		a.Add(&r, 1, now, "")
	}
}

// The agent's own /api/version probe (404 without a router while the API is closed) isn't
// counted; a client's request to a missing route is.
func TestTraefikOwnProbeIsNotTraffic(t *testing.T) {
	if !IsOwnProbe(&Record{Method: "GET", Path: "/api/version", Status: 404}) {
		t.Error("the version probe counted as traffic")
	}
	for _, r := range []Record{
		{Method: "GET", Path: "/api/version", Router: "shop@kubernetes", Status: 200},
		{Method: "GET", Path: "/api/versions", Status: 404},
		{Method: "POST", Path: "/api/version", Status: 404},
	} {
		if IsOwnProbe(&r) {
			t.Errorf("a client's request dropped: %+v", r)
		}
	}
}
