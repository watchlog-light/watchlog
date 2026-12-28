// SPDX-License-Identifier: AGPL-3.0-only

// Package tail follows one log file across rename, copytruncate and gzip
// rotations, and across agent restarts, so that every complete line is
// passed on exactly once.
//
// The position is kept as a State: the file's dev/ino, the byte offset of
// the next unread line, and a hash of the file's first bytes. On restart the
// state is found again in the current file, in a renamed sibling (same
// inode), or in a copied or compressed sibling (same first bytes).
package tail

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"syscall"
)

const (
	bufSize  = 64 << 10 // read buffer
	headSize = 256      // bytes hashed into State.Print
)

// State is what is persisted between runs for one followed path.
type State struct {
	Path   string `json:"path"`
	Dev    uint64 `json:"dev"`
	Ino    uint64 `json:"ino"`
	Offset int64  `json:"offset"` // bytes of the file consumed (always at a line boundary)
	// Print is the hex SHA-256 of the file's first min(Offset, 256) bytes
	// ("" when Offset is 0). Those bytes never change once written, so the
	// same file can be recognised later under another name or as a .gz.
	Print string `json:"print"`
}

// Options tune a Tail.
type Options struct {
	FromStart bool // first sight reads from the beginning (tests, replay)
	// Back is how many bytes before the end first sight starts (0: at the end), at a whole line.
	Back int64
	// MaxLine is the longest line kept (default 64 KiB). A longer line is
	// cut to MaxLine and the rest skipped up to its newline (Stats.Long).
	MaxLine int
	// Siblings lists rotated candidates for path. The default lists the
	// entries in path's directory named base+".N…" or base+"-N…" (a dot or
	// dash and a digit after the base name): access.log.1, access.log.2.gz,
	// access.log-20261129(.gz), 0.log.20261129-101010(.gz).
	Siblings func(path string) []string
}

// Stats counts what happened while following.
type Stats struct {
	Rotations   int64 // the path moved to a new file
	Truncations int64 // the file shrank or was rewritten in place
	GzipResumes int64 // a position was resumed inside a .gz sibling
	Lost        int64 // bytes known to be lost
	Gaps        int64 // a position could not be found again; the loss is unknown
	Long        int64 // lines cut to MaxLine
}

// source is one file being read: the current file at path, a renamed old
// file, a copytruncate copy or a decompressed .gz.
type source struct {
	name     string
	f        *os.File
	gz       *gzip.Reader // non-nil for a .gz source (read sequentially)
	dev, ino uint64
	off      int64 // consumed, at a line boundary
	pos      int64 // next byte to read
	skip     bool  // drop bytes up to the first newline (started mid-line)
	head     [headSize]byte
	headN    int
}

func (s *source) read(p []byte) (int, error) {
	if s.gz != nil {
		return s.gz.Read(p)
	}
	return s.f.ReadAt(p, s.pos)
}

// printAt is State.Print for offset off.
func (s *source) printAt(off int64) string {
	n := int(min(off, headSize))
	if n == 0 || n > s.headN {
		return ""
	}
	return hashOf(s.head[:n])
}

// loadHead reads the first bytes of a plain file into head.
func (s *source) loadHead() {
	n, _ := s.f.ReadAt(s.head[:], 0)
	s.headN = n
}

func (s *source) close() {
	if s.f != nil {
		_ = s.f.Close()
	}
}

// Tail follows one path. It is not safe for concurrent use.
type Tail struct {
	path  string
	opts  Options
	cur   *source   // the file at path (nil until it exists)
	queue []*source // older sources read to their end before cur
	stats Stats

	buf      []byte
	r, w     int     // unscanned bytes are buf[r:w]
	base     int64   // file position of buf[0]
	carry    []byte  // start of a line longer than the buffer
	carryLen int64   // full length of that line so far
	bound    *source // source the buffer belongs to
	scratch  [headSize]byte
}

// Open starts following path. With st == nil (first sight) it starts at the
// end of the current file (no backlog) unless opts.FromStart is set; a path
// that does not exist yet is followed from 0 once it appears. With a saved
// state it resumes exactly at st.Offset of the file st describes, wherever
// that file is now: at path, renamed to a sibling, copied to a sibling, or
// compressed to a .gz sibling. It never fails: problems surface in Read.
func Open(path string, st *State, opts Options) *Tail {
	if opts.MaxLine <= 0 {
		opts.MaxLine = 64 << 10
	}
	if opts.Siblings == nil {
		opts.Siblings = defaultSiblings
	}
	t := &Tail{path: path, opts: opts, buf: make([]byte, bufSize)}
	if st == nil {
		t.openFresh()
	} else {
		t.resume(*st)
	}
	return t
}

// openFresh starts at the end of the file, at the last line boundary.
func (t *Tail) openFresh() {
	s := openPlain(t.path)
	if s == nil {
		return
	}
	t.cur = s
	if t.opts.FromStart {
		return
	}
	size := fileSize(s.f)
	if size == 0 || size <= t.opts.Back {
		return
	}
	if t.opts.Back > 0 {
		s.off, s.pos, s.skip = size-t.opts.Back, size-t.opts.Back, true
		return
	}
	start := max(size-bufSize, 0)
	n, _ := s.f.ReadAt(t.buf[:size-start], start)
	if i := bytes.LastIndexByte(t.buf[:n], '\n'); i >= 0 {
		s.off = start + int64(i) + 1
	} else {
		s.off, s.skip = size, true
	}
	s.pos = s.off
}

