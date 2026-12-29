// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
)

func TestReadFirewall(t *testing.T) {
	for _, c := range []struct {
		name   string
		files  map[string]string
		active map[string]bool
		asked  bool
		want   *Firewall
		why    string
	}{
		{"ufw is on", map[string]string{"etc/ufw/ufw.conf": "ENABLED=yes\n"}, nil, false, &Firewall{On: true, Tool: "ufw"}, OK},
		{"ufw's service runs, but ufw is off", map[string]string{"etc/ufw/ufw.conf": "ENABLED=no\n"}, map[string]bool{"ufw.service": true}, true, &Firewall{Tool: "ufw"}, OK},
		{"firewalld", nil, map[string]bool{"firewalld.service": true}, true, &Firewall{On: true, Tool: "firewalld"}, OK},
		{"firewalld is stopped", nil, map[string]bool{"firewalld.service": false}, true, &Firewall{Tool: "firewalld"}, OK},
		{"ufw is off, nftables is on", map[string]string{"etc/ufw/ufw.conf": "ENABLED=no\n"}, map[string]bool{"nftables.service": true}, true, &Firewall{On: true, Tool: "nftables"}, OK},
		{"none", nil, map[string]bool{"ssh.service": true}, true, &Firewall{}, OK},
		{"systemd can't be asked", nil, nil, false, nil, WhyNoSystemd},
	} {
		got, why := ReadFirewall(files(c.files), c.active, c.asked)
		if why != c.why || (got == nil) != (c.want == nil) || got != nil && *got != *c.want {
			t.Errorf("%s: %+v %q", c.name, got, why)
		}
	}
}

func TestReadOS(t *testing.T) {
	proc := files(map[string]string{"sys/kernel/osrelease": "5.14.0-427.el9_4.x86_64\n"})
	o, err := ReadOS(files(map[string]string{
		"usr/lib/os-release": "NAME=\"Rocky Linux\"\nID=\"rocky\"\nVERSION_ID=\"9.4\"\nPRETTY_NAME=\"Rocky Linux 9.4 (Blue Onyx)\"\n"}), proc)
	if err != nil || *o != (OS{ID: "rocky", Version: "9.4", Name: "Rocky Linux 9.4 (Blue Onyx)", Kernel: "5.14.0-427.el9_4.x86_64"}) {
		t.Errorf("%+v %v", o, err)
	}
	o, _ = ReadOS(files(map[string]string{"etc/os-release": "ID=ubuntu\nVERSION_ID=\"18.04\"\n", "run/reboot-required": "",
		"var/lib/ubuntu-advantage/status.json": `{"account": {"name": "somebody"}, "attached": true}`}), proc)
	if !o.Extended || o.Restart != "asked" {
		t.Errorf("Ubuntu Pro and a waiting restart: %+v", o)
	}
	if _, err := ReadOS(files(nil), proc); err == nil {
		t.Error("no os-release, no error")
	}
	// Whoever builds a system writes there what they like; the backend takes words.
	o, _ = ReadOS(files(map[string]string{"etc/os-release": "ID=\"My OS\"\nVERSION_ID=\"" + strings.Repeat("1", 99) + "\"\nPRETTY_NAME=\"a\x00b" + strings.Repeat("c", 999) + "\"\n"}), proc)
	if o.ID != "my-os" || len([]rune(o.Version)) != 64 || !strings.HasPrefix(o.Name, "a?b") || len([]rune(o.Name)) != 128 {
		t.Errorf("a system of somebody's own: %+v", o)
	}
}

const ubuntuStatus = `Package: linux-image-6.8.0-31-generic
Status: install ok installed
Source: linux-signed
Version: 6.8.0-31.31

Package: linux-image-6.8.0-40-generic
Status: install ok installed
Source: linux-signed
Version: 6.8.0-40.40

Package: linux-image-6.8.0-90-aws
Status: install ok installed
Source: linux-signed-aws
Version: 6.8.0-90.90

Package: linux-headers-6.8.0-31
Status: install ok installed
Source: linux
Version: 6.8.0-31.31

Package: sudo
Status: install ok installed
Version: 1.9.15p5-3ubuntu5

Package: libssl3t64
Status: install ok installed
Source: openssl
Version: 3.0.13-0ubuntu3.4

Package: openssl
Status: install ok installed
Version: 3.0.13-0ubuntu3.1
`

