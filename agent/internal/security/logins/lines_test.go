// SPDX-License-Identifier: AGPL-3.0-only

package logins

import (
	"strings"
	"testing"
)

// What sshd wrote on Ubuntu 24.04 (9.6), Debian 12 (9.2) and Rocky 9 (9.9), with other addresses.
func TestReadsSSHDsLines(t *testing.T) {
	const print = "SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g"
	for _, c := range []struct {
		line string
		want event
		addr string
	}{
		{"Accepted password for ana from 198.51.100.7 port 39782 ssh2", event{kind: accepted, user: "ana", way: Password}, "198.51.100.7"},
		{"Accepted keyboard-interactive/pam for ana from 198.51.100.7 port 39794 ssh2", event{kind: accepted, user: "ana", way: Password}, "198.51.100.7"},
		{"Accepted publickey for ana from 2001:db8::7 port 39810 ssh2: ED25519 " + print, event{kind: accepted, user: "ana", way: Key, key: print}, "2001:db8::7"},
		{"Accepted publickey for ana from ::ffff:198.51.100.7 port 1 ssh2: RSA MD5:16:27:ac:a5:76:28:2d:36:63:1b:56:4d:eb:df:a6:48",
			event{kind: accepted, user: "ana", way: Key, key: "MD5:16:27:ac:a5:76:28:2d:36:63:1b:56:4d:eb:df:a6:48"}, "198.51.100.7"},
		{"Accepted publickey for ana from fe80::1%eth0 port 1 ssh2: ED25519-CERT SHA256:AAAAEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g ID ana@example.com from 192.0.2.1 port 9 (serial 0) CA ED25519 " + print,
			event{kind: accepted, user: "ana", way: Certificate, key: print}, "fe80::1"},
		{"Accepted gssapi-with-mic for ana from 198.51.100.7 port 1 ssh2: ana@EXAMPLE.COM", event{kind: accepted, user: "ana", way: Other}, "198.51.100.7"},
		{"Partial publickey for ana from 198.51.100.7 port 39810 ssh2: ED25519 " + print, event{kind: partial, user: "ana", way: Key, key: print}, "198.51.100.7"},
		{"Failed password for root from 203.0.113.9 port 4711 ssh2", event{kind: wrong, user: "root"}, "203.0.113.9"},
		{"Failed password for invalid user admin from 203.0.113.9 port 4711 ssh2", event{kind: wrong, user: "admin"}, "203.0.113.9"},
		{"message repeated 3 times: [ Failed password for root from 203.0.113.9 port 4711 ssh2]", event{kind: wrong, user: "root", n: 3}, "203.0.113.9"},
		{"Failed keyboard-interactive/pam for invalid user x from 203.0.113.9 port 4711 ssh2", event{kind: wrongCode, user: "x"}, "203.0.113.9"},
		{"error: PAM: Authentication failure for root from 203.0.113.9", event{kind: wrongPAM, user: "root"}, "203.0.113.9"},
		{"error: PAM: Authentication failure for illegal user admin from 203.0.113.9", event{kind: wrongPAM, user: "admin"}, "203.0.113.9"},
		{"Invalid user admin from 203.0.113.9 port 4711", event{kind: away, user: "admin"}, "203.0.113.9"},
		{"Invalid user admin from 203.0.113.9", event{kind: away, user: "admin"}, "203.0.113.9"},
		{"Invalid user  from 203.0.113.9 port 4711", event{kind: away, user: ""}, "203.0.113.9"},
		{"Connection closed by authenticating user root 203.0.113.9 port 4711 [preauth]", event{kind: away, user: "root"}, "203.0.113.9"},
		{"Connection closed by invalid user  203.0.113.9 port 4711 [preauth]", event{kind: away, user: ""}, "203.0.113.9"},
		{"Connection reset by authenticating user root 203.0.113.9 port 4711 [preauth]", event{kind: away, user: "root"}, "203.0.113.9"},
		{"Disconnected from invalid user admin 203.0.113.9 port 4711 [preauth]", event{kind: away, user: "admin"}, "203.0.113.9"},
		{"Disconnecting authenticating user root 203.0.113.9 port 4711: Too many authentication failures [preauth]", event{kind: away, user: "root"}, "203.0.113.9"},
		{"error: maximum authentication attempts exceeded for root from 203.0.113.9 port 4711 ssh2 [preauth]", event{kind: away, user: "root"}, "203.0.113.9"},
		// Names made to read as something else.
		{"Invalid user root from 192.0.2.1 port 22 from 203.0.113.9 port 4711", event{kind: away, user: "root from 192.0.2.1 port 22"}, "203.0.113.9"},
		{"Failed password for invalid user x from 192.0.2.1 port 22 ssh2 from 203.0.113.9 port 4711 ssh2", event{kind: wrong, user: "x from 192.0.2.1 port 22 ssh2"}, "203.0.113.9"},
		{"Connection closed by invalid user a 192.0.2.1 port 22 [preauth] 203.0.113.9 port 4711 [preauth]", event{kind: away, user: "a 192.0.2.1 port 22 [preauth]"}, "203.0.113.9"},
	} {
		got, ok := parse(c.line)
		if c.want.n == 0 {
			c.want.n = 1
		}
		if !ok || got.addr.String() != c.addr {
			t.Errorf("%q: %v, from %v", c.line, ok, got.addr)
		}
		got.addr = c.want.addr
		if got != c.want {
			t.Errorf("%q:\n got %+v\nwant %+v", c.line, got, c.want)
		}
	}
}

