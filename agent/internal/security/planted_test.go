// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/watchlog-light/watchlog/agent/internal/canary"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/docker"
)

// A value planted wherever a look passes by: SSH's settings (a user, a group, a comment, a file's
// name), a command line and an environment, a folder a container mounts, an image's tag, the
// packages' own text and a key. The report holds what Security says (docs/security.md) and nothing
// of these, and neither does the log.
func TestPlantedValuesStayOnTheMachine(t *testing.T) {
	l, _ := machine()
	const v = canary.Value
	l.Root = files(map[string]string{
		"etc/ssh/sshd_config": "# " + v + "\nInclude /etc/ssh/sshd_config.d/*.conf\nAuthorizedKeysFile /srv/" + v + "/%u\nBanner /etc/" + v +
			"\nPasswordAuthentication yes\nAllowUsers " + v + "\nMatch User " + v + "\n  PasswordAuthentication yes\nMatch Group " + v + "\n  PermitRootLogin yes\n",
		"etc/ssh/sshd_config.d/" + v + ".conf": "DenyUsers " + v + "@198.51.100.7\n",
		"etc/os-release":                       "ID=ubuntu\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.5 LTS\"\nBUG_REPORT_URL=\"https://" + v + "\"\n",
		"etc/ufw/ufw.conf":                     "ENABLED=no\nLOGLEVEL=" + v + "\n",
		"var/lib/dpkg/status": "Package: sudo\nStatus: install ok installed\nMaintainer: " + v + "\nArchitecture: amd64\nVersion: 1.9.15p5-3ubuntu5\nDescription: " + v +
			"\nConffiles:\n /etc/" + v + " 00\n\n",
		"root/.ssh/authorized_keys": "ssh-ed25519 " + v,
		"etc/shadow":                "root:" + v,
	})
	proc := l.Proc.(fstest.MapFS)
	for _, f := range []string{"cmdline", "environ", "comm"} {
		proc["4001/"+f] = &fstest.MapFile{Data: []byte("redis-server\x00--requirepass\x00" + v)}
	}
	l.Containers = func() ([]runtime.Facts, bool) {
		return []runtime.Facts{{ID: "c1", Name: "cache", Image: "registry.example.com:5000/team/cache:" + v, PID: 4001,
			Mounts: []docker.Mount{{Source: "/home/ana/" + v, RW: true}, {Source: "/etc/" + v, RW: true}, {Source: "/srv/" + v + "/docker.sock"}}}}, true
	}
	var log bytes.Buffer
	l.Holes = &Holes{Root: t.TempDir(), Log: slog.New(slog.NewTextHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))}
	r := l.Look(context.Background())
	body, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(body), v) || strings.Contains(string(body), "/home") || strings.Contains(string(body), "/srv") {
		t.Errorf("the report holds a planted value: %s", body)
	}
	if strings.Contains(log.String(), v) {
		t.Errorf("the log holds it: %s", log.String())
	}
	if r.SSH == nil || r.SSH.Password == "" || len(r.Containers) != 1 || r.Containers[0].Image != "registry.example.com:5000/team/cache" {
		t.Errorf("the planted machine wasn't looked at: %s", body)
	}
}
