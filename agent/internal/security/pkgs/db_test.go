// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bytes"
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

// testdata/rpmdb.sqlite is Rocky Linux 9's database with a handful of its packages, among them
// one whose header needs overflow pages.
func TestReadRPM(t *testing.T) {
	f, err := os.Open(filepath.Join("testdata", "rpmdb.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	got := map[string]Package{}
	if err := ReadRPM(f, func(p Package) { got[p.Name] = p }); err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile(filepath.Join("testdata", "rpm-qa.txt"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Fields(string(want))
	for _, l := range lines {
		// name|epoch:version-release|source's name, as `rpm -qa --qf` prints it.
		p := strings.Split(l, "|")
		if g := got[p[0]]; g.Version != p[1] || g.Source != p[2] {
			t.Errorf("%s: got %+v, want %v", p[0], g, p)
		}
	}
	if len(got) != len(lines) || len(lines) < 5 {
		t.Fatalf("got %d packages, rpm lists %d", len(got), len(lines))
	}
}

func TestDamagedDatabases(t *testing.T) {
	good, err := os.ReadFile(filepath.Join("testdata", "rpmdb.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	none := func(Package) {}
	if err := ReadRPM(bytes.NewReader([]byte("not a database")), none); err == nil {
		t.Error("a text file was read as a database")
	}
	// Whatever is broken in the file, the reader ends, with or without an error.
	for at := 0; at < len(good); at += 997 {
		bad := bytes.Clone(good)
		bad[at] ^= 0xff
		_ = ReadRPM(bytes.NewReader(bad), none)
		_ = ReadRPM(bytes.NewReader(good[:at]), none)
	}
}

func FuzzHeader(f *testing.F) {
	f.Add([]byte{0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 3, 0xe8, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 1, 'a', 0, 0, 0})
	f.Fuzz(func(_ *testing.T, b []byte) { header(b); record(b) })
}
