// SPDX-License-Identifier: AGPL-3.0-only

package known

import "strings"

// On reads the setting WATCHLOG_SECURITY: on, unless it says false or off.
func On(v string) bool {
	v = strings.ToLower(strings.TrimSpace(v))
	return v != "false" && v != "off"
}
