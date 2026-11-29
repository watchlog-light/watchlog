// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import "github.com/watchlog-light/watchlog/agent/internal/nginxlog/conf"

func confRead(main string) (*conf.Config, error) { return conf.Read("", main) }
