// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bytes"
	"encoding/binary"
	"io/fs"
	"path"
	"strings"
)

// File is a file that belongs to a package.
type File struct {
	Path    string // from the root, without a slash before it
	Package string
	// Sum is its checksum as the package says it, in hex (MD5, SHA-1, SHA-256 or SHA-512, by its
	// length); "" for none: a folder, a link, a package without checksums.
	Sum string
	// Setting: the admin may change it, so that another checksum is nothing to tell.
	Setting bool
}

// DpkgOwned hands every path below info (dpkg's folder of lists) that wanted lets through. One
// file for each package is read.
func DpkgOwned(info fs.FS, wanted func(path []byte) bool, keep func(string)) error {
	lists, err := fs.Glob(info, "*.list")
	if err != nil {
		return err
	}
	for _, l := range lists {
		b, err := fs.ReadFile(info, l)
		if err != nil {
			return err
		}
		for len(b) > 0 {
			var line []byte
			line, b, _ = bytes.Cut(b, []byte("\n"))
			line = bytes.TrimPrefix(line, []byte("/"))
			if wanted(line) {
				keep(string(line))
			}
		}
	}
	return nil
}

// DpkgSums hands the files of the named packages with their checksums. A package that isn't
// installed, or brings none, gives nothing.
func DpkgSums(info fs.FS, packages []string, keep func(File)) error {
	for _, p := range packages {
		names, err := fs.Glob(info, p+".md5sums")
		if err != nil {
			return err
		}
		more, err := fs.Glob(info, p+":*.md5sums") // libc6:amd64
		if err != nil {
			return err
		}
		for _, n := range append(names, more...) {
			b, err := fs.ReadFile(info, n)
			if err != nil {
				return err
			}
			for _, line := range strings.Split(string(b), "\n") {
				sum, file, ok := strings.Cut(line, "  ")
				if ok && len(sum) == 32 {
					keep(File{Path: path.Clean(strings.TrimPrefix(file, "/")), Package: p, Sum: sum})
				}
			}
		}
	}
	return nil
}

// Diverted are the paths that dpkg puts elsewhere because another package or the admin keeps its
// own there (dpkg-divert): lines of three, the path first.
func Diverted(b []byte) map[string]bool {
	out := map[string]bool{}
	lines := strings.Split(string(b), "\n")
	for i := 0; i+2 < len(lines); i += 3 {
		out[strings.TrimPrefix(lines[i], "/")] = true
	}
	return out
}

// More of rpm's header tags: a package's files, their folders apart from their names.
const (
	tagFileDigests = 1035
	tagFileFlags   = 1037
	tagDirIndexes  = 1116
	tagBaseNames   = 1117
	tagDirNames    = 1118

	flagConfig = 1
	flagGhost  = 1 << 6
	maxFiles   = 200_000
)

// files hands an rpm header's files that wanted lets through; path is only valid during the call.
func files(entries, data []byte, name string, wanted func(path []byte) bool, keep func(File)) {
	var bases, dirs, sums, index, flags []byte
	n, nd := 0, 0
	for i := 0; i+16 <= len(entries); i += 16 {
		off, count := int(binary.BigEndian.Uint32(entries[i+8:])), int(binary.BigEndian.Uint32(entries[i+12:]))
		if off < 0 || off >= len(data) || count <= 0 || count > maxFiles {
			continue
		}
		switch at := data[off:]; binary.BigEndian.Uint32(entries[i:]) {
		case tagBaseNames:
			bases, n = at, count
		case tagDirNames:
			dirs, nd = at, count
		case tagDirIndexes:
			index = at[:min(len(at), 4*count)]
		case tagFileFlags:
			flags = at[:min(len(at), 4*count)]
		case tagFileDigests:
			sums = at
		}
	}
	if n == 0 || nd == 0 || len(index) < 4*n {
		return
	}
	folders := make([][]byte, 0, min(nd, 1024))
	for range nd {
		var d []byte
		d, dirs, _ = bytes.Cut(dirs, []byte{0})
		folders = append(folders, d)
	}
	p := make([]byte, 0, 256)
	for i := range n {
		var base, sum []byte
		base, bases, _ = bytes.Cut(bases, []byte{0})
		sum, sums, _ = bytes.Cut(sums, []byte{0})
		d := int(binary.BigEndian.Uint32(index[4*i:]))
		if d < 0 || d >= len(folders) || len(base) == 0 {
			continue
		}
		p = append(append(p[:0], bytes.TrimPrefix(folders[d], []byte("/"))...), base...)
		if !wanted(p) {
			continue
		}
		f := File{Path: string(p), Package: name, Sum: string(sum)}
		if len(flags) >= 4*(i+1) {
			flag := binary.BigEndian.Uint32(flags[4*i:])
			f.Setting = flag&flagConfig != 0
			if flag&flagGhost != 0 {
				f.Sum = ""
			}
		}
		keep(f)
	}
}
