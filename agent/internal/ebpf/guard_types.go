// SPDX-License-Identifier: AGPL-3.0-only

package ebpf

import (
	"net/netip"
	"strings"
	"time"
)

// GuardKind is what a GuardEvent is about (guard.bpf.c, ADR-355).
type GuardKind uint32

// The kinds of event.
const (
	GuardStart   GuardKind = iota + 1 // a program started that a check could use
	GuardConnect                      // one of those connects somewhere
	GuardMark                         // a program connects to an address on the agent's list (A: which)
	GuardRead                         // a file with passwords or keys was opened (A: which kind)
	GuardWrote                        // a file in a watched folder was opened for writing (A: which)
	GuardDeleted                      // a system log was deleted
	GuardEmptied                      // or cut
	GuardEntered                      // a process entered the machine's mount namespace
	GuardDoor                         // a connection to a watched port opened (A 1) or closed (A 0, FileIno: the bytes that came)
	GuardScan                         // a program tried its 60th public address on one port within a minute
)

// What a program is (Program.Flags).
const (
	ProgTemp     uint32 = 1 << iota // its file is in a temporary folder
	ProgMemory                      // it has no file: only memory
	ProgUpper                       // its file isn't in the container's image
	ProgGone                        // its file was deleted
	ProgShell                       // a shell
	ProgSocket                      // its input and output are one TCP connection
	ProgInside                      // put into a container from outside, not its first program
	ProgTTY                         // somebody sits at it
	ProgMiner                       // a miner's name
	ProgScanner                     // a scanning tool's name
	ProgPackages                    // a package manager
	ProgByServer                    // started by a web server, a database or an application's runtime
	ProgByLogin                     // a login's first program
	ProgDeep                        // its path is deeper than any program's; ProgTemp is set with it
	ProgOnHost                      // the path is that of its disk, which is mounted somewhere else here
)

// NameKind is what a program's name says (Guard.SetNames).
type NameKind uint8

// The kinds of names; NameBox is a program with many, like busybox, known by how it was called.
const (
	NameShell NameKind = iota + 1
	NameMiner
	NameScanner
	NameServer
	NamePackages
	NameLogin
	NameBox
)

// SecretToken is GuardEvent.A of a pod's service account token, which is known by its place.
const SecretToken = 100

// Up is a program further up: who started it.
type Up struct {
	PID uint32
	Exe string // its file's name, at most 15 characters; "" for one without a file
}

// Program is a running program, by its file.
type Program struct {
	PID, UID uint32
	// Session is the audit session, which everything a login starts inherits; ^0 without one.
	Session uint32
	Cgroup  uint64
	Start   time.Duration // since boot
	Ino     uint64
	Dev     uint32
	Flags   uint32
	// Changed is when its file changed last, in Unix seconds: with ProgGone when it was deleted,
	// with ProgUpper when it came. 0 for others.
	Changed int64
	Comm    string // the process's, whichever of its threads did it
	// Names are its path's parts, the file's own first, at most 10 of Depth.
	Names []string
	Depth int
	Up    []Up // its parent first, at most 4
}

// Has says whether all these flags are set.
func (p Program) Has(flags uint32) bool { return p.Flags&flags == flags }

// Any says whether one of these flags is set.
func (p Program) Any(flags uint32) bool { return p.Flags&flags != 0 }

// GuardEvent is one thing a program did.
type GuardEvent struct {
	Kind GuardKind
	Program
	// A is the kind's own: of a deleted or emptied log 0 when only its name says that it is one.
	A uint32
	// The other side of a connection, and this side's port.
	Addr        netip.Addr
	Port, LPort uint16
	// File is the name of the file it is about, FileIno its number, for GuardWrote its folder's, and
	// for a door that closed how many bytes came through it.
	File    string
	FileIno uint64
}

// Conn is an open TCP connection of a program.
type Conn struct {
	Addr        netip.Addr
	Port, LPort uint16
	Established bool
}

// Looked is what the kernel answers about one process.
type Looked struct {
	Program
	Conns []Conn // at most 8
	MntNS uint32
}

// Scan is how many addresses a workload tried on one port within a minute.
type Scan struct {
	Cgroup          uint64
	Port            uint16
	Minute          uint32 // since boot
	Tried, Answered int
	PID             uint32 // the one that began
	Comm            string
}

// GuardNameLen is how long a name the kernel tells may be; a longer one is cut there.
const GuardNameLen = 31

// GuardCan is what this kernel lets the guard see.
type GuardCan struct {
	// Look is about one process (Guard.Ask), All about every one (Guard.All); Files are opened
	// ones, Logs those that are deleted or cut, Enter a step into the machine's namespace.
	Look, All, Files, Logs, Enter bool
	// Why is the reason for the missing ones.
	Why string
}

// FileID is a file as the kernel program tells it from others: its number and its name.
type FileID struct {
	Ino  uint64
	Name string
}

// Cut says whether the first folders of a program's path weren't told.
func (p Program) Cut() bool { return p.Depth > len(p.Names) || p.Flags&ProgDeep != 0 }

// Path is a program's file as a path; "…" stands for folders that weren't told.
func (p Program) Path() string {
	var b strings.Builder
	if p.Cut() {
		b.WriteString("/…")
	}
	for i := len(p.Names) - 1; i >= 0; i-- {
		b.WriteByte('/')
		b.WriteString(p.Names[i])
	}
	return b.String()
}
