// SPDX-License-Identifier: AGPL-3.0-only

package canary

import "testing"

func TestInFindsItAnywhere(t *testing.T) {
	type inner struct{ hidden map[string][]any }
	type outer struct{ Next *inner }
	text := "PASSWORD=" + Value
	for name, v := range map[string]any{
		"a hidden field": &outer{Next: &inner{hidden: map[string][]any{"a": {1, &text}}}},
		"a map's key":    map[string]int{Value: 1},
		"bytes":          struct{ Raw []byte }{[]byte(text)},
	} {
		if In(v) == "" {
			t.Errorf("not found in %s", name)
		}
	}
	if p := In(&outer{Next: &inner{hidden: map[string][]any{"a": {"other", nil}}}}); p != "" {
		t.Errorf("found where it isn't: %s", p)
	}
}
