// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// Master is an Nginx master process found in /proc. Its command line is read here only
// to find the configuration file; it is never sent.
type Master struct {
	Pid     int
	Cmdline string
	Cgroup  string
	// Start is the process's start, from /proc/<pid>/stat and the boot time.
	Start time.Time
}

// FindMasters lists the Nginx (and OpenResty, Angie) masters under proc.
func FindMasters(proc string) []Master {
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
		if !strings.HasPrefix(cmd, "nginx: master process") && !strings.HasPrefix(cmd, "angie: master process") {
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

// clkTck is USER_HZ, 100 on every Linux the agent supports.
const clkTck = 100

type procStat struct {
	ppid        int
	utime, stim float64 // ticks
	start       float64 // ticks since boot
}

func readStat(proc string, pid int) (procStat, bool) {
	b, err := readFile(filepath.Join(proc, strconv.Itoa(pid), "stat"))
	if err != nil {
		return procStat{}, false
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return procStat{}, false
	}
	f := strings.Fields(s[i+1:])
	if len(f) < 20 {
		return procStat{}, false
	}
	var st procStat
	st.ppid, _ = strconv.Atoi(f[1])
	st.utime, _ = strconv.ParseFloat(f[11], 64)
	st.stim, _ = strconv.ParseFloat(f[12], 64)
	st.start, _ = strconv.ParseFloat(f[19], 64)
	return st, true
}

func bootTime(proc string) time.Time {
	b, err := readFile(filepath.Join(proc, "stat"))
	if err != nil {
		return time.Time{}
	}
	for _, l := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(l, "btime "); ok {
			n, _ := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
			return time.Unix(n, 0)
		}
	}
	return time.Time{}
}

var (
	hexID  = regexp.MustCompile(`[0-9a-f]{64}`)
	podUID = regexp.MustCompile(`pod([0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12})`)
)

// ContainerOf returns the container ID and pod UID a process's cgroup names ("" when it
// runs on the host).
func ContainerOf(cgroup string) (id, pod string) {
	id = hexID.FindString(cgroup)
	if m := podUID.FindStringSubmatch(cgroup); m != nil {
		pod = strings.ReplaceAll(m[1], "_", "-")
	}
	return id, pod
}

// workers tracks a master's children between scans: CPU as a counter that survives
// workers ending, reloads, and how long old workers have been shutting down.
type workers struct {
	master    int
	cpu       float64
	lastCPU   map[int]float64
	gen       map[int]bool // the running workers of the last scan
	reloads   float64
	shutSince map[int]time.Time
}

// scan reads the master's children once and returns the process series.
func (w *workers) scan(proc string, m Master, now time.Time, openFiles bool) []metrics.Sample {
	if w.lastCPU == nil || w.master != m.Pid {
		*w = workers{master: m.Pid, lastCPU: map[int]float64{}, gen: map[int]bool{}, shutSince: map[int]time.Time{}, cpu: w.cpu, reloads: w.reloads}
	}
	ents, _ := os.ReadDir(proc)
	running, shutting := 0, 0
	var rss float64
	cur := map[int]bool{}
	maxFiles, limit := -1.0, 0.0
	oldest := 0.0
	seen := map[int]bool{}
	pids := []int{m.Pid}
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid == m.Pid {
			continue
		}
		st, ok := readStat(proc, pid)
		if !ok || st.ppid != m.Pid {
			continue
		}
		pids = append(pids, pid)
		b, _ := readFile(filepath.Join(proc, e.Name(), "cmdline"))
		title := strings.TrimRight(strings.ReplaceAll(string(b), "\x00", " "), " ")
		switch {
		case strings.Contains(title, "is shutting down"):
			shutting++
			if _, ok := w.shutSince[pid]; !ok {
				w.shutSince[pid] = now
			}
			if s := now.Sub(w.shutSince[pid]).Seconds(); s > oldest {
				oldest = s
			}
		case strings.Contains(title, "worker process"):
			running++
			cur[pid] = true
			if openFiles {
				if n, err := os.ReadDir(filepath.Join(proc, e.Name(), "fd")); err == nil && float64(len(n)) > maxFiles {
					maxFiles = float64(len(n))
				}
				if limit == 0 {
					limit = maxOpenFiles(filepath.Join(proc, e.Name(), "limits"))
				}
			}
		}
	}
	for _, pid := range pids {
		seen[pid] = true
		st, ok := readStat(proc, pid)
		if !ok {
			continue
		}
		t := (st.utime + st.stim) / clkTck
		if prev, ok := w.lastCPU[pid]; ok && t >= prev {
			w.cpu += t - prev
		} else if !ok && pid != m.Pid && len(w.lastCPU) > 0 {
			// A new worker: all of its time is new.
			w.cpu += t
		}
		w.lastCPU[pid] = t
		rss += statmRSS(proc, pid)
	}
	for pid := range w.lastCPU {
		if !seen[pid] {
			delete(w.lastCPU, pid)
		}
	}
	for pid := range w.shutSince {
		if !seen[pid] {
			delete(w.shutSince, pid)
		}
	}
	// A reload: none of the last scan's running workers is still running.
	if len(w.gen) > 0 && len(cur) > 0 {
		same := false
		for pid := range cur {
			if w.gen[pid] {
				same = true
			}
		}
		if !same {
			w.reloads++
		}
	}
	w.gen = cur
	ts := now.UnixMilli()
	out := []metrics.Sample{
		stamp(metrics.New("watchlog_nginx_workers", float64(running), "state", "running"), ts),
		stamp(metrics.New("watchlog_nginx_workers", float64(shutting), "state", "shutting_down"), ts),
		stamp(metrics.New("watchlog_nginx_cpu_seconds_total", w.cpu), ts),
		stamp(metrics.New("watchlog_nginx_memory_bytes", rss), ts),
		stamp(metrics.New("watchlog_nginx_reloads_total", w.reloads), ts),
		stamp(metrics.New("watchlog_nginx_old_workers_seconds", oldest), ts),
	}
	if !m.Start.IsZero() {
		out = append(out, stamp(metrics.New("watchlog_nginx_master_start_time_seconds", float64(m.Start.Unix())), ts))
	}
	if maxFiles >= 0 && limit > 0 {
		out = append(out, stamp(metrics.New("watchlog_nginx_open_files", maxFiles), ts),
			stamp(metrics.New("watchlog_nginx_open_files_limit", limit), ts))
	}
	return out
}

func stamp(s metrics.Sample, ts int64) metrics.Sample { s.TimestampMs = ts; return s }

func statmRSS(proc string, pid int) float64 {
	b, err := readFile(filepath.Join(proc, strconv.Itoa(pid), "statm"))
	if err != nil {
		return 0
	}
	f := strings.Fields(string(b))
	if len(f) < 2 {
		return 0
	}
	n, _ := strconv.ParseFloat(f[1], 64)
	return n * float64(os.Getpagesize())
}

func maxOpenFiles(path string) float64 {
	b, err := readFile(path)
	if err != nil {
		return 0
	}
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, "Max open files") {
			f := strings.Fields(l[len("Max open files"):])
			if len(f) > 0 {
				n, _ := strconv.ParseFloat(f[0], 64)
				return n
			}
		}
	}
	return 0
}

// readFile reads a file under the host's /proc or log directories, read-only.
func readFile(p string) ([]byte, error) {
	return os.ReadFile(p) //nolint:gosec // paths the agent builds from /proc and the configuration
}