func holesOf(t *testing.T, status string, list string) *Holes {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "var/lib/dpkg"), 0o750); err != nil {
		t.Fatal(err)
	}
	if status != "" {
		if err := os.WriteFile(filepath.Join(root, "var/lib/dpkg/status"), []byte(status), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	h := &Holes{Root: root, Get: func(_ context.Context, query, etag string) (int, []byte, string, error) {
		switch {
		case query != "os=ubuntu&version=24.04":
			return 404, nil, "", nil
		case etag == "1":
			return 304, nil, "", nil
		}
		return 200, []byte(list), "1", nil
	}}
	return h
}

func TestHoles(t *testing.T) {
	h := holesOf(t, ubuntuStatus, `{"date":"2026-12-27","kind":"deb","packages":{
		"linux":[{"cve":"CVE-2026-2","fixed":"6.8.0-40.40"},{"cve":"CVE-2024-1","fixed":"6.8.0-20.20"}],
		"linux-aws":[{"cve":"CVE-2026-3","fixed":"6.8.0-99.99"}],
		"sudo":[{"cve":"CVE-2025-32463","fixed":"1.9.15p5-3ubuntu5.24.04.1"},{"cve":"CVE-2021-3156","fixed":"1.8.31-1ubuntu1.2"}],
		"openssl":[{"cve":"CVE-2026-9","fixed":"3.0.13-0ubuntu3.4"}],
		"nginx":[{"cve":"CVE-2026-8","fixed":"99"}]}}`)
	o := &OS{ID: "ubuntu", Version: "24.04", Kernel: "6.8.0-31-generic"}
	if _, packages, kernel, waiting, _ := h.Look(o); packages != WhyListMissing || kernel != WhyListMissing || waiting != "6.8.0-40-generic" {
		t.Errorf("before the list: %s %s, waiting %q", packages, kernel, waiting)
	}
	for range 2 { // the second time the list hasn't changed
		if err := h.Fetch(context.Background(), o); err != nil {
			t.Fatal(err)
		}
	}
	holes, packages, kernel, waiting, date := h.Look(o)
	if packages != OK || kernel != OK || waiting != "6.8.0-40-generic" || date != "2026-12-27" {
		t.Errorf("%s %s %q %s", packages, kernel, waiting, date)
	}
	var got []string
	for _, x := range holes {
		got = append(got, strings.Join([]string{x.Package, x.Installed, x.Fixed, strings.Join(x.CVEs, "+")}, " "))
	}
	// The running kernel's own flavour counts, not the installed newer one or the AWS one; and of
	// a source with two versions installed, the older.
	want := []string{"linux 6.8.0-31.31 6.8.0-40.40 CVE-2026-2", "openssl 3.0.13-0ubuntu3.1 3.0.13-0ubuntu3.4 CVE-2026-9",
		"sudo 1.9.15p5-3ubuntu5 1.9.15p5-3ubuntu5.24.04.1 CVE-2025-32463"}
	if !slices.Equal(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	if !holes[0].Kernel || holes[2].Kernel {
		t.Error("only the kernel is the kernel")
	}
	// The packages to upgrade, by the names the package manager knows; a kernel has its own way.
	if len(holes[0].Names) != 0 || !slices.Equal(holes[1].Names, []string{"libssl3t64", "openssl"}) || !slices.Equal(holes[2].Names, []string{"sudo"}) {
		t.Errorf("names: %q %q %q", holes[0].Names, holes[1].Names, holes[2].Names)
	}
	// Started again with the new kernel: nothing waits, and the hole is gone.
	o.Kernel = "6.8.0-40-generic"
	holes, _, _, waiting, _ = h.Look(o)
	if waiting != "" || len(holes) != 2 {
		t.Errorf("after the restart: %+v, waiting %q", holes, waiting)
	}
	// A container sold as a server runs its host's kernel.
	o.Kernel = "6.8.12-4-pve"
	if _, packages, kernel, waiting, _ := h.Look(o); packages != OK || kernel != WhyForeign || waiting != "" {
		t.Errorf("a foreign kernel: %s %s %q", packages, kernel, waiting)
	}
	// Livepatch may have fixed the running kernel.
	o.Kernel = "6.8.0-31-generic"
	if err := os.MkdirAll(filepath.Join(h.Root, "var/snap/canonical-livepatch/common/x"), 0o750); err != nil {
		t.Fatal(err)
	}
	holes, _, kernel, _, _ = h.Look(o)
	if kernel != WhyLivePatch || slices.ContainsFunc(holes, func(x Hole) bool { return x.Kernel }) {
		t.Errorf("live patching: %s %+v", kernel, holes)
	}
}

// The list is asked for as soon as the first look has told the system, not hours later.
func TestTheFirstListComesSoon(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	got := make(chan string, 1)
	h := &Holes{Early: time.Millisecond, Get: func(_ context.Context, query, _ string) (int, []byte, string, error) {
		got <- query
		return 404, nil, "", nil
	}}
	asked := 0
	go h.Run(ctx, func() *OS {
		if asked++; asked < 3 {
			return nil
		}
		return &OS{ID: "debian", Version: "12"}
	}, time.Hour)
	select {
	case q := <-got:
		if q != "os=debian&version=12" {
			t.Errorf("asked for %q", q)
		}
	case <-time.After(5 * time.Second):
		t.Error("the list wasn't asked for")
	}
}

func TestHolesWithoutListOrDatabase(t *testing.T) {
	h := holesOf(t, ubuntuStatus, "")
	o := &OS{ID: "gentoo", Version: "2.17", Kernel: "6.8.0-31-generic"}
	if err := h.Fetch(context.Background(), o); err != nil {
		t.Fatal(err)
	}
	if _, packages, kernel, _, _ := h.Look(o); packages != WhyNoList || kernel != WhyNoList {
		t.Errorf("no list for this system: %s %s", packages, kernel)
	}
	h = holesOf(t, "", "")
	if _, packages, _, _, _ := h.Look(o); packages != WhyFormat {
		t.Errorf("no package database: %s", packages)
	}
}

// RHEL's fixes are per minor release: the version that closed a hole in 9.2 is older than the one
// in 9.4, and as good.
func TestStreams(t *testing.T) {
	f := Fix{CVE: "CVE-1", Fixed: "5.14.0-427.13.1.el9_4", Streams: map[string]string{"9_2": "5.14.0-284.70.1.el9_2"}}
	for v, want := range map[string]bool{
		"5.14.0-427.13.1.el9_4": true, "5.14.0-503.11.1.el9_5": true, "5.14.0-427.el9_4": false,
		"5.14.0-284.70.1.el9_2": true, "5.14.0-284.99.1.el9_2": true, "5.14.0-284.11.1.el9_2": false, "5.14.0-362.8.1.el9_3": false,
	} {
		if got := f.closed(pkgs.RPM, v); got != want {
			t.Errorf("%s closed: %v", v, got)
		}
	}
}

func TestAskKubelet(t *testing.T) {
	read := false
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		read = read || r.Header.Get("Authorization") != ""
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, "pod_cpu_usage_seconds_total 1")
	}))
	defer s.Close()
	status, err := statusOf(context.Background(), s.URL+"/metrics/resource")
	if err != nil || status != 401 || read {
		t.Errorf("%d %v, a credential was sent: %v", status, err, read)
	}
	if k, err := AskKubelet(context.Background(), ""); k != nil || err != nil {
		t.Errorf("without an address nobody is asked: %v %v", k, err)
	}
}
