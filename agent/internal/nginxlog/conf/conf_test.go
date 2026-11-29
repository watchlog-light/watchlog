// SPDX-License-Identifier: AGPL-3.0-only

package conf

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
)

// recommended is nginxlog.Recommended (the lab's format); copied, as nginxlog imports this package.
const recommended = `$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" rt=$request_time uct=$upstream_connect_time uht=$upstream_header_time urt=$upstream_response_time ua="$upstream_addr" us="$upstream_status" cs=$upstream_cache_status sn="$server_name" rl=$request_length bs=$bytes_sent scheme=$scheme tls=$ssl_protocol uh="$proxy_host"`

// recordOpens swaps openFile for one that records every path, for the test's life.
func recordOpens(t *testing.T) func() []string {
	t.Helper()
	var mu sync.Mutex
	var opened []string
	orig := openFile
	openFile = func(name string) (io.ReadCloser, error) {
		mu.Lock()
		opened = append(opened, filepath.ToSlash(name))
		mu.Unlock()
		return orig(name)
	}
	t.Cleanup(func() { openFile = orig })
	return func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(opened)
	}
}

// writeTree writes files (path → content) under a new temp root.
func writeTree(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	for p, c := range files {
		full := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(c), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func mustRead(t *testing.T, root, main string) *Config {
	t.Helper()
	c, err := Read(root, main)
	if err != nil {
		t.Fatalf("Read(%s, %s): %v", root, main, err)
	}
	return c
}

func eq[T any](t *testing.T, what string, got, want T) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s:\n got %#v\nwant %#v", what, got, want)
	}
}

func serverNames(c *Config) []string {
	var out []string
	for _, s := range c.Servers {
		if len(s.Names) == 0 {
			out = append(out, "")
			continue
		}
		out = append(out, s.Names[0])
	}
	return out
}

func server(t *testing.T, c *Config, name string) Server {
	t.Helper()
	for _, s := range c.Servers {
		if slices.Contains(s.Names, name) {
			return s
		}
	}
	t.Fatalf("no server %q in %v", name, serverNames(c))
	return Server{}
}

func upstream(t *testing.T, c *Config, name string) Upstream {
	t.Helper()
	for _, u := range c.Upstreams {
		if u.Name == name {
			return u
		}
	}
	t.Fatalf("no upstream %q", name)
	return Upstream{}
}

