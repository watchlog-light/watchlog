// SPDX-License-Identifier: AGPL-3.0-only

package known

import (
	"path"
	"strings"
)

// SystemFolders are the places a container that can write there has power over the machine. Only
// an entry of this list ever leaves the machine, never the path a container mounts.
var SystemFolders = []string{
	"/", "/etc", "/etc/cron", "/etc/systemd", "/etc/ssh", "/etc/sudoers", "/etc/passwd", "/etc/shadow",
	"/etc/ld.so.preload", "/etc/docker", "/etc/kubernetes", "/root", "/root/.ssh", "/home", "/boot", "/usr", "/bin", "/sbin",
	"/lib", "/run", "/proc", "/dev", "/var", "/var/lib", "/var/lib/docker", "/var/lib/kubelet", "/var/lib/containerd",
	"/var/spool/cron",
}

// SystemFolder is the entry of SystemFolders a mounted host path is, or lies in where that is as
// bad (a file in /etc/cron.d, a unit in /etc/systemd); "" for anything else, such as an app's own
// folder in /etc or /var/lib.
func SystemFolder(host string) string {
	p := path.Clean("/" + strings.TrimPrefix(host, "/"))
	switch {
	case p == "/var/run":
		p = "/run"
	case strings.HasPrefix(p, "/var/run/"):
		p = "/run/" + strings.TrimPrefix(p, "/var/run/")
	case p == "/usr/bin" || p == "/usr/sbin" || p == "/usr/lib" || p == "/usr/local/bin" || p == "/usr/local/sbin":
		return "/usr"
	case p == "/lib64":
		return "/lib"
	}
	for _, f := range SystemFolders {
		if p == f {
			return f
		}
	}
	// Inside these, every path is as bad as the folder itself.
	for _, f := range []string{"/etc/cron", "/etc/sudoers"} {
		if strings.HasPrefix(p, f) {
			return f
		}
	}
	for _, f := range []string{"/etc/systemd", "/etc/ssh", "/etc/kubernetes", "/root/.ssh", "/boot", "/var/spool/cron", "/var/lib/kubelet"} {
		if strings.HasPrefix(p, f+"/") {
			return f
		}
	}
	return ""
}

// runtimeSockets are the sockets that give whoever holds them the whole machine. A read-only
// mount changes nothing: a socket is talked to, not written to.
var runtimeSockets = map[string]string{
	"/run/docker.sock":                    "docker",
	"/run/containerd/containerd.sock":     "containerd",
	"/run/k3s/containerd/containerd.sock": "containerd",
	"/run/crio/crio.sock":                 "crio",
	"/run/podman/podman.sock":             "podman",
}

// RuntimeSocket names the container runtime whose socket a mounted host path is; "" for others.
func RuntimeSocket(host string) string {
	p := path.Clean("/" + strings.TrimPrefix(host, "/"))
	if rest, ok := strings.CutPrefix(p, "/var/run/"); ok {
		p = "/run/" + rest
	}
	return runtimeSockets[p]
}
