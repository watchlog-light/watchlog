// SPDX-License-Identifier: AGPL-3.0-only

package containers

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const netstat = `TcpExt: SyncookiesSent ListenOverflows ListenDrops
TcpExt: 0 N N
IpExt: InNoRoutes InTruncatedPkts
IpExt: 0 0
`
const limitsFile = `Limit                     Soft Limit           Hard Limit           Units     
Max cpu time              unlimited            unlimited            seconds   
Max open files            100                  524288               files     
`

func TestLimits(t *testing.T) {
	root := t.TempDir()
	put := func(name, body string) {
		t.Helper()
		p := filepath.Join(root, "proc", name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	id := func(c string) string { return strings.Repeat(c, 64) }
	proc := func(pid, cgroup, overflows string) {
		put(pid+"/cgroup", "0::"+cgroup+"\n")
		put(pid+"/net/netstat", strings.ReplaceAll(netstat, "N", overflows))
		put(pid+"/limits", limitsFile)
	}
	proc("1", "/init.scope", "7")
	// As a pod sees another pod's process (measured on kind).
	proc("210", "/../../kubepods-pod1.slice/cri-containerd-"+id("a")+".scope", "12")
	proc("211", "/../../kubepods-pod1.slice/cri-containerd-"+id("a")+".scope", "12")
	proc("300", "/system.slice/docker-"+id("b")+".scope", "7") // on the host's network
	proc("400", "/system.slice/nginx.service", "7")
	got := NewReader(filepath.Join(root, "proc"), filepath.Join(root, "sys")).Limits()
	if len(got) != 2 {
		t.Fatalf("containers: %v", got)
	}
	if n := got[id("a")].ListenOverflows; n != 12 {
		t.Errorf("its own namespace's overflows: %v", n)
	}
	if n := got[id("b")].ListenOverflows; n != 0 {
		t.Errorf("the host's overflows are counted for the host: %v", n)
	}
	if n := OpenFilesLimit(limitsFile); n != 100 {
		t.Errorf("open files limit: %d", n)
	}
	if n := OpenFilesLimit("Max open files            unlimited  unlimited files"); n != 0 {
		t.Errorf("unlimited: %d", n)
	}
}

func TestLimitsSamples(t *testing.T) {
	if s := (Limits{FilesRatio: 0.3}).Samples(); len(s) != 0 {
		t.Errorf("far from its limits: %v", s)
	}
	if s := (Limits{FilesRatio: 0.93, ListenOverflows: 4}).Samples("container", "web"); len(s) != 2 {
		t.Errorf("near both: %v", s)
	}
}

func BenchmarkLimits(b *testing.B) {
	root := b.TempDir()
	for pid := 100; pid < 400; pid++ {
		dir := filepath.Join(root, "proc", string(rune('0'+pid/100))+string(rune('0'+pid/10%10))+string(rune('0'+pid%10)))
		_ = os.MkdirAll(filepath.Join(dir, "net"), 0o755)
		_ = os.MkdirAll(filepath.Join(dir, "fd"), 0o755)
		_ = os.WriteFile(filepath.Join(dir, "cgroup"), []byte("0::/x/cri-containerd-"+strings.Repeat("a", 61)+filepath.Base(dir)+".scope\n"), 0o600)
		_ = os.WriteFile(filepath.Join(dir, "net", "netstat"), []byte(netstat), 0o600)
	}
	r := NewReader(filepath.Join(root, "proc"), filepath.Join(root, "sys"))
	b.ResetTimer()
	for range b.N {
		r.readLimits()
	}
}
