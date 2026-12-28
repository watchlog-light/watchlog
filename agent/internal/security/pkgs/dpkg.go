// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import (
	"bufio"
	"io"
	"strings"
)

// Dpkg reads dpkg's status file and hands each installed package to keep, and its settings files
// (dpkg's conffiles) with the checksums it brought them with to setting.
func Dpkg(r io.Reader, keep func(Package), setting func(File)) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	var p Package
	var conf []File
	installed, inConf := false, false
	flush := func() {
		if installed && p.Name != "" {
			if p.Source == "" {
				p.Source = p.Name
			}
			if p.SourceVersion == "" {
				p.SourceVersion = p.Version
			}
			keep(p)
			for _, f := range conf {
				f.Package = p.Name
				setting(f)
			}
		}
		p, conf, installed, inConf = Package{}, conf[:0], false, false
	}
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			flush()
			continue
		}
		if line[0] == ' ' || line[0] == '\t' {
			// A field's next line; of the conffiles " /etc/sudoers 8c20cd71…", with "obsolete" after it.
			if f := strings.Fields(line); inConf && len(f) > 1 && len(f[1]) == 32 {
				conf = append(conf, File{Path: strings.TrimPrefix(f[0], "/"), Sum: f[1], Setting: true})
			}
			continue
		}
		k, v, ok := strings.Cut(line, ":")
		inConf = ok && k == "Conffiles"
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
