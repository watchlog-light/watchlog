// SPDX-License-Identifier: AGPL-3.0-only

package tail

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// harness writes numbered lines and collects what the Tail returns.
type harness struct {
	t      *testing.T
	dir    string
	path   string
	seq    int
	want   []string
	got    []string
	tl     *Tail
	budget int
	// restart closes the Tail and reopens it from its State after every
	// Read call.
	restart bool
	stats   Stats // summed across restarts
}

func newHarness(t *testing.T) *harness {
	dir := t.TempDir()
	return &harness{t: t, dir: dir, path: filepath.Join(dir, "access.log")}
}

func (h *harness) p(name string) string { return filepath.Join(h.dir, name) }

// write appends n lines to file and expects them in this order.
func (h *harness) write(file string, n int) {
	h.t.Helper()
	f, err := os.OpenFile(file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	var b bytes.Buffer
	for range n {
		h.seq++
		line := fmt.Sprintf("%06d GET /path/%d HTTP/1.1 200 %s", h.seq, h.seq, strings.Repeat("x", 20))
		h.want = append(h.want, line)
		b.WriteString(line)
		b.WriteByte('\n')
	}
	if _, err := f.Write(b.Bytes()); err != nil {
		h.t.Fatal(err)
	}
}

// writeRaw appends bytes that are not expected as lines.
func (h *harness) writeRaw(file, s string) {
	h.t.Helper()
	f, err := os.OpenFile(file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if _, err := f.WriteString(s); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) open(st *State, opts Options) {
	if h.tl != nil {
		h.addStats()
		_ = h.tl.Close()
	}
	h.tl = Open(h.path, st, opts)
}

func (h *harness) addStats() {
	s := h.tl.Stats()
	h.stats.Rotations += s.Rotations
	h.stats.Truncations += s.Truncations
	h.stats.GzipResumes += s.GzipResumes
	h.stats.Lost += s.Lost
	h.stats.Gaps += s.Gaps
	h.stats.Long += s.Long
}

// down closes the Tail and returns its State (the agent stops).
func (h *harness) down() State {
	st := h.tl.State()
	h.addStats()
	_ = h.tl.Close()
	h.tl = nil
	return st
}

// up reopens from a saved State (the agent starts).
func (h *harness) up(st State) { h.tl = Open(h.path, &st, Options{}) }

// drain reads until nothing is left.
func (h *harness) drain() {
	h.t.Helper()
	for range 100000 {
		n, err := h.tl.Read(h.budget, func(line []byte) { h.got = append(h.got, string(line)) })
		if err != nil {
			h.t.Fatal(err)
		}
		if h.restart {
			st := h.tl.State()
			h.open(&st, Options{})
		}
		if n == 0 {
			// One more call: a source switch can consume 0 bytes.
			n, err = h.tl.Read(h.budget, func(line []byte) { h.got = append(h.got, string(line)) })
			if err != nil {
				h.t.Fatal(err)
			}
			if n == 0 {
				return
			}
		}
	}
	h.t.Fatal("drain did not finish")
}

func (h *harness) check() {
	h.t.Helper()
	if len(h.got) != len(h.want) {
		h.t.Fatalf("got %d lines, want %d\nfirst got: %v\nlast got: %v", len(h.got), len(h.want), head(h.got), tailOf(h.got))
	}
	for i := range h.want {
		if h.got[i] != h.want[i] {
			h.t.Fatalf("line %d: got %q, want %q", i, h.got[i], h.want[i])
		}
	}
}

func head(s []string) []string {
	if len(s) > 3 {
		return s[:3]
	}
	return s
}

func tailOf(s []string) []string {
	if len(s) > 3 {
		return s[len(s)-3:]
	}
	return s
}

func copyFile(t *testing.T, from, to string) {
	t.Helper()
	b, err := os.ReadFile(from)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(to, b, 0o644); err != nil {
		t.Fatal(err)
	}
}

// gzipFile compresses from into to and removes from, like logrotate.
func gzipFile(t *testing.T, from, to string) {
	t.Helper()
	b, err := os.ReadFile(from)
	if err != nil {
		t.Fatal(err)
	}
	var z bytes.Buffer
	w := gzip.NewWriter(&z)
	_, _ = w.Write(b)
	_ = w.Close()
	if err := os.WriteFile(to, z.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(from); err != nil {
		t.Fatal(err)
	}
}

func mustRename(t *testing.T, from, to string) {
	t.Helper()
	if err := os.Rename(from, to); err != nil {
		t.Fatal(err)
	}
}

// scenario is one rotation kind as steps; each step changes the files and
// is followed by a drain (or, in the "down" mode, happens while the agent
// is stopped).
type scenario struct {
	name  string
	steps []func(h *harness)
}

func scenarios() []scenario {
	return []scenario{
		{"rename", []func(h *harness){
			func(h *harness) { h.write(h.path, 100) },
			func(h *harness) { h.write(h.path, 37) },
			func(h *harness) {
				h.write(h.path, 13)
				mustRename(h.t, h.path, h.p("access.log.1"))
				h.write(h.path, 50)
			},
			func(h *harness) { h.write(h.path, 10) },
		}},
		{"copytruncate", []func(h *harness){
			func(h *harness) { h.write(h.path, 100) },
			func(h *harness) {
				h.write(h.path, 37)
				copyFile(h.t, h.path, h.p("access.log.1"))
				if err := os.Truncate(h.path, 0); err != nil {
					h.t.Fatal(err)
				}
				h.write(h.path, 5)
			},
			func(h *harness) { h.write(h.path, 200) },
			func(h *harness) {
				// Second copytruncate; the truncated file regrows past
				// the old offset before it is looked at.
				h.write(h.path, 7)
				mustRename(h.t, h.p("access.log.1"), h.p("access.log.2"))
				copyFile(h.t, h.path, h.p("access.log.1"))
				if err := os.Truncate(h.path, 0); err != nil {
					h.t.Fatal(err)
				}
				h.write(h.path, 400)
			},
		}},
		{"gzip-delaycompress", []func(h *harness){
			func(h *harness) { h.write(h.path, 100) },
			func(h *harness) {
				h.write(h.path, 37)
				mustRename(h.t, h.path, h.p("access.log.1"))
				h.write(h.path, 50)
			},
			func(h *harness) {
				// Next rotation: .1 is compressed to .2.gz, current to .1.
				h.write(h.path, 20)
				gzipFile(h.t, h.p("access.log.1"), h.p("access.log.2.gz"))
				mustRename(h.t, h.path, h.p("access.log.1"))
				h.write(h.path, 30)
			},
			func(h *harness) {
				h.write(h.path, 11)
				gzipFile(h.t, h.p("access.log.2.gz"), h.p("access.log.3.gz"))
				gzipFile(h.t, h.p("access.log.1"), h.p("access.log.2.gz"))
				mustRename(h.t, h.path, h.p("access.log.1"))
				h.write(h.path, 9)
			},
		}},
		{"gzip-nodelay", []func(h *harness){
			func(h *harness) { h.write(h.path, 100) },
			func(h *harness) {
				h.write(h.path, 37)
				mustRename(h.t, h.path, h.p("access.log.1"))
				h.write(h.path, 50)
				gzipFile(h.t, h.p("access.log.1"), h.p("access.log.1.gz"))
			},
			func(h *harness) {
				h.write(h.path, 20)
				mustRename(h.t, h.p("access.log.1.gz"), h.p("access.log.2.gz"))
				mustRename(h.t, h.path, h.p("access.log.1"))
				h.write(h.path, 30)
				gzipFile(h.t, h.p("access.log.1"), h.p("access.log.1.gz"))
			},
		}},
	}
}

// TestRotations runs every rotation kind while running, with a restart
// after every Read call, and with the rotation done while the agent is
// down. The lines returned must equal the lines written: in order, no
// duplicates, no gaps.
func TestRotations(t *testing.T) {
	for _, sc := range scenarios() {
		for _, mode := range []string{"running", "restart-every-read", "down-during-rotation"} {
			t.Run(sc.name+"/"+mode, func(t *testing.T) {
				h := newHarness(t)
				h.open(nil, Options{FromStart: true})
				if mode == "restart-every-read" {
					h.restart = true
					h.budget = 700 // a few lines per call
				}
				for i, step := range sc.steps {
					if mode == "down-during-rotation" && i > 0 {
						st := h.down()
						step(h)
						h.up(st)
					} else {
						step(h)
					}
					h.drain()
				}
				h.check()
				h.addStats()
				if h.stats.Gaps != 0 || h.stats.Lost != 0 {
					t.Fatalf("stats %+v", h.stats)
				}
			})
		}
	}
}

// Rule 1: the old file is read to its end even though the writer keeps
// appending to it after the rename, and the new file only once it has data.
func TestRenameReadsOldFileToEnd(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 10)
	h.open(nil, Options{FromStart: true})
	h.drain()
	old := h.p("access.log.1")
	mustRename(t, h.path, old)
	h.writeRaw(h.path, "") // logrotate "create": a new empty file
	h.write(old, 5)        // the writer has not reopened yet
	h.drain()
	h.write(old, 3)
	h.write(h.path, 4) // reopened
	h.drain()
	h.check()
	if s := h.tl.Stats(); s.Rotations != 1 {
		t.Fatalf("rotations %d", s.Rotations)
	}
}

// Rule 2: copytruncate with a matching sibling, read with a partial
// budget so a restart in the middle of the sibling is covered.
func TestCopytruncateRestartInSibling(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 50)
	h.open(nil, Options{FromStart: true})
	h.drain()
	h.write(h.path, 40)
	copyFile(t, h.path, h.p("access.log.1"))
	if err := os.Truncate(h.path, 0); err != nil {
		t.Fatal(err)
	}
	h.write(h.path, 30)
	// Read a little, then restart while in access.log.1.
	if _, err := h.tl.Read(500, func(l []byte) { h.got = append(h.got, string(l)) }); err != nil {
		t.Fatal(err)
	}
	st := h.tl.State()
	if !strings.HasSuffix(h.tl.active().name, "access.log.1") {
		t.Fatalf("expected to be in the sibling, at %s", h.tl.active().name)
	}
	h.down()
	h.up(st)
	h.drain()
	h.check()
	if h.stats.Truncations != 1 {
		t.Fatalf("stats %+v", h.stats)
	}
}

// Rule 2: copytruncate without a sibling: the partial line is lost and a
// gap is recorded; reading continues from 0.
func TestCopytruncateNoSibling(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 20)
	h.open(nil, Options{FromStart: true})
	h.drain()
	h.writeRaw(h.path, "partial")
	h.drain()
	if err := os.Truncate(h.path, 0); err != nil {
		t.Fatal(err)
	}
	h.write(h.path, 3)
	h.drain()
	h.check()
	s := h.tl.Stats()
	if s.Truncations != 1 || s.Lost != int64(len("partial")) || s.Gaps != 1 {
		t.Fatalf("stats %+v", s)
	}
}

