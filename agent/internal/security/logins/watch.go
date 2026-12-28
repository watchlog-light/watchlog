// SPDX-License-Identifier: AGPL-3.0-only

// Package logins follows sshd's own lines about who logs in to the machine and who is turned away
// (SPEC §4.20, ADR-353). They are read on the machine, from systemd's journal or the log file that
// has them, and never sent. What is: the logins that worked (account, address, the key's
// fingerprint), and of the others how many there were, at most 20 addresses an hour and only the
// names everybody tries.
package logins

import (
	"errors"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/jobs"
	"github.com/watchlog-light/watchlog/agent/internal/journal"
	"github.com/watchlog-light/watchlog/agent/internal/nginxlog/tail"
)

const (
	// MaxLogins bounds the logins of a report, the newest first.
	MaxLogins = 100
	// MaxTold is how many addresses of guessers leave the machine in one hour of the clock, and how
	// many are told at once.
	MaxTold = 20

	day        = 24 * time.Hour
	maxSources = 10_000
	maxKept    = 1000
	maxConns   = 10_000
	// firstLines are read at the start, moreLines at each look after it.
	firstLines, moreLines = 200_000, 20_000
	// atMost is how often the log is read; the report and the tries ask for it each on their own.
	atMost = 5 * time.Second
)

// Login is one that worked. Equal ones (the account, the address, the way and the key) are one.
type Login struct {
	User string `json:"user"`
	Addr string `json:"addr"`
	// Way is "password", "key", "certificate" or "other"; Key is the key's fingerprint, a
	// certificate's signer's.
	Way string `json:"way"`
	Key string `json:"key,omitempty"`
	// First and Last are Unix seconds; a Last after First is rounded down to ten minutes, except
	// after wrong passwords.
	First int64 `json:"first"`
	Last  int64 `json:"last"`
	// Wrong is how many wrong passwords came from this address in the day before First, since the
	// last login from there that worked. Only told from enoughWrong on.
	Wrong int `json:"wrong,omitempty"`
}

// enoughWrong is from how many wrong passwords on a login after them is told apart from others.
const enoughWrong = 10

// Tries is who was turned away: sent once a minute while it changes.
type Tries struct {
	Source string `json:"source"` // always "security-tries"
	Node   string `json:"node"`
	V      int    `json:"v"`
	// Looked is "ok", or why the log can't be read; everything else is empty then.
	Looked string `json:"looked"`
	// Hours are how many tries each of the last 24 hours of the clock had, the newest last; that
	// one began at Hour (Unix seconds).
	Hour  int64 `json:"hour"`
	Hours []int `json:"hours"`
	// Who are the addresses of the last hour that are told; Others is how many aren't.
	Who    []Who `json:"who"`
	Others int   `json:"others"`
}

// Who is one address that was turned away.
type Who struct {
	Addr string `json:"addr"`
	// N is how many tries in the last 24 hours; Last is when the last one was.
	N    int   `json:"n"`
	Last int64 `json:"last"`
	// Names are those of Names it tried; Other says that it tried another one too.
	Names []string `json:"names"`
	Other bool     `json:"other,omitempty"`
	// Password is true when a password was wrong, not only a name or a key.
	Password bool `json:"password,omitempty"`
}

// Watch reads the log.
type Watch struct {
	Node string
	// Root is the machine's root folder.
	Root string
	// Limited says that an account's logins can only run one command (git, SFTP), so that it isn't
	// somebody on the machine; nil when it isn't known. key is the fingerprint, "" for a password.
	Limited func(user, key string) bool
	Now     func() time.Time

	mu      sync.Mutex
	journal *journal.Follower
	file    *tail.Tail
	zone    *time.Location
	readAt  time.Time
	state   string
	none    bool // there is no journal
	logins  map[loginID]*Login
	conns   map[string]*conn
	sources map[netip.Addr]*source
	hours   [24]hourCount
	told    int   // new addresses told in the hour toldIn
	toldIn  int64 // an hour of the clock
	// sshd are the processes of sshd that let somebody in, for By.
	sshd map[string]entry
}

type entry struct {
	user, addr string
	at         time.Time
}

type loginID struct {
	user, way, key string
	addr           netip.Addr
	guessed        bool
}

