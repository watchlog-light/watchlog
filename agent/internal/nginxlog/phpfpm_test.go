// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// feed reads a PHP-FPM log file (as `docker logs` printed it) the way the collector does.
func feed(t *testing.T, name string, now time.Time) map[string]float64 {
	t.Helper()
	c := New("server", t.TempDir(), t.TempDir(), t.TempDir())
	c.App = AppPHPFPM
	in := &instance{agg: NewAgg()}
	in.agg.PHPFPM = true
	st := &stream{}
	for _, l := range lines(t, name) {
		c.fpmLine(in, st, Line{Text: l}, 1, now)
	}
	return last(in.agg.Flush(now.Add(time.Minute)))
}

// PHP-FPM 8.3 with CAP_SYS_PTRACE: workers stuck in a database query and in an HTTP call.
func TestFPMSlowLogIsClassifiedAndNeverKept(t *testing.T) {
	now := time.Date(2026, 12, 2, 11, 50, 0, 0, time.UTC)
	m := feed(t, "phpfpm-8.3-slowlog.txt", now)
	db := sum(m, "watchlog_phpfpm_slow_requests_logged_total", `pool="www"`, `script="index.php"`, `function="query"`, `kind="database"`)
	http := sum(m, "watchlog_phpfpm_slow_requests_logged_total", `function="file_get_contents"`, `kind="network"`)
	if db < 5 || http < 2 {
		t.Errorf("slow log: database %v, network %v: %v", db, http, m)
	}
	if n := sum(m, "watchlog_phpfpm_log_events_total", `event="slow"`); n < db+http {
		t.Errorf("executing too slow: %v", n)
	}
	if n := sum(m, "watchlog_phpfpm_log_events_total", `event="recycled"`); n != 2 {
		t.Errorf("recycled: %v", n)
	}
	for k := range m {
		if strings.Contains(k, "secret") || strings.Contains(k, "?") || strings.Contains(k, "/var/www") || strings.Contains(k, "0x") {
			t.Errorf("a literal left the machine: %s", k)
		}
	}
}

// Without CAP_SYS_PTRACE (Docker's and Kubernetes' default): the slow log stays empty, and
// PHP-FPM says why. Also pm.max_children reached, request_terminate_timeout, a SIGKILL.
func TestFPMErrorLogEvents(t *testing.T) {
	now := time.Date(2026, 12, 2, 11, 50, 0, 0, time.UTC)
	m := feed(t, "phpfpm-8.3-noptrace.txt", now)
	want := map[string]float64{"ptrace_denied": 4, "max_children": 1, "terminated": 4, "killed": 1, "slow": 4}
	for ev, n := range want {
		if got := sum(m, "watchlog_phpfpm_log_events_total", `pool="www"`, `event="`+ev+`"`); got != n {
			t.Errorf("%s: %v, want %v", ev, got, n)
		}
	}
	if sum(m, "watchlog_phpfpm_log_events_total", `event="crashed"`) != 0 {
		t.Error("a terminated request's SIGTERM counted as a crash")
	}
	if sum(m, "watchlog_phpfpm_slow_requests_logged_total") != 0 {
		t.Error("slow entries without a slow log")
	}
}

func TestFuncKind(t *testing.T) {
	for fn, k := range map[string]string{"query": "database", "mysqli_query": "database", "execute": "database",
		"pg_query_params": "database", "curl_exec": "network", "file_get_contents": "network", "usleep": "sleep",
		"render": "php", "{closure}": "php"} {
		if got := FuncKind(fn); got != k {
			t.Errorf("%s: %s, want %s", fn, got, k)
		}
	}
	for p, w := range map[string]string{"/var/www/html/index.php": "index.php", "/srv/app/public/index.php": "index.php",
		"/var/www/html/admin/index.php": "admin/index.php", "": ""} {
		if got := ScriptName(p); got != w {
			t.Errorf("%q: %q", p, got)
		}
	}
}

