// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// GET /api/v1/cause-history?cluster=<id>: "Has this happened before?" for a cluster or a
// server fleet, or for every one of them without `cluster` (ADR-334). The occurrences of the
// last 30 days are the resolved alerts the writer copied plus the alerts firing now with a
// likely cause, each keyed by causeKey, per cluster. Every cause is listed, one that happened
// once included: the Problems page shows an open cause's days in its card, and those not open
// now under "Solved, last 30 days". A cause came back when it has two or more. Pro (Cloud's Pro plan, the demo's org, a licence with `pro`) gets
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
/** The most causes not open now that are listed (every open one is). */
export const MAX_CAUSES = 100;
const DAY_MS = 86_400_000;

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
    'days',
    'lastAt',
    'solvedAt',
    'open',
    'clusterId',
    'alertId',
    'openAlertIds',
    'labels',
    'ruleKey',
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
    count: { type: 'integer', minimum: 1, description: 'Occurrences in the last `days` days' },
    days: {
      type: 'array',
      items: { type: 'integer' },
      minItems: DAYS,
      maxItems: DAYS,
      description: 'How many began on each of the last 30 days (24 hours each), oldest first',
    },
    lastAt: { type: 'string', description: "The newest occurrence's start (ISO 8601)" },
    solvedAt: {
      type: ['string', 'null'],
      description: 'When the newest occurrence resolved; null while one is firing',
    },
    open: { type: 'boolean', description: 'One occurrence is firing now' },
    clusterId: { type: 'string', description: 'The cluster or server fleet it is in' },
    alertId: {
      type: ['string', 'null'],
      description: "The newest occurrence's alert; null once alert history no longer keeps it",
    },
    openAlertIds: {
      type: 'array',
      items: { type: 'string' },
      description: 'The alerts firing now with this cause',
    },
    labels: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: "That alert's labels, while it is kept",
    },
    ruleKey: {
      type: ['string', 'null'],
      description: "That alert's rule (a default rule's key), while it is kept",
    },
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
      items: CauseRowSchema,
      description:
        'Pro only: by count, then the newest first; every cause open now, and at most 100 others',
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
  days: number[];
  lastAt: string;
  solvedAt: string | null;
  open: boolean;
  clusterId: string;
  alertId: string | null;
  openAlertIds: string[];
  labels: Record<string, string>;
  ruleKey: string | null;
}

interface Newest {
  rule: string;
  code: string;
  facts: Facts;
  headline: { code: string; facts: Facts };
  subject: string;
  name: string;
  at: number;
  solvedAt: number | null;
  alertId: string | null;
  labels: Record<string, string>;
  ruleKey: string | null;
}

interface Acc {
  key: string;
  clusterId: string;
  count: number;
  /** Occurrences per day, 0 the oldest of the 30. */
  days: number[];
  openAlertIds: string[];
  newest: Newest;
}

const ms = (d: Date | string) => new Date(d).getTime();
/** The day a start falls on, 0 to 29; one that began earlier and ended inside counts on the first. */
const dayOf = (at: number, now: number) =>
  Math.min(DAYS - 1, Math.max(0, DAYS - 1 - Math.floor((now - at) / DAY_MS)));

function labelsOf(v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null) return {};
  return Object.fromEntries(
    Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
}

/**
 * The causes of these clusters over the last 30 days, every key (count 1 included), by
 * `<cluster id>|<key>`.
 */
