// SPDX-License-Identifier: AGPL-3.0-only

package known

import (
	"net/netip"
	"testing"
)

func TestIsPublic(t *testing.T) {
	for a, want := range map[string]bool{
		"203.0.113.9": true, "8.8.8.8": true, "::ffff:8.8.8.8": true, "2a01:4f8::1": true,
		"10.1.2.3": false, "172.16.0.1": false, "172.31.255.1": false, "172.32.0.1": true, "192.168.1.1": false, "100.64.0.1": false,
		"100.128.0.1": true, "127.0.0.1": false, "169.254.169.254": false, "0.0.0.0": false, "224.0.0.1": false, "::1": false,
		"fe80::1": false, "fd00::1": false, "::ffff:10.0.0.1": false, "0.1.2.3": false,
	} {
		if got := IsPublic(netip.MustParseAddr(a)); got != want {
			t.Errorf("IsPublic(%s) = %v", a, got)
		}
	}
}

// The machine's own addresses are nobody outside, however they are written.
func TestOwn(t *testing.T) {
	a := netip.MustParseAddr
	var none *Own
	o := &Own{}
	if !none.Outside(a("203.0.113.9")) || !o.Outside(a("203.0.113.9")) || o.Outside(a("10.0.0.1")) {
		t.Error("before anything is known, an address of the internet is somebody else's")
	}
	o.Set([]netip.Addr{a("::ffff:203.0.113.9"), a("2a01:4f8::1"), a("10.0.0.1")})
	for addr, want := range map[string]bool{"203.0.113.9": false, "::ffff:203.0.113.9": false, "2a01:4f8::1": false, "203.0.113.10": true, "2a01:4f8::2": true, "10.0.0.1": false} {
		if got := o.Outside(a(addr)); got != want {
			t.Errorf("Outside(%s) = %v", addr, got)
		}
	}
	o.Set(nil)
	if !o.Outside(a("203.0.113.9")) {
		t.Error("an address the machine gave back is somebody else's again")
	}
}

func TestSystemFolders(t *testing.T) {
	for p, want := range map[string]string{
		"/": "/", "/etc": "/etc", "/etc/": "/etc", "/etc/cron.d": "/etc/cron", "/etc/crontab": "/etc/cron", "/etc/systemd/system": "/etc/systemd",
		"/etc/sudoers.d": "/etc/sudoers", "/root/.ssh": "/root/.ssh", "/root": "/root", "/var/run": "/run", "/usr/bin": "/usr", "/boot/efi": "/boot",
		"/var/lib/docker": "/var/lib/docker", "/etc/ssh/keys": "/etc/ssh",
		"/etc/nginx": "", "/etc/letsencrypt": "", "/var/lib/docker/volumes/db/_data": "", "/srv/app": "", "/home/ana/app": "", "/var/lib/postgresql": "",
		"/etcetera": "", "/var/run/app.sock": "",
	} {
		if got := SystemFolder(p); got != want {
			t.Errorf("SystemFolder(%s) = %q, want %q", p, got, want)
		}
	}
	for p, want := range map[string]string{"/var/run/docker.sock": "docker", "/run/docker.sock": "docker", "/run/containerd/containerd.sock": "containerd", "/run/app.sock": ""} {
		if got := RuntimeSocket(p); got != want {
			t.Errorf("RuntimeSocket(%s) = %q", p, got)
		}
	}
}

func TestKinds(t *testing.T) {
	for _, c := range []struct {
		exe, unit, image string
		port, inside     uint16
		want             string
	}{
		{"redis-server", "", "", 7000, 0, KindRedis}, {"redis-check-rdb", "", "", 6379, 0, KindRedis}, {"", "", "", 6379, 0, KindRedis + "?"},
		{"orders", "", "", 6379, 0, ""}, {"java", "", "", 9200, 0, KindElasticsearch + "?"}, {"java", "jenkins.service", "", 8080, 0, "admin:jenkins"},
		{"java", "elasticsearch.service", "", 9201, 0, KindElasticsearch}, {"java", "elasticsearch.service", "", 9300, 0, ""}, {"java", "shop.service", "", 9443, 0, ""},
		// The executable can't be seen: the service says it, on any port.
		{"", "redis-server.service", "", 6390, 0, KindRedis}, {"", "postgresql@16-main.service", "", 5433, 0, KindPostgres}, {"", "postgresql-16.service", "", 5432, 0, KindPostgres},
		{"", "shop.service", "", 3306, 0, KindMySQL + "?"}, {"", "mariadb.service", "", 3306, 0, KindMySQL},
		{"beam.smp", "rabbitmq-server.service", "", 15672, 0, "admin:rabbitmq"}, {"beam.smp", "rabbitmq-server.service", "", 5672, 0, KindRabbitMQ},
		{"", "", "redis:7-alpine", 6390, 6379, KindRedis}, {"", "", "ghcr.io/acme/api:1", 6379, 8080, ""}, {"", "", "ghcr.io/acme/cache:1", 16379, 6379, KindRedis + "?"},
		{"", "", "rabbitmq:4-management", 15672, 15672, "admin:rabbitmq"}, {"", "", "rabbitmq:4-management", 5672, 5672, KindRabbitMQ},
		{"", "", "portainer/portainer-ce:latest", 9443, 9443, "admin:portainer"}, {"", "", "docker.io/bitnami/postgresql@sha256:abc", 5433, 5432, KindPostgres},
		{"", "", "kubernetesui/dashboard:v2.7.0", 8443, 8443, "admin:kubernetes-dashboard"}, {"", "", "ghcr.io/acme/dashboard:1", 8443, 8443, ""},
		{"systemd", "", "", 22, 0, KindSSH + "?"}, {"node", "", "", 3000, 0, ""}, {"dockerd", "", "", 2375, 0, KindDocker},
	} {
		got, usual := KindOf(c.exe, c.unit, c.image, c.port, c.inside)
		if usual {
			got += "?" // only the port's number says it
		}
		if got != c.want {
			t.Errorf("KindOf(%q, %q, %q, %d, %d) = %q, want %q", c.exe, c.unit, c.image, c.port, c.inside, got, c.want)
		}
	}
	for in, want := range map[string]string{"redis": "redis", "redis:7": "redis", "localhost:5000/app": "localhost:5000/app", "localhost:5000/app:2": "localhost:5000/app",
		"ghcr.io/a/b@sha256:0": "ghcr.io/a/b", "ghcr.io/a/b:1@sha256:0": "ghcr.io/a/b"} {
		if got := ImageSource(in); got != want {
			t.Errorf("ImageSource(%s) = %s", in, got)
		}
	}
}

func TestOn(t *testing.T) {
	for v, want := range map[string]bool{"": true, "true": true, "on": true, "false": false, "off": false, " OFF ": false} {
		if On(v) != want {
			t.Errorf("On(%q) = %v", v, !want)
		}
	}
}
