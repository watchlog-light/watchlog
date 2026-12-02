// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"bufio"
	"encoding/hex"
	"errors"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// PHP-FPM on the machine (1.7): what the pool's status page can't say, read where PHP-FPM
// runs. Measured on 8.3 and 8.1 (php:*-fpm-alpine, Docker and kind):
//   - its log: pm.max_children reached, a child killed by a signal, a request terminated by
//     request_terminate_timeout, "executing too slow", and the slow log's backtraces. The slow
//     log is classified and counted here (the pool, the script, the function it was in); no
//     line is stored or sent, nor a request's URI or query string. In a container the slow
//     log needs CAP_SYS_PTRACE: without it PHP-FPM logs "failed to ptrace(ATTACH)", which is
//     counted so the page can say so.
//   - its processes (/proc, readable without privileges): workers per pool, their memory, the
//     workers started (pm.max_requests and crashes respawn them) and the master's start.
//   - what its workers hold open: the established TCP connections in the pool's network
//     namespace owned by the workers' user (/proc/<pid>/net/tcp, world-readable), by
//     destination; the agent's resolver names the workload behind each. Persistent
//     connections count while idle, so the page says "hold", not "wait on".
//   - its configuration (servers only: inside a pod /proc/<pid>/root needs ptrace access):
//     pm, pm.max_children, pm.max_requests, request_terminate_timeout, request_slowlog_timeout,
//     listen.backlog, and where its logs go.

// AppPHPFPM makes a Collector read PHP-FPM.
const AppPHPFPM = "php-fpm"

// MaxSlow caps the (pool, script, function) series of the slow log.
const MaxSlow = 50

// MaxDests caps the destinations of the workers' connections.
const MaxDests = 20

// FindPHPFPM lists the PHP-FPM masters under proc.
func FindPHPFPM(proc string) []Master {
	ents, err := os.ReadDir(proc)
	if err != nil {
		return nil
	}
	boot := bootTime(proc)
	var out []Master
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := readFile(filepath.Join(proc, e.Name(), "cmdline"))
		if err != nil || len(b) == 0 {
			continue
		}
		cmd := strings.TrimRight(strings.ReplaceAll(string(b), "\x00", " "), " ")
		if !strings.HasPrefix(cmd, "php-fpm: master process") {
			continue
		}
		cg, _ := readFile(filepath.Join(proc, e.Name(), "cgroup"))
		m := Master{Pid: pid, Cmdline: cmd, Cgroup: string(cg)}
		if st, ok := readStat(proc, pid); ok {
			m.Start = boot.Add(time.Duration(st.start*1e9/clkTck) * time.Nanosecond)
		}
		out = append(out, m)
	}
	return out
}

// FPMPool is one pool's settings as its configuration says (servers).
type FPMPool struct {
	Name     string
	Settings map[string]float64
	PM       string
	Listen   string
	Slowlog  string
}

// FPMConfig is what WatchLog reads of PHP-FPM's configuration.
type FPMConfig struct {
	ErrorLog string
	Pools    []FPMPool
}

var fpmConfRe = regexp.MustCompile(`\(([^)]+\.conf)\)`)

// FPMSettings are the pool settings sent as numbers (seconds for the timeouts).
var FPMSettings = []string{"pm.max_children", "pm.start_servers", "pm.min_spare_servers", "pm.max_spare_servers",
	"pm.max_requests", "request_terminate_timeout", "request_slowlog_timeout", "listen.backlog"}