// The lab's real configuration: the package layout (nginx.conf) and the official image's (n124.conf).
func TestLab(t *testing.T) {
	c := mustRead(t, "testdata/lab", "/etc/nginx/nginx.conf")
	eq(t, "warnings", c.Warnings, []string(nil))
	eq(t, "files", c.Files, 3)
	eq(t, "worker_processes", c.WorkerProcesses, 2)
	eq(t, "worker_connections", c.WorkerConnections, 768)
	eq(t, "rlimit", c.WorkerRlimitNofile, 0)
	eq(t, "error logs", c.ErrorLogs, []LogTarget{{Path: "/var/log/nginx/error.log", Level: "notice", Context: "main"}})
	eq(t, "access logs", c.AccessLogs, []AccessLog{{Path: "/var/log/nginx/access.log", Format: "watchlog", Context: "http"}})
	eq(t, "servers", serverNames(c), []string{"_", "shop.lab", "api.lab", "static.lab", ""})

	def := server(t, c, "_")
	eq(t, "default listens", def.Listens, []Listen{{Addr: "80", Default: true}, {Addr: "443", SSL: true, Default: true}})
	eq(t, "default flag", def.Default, true)

	shop := server(t, c, "shop.lab")
	eq(t, "shop names", shop.Names, []string{"shop.lab", "www.shop.lab"})
	eq(t, "shop listens", shop.Listens, []Listen{{Addr: "80"}, {Addr: "443", SSL: true}})
	eq(t, "shop cert", shop.Cert, "/etc/nginx/lab/shop.crt")
	eq(t, "shop upstreams", shop.ProxyUpstreams, []string{"checkout", "dead", "catalog"})
	eq(t, "shop default", shop.Default, false)
	eq(t, "api upstreams", server(t, c, "api.lab").ProxyUpstreams, []string{"catalog"})
	eq(t, "static upstreams", server(t, c, "static.lab").ProxyUpstreams, []string{"catalog"})
	eq(t, "status listens", c.Servers[4].Listens, []Listen{{Addr: "8080"}})

	co := upstream(t, c, "checkout")
	eq(t, "checkout servers", len(co.Servers), 3)
	eq(t, "checkout keepalive", co.Keepalive, 16)
	eq(t, "checkout balance", co.Balance, "round_robin")
	eq(t, "checkout server", co.Servers[2], UpServer{Addr: "172.31.0.12:3000", Weight: 1, MaxFails: 0, FailTimeout: "10s"})
	eq(t, "catalog servers", len(upstream(t, c, "catalog").Servers), 2)
	eq(t, "dead servers", len(upstream(t, c, "dead").Servers), 1)

	eq(t, "cache zones", c.CacheZones, []CacheZone{{Kind: "proxy", Path: "/var/cache/nginx/lab", Zone: "static_cache", MaxSize: 50 << 20}})
	eq(t, "limit zones", c.LimitZones, []LimitZone{
		{Kind: "req", Zone: "api_per_ip", Rate: "20r/s", Key: "$binary_remote_addr"},
		{Kind: "conn", Zone: "conn_per_ip", Key: "$binary_remote_addr"},
	})
	eq(t, "stub_status", c.StubStatus, []string{"8080:/nginx_status"})
	eq(t, "modules", c.Modules, []string{"stub_status"})

	// The lab's format is the one the Connection tab recommends, joined exactly.
	eq(t, "watchlog format", c.Formats["watchlog"], Format{Text: recommended, Escape: "default"})
	js := c.Formats["jsonlog"]
	eq(t, "jsonlog escape", js.Escape, "json")
	if !strings.HasPrefix(js.Text, `{"time":"$time_iso8601","remote_addr":"$remote_addr","request":"$request","status":$status,`) ||
		!strings.HasSuffix(js.Text, `"http_cookie":"$http_cookie"}`) {
		t.Errorf("jsonlog text: %s", js.Text)
	}
	eq(t, "combined", c.Formats["combined"], Format{Text: Combined, Escape: "default"})
	if len(c.Hash) != 64 {
		t.Errorf("hash %q", c.Hash)
	}

	// The official image's layout over the same include.
	n := mustRead(t, "testdata/lab", "/etc/nginx/n124.conf")
	eq(t, "n124 connections", n.WorkerConnections, 1024)
	eq(t, "n124 access", n.AccessLogs, []AccessLog{{Path: "/var/log/nginx/access.log", Format: "jsonlog", Context: "http"}})
	eq(t, "n124 error", n.ErrorLogs[0].Level, "warn")
	if n.Hash == c.Hash {
		t.Error("different configs gave the same hash")
	}
	if again := mustRead(t, "testdata/lab", "/etc/nginx/nginx.conf"); again.Hash != c.Hash {
		t.Error("hash is not stable")
	}
}

// Ubuntu's packaged layout: conf.d/*.conf and sites-enabled/*, relative snippet includes.
func TestUbuntu(t *testing.T) {
	opened := recordOpens(t)
	c := mustRead(t, "testdata/ubuntu", "/etc/nginx/nginx.conf")
	eq(t, "warnings", c.Warnings, []string(nil))
	eq(t, "worker_processes auto", c.WorkerProcesses, 0)
	eq(t, "worker_connections", c.WorkerConnections, 768)
	eq(t, "error logs", c.ErrorLogs, []LogTarget{{Path: "/var/log/nginx/error.log", Level: "error", Context: "main"}})
	eq(t, "access logs", c.AccessLogs, []AccessLog{{Path: "/var/log/nginx/access.log", Format: "combined", Context: "http"}})
	eq(t, "servers (sorted glob)", serverNames(c), []string{"blog.example.com", "_"})
	def := server(t, c, "_")
	eq(t, "default listens", def.Listens, []Listen{{Addr: "80", Default: true}, {Addr: "[::]:80", Default: true}})
	eq(t, "default", def.Default, true)
	eq(t, "blog passes", server(t, c, "blog.example.com").ProxyUpstreams, []string{"php", "unix:/run/php/php7.4-fpm.sock"})
	eq(t, "upstream", upstream(t, c, "php").Servers[0].Addr, "unix:/run/php/php8.3-fpm.sock")
	var rel []string
	for _, p := range opened() {
		rel = append(rel, strings.TrimPrefix(p, "testdata/ubuntu"))
	}
	eq(t, "read order", rel, []string{
		"/etc/nginx/nginx.conf",
		"/etc/nginx/mime.types",
		"/etc/nginx/conf.d/upstream.conf",
		"/etc/nginx/sites-enabled/blog",
		"/etc/nginx/snippets/fastcgi-php.conf",
		"/etc/nginx/sites-enabled/default",
	})
	eq(t, "files", c.Files, 6)
}

