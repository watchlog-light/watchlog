// SPDX-License-Identifier: AGPL-3.0-only
// The weekly summary (quiet alerts): on Mondays 09:00–09:59 UTC, one outbox row per email,
// Telegram and Slack channel that wants it, in every org with at least one quiet alert open
// (firing, done reminding). There is no org time zone, so the week and the hour are UTC.
// Critical alerts never wait for it (they never go quiet); webhooks never get it.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import type { SummaryPayload } from './render.js';
import { alertText } from './text.js';

export const SUMMARY_EVERY_MS = 5 * 60_000;
/** Monday (getUTCDay 1), 09:00–09:59 UTC. */
const SUMMARY_DAY = 1;
const SUMMARY_HOUR = 9;
const WEEK_MS = 7 * 86_400_000;
const PEOPLE_CHANNELS = ['email', 'telegram', 'slack'];
const EXPECTABLE = new Set(['egress.raw_ip', 'egress.new_destination']);
/** At most this many alerts in each list of one summary. */
const SUMMARY_MAX = 50;

/** "2026-W49": the ISO week of a time, in UTC. */
export function isoWeek(ms: number): string {
  const d = new Date(ms);
  const day = d.getUTCDay() || 7;
  // The Thursday of this week decides the year.
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 4 - day);
  const year = new Date(thursday).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1)) / WEEK_MS) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export const summaryDue = (now: number): boolean => {
  const d = new Date(now);
  return d.getUTCDay() === SUMMARY_DAY && d.getUTCHours() === SUMMARY_HOUR;
};

/** Queues this week's summaries (a no-op outside the hour, and once per week and channel). */
export async function queueWeeklySummaries(db: Database, now: number): Promise<number> {
  if (!summaryDue(now)) return 0;
  const orgs = await db
    .selectFrom('alert_states as s')
    .innerJoin('orgs as o', 'o.id', 's.org_id')
    .select(['o.id', 'o.name'])
    .where('s.state', '=', 'firing')
    .where('s.quiet_since', 'is not', null)
    .groupBy(['o.id', 'o.name'])
    .execute();
  let queued = 0;
  for (const org of orgs) {
    const channels = await db
      .selectFrom('alert_channels')
      .select('id')
      .where('org_id', '=', org.id)
      .where('type', 'in', PEOPLE_CHANNELS)
      .where('weekly_summary', '=', true)
      .execute();
    if (channels.length === 0) continue;
    const payload = await buildSummary(db, org, now);
    const dedupe = `summary:${org.id}:${isoWeek(now)}`;
    for (const ch of channels) {
      const row = await db
        .insertInto('notifications')
        .values({
          id: newId(),
          org_id: org.id,
          channel_id: ch.id,
          rule_id: null,
          cluster_id: null,
          kind: 'summary',
          payload: JSON.stringify(payload),
          dedupe_key: dedupe,
          next_attempt_at: new Date(now),
        })
        .onConflict((oc) => oc.columns(['channel_id', 'dedupe_key']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (row) queued++;
    }
  }
  return queued;
}

const iso = (t: Date | string | null) => (t === null ? null : new Date(t).toISOString());

export async function buildSummary(
  db: Database,
  org: { id: string; name: string },
  now: number,
): Promise<SummaryPayload> {
  const from = new Date(now - WEEK_MS);
  const to = new Date(now);
  const base = db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .innerJoin('clusters as c', 'c.id', 's.cluster_id')
    .where('s.org_id', '=', org.id);
  const cols = [
    's.id',
    's.severity',
    's.labels',
    's.details',
    's.fired_at',
    's.resolved_at',
    'r.id as rule_id',
    'r.rule_key',
    'r.name as rule_name',
    'r.metric',
    'c.id as cluster_id',
    'c.name as cluster_name',
    'c.kind as cluster_kind',
  ] as const;
  const [counts, messages, open, resolved] = await Promise.all([
    db
      .selectFrom('alert_states')
      .select([
        sql<string>`count(*) FILTER (WHERE fired_at >= ${from} AND fired_at < ${to})`.as('fired'),
        sql<string>`count(*) FILTER (WHERE resolved_at >= ${from} AND resolved_at < ${to})`.as(
          'resolved',
        ),
      ])
      .where('org_id', '=', org.id)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('notifications')
      .select(sql<string>`count(DISTINCT dedupe_key)`.as('n'))
      .where('org_id', '=', org.id)
      .where('kind', 'not in', ['test', 'summary'])
      .where('created_at', '>=', from)
      .where('created_at', '<', to)
      .executeTakeFirstOrThrow(),
    base
      .select([...cols])
      .where('s.state', '=', 'firing')
      .where('s.quiet_since', 'is not', null)
      .orderBy('s.fired_at')
      .limit(SUMMARY_MAX)
      .execute(),
    base
      .select([...cols])
      .where('s.state', '=', 'resolved')
      .where('s.resolved_at', '>=', from)
      .where('s.resolved_at', '<', to)
      .orderBy('s.resolved_at', 'desc')
      .limit(SUMMARY_MAX)
      .execute(),
  ]);
  type Row = (typeof open)[number];
  const text = (r: Row) =>
    alertText({
      ruleKey: r.rule_key,
      ruleName: r.rule_name,
      metric: r.metric,
      labels: r.labels as Record<string, string>,
      details: r.details as Record<string, unknown>,
      cluster: { name: r.cluster_name },
      now,
    });
  const cluster = (r: Row) => ({ id: r.cluster_id, name: r.cluster_name, kind: r.cluster_kind });
  return {
    version: 1,
    kind: 'summary',
    org,
    from: from.toISOString(),
    to: to.toISOString(),
    timeZone: 'UTC',
    fired: Number(counts.fired),
    resolved: Number(counts.resolved),
    messagesSent: Number(messages.n),
    open: open.map((r) => {
      const t = text(r);
      return {
        alertId: r.id,
        title: t.title,
        why: t.why ?? '',
        severity: r.severity as 'warning' | 'critical',
        firedAt: iso(r.fired_at) ?? from.toISOString(),
        rule: { id: r.rule_id, key: r.rule_key, name: r.rule_name },
        cluster: cluster(r),
        expectable: EXPECTABLE.has(r.rule_key ?? ''),
      };
    }),
    resolvedThisWeek: resolved.map((r) => ({
      alertId: r.id,
      title: text(r).title,
      firedAt: iso(r.fired_at) ?? from.toISOString(),
      resolvedAt: iso(r.resolved_at)!,
      cluster: cluster(r),
    })),
  };
}
