// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/hex"
	"errors"
	"io/fs"
	"math/bits"
	"net/netip"
	"path"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/procs"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// firewallUnits are the firewalls a server can have as a systemd service, the managers first.
var firewallUnits = []struct{ unit, tool string }{
	{"ufw.service", "ufw"}, {"firewalld.service", "firewalld"}, {"nftables.service", "nftables"},
	{"netfilter-persistent.service", "iptables"}, {"iptables.service", "iptables"}, {"ip6tables.service", "iptables"},
	{"csf.service", "csf"}, {"shorewall.service", "shorewall"}, {"ferm.service", "ferm"}, {"awall.service", "awall"},
}

// ReadFirewall says whether a known firewall is on. Its rules can't be read without a right the
// agent doesn't ask for, so this is all it knows. active are systemd's active units; asked is
// false when systemd couldn't be asked, and then only ufw's own file speaks.
func ReadFirewall(root fs.FS, active map[string]bool, asked bool) (*Firewall, string) {
	ufw, there := ufwOn(root)
	if ufw {
		return &Firewall{On: true, Tool: "ufw"}, OK
	}
	tool := ""
	if there {
		tool = "ufw"
	}
	for _, f := range firewallUnits {
		on, known := active[f.unit]
		// ufw's service is active on every Ubuntu, also while ufw is off: its file decides.
		if f.tool == "ufw" {
			continue
		}
		if on {
			return &Firewall{On: true, Tool: f.tool}, OK
		}
		if known && tool == "" {
			tool = f.tool
		}
	}
	if !asked {
		return nil, WhyNoSystemd
	}
	return &Firewall{Tool: tool}, OK
}

// ufwOn reads ENABLED from ufw's file; there is false without one.
func ufwOn(root fs.FS) (on, there bool) {
	b, err := fs.ReadFile(root, "etc/ufw/ufw.conf")
	if err != nil {
		return false, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok && strings.EqualFold(strings.TrimSpace(k), "ENABLED") {
			return strings.EqualFold(strings.Trim(strings.TrimSpace(v), `"'`), "yes"), true
		}
	}
	return false, true
}

// noWord is what an ID in os-release isn't made of; whoever builds a system may write anything.
var noWord = regexp.MustCompile(`[^a-z0-9._-]`)

// ReadOS reads the distribution from os-release and the running kernel from procRoot.
func ReadOS(root, proc fs.FS) (*OS, error) {
	b, err := fs.ReadFile(root, "etc/os-release")
	if errors.Is(err, fs.ErrNotExist) {
		b, err = fs.ReadFile(root, "usr/lib/os-release")
	}
	if err != nil {
		return nil, err
	}
	o := &OS{}
	sc := bufio.NewScanner(strings.NewReader(string(b)))
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch k {
		case "ID":
			o.ID = who.Cut(noWord.ReplaceAllString(strings.ToLower(v), "-"), 64)
		case "VERSION_ID":
			o.Version = who.Cut(who.Text(v), 64)
		case "PRETTY_NAME":
			o.Name = who.Cut(who.Text(v), 128)
		}
	}
	if k, err := fs.ReadFile(proc, "sys/kernel/osrelease"); err == nil {
		o.Kernel = strings.TrimSpace(string(k))
	}
	o.Extended = proAttached(root)
	if _, err := fs.Stat(root, "run/reboot-required"); err == nil {
		o.Restart = "asked"
	}
	return o, nil
}

// proAttached says whether Ubuntu Pro is on, from the client's own public status file.
func proAttached(root fs.FS) bool {
	b, err := fs.ReadFile(root, "var/lib/ubuntu-advantage/status.json")
	return err == nil && strings.Contains(strings.ReplaceAll(string(b), " ", ""), `"attached":true`)
}

// livePatched says whether a client that fixes the running kernel in memory is there: what is
// installed then doesn't say what the kernel has.
func livePatched(root fs.FS) bool {
	for _, p := range []string{"var/snap/canonical-livepatch/common", "var/lib/kpatch"} {
		if e, err := fs.ReadDir(root, p); err == nil && len(e) > 0 {
			return true
		}
	}
	return false
}

// bridges are the interfaces that container runtimes, cluster networks and virtual machines make.
// An address on one is the machine's, but no way in from outside; kube-ipvs0 even carries the
// public addresses of a cluster's load balancers on every node.
var bridges = regexp.MustCompile(`^(docker\d+|br-[0-9a-f]{12}|docker_gwbridge|podman\d+|cni\d+|cni-podman\d+|virbr\d+|lxcbr\d+|lxdbr\d+|incusbr\d+|kube-ipvs0|nodelocaldns|flannel.*|cali.*|vxlan.*|cilium.*|veth.*|lo)$`)

