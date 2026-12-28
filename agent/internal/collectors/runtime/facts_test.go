// SPDX-License-Identifier: AGPL-3.0-only

package runtime

import (
	"testing"

	"github.com/watchlog-light/watchlog/agent/internal/docker"
)

func TestFactsAreOfContainersThatAreThere(t *testing.T) {
	for state, want := range map[string]struct{ there, paused bool }{
		"running": {true, false}, "paused": {true, true}, "exited": {}, "created": {}, "dead": {},
	} {
		f, ok := factsOf(docker.ContainerSummary{ID: "c", Names: []string{"/web"}, State: state}, nil)
		if ok != want.there || f.Paused != want.paused {
			t.Errorf("%s: %+v, %v", state, f, ok)
		}
	}
}
