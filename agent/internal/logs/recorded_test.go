// SPDX-License-Identifier: AGPL-3.0-only

package logs

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"testing"
)

var update = flag.Bool("update", false, "rewrite the recorded lines as the agent sends them")

type recordedLine struct {
	TS   string `json:"ts"`
	Text string `json:"text"`
}

// TestRecordedLines: the backend's log patterns are tested on what real programs wrote
// (ADR-338). Those recordings must be the lines as they leave the host, redacted: a pattern
// tested on the raw line could miss the one the backend gets. After recording again:
//
//	go test ./internal/logs -run TestRecordedLines -update
func TestRecordedLines(t *testing.T) {
	files, err := filepath.Glob("../../../backend/test/fixtures/log-lines/*.json")
	if err != nil || len(files) == 0 {
		t.Skipf("no recordings beside the agent: %v", err)
	}
	for _, f := range files {
		b, err := os.ReadFile(f) //nolint:gosec // the repository's own fixtures
		if err != nil {
			t.Fatal(err)
		}
		var d struct {
			Image string `json:"image"`
			Runs  []struct {
				Case       string          `json:"case"`
				Expect     json.RawMessage `json:"expect"`
				ExitCode   int             `json:"exitCode"`
				FinishedAt string          `json:"finishedAt"`
				Lines      []recordedLine  `json:"lines"`
			} `json:"runs"`
		}
		if err := json.Unmarshal(b, &d); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		changed := false
		for _, r := range d.Runs {
			for i, l := range r.Lines {
				s, _, _ := Shape(Raw{Text: l.TS + " " + l.Text})
				if s.Text == l.Text {
					continue
				}
				changed = true
				if !*update {
					t.Errorf("%s/%s: the agent sends %q, recorded %q", filepath.Base(f), r.Case, s.Text, l.Text)
				}
				r.Lines[i].Text = s.Text
			}
		}
		if !changed || !*update {
			continue
		}
		var out bytes.Buffer
		enc := json.NewEncoder(&out)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(d); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, out.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}
