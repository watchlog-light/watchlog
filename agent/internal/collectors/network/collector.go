// SPDX-License-Identifier: AGPL-3.0-only

package network

import (
	"log/slog"
	"net/netip"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// Drainer is the loaded flow programs (*ebpf.Flows).
type Drainer interface {
	Drain() ([]ebpf.Flow, error)
}

// DNSDrainer also gives DNS outcomes; read right after Drain (same map flip).
type DNSDrainer interface {
	DrainDNS() ([]ebpf.DNSStat, error)
}

// Attributed is a drained flow with the container that opened it.
type Attributed struct {
	Owner Owner
	ebpf.Flow
}

// minRebuild limits cgroup index rebuilds triggered by unknown cgroup ids.
const minRebuild = 10 * time.Second

// Collector drains the kernel counters every interval and attributes them to
// containers by cgroup id. Connections from processes outside containers (the
// kubelet's probes, host daemons) are counted, not drawn as edges.
type Collector struct {
	flows  Drainer
	owners func() (map[uint64]Owner, error)
	log    *slog.Logger
	now    func() time.Time

	// Names turns an owner into a source; Resolve gives the current resolver. Both
	// are set by the agent for its mode (Kubernetes or Docker).
	Names    func(Owner) (Source, bool)
	Resolver func() *Resolver
	// Bytes is whether the byte counters are attached (ebpf.Flows.Bytes).
	Bytes bool
	// ByProcess names a flow's connecting process's workload when flows carry it (server
	// mode, ADR-210): a process group in a cgroup it shares with others (pm2's apps).
	ByProcess func(tgid uint32) (Owner, bool)
	// DNSNames names external destinations by what the container looked up (ADR-104);
	// nil without the DNS hooks, and externals are /24 or /48 networks.
	DNSNames *Names
	// SearchMisses takes NXDOMAIN responses under the search domains out of the
	// errors (ADR-113); nil without the DNS hooks or a search list.
	SearchMisses *SearchMisses
	// ClusterDomain: a destination whose DNS name is under svc.<ClusterDomain> is a
	// Service, never external (ADR-116). Empty means cluster.local.
	ClusterDomain string
	// PodFilter, in Kubernetes mode, keeps the kernel recording only this node's pods
	// (ADR-121); nil in Docker mode or when turned off.
	PodFilter *PodFilter
	// insideUnnamed counts flows to names under svc.<domain> that name no Service, and
	// to private addresses before the first IP map; they are dropped rather than drawn
	// as externals.
	insideUnnamed float64
	insideName    bool

	mu           sync.Mutex
	idx          map[uint64]Owner
	built        time.Time
	unattributed float64
	// unattributedDNS counts DNS queries of cgroups that are no known container.
	unattributedDNS float64
	unnamed         float64
	keys            int
	edges           map[edgeKey]*edge
	httpEdges       map[edgeKey]*httpCounters
	httpServers     map[serverKey]*httpCounters
	pendingHTTP     []ebpf.HTTPStat
	ext             externals
	dns             map[Source]*dnsCounters
	pendingDNS      []ebpf.DNSStat
}

// New returns a collector over loaded flow programs; owners rebuilds the cgroup index.
func New(flows Drainer, owners func() (map[uint64]Owner, error), log *slog.Logger) *Collector {
	return &Collector{flows: flows, owners: owners, log: log, now: time.Now}
}

// Drain returns this interval's flows attributed to containers.
func (c *Collector) Drain() ([]Attributed, error) {
	flows, err := c.flows.Drain()
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.keys = len(flows)
	out := make([]Attributed, 0, len(flows))
	rebuilt := false
	for _, f := range flows {
		o, ok := c.idx[f.Cgroup]
		if !ok && !rebuilt && c.now().Sub(c.built) >= minRebuild {
			rebuilt = true
			c.rebuild()
			o, ok = c.idx[f.Cgroup]
		}
		if f.Tgid != 0 && c.ByProcess != nil {
			if po, found := c.ByProcess(f.Tgid); found {
				o, ok = po, true
			}
		}
		if !ok {
			c.unattributed += float64(f.Connects)
			continue
		}
		out = append(out, Attributed{Owner: o, Flow: f})
	}
	return out, nil
}

func (c *Collector) rebuild() {
	c.built = c.now()
	idx, err := c.owners()
	if err != nil {
		c.log.Warn("cgroup index for network flows", "err", err)
		return
	}
	c.idx = idx
}

// Collect drains this interval's flows, adds them to their edges and returns every
// edge's series. Flows of containers not yet named (pod map not refreshed) are counted.
func (c *Collector) Collect() ([]metrics.Sample, error) {
	if c.PodFilter != nil {
		c.PodFilter.Refresh()
	}
	flows, err := c.Drain()
	if err != nil {
		return nil, err
	}
	if d, ok := c.flows.(DNSDrainer); ok {
		stats, err := d.DrainDNS()
		if err != nil {
			c.log.Warn("dns counters", "err", err)
		}
		c.mu.Lock()
		c.pendingDNS = stats
		c.mu.Unlock()
	}
	if d, ok := c.flows.(HTTPDrainer); ok {
		stats, err := d.DrainHTTP()
		if err != nil {
			c.log.Warn("http counters", "err", err)
		}
		c.mu.Lock()
		c.pendingHTTP = stats
		c.mu.Unlock()
	}
	var res *Resolver
	if c.Resolver != nil {
		res = c.Resolver()
	}
	if res == nil {
		res = NewResolver(nil, nil)
	}
	now := c.now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.edges == nil {
		c.edges = map[edgeKey]*edge{}
	}
	for _, f := range flows {
		src, ok := Source{}, false
		if c.Names != nil {
			src, ok = c.Names(f.Owner)
		}
		if !ok {
			c.unnamed += float64(f.Connects)
			continue
		}
		dst, ok := c.destination(f.Cgroup, src, f.Addr, f.Port, res, now)
		if !ok {
			if c.insideName {
				c.insideUnnamed += float64(f.Connects)
			}
			continue
		}
		k := edgeKey{src: src, dst: dst}
		e := c.edges[k]
		if e == nil {
			e = &edge{}
			c.edges[k] = e
		}
		e.add(f.Flow, now)
	}
	c.addHTTP(c.pendingHTTP, res, now)
	c.pendingHTTP = nil
	c.addDNS(now)
	var out []metrics.Sample
	for src, d := range c.dns {
		if now.Sub(d.seen) > edgeTTL {
			delete(c.dns, src)
			continue
		}
		out = append(out, d.samples(src)...)
	}
	for k, e := range c.edges {
		if now.Sub(e.seen) > edgeTTL {
			delete(c.edges, k)
			continue
		}
		out = append(out, e.samples(k, c.Bytes)...)
	}
	out = append(out, c.httpSamples(now)...)
	for _, n := range res.publicNetworks() {
		out = append(out, metrics.New("watchlog_host_public_network", 1, "network", n))
	}
	out = append(out, c.selfMetrics()...)
	return out, nil
}

// destination is where a container's connection to addr:port goes: a workload, a
// Service, a container or an external, named by what the container looked up when the
// IP map doesn't know it (ADR-104, ADR-116). false drops it; insideName says it was
// inside the cluster but nothing names it: a cluster name that names no Service, or a
// private address before the first IP map.
func (c *Collector) destination(cgroup uint64, src Source, addr netip.Addr, port uint16, res *Resolver, now time.Time) (Dest, bool) {
	c.insideName = false
	dst, ok := res.Resolve(addr, port)
	if !ok {
		return Dest{}, false
	}
	if (dst.Kind == DstExternal || dst.Kind == dstUnresolved) && c.DNSNames != nil {
		if name, ok := c.DNSNames.Lookup(cgroup, addr); ok {
			// A cluster Service's name: the IP map does not know this address yet (a
			// Service created moments ago). Attribute it to the Service by name; never
			// an external (ADR-116).
			if svc, ns, under := ClusterService(name, c.ClusterDomain); under {
				if svc == "" {
					c.insideName = true
					return Dest{}, false
				}
				dst = Dest{Kind: DstService, Namespace: ns, Service: svc, Port: dst.Port}
			} else if dst.Kind == DstExternal {
				// The name says where it goes, also when it leads back to this server.
				dst.Name, dst.Own = name, false
			}
		}
	}
	if dst.Kind == dstUnresolved {
		// Inside the cluster before the first IP map: counted, never an external.
		c.insideName = true
		return Dest{}, false
	}
	return c.ext.admit(src.key(), dst, now), true
}

// SelfMetrics describe the collector itself.
func (c *Collector) SelfMetrics() []metrics.Sample {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.selfMetrics()
}

func (c *Collector) selfMetrics() []metrics.Sample {
	out := []metrics.Sample{
		metrics.New("watchlog_agent_flow_keys", float64(c.keys)),
		metrics.New("watchlog_agent_flow_edges", float64(len(c.edges))),
		metrics.New("watchlog_agent_flow_unattributed_connections_total", c.unattributed),
		metrics.New("watchlog_agent_flow_unnamed_connections_total", c.unnamed),
		metrics.New("watchlog_agent_flow_cluster_unresolved_connections_total", c.insideUnnamed),
	}
	if c.DNSNames != nil {
		out = append(out, metrics.New("watchlog_agent_dns_names", float64(c.DNSNames.Len())))
	}
	if _, ok := c.flows.(DNSDrainer); ok {
		out = append(out, metrics.New("watchlog_agent_dns_unattributed_queries_total", c.unattributedDNS))
	}
	if c.PodFilter != nil {
		out = append(out, c.PodFilter.samples()...)
	}
	return out
}

// dnsCounters are one source's cumulative DNS outcomes.
type dnsCounters struct {
	noerror, servfail, nxdomain, other, timeouts float64
	// searchMiss: NXDOMAIN for names under the search domains, not in nxdomain.
	searchMiss float64
	seen       time.Time
}

// addDNS attributes this interval's DNS counters to sources (lock held).
func (c *Collector) addDNS(now time.Time) {
	if c.dns == nil {
		c.dns = map[Source]*dnsCounters{}
	}
	if c.SearchMisses != nil {
		defer c.SearchMisses.rotate()
	}
	for _, d := range c.pendingDNS {
		var miss uint64
		if c.SearchMisses != nil {
			miss = c.SearchMisses.take(d.Cgroup, d.NXDomain)
		}
		o, ok := c.idx[d.Cgroup]
		if !ok && now.Sub(c.built) >= minRebuild {
			c.rebuild()
			o, ok = c.idx[d.Cgroup]
		}
		if !ok {
			// Not a container (a host process): counted, never a series (ADR-121).
			c.unattributedDNS += float64(d.Queries)
			continue
		}
		if c.Names == nil {
			continue
		}
		src, ok := c.Names(o)
		if !ok {
			continue
		}
		x := c.dns[src]
		if x == nil {
			x = &dnsCounters{}
			c.dns[src] = x
		}
		x.noerror += float64(d.NoError)
		x.servfail += float64(d.ServFail)
		x.nxdomain += float64(d.NXDomain - miss)
		x.searchMiss += float64(miss)
		x.other += float64(d.Other)
		x.timeouts += float64(d.Timeouts)
		x.seen = now
	}
	c.pendingDNS = nil
}

// samples: watchlog_dns_requests_total{rcode} per source (SPEC §6.3); rcode
// search_miss is NXDOMAIN under a search domain (ADR-113).
func (d *dnsCounters) samples(src Source) []metrics.Sample {
	l := src.labels()
	with := func(rcode string) []string { return append(append([]string{}, l...), "rcode", rcode) }
	return []metrics.Sample{
		metrics.New("watchlog_dns_requests_total", d.noerror, with("NOERROR")...),
		metrics.New("watchlog_dns_requests_total", d.nxdomain, with("NXDOMAIN")...),
		metrics.New("watchlog_dns_requests_total", d.servfail, with("SERVFAIL")...),
		metrics.New("watchlog_dns_requests_total", d.other, with("other")...),
		metrics.New("watchlog_dns_requests_total", d.timeouts, with("timeout")...),
		metrics.New("watchlog_dns_requests_total", d.searchMiss, with("search_miss")...),
	}
}
