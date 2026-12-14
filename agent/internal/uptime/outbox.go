// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"sync"
	"time"
)

// Item is one result waiting to be posted.
type Item struct {
	Result Result
	// Unreliable: the prober's own network was down around this check (ADR-290); the backend
	// counts it as neither up nor down.
	Unreliable bool
	// Trial results are posted at once: a person is waiting for them.
	Trial bool
}

// Outbox keeps results until the backend has them: in time order, posted in runs of one
// reliability, kept while the backend can't be reached (the oldest dropped past Max).
type Outbox struct {
	// Max results kept; 0 is 10,000.
	Max int
	// Batch is the most results in one post; 0 is 500.
	Batch int

	mu      sync.Mutex
	items   []Item
	dropped int
	kick    chan struct{}
}

func (o *Outbox) init() {
	if o.kick == nil {
		o.kick = make(chan struct{}, 1)
	}
}

// Add queues items; a trial's is posted at once.
func (o *Outbox) Add(items ...Item) {
	o.mu.Lock()
	o.init()
	limit := o.Max
	if limit <= 0 {
		limit = 10_000
	}
	o.items = append(o.items, items...)
	if over := len(o.items) - limit; over > 0 {
		o.items = append([]Item(nil), o.items[over:]...)
		o.dropped += over
	}
	urgent := false
	for _, it := range items {
		urgent = urgent || it.Trial
	}
	kick := o.kick
	o.mu.Unlock()
	if urgent {
		select {
		case kick <- struct{}{}:
		default:
		}
	}
}

// Len is how many results wait.
func (o *Outbox) Len() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return len(o.items)
}

// Dropped is how many results were dropped since the last call, the backend being away.
func (o *Outbox) Dropped() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	n := o.dropped
	o.dropped = 0
	return n
}

// Post is how a run of results reaches the backend.
type Post func(ctx context.Context, unreliable bool, results []Result) error

// Flush posts what waits, oldest first, until a post fails. It returns that error.
func (o *Outbox) Flush(ctx context.Context, post Post) error {
	for {
		o.mu.Lock()
		batch := o.Batch
		if batch <= 0 {
			batch = 500
		}
		if len(o.items) == 0 {
			o.mu.Unlock()
			return nil
		}
		unreliable := o.items[0].Unreliable
		n := 0
		for n < len(o.items) && n < batch && o.items[n].Unreliable == unreliable {
			n++
		}
		run := make([]Result, n)
		for i := range n {
			run[i] = o.items[i].Result
		}
		o.mu.Unlock()
		if err := post(ctx, unreliable, run); err != nil {
			return err
		}
		o.mu.Lock()
		// Only what was posted goes: Add appends, and a drop past Max takes from the front.
		if len(o.items) >= n {
			o.items = append([]Item(nil), o.items[n:]...)
		}
		o.mu.Unlock()
	}
}

// Run flushes every `every`, at once for a trial, and backs off while posts fail.
func (o *Outbox) Run(ctx context.Context, every time.Duration, post Post, failed func(error)) {
	o.mu.Lock()
	o.init()
	kick := o.kick
	o.mu.Unlock()
	wait := every
	timer := time.NewTimer(every)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-kick:
		}
		if err := o.Flush(ctx, post); err != nil {
			if ctx.Err() != nil {
				return
			}
			if failed != nil {
				failed(err)
			}
			wait = min(max(wait*2, every), 2*time.Minute)
		} else {
			wait = every
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		timer.Reset(wait)
	}
}
