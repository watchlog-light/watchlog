// SPDX-License-Identifier: AGPL-3.0-only
// Uptime over a window, and the strips, from what PostgreSQL keeps (ADR-290): the down and
// slow incidents, and the gaps when the monitor wasn't checked (paused, its collector silent,
// the Cloud prober cut off). Pure arithmetic over time spans, in milliseconds.
//   uptime = 1 − (down time that was checked) / (checked time)
// Time before the monitor existed counts as nothing.

export type Span = readonly [number, number];

export interface MonitorHistory {
  createdAtMs: number;
  down: Span[];
  slow: Span[];
  /** Paused or not checked: neither up nor down. */
  gaps: Span[];
}

/** One bucket of a strip. */
export type Bar = 'none' | 'unchecked' | 'up' | 'slow' | 'down';

/** Sorted, non-overlapping spans, clipped to [from, to]. */
export function merge(spans: readonly Span[], from = -Infinity, to = Infinity): Span[] {
  const clipped = spans
    .map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of clipped) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export const total = (spans: readonly Span[]): number =>
  spans.reduce((sum, [a, b]) => sum + (b - a), 0);

/** The parts of `a` outside `b` (both merged). */
export function subtract(a: readonly Span[], b: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const [start, end] of a) {
    let cur = start;
    for (const [bs, be] of b) {
      if (be <= cur || bs >= end) continue;
      if (bs > cur) out.push([cur, bs]);
      cur = Math.max(cur, be);
      if (cur >= end) break;
    }
    if (cur < end) out.push([cur, end]);
  }
  return out;
}

export interface UptimeFigure {
  /** 0..1, or null when nothing in the window was checked. */
  uptime: number | null;
  downMs: number;
  checkedMs: number;
}

export function uptimeOver(h: MonitorHistory, from: number, to: number): UptimeFigure {
  const start = Math.max(from, h.createdAtMs);
  if (to <= start) return { uptime: null, downMs: 0, checkedMs: 0 };
  const gaps = merge(h.gaps, start, to);
  const checkedMs = to - start - total(gaps);
  const downMs = total(subtract(merge(h.down, start, to), gaps));
  if (checkedMs <= 0) return { uptime: null, downMs: 0, checkedMs: 0 };
  return { uptime: Math.max(0, 1 - downMs / checkedMs), downMs, checkedMs };
}

/**
 * `count` equal buckets from `from` to `to`. A bucket is down when the monitor was down at
 * any time in it; slow when it was slow for at least `slowMinMs` (15 minutes for a day, any
 * time for a short bucket); unchecked when no part of it was checked; none before the monitor
 * existed; up otherwise.
 */
export function strip(
  h: MonitorHistory,
  from: number,
  to: number,
  count: number,
  slowMinMs: number,
): Bar[] {
  const width = (to - from) / count;
  const down = merge(h.down);
  const slow = merge(h.slow);
  const gaps = merge(h.gaps);
  const bars: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const a = from + i * width;
    const b = a + width;
    if (b <= h.createdAtMs) {
      bars.push('none');
      continue;
    }
    const start = Math.max(a, h.createdAtMs);
    const unchecked = total(merge(gaps, start, b));
    if (unchecked >= b - start) {
      bars.push('unchecked');
      continue;
    }
    if (total(merge(down, start, b)) > 0) bars.push('down');
    else if (total(merge(slow, start, b)) >= Math.max(1, slowMinMs)) bars.push('slow');
    else bars.push('up');
  }
  return bars;
}

/** Spans from rows with a start and an optional end (an open one runs to `now`). */
export function spansOf(
  rows: readonly { started_at: Date; ended_at: Date | null }[],
  now: number,
): Span[] {
  return rows.map(
    (r) => [r.started_at.getTime(), r.ended_at ? r.ended_at.getTime() : now] as const,
  );
}
