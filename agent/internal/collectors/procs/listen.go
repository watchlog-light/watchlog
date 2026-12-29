// SPDX-License-Identifier: AGPL-3.0-only

package procs

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"io/fs"
	"net"
	"net/netip"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// MaxPorts is the most listening ports one workload reports (ADR-208).
const MaxPorts = 10

// Workload is what owns a process on a server: a systemd service or a process group.
type Workload struct {
	Kind string // "Service" or "ProcessGroup", as the flow series' workload_kind
	Name string
}

// Listener is a TCP port a workload listens on.
type Listener struct {
	Workload
	Proto string // tcp or tcp6
	Port  uint16
}

// bound is a LISTEN socket with the address it is bound to ("0.0.0.0", "::", "127.0.0.1").
type bound struct {
	Listener
	Addr string
	// Queue is how many connections wait for the program to accept them.
	Queue int
	// exe is its holder's program (programOf), once the process is known; as its other name;
	// container the ID of the container it runs in.
	exe, as, container string
}

// Door is a TCP port something on the machine listens on (Security, ADR-350): on which addresses,
// and who holds it, by its application (App). By and Exe are empty when the process can't be seen
// (a docker run install under AppArmor); Inode tells a restarted listener from the one before.
type Door struct {
	Port  uint16
	Addrs []string
	By    Workload
	// As is its holder's name on WatchLog's other pages, where that is another.
	As    string
	Exe   string
	Inode uint64
	// Container is the ID of the container that holds it, one on the machine's own network.
	Container string
	// Public says that a public address had a connection open to it at the last scrape.
	Public bool
}

// listenAddr decodes /proc/net/tcp's hex address: 4 bytes little-endian for IPv4, four
// little-endian 32-bit words for IPv6.
func listenAddr(h string) string {
	b, err := hex.DecodeString(h)
	if err != nil {
		return ""
	}
	switch len(b) {
	case 4:
		return net.IPv4(b[3], b[2], b[1], b[0]).String()
	case 16:
		ip := make(net.IP, 16)
		for i := 0; i < 4; i++ {
			binary.BigEndian.PutUint32(ip[i*4:], binary.LittleEndian.Uint32(b[i*4:]))
		}
		return ip.String()
	}
	return ""
}

// tcpEstablished and tcpListen are the states of /proc/net/tcp's sockets that are read.
const (
	tcpEstablished = "01"
	tcpListen      = "0A"
)

// listening reads the LISTEN sockets of the host's network namespace (the one of pid 1)
// from /proc/1/net/tcp and tcp6: socket inode → (proto, port, bound address). visited, when
// given, receives the remote address of each open connection by its local port.
func (r *Reader) listening(visited func(port uint16, from netip.Addr)) map[uint64]bound {
	out := map[uint64]bound{}
	for _, proto := range []string{"tcp", "tcp6"} {
		f, err := r.FS.Open(path.Join(r.Root, "1", "net", proto))
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		sc.Scan() // header
		for sc.Scan() {
			// sl local_address rem_address st tx:rx tr:when retrnsmt uid timeout inode …
			fields := strings.Fields(sc.Text())
			if len(fields) < 10 {
				continue
			}
			if visited != nil && fields[3] == tcpEstablished {
				if port, from, ok := connection(fields[1], fields[2]); ok {
					visited(port, from)
				}
			}
			if fields[3] != tcpListen {
				continue
			}
			addrHex, portHex, ok := strings.Cut(fields[1], ":")
			if !ok {
				continue
			}
			port, err1 := strconv.ParseUint(portHex, 16, 16)
			inode, err2 := strconv.ParseUint(fields[9], 10, 64)
			if err1 != nil || err2 != nil || inode == 0 {
				continue
			}
			// Of a listening socket, rx_queue is its accept queue (tcp_get_info, inet_diag).
			_, rx, _ := strings.Cut(fields[4], ":")
			queue, _ := strconv.ParseUint(rx, 16, 32)
			out[inode] = bound{Listener: Listener{Proto: proto, Port: uint16(port)}, Addr: listenAddr(addrHex), Queue: int(queue)}
		}
		_ = f.Close()
	}
	return out
}

// connection is an open socket's local port and remote address.
func connection(local, remote string) (uint16, netip.Addr, bool) {
	l, ok := Address(local)
	r, ok2 := Address(remote)
	return l.Port(), r.Addr(), ok && ok2
}

