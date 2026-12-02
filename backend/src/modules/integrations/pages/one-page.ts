// SPDX-License-Identifier: AGPL-3.0-only
// What every application page on one scroll shares (1.6, ADR-252; one definition per
// application since 1.7, docs/dev/application-page.md): the period dragged on the chart that
// every section and drawer follows, and the wrapper that makes a tab follow it. An
// application's own page module imports these; it never copies them.
import type { PageContext, Panel } from './types.js';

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

/** A tab that follows the period dragged on the page's chart (?from=&to=). */
export const zoom =
  (f: (ctx: PageContext) => Promise<Panel[]>) =>
  (ctx: PageContext): Promise<Panel[]> =>
    f(zoomed(ctx));