// Rule 3: restart where the saved file was renamed and compressed while the
// agent was down.
func TestGzipResumeAfterRestart(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 100)
	h.open(nil, Options{FromStart: true})
	h.drain()
	h.write(h.path, 30)
	st := h.down()
	mustRename(t, h.path, h.p("access.log.1"))
	gzipFile(t, h.p("access.log.1"), h.p("access.log.1.gz"))
	h.write(h.path, 20)
	h.up(st)
	h.drain()
	h.check()
	if s := h.tl.Stats(); s.GzipResumes != 1 || s.Gaps != 0 {
		t.Fatalf("stats %+v", s)
	}
}

// Rule 3: compress without delaycompress while running: the renamed file
// is compressed and unlinked while its fd is held.
func TestGzipUnlinkedWhileHeld(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 100)
	h.open(nil, Options{FromStart: true})
	h.drain()
	h.write(h.path, 30)
	mustRename(t, h.path, h.p("access.log.1"))
	h.write(h.path, 20)
	gzipFile(t, h.p("access.log.1"), h.p("access.log.1.gz"))
	h.drain()
	h.check()
}

// Rule 4: restart with the same file resumes at the offset.
func TestRestartSameFile(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 100)
	h.open(nil, Options{FromStart: true})
	h.drain()
	st := h.down()
	h.write(h.path, 25)
	h.up(st)
	h.drain()
	h.check()
}

