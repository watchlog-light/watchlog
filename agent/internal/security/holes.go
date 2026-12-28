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

// Holes compares the machine's packages with the list.
type Holes struct {
	// Root is the machine's root folder, Packages its package database.
	Root     string
	Packages *pkgs.Database
	// Get fetches the list for a distribution release (status, body, ETag); the sender's Get.
	Get func(ctx context.Context, query, etag string) (int, []byte, string, error)
	Log *slog.Logger
	// Early is how soon Run looks again for the system it doesn't know yet; 2 seconds when 0.
	Early time.Duration

	mu     sync.Mutex
	list   *List
	noList bool
	etag   string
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
	if h.Packages == nil {
		h.Packages = &pkgs.Database{Root: h.Root}
	}
	db, err := h.Packages.Read()
	switch {
	case errors.Is(err, fs.ErrPermission):
		return nil, WhyDenied, WhyDenied, "", ""
	case err != nil:
		return nil, WhyFormat, WhyFormat, "", ""
	}
	running, known := db.Running(o.Kernel)
	if known {
		waiting = db.Newer(running)
	}
	switch {
	case h.noList:
		return nil, WhyNoList, WhyNoList, waiting, ""
	case h.list == nil:
		return nil, WhyListMissing, WhyListMissing, waiting, ""
	case h.list.Kind != db.Kind:
		return nil, WhyFormat, WhyFormat, waiting, ""
	}
	l := h.list
	for source, p := range db.Version {
		if hole, ok := l.compare(source, p.SourceVersion); ok {
			hole.Names = db.Named(source)
			holes = append(holes, hole)
		}
	}
	switch {
	case !known:
		kernel = WhyForeign
	case livePatched(os.DirFS(h.Root)):
		kernel = WhyLivePatch
	default:
		kernel = OK
		if hole, ok := l.compare(pkgs.KernelSource(running.Source), running.SourceVersion); ok {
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
