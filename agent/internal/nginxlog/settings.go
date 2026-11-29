// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"encoding/json"
	"sync/atomic"
)

// Settings holds what the backend answers to a heartbeat (ADR-251): the org's client
// address setting. Until the first answer, and with a backend older than 1.5, addresses
// are kept as the default ("on").
type Settings struct{ clients atomic.Value }

// NginxClients returns ClientsOn, ClientsShorten or ClientsOff.
func (s *Settings) NginxClients() string {
	if v, ok := s.clients.Load().(string); ok {
		return v
	}
	return ClientsOn
}

// Apply reads a heartbeat answer; anything it doesn't know is ignored.
func (s *Settings) Apply(body []byte) {
	var a struct {
		Settings struct {
			Clients string `json:"nginx_client_addresses"`
		} `json:"settings"`
	}
	if json.Unmarshal(body, &a) != nil {
		return
	}
	switch a.Settings.Clients {
	case ClientsOn, ClientsShorten, ClientsOff:
		s.clients.Store(a.Settings.Clients)
	}
}
