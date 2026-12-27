// SPDX-License-Identifier: AGPL-3.0-only

package containers

import (
	"bufio"
	"io"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

const (
	// ManyFiles is how many files a process has open before its limit is read: below it even
	// systemd's and Docker's lowest usual limit (1,024) is far away.
	ManyFiles = 64
	// FilesRatioSent is the share of the limit from which it is sent: a process far from its
	// limit costs no series.
	FilesRatioSent = 0.5
	// limitsEvery is how often the processes of containers are looked at.
	limitsEvery = time.Minute
)

// Limits is what a container runs into (ADR-339): the share of its open files limit its
// fullest process uses, and how many connections the kernel dropped because its programs
// didn't accept them. Zero when unknown.
type Limits struct {
	FilesRatio      float64
	ListenOverflows float64
}

// Samples are its series: none while it is far from its limits.
func (l Limits) Samples(labels ...string) []metrics.Sample {
	var out []metrics.Sample
	if l.FilesRatio >= FilesRatioSent {
		out = append(out, metrics.New("watchlog_container_open_files_ratio", l.FilesRatio, labels...))
	}
	if l.ListenOverflows > 0 {
		out = append(out, metrics.New("watchlog_container_listen_overflows_total", l.ListenOverflows, labels...))
	}
	return out
}

// Limits are the containers' limits by container ID, read once a minute. A container's
// processes are found by /proc/<pid>/cgroup, which names its ID: from a pod, cgroup.procs
// shows no pid of another pod (measured on kind). It needs no capability: what is read is
// open to everyone, and the open files are counted by the directory's size, which Linux
// tells since 6.2; before that there is no share.
func (r *Reader) Limits() map[string]Limits {
	r.limitsMu.Lock()
	defer r.limitsMu.Unlock()
	if now := time.Now(); r.limits == nil || now.Sub(r.limitsAt) >= limitsEvery {
		r.limits, r.limitsAt = r.readLimits(), now
	}
	return r.limits
}

func (r *Reader) readLimits() map[string]Limits {
	out := map[string]Limits{}
	entries, err := fs.ReadDir(r.fsys, r.rel(r.procRoot))
	if err != nil {
		return out
	}
	host := r.overflows("1")
	for _, e := range entries {
		pid := e.Name()
		if pid[0] < '0' || pid[0] > '9' {
			continue
		}
		cg, err := r.read(filepath.Join(r.procRoot, pid, "cgroup"))
		if err != nil {
			continue
		}
		ids := anyContainerID.FindAllString(cg, -1)
		if len(ids) == 0 {
			continue
		}
		id := ids[len(ids)-1]
		l, known := out[id]
		if !known {
			// One network namespace for all of its processes. The host's own number is a
			// container on the host's network: that is counted for the host.
			if n := r.overflows(pid); n != host {
				l.ListenOverflows = n
			}
		}
		l.FilesRatio = max(l.FilesRatio, r.filesRatio(pid))
		out[id] = l
	}
	return out
}

func (r *Reader) filesRatio(pid string) float64 {
	st, err := fs.Stat(r.fsys, r.rel(filepath.Join(r.procRoot, pid, "fd")))
	if err != nil || st.Size() < ManyFiles {
		return 0
	}
	s, err := r.read(filepath.Join(r.procRoot, pid, "limits"))
	if err != nil {
		return 0
	}
	if most := OpenFilesLimit(s); most > 0 {
		return float64(st.Size()) / float64(most)
	}
	return 0
}

// OpenFilesLimit is the soft limit in /proc/<pid>/limits; 0 when unlimited or not there.
func OpenFilesLimit(limits string) int {
	for _, line := range strings.Split(limits, "\n") {
		if rest, ok := strings.CutPrefix(line, "Max open files"); ok {
			if f := strings.Fields(rest); len(f) > 0 {
				n, _ := strconv.Atoi(f[0])
				return n
			}
		}
	}
	return 0
}

func (r *Reader) overflows(pid string) float64 {
	f, err := r.fsys.Open(r.rel(filepath.Join(r.procRoot, pid, "net", "netstat")))
	if err != nil {
		return 0
	}
	defer func() { _ = f.Close() }()
	v, _ := TCPExt(bufio.NewReader(f), "ListenOverflows")
	return v
}

// TCPExt finds a TcpExt counter of /proc/<pid>/net/netstat: a line of names, then one of
// values.
func TCPExt(r io.Reader, field string) (float64, bool) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 8*1024), 64*1024)
	at := -1
	for sc.Scan() {
		line, ok := strings.CutPrefix(sc.Text(), "TcpExt: ")
		if !ok {
			continue
		}
		f := strings.Fields(line)
		if at < 0 {
			for i, name := range f {
				if name == field {
					at = i
				}
			}
			if at < 0 {
				return 0, false
			}
			continue
		}
		if at < len(f) {
			v, err := strconv.ParseFloat(f[at], 64)
			return v, err == nil
		}
	}
	return 0, false
}
