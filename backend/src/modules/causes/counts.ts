// SPDX-License-Identifier: AGPL-3.0-only
// Counting over the counted hour (evidence.ts, EvMetrics): a counter's increase from its range
// points, and the runs of a memory series between restarts (its trend). Pure, so the rules'
// numbers ("4 restarts in the last hour", "grows about 50 MiB a minute") are tested on their
// own. Slice 0 measured why the API's own numbers don't do: Docker events are aggregated per
// container and reason since the container's first one, and `restartsInRange` always covers
// the hour before now, whatever the window.
import type { EvCount } from './evidence.js';

export type Point = [number, number | null];

/** A series whose first point comes this soon after the object's creation was born with it. */
export const BORN_S = 300;

/** Without a failure for longer than any restart's back-off, what fails next fails anew. */
export const SPELL_S = 15 * 60;

/** When the newest spell of these times began (ascending, unix s). */
export function spellFrom(times: number[]): number | null {
  let from = times.at(-1) ?? null;
  for (let i = times.length - 2; i >= 0 && from! - times[i]! < SPELL_S; i--) from = times[i]!;
  return from;
}

/**
 * The increase of a counter over its points: every rise, and the value after a reset (a
 * re-created container starts again from 0). The first point is the baseline, unless it is
 * the first of an object created at `bornAt` (unix s) inside the range: its restarts all
 * happened there. (A Docker series is keyed by the container's name, so its first points
 * may be an earlier container's of the same name: those stay the baseline.)
 */
export function increase(points: Point[], bornAt: number | null = null, step = 15): EvCount {
  const pts = points.filter((p): p is [number, number] => p[1] !== null && Number.isFinite(p[1]));
  let n = 0;
  let first: number | null = null;
  let last: number | null = null;
  let before: number | null = null;
  const rises: number[] = [];
  const rise = (t: number, by: number) => {
    if (by <= 0) return;
    n += by;
    first ??= t;
    last = t;
    rises.push(t);
  };
  // Born inside the range: its first point comes at its creation or soon after (not
  // before: those are a predecessor's of the same name). An object created before the
  // range has a first point long after its creation, the baseline: only the first check
  // was made, so every old object's whole lifetime counted as restarts in the hour
  // ("1329 restarts in the last hour" beside 30 in 10 minutes, the v0.4 review).
  const t0 = pts[0]?.[0];
  if (t0 !== undefined && bornAt !== null && t0 >= bornAt - 2 * step && t0 - bornAt <= BORN_S)
    rise(t0, pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    const [t, v] = pts[i]!;
    const prev = pts[i - 1]![1];
    // Made again: what the one before it did last.
    if (v < prev) before = last;
    rise(t, v >= prev ? v - prev : v);
  }
  // Said only when the hour holds more than the newest spell.
  const spell = spellFrom(rises);
  return {
    n: Math.round(n),
    first,
    last,
    ...(before ? { before } : {}),
    ...(spell !== null && spell !== first ? { spell } : {}),
  };
}

/** Adds counts of several series (a workload's pods, a Compose service's containers). */
export function sumCounts(counts: EvCount[]): EvCount {
  const firsts = counts.map((c) => c.first).filter((t): t is number => t !== null);
  const lasts = counts.map((c) => c.last).filter((t): t is number => t !== null);
  return {
    n: counts.reduce((n, c) => n + c.n, 0),
    first: firsts.length ? Math.min(...firsts) : null,
    last: lasts.length ? Math.max(...lasts) : null,
  };
}

/** One run of a container between two restarts, as its memory series shows it. */
export interface Run {
  start: number;
  end: number;
  /** Working set at the run's first and highest point (bytes). */
  low: number;
  peak: number;
  points: number;
  /** The run ended with a drop (a kill or restart), not with the range. */
  ended: boolean;
}

/** A drop to below this share of the previous point is a restart, not memory freed. */
const DROP_RATIO = 0.5;

