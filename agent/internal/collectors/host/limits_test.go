// SPDX-License-Identifier: AGPL-3.0-only

package host

import (
	"io/fs"
	"testing"
	"testing/fstest"
)

// What a kernel runs out of or waits for, from files recorded on Ubuntu 24.04 (kernel 6.8).
func TestLimitsFromRealFiles(t *testing.T) {
	var calls []string
	c := newTestCollector(t, &calls)
	c.ownNet = func() bool { return true }
	samples, err := c.Collect()
	if err != nil {
		t.Fatal(err)
	}
	got := index(samples)
	for k, v := range map[string]float64{
		"watchlog_node_pressure_seconds_total{resource=io,kind=some}":     18.288881,
		"watchlog_node_pressure_seconds_total{resource=io,kind=full}":     13.055457,
		"watchlog_node_pressure_seconds_total{resource=memory,kind=full}": 0.20167,
		"watchlog_node_conntrack_used_ratio{}":                            729.0 / 65536,
		"watchlog_node_listen_overflows_total{}":                          0,
		"watchlog_node_filesystem_readonly{mount=/}":                      0,
	} {
		if g, ok := got[k]; !ok || g-v > 1e-9 || v-g > 1e-9 {
			t.Errorf("%s = %v (there: %v), want %v", k, g, ok, v)
		}
	}
	for _, k := range []string{"watchlog_node_disk_ios_total{dev=vda}", "watchlog_node_disk_io_time_seconds_total{dev=vda}"} {
		if got[k] <= 0 {
			t.Errorf("%s = %v", k, got[k])
		}
	}
	// No swap was ever used, and the fixture's df has no inodes: no series.
	for k := range got {
		if k == "watchlog_node_swap_io_bytes_total{dir=in}" || k == "watchlog_node_filesystem_inodes_used_ratio{mount=/}" {
			t.Errorf("unexpected series %s", k)
		}
	}

	// In a namespace of its own the agent would read its own table.
	c.ownNet = func() bool { return false }
	samples, _ = c.Collect()
	if _, ok := index(samples)["watchlog_node_conntrack_used_ratio{}"]; ok {
		t.Error("the agent's own connection table is sent as the host's")
	}
}

// The lines are from a scratch ext4 filesystem whose journal was aborted (trigger_fs_error).
func TestAFilesystemThatStoppedWriting(t *testing.T) {
	const line = "3322 3284 7:0 / /data rw,relatime shared:886 - ext4 /dev/loop0 rw,errors=remount-ro\n"
	files := fstest.MapFS{}
	put := func(name, body string) { files[name] = &fstest.MapFile{Data: []byte(body)} }
	put("proc/stat", "cpu  1 1 1 1 1 1 1 1 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\nbtime 1000\n")
	put("proc/1/mountinfo", line)
	put("sys/dev/block/7:0/uevent", "MAJOR=7\nMINOR=0\nDEVNAME=loop0\nDEVTYPE=disk\n")
	put("sys/fs/ext4/loop0/errors_count", "0\n")
	put("sys/fs/ext4/loop0/last_error_time", "0\n")
	c := New(Config{ProcRoot: "/proc", SysRoot: "/sys", RootFS: "/"})
	c.fsys = fs.FS(files)
	c.statfs = func(string) (fsUsage, error) {
		return fsUsage{size: 100, free: 50, avail: 50, inodes: 32, inodesFree: 8}, nil
	}
	state := func(mount string) (readOnly, inodes float64) {
		t.Helper()
		s, err := c.filesystems()
		if err != nil {
			t.Fatal(err)
		}
		got := index(s)
		return got["watchlog_node_filesystem_readonly{mount="+mount+"}"],
			got["watchlog_node_filesystem_inodes_used_ratio{mount="+mount+"}"]
	}
	if ro, inodes := state("/data"); ro != 0 || inodes != 0.75 {
		t.Fatalf("healthy: read-only %v, inodes %v", ro, inodes)
	}
	// The kernel still says "rw"; the count of errors is what tells.
	put("sys/fs/ext4/loop0/errors_count", "1\n")
	put("sys/fs/ext4/loop0/last_error_time", "1798375192\n")
	if ro, _ := state("/data"); ro != 1 {
		t.Error("an error since it was mounted: writes are refused")
	}
	// Mounted again: the old error stays counted in the filesystem, and it is written to.
	put("proc/1/mountinfo", "4000"+line[4:])
	if ro, _ := state("/data"); ro != 0 {
		t.Error("an error of an earlier mount isn't this one's")
	}
	// The root filesystem is mounted once a boot: its last error's time says which boot.
	root := "32 1 7:0 / / rw,relatime shared:1 - ext4 /dev/loop0 rw,errors=remount-ro\n"
	put("proc/1/mountinfo", root)
	if ro, _ := state("/"); ro != 1 {
		t.Error("an error on / since the boot, before the agent started")
	}
	put("proc/stat", "cpu  1 1 1 1 1 1 1 1 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\nbtime 1798379999\n")
	if ro, _ := state("/"); ro != 0 {
		t.Error("an error on / of an earlier boot")
	}
	// Kernels that say it, old and new.
	for _, o := range []string{"ro,errors=remount-ro", "rw,emergency_ro"} {
		put("proc/1/mountinfo", "9 1 7:0 / /data rw shared:1 - ext4 /dev/loop0 "+o+"\n")
		if ro, _ := state("/data"); ro != 1 {
			t.Errorf("%s is read-only", o)
		}
	}
	// A read-only bind mount of a filesystem that is written to elsewhere.
	put("proc/1/mountinfo", "9 1 7:0 / /data ro shared:1 - xfs /dev/loop0 rw\n")
	if ro, _ := state("/data"); ro != 0 {
		t.Error("only this mount is read-only, not the filesystem")
	}
}