// ReadFPMConfig reads the master's configuration file (named in its command line) and the
// files it includes, under root. Only the keys above are kept.
func ReadFPMConfig(root, cmdline string) (*FPMConfig, error) {
	m := fpmConfRe.FindStringSubmatch(cmdline)
	main := "/usr/local/etc/php-fpm.conf"
	if m != nil {
		main = m[1]
	}
	cfg := &FPMConfig{}
	var cur *FPMPool
	seen := map[string]bool{}
	var read func(p string, depth int) error
	read = func(p string, depth int) error {
		if depth > 3 || seen[p] {
			return nil
		}
		seen[p] = true
		f, err := os.Open(filepath.Join(root, p)) //nolint:gosec // PHP-FPM's own configuration, read-only
		if err != nil {
			return err
		}
		defer func() { _ = f.Close() }()
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			l := strings.TrimSpace(sc.Text())
			if l == "" || l[0] == ';' || l[0] == '#' {
				continue
			}
			if l[0] == '[' && strings.HasSuffix(l, "]") {
				name := l[1 : len(l)-1]
				cur = nil
				if name != "global" {
					for i := range cfg.Pools {
						if cfg.Pools[i].Name == name {
							cur = &cfg.Pools[i]
						}
					}
					if cur == nil {
						cfg.Pools = append(cfg.Pools, FPMPool{Name: name, Settings: map[string]float64{}})
						cur = &cfg.Pools[len(cfg.Pools)-1]
					}
				}
				continue
			}
			k, v, ok := strings.Cut(l, "=")
			if !ok {
				continue
			}
			k, v = strings.TrimSpace(k), strings.Trim(strings.TrimSpace(v), `"'`)
			switch {
			case k == "include":
				files, _ := filepath.Glob(filepath.Join(root, v))
				for _, f := range files {
					rel := "/" + strings.TrimPrefix(strings.TrimPrefix(f, root), "/")
					_ = read(rel, depth+1)
				}
			case cur == nil && k == "error_log":
				cfg.ErrorLog = v
			case cur != nil && k == "pm":
				cur.PM = v
			case cur != nil && k == "listen":
				cur.Listen = v
			case cur != nil && k == "slowlog":
				cur.Slowlog = strings.ReplaceAll(v, "$pool", cur.Name)
			case cur != nil:
				for _, s := range FPMSettings {
					if k == s {
						if n, ok := fpmNumber(v); ok {
							cur.Settings[s] = n
						}
					}
				}
			}
		}
		return sc.Err()
	}
	if err := read(main, 0); err != nil {
		return nil, err
	}
	return cfg, nil
}

// fpmNumber reads "30", "30s", "2m", "1h" (timeouts in seconds).
func fpmNumber(v string) (float64, bool) {
	mult := 1.0
	switch {
	case strings.HasSuffix(v, "s"):
		v = v[:len(v)-1]
	case strings.HasSuffix(v, "m"):
		v, mult = v[:len(v)-1], 60
	case strings.HasSuffix(v, "h"):
		v, mult = v[:len(v)-1], 3600
	}
	n, err := strconv.ParseFloat(v, 64)
	return n * mult, err == nil
}

// ---- The log -------------------------------------------------------------------------

var (
	// "[02-Dec-2026 11:39:01] WARNING: [pool www] server reached pm.max_children setting (8), consider raising it"
	fpmLineRe = regexp.MustCompile(`^\[(\d\d-\w{3}-\d{4} \d\d:\d\d:\d\d(?:\.\d+)?)\]\s+(\w+):\s+(?:\[pool ([^\]]+)\]\s+)?(.*)$`)
	// The slow log's header: "[02-Dec-2026 11:39:01]  [pool www] pid 14".
	fpmSlowHeadRe = regexp.MustCompile(`^\[(\d\d-\w{3}-\d{4} \d\d:\d\d:\d\d)\]\s+\[pool ([^\]]+)\] pid \d+$`)
	// A backtrace frame: "[0x0000ffffbaa130d0] query() /var/www/html/index.php:5".
	fpmFrameRe = regexp.MustCompile(`^\[0x[0-9a-f]+\] ([^ (]+)\(\) `)
)

// fpmStream is the slow log's state on one stream: an entry spans several lines.
type fpmStream struct {
	pool, script string
	at           time.Time
	open         bool
	// last is the last pool a line named: the ptrace error names none.
	last string
}

// FPMEvent names an error-log line WatchLog counts.
func FPMEvent(msg string) string {
	switch {
	case strings.Contains(msg, "reached pm.max_children") || strings.Contains(msg, "reached max_children"):
		return "max_children"
	case strings.Contains(msg, "exited on signal 15"):
		// SIGTERM: request_terminate_timeout's own (counted as "terminated") or a reload.
		return ""
	case strings.Contains(msg, "exited on signal 9 "):
		return "killed"
	case strings.Contains(msg, "exited on signal"):
		return "crashed"
	case strings.Contains(msg, "execution timed out") && strings.Contains(msg, "terminating"):
		return "terminated"
	case strings.Contains(msg, "executing too slow"):
		return "slow"
	case strings.Contains(msg, "failed to ptrace"):
		return "ptrace_denied"
	case strings.Contains(msg, "seems busy (you may need to increase pm.start_servers"):
		return "spawn_busy"
	case strings.Contains(msg, "exited with code 0 "):
		// pm.max_requests or an idle worker let go.
		return "recycled"
	case strings.Contains(msg, "exited with code"):
		return "exited"
	}
	return ""
}

