// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"encoding/binary"
	"errors"
	"io"
)

// sqlite reads one table of an SQLite file, front to back: what rpm's database needs, without an
// SQL engine in the agent. The format is documented at https://sqlite.org/fileformat2.html.
type sqlite struct {
	r        io.ReaderAt
	pageSize int
	usable   int
}

var (
	errSQLite = errors.New("not an SQLite database this agent can read")
	errTable  = errors.New("the table isn't in the database")
)

// maxPages and maxBlob bound what a damaged file can make the reader do.
const (
	maxPages = 1 << 20
	maxBlob  = 64 << 20
)

func openSQLite(r io.ReaderAt) (*sqlite, error) {
	head := make([]byte, 100)
	if _, err := r.ReadAt(head, 0); err != nil || string(head[:16]) != "SQLite format 3\x00" {
		return nil, errSQLite
	}
	size := int(binary.BigEndian.Uint16(head[16:]))
	if size == 1 {
		size = 65536
	}
	if size < 512 || size&(size-1) != 0 {
		return nil, errSQLite
	}
	return &sqlite{r: r, pageSize: size, usable: size - int(head[20])}, nil
}

func (db *sqlite) page(n uint32) ([]byte, error) {
	if n == 0 {
		return nil, errSQLite
	}
	b := make([]byte, db.pageSize)
	_, err := db.r.ReadAt(b, int64(n-1)*int64(db.pageSize))
	if errors.Is(err, io.EOF) {
		err = errSQLite
	}
	return b, err
}

// table hands the largest blob or text column of each row to row.
func (db *sqlite) table(name string, row func([]byte)) error {
	var root uint32
	err := db.walk(1, func(payload []byte) error {
		// sqlite_schema: type, name, tbl_name, rootpage, sql.
		cols := record(payload)
		if len(cols) >= 4 && string(cols[0].b) == "table" && string(cols[1].b) == name {
			root = uint32(cols[3].n) //nolint:gosec // a page number
		}
		return nil
	})
	if err != nil {
		return err
	}
	if root == 0 {
		return errTable
	}
	return db.walk(root, func(payload []byte) error {
		var widest []byte
		for _, c := range record(payload) {
			if len(c.b) > len(widest) {
				widest = c.b
			}
		}
		row(widest)
		return nil
	})
}

// walk visits every row of a table's b-tree. seen bounds it: a page is never read twice.
func (db *sqlite) walk(root uint32, f func(payload []byte) error) error {
	seen := map[uint32]bool{}
	stack := []uint32{root}
	for len(stack) > 0 {
		n := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if seen[n] || len(seen) > maxPages {
			return errSQLite
		}
		seen[n] = true
		b, err := db.page(n)
		if err != nil {
			return err
		}
		h := 0
		if n == 1 {
			h = 100 // the file's own header stands first
		}
		cells := int(binary.BigEndian.Uint16(b[h+3:]))
		switch b[h] {
		case 0x05: // an interior page of a table
			if h+12+cells*2 > len(b) {
				return errSQLite
			}
			stack = append(stack, binary.BigEndian.Uint32(b[h+8:]))
			for i := cells - 1; i >= 0; i-- {
				at := int(binary.BigEndian.Uint16(b[h+12+i*2:]))
				if at+4 > len(b) {
					return errSQLite
				}
				stack = append(stack, binary.BigEndian.Uint32(b[at:]))
			}
		case 0x0d: // a leaf
			if h+8+cells*2 > len(b) {
				return errSQLite
			}
			for i := 0; i < cells; i++ {
				payload, err := db.cell(b, int(binary.BigEndian.Uint16(b[h+8+i*2:])))
				if err != nil {
					return err
				}
				if err := f(payload); err != nil {
					return err
				}
			}
		default:
			return errSQLite
		}
	}
	return nil
}

// cell reads a leaf cell's payload with its overflow pages.
func (db *sqlite) cell(b []byte, at int) ([]byte, error) {
	if at >= len(b) {
		return nil, errSQLite
	}
	size, n := varint(b[at:])
	at += n
	_, n = varint(b[min(at, len(b)):]) // the row's id
	at += n
	if size > maxBlob {
		return nil, errSQLite
	}
	total, local := int(size), int(size) //nolint:gosec // bounded just above
	if most := db.usable - 35; total > most {
		least := (db.usable-12)*32/255 - 23
		local = least + (total-least)%(db.usable-4)
		if local > most {
			local = least
		}
	}
	if at+local > len(b) {
		return nil, errSQLite
	}
	if local == total {
		return b[at : at+local], nil
	}
	if at+local+4 > len(b) {
		return nil, errSQLite
	}
	out := append(make([]byte, 0, total), b[at:at+local]...)
	next := binary.BigEndian.Uint32(b[at+local:])
	for len(out) < total {
		p, err := db.page(next)
		if err != nil {
			return nil, err
		}
		next = binary.BigEndian.Uint32(p)
		out = append(out, p[4:4+min(db.usable-4, total-len(out))]...)
	}
	return out, nil
}

type column struct {
	n int64
	b []byte
}

// record splits a row's payload into its columns.
func record(p []byte) []column {
	size, n := varint(p)
	if size > uint64(len(p)) {
		return nil
	}
	head, body := p[min(n, int(size)):size], p[size:] //nolint:gosec // bounded by the payload
	var out []column
	for len(head) > 0 {
		kind, n := varint(head)
		head = head[n:]
		var c column
		width := 0
		switch {
		case kind >= 12:
			if w := (kind - 12) / 2; w <= uint64(len(body)) { //nolint:gosec // compared
				width = int(w) //nolint:gosec // bounded by the body
			} else {
				return nil
			}
			c.b = body[:width]
		case kind >= 1 && kind <= 6:
			width = []int{0, 1, 2, 3, 4, 6, 8}[kind] //nolint:gosec // 1 to 6
			if width > len(body) {
				return nil
			}
			for _, x := range body[:width] {
				c.n = c.n<<8 | int64(x)
			}
		case kind == 7:
			width = 8
			if width > len(body) {
				return nil
			}
		case kind == 9:
			c.n = 1
		}
		body = body[width:]
		out = append(out, c)
	}
	return out
}

// varint reads SQLite's variable-length number: at most 9 bytes, the last one whole.
func varint(b []byte) (uint64, int) {
	var v uint64
	for i := 0; i < 9 && i < len(b); i++ {
		if i == 8 {
			return v<<8 | uint64(b[i]), 9
		}
		v = v<<7 | uint64(b[i]&0x7f)
		if b[i] < 0x80 {
			return v, i + 1
		}
	}
	return v, max(1, min(len(b), 9))
}
