// SPDX-License-Identifier: AGPL-3.0-only
// Small helpers the service pages share to read an integration's series (ADR-135).
import { sparkStep } from '../../overview/step.js';
import { anyOf, escapeLabelValue } from '../../query/catalog.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type { PageContext, Point } from './types.js';

/** The time ranges the service page offers (1h, 6h, 24h, 7d). */
export const PAGE_RANGES = [3600, 21600, 86400, 604800] as const;
/** The list's sparkline covers 6 hours. */
export const SPARK_RANGE = 21600;

/** A matcher for one service's series: the collector labels them service=<integration id>. */
export const one = (id: string) => `service="${escapeLabelValue(id)}"`;
/** A matcher for several services' series. */
export const some = (ids: string[]) => `service=~"${anyOf(ids)}"`;

export interface Window {
  start: number;
  end: number;
  step: number;
}

/** The page's window: aligned to its step so neighbouring reloads share points. */
export function windowOf(range: number, now: number, fine?: number): Window {
  const step = fine ?? sparkStep(range);
  const end = Math.floor(now / 1000 / step) * step;
  return { start: end - range, end, step };
}

/** A range query, or nothing when VictoriaMetrics isn't configured. */
export async function range(ctx: PageContext, expr: string): Promise<QuerySeries[]> {
  if (!ctx.vm) return [];
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  return ctx.vm.queryRange(ctx.scope, expr, w.start, w.end, w.step);
}

/**
 * The resolution a chart never goes under when it keeps peaks: an hour's chart reads a point a
 * minute, and the collectors read every 30 s.
 */
const fineOf = (step: number) => (step <= 600 ? 30 : 60);
/** The most points VictoriaMetrics answers a series with (its limit is 30,000). */
const MAX_FINE_POINTS = 25_000;

/**
 * A range query that keeps each step's peak (1.26.3). A long range reads one instant per step
 * (10 minutes at 6 hours), so a queue that filled and drained in between, or workers that ran
 * out for four minutes, were not on the chart at all. Every point is the highest value of the
 * step that ends at it; an hour or less is read as it is. For lines, not for stacks (peakStack).
 */
export async function peaks(ctx: PageContext, expr: string): Promise<QuerySeries[]> {
  const { step } = windowOf(ctx.range, ctx.now, ctx.step);
  return step <= 60
    ? range(ctx, expr)
    : range(ctx, `max_over_time((${expr})[${step}s:${fineOf(step)}s])`);
}

/**
 * The same for a stack: each step is one real moment of it, its worst (`rank`, highest
 * first; the total breaks a tie), so the parts still add up to a total that was there. The
 * series are read finely and thinned here; points stay at the steps' own times.
 */
export async function peakStack(
  ctx: PageContext,
  exprs: string | string[],
  rank: (at: (match: Record<string, string>) => number) => number = () => 0,
): Promise<QuerySeries[]> {
  const list = Array.isArray(exprs) ? exprs : [exprs];
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  if (w.step <= 60 || !ctx.vm) return (await Promise.all(list.map((e) => range(ctx, e)))).flat();
  const fine = Math.max(fineOf(w.step), Math.ceil(ctx.range / MAX_FINE_POINTS / 30) * 30);
  const vm = ctx.vm;
  const rows = (
    await Promise.all(
      list.map((e) => vm.queryRange(ctx.scope, e, w.start - w.step + fine, w.end, fine)),
    )
  ).flat();
  return worstMoments(rows, w, rank);
}

/** Of finely read series, one moment per step: the worst one. */
export function worstMoments(
  rows: QuerySeries[],
  w: Window,
  rank: (at: (match: Record<string, string>) => number) => number = () => 0,
): QuerySeries[] {
  const at = rows.map((r) => new Map(r.points));
  const best = new Map<number, { t: number; rank: number; total: number }>();
  const times = [...new Set(rows.flatMap((r) => r.points.map(([t]) => t)))].sort((a, b) => a - b);
  for (const t of times) {
    const slot = w.end - Math.floor((w.end - t) / w.step) * w.step;
    if (slot < w.start || slot > w.end) continue;
    if (!at.some((m) => (m.get(t) ?? null) !== null)) continue;
    const total = at.reduce((a, m) => a + (m.get(t) ?? 0), 0);
    const r = rank((match) =>
      rows.reduce(
        (a, x, i) =>
          Object.entries(match).every(([k, v]) => x.labels[k] === v) ? a + (at[i]!.get(t) ?? 0) : a,
        0,
      ),
    );
    const b = best.get(slot);
    if (!b || r > b.rank || (r === b.rank && total >= b.total))
      best.set(slot, { t, rank: r, total });
  }
  const slots = [...best.entries()].sort((a, b) => a[0] - b[0]);
  return rows.map((r, i) => ({
    ...r,
    points: slots
      .filter(([, b]) => at[i]!.has(b.t))
      .map(([slot, b]) => [slot, at[i]!.get(b.t) ?? null] as Point),
  }));
}

/** An instant query at now. */
export async function instant(ctx: PageContext, expr: string): Promise<QuerySeries[]> {
  if (!ctx.vm) return [];
  return ctx.vm.query(ctx.scope, expr, Math.floor(ctx.now / 1000));
}

/** The single value of an instant query, or null. */
export const valueOf = (series: QuerySeries[]): number | null => series[0]?.points[0]?.[1] ?? null;

/** Points as the page sends them. */
export const pointsOf = (s: QuerySeries | undefined): Point[] => (s ? s.points : []);