// Rule 4: restart with the same file, now shorter than the offset: treated
// as copytruncate.
func TestRestartTruncatedFile(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 100)
	h.open(nil, Options{FromStart: true})
	h.drain()
	h.write(h.path, 10)
	st := h.down()
	copyFile(t, h.path, h.p("access.log.1"))
	if err := os.Truncate(h.path, 0); err != nil {
		t.Fatal(err)
	}
	h.write(h.path, 5)
	h.up(st)
	h.drain()
	h.check()
	if s := h.tl.Stats(); s.Truncations != 1 || s.Gaps != 0 {
		t.Fatalf("stats %+v", s)
	}
}

// Rule 5: the saved file is gone and nothing matches: the current file is
// new and read from 0; a gap is recorded.
func TestRestartGap(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 100)
	h.open(nil, Options{FromStart: true})
	h.drain()
	st := h.down()
	if err := os.Remove(h.path); err != nil {
		t.Fatal(err)
	}
	h.write(h.path, 7)
	h.up(st)
	h.drain()
	h.check()
	if s := h.tl.Stats(); s.Gaps != 1 || s.Lost != 0 {
		t.Fatalf("stats %+v", s)
	}
}

// Rule 6: a path that does not exist yet is followed from 0 once it
// appears, even without FromStart.
func TestMissingPath(t *testing.T) {
	h := newHarness(t)
	h.open(nil, Options{})
	n, err := h.tl.Read(0, func([]byte) { t.Fatal("no lines expected") })
	if n != 0 || err != nil {
		t.Fatalf("Read = %d, %v", n, err)
	}
	h.write(h.path, 12)
	h.drain()
	h.check()
}

