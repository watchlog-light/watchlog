// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"hash/fnv"
	"sync"
	"time"
)

// Work is one monitor as the backend sends it to a checker: the check and its schedule.
type Work struct {
	Monitor
	IntervalS int `json:"interval_s"`
	DownAfter int `json:"down_after"`
}

// Scheduling (ADR-290).
const (
	// Recheck is how soon a failed check is repeated, until the monitor is down.
	Recheck = 30 * time.Second
	// MinInterval bounds an interval the backend sends.
	MinInterval = 60 * time.Second
)

// HostLimit is a token bucket per destination host: at most Rate checks a minute, in bursts of
// Burst, whatever the monitors and orgs (ADR-290: one victim can't be flooded through us).
type HostLimit struct {
	PerMinute int
	Burst     int

	mu      sync.Mutex
	buckets map[string]*bucket
}

type bucket struct {
	tokens float64
	at     time.Time
}

// Take spends one token of host's bucket at now, or says how long until one is there.
func (l *HostLimit) Take(host string, now time.Time) time.Duration {
	if l == nil || l.PerMinute <= 0 {
		return 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.buckets == nil {
		l.buckets = map[string]*bucket{}
	}
	burst := float64(max(l.Burst, 1))
	rate := float64(l.PerMinute) / 60 // tokens a second
	b := l.buckets[host]
	if b == nil {
		b = &bucket{tokens: burst, at: now}
		l.buckets[host] = b
	}
	b.tokens = min(burst, b.tokens+now.Sub(b.at).Seconds()*rate)
	b.at = now
	// A token within rounding of whole is whole: 0.999… must not read as a zero wait.
	if b.tokens >= 1-1e-9 {
		b.tokens = max(0, b.tokens-1)
		return 0
	}
	return max(time.Duration((1-b.tokens)/rate*float64(time.Second)), time.Millisecond)
}

// Prune forgets buckets that are full again.
func (l *HostLimit) Prune(now time.Time) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	full := time.Duration(float64(max(l.Burst, 1)) / (float64(l.PerMinute) / 60) * float64(time.Second))
	for h, b := range l.buckets {
		if now.Sub(b.at) > full {
			delete(l.buckets, h)
		}
	}
}

// Scheduler runs monitors on their intervals and trials once, at most Parallel at a time.
// Each monitor has a fixed phase in its interval, from its id, so checks spread over the
// interval and a restart doesn't bunch them. A failed check is repeated Recheck later until
// DownAfter failures in a row; then the interval again.
type Scheduler struct {
	Checker  *Checker
	Parallel int
	// Hosts limits checks per destination; nil is no limit (a collector).
	Hosts *HostLimit
	// Emit gets every result; trial is set for a trial's.
	Emit func(r Result, trial bool)
	Now  func() time.Time

	mu      sync.Mutex
	slots   map[string]*slot
	trials  map[string]Work
	tried   map[string]bool
	running map[string]bool
	wake    chan struct{}
}

type slot struct {
	work  Work
	next  time.Time
	fails int
}

func (s *Scheduler) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Scheduler) init() {
	if s.slots == nil {
		s.slots = map[string]*slot{}
		s.trials = map[string]Work{}
		s.tried = map[string]bool{}
		s.running = map[string]bool{}
		s.wake = make(chan struct{}, 1)
	}
}

func intervalOf(w Work) time.Duration {
	return max(time.Duration(w.IntervalS)*time.Second, MinInterval)
}

// phase is the monitor's fixed offset in its interval.
func phase(id string, interval time.Duration) time.Duration {
	h := fnv.New64a()
	_, _ = h.Write([]byte(id))
	return time.Duration(h.Sum64() % uint64(interval)) //nolint:gosec // interval > 0
}

// nextSlot is the first time after t at the monitor's phase.
func nextSlot(w Work, t time.Time) time.Time {
	iv := intervalOf(w)
	off := phase(w.ID, iv)
	base := t.Add(-off).Truncate(iv).Add(off)
	for !base.After(t) {
		base = base.Add(iv)
	}
	return base
}

