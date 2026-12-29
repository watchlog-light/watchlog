// SPDX-License-Identifier: AGPL-3.0-only

// Package programs watches what the programs of a machine do, for what only somebody who got in
// would do (SPEC §4.20, ADR-355): programs in a temporary folder, without a file or with a false
// name, shells tied to a connection or started by a web server, mining, scanning, stepping out of
// a container, reading passwords and wiping logs. The kernel's part (package ebpf, Guard) sees
// every program start and tells almost none; what is told here is worked out on the machine, and
// only what is out of place leaves it: a program's path, who started it and the outside addresses
// it is connected to. Never a command line, an environment or a file's content.
package programs

import "github.com/watchlog-light/watchlog/agent/internal/security/who"

// What is odd about a program (Program.Is).
const (
	IsTemp    = "temp"    // its file is in a temporary folder
	IsDot     = "dot"     // and its name, or its folder's, is a hidden one
	IsGone    = "gone"    // its file was deleted right after it started
	IsMemory  = "memory"  // it has no file, only memory
	IsRuntime = "runtime" // with the name a container runtime gives its own copies
	IsNew     = "new"     // the container's image doesn't have it
	IsMiner   = "miner"   // a miner's name
	IsScanner = "scanner" // a scanning tool's name
	IsKernel  = "kernel"  // it calls itself one of the kernel's threads
	IsHidden  = "hidden"  // the process list doesn't show it
	IsTied    = "tied"    // a shell whose input and output are a connection
	IsServer  = "server"  // a shell that a web server, a database or an application started
	IsConsole = "console" // a shell somebody opened in a container
)

// What a program did (Did.What).
const (
	DidRead  = "read"
	DidWipe  = "wipe"
	DidLeave = "leave" // it stepped out of its container
	DidScan  = "scan"
)

// What the other side of a connection is known as (To.What).
const (
	ToPool  = "pool"
	ToTor   = "tor"
	ToCloud = "cloud" // where a cloud gives a machine its keys
)

// Program is a program that is out of place, or did what only some may do. Equal ones are one.
type Program struct {
	Path  string    `json:"path"`
	Is    []string  `json:"is"`
	Where who.Place `json:"where"`
	From  *who.From `json:"from,omitempty"`
	// By is the file's name of the program that started it, "memfd" for one without a file, and Of
	// the path of the told one it belongs to.
	By   string `json:"by,omitempty"`
	Of   string `json:"of,omitempty"`
	Root bool   `json:"root,omitempty"`
	// Since is when it started and Ended when it was seen to be over (Unix seconds), 0 while one runs.
	Since int64 `json:"since"`
	Ended int64 `json:"ended,omitempty"`
	// CPU is how much of a core it used in the last minute, in tens of percent; Hot says that it
	// has used one whole since it began, ten minutes or more.
	CPU int  `json:"cpu,omitempty"`
	Hot bool `json:"hot,omitempty"`
	// Tied is the connection a shell is tied to.
	Tied *Tied `json:"tied,omitempty"`
	To   []To  `json:"to,omitempty"`
	Did  []Did `json:"did,omitempty"`
}

// Tied is the other side of a shell's connection.
type Tied struct {
	Addr string `json:"addr"`
	Port uint16 `json:"port"`
	// In is true when the other side connected to it.
	In bool `json:"in,omitempty"`
}

// To is an outside address a program is or was connected to.
type To struct {
	Addr string `json:"addr"`
	Port uint16 `json:"port"`
	// Name is what the list (What) calls it: a mining pool's.
	Name string `json:"name,omitempty"`
	What string `json:"what,omitempty"`
	// Open says that the connection is there now, At when it was seen first.
	Open bool  `json:"open,omitempty"`
	At   int64 `json:"at"`
}

// Did is something a program did.
type Did struct {
	What string `json:"what"`
	// File is the kind of file it read, or the log's name.
	File string `json:"file,omitempty"`
	// Port and N are the port and the number of addresses it tried within a minute.
	Port uint16 `json:"port,omitempty"`
	N    int    `json:"n,omitempty"`
	At   int64  `json:"at"`
}

// Watched is since when this agent has watched programs without a break, and when the machine
// started (Unix seconds). What a program did, and the names it asked for, only the agent's memory
// knows: after a restart of its own it can't tell whether that is over.
type Watched struct {
	Since int64 `json:"since"`
	Boot  int64 `json:"boot,omitempty"`
}

const (
	// MaxPrograms, maxTo and maxDid bound a report.
	MaxPrograms = 60
	maxTo       = 10
	maxDid      = 10
)
