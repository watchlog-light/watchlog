// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux

package ebpf

import (
	"errors"
	"net/netip"
)

// Doors counts accepted connections; Linux only.
type Doors struct{}

// StartDoors is an error outside Linux.
func StartDoors() (*Doors, error) { return nil, errors.New("eBPF needs Linux") }

// SetOwn does nothing outside Linux.
func (*Doors) SetOwn([]netip.Addr) error { return nil }

// Counts has none outside Linux.
func (*Doors) Counts() (map[Door]uint64, error) { return nil, nil }

// Close does nothing outside Linux.
func (*Doors) Close() {}
