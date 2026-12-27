// SPDX-License-Identifier: AGPL-3.0-only

package procs

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"io/fs"
	"net"
	"path"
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

// listening reads the LISTEN sockets of the host's network namespace (the one of pid 1)
// from /proc/1/net/tcp and tcp6: socket inode → (proto, port, bound address).
func (r *Reader) listening() map[uint64]bound {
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
			if len(fields) < 10 || fields[3] != "0A" { // 0A: TCP_LISTEN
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
