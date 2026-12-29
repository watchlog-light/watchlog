// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package ebpf

import (
	"errors"
	"fmt"
	"net/netip"

	"github.com/cilium/ebpf"
	"github.com/cilium/ebpf/link"
)

// Doors counts the connections that listening ports accept (doors.bpf.c, ADR-350).
type Doors struct {
	objs doorsObjects
	link link.Link
	own  map[doorsOwnKey]bool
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

// SetOwn says which addresses are the machine's own, so that a program that calls it by its public
// address isn't counted as somebody from the internet. Not to be called twice at the same time.
func (d *Doors) SetOwn(addrs []netip.Addr) error {
	now := make(map[doorsOwnKey]bool, len(addrs))
	var errs []error
	for _, a := range addrs {
		if !a.IsValid() {
			continue
		}
		k := doorsOwnKey{Addr: a.As16()}
		if now[k] = true; d.own[k] {
			continue
		}
		if err := d.objs.Own.Put(k, uint8(1)); err != nil {
			errs = append(errs, err)
			delete(now, k)
		}
	}
	for k := range d.own {
		if !now[k] {
			if err := d.objs.Own.Delete(k); err != nil && !errors.Is(err, ebpf.ErrKeyNotExist) {
				errs = append(errs, err)
			}
		}
	}
	d.own = now
	return errors.Join(errs...)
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