// FuncKind classifies the function a slow request was in. PHP 8 logs the function's name
// without its class, so only names that say what they wait on are classified.
func FuncKind(fn string) string {
	f := strings.ToLower(fn)
	switch {
	case f == "query" || f == "exec" || f == "execute" || f == "prepare" || f == "fetch" || f == "fetchall" ||
		f == "begintransaction" || f == "commit" || strings.HasPrefix(f, "mysqli_") || strings.HasPrefix(f, "pg_") ||
		strings.HasPrefix(f, "oci_") || strings.HasPrefix(f, "sqlsrv_"):
		return "database"
	case strings.HasPrefix(f, "curl_") || f == "file_get_contents" || f == "fopen" || f == "fread" || f == "fgets" ||
		f == "fsockopen" || f == "stream_socket_client" || f == "stream_select" || strings.HasPrefix(f, "socket_") ||
		f == "soapcall" || f == "__dorequest":
		return "network"
	case f == "sleep" || f == "usleep" || f == "time_nanosleep":
		return "sleep"
	}
	return "php"
}

// ScriptName shortens a script's path to what tells it apart: "index.php", "admin/index.php".
func ScriptName(p string) string {
	if p == "" || p == "-" {
		return ""
	}
	base := filepath.Base(p)
	dir := filepath.Base(filepath.Dir(p))
	switch dir {
	case "html", "public", "www", "web", "htdocs", "/", ".", "public_html":
		return base
	}
	return dir + "/" + base
}

func parseFPMTime(s string) time.Time {
	if i := strings.IndexByte(s, '.'); i > 0 {
		s = s[:i]
	}
	t, err := time.Parse("02-Jan-2006 15:04:05", s)
	if err != nil {
		return time.Time{}
	}
	return t
}

// fpmLine handles one line of PHP-FPM's error log or slow log.
func (c *Collector) fpmLine(in *instance, st *stream, l Line, w float64, now time.Time) {
	a := in.agg
	s := strings.TrimRight(l.Text, "\r")
	if st.fpm == nil {
		st.fpm = &fpmStream{}
	}
	fs := st.fpm
	at := func(t time.Time) time.Time {
		if t.IsZero() {
			if !l.Time.IsZero() {
				return l.Time
			}
			return now
		}
		if in.loc != nil {
			return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, in.loc)
		}
		if !l.Time.IsZero() {
			// The log's time has no zone: the runtime's own time stands in.
			return l.Time
		}
		return t
	}
	if m := fpmSlowHeadRe.FindStringSubmatch(s); m != nil {
		*fs = fpmStream{pool: m[2], at: at(parseFPMTime(m[1])), open: true, last: m[2]}
		return
	}
	if fs.open {
		if strings.HasPrefix(s, "script_filename = ") {
			fs.script = ScriptName(strings.TrimPrefix(s, "script_filename = "))
			return
		}
		if m := fpmFrameRe.FindStringSubmatch(s); m != nil {
			// The top frame is where the request was: count the entry once, here.
			a.interval(fs.at, now)
			fn := m[1]
			k := a.slow.key(fs.pool+"\x00"+fs.script+"\x00"+fn, w)
			script := fs.script
			if k == Other {
				script, fn = Other, Other
			}
			a.add("watchlog_phpfpm_slow_requests_logged_total", w, "pool", fs.pool, "script", script, "function", fn, "kind", FuncKind(m[1]))
			fs.open = false
			return
		}
		if s == "" {
			return
		}
	}
	m := fpmLineRe.FindStringSubmatch(s)
	if m == nil {
		return
	}
	pool := m[3]
	if pool != "" {
		fs.last = pool
	} else {
		pool = fs.last
	}
	ev := FPMEvent(m[4])
	if ev == "" {
		return
	}
	a.interval(at(parseFPMTime(m[1])), now)
	a.add("watchlog_phpfpm_log_events_total", w, "pool", pool, "event", ev)
}

// ---- Processes and connections -----------------------------------------------------------

