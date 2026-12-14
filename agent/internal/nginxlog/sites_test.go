// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Uptime's Served by (ADR-290) reads the configuration the log reader already read, with
// whose Nginx it is; nothing before the first look.
func TestSitesAreTheConfigurationsRead(t *testing.T) {
	proc, root := t.TempDir(), t.TempDir()
	d := filepath.Join(proc, "100")
	_ = os.MkdirAll(d, 0o755)
	_ = os.WriteFile(filepath.Join(d, "cmdline"), []byte("nginx: master process /usr/sbin/nginx -c /etc/nginx/nginx.conf\x00"), 0o600)
	_ = os.WriteFile(filepath.Join(d, "stat"), []byte(strconv.Itoa(100)+" (nginx) S 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 100 0"), 0o600)
	_ = os.WriteFile(filepath.Join(d, "cgroup"), []byte("0::/system.slice/nginx.service\n"), 0o600)
	_ = os.WriteFile(filepath.Join(proc, "stat"), []byte("btime 1764670000\n"), 0o600)
	_ = os.MkdirAll(filepath.Join(root, "etc/nginx"), 0o755)
	_ = os.WriteFile(filepath.Join(root, "etc/nginx/nginx.conf"), []byte(
		"events {}\nhttp { server { listen 80; server_name shop.example.com; location / { proxy_pass http://127.0.0.1:3000; } } }\n"), 0o600)
	c := New("server", proc, root, t.TempDir())
	c.Now = func() time.Time { return time.Unix(1_794_900_000, 0) }
	if sites, looked := c.Sites(); looked || sites != nil {
		t.Fatalf("before the first look: %v %v", sites, looked)
	}
	if _, err := c.Collect(); err != nil {
		t.Fatal(err)
	}
	sites, looked := c.Sites()
	if !looked || len(sites) != 1 {
		t.Fatalf("sites: %+v, looked %v", sites, looked)
	}
	s := sites[0]
	if s.Owner != (Owner{WorkloadKind: "Service", Workload: "nginx.service"}) || len(s.Config.Servers) != 1 ||
		s.Config.Servers[0].Names[0] != "shop.example.com" || s.Config.Servers[0].ProxyUpstreams[0] != "127.0.0.1:3000" {
		t.Errorf("site: %+v %+v", s.Owner, s.Config.Servers)
	}
}
