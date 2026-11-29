// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"bufio"
	"os"
	"strings"
	"testing"
	"time"
)

func lines(t *testing.T, name string) []string {
	t.Helper()
	f, err := os.Open("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	var out []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		out = append(out, sc.Text())
	}
	return out
}

// Every lab capture is read by the parser its format gets, and by detection alone.
func TestLabCaptures(t *testing.T) {
	timing := Compile("watchlog", Recommended)
	jsonFmt := `{"time":"$time_iso8601","remote_addr":"$remote_addr","request":"$request","status":$status,"body_bytes_sent":$body_bytes_sent,"request_time":$request_time,"upstream_addr":"$upstream_addr","upstream_status":"$upstream_status","upstream_response_time":"$upstream_response_time","upstream_connect_time":"$upstream_connect_time","upstream_header_time":"$upstream_header_time","upstream_cache_status":"$upstream_cache_status","server_name":"$server_name","host":"$host","http_user_agent":"$http_user_agent","http_referer":"$http_referer","request_length":$request_length,"bytes_sent":$bytes_sent,"scheme":"$scheme","ssl_protocol":"$ssl_protocol","ssl_cipher":"$ssl_cipher","http_cookie":"$http_cookie"}`
	for _, c := range []struct {
		file   string
		p      Parser
		detect string
		min    int
	}{
		{"combined.txt", Compile("combined", Combined), "combined", 380},
		{"timing.txt", timing, "combined", 400},
		{"timing-pkg.txt", timing, "combined", 400},
		{"json.txt", Compile("jsonlog", jsonFmt), "json", 400},
	} {
		ls := lines(t, c.file)
		var r Record
		n := 0
		for _, l := range ls {
			if c.p.Parse(l, &r) {
				n++
				if r.Path != "" && strings.ContainsAny(r.Path, "?") {
					t.Fatalf("%s: query string kept: %q", c.file, r.Path)
				}
			}
		}
		if n < c.min {
			t.Errorf("%s: parsed %d of %d, want ≥ %d", c.file, n, len(ls), c.min)
		}
		d, dn := Detect(ls[len(ls)-100:])
		if d == nil || d.Name() != c.detect || dn != 100 {
			name := ""
			if d != nil {
				name = d.Name()
			}
			t.Errorf("%s: detected %q (%d of 100), want %q", c.file, name, dn, c.detect)
		}
	}
}

func TestTimingLine(t *testing.T) {
	l := `203.0.113.38 - - [29/Nov/2026:09:07:31 +0000] "GET /reports/64?x=SECRET HTTP/1.1" 504 570 "-" "Mozilla/5.0 (X11)" rt=5.212 uct=0.000, -, 0.001 uht=-, -, - urt=2.000, 1.209, 2.003 ua="172.31.0.11:3000, 172.31.0.12:3000, 172.31.0.10:3000" us="504, 502, 504" cs=- sn="shop.lab" rl=286 bs=728 scheme=http tls=- uh="checkout"`
	for _, p := range []Parser{Compile("watchlog", Recommended), CombinedKV()} {
		var r Record
		if !p.Parse(l, &r) {
			t.Fatalf("%s: not parsed", p.Name())
		}
		if r.Status != 504 || r.Method != "GET" || r.Path != "/reports/64" || r.Proto != "HTTP/1.1" ||
			r.Site != "shop.lab" || r.Upstream != "checkout" || r.ReqTime != 5.212 || r.BytesOut != 728 || r.BytesIn != 286 || r.Scheme != "http" {
			t.Fatalf("%s: %+v", p.Name(), r)
		}
		if len(r.Tries) != 3 || r.Tries[1].Addr != "172.31.0.12:3000" || r.Tries[1].Status != 502 || r.Tries[1].Connect != -1 ||
			r.Tries[2].Response != 2.003 || r.Tries[0].Connect != 0 {
			t.Fatalf("%s: tries %+v", p.Name(), r.Tries)
		}
		if !r.Time.Equal(time.Date(2026, 11, 29, 9, 7, 31, 0, time.UTC)) {
			t.Fatalf("time %v", r.Time)
		}
	}
}

func TestIngressLine(t *testing.T) {
	l := `10.244.0.9 - - [29/Nov/2026:09:20:01 +0000] "GET /products/9?x=1 HTTP/1.1" 200 615 "-" "curl/8.23.0" 95 0.003 [ngx-web-80] [] 10.244.0.5:80, 10.244.0.6:80 615, 615 0.002, 0.001 502, 200 4f1c9b2e7a`
	p, n := Detect([]string{l, l, l, l, l})
	if p == nil || p.Name() != "ingress-nginx" || n != 5 {
		t.Fatalf("detect %v %d", p, n)
	}
	var r Record
	p.Parse(l, &r)
	if r.Upstream != "ngx-web-80" || len(r.Tries) != 2 || r.Tries[0].Status != 502 || r.Tries[1].Response != 0.001 || r.ReqTime != 0.003 || r.Path != "/products/9" {
		t.Fatalf("%+v", r)
	}
}

func TestMalformedLines(t *testing.T) {
	p := CombinedKV()
	var r Record
	for _, l := range []string{
		"", "garbage", `1.2.3.4 - - [bad] "GET / HTTP/1.1" 2xx 0 "-" "-"`,
		`/docker-entrypoint.sh: Launching /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh`,
		`{"status":`,
	} {
		if p.Parse(l, &r) {
			t.Errorf("parsed %q", l)
		}
	}
	// A request line that isn't HTTP (a TLS hello on a plain port) still counts, as invalid.
	l := `198.51.100.9 - - [29/Nov/2026:09:07:26 +0000] "\x16\x03\x01\x00\xFC\x01" 400 157 "-" "-"`
	if !p.Parse(l, &r) || r.Status != 400 || NewPatterns().Of(r.Path) != "(invalid)" {
		t.Fatalf("%+v", r)
	}
	if !JSONAuto().Parse(`{"status": "404", "request": "GET /a?b HTTP/2.0", "http_cookie": "s=1", "nested": {"a": [1, {"b": "}"}]}, "request_time": 0.5}`, &r) ||
		r.Status != 404 || r.Path != "/a" || r.Proto != "HTTP/2.0" || r.ReqTime != 0.5 {
		t.Fatalf("json %+v", r)
	}
}

// The line the Connection tab and the docs offer is valid configuration that declares
// exactly the format the parser reads (1.5: it once lacked its closing quote).
func TestRecommendedLineIsConfiguration(t *testing.T) {
	dir := t.TempDir()
	main := dir + "/nginx.conf"
	conf := "events {}\nhttp {\n" + RecommendedLine + "\naccess_log /var/log/nginx/access.log watchlog;\n}\n"
	if err := os.WriteFile(main, []byte(conf), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := confRead(main)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Warnings) > 0 {
		t.Fatalf("warnings: %v", c.Warnings)
	}
	if got := c.Formats["watchlog"].Text; got != Recommended {
		t.Fatalf("format\n got %q\nwant %q", got, Recommended)
	}
}