// fpmProcs tracks a master's workers between scans.
type fpmProcs struct {
	seen    map[int]string // pid → pool
	started map[string]float64
}

// fpmExtra returns the processes', connections' and configuration's series of one master.
func (c *Collector) fpmExtra(in *instance, m Master, now time.Time) []metrics.Sample {
	ts := now.UnixMilli()
	var out []metrics.Sample
	add := func(name string, v float64, l ...string) {
		out = append(out, stamp(metrics.New(name, v, dropEmpty(l)...), ts))
	}
	if in.fpmProcs == nil {
		in.fpmProcs = &fpmProcs{seen: map[int]string{}, started: map[string]float64{}}
	}
	fp := in.fpmProcs
	ents, _ := os.ReadDir(c.Proc)
	type agg struct {
		n        int
		rss, max float64
	}
	pools := map[string]*agg{}
	uids := map[string]bool{}
	// uidPool: the pool a workers' user runs, "" when several pools share it.
	uidPool := map[string]string{}
	cur := map[int]string{}
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		st, ok := readStat(c.Proc, pid)
		if !ok || st.ppid != m.Pid {
			continue
		}
		b, err := readFile(filepath.Join(c.Proc, e.Name(), "cmdline"))
		if err != nil {
			continue
		}
		cmd := strings.TrimRight(strings.ReplaceAll(string(b), "\x00", " "), " ")
		pool, ok := strings.CutPrefix(cmd, "php-fpm: pool ")
		if !ok {
			continue
		}
		cur[pid] = pool
		p := pools[pool]
		if p == nil {
			p = &agg{}
			pools[pool] = p
		}
		p.n++
		status, _ := readFile(filepath.Join(c.Proc, e.Name(), "status"))
		for _, line := range strings.Split(string(status), "\n") {
			switch {
			case strings.HasPrefix(line, "VmRSS:"):
				kb, _ := strconv.ParseFloat(strings.Fields(line)[1], 64)
				p.rss += kb * 1024
				p.max = max(p.max, kb*1024)
			case strings.HasPrefix(line, "Uid:"):
				if f := strings.Fields(line); len(f) > 1 {
					if q, seen := uidPool[f[1]]; seen && q != pool {
						uidPool[f[1]] = ""
					} else if !seen {
						uidPool[f[1]] = pool
					}
					uids[f[1]] = true
				}
			}
		}
	}
	for pid, pool := range cur {
		if _, ok := fp.seen[pid]; !ok && len(fp.seen) > 0 {
			fp.started[pool]++
		}
	}
	fp.seen = cur
	for pool, p := range pools {
		add("watchlog_phpfpm_workers_running", float64(p.n), "pool", pool)
		add("watchlog_phpfpm_workers_memory_bytes", p.rss, "pool", pool)
		add("watchlog_phpfpm_worker_memory_max_bytes", p.max, "pool", pool)
	}
	for pool, n := range fp.started {
		add("watchlog_phpfpm_workers_started_total", n, "pool", pool)
	}
	add("watchlog_phpfpm_master_start_time_seconds", float64(m.Start.Unix()))
	// What the workers hold open: sockets attributed to the pool's own processes.
	conns, method := c.fpmConnections(m, cur, uids, uidPool, ents)
	add("watchlog_phpfpm_worker_connections_attribution", 1, "method", method)
	type kv struct {
		k [2]string
		v float64
	}
	var list []kv
	for k, v := range conns {
		list = append(list, kv{k, v})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].v > list[j].v })
	if len(list) > MaxDests {
		list = list[:MaxDests]
	}
	for _, d := range list {
		labels := []string{"pool", d.k[0], "dest", d.k[1]}
		if c.Resolve != nil {
			if r, ok := c.Resolve(d.k[1]); ok {
				labels = append(labels, r.Labels...)
			}
		}
		add("watchlog_phpfpm_worker_connections", d.v, labels...)
	}
	if cfg := in.fpmCfg; cfg != nil {
		for _, p := range cfg.Pools {
			for k, v := range p.Settings {
				add("watchlog_phpfpm_pool_setting", v, "pool", p.Name, "setting", k)
			}
			add("watchlog_phpfpm_pool_info", 1, "pool", p.Name, "pm", p.PM, "listen", p.Listen, "slowlog", b2s(p.Slowlog != ""))
		}
	}
	add("watchlog_phpfpm_config_read", b2f(in.fpmCfg != nil))
	return out
}