// The official Docker image's nginx.conf with its "main" format.
func TestDockerImage(t *testing.T) {
	c := mustRead(t, "testdata/docker", "/etc/nginx/nginx.conf")
	eq(t, "warnings", c.Warnings, []string(nil))
	eq(t, "main format", c.Formats["main"], Format{
		Text:   `$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" "$http_x_forwarded_for"`,
		Escape: "default",
	})
	eq(t, "access logs", c.AccessLogs, []AccessLog{{Path: "/var/log/nginx/access.log", Format: "main", Context: "http"}})
	eq(t, "error level", c.ErrorLogs[0].Level, "notice")
	eq(t, "connections", c.WorkerConnections, 1024)
	eq(t, "localhost listens", server(t, c, "localhost").Listens, []Listen{{Addr: "80"}, {Addr: "[::]:80"}})
}

// Comments and quotes with ; { #, multi-line json formats, upstream options, TLS,
// off/syslog/stdout logs, lua blocks, stream{}, a missing include, globs.
func TestEdge(t *testing.T) {
	opened := recordOpens(t)
	c := mustRead(t, "testdata/edge", "/etc/nginx/nginx.conf")
	eq(t, "warnings", c.Warnings, []string{"include /etc/nginx/missing/extra.conf: not found"})
	eq(t, "files", c.Files, 4)
	eq(t, "worker_processes", c.WorkerProcesses, 4)
	eq(t, "rlimit", c.WorkerRlimitNofile, 65535)
	eq(t, "connections", c.WorkerConnections, 4096)
	eq(t, "error logs", c.ErrorLogs, []LogTarget{
		{Path: "stderr", Level: "warn", Stderr: true, Context: "main"},
		{Path: "syslog:server=10.0.0.1", Level: "crit", Syslog: true, Context: "main"},
		{Path: "/var/log/nginx/http-error.log", Level: "error", Context: "http"},
	})

	eq(t, "tricky format", c.Formats["tricky"].Text, `$remote_addr "a;b" {c} #notacomment 'q' and "double" ${host}x`)
	eq(t, "jsonl format", c.Formats["jsonl"], Format{Text: `{"time":"$time_iso8601","status":$status,"uri":"$request_uri"}`, Escape: "json"})
	eq(t, "plain format", c.Formats["plain"], Format{Text: `$request`, Escape: "none"})

	// stream{} servers and upstreams are not http sites.
	eq(t, "servers", serverNames(c), []string{"a.example.com", "b.example.com", "secure.example.com", "status.local"})
	eq(t, "upstreams", len(c.Upstreams), 3)
	app := upstream(t, c, "app")
	eq(t, "app", app, Upstream{Name: "app", Keepalive: 32, Balance: "least_conn", Servers: []UpServer{
		{Addr: "10.0.1.1:8080", Weight: 5, MaxFails: 3, FailTimeout: "30s"},
		{Addr: "10.0.1.2:8080", Weight: 1, MaxFails: 1, FailTimeout: "10s"},
		{Addr: "10.0.1.3:8080", Weight: 1, MaxFails: 1, FailTimeout: "10s", Backup: true},
		{Addr: "10.0.1.4:8080", Weight: 1, MaxFails: 1, FailTimeout: "10s", Down: true},
	}})
	eq(t, "ip_hash", upstream(t, c, "sticky").Balance, "ip_hash")
	eq(t, "hash", upstream(t, c, "hashed").Balance, "hash")

	a := server(t, c, "a.example.com")
	eq(t, "a names", a.Names, []string{"a.example.com", "alias.example.com"})
	eq(t, "a default", a.Default, true)
	eq(t, "a passes", a.ProxyUpstreams, []string{"backend.internal:80"})
	b := server(t, c, "b.example.com")
	eq(t, "b implicit listen", b.Listens, []Listen{{Addr: "80"}})
	eq(t, "b passes", b.ProxyUpstreams, []string{"hashed"})
	sec := server(t, c, "secure.example.com")
	eq(t, "secure listens", sec.Listens, []Listen{{Addr: "443", SSL: true, HTTP2: true}, {Addr: "[::]:443", SSL: true, HTTP2: true}})
	eq(t, "secure cert", sec.Cert, "/etc/nginx/tls/secure.crt")
	eq(t, "secure passes", sec.ProxyUpstreams, []string{"app", "10.9.9.9:50051", "example.org:443"})
	st := server(t, c, "status.local")
	eq(t, "status listen", st.Listens, []Listen{{Addr: "127.0.0.1:80"}})
	eq(t, "status passes", st.ProxyUpstreams, []string{"sticky"})

	eq(t, "access logs", c.AccessLogs, []AccessLog{
		{Path: "/var/log/nginx/a.log", Format: "combined", Context: "server", Server: "a.example.com"},
		{Path: "/dev/stdout", Format: "plain", Stdout: true, Context: "server", Server: "b.example.com"},
		{Path: "/var/log/nginx/edge.log", Format: "tricky", Context: "http", Buffered: true},
		{Path: "/etc/nginx/logs/relative.log", Format: "combined", Context: "http"},
		{Off: true, Context: "server", Server: "secure.example.com"},
		{Path: "syslog:server=10.0.0.1,tag=nginx", Format: "combined", Syslog: true, Context: "server", Server: "status.local"},
		{Off: true, Context: "location", Server: "status.local"},
		{Path: "/var/log/nginx/posts.log", Format: "jsonl", Context: "location", Server: "status.local", Buffered: true},
	})
	eq(t, "cache zones", c.CacheZones, []CacheZone{{Kind: "fastcgi", Path: "/var/cache/nginx/fcgi", Zone: "fcgi"}})
	eq(t, "stub_status", c.StubStatus, []string{"127.0.0.1:80:/status"})
	eq(t, "modules", c.Modules, []string{"plus_api", "stub_status", "vts"})

	for _, p := range opened() {
		if strings.Contains(p, "/tls/") {
			t.Errorf("opened %s", p)
		}
	}
}

