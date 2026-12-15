// SPDX-License-Identifier: AGPL-3.0-only

// Package uptime is the integrations collector's uptime module (ADR-290): it checks the
// monitors a user chose to check from their own cluster or server, with the same engine as
// WatchLog Cloud's prober and the same response limits, and posts the results to
// /ingest/v1/uptime/results. Inside the user's own network by their choice: no address
// rules, and nothing is read but what a check needs (never a Secret or an env value).
package uptime

import (
	"context"
	"encoding/json"
	"time"

	"github.com/watchlog-light/watchlog/agent/ext"
	engine "github.com/watchlog-light/watchlog/agent/internal/uptime"
)

// Name is the module's section of the collector's configuration (`modules.uptime`).
const Name = "uptime"

const (
	// Parallel checks at once on one collector.
	Parallel = 8
	// PostEvery is how often results are posted (a trial's at once).
	PostEvery = 5 * time.Second
	// Kept is how many results wait while the backend can't be reached (about a day of 50
	// one-minute monitors would be 72,000: a few hours is enough to bridge an outage).
	Kept = 10_000
)

// Config is the module's section: the monitors this collector checks, and trials.
type Config struct {
	Monitors []engine.Work `json:"monitors"`
	Trials   []engine.Work `json:"trials"`
}

// Report is posted to /ingest/v1/uptime/results.
type Report struct {
	Host    string          `json:"host"`
	Results []engine.Result `json:"results"`
}

func init() { ext.Register(ext.Module{Name: Name, Run: Run}) }

// Run checks until ctx is cancelled.
func Run(ctx context.Context, h ext.Host) {
	newRunner(h, &engine.Checker{}).run(ctx)
}

type runner struct {
	h     ext.Host
	sched *engine.Scheduler
	out   *engine.Outbox
}

func newRunner(h ext.Host, c *engine.Checker) *runner {
	out := &engine.Outbox{Max: Kept}
	return &runner{
		h:   h,
		out: out,
		sched: &engine.Scheduler{
			Checker:  c,
			Parallel: Parallel,
			Emit: func(r engine.Result, trial bool) {
				out.Add(engine.Item{Result: r, Trial: trial})
			},
		},
	}
}

func (r *runner) config() Config {
	var c Config
	if raw := r.h.Config(); len(raw) > 0 {
		if err := json.Unmarshal(raw, &c); err != nil {
			r.h.Log().Warn("uptime: the configuration didn't parse", "err", err)
		}
	}
	return c
}

func (r *runner) post(ctx context.Context, _ bool, results []engine.Result) error {
	return r.h.Post(ctx, "uptime/results", Report{Host: r.h.HostName(), Results: results})
}

func (r *runner) run(ctx context.Context) {
	r.sched.Set(r.monitors())
	go r.sched.Run(ctx)
	go r.out.Run(ctx, PostEvery, r.post, func(err error) {
		r.h.Log().Warn("uptime: posting checks failed; kept for the next try", "err", err, "waiting", r.out.Len())
	})
	for {
		select {
		case <-ctx.Done():
			// What waits is posted once more on the way out.
			flush, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = r.out.Flush(flush, r.post)
			cancel()
			return
		case <-r.h.Changed():
			r.sched.Set(r.monitors())
		}
	}
}

func (r *runner) monitors() ([]engine.Work, []engine.Work) {
	c := r.config()
	return c.Monitors, c.Trials
}
