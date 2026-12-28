// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux

package ebpf

import "errors"

// Doors counts accepted connections; Linux only.
type Doors struct{}

// StartDoors is an error outside Linux.
func StartDoors() (*Doors, error) { return nil, errors.New("eBPF needs Linux") }

// Counts has none outside Linux.
func (*Doors) Counts() (map[Door]uint64, error) { return nil, nil }

// Close does nothing outside Linux.
func (*Doors) Close() {}
