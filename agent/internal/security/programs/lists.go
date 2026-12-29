// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// The kernel's lists of addresses, by number.
const (
	listPool uint8 = iota + 1
	listTor
	listCloud
)

// cloudKeys are where a cloud gives its machines their keys: AWS, Google, Azure and others, AWS
// over IPv6, ECS, EKS, Alibaba.
var cloudKeys = []netip.AddrPort{
	netip.MustParseAddrPort("169.254.169.254:80"), netip.MustParseAddrPort("[fd00:ec2::254]:80"), netip.MustParseAddrPort("169.254.170.2:80"),
	netip.MustParseAddrPort("169.254.170.23:80"), netip.MustParseAddrPort("[fd00:ec2::23]:80"), netip.MustParseAddrPort("100.100.100.200:80"),
}

const (
	// maxPoolAddrs bounds the addresses pools' names led to, and maxRelays Tor's.
	maxPoolAddrs = 1000
	maxRelays    = 20000
	// spoken is how long an answer about a pool's name counts: its address can be another's later.
	spoken = 7 * 24 * time.Hour
	// tooOld is from when on Tor's list says nothing: relays come and go.
	tooOld = 30 * 24 * time.Hour
)

// Known is the list of what programs shouldn't talk to, from the backend. What is compared with
// it stays on the machine.
type Known struct {
	// Date is when Tor's part was made (2026-12-29).
	Date string `json:"date"`
	// Pools are mining pools' names: a whole one, or with a leading dot everything below it.
	Pools []string `json:"pools"`
	// Relays are Tor's, as address and port.
	Relays []string `json:"relays"`
}

type lists struct {
	pools  []string
	names  map[netip.Addr]map[uint64]answered // pools' addresses, by the cgroup that asked for one
	relays map[netip.AddrPort]bool
	made   time.Time
	have   bool
	etag   string
}

// answered is what a DNS answer said about an address: the pool on the list, and when.
type answered struct {
	pool string
	at   time.Time
}

// anybody stands for the cgroup of whoever asked a service of the machine that looks names up for
// all: it doesn't say who that was.
const anybody uint64 = 0

// resolvers look names up for the others on a machine.
var resolvers = map[string]bool{"systemd-resolved": true, "nscd": true, "dnsmasq": true, "unbound": true, "named": true, "bind9": true,
	"pdns-recursor": true, "kresd": true, "dnscrypt-proxy": true, "stubby": true, "NetworkManager": true, "cloudflared": true, "AdGuardHome": true,
	"pihole-FTL": true, "coredns": true, "dnsdist": true, "smartdns": true, "connman": true}

// what says on which list an address is, and under which name, for a program of a cgroup. That an
// address is a pool's is known from the answer that cgroup got: the same one can be somebody
// else's too, and what one program looks up says nothing about the others.
func (l *lists) what(cgroup uint64, a netip.Addr, port uint16) (what, name string) {
	a = a.Unmap()
	asked := l.names[a]
	if n, ok := asked[cgroup]; ok {
		return ToPool, n.pool
	}
	if n, ok := asked[anybody]; ok && len(asked) == 1 { // nobody is known to have asked
		return ToPool, n.pool
	}
	at := netip.AddrPortFrom(a, port)
	if l.relays[at] {
		return ToTor, ""
	}
	if slices.Contains(cloudKeys, at) {
		return ToCloud, ""
	}
	return "", ""
}

func (l *lists) states(now time.Time, looked map[string]string) {
	if !l.have || len(l.pools) == 0 {
		looked[PartPools] = whyList
	}
	if len(l.relays) == 0 || now.Sub(l.made) > tooOld {
		looked[PartTor] = whyList
	}
}

// website are names of a pool's web pages, not of where its miners connect.
var website = map[string]bool{"www": true, "api": true, "blog": true, "docs": true, "help": true, "status": true, "support": true, "cdn": true, "static": true, "forum": true, "mail": true, "app": true, "web": true}

// pool is the pool a name belongs to when it is one a miner connects to: the list's own word for
// it, so that what somebody looked up stays on the machine.
func (l *lists) pool(name string) string {
	for _, p := range l.pools {
		if below, ok := strings.CutSuffix(name, p); ok && (below == "" || p[0] == '.') {
			if first, _, _ := strings.Cut(below, "."); below != "" && website[first] {
				return ""
			}
			return strings.TrimPrefix(p, ".")
		}
	}
	return ""
}

// Take sets the lists.
func (w *Watch) Take(k Known) error {
	made, err := time.Parse("2006-01-02", k.Date)
	if err != nil {
		return err
	}
	relays := map[netip.AddrPort]bool{}
	var marks []netip.AddrPort
	for _, r := range k.Relays[:min(len(k.Relays), maxRelays)] {
		if a, err := netip.ParseAddrPort(r); err == nil {
			a = netip.AddrPortFrom(a.Addr().Unmap(), a.Port())
			relays[a] = true
			marks = append(marks, a)
		}
	}
	var pools []string
	for _, p := range k.Pools {
		if p = strings.ToLower(strings.TrimSpace(p)); len(p) > 3 {
			pools = append(pools, p)
		}
	}
	w.mu.Lock()
	w.begin()
	w.lists.pools, w.lists.relays, w.lists.made, w.lists.have = pools, relays, made, true
	w.lists.drop(func(n answered) bool { return w.lists.pool(n.pool) == "" }) // not on the list any more
	w.mu.Unlock()
	if w.Kernel == nil {
		return nil
	}
	if err := w.Kernel.SetMarks(listTor, marks); err != nil {
		return err
	}
	return w.Kernel.SetMarks(listCloud, cloudKeys)
}