// conn is one connection: one process of sshd.
type conn struct {
	at time.Time
	// passwords, pam and codes are its wrong ones by the line that says so; bad and tried are how
	// many of them are counted, as wrong passwords and as tries.
	passwords, pam, codes, bad, tried int
	// partial is true once a key was the first of two proofs.
	partial bool
	key     string
}

// source is an address that was turned away.
type source struct {
	hours []hourCount // by hour, the newest last
	last  time.Time
	names uint64
	// other: it tried a name that isn't one of Names; pass: a password was wrong; told: it may
	// leave the machine.
	other, pass, told bool
}

type hourCount struct {
	hour         int64 // Unix hours
	tries, wrong int
}

// at is the count of an hour.
func (s *source) at(hour int64) *hourCount {
	i := len(s.hours)
	for i > 0 && s.hours[i-1].hour > hour {
		i--
	}
	if i == 0 || s.hours[i-1].hour != hour {
		s.hours = slices.Insert(s.hours, i, hourCount{hour: hour})
		i++
	}
	return &s.hours[i-1]
}

// day adds up the last 24 hours before hour.
func (s *source) day(hour int64) (tries, wrong int) {
	s.hours = slices.DeleteFunc(s.hours, func(h hourCount) bool { return h.hour <= hour-24 })
	for _, h := range s.hours {
		tries, wrong = tries+h.tries, wrong+h.wrong
	}
	return tries, wrong
}

// Whether the log can be read, in the report's words (security.Report.Looked).
const (
	stateOK      = "ok"
	stateDenied  = "denied"
	stateWaiting = "waiting"
	stateNoLog   = "no-log"
)

func (w *Watch) now() time.Time {
	if w.Now != nil {
		return w.Now()
	}
	return time.Now()
}

// Logins are the logins of the last 24 hours, and whether the log could be read.
func (w *Watch) Logins() ([]Login, string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.read()
	out := []Login{}
	for _, l := range w.logins {
		out = append(out, *l)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.First != b.First {
			return a.First > b.First
		}
		return a.User+a.Addr+a.Way+a.Key < b.User+b.Addr+b.Way+b.Key
	})
	return out[:min(len(out), MaxLogins)], w.state
}

// Tries are the last day's tries; nil while the log is read for the first time.
func (w *Watch) Tries() *Tries {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := w.read()
	if w.state == stateWaiting {
		return nil
	}
	hour := now.Unix() / 3600
	t := &Tries{Source: "security-tries", Node: w.Node, V: 1, Looked: w.state, Hour: hour * 3600, Hours: make([]int, len(w.hours)), Who: []Who{}}
	for _, h := range w.hours {
		if ago := hour - h.hour; ago >= 0 && ago < int64(len(t.Hours)) {
			t.Hours[len(t.Hours)-1-int(ago)] = h.tries
		}
	}
	type found struct {
		addr netip.Addr
		*source
		n int
	}
	var all []found
	for a, s := range w.sources {
		if now.Sub(s.last) >= time.Hour {
			s.told = false
			continue
		}
		n, _ := s.day(hour)
		all = append(all, found{a, s, n})
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].n != all[j].n {
			return all[i].n > all[j].n
		}
		return all[i].addr.Less(all[j].addr)
	})
	w.tell(now, len(all), func(i int) *source { return all[i].source })
	for _, f := range all {
		if f.told {
			t.Who = append(t.Who, Who{Addr: f.addr.String(), N: f.n, Last: f.last.Unix(), Names: namesOf(f.names), Other: f.other, Password: f.pass})
		}
	}
	sort.SliceStable(t.Who, func(i, j int) bool { return t.Who[i].Last > t.Who[j].Last })
	t.Who = t.Who[:min(len(t.Who), MaxTold)]
	t.Others = len(all) - len(t.Who)
	return t
}

// Journal is when the journal's oldest line was written: zero without one. known is false when it
// can't be told, because the files are there and can't be read.
func (w *Watch) Journal() (oldest time.Time, known bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.read()
	return w.journal.Oldest(), w.journal.Found() || w.none
}

// tell chooses which addresses may leave the machine, the most active first: five at the start of
// an hour of the clock and fifteen more over it, so never more than MaxTold in one.
func (w *Watch) tell(now time.Time, n int, at func(int) *source) {
	if hour := now.Unix() / 3600; hour != w.toldIn {
		w.toldIn, w.told = hour, 0
	}
	room := min(MaxTold, 5+int(now.Unix()%3600)/225) - w.told
	for i := 0; i < n && room > 0; i++ {
		if s := at(i); !s.told {
			s.told = true
			w.told++
			room--
		}
	}
}

