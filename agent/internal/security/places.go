// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"path"
	"regexp"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/procs"
	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// Cgroups names the place a program runs in by its cgroup (ADR-355): a container, a pod, a
// service, an image that is being built or somebody's login.
type Cgroups struct {
	// Path is a cgroup's path, "" for one that is gone.
	Path func(cgroup uint64, pid uint32) string
	// Containers are a server's, Pods a node's; nil without them.
	Containers func() ([]runtime.Facts, bool)
	Pods       func() *podmap.Map
}

// built is the cgroup BuildKit gives a step of an image that Docker builds.
var built = regexp.MustCompile(`(^|/)[a-z.-]+:docker:[a-z0-9]{20,}$|buildkit`)

// builders are images whose containers build others.
var builders = regexp.MustCompile(`(^|/)(buildkit|kaniko-project/executor|kaniko|buildah)(:|@|$)`)

// Place names a cgroup. sure is false while a container isn't known yet: it is one, and which is
// asked again.
func (h *Cgroups) Place(cgroup uint64, pid uint32) (p who.Place, sure bool) {
	at := h.Path(cgroup, pid)
	if at == "" {
		return who.Place{}, false
	}
	if built.MatchString(at) {
		return who.Place{Kind: who.Build}, true
	}
	if ids := procs.ContainerIDs(at); len(ids) > 0 {
		for _, id := range ids {
			if p, known := h.container(id); known {
				return p, true
			}
		}
		return who.Place{Kind: who.Container}, false
	}
	unit := procs.Unit(at)
	switch {
	case strings.HasPrefix(unit, "user@"), unit == "" && strings.Contains(at, "/user.slice/"), unit == "" && strings.HasPrefix(path.Base(at), "session-"):
		return who.Place{Kind: who.Login}, true
	case unit != "":
		return who.Place{Kind: who.Service, Name: who.Name(unit)}, true
	}
	return who.Place{Kind: who.System}, true
}

func (h *Cgroups) container(id string) (who.Place, bool) {
	if h.Pods != nil {
		if m := h.Pods(); m != nil {
			for i := range m.Pods {
				p := &m.Pods[i]
				if name, ok := p.Containers[id]; ok {
					return who.Place{Kind: p.WorkloadKind, Name: p.Workload, Namespace: p.Namespace, Pod: p.Name, Container: name}, true
				}
			}
		}
		return who.Place{Kind: who.Container}, false
	}
	if h.Containers != nil {
		list, _ := h.Containers()
		for _, c := range list {
			if c.ID == id {
				if builders.MatchString(c.Image) {
					return who.Place{Kind: who.Build}, true
				}
				return who.Place{Kind: who.Container, Name: who.Name(c.Name), Project: who.Name(c.Project)}, true
			}
		}
	}
	return who.Place{Kind: who.Container}, false
}
