// SPDX-License-Identifier: AGPL-3.0-only

package journal

import (
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The files in testdata were written by systemd's own systemd-journal-remote (255) from invented
// lines, one a second: 60 of them in *-1, 40 more in *-2, the same file later. "new" is today's
// format (compact, keyed hash), "old" the one of systemd before 246.
func file(t testing.TB, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name + ".journal.gz")
	if err != nil {
		t.Fatal(err)
	}
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	b, err = io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

var start = time.UnixMicro(1_790_000_000_000_000)

const machine = "00112233445566778899aabbccddeeff"

// folder is a machine's root with these journal files, the first the oldest.
func folder(t testing.TB) (string, func(name string, data []byte, age time.Duration)) {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "var/log/journal", machine)
	for _, d := range []string{dir, filepath.Join(root, "etc")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "etc/machine-id"), []byte(machine+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return root, func(name string, data []byte, age time.Duration) {
		p := filepath.Join(dir, name)
		if data == nil {
			_ = os.Remove(p)
			return
		}
		if err := os.WriteFile(p, data, 0o600); err != nil {
			t.Fatal(err)
		}
		at := time.Now().Add(-age)
		if err := os.Chtimes(p, at, at); err != nil {
			t.Fatal(err)
		}
	}
}

func next(t testing.TB, f *Follower, since time.Time, most int) ([]Line, bool) {
	t.Helper()
	var out []Line
	more, err := f.Next(since, most, func(l Line) { out = append(out, l) })
	if err != nil {
		t.Fatal(err)
	}
	return out, more
}

func TestReadsBothFormats(t *testing.T) {
	for _, kind := range []string{"new", "old"} {
		t.Run(kind, func(t *testing.T) {
			f, err := Open(bytes.NewReader(file(t, kind+"-2")))
			if err != nil {
				t.Fatal(err)
			}
			if f.compact != (kind == "new") || f.keyed != (kind == "new") || !f.Newest.Equal(start.Add(99*time.Second)) {
				t.Errorf("header: compact %v, keyed %v, newest %v", f.compact, f.keyed, f.Newest)
			}
			for field, want := range map[string]uint64{"SYSLOG_IDENTIFIER=sshd": 40, "SYSLOG_IDENTIFIER=sshd-session": 20, "SYSLOG_IDENTIFIER=cron": 20, "SYSLOG_IDENTIFIER=nobody": 0} {
				l, err := f.Find(field)
				if err != nil || l.N != want {
					t.Errorf("%s: %d entries, want %d (%v)", field, l.N, want, err)
				}
			}
			l, _ := f.Find("SYSLOG_IDENTIFIER=sshd-session")
			var got []Entry
			if err := f.Entries(l, 0, func(at int64) error {
				e, err := f.Read(at, "MESSAGE", "_PID", "_UID", "_COMM")
				got = append(got, e)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			for i, e := range got {
				n := 5*i + 2
				if !e.At.Equal(start.Add(time.Duration(n)*time.Second)) || e.Fields["_PID"] != fmt.Sprint(2000+n) || e.Fields["_UID"] != "0" || e.Fields["_COMM"] != "sshd-session" ||
					e.Fields["MESSAGE"] != fmt.Sprintf("Accepted publickey for deploy from 198.51.100.%d port %d ssh2: ED25519 SHA256:AAAA%d", n, 40000+n, n) {
					t.Errorf("entry %d is %+v", i, e)
				}
			}
			if len(got) != 20 {
				t.Errorf("%d entries", len(got))
			}
			for _, c := range []struct {
				at   time.Duration
				want uint64
			}{{-time.Hour, 0}, {2 * time.Second, 0}, {2*time.Second + 1000, 1}, {50 * time.Second, 10}, {97 * time.Second, 19}, {time.Hour, 20}} {
				if n, err := f.Since(l, start.Add(c.at)); err != nil || n != c.want {
					t.Errorf("since %v: %d, want %d (%v)", c.at, n, c.want, err)
				}
			}
		})
	}
}

func TestFollowsAGrowingAndArchivedFile(t *testing.T) {
	root, put := folder(t)
	put("system.journal", file(t, "new-1"), time.Minute)
	put("user-1000.journal", file(t, "old-2"), 0)
	f := &Follower{Root: root, Programs: []string{"sshd", "sshd-session"}}
	first, more := next(t, f, start.Add(30*time.Second), 1000)
	if len(first) != 18 || more { // seconds 30 to 59: 12 of sshd, 6 of sshd-session
		t.Fatalf("%d lines, more %v", len(first), more)
	}
	if again, _ := next(t, f, start, 1000); len(again) != 0 {
		t.Errorf("read twice: %+v", again)
	}
	put("system.journal", file(t, "new-2"), 30*time.Second)
	grown, _ := next(t, f, start, 1000)
	if len(grown) != 24 || grown[0].At.Before(start.Add(60*time.Second)) {
		t.Errorf("after it grew: %d lines from %v", len(grown), grown[0].At)
	}
	// journald archives the file and starts another.
	put("system@0123-1-2.journal", file(t, "new-2"), 30*time.Second)
	put("system.journal", nil, 0)
	if moved, _ := next(t, f, start, 1000); len(moved) != 0 {
		t.Errorf("an archived file was read again: %d lines", len(moved))
	}
	if at := f.Oldest(); !at.Equal(start) {
		t.Errorf("the journal reaches back to %v, want %v", at, start)
	}
	if x := f.paths[filepath.Join(root, "var/log/journal", machine, "system@0123-1-2.journal")]; x == nil || x.stamp == "" {
		t.Error("an archived file that is read to its end is opened again each time")
	}
}

func TestLinesOfBeforeAreNotReadFromACopy(t *testing.T) {
	root, put := folder(t)
	put("system.journal", file(t, "new-1"), time.Minute)
	f := &Follower{Root: root, Programs: []string{"sshd", "sshd-session"}}
	if first, _ := next(t, f, start, 1000); len(first) != 36 {
		t.Fatalf("%d lines", len(first))
	}
	// The same lines and 40 more in a file with another id, as after journald copies from memory
	// to the disk.
	put("system.journal", file(t, "old-2"), 0)
	copied, _ := next(t, f, start, 1000)
	if len(copied) != 24 || copied[0].At.Before(start.Add(60*time.Second)) {
		t.Errorf("%d lines from %v, want the 24 new ones", len(copied), copied[0].At)
	}
}

func TestSaysHowFarItReachesBack(t *testing.T) {
	root, put := folder(t)
	f := &Follower{Root: root, Programs: []string{"sshd"}}
	if !f.Oldest().IsZero() || f.Found() {
		t.Error("a journal without a file")
	}
	put("system.journal", file(t, "new-1"), time.Minute)
	next(t, f, start, 1000)
	if !f.Oldest().Equal(start) || !f.Found() {
		t.Errorf("reaches back to %v", f.Oldest())
	}
	// journalctl --rotate --vacuum-time=1s: another file is there, and it has just begun.
	b := file(t, "old-1")
	copy(b[24:40], "another file's id")
	now := start.Add(time.Hour)
	for i := range 8 {
		b[184+i] = byte(uint64(now.UnixMicro()) >> (8 * i))
	}
	put("system.journal", b, 0)
	next(t, f, start, 1000)
	if !f.Oldest().Equal(now) {
		t.Errorf("after it was emptied it reaches back to %v, want %v", f.Oldest(), now)
	}
	put("system.journal", nil, 0)
	_, _ = f.Next(start, 1000, nil)
	if f.Found() {
		t.Error("the files are gone")
	}
}

func TestReadsInParts(t *testing.T) {
	root, put := folder(t)
	put("system.journal", file(t, "old-2"), 0)
	f := &Follower{Root: root, Programs: []string{"sshd", "sshd-session"}}
	seen, rounds := map[string]int{}, 0
	for more := true; more; rounds++ {
		var got []Line
		got, more = next(t, f, start, 7)
		if len(got) > 7 {
			t.Fatalf("%d lines at once", len(got))
		}
		for _, l := range got {
			seen[l.Message]++
		}
	}
	if len(seen) != 60 || rounds != 9 {
		t.Errorf("%d lines in %d rounds", len(seen), rounds)
	}
	for m, n := range seen {
		if n != 1 {
			t.Errorf("%q came %d times", m, n)
		}
	}
}

func TestNoJournal(t *testing.T) {
	f := &Follower{Root: t.TempDir(), Programs: []string{"sshd"}}
	if _, err := f.Next(start, 10, nil); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("no machine id: %v", err)
	}
	root, put := folder(t)
	f.Root = root
	if _, err := f.Next(start, 10, nil); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("no files: %v", err)
	}
	put("system.journal", []byte(strings.Repeat("not a journal ", 100)), 0)
	if _, err := f.Next(start, 10, nil); !errors.Is(err, ErrFormat) {
		t.Errorf("another file: %v", err)
	}
}

// A file that is being written, or broken by somebody who hides something, gives an error or
// fewer lines, never a panic or an endless read.
func TestBrokenFiles(t *testing.T) {
	whole := file(t, "new-2")
	used := bytes.LastIndexFunc(whole, func(r rune) bool { return r != 0 }) + 1
	rnd := rand.New(rand.NewSource(1))
	for i := range 400 {
		b := bytes.Clone(whole[:used])
		switch i % 3 {
		case 0:
			b = b[:rnd.Intn(used)]
		case 1:
			for range 50 {
				b[rnd.Intn(used)] = byte(rnd.Intn(256))
			}
		default:
			for range 5 {
				at := rnd.Intn(used/8) * 8
				for j := range 8 {
					b[at+j] = 0xff
				}
			}
		}
		f, err := Open(bytes.NewReader(b))
		if err != nil {
			continue
		}
		l, err := f.Find("SYSLOG_IDENTIFIER=sshd")
		if err != nil {
			continue
		}
		_, _ = f.Since(l, start)
		n := 0
		_ = f.Entries(l, 0, func(at int64) error {
			if n++; n > 1000 {
				return errStop
			}
			_, err := f.Read(at, "MESSAGE")
			return err
		})
	}
}

func BenchmarkNext(b *testing.B) {
	root, put := folder(b)
	put("system.journal", file(b, "new-2"), 0)
	for b.Loop() {
		f := &Follower{Root: root, Programs: []string{"sshd", "sshd-session"}}
		if _, err := f.Next(start, 1000, func(Line) {}); err != nil {
			b.Fatal(err)
		}
	}
}
