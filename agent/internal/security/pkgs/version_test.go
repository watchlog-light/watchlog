// SPDX-License-Identifier: AGPL-3.0-only

package pkgs

import "testing"

// The first cases are from dpkg's own test suite (lib/dpkg/t/t-version.c), the rest are pairs a
// server meets.
func TestCompareDeb(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{
		{"0:0-0", "0:0-0", 0}, {"0:0-00", "0:00-0", 0}, {"1:2-3", "1:2-3", 0}, {"1:0-0", "0:0-0", 1}, {"1:1-0", "0:9-9", 1},
		{"0:1-1", "0:1-1a", -1}, {"1.2.3", "1.2.3-0", 0}, {"1.0~rc1-1", "1.0-1", -1}, {"1.0~~", "1.0~", -1}, {"1.0a", "1.0+", -1},
		{"1.9.15p5-3ubuntu5", "1.9.15p5-3ubuntu5.24.04.1", -1},
		{"1.9.15p5-3ubuntu5.24.04.2", "1.9.15p5-3ubuntu5.24.04.1", 1},
		{"6.8.0-142.142", "6.8.0-31.31", 1}, {"6.8.0-9.9", "6.8.0-31.31", -1},
		{"6.1.119-1", "6.1.170-1", -1}, {"5.10.0-1+deb11u1", "5.10.0-1", 1}, {"2.36-9+deb12u9", "2.36-9+deb12u10", -1},
		{"1:8.9p1-3ubuntu0.10", "1:9.6p1-3ubuntu13", -1}, {"5.6.1+really5.4.5-1", "5.6.1-1", 1},
	} {
		if got := CompareDeb(c.a, c.b); got != c.want {
			t.Errorf("CompareDeb(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
		if got := CompareDeb(c.b, c.a); got != -c.want {
			t.Errorf("CompareDeb(%q, %q) = %d, want %d", c.b, c.a, got, -c.want)
		}
	}
}

// The first cases are from rpm's own test suite (tests/rpmvercmp.at).
func TestCompareRPM(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{
		{"1.0", "1.0", 0}, {"1.0", "2.0", -1}, {"2.0.1", "2.0", 1}, {"2.0.1a", "2.0.1", 1}, {"5.5p1", "5.5p2", -1}, {"5.5p10", "5.5p1", 1},
		{"10xyz", "10.1xyz", -1}, {"xyz10", "xyz10.1", -1}, {"xyz.4", "8", -1}, {"10b2", "10a1", 1}, {"1.0a", "1.0aa", -1},
		{"10.0001", "10.1", 0}, {"10.0001", "10.0039", -1}, {"4.999.9", "5.0", -1}, {"20101121", "20101122", -1}, {"2_0", "2.0", 0},
		{"a+", "a_", 0}, {"1.0~rc1", "1.0", -1}, {"1.0~rc1~git123", "1.0~rc1", -1}, {"1.0^", "1.0", 1}, {"1.0^git1", "1.0^git2", -1},
		{"1.0^git1", "1.01", -1}, {"1.0^20160101", "1.0.1", -1}, {"1.0~rc1^git1", "1.0~rc1", 1}, {"1.0^git1~pre", "1.0^git1", -1},
		{"5.14.0-427.13.1.el9_4", "5.14.0-503.11.1.el9_5", -1}, {"5.14.0-284.55.1.el9_2", "5.14.0-427.13.1.el9_4", -1},
		{"1.9.5p2-10.el9_3", "1.9.5p2-9.el9", 1}, {"1:3.0.7-27.el9", "1:3.0.7-6.el9_2", 1}, {"3.0.7-27.el9", "1:3.0.7-6.el9_2", -1},
	} {
		if got := CompareRPM(c.a, c.b); got != c.want {
			t.Errorf("CompareRPM(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
		if got := CompareRPM(c.b, c.a); got != -c.want {
			t.Errorf("CompareRPM(%q, %q) = %d, want %d", c.b, c.a, got, -c.want)
		}
	}
}
