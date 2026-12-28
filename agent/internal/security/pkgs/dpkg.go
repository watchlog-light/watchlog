// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bufio"
	"io"
	"strings"
)

// Dpkg reads dpkg's status file and hands each installed package to keep.
func Dpkg(r io.Reader, keep func(Package)) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	var p Package
	installed := false
	flush := func() {
		if installed && p.Name != "" {
			if p.Source == "" {
				p.Source = p.Name
			}
			if p.SourceVersion == "" {
				p.SourceVersion = p.Version
			}
			keep(p)
		}
		p, installed = Package{}, false
	}
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			flush()
			continue
		}
		if line[0] == ' ' || line[0] == '\t' {
			continue // a field's next line
		}
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		switch k {
		case "Package":
			p.Name = v
		case "Version":
			p.Version = v
		case "Status":
			// "install ok installed", also while held; not one that is only configured away.
			installed = strings.HasSuffix(v, " installed")
		case "Source":
			// "linux-signed-amd64 (6.1.119+1)": the version only when it differs.
			name, version, has := strings.Cut(v, " (")
			p.Source = name
			if has {
				p.SourceVersion = strings.TrimSuffix(version, ")")
			}
		}
	}
	flush()
	return sc.Err()
}
