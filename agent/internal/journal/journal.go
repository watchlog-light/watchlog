// SPDX-License-Identifier: AGPL-3.0-only

// Package journal reads the lines of a few programs from systemd's journal files, without
// journalctl (the agent's image has none) and without going through the rest: each file indexes
// its entries by field, so a program's own list is followed from where the last look ended. It
// only reads, and only the fields it is asked for. The format is systemd's
// (https://systemd.io/JOURNAL_FILE_FORMAT), with its older and its newer variant.
package journal

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"math/bits"
	"slices"
	"time"
)

const (
	flagXZ = 1 << iota
	flagLZ4
	flagKeyed
	flagZstd
	flagCompact
	knownFlags = flagXZ | flagLZ4 | flagKeyed | flagZstd | flagCompact
)

const (
	typeData       = 1
	typeEntry      = 3
	typeEntryArray = 6

	headerSize = 208
	maxField   = 4096    // a field longer than this isn't one of ours
	maxChain   = 100_000 // objects of one hash chain, arrays of one list: a broken file ends
	maxCached  = 20_000
	atOnce     = 512 // entries of a list that are read together
)

// ErrFormat means the file isn't a journal, or one of a variant this package doesn't know.
var ErrFormat = errors.New("not a journal file this agent can read")

var le = binary.LittleEndian

// File is one journal file.
type File struct {
	// ID stays the file's when journald archives it under another name.
	ID [16]byte
	// Oldest and Newest are when its first and its last entry were written.
	Oldest, Newest time.Time

	r       io.ReaderAt
	compact bool
	keyed   bool
	table   int64
	buckets int64
	// other are fields that weren't wanted, by their place: most lines share them.
	other map[int64]struct{}
}

// Open reads a file's header.
func Open(r io.ReaderAt) (*File, error) {
	h := make([]byte, headerSize)
	if _, err := r.ReadAt(h, 0); err != nil {
		return nil, err
	}
	if string(h[:8]) != "LPKSHHRH" || le.Uint32(h[12:])&^uint32(knownFlags) != 0 {
		return nil, ErrFormat
	}
	f := &File{r: r, compact: h[12]&flagCompact != 0, keyed: h[12]&flagKeyed != 0,
		table: number(h[104:]), buckets: number(h[112:]) / 16,
		Oldest: time.UnixMicro(number(h[184:])), Newest: time.UnixMicro(number(h[192:])), other: map[int64]struct{}{}}
	copy(f.ID[:], h[24:40])
	if f.table == 0 || f.buckets == 0 {
		return nil, ErrFormat
	}
	return f, nil
}

// number is a place, a size or a time in microseconds; a broken one is only too large.
func number(b []byte) int64 {
	return int64(min(le.Uint64(b), 1<<62)) //nolint:gosec // bounded
}

func (f *File) read(at int64, n int) ([]byte, error) {
	b := make([]byte, n)
	_, err := f.r.ReadAt(b, at)
	return b, err
}

func (f *File) hash(b []byte) uint64 {
	if f.keyed {
		return siphash(le.Uint64(f.ID[:]), le.Uint64(f.ID[8:]), b)
	}
	return jenkins(b)
}

func (f *File) payloadAt() int {
	if f.compact {
		return 72
	}
	return 64
}

// List is where the entries of one "FIELD=value" are.
type List struct {
	first, array int64
	N            uint64
}

// Find gives the list of entries that hold exactly this field; N is 0 when there is none.
func (f *File) Find(field string) (List, error) {
	want := []byte(field)
	h := f.hash(want)
	b, err := f.read(f.table+int64(h%uint64(f.buckets))*16, 8) //nolint:gosec // both are small
	if err != nil {
		return List{}, err
	}
	at := number(b)
	for i := 0; at > 0 && i < maxChain; i++ {
		b, err := f.read(at, f.payloadAt()+len(want))
		if err != nil && !errors.Is(err, io.EOF) {
			return List{}, err
		}
		if b[0] != typeData {
			return List{}, ErrFormat
		}
		if le.Uint64(b[16:]) == h && b[1] == 0 && number(b[8:]) == int64(len(b)) && string(b[f.payloadAt():]) == field {
			return List{first: number(b[40:]), array: number(b[48:]), N: le.Uint64(b[56:])}, nil
		}
		at = number(b[24:])
	}
	return List{}, nil
}

