// SPDX-License-Identifier: AGPL-3.0-only

// Package pkgs reads which packages are installed on a machine, from dpkg's status file or rpm's
// SQLite database, and compares their versions the way dpkg and rpm do (Security, ADR-351). It
// runs no program and reads no file but the database. Its list stays on the machine.
package pkgs

import "errors"

// ErrFormat means the machine's package database is one this package doesn't read: the Berkeley
// DB of RHEL 8 and older, or none at all.
var ErrFormat = errors.New("no package database this agent can read")

// Package is an installed package by the source it was built from: distributions fix a source
// package, and name the fixed version of that.
type Package struct {
	Name    string // the installed (binary) package
	Version string // its version, as the package manager prints it
	Source  string // the source package
	// SourceVersion is what is compared with a fixed version.
	SourceVersion string
}

// Kind is the package manager's family: how versions compare.
type Kind string

// The two families.
const (
	Deb Kind = "deb"
	RPM Kind = "rpm"
)

// Compare compares two versions of a family: below 0 when a is older than b.
func (k Kind) Compare(a, b string) int {
	if k == RPM {
		return CompareRPM(a, b)
	}
	return CompareDeb(a, b)
}