export async function occurrences(
  db: EeDb,
  sql: EeHost['sql'],
  orgId: string,
  clusterIds: string[],
  now: number,
): Promise<Map<string, Acc>> {
  const byKey = new Map<string, Acc>();
  if (!clusterIds.length) return byKey;
  const firing = (await db
    .selectFrom('alert_states as a')
    .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
    .select([
      'a.id',
      'a.cluster_id',
      sql`a.cause -> 'likely'`.as('likely'),
      'a.labels',
      'a.started_at',
      sql<string | null>`coalesce(r.rule_key, r.default_key)`.as('rule_key'),
    ])
    .where('a.org_id', '=', orgId)
    .where('a.cluster_id', 'in', clusterIds)
    .where('a.state', '=', 'firing')
    .where(sql<boolean>`jsonb_typeof(a.cause -> 'likely') = 'object'`)
    .execute()) as {
    id: string;
    cluster_id: string;
    likely: unknown;
    labels: unknown;
    started_at: Date;
    rule_key: string | null;
  }[];
  const open = firing.flatMap((r) => {
    const likely = readLikely(r.likely);
    if (!likely) return [];
    const labels = labelsOf(r.labels);
    const { key, name } = causeKey(likely, labels);
    return [{ ...r, labels, key, name, likely, at: ms(r.started_at) }];
  });
  // An alert a rejoin reopened (ADR-268) is firing again: counted once, as open.
  const openIds = open.map((o) => o.id);
  const since = new Date(now - WINDOW_MS);
  const past = await sql<{
    cluster_id: string;
    cause_key: string;
    n: number;
    days: Record<string, number>;
    rule: string;
    code: string;
    facts: unknown;
    headline: unknown;
    subject: string;
    name: string;
    started_at: Date;
    resolved_at: Date;
    alert_id: string | null;
    labels: unknown;
    rule_key: string | null;
  }>`
    WITH h AS (
      SELECT *, greatest(0, least(${sql.lit(DAYS - 1)}, ${sql.lit(DAYS - 1)} - floor(
                 extract(epoch FROM (${new Date(now)}::timestamptz - started_at)) / 86400)))::int AS day
        FROM cause_history
       WHERE org_id = ${orgId} AND cluster_id = ANY(${clusterIds}::uuid[])
         AND resolved_at >= ${since} AND NOT (alert_id = ANY(${openIds}::uuid[]))
    ), d AS (
      SELECT cluster_id, cause_key, day, count(*)::int AS n FROM h GROUP BY 1, 2, 3
    ), k AS (
      SELECT cluster_id, cause_key, sum(n)::int AS n, jsonb_object_agg(day, n) AS days
        FROM d GROUP BY 1, 2
    )
    SELECT k.cluster_id, k.cause_key, k.n, k.days, l.rule, l.code, l.facts, l.headline, l.subject,
           l.name, l.started_at, l.resolved_at, a.id AS alert_id, a.labels,
           coalesce(r.rule_key, r.default_key) AS rule_key
      FROM k CROSS JOIN LATERAL (
        SELECT * FROM h WHERE h.cluster_id = k.cluster_id AND h.cause_key = k.cause_key
         ORDER BY h.started_at DESC, h.alert_id LIMIT 1
      ) l
      LEFT JOIN alert_states a ON a.id = l.alert_id AND a.org_id = ${orgId}
      LEFT JOIN alert_rules r ON r.id = a.rule_id`.execute(db);

  for (const r of past.rows) {
    const head = (r.headline ?? {}) as { code?: unknown; facts?: unknown };
    byKey.set(`${r.cluster_id}|${r.cause_key}`, {
      key: r.cause_key,
      clusterId: r.cluster_id,
      count: r.n,
      days: Array.from({ length: DAYS }, (_, i) => r.days[i] ?? 0),
      openAlertIds: [],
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
        solvedAt: ms(r.resolved_at),
        alertId: r.alert_id,
        labels: labelsOf(r.labels),
        ruleKey: r.rule_key,
      },
    });
  }
  for (const o of open) {
    const newest: Newest = {
      ...o.likely,
      name: o.name,
      at: o.at,
      solvedAt: null,
      alertId: o.id,
      labels: o.labels,
      ruleKey: o.rule_key,
    };
    const id = `${o.cluster_id}|${o.key}`;
    const acc = byKey.get(id) ?? {
      key: o.key,
      clusterId: o.cluster_id,
      count: 0,
      days: Array.from({ length: DAYS }, () => 0),
      openAlertIds: [],
      newest,
    };
    byKey.set(id, acc);
    acc.count++;
    acc.days[dayOf(o.at, now)]!++;
    acc.openAlertIds.push(o.id);
    if (o.at >= acc.newest.at) acc.newest = newest;
  }
  return byKey;
}

/** The causes by count, then the newest first: every open one, MAX_CAUSES of the others. */
export function causeRows(byKey: Map<string, Acc>): CauseRow[] {
  const rows = [...byKey.values()].map((a): CauseRow => {
    const { at, solvedAt, ...n } = a.newest;
    const open = a.openAlertIds.length > 0;
    return {
      key: a.key,
      ...n,
      count: a.count,
      days: a.days,
      lastAt: new Date(at).toISOString(),
      solvedAt: open || solvedAt === null ? null : new Date(solvedAt).toISOString(),
      open,
      clusterId: a.clusterId,
      openAlertIds: a.openAlertIds,
    };
  });
  rows.sort((x, y) => y.count - x.count || Date.parse(y.lastAt) - Date.parse(x.lastAt));
  let others = 0;
  return rows.filter((r) => r.open || ++others <= MAX_CAUSES);
}

export function registerCauseHistoryRoutes(api: FastifyInstance, host: EeHost): void {
  api.get(
    '/cause-history',
    {
      preHandler: [host.requireUser()],
      schema: {
        summary: 'Probable causes of the last 30 days in a cluster or fleet, or in all of them',
        description:
          'The likely causes of resolved and firing alerts over the last 30 days, grouped by rule and object, with how often each happened and on which days; without `cluster`, those of every cluster and fleet. Listed with Pro; in Cloud without it, only how many came back.',
        tags: ['causes'],
        querystring: {
          type: 'object',
          properties: {
            cluster: {
              type: 'string',
              format: 'uuid',
              description: 'The cluster or server fleet id; left out: all of them',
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
      const { cluster } = request.query as { cluster?: string };
      let q = host.db.selectFrom('clusters').select('id').where('org_id', '=', orgId);
      if (cluster) q = q.where('id', '=', cluster);
      const found = (await q.execute()) as { id: string }[];
      if (cluster && !found.length) return problem(reply, 404, 'Cluster not found');
      const byKey = await occurrences(
        host.db,
        host.sql,
        orgId,
        found.map((c) => c.id),
        host.now(),
      );
      let recurring = 0;
      for (const a of byKey.values()) if (a.count >= 2) recurring++;
      // Without Pro, only the count: no row, name or sentence leaves the server.
      if (!pro) return { access: 'locked', days: DAYS, recurring };
      return { access: 'pro', days: DAYS, recurring, causes: causeRows(byKey) };
    },
  );
}
