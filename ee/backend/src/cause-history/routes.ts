// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// GET /api/v1/cause-history?cluster=<id>: "Has this happened before?" for a cluster or a
// server fleet. The occurrences of the last 30 days are the resolved alerts the writer copied
// plus the alerts firing now with a likely cause, each keyed by causeKey; a cause came back
// when it has two or more. Pro (Cloud's Pro plan, the demo's org, a licence with `pro`) gets
// the causes; Cloud Free gets only how many came back; self-hosted without `pro` gets what
// host.requireFeature answers (404, or 403 when the licence ended), as if the route weren't
// there.
import type {
  EeDb,
  EeHost,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from '../../../../backend/src/ee-contract.js';
import { causeKey, cleanFacts, readLikely, type Facts } from './key.js';
import { DAYS, WINDOW_MS } from './writer.js';

export const FEATURE = 'pro';
/** The most causes listed, and the most starts sent per cause. */
export const MAX_CAUSES = 20;
export const MAX_TIMES = 60;

type Req = FastifyRequest & { user: { org: { id: string } } | null };

/** RFC 9457, as the core's sendProblem. */
const problem = (reply: FastifyReply, status: number, detail: string) =>
  reply
    .code(status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title: 'Not Found', status, detail, instance: reply.request.url });

const FactsSchema = {
  type: 'object',
  description: "The sentence's values, as GET /causes gives them",
  additionalProperties: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] },
};

const CauseRowSchema = {
  type: 'object',
  required: [
    'key',
    'rule',
    'code',
    'facts',
    'headline',
    'subject',
    'name',
    'count',
    'lastAt',
    'times',
    'open',
  ],
  properties: {
    key: { type: 'string', description: 'What makes two occurrences one cause: rule|name|target' },
    rule: { type: 'string', description: 'The catalog rule (ADR-150), e.g. oom_limit' },
    code: { type: 'string' },
    facts: FactsSchema,
    headline: {
      type: 'object',
      required: ['code', 'facts'],
      properties: { code: { type: 'string' }, facts: FactsSchema },
    },
    subject: {
      type: 'string',
      description: 'GET /causes?cluster=…&subject=<this>, as the newest occurrence had it',
    },
    name: { type: 'string', description: 'The object the cause is about (workload, container…)' },
    count: { type: 'integer', minimum: 2, description: 'Occurrences in the last `days` days' },
    lastAt: { type: 'string', description: "The newest occurrence's start (ISO 8601)" },
    times: {
      type: 'array',
      items: { type: 'string' },
      maxItems: MAX_TIMES,
      description: 'Starts of the occurrences, oldest first, the newest 60 at most',
    },
    open: { type: 'boolean', description: 'One occurrence is firing now' },
  },
};

const CauseHistorySchema = {
  type: 'object',
  required: ['access', 'days', 'recurring'],
  properties: {
    access: {
      type: 'string',
      enum: ['pro', 'locked'],
      description: 'pro: the causes are listed; locked (Cloud without Pro): only the count',
    },
    days: { type: 'integer', description: 'The window, in days' },
    recurring: { type: 'integer', description: 'How many causes came back (2+ occurrences)' },
    causes: {
      type: 'array',
      maxItems: MAX_CAUSES,
      items: CauseRowSchema,
      description: 'Pro only: by count, then the newest first',
    },
  },
};

const ProblemSchema = {
  type: 'object',
  required: ['type', 'title', 'status'],
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    instance: { type: 'string' },
    code: { type: 'string' },
  },
};

export interface CauseRow {
  key: string;
  rule: string;
  code: string;
  facts: Facts;
  headline: { code: string; facts: Facts };
  subject: string;
  name: string;
  count: number;
  lastAt: string;
  times: string[];
  open: boolean;
}

interface Newest {
  rule: string;
  code: string;
  facts: Facts;
  headline: { code: string; facts: Facts };
  subject: string;
  name: string;
  at: number;
}

interface Acc {
  count: number;
  times: number[];
  open: boolean;
  newest: Newest;
}

const ms = (d: Date | string) => new Date(d).getTime();

