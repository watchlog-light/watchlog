// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"bytes"
	"io/fs"
	"path"
	"sort"
	"strings"
	"time"
)

// guards are the services that watch over a server. WatchLog's own agent isn't one of them: when
// it stops, nobody is left to say so, and WatchLog's own alert does.
var guards = []string{"fail2ban", "crowdsec", "sshguard", "auditd", "firewalld", "nftables", "apparmor", "lfd", "csf", "wazuh-agent",
	"falcon-sensor", "clamav-daemon", "clamd@scan", "osqueryd", "falco", "falco-modern-bpf", "falco-bpf", "falco-kmod", "mdatp", "suricata", "aidecheck", "endlessh"}

// settle is how long a guard may be away before it counts as stopped: it is updated, or the
// server has just started.
const settle = 5 * time.Minute

// guarded says which guards run. units is what systemd says; without it, a service with a process
// is seen by its cgroup.
func (m *Machine) guarded(s *State, looked map[string]string, now time.Time, units map[string]bool) {
	if m.guardOn == nil {
		m.guardOn, m.guardFrom = map[string]time.Time{}, now
	}
	see := func(name string) { m.guardOn[name] = now }
	for _, g := range guards {
		if units != nil && units[g+".service"] || units == nil && m.runs(g+".service") {
			see(g)
		}
	}
	// ufw's service stays "active" when somebody turns ufw off: its own file says it.
	if b, err := read(m.Root, "etc/ufw/ufw.conf"); err == nil && bytes.Contains(b, []byte("\nENABLED=yes")) {
		see("ufw")
	}
	if m.Sys != nil {
		if b, err := fs.ReadFile(m.Sys, "fs/selinux/enforce"); err == nil && strings.TrimSpace(string(b)) == "1" {
			see("SELinux")
		}
	}
	for g, last := range m.guardOn {
		if now.Sub(last) < settle {
			s.Guards = append(s.Guards, g)
		} else {
			delete(m.guardOn, g)
		}
	}
	sort.Strings(s.Guards)
	looked[PartGuards] = ok
	if now.Sub(m.guardFrom) < settle {
		looked[PartGuards] = whyWaiting
	}
}

// runs says whether a service has a process, by its cgroup.
func (m *Machine) runs(unit string) bool {
	if m.Sys == nil {
		return false
	}
	for _, dir := range []string{"fs/cgroup/system.slice", "fs/cgroup/systemd/system.slice"} {
		b, err := fs.ReadFile(m.Sys, path.Join(dir, unit, "cgroup.procs"))
		if err == nil && len(bytes.TrimSpace(b)) > 0 {
			return true
		}
	}
	return false
}
