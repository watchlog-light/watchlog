// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux

package ebpf

import (
	"errors"
	"net/netip"
	"time"
)

// Guard sees what could be a break-in; Linux only.
type Guard struct{ Can GuardCan }

// StartGuard is an error outside Linux.
func StartGuard(bool) (*Guard, error) { return nil, errors.New("eBPF needs Linux") }

// Read has nothing outside Linux.
func (*Guard) Read(func(GuardEvent)) error { return nil }

// Ask knows nothing outside Linux.
func (*Guard) Ask(func() error) (Looked, bool) { return Looked{}, false }

// All knows nothing outside Linux.
func (*Guard) All() ([]Looked, error) { return nil, errors.ErrUnsupported }

// SetNames does nothing outside Linux.
func (*Guard) SetNames(map[string]NameKind) error { return nil }

// SetFolders does nothing outside Linux.
func (*Guard) SetFolders(map[string]uint8) error { return nil }

// SetLogs does nothing outside Linux.
func (*Guard) SetLogs([]string) error { return nil }

// SetSecrets does nothing outside Linux.
func (*Guard) SetSecrets(map[FileID]uint8) error { return nil }

// SetMarks does nothing outside Linux.
func (*Guard) SetMarks(uint8, []netip.AddrPort) error { return nil }

// SetDoors does nothing outside Linux.
func (*Guard) SetDoors([]uint16) error { return nil }

// SetScanPorts does nothing outside Linux.
func (*Guard) SetScanPorts([]uint16) error { return nil }

// SetSettled does nothing outside Linux.
func (*Guard) SetSettled(time.Duration) error { return nil }

// SetHost does nothing outside Linux.
func (*Guard) SetHost(uint32) error { return nil }

// Begin does nothing outside Linux.
func (*Guard) Begin(...uint64) error { return nil }

// Scans has none outside Linux.
func (*Guard) Scans() []Scan { return nil }

// Lost is none outside Linux.
func (*Guard) Lost() map[GuardKind]uint64 { return nil }

// Close does nothing outside Linux.
func (*Guard) Close() {}
