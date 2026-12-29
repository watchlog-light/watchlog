// SPDX-License-Identifier: AGPL-3.0-only

package who

import (
	"strings"
	"testing"
)

func TestANameIsOnlyText(t *testing.T) {
	for in, want := range map[string]string{
		"web-2":                        "web-2",
		"a\x00b":                       "a?b",
		"a\nb\x1b[31m\u202e.x\u2028":   "a?b?[31m?.x?",
		"\xff":                         "?",
		"":                             "",
		strings.Repeat("é", MaxName):   strings.Repeat("é", MaxName),
		strings.Repeat("é", MaxName+1): strings.Repeat("é", MaxName-1) + "…",
	} {
		if got := Name(in); got != want {
			t.Errorf("%.40q: %.40q, want %.40q", in, got, want)
		}
	}
}
