// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"encoding/binary"
	"io"
	"strconv"
	"strings"
)

// rpm's header tags that are read.
const (
	tagName      = 1000
	tagVersion   = 1001
	tagRelease   = 1002
	tagEpoch     = 1003
	tagSourceRPM = 1044
)

// Files asks for the files of the installed packages too: Wanted chooses by path, without the slash
// before it, and Keep gets those. Its zero value asks for none.
type Files struct {
	Wanted func(path []byte) bool
	Keep   func(File)
}

// ReadRPM reads rpm's SQLite database (RHEL 9, Fedora, openSUSE) and hands each installed package to
// keep.
func ReadRPM(r io.ReaderAt, keep func(Package), f Files) error {
	db, err := openSQLite(r)
	if err != nil {
		return err
	}
	return db.table("Packages", func(blob []byte) { f.header(blob, keep) })
}

// header hands over the package of an rpm header, and its files when they are asked for.
func (f Files) header(blob []byte, keep func(Package)) {
	p, ok := header(blob)
	if !ok {
		return
	}
	keep(p)
	if f.Wanted != nil {
		n := int(binary.BigEndian.Uint32(blob)) // header has checked it
		files(blob[8:8+n*16], blob[8+n*16:], p.Name, f.Wanted, f.Keep)
	}
}

// header reads a package's name, version and source from an rpm header: the number of entries
// and the size of the data, the entries (tag, type, offset, count), then the data.
func header(b []byte) (Package, bool) {
	if len(b) < 8 {
		return Package{}, false
	}
	n, size := int(binary.BigEndian.Uint32(b)), int(binary.BigEndian.Uint32(b[4:]))
	if n <= 0 || n > 64<<10 || size < 0 || len(b) < 8+n*16+size {
		return Package{}, false
	}
	entries, data := b[8:8+n*16], b[8+n*16:8+n*16+size]
	var p Package
	var version, release, source string
	epoch := uint32(0)
	for i := 0; i < n; i++ {
		e := entries[i*16:]
		tag, off := binary.BigEndian.Uint32(e), int(binary.BigEndian.Uint32(e[8:]))
		if off < 0 || off >= len(data) {
			continue
		}
		switch tag {
		case tagName:
			p.Name = cstring(data[off:])
		case tagVersion:
			version = cstring(data[off:])
		case tagRelease:
			release = cstring(data[off:])
		case tagSourceRPM:
			source = cstring(data[off:])
		case tagEpoch:
			if off+4 <= len(data) {
				epoch = binary.BigEndian.Uint32(data[off:])
			}
		}
	}
	if p.Name == "" || version == "" || p.Name == "gpg-pubkey" {
		return Package{}, false
	}
	p.Version = version + "-" + release
	if epoch > 0 {
		p.Version = strconv.FormatUint(uint64(epoch), 10) + ":" + p.Version
	}
	// The source has a version of its own: nss-3.124.0-5.el9_8.src.rpm also builds nspr 4.39.0. It
	// has no epoch there, and none in the list either.
	p.Source, p.SourceVersion = p.Name, version+"-"+release
	if name, v, ok := sourceOf(source); ok {
		p.Source, p.SourceVersion = name, v
	}
	return p, true
}

// sourceOf takes "sudo-1.9.5p2-10.el9_3.src.rpm" apart: the version is what stands after its last
// two dashes.
func sourceOf(srpm string) (name, version string, ok bool) {
	s := strings.TrimSuffix(strings.TrimSuffix(srpm, ".src.rpm"), ".nosrc.rpm")
	if s == srpm {
		return "", "", false
	}
	i := strings.LastIndexByte(s, '-')
	if i <= 0 {
		return "", "", false
	}
	if i = strings.LastIndexByte(s[:i], '-'); i <= 0 {
		return "", "", false
	}
	return s[:i], s[i+1:], true
}

func cstring(b []byte) string {
	if i := strings.IndexByte(string(b[:min(len(b), 512)]), 0); i >= 0 {
		return string(b[:i])
	}
	return ""
}
