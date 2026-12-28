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

// ReadRPM reads rpm's SQLite database (RHEL 9, Fedora, openSUSE) and hands each installed package to
// keep.
func ReadRPM(r io.ReaderAt, keep func(Package)) error {
	db, err := openSQLite(r)
	if err != nil {
		return err
	}
	return db.table("Packages", func(blob []byte) {
		if p, ok := header(blob); ok {
			keep(p)
		}
	})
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
	// "sudo-1.9.5p2-10.el9_3.src.rpm": the source's name is what stands before its last two dashes.
	p.Source, p.SourceVersion = p.Name, p.Version
	if name, ok := sourceName(source); ok {
		p.Source = name
	}
	return p, true
}

func sourceName(srpm string) (string, bool) {
	s := strings.TrimSuffix(srpm, ".src.rpm")
	if s == srpm {
		return "", false
	}
	for range 2 {
		i := strings.LastIndexByte(s, '-')
		if i <= 0 {
			return "", false
		}
		s = s[:i]
	}
	return s, true
}

func cstring(b []byte) string {
	if i := strings.IndexByte(string(b[:min(len(b), 512)]), 0); i >= 0 {
		return string(b[:i])
	}
	return ""
}