// Read opens only configuration files, and Cert only the certificate: never the key.
func TestNeverOpensKeys(t *testing.T) {
	// A copy of the lab with a real certificate generated now (no key material is committed).
	root := t.TempDir()
	if err := os.CopyFS(root, os.DirFS("testdata/lab")); err != nil {
		t.Fatal(err)
	}
	writeSelfSigned(t, filepath.Join(root, "etc/nginx/lab/shop.crt"), "shop.lab", []string{"shop.lab", "www.shop.lab"})

	opened := recordOpens(t)
	c := mustRead(t, root, "/etc/nginx/nginx.conf")
	certs := map[string]bool{}
	for _, s := range c.Servers {
		if s.Cert == "" || certs[s.Cert] {
			continue
		}
		certs[s.Cert] = true
		info, err := Cert(root, s.Cert)
		if err != nil {
			t.Fatalf("Cert(%s): %v", s.Cert, err)
		}
		eq(t, "cert subject", info.Subject, "shop.lab")
		eq(t, "cert names", info.DNSNames, []string{"shop.lab", "www.shop.lab"})
	}
	allowed := map[string]bool{
		"/etc/nginx/nginx.conf":   true,
		"/etc/nginx/mime.types":   true,
		"/etc/nginx/lab/lab.conf": true,
		"/etc/nginx/lab/shop.crt": true,
	}
	got := opened()
	if len(got) == 0 {
		t.Fatal("nothing recorded")
	}
	for _, p := range got {
		rel := strings.TrimPrefix(p, filepath.ToSlash(root))
		if strings.HasSuffix(rel, ".key") || !allowed[rel] {
			t.Errorf("opened %s", rel)
		}
	}

	// An include that names a key file is refused without opening it.
	root2 := writeTree(t, map[string]string{
		"etc/nginx/nginx.conf": "http { include /etc/nginx/x.key; include /etc/nginx/pem.conf; }",
		"etc/nginx/x.key":      "poison",
		"etc/nginx/pem.conf":   "-----BEGIN " + "PRIVATE KEY-----\nAAAA\n",
	})
	before := len(opened())
	c2 := mustRead(t, root2, "/etc/nginx/nginx.conf")
	for _, p := range opened()[before:] {
		if strings.HasSuffix(p, ".key") {
			t.Errorf("opened %s", p)
		}
	}
	eq(t, "key include warnings", c2.Warnings, []string{
		"include /etc/nginx/x.key: refused (key file)",
		"include /etc/nginx/pem.conf: refused (holds a private key)",
	})
	eq(t, "files", c2.Files, 1)
}

