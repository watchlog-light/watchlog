// SPDX-License-Identifier: AGPL-3.0-only

package runtime

import "github.com/watchlog-light/watchlog/agent/internal/docker"

// Facts are what Security looks at of a running container (ADR-349). They stay on the machine:
// what leaves it is worked out from them in package security.
type Facts struct {
	ID, Name, Image  string
	Project, Service string
	// PID is its main process on the host; 0 when it couldn't be inspected.
	PID         int
	Ports       []docker.Port
	Privileged  bool
	HostNetwork bool
	Mounts      []docker.Mount
	// Created is when it was made (Unix seconds).
	Created int64
	// Paused: it was frozen; its processes are there and do nothing.
	Paused bool
}

// Facts are the running containers seen at the last collection, frozen ones too; ok is false
// before the first.
func (c *Collector) Facts() (list []Facts, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.facts, c.facts != nil
}

// factsOf reads one container's facts from the list and its inspect; ok is false for one that
// doesn't run.
func factsOf(s docker.ContainerSummary, st *inspected) (Facts, bool) {
	if s.State != "running" && s.State != "paused" {
		return Facts{}, false
	}
	f := Facts{ID: s.ID, Name: s.Name(), Image: s.Image, Project: s.Labels["com.docker.compose.project"],
		Service: s.Labels["com.docker.compose.service"], Ports: s.Ports,
		HostNetwork: s.HostConfig.NetworkMode == "host", Created: s.Created, Paused: s.State == "paused"}
	if st != nil {
		f.PID, f.Privileged, f.Mounts = st.state.State.Pid, st.state.HostConfig.Privileged, st.state.Mounts
	}
	return f, true
}
