// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
	"github.com/watchlog-light/watchlog/agent/internal/nginxlog/conf"
	"github.com/watchlog-light/watchlog/agent/internal/nginxlog/tail"
)

// Owner is what an Nginx process belongs to, as the agent's other series name it: a
// workload (Kubernetes: namespace, kind, name; a server: Service or ProcessGroup) or a
// container (Docker on a server).
type Owner struct {
	Namespace, WorkloadKind, Workload         string
	Container, ComposeProject, ComposeService string
}

func (o Owner) labels() []string {
	var l []string
	for _, kv := range [][2]string{{"namespace", o.Namespace}, {"workload_kind", o.WorkloadKind}, {"workload", o.Workload},
		{"container", o.Container}, {"compose_project", o.ComposeProject}, {"compose_service", o.ComposeService}} {
		if kv[1] != "" {
			l = append(l, kv[0], kv[1])
		}
	}
	return l
}

func (o Owner) key() string { return strings.Join(o.labels(), "/") }

// Dest is the workload behind an upstream server's address (as eBPF edges name it).
type Dest struct{ Labels []string }

// Collector finds Nginx on this machine and turns its logs into series (ADR-251).
//   - Kubernetes (Mode "node"): masters found in /proc, their pods' logs in /var/log/pods
//     (stdout is the access log, stderr the error log). The configuration isn't read: in
//     a pod it comes from a ConfigMap, which the agent never reads; the format is
//     recognised from the lines.
//   - Servers (Mode "server"): the configuration is read (never a private key), the log
//     files it names are followed; a container's stdout and stderr through Docker's
//     json-file.
type Collector struct {
	Mode string
	// App is "" for Nginx or AppTraefik: the same reading and counting for Traefik's
	// access log (1.7), its series named watchlog_traefik_*.
	App string
	// Proc is the host's /proc; Root the host's root as the agent sees it ("/" on a
	// server installed natively, "/host/root" in a container).
	Proc, Root string
	// StateDir keeps offsets and counters across restarts.
	StateDir string
	// Pod names a pod's owner by UID (Kubernetes); nil elsewhere.
	Pod func(uid string) (Owner, bool)
	// Container names a container by ID (Docker on a server); nil elsewhere.
	Container func(id string) (Owner, bool)
	// Unit names a host process's systemd unit or process group (servers).
	Unit func(pid int) (Owner, bool)
	// Resolve names the workload behind an upstream address (optional).
	Resolve func(addr string) (Dest, bool)
	// Clients returns the org's client address setting (on, shorten, off).
	Clients func() string
	// Budget is the lines a second an instance is read at in full; above, it samples.
	Budget int
	Now    func() time.Time
	Log    *slog.Logger

	mu        sync.Mutex
	instances map[string]*instance
	lastFind  time.Time
	lastSave  time.Time
	restored  map[string]savedInstance
}

// instance is one Nginx (all replicas of a workload on this node read as one, as eBPF
// series are).
type instance struct {
	owner   Owner
	agg     *Agg
	streams map[string]*stream
	masters []Master
	procs   map[int]*workers
	cfg     *conf.Config
	certs   []certRow
	found   time.Time
	lastAt  time.Time
	loc     *time.Location
	// PHP-FPM: its workers between scans and its configuration (servers).
	fpmProcs *fpmProcs
	fpmCfg   *FPMConfig
	// sampled is the share of lines left out in the last read (over budget).
	sampled float64
	// readSecs is the time spent reading and counting its lines (its cost, shown on the
	// Connection tab as a share of one core).
	readSecs float64
}

type certRow struct {
	site, subject string
	notAfter      int64
}

// stream is one followed file.
type stream struct {
	path, shown string
	wrap        string
	// kind: "access", "error", or "both" (Docker and CRI files: split by stream).
	kind   string
	site   string
	parser Parser
	format string
	tail   *tail.Tail
	dec    decoder
	detect []string
	state  string
	fpm    *fpmStream
}