// First sight starts at the end; a partial last line is completed and
// returned whole.
func TestFirstSightStartsAtEnd(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 10)
	h.want = nil
	h.writeRaw(h.path, "partial")
	h.open(nil, Options{})
	h.drain()
	h.writeRaw(h.path, " line\r\n")
	h.want = append(h.want, "partial line")
	h.write(h.path, 3)
	h.drain()
	h.check()
}

// A partial final line is held until its newline arrives.
func TestFirstSightStartsBeforeTheEnd(t *testing.T) {
	for _, c := range []struct {
		back int64
		want int // lines of the five
	}{{1, 0}, {60, 1}, {150, 2}, {1 << 20, 5}} {
		h := newHarness(t)
		h.write(h.path, 5)
		all := h.want
		h.open(nil, Options{Back: c.back})
		h.drain()
		if want := all[len(all)-c.want:]; strings.Join(h.got, "\n") != strings.Join(want, "\n") {
			t.Errorf("%d bytes before the end: %d lines, want the last %d\n%s", c.back, len(h.got), c.want, strings.Join(h.got, "\n"))
		}
		h.got = nil
		h.want = nil
		h.write(h.path, 2)
		h.drain()
		if len(h.got) != 2 {
			t.Errorf("and then %d lines, want 2", len(h.got))
		}
	}
}

func TestPartialLineHeld(t *testing.T) {
	h := newHarness(t)
	h.open(nil, Options{FromStart: true})
	h.writeRaw(h.path, "abc")
	h.drain()
	if len(h.got) != 0 {
		t.Fatalf("got %q", h.got)
	}
	st := h.tl.State()
	if st.Offset != 0 {
		t.Fatalf("offset %d", st.Offset)
	}
	h.writeRaw(h.path, "def\n")
	h.want = []string{"abcdef"}
	h.drain()
	h.check()
}

