// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func tree(files map[string]string) fstest.MapFS {
	out := fstest.MapFS{}
	for name, body := range files {
		out[name] = &fstest.MapFile{Data: []byte(body)}
	}
	return out
}

// Ports the gate calls closed, of a few usual ones.
func closed(g Gate) []uint16 {
	var out []uint16
	for _, p := range []uint16{22, 25, 80, 443, 2222, 3306, 5432, 6003, 6379, 7000, 8000, 8080, 9000, 27017} {
		if g(p) {
			out = append(out, p)
		}
	}
	return out
}

// The lines ufw 0.36 wrote for each of its commands.
const ufwRulesFile = `*filter
### RULES ###

### tuple ### allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in
-A ufw-user-input -p tcp --dport 22 -j ACCEPT

### tuple ### allow tcp 5432 0.0.0.0/0 any 10.0.0.0/8 in
-A ufw-user-input -p tcp --dport 5432 -s 10.0.0.0/8 -j ACCEPT

### tuple ### allow tcp 80,443 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### limit tcp 2222 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### allow tcp 6000:6007 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### deny any 3306 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### allow any 3306 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 OpenSSH - in
### tuple ### allow any 9000 0.0.0.0/0 any 0.0.0.0/0 in_eth0
### tuple ### allow_log any 8000 0.0.0.0/0 any 0.0.0.0/0 in comment=6869
### tuple ### allow any any 0.0.0.0/0 any 203.0.113.7 in
### tuple ### allow tcp 7000 192.0.2.10 any 0.0.0.0/0 in
### tuple ### reject tcp 25 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### allow udp 27017 0.0.0.0/0 any 0.0.0.0/0 in
### tuple ### allow tcp 6379 0.0.0.0/0 any 0.0.0.0/0 out
### tuple ### route:allow tcp 8080 0.0.0.0/0 any 0.0.0.0/0 in_eth0!out_eth1

### END RULES ###
COMMIT
`

func ufwFiles(rules, rules6, policy string) map[string]string {
	around := "-A ufw-before-input -i lo -j ACCEPT\n-A ufw-before-input -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT\n" +
		"-A ufw-before-input -p icmp --icmp-type echo-request -j ACCEPT\n-A ufw-before-input -p udp --sport 67 --dport 68 -j ACCEPT\n" +
		"-A ufw-before-forward -p tcp -j ACCEPT\n"
	return map[string]string{
		"etc/ufw/ufw.conf": "ENABLED=yes\n", "etc/default/ufw": "IPV6=yes\nDEFAULT_INPUT_POLICY=\"" + policy + "\"\n",
		"etc/ufw/user.rules": rules, "etc/ufw/user6.rules": rules6,
		"etc/ufw/before.rules": around, "etc/ufw/before6.rules": "-A ufw6-before-input -p icmpv6 --icmpv6-type 141 -j ACCEPT\n",
		"etc/ufw/after.rules": "-A ufw-after-input -p udp --dport 137 -j ufw-skip-to-policy-input\n", "etc/ufw/after6.rules": "",
	}
}

func TestUfwGate(t *testing.T) {
	on := &Firewall{On: true, Tool: "ufw"}
	with := func(files map[string]string, name, body string) map[string]string {
		files[name] = body
		return files
	}
	for _, c := range []struct {
		name  string
		files map[string]string
		f     *Firewall
		want  []uint16
	}{
		{"its rules", ufwFiles(ufwRulesFile, "", "DROP"), on, []uint16{25, 3306, 5432, 6379, 8080, 27017}},
		{"open for IPv6 only", ufwFiles("", "### tuple ### allow tcp 5432 ::/0 any ::/0 in\n", "REJECT"), on, []uint16{22, 25, 80, 443, 2222, 3306, 6003, 6379, 7000, 8000, 8080, 9000, 27017}},
		{"a large network is everybody", ufwFiles("### tuple ### allow tcp 5432 0.0.0.0/0 any 128.0.0.0/2 in\n### tuple ### allow tcp 6379 0.0.0.0/0 any 0.0.0.0/1 in\n### tuple ### allow tcp 80 0.0.0.0/0 any 198.51.100.0/24 in\n", "", "DROP"), on, []uint16{22, 25, 80, 443, 2222, 3306, 6003, 7000, 8000, 8080, 9000, 27017}},
		{"everything is allowed", ufwFiles("### tuple ### allow any any 0.0.0.0/0 any 0.0.0.0/0 in\n", "", "DROP"), on, nil},
		{"what isn't said is let in", ufwFiles(ufwRulesFile, "", "ACCEPT"), on, nil},
		{"a line of a later version", ufwFiles("### tuple ### allow tcp\n", "", "DROP"), on, nil},
		{"a rule by hand", with(ufwFiles("", "", "DROP"), "etc/ufw/before.rules", "-A ufw-before-input -p tcp --dport 5432 -j ACCEPT\n"), on, nil},
		{"files that can't be read", map[string]string{"etc/ufw/ufw.conf": "ENABLED=yes\n"}, on, nil},
		{"off", ufwFiles("", "", "DROP"), &Firewall{Tool: "ufw"}, nil},
		{"not known", ufwFiles("", "", "DROP"), nil, nil},
		{"another firewall is on", ufwFiles("", "", "DROP"), &Firewall{On: true, Tool: "nftables"}, nil},
	} {
		if got := closed(ReadGate(tree(c.files), c.f)); !slices.Equal(got, c.want) {
			t.Errorf("%s: closed %v, want %v", c.name, got, c.want)
		}
	}
}