// /proc/1/net/tcp and tcp6 of the lab's PHP-FPM under load: five workers holding MySQL
// connections (172.27.0.2:3306), three in an HTTP call (172.27.0.3:80), Nginx's inbound
// FastCGI connections on :9000 left out.
func TestWorkerConnections(t *testing.T) {
	rows := OutboundSockets([]string{"testdata/phpfpm-net-tcp.txt", "testdata/phpfpm-net-tcp6.txt"})
	byUID := func(uid string) func(SockRow) (string, bool) {
		return func(r SockRow) (string, bool) { return "www", r.UID == uid }
	}
	got := WorkerConnections(rows, byUID("82"))
	if got[[2]string{"www", "172.27.0.2:3306"}] != 5 || got[[2]string{"www", "172.27.0.3:80"}] != 3 || len(got) != 2 {
		t.Errorf("connections: %v", got)
	}
	if n := len(WorkerConnections(rows, byUID("0"))); n != 0 {
		t.Errorf("root's sockets counted: %d", n)
	}
	if hexAddr("0100007F:1F90") != "" || hexAddr("0500A8C0:0050") != "192.168.0.5:80" {
		t.Error("hexAddr")
	}
}

// fakeFPM writes a /proc with a PHP-FPM master (pid 100) and two www workers (uid 82),
// the lab's TCP table as the master's, and returns the collector and the master.
func fakeFPM(t *testing.T) (string, *Collector, func(pid, ppid int, argv, uid, cgroup string, sockets ...string)) {
	t.Helper()
	proc := t.TempDir()
	mk := func(pid, ppid int, argv, uid, cgroup string, sockets ...string) {
		d := filepath.Join(proc, strconv.Itoa(pid))
		_ = os.MkdirAll(filepath.Join(d, "net"), 0o755)
		_ = os.WriteFile(filepath.Join(d, "cmdline"), []byte(argv+"\x00"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "stat"), []byte(strconv.Itoa(pid)+" (x) S "+strconv.Itoa(ppid)+" 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 100 0"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "status"), []byte("Uid:\t"+uid+"\t"+uid+"\t"+uid+"\t"+uid+"\nVmRSS:\t 1000 kB\n"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "cgroup"), []byte(cgroup+"\n"), 0o600)
		if sockets != nil {
			_ = os.MkdirAll(filepath.Join(d, "fd"), 0o755)
			for i, in := range sockets {
				_ = os.Symlink("socket:["+in+"]", filepath.Join(d, "fd", strconv.Itoa(i+3)))
			}
		}
	}
	_ = os.WriteFile(filepath.Join(proc, "stat"), []byte("btime 1764670000\n"), 0o600)
	c := New("server", proc, t.TempDir(), t.TempDir())
	c.App = AppPHPFPM
	return proc, c, mk
}

func connsOf(t *testing.T, proc string, c *Collector) map[string]float64 {
	t.Helper()
	tcp, _ := os.ReadFile("testdata/phpfpm-net-tcp.txt")
	_ = os.WriteFile(filepath.Join(proc, "100", "net", "tcp"), tcp, 0o600)
	ms := FindPHPFPM(proc)
	if len(ms) != 1 {
		t.Fatalf("masters: %+v", ms)
	}
	return last(c.fpmExtra(&instance{agg: NewAgg()}, ms[0], time.Now()))
}

const host = "0::/system.slice/php8.2-fpm.service"