type savedInstance struct {
	Agg   AggState              `json:"agg"`
	Files map[string]tail.State `json:"files"`
}

// New returns a collector with the defaults.
func New(mode, proc, root, stateDir string) *Collector {
	return &Collector{Mode: mode, Proc: proc, Root: root, StateDir: stateDir, Budget: 20000,
		Now: time.Now, Log: slog.Default(), instances: map[string]*instance{}}
}

func (c *Collector) statePath() string {
	switch c.App {
	case AppTraefik:
		return filepath.Join(c.StateDir, "traefiklog.json")
	case AppPHPFPM:
		return filepath.Join(c.StateDir, "phpfpmlog.json")
	}
	return filepath.Join(c.StateDir, "nginxlog.json")
}

// Collect implements the runner's source: it finds instances (every minute), reads what
// their logs gained, and returns the finished intervals' series.
func (c *Collector) Collect() (out []metrics.Sample, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	// Nothing here may stop the agent: a panic is logged and this round's series dropped.
	defer func() {
		if r := recover(); r != nil {
			c.Log.Error("nginx log collector panicked; its series are skipped this round", "panic", fmt.Sprint(r))
			out, err = nil, fmt.Errorf("nginx logs: %v", r)
		}
	}()
	now := c.Now()
	if c.restored == nil {
		c.restored = map[string]savedInstance{}
		_ = ReadJSON(c.statePath(), &c.restored)
	}
	if now.Sub(c.lastFind) >= time.Minute {
		c.lastFind = now
		c.find(now)
	}
	setting := ClientsOn
	if c.Clients != nil {
		setting = c.Clients()
	}
	keys := make([]string, 0, len(c.instances))
	for k := range c.instances {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		in := c.instances[k]
		in.agg.Clients = setting
		elapsed := now.Sub(in.lastAt)
		if in.lastAt.IsZero() || elapsed > time.Minute {
			elapsed = 15 * time.Second
		}
		in.lastAt = now
		t0 := time.Now()
		c.read(in, now, elapsed)
		in.readSecs += time.Since(t0).Seconds()
		samples := in.agg.Flush(now)
		samples = append(samples, c.extra(in, now)...)
		for i := range samples {
			samples[i] = samples[i].WithLabels(toLabels(in.owner.labels())...)
		}
		out = append(out, samples...)
	}
	if now.Sub(c.lastSave) >= 15*time.Second {
		c.lastSave = now
		c.save()
	}
	return out, nil
}

func toLabels(pairs []string) []metrics.Label {
	out := make([]metrics.Label, 0, len(pairs)/2)
	for i := 0; i+1 < len(pairs); i += 2 {
		out = append(out, metrics.Label{Name: pairs[i], Value: pairs[i+1]})
	}
	return out
}

// save writes every instance's counters and offsets in one file.
func (c *Collector) save() {
	all := map[string]savedInstance{}
	for k, in := range c.instances {
		s := savedInstance{Agg: in.agg.State(), Files: map[string]tail.State{}}
		for p, st := range in.streams {
			if st.tail != nil {
				s.Files[p] = st.tail.State()
			}
		}
		all[k] = s
	}
	if err := WriteJSON(c.statePath(), all); err != nil {
		c.Log.Debug("nginx log state not saved", "err", err)
	}
}

// read drains each stream, counting every line while under budget and one in k above.
func (c *Collector) read(in *instance, now time.Time, elapsed time.Duration) {
	budget := int(float64(c.Budget) * elapsed.Seconds())
	lines, left := 0, 0
	for _, st := range in.streams {
		if st.tail == nil {
			continue
		}
		_, err := st.tail.Read(0, func(raw []byte) {
			lines++
			k := 1 + lines/max(budget, 1)
			if k > 1 && lines%k != 0 {
				left++
				in.agg.Lines(st.kind, "sampled_out", 1)
				return
			}
			c.line(in, st, raw, float64(k), now)
		})
		if err != nil {
			st.state = "unreadable"
		}
	}
	in.sampled = 0
	if lines > 0 {
		in.sampled = float64(left) / float64(lines)
	}
}

