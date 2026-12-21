// SPDX-License-Identifier: AGPL-3.0-only
// The healthy "Right now" line's last problem (1.24.0, ADR-325): the newest resolved alert of
// this Application, with the headline its cause was stored with when it fired (1.19.0), how
// long ago it ended and how long it fired. Kubernetes and Server fleets alike: an Application's
// alerts are its rules' (scoped to it, or to every Application of its type, whose episodes name
// it in their labels). None kept (resolved alerts are kept for the alert retention): nothing.
import { sql } from 'kysely';
import type { HeroPanel, PageContext, Panel } from './types.js';

type Facts = Record<string, string | number | null>;

/** A stored cause's headline (StoredCause.likely.headline), when it is one. */
function headlineOf(cause: unknown): { code: string; facts: Facts } | null {
  const h = (cause as { likely?: { headline?: { code?: unknown; facts?: unknown } } } | null)
    ?.likely?.headline;
  if (!h || typeof h.code !== 'string' || !h.code) return null;
  const facts: Facts = {};
  for (const [k, v] of Object.entries((h.facts ?? {}) as Record<string, unknown>))
    if (typeof v === 'string' || typeof v === 'number' || v === null) facts[k] = v;
  return { code: h.code, facts };
}

/** Rules whose alerts are this Application's, and their episodes that are. */
export const appAlerts = (ctx: PageContext) =>
  sql<boolean>`(r.scope->>'service' = ${ctx.row.id} or (r.scope->>'serviceType' = ${ctx.row.type} and s.labels->>'service' = ${ctx.row.id}))`;

const seconds = (v: Date | string) => Math.floor(new Date(v).getTime() / 1000);

/** The newest resolved alert of this Application, or undefined. */
export async function lastProblem(ctx: PageContext): Promise<HeroPanel['last']> {
  const r = await ctx.db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .select(['s.id', 's.fired_at', 's.resolved_at', 's.cause', 'r.name'])
    .where('s.cluster_id', '=', ctx.row.cluster_id)
    .where('s.state', '=', 'resolved')
    .where('s.fired_at', 'is not', null)
    .where('s.resolved_at', 'is not', null)
    .where(appAlerts(ctx))
    .orderBy('s.resolved_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!r?.fired_at || !r.resolved_at) return undefined;
  const endedAt = seconds(r.resolved_at as Date);
  return {
    alert: r.id,
    headline: headlineOf(r.cause),
    name: r.name,
    endedAt,
    for: Math.max(0, endedAt - seconds(r.fired_at as Date)),
  };
}

/** The page's panels with the last problem on a healthy hero (the live page only). */
export async function withLastProblem(ctx: PageContext, panels: Panel[]): Promise<Panel[]> {
  const hero = panels.find((p) => p.kind === 'hero');
  if (!hero || hero.kind !== 'hero' || hero.severity !== 'ok') return panels;
  const last = await lastProblem(ctx);
  return last ? panels.map((p) => (p === hero ? { ...hero, last } : p)) : panels;
}
