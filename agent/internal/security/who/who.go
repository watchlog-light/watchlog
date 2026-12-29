// SPDX-License-Identifier: AGPL-3.0-only

// Package who names what a program belongs to and how it came: the place it runs in, and the
// login, job or open port behind it (SPEC §4.20, ADR-355). A link between two findings is always
// one of these facts, never a guess from the time alone.
package who

import (
	"strings"
	"unicode/utf8"
)

// The kinds of places on a server; on a cluster a place has its workload's kind.
const (
	Service   = "service"
	Process   = "process"
	Container = "container"
	// Login is somebody's session on the machine, Build an image that is being built, and System
	// what belongs to neither a service nor a container.
	Login  = "login"
	Build  = "build"
	System = "system"
)

// Place is where a program runs, named as the rest of WatchLog names it.
type Place struct {
	Kind string `json:"kind"`
	Name string `json:"name,omitempty"`
	// Project is a container's Compose project.
	Project string `json:"project,omitempty"`
	// Namespace, Pod and Container are a cluster's.
	Namespace string `json:"namespace,omitempty"`
	Pod       string `json:"pod,omitempty"`
	Container string `json:"container,omitempty"`
}

// MaxName is how much of a name is told, in letters: the backend keeps no more, and whoever makes
// a container may choose a name as long as they like.
const MaxName = 253

// Name is a name as it is told.
func Name(s string) string { return Cut(Text(s), MaxName) }

// Cut is a text with at most so many letters.
func Cut(s string, most int) string {
	if len(s) <= most || utf8.RuneCountInString(s) <= most {
		return s
	}
	return string([]rune(s)[:most-1]) + "…"
}

// Text is a text somebody on the machine may have chosen, with nothing a screen or a message would
// take for more than text.
func Text(s string) string {
	return strings.Map(func(r rune) rune {
		if r < ' ' || r == 0x7f || r >= 0x80 && r < 0xa0 || r >= 0x2028 && r <= 0x202e || r >= 0x2066 && r <= 0x2069 || r == 0xfffd {
			return '?'
		}
		return r
	}, strings.ToValidUTF8(s, "?"))
}

// Boxed says whether it is a container, on a server or in a cluster.
func (p Place) Boxed() bool { return p.Kind == Container || p.Namespace != "" }

// Key tells places apart.
func (p Place) Key() string {
	return strings.Join([]string{p.Kind, p.Name, p.Namespace, p.Pod, p.Container}, "\x00")
}

// From is how a program or a container came to the machine.
type From struct {
	// User and Addr are the SSH login it was started in.
	User string `json:"user,omitempty"`
	Addr string `json:"addr,omitempty"`
	// Job is the ID of a crontab's line that names its file (changes.Job), Unit a unit that does.
	Job  string `json:"job,omitempty"`
	Unit string `json:"unit,omitempty"`
	// Port is the machine's open port that Addr was connected to when it was made.
	Port uint16 `json:"port,omitempty"`
}

// By is who wrote a file.
type By struct {
	Path  string `json:"path,omitempty"`
	Where Place  `json:"where"`
	From  *From  `json:"from,omitempty"`
}
