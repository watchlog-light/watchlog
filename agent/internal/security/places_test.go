// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"strings"
	"testing"

	"github.com/watchlog-light/watchlog/agent/internal/collectors/runtime"
	"github.com/watchlog-light/watchlog/agent/internal/podmap"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// The cgroups as Ubuntu 24.04, Rocky 9, Debian 12, Docker 29, k3s and kind name them.
func TestPlaces(t *testing.T) {
	id := strings.Repeat("ab", 32)
	other := strings.Repeat("cd", 32)
	kaniko := strings.Repeat("ef", 32)
	server := &Cgroups{Containers: func() ([]runtime.Facts, bool) {
		return []runtime.Facts{{ID: id, Name: "api", Project: "shop"}, {ID: kaniko, Name: "k", Image: "gcr.io/kaniko-project/executor:v1.23"}}, true
	}}
	node := &Cgroups{Pods: func() *podmap.Map {
		return &podmap.Map{Pods: []podmap.Pod{{Name: "api-7f9-x2", Namespace: "production", Workload: "api", WorkloadKind: "Deployment", Containers: map[string]string{id: "main"}}}}
	}}
	pod := who.Place{Kind: "Deployment", Name: "api", Namespace: "production", Pod: "api-7f9-x2", Container: "main"}
	for _, c := range []struct {
		on   *Cgroups
		path string
		want who.Place
		sure bool
	}{
		{server, "/system.slice/nginx.service", who.Place{Kind: who.Service, Name: "nginx.service"}, true},
		{server, "/system.slice/system-postgresql.slice/postgresql@16-main.service", who.Place{Kind: who.Service, Name: "postgresql@16-main.service"}, true},
		{server, "/user.slice/user-1000.slice/session-7.scope", who.Place{Kind: who.Login}, true},
		{server, "/user.slice/user-1000.slice/user@1000.service/init.scope", who.Place{Kind: who.Login}, true},
		{server, "/user.slice/user-1000.slice/user@1000.service/app.slice/x.service", who.Place{Kind: who.Service, Name: "x.service"}, true},
		{server, "/system.slice/docker-" + id + ".scope", who.Place{Kind: who.Container, Name: "api", Project: "shop"}, true},
		{server, "/docker/" + id + "/init", who.Place{Kind: who.Container, Name: "api", Project: "shop"}, true},
		// A cluster in Docker: the server knows the outer container alone.
		{server, "/system.slice/docker-" + id + ".scope/kubelet.slice/cri-containerd-" + other + ".scope", who.Place{Kind: who.Container, Name: "api", Project: "shop"}, true},
		{server, "/system.slice/docker-" + other + ".scope", who.Place{Kind: who.Container}, false},
		{server, "/system.slice/docker-" + kaniko + ".scope", who.Place{Kind: who.Build}, true},
		{server, "/system.slice/system.slice:docker:vgmy8tq0j1mbqs0xpw2oyc4zn", who.Place{Kind: who.Build}, true},
		{server, "/docker/buildkit/vgmy8tq0j1mbqs0xpw2oyc4zn", who.Place{Kind: who.Build}, true},
		{server, "/init.scope", who.Place{Kind: who.System}, true},
		{server, "", who.Place{}, false},
		{node, "/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice/cri-containerd-" + id + ".scope", pod, true},
		{node, "/kubepods/besteffort/pod1/" + id, pod, true},
		{node, "/kubepods/besteffort/pod1/" + other, who.Place{Kind: who.Container}, false},
		{node, "/system.slice/k3s.service", who.Place{Kind: who.Service, Name: "k3s.service"}, true},
	} {
		c.on.Path = func(uint64, uint32) string { return c.path }
		if got, sure := c.on.Place(1, 1); got != c.want || sure != c.sure {
			t.Errorf("%s: %+v %v, want %+v %v", c.path, got, sure, c.want, c.sure)
		}
	}
	// Before the node's pods are known a container is one, and is asked again.
	node.Pods = func() *podmap.Map { return nil }
	node.Path = func(uint64, uint32) string { return "/kubepods/pod1/" + id }
	if got, sure := node.Place(1, 1); got.Kind != who.Container || sure {
		t.Errorf("%+v %v", got, sure)
	}
}