// Address decodes an address and its port as /proc/net/tcp writes them.
func Address(s string) (netip.AddrPort, bool) {
	addrHex, portHex, ok := strings.Cut(s, ":")
	port, err := strconv.ParseUint(portHex, 16, 16)
	if !ok || err != nil {
		return netip.AddrPort{}, false
	}
	a, err := netip.ParseAddr(listenAddr(addrHex))
	return netip.AddrPortFrom(a.Unmap(), uint16(port)), err == nil
}

// HostDoors are the ports that listen in the host's network namespace without their holders: a
// Kubernetes node's, where no other process can be looked into.
func (r *Reader) HostDoors(public func(netip.Addr) bool) []Door {
	return doors(r.scan(public))
}

// scan is one read of the host's sockets: who listens, and which local ports a public address
// has a connection open to.
func (r *Reader) scan(public func(netip.Addr) bool) (map[uint64]bound, map[uint16]bool) {
	if public == nil {
		return r.listening(nil), nil
	}
	visited := map[uint16]bool{}
	b := r.listening(func(port uint16, from netip.Addr) {
		if !visited[port] && public(from) {
			visited[port] = true
		}
	})
	return b, visited
}

// doors joins the sockets of each port: one bound on IPv4 and one on IPv6 are one door.
func doors(sockets map[uint64]bound, visited map[uint16]bool) []Door {
	byPort := map[uint16]*Door{}
	for ino, b := range sockets {
		d := byPort[b.Port]
		if d == nil {
			d = &Door{Port: b.Port, Public: visited[b.Port], Inode: ino}
			byPort[b.Port] = d
		}
		d.Inode = min(d.Inode, ino)
		if b.Addr != "" && !slices.Contains(d.Addrs, b.Addr) {
			d.Addrs = append(d.Addrs, b.Addr)
		}
		if d.By.Name == "" && d.Container == "" {
			d.By, d.As, d.Exe, d.Container = b.Workload, b.as, b.exe, b.container
		}
	}
	out := make([]Door, 0, len(byPort))
	for _, d := range byPort {
		sort.Strings(d.Addrs)
		out = append(out, *d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Port < out[j].Port })
	return out
}

// unixListening reads the listening unix sockets of the host's network namespace
// (/proc/1/net/unix, flag __SO_ACCEPTCON) whose path is one of want: socket inode → path.
// Only the paths asked for are kept (nginx's unix targets, ADR-290).
func (r *Reader) unixListening(want map[string]bool) map[uint64]string {
	out := map[uint64]string{}
	f, err := r.FS.Open(path.Join(r.Root, "1", "net", "unix"))
	if err != nil {
		return out
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	sc.Scan() // header
	for sc.Scan() {
		// Num RefCount Protocol Flags Type St Inode Path
		fields := strings.Fields(sc.Text())
		if len(fields) < 8 || fields[3] != "00010000" || !want[fields[7]] {
			continue
		}
		if inode, err := strconv.ParseUint(fields[6], 10, 64); err == nil && inode != 0 {
			out[inode] = fields[7]
		}
	}
	return out
}

// socketInodes lists the socket inodes a process holds (/proc/<pid>/fd → socket:[n]).
// Needs the right to read another user's fd directory (CAP_DAC_READ_SEARCH, ADR-209).
func (r *Reader) socketInodes(pid int) []uint64 {
	dir := path.Join(r.Root, strconv.Itoa(pid), "fd")
	entries, err := fs.ReadDir(r.FS, dir)
	if err != nil {
		return nil
	}
	var out []uint64
	for _, e := range entries {
		if r.ReadlinkFD == nil {
			break
		}
		target, err := r.ReadlinkFD(pid, e.Name())
		if err != nil || !strings.HasPrefix(target, "socket:[") {
			continue
		}
		if n, err := strconv.ParseUint(strings.TrimSuffix(strings.TrimPrefix(target, "socket:["), "]"), 10, 64); err == nil {
			out = append(out, n)
		}
	}
	return out
}

// sortedListeners keeps at most MaxPorts per workload, lowest ports first.
func sortedListeners(byWorkload map[Workload]map[Listener]bool) []Listener {
	var out []Listener
	for _, set := range byWorkload {
		var ls []Listener
		for l := range set {
			ls = append(ls, l)
		}
		sort.Slice(ls, func(i, j int) bool {
			if ls[i].Port != ls[j].Port {
				return ls[i].Port < ls[j].Port
			}
			return ls[i].Proto < ls[j].Proto
		})
		if len(ls) > MaxPorts {
			ls = ls[:MaxPorts]
		}
		out = append(out, ls...)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].Port < out[j].Port
	})
	return out
}