// read takes in what is new in the log.
func (w *Watch) read() time.Time {
	now := w.now()
	if !w.readAt.IsZero() && now.Sub(w.readAt) < atMost {
		return now
	}
	most := moreLines
	if w.readAt.IsZero() {
		w.logins, w.conns, w.sources = map[loginID]*Login{}, map[string]*conn{}, map[netip.Addr]*source{}
		w.journal = &journal.Follower{Root: w.Root, Programs: programs}
		w.state, most = stateWaiting, firstLines
	}
	w.readAt = now
	since := now.Add(-day)
	more, err := w.journal.Next(since, most, func(l journal.Line) {
		// The kernel says who wrote a line. Anybody with a shell can write one under sshd's name.
		if l.UID == "0" && (l.Comm == "" || strings.HasPrefix(l.Comm, "sshd")) {
			w.line(l.At, l.PID, l.Message)
		}
	})
	w.none = errors.Is(err, fs.ErrNotExist)
	switch {
	case !w.journal.Found():
		w.state = w.readFile(now, since, errors.Is(err, fs.ErrPermission))
	case !more:
		w.state = stateOK // and from then on: a flood of lines is only read a little later
	}
	w.trim(now)
	return now
}

// trim forgets what is too old or too much.
func (w *Watch) trim(now time.Time) {
	for id, c := range w.conns {
		if now.Sub(c.at) > time.Hour {
			delete(w.conns, id)
		}
	}
	for a, s := range w.sources {
		if now.Sub(s.last) >= day {
			delete(w.sources, a)
		}
	}
	for id, l := range w.logins {
		if now.Sub(time.Unix(l.Last, 0)) > day+10*time.Minute {
			delete(w.logins, id)
		}
	}
	oldest(w.conns, maxConns, func(c *conn) int64 { return c.at.Unix() })
	oldest(w.sources, maxSources, func(s *source) int64 { return s.last.Unix() })
	oldest(w.logins, maxKept, func(l *Login) int64 { return l.Last })
}

// oldest forgets the oldest of m when there are more than most, and a tenth more.
func oldest[K comparable, V any](m map[K]V, most int, at func(V) int64) {
	if len(m) <= most {
		return
	}
	times := make([]int64, 0, len(m))
	for _, v := range m {
		times = append(times, at(v))
	}
	slices.Sort(times)
	limit := times[len(m)-most+most/10]
	for k, v := range m {
		if at(v) < limit || len(m) > most && at(v) == limit {
			delete(m, k)
		}
	}
}

// programs are the names sshd writes under: one for each of its parts since OpenSSH 9.8.
var programs = []string{"sshd", "sshd-session", "sshd-auth"}

// files have sshd's lines where the journal hasn't.
var files = []string{"var/log/auth.log", "var/log/secure", "var/log/messages"}

var (
	oldLine = regexp.MustCompile(`^([A-Z][a-z]{2} [ 0-9]\d \d\d:\d\d:\d\d) \S+ sshd(?:-session|-auth)?\[(\d+)\]: (.*)$`)
	newLine = regexp.MustCompile(`^(\d{4}-\d\d-\d\dT\S+) \S+ sshd(?:-session|-auth)?\[(\d+)\]: (.*)$`)
)

// readFile reads the log file. Its lines don't say who wrote them.
func (w *Watch) readFile(now, since time.Time, denied bool) string {
	if w.file == nil {
		for _, f := range files {
			p := filepath.Join(w.Root, f)
			fd, err := os.Open(p) //nolint:gosec // one of three fixed files
			if err != nil {
				denied = denied || errors.Is(err, fs.ErrPermission)
				continue
			}
			_ = fd.Close()
			w.file, w.zone = tail.Open(p, nil, tail.Options{Back: 32 << 20, MaxLine: 4096}), jobs.HostLocation(os.DirFS(w.Root))
			break
		}
		if w.file == nil {
			if denied {
				return stateDenied
			}
			return stateNoLog
		}
	}
	_, err := w.file.Read(64<<20, func(b []byte) {
		s := string(b)
		var at time.Time
		m := newLine.FindStringSubmatch(s)
		if m != nil {
			at, _ = time.Parse(time.RFC3339Nano, m[1])
		} else if m = oldLine.FindStringSubmatch(s); m != nil {
			at = thisYear(m[1], now, w.zone)
		}
		if !at.IsZero() && at.After(since) {
			w.line(at, m[2], m[3])
		}
	})
	if err != nil {
		return stateDenied
	}
	return stateOK
}

