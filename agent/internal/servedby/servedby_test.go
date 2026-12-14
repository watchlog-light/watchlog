// SPDX-License-Identifier: AGPL-3.0-only

package servedby

import (
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"

	"github.com/watchlog-light/watchlog/agent/internal/nginxlog/conf"
)

// Uptime's "Served by" on Server fleets (ADR-290): what serves each host nginx's server
// names and Traefik's router labels route, from a fake configuration, fake labels and fake
// listeners.

func readConf(t testing.TB, text string) *conf.Config {
	t.Helper()
	root := t.TempDir()
	p := filepath.Join(root, "etc/nginx/nginx.conf")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	c, err := conf.Read(root, "/etc/nginx/nginx.conf")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

const hostConf = `
events {}
http {
  upstream api_pool { server 127.0.0.1:9000; server 127.0.0.1:9001 down; }
  upstream remote_pool { server 10.0.0.9:80; }
  upstream mixed { server 127.0.0.1:9000; server 10.0.0.9:80; }
  server { listen 80; server_name Shop.Example.com www.example.com.; location / { proxy_pass http://127.0.0.1:3000; } }
  server { listen 80; server_name api.example.com; location / { proxy_pass http://api_pool; } }
  server { listen 80; server_name app.example.com; location / { proxy_pass http://unix:/run/gunicorn.sock:/; } }
  server { listen 80; server_name billing.example.com; location / { proxy_pass http://localhost:8081/; } }
  server { listen 80; server_name own.example.com; location / { proxy_pass http://203.0.113.7:3000; } }
  server { listen 80; server_name ctr.example.com; location / { proxy_pass http://172.18.0.5:8080; } }
  server { listen 80; server_name far.example.com; location / { proxy_pass http://remote_pool; } }
  server { listen 80; server_name both.example.com; location / { proxy_pass http://mixed; } }
  server { listen 80; server_name nobody.example.com; location / { proxy_pass http://127.0.0.1:5555; } }
  server { listen 80; server_name static.example.com; root /srv/www; }
  server { listen 80; server_name php.example.com; location ~ \.php$ { fastcgi_pass unix:/run/php/php8.2-fpm.sock; } }
  server { listen 80; server_name *.wild.example.com ~^(?<sub>.+)\.re\.example\.com$ _ "" localhost $hostname; location / { proxy_pass http://127.0.0.1:3000; } }
  server { listen 80 default_server; location / { proxy_pass http://127.0.0.1:3000; } }
}
`

func hostLocal() *Local {
	l := NewLocal()
	l.AddListener(Workload("Service", "shop.service"), 3000)
	l.AddListener(Workload("ProcessGroup", "api"), 9000)
	// Docker's proxy listens on the published port; the container serves it.
	l.AddListener(Workload("Service", "docker.service"), 8081)
	l.AddContainer("billing-api", "billing", []string{"172.18.0.4"}, []uint16{8081})
	l.AddContainer("catalog", "catalog", []string{"172.18.0.5"}, nil)
	l.AddSocket(Workload("ProcessGroup", "gunicorn"), "/run/gunicorn.sock")
	l.AddSocket(Workload("Service", "php8.2-fpm.service"), "/run/php/php8.2-fpm.sock")
	l.AddAddr(netip.MustParseAddr("203.0.113.7"))
	return l
}

func TestNginxOnTheHost(t *testing.T) {
	site := NginxSite{Config: readConf(t, hostConf), Self: Workload("Service", "nginx.service")}
	got := Routes([]NginxSite{site}, nil, hostLocal())
	r := func(host, kind, name string) Route {
		return Route{Host: host, Kind: kind, Name: name, Source: SourceNginx}
	}
	want := []Route{
		r("api.example.com", Process, "api"),
		r("app.example.com", Process, "gunicorn"),
		r("billing.example.com", Container, "billing-api"),
		r("both.example.com", Process, "api"),
		r("both.example.com", Unit, "nginx.service"),
		r("ctr.example.com", Container, "catalog"),
		r("far.example.com", Unit, "nginx.service"),
		r("nobody.example.com", Unit, "nginx.service"),
		r("own.example.com", Unit, "shop.service"),
		r("php.example.com", Unit, "php8.2-fpm.service"),
		r("shop.example.com", Unit, "shop.service"),
		r("static.example.com", Unit, "nginx.service"),
		r("www.example.com", Unit, "shop.service"),
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("routes:\n got %v\nwant %v", got, want)
	}
}

func TestNginxInAContainer(t *testing.T) {
	cfg := readConf(t, `
events {}
http {
  upstream app { server app:3000; }
  server { listen 80; server_name shop.example.com; location / { proxy_pass http://app; } }
  server { listen 80; server_name admin.example.com; location / { proxy_pass http://admin-1:8080; } }
  server { listen 80; server_name self.example.com; location / { proxy_pass http://127.0.0.1:3000; } }
  server { listen 80; server_name sock.example.com; location / { proxy_pass http://unix:/run/gunicorn.sock; } }
  server { listen 80; server_name host.example.com; location / { proxy_pass http://172.17.0.1:3000; } }
  server { listen 80; server_name twice.example.com; location / { proxy_pass http://worker:80; } }
}
`)
	l := hostLocal()
	l.AddAddr(netip.MustParseAddr("172.17.0.1"))
	l.AddContainer("shop-app-1", "app", []string{"172.18.0.6"}, nil)
	l.AddContainer("admin-1", "admin", nil, nil)
	// Two Compose projects with a service "worker": neither is named by it.
	l.AddContainer("a-worker-1", "worker", nil, nil)
	l.AddContainer("b-worker-1", "worker", nil, nil)
	site := NginxSite{Config: cfg, Self: Thing{Kind: Container, Name: "shop-nginx-1"}, InContainer: true}
	got := Routes([]NginxSite{site}, nil, l)
	r := func(host, kind, name string) Route {
		return Route{Host: host, Kind: kind, Name: name, Source: SourceNginx}
	}
	want := []Route{
		r("admin.example.com", Container, "admin-1"),
		r("host.example.com", Unit, "shop.service"),
		r("self.example.com", Container, "shop-nginx-1"),
		r("shop.example.com", Container, "shop-app-1"),
		r("sock.example.com", Container, "shop-nginx-1"),
		r("twice.example.com", Container, "shop-nginx-1"),
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("routes:\n got %v\nwant %v", got, want)
	}
}

func TestNginxWithoutAName(t *testing.T) {
	if got := Nginx(NginxSite{Config: readConf(t, hostConf)}, hostLocal()); got != nil {
		t.Errorf("an nginx that isn't named gives no routes, got %v", got)
	}
	if got := Nginx(NginxSite{Self: Thing{Kind: Unit, Name: "nginx.service"}}, hostLocal()); got != nil {
		t.Errorf("no configuration gives no routes, got %v", got)
	}
}

func TestTraefikHosts(t *testing.T) {
	labels := map[string]string{
		"traefik.enable":                     "true",
		"traefik.http.routers.shop.rule":     "Host(`Shop.Example.com`) && PathPrefix(`/api`)",
		"Traefik.HTTP.Routers.Www.Rule":      "Host(`www.example.com`, \"old.example.com\") || HostHeader(`legacy.example.com`)",
		"traefik.http.routers.v3.rule":       "Host(`v3.example.com`) || Host(`v3b.example.com`)",
		"traefik.http.routers.re.rule":       "HostRegexp(`{sub:[a-z]+}.example.com`) || HostSNI(`tcp.example.com`)",
		"traefik.http.routers.not.rule":      "PathPrefix(`/`) && !Host(`excluded.example.com`)",
		"traefik.http.routers.wild.rule":     "Host(`*.example.com`)",
		"traefik.http.routers.shop.tls":      "true",
		"traefik.http.routers.shop.service":  "Host(`service-label.example.com`)",
		"traefik.tcp.routers.db.rule":        "HostSNI(`db.example.com`)",
		"traefik.http.routers.a.b.rule":      "Host(`dotted.example.com`)",
		"traefik.http.middlewares.auth.rule": "Host(`middleware.example.com`)",
		// Never read: a middleware's users carry password hashes.
		"traefik.http.middlewares.auth.basicauth.users": "admin:$apr1$Host(`leak.example.com`)",
		"com.docker.compose.service":                    "Host(`compose.example.com`)",
	}
	got := TraefikHosts(labels)
	want := []string{"legacy.example.com", "old.example.com", "shop.example.com", "v3.example.com", "v3b.example.com", "www.example.com"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("hosts:\n got %v\nwant %v", got, want)
	}
	if got := TraefikHosts(nil); got != nil {
		t.Errorf("no labels: %v", got)
	}
	many := map[string]string{}
	for i := range 30 {
		many["traefik.http.routers.r"+strconv.Itoa(i)+".rule"] = fmt.Sprintf("Host(`h%02d.example.com`)", i)
	}
	if got := TraefikHosts(many); len(got) != MaxContainerHosts || got[0] != "h00.example.com" {
		t.Errorf("capped at %d, sorted: %v", MaxContainerHosts, got)
	}
}

func TestHostname(t *testing.T) {
	for in, want := range map[string]string{
		"Shop.Example.COM.": "shop.example.com",
		"203.0.113.7":       "203.0.113.7",
		"my_host.internal":  "my_host.internal",
	} {
		if got, ok := Hostname(in); !ok || got != want {
			t.Errorf("Hostname(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	for _, in := range []string{"", "_", "localhost", "*.example.com", ".example.com", "~^www", "$host", "a b", "[::1]", "ex*ample.com"} {
		if got, ok := Hostname(in); ok {
			t.Errorf("Hostname(%q) = %q; want none", in, got)
		}
	}
}

func TestRoutesSortedDedupedCapped(t *testing.T) {
	var traefik []ContainerHosts
	for i := range 150 {
		traefik = append(traefik, ContainerHosts{Name: fmt.Sprintf("c%03d", i),
			Hosts: []string{fmt.Sprintf("h%03d.example.com", i), fmt.Sprintf("g%03d.example.com", i)}})
	}
	traefik = append(traefik, traefik[0])
	got := Routes(nil, traefik, NewLocal())
	if len(got) != MaxRoutes {
		t.Fatalf("len %d, want %d", len(got), MaxRoutes)
	}
	if got[0] != (Route{Host: "g000.example.com", Kind: Container, Name: "c000", Source: SourceTraefik}) || got[1].Host != "g001.example.com" {
		t.Errorf("sorted by host first: %v", got[:2])
	}
	if got := Routes(nil, nil, nil); got == nil || len(got) != 0 {
		t.Errorf("nothing routed is an empty list, not null: %#v", got)
	}
}

func TestSplitHostPort(t *testing.T) {
	for in, want := range map[string]struct {
		host string
		port uint16
	}{
		"127.0.0.1:8080": {"127.0.0.1", 8080},
		"[::1]:9000":     {"::1", 9000},
		"[::1]":          {"::1", 80},
		"app":            {"app", 80},
		"app:x":          {"", 0},
	} {
		h, p := splitHostPort(in)
		if h != want.host || p != want.port {
			t.Errorf("splitHostPort(%q) = %q, %d", in, h, p)
		}
	}
}

// BenchmarkRoutes is one server's list: an nginx with 200 server blocks (half through 50
// upstreams), 100 containers with Traefik routers, 100 listeners. SPEC §6.1: it runs once
// a minute, beside the inventory snapshot.
func BenchmarkRoutes(b *testing.B) {
	text := "events {}\nhttp {\n"
	for i := range 50 {
		text += fmt.Sprintf("upstream u%d { server 127.0.0.1:%d; server 10.0.0.%d:80; }\n", i, 9000+i, i)
	}
	for i := range 200 {
		pass := fmt.Sprintf("http://127.0.0.1:%d", 3000+i%100)
		if i%2 == 1 {
			pass = fmt.Sprintf("http://u%d", i%50)
		}
		text += fmt.Sprintf("server { listen 80; server_name s%d.example.com www.s%d.example.com; location / { proxy_pass %s; } }\n", i, i, pass)
	}
	text += "}\n"
	site := NginxSite{Config: readConf(b, text), Self: Thing{Kind: Unit, Name: "nginx.service"}}
	l := NewLocal()
	for i := range 100 {
		l.AddListener(Workload("ProcessGroup", fmt.Sprintf("app-%d", i)), uint16(3000+i))
	}
	var traefik []ContainerHosts
	for i := range 100 {
		traefik = append(traefik, ContainerHosts{Name: fmt.Sprintf("web-%d", i), Hosts: []string{fmt.Sprintf("t%d.example.com", i)}})
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if len(Routes([]NginxSite{site}, traefik, l)) != MaxRoutes {
			b.Fatal("capped list expected")
		}
	}
}

// BenchmarkTraefikHosts is one container's labels (30, three router rules): read once per
// container, when it first appears.
func BenchmarkTraefikHosts(b *testing.B) {
	labels := map[string]string{}
	for i := range 27 {
		labels[fmt.Sprintf("com.example.label-%d", i)] = "value"
	}
	labels["traefik.http.routers.a.rule"] = "Host(`a.example.com`) && PathPrefix(`/`)"
	labels["traefik.http.routers.b.rule"] = "Host(`b.example.com`, `c.example.com`)"
	labels["traefik.http.routers.c.rule"] = "HostRegexp(`{x:.+}`)"
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if len(TraefikHosts(labels)) != 3 {
			b.Fatal("three hosts expected")
		}
	}
}

func TestSocketPaths(t *testing.T) {
	cfg := readConf(t, hostConf+"\nhttp { upstream sock { server unix:/run/a.sock; } }\n")
	got := SocketPaths([]NginxSite{{Config: cfg, Self: Thing{Kind: Unit, Name: "nginx.service"}},
		{Config: cfg, Self: Thing{Kind: Container, Name: "web"}, InContainer: true}, {}})
	want := []string{"/run/a.sock", "/run/gunicorn.sock", "/run/php/php8.2-fpm.sock"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("socket paths: %v, want %v", got, want)
	}
}