// Long lines are cut to MaxLine and the rest is skipped, also when the line
// is longer than the read buffer.
func TestLongLines(t *testing.T) {
	h := newHarness(t)
	h.open(nil, Options{FromStart: true, MaxLine: 1000})
	big := strings.Repeat("a", 3*bufSize+17)
	h.writeRaw(h.path, "short\n"+strings.Repeat("b", 1500)+"\n"+big+"\nend\n")
	h.want = []string{"short", strings.Repeat("b", 1000), strings.Repeat("a", 1000), "end"}
	h.drain()
	h.check()
	if s := h.tl.Stats(); s.Long != 2 {
		t.Fatalf("long %d", s.Long)
	}
	// A line longer than the buffer but within MaxLine is kept whole.
	h2 := newHarness(t)
	h2.open(nil, Options{FromStart: true, MaxLine: 4 * bufSize})
	h2.writeRaw(h2.path, big+"\n")
	h2.want = []string{big}
	h2.drain()
	h2.check()
}

// Rule 7: the slice passed to fn is reused; callers must copy it.
func TestLineSliceIsReused(t *testing.T) {
	h := newHarness(t)
	h.write(h.path, 3)
	tl := Open(h.path, nil, Options{FromStart: true})
	defer func() { _ = tl.Close() }()
	var kept [][]byte
	if _, err := tl.Read(0, func(l []byte) { kept = append(kept, l) }); err != nil {
		t.Fatal(err)
	}
	if len(kept) != 3 || &kept[0][0] != &tl.buf[0] {
		t.Fatal("lines are expected to point into the shared buffer")
	}
}

// The default sibling list matches rotation names only.
func TestDefaultSiblings(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"access.log", "access.log.1", "access.log.2.gz", "access.log-20261129",
		"access.log-20261129.gz", "access.log-api.log", "access.logs", "0.log", "0.log.20261129-101010",
		"0.log.20261129-101010.gz"} {
		if err := os.WriteFile(filepath.Join(dir, n), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got := map[string]bool{}
	for _, p := range defaultSiblings(filepath.Join(dir, "access.log")) {
		got[filepath.Base(p)] = true
	}
	for _, p := range defaultSiblings(filepath.Join(dir, "0.log")) {
		got[filepath.Base(p)] = true
	}
	want := []string{"access.log.1", "access.log.2.gz", "access.log-20261129", "access.log-20261129.gz",
		"0.log.20261129-101010", "0.log.20261129-101010.gz"}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for _, w := range want {
		if !got[w] {
			t.Fatalf("missing %s in %v", w, got)
		}
	}
}

// Kubelet names: a dated sibling compressed while the agent was down,
// followed by newer dated siblings.
func TestKubeletDatedRotationRestart(t *testing.T) {
	dir := t.TempDir()
	h := &harness{t: t, dir: dir, path: filepath.Join(dir, "0.log")}
	h.write(h.path, 80)
	h.open(nil, Options{FromStart: true})
	h.drain()
	h.write(h.path, 15)
	st := h.down()
	mustRename(t, h.path, h.p("0.log.20261129-101010"))
	h.write(h.path, 25)
	gzipFile(t, h.p("0.log.20261129-101010"), h.p("0.log.20261129-101010.gz"))
	mustRename(t, h.path, h.p("0.log.20261129-111010"))
	h.write(h.path, 6)
	h.up(st)
	h.drain()
	h.check()
}

// Rule 8: 50 MB of 300-byte lines.
func BenchmarkRead(b *testing.B) {
	path := filepath.Join(b.TempDir(), "access.log")
	line := strings.Repeat("y", 299) + "\n"
	const lines = 50 << 20 / 300
	data := []byte(strings.Repeat(line, lines))
	if err := os.WriteFile(path, data, 0o644); err != nil {
		b.Fatal(err)
	}
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		tl := Open(path, nil, Options{FromStart: true})
		count := 0
		for {
			n, err := tl.Read(0, func([]byte) { count++ })
			if err != nil {
				b.Fatal(err)
			}
			if n == 0 {
				break
			}
		}
		_ = tl.Close()
		if count != lines {
			b.Fatalf("count %d", count)
		}
	}
	b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(b.N)/lines, "ns/line")
}
