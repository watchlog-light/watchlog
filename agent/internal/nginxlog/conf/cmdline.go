// SPDX-License-Identifier: AGPL-3.0-only

package conf

import (
	"path"
	"strings"
)

// MainFromCmdline finds the main config of a master process from its cmdline,
// either the rewritten title ("nginx: master process /usr/sbin/nginx -c /etc/nginx/nginx.conf")
// or the NUL-separated argv. "-c file" wins; "-p prefix" alone gives prefix+"conf/nginx.conf";
// otherwise "/etc/nginx/nginx.conf" ("/etc/angie/angie.conf" for an Angie master).
func MainFromCmdline(cmdline string) string {
	f := strings.FieldsFunc(cmdline, func(r rune) bool { return r == 0 || r == ' ' || r == '\t' || r == '\n' })
	var conf, prefix string
	for i := 0; i < len(f); i++ {
		a := f[i]
		switch {
		case a == "-c" && i+1 < len(f):
			conf = f[i+1]
			i++
		case strings.HasPrefix(a, "-c") && len(a) > 2:
			conf = a[2:]
		case a == "-p" && i+1 < len(f):
			prefix = f[i+1]
			i++
		case strings.HasPrefix(a, "-p") && len(a) > 2:
			prefix = a[2:]
		case a == "-g" && i+1 < len(f):
			i++ // -g "daemon off;" carries directives, not a path
		}
	}
	if prefix != "" && !strings.HasSuffix(prefix, "/") {
		prefix += "/"
	}
	angie := strings.HasPrefix(cmdline, "angie") || strings.Contains(cmdline, "/angie")
	switch {
	case conf != "" && path.IsAbs(conf):
		return path.Clean(conf)
	case conf != "" && prefix != "":
		return path.Join(prefix, conf)
	case conf != "" && angie:
		return path.Join("/etc/angie", conf)
	case conf != "":
		return path.Join("/etc/nginx", conf)
	case prefix != "":
		return prefix + "conf/nginx.conf"
	case angie:
		return "/etc/angie/angie.conf"
	}
	return "/etc/nginx/nginx.conf"
}
