// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDpkg(t *testing.T) {
	status := `Package: sudo
Status: install ok installed
Architecture: arm64
Version: 1.9.15p5-3ubuntu5
Conffiles:
 /etc/pam.d/sudo b3a1b916bf62a2cc3280f7f9b94844ff
 /etc/sudoers 8c20cd717552790f2312db0981337945
 /etc/sudoers.d/old bb1eba13940f331e91cfb9294d86a04f obsolete
Description: Provide limited super user privileges to specific users
 Sudo is a program designed to allow a sysadmin to give limited root
 Version: not a field
 /etc/sudoers.d/no 00000000000000000000000000000000

Package: linux-image-6.8.0-31-generic
Status: hold ok installed
Source: linux-signed (6.8.0-31.31+1)
Version: 6.8.0-31.31

Package: linux-image-6.8.0-20-generic
Status: deinstall ok config-files
Source: linux-signed
Conffiles:
 /etc/sudoers.d/gone 00000000000000000000000000000000
Version: 6.8.0-20.20

Package: libssl3t64
Source: openssl
Status: install ok installed
Version: 3.0.13-0ubuntu3`
	got := map[string]Package{}
	var settings []string
	if err := Dpkg(strings.NewReader(status), func(p Package) { got[p.Name] = p }, func(f File) { settings = append(settings, f.Package+" "+f.Path+" "+f.Sum[:4]) }); err != nil {
		t.Fatal(err)
	}
	if s := strings.Join(settings, ", "); s != "sudo etc/pam.d/sudo b3a1, sudo etc/sudoers 8c20, sudo etc/sudoers.d/old bb1e" {
		t.Errorf("settings: %s", s)
	}
	want := map[string]Package{
		"sudo":                         {"sudo", "1.9.15p5-3ubuntu5", "sudo", "1.9.15p5-3ubuntu5"},
		"linux-image-6.8.0-31-generic": {"linux-image-6.8.0-31-generic", "6.8.0-31.31", "linux-signed", "6.8.0-31.31+1"},
		"libssl3t64":                   {"libssl3t64", "3.0.13-0ubuntu3", "openssl", "3.0.13-0ubuntu3"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d packages, want %d: %v", len(got), len(want), got)
	}
	for n, w := range want {
		if got[n] != w {
			t.Errorf("%s: got %+v, want %+v", n, got[n], w)
		}
	}
}

// testdata/rpmdb.sqlite is Rocky Linux 9's database and Packages.bdb Rocky Linux 8's, each with a
// handful of its packages and what rpm itself says about them.
func TestReadRPM(t *testing.T) {
	for _, c := range []struct {
		db, list, files string
		read            func(io.ReaderAt, func(Package), Files) error
	}{{"rpmdb.sqlite", "rpm-qa.txt", "rpm-files.txt", ReadRPM}, {"Packages.bdb", "rpm-qa-bdb.txt", "rpm-files-bdb.txt", ReadBDB}} {
		f, err := os.Open(filepath.Join("testdata", c.db))
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]Package{}
		var files []string
		if err := c.read(f, func(p Package) { got[p.Name] = p }, Files{
			Wanted: func(p []byte) bool { return bytes.HasPrefix(p, []byte("usr/")) && program(p) },
			Keep: func(f File) {
				if f.Sum != "" {
					files = append(files, f.Package+" "+f.Sum+" /"+f.Path)
				}
			}}); err != nil {
			t.Fatal(err)
		}
		_ = f.Close()
		// The programs with their checksums, as `rpm -qa --qf '[%{=NAME} %{FILEDIGESTS} %{FILENAMES}\n]'`
		// prints them (without its links and folders, which have none).
		b, err := os.ReadFile(filepath.Join("testdata", c.files))
		if err != nil {
			t.Fatal(err)
		}
		slices.Sort(files)
		files = slices.DeleteFunc(files, func(s string) bool { return !strings.Contains(s, "bin/") && !strings.Contains(s, " /usr/libexec/") })
		if s := strings.Join(files, "\n") + "\n"; s != string(b) || len(files) < 20 {
			t.Errorf("%s: files\n%s\nrpm says\n%s", c.db, s, b)
		}
		want, err := os.ReadFile(filepath.Join("testdata", c.list))
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Fields(string(want))
		for _, l := range lines {
			// name|epoch:version-release|source's name, as `rpm -qa --qf` prints it.
			p := strings.Split(l, "|")
			if g := got[p[0]]; g.Version != p[1] || g.Source != p[2] || g.SourceVersion != p[1][strings.IndexByte(p[1], ':')+1:] {
				t.Errorf("%s, %s: got %+v, want %v", c.db, p[0], g, p)
			}
		}
		if len(got) != len(lines) || len(lines) < 5 {
			t.Fatalf("%s: got %d packages, rpm lists %d", c.db, len(got), len(lines))
		}
	}
}