func zoneFiles(more map[string]string) map[string]string {
	files := map[string]string{
		"etc/firewalld/firewalld.conf":              "# comment\nDefaultZone=public\n",
		"usr/lib/firewalld/zones/public.xml":        `<?xml version="1.0" encoding="utf-8"?><zone><short>Public</short><service name="ssh"/><forward/></zone>`,
		"usr/lib/firewalld/zones/trusted.xml":       `<zone target="ACCEPT"/>`,
		"usr/lib/firewalld/services/ssh.xml":        `<service><port protocol="tcp" port="22"/></service>`,
		"usr/lib/firewalld/services/postgresql.xml": `<service><port protocol="tcp" port="5432"/></service>`,
		"usr/lib/firewalld/services/web.xml":        `<service><include service="http"/><port protocol="tcp" port="443"/></service>`,
		"usr/lib/firewalld/services/http.xml":       `<service><port protocol="tcp" port="80"/><port protocol="udp" port="25"/></service>`,
	}
	for name, body := range more {
		files[name] = body
	}
	return files
}

func TestFirewalldGate(t *testing.T) {
	const public = "etc/firewalld/zones/public.xml"
	rest := []uint16{25, 80, 443, 2222, 3306, 5432, 6003, 6379, 7000, 8000, 8080, 9000, 27017}
	without := func(ports ...uint16) []uint16 {
		return slices.DeleteFunc(slices.Clone(rest), func(p uint16) bool { return slices.Contains(ports, p) })
	}
	for _, c := range []struct {
		name  string
		files map[string]string
		want  []uint16
	}{
		{"as it is installed", nil, rest},
		{"ports, a range, services and rules", map[string]string{public: `<zone><service name="ssh"/><service name="web"/>
			<port port="8080" protocol="tcp"/><port port="6000-6007" protocol="tcp"/><port port="9000" protocol="udp"/>
			<forward-port port="8000" protocol="tcp" to-port="80"/>
			<rule family="ipv4"><source address="10.0.0.0/8"/><port port="3306" protocol="tcp"/><accept/></rule>
			<rule family="ipv4"><source address="203.0.113.7"/><accept/></rule>
			<rule family="ipv4"><port port="27017" protocol="tcp"/><accept/></rule>
			<rule family="ipv4"><port port="7000" protocol="tcp"/><drop/></rule></zone>`}, without(80, 443, 8080, 6003, 8000, 27017)},
		{"a zone for private networks, and Docker's", map[string]string{
			"etc/firewalld/zones/internal.xml": `<zone><service name="postgresql"/><source address="10.1.0.0/16"/></zone>`,
			"etc/firewalld/zones/docker.xml":   `<zone target="ACCEPT"><interface name="docker0"/><interface name="br-1f"/></zone>`}, rest},
		{"another card's zone", map[string]string{"etc/firewalld/zones/dmz.xml": `<zone><service name="postgresql"/><interface name="eth1"/></zone>`}, without(5432)},
		{"a zone nobody says who is in", map[string]string{"etc/firewalld/zones/work.xml": `<zone><port port="6379" protocol="tcp"/></zone>`}, without(6379)},
		{"the default zone trusts all", map[string]string{"etc/firewalld/firewalld.conf": "DefaultZone=trusted\n"}, nil},
		{"accepts all of TCP", map[string]string{public: `<zone><protocol value="tcp"/></zone>`}, nil},
		{"a rule that accepts everybody", map[string]string{public: `<zone><rule><accept/></rule></zone>`}, nil},
		{"a service that isn't known", map[string]string{public: `<zone><service name="ours"/></zone>`}, nil},
		{"rules past the zones", map[string]string{"etc/firewalld/direct.xml": `<direct/>`}, nil},
		{"policies of their own", map[string]string{"etc/firewalld/policies/x.xml": `<policy/>`}, nil},
		{"a file that is broken", map[string]string{public: `<zone><port`}, nil},
	} {
		if got := closed(ReadGate(tree(zoneFiles(c.files)), &Firewall{On: true, Tool: "firewalld"})); !slices.Equal(got, c.want) {
			t.Errorf("%s: closed %v, want %v", c.name, got, c.want)
		}
	}
}

// With WATCHLOG_FIREWALL_FILES, the gate reads a machine's real files: "ufw:/folder" or
// "firewalld:/folder"; it prints what it calls closed.
func TestGateOnRealFiles(t *testing.T) {
	tool, dir, ok := strings.Cut(os.Getenv("WATCHLOG_FIREWALL_FILES"), ":")
	if !ok {
		t.Skip("WATCHLOG_FIREWALL_FILES isn't set")
	}
	t.Log(tool, closed(ReadGate(os.DirFS(dir), &Firewall{On: true, Tool: tool})))
}
