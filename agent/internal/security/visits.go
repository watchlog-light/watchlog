// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"io/fs"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/procs"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
)

// MaxVisited is how many ports of a machine have a counter of their own.
const MaxVisited = 20

// Target is what a visitor reached: a port of the machine (Host), a workload's port in a cluster,
// or both, for a pod on its node's network.
type Target struct {
	Port                      uint16
	Host                      bool
	Namespace, Kind, Workload string
}

// Visits counts the connections each port accepts and remembers when a public address last made
// one (ADR-350). It never knows which address.
type Visits struct {
	// Counts are the kernel's; nil without eBPF, and then Seen speaks.
	Counts func() (map[ebpf.Door]uint64, error)
	// Where names what a door belongs to; false for one that is nobody's here, or not yet. Next, when
	// set, is called before each round of questions.
	Where func(ebpf.Door) (Target, bool)
	Next  func()
	// Seen are the ports a public address had a connection open to just now, without eBPF.
	Seen func() []uint16
	Now  func() time.Time

	mu     sync.Mutex
	last   map[ebpf.Door]uint64
	tries  map[ebpf.Door]int      // how often a door with new connections had no name
	total  map[Target]*[2]float64 // from private and from public addresses
	public map[uint16]time.Time
}

// patience is how many rounds the connections of an unnamed door wait for its name: a container's
// first visitor comes before the agent's next look at the containers.
const patience = 8

