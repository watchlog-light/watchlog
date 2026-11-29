// SPDX-License-Identifier: AGPL-3.0-only

// Package conf reads an Nginx configuration, read-only, to learn the log paths and
// formats, server names, upstreams and certificate paths. It opens only the
// configuration files that include directives name; it never opens key files,
// password files or anything else a directive points at, and it never runs nginx.
// Certificates are read only through Cert, by the caller.
package conf

import (
	"encoding/hex"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// Config is what Read learned from one instance's configuration.
type Config struct {
	Main               string            // the main file, as given
	Prefix             string            // where relative log paths resolve (guessed from Main)
	Hash               string            // hex sha256 over the files' contents in read order
	Files              int               // files read
	WorkerProcesses    int               // "auto" → 0 (caller uses CPU count), absent → 1
	WorkerConnections  int               // events{} worker_connections, default 512
	WorkerRlimitNofile int               // 0 when absent
	ErrorLogs          []LogTarget       // every error_log; a Default one when main has none
	AccessLogs         []AccessLog       // every access_log, plus Nginx's default when it applies
	Formats            map[string]Format // log_format name → format; "combined" always present
	Servers            []Server          // http servers (stream servers are ignored)
	Upstreams          []Upstream        // http upstreams
	CacheZones         []CacheZone       // *_cache_path
	LimitZones         []LimitZone       // limit_req_zone, limit_conn_zone
	StubStatus         []string          // "listen:location", e.g. "8080:/nginx_status"
	Modules            []string          // detected, sorted: "angie_api", "plus_api", "stub_status", "vts"
	Warnings           []string          // what couldn't be read; short, no file contents
}

// LogTarget is one error_log.
type LogTarget struct {
	Path    string
	Level   string // "error" when not given
	Syslog  bool
	Stderr  bool // "stderr" or "/dev/stderr"
	Context string
	Default bool // Nginx's compiled default, not written in the config
}

// AccessLog is one access_log directive.
type AccessLog struct {
	Path     string
	Format   string // "combined" when not given
	Off      bool
	Syslog   bool
	Stdout   bool   // "/dev/stdout"
	Context  string // "http", "server" or "location"
	Server   string // the server block's first name, "" at http level
	Default  bool   // Nginx's compiled default, not written in the config
	Buffered bool   // buffer= or gzip set
}

// Format is one log_format.
type Format struct {
	Text   string // the quoted parts joined as Nginx joins them (no separator)
	Escape string // "default", "json" or "none"
}

// Server is one http server block.
type Server struct {
	Names          []string
	Listens        []Listen // "80" when the block has no listen, as Nginx does
	Default        bool     // a listen has default_server
	Cert           string   // the first ssl_certificate path
	ProxyUpstreams []string // upstream names or "host:port" addresses its locations pass to
}

// Listen is one listen directive.
type Listen struct {
	Addr    string // "80", "443", "127.0.0.1:8080", "[::]:443", "unix:/run/x.sock"
	SSL     bool
	HTTP2   bool
	Default bool
}

// Upstream is one http upstream block.
type Upstream struct {
	Name      string
	Servers   []UpServer
	Keepalive int
	Balance   string // "round_robin", "least_conn", "ip_hash", "hash", "random", "least_time"
}

// UpServer is one server in an upstream, with Nginx's defaults filled in.
type UpServer struct {
	Addr        string
	Weight      int // default 1
	Backup      bool
	Down        bool
	MaxFails    int    // default 1
	FailTimeout string // default "10s"
}

// CacheZone is one proxy_cache_path (or fastcgi/uwsgi/scgi).
type CacheZone struct {
	Kind    string // "proxy", "fastcgi", "uwsgi", "scgi"
	Path    string
	Zone    string
	MaxSize int64 // bytes, 0 when absent
}

// LimitZone is one limit_req_zone or limit_conn_zone.
type LimitZone struct {
	Kind string // "req" or "conn"
	Zone string
	Rate string // "20r/s"; "" for conn
	Key  string // "$binary_remote_addr"
}

// Combined is Nginx's built-in log format.
const Combined = `$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent"`

// Read parses the configuration rooted at main (e.g. "/etc/nginx/nginx.conf").
// Every path p is opened at filepath.Join(root, p). Relative includes resolve
// against the directory of main; include globs are expanded in sorted order.
// A missing include or a cap is a warning; only an unreadable main is an error.
func Read(root, main string) (*Config, error) {
	main = filepath.Clean(main)
	r := newReader(root, main)
	dirs, err := r.load(main)
	if err != nil && err != errCapped {
		return nil, err
	}
	b := &builder{
		c: &Config{
			Main:              main,
			Prefix:            prefixOf(main),
			WorkerProcesses:   1,
			WorkerConnections: 512,
			Formats:           map[string]Format{"combined": {Text: Combined, Escape: "default"}},
		},
		confDir: filepath.Dir(main),
		mods:    map[string]bool{},
		angie:   strings.HasPrefix(main, "/etc/angie/") || strings.Contains(filepath.Base(main), "angie"),
	}
	b.main(dirs)
	b.finish()
	c := b.c
	c.Hash = hex.EncodeToString(r.hash.Sum(nil))
	c.Files = r.files
	c.Warnings = r.warnings
	return c, nil
}

// prefixOf guesses Nginx's prefix: ".../conf/nginx.conf" (source builds) → "...",
// else the main file's directory (distro packages: /etc/nginx).
func prefixOf(main string) string {
	dir := filepath.Dir(main)
	if filepath.Base(dir) == "conf" {
		return filepath.Dir(dir)
	}
	return dir
}

type builder struct {
	c       *Config
	confDir string
	mods    map[string]bool
	angie   bool

	httpSeen      bool
	httpAccessLog bool // an access_log directly in http{}
	bareServer    bool // a server without its own access_log
	mainErrorLog  bool
	passes        [][]passRef // per server, resolved in finish
}

type passRef struct {
	host    string
	defPort string
}

func (b *builder) main(dirs []*directive) {
	for _, d := range dirs {
		switch d.name {
		case "worker_processes":
			if len(d.args) == 1 {
				if d.args[0] == "auto" {
					b.c.WorkerProcesses = 0
				} else if n, err := strconv.Atoi(d.args[0]); err == nil {
					b.c.WorkerProcesses = n
				}
			}
		case "worker_rlimit_nofile":
			b.c.WorkerRlimitNofile = atoi(d.args)
		case "error_log":
			b.mainErrorLog = true
			b.errorLog(d, "main")
		case "events":
			for _, e := range d.block {
				if e.name == "worker_connections" {
					if n := atoi(e.args); n > 0 {
						b.c.WorkerConnections = n
					}
				}
			}
		case "http":
			b.httpSeen = true
			b.http(d.block)
		}
		// stream{} and mail{} are not http sites: ignored.
	}
}

func (b *builder) http(dirs []*directive) {
	for _, d := range dirs {
		switch d.name {
		case "log_format":
			b.logFormat(d)
		case "access_log":
			b.httpAccessLog = true
			b.accessLog(d, "http", "")
		case "error_log":
			b.errorLog(d, "http")
		case "upstream":
			if d.block != nil && len(d.args) == 1 {
				b.upstream(d)
			}
		case "server":
			if d.block != nil {
				b.server(d.block)
			}
		case "proxy_cache_path", "fastcgi_cache_path", "uwsgi_cache_path", "scgi_cache_path":
			b.cachePath(d)
		case "limit_req_zone", "limit_conn_zone":
			b.limitZone(d)
		default:
			b.module(d, "http")
		}
		// map, geo, types, split_clients and the like hold data, not directives: ignored.
	}
}

func (b *builder) module(d *directive, ctx string) {
	if strings.HasPrefix(d.name, "vhost_traffic_status") {
		b.mods["vts"] = true
	}
	if d.name == "stub_status" && ctx != "http" {
		b.mods["stub_status"] = true
	}
	if d.name == "api" && ctx == "location" {
		// Heuristic: Angie's api takes a path ("api /status/;"); NGINX Plus's takes
		// none or "write=on". Under /etc/angie every api is Angie's.
		if b.angie || (len(d.args) > 0 && strings.HasPrefix(d.args[0], "/")) {
			b.mods["angie_api"] = true
		} else {
			b.mods["plus_api"] = true
		}
	}
}

func (b *builder) logFormat(d *directive) {
	if len(d.args) < 1 {
		return
	}
	name, rest := d.args[0], d.args[1:]
	f := Format{Escape: "default"}
	if len(rest) > 0 && strings.HasPrefix(rest[0], "escape=") {
		f.Escape = strings.TrimPrefix(rest[0], "escape=")
		rest = rest[1:]
	}
	f.Text = strings.Join(rest, "")
	b.c.Formats[name] = f
}

func (b *builder) accessLog(d *directive, ctx, server string) {
	if len(d.args) == 0 {
		return
	}
	a := AccessLog{Path: d.args[0], Context: ctx, Server: server}
	switch {
	case a.Path == "off":
		a.Off = true
		a.Path = ""
		b.c.AccessLogs = append(b.c.AccessLogs, a)
		return
	case strings.HasPrefix(a.Path, "syslog:"):
		a.Syslog = true
	case a.Path == "/dev/stdout" || a.Path == "/proc/self/fd/1":
		a.Stdout = true
	default:
		a.Path = b.logPath(a.Path)
	}
	a.Format = "combined"
	for i, arg := range d.args[1:] {
		switch {
		case strings.HasPrefix(arg, "buffer=") || arg == "gzip" || strings.HasPrefix(arg, "gzip="):
			a.Buffered = true
		case i == 0 && !strings.Contains(arg, "="):
			a.Format = arg
		}
	}
	b.c.AccessLogs = append(b.c.AccessLogs, a)
}

func (b *builder) errorLog(d *directive, ctx string) {
	if len(d.args) == 0 {
		return
	}
	t := LogTarget{Path: d.args[0], Level: "error", Context: ctx}
	if len(d.args) > 1 {
		t.Level = d.args[1]
	}
	switch {
	case t.Path == "stderr" || t.Path == "/dev/stderr":
		t.Stderr = true
	case strings.HasPrefix(t.Path, "syslog:"):
		t.Syslog = true
	case strings.HasPrefix(t.Path, "memory:"):
	default:
		t.Path = b.logPath(t.Path)
	}
	b.c.ErrorLogs = append(b.c.ErrorLogs, t)
}

// logPath resolves a relative log path against the prefix, as Nginx does.
func (b *builder) logPath(p string) string {
	if p == "" || filepath.IsAbs(p) || strings.HasPrefix(p, "$") {
		return p
	}
	return filepath.Join(b.c.Prefix, p)
}

func (b *builder) upstream(d *directive) {
	u := Upstream{Name: d.args[0], Balance: "round_robin"}
	for _, e := range d.block {
		switch e.name {
		case "server":
			if len(e.args) > 0 {
				u.Servers = append(u.Servers, upServer(e.args))
			}
		case "keepalive":
			u.Keepalive = atoi(e.args)
		case "least_conn", "ip_hash", "hash", "random", "least_time":
			u.Balance = e.name
		}
	}
	b.c.Upstreams = append(b.c.Upstreams, u)
}

func upServer(args []string) UpServer {
	s := UpServer{Addr: args[0], Weight: 1, MaxFails: 1, FailTimeout: "10s"}
	for _, a := range args[1:] {
		k, v, _ := strings.Cut(a, "=")
		switch k {
		case "weight":
			s.Weight, _ = strconv.Atoi(v)
		case "max_fails":
			s.MaxFails, _ = strconv.Atoi(v)
		case "fail_timeout":
			s.FailTimeout = v
		case "backup":
			s.Backup = true
		case "down":
			s.Down = true
		}
	}
	return s
}

// srv collects one server block while it is walked.
type srv struct {
	s       Server
	name    string
	access  bool
	stubs   []string
	passes  []passRef
	ssl     bool
	http2On bool
}

func (b *builder) server(dirs []*directive) {
	v := &srv{}
	for _, d := range dirs {
		if d.name == "server_name" && len(d.args) > 0 {
			v.name = d.args[0]
			break
		}
	}
	for _, d := range dirs {
		switch d.name {
		case "server_name":
			v.s.Names = append(v.s.Names, d.args...)
		case "listen":
			if len(d.args) > 0 {
				v.s.Listens = append(v.s.Listens, parseListen(d.args))
			}
		case "ssl_certificate":
			if v.s.Cert == "" && len(d.args) == 1 {
				v.s.Cert = b.certPath(d.args[0])
			}
		case "ssl":
			v.ssl = len(d.args) == 1 && d.args[0] == "on"
		case "http2":
			v.http2On = len(d.args) == 1 && d.args[0] == "on"
		case "access_log":
			v.access = true
			b.accessLog(d, "server", v.name)
		case "error_log":
			b.errorLog(d, "server")
		case "stub_status":
			v.stubs = append(v.stubs, "/")
			b.module(d, "server")
		case "location", "if", "limit_except":
			if d.block != nil {
				b.location(v, d)
			}
		default:
			b.module(d, "server")
		}
	}
	if len(v.s.Listens) == 0 {
		v.s.Listens = []Listen{{Addr: "80"}}
	}
	for i := range v.s.Listens {
		l := &v.s.Listens[i]
		l.SSL = l.SSL || v.ssl
		l.HTTP2 = l.HTTP2 || v.http2On
		v.s.Default = v.s.Default || l.Default
	}
	for _, loc := range v.stubs {
		for _, l := range v.s.Listens {
			b.c.StubStatus = append(b.c.StubStatus, l.Addr+":"+loc)
		}
	}
	if !v.access {
		b.bareServer = true
	}
	b.c.Servers = append(b.c.Servers, v.s)
	b.passes = append(b.passes, v.passes)
}

// location walks a location (or an if/limit_except inside one), nested ones too.
func (b *builder) location(v *srv, loc *directive) {
	name := ""
	if loc.name == "location" && len(loc.args) > 0 {
		name = loc.args[len(loc.args)-1]
	}
	for _, d := range loc.block {
		switch d.name {
		case "access_log":
			b.accessLog(d, "location", v.name)
		case "error_log":
			b.errorLog(d, "location")
		case "proxy_pass", "fastcgi_pass", "grpc_pass", "uwsgi_pass", "scgi_pass", "memcached_pass":
			if len(d.args) > 0 {
				if p, ok := passTarget(d.name, d.args[0]); ok {
					v.passes = append(v.passes, p)
				}
			}
		case "stub_status":
			if name != "" {
				v.stubs = append(v.stubs, name)
			}
			b.module(d, "location")
		case "location", "if", "limit_except":
			if d.block != nil {
				b.location(v, d)
			}
		default:
			b.module(d, "location")
		}
	}
}

// passTarget takes the host part of a *_pass argument. Targets with variables are skipped.
func passTarget(directive, arg string) (passRef, bool) {
	if strings.Contains(arg, "$") {
		return passRef{}, false
	}
	rest, defPort := arg, ""
	for _, s := range []struct{ scheme, port string }{
		{"http://", "80"}, {"https://", "443"}, {"grpc://", "80"}, {"grpcs://", "443"},
		{"uwsgi://", ""}, {"suwsgi://", ""},
	} {
		if len(rest) >= len(s.scheme) && strings.EqualFold(rest[:len(s.scheme)], s.scheme) {
			rest, defPort = rest[len(s.scheme):], s.port
			break
		}
	}
	if strings.HasPrefix(rest, "unix:") {
		// proxy_pass http://unix:/run/app.sock:/uri — the socket ends at the next ":".
		if i := strings.IndexByte(rest[len("unix:"):], ':'); i >= 0 && directive == "proxy_pass" {
			rest = rest[:len("unix:")+i]
		}
		return passRef{host: rest}, rest != "unix:"
	}
	if i := strings.IndexByte(rest, '/'); i >= 0 {
		rest = rest[:i]
	}
	return passRef{host: rest, defPort: defPort}, rest != ""
}

func hasPort(h string) bool {
	if strings.HasPrefix(h, "[") {
		return strings.Contains(h, "]:")
	}
	return strings.Contains(h, ":")
}

func parseListen(args []string) Listen {
	l := Listen{Addr: normListen(args[0])}
	for _, a := range args[1:] {
		switch a {
		case "ssl":
			l.SSL = true
		case "http2":
			l.HTTP2 = true
		case "default_server", "default":
			l.Default = true
		}
	}
	return l
}

// normListen writes a listen address as "port" or "addr:port"; a bare address gets 80.
func normListen(a string) string {
	switch {
	case strings.HasPrefix(a, "unix:"):
		return a
	case isDigits(a):
		return a
	case strings.HasPrefix(a, "*:"):
		return a[2:]
	case !hasPort(a):
		return a + ":80"
	}
	return a
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// certPath resolves a relative certificate path against the conf dir, as Nginx does.
// Inline "data:" certificates and paths with variables are left out.
func (b *builder) certPath(p string) string {
	if strings.HasPrefix(p, "data:") || strings.HasPrefix(p, "engine:") {
		return ""
	}
	if filepath.IsAbs(p) || strings.Contains(p, "$") {
		return p
	}
	return filepath.Join(b.confDir, p)
}

func (b *builder) cachePath(d *directive) {
	if len(d.args) == 0 {
		return
	}
	z := CacheZone{Kind: strings.TrimSuffix(d.name, "_cache_path"), Path: b.logPath(d.args[0])}
	for _, a := range d.args[1:] {
		k, v, _ := strings.Cut(a, "=")
		switch k {
		case "keys_zone":
			z.Zone, _, _ = strings.Cut(v, ":")
		case "max_size":
			z.MaxSize = parseSize(v)
		}
	}
	b.c.CacheZones = append(b.c.CacheZones, z)
}

func (b *builder) limitZone(d *directive) {
	z := LimitZone{Kind: strings.TrimSuffix(strings.TrimPrefix(d.name, "limit_"), "_zone")}
	for _, a := range d.args {
		k, v, ok := strings.Cut(a, "=")
		switch {
		case ok && k == "zone":
			z.Zone, _, _ = strings.Cut(v, ":")
		case ok && k == "rate":
			z.Rate = v
		case !ok && a != "sync" && z.Key == "":
			z.Key = a
		}
	}
	b.c.LimitZones = append(b.c.LimitZones, z)
}

// parseSize reads Nginx sizes: "512", "64k", "50m", "1g".
func parseSize(s string) int64 {
	if s == "" {
		return 0
	}
	mult := int64(1)
	switch s[len(s)-1] {
	case 'k', 'K':
		mult = 1 << 10
	case 'm', 'M':
		mult = 1 << 20
	case 'g', 'G':
		mult = 1 << 30
	}
	if mult > 1 {
		s = s[:len(s)-1]
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0
	}
	return n * mult
}

func atoi(args []string) int {
	if len(args) != 1 {
		return 0
	}
	n, _ := strconv.Atoi(args[0])
	return n
}

func (b *builder) finish() {
	ups := map[string]bool{}
	for _, u := range b.c.Upstreams {
		ups[u.Name] = true
	}
	for i, refs := range b.passes {
		var out []string
		for _, p := range refs {
			h := p.host
			if !ups[h] && !strings.HasPrefix(h, "unix:") && !hasPort(h) && p.defPort != "" {
				h += ":" + p.defPort
			}
			if !slices.Contains(out, h) {
				out = append(out, h)
			}
		}
		b.c.Servers[i].ProxyUpstreams = out
	}
	// Nginx's compiled default access log applies when http{} sets none and some
	// server (or the implicit one) has none of its own.
	if b.httpSeen && !b.httpAccessLog && (b.bareServer || len(b.c.Servers) == 0) {
		b.c.AccessLogs = append(b.c.AccessLogs, AccessLog{
			Path: "/var/log/nginx/access.log", Format: "combined", Context: "http", Default: true,
		})
	}
	if !b.mainErrorLog {
		b.c.ErrorLogs = append([]LogTarget{{
			Path: "/var/log/nginx/error.log", Level: "error", Context: "main", Default: true,
		}}, b.c.ErrorLogs...)
	}
	for m := range b.mods {
		b.c.Modules = append(b.c.Modules, m)
	}
	slices.Sort(b.c.Modules)
}

// String gives a one-line summary, handy in logs.
func (c *Config) String() string {
	return fmt.Sprintf("nginx config %s: %d files, %d servers, %d upstreams, %d warnings",
		c.Main, c.Files, len(c.Servers), len(c.Upstreams), len(c.Warnings))
}
