// SPDX-License-Identifier: AGPL-3.0-only

package host

import (
	"bufio"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/containers"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// limits reads what a kernel runs out of or waits for (ADR-339): the connection table, the
// queues of listening sockets, and the time spent waiting for the disk and for memory. Each
// source is optional: a kernel without it (no PSI, no conntrack) sends no series, not an error.
func (c *Collector) limits() ([]metrics.Sample, error) {
	var out []metrics.Sample
	out = append(out, c.pressure()...)
	if v, ok := c.netstat("1", "ListenOverflows"); ok {
		out = append(out, metrics.New("watchlog_node_listen_overflows_total", v))
	}
	if c.cfg.Scope == ScopeCgroup {
		return out, nil // swap and the connection table are the host's
	}
	out = append(out, c.swap()...)
	// /proc/sys/net shows the namespace of whoever reads it: from a pod or a container on its
	// own network the count would be the agent's own, near 0.
	if c.ownNet() {
		used, ok1 := c.number(c.proc("sys/net/netfilter/nf_conntrack_count"))
		most, ok2 := c.number(c.proc("sys/net/netfilter/nf_conntrack_max"))
		if ok1 && ok2 && most > 0 {
			out = append(out, metrics.New("watchlog_node_conntrack_used_ratio", used/most))
		}
	}
	return out, nil
}

// sameNetNS says whether the agent shares its network namespace with the host's PID 1.
func sameNetNS(procRoot string) bool {
	own, err1 := os.Readlink("/proc/self/ns/net")
	host, err2 := os.Readlink(filepath.Join(procRoot, "1", "ns", "net"))
	return err1 == nil && err2 == nil && own == host
}

// pressure is the kernel's stall information (PSI): how long something waited for the disk or
// for memory (some), and how long everything did (full). In cgroup scope the node's own.
func (c *Collector) pressure() []metrics.Sample {
	var out []metrics.Sample
	for _, resource := range []string{"io", "memory"} {
		file := c.proc("pressure/" + resource)
		if c.cfg.Scope == ScopeCgroup {
			file = filepath.Join(c.cgroupDir(), resource+".pressure")
		}
		f, err := c.open(file)
		if err != nil {
			continue
		}
		for kind, us := range parsePressure(f) {
			out = append(out, metrics.New("watchlog_node_pressure_seconds_total", us/1e6, "resource", resource, "kind", kind))
		}
		_ = f.Close()
	}
	return out
}

// parsePressure reads "some avg10=0.00 avg60=0.00 avg300=0.00 total=1234" lines: µs by kind.
func parsePressure(r io.Reader) map[string]float64 {
	out := map[string]float64{}
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 2 || (f[0] != "some" && f[0] != "full") {
			continue
		}
		if t, ok := strings.CutPrefix(f[len(f)-1], "total="); ok {
			if v, err := strconv.ParseFloat(t, 64); err == nil {
				out[f[0]] = v
			}
		}
	}
	return out
}

// swap is what moves between memory and swap. A machine without swap sends nothing.
func (c *Collector) swap() []metrics.Sample {
	f, err := c.open(c.proc("vmstat"))
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	page := float64(os.Getpagesize())
	var out []metrics.Sample
	sc := bufio.NewScanner(f)
	for sc.Scan() && len(out) < 2 {
		name, value, _ := strings.Cut(sc.Text(), " ")
		dir := map[string]string{"pswpin": "in", "pswpout": "out"}[name]
		if dir == "" {
			continue
		}
		if v, err := strconv.ParseFloat(value, 64); err == nil && v > 0 {
			out = append(out, metrics.New("watchlog_node_swap_io_bytes_total", v*page, "dir", dir))
		}
	}
	return out
}

func (c *Collector) netstat(pid, field string) (float64, bool) {
	f, err := c.open(c.proc(pid + "/net/netstat"))
	if err != nil {
		return 0, false
	}
	defer func() { _ = f.Close() }()
	return containers.TCPExt(f, field)
}

func (c *Collector) number(path string) (float64, bool) {
	f, err := c.open(path)
	if err != nil {
		return 0, false
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, 64))
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseFloat(strings.TrimSpace(string(b)), 64)
	return v, err == nil
}

func flag(on bool) float64 {
	if on {
		return 1
	}
	return 0
}

// stopped says whether ext4 stopped writing to a mount after an error. Kernels since 6.11, and
// older ones with the same fix (measured on Ubuntu's 6.8), refuse every write from then on and
// still show the mount as "rw". An error of an earlier mount doesn't count: on "/" one before
// the boot, elsewhere one that was there when this mount was first seen.
func (c *Collector) stopped(m mount) bool {
	if m.fsType != "ext4" || !m.stopsOnError {
		return false
	}
	uevent, err := c.readFile(filepath.Join(c.cfg.SysRoot, "dev", "block", m.device, "uevent"))
	if err != nil {
		return false
	}
	name := ""
	for _, line := range strings.Split(uevent, "\n") {
		if v, ok := strings.CutPrefix(line, "DEVNAME="); ok {
			name = v
		}
	}
	dir := filepath.Join(c.cfg.SysRoot, "fs", "ext4", name)
	n, ok := c.number(filepath.Join(dir, "errors_count"))
	if name == "" || !ok {
		return false
	}
	c.mu.Lock()
	first, seen := c.errorsAt[m.id]
	if !seen {
		if c.errorsAt == nil {
			c.errorsAt = map[string]float64{}
		}
		c.errorsAt[m.id], first = n, n
	}
	c.mu.Unlock()
	if n > first {
		return true
	}
	if n == 0 || m.mountPoint != "/" {
		return false
	}
	last, ok := c.number(filepath.Join(dir, "last_error_time"))
	boot, err := c.bootTime()
	return ok && err == nil && last > boot
}

func (c *Collector) bootTime() (float64, error) {
	f, err := c.open(c.proc("stat"))
	if err != nil {
		return 0, err
	}
	defer func() { _ = f.Close() }()
	st, err := parseStat(f)
	return st.bootTime, err
}