// resume finds st again; see Open.
func (t *Tail) resume(st State) {
	cur := openPlain(t.path)
	if cur != nil {
		size := fileSize(cur.f)
		same := cur.dev == st.Dev && cur.ino == st.Ino
		match := st.Offset > 0 && size >= st.Offset && cur.printAt(st.Offset) == st.Print
		if (same && st.Offset == 0) || match {
			cur.off, cur.pos = st.Offset, st.Offset
			t.cur = cur
			return
		}
		if same {
			t.stats.Truncations++
		}
	}
	var found *cand
	var src *source
	cands := t.candidates()
	if st.Ino != 0 {
		found, src = t.byInode(cands, st)
	}
	if src == nil && st.Offset > 0 && st.Print != "" {
		found, src = t.byPrint(cands, st.Offset, st.Print, cur)
	}
	if src != nil {
		if cur == nil || cur.dev != st.Dev || cur.ino != st.Ino {
			t.stats.Rotations++
		}
		t.queue = append(t.queue, src)
		// Files rotated after the found one were never read either.
		for _, c := range t.newerThan(cands, found, cur) {
			if s := openCand(c); s != nil {
				t.queue = append(t.queue, s)
			}
		}
	} else if st.Offset > 0 || st.Ino != 0 {
		t.stats.Gaps++
	}
	t.cur = cur // a new file: read it from 0
}

// Read calls fn for each complete line (without the trailing "\n" or
// "\r\n") available now, reading at most maxBytes (0 = no limit) in this
// call, and returns how many bytes it consumed. A final line without its
// newline is held until the newline arrives. Read never blocks waiting for
// data. The line slice is only valid during fn: it is reused afterwards, so
// callers copy what they keep.
func (t *Tail) Read(maxBytes int, fn func(line []byte)) (int, error) {
	budget := maxBytes
	if budget <= 0 {
		budget = -1
	}
	total := 0
	// Look at path first: a file truncated and regrown past our offset
	// must not be read from the old offset.
	if len(t.queue) == 0 && t.cur != nil {
		t.poll()
	}
	for {
		s := t.active()
		if s == nil {
			if !t.poll() {
				return total, nil
			}
			continue
		}
		t.bind(s)
		n, eof, err := t.fill(s, &budget, fn)
		total += n
		if err != nil {
			return total, err
		}
		if !eof {
			return total, nil // budget used up
		}
		if s != t.cur {
			t.finish(s)
			continue
		}
		if !t.poll() {
			return total, nil
		}
	}
}

// State returns the position after the last line passed to fn (safe to
// persist).
func (t *Tail) State() State {
	st := State{Path: t.path}
	s := t.active()
	if s == nil {
		return st
	}
	st.Offset = s.off
	st.Print = s.printAt(s.off)
	if s.gz == nil {
		st.Dev, st.Ino = s.dev, s.ino
	}
	return st
}

// Stats returns the counters.
func (t *Tail) Stats() Stats { return t.stats }

// Close releases the open files.
func (t *Tail) Close() error {
	for _, s := range t.queue {
		s.close()
	}
	t.queue = nil
	if t.cur != nil {
		t.cur.close()
		t.cur = nil
	}
	return nil
}

func (t *Tail) active() *source {
	if len(t.queue) > 0 {
		return t.queue[0]
	}
	return t.cur
}

// bind gives the buffer to s, dropping what another source left in it.
func (t *Tail) bind(s *source) {
	if t.bound == s {
		return
	}
	t.bound = s
	t.r, t.w = 0, 0
	t.base = s.off
	t.carry = t.carry[:0]
	t.carryLen = 0
	if s.gz == nil {
		s.pos = s.off
	}
}

// finish closes a fully read older source. A partial last line in it never
// gets its newline, so its bytes are lost.
func (t *Tail) finish(s *source) {
	t.stats.Lost += s.pos - s.off
	s.close()
	t.queue = t.queue[1:]
	t.bound = nil
}