/** The cluster's causes over the last 30 days, every key (count 1 included). */
export async function occurrences(
  db: EeDb,
  sql: EeHost['sql'],
  orgId: string,
  clusterId: string,
  now: number,
): Promise<Map<string, Acc>> {
  const firing = (await db
    .selectFrom('alert_states')
    .select(['id', sql`cause -> 'likely'`.as('likely'), 'labels', 'started_at'])
    .where('org_id', '=', orgId)
    .where('cluster_id', '=', clusterId)
    .where('state', '=', 'firing')
    .where(sql<boolean>`jsonb_typeof(cause -> 'likely') = 'object'`)
    .execute()) as { id: string; likely: unknown; labels: unknown; started_at: Date }[];
  const open = firing.flatMap((r) => {
    const likely = readLikely(r.likely);
    if (!likely) return [];
    const { key, name } = causeKey(likely, (r.labels ?? {}) as Record<string, unknown>);
    return [{ id: r.id, key, name, likely, at: ms(r.started_at) }];
  });
  // An alert a rejoin reopened (ADR-268) is firing again: counted once, as open.
  const openIds = open.map((o) => o.id);
  const since = new Date(now - WINDOW_MS);
  const past = await sql<{
    cause_key: string;
    n: number;
    times: Date[];
    rule: string;
    code: string;
    facts: unknown;
    headline: unknown;
    subject: string;
    name: string;
    started_at: Date;
  }>`
    WITH h AS (
      SELECT * FROM cause_history
       WHERE org_id = ${orgId} AND cluster_id = ${clusterId} AND resolved_at >= ${since}
         AND NOT (alert_id = ANY(${openIds}::uuid[]))
    ), k AS (
      SELECT cause_key, count(*)::int AS n,
             (array_agg(started_at ORDER BY started_at DESC))[1:${sql.lit(MAX_TIMES)}] AS times
        FROM h GROUP BY cause_key
    )
    SELECT k.cause_key, k.n, k.times, l.rule, l.code, l.facts, l.headline, l.subject, l.name,
           l.started_at
      FROM k CROSS JOIN LATERAL (
        SELECT * FROM h WHERE h.cause_key = k.cause_key
         ORDER BY h.started_at DESC, h.alert_id LIMIT 1
      ) l`.execute(db);

  const byKey = new Map<string, Acc>();
  for (const r of past.rows) {
    const head = (r.headline ?? {}) as { code?: unknown; facts?: unknown };
    byKey.set(r.cause_key, {
      count: r.n,
      times: (r.times ?? []).map(ms),
      open: false,
      newest: {
        rule: r.rule,
        code: r.code,
        facts: cleanFacts(r.facts),
        headline: {
          code: typeof head.code === 'string' ? head.code : '',
          facts: cleanFacts(head.facts),
        },
        subject: r.subject,
        name: r.name,
        at: ms(r.started_at),
      },
    });
  }
  for (const o of open) {
    const newest: Newest = { ...o.likely, name: o.name, at: o.at };
    const acc = byKey.get(o.key);
    if (!acc) {
      byKey.set(o.key, { count: 1, times: [o.at], open: true, newest });
      continue;
    }
    acc.count++;
    acc.times.push(o.at);
    acc.open = true;
    if (o.at >= acc.newest.at) acc.newest = newest;
  }
  return byKey;
}

/** The causes that came back, by count then the newest first, MAX_CAUSES at most. */
export function recurringRows(byKey: Map<string, Acc>): CauseRow[] {
  const rows: CauseRow[] = [];
  for (const [key, a] of byKey) {
    if (a.count < 2) continue;
    const times = [...a.times].sort((x, y) => x - y).slice(-MAX_TIMES);
    const { at, ...n } = a.newest;
    rows.push({
      key,
      rule: n.rule,
      code: n.code,
      facts: n.facts,
      headline: n.headline,
      subject: n.subject,
      name: n.name,
      count: a.count,
      lastAt: new Date(Math.max(at, ...times)).toISOString(),
      times: times.map((t) => new Date(t).toISOString()),
      open: a.open,
    });
  }
  rows.sort((x, y) => y.count - x.count || Date.parse(y.lastAt) - Date.parse(x.lastAt));
  return rows.slice(0, MAX_CAUSES);
}

export function registerCauseHistoryRoutes(api: FastifyInstance, host: EeHost): void {
  api.get(
    '/cause-history',
    {
      preHandler: [host.requireUser()],
      schema: {
        summary: 'Probable causes that came back in a cluster or fleet (last 30 days)',
        description:
          'The likely causes of resolved and firing alerts over the last 30 days, grouped by rule and object; listed with Pro, counted only in Cloud without it.',
        tags: ['causes'],
        querystring: {
          type: 'object',
          required: ['cluster'],
          properties: {
            cluster: {
              type: 'string',
              format: 'uuid',
              description: 'The cluster or server fleet id',
            },
          },
        },
        response: {
          200: CauseHistorySchema,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = (request as Req).user!.org.id;
      let pro = await host.hasFeature(orgId, FEATURE);
      if (!pro && host.edition !== 'cloud') {
        // Self-hosted without `pro`: the feature gate's own answer (404 as if absent, or 403
        // license-ended). It lets the request on only if a key arrived in between.
        const refused = await host.requireFeature(FEATURE)(request, reply);
        if (refused) return refused;
        pro = true;
      }
      const { cluster } = request.query as { cluster: string };
      const found = await host.db
        .selectFrom('clusters')
        .select('id')
        .where('id', '=', cluster)
        .where('org_id', '=', orgId)
        .executeTakeFirst();
      if (!found) return problem(reply, 404, 'Cluster not found');
      const byKey = await occurrences(host.db, host.sql, orgId, cluster, host.now());
      let recurring = 0;
      for (const a of byKey.values()) if (a.count >= 2) recurring++;
      // Without Pro, only the count: no row, name or sentence leaves the server.
      if (!pro) return { access: 'locked', days: DAYS, recurring };
      return { access: 'pro', days: DAYS, recurring, causes: recurringRows(byKey) };
    },
  );
}