/** The runs of a working-set series: split where it drops by half or more, or has a gap. */
export function runsOf(points: [number, number][], step: number): Run[] {
  const runs: Run[] = [];
  let cur: Run | null = null;
  let prevT = 0;
  let prevV = 0;
  for (const [t, v] of points) {
    const gap = cur && t - prevT > 3 * step;
    if (cur && (gap || v < prevV * DROP_RATIO)) {
      cur.ended = true;
      runs.push(cur);
      cur = null;
    }
    if (!cur) cur = { start: t, end: t, low: v, peak: v, points: 0, ended: false };
    cur.end = t;
    cur.points++;
    cur.peak = Math.max(cur.peak, v);
    prevT = t;
    prevV = v;
  }
  if (cur) runs.push(cur);
  return runs;
}

export interface Trend {
  /** Growth after each start, bytes a minute (the median of the runs). */
  perMinute: number;
  /** Minutes from a start to the limit at that growth, at least 1. */
  minutes: number;
  /** The runs it is drawn from. */
  runs: number;
}

/** Runs needed before a trend is said: one run is one data point, not a pattern. */
export const MIN_TREND_RUNS = 2;
/** A run's peak must come this close to the limit (scrapes every 15 s miss the very top). */
const NEAR_LIMIT = 0.6;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * How fast memory climbs to the limit after each start, when the data shows it: at least
 * two runs that ended with a drop, each with three points or more, climbing from well below
 * the limit to near it, at growth rates within a factor of two of each other. Else null:
 * the rule says "limit reached" from the termination reason and never invents a number.
 */
export function memoryTrend(points: [number, number][], limit: number, step: number): Trend | null {
  if (!(limit > 0)) return null;
  const climbs = runsOf(points, step).filter(
    (r) =>
      r.ended &&
      r.points >= 3 &&
      r.peak >= NEAR_LIMIT * limit &&
      r.peak - r.low >= 0.3 * limit &&
      r.end > r.start,
  );
  if (climbs.length < MIN_TREND_RUNS) return null;
  const rates = climbs.map((r) => ((r.peak - r.low) / (r.end - r.start)) * 60);
  const lo = Math.min(...rates);
  const hi = Math.max(...rates);
  if (!(lo > 0) || hi > 2 * lo) return null;
  const perMinute = median(rates);
  const low = median(climbs.map((r) => r.low));
  return {
    perMinute,
    minutes: Math.max(1, Math.round((limit - low) / perMinute)),
    runs: climbs.length,
  };
}

/** Seconds between restarts, when there are enough of them to say "about every …". */
export function interval(c: EvCount | null): number | null {
  if (!c || c.n < 3 || c.first === null || c.last === null || c.last <= c.first) return null;
  return Math.round((c.last - c.first) / (c.n - 1));
}

/**
 * The first time of the run of points that lasts to the newest one (`times` ascending); null
 * when the newest isn't in it, or when the run reaches back to the start of the range asked
 * from `fromS` (it began before). A series that begins inside the range (a new edge, a new
 * client) began with its first point.
 */
export function runFrom(
  times: number[],
  is: (t: number) => boolean,
  fromS: number,
  step: number,
): number | null {
  let i = times.length - 1;
  if (i < 0 || !is(times[i]!)) return null;
  while (i > 0 && is(times[i - 1]!)) i--;
  if (i > 0) return times[i]!;
  return times[0]! - fromS > 2 * step ? times[0]! : null;
}

/**
 * runFrom, where a dip of at most `dipS` seconds inside the run doesn't end it: points that
 * don't hold, with points that do on both sides. Each such dip is skipped; a longer one, or
 * one at the newest point, ends the run as runFrom's does.
 */
export function runFromTolerant(
  times: number[],
  is: (t: number) => boolean,
  fromS: number,
  step: number,
  dipS: number,
): number | null {
  let i = times.length - 1;
  if (i < 0 || !is(times[i]!)) return null;
  for (;;) {
    while (i > 0 && is(times[i - 1]!)) i--;
    if (i === 0) break;
    // times[i - 1] doesn't hold: how far back does the dip go?
    let k = i - 1;
    while (k >= 0 && !is(times[k]!)) k--;
    if (k < 0 || times[i]! - times[k]! - step > dipS) return times[i]!;
    i = k;
  }
  return times[0]! - fromS > 2 * step ? times[0]! : null;
}
