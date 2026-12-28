// SPDX-License-Identifier: AGPL-3.0-only

// Package inventory ships snapshots to the backend (`POST /ingest/v1/objects`): a server's
// certificates and scheduled jobs (ADR-224, `source: "inventory"`) and what Security sees
// (ADR-348, `source: "security"`). Each goes out when it changed, checked every minute, and every
// 10 minutes regardless, so the backend's view is never older than that. A backend that is too
// old for one refuses it (400): the agent then tries again after a minute, and less and less often
// up to once an hour, and everything else goes on (ADR-107). It begins with a minute because
// agents and backend are updated together, and some agents are done first.
package inventory

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/sender"
)

// Source is the inventory snapshot's.
const Source = "inventory"

// Snapshot is the inventory that is sent; each part is filled by its collector.
type Snapshot struct {
	Source       string `json:"source"` // always Source
	Node         string `json:"node"`
	Certificates any    `json:"certificates,omitempty"`
	CertCoverage any    `json:"certificateCoverage,omitempty"`
	Jobs         any    `json:"jobs,omitempty"`
	JobCoverage  any    `json:"jobCoverage,omitempty"`
	// Interfaces are the host's network cards (ADR-233): matched to the switches' MAC and
	// ARP tables by the network module, so a server or node shows its switch port.
	Interfaces any `json:"interfaces,omitempty"`
	// Routes are what serves each host the server's nginx and Traefik route (Uptime's Served
	// by, ADR-290): absent until the agent has looked, an empty list when nothing is routed.
	Routes any `json:"routes,omitempty"`
}

// Shipper sends Build's snapshot.
type Shipper struct {
	// Build makes the snapshot; nil while there is nothing to say yet, and then it is asked
	// again in a few seconds.
	Build func(ctx context.Context) any
	// What names the snapshot in the log, and Since the first version whose backend takes it.
	What, Since string
	Send        func(ctx context.Context, body []byte) (sender.Outcome, int)
	Log         *slog.Logger
	// Check and Resend are how often a change is looked for and an unchanged snapshot is sent.
	Check, Resend time.Duration
	Now           func() time.Time

	last     [32]byte
	lastSent time.Time
	waitTill time.Time
	refused  int  // how often in a row
	early    bool // Build had nothing to say yet
}

// afterRefusal are the waits before a snapshot that was refused is tried again.
var afterRefusal = []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute, 10 * time.Minute, 20 * time.Minute, 40 * time.Minute, time.Hour}

// earlyCheck is how soon Build is asked again while it has nothing to say.
const earlyCheck = 5 * time.Second

func (s *Shipper) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Tick sends the snapshot when it changed, or when the last send is older than Resend.
// It answers whether something was sent.
func (s *Shipper) Tick(ctx context.Context) bool {
	now := s.now()
	if now.Before(s.waitTill) {
		return false
	}
	snap := s.Build(ctx)
	if s.early = snap == nil; s.early {
		return false
	}
	body, err := json.Marshal(snap)
	if err != nil {
		return false
	}
	sum := sha256.Sum256(body)
	resend := s.Resend
	if resend <= 0 {
		resend = 10 * time.Minute
	}
	if sum == s.last && now.Sub(s.lastSent) < resend {
		return false
	}
	out, status := s.Send(ctx, body)
	switch out {
	case sender.Delivered:
		s.last, s.lastSent, s.refused = sum, now, 0
		return true
	case sender.Rejected:
		wait := afterRefusal[min(s.refused, len(afterRefusal)-1)]
		s.refused++
		s.waitTill = now.Add(wait)
		if s.Log != nil {
			s.Log.Info("the backend refused "+s.What+"; it may be older than "+s.Since+". Trying again later", "status", status, "in", wait)
		}
	}
	return false
}

// Run ticks every Check until ctx ends.
func (s *Shipper) Run(ctx context.Context) {
	every := s.Check
	if every <= 0 {
		every = time.Minute
	}
	for {
		s.Tick(ctx)
		wait := every
		if s.early {
			wait = min(earlyCheck, every)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}
