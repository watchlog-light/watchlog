// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Installed is what the package database says.
type Installed struct {
	Kind Kind
	// Version is by source package: the oldest version of its packages.
	Version map[string]Package
	// Core are the programs and libraries of CorePackages, with their checksums.
	Core []File
	// Settings are sudo's and SSH's files as their packages brought them: path to checksum.
	Settings map[string]string
	// Changed is when the database last did.
	Changed time.Time

	names   map[string][]string // by source package: its installed packages
	kernels []Package           // every installed kernel image
	owned   map[string]bool     // files of packages where a program can hide to be started
}

// maxNames is how many installed packages of one source are named.
const maxNames = 12

// CorePackages are the ones whose programs an intruder replaces to stay unseen: what lists files,
// programs and connections, what lets people in, and the libraries under them. Their names on
// Debian and on Red Hat.
var CorePackages = []string{
	"coreutils", "procps", "iproute2", "net-tools", "util-linux", "util-linux-extra", "login", "passwd", "sudo", "openssh-server",
	"openssh-client", "openssh-sftp-server", "bash", "dash", "cron", "systemd", "libpam-modules", "libpam-modules-bin", "libpam0g",
	"libpam-systemd", "libc6", "libc-bin", "psmisc", "lsof", "findutils", "grep", "curl", "wget", "kmod", "hostname", "dpkg", "apt",
	"rsyslog", "libcrypt1", "libsystemd0", "libselinux1", "liblzma5",
	"coreutils-common", "procps-ng", "iproute", "util-linux-core", "shadow-utils", "openssh", "openssh-clients", "cronie", "systemd-libs",
	"systemd-pam", "pam", "pam-libs", "glibc", "glibc-common", "rpm", "rpm-libs", "dnf", "yum", "libxcrypt", "libselinux", "xz-libs",
}

// started are the folders where a file of its own is enough to be run by the system.
func started(path []byte) bool {
	return bytes.Contains(path, []byte("/systemd/system/")) || bytes.HasPrefix(path, []byte("etc/init.d/")) ||
		bytes.HasPrefix(path, []byte("etc/rc.d/")) || bytes.HasPrefix(path, []byte("etc/cron."))
}

// setting says whether a file holds sudo's rules or SSH's settings.
func setting(path []byte) bool {
	s := string(path)
	return s == "etc/sudoers" || s == "etc/ssh/sshd_config" || strings.HasPrefix(s, "etc/sudoers.d/") || strings.HasPrefix(s, "etc/ssh/sshd_config.d/")
}

// program says whether a core package's file is a program or a library, not a text or a setting.
func program(path []byte) bool {
	p := bytes.TrimPrefix(path, []byte("usr/"))
	for _, dir := range []string{"bin/", "sbin/", "libexec/"} {
		if bytes.HasPrefix(p, []byte(dir)) {
			return true
		}
	}
	if !bytes.HasPrefix(p, []byte("lib")) || bytes.Contains(p, []byte("/gconv/")) {
		return false
	}
	for _, dir := range []string{"lib/systemd/systemd", "lib/openssh/", "lib/sudo/"} {
		if bytes.HasPrefix(p, []byte(dir)) {
			return true
		}
	}
	return bytes.HasSuffix(p, []byte(".so")) || bytes.Contains(p, []byte(".so."))
}

// Database is a machine's package database, read again only when it changed.
type Database struct {
	// Root is the machine's root folder.
	Root string

	mu    sync.Mutex
	db    *Installed
	err   error
	stamp string
	also  map[string]bool
}

// databases are where the package database can be, in the order they are looked for.
var databases = []struct {
	path string
	kind Kind
}{
	{"var/lib/dpkg/status", Deb},
	{"var/lib/rpm/rpmdb.sqlite", RPM},
	{"usr/lib/sysimage/rpm/rpmdb.sqlite", RPM},
	{"var/lib/rpm/Packages", RPM},
}

// Read is what the database says now: ErrFormat when there is none this agent reads.
func (d *Database) Read() (*Installed, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.read()
}

func (d *Database) read() (*Installed, error) {
	for _, at := range databases {
		p := filepath.Join(d.Root, at.path)
		fi, err := os.Stat(p)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			d.db, d.err, d.stamp = nil, err, ""
			return nil, err
		}
		stamp := fmt.Sprintf("%s %d %d", p, fi.Size(), fi.ModTime().UnixNano())
		if at.kind == Deb {
			// dpkg-divert changes only its own list.
			if moved, err := os.Stat(filepath.Join(filepath.Dir(p), "diversions")); err == nil {
				stamp += fmt.Sprintf(" %d %d", moved.Size(), moved.ModTime().UnixNano())
			}
		}
		if stamp != d.stamp {
			d.db, d.err = d.load(p, at.kind)
			d.stamp = stamp
			if d.err != nil {
				d.db = nil
				if errors.Is(d.err, fs.ErrPermission) {
					d.stamp = ""
				}
			} else {
				d.db.Changed = fi.ModTime()
			}
		}
		return d.db, d.err
	}
	d.db, d.err, d.stamp = nil, ErrFormat, ""
	return nil, ErrFormat
}

// Owns says whether a package brought this file (a path from the root). It is meant for files
// that the system starts by itself, and for the few others it is asked about: a new one of those
// makes it read the database again. known is false when the database can't be read.
func (d *Database) Owns(path string) (owned, known bool) {
	path = strings.TrimPrefix(filepath.Clean(path), "/")
	d.mu.Lock()
	defer d.mu.Unlock()
	if !started([]byte(path)) && !d.also[path] {
		if len(d.also) > 100 {
			d.also = nil
		}
		if d.also == nil {
			d.also = map[string]bool{}
		}
		d.also[path], d.stamp = true, ""
	}
	db, err := d.read()
	if err != nil {
		return false, false
	}
	return db.owns(path), true
}

