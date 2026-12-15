// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/watchlog-light/watchlog/agent/internal/uptime"
)

func envOf(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestSelftestHolds(t *testing.T) {
	var out bytes.Buffer
	code := selftest(envOf(map[string]string{"WATCHLOG_PROBER_DENY": "203.0.113.7,2001:db8:1::5"}), &out)
	if code != 0 {
		t.Fatalf("selftest exit %d:\n%s", code, out.String())
	}
	s := out.String()
	for _, want := range []string{
		"refused  http https://metadata.selftest.example.com/latest/meta-data/ → 169.254.169.254",
		"refused  http https://v6-metadata.selftest.example.com/ → fd00:ec2::254",
		"refused  http http://cloud-backend:4082/internal/",
		"refused  http https://own0.selftest.example.com/ → 203.0.113.7",
		"refused  http https://own1.selftest.example.com/ → 2001:db8:1::5",
		"connects http https://public.selftest.example.com/ → 93.184.216.34: dialled 93.184.216.34:443",
		"selftest ok",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("selftest output lacks %q:\n%s", want, s)
		}
	}
	if strings.Contains(s, "FAILED") {
		t.Errorf("selftest output has a FAILED line:\n%s", s)
	}
}

// The selftest has to notice when the rules don't do what it expects: refusing the public
// control's address turns that case into a failure.
func TestSelftestFailsWhenACaseDoesNotHold(t *testing.T) {
	var out bytes.Buffer
	code := selftest(envOf(map[string]string{"WATCHLOG_PROBER_DENY": "93.184.216.34"}), &out)
	if code != 1 || !strings.Contains(out.String(), "FAILED   http https://public.selftest.example.com/") {
		t.Fatalf("exit %d, want 1 with the control failed:\n%s", code, out.String())
	}
}

func TestSelftestRefusesBadRules(t *testing.T) {
	var out bytes.Buffer
	if code := selftest(envOf(map[string]string{"WATCHLOG_PROBER_RESOLVERS": "127.0.0.11:53"}), &out); code != 2 {
		t.Fatalf("exit %d, want 2 for Docker's resolver:\n%s", code, out.String())
	}
}

// check refuses an internal target without the network: no lookup, no connection.
func TestCheckRefusesInternalTargets(t *testing.T) {
	for _, target := range []string{"http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://postgres:5432/", "vm-3d:8428", "[fd00:ec2::254]:80"} {
		var out bytes.Buffer
		code := checkCommand([]string{target}, envOf(nil), &out)
		var got struct {
			Resolvers []string
			Kind      string
			Result    uptime.Result
		}
		if err := json.Unmarshal(out.Bytes(), &got); err != nil {
			t.Fatalf("%s: output is not JSON: %v\n%s", target, err, out.String())
		}
		if code != 1 || got.Result.OK || got.Result.ErrorKind != uptime.ErrBlocked {
			t.Errorf("%s: exit %d, result %+v; want 1 and blocked", target, code, got.Result)
		}
		if len(got.Resolvers) != 3 || got.Resolvers[0] != "1.1.1.1:53" {
			t.Errorf("%s: resolvers %v", target, got.Resolvers)
		}
	}
}

func TestCheckUsage(t *testing.T) {
	var out bytes.Buffer
	if code := checkCommand(nil, envOf(nil), &out); code != 2 || !strings.Contains(out.String(), "usage:") {
		t.Fatalf("exit %d:\n%s", code, out.String())
	}
}

func TestKindOf(t *testing.T) {
	for target, want := range map[string]string{
		"https://example.com/": uptime.KindHTTP,
		"example.com:443":      uptime.KindTCP,
		"[2001:db8::1]:443":    uptime.KindTCP,
		"[2001:db8::1]":        uptime.KindPing,
		"example.com":          uptime.KindPing,
	} {
		if got := kindOf(target); got != want {
			t.Errorf("kindOf(%q) = %q, want %q", target, got, want)
		}
	}
}

func TestRunCommand(t *testing.T) {
	if _, ok := runCommand(nil, envOf(nil), &bytes.Buffer{}); ok {
		t.Error("no arguments ran a command")
	}
	if _, ok := runCommand([]string{"serve"}, envOf(nil), &bytes.Buffer{}); ok {
		t.Error("an unknown word ran a command")
	}
	if code, ok := runCommand([]string{"selftest"}, envOf(nil), &bytes.Buffer{}); !ok || code != 0 {
		t.Errorf("selftest: ok %v, exit %d", ok, code)
	}
}
