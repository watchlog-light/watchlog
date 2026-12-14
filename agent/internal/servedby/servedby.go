// SPDX-License-Identifier: AGPL-3.0-only

// Package servedby works out, on a server, what serves each host name its reverse proxies
// route: Uptime's "Served by" suggestions on Server fleets (ADR-290), as Ingresses give them
// on Kubernetes.
//   - nginx: each http server block's exact server names, followed through its proxy_pass
//     (directly or through an upstream). A target on this server (loopback, the server's own
//     addresses, a container's address, a unix socket) names what listens there: a systemd
//     service, a process group or a container. Any other target, or none, names the nginx
//     itself.
//   - Traefik on Docker: a container's router rules (labels traefik.http.routers.<r>.rule),
//     their Host() values only, name that container. No other label is read: some carry
//     basic-auth hashes.
//
// It opens nothing itself: the nginx configuration is the one the nginx log reader already
// reads (which never opens a key or password file), the labels come from Docker's container
// list, the listeners from the process groups' scan.
package servedby

import (
	"net/netip"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/nginxlog/conf"
)

// MaxRoutes caps the routes one server sends.
const MaxRoutes = 200

// MaxContainerHosts caps the Traefik hosts read from one container.
const MaxContainerHosts = 20

// The kinds of things, as the backend's Served by names them.
const (
	Unit      = "unit"
	Process   = "process"
	Container = "container"
)

// The sources, as the backend's Served by names them.
const (
	SourceNginx   = "nginx"
	SourceTraefik = "traefik"
)

// Thing is what serves a host: a systemd service (its unit), a process group or a container.
type Thing struct {
	Kind, Name string
}

// Workload turns the agent's other names ("Service", "ProcessGroup") into a Thing.
func Workload(kind, name string) Thing {
	switch kind {
	case "Service":
		return Thing{Kind: Unit, Name: name}
	case "ProcessGroup":
		return Thing{Kind: Process, Name: name}
	}
	return Thing{}
}

// Route is one host and what serves it, as the inventory sends it.
type Route struct {
	Host   string `json:"host"`
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Source string `json:"source"`
}

// Local is what listens where on this server, from the agent's other collectors.
type Local struct {
	ports      map[uint16]Thing
	published  map[uint16]bool
	sockets    map[string]Thing
	addrs      map[netip.Addr]bool
	containers map[netip.Addr]string
	names      map[string]string
}

// NewLocal returns an empty Local.
func NewLocal() *Local {
	return &Local{ports: map[uint16]Thing{}, published: map[uint16]bool{}, sockets: map[string]Thing{},
		addrs: map[netip.Addr]bool{}, containers: map[netip.Addr]string{}, names: map[string]string{}}
}

// AddListener records a service's or a process group's listening TCP port. A container that
// publishes the port wins: Docker's own proxy listens there for it.
func (l *Local) AddListener(t Thing, port uint16) {
	if t.Name == "" || l.published[port] {
		return
	}
	if _, taken := l.ports[port]; !taken {
		l.ports[port] = t
	}
}

// AddSocket records a service's or a process group's listening unix socket.
func (l *Local) AddSocket(t Thing, path string) {
	if t.Name != "" && path != "" {
		if _, taken := l.sockets[path]; !taken {
			l.sockets[path] = t
		}
	}
}

// AddAddr records one of the server's own addresses.
func (l *Local) AddAddr(a netip.Addr) {
	if a.IsValid() {
		l.addrs[a.Unmap()] = true
	}
}

// AddContainer records a container: its addresses on its networks, the host ports it
// publishes, and the names other containers reach it by (its own and its Compose service's).
// A Compose service name two containers share names neither.
func (l *Local) AddContainer(name, service string, ips []string, published []uint16) {
	if name == "" {
		return
	}
	t := Thing{Kind: Container, Name: name}
	for _, ip := range ips {
		if a, err := netip.ParseAddr(ip); err == nil {
			l.containers[a.Unmap()] = name
		}
	}
	for _, p := range published {
		l.ports[p] = t
		l.published[p] = true
	}
	for _, n := range []string{name, service} {
		n = strings.ToLower(n)
		if n == "" {
			continue
		}
		if prev, ok := l.names[n]; ok && prev != name {
			l.names[n] = ""
			continue
		}
		l.names[n] = name
	}
}