func b2s(b bool) string {
	if b {
		return "on"
	}
	return "off"
}

// SockRow is one established outbound TCP socket of a /proc/<pid>/net/tcp{,6} table.
type SockRow struct {
	UID, Inode, Remote string
}

// OutboundSockets reads a network namespace's TCP tables: its established sockets to a
// remote address that isn't loopback, leaving out those on a port the namespace listens on
// (Nginx → PHP-FPM's :9000 is inbound).
func OutboundSockets(paths []string) []SockRow {
	listen := map[string]bool{}
	type row struct{ local, remote, uid, inode string }
	var est []row
	for _, path := range paths {
		b, err := readFile(path)
		if err != nil {
			continue
		}
		lines := strings.Split(string(b), "\n")
		for _, l := range lines[min(1, len(lines)):] {
			f := strings.Fields(l)
			if len(f) < 10 {
				continue
			}
			switch f[3] {
			case "0A":
				listen[portOf(f[1])] = true
			case "01":
				est = append(est, row{f[1], f[2], f[7], f[9]})
			}
		}
	}
	var out []SockRow
	for _, r := range est {
		if listen[portOf(r.local)] {
			continue
		}
		if a := hexAddr(r.remote); a != "" {
			out = append(out, SockRow{UID: r.uid, Inode: r.inode, Remote: a})
		}
	}
	return out
}

// WorkerConnections counts sockets by (owner, remote): owner names the pool a socket is
// attributed to ("" for "this PHP-FPM, pool unknown"); a socket it returns false for isn't
// the pool's.
func WorkerConnections(rows []SockRow, owner func(SockRow) (string, bool)) map[[2]string]float64 {
	out := map[[2]string]float64{}
	for _, r := range rows {
		if pool, ok := owner(r); ok {
			out[[2]string{pool, r.Remote}]++
		}
	}
	return out
}

// readLink is os.Readlink; tests stand in for a kernel that refuses it.
var readLink = os.Readlink

// socketInodes lists the sockets a process has open ("socket:[123]" in /proc/<pid>/fd).
// Another user's fds need ptrace access: servers (the agent runs as root), not a node agent.
// A node agent with CAP_DAC_READ_SEARCH can list the directory but not read its links: that
// is "can't tell", not "no sockets".
func socketInodes(proc string, pid int) (map[string]bool, bool) {
	dir := filepath.Join(proc, strconv.Itoa(pid), "fd")
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, false
	}
	out := map[string]bool{}
	for _, e := range ents {
		l, err := readLink(filepath.Join(dir, e.Name()))
		if errors.Is(err, fs.ErrPermission) {
			return nil, false
		}
		if err != nil {
			continue
		}
		if in, ok := strings.CutPrefix(l, "socket:["); ok {
			out[strings.TrimSuffix(in, "]")] = true
		}
	}
	return out, true
}

// fpmConnections attributes a master's network namespace's outbound sockets to its pools:
//   - "sockets": each worker's own sockets (its fds; servers): exact, by pool;
//   - "uid": by the workers' user, when no other process that shares the namespace (the
//     same pod or container, or the host's) runs as that user: an Nginx or a cron job as
//     www-data beside PHP-FPM would otherwise be counted as PHP-FPM's;
//   - "none": neither can tell; nothing is sent (the page says so).
func (c *Collector) fpmConnections(m Master, workers map[int]string, uids map[string]bool, uidPool map[string]string, ents []os.DirEntry) (map[[2]string]float64, string) {
	netDir := filepath.Join(c.Proc, strconv.Itoa(m.Pid), "net")
	rows := OutboundSockets([]string{filepath.Join(netDir, "tcp"), filepath.Join(netDir, "tcp6")})
	inodePool := map[string]string{}
	exact := len(workers) > 0
	for pid, pool := range workers {
		ins, ok := socketInodes(c.Proc, pid)
		if !ok {
			exact = false
			break
		}
		for in := range ins {
			inodePool[in] = pool
		}
	}
	if exact {
		return WorkerConnections(rows, func(r SockRow) (string, bool) {
			p, ok := inodePool[r.Inode]
			return p, ok
		}), "sockets"
	}
	// By user: only when no process outside this PHP-FPM that shares its network runs as
	// one of its workers' users.
	_, pod := ContainerOf(m.Cgroup)
	id, _ := ContainerOf(m.Cgroup)
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid == m.Pid {
			continue
		}
		if _, ok := workers[pid]; ok {
			continue
		}
		cg, _ := readFile(filepath.Join(c.Proc, e.Name(), "cgroup"))
		oid, opod := ContainerOf(string(cg))
		shares := false
		switch {
		case pod != "":
			shares = opod == pod
		case id != "":
			shares = oid == id
		default:
			shares = oid == "" && opod == ""
		}
		if !shares {
			continue
		}
		if u := procUID(c.Proc, pid); u != "" && uids[u] {
			return nil, "none"
		}
	}
	return WorkerConnections(rows, func(r SockRow) (string, bool) {
		if !uids[r.UID] {
			return "", false
		}
		return uidPool[r.UID], true
	}), "uid"
}

