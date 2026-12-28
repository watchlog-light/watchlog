// SPDX-License-Identifier: AGPL-3.0-only

package logins

import (
	"net/netip"
	"regexp"
	"strconv"
	"strings"
)

// The ways in.
const (
	Password    = "password"
	Key         = "key"
	Certificate = "certificate"
	Other       = "other"
)

type kind int

const (
	accepted kind = iota + 1
	// partial: the first of two proofs was right (a key, then a code).
	partial
	// wrong: a password was.
	wrong
	// wrongPAM and wrongCode are the two lines one wrong answer to PAM's question can give.
	wrongPAM
	wrongCode
	// away: turned away before a password was tried, or after.
	away
)

// event is what one of sshd's lines says.
type event struct {
	kind kind
	user string
	addr netip.Addr
	way  string
	key  string
	n    int
}

// parse reads one line of sshd. Whoever knocks chooses the user's name, and people type passwords
// there: a name is only ever what stands between sshd's own words, which are looked for at both
// ends of the line, so that a name like "root from 192.0.2.1 port 22 ssh2" says nothing else.
func parse(m string) (event, bool) {
	e := event{n: 1}
	// rsyslog writes equal lines once: "message repeated 2 times: [ Failed password … ssh2]".
	if rest, ok := strings.CutPrefix(m, "message repeated "); ok {
		num, line, ok := strings.Cut(rest, " times: [ ")
		n, err := strconv.Atoi(num)
		if !ok || err != nil || n < 1 || n > 10_000 {
			return e, false
		}
		e.n, m = n, strings.TrimSuffix(line, "]")
	}
	switch {
	case strings.HasPrefix(m, "Accepted "), strings.HasPrefix(m, "Partial "):
		return e.in(m)
	case strings.HasPrefix(m, "Failed "):
		way, rest, ok := strings.Cut(m[len("Failed "):], " for ")
		if !ok {
			return e, false
		}
		switch way {
		case "password":
			e.kind = wrong
		case "keyboard-interactive/pam", "keyboard-interactive":
			e.kind = wrongCode
		default:
			return e, false // a key that didn't fit: the next one may
		}
		return e.from(strings.TrimPrefix(rest, "invalid user "), true)
	case strings.HasPrefix(m, "error: PAM: "):
		// "Authentication failure for illegal user x from …", and an account's other refusals.
		_, rest, ok := strings.Cut(m, " for ")
		if !ok {
			return e, false
		}
		e.kind = wrongPAM
		return e.from(strings.TrimPrefix(rest, "illegal user "), false)
	case strings.HasPrefix(m, "Invalid user "):
		e.kind = away
		return e.from(m[len("Invalid user "):], strings.Contains(m, " port "))
	case strings.HasPrefix(m, "error: maximum authentication attempts exceeded for "), strings.HasPrefix(m, "maximum authentication attempts exceeded for "):
		_, rest, _ := strings.Cut(m, " exceeded for ")
		e.kind = away
		return e.from(strings.TrimPrefix(rest, "invalid user "), true)
	}
	for _, how := range []string{"Connection closed by ", "Connection reset by ", "Disconnected from ", "Disconnecting "} {
		rest, ok := strings.CutPrefix(m, how)
		if !ok {
			continue
		}
		// Without "user" nobody said a name: a scanner, a health check.
		name, ok := strings.CutPrefix(rest, "authenticating user ")
		if !ok {
			name, ok = strings.CutPrefix(rest, "invalid user ")
		}
		if !ok || !strings.HasSuffix(m, " [preauth]") {
			return e, false
		}
		name = strings.TrimSuffix(name, " [preauth]")
		if how == "Disconnecting " { // "… port 22: Too many authentication failures"
			if i := strings.LastIndex(name, ": "); i > 0 {
				name = name[:i]
			}
		}
		e.kind = away
		return e.closed(name)
	}
	return e, false
}

// in reads "Accepted publickey for deploy from 198.51.100.7 port 4711 ssh2: ED25519 SHA256:…".
// The name is one of the machine's accounts, so the line is read from its start; what follows can
// be a certificate's own text.
func (e event) in(m string) (event, bool) {
	e.kind = accepted
	if strings.HasPrefix(m, "Partial ") {
		e.kind = partial
	}
	_, m, _ = strings.Cut(m, " ")
	way, rest, ok := strings.Cut(m, " for ")
	if !ok {
		return e, false
	}
	user, rest, ok := strings.Cut(rest, " from ")
	if !ok || user == "" || len(user) > 64 {
		return e, false
	}
	e.user = user
	addr, rest, _ := strings.Cut(rest, " port ")
	if e.addr, ok = address(addr); !ok {
		return e, false
	}
	_, proof, _ := strings.Cut(rest, ": ")
	words := strings.Fields(proof)
	switch way {
	case "publickey":
		e.way = Key
		if len(words) >= 2 {
			e.key = fingerprint(words[1])
			if strings.HasSuffix(words[0], "-CERT") {
				// A certificate's own key changes with each one; who signed it doesn't.
				e.way, e.key = Certificate, ""
				if i := strings.LastIndex(proof, " CA "); i >= 0 {
					if ca := strings.Fields(proof[i+4:]); len(ca) >= 2 {
						e.key = fingerprint(ca[1])
					}
				}
			}
		}
	case "password", "none", "keyboard-interactive/pam", "keyboard-interactive":
		e.way = Password
	default:
		e.way = Other
	}
	return e, true
}

// from reads "<name> from <address> port <n> ssh2", from its end.
func (e event) from(s string, port bool) (event, bool) {
	i := strings.LastIndex(s, " from ")
	if i < 0 {
		return e, false
	}
	e.user = s[:i]
	rest := strings.Fields(s[i+len(" from "):])
	if len(rest) == 0 || port && (len(rest) < 3 || rest[1] != "port") {
		return e, false
	}
	var ok bool
	e.addr, ok = address(rest[0])
	return e, ok
}

// closed reads "<name> <address> port <n>", from its end.
func (e event) closed(s string) (event, bool) {
	i := strings.LastIndex(s, " port ")
	if i < 0 {
		return e, false
	}
	j := strings.LastIndexByte(s[:i], ' ')
	if j < 0 {
		return e, false
	}
	var ok bool
	e.user = s[:j]
	e.addr, ok = address(s[j+1 : i])
	return e, ok
}

func address(s string) (netip.Addr, bool) {
	a, err := netip.ParseAddr(s)
	if err != nil {
		return a, false
	}
	return a.Unmap().WithZone(""), true
}

var printRe = regexp.MustCompile(`^(SHA256:[A-Za-z0-9+/]{43}=?|(MD5:)?([0-9a-f]{2}:){15}[0-9a-f]{2})$`)

// fingerprint is a key's, or "" for anything that doesn't look like one.
func fingerprint(s string) string {
	if printRe.MatchString(s) {
		return s
	}
	return ""
}