// Nginx's workers run as www-data too (Debian, Ubuntu) and hold upstream connections. When
// the workers' sockets can't be read, user alone can't tell them apart: nothing is sent.
func TestSharedUserIsNotAttributedByUser(t *testing.T) {
	proc, c, mk := fakeFPM(t)
	mk(100, 1, "php-fpm: master process (/etc/php/8.2/fpm/php-fpm.conf)", "0", host)
	mk(101, 100, "php-fpm: pool www", "82", host)
	mk(102, 100, "php-fpm: pool www", "82", host)
	mk(200, 1, "nginx: master process /usr/sbin/nginx", "0", "0::/system.slice/nginx.service")
	mk(201, 200, "nginx: worker process", "82", "0::/system.slice/nginx.service")
	m := connsOf(t, proc, c)
	if sum(m, "watchlog_phpfpm_worker_connections") != 0 {
		t.Errorf("Nginx's connections counted as PHP-FPM's: %v", m)
	}
	if sum(m, "watchlog_phpfpm_worker_connections_attribution", `method="none"`) != 1 {
		t.Errorf("attribution: %v", m)
	}
}

// With the workers' sockets readable (a server's agent runs as root), each socket is the
// pool's or not, whoever else runs as www-data: Nginx's upstream connection is left out.
func TestWorkerSocketsAttributeExactly(t *testing.T) {
	proc, c, mk := fakeFPM(t)
	mk(100, 1, "php-fpm: master process (/etc/php/8.2/fpm/php-fpm.conf)", "0", host)
	// The lab's five MySQL sockets and two of its three HTTP ones are the workers'.
	mk(101, 100, "php-fpm: pool www", "82", host, "12550501", "12555299", "12551589")
	mk(102, 100, "php-fpm: pool www", "82", host, "12554546", "12550506", "12550458", "12546711")
	mk(200, 1, "nginx: master process /usr/sbin/nginx", "0", "0::/system.slice/nginx.service")
	mk(201, 200, "nginx: worker process", "82", "0::/system.slice/nginx.service", "12554533")
	m := connsOf(t, proc, c)
	if sum(m, "watchlog_phpfpm_worker_connections", `pool="www"`, `dest="172.27.0.2:3306"`) != 5 ||
		sum(m, "watchlog_phpfpm_worker_connections", `dest="172.27.0.3:80"`) != 2 {
		t.Errorf("connections: %v", m)
	}
	if sum(m, "watchlog_phpfpm_worker_connections_attribution", `method="sockets"`) != 1 {
		t.Errorf("attribution: %v", m)
	}
}

// A node agent may list a worker's fds but not read them (no ptrace access): that falls
// back to the user, not to "no connections".
func TestUnreadableWorkerSocketsFallBackToUser(t *testing.T) {
	pod := "0::/kubepods/burstable/pod1f2e3d4c-0000-4000-8000-000000000001/" + strings.Repeat("a", 64)
	proc, c, mk := fakeFPM(t)
	mk(100, 1, "php-fpm: master process (/usr/local/etc/php-fpm.conf)", "0", pod)
	mk(101, 100, "php-fpm: pool www", "82", pod, "12550501")
	readLink = func(string) (string, error) { return "", fs.ErrPermission }
	t.Cleanup(func() { readLink = os.Readlink })
	m := connsOf(t, proc, c)
	if sum(m, "watchlog_phpfpm_worker_connections", `dest="172.27.0.2:3306"`) != 5 ||
		sum(m, "watchlog_phpfpm_worker_connections_attribution", `method="uid"`) != 1 {
		t.Errorf("unreadable fds: %v", m)
	}
}

// In a pod, by user when nothing else in the pod runs as the workers' user; an Nginx
// container beside it as the same user makes it "none".
func TestPodAttributionByUser(t *testing.T) {
	pod := "0::/kubepods/burstable/pod1f2e3d4c-0000-4000-8000-000000000001/" + strings.Repeat("a", 64)
	other := "0::/kubepods/burstable/pod1f2e3d4c-0000-4000-8000-000000000001/" + strings.Repeat("b", 64)
	proc, c, mk := fakeFPM(t)
	mk(100, 1, "php-fpm: master process (/usr/local/etc/php-fpm.conf)", "0", pod)
	mk(101, 100, "php-fpm: pool www", "82", pod)
	mk(300, 1, "nginx: worker process", "101", other)
	m := connsOf(t, proc, c)
	if sum(m, "watchlog_phpfpm_worker_connections", `dest="172.27.0.2:3306"`) != 5 ||
		sum(m, "watchlog_phpfpm_worker_connections_attribution", `method="uid"`) != 1 {
		t.Errorf("pod, own user: %v", m)
	}
	mk(301, 1, "nginx: worker process", "82", other)
	m = connsOf(t, proc, c)
	if sum(m, "watchlog_phpfpm_worker_connections") != 0 ||
		sum(m, "watchlog_phpfpm_worker_connections_attribution", `method="none"`) != 1 {
		t.Errorf("pod, shared user: %v", m)
	}
}

