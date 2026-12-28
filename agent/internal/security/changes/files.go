// SPDX-License-Identifier: AGPL-3.0-only

package changes

import (
	"errors"
	"io"
	"io/fs"
	"path"
	"strings"
)

const maxFile = 1 << 20

// read reads a file of the machine up to a megabyte.
func read(root fs.FS, name string) ([]byte, error) {
	f, err := root.Open(Resolve(root, name))
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	if fi, err := f.Stat(); err != nil || !fi.Mode().IsRegular() {
		return nil, fs.ErrNotExist
	}
	return io.ReadAll(io.LimitReader(f, maxFile))
}

// Resolve follows the links in a path of the machine as the machine does: one that begins with a
// slash starts at the machine's root, not at the agent's own.
func Resolve(root fs.FS, name string) string {
	done, rest := "", strings.TrimPrefix(path.Clean("/"+name), "/")
	for hops := 0; rest != "" && hops < 40; {
		part, more, _ := strings.Cut(rest, "/")
		at := path.Join(done, part)
		to, err := fs.ReadLink(root, at)
		if err != nil {
			done, rest = at, more // a file, a folder or nothing
			continue
		}
		hops++
		if !path.IsAbs(to) {
			to = "/" + path.Join(done, to)
		}
		done, rest = "", strings.TrimPrefix(path.Clean(path.Join(to, more)), "/")
	}
	if done == "" {
		return "."
	}
	return done
}

// farMounts are the folders of the machine that lie on another one's disk.
func farMounts(proc fs.FS) []string {
	if proc == nil {
		return nil
	}
	b, err := fs.ReadFile(proc, "1/mounts")
	if err != nil {
		return nil
	}
	var out []string
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		switch kind := f[2]; {
		case strings.HasPrefix(kind, "nfs"), kind == "cifs", kind == "smb3", kind == "autofs", kind == "ceph", kind == "glusterfs", kind == "afs",
			strings.HasPrefix(kind, "fuse."), kind == "9p", kind == "lustre":
			if f[1] != "/" && !strings.HasPrefix(f[1], "/proc") && !strings.HasPrefix(f[1], "/sys") {
				out = append(out, strings.ReplaceAll(f[1], `\040`, " "))
			}
		}
	}
	return out
}

func far(mounts []string, p string) bool {
	for _, m := range mounts {
		if p == m || strings.HasPrefix(p, m+"/") {
			return true
		}
	}
	return false
}

// Why a part couldn't be looked at, in the report's words (security.Report.Looked).
const (
	ok         = "ok"
	whyDenied  = "denied"
	whyAbsent  = "absent"
	whyFormat  = "format"
	whyPartly  = "partly"
	whyWaiting = "waiting"
)

func why(err error) string {
	switch {
	case err == nil:
		return ok
	case errors.Is(err, fs.ErrPermission):
		return whyDenied
	}
	return whyAbsent
}
