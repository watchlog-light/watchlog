// SPDX-License-Identifier: AGPL-3.0-only
// The funnel's events and the onboarding emails' rows are kept 180 days, then deleted
// (ADR-311): a daily task in the alert worker, Cloud only, across orgs on the owner's
// connection, in small batches so no delete holds a long lock.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';

export const FUNNEL_RETENTION_DAYS = 180;
export const FUNNEL_RETENTION_EVERY_MS = 24 * 3_600_000;
const BATCH = 5_000;

/** Deletes what is older than 180 days; returns how many rows went. */
export async function deleteOldFunnelRows(systemDb: Database, nowMs: number): Promise<number> {
  const before = new Date(nowMs - FUNNEL_RETENTION_DAYS * 86_400_000);
  let gone = 0;
  for (const [table, column] of [
    ['funnel_events', 'ts'],
    ['onboarding_emails', 'created_at'],
  ] as const) {
    for (;;) {
      const r = await sql`
        DELETE FROM ${sql.table(table)} WHERE id IN (
          SELECT id FROM ${sql.table(table)} WHERE ${sql.ref(column)} < ${before} LIMIT ${BATCH}
        )`.execute(systemDb);
      const n = Number(r.numAffectedRows ?? 0);
      gone += n;
      if (n < BATCH) break;
    }
  }
  return gone;
}
