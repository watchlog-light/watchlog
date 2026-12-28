// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDpkg(t *testing.T) {
	status := `Package: sudo
Status: install ok installed
Architecture: arm64
Version: 1.9.15p5-3ubuntu5
Description: Provide limited super user privileges to specific users
 Sudo is a program designed to allow a sysadmin to give limited root
 Version: not a field

Package: linux-image-6.8.0-31-generic
Status: hold ok installed
Source: linux-signed (6.8.0-31.31+1)
Version: 6.8.0-31.31

Package: linux-image-6.8.0-20-generic
Status: deinstall ok config-files
Source: linux-signed
Version: 6.8.0-20.20

Package: libssl3t64
Source: openssl
Status: install ok installed
Version: 3.0.13-0ubuntu3`
	got := map[string]Package{}
	if err := Dpkg(strings.NewReader(status), func(p Package) { got[p.Name] = p }); err != nil {
		t.Fatal(err)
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
		db, list string
		read     func(io.ReaderAt, func(Package)) error
	}{{"rpmdb.sqlite", "rpm-qa.txt", ReadRPM}, {"Packages.bdb", "rpm-qa-bdb.txt", ReadBDB}} {
		f, err := os.Open(filepath.Join("testdata", c.db))
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]Package{}
		if err := c.read(f, func(p Package) { got[p.Name] = p }); err != nil {
			t.Fatal(err)
		}
		_ = f.Close()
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
	for name, read := range map[string]func(io.ReaderAt, func(Package)) error{"rpmdb.sqlite": ReadRPM, "Packages.bdb": ReadBDB} {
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
	f.Fuzz(func(_ *testing.T, b []byte) { header(b); record(b) })
}
