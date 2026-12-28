// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/pkgs"
)

// List is the part of the list of holes attackers use (CISA's) that concerns one distribution
// release, with the version that fixed each one there (ADR-351). It comes from the backend; what
// it is compared with stays on the machine.
type List struct {
	Date string    `json:"date"`
	Kind pkgs.Kind `json:"kind"`
	// Packages are by source package.
	Packages map[string][]Fix `json:"packages"`
}

// Fix is the version of a source package that closed a hole. Streams are the versions that did
// so in a minor release of its own (RHEL's "9_2"), which are older than Fixed and as good.
type Fix struct {
	CVE     string            `json:"cve"`
	Fixed   string            `json:"fixed"`
	Streams map[string]string `json:"streams,omitempty"`
}

// closed says whether an installed version has the fix.
func (f Fix) closed(k pkgs.Kind, installed string) bool {
	if k.Compare(installed, f.Fixed) >= 0 {
		return true
	}
	if s := stream(installed); s != "" {
		if v, ok := f.Streams[s]; ok {
			return k.Compare(installed, v) >= 0
		}
	}
	return false
}

// stream is the minor release an rpm was built for: "9_2" of "5.14.0-284.el9_2".
func stream(version string) string {
	i := strings.LastIndex(version, ".el")
	if i < 0 {
		return ""
	}
	s := version[i+3:]
	if j := strings.IndexByte(s, '.'); j >= 0 {
		s = s[:j]
	}
	if !strings.Contains(s, "_") {
		return ""
	}
	return s
}

// installed is what the package database says, read again only when it changed.
type installed struct {
	kind    pkgs.Kind
	version map[string]pkgs.Package // by source package: the oldest version of its packages
	names   map[string][]string     // by source package: its installed packages
	kernels []pkgs.Package          // every installed kernel image
}

// maxNames is how many installed packages of one source are named.
const maxNames = 12

// Holes compares the machine's packages with the list.
type Holes struct {
	// Root is the machine's root folder.
	Root string
	// Get fetches the list for a distribution release (status, body, ETag); the sender's Get.
	Get func(ctx context.Context, query, etag string) (int, []byte, string, error)
	Log *slog.Logger
	// Early is how soon Run looks again for the system it doesn't know yet; 2 seconds when 0.
	Early time.Duration

	mu      sync.Mutex
	list    *List
	noList  bool
	etag    string
	db      *installed
	dbErr   error
	dbStamp string
}

// Fetch asks for the list once; the last good one stays on any error.
func (h *Holes) Fetch(ctx context.Context, o *OS) error {
	if h.Get == nil || o == nil || o.ID == "" {
		return nil
	}
	h.mu.Lock()
	etag := h.etag
	h.mu.Unlock()
	status, body, tag, err := h.Get(ctx, "os="+queryWord(o.ID)+"&version="+queryWord(o.Version), etag)
	if err != nil {
		return err
	}
	switch status {
	case http.StatusNotModified:
		return nil
	case http.StatusNotFound:
		h.mu.Lock()
		h.noList, h.list, h.etag = true, nil, ""
		h.mu.Unlock()
		return nil
	case http.StatusOK:
	default:
		return fmt.Errorf("security list: HTTP %d", status)
	}
	var l List
	if err := json.Unmarshal(body, &l); err != nil {
		return err
	}
	if l.Kind != pkgs.Deb && l.Kind != pkgs.RPM {
		return fmt.Errorf("security list: unknown kind %q", l.Kind)
	}
	h.mu.Lock()
	h.noList, h.list, h.etag = false, &l, tag
	h.mu.Unlock()
	return nil
}

// queryWord keeps what an os-release ID or version is made of.
func queryWord(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '-' || r == '_' {
			return r
		}
		return -1
	}, strings.ToLower(s))
}

