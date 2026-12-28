// SPDX-License-Identifier: AGPL-3.0-only
// Cloud's retention of what happened (ADR-346): metrics go with their store's tier, and this is
// the rest of the monitoring data. An org's Kubernetes events, change markers, network events,
// objects that no longer exist and Security findings that ended go after its plan's days (Free 3,
// Pro 30). Community has no plan: its events follow WATCHLOG_EVENTS_RETENTION_DAYS, its ended
// findings go after 30 days (modules/security/task.ts), and nothing else is deleted here.
//
// Kept longer on purpose: a scheduled job's last runs (30 days on every plan, because whether a
// weekly job is late depends on them), and alerts (90 days after they are resolved).
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import type { Entitlement } from '../entitlements/plans.js';

const DAY = 86_400_000;
export const RETENTION_EVERY_MS = 60 * 60_000;

/** The history tables and the time each row is of. */
const HISTORY: readonly [table: string, at: string][] = [
  ['k8s_events', 'last_ts'],
  ['change_markers', 'ts'],
  ['network_events', 'at'],
  ['objects', 'deleted_at'],
  ['security_findings', 'ended_at'],
];

/**
 * What is past its days. Data written before a change of plan keeps the days it was written
 * with, as in the metrics store (placementOf), so a downgrade deletes nothing at once.
 */
export function pastRetention(
  e: Pick<Entitlement, 'retentionDays' | 'previousRetentionDays' | 'retentionChangedAt'>,
  nowMs: number,
): { before: Date; since: Date | null; orBefore: Date | null } {
  const before = new Date(nowMs - e.retentionDays * DAY);
  const longer =
    e.previousRetentionDays !== null &&
    e.retentionChangedAt !== null &&
    e.previousRetentionDays > e.retentionDays;
  return longer
    ? {
        before,
        since: e.retentionChangedAt,
        orBefore: new Date(nowMs - e.previousRetentionDays! * DAY),
      }
    : { before, since: null, orBefore: null };
}

export async function pruneHistory(
  deps: {
    systemDb: Database;
    entitlements: { get(orgId: string): Promise<Entitlement> };
    log: { warn: (o: object, m: string) => void };
  },
  nowMs: number,
): Promise<Record<string, number>> {
  const { systemDb } = deps;
  const gone: Record<string, number> = {};
  const there = await sql<{ t: string }>`
    SELECT c.relname AS t FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname = ANY(${HISTORY.map(([t]) => t)}::text[])`.execute(systemDb);
  const tables = HISTORY.filter(([t]) => there.rows.some((r) => r.t === t));
  for (const { id: orgId } of await systemDb.selectFrom('orgs').select('id').execute()) {
    try {
      const past = pastRetention(await deps.entitlements.get(orgId), nowMs);
      for (const [table, column] of tables) {
        const at = sql.ref(column);
        const old = past.since
          ? sql`(${at} < ${past.before} AND ${at} >= ${past.since}) OR ${at} < ${past.orBefore}`
          : sql`${at} < ${past.before}`;
        const r = await sql`DELETE FROM ${sql.table(table)}
          WHERE org_id = ${orgId} AND (${old})`.execute(systemDb);
        const n = Number(r.numAffectedRows ?? 0n);
        if (n) gone[table] = (gone[table] ?? 0) + n;
      }
    } catch (err) {
      deps.log.warn(
        { orgId, err: (err as Error).message.slice(0, 200) },
        'history past its retention not deleted',
      );
    }
  }
  return gone;
}
