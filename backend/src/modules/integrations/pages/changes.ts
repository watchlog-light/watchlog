// SPDX-License-Identifier: AGPL-3.0-only
// The change a problem began after, picked the same way on every application page (1.26.3).
// A change often happens more than once (the same release rolled out again, a rollback and a
// new try): the one that explains a problem is the last one at or before its beginning,
// never an older one and never one after it. Pure functions of the page's markers.
import type { ChartPanel } from './types.js';

export type Marker = ChartPanel['markers'][number];

/** How far before a problem its change is looked for, unless a page is stricter. */
export const CHANGE_LOOKBACK_S = 6 * 3600;

/**
 * The last change at or before `since` (unix seconds), at most `within` seconds before it.
 * Nothing when the beginning isn't known: a change is never guessed.
 */
export function lastBefore<T extends { at: number }>(
  changes: readonly T[],
  since: number | null | undefined,
  within = CHANGE_LOOKBACK_S,
): T | undefined {
  if (since === null || since === undefined) return undefined;
  let best: T | undefined;
  for (const c of changes)
    if (c.at <= since && c.at >= since - within && (!best || c.at >= best.at)) best = c;
  return best;
}

/**
 * When the current run above zero began: the first point of the last run, a quiet stretch of
 * `quiet` points or more ending a run. Null when nothing ran, or when the run was already
 * going at the first point: it began before the window, and nobody knows when.
 */
export function runStart(points: (number | null)[][], quiet = 3): number | null {
  let i = points.length - 1;
  while (i >= 0 && !((points[i]![1] ?? 0) > 0)) i--;
  if (i < 0) return null;
  let start = i;
  let calm = 0;
  for (let j = i - 1; j >= 0; j--) {
    if ((points[j]![1] ?? 0) > 0) {
      start = j;
      calm = 0;
    } else if (++calm >= quiet) break;
  }
  return start === 0 ? null : (points[start]![0] ?? null);
}

/**
 * `runStart` of a run still going: null once the last `recent` points are all calm (as long
 * as the page's own sentence looks back).
 */
export const goingSince = (
  points: (number | null)[][],
  quiet = 3,
  recent = quiet,
): number | null =>
  points.slice(-recent).some((p) => (p[1] ?? 0) > 0) ? runStart(points, quiet) : null;

/** A page that reads a change's words: its title, or "checkout-api rolled out". */
export const changeWords = (m: Marker): string =>
  typeof m.text.values?.title === 'string'
    ? m.text.values.title
    : `${String(m.text.values?.name ?? '')} rolled out`;

/**
 * The markers a chart draws, from all the page read: those inside its window, one for changes
 * closer than two steps (the later one), and always the change "Right now" names when it is
 * in the window, so the pill and the sentence are one event at one time.
 */
export function chartMarkers(
  all: Marker[],
  w: { start: number; end: number; step: number },
  named?: Marker,
  /** Only the named change is red: an earlier copy of it, and the fix after it, stay calm. */
  onlyNamed = true,
): Marker[] {
  const inside = all.filter((m) => m.at >= w.start && m.at <= w.end + w.step);
  const what = (m: Marker) =>
    `${m.kind}/${m.text.key}/${String(m.text.values?.title ?? m.text.values?.name ?? '')}`;
  const seen = new Map<string, number>();
  const out: Marker[] = [];
  for (const m of [...inside].sort((a, b) => b.at - a.at)) {
    const later = seen.get(what(m));
    if (m !== named && later !== undefined && later - m.at < 2 * w.step) continue;
    seen.set(what(m), m.at);
    out.push(m);
  }
  return out
    .map((m) =>
      onlyNamed && m !== named && m.severity === 'critical'
        ? { ...m, severity: 'info' as const }
        : m,
    )
    .sort((a, b) => a.at - b.at);
}

/** The red ones: changes that name the client at fault. */
export const redChanges = (all: Marker[]): Marker[] =>
  all.filter((m) => m.severity === 'critical' && (m.kind === 'event' || m.kind === 'rollout'));
