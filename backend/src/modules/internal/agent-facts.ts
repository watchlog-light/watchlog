// SPDX-License-Identifier: AGPL-3.0-only
// What only the metrics know of each agent, kept in PostgreSQL for the Cloud admin's Agents page
// (ADR-372): how many services and process groups a server runs, and its system's name. The
// worker asks a few bounded questions for all orgs together every five minutes, so the page
// never waits for VictoriaMetrics. Numbers and the system's name only: no service, group or
// label leaves a query.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import type { QuerySeries, VictoriaQueryClient } from '../../lib/victoria.js';

export const AGENT_FACTS_EVERY_MS = 5 * 60_000;
/** Days of agent_days and key_refusals kept. */
export const AGENT_DAYS_KEPT = 30;
/** Days the agent's page draws. */
export const AGENT_DAYS_SHOWN = 14;
const DAY = 86_400_000;
const WINDOW = '10m';

const LIVE = `max by (cluster_id, host) (last_over_time(watchlog_agent_series{host!=""}[${WINDOW}]))`;
const SERVICES = `count by (cluster_id, host) (max by (cluster_id, host, unit) (last_over_time(watchlog_service_state[${WINDOW}])))`;
const GROUPS = `count by (cluster_id, host) (max by (cluster_id, host, group) (last_over_time(watchlog_process_group_instances{group!="other processes"}[${WINDOW}])) > 0)`;
const SYSTEM = `max by (cluster_id, host, os) (last_over_time(watchlog_server_info[${WINDOW}]))`;

interface Log {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}
export interface AgentFactsDeps {
  systemDb: Database;
  victoria: VictoriaQueryClient;
  log: Log;
}

const keyOf = (labels: Record<string, string>, name = labels.host ?? '') =>
  `${labels.cluster_id ?? ''}|${name}`;
const value = (s: QuerySeries) => s.points[0]?.[1] ?? null;

/** Services and systems of the servers that send now; the others keep what was last known. */
export async function recordAgentFacts(deps: AgentFactsDeps, now: number): Promise<number> {
  const { systemDb, victoria, log } = deps;
  const at = now / 1000;
  const [live, services, groups, systems] = await Promise.all([
    victoria.queryEverywhere(LIVE, at),
    victoria.queryEverywhere(SERVICES, at),
    victoria.queryEverywhere(GROUPS, at),
    victoria.queryEverywhere(SYSTEM, at),
  ]);
  const facts = new Map<
    string,
    { cluster_id: string; node: string; services: number; os: string | null }
  >();
  for (let store = 0; store < live.length; store++) {
    const answers = [live[store]!, services[store]!, groups[store]!, systems[store]!];
    const failed = answers.find((a) => a.status === 'rejected');
    if (failed) {
      // Half an answer would read as "no services": this store's servers keep their last facts.
      const err = (failed as PromiseRejectedResult).reason as Error;
      log.warn({ err: err.message, store }, 'agent facts not read from a metrics store');
      continue;
    }
    const [here, units, pgs, os] = answers.map(
      (a) => (a as PromiseFulfilledResult<QuerySeries[]>).value,
    ) as [QuerySeries[], QuerySeries[], QuerySeries[], QuerySeries[]];
    for (const s of here) {
      if (!s.labels.cluster_id || !s.labels.host) continue;
      const k = keyOf(s.labels);
      if (!facts.has(k)) {
        facts.set(k, {
          cluster_id: s.labels.cluster_id,
          node: s.labels.host,
          services: 0,
          os: null,
        });
      }
    }
    for (const s of [...units, ...pgs]) {
      const f = facts.get(keyOf(s.labels));
      if (f) f.services += value(s) ?? 0;
    }
    for (const s of os) {
      const f = facts.get(keyOf(s.labels));
      if (f && s.labels.os) f.os = s.labels.os.slice(0, 120);
    }
  }
  if (!facts.size) return 0;
  const body = JSON.stringify([...facts.values()]);
  await sql`
    INSERT INTO agent_facts (org_id, cluster_id, node, services, os, updated_at)
    SELECT c.org_id, c.id, x.node, x.services, x.os, ${new Date(now)}
      FROM jsonb_to_recordset(${body}::jsonb) AS x(cluster_id text, node text, services integer,
                                                   os text)
      JOIN clusters c ON c.id::text = x.cluster_id
     ORDER BY c.id, x.node
    ON CONFLICT (cluster_id, node) DO UPDATE SET
      services = excluded.services, os = coalesce(excluded.os, agent_facts.os),
      updated_at = excluded.updated_at`.execute(systemDb);
  return facts.size;
}