// Look compares and answers the holes, the state of the packages' and the kernel's part, and the
// kernel that waits for a restart.
func (h *Holes) Look(o *OS) (holes []Hole, packages, kernel, waiting, date string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.read()
	switch {
	case errors.Is(h.dbErr, fs.ErrPermission):
		return nil, WhyDenied, WhyDenied, "", ""
	case h.dbErr != nil:
		return nil, WhyFormat, WhyFormat, "", ""
	}
	running, known := h.db.running(o.Kernel)
	if known {
		waiting = h.db.newer(running)
	}
	switch {
	case h.noList:
		return nil, WhyNoList, WhyNoList, waiting, ""
	case h.list == nil:
		return nil, WhyListMissing, WhyListMissing, waiting, ""
	case h.list.Kind != h.db.kind:
		return nil, WhyFormat, WhyFormat, waiting, ""
	}
	l := h.list
	for source, p := range h.db.version {
		if hole, ok := l.compare(source, p.SourceVersion); ok {
			hole.Names = h.db.named(source)
			holes = append(holes, hole)
		}
	}
	switch {
	case !known:
		kernel = WhyForeign
	case livePatched(os.DirFS(h.root())):
		kernel = WhyLivePatch
	default:
		kernel = OK
		if hole, ok := l.compare(kernelSource(running.Source), running.SourceVersion); ok {
			hole.Kernel = true
			holes = append(holes, hole)
		}
	}
	sort.Slice(holes, func(i, j int) bool { return holes[i].Package < holes[j].Package })
	return holes, OK, kernel, waiting, l.Date
}

// compare is the hole of an installed source package: every CVE it doesn't have the fix for, and
// the newest version that fixes them all.
func (l *List) compare(source, version string) (Hole, bool) {
	out := Hole{Package: source, Installed: version}
	for _, f := range l.Packages[source] {
		if f.closed(l.Kind, version) {
			continue
		}
		out.CVEs = append(out.CVEs, f.CVE)
		if out.Fixed == "" || l.Kind.Compare(f.Fixed, out.Fixed) > 0 {
			out.Fixed = f.Fixed
		}
	}
	sort.Strings(out.CVEs)
	return out, len(out.CVEs) > 0
}

func (h *Holes) root() string {
	if h.Root == "" {
		return "/"
	}
	return h.Root
}

// databases are where the package database can be, in the order they are looked for.
var databases = []struct {
	path string
	kind pkgs.Kind
}{
	{"var/lib/dpkg/status", pkgs.Deb},
	{"var/lib/rpm/rpmdb.sqlite", pkgs.RPM},
	{"usr/lib/sysimage/rpm/rpmdb.sqlite", pkgs.RPM},
	{"var/lib/rpm/Packages", pkgs.RPM},
}

// read reads the package database when its file changed since the last look.
func (h *Holes) read() {
	for _, d := range databases {
		p := filepath.Join(h.root(), d.path)
		fi, err := os.Stat(p)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			h.db, h.dbErr, h.dbStamp = nil, err, ""
			return
		}
		stamp := fmt.Sprintf("%s %d %d", p, fi.Size(), fi.ModTime().UnixNano())
		if stamp == h.dbStamp {
			return
		}
		f, err := os.Open(p) //nolint:gosec // the package database under the machine's root
		if err != nil {
			h.db, h.dbErr, h.dbStamp = nil, err, ""
			return
		}
		db := &installed{kind: d.kind, version: map[string]pkgs.Package{}, names: map[string][]string{}}
		switch {
		case d.kind == pkgs.Deb:
			err = pkgs.Dpkg(f, db.add)
		case strings.HasSuffix(d.path, ".sqlite"):
			err = pkgs.ReadRPM(f, db.add)
		default:
			err = pkgs.ReadBDB(f, db.add)
		}
		_ = f.Close()
		if err != nil {
			db = nil
		}
		h.db, h.dbErr, h.dbStamp = db, err, stamp
		return
	}
	h.db, h.dbErr, h.dbStamp = nil, pkgs.ErrFormat, ""
}

// add keeps a package under its source. A kernel is kept on its own: several are installed side
// by side, and only the one that runs counts.
func (db *installed) add(p pkgs.Package) {
	if isKernel(p.Name) {
		db.kernels = append(db.kernels, p)
		return
	}
	if strings.HasPrefix(p.Source, "linux") && kernelSource(p.Source) == "linux" || strings.HasPrefix(p.Name, "kernel") {
		return // headers, tools and module packages of a kernel
	}
	if prev, there := db.version[p.Source]; !there || db.kind.Compare(p.SourceVersion, prev.SourceVersion) < 0 {
		db.version[p.Source] = p
	}
	db.names[p.Source] = append(db.names[p.Source], p.Name)
}