// Entries calls each with the offsets of the list's entries from number `from` on.
func (f *File) Entries(l List, from uint64, each func(at int64) error) error {
	if l.N == 0 {
		return nil
	}
	if from == 0 {
		if err := each(l.first); err != nil {
			return err
		}
		from = 1
	}
	width := 8
	if f.compact {
		width = 4
	}
	// The arrays after the first entry: whole ones before `from` are stepped over by their size.
	begin, at := uint64(1), l.array
	for i := 0; at > 0 && begin < l.N && i < maxChain; i++ {
		b, err := f.read(at, 24)
		if err != nil {
			return err
		}
		size := le.Uint64(b[8:])
		if b[0] != typeEntryArray || size < 24 || size > 1<<30 {
			return ErrFormat
		}
		n := (size - 24) / uint64(width)
		if begin+n > from {
			skip := uint64(0)
			if from > begin {
				skip = from - begin
			}
			for last := min(n, l.N-begin); skip < last; {
				part := min(last-skip, atOnce)
				items, err := f.read(at+24+int64(skip)*int64(width), int(part)*width) //nolint:gosec // bounded by size
				if err != nil {
					return err
				}
				for ; len(items) > 0; items = items[width:] {
					e := f.item(items)
					if e == 0 {
						return nil // being written
					}
					if err := each(e); err != nil {
						return err
					}
				}
				skip += part
			}
		}
		begin += n
		at = number(b[16:])
	}
	return nil
}

// item is the place a list's next item holds.
func (f *File) item(b []byte) int64 {
	if f.compact {
		return int64(le.Uint32(b))
	}
	return number(b)
}