func TestDefaults(t *testing.T) {
	root := writeTree(t, map[string]string{
		"etc/nginx/nginx.conf": "events {}\nhttp { server { listen 8000; } }\n",
	})
	c := mustRead(t, root, "/etc/nginx/nginx.conf")
	eq(t, "worker_processes", c.WorkerProcesses, 1)
	eq(t, "worker_connections", c.WorkerConnections, 512)
	eq(t, "default access log", c.AccessLogs, []AccessLog{{Path: "/var/log/nginx/access.log", Format: "combined", Context: "http", Default: true}})
	eq(t, "default error log", c.ErrorLogs, []LogTarget{{Path: "/var/log/nginx/error.log", Level: "error", Context: "main", Default: true}})
	eq(t, "combined", c.Formats["combined"].Text, Combined)

	// Every server logs on its own: the compiled default is not used.
	root = writeTree(t, map[string]string{
		"etc/nginx/nginx.conf": "http { server { access_log /a.log; } }",
	})
	c = mustRead(t, root, "/etc/nginx/nginx.conf")
	eq(t, "no default", len(c.AccessLogs), 1)

	// A source build: relative logs resolve against the prefix, not conf/.
	root = writeTree(t, map[string]string{
		"usr/local/nginx/conf/nginx.conf": "error_log logs/error.log info; http { access_log logs/access.log; }",
	})
	c = mustRead(t, root, "/usr/local/nginx/conf/nginx.conf")
	eq(t, "prefix", c.Prefix, "/usr/local/nginx")
	eq(t, "error log", c.ErrorLogs[0].Path, "/usr/local/nginx/logs/error.log")
	eq(t, "access log", c.AccessLogs[0].Path, "/usr/local/nginx/logs/access.log")

	if _, err := Read(root, "/etc/nginx/nginx.conf"); err == nil {
		t.Error("a missing main file is an error")
	}
}

func TestModules(t *testing.T) {
	for _, tc := range []struct {
		main, conf string
		want       []string
	}{
		{"/etc/angie/angie.conf", "http { server { location /status/ { api /status/; } } }", []string{"angie_api"}},
		{"/etc/nginx/nginx.conf", "http { server { location /status/ { api /status/; } } }", []string{"angie_api"}},
		{"/etc/nginx/nginx.conf", "http { server { location /api { api; } } }", []string{"plus_api"}},
		{"/etc/nginx/nginx.conf", "http { vhost_traffic_status_zone; }", []string{"vts"}},
		{"/etc/nginx/nginx.conf", "http { server { stub_status; } }", []string{"stub_status"}},
	} {
		root := writeTree(t, map[string]string{tc.main: tc.conf})
		c := mustRead(t, root, tc.main)
		eq(t, tc.conf, c.Modules, tc.want)
	}
}