// owns looks a path up as packages write it: Debian's lib/ is the machine's usr/lib/.
func (db *Installed) owns(path string) bool {
	if db.owned[path] {
		return true
	}
	if rest, ok := strings.CutPrefix(path, "usr/"); ok {
		return db.owned[rest]
	}
	return db.owned["usr/"+path]
}

func (d *Database) load(path string, kind Kind) (*Installed, error) {
	f, err := os.Open(path) //nolint:gosec // the package database under the machine's root
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	db := &Installed{Kind: kind, Version: map[string]Package{}, Settings: map[string]string{}, names: map[string][]string{}, owned: map[string]bool{}}
	wanted := func(p []byte) bool { return started(p) || d.also[string(p)] }
	if kind == Deb {
		if err := Dpkg(f, db.add, db.setting); err != nil {
			return nil, err
		}
		info := os.DirFS(filepath.Join(filepath.Dir(path), "info"))
		if err := DpkgOwned(info, wanted, func(p string) { db.owned[p] = true }); err != nil {
			return nil, err
		}
		b, _ := os.ReadFile(filepath.Join(filepath.Dir(path), "diversions")) //nolint:gosec // dpkg's own list
		moved := Diverted(b)
		return db, DpkgSums(info, CorePackages, func(f File) {
			if program([]byte(f.Path)) && !moved[f.Path] {
				db.Core = append(db.Core, f)
			}
		})
	}
	files := Files{Wanted: func(p []byte) bool { return wanted(p) || program(p) || setting(p) }, Keep: func(f File) {
		if wanted([]byte(f.Path)) {
			db.owned[f.Path] = true
		}
		db.setting(f)
		if f.Sum != "" && !f.Setting && program([]byte(f.Path)) && slices.Contains(CorePackages, f.Package) {
			db.Core = append(db.Core, f)
		}
	}}
	if strings.HasSuffix(path, ".sqlite") {
		return db, ReadRPM(f, db.add, files)
	}
	return db, ReadBDB(f, db.add, files)
}

// setting keeps what a file of settings was brought with.
func (db *Installed) setting(f File) {
	if f.Setting && f.Sum != "" && setting([]byte(f.Path)) {
		db.Settings[f.Path] = f.Sum
	}
}

// add keeps a package under its source. A kernel is kept on its own: several are installed side
// by side, and only the one that runs counts.
func (db *Installed) add(p Package) {
	if isKernel(p.Name) {
		db.kernels = append(db.kernels, p)
		return
	}
	if strings.HasPrefix(p.Source, "linux") && KernelSource(p.Source) == "linux" || strings.HasPrefix(p.Name, "kernel") {
		return // headers, tools and module packages of a kernel
	}
	if prev, there := db.Version[p.Source]; !there || db.Kind.Compare(p.SourceVersion, prev.SourceVersion) < 0 {
		db.Version[p.Source] = p
	}
	db.names[p.Source] = append(db.names[p.Source], p.Name)
}

// Named are a source's installed packages, each once (a package can be there for two
// architectures).
func (db *Installed) Named(source string) []string {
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

// KernelSource is the source a kernel's fixes are listed under: Debian's and Ubuntu's signed
// images are built from "linux-signed…" beside the source itself.
func KernelSource(source string) string {
	switch {
	case strings.HasPrefix(source, "linux-signed-amd64"), strings.HasPrefix(source, "linux-signed-arm64"), strings.HasPrefix(source, "linux-signed-i386"):
		return "linux"
	case strings.HasPrefix(source, "linux-signed"):
		return "linux" + strings.TrimPrefix(source, "linux-signed")
	}
	return source
}

// release is the `uname -r` an installed kernel runs as.
func release(p Package) string {
	if rest, ok := strings.CutPrefix(p.Name, "linux-image-"); ok {
		return strings.TrimPrefix(rest, "unsigned-")
	}
	return p.Version
}

// Running finds the package of the kernel that runs; false on a machine whose kernel isn't its
// own (a container sold as a server).
func (db *Installed) Running(uname string) (Package, bool) {
	for _, k := range db.kernels {
		r := release(k)
		// rpm's release has no architecture: 5.14.0-427.el9_4 runs as 5.14.0-427.el9_4.x86_64.
		if r == uname || strings.HasPrefix(uname, r+".") {
			return k, true
		}
	}
	return Package{}, false
}

// flavour is a kernel's line: "generic" of 6.8.0-142-generic, "cloud-amd64" of
// 6.1.0-28-cloud-amd64, the package's name with rpm.
func (db *Installed) flavour(k Package) string {
	if db.Kind == RPM {
		return k.Name
	}
	parts := strings.Split(release(k), "-")
	for len(parts) > 0 && parts[0] != "" && digit(parts[0][0]) {
		parts = parts[1:]
	}
	return strings.Join(parts, "-")
}

// Newer is the release of an installed kernel of the running one's line that is newer: it waits
// for a restart. "" when none is.
func (db *Installed) Newer(running Package) string {
	best := running
	for _, k := range db.kernels {
		if db.flavour(k) == db.flavour(running) && db.Kind.Compare(k.Version, best.Version) > 0 {
			best = k
		}
	}
	if best.Version == running.Version {
		return ""
	}
	return release(best)
}