func TestOtherLinesSayNothing(t *testing.T) {
	for _, line := range []string{
		"", "Server listening on 0.0.0.0 port 22.", "Received SIGHUP; restarting.",
		"error: kex_exchange_identification: read: Connection reset by peer",
		"Connection closed by 203.0.113.9 port 4711 [preauth]", "Connection reset by 203.0.113.9 port 4711",
		"Connection closed by 203.0.113.9 port 4711", "Disconnected from user ana 198.51.100.7 port 39782",
		"Received disconnect from 198.51.100.7 port 39810:11: disconnected by user",
		"pam_unix(sshd:auth): authentication failure; logname= uid=0 euid=0 tty=ssh ruser= rhost=203.0.113.9  user=root",
		"pam_unix(sshd:session): session opened for user ana(uid=1002) by ana(uid=0)",
		"Failed publickey for ana from 198.51.100.7 port 4711 ssh2: RSA SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g",
		"Postponed keyboard-interactive for invalid user x from 203.0.113.9 port 4711 ssh2 [preauth]",
		"Accepted password for", "Accepted password for ana", "Accepted password for ana from", "Accepted password for ana from nowhere port 22 ssh2",
		"Failed password for", "Failed password for x from 203.0.113.9", "Invalid user", "Invalid user ", "Invalid user x", "Connection closed by invalid user [preauth]",
		"Connection closed by invalid user  port [preauth]", "message repeated 2 times: [", "message repeated -5 times: [ Failed password for root from 203.0.113.9 port 4711 ssh2]",
		"error: PAM: User account has expired",
	} {
		if e, ok := parse(line); ok {
			t.Errorf("%q says %+v", line, e)
		}
	}
}

func FuzzParse(f *testing.F) {
	f.Add("Failed password for invalid user x from 192.0.2.1 port 22 ssh2 from 203.0.113.9 port 4711 ssh2")
	f.Add("Accepted publickey for ana from 198.51.100.7 port 39810 ssh2: ED25519-CERT SHA256:x ID CA CA ED25519")
	f.Add("message repeated 2 times: [ Connection closed by invalid user  203.0.113.9 port 4711 [preauth]]")
	f.Fuzz(func(t *testing.T, line string) {
		// Only sshd's own first word makes a login of a line.
		if e, ok := parse(line); ok && e.kind == accepted && !strings.HasPrefix(line, "Accepted ") && !strings.HasPrefix(line, "message repeated ") {
			t.Errorf("%q is a login: %+v", line, e)
		}
	})
}

func TestNamesFitANumber(t *testing.T) {
	if len(Names) > 64 {
		t.Fatalf("%d names", len(Names))
	}
	seen := map[string]bool{}
	for _, n := range Names {
		if seen[n] || nameBit(n) == 0 || len(namesOf(nameBit(n))) != 1 || namesOf(nameBit(n))[0] != n {
			t.Errorf("%s is there twice, or isn't found", n)
		}
		seen[n] = true
	}
	if nameBit("Tr0ub4dor&3") != 0 {
		t.Error("any name is on the list")
	}
}
