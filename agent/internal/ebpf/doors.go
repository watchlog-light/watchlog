// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package ebpf

import (
	"fmt"

	"github.com/cilium/ebpf/link"
)

// Doors counts the connections that listening ports accept (doors.bpf.c, ADR-350).
type Doors struct {
	objs doorsObjects
	link link.Link
}

// StartDoors loads and attaches the program; an error means connections aren't counted, and the
// open sockets are looked at instead.
func StartDoors() (*Doors, error) {
	d := &Doors{}
	if err := loadDoorsObjects(&d.objs, nil); err != nil {
		return nil, explain(err)
	}
	l, err := link.AttachTracing(link.TracingOptions{Program: d.objs.OnAccept})
	if err != nil {
		_ = d.objs.Close()
		return nil, explain(fmt.Errorf("attach on_accept: %w", err))
	}
	d.link = l
	return d, nil
}

// Counts are the connections accepted since the program started, by door. A door that was quiet
// for long can leave the map and start again from zero.
func (d *Doors) Counts() (map[Door]uint64, error) {
	out := map[Door]uint64{}
	var k doorsDoorKey
	var n uint64
	it := d.objs.Doors.Iterate()
	for it.Next(&k, &n) {
		out[Door{Cgroup: k.Cgroup, NetNS: k.Netns, Port: k.Port, Public: k.Public != 0}] = n
	}
	return out, it.Err()
}

// Close detaches the program.
func (d *Doors) Close() {
	if d.link != nil {
		_ = d.link.Close()
	}
	_ = d.objs.Close()
}
