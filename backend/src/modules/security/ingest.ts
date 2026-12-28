// SPDX-License-Identifier: AGPL-3.0-only
// Storing the agents' Security reports (SPEC §4.20): the last one of each server or node, who
// was turned away there, and the cluster agent's. The worker's task reads them (task.ts);
// nothing is judged here.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { ProblemSchema } from '../auth/schemas.js';
import { agentList } from './holes.js';
import type { ListsSource } from './lists/current.js';
import { kept, keptTries, type ClusterReport, type MachineReport, type Tries } from './report.js';

/** How long a visit from the internet counts (a port is "reached"). */
export const VISIT_DAYS = 7;
const DAY_S = 86_400;
const HOUR_S = 3600;

/**
 * What is kept of a port between reports: the newest hour a public address connected to it, how
 * it was bound, and when that changed. A visit from before a port was closed says nothing about
 * it now.
 */
export interface PortVisits {
  at?: number;
  as: string;
  since?: number;
}

/** The ports' visits after a report; what is older than 7 days goes, and ports that are gone. */
export function mergeVisits(
  before: Record<string, PortVisits>,
  ports: MachineReport['ports'],
  now: Date,
): Record<string, PortVisits> {
  const nowS = Math.floor(now.getTime() / 1000);
  const out: Record<string, PortVisits> = {};
  for (const p of ports ?? []) {
    const as = p.shut ? `${p.bound} shut` : p.bound;
    const last = before[String(p.port)];
    const since = last && last.as !== as ? nowS : last?.since;
    // A clock that is ahead can't keep a visit for ever.
    const at = Math.min(Math.max(p.publicAt ?? 0, last?.at ?? 0), nowS);
    // The hour of the change counts as before it: visits are only known to the hour.
    const counts = at > nowS - VISIT_DAYS * DAY_S && (!since || at >= hour(since) + HOUR_S);
    out[String(p.port)] = { as, ...(counts ? { at } : {}), ...(since ? { since } : {}) };
  }
  return out;
}

const hour = (s: number) => s - (s % HOUR_S);

/** Stores one machine's report over its last one. */
export async function storeMachineReport(
  db: Database,
  clusterId: string,
  orgId: string,
  body: MachineReport,
  now = new Date(),
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const last = await trx
      .selectFrom('security_reports')
      .select('visits')
      .where('cluster_id', '=', clusterId)
      .where('node', '=', body.node)
      .forUpdate()
      .executeTakeFirst();
    const visits = mergeVisits(
      (last?.visits ?? {}) as unknown as Record<string, PortVisits>,
      body.ports,
      now,
    );
    await store(trx, clusterId, orgId, body.node, kept(body), visits, now);
  });
}

/** Stores the cluster agent's report over its last one. */
export async function storeClusterReport(
  db: Database,
  clusterId: string,
  orgId: string,
  body: ClusterReport,
  now = new Date(),
): Promise<void> {
  await store(db, clusterId, orgId, '', kept(body), {}, now);
}

/** Stores who was turned away on one machine, over what was known of it. */
export async function storeTries(
  db: Database,
  clusterId: string,
  orgId: string,
  body: Tries,
  now = new Date(),
): Promise<void> {
  await db
    .insertInto('security_tries')
    .values({
      org_id: orgId,
      cluster_id: clusterId,
      node: body.node,
      report: sql`${JSON.stringify(keptTries(body))}::jsonb`,
      received_at: now,
    })
    .onConflict((oc) =>
      oc.columns(['cluster_id', 'node']).doUpdateSet((eb) => ({
        report: eb.ref('excluded.report'),
        received_at: eb.ref('excluded.received_at'),
      })),
    )
    .execute();
}

/** Turned on again: what was learned before starts anew with this report. */
const wasOff = sql`security_reports.report->>'off' = 'true'`;
/** When a part was looked at first. */
const firstTime = (column: 'logins_at' | 'changes_at') =>
  sql<Date | null>`CASE WHEN ${wasOff} THEN excluded.${sql.ref(column)}
    ELSE COALESCE(security_reports.${sql.ref(column)}, excluded.${sql.ref(column)}) END`;

async function store(
  db: Database,
  clusterId: string,
  orgId: string,
  node: string,
  report: Record<string, unknown>,
  visits: Record<string, PortVisits>,
  now: Date,
) {
  const looked = (report.looked ?? {}) as Record<string, string>;
  await db
    .insertInto('security_reports')
    .values({
      org_id: orgId,
      cluster_id: clusterId,
      node,
      report: sql`${JSON.stringify(report)}::jsonb`,
      visits: sql`${JSON.stringify(visits)}::jsonb`,
      first_at: now,
      received_at: now,
      logins_at: looked.logins === 'ok' ? now : null,
      changes_at: looked.users || looked.cronjobs ? now : null,
    })
    .onConflict((oc) =>
      oc.columns(['cluster_id', 'node']).doUpdateSet((eb) => ({
        report: eb.ref('excluded.report'),
        visits: eb.ref('excluded.visits'),
        first_at: sql<Date>`CASE WHEN ${wasOff} THEN excluded.first_at ELSE security_reports.first_at END`,
        logins_at: firstTime('logins_at'),
        changes_at: firstTime('changes_at'),
        received_at: eb.ref('excluded.received_at'),
      })),
    )
    .execute();
}

/**
 * `GET /ingest/v1/security-list?os=&version=`: the fixed versions of packages with holes
 * attackers use, for one distribution release; the agent compares on its machine, so what is
 * installed there is never sent. 404 when there is no list for that release.
 */
export function registerSecurityListIngest(app: FastifyInstance, lists: ListsSource): void {
  app.get<{ Querystring: { os: string; version: string } }>(
    '/security-list',
    {
      schema: {
        summary: 'Fixed versions of the packages with holes attackers use, for the agents',
        tags: ['ingest'],
        hide: true,
        querystring: Type.Object({
          os: Type.String({ maxLength: 64 }),
          version: Type.String({ maxLength: 64 }),
        }),
        response: {
          200: Type.Unknown(),
          304: Type.Null(),
          401: ProblemSchema,
          404: Type.Null(),
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const all = await lists.current();
      const body = all && agentList(all, request.query.os, request.query.version);
      if (!body) return reply.code(404).send(null);
      const tag = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
      const known = (request.headers['if-none-match'] ?? '').replace(/^W\/|"/g, '');
      reply.header('etag', `"${tag}"`).header('cache-control', 'no-store');
      if (known === tag) return reply.code(304).send(null);
      return reply.send(body);
    },
  );
}