// thisYear is the time of a line that doesn't say its year.
func thisYear(s string, now time.Time, zone *time.Location) time.Time {
	t, err := time.ParseInLocation("Jan _2 15:04:05", s, zone)
	if err != nil {
		return time.Time{}
	}
	t = time.Date(now.In(zone).Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, zone)
	if t.After(now.Add(day)) {
		t = t.AddDate(-1, 0, 0)
	}
	return t
}

// line takes one of sshd's lines.
func (w *Watch) line(at time.Time, pid, msg string) {
	e, ok := parse(msg)
	if !ok {
		return
	}
	c := w.conns[pid]
	if c == nil || at.Sub(c.at) > time.Hour {
		c = &conn{}
		w.conns[pid] = c
	}
	c.at = at
	switch e.kind {
	case accepted:
		if c.partial && e.way == Password {
			e.way, e.key = Key, c.key // a key and then a code
		}
		w.in(at, pid, e)
		delete(w.conns, pid)
		return
	case partial:
		c.partial, c.key = true, e.key
		return
	case wrong:
		c.passwords += e.n
	case wrongPAM:
		c.pam += e.n
	case wrongCode:
		c.codes += e.n
	case away:
	}
	w.away(at, e, c)
}

// in is a login that worked.
func (w *Watch) in(at time.Time, pid string, e event) {
	n := 0
	if s := w.sources[e.addr]; s != nil {
		_, n = s.day(at.Unix() / 3600)
		for i := range s.hours {
			s.hours[i].wrong = 0
		}
	}
	if w.Limited != nil && w.Limited(e.user, e.key) {
		delete(w.sshd, pid)
		return
	}
	if w.sshd == nil || len(w.sshd) > 5000 {
		w.sshd = map[string]entry{}
	}
	w.sshd[pid] = entry{user: e.user, addr: e.addr.String(), at: at}
	// Whoever guesses finds a password. A key that works from the same address is somebody else's.
	if n < enoughWrong || e.way != Password {
		n = 0
	}
	id := loginID{user: e.user, way: e.way, key: e.key, addr: e.addr, guessed: n > 0}
	l := w.logins[id]
	if l == nil {
		l = &Login{User: e.user, Addr: e.addr.String(), Way: e.way, Key: e.key, First: at.Unix(), Wrong: n}
		w.logins[id] = l
	}
	last := at.Unix()
	if l.Wrong == 0 {
		last -= last % 600
	}
	l.Last = max(l.Last, l.First, last)
}

// By is the login that one of these processes of sshd, running at that time, let in. A number that
// comes back belongs to the last one, which said so in the log too.
func (w *Watch) By(pids []uint32, at time.Time) (user, addr string, ok bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, pid := range pids {
		if e, there := w.sshd[strconv.FormatUint(uint64(pid), 10)]; there && !e.at.After(at.Add(2*time.Minute)) {
			return e.user, e.addr, true
		}
	}
	return "", "", false
}

// away is somebody who was turned away: one try for a connection, and one more for each wrong
// password after its first.
func (w *Watch) away(at time.Time, e event, c *conn) {
	hour := at.Unix() / 3600
	s := w.sources[e.addr]
	if s == nil {
		s = &source{}
		w.sources[e.addr] = s
	}
	h := s.at(hour)
	bad := c.passwords + max(c.pam, c.codes)
	tried := max(1, bad)
	h.wrong += bad - c.bad
	h.tries += tried - c.tried
	if all := &w.hours[hour%int64(len(w.hours))]; all.hour < hour {
		*all = hourCount{hour: hour, tries: tried - c.tried}
	} else if all.hour == hour {
		all.tries += tried - c.tried
	}
	c.bad, c.tried = bad, tried
	s.pass = s.pass || bad > 0
	if at.After(s.last) {
		s.last = at
	}
	if b := nameBit(e.user); b != 0 {
		s.names |= b
	} else {
		s.other = true
	}
}