// resolve names what listens at an nginx target ("127.0.0.1:8080", "[::1]:80", "app:3000",
// "unix:/run/app.sock") on this server; false when it isn't on this server or nothing
// known listens there. In a container, loopback, unix sockets and names are its own.
func (l *Local) resolve(addr string, inContainer bool) (Thing, bool) {
	if l == nil {
		return Thing{}, false
	}
	if p, ok := strings.CutPrefix(addr, "unix:"); ok {
		if inContainer {
			return Thing{}, false
		}
		t, ok := l.sockets[p]
		return t, ok
	}
	host, port := splitHostPort(addr)
	if port == 0 {
		return Thing{}, false
	}
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	if a, err := netip.ParseAddr(host); err == nil {
		a = a.Unmap()
		switch {
		case a.IsLoopback() || a.IsUnspecified():
			if inContainer {
				return Thing{}, false
			}
			t, ok := l.ports[port]
			return t, ok
		case l.addrs[a]:
			t, ok := l.ports[port]
			return t, ok
		}
		if name, ok := l.containers[a]; ok {
			return Thing{Kind: Container, Name: name}, true
		}
		return Thing{}, false
	}
	// Docker's DNS: another container by its name or Compose service, from a container.
	if inContainer {
		if name := l.names[strings.ToLower(host)]; name != "" {
			return Thing{Kind: Container, Name: name}, true
		}
	}
	return Thing{}, false
}

// splitHostPort splits "host:port", "[v6]:port" or "host" (port 80, as nginx's default).
func splitHostPort(a string) (string, uint16) {
	host, port := a, "80"
	if strings.HasPrefix(a, "[") {
		end := strings.IndexByte(a, ']')
		if end < 0 {
			return "", 0
		}
		host = a[1:end]
		if p, ok := strings.CutPrefix(a[end+1:], ":"); ok {
			port = p
		}
	} else if i := strings.LastIndexByte(a, ':'); i >= 0 {
		host, port = a[:i], a[i+1:]
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil {
		return "", 0
	}
	return host, uint16(n)
}

// Hostname is a name as a monitor's address has it: lower case, without a trailing dot.
// False for wildcards, regular expressions, variables, "_", "localhost" and anything else
// that isn't one exact host name.
func Hostname(n string) (string, bool) {
	n = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(n), "."))
	if n == "" || n == "_" || n == "localhost" || len(n) > 253 || n[0] == '.' || n[0] == '-' {
		return "", false
	}
	for i := 0; i < len(n); i++ {
		c := n[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '.' && c != '-' && c != '_' {
			return "", false
		}
	}
	return n, true
}

// NginxSite is one nginx: its configuration as last read, the thing it is, and whether it
// runs in a container (its loopback, sockets and names are then the container's).
type NginxSite struct {
	Config      *conf.Config
	Self        Thing
	InContainer bool
}

// Nginx is what serves each exact server name of one nginx's http server blocks.
func Nginx(site NginxSite, l *Local) []Route {
	cfg := site.Config
	if cfg == nil || site.Self.Name == "" {
		return nil
	}
	ups := make(map[string][]string, len(cfg.Upstreams))
	for _, u := range cfg.Upstreams {
		addrs := []string{}
		for _, s := range u.Servers {
			if !s.Down {
				addrs = append(addrs, s.Addr)
			}
		}
		ups[u.Name] = addrs
	}
	var out []Route
	var hosts []string
	var things []Thing
	for _, s := range cfg.Servers {
		hosts = hosts[:0]
		for _, n := range s.Names {
			if h, ok := Hostname(n); ok && !slices.Contains(hosts, h) {
				hosts = append(hosts, h)
			}
		}
		if len(hosts) == 0 {
			continue
		}
		things = targets(things[:0], s.ProxyUpstreams, ups, site, l)
		for _, h := range hosts {
			for _, t := range things {
				out = append(out, Route{Host: h, Kind: t.Kind, Name: t.Name, Source: SourceNginx})
			}
		}
	}
	return out
}

