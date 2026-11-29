// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"bytes"
	"time"
)

// Wrapping of a log file's lines: Nginx's own file, Docker's json-file, or the CRI
// format of Kubernetes pod logs. Docker and CRI files carry both streams: stdout is the
// access log, stderr the error log (the official images' symlinks).
const (
	WrapPlain  = "plain"
	WrapDocker = "docker"
	WrapCRI    = "cri"
)

// Line is one decoded line.
type Line struct {
	Text   string
	Stderr bool
	// Time is the runtime's time for the line (Docker, CRI), zero for plain files.
	Time time.Time
}

// decoder turns raw lines into Nginx lines, joining CRI partial lines.
type decoder struct {
	wrap    string
	partial []byte
	text    []byte
}

// decode returns the line and false when there is nothing to count yet (a partial CRI
// line, a malformed wrapper).
func (d *decoder) decode(raw []byte) (Line, bool) {
	switch d.wrap {
	case WrapDocker:
		return d.docker(raw)
	case WrapCRI:
		return d.cri(raw)
	}
	return Line{Text: string(raw)}, true
}

// cri reads "2026-11-29T09:12:54.639527359Z stdout F <line>".
func (d *decoder) cri(raw []byte) (Line, bool) {
	sp1 := bytes.IndexByte(raw, ' ')
	if sp1 < 0 {
		return Line{}, false
	}
	rest := raw[sp1+1:]
	sp2 := bytes.IndexByte(rest, ' ')
	if sp2 < 0 || len(rest) < sp2+3 {
		return Line{}, false
	}
	stream := rest[:sp2]
	tag := rest[sp2+1]
	msg := rest[sp2+2:]
	if len(msg) > 0 && msg[0] == ' ' {
		msg = msg[1:]
	}
	if tag == 'P' {
		if len(d.partial)+len(msg) <= 64<<10 {
			d.partial = append(d.partial, msg...)
		}
		return Line{}, false
	}
	var text string
	if len(d.partial) > 0 {
		d.partial = append(d.partial, msg...)
		text = string(d.partial)
		d.partial = d.partial[:0]
	} else {
		text = string(msg)
	}
	t, _ := time.Parse(time.RFC3339Nano, string(raw[:sp1]))
	return Line{Text: text, Stderr: string(stream) == "stderr", Time: t}, true
}

// docker reads {"log":"…\n","stream":"stdout","time":"…"}.
func (d *decoder) docker(raw []byte) (Line, bool) {
	var l Line
	ok := scanJSON(string(raw), func(k, v string) {
		switch k {
		case "log":
			l.Text = v
		case "stream":
			l.Stderr = v == "stderr"
		case "time":
			l.Time, _ = time.Parse(time.RFC3339Nano, v)
		}
	})
	if !ok {
		return Line{}, false
	}
	for len(l.Text) > 0 && (l.Text[len(l.Text)-1] == '\n' || l.Text[len(l.Text)-1] == '\r') {
		l.Text = l.Text[:len(l.Text)-1]
	}
	return l, true
}
