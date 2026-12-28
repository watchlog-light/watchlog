// SPDX-License-Identifier: AGPL-3.0-only

package logins

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/canary"
)

var noon = time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

// machine is a server whose sshd writes to a log file, and a clock.
type machine struct {
	*Watch
	t   testing.TB
	log string
	at  time.Time
}

func newMachine(t testing.TB) *machine {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "var/log"), 0o755); err != nil {
		t.Fatal(err)
	}
	m := &machine{t: t, log: filepath.Join(root, "var/log/auth.log"), at: noon}
	m.Watch = &Watch{Node: "web-1", Root: root, Now: func() time.Time { return m.at }}
	m.write()
	return m
}

// write adds sshd's lines, all of one connection (pid), now.
func (m *machine) write(lines ...string) { m.conn(4000+len(lines), lines...) }

func (m *machine) conn(pid int, lines ...string) {
	m.t.Helper()
	f, err := os.OpenFile(m.log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		m.t.Fatal(err)
	}
	for _, l := range lines {
		if _, err := fmt.Fprintf(f, "%s web-1 sshd[%d]: %s\n", m.at.Format(time.RFC3339Nano), pid, l); err != nil {
			m.t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		m.t.Fatal(err)
	}
}

func (m *machine) pass(d time.Duration) { m.at = m.at.Add(d) }

func (m *machine) logins() []Login {
	m.t.Helper()
	l, state := m.Logins()
	if state != stateOK {
		m.t.Fatalf("the log can't be read: %s", state)
	}
	return l
}

func (m *machine) tries() *Tries {
	m.t.Helper()
	t := m.Tries()
	if t == nil {
		m.t.Fatal("no tries")
	}
	return t
}

func total(t *Tries) int {
	n := 0
	for _, h := range t.Hours {
		n += h
	}
	return n
}

func wrongs(m *machine, addr string, n int) {
	for i := range n {
		m.conn(100_000+i, fmt.Sprintf("Failed password for root from %s port %d ssh2", addr, 1000+i))
		m.pass(time.Second)
	}
}

func TestAConnectionIsOneTryAndOneMoreForEachWrongPassword(t *testing.T) {
	m := newMachine(t)
	m.conn(1, "Connection closed by authenticating user root 203.0.113.1 port 1 [preauth]") // a key that didn't fit
	m.conn(2, "Invalid user admin from 203.0.113.2 port 2", "Failed password for invalid user admin from 203.0.113.2 port 2 ssh2",
		"Failed password for invalid user admin from 203.0.113.2 port 2 ssh2", "Connection closed by invalid user admin 203.0.113.2 port 2 [preauth]")
	// PAM says one wrong answer twice for a name that isn't there.
	m.conn(3, "Invalid user x from 203.0.113.3 port 3", "error: PAM: Authentication failure for illegal user x from 203.0.113.3",
		"Failed keyboard-interactive/pam for invalid user x from 203.0.113.3 port 3 ssh2", "Connection closed by invalid user x 203.0.113.3 port 3 [preauth]")
	m.conn(4, "message repeated 4 times: [ Failed password for root from 203.0.113.4 port 4 ssh2]")
	got := m.tries()
	by := map[string]Who{}
	for _, w := range got.Who {
		by[w.Addr] = w
	}
	if by["203.0.113.1"].N != 1 || by["203.0.113.1"].Password || by["203.0.113.2"].N != 2 || !by["203.0.113.2"].Password || by["203.0.113.3"].N != 1 || by["203.0.113.4"].N != 4 {
		t.Errorf("%+v", got.Who)
	}
	if total(got) != 8 || got.Hours[23] != 8 {
		t.Errorf("hours %v", got.Hours)
	}
	if len(m.logins()) != 0 {
		t.Errorf("a login without one: %+v", m.logins())
	}
}

func TestLoginsAreToldOnceForEachWay(t *testing.T) {
	m := newMachine(t)
	const key = "SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g"
	for i := range 30 {
		m.conn(i, "Accepted publickey for deploy from 198.51.100.7 port 4711 ssh2: ED25519 "+key)
		m.pass(time.Minute)
	}
	m.conn(50, "Accepted password for deploy from 198.51.100.7 port 4711 ssh2")
	m.conn(51, "Partial publickey for ana from 198.51.100.8 port 4711 ssh2: ED25519 "+key, "Accepted keyboard-interactive/pam for ana from 198.51.100.8 port 4711 ssh2")
	got := m.logins()
	want := []Login{
		{User: "ana", Addr: "198.51.100.8", Way: Key, Key: key, First: noon.Add(30 * time.Minute).Unix(), Last: noon.Add(30 * time.Minute).Unix()},
		{User: "deploy", Addr: "198.51.100.7", Way: Password, First: noon.Add(30 * time.Minute).Unix(), Last: noon.Add(30 * time.Minute).Unix()},
		{User: "deploy", Addr: "198.51.100.7", Way: Key, Key: key, First: noon.Unix(), Last: noon.Add(20 * time.Minute).Unix()},
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
	m.pass(25 * time.Hour)
	if got := m.logins(); len(got) != 0 {
		t.Errorf("a day later: %+v", got)
	}
}

func TestALoginAfterManyWrongPasswords(t *testing.T) {
	m := newMachine(t)
	wrongs(m, "203.0.113.9", 57)
	m.conn(1, "Accepted password for admin from 203.0.113.9 port 1 ssh2")
	m.pass(time.Minute)
	m.conn(2, "Accepted password for admin from 203.0.113.9 port 2 ssh2") // and again
	wrongs(m, "203.0.113.10", 57)
	m.conn(3, "Accepted publickey for ana from 203.0.113.10 port 3 ssh2: ED25519 SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g") // somebody else behind that address
	wrongs(m, "203.0.113.11", 3)
	m.conn(4, "Accepted password for eva from 203.0.113.11 port 4 ssh2") // a typo or two
	wrongs(m, "203.0.113.12", 30)
	m.pass(25 * time.Hour)
	m.conn(5, "Accepted password for bob from 203.0.113.12 port 5 ssh2") // the day after
	m.at = m.at.Add(-25 * time.Hour)
	guessed, plain := 0, 0
	for _, l := range m.logins() {
		switch {
		case l.Wrong == 57 && l.User == "admin":
			guessed++
		case l.Wrong == 0:
			plain++
		default:
			t.Errorf("%+v", l)
		}
	}
	if guessed != 1 || plain != 4 {
		t.Errorf("%d after guessing, %d others: %+v", guessed, plain, m.logins())
	}
}

func TestAtMostTwentyAddressesAnHour(t *testing.T) {
	m := newMachine(t)
	told := map[string]bool{}
	for minute := range 60 {
		for i := range 20 {
			addr := fmt.Sprintf("198.18.%d.%d", minute, i)
			for n := range 1 + i%3 {
				m.conn(minute*1000+i*10+n, "Failed password for root from "+addr+" port 1 ssh2")
			}
		}
		if minute%2 == 0 {
			m.conn(900_000+minute, "Failed password for root from 203.0.113.9 port 1 ssh2")
		}
		got := m.tries()
		if len(got.Who) > MaxTold {
			t.Fatalf("%d at once", len(got.Who))
		}
		if len(got.Who)+got.Others != (minute+1)*20+1 {
			t.Fatalf("minute %d: %d told, %d others", minute, len(got.Who), got.Others)
		}
		for _, w := range got.Who {
			told[w.Addr] = true
		}
		m.pass(time.Minute)
	}
	if len(told) != MaxTold {
		t.Errorf("%d addresses left the machine in one hour", len(told))
	}
	if !told["203.0.113.9"] {
		t.Error("the most active one isn't among them")
	}
	if got := m.tries(); got.Others == 0 || got.Hour != noon.Add(time.Hour).Unix() || got.Hours[22] == 0 || got.Hours[23] != 0 {
		t.Errorf("the next hour: %+v", got)
	}
	m.pass(time.Hour)
	if got := m.tries(); len(got.Who) != 0 || got.Others != 0 || got.Hours[21] == 0 || total(got) == 0 {
		t.Errorf("an hour without any: %+v", got)
	}
}

// Whatever is typed as a name stays on the machine, unless it is one everybody tries.
func TestOnlyKnownNamesLeave(t *testing.T) {
	m := newMachine(t)
	m.conn(1, "Invalid user "+canary.Value+" from 203.0.113.9 port 1", "Failed password for invalid user "+canary.Value+" from 203.0.113.9 port 1 ssh2",
		"Connection closed by invalid user "+canary.Value+" 203.0.113.9 port 1 [preauth]")
	m.conn(2, "Failed password for eva from 203.0.113.9 port 1 ssh2", "Failed password for postgres from 203.0.113.9 port 1 ssh2",
		"Received disconnect from 203.0.113.9 port 1:11: "+canary.Value)
	got := m.tries()
	list, _ := m.Logins()
	b, err := json.Marshal([]any{got, list})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), canary.Value) || strings.Contains(string(b), "eva") {
		t.Errorf("a name left: %s", b)
	}
	if len(got.Who) != 1 || fmt.Sprint(got.Who[0].Names) != "[postgres]" || !got.Who[0].Other || got.Who[0].N != 3 {
		t.Errorf("%+v", got.Who)
	}
	if p := canary.In([]any{m.sources, m.conns, m.Watch.logins}); p != "" {
		t.Errorf("a name is kept in %s", p)
	}
}