// named are a source's installed packages, each once (a package can be there for two
// architectures).
func (db *installed) named(source string) []string {
	names := slices.Clone(db.names[source])
	slices.Sort(names)
	names = slices.Compact(names)
	return names[:min(len(names), maxNames)]
}

// isKernel says whether a package is a kernel's image, not its headers or modules.
func isKernel(name string) bool {
	if rest, ok := strings.CutPrefix(name, "linux-image-"); ok {
		rest = strings.TrimPrefix(rest, "unsigned-")
		return rest != "" && digit(rest[0]) && !strings.HasSuffix(rest, "-dbg") && !strings.HasSuffix(rest, "-dbgsym")
	}
	switch name {
	case "kernel-core", "kernel-rt-core", "kernel-64k-core", "kernel-uek-core":
		return true
	}
	return false
}

// kernelSource is the source a kernel's fixes are listed under: Debian's and Ubuntu's signed
// images are built from "linux-signed…" beside the source itself.
func kernelSource(source string) string {
	switch {
	case strings.HasPrefix(source, "linux-signed-amd64"), strings.HasPrefix(source, "linux-signed-arm64"), strings.HasPrefix(source, "linux-signed-i386"):
		return "linux"
	case strings.HasPrefix(source, "linux-signed"):
		return "linux" + strings.TrimPrefix(source, "linux-signed")
	}
	return source
}

// release is the `uname -r` an installed kernel runs as.
func release(p pkgs.Package) string {
	if rest, ok := strings.CutPrefix(p.Name, "linux-image-"); ok {
		return strings.TrimPrefix(rest, "unsigned-")
	}
	return p.Version
}

// running finds the package of the kernel that runs; false on a machine whose kernel isn't its
// own (a container sold as a server).
func (db *installed) running(uname string) (pkgs.Package, bool) {
	for _, k := range db.kernels {
		r := release(k)
		// rpm's release has no architecture: 5.14.0-427.el9_4 runs as 5.14.0-427.el9_4.x86_64.
		if r == uname || strings.HasPrefix(uname, r+".") {
			return k, true
		}
	}
	return pkgs.Package{}, false
}

// flavour is a kernel's line: "generic" of 6.8.0-142-generic, "cloud-amd64" of
// 6.1.0-28-cloud-amd64, the package's name with rpm.
func (db *installed) flavour(k pkgs.Package) string {
	if db.kind == pkgs.RPM {
		return k.Name
	}
	parts := strings.Split(release(k), "-")
	for len(parts) > 0 && parts[0] != "" && digit(parts[0][0]) {
		parts = parts[1:]
	}
	return strings.Join(parts, "-")
}

func digit(c byte) bool { return c >= '0' && c <= '9' }

// newer is the release of an installed kernel of the running one's line that is newer: it waits
// for a restart. "" when none is.
func (db *installed) newer(running pkgs.Package) string {
	best := running
	for _, k := range db.kernels {
		if db.flavour(k) == db.flavour(running) && db.kind.Compare(k.Version, best.Version) > 0 {
			best = k
		}
	}
	if best.Version == running.Version {
		return ""
	}
	return release(best)
}

// Run fetches the list every interval until ctx ends, sooner while there is none.
func (h *Holes) Run(ctx context.Context, o func() *OS, interval time.Duration) {
	for {
		wait := interval
		if system := o(); system == nil {
			wait = h.early() // the machine hasn't been looked at yet
		} else if err := h.Fetch(ctx, system); err != nil {
			wait = min(interval, 5*time.Minute)
			if h.Log != nil && ctx.Err() == nil {
				h.Log.Debug("the security list wasn't fetched", "err", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func (h *Holes) early() time.Duration {
	if h.Early > 0 {
		return h.Early
	}
	return 2 * time.Second
}
