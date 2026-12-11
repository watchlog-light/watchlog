// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// The history's writer, in the alert-worker process: every minute it copies the alerts that
// resolved with a likely cause into cause_history (one row each), and once an hour it drops
// rows resolved more than 30 days ago. Resolved alert rows are pruned after the alert
// retention (as short as a day), so the 30 days live here. Its first run copies the last 30
// days still in alert_states, so the history is there on the day of the upgrade.
//
// It writes only where someone can read it: Cloud (every org: Free sees a count), the demo,
// or a self-hosted install whose licence lists `pro`. Community without one writes nothing;
// a licence added later copies what alert_states still holds.
import type { EeHost } from '../../../../backend/src/ee-contract.js';
import { causeKey, readLikely } from './key.js';

export const DAYS = 30;
const DAY_MS = 86_400_000;
export const WINDOW_MS = DAYS * DAY_MS;
export const EVERY_MS = 60_000;
const PRUNE_EVERY_MS = 3_600_000;
/** Rows per insert, and inserts per run: a backfill of 10,000 alerts a minute at most. */
export const BATCH = 500;
const MAX_BATCHES = 20;
/** How far before the last complete run the next one looks again (late commits, clock skew). */
const OVERLAP_MS = 10 * 60_000;

export interface WriterState {
  /** When rows were last pruned (ms), null before the first run. */
  lastPrune: number | null;
  /**
   * When the last run that copied everything ran (ms): the next reads only alerts resolved
   * since (less OVERLAP_MS), not the whole 30 days again. Unset: the 30 days (a backfill).
   */
  copiedTo?: number;
}

/** Whether anyone on this installation can read the history (Cloud, the demo, `pro`). */
export async function writesHere(host: EeHost): Promise<boolean> {
  if (host.edition === 'cloud' || host.demoMode) return true;
  // Self-hosted: the licence covers every org on the installation; the org isn't read.
  return host.hasFeature('', 'pro');
}

interface Candidate {
  id: string;
  org_id: string;
  cluster_id: string;
  likely: unknown;
  labels: unknown;
  started_at: Date;
  resolved_at: Date;
}

/**
 * Copies one batch of resolved alerts with a likely cause, not yet copied (or copied before a
 * rejoin reopened them: ADR-268 reopens a resolved alert, which then resolves again later).
 * Returns how many it read.
 */
async function copyBatch(host: EeHost, from: number): Promise<number> {
  const db = host.systemDb;
  const sql = host.sql;
  const rows = (await db
    .selectFrom('alert_states as a')
    .leftJoin('cause_history as h', 'h.alert_id', 'a.id')
    .select([
      'a.id',
      'a.org_id',
      'a.cluster_id',
      sql`a.cause -> 'likely'`.as('likely'),
      'a.labels',
      'a.started_at',
      'a.resolved_at',
    ])
    .where('a.state', '=', 'resolved')
    .where('a.resolved_at', '>=', new Date(from))
    // Only what readLikely keeps, so a row it would skip is never read again and again.
    .where(
      sql<boolean>`jsonb_typeof(a.cause -> 'likely') = 'object'
        AND jsonb_typeof(a.cause -> 'likely' -> 'rule') = 'string'
        AND jsonb_typeof(a.cause -> 'likely' -> 'code') = 'string'
        AND jsonb_typeof(a.cause -> 'likely' -> 'headline') = 'object'
        AND a.cause -> 'likely' ->> 'rule' <> ''
        AND a.cause -> 'likely' ->> 'code' <> ''`,
    )
    .where((eb: any) =>
      eb.or([eb('h.alert_id', 'is', null), eb('h.resolved_at', '<', eb.ref('a.resolved_at'))]),
    )
    .orderBy('a.resolved_at')
    .orderBy('a.id')
    .limit(BATCH)
    .execute()) as Candidate[];
  const values = rows.flatMap((r) => {
    const likely = readLikely(r.likely);
    if (!likely) return [];
    const labels = (r.labels ?? {}) as Record<string, unknown>;
    const { key, name } = causeKey(likely, labels);
    return [
      {
        alert_id: r.id,
        org_id: r.org_id,
        cluster_id: r.cluster_id,
        rule: likely.rule,
        code: likely.code,
        cause_key: key,
        subject: likely.subject,
        name,
        headline: JSON.stringify(likely.headline),
        facts: JSON.stringify(likely.facts),
        started_at: r.started_at,
        resolved_at: r.resolved_at,
      },
    ];
  });
  if (values.length) {
    await db
      .insertInto('cause_history')
      .values(values)
      .onConflict((oc: any) =>
        oc
          .column('alert_id')
          .doUpdateSet({
            rule: sql.ref('excluded.rule'),
            code: sql.ref('excluded.code'),
            cause_key: sql.ref('excluded.cause_key'),
            subject: sql.ref('excluded.subject'),
            name: sql.ref('excluded.name'),
            headline: sql.ref('excluded.headline'),
            facts: sql.ref('excluded.facts'),
            started_at: sql.ref('excluded.started_at'),
            resolved_at: sql.ref('excluded.resolved_at'),
          })
          .where('cause_history.resolved_at', '<', sql.ref('excluded.resolved_at')),
      )
      .execute();
  }
  return rows.length;
}

/**
 * One run of the writer at `now` (ms): prunes once an hour, then copies what resolved since
 * the last run (the whole 30 days on the first). The loop calls it every minute; the tests
 * call it with their own clock.
 */
export async function runCauseHistory(
  host: EeHost,
  state: WriterState,
  now: number,
): Promise<{ copied: number; pruned: number }> {
  let pruned = 0;
  if (state.lastPrune === null || now - state.lastPrune >= PRUNE_EVERY_MS) {
    const res = await host.systemDb
      .deleteFrom('cause_history')
      .where('resolved_at', '<', new Date(now - WINDOW_MS))
      .executeTakeFirst();
    pruned = Number(res.numDeletedRows ?? 0);
    state.lastPrune = now;
  }
  if (!(await writesHere(host))) return { copied: 0, pruned };
  const from = Math.max(now - WINDOW_MS, (state.copiedTo ?? -Infinity) - OVERLAP_MS);
  let copied = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const read = await copyBatch(host, from);
    copied += read;
    if (read < BATCH) {
      state.copiedTo = now;
      break;
    }
  }
  return { copied, pruned };
}

/** Starts the minute loop (unref'd: it never keeps the process alive); returns its stop. */
export function startCauseHistory(host: EeHost, everyMs = EVERY_MS): () => void {
  const state: WriterState = { lastPrune: null };
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runCauseHistory(host, state, host.now());
      if (r.copied || r.pruned) host.log.info(r, 'cause history updated');
    } catch (err) {
      host.log.warn({ err: (err as Error).message }, 'cause history run failed');
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void tick(), 0);
  first.unref();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