// drop forgets some of the answers and says whether an address went with them.
func (l *lists) drop(which func(answered) bool) (gone bool) {
	for a, asked := range l.names {
		for cgroup, n := range asked {
			if which(n) {
				delete(asked, cgroup)
			}
		}
		if len(asked) == 0 {
			delete(l.names, a)
			gone = true
		}
	}
	return gone
}

// heard keeps an answer, and gives up the oldest when there are too many.
func (l *lists) heard(cgroup uint64, a netip.Addr, n answered) (news bool) {
	asked := l.names[a]
	if asked == nil {
		asked, news = map[uint64]answered{}, true
		l.names[a] = asked
	}
	asked[cgroup] = n
	all := 0
	var times []time.Time
	for _, its := range l.names {
		all += len(its)
	}
	if all <= maxPoolAddrs {
		return news
	}
	for _, its := range l.names {
		for _, n := range its {
			times = append(times, n.at)
		}
	}
	slices.SortFunc(times, time.Time.Compare)
	limit := times[len(times)/10]
	return l.drop(func(o answered) bool { return !o.at.After(limit) && o != n }) || news
}

// Answer takes a DNS answer that a program of a cgroup got: when it is about a mining pool, a
// connection from there to one of its addresses is one to the pool.
func (w *Watch) Answer(cgroup uint64, name string, addrs []netip.Addr) {
	w.mu.Lock()
	w.begin()
	pool := w.lists.pool(strings.ToLower(strings.TrimSuffix(name, ".")))
	w.mu.Unlock()
	if pool == "" {
		return
	}
	w.place(cgroup, 0)
	now, news := w.now(), false
	w.mu.Lock()
	if in := w.places[cgroup]; in.Kind == who.Service {
		unit, _, _ := strings.Cut(strings.TrimSuffix(in.Name, ".service"), "@")
		if resolvers[unit] {
			cgroup = anybody
		}
	}
	for _, a := range addrs {
		// A private address, or one of the machine's own, is no pool's: somebody blocks the name.
		if a = a.Unmap(); w.Own.Outside(a) {
			news = w.lists.heard(cgroup, a, answered{pool, now}) || news
		}
	}
	w.mu.Unlock()
	if news {
		w.mark()
	}
}

// relist forgets the answers that are too old.
func (w *Watch) relist(now time.Time) {
	w.mu.Lock()
	gone := w.lists.drop(func(n answered) bool { return now.Sub(n.at) > spoken })
	w.mu.Unlock()
	if gone {
		w.mark()
	}
}

// mark tells the kernel the pools' addresses as they are now, one caller after the other.
func (w *Watch) mark() {
	if w.Kernel == nil {
		return
	}
	w.marking.Lock()
	defer w.marking.Unlock()
	w.mu.Lock()
	marks := make([]netip.AddrPort, 0, len(w.lists.names))
	for a := range w.lists.names {
		marks = append(marks, netip.AddrPortFrom(a, 0))
	}
	w.mu.Unlock()
	if err := w.Kernel.SetMarks(listPool, marks); err != nil {
		slog.Debug("not every pool's address is known to the kernel's part", "err", err)
	}
}

// Fetch asks the backend for the lists once; the last good ones stay on any error.
func (w *Watch) Fetch(ctx context.Context, get func(ctx context.Context, query, etag string) (int, []byte, string, error)) error {
	w.mu.Lock()
	etag := w.lists.etag
	w.mu.Unlock()
	status, body, tag, err := get(ctx, "kind=network", etag)
	if err != nil {
		return err
	}
	switch status {
	case http.StatusNotModified, http.StatusNotFound:
		return nil
	case http.StatusOK:
	default:
		return fmt.Errorf("network list: HTTP %d", status)
	}
	var k Known
	if err := json.Unmarshal(body, &k); err != nil {
		return err
	}
	if err := w.Take(k); err != nil {
		return err
	}
	w.mu.Lock()
	w.lists.etag = tag
	w.mu.Unlock()
	return nil
}

// Run fetches the lists every interval until ctx ends, sooner while there are none.
func (w *Watch) Run(ctx context.Context, interval time.Duration, get func(ctx context.Context, query, etag string) (int, []byte, string, error)) {
	for {
		wait := interval
		if err := w.Fetch(ctx, get); err != nil || !w.haveLists() {
			wait = min(interval, 5*time.Minute)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func (w *Watch) haveLists() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.lists.have
}

// Prepare tells the kernel the names it filters by, before its first event counts.
func Prepare(g *ebpf.Guard) error {
	if err := g.SetNames(Names()); err != nil {
		return err
	}
	if err := g.SetFolders(folders); err != nil {
		return err
	}
	if err := g.SetLogs(systemLogs); err != nil {
		return err
	}
	if err := g.SetScanPorts(scanPorts); err != nil {
		return err
	}
	if err := g.SetSettled(settled); err != nil {
		return err
	}
	return g.SetMarks(listCloud, cloudKeys)
}
