// SPDX-License-Identifier: AGPL-3.0-only
// The state strip of an alert on a state (1.13, ADR-286): a failed service, a crash loop, a
// gone process group. The backend sends one row per object, running / failed / starting /
// stopped stretches and a tick per restart (GET /alerts/:id/chart, panel kind `state`); this
// places them on the window and says it in one line: "Running 46m · Failed 14m, 5 restarts".
import type { AlertChartPanel } from '@watchlog/api-types';
import { duration } from './alerts';
import type { Line } from './causes';

export type StripRow = AlertChartPanel['rows'][number];
export type StripState = 'running' | 'failed' | 'starting' | 'stopped';
const STATES: StripState[] = ['running', 'failed', 'starting', 'stopped'];

export interface Window {
  from: number;
  to: number;
}

const iso = (s: number) => new Date(s * 1000).toISOString();
/** A span of seconds as the product writes durations ("46m", "1h 2m"; a whole "2h", "1d"). */
export const spanText = (s: number) =>
  duration(iso(0), iso(Math.max(0, s))).replace(/^(\d+[hd]) 0[hm]$/, '$1');

/** How long the row spent in each state inside the window, and its restarts there. */
export function stripTotals(
  row: StripRow,
  w: Window,
): Record<StripState, number> & { restarts: number } {
  const out = { running: 0, failed: 0, starting: 0, stopped: 0, restarts: 0 };
  for (const s of row.segments) {
    const from = Math.max(s.from, w.from);
    const to = Math.min(s.to, w.to);
    if (to > from && (STATES as string[]).includes(s.state))
      out[s.state as StripState] += to - from;
  }
  out.restarts = (row.ticks ?? []).filter((t) => t >= w.from && t <= w.to).length;
  return out;
}

/**
 * The one-line summary, in parts (each in its colour): the states that lasted, the restarts
 * after "Failed" when it failed, else on their own.
 */
export function stripSummary(
  row: StripRow,
  w: Window,
): (Line & { state: StripState | 'restarts' })[] {
  const t = stripTotals(row, w);
  const restarts: Line = {
    key: 'causes.panel.strip.restarts',
    values: { n: t.restarts },
    plural: t.restarts,
  };
  const out: (Line & { state: StripState | 'restarts' })[] = [];
  for (const s of STATES) {
    if (t[s] < 1) continue;
    if (s === 'failed' && t.restarts)
      out.push({
        key: 'causes.panel.strip.failedRestarts',
        values: { d: spanText(t[s]), restarts },
        state: s,
      });
    else out.push({ key: `causes.panel.strip.${s}`, values: { d: spanText(t[s]) }, state: s });
  }
  if (t.restarts && t.failed < 1) out.push({ ...restarts, state: 'restarts' });
  return out;
}

/** A moment's place on the window, from 0 to 100. */
export const pct = (ts: number, w: Window) =>
  Math.min(100, Math.max(0, ((ts - w.from) / Math.max(1, w.to - w.from)) * 100));

/** The segments as left/width percentages (at least a sliver each, so a short one shows). */
export function placeSegments(row: StripRow, w: Window) {
  return row.segments
    .filter((s) => s.to > w.from && s.from < w.to)
    .map((s) => {
      const from = Math.max(s.from, w.from);
      const to = Math.min(s.to, w.to);
      return {
        ...s,
        from,
        to,
        left: pct(from, w),
        width: Math.max(0.4, pct(to, w) - pct(from, w)),
      };
    });
}

/** The axis: `n` evenly spaced times, the last one "now" while the window ends now. */
export function stripAxis(w: Window, now: number, n = 5): { ts: number; now: boolean }[] {
  const out: { ts: number; now: boolean }[] = [];
  for (let i = 0; i < n; i++) {
    const ts = Math.round(w.from + ((w.to - w.from) * i) / (n - 1));
    out.push({ ts, now: i === n - 1 && Math.abs(now - w.to) < 120 });
  }
  return out;
}

/** The strip's title: "invoices.service, last hour", or its span when it isn't an hour. */
export function stripTitle(
  name: string,
  w: Window,
  format: (iso: string) => string,
  now: number,
): Line {
  const span = w.to - w.from;
  if (Math.abs(now - w.to) >= 120)
    return {
      key: 'causes.panel.strip.titleSince',
      values: { name, from: format(iso(w.from)), to: format(iso(w.to)) },
    };
  if (Math.abs(span - 3600) < 60) return { key: 'causes.panel.strip.titleHour', values: { name } };
  // The picker's ranges in hours ("last 6h", "last 24h"), not "1d".
  const hours = span % 3600 < 60 && span <= 48 * 3600 ? `${Math.round(span / 3600)}h` : null;
  return { key: 'causes.panel.strip.title', values: { name, d: hours ?? spanText(span) } };
}