func procUID(proc string, pid int) string {
	b, err := readFile(filepath.Join(proc, strconv.Itoa(pid), "status"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			if f := strings.Fields(line); len(f) > 1 {
				return f[1]
			}
		}
	}
	return ""
}

func portOf(hexAP string) string {
	_, p, _ := strings.Cut(hexAP, ":")
	return p
}

// hexAddr reads /proc/net/tcp's "0100007F:1F90" (little-endian words) as "127.0.0.1:8080".
func hexAddr(s string) string {
	h, p, ok := strings.Cut(s, ":")
	if !ok {
		return ""
	}
	port, err := strconv.ParseUint(p, 16, 16)
	if err != nil {
		return ""
	}
	raw, err := hex.DecodeString(h)
	if err != nil || (len(raw) != 4 && len(raw) != 16) {
		return ""
	}
	// Each 32-bit word is in host (little-endian) order.
	for i := 0; i+4 <= len(raw); i += 4 {
		raw[i], raw[i+1], raw[i+2], raw[i+3] = raw[i+3], raw[i+2], raw[i+1], raw[i]
	}
	a, ok := netip.AddrFromSlice(raw)
	if !ok {
		return ""
	}
	a = a.Unmap()
	if a.IsLoopback() {
		return ""
	}
	return netip.AddrPortFrom(a, uint16(port)).String()
}

// fpmStreams returns the streams of a PHP-FPM found at root, reading its configuration on
// the way: the error log and each pool's slow log, as files or (the official image's
// /proc/self/fd/2) the container's Docker log. In a pod (not here) its stdout and stderr
// are the pod's log, and the configuration isn't read.
func (c *Collector) fpmStreams(in *instance, root, cmdline, dockerLog string) map[string]*stream {
	out := map[string]*stream{}
	cfg, err := ReadFPMConfig(root, cmdline)
	if err != nil {
		cfg = nil
	}
	in.fpmCfg = cfg
	paths := []string{}
	if cfg != nil {
		paths = append(paths, cfg.ErrorLog)
		for _, p := range cfg.Pools {
			paths = append(paths, p.Slowlog)
		}
	}
	docker := false
	for _, p := range paths {
		switch {
		case p == "":
		case p == "syslog" || strings.HasPrefix(p, "syslog"):
			out["syslog"] = &stream{kind: "error", shown: "syslog", state: "syslog"}
		case strings.HasPrefix(p, "/proc/self/fd/") || strings.HasPrefix(p, "/dev/std"):
			docker = true
		default:
			if !filepath.IsAbs(p) {
				// Relative to the prefix: /usr/local/var on the official image, /var on packages.
				p = filepath.Join("/usr/local/var", p)
			}
			fp := filepath.Join(root, p)
			if out[fp] != nil {
				continue
			}
			s := &stream{path: fp, shown: p, kind: "error", wrap: WrapPlain, state: "reading"}
			if _, err := os.Stat(fp); err != nil {
				s.state = "missing"
				if os.IsPermission(err) {
					s.state = "unreadable"
				}
			}
			out[fp] = s
		}
	}
	if dockerLog != "" && (docker || cfg == nil || cfg.ErrorLog == "") {
		out[dockerLog] = &stream{path: dockerLog, shown: "stderr", wrap: WrapDocker, kind: "both", state: "reading"}
	}
	if len(out) == 0 {
		out["none"] = &stream{kind: "error", shown: "", state: "none"}
	}
	return out
}