var timeLocalRe = regexp.MustCompile(`\[(\d\d/\w{3}/\d{4}:\d\d:\d\d:\d\d [+-]\d{4})\]`)

// line handles one raw line of a stream.
func (c *Collector) line(in *instance, st *stream, raw []byte, w float64, now time.Time) {
	l, ok := st.dec.decode(raw)
	if !ok {
		return
	}
	switch c.App {
	case AppTraefik:
		c.traefikLine(in, st, l, w, now)
		return
	case AppPHPFPM:
		c.fpmLine(in, st, l, w, now)
		return
	}
	kind := st.kind
	if kind == "both" {
		kind = "access"
		if l.Stderr {
			kind = "error"
		}
	}
	if kind == "error" {
		e, ok := ParseError(l.Text, in.loc)
		if !ok {
			in.agg.Lines("error", "skipped", w)
			return
		}
		in.agg.Lines("error", "parsed", w)
		// The error log's time has no zone: until an access line gave Nginx's offset, the
		// runtime's time (Docker, CRI) or the read time stands in.
		if in.loc == nil {
			e.Time = l.Time
		}
		in.agg.AddError(e, w, now)
		return
	}
	if in.loc == nil {
		if m := timeLocalRe.FindStringSubmatch(l.Text); m != nil {
			if off, ok := Offset(m[1]); ok {
				in.loc = time.FixedZone("nginx", off)
			}
		}
	}
	if st.parser == nil {
		st.detect = append(st.detect, l.Text)
		if len(st.detect) < 20 {
			in.agg.Lines("access", "detecting", w)
			return
		}
		p, _ := Detect(st.detect)
		if p == nil {
			// Not a format WatchLog knows without the configuration: say so, look again later.
			st.format = "unknown"
			st.detect = st.detect[:0]
			in.agg.Lines("access", "unparsed", 20*w)
			return
		}
		st.parser, st.format = p, p.Name()
		for _, d := range st.detect {
			c.record(in, st, d, w, now, time.Time{})
		}
		st.detect = nil
		return
	}
	c.record(in, st, l.Text, w, now, l.Time)
}

func (c *Collector) record(in *instance, st *stream, text string, w float64, now, wrapTime time.Time) {
	var r Record
	if !st.parser.Parse(text, &r) {
		in.agg.Lines("access", "unparsed", w)
		return
	}
	if r.Time.IsZero() {
		r.Time = wrapTime
	}
	in.agg.Lines("access", "parsed", w)
	in.agg.Add(&r, w, now, st.site)
	in.agg.Has = st.parser.Has()
}

// traefikLine handles one line of Traefik's output: an access-log record, or Traefik's
// own log (counted as "other"). The parser is picked from the first lines that read.
func (c *Collector) traefikLine(in *instance, st *stream, l Line, w float64, now time.Time) {
	if st.parser == nil {
		st.detect = append(st.detect, l.Text)
		if len(st.detect) < 20 {
			in.agg.Lines("access", "detecting", w)
			return
		}
		p := DetectTraefik(st.detect)
		lines := st.detect
		st.detect = nil
		if p == nil {
			st.format = "unknown"
			in.agg.Lines("access", "other", float64(len(lines))*w)
			return
		}
		st.parser, st.format = p, p.Name()
		for _, d := range lines {
			c.traefikRecord(in, st, d, w, now, time.Time{})
		}
		return
	}
	c.traefikRecord(in, st, l.Text, w, now, l.Time)
}

