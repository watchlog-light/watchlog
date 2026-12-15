// SPDX-License-Identifier: AGPL-3.0-only
// A monitor's state from its checks, one result at a time (ADR-290). Pure: the caller keeps
// the run counters between results (in memory) and writes only the transitions.
//   - A failure starts a run; the checker repeats a failed check 30 s later. The monitor is
//     down after `downAfter` failures in a row, from the first failure of the run.
//   - One success ends a down state.
//   - Slow: 3 successful checks in a row above max(2 × usual p75, usual p75 + 500 ms), once
//     the usual range exists (24 hours of data); it ends after 3 checks back inside.
//   - A result the checker marked unreliable (the prober lost its own network) changes
//     nothing: it is neither a success nor a failure.

export type MonitorState = 'waiting' | 'up' | 'slow' | 'down';

/** The run counters kept between results. */
export interface Run {
  failsInRow: number;
  /** When the current run of failures began (ms); null when the last check succeeded. */
  firstFailAt: number | null;
  slowInRow: number;
  firstSlowAt: number | null;
  fastInRow: number;
}

export const freshRun = (): Run => ({
  failsInRow: 0,
  firstFailAt: null,
  slowInRow: 0,
  firstSlowAt: null,
  fastInRow: 0,
});

export interface CheckOutcome {
  atMs: number;
  ok: boolean;
  totalMs: number;
  unreliable?: boolean;
}

/** The usual response time (successful checks, last 7 days); null until there is enough. */
export interface Usual {
  p25: number;
  p50: number;
  p75: number;
}

export const SLOW_RUN = 3;
export const SLOW_FACTOR = 2;
export const SLOW_MARGIN_MS = 500;

/** The response time above which a check counts as slow; null without a usual range. */
export function slowAbove(usual: Usual | null): number | null {
  if (!usual) return null;
  return Math.max(usual.p75 * SLOW_FACTOR, usual.p75 + SLOW_MARGIN_MS);
}

export interface Transition {
  to: MonitorState;
  /** When the new state began: the first failure (or slow check) of the run, or this check. */
  sinceMs: number;
}

export interface Step {
  run: Run;
  transition: Transition | null;
}

/** Applies one result to a monitor in `state` with the counters `run`. */
export function step(
  state: MonitorState,
  run: Run,
  r: CheckOutcome,
  downAfter: number,
  usual: Usual | null,
): Step {
  if (r.unreliable) return { run, transition: null };
  if (!r.ok) {
    const next: Run = {
      ...run,
      failsInRow: run.failsInRow + 1,
      firstFailAt: run.firstFailAt ?? r.atMs,
      slowInRow: 0,
      firstSlowAt: null,
      fastInRow: 0,
    };
    if (state !== 'down' && next.failsInRow >= downAfter) {
      return { run: next, transition: { to: 'down', sinceMs: next.firstFailAt! } };
    }
    return { run: next, transition: null };
  }
  const limit = slowAbove(usual);
  const slow = limit !== null && r.totalMs > limit;
  const next: Run = {
    failsInRow: 0,
    firstFailAt: null,
    slowInRow: slow ? run.slowInRow + 1 : 0,
    firstSlowAt: slow ? (run.firstSlowAt ?? r.atMs) : null,
    fastInRow: slow ? 0 : run.fastInRow + 1,
  };
  if (state === 'down' || state === 'waiting') {
    return { run: next, transition: { to: 'up', sinceMs: r.atMs } };
  }
  if (state === 'up' && next.slowInRow >= SLOW_RUN) {
    return { run: next, transition: { to: 'slow', sinceMs: next.firstSlowAt! } };
  }
  if (state === 'slow' && next.fastInRow >= SLOW_RUN) {
    return { run: next, transition: { to: 'up', sinceMs: r.atMs } };
  }
  return { run: next, transition: null };
}

/**
 * The usual range from hourly percentiles of the last 7 days: the median of the hours' p25,
 * p50 and p75, once at least 24 hours have checks. Null before that.
 */
export function usualFromHours(
  hours: readonly { p25: number | null; p50: number | null; p75: number | null }[],
): Usual | null {
  const full = hours.filter(
    (h): h is { p25: number; p50: number; p75: number } =>
      h.p25 !== null && h.p50 !== null && h.p75 !== null,
  );
  if (full.length < 24) return null;
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  };
  return {
    p25: median(full.map((h) => h.p25)),
    p50: median(full.map((h) => h.p50)),
    p75: median(full.map((h) => h.p75)),
  };
}