// What `rpm -q --dump sudo openssh-server` says of its settings, on the same Rocky Linux 9. They
// are the admin's to change: never a replaced program.
func TestSettingsOfRedHat(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("testdata", "rpmdb.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	db, err := (&Database{Root: folder(t, map[string]string{"var/lib/rpm/rpmdb.sqlite": string(b)})}).Read()
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{
		"etc/sudoers":                          "4fb99705d53cda191da5a54c227084c375fbc7f18910a130e8dfb77522d3ad05",
		"etc/ssh/sshd_config":                  "a7329525af126b8280fd52036f81df62a8f893ce8d917d787ac06ad6d6d1adaf",
		"etc/ssh/sshd_config.d/50-redhat.conf": "ceebc4775844077d58f4148f36eceeaea12c0e51cd5d14efcde8c703d32c66eb",
	} {
		if db.Settings[path] != want {
			t.Errorf("%s: %q, rpm says %q", path, db.Settings[path], want)
		}
	}
	if len(db.Settings) != 3 || slices.ContainsFunc(db.Core, func(f File) bool { return strings.HasPrefix(f.Path, "etc/") }) || len(db.Core) < 20 {
		t.Errorf("%d settings, %d core files", len(db.Settings), len(db.Core))
	}
}

func TestSourceOf(t *testing.T) {
	for in, want := range map[string][2]string{
		"nss-3.124.0-5.el9_8.src.rpm": {"nss", "3.124.0-5.el9_8"}, "kernel-5.14.0-427.13.1.el9_4.src.rpm": {"kernel", "5.14.0-427.13.1.el9_4"},
		"java-21-openjdk-21.0.4.0.7-1.el9.nosrc.rpm": {"java-21-openjdk", "21.0.4.0.7-1.el9"}, "(none)": {}, "x.src.rpm": {}, "a-1.src.rpm": {}, "": {},
	} {
		name, version, ok := sourceOf(in)
		if name != want[0] || version != want[1] || ok != (want[0] != "") {
			t.Errorf("%q: %q %q %v", in, name, version, ok)
		}
	}
}

func TestDamagedDatabases(t *testing.T) {
	none := func(Package) {}
	every := Files{Wanted: func([]byte) bool { return true }, Keep: func(File) {}}
	for name, open := range map[string]func(io.ReaderAt, func(Package), Files) error{"rpmdb.sqlite": ReadRPM, "Packages.bdb": ReadBDB} {
		read := func(r io.ReaderAt, keep func(Package)) error { return open(r, keep, every) }
		good, err := os.ReadFile(filepath.Join("testdata", name))
		if err != nil {
			t.Fatal(err)
		}
		if err := read(bytes.NewReader([]byte("not a database")), none); err == nil {
			t.Errorf("%s: a text file was read as a database", name)
		}
		// Whatever is broken in the file, the reader ends, with or without an error.
		for at := 0; at < len(good); at += 997 {
			bad := bytes.Clone(good)
			bad[at] ^= 0xff
			_ = read(bytes.NewReader(bad), none)
			_ = read(bytes.NewReader(good[:at]), none)
		}
		for at := range min(len(good), 64) { // the header, every byte
			bad := bytes.Clone(good)
			bad[at] ^= 0xff
			_ = read(bytes.NewReader(bad), none)
		}
	}
}

func FuzzHeader(f *testing.F) {
	f.Add([]byte{0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 3, 0xe8, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 1, 'a', 0, 0, 0})
	every := Files{Wanted: func([]byte) bool { return true }, Keep: func(File) {}}
	f.Fuzz(func(_ *testing.T, b []byte) { every.header(b, func(Package) {}); record(b) })
}

// folder writes files below a new folder and answers it.
func folder(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	for name, text := range files {
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func TestDatabaseOfDebian(t *testing.T) {
	const sum = "d41d8cd98f00b204e9800998ecf8427e"
	root := folder(t, map[string]string{
		"var/lib/dpkg/status":                      "Package: coreutils\nStatus: install ok installed\nVersion: 9.4\n\nPackage: nginx\nStatus: install ok installed\nVersion: 1.24\nConffiles:\n /etc/nginx/nginx.conf " + sum + "\n /etc/sudoers.d/nginx " + sum + "\n",
		"var/lib/dpkg/info/coreutils.list":         "/.\n/usr\n/usr/bin\n/usr/bin/ls\n",
		"var/lib/dpkg/info/coreutils.md5sums":      sum + "  usr/bin/ls\n" + sum + "  usr/bin/cat\n" + sum + "  usr/share/doc/coreutils/copyright\nbroken\n",
		"var/lib/dpkg/info/libc6:amd64.md5sums":    sum + "  usr/lib/x86_64-linux-gnu/libc.so.6\n" + sum + "  usr/lib/x86_64-linux-gnu/gconv/UTF-7.so\n" + sum + "  lib64/ld-linux-x86-64.so.2\n",
		"var/lib/dpkg/info/nginx.list":             "/lib/systemd/system/nginx.service\n/etc/init.d/nginx\n/etc/cron.d/nginx\n/usr/lib/libjemalloc.so.2\n",
		"var/lib/dpkg/info/nginx.md5sums":          sum + "  usr/sbin/nginx\n",
		"var/lib/dpkg/diversions":                  "/usr/bin/cat\n/usr/bin/cat.real\nmine\n",
		"var/lib/dpkg/info/other-package.md5sums":  sum + "  usr/bin/other\n",
		"var/lib/dpkg/info/coreutils-extra.list":   "",
		"etc/systemd/system/miner.service":         "",
		"var/lib/dpkg/info/libpam0g:arm64.md5sums": "",
	})
	d := &Database{Root: root}
	db, err := d.Read()
	if err != nil {
		t.Fatal(err)
	}
	var core []string
	for _, f := range db.Core {
		core = append(core, f.Path)
	}
	slices.Sort(core)
	if want := "lib64/ld-linux-x86-64.so.2 usr/bin/ls usr/lib/x86_64-linux-gnu/libc.so.6"; strings.Join(core, " ") != want || db.Changed.IsZero() {
		t.Errorf("core files %v, want %s", core, want)
	}
	if len(db.Settings) != 1 || db.Settings["etc/sudoers.d/nginx"] != sum {
		t.Errorf("settings: %v", db.Settings)
	}
	for path, want := range map[string]bool{
		"/usr/lib/systemd/system/nginx.service": true, "lib/systemd/system/nginx.service": true, "/etc/init.d/nginx": true, "/etc/cron.d/nginx": true,
		"/etc/systemd/system/miner.service": false, "/etc/cron.d/miner": false, "/usr/lib/libjemalloc.so.2": true, "/usr/lib/libx.so": false,
	} {
		if owned, known := d.Owns(path); owned != want || !known {
			t.Errorf("%s: owned %v, known %v", path, owned, known)
		}
	}
	if again, _ := d.Read(); again != d.db {
		t.Error("read again without a change")
	}
	p := filepath.Join(root, "var/lib/dpkg/info/miner.list")
	if err := os.WriteFile(p, []byte("/etc/systemd/system/miner.service\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(root, "var/lib/dpkg/status"), later, later); err != nil {
		t.Fatal(err)
	}
	if owned, _ := d.Owns("/etc/systemd/system/miner.service"); !owned {
		t.Error("a package that was installed since isn't known")
	}
	// The admin puts ls aside for one of their own (dpkg-divert): dpkg's status stays as it was.
	at := d.db.Changed
	if err := os.WriteFile(filepath.Join(root, "var/lib/dpkg/diversions"), []byte("/usr/bin/cat\n/usr/bin/cat.real\nmine\n/usr/bin/ls\n/usr/bin/ls.distrib\n:\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	db, err = d.Read()
	if err != nil || slices.ContainsFunc(db.Core, func(f File) bool { return f.Path == "usr/bin/ls" }) {
		t.Errorf("a program that was put aside is still compared: %v %v", db.Core, err)
	}
	if !db.Changed.Equal(at) {
		t.Error("a diversion counts as an installed package")
	}
	if _, known := (&Database{Root: t.TempDir()}).Owns("/etc/cron.d/x"); known {
		t.Error("without a database nothing is known")
	}
}