func (c *Collector) traefikRecord(in *instance, st *stream, text string, w float64, now, wrapTime time.Time) {
	var r Record
	if !st.parser.Parse(text, &r) {
		in.agg.Lines("access", "other", w)
		return
	}
	// Traefik's own API, dashboard and metrics (api@internal, prometheus@internal): not
	// the traffic it routes, as its metrics' internal services aren't. Nor is the agent's
	// own version probe.
	if IsInternalRouter(r.Router) || IsOwnProbe(&r) {
		in.agg.Lines("access", "internal", w)
		return
	}
	if r.Time.IsZero() {
		r.Time = wrapTime
	}
	in.agg.Lines("access", "parsed", w)
	in.agg.Add(&r, w, now, "")
	in.agg.Has = st.parser.Has()
}

// extra returns the instance's other series: its logs' states, its format, its
// configuration and its processes.
func (c *Collector) extra(in *instance, now time.Time) []metrics.Sample {
	ts := now.UnixMilli()
	var out []metrics.Sample
	add := func(name string, v float64, l ...string) {
		if c.App == AppTraefik {
			name = "watchlog_traefik_" + strings.TrimPrefix(name, "watchlog_nginx_")
		}
		out = append(out, stamp(metrics.New(name, v, dropEmpty(l)...), ts))
	}
	for _, st := range in.streams {
		add("watchlog_nginx_log_info", 1, "log", st.kind, "path", st.shown, "state", st.state, "format", st.format)
	}
	if len(in.streams) == 0 {
		add("watchlog_nginx_log_info", 1, "log", "access", "state", "none")
	}
	if c.App == AppPHPFPM {
		out = append(out, stamp(metrics.New("watchlog_phpfpm_read_seconds_total", in.readSecs), ts))
		for i := range out {
			if n, ok := strings.CutPrefix(out[i].Name, "watchlog_nginx_"); ok {
				out[i].Name = "watchlog_phpfpm_" + n
			}
		}
		for _, m := range in.masters {
			out = append(out, c.fpmExtra(in, m, now)...)
		}
		return out
	}
	h := in.agg.Has
	if c.App == AppTraefik {
		for name, v := range map[string]bool{"host": h.Host, "router": h.Router, "service": h.ProxyHost,
			"origin_duration": h.UpstreamTimes, "retries": h.Retries, "server": h.UpstreamAddr} {
			add("watchlog_nginx_format_has", b2f(v), "var", name)
		}
		add("watchlog_nginx_sampled_ratio", in.sampled)
		add("watchlog_nginx_read_seconds_total", in.readSecs)
		return out
	}
	for name, v := range map[string]bool{"request_time": h.RequestTime, "upstream_times": h.UpstreamTimes,
		"upstream_addr": h.UpstreamAddr, "cache_status": h.CacheStatus, "server_name": h.ServerName,
		"request_length": h.RequestLength, "ssl_protocol": h.TLS, "scheme": h.Scheme, "proxy_host": h.ProxyHost} {
		add("watchlog_nginx_format_has", b2f(v), "var", name)
	}
	add("watchlog_nginx_sampled_ratio", in.sampled)
	add("watchlog_nginx_read_seconds_total", in.readSecs)
	add("watchlog_nginx_config_read", b2f(in.cfg != nil))
	if cfg := in.cfg; cfg != nil {
		add("watchlog_nginx_config_info", 1, "hash", cfg.Hash[:12])
		wp := cfg.WorkerProcesses
		if wp == 0 && len(in.masters) > 0 {
			// worker_processes auto: the workers running (known after the first scan).
			if w := in.procs[in.masters[0].Pid]; w != nil {
				wp = len(w.gen)
			}
		}
		add("watchlog_nginx_worker_connections", float64(cfg.WorkerConnections))
		add("watchlog_nginx_worker_processes", float64(wp))
		if cfg.WorkerRlimitNofile > 0 {
			add("watchlog_nginx_worker_rlimit_nofile", float64(cfg.WorkerRlimitNofile))
		}
		for _, s := range cfg.Servers {
			name := "default"
			if len(s.Names) > 0 && s.Names[0] != "_" && s.Names[0] != "" {
				name = s.Names[0]
			}
			var ls []string
			tls := false
			for _, l := range s.Listens {
				ls = append(ls, l.Addr)
				tls = tls || l.SSL
			}
			add("watchlog_nginx_site_info", 1, "site", name, "listen", strings.Join(ls, " "), "tls", strconv.FormatBool(tls),
				"upstreams", strings.Join(s.ProxyUpstreams, " "))
		}
		for _, u := range cfg.Upstreams {
			add("watchlog_nginx_upstream_info", float64(len(u.Servers)), "upstream", u.Name, "keepalive", strconv.Itoa(u.Keepalive), "balance", u.Balance)
		}
		for _, z := range cfg.CacheZones {
			add("watchlog_nginx_cache_zone_max_bytes", float64(z.MaxSize), "zone", z.Zone)
		}
		for _, z := range cfg.LimitZones {
			add("watchlog_nginx_limit_zone_info", 1, "zone", z.Zone, "kind", z.Kind, "rate", z.Rate)
		}
		for _, m := range cfg.Modules {
			add("watchlog_nginx_module_info", 1, "module", m)
		}
		for _, cr := range in.certs {
			add("watchlog_nginx_certificate_expiry_seconds", float64(cr.notAfter), "site", cr.site, "subject", cr.subject)
		}
	}
	for _, m := range in.masters {
		w := in.procs[m.Pid]
		if w == nil {
			w = &workers{}
			in.procs[m.Pid] = w
		}
		// Open files per worker need /proc/<pid>/fd of another user's process: servers only.
		out = append(out, w.scan(c.Proc, m, now, c.Mode == "server")...)
	}
	// Upstream servers: the workload behind each address.
	if c.Resolve != nil {
		for k := range in.agg.servers.in {
			up, addr, ok := strings.Cut(k, "\x00")
			if !ok {
				continue
			}
			if d, ok := c.Resolve(addr); ok {
				add("watchlog_nginx_upstream_server_info", 1, append([]string{"upstream", up, "server", addr}, d.Labels...)...)
			}
		}
	}
	return out
}