// Collect reads the counters; it runs with every scrape.
func (v *Visits) Collect() ([]metrics.Sample, error) {
	now := time.Now()
	if v.Now != nil {
		now = v.Now()
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.public == nil {
		v.public, v.total = map[uint16]time.Time{}, map[Target]*[2]float64{}
	}
	if v.Counts == nil {
		if v.Seen != nil {
			for _, p := range v.Seen() {
				v.public[p] = now
			}
		}
		return nil, nil
	}
	counts, err := v.Counts()
	if v.Next != nil {
		v.Next()
	}
	last, tries := make(map[ebpf.Door]uint64, len(counts)), map[ebpf.Door]int{}
	for d, n := range counts {
		before := v.last[d]
		if n < before {
			before = 0 // the door left the kernel's map and came back
		}
		last[d] = n
		if n == before {
			continue
		}
		t, ok := v.Where(d)
		if !ok {
			if tries[d] = min(v.tries[d]+1, patience); tries[d] < patience {
				last[d] = before
			}
			continue
		}
		c := v.total[t]
		if c == nil {
			c = &[2]float64{}
			v.total[t] = c
		}
		from := 0
		if d.Public {
			from = 1
			if t.Host {
				v.public[t.Port] = now
			}
		}
		c[from] += float64(n - before)
	}
	v.last, v.tries = last, tries
	return v.samples(), err
}

// samples are the counters of the busiest ports of the machine, and of the workloads of a
// cluster that public addresses reach.
func (v *Visits) samples() []metrics.Sample {
	var ports []Target
	var out []metrics.Sample
	for t, c := range v.total {
		if t.Workload == "" {
			ports = append(ports, t)
		} else if c[1] > 0 {
			out = append(out, metrics.New("watchlog_port_connections_total", c[1], "namespace", t.Namespace,
				"workload_kind", t.Kind, "workload", t.Workload, "port", strconv.Itoa(int(t.Port)), "from", "public"))
		}
	}
	sort.Slice(ports, func(i, j int) bool {
		a, b := v.total[ports[i]], v.total[ports[j]]
		if (a[1] > 0) != (b[1] > 0) {
			return a[1] > 0
		}
		return ports[i].Port < ports[j].Port
	})
	for _, t := range ports[:min(len(ports), MaxVisited)] {
		for i, from := range []string{"private", "public"} {
			out = append(out, metrics.New("watchlog_port_connections_total", v.total[t][i], "port", strconv.Itoa(int(t.Port)), "from", from))
		}
	}
	return out
}

// Public is when a public address last connected to each port of the machine, since the agent
// started.
func (v *Visits) Public() map[uint16]time.Time {
	v.mu.Lock()
	defer v.mu.Unlock()
	out := make(map[uint16]time.Time, len(v.public))
	for p, t := range v.public {
		out[p] = t
	}
	return out
}

// Published is a server's container, for naming the ports it publishes.
type Published struct {
	ID          string
	PID         int
	HostNetwork bool
	// Ports are the machine's port by the container's own.
	Ports map[uint16]uint16
}

// PublishedBy are the running containers' published ports.
func PublishedBy(containers func() ([]runtime.Facts, bool)) []Published {
	list, _ := containers()
	out := make([]Published, 0, len(list))
	for _, c := range list {
		b := Published{ID: c.ID, PID: c.PID, HostNetwork: c.HostNetwork, Ports: map[uint16]uint16{}}
		for _, p := range c.Ports {
			if _, there := b.Ports[p.PrivatePort]; p.PublicPort != 0 && p.Type == "tcp" && !there {
				b.Ports[p.PrivatePort] = p.PublicPort
			}
		}
		out = append(out, b)
	}
	return out
}

// Places names what a door belongs to: a port of the machine's own network, the published port of
// a container, or a pod's workload. The kernel tells doors apart by network namespace and cgroup.
// Whose a namespace is can be read of every process by a package install; AppArmor's profile for
// containers and a pod's rights refuse it, and then the cgroup's path says whether it is a
// container's, and the first door outside any container tells which namespace the machine's is.
type Places struct {
	// HostNS is the machine's own network namespace; 0 while it isn't known.
	HostNS uint32
	// NetNS is that of a process, 0 when it can't be read.
	NetNS func(pid int) uint32
	// Cgroups are the paths of all cgroups by their id, read when an unknown one shows up.
	Cgroups func() map[uint64]string
	// Published are a server's containers, Pods a node's pods; nil without them.
	Published func() []Published
	Pods      func() *podmap.Map

	spaces map[string]uint32 // a container's network namespace, by "id pid"
	paths  map[uint64]string
	read   bool // the cgroups were read in this round
}

// Next begins a round of questions: the cgroups are read at most once in each.
func (s *Places) Next() { s.read = false }

// Where names a door.
func (s *Places) Where(d ebpf.Door) (Target, bool) {
	if s.HostNS != 0 && d.NetNS == s.HostNS && s.Pods == nil {
		return Target{Port: d.Port, Host: true}, true
	}
	path, known := s.path(d.Cgroup)
	id := ""
	if known {
		if id = procs.ContainerID(path); id == "" {
			if s.HostNS == 0 {
				s.HostNS = d.NetNS
			}
			return Target{Port: d.Port, Host: true}, d.NetNS == s.HostNS
		}
	}
	if s.Pods != nil {
		return s.pod(d, id)
	}
	if s.Published == nil {
		return Target{}, false
	}
	for _, c := range s.Published() {
		if c.ID != id && (c.PID == 0 || d.NetNS == 0 || s.space(c) != d.NetNS) {
			continue
		}
		if c.HostNetwork {
			return Target{Port: d.Port, Host: true}, true
		}
		p, ok := c.Ports[d.Port]
		return Target{Port: p, Host: true}, ok
	}
	return Target{}, false
}

// pod names a pod's port by its workload; one on the node's own network is the node's too.
func (s *Places) pod(d ebpf.Door, id string) (Target, bool) {
	m := s.Pods()
	if m == nil || id == "" {
		return Target{}, false
	}
	for i := range m.Pods {
		p := &m.Pods[i]
		if _, ok := p.Containers[id]; ok {
			return Target{Port: d.Port, Namespace: p.Namespace, Kind: p.WorkloadKind, Workload: p.Workload,
				Host: s.HostNS != 0 && d.NetNS == s.HostNS}, true
		}
	}
	return Target{}, false
}

func (s *Places) space(c Published) uint32 {
	key := c.ID + " " + strconv.Itoa(c.PID)
	ns, ok := s.spaces[key]
	if !ok {
		if len(s.spaces) > 2*MaxContainers || s.spaces == nil {
			s.spaces = map[string]uint32{}
		}
		if ns = s.NetNS(c.PID); ns != 0 {
			s.spaces[key] = ns
		}
	}
	return ns
}

func (s *Places) path(cgroup uint64) (string, bool) {
	p, ok := s.paths[cgroup]
	if !ok && cgroup != 0 && s.Cgroups != nil && !s.read {
		s.paths, s.read = s.Cgroups(), true
		p, ok = s.paths[cgroup]
	}
	return p, ok
}

// CgroupPaths reads every cgroup's path below dir (cgroup v2), by its id: the folder's inode.
func CgroupPaths(dir string, inode func(string) (uint64, bool)) map[uint64]string {
	out := map[uint64]string{}
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil //nolint:nilerr // a cgroup that ended meanwhile
		}
		if id, ok := inode(p); ok {
			out[id] = p[len(dir):]
		}
		return nil
	})
	return out
}