// HostAddrs are the addresses of the machine's own cards, read from its first process's network
// namespace: a container's agent sees the machine's, not its own. all are every address of the
// machine, its bridges' too.
func HostAddrs(proc fs.FS) (cards, all []netip.Addr) {
	seen := map[netip.Addr]bool{}
	add := func(a netip.Addr, iface string) {
		if a = a.Unmap(); !a.IsValid() {
			return
		}
		all = append(all, a)
		if !seen[a] && !bridges.MatchString(iface) {
			seen[a] = true
			cards = append(cards, a)
		}
	}
	if local := localAddrs(proc); len(local) > 0 {
		routes := readRoutes(proc)
		devices, _ := fs.ReadFile(proc, "1/net/dev")
		ipvs := bytes.Contains(devices, []byte("kube-ipvs0:"))
		for _, a := range local {
			iface := routes.iface(a)
			// A provider that hands out single addresses has no route to its own network: the card
			// isn't named, unless kube-proxy's interface may be the one.
			if iface == "" && ipvs {
				iface = "kube-ipvs0"
			}
			add(a, iface)
		}
	}
	if b, err := fs.ReadFile(proc, "1/net/if_inet6"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			f := strings.Fields(line)
			if len(f) < 6 || len(f[0]) != 32 {
				continue
			}
			ip, _ := hex.DecodeString(f[0])
			if a, ok := netip.AddrFromSlice(ip); ok {
				add(a, f[5])
			}
		}
	}
	return cards, all
}

// localAddrs are the machine's IPv4 addresses on every interface, its bridges' too.
func localAddrs(proc fs.FS) []netip.Addr {
	b, err := fs.ReadFile(proc, "1/net/fib_trie")
	if err != nil {
		return nil
	}
	var out []netip.Addr
	// An address of the machine is a leaf followed by "/32 host LOCAL".
	var last netip.Addr
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if rest, ok := strings.CutPrefix(line, "|-- "); ok {
			last, _ = netip.ParseAddr(rest)
		} else if strings.HasPrefix(line, "/32 host LOCAL") {
			out = append(out, last)
		}
	}
	return out
}

// ServerAddr is where a container with a network of its own reaches its server: its gateway, when
// that is one of the server's addresses, as Docker's bridges are; else the address of a card of
// the server. On a network without a bridge (macvlan) the gateway is a router, and that one is
// never asked anything.
func ServerAddr(proc fs.FS, gateway string) string {
	if a, err := netip.ParseAddr(gateway); err == nil && slices.Contains(localAddrs(proc), a) {
		return gateway
	}
	cards, _ := HostAddrs(proc)
	for _, a := range cards {
		if a.Is4() && !a.IsLoopback() && !a.IsLinkLocalUnicast() {
			return a.String()
		}
	}
	return ""
}

// routes are the machine's IPv4 networks by interface.
type routes []struct {
	net   netip.Prefix
	iface string
}

// iface is the interface of the narrowest network an address is in; "" when none has it.
func (r routes) iface(a netip.Addr) string {
	best, name := -1, ""
	for _, n := range r {
		if n.net.Bits() > best && n.net.Contains(a) {
			best, name = n.net.Bits(), n.iface
		}
	}
	return name
}

// readRoutes reads /proc/1/net/route: interface, network and mask as little-endian hexadecimals.
func readRoutes(proc fs.FS) routes {
	b, err := fs.ReadFile(proc, "1/net/route")
	if err != nil {
		return nil
	}
	var out routes
	for i, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if i == 0 || len(f) < 8 {
			continue
		}
		to, err1 := hex.DecodeString(f[1])
		mask, err2 := hex.DecodeString(f[7])
		if err1 != nil || err2 != nil || len(to) != 4 || len(mask) != 4 {
			continue
		}
		ones := bits.OnesCount32(uint32(mask[0]) | uint32(mask[1])<<8 | uint32(mask[2])<<16 | uint32(mask[3])<<24)
		if ones == 0 {
			continue // the default route says nothing about whose an address is
		}
		out = append(out, struct {
			net   netip.Prefix
			iface string
		}{netip.PrefixFrom(netip.AddrFrom4([4]byte{to[3], to[2], to[1], to[0]}), ones), f[0]})
	}
	return out
}

// PodRoots finds the containers of a node's pods whose main process is root on the node (not one
// that a user namespace maps to another user), one entry per workload and container. A container's
// lowest process number is its main process.
func PodRoots(proc fs.FS, pods *podmap.Map) []PodContainer {
	entries, err := fs.ReadDir(proc, ".")
	if err != nil {
		return nil
	}
	main := map[string]int{}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 0 {
			continue
		}
		b, err := fs.ReadFile(proc, path.Join(e.Name(), "cgroup"))
		if err != nil {
			continue
		}
		if id := procs.ContainerID(string(b)); id != "" && (main[id] == 0 || pid < main[id]) {
			main[id] = pid
		}
	}
	seen := map[PodContainer]bool{}
	var out []PodContainer
	for _, p := range pods.Pods {
		for id, name := range p.Containers {
			c := PodContainer{Namespace: p.Namespace, Kind: p.WorkloadKind, Workload: p.Workload, Container: name}
			if main[id] != 0 && !seen[c] && rootProcess(proc, main[id]) {
				seen[c] = true
				out = append(out, c)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Workload, b.Workload),
			cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.Container, b.Container)) < 0
	})
	return out
}

// rootProcess says whether a process's real and effective user are root's.
func rootProcess(proc fs.FS, pid int) bool {
	b, err := fs.ReadFile(proc, path.Join(strconv.Itoa(pid), "status"))
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(b), "\n") {
		if rest, ok := strings.CutPrefix(line, "Uid:"); ok {
			f := strings.Fields(rest)
			return len(f) >= 2 && f[0] == "0" && f[1] == "0"
		}
	}
	return false
}