func b2f(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

// Site is one Nginx's configuration as last read, with whose Nginx it is.
type Site struct {
	Owner  Owner
	Config *conf.Config
}

// Sites are the configurations read at the last look (servers: Kubernetes' come from
// ConfigMaps and are never read), sorted by owner; looked is false before the first look.
// The configurations are shared: read them, never change them.
func (c *Collector) Sites() (sites []Site, looked bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, in := range c.instances {
		if in.cfg != nil {
			sites = append(sites, Site{Owner: in.owner, Config: in.cfg})
		}
	}
	sort.Slice(sites, func(i, j int) bool { return sites[i].Owner.key() < sites[j].Owner.key() })
	return sites, !c.lastFind.IsZero()
}

// find looks for Nginx masters and sets up each instance's streams.
func (c *Collector) find(now time.Time) {
	var masters []Master
	switch c.App {
	case AppTraefik:
		masters = FindTraefik(c.Proc)
	case AppPHPFPM:
		masters = FindPHPFPM(c.Proc)
	default:
		masters = FindMasters(c.Proc)
	}
	seen := map[string]bool{}
	byOwner := map[string][]Master{}
	owners := map[string]Owner{}
	for _, m := range masters {
		o, where, ok := c.ownerOf(m)
		if !ok {
			continue
		}
		k := o.key()
		owners[k] = o
		byOwner[k] = append(byOwner[k], m)
		_ = where
	}
	for k, ms := range byOwner {
		seen[k] = true
		in := c.instances[k]
		if in == nil {
			in = &instance{owner: owners[k], agg: NewAgg(), streams: map[string]*stream{}, procs: map[int]*workers{}, found: now}
			in.agg.Traefik = c.App == AppTraefik
			in.agg.PHPFPM = c.App == AppPHPFPM
			if s, ok := c.restored[k]; ok {
				in.agg.Restore(s.Agg)
			}
			c.instances[k] = in
		}
		in.masters = ms
		c.setup(in, now)
	}
	for k, in := range c.instances {
		if !seen[k] {
			for _, st := range in.streams {
				if st.tail != nil {
					_ = st.tail.Close()
				}
			}
			delete(c.instances, k)
		}
	}
}

// ownerOf names a master's owner and says where it runs: "host", "container" or "pod".
func (c *Collector) ownerOf(m Master) (Owner, string, bool) {
	id, pod := ContainerOf(m.Cgroup)
	// On a server, a Kubernetes node running inside a container (kind) is not this
	// server's Nginx: its pods belong to that cluster's own agent.
	if c.Mode == "server" && strings.Contains(m.Cgroup, "kubepods") {
		return Owner{}, "", false
	}
	switch {
	case pod != "" && c.Pod != nil:
		o, ok := c.Pod(pod)
		return o, "pod", ok
	case id != "" && c.Container != nil:
		o, ok := c.Container(id)
		return o, "container", ok
	case id == "" && c.Mode == "server":
		if c.Unit != nil {
			if o, ok := c.Unit(m.Pid); ok {
				return o, "host", true
			}
		}
		// A service is named by its unit, as the server's other series name it.
		if u := unitOf(m.Cgroup); u != "" {
			return Owner{WorkloadKind: "Service", Workload: u}, "host", true
		}
	}
	return Owner{}, "", false
}

// setup (re)builds an instance's streams from its masters.
func (c *Collector) setup(in *instance, now time.Time) {
	want := map[string]*stream{}
	for _, m := range in.masters {
		id, pod := ContainerOf(m.Cgroup)
		switch {
		case pod != "":
			for _, p := range c.podLogs(pod, id) {
				want[p] = &stream{path: p, shown: "stdout and stderr", wrap: WrapCRI, kind: "both", state: "reading"}
			}
		case c.App == AppPHPFPM && id != "":
			croot := filepath.Join(c.Proc, strconv.Itoa(m.Pid), "root")
			for p, s := range c.fpmStreams(in, croot, m.Cmdline, filepath.Join(c.Root, "var/lib/docker/containers", id, id+"-json.log")) {
				want[p] = s
			}
		case c.App == AppPHPFPM:
			for p, s := range c.fpmStreams(in, c.Root, m.Cmdline, "") {
				want[p] = s
			}
		case c.App == AppTraefik && id != "":
			croot := filepath.Join(c.Proc, strconv.Itoa(m.Pid), "root")
			for p, s := range c.traefikStreams(croot, m.Cmdline, filepath.Join(c.Root, "var/lib/docker/containers", id, id+"-json.log")) {
				want[p] = s
			}
		case c.App == AppTraefik:
			for p, s := range c.traefikStreams(c.Root, m.Cmdline, "") {
				want[p] = s
			}
		case id != "":
			// The configuration inside the container, through the master's root.
			croot := filepath.Join(c.Proc, strconv.Itoa(m.Pid), "root")
			c.readConfig(in, croot, m)
			for p, s := range c.fileStreams(in, croot, filepath.Join(c.Root, "var/lib/docker/containers", id, id+"-json.log")) {
				want[p] = s
			}
		default:
			c.readConfig(in, c.Root, m)
			for p, s := range c.fileStreams(in, c.Root, "") {
				want[p] = s
			}
		}
	}
	for p, s := range want {
		old := in.streams[p]
		if old != nil {
			old.state, old.site, old.kind = s.state, s.site, s.kind
			if s.format != "" && s.format != old.format {
				old.parser, old.format = s.parser, s.format
			}
			continue
		}
		if s.state == "reading" {
			var saved *tail.State
			if r, ok := c.restored[in.owner.key()]; ok {
				if st, ok := r.Files[p]; ok {
					saved = &st
				}
			}
			if _, err := os.Stat(p); err != nil && os.IsPermission(err) {
				s.state = "unreadable"
			} else {
				s.tail = tail.Open(p, saved, tail.Options{})
			}
		}
		s.dec.wrap = s.wrap
		in.streams[p] = s
	}
	for p, s := range in.streams {
		if _, ok := want[p]; !ok {
			if s.tail != nil {
				_ = s.tail.Close()
			}
			delete(in.streams, p)
		}
	}
}

// podLogs returns the current log file of the pod's Nginx container: the highest
// restart number in /var/log/pods/<ns>_<pod>_<uid>/<container>/.
func (c *Collector) podLogs(uid, containerID string) []string {
	dirs, _ := filepath.Glob(filepath.Join(c.Root, "var/log/pods", "*_"+uid))
	var out []string
	for _, d := range dirs {
		cs, _ := os.ReadDir(d)
		for _, cdir := range cs {
			files, _ := filepath.Glob(filepath.Join(d, cdir.Name(), "*.log"))
			best, bestN := "", -1
			for _, f := range files {
				n, err := strconv.Atoi(strings.TrimSuffix(filepath.Base(f), ".log"))
				if err == nil && n > bestN {
					best, bestN = f, n
				}
			}
			if best != "" && c.isNginxContainer(filepath.Join(d, cdir.Name()), containerID) {
				out = append(out, best)
			}
		}
	}
	return out
}

// isNginxContainer: with several containers in the pod, the one whose log has Nginx's
// lines. A pod with one container needs no look.
func (c *Collector) isNginxContainer(dir, _ string) bool {
	parent := filepath.Dir(dir)
	if cs, _ := os.ReadDir(parent); len(cs) <= 1 {
		return true
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.log"))
	for _, f := range files {
		b := make([]byte, 16<<10)
		fh, err := os.Open(f) //nolint:gosec // a pod log file the agent found itself
		if err != nil {
			continue
		}
		n, _ := fh.Read(b)
		_ = fh.Close()
		s := string(b[:n])
		if c.App == AppPHPFPM {
			if strings.Contains(s, "NOTICE: fpm is running") || strings.Contains(s, "[pool ") || strings.Contains(s, "NOTICE: ready to handle connections") {
				return true
			}
			continue
		}
		if c.App == AppTraefik {
			if strings.Contains(s, "traefik") || strings.Contains(s, "RouterName") || strings.Contains(s, "@kubernetes") {
				return true
			}
			continue
		}
		if strings.Contains(s, "] \"") || strings.Contains(s, "[notice]") || strings.Contains(s, "nginx") {
			return true
		}
	}
	return false
}

func (c *Collector) readConfig(in *instance, root string, m Master) {
	cfg, err := conf.Read(root, conf.MainFromCmdline(m.Cmdline))
	if err != nil {
		in.cfg = nil
		return
	}
	in.cfg = cfg
	in.agg.UpstreamOf = upstreamIndex(cfg)
	in.certs = in.certs[:0]
	seen := map[string]bool{}
	for _, s := range cfg.Servers {
		if s.Cert == "" || seen[s.Cert] || strings.Contains(s.Cert, "$") {
			continue
		}
		seen[s.Cert] = true
		ci, err := conf.Cert(root, s.Cert)
		if err != nil {
			continue
		}
		name := "default"
		if len(s.Names) > 0 && s.Names[0] != "_" {
			name = s.Names[0]
		}
		in.certs = append(in.certs, certRow{site: name, subject: ci.Subject, notAfter: ci.NotAfter.Unix()})
	}
}

// upstreamIndex maps "host:port" to the upstream block that lists it.
func upstreamIndex(cfg *conf.Config) func(string) string {
	idx := map[string]string{}
	for _, u := range cfg.Upstreams {
		for _, s := range u.Servers {
			a := s.Addr
			if !strings.Contains(a, ":") {
				a += ":80"
			}
			idx[a] = u.Name
		}
	}
	return func(addr string) string { return idx[addr] }
}

// fileStreams returns the streams a configuration names. dockerLog, when set, is the
// container's stdout and stderr (Docker's json-file), used for /dev/stdout targets and
// the official images' symlinks.
func (c *Collector) fileStreams(in *instance, root, dockerLog string) map[string]*stream {
	out := map[string]*stream{}
	cfg := in.cfg
	if cfg == nil {
		if dockerLog != "" {
			out[dockerLog] = &stream{path: dockerLog, shown: "stdout and stderr", wrap: WrapDocker, kind: "both", state: "reading"}
		}
		return out
	}
	toStdout := false
	for _, a := range cfg.AccessLogs {
		s := &stream{shown: a.Path, kind: "access", site: a.Server, format: a.Format, wrap: WrapPlain}
		switch {
		case a.Off:
			s.state, s.shown = "off", "access_log off"
			out["off:"+a.Server] = s
			continue
		case a.Syslog:
			s.state, s.shown = "syslog", "syslog"
			out["syslog:"+a.Server] = s
			continue
		}
		p := filepath.Join(root, a.Path)
		if a.Stdout || isStdout(p) {
			toStdout = true
			continue
		}
		f, ok := cfg.Formats[a.Format]
		if !ok {
			f = conf.Format{Text: Combined}
		}
		s.parser = Compile(a.Format, f.Text)
		s.path, s.state = p, "reading"
		if _, err := os.Stat(p); err != nil {
			s.state = "missing"
			if os.IsPermission(err) {
				s.state = "unreadable"
			}
		}
		if prev, ok := out[p]; ok && prev.site != s.site {
			// One file for several servers: the line's own server name decides.
			prev.site = ""
			continue
		}
		out[p] = s
	}
	for _, e := range cfg.ErrorLogs {
		if e.Syslog {
			continue
		}
		p := filepath.Join(root, e.Path)
		if e.Stderr || isStdout(p) {
			toStdout = true
			continue
		}
		if _, ok := out[p]; ok {
			continue
		}
		s := &stream{path: p, shown: e.Path, kind: "error", wrap: WrapPlain, state: "reading"}
		if _, err := os.Stat(p); err != nil {
			s.state = "missing"
		}
		out[p] = s
	}
	if toStdout && dockerLog != "" {
		s := &stream{path: dockerLog, shown: "stdout and stderr", wrap: WrapDocker, kind: "both", state: "reading"}
		// The access log's format is the configuration's.
		for _, a := range cfg.AccessLogs {
			if a.Stdout || isStdout(filepath.Join(root, a.Path)) {
				if f, ok := cfg.Formats[a.Format]; ok {
					s.parser, s.format = Compile(a.Format, f.Text), a.Format
				}
			}
		}
		out[dockerLog] = s
	}
	return out
}

// isStdout: /dev/stdout, /dev/stderr, or a symlink to them (the official images'
// /var/log/nginx/access.log).
func isStdout(p string) bool {
	if strings.HasSuffix(p, "/dev/stdout") || strings.HasSuffix(p, "/dev/stderr") || strings.HasSuffix(p, "/proc/self/fd/1") || strings.HasSuffix(p, "/proc/self/fd/2") {
		return true
	}
	t, err := os.Readlink(p)
	return err == nil && (t == "/dev/stdout" || t == "/dev/stderr" || strings.HasPrefix(t, "/proc/self/fd/"))
}

// Hash returns a short hash of s (paths in state keys).
func Hash(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:6])
}

// unitOf is the deepest systemd .service in a cgroup path ("nginx.service"), or "".
func unitOf(cgroup string) string {
	for _, l := range strings.Split(strings.TrimSpace(cgroup), "\n") {
		parts := strings.Split(l, "/")
		for i := len(parts) - 1; i >= 0; i-- {
			if strings.HasSuffix(parts[i], ".service") {
				return parts[i]
			}
		}
	}
	return ""
}
