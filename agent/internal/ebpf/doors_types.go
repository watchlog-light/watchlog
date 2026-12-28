// SPDX-License-Identifier: AGPL-3.0-only

package ebpf

// Door is a listening port of one workload, as the kernel tells them apart: the cgroup that
// opened it and the network namespace it is in (Security, ADR-350).
type Door struct {
	Cgroup uint64
	NetNS  uint32
	Port   uint16
	// Public says that these connections came from addresses of the internet; which ones isn't kept.
	Public bool
}
