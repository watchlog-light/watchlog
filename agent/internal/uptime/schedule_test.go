// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func work(id string, intervalS, downAfter int) Work {
	return Work{
		Monitor:   Monitor{ID: id, Kind: KindHTTP, Target: "https://" + id + ".example.org/"},
		IntervalS: intervalS,
		DownAfter: downAfter,
	}
}

func TestPhaseSpreadsAndStays(t *testing.T) {
	t0 := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	buckets := map[int]int{}
	for i := range 600 {
		w := work(fmt.Sprintf("m-%d", i), 300, 2)
		n := nextSlot(w, t0)
		if !n.After(t0) || n.Sub(t0) > 5*time.Minute {
			t.Fatalf("%s: next %v is not within one interval of %v", w.ID, n, t0)
		}
		// The same id lands on the same phase, whenever asked.
		later := nextSlot(w, t0.Add(17*time.Minute))
		if d := later.Sub(n) % (5 * time.Minute); d != 0 {
			t.Fatalf("%s: phase moved by %v", w.ID, d)
		}
		buckets[int(n.Sub(t0)/time.Minute)]++
	}
	// Spread over the interval: every minute of it has some, none has most.
	for m := range 5 {
		if buckets[m] < 60 || buckets[m] > 180 {
			t.Fatalf("minute %d has %d of 600 checks: %v", m, buckets[m], buckets)
		}
	}
}

func TestRecheckUntilDown(t *testing.T) {
	t0 := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	now := t0
	s := &Scheduler{Now: func() time.Time { return now }}
	w := work("shop", 300, 3)
	s.Set([]Work{w}, nil)
	next := func() time.Time {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.slots["shop"].next
	}
	take := func() []job {
		now = next()
		jobs, _ := s.due(now, 10)
		return jobs
	}
	fail := Result{ID: "shop", ErrorKind: ErrTimeout}
	// First failure, then 30 s, 30 s: down after 3 in a row; then the interval.
	if j := take(); len(j) != 1 {
		t.Fatalf("due: %v", j)
	}
	s.done(w, fail, now)
	if d := next().Sub(now); d != Recheck {
		t.Fatalf("after one failure the next check is in %v", d)
	}
	take()
	s.done(w, fail, now)
	if d := next().Sub(now); d != Recheck {
		t.Fatalf("after two failures the next check is in %v", d)
	}
	take()
	s.done(w, fail, now)
	if d := next().Sub(now); d <= Recheck || d > 5*time.Minute {
		t.Fatalf("down: the next check is in %v, want its interval slot", d)
	}
	// While down it is checked at its interval, not every 30 s.
	take()
	s.done(w, fail, now)
	if d := next().Sub(now); d <= Recheck {
		t.Fatalf("still down: the next check is in %v", d)
	}
	// Back up: one success ends the run.
	take()
	s.done(w, Result{ID: "shop", OK: true}, now)
	take()
	s.done(w, fail, now)
	if d := next().Sub(now); d != Recheck {
		t.Fatalf("a new failure after a success is rechecked in 30 s, got %v", d)
	}
	// A refused target isn't rechecked.
	take()
	s.done(w, Result{ID: "shop", ErrorKind: ErrBlocked}, now)
	if d := next().Sub(now); d <= Recheck {
		t.Fatalf("a refused target was rechecked in %v", d)
	}
}

func TestRunningMonitorIsNotStartedTwice(t *testing.T) {
	t0 := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	now := t0
	s := &Scheduler{Now: func() time.Time { return now }}
	w := work("shop", 60, 2)
	s.Set([]Work{w}, nil)
	now = t0.Add(time.Minute)
	if j, _ := s.due(now, 10); len(j) != 1 {
		t.Fatalf("due: %v", j)
	}
	now = t0.Add(3 * time.Minute)
	if j, _ := s.due(now, 10); len(j) != 0 {
		t.Fatalf("started again while running: %v", j)
	}
}

func TestHostLimit(t *testing.T) {
	t0 := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	l := &HostLimit{PerMinute: 60, Burst: 10}
	for i := range 10 {
		if w := l.Take("victim.example.org", t0); w != 0 {
			t.Fatalf("take %d waited %v", i, w)
		}
	}
	if w := l.Take("victim.example.org", t0); w != time.Second {
		t.Fatalf("the 11th waits %v, want 1s", w)
	}
	// Another host has its own bucket.
	if w := l.Take("other.example.org", t0); w != 0 {
		t.Fatalf("another host waited %v", w)
	}
	// Over a minute, at most 60 more.
	n := 0
	for ms := 0; ms < 60_000; ms += 100 {
		if l.Take("victim.example.org", t0.Add(time.Duration(ms)*time.Millisecond)) == 0 {
			n++
		}
	}
	if n < 58 || n > 60 {
		t.Fatalf("%d checks in the next minute, want about 60", n)
	}
}

func TestHostLimitAcrossMonitors(t *testing.T) {
	// 30 monitors of one host, all due at once: 10 now, the rest moved to when tokens come.
	t0 := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	now := t0
	s := &Scheduler{Now: func() time.Time { return now }, Hosts: &HostLimit{PerMinute: 60, Burst: 10}}
	var ws []Work
	for i := range 30 {
		w := work(fmt.Sprintf("m%d", i), 60, 2)
		w.Target = fmt.Sprintf("https://victim.example.org/page/%d", i)
		ws = append(ws, w)
	}
	s.Set(ws, nil)
	now = t0.Add(2 * time.Minute)
	jobs, next := s.due(now, 100)
	if len(jobs) != 10 {
		t.Fatalf("%d checks at once, want 10", len(jobs))
	}
	if d := next.Sub(now); d <= 0 || d > 2*time.Second {
		t.Fatalf("next in %v", d)
	}
}

func TestTrialsRunOnceAndReport(t *testing.T) {
	var hits int
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		hits++
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	got := make(chan Result, 4)
	s := &Scheduler{
		Checker:  &Checker{},
		Parallel: 2,
		Emit: func(r Result, trial bool) {
			if !trial {
				t.Errorf("a monitor's result came: %+v", r)
			}
			got <- r
		},
	}
	trial := Work{Monitor: Monitor{ID: "trial_1", Kind: KindHTTP, Target: srv.URL}, IntervalS: 300}
	s.Set(nil, []Work{trial})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	select {
	case r := <-got:
		if !r.OK || r.Status != http.StatusNoContent || r.ID != "trial_1" {
			t.Fatalf("trial result: %+v", r)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no trial result")
	}
	// The same trial again in the next work: not run twice.
	s.Set(nil, []Work{trial})
	time.Sleep(200 * time.Millisecond)
	cancel()
	<-done
	mu.Lock()
	defer mu.Unlock()
	if hits != 1 {
		t.Fatalf("the trial ran %d times", hits)
	}
}