/**
 * The days before this WatchLog counted them, once: one series per agent holds how many series
 * it sent each time, and its sum over a day is how much it sent. Only as far back as a plan
 * keeps metrics; a day nothing is known of has no row, and the page says so.
 */
export async function fillEarlierDays(deps: AgentFactsDeps, now: number): Promise<number> {
  const { systemDb, victoria, log } = deps;
  const today = Math.floor(now / DAY) * DAY;
  const earlier = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM agent_days WHERE day < ${new Date(today).toISOString().slice(0, 10)}::date
       LIMIT 1) x`.execute(systemDb);
  if (earlier.rows[0]!.n > 0) return 0;
  let rows = 0;
  for (let back = 1; back < AGENT_DAYS_SHOWN; back++) {
    const day = new Date(today - back * DAY).toISOString().slice(0, 10);
    const answers = await victoria.queryEverywhere(
      'sum by (cluster_id, node, host) (sum_over_time(watchlog_agent_series[1d]))',
      (today - (back - 1) * DAY) / 1000,
    );
    const sums = new Map<string, { cluster_id: string; node: string; samples: number }>();
    for (const a of answers) {
      if (a.status === 'rejected') {
        log.warn({ err: (a.reason as Error).message, day }, 'an earlier day was not read');
        continue;
      }
      for (const s of a.value) {
        const v = value(s);
        if (!s.labels.cluster_id || !v) continue;
        // A cluster-agent names no machine.
        const node = s.labels.host || s.labels.node || 'cluster-agent';
        const k = keyOf(s.labels, node);
        const mine = sums.get(k);
        if (mine) mine.samples += Math.round(v);
        else sums.set(k, { cluster_id: s.labels.cluster_id, node, samples: Math.round(v) });
      }
    }
    if (!sums.size) continue;
    const r = await sql`
      INSERT INTO agent_days (org_id, cluster_id, node, day, samples)
      SELECT c.org_id, c.id, x.node, ${day}::date, x.samples
        FROM jsonb_to_recordset(${JSON.stringify([...sums.values()])}::jsonb)
               AS x(cluster_id text, node text, samples bigint)
        JOIN clusters c ON c.id::text = x.cluster_id
      ON CONFLICT DO NOTHING`.execute(systemDb);
    rows += Number(r.numAffectedRows ?? 0);
  }
  return rows;
}

/** Days past the 30 kept, of both tables. */
export async function pruneAgentDays(systemDb: Database, now: number): Promise<number> {
  const before = new Date(now - AGENT_DAYS_KEPT * DAY).toISOString().slice(0, 10);
  const a = await sql`DELETE FROM agent_days WHERE day < ${before}::date`.execute(systemDb);
  const b = await sql`DELETE FROM key_refusals WHERE day < ${before}::date`.execute(systemDb);
  const c = await sql`
    DELETE FROM agent_addresses WHERE seen_at < ${new Date(now - AGENT_DAYS_KEPT * DAY)}`.execute(
    systemDb,
  );
  return [a, b, c].reduce((n, r) => n + Number(r.numAffectedRows ?? 0), 0);
}

/** The worker's task: the facts, the earlier days once, and what is past its days. */
export function agentFactsTask(deps: AgentFactsDeps): (now: number) => Promise<void> {
  let filled = false;
  let prunedOn = '';
  return async (now) => {
    await recordAgentFacts(deps, now);
    if (!filled) {
      const rows = await fillEarlierDays(deps, now);
      filled = true;
      if (rows) deps.log.info({ rows }, "agents' earlier days filled from the metrics");
    }
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== prunedOn) {
      await pruneAgentDays(deps.systemDb, now);
      prunedOn = day;
    }
  };
}
