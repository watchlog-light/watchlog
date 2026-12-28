// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"encoding/binary"
	"fmt"
	"io"
)

// A Berkeley DB hash file, as far as rpm's Packages needs it: pages with a header of 26 bytes
// (next page at 16, entries at 20, the used bytes of an overflow page at 22, type at 25), a hash
// page's entries as offsets behind it, key and value in turn, and every value of any size on a
// chain of overflow pages.
const (
	bdbMagic     = 0x061561
	bdbHeader    = 26
	bdbMeta      = 8
	bdbHashOld   = 2
	bdbHash      = 13
	bdbOverflow  = 7
	bdbOffPage   = 3
	bdbMaxPages  = 1 << 20
	bdbMaxHeader = 16 << 20
)

// ReadBDB reads rpm's older database (RHEL 7 and 8, Amazon Linux 2) and hands each installed
// package to keep.
func ReadBDB(r io.ReaderAt, keep func(Package)) error {
	le := binary.LittleEndian
	var head [64]byte
	if _, err := r.ReadAt(head[:], 0); err != nil || le.Uint32(head[12:]) != bdbMagic || head[25] != bdbMeta {
		return ErrFormat
	}
	size, last := int64(le.Uint32(head[20:])), le.Uint32(head[32:])
	if size < 512 || size > 64<<10 || size&(size-1) != 0 || last > bdbMaxPages {
		return ErrFormat
	}
	page, over := make([]byte, size), make([]byte, size)
	for n := range last + 1 {
		at := int64(n) * size
		if _, err := r.ReadAt(page[:bdbHeader], at); err != nil {
			return fmt.Errorf("rpm database, page %d: %w", n, err)
		}
		if t := page[25]; t != bdbHash && t != bdbHashOld {
			continue
		}
		if _, err := r.ReadAt(page, at); err != nil {
			return fmt.Errorf("rpm database, page %d: %w", n, err)
		}
		for i := 1; i < int(le.Uint16(page[20:])) && bdbHeader+2*i+2 <= len(page); i += 2 {
			off := int(le.Uint16(page[bdbHeader+2*i:]))
			if off+12 > len(page) || page[off] != bdbOffPage {
				continue
			}
			blob, err := bdbChain(r, over, le.Uint32(page[off+4:]), int64(le.Uint32(page[off+8:])))
			if err != nil {
				return err
			}
			if p, ok := header(blob); ok {
				keep(p)
			}
		}
	}
	return nil
}

// bdbChain reads a value of length bytes from the overflow pages that begin at page n.
func bdbChain(r io.ReaderAt, page []byte, n uint32, length int64) ([]byte, error) {
	if length > bdbMaxHeader {
		return nil, ErrFormat
	}
	out := make([]byte, 0, length)
	for n != 0 && int64(len(out)) < length {
		if _, err := r.ReadAt(page, int64(n)*int64(len(page))); err != nil {
			return nil, fmt.Errorf("rpm database, page %d: %w", n, err)
		}
		used := int(binary.LittleEndian.Uint16(page[22:]))
		if page[25] != bdbOverflow || used == 0 || bdbHeader+used > len(page) {
			return nil, ErrFormat
		}
		out = append(out, page[bdbHeader:bdbHeader+used]...)
		n = binary.LittleEndian.Uint32(page[16:])
	}
	return out, nil
}