func TestReadFPMConfig(t *testing.T) {
	root := t.TempDir()
	write := func(p, s string) {
		_ = os.MkdirAll(filepath.Dir(filepath.Join(root, p)), 0o755)
		if err := os.WriteFile(filepath.Join(root, p), []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("etc/php/8.2/fpm/php-fpm.conf", "[global]\npid = /run/php/php8.2-fpm.pid\nerror_log = /var/log/php8.2-fpm.log\ninclude=/etc/php/8.2/fpm/pool.d/*.conf\n")
	write("etc/php/8.2/fpm/pool.d/www.conf", "[www]\nuser = www-data\nlisten = /run/php/php8.2-fpm.sock\npm = dynamic\npm.max_children = 5\n; pm.max_children = 50\npm.max_requests = 500\nrequest_terminate_timeout = 2m\nrequest_slowlog_timeout = 5s\nslowlog = /var/log/php-fpm/$pool.slow.log\nenv[DB_PASSWORD] = hunter2\n")
	write("etc/php/8.2/fpm/pool.d/api.conf", "[api]\npm = static\npm.max_children = 20\nlisten = 127.0.0.1:9001\n")
	cfg, err := ReadFPMConfig(root, "php-fpm: master process (/etc/php/8.2/fpm/php-fpm.conf)")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ErrorLog != "/var/log/php8.2-fpm.log" || len(cfg.Pools) != 2 {
		t.Fatalf("%+v", cfg)
	}
	var www, api FPMPool
	for _, p := range cfg.Pools {
		if p.Name == "www" {
			www = p
		} else {
			api = p
		}
	}
	if www.PM != "dynamic" || www.Settings["pm.max_children"] != 5 || www.Settings["request_terminate_timeout"] != 120 ||
		www.Settings["request_slowlog_timeout"] != 5 || www.Slowlog != "/var/log/php-fpm/www.slow.log" {
		t.Errorf("www: %+v", www)
	}
	if api.PM != "static" || api.Settings["pm.max_children"] != 20 || api.Listen != "127.0.0.1:9001" {
		t.Errorf("api: %+v", api)
	}
	for _, p := range cfg.Pools {
		for k := range p.Settings {
			if strings.Contains(k, "env") {
				t.Errorf("an env value was read: %s", k)
			}
		}
	}
}

// A fake /proc: a master with two pools' workers, one worker replaced between scans.
func TestFPMProcesses(t *testing.T) {
	proc := t.TempDir()
	mk := func(pid, ppid int, argv string, uid string, rssKB int) {
		d := filepath.Join(proc, strconv.Itoa(pid))
		_ = os.MkdirAll(filepath.Join(d, "net"), 0o755)
		_ = os.WriteFile(filepath.Join(d, "cmdline"), []byte(argv+"\x00"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "stat"), []byte(strconv.Itoa(pid)+" (php-fpm) S "+strconv.Itoa(ppid)+" 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 100 0"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "status"), []byte("Name:\tphp-fpm\nUid:\t"+uid+"\t"+uid+"\t"+uid+"\t"+uid+"\nVmRSS:\t   "+strconv.Itoa(rssKB)+" kB\n"), 0o600)
		_ = os.WriteFile(filepath.Join(d, "cgroup"), []byte("0::/system.slice/php8.2-fpm.service\n"), 0o600)
	}
	_ = os.WriteFile(filepath.Join(proc, "stat"), []byte("btime 1764670000\n"), 0o600)
	mk(100, 1, "php-fpm: master process (/etc/php/8.2/fpm/php-fpm.conf)", "0", 20000)
	mk(101, 100, "php-fpm: pool www", "82", 30000)
	mk(102, 100, "php-fpm: pool www", "82", 50000)
	mk(103, 100, "php-fpm: pool api", "82", 40000)
	mk(200, 1, "nginx: master process /usr/sbin/nginx", "0", 1000)
	tcp, _ := os.ReadFile("testdata/phpfpm-net-tcp.txt")
	_ = os.WriteFile(filepath.Join(proc, "100", "net", "tcp"), tcp, 0o600)

	ms := FindPHPFPM(proc)
	if len(ms) != 1 || ms[0].Pid != 100 {
		t.Fatalf("masters: %+v", ms)
	}
	c := New("server", proc, t.TempDir(), t.TempDir())
	c.App = AppPHPFPM
	c.Resolve = func(addr string) (Dest, bool) {
		if addr == "172.27.0.2:3306" {
			return Dest{Labels: []string{"dest_workload", "mysql"}}, true
		}
		return Dest{}, false
	}
	in := &instance{agg: NewAgg()}
	now := time.Now()
	_ = c.fpmExtra(in, ms[0], now)
	_ = os.RemoveAll(filepath.Join(proc, "102"))
	mk(104, 100, "php-fpm: pool www", "82", 10000)
	m := last(c.fpmExtra(in, ms[0], now.Add(15*time.Second)))
	if sum(m, "watchlog_phpfpm_workers_running", `pool="www"`) != 2 || sum(m, "watchlog_phpfpm_workers_running", `pool="api"`) != 1 {
		t.Errorf("workers: %v", m)
	}
	if sum(m, "watchlog_phpfpm_workers_memory_bytes", `pool="www"`) != 40000*1024 || sum(m, "watchlog_phpfpm_worker_memory_max_bytes", `pool="www"`) != 30000*1024 {
		t.Errorf("memory: %v", m)
	}
	if sum(m, "watchlog_phpfpm_workers_started_total", `pool="www"`) != 1 {
		t.Errorf("started: %v", m)
	}
	// www and api share uid 82: the connections can't be told apart by pool.
	if sum(m, "watchlog_phpfpm_worker_connections", `dest="172.27.0.2:3306"`, `dest_workload="mysql"`) != 5 ||
		sum(m, "watchlog_phpfpm_worker_connections", `pool=`) != 0 {
		t.Errorf("connections: %v", m)
	}
	if sum(m, "watchlog_phpfpm_config_read") != 0 {
		t.Error("config read without one")
	}
}

// The cost of one line (`make agent-bench`): a slow-log entry is four lines.
func BenchmarkFPMLog(b *testing.B) {
	ls := []string{
		`[02-Dec-2026 11:38:57] WARNING: [pool www] child 13, script '/var/www/html/index.php' (request: "GET /index.php?order=7") executing too slow (1.003966 sec), logging`,
		`[02-Dec-2026 11:38:57]  [pool www] pid 9`,
		`script_filename = /var/www/html/index.php`,
		`[0x0000ffffbaa150d0] query() /var/www/html/index.php:5`,
		`172.27.0.5 -  02/Dec/2026:11:38:58 +0000 "GET /index.php" 200`,
	}
	c := New("server", "/proc", "/", b.TempDir())
	c.App = AppPHPFPM
	in := &instance{agg: NewAgg()}
	in.agg.PHPFPM = true
	st := &stream{}
	now := time.Date(2026, 12, 2, 11, 50, 0, 0, time.UTC)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		c.fpmLine(in, st, Line{Text: ls[i%len(ls)]}, 1, now)
	}
}