// fill reads s and passes on its complete lines until EOF or the budget
// is used up.
func (t *Tail) fill(s *source, budget *int, fn func([]byte)) (int, bool, error) {
	consumed := 0
	for {
		for t.r < t.w {
			i := bytes.IndexByte(t.buf[t.r:t.w], '\n')
			if i < 0 {
				break
			}
			t.emit(s, t.buf[t.r:t.r+i], fn)
			end := t.base + int64(t.r+i) + 1
			consumed += int(end - s.off)
			s.off = end
			t.r += i + 1
		}
		// Keep the partial line at the front of the buffer.
		if t.r > 0 {
			copy(t.buf, t.buf[t.r:t.w])
			t.base += int64(t.r)
			t.w -= t.r
			t.r = 0
		}
		if t.w == len(t.buf) {
			t.spill(s)
		}
		if *budget == 0 {
			return consumed, false, nil
		}
		p := t.buf[t.w:]
		if *budget > 0 && len(p) > *budget {
			p = p[:*budget]
		}
		n, err := s.read(p)
		if n > 0 {
			if s.pos < headSize && s.headN < headSize {
				t.keepHead(s, p[:n])
			}
			t.w += n
			s.pos += int64(n)
			if *budget > 0 {
				*budget -= n
			}
			continue
		}
		switch {
		case err == nil || err == io.EOF:
			return consumed, true, nil
		case s != t.cur && errors.Is(err, io.ErrUnexpectedEOF):
			// A damaged .gz: the rest of it is gone.
			t.stats.Gaps++
			return consumed, true, nil
		default:
			return consumed, false, err
		}
	}
}

// keepHead copies the first bytes of the file into s.head as they are read.
func (t *Tail) keepHead(s *source, p []byte) {
	from := int64(s.headN)
	if from < s.pos {
		return // a hole: head is incomplete, Print stays empty
	}
	end := min(s.pos+int64(len(p)), headSize)
	if end > from {
		copy(s.head[from:end], p[from-s.pos:end-s.pos])
		s.headN = int(end)
	}
}

// spill moves a full buffer without a newline into carry (up to MaxLine).
func (t *Tail) spill(s *source) {
	if !s.skip {
		room := min(t.opts.MaxLine-len(t.carry), t.w)
		if room > 0 {
			t.carry = append(t.carry, t.buf[:room]...)
		}
	}
	t.carryLen += int64(t.w)
	t.base += int64(t.w)
	t.w = 0
}

// emit passes one line on.
func (t *Tail) emit(s *source, seg []byte, fn func([]byte)) {
	if s.skip {
		s.skip = false
		t.carry, t.carryLen = t.carry[:0], 0
		return
	}
	line := seg
	total := t.carryLen + int64(len(seg))
	if t.carryLen > 0 {
		room := min(t.opts.MaxLine-len(t.carry), len(seg))
		if room > 0 {
			t.carry = append(t.carry, seg[:room]...)
		}
		line = t.carry
	}
	if total > int64(t.opts.MaxLine) {
		t.stats.Long++
		if len(line) > t.opts.MaxLine {
			line = line[:t.opts.MaxLine]
		}
	} else if n := len(line); n > 0 && line[n-1] == '\r' {
		line = line[:n-1]
	}
	fn(line)
	t.carry, t.carryLen = t.carry[:0], 0
}

// poll looks at path once the current file is read to its end. It returns
// true when the files changed (appeared, rotated, truncated); plain growth
// is left for the next Read.
func (t *Tail) poll() bool {
	if t.cur == nil {
		t.cur = openPlain(t.path)
		return t.cur != nil
	}
	c := t.cur
	if fi, err := os.Stat(t.path); err == nil {
		dev, ino := ids(fi)
		if dev != c.dev || ino != c.ino {
			// Rename rotation. The writer may still append to the old
			// file until it reopens, so switch only once the new file has
			// data; the old one is then read to its end first.
			if fi.Size() == 0 {
				return false
			}
			s := openPlain(t.path)
			if s == nil {
				return false
			}
			t.queue = append(t.queue, c)
			t.cur = s
			t.stats.Rotations++
			return true
		}
	}
	// Same file (or path gone): look for truncation.
	if fileSize(c.f) >= c.pos && t.headSame(c) {
		return false
	}
	t.stats.Truncations++
	cands := t.candidates()
	if _, sib := t.byPrint(cands, c.off, c.printAt(c.off), c); sib != nil {
		t.queue = append(t.queue, sib)
	} else if c.off > 0 {
		// The bytes we had read but not yet consumed are gone; what the
		// writer added after our last read is unknown.
		t.stats.Lost += c.pos - c.off
		t.stats.Gaps++
	}
	c.off, c.pos, c.skip = 0, 0, false
	c.loadHead()
	t.bound = nil
	return true
}

// headSame reports whether the file still starts with the bytes we read.
func (t *Tail) headSame(c *source) bool {
	n := min(int(min(c.off, headSize)), c.headN)
	if n == 0 {
		return true
	}
	m, _ := c.f.ReadAt(t.scratch[:n], 0)
	return m == n && bytes.Equal(t.scratch[:n], c.head[:n])
}

func openPlain(path string) *source {
	f, err := os.Open(path) //nolint:gosec // G304: configured log files and their rotated siblings, by design
	if err != nil {
		return nil
	}
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		_ = f.Close()
		return nil
	}
	s := &source{name: path, f: f}
	s.dev, s.ino = ids(fi)
	s.loadHead()
	return s
}

func fileSize(f *os.File) int64 {
	fi, err := f.Stat()
	if err != nil {
		return 0
	}
	return fi.Size()
}

func ids(fi os.FileInfo) (dev, ino uint64) {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return uint64(st.Dev), uint64(st.Ino) //nolint:unconvert,gosec // Dev is int32 on darwin; device numbers are not negative
	}
	return 0, 0
}

func hashOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