// Since is the number of the list's first entry that was written at or after t.
func (f *File) Since(l List, t time.Time) (uint64, error) {
	lo, hi := uint64(0), l.N
	for lo < hi {
		mid := lo + (hi-lo)/2
		at, err := f.at(l, mid)
		if err != nil {
			return 0, err
		}
		if at == 0 { // being written: nothing after it is there yet
			hi = mid
			continue
		}
		when, err := f.when(at)
		if err != nil {
			return 0, err
		}
		if when.Before(t) {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	return lo, nil
}

var errStop = errors.New("enough")

// at is the place of the list's entry n; 0 when it isn't written yet.
func (f *File) at(l List, n uint64) (int64, error) {
	var at int64
	err := f.Entries(l, n, func(e int64) error { at = e; return errStop })
	if errors.Is(err, errStop) {
		err = nil
	}
	return at, err
}

// when is the time of the entry at this place.
func (f *File) when(at int64) (time.Time, error) {
	b, err := f.read(at, 32)
	if err != nil {
		return time.Time{}, err
	}
	if b[0] != typeEntry {
		return time.Time{}, ErrFormat
	}
	return time.UnixMicro(number(b[24:])), nil
}

// Entry is what is read of one line.
type Entry struct {
	At     time.Time
	Fields map[string]string
}

// Read gives an entry's wanted fields (names of at most 30 letters), the same ones at each call:
// a field that isn't wanted is remembered by its place, since most lines share it.
func (f *File) Read(at int64, wanted ...string) (Entry, error) {
	b, err := f.read(at, 64)
	if err != nil {
		return Entry{}, err
	}
	size := le.Uint64(b[8:])
	if b[0] != typeEntry || size < 64 || size > 1<<20 {
		return Entry{}, ErrFormat
	}
	e := Entry{At: time.UnixMicro(number(b[24:])), Fields: map[string]string{}}
	items, err := f.read(at+64, int(size-64))
	if err != nil {
		return e, err
	}
	width := 16
	if f.compact {
		width = 4
	}
	for i := 0; i+width <= len(items); i += width {
		d := f.item(items[i:])
		if _, seen := f.other[d]; seen || d == 0 {
			continue
		}
		head, err := f.read(d, 16)
		if err != nil {
			return e, err
		}
		n := number(head[8:]) - int64(f.payloadAt())
		if head[0] != typeData || head[1] != 0 || n <= 0 || n > maxField {
			continue // compressed or long: not one of ours
		}
		// The name first: a field that isn't wanted is never read whole.
		p, err := f.read(d+int64(f.payloadAt()), int(min(n, 32)))
		if err != nil {
			return e, err
		}
		name, _, ok := bytes.Cut(p, []byte("="))
		if !ok || !slices.Contains(wanted, string(name)) {
			if len(f.other) < maxCached {
				f.other[d] = struct{}{}
			}
			continue
		}
		if n > int64(len(p)) {
			if p, err = f.read(d+int64(f.payloadAt()), int(n)); err != nil {
				return e, err
			}
		}
		e.Fields[string(p[:len(name)])] = string(p[len(name)+1:])
	}
	return e, nil
}

// siphash is SipHash-2-4, which newer files hash their fields with (keyed by the file's id).
func siphash(k0, k1 uint64, p []byte) uint64 {
	v0, v1, v2, v3 := k0^0x736f6d6570736575, k1^0x646f72616e646f6d, k0^0x6c7967656e657261, k1^0x7465646279746573
	round := func() {
		v0 += v1
		v1 = bits.RotateLeft64(v1, 13)
		v1 ^= v0
		v0 = bits.RotateLeft64(v0, 32)
		v2 += v3
		v3 = bits.RotateLeft64(v3, 16)
		v3 ^= v2
		v0 += v3
		v3 = bits.RotateLeft64(v3, 21)
		v3 ^= v0
		v2 += v1
		v1 = bits.RotateLeft64(v1, 17)
		v1 ^= v2
		v2 = bits.RotateLeft64(v2, 32)
	}
	n := len(p)
	for ; len(p) >= 8; p = p[8:] {
		m := le.Uint64(p)
		v3 ^= m
		round()
		round()
		v0 ^= m
	}
	last := uint64(n) << 56
	for i, c := range p {
		last |= uint64(c) << (8 * i)
	}
	v3 ^= last
	round()
	round()
	v0 ^= last
	v2 ^= 0xff
	for range 4 {
		round()
	}
	return v0 ^ v1 ^ v2 ^ v3
}

// jenkins is Bob Jenkins' lookup3 (hashlittle2), which older files hash their fields with.
func jenkins(p []byte) uint64 {
	a := uint32(0xdeadbeef) + uint32(len(p)) //nolint:gosec // a field's length
	b, c := a, a
	for len(p) > 12 {
		a += le.Uint32(p)
		b += le.Uint32(p[4:])
		c += le.Uint32(p[8:])
		a -= c
		a ^= bits.RotateLeft32(c, 4)
		c += b
		b -= a
		b ^= bits.RotateLeft32(a, 6)
		a += c
		c -= b
		c ^= bits.RotateLeft32(b, 8)
		b += a
		a -= c
		a ^= bits.RotateLeft32(c, 16)
		c += b
		b -= a
		b ^= bits.RotateLeft32(a, 19)
		a += c
		c -= b
		c ^= bits.RotateLeft32(b, 4)
		b += a
		p = p[12:]
	}
	if len(p) == 0 {
		return uint64(c)<<32 | uint64(b)
	}
	var tail [12]byte
	copy(tail[:], p)
	a += le.Uint32(tail[:])
	b += le.Uint32(tail[4:])
	c += le.Uint32(tail[8:])
	c ^= b
	c -= bits.RotateLeft32(b, 14)
	a ^= c
	a -= bits.RotateLeft32(c, 11)
	b ^= a
	b -= bits.RotateLeft32(a, 25)
	c ^= b
	c -= bits.RotateLeft32(b, 16)
	a ^= c
	a -= bits.RotateLeft32(c, 4)
	b ^= a
	b -= bits.RotateLeft32(a, 14)
	c ^= b
	c -= bits.RotateLeft32(b, 24)
	return uint64(c)<<32 | uint64(b)
}
