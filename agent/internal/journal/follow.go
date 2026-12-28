// SPDX-License-Identifier: AGPL-3.0-only

package journal

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// folders are where journald keeps its files under the machine's root: on disk, and in memory
// where nothing is kept on disk.
var folders = []string{"var/log/journal", "run/log/journal"}

// maxFiles bounds the files that are looked at; the newest first.
const maxFiles = 200

// Line is one line of a followed program.
type Line struct {
	At time.Time
	// PID is the process that wrote it, UID and Comm its user and its program as the kernel told
	// journald: whoever has a shell can write under any name, but not as another program.
	PID, UID, Comm string
	Message        string
}

// Follower reads the lines some programs wrote to the machine's journal, each once.
type Follower struct {
	// Root is the machine's root folder; Programs are the names to follow (SYSLOG_IDENTIFIER).
	Root     string
	Programs []string

	files map[[16]byte]*followed
	paths map[string]*followed
	// newest is when the last line that was read was written.
	newest time.Time
}

// followed is a journal file that is known.
type followed struct {
	next  map[string]uint64 // by program: the number of its first entry that wasn't read
	stamp string            // an archived file's, once it is read to its end
	there bool
	// oldest is when its first entry was written.
	oldest time.Time
}

// Next hands over each line written since the last call (since `since` at the first one), file by
// file. At most `most` lines are read: more is true when some are left for the next call. An
// error in one file doesn't keep the others from being read; without any file it is fs.ErrNotExist.
func (f *Follower) Next(since time.Time, most int, each func(Line)) (more bool, err error) {
	if f.files == nil {
		f.files, f.paths, f.newest = map[[16]byte]*followed{}, map[string]*followed{}, since.Add(-time.Microsecond)
	}
	paths, err := f.list()
	if err != nil {
		f.paths = nil
		return false, err
	}
	for _, x := range f.files {
		x.there = false
	}
	// What a file that is new to us holds of before is known already: journald copies its files
	// from memory to the disk when the machine starts.
	from, left := f.newest, most
	known := map[string]*followed{}
	for _, p := range paths {
		x, err2 := f.file(p, from, &left, each)
		if err2 != nil {
			err = errors.Join(err, err2)
		}
		if x != nil {
			x.there, known[p] = true, x
		}
	}
	f.paths = known
	for id, x := range f.files {
		if !x.there {
			delete(f.files, id)
		}
	}
	return left <= 0, err
}

// Found says whether the last round could read a journal.
func (f *Follower) Found() bool { return len(f.paths) > 0 }

// Oldest is when the oldest entry that is still there was written, of any program; zero without a
// journal.
func (f *Follower) Oldest() time.Time {
	var out time.Time
	for _, x := range f.paths {
		if out.IsZero() || x.oldest.Before(out) {
			out = x.oldest
		}
	}
	return out
}

// list is the machine's own journal files, the oldest first.
func (f *Follower) list() ([]string, error) {
	id, err := os.ReadFile(filepath.Join(f.Root, "etc/machine-id"))
	if err != nil {
		return nil, err
	}
	type file struct {
		path string
		at   time.Time
	}
	var all []file
	why := fs.ErrNotExist
	for _, dir := range folders {
		dir = filepath.Join(f.Root, dir, strings.TrimSpace(string(id)))
		entries, err := os.ReadDir(dir)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				why = err
			}
			continue
		}
		for _, e := range entries {
			// system.journal and its archived ones; a user's own (user-1000.journal) aren't read.
			if !strings.HasPrefix(e.Name(), "system") || !strings.Contains(e.Name(), ".journal") {
				continue
			}
			if fi, err := e.Info(); err == nil {
				all = append(all, file{filepath.Join(dir, e.Name()), fi.ModTime()})
			}
		}
	}
	if len(all) == 0 {
		return nil, why
	}
	sort.Slice(all, func(i, j int) bool { return all[i].at.Before(all[j].at) })
	out := make([]string, 0, len(all))
	for _, a := range all[max(0, len(all)-maxFiles):] {
		out = append(out, a.path)
	}
	return out, nil
}

// file reads what is new in one file; from is how far the journal was read before this round.
func (f *Follower) file(path string, from time.Time, left *int, each func(Line)) (*followed, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	stamp := fi.ModTime().String()
	if x := f.paths[path]; x != nil && x.stamp == stamp {
		return x, nil
	}
	fd, err := os.Open(path) //nolint:gosec // a journal file of the machine
	if err != nil {
		return f.paths[path], err
	}
	defer func() { _ = fd.Close() }()
	j, err := Open(fd)
	if err != nil {
		return f.paths[path], err
	}
	x := f.files[j.ID]
	if x == nil {
		x = &followed{next: map[string]uint64{}}
		f.files[j.ID] = x
	}
	x.oldest = j.Oldest
	whole := true
	for _, program := range f.Programs {
		ok, err := f.program(j, x, program, from, left, each)
		if err != nil {
			return x, err
		}
		whole = whole && ok
	}
	if whole && strings.Contains(filepath.Base(path), "@") {
		x.stamp = stamp // archived: nothing is added to it
	}
	return x, nil
}

// program reads what is new of one program; false when some is left.
func (f *Follower) program(j *File, x *followed, program string, from time.Time, left *int, each func(Line)) (bool, error) {
	next, known := x.next[program]
	if !known && j.Newest.Before(from) {
		return true, nil
	}
	l, err := j.Find("SYSLOG_IDENTIFIER=" + program)
	if err != nil {
		return false, err
	}
	if !known {
		if next, err = f.start(j, l, from); err != nil {
			return false, err
		}
	}
	whole := true
	err = j.Entries(l, next, func(at int64) error {
		if *left <= 0 {
			whole = false
			return errStop
		}
		e, err := j.Read(at, "MESSAGE", "_PID", "_UID", "_COMM")
		if err != nil {
			return err
		}
		*left--
		next++
		if e.At.After(f.newest) {
			f.newest = e.At
		}
		each(Line{At: e.At, PID: e.Fields["_PID"], UID: e.Fields["_UID"], Comm: e.Fields["_COMM"], Message: e.Fields["MESSAGE"]})
		return nil
	})
	if l.N > 0 {
		x.next[program] = next
	}
	if errors.Is(err, errStop) {
		err = nil
	}
	return whole, err
}

// start is the first entry of a file that is new to us that wasn't read in another one.
func (f *Follower) start(j *File, l List, from time.Time) (uint64, error) {
	n, err := j.Since(l, from)
	if err != nil || n >= l.N {
		return n, err
	}
	at, err := j.at(l, n)
	if err != nil || at == 0 {
		return n, err
	}
	when, err := j.when(at)
	if err != nil || !when.Equal(from) {
		return n, err
	}
	return j.Since(l, from.Add(time.Microsecond))
}
