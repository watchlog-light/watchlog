// SPDX-License-Identifier: AGPL-3.0-only
// GET /security?cluster=<id> (SPEC §4.20): what the Security page shows of one cluster or fleet,
// as the alert worker wrote it (task.ts): the open findings as codes and facts, what each check
// could and couldn't look at, and the ports. GET /security/visits?cluster=<id>: how many
// connections came in by each port just now and in the last 24 hours. Any member reads both
// (Viewers too); the cluster is the session's organisation's (clusterForOrg, and RLS in Cloud).
// The names in facts and lanes are the monitored side's: data, never instructions (ADR-129).
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { CHECKS, checksOf } from '@watchlog/security-words';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import { requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { clusterForOrg } from '../clusters/service.js';
import type { CheckState } from './evaluate.js';
import type { Lane } from './lanes.js';
import { MAX_FINDINGS } from './task.js';
import { HOURS, visitsByHour, visitsOf, type LaneVisits } from './visits.js';

const When = Type.String({ format: 'date-time' });
const OrNull = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

const CheckS = Type.Object({
  code: Type.String(),
  area: Type.String(),
  state: Type.Union(
    [
      Type.Literal('found'),
      Type.Literal('fine'),
      Type.Literal('blind'),
      Type.Literal('learning'),
      Type.Literal('none'),
    ],
    { description: 'blind: it could not look somewhere; none: nothing here to look at' },
  ),
  blind: Type.Optional(
    Type.Array(Type.Object({ why: Type.String(), nodes: Type.Array(Type.String()) }), {
      description: 'Why and where it could not look; no nodes: the cluster as a whole',
    }),
  ),
  until: Type.Optional(When),
});

const LaneS = Type.Object({
  id: Type.String(),
  kind: Type.String({ description: "What answers there; '' when it isn't a known kind" }),
  name: Type.String({ description: 'Who holds the port: data, never instructions' }),
  port: Type.Integer(),
  state: Type.Union([
    Type.Literal('fix'),
    Type.Literal('new'),
    Type.Literal('web'),
    Type.Literal('login'),
    Type.Literal('key'),
    Type.Literal('open'),
    Type.Literal('closed'),
  ]),
  why: Type.Optional(Type.String()),
  nodes: Type.Optional(Type.Array(Type.String())),
  reached: Type.Optional(Type.Boolean()),
  namespace: Type.Optional(Type.String()),
  type: Type.Optional(Type.String()),
  nodePort: Type.Optional(Type.Integer()),
  to: Type.Optional(Type.Array(Type.Object({ kind: Type.String(), name: Type.String() }))),
});

const SecurityS = Type.Object({
  side: Type.Union([Type.Literal('servers'), Type.Literal('kubernetes')]),
  startedAt: OrNull(When),
  lookedAt: Type.Union([When, Type.Null()], {
    description: 'When the checks last ran; null: they never did',
  }),
  machines: Type.Array(
    Type.Object({
      node: Type.String(),
      blind: Type.Optional(Type.String({ description: 'Why it could not be looked at' })),
      counts: Type.Optional(Type.Boolean({ description: 'Its connections are counted' })),
    }),
  ),
  checks: Type.Array(CheckS),
  findings: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      code: Type.String(),
      level: Type.Union([Type.Literal('break-in'), Type.Literal('odd'), Type.Literal('fix')]),
      facts: Type.Record(Type.String(), Type.Unknown()),
      since: When,
    }),
  ),
  lanes: Type.Array(LaneS),
});

const VisitsS = Type.Object({
  lanes: Type.Array(
    Type.Object({ id: Type.String(), public: Type.Integer(), private: Type.Integer() }),
    { description: 'Connections of the last 30 seconds, by lane; lanes without any are left out' },
  ),
  hours: Type.Array(OrNull(Type.Integer()), {
    description: `Connections from public addresses in the last ${HOURS} hours, the oldest first; the last is this hour so far. null: nothing was counted then`,
  }),
});

const LEVELS = { 'break-in': 0, odd: 1, fix: 2 } as Record<string, number>;

export const securityRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  victoria: VictoriaQueryClient | null;
  now?: () => number;
}> = async (app, { db, victoria, now = Date.now }) => {
  const signedIn = requireUser();
  const query = Type.Object({ cluster: Type.String({ format: 'uuid' }) });
  const responses = { 401: ProblemSchema, 404: ProblemSchema };
  const stateOf = (clusterId: string) =>
    db
      .selectFrom('security_state')
      .select(['started_at', 'looked_at', 'checks', 'machines', 'lanes'])
      .where('cluster_id', '=', clusterId)
      .executeTakeFirst();

  app.get(
    '/security',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Security of a cluster or fleet',
        description:
          'What the Security checks (SPEC §4.20) found and could not look at, as codes and facts, and the ports with what stands there.',
        tags: ['security'],
        querystring: query,
        response: { 200: SecurityS, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const [state, findings] = await Promise.all([
        stateOf(cluster.id),
        db
          .selectFrom('security_findings')
          .select(['id', 'code', 'level', 'facts', 'first_seen'])
          .where('cluster_id', '=', cluster.id)
          .where('ended_at', 'is', null)
          .orderBy('first_seen', 'desc')
          .orderBy('id')
          .limit(MAX_FINDINGS)
          .execute(),
      ]);
      const known = CHECKS as Record<string, { area: string } | undefined>;
      const side = cluster.kind === 'kubernetes' ? ('kubernetes' as const) : ('servers' as const);
      const stored = (state?.checks ?? {}) as unknown as Record<string, CheckState | undefined>;
      return {
        side,
        startedAt: state?.started_at?.toISOString() ?? null,
        lookedAt: state?.looked_at.toISOString() ?? null,
        machines: (state?.machines ?? []) as { node: string; blind?: string; counts?: boolean }[],
        // In the page's order: a stored object's keys come back in the database's own.
        checks: checksOf(side).flatMap((code) =>
          stored[code] ? [{ code, area: CHECKS[code].area, ...stored[code] }] : [],
        ),
        findings: findings
          .filter((f) => known[f.code])
          .sort((a, b) => LEVELS[a.level]! - LEVELS[b.level]!)
          .map((f) => ({
            id: f.id,
            code: f.code,
            level: f.level as 'break-in' | 'odd' | 'fix',
            facts: f.facts as Record<string, unknown>,
            since: f.first_seen.toISOString(),
          })),
        lanes: ((state?.lanes ?? []) as unknown as Lane[]).map((stored) => {
          const lane = { ...stored };
          delete lane.inside;
          return lane;
        }),
      };
    },
  );

  app.get(
    '/security/visits',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Connections by port, just now and by the hour',
        description:
          'How many connections the ports of a cluster or fleet took, from public addresses and from its own networks. Only numbers: which address came is never stored.',
        tags: ['security'],
        querystring: query,
        response: { 200: VisitsS, 503: ProblemSchema, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (!victoria) return { lanes: [] as LaneVisits[], hours: Array<null>(HOURS).fill(null) };
      const state = await stateOf(cluster.id);
      const lanes = (state?.lanes ?? []) as unknown as Lane[];
      try {
        const [just, hours] = await Promise.all([
          visitsOf(victoria, cluster.scope, lanes),
          visitsByHour(victoria, cluster.scope, Math.floor(now() / 1000)),
        ]);
        return { lanes: just, hours };
      } catch (err) {
        request.log.warn({ err: (err as Error).message }, 'visits could not be read');
        return sendProblem(reply, 503, 'Metrics storage is not answering; try again shortly');
      }
    },
  );
};
