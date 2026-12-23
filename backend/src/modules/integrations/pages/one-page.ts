// SPDX-License-Identifier: AGPL-3.0-only
// What every application page on one scroll shares (1.6, ADR-252; one definition per
// application since 1.7, docs/dev/application-page.md): the period dragged on the chart that
// every section and drawer follows, and the wrapper that makes a tab follow it. An
// application's own page module imports these; it never copies them.
import { windowOf } from './query.js';
import type { PageContext, Panel, Point } from './types.js';

/** The shortest period a drag on the chart may choose. */
export const MIN_ZOOM = 300;

/**
 * The period chosen by dragging on the chart (?from=&to=, unix seconds): every section and
 * drawer reads it as its window, so "now" is its end and the range its length. A period
 * that ends in the future ends now; one shorter than 5 minutes grows to 5 minutes.
 */
export function zoomed(ctx: PageContext): PageContext {
  const from = Number(ctx.params?.from);
  const to = Number(ctx.params?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return ctx;
  const end = Math.min(to, Math.floor(ctx.now / 1000));
  const length = Math.max(MIN_ZOOM, end - from);
  // Never further back than the page's own range.
  const start = Math.max(end - length, Math.floor(ctx.now / 1000) - ctx.range);
  return { ...ctx, now: end * 1000, range: Math.max(MIN_ZOOM, end - start) };
}

/** "Right now" reads the last hour, a point a minute. */
export const NOW_RANGE = 3600;

/**
 * The window of "Right now" (1.26.3): the last hour, whatever range or dragged period the
 * chart shows, so its numbers, its sentence and the time a problem began are the current ones.
 * Read from a long chart they were as old as its last step (10 minutes at 6 hours), beside a
 * sentence about now.
 */
export function rightNow(ctx: PageContext): PageContext {
  const params = { ...ctx.params };
  delete params.from;
  delete params.to;
  return { ...ctx, range: NOW_RANGE, step: undefined, params };
}

/** Whether the page's window is "Right now"'s own: then both read the same numbers once. */
export const showsNow = (ctx: PageContext) => ctx.range === NOW_RANGE && zoomed(ctx) === ctx;

/** Six hours a minute at a time: when a problem began, past the hour "Right now" reads. */
export const history = (ctx: PageContext): PageContext => ({
  ...rightNow(ctx),
  range: 6 * 3600,
  step: 60,
});

/**
 * A counter of failures over `history`, with zeros where it has no points: its series only
 * begins with the first failure, and that is when the failures began, not an unknown time.
 */
export function pastEvents(ctx: PageContext, points: Point[]): Point[] {
  const h = history(ctx);
  const w = windowOf(h.range, h.now, h.step);
  const by = new Map(points);
  const out: Point[] = [];
  for (let t = w.start; t <= w.end; t += w.step) out.push([t, by.get(t) ?? 0]);
  return out;
}

/**
 * What a page whose sections all say "now" reads: `now` for "Right now", `d` for the sections
 * (the dragged period's when one is dragged), `ctx` the chart's window.
 */
export async function readPage<T>(
  input: PageContext,
  read: (ctx: PageContext) => Promise<T>,
  align: (ctx: PageContext) => PageContext = (c) => c,
): Promise<{ ctx: PageContext; now: T; d: T; at: PageContext }> {
  const ctx = align(zoomed(input));
  const at = align(rightNow(input));
  const dragged = zoomed(input) !== input;
  const [now, d] = await Promise.all([read(at), dragged ? read(ctx) : null]);
  return { ctx, at, now, d: d ?? now };
}

/** A tab that follows the period dragged on the page's chart (?from=&to=). */
export const zoom =
  (f: (ctx: PageContext) => Promise<Panel[]>) =>
  (ctx: PageContext): Promise<Panel[]> =>
    f(zoomed(ctx));