// Lines that somebody with a shell wrote under sshd's name aren't believed: the journal says who
// wrote each. The file holds 20 of them (journal/testdata).
func TestForgedLinesInTheJournal(t *testing.T) {
	const machineID = "00112233445566778899aabbccddeeff"
	root := t.TempDir()
	dir := filepath.Join(root, "var/log/journal", machineID)
	for _, d := range []string{dir, filepath.Join(root, "etc")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "etc/machine-id"), []byte(machineID+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile("../../journal/testdata/new-2.journal.gz")
	if err != nil {
		t.Fatal(err)
	}
	z, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	if b, err = io.ReadAll(z); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "system.journal"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	w := &Watch{Node: "web-1", Root: root, Now: func() time.Time { return time.Unix(1_790_000_200, 0) }}
	list, state := w.Logins()
	if state != stateOK || len(list) != 20 {
		t.Fatalf("%s, %d logins", state, len(list))
	}
	for _, l := range list {
		if l.User != "deploy" || l.Way != Key {
			t.Errorf("%+v", l)
		}
	}
	if got := w.Tries(); total(got) != 20 {
		t.Errorf("%d tries", total(got))
	}
}

func TestOldLogFormatAndRotation(t *testing.T) {
	m := newMachine(t)
	line := func(at time.Time, msg string) string {
		return at.In(time.UTC).Format("Jan _2 15:04:05") + " web-1 sshd[77]: " + msg + "\n"
	}
	old := strings.Repeat(line(noon.Add(-30*time.Hour), "Failed password for root from 203.0.113.8 port 1 ssh2"), 5) +
		line(noon.Add(-time.Hour), "Accepted password for ana from 198.51.100.7 port 1 ssh2")
	if err := os.WriteFile(m.log, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := m.logins(); len(got) != 1 || got[0].First != noon.Add(-time.Hour).Unix() || total(m.tries()) != 0 {
		t.Errorf("%+v, %d tries", got, total(m.tries()))
	}
	m.pass(time.Minute)
	if err := os.Rename(m.log, m.log+".1"); err != nil {
		t.Fatal(err)
	}
	m.conn(78, "Failed password for root from 203.0.113.8 port 1 ssh2")
	if got := m.tries(); total(got) != 1 {
		t.Errorf("after logrotate: %+v", got)
	}
}

func TestNewYearsEve(t *testing.T) {
	now := time.Date(2027, 1, 1, 0, 5, 0, 0, time.UTC)
	if got := thisYear("Dec 31 23:59:58", now, time.UTC); !got.Equal(time.Date(2026, 12, 31, 23, 59, 58, 0, time.UTC)) {
		t.Errorf("%v", got)
	}
	if got := thisYear("Jan  1 00:04:00", now, time.UTC); !got.Equal(now.Add(-time.Minute)) {
		t.Errorf("%v", got)
	}
}

func TestLimitedAccountsAreNotLogins(t *testing.T) {
	m := newMachine(t)
	m.Limited = func(user, key string) bool { return user == "git" && key != "" }
	m.conn(1, "Accepted publickey for git from 198.51.100.7 port 1 ssh2: ED25519 SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g")
	m.conn(2, "Accepted password for git from 198.51.100.7 port 1 ssh2")
	if got := m.logins(); len(got) != 1 || got[0].Way != Password {
		t.Errorf("%+v", got)
	}
}

// The login behind a program is that of the sshd process above it.
func TestWhoseSessionItIs(t *testing.T) {
	m := newMachine(t)
	m.conn(5001, "Accepted publickey for ana from 192.0.2.9 port 4000 ssh2: ED25519 SHA256:abc")
	m.conn(5002, "Failed password for root from 198.51.100.7 port 4001 ssh2")
	m.logins()
	began := m.at
	if user, addr, ok := m.By([]uint32{77, 5001}, began); !ok || user != "ana" || addr != "192.0.2.9" {
		t.Errorf("%q %q %v", user, addr, ok)
	}
	if _, _, ok := m.By([]uint32{5002}, began); ok {
		t.Error("nobody was let in there")
	}
	// The number comes back for somebody else: who was let in later didn't start it.
	m.pass(time.Hour)
	m.conn(5001, "Accepted password for eva from 198.51.100.8 port 4002 ssh2")
	m.logins()
	if _, _, ok := m.By([]uint32{5001}, began); ok {
		t.Error("eva came an hour later")
	}
	if user, _, ok := m.By([]uint32{5001}, m.at.Add(8*time.Hour)); !ok || user != "eva" {
		t.Errorf("a session that lasts: %q %v", user, ok)
	}
	// One whose logins give no shell isn't one here either.
	m.Limited = func(user, _ string) bool { return user == "copies" }
	m.pass(time.Minute)
	m.conn(5001, "Accepted password for copies from 198.51.100.8 port 4003 ssh2")
	m.logins()
	if user, _, ok := m.By([]uint32{5001}, m.at); ok {
		t.Errorf("a copy's session is %q's", user)
	}
}

func TestNoLog(t *testing.T) {
	w := &Watch{Node: "web-1", Root: t.TempDir()}
	if _, state := w.Logins(); state != stateNoLog {
		t.Errorf("state %q", state)
	}
	if got := w.Tries(); got == nil || got.Looked != stateNoLog || total(got) != 0 {
		t.Errorf("%+v", got)
	}
}

func TestAFloodIsBounded(t *testing.T) {
	m := newMachine(t)
	m.tries()
	for i := range 30_000 {
		m.line(m.at, fmt.Sprint(i), fmt.Sprintf("Failed password for root from 10.%d.%d.%d port 1 ssh2", i>>16&255, i>>8&255, i&255))
		m.line(m.at, fmt.Sprint(i, "b"), fmt.Sprintf("Accepted password for u%d from 10.0.0.1 port 1 ssh2", i))
	}
	m.pass(time.Minute)
	got, _ := m.Logins()
	if len(got) != MaxLogins || len(m.sources) > maxSources || len(m.conns) > maxConns || len(m.Watch.logins) > maxKept {
		t.Errorf("%d logins, %d sources, %d connections, %d kept", len(got), len(m.sources), len(m.conns), len(m.Watch.logins))
	}
}

func BenchmarkLine(b *testing.B) {
	m := newMachine(b)
	m.tries()
	i := 0
	for b.Loop() {
		i++
		m.line(m.at, fmt.Sprint(i%5000), fmt.Sprintf("Failed password for invalid user admin%d from 10.0.%d.%d port 1 ssh2", i, i>>8&255, i&255))
	}
}
