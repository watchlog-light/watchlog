// SPDX-License-Identifier: AGPL-3.0-only

package tail

import (
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// cand is one rotated sibling of the followed path.
type cand struct {
	path     string
	dev, ino uint64
	size     int64
	gz       bool
}

// defaultSiblings lists base+".<digit>…" and base+"-<digit>…" in path's
// directory: logrotate (numbered or dateext), Docker json-file and kubelet
// rotation names, compressed or not.
func defaultSiblings(path string) []string {
	dir, base := filepath.Dir(path), filepath.Base(path)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, base) || len(name) < len(base)+2 {
			continue
		}
		rest := name[len(base):]
		if (rest[0] == '.' || rest[0] == '-') && rest[1] >= '0' && rest[1] <= '9' {
			out = append(out, filepath.Join(dir, name))
		}
	}
	return out
}

// candidates stats the siblings; plain files come before .gz files.
func (t *Tail) candidates() []cand {
	var plain, gz []cand
	for _, p := range t.opts.Siblings(t.path) {
		if p == t.path {
			continue
		}
		fi, err := os.Stat(p)
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		c := cand{path: p, size: fi.Size(), gz: strings.HasSuffix(p, ".gz")}
		c.dev, c.ino = ids(fi)
		if c.gz {
			gz = append(gz, c)
		} else {
			plain = append(plain, c)
		}
	}
	return append(plain, gz...)
}

// byInode finds the renamed file st describes and positions it at
// st.Offset.
func (t *Tail) byInode(cands []cand, st State) (*cand, *source) {
	for i := range cands {
		c := &cands[i]
		if c.gz || c.dev != st.Dev || c.ino != st.Ino || c.size < st.Offset {
			continue
		}
		s := openPlain(c.path)
		if s == nil {
			continue
		}
		if s.dev == st.Dev && s.ino == st.Ino && (st.Offset == 0 || s.printAt(st.Offset) == st.Print) {
			s.off, s.pos = st.Offset, st.Offset
			return c, s
		}
		s.close()
	}
	return nil, nil
}

// byPrint finds a copy of the file (plain or .gz) whose first bytes hash
// to print and positions it at off. The file skip (the truncated one
// itself) is ignored.
func (t *Tail) byPrint(cands []cand, off int64, print string, skip *source) (*cand, *source) {
	if off <= 0 || print == "" {
		return nil, nil
	}
	for i := range cands {
		c := &cands[i]
		if skip != nil && c.dev == skip.dev && c.ino == skip.ino {
			continue
		}
		if c.gz {
			if s := openGz(c.path, off, print); s != nil {
				t.stats.GzipResumes++
				return c, s
			}
			continue
		}
		if c.size < off {
			continue
		}
		s := openPlain(c.path)
		if s == nil {
			continue
		}
		if s.printAt(off) == print {
			s.off, s.pos = off, off
			return c, s
		}
		s.close()
	}
	return nil, nil
}

// openGz opens a .gz sibling whose decompressed first bytes hash to print
// (any when print is "") and skips off decompressed bytes.
func openGz(path string, off int64, print string) *source {
	f, err := os.Open(path) //nolint:gosec // G304: configured log files and their rotated siblings, by design
	if err != nil {
		return nil
	}
	s := &source{name: path, f: f}
	ok := func() bool {
		zr, err := gzip.NewReader(f)
		if err != nil {
			return false
		}
		n, err := io.ReadFull(zr, s.head[:])
		if err != nil && err != io.ErrUnexpectedEOF && err != io.EOF {
			return false
		}
		s.headN = n
		if print != "" && s.printAt(off) != print {
			return false
		}
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return false
		}
		if err := zr.Reset(f); err != nil {
			return false
		}
		if _, err := io.CopyN(io.Discard, zr, off); err != nil {
			return false
		}
		s.gz = zr
		s.off, s.pos = off, off
		return true
	}()
	if !ok {
		_ = f.Close()
		return nil
	}
	return s
}

// openCand opens a sibling from its start.
func openCand(c cand) *source {
	if c.gz {
		return openGz(c.path, 0, "")
	}
	return openPlain(c.path)
}

// gen is a rotation generation parsed from a sibling name: a small number
// (access.log.1, .2.gz: lower is newer) or a date (access.log-20261129,
// 0.log.20261129-101010: later is newer).
type gen struct {
	num  int
	date string
	ok   bool
}

func genOf(base, path string) gen {
	name := strings.TrimSuffix(filepath.Base(path), ".gz")
	if !strings.HasPrefix(name, base) || len(name) < len(base)+2 {
		return gen{}
	}
	body := name[len(base)+1:]
	if n, err := strconv.Atoi(body); err == nil && len(body) <= 4 && n >= 0 {
		return gen{num: n, ok: true}
	}
	return gen{num: -1, date: body, ok: true}
}

// newer reports whether a was rotated after b.
func (a gen) newer(b gen) bool {
	if !a.ok || !b.ok || (a.num < 0) != (b.num < 0) {
		return false
	}
	if a.num >= 0 {
		return a.num < b.num
	}
	return a.date > b.date
}

// newerThan lists the siblings rotated after found, oldest first. They were
// rotated while the agent was down and never read. A .gz whose plain file
// still exists (compression in progress) is left out.
func (t *Tail) newerThan(cands []cand, found *cand, cur *source) []cand {
	if found == nil {
		return nil
	}
	base := filepath.Base(t.path)
	fg := genOf(base, found.path)
	plain := map[string]bool{}
	for _, c := range cands {
		if !c.gz {
			plain[c.path] = true
		}
	}
	var out []cand
	for _, c := range cands {
		if c.path == found.path || (c.dev == found.dev && c.ino == found.ino) {
			continue
		}
		if cur != nil && c.dev == cur.dev && c.ino == cur.ino {
			continue
		}
		if c.gz && plain[strings.TrimSuffix(c.path, ".gz")] {
			continue
		}
		if genOf(base, c.path).newer(fg) {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return genOf(base, out[j].path).newer(genOf(base, out[i].path))
	})
	return out
}