// Set replaces the work: new monitors are placed at their phase, changed ones keep their run
// of failures, gone ones are forgotten. Trials not run yet are run once.
func (s *Scheduler) Set(monitors, trials []Work) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.init()
	now := s.now()
	seen := map[string]bool{}
	for _, w := range monitors {
		seen[w.ID] = true
		if old := s.slots[w.ID]; old != nil {
			changed := old.work.IntervalS != w.IntervalS || old.work.Target != w.Target || old.work.Kind != w.Kind
			old.work = w
			if changed {
				old.fails = 0
				old.next = nextSlot(w, now)
			}
			continue
		}
		s.slots[w.ID] = &slot{work: w, next: nextSlot(w, now)}
	}
	for id := range s.slots {
		if !seen[id] {
			delete(s.slots, id)
		}
	}
	keep := map[string]bool{}
	for _, t := range trials {
		keep[t.ID] = true
		if !s.tried[t.ID] {
			s.trials[t.ID] = t
		}
	}
	for id := range s.tried {
		if !keep[id] {
			delete(s.tried, id)
		}
	}
	s.poke()
}

func (s *Scheduler) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Size is how many monitors are scheduled.
func (s *Scheduler) Size() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.slots)
}

type job struct {
	work  Work
	trial bool
}

// due takes what is due at now: trials first, then monitors, each only when its host has a
// token; a monitor whose host has none moves to when it will. It returns the jobs and when
// the next one is due.
func (s *Scheduler) due(now time.Time, room int) ([]job, time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.init()
	var out []job
	for id, t := range s.trials {
		if len(out) >= room {
			break
		}
		if wait := s.Hosts.Take(hostOf(t.Monitor), now); wait > 0 {
			continue
		}
		delete(s.trials, id)
		s.tried[id] = true
		out = append(out, job{work: t, trial: true})
	}
	next := now.Add(time.Minute)
	if len(s.trials) > 0 {
		next = now.Add(time.Second)
	}
	for id, sl := range s.slots {
		if s.running[id] {
			continue
		}
		if sl.next.After(now) || len(out) >= room {
			if sl.next.Before(next) {
				next = sl.next
			}
			continue
		}
		if wait := s.Hosts.Take(hostOf(sl.work.Monitor), now); wait > 0 {
			sl.next = now.Add(wait)
			if sl.next.Before(next) {
				next = sl.next
			}
			continue
		}
		s.running[id] = true
		out = append(out, job{work: sl.work})
	}
	if next.Before(now) {
		next = now
	}
	return out, next
}

// done records a monitor's result and places its next check.
func (s *Scheduler) done(w Work, r Result, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.running, w.ID)
	sl := s.slots[w.ID]
	if sl == nil {
		return
	}
	if r.OK || r.ErrorKind == ErrBlocked {
		// A refused target isn't rechecked: the answer won't change in 30 seconds.
		sl.fails = 0
		if !r.OK {
			sl.fails = max(sl.work.DownAfter, 1)
		}
		sl.next = nextSlot(sl.work, now)
		return
	}
	sl.fails++
	if sl.fails < max(sl.work.DownAfter, 1) {
		sl.next = now.Add(Recheck)
		return
	}
	sl.next = nextSlot(sl.work, now)
}

// Run checks until ctx is cancelled.
func (s *Scheduler) Run(ctx context.Context) {
	s.mu.Lock()
	s.init()
	wake := s.wake
	s.mu.Unlock()
	parallel := max(s.Parallel, 1)
	sem := make(chan struct{}, parallel)
	var wg sync.WaitGroup
	defer wg.Wait()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-wake:
		}
		now := s.now()
		jobs, next := s.due(now, parallel-len(sem))
		for _, j := range jobs {
			sem <- struct{}{}
			wg.Add(1)
			go func(j job) {
				defer wg.Done()
				defer func() { <-sem }()
				r := s.Checker.Check(ctx, j.work.Monitor)
				if ctx.Err() != nil {
					return
				}
				if !j.trial {
					s.done(j.work, r, s.now())
				}
				s.Emit(r, j.trial)
				s.poke()
			}(j)
		}
		d := time.Until(next)
		if len(sem) >= parallel {
			d = min(d, time.Second)
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		timer.Reset(max(d, 10*time.Millisecond))
	}
}

// hostOf is the destination a monitor's checks count against.
func hostOf(m Monitor) string {
	var p *Policy
	switch m.Kind {
	case KindHTTP, KindKeyword:
		if t, err := p.parseURL(m.Target); err == nil {
			return t.display()
		}
	case KindTCP:
		if hp, err := p.parseHostPort(m.Target); err == nil {
			return hp.display()
		}
	case KindPing:
		if name, lit, err := p.parseHost(m.Target); err == nil {
			if name != "" {
				return name
			}
			return lit.String()
		}
	}
	return m.Target
}
