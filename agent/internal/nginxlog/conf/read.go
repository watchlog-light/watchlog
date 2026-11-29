// SPDX-License-Identifier: AGPL-3.0-only

package conf

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Caps on what one Read may load.
const (
	maxBytes = 8 << 20
	maxFiles = 500
)

// openFile is the only way this package opens a file. Tests replace it to record
// every path. It refuses anything that is not a regular file (a FIFO would block).
var openFile = func(name string) (io.ReadCloser, error) {
	st, err := os.Stat(name)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s: not a regular file", name)
	}
	return os.Open(name) //nolint:gosec // configuration files the include directives name; keys refused before this
}

// statFile is used by glob expansion to skip directories without opening them.
var statFile = os.Stat

// secretName reports file names this package never opens.
func secretName(p string) bool {
	return strings.HasSuffix(strings.ToLower(p), ".key")
}

// reader loads the main file and every include, in Nginx's order.
type reader struct {
	root     string
	confDir  string
	bytes    int
	files    int
	capped   bool
	hash     hash.Hash
	warnings []string
	stack    []string
}

func newReader(root, main string) *reader {
	return &reader{root: root, confDir: filepath.Dir(main), hash: sha256.New()}
}

func (r *reader) warn(format string, a ...any) {
	w := fmt.Sprintf(format, a...)
	if !slices.Contains(r.warnings, w) {
		r.warnings = append(r.warnings, w)
	}
}

// load reads and parses one file. p is the path as the config names it (absolute).
func (r *reader) load(p string) ([]*directive, error) {
	if secretName(p) {
		return nil, fmt.Errorf("%s: refused (key file)", p)
	}
	if slices.Contains(r.stack, p) {
		return nil, fmt.Errorf("%s: include loop", p)
	}
	if r.capped {
		return nil, errCapped
	}
	if r.files >= maxFiles {
		r.capped = true
		r.warn("file cap of %d reached; later includes skipped", maxFiles)
		return nil, errCapped
	}
	f, err := openFile(filepath.Join(r.root, p))
	if err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, int64(maxBytes-r.bytes)+1))
	_ = f.Close()
	if err != nil {
		return nil, err
	}
	if r.bytes+len(data) > maxBytes {
		r.capped = true
		r.warn("byte cap of 8 MiB reached at %s; it and later includes skipped", p)
		return nil, errCapped
	}
	if strings.Contains(string(data), "PRIVATE KEY-----") {
		clear(data)
		return nil, fmt.Errorf("%s: refused (holds a private key)", p)
	}
	r.files++
	r.bytes += len(data)
	r.hash.Write(data)

	r.stack = append(r.stack, p)
	defer func() { r.stack = r.stack[:len(r.stack)-1] }()
	l := newLexer(data)
	dirs, closed, err := r.parse(l, p)
	if err != nil {
		r.warn("%s: %v", p, err)
	} else if closed {
		r.warn("%s:%d: %v", p, l.line, errUnbalanced)
	}
	return dirs, nil
}

var errCapped = errors.New("cap reached")

// parse reads directives until EOF or a closing brace (closed is true then).
func (r *reader) parse(l *lexer, file string) (dirs []*directive, closed bool, err error) {
	var words []string
	line := 0
	for {
		t, err := l.next()
		if err != nil {
			return dirs, false, err
		}
		switch t.kind {
		case tWord:
			if len(words) == 0 {
				line = t.line
			}
			words = append(words, t.text)
		case tSemi:
			if len(words) == 0 {
				continue
			}
			d := &directive{name: words[0], args: words[1:], file: file, line: line}
			words = nil
			if d.name == "include" && len(d.args) == 1 {
				dirs = append(dirs, r.include(d.args[0])...)
				continue
			}
			dirs = append(dirs, d)
		case tOpen:
			if len(words) == 0 {
				return dirs, false, fmt.Errorf("line %d: block without a name", t.line)
			}
			d := &directive{name: words[0], args: words[1:], file: file, line: line}
			words = nil
			if rawBlock(d.name) {
				if err := l.skipRaw(); err != nil {
					return dirs, false, err
				}
				d.block = []*directive{}
			} else {
				children, closed, err := r.parse(l, file)
				d.block = children
				if d.block == nil {
					d.block = []*directive{}
				}
				if err != nil {
					return append(dirs, d), false, err
				}
				if !closed {
					return append(dirs, d), false, fmt.Errorf("line %d: block %q not closed", line, d.name)
				}
			}
			dirs = append(dirs, d)
		case tClose:
			if len(words) > 0 {
				return dirs, true, fmt.Errorf("line %d: directive %q has no ;", line, words[0])
			}
			return dirs, true, nil
		case tEOF:
			if len(words) > 0 {
				return dirs, false, fmt.Errorf("line %d: directive %q has no ;", line, words[0])
			}
			return dirs, false, nil
		}
	}
}

// include expands one include argument: relative to the conf dir, globs sorted.
func (r *reader) include(arg string) []*directive {
	p := arg
	if !filepath.IsAbs(p) {
		p = filepath.Join(r.confDir, p)
	}
	var names []string
	if strings.ContainsAny(p, "*?[") {
		matches, err := filepath.Glob(filepath.Join(globEscape(r.root), p))
		if err != nil {
			r.warn("include %s: bad pattern", arg)
			return nil
		}
		slices.Sort(matches)
		for _, m := range matches {
			if st, err := statFile(m); err != nil || st.IsDir() {
				continue
			}
			rel := m
			if r.root != "" {
				rel = "/" + strings.TrimPrefix(strings.TrimPrefix(m, filepath.Clean(r.root)), "/")
			}
			names = append(names, rel)
		}
	} else {
		names = []string{p}
	}
	var out []*directive
	for _, n := range names {
		dirs, err := r.load(n)
		switch {
		case errors.Is(err, errCapped):
			return out
		case errors.Is(err, fs.ErrNotExist):
			r.warn("include %s: not found", n)
		case err != nil:
			r.warn("include %v", err)
		}
		out = append(out, dirs...)
	}
	return out
}

// globEscape escapes glob characters in the root prefix.
func globEscape(s string) string {
	var b strings.Builder
	for _, c := range s {
		if strings.ContainsRune(`*?[\`, c) {
			b.WriteByte('\\')
		}
		b.WriteRune(c)
	}
	return b.String()
}