// targets are what a server block's passes reach: what listens there on this server, or the
// nginx itself for a target elsewhere, one nothing known listens on, or no target at all.
func targets(out []Thing, passes []string, ups map[string][]string, site NginxSite, l *Local) []Thing {
	add := func(t Thing) {
		if !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	if len(passes) == 0 {
		add(site.Self)
		return out
	}
	for _, p := range passes {
		addrs, ok := ups[p]
		if !ok {
			addrs = []string{p}
		}
		if len(addrs) == 0 {
			add(site.Self)
		}
		for _, a := range addrs {
			if t, ok := l.resolve(a, site.InContainer); ok {
				add(t)
			} else {
				add(site.Self)
			}
		}
	}
	return out
}

// TraefikHosts are the hosts of a container's Traefik HTTP routers, read from the labels
// traefik.http.routers.<router>.rule only and from their Host() matchers only: lower case,
// sorted, without wildcards, at most MaxContainerHosts. No other label's value is read.
func TraefikHosts(labels map[string]string) []string {
	var out []string
	for k, v := range labels {
		if !routerRule(k) {
			continue
		}
		for _, h := range hostMatchers(v) {
			if n, ok := Hostname(h); ok && !slices.Contains(out, n) {
				out = append(out, n)
			}
		}
	}
	sort.Strings(out)
	if len(out) > MaxContainerHosts {
		out = out[:MaxContainerHosts]
	}
	return out
}

// routerRule: traefik.http.routers.<name>.rule (Traefik reads labels without regard to case).
func routerRule(k string) bool {
	const prefix, suffix = "traefik.http.routers.", ".rule"
	if len(k) <= len(prefix)+len(suffix) || !strings.EqualFold(k[:len(prefix)], prefix) ||
		!strings.EqualFold(k[len(k)-len(suffix):], suffix) {
		return false
	}
	return !strings.Contains(k[len(prefix):len(k)-len(suffix)], ".")
}

// hostMatchers are the arguments of a rule's Host(...) and HostHeader(...) matchers
// (Traefik v2 and v3: Host(`a`), Host(`a`, `b`), Host("a")), not of negated ones.
func hostMatchers(rule string) []string {
	var out []string
	lower := strings.ToLower(rule)
	for i := 0; i < len(lower); {
		j := strings.Index(lower[i:], "host")
		if j < 0 {
			break
		}
		at := i + j
		i = at + len("host")
		rest := lower[i:]
		switch {
		case strings.HasPrefix(rest, "("):
			i++
		case strings.HasPrefix(rest, "header("):
			i += len("header(")
		default:
			continue
		}
		if at > 0 && identChar(lower[at-1]) {
			continue
		}
		negated := false
		for k := at - 1; k >= 0; k-- {
			if lower[k] == ' ' || lower[k] == '\t' {
				continue
			}
			negated = lower[k] == '!'
			break
		}
		args, end := quoted(lower, i)
		i = end
		if !negated {
			out = append(out, args...)
		}
	}
	return out
}

func identChar(c byte) bool {
	return c == '_' || c == '.' || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
}

// quoted reads `a`, "b" arguments from i up to the closing parenthesis.
func quoted(s string, i int) ([]string, int) {
	var out []string
	for i < len(s) {
		switch c := s[i]; c {
		case ' ', '\t', '\n', ',':
			i++
		case '`', '"':
			end := strings.IndexByte(s[i+1:], c)
			if end < 0 {
				return out, len(s)
			}
			out = append(out, s[i+1:i+1+end])
			i += end + 2
		default:
			return out, i
		}
	}
	return out, i
}

// ContainerHosts is one container's Traefik hosts.
type ContainerHosts struct {
	Name  string
	Hosts []string
}

// Routes is a server's list: its nginxes' routes and its containers' Traefik routes,
// sorted, without repeats, at most MaxRoutes.
func Routes(sites []NginxSite, traefik []ContainerHosts, l *Local) []Route {
	out := []Route{}
	for _, s := range sites {
		out = append(out, Nginx(s, l)...)
	}
	for _, c := range traefik {
		for _, h := range c.Hosts {
			out = append(out, Route{Host: h, Kind: Container, Name: c.Name, Source: SourceTraefik})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Host != b.Host {
			return a.Host < b.Host
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.Source < b.Source
	})
	out = slices.Compact(out)
	if len(out) > MaxRoutes {
		out = out[:MaxRoutes]
	}
	return out
}

// SocketPaths are the unix sockets the nginxes on the host pass to (a container's are its
// own): the paths whose listener the process groups' scan looks up. Sorted, no repeats.
func SocketPaths(sites []NginxSite) []string {
	var out []string
	add := func(a string) {
		if p, ok := strings.CutPrefix(a, "unix:"); ok && p != "" && !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	for _, s := range sites {
		if s.Config == nil || s.InContainer {
			continue
		}
		for _, srv := range s.Config.Servers {
			for _, p := range srv.ProxyUpstreams {
				add(p)
			}
		}
		for _, u := range s.Config.Upstreams {
			for _, us := range u.Servers {
				add(us.Addr)
			}
		}
	}
	sort.Strings(out)
	return out
}