func TestCaps(t *testing.T) {
	files := map[string]string{"etc/nginx/nginx.conf": "worker_processes 3;\nhttp { include /etc/nginx/many/*.conf; }\n"}
	for i := range 600 {
		files[fmt.Sprintf("etc/nginx/many/%03d.conf", i)] = fmt.Sprintf("log_format f%d '$status';\n", i)
	}
	c := mustRead(t, writeTree(t, files), "/etc/nginx/nginx.conf")
	eq(t, "files", c.Files, maxFiles)
	eq(t, "warnings", c.Warnings, []string{"file cap of 500 reached; later includes skipped"})
	eq(t, "formats", len(c.Formats), maxFiles) // 499 read + combined
	eq(t, "rest still read", c.WorkerProcesses, 3)

	big := strings.Repeat("# filler line to pass the byte cap\n", (maxBytes/35)+10)
	root := writeTree(t, map[string]string{
		"etc/nginx/nginx.conf": "worker_processes 5;\ninclude /etc/nginx/big.conf;\ninclude /etc/nginx/after.conf;\n",
		"etc/nginx/big.conf":   big,
		"etc/nginx/after.conf": "worker_rlimit_nofile 9;",
	})
	c = mustRead(t, root, "/etc/nginx/nginx.conf")
	eq(t, "byte cap warnings", c.Warnings, []string{"byte cap of 8 MiB reached at /etc/nginx/big.conf; it and later includes skipped"})
	eq(t, "byte cap files", c.Files, 1)
	eq(t, "before cap", c.WorkerProcesses, 5)
	eq(t, "after cap", c.WorkerRlimitNofile, 0)
}

func TestSyntaxProblems(t *testing.T) {
	root := writeTree(t, map[string]string{
		"etc/nginx/nginx.conf": "worker_processes 2;\nhttp {\n  server { listen 81; }\n",
		"etc/nginx/loop.conf":  "include /etc/nginx/loop.conf;\nworker_processes 7;\n",
	})
	c := mustRead(t, root, "/etc/nginx/nginx.conf")
	eq(t, "unclosed: what came before is kept", c.WorkerProcesses, 2)
	eq(t, "unclosed: server kept", len(c.Servers), 1)
	eq(t, "unclosed warning", c.Warnings, []string{`/etc/nginx/nginx.conf: line 2: block "http" not closed`})

	c = mustRead(t, root, "/etc/nginx/loop.conf")
	eq(t, "loop", c.Warnings, []string{"include /etc/nginx/loop.conf: include loop"})
	eq(t, "loop value", c.WorkerProcesses, 7)
}

// Nginx keeps an escaped space as backslash and space, in one word; ${x} keeps its braces.
func TestLexer(t *testing.T) {
	src := `a "b;c" 'd\'e' f\ g ${x}y {
	# comment ; {
	content_by_lua_block { local s = "}" -- }
	} next;
}`
	l := newLexer([]byte(src))
	var got []string
	for {
		tok, err := l.next()
		if err != nil {
			t.Fatal(err)
		}
		if tok.kind == tEOF {
			break
		}
		switch tok.kind {
		case tWord:
			got = append(got, "w:"+tok.text)
		case tSemi:
			got = append(got, ";")
		case tOpen:
			got = append(got, "{")
			if len(got) > 1 && got[len(got)-2] == "w:content_by_lua_block" {
				if err := l.skipRaw(); err != nil {
					t.Fatal(err)
				}
				got = append(got, "raw")
			}
		case tClose:
			got = append(got, "}")
		}
	}
	eq(t, "tokens", got, []string{"w:a", "w:b;c", "w:d'e", `w:f\ g`, "w:${x}y", "{", "w:content_by_lua_block", "{", "raw", "w:next", ";", "}"})
}

func TestMainFromCmdline(t *testing.T) {
	for in, want := range map[string]string{
		"nginx: master process /usr/sbin/nginx -c /etc/nginx/nginx.conf":        "/etc/nginx/nginx.conf",
		"nginx: master process /usr/sbin/nginx -c /opt/conf/site.conf":          "/opt/conf/site.conf",
		"/usr/sbin/nginx\x00-c\x00/srv/nginx.conf\x00":                          "/srv/nginx.conf",
		"/usr/sbin/nginx\x00-g\x00daemon off;\x00":                              "/etc/nginx/nginx.conf",
		"nginx: master process nginx -g daemon off;":                            "/etc/nginx/nginx.conf",
		"nginx: master process /usr/local/nginx/sbin/nginx -p /usr/local/nginx": "/usr/local/nginx/conf/nginx.conf",
		"nginx: master process nginx -p /opt/ng/ -c conf/alt.conf":              "/opt/ng/conf/alt.conf",
		"angie: master process /usr/sbin/angie":                                 "/etc/angie/angie.conf",
		"":                                                                      "/etc/nginx/nginx.conf",
	} {
		eq(t, fmt.Sprintf("%q", in), MainFromCmdline(in), want)
	}
}
