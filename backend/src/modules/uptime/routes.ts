// SPDX-License-Identifier: AGPL-3.0-only
// The Uptime API (ADR-290): an org's monitors, their history and the live "try it". Cloud
// only (and the demo): registered by registerUptime, so Community answers 404. Viewers read;
// Owners and Admins change. Every read is on the request's connection, under the org (RLS).
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { Edition } from '../../config.js';
import { Type, type Static } from 'typebox';
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { refuseUnverified } from '../auth/verified.js';
import { recordFunnelEvent } from '../funnel/recorder.js';
import { sendPlanLimit } from '../entitlements/limits.js';
import { UPTIME_TARGET_LIMITS, uptimePlan, type CloudPlan } from '../entitlements/plans.js';
import type { EntitlementsService } from '../entitlements/service.js';
import { ensureDefaultRules } from '../alerts/rules.js';
import { UPTIME_RULES } from './alerts.js';
import { responseMs, UPTIME_SERIES, workItem, type UptimeEngine } from './engine.js';
import { strip, uptimeOver } from './history.js';
import { pendingDowngrade } from './jobs.js';
import {
  DOWN_AFTER,
  INTERVALS,
  checkPlan,
  checkTarget,
  histories,
  insertMonitor,
  type MonitorInput,
} from './service.js';
import {
  ServedByBodyS,
  ServedByOutS,
  checkServedBy,
  describeServedBy,
  findThings,
  suggestionsFor,
} from './served-by.js';
import {
  KINDS,
  TargetError,
  checkCloudTarget,
  parseTarget,
  type CloudRules,
  type MonitorKind,
} from './target.js';
import { shownWhy, storedWhy, type ServedBy, type UptimeWhy } from './why.js';

/** Collectors from this version on run agent checks. */
export const AGENT_CHECKS_FROM = '1.15.0';

const lits = <T extends readonly (string | number)[]>(values: T) =>
  Type.Union(values.map((v) => Type.Literal(v))) as unknown as ReturnType<
    typeof Type.Unsafe<T[number]>
  >;

// One object, not a union: Fastify's removeAdditional would strip an agent's fields while
// trying the cloud branch.
const CheckerS = Type.Object(
  {
    kind: Type.Union([Type.Literal('cloud'), Type.Literal('agent')]),
    /** agent: the org's cluster or server fleet whose collector checks it. */
    clusterId: Type.Optional(Type.String({ format: 'uuid' })),
    /** agent: the server (Server fleets); ignored for a Kubernetes cluster. */
    host: Type.Optional(Type.String({ maxLength: 253 })),
  },
  { additionalProperties: false },
);

const MonitorBodyS = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    kind: lits(KINDS),
    target: Type.String({ minLength: 1, maxLength: 2048 }),
    intervalS: lits(INTERVALS),
    timeoutS: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
    downAfter: Type.Optional(lits(DOWN_AFTER)),
    expectMin: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
    expectMax: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
    keyword: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    checker: CheckerS,
    channelIds: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { maxItems: 20 })),
    /** The thing that serves it (ADR-290): its Why when it is down. Null clears it. */
    servedBy: Type.Optional(Type.Union([ServedByBodyS, Type.Null()])),
  },
  { additionalProperties: false },
);
type MonitorBody = Static<typeof MonitorBodyS>;

const FactsS = Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Null()]));
/**
 * Why a linked monitor is down (ADR-290): Probable cause's likely or possible cause for its
 * thing. `text` is in English with times in UTC (the messages'); the pages word `headline`
 * (causes.headline.<code>) and the chain's steps (causes.step.<code>) themselves.
 */
const WhyS = Type.Object({
  state: Type.Union([Type.Literal('likely'), Type.Literal('possible')]),
  text: Type.String(),
  headline: Type.Object({ code: Type.String(), facts: FactsS }),
  /** GET /causes?cluster=<clusterId>&subject=<subject>: the whole answer. */
  subject: Type.String(),
  clusterId: Type.String(),
  chain: Type.Array(
    Type.Object({ code: Type.String(), facts: FactsS, name: Type.String(), kind: Type.String() }),
  ),
  at: Type.Number(),
});
const whyOut = (raw: unknown) => {
  const w = shownWhy(storedWhy(raw));
  return w
    ? {
        state: w.state as 'likely' | 'possible',
        text: w.text,
        headline: w.headline!,
        subject: w.subject,
        clusterId: w.clusterId,
        chain: w.chain,
        at: w.at,
      }
    : null;
};
export type { UptimeWhy };

const BarS = lits(['none', 'unchecked', 'up', 'slow', 'down'] as const);
const N = Type.Union([Type.Number(), Type.Null()]);
const S = Type.Union([Type.String(), Type.Null()]);

const MonitorS = Type.Object({
  id: Type.String(),
  name: Type.String(),
  kind: lits(KINDS),
  target: Type.String(),
  host: Type.String(),
  intervalS: Type.Number(),
  timeoutS: Type.Number(),
  downAfter: Type.Number(),
  expectMin: Type.Number(),
  expectMax: Type.Number(),
  keyword: Type.Union([Type.String(), Type.Null()]),
  checker: Type.Union([
    Type.Object({ kind: Type.Literal('cloud') }),
    Type.Object({
      kind: Type.Literal('agent'),
      clusterId: Type.Union([Type.String(), Type.Null()]),
      clusterName: Type.Union([Type.String(), Type.Null()]),
      clusterKind: Type.Union([Type.String(), Type.Null()]),
      host: Type.String(),
    }),
  ]),
  channelIds: Type.Array(Type.String()),
  paused: Type.Union([
    Type.Object({ at: Type.Number(), reason: lits(['person', 'plan', 'blocked'] as const) }),
    Type.Null(),
  ]),
  /** `not_checked`: its checker isn't reporting (or the Cloud prober is cut off). */
  state: lits(['waiting', 'up', 'slow', 'down', 'paused', 'not_checked'] as const),
  stateSince: Type.Number(),
  /** What the check said when it went down. */
  error: Type.Union([Type.Object({ kind: Type.String(), text: S }), Type.Null()]),
  lastCheck: Type.Union([
    Type.Object({ at: Type.Number(), ok: Type.Boolean(), ms: N, status: N }),
    Type.Null(),
  ]),
  /** 0..1 over the last 30 days; null when nothing was checked. */
  uptime30d: N,
  /** 48 half-hours, oldest first. */
  last24h: Type.Array(BarS),
  usual: Type.Union([
    Type.Object({ p25: Type.Number(), p50: Type.Number(), p75: Type.Number() }),
    Type.Null(),
  ]),
  certificate: Type.Union([
    Type.Object({
      notAfter: Type.Number(),
      daysLeft: Type.Number(),
      issuer: Type.String(),
      names: Type.Array(Type.String()),
      chain: Type.String(),
      nameMismatch: Type.Boolean(),
    }),
    Type.Null(),
  ]),
  createdAt: Type.Number(),
  /** The thing it is linked to, named; null when none. */
  servedBy: Type.Union([ServedByOutS, Type.Null()]),
  /** While it is down and linked: why (its thing's cause); null otherwise. */
  why: Type.Union([WhyS, Type.Null()]),
});
type MonitorOut = Static<typeof MonitorS>;

const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });
const TAGS = ['uptime'];

export type UptimeRoutesOptions = {
  db: Database;
  systemDb: Database;
  engine: UptimeEngine;
  victoria: VictoriaQueryClient | null | undefined;
  entitlements: EntitlementsService | null;
  /** Cloud's rules for Cloud-checked targets; null on the demo (agent checks only). */
  cloudRules: CloudRules | null;
  edition: Edition;
  now?: () => number;
};

type Row = Awaited<ReturnType<typeof loadRows>>[number];

function loadRows(db: Database, orgId: string, id?: string) {
  return db
    .selectFrom('uptime_monitors as m')
    .leftJoin('clusters as c', 'c.id', 'm.checker_cluster_id')
    .selectAll('m')
    .select(['c.name as cluster_name', 'c.kind as cluster_kind'])
    .where('m.org_id', '=', orgId)
    .$if(id !== undefined, (q) => q.where('m.id', '=', id!))
    .orderBy('m.created_at')
    .execute();
}

const versionAtLeast = (v: string, min: string) => {
  const parse = (s: string) => s.replace(/^v/, '').split(/[.-]/).slice(0, 3).map(Number);
  const a = parse(v);
  const b = parse(min);
  if (a.some((x) => !Number.isFinite(x))) return false;
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  return true;
};

export const uptimeRoutes: FastifyPluginAsyncTypebox<UptimeRoutesOptions> = async (app, opts) => {
  const { db, systemDb, engine, victoria, entitlements, cloudRules } = opts;
  const now = opts.now ?? Date.now;
  const read = [requireUser(), requireRole('owner', 'admin', 'viewer')];
  const write = [requireUser(), requireRole('owner', 'admin')];
  const trialsByOrg = new Map<string, number[]>();

  const planOf = async (orgId: string): Promise<CloudPlan | null> =>
    entitlements ? (await entitlements.get(orgId)).plan : null;

  /** The last check of each monitor: this process's, else the store's last hour. */
  async function lastChecks(orgId: string, ids: string[]) {
    const out = new Map<string, MonitorOut['lastCheck']>();
    const missing: string[] = [];
    for (const id of ids) {
      const l = engine.lastCheck(id);
      if (l) out.set(id, { at: l.atMs, ok: l.ok, ms: l.totalMs, status: l.status });
      else missing.push(id);
    }
    if (missing.length && victoria) {
      const sel = `{monitor_id=~"${missing.join('|')}"}`;
      try {
        const [ups, ms] = await Promise.all([
          victoria.query(authorisedScope(orgId), `last_over_time(${UPTIME_SERIES.up}${sel}[1h])`),
          victoria.query(
            authorisedScope(orgId),
            `last_over_time(${UPTIME_SERIES.response}${sel}[1h])`,
          ),
        ]);
        const msOf = new Map(ms.map((s) => [s.labels.monitor_id, s.points[0]?.[1] ?? null]));
        for (const s of ups) {
          const id = s.labels.monitor_id!;
          const p = s.points[0];
          if (!p) continue;
          out.set(id, {
            at: p[0] * 1000,
            ok: p[1] === 1,
            ms: p[1] === 1 ? (msOf.get(id) ?? null) : null,
            status: null,
          });
        }
      } catch (err) {
        app.log.warn({ err: (err as Error).message }, 'uptime: reading last checks failed');
      }
    }
    return out;
  }

  async function shown(
    orgId: string,
    rows: Row[],
    figures?: { downMs: number; checkedMs: number }[],
  ): Promise<MonitorOut[]> {
    const t = now();
    const from30 = t - 30 * 86_400_000;
    const ids = rows.map((r) => r.id);
    const [served, openDown] = await Promise.all([
      describeServedBy(db, orgId, rows),
      ids.length
        ? db
            .selectFrom('uptime_incidents')
            .select(['monitor_id', 'why'])
            .where('monitor_id', 'in', ids)
            .where('kind', '=', 'down')
            .where('ended_at', 'is', null)
            .execute()
        : Promise.resolve([]),
    ]);
    const whyOf = new Map(openDown.map((i) => [i.monitor_id, i.why]));
    const [hist, last, certs, gapsOpen] = await Promise.all([
      histories(db, systemDb, rows, from30, t),
      lastChecks(
        orgId,
        rows.map((r) => r.id),
      ),
      rows.length
        ? db
            .selectFrom('uptime_certificates')
            .selectAll()
            .where(
              'monitor_id',
              'in',
              rows.map((r) => r.id),
            )
            .where('current', '=', true)
            .execute()
        : Promise.resolve([]),
      rows.length
        ? db
            .selectFrom('uptime_gaps')
            .select('monitor_id')
            .where(
              'monitor_id',
              'in',
              rows.map((r) => r.id),
            )
            .where('ended_at', 'is', null)
            .where('reason', '=', 'not_checked')
            .execute()
        : Promise.resolve([]),
    ]);
    const prober = engine.proberStatus();
    const notChecked = new Set(gapsOpen.map((g) => g.monitor_id));
    const certOf = new Map(certs.map((c) => [c.monitor_id, c]));
    return Promise.all(
      rows.map(async (r) => {
        const h = hist.get(r.id)!;
        const c = certOf.get(r.id);
        const paused = r.paused_at
          ? { at: r.paused_at.getTime(), reason: r.pause_reason as 'person' | 'plan' | 'blocked' }
          : null;
        const cutOff =
          (r.checker === 'cloud' && !prober.ok) ||
          (r.checker === 'agent' && (notChecked.has(r.id) || !r.checker_cluster_id));
        const state = paused ? 'paused' : cutOff ? 'not_checked' : (r.state as MonitorOut['state']);
        const u30 = uptimeOver(h, from30, t);
        if (!paused) figures?.push({ downMs: u30.downMs, checkedMs: u30.checkedMs });
        return {
          id: r.id,
          name: r.name,
          kind: r.kind as MonitorKind,
          target: r.target,
          host: r.host,
          intervalS: r.interval_s,
          timeoutS: r.timeout_s,
          downAfter: r.down_after,
          expectMin: r.expect_min,
          expectMax: r.expect_max,
          keyword: r.keyword,
          checker:
            r.checker === 'cloud'
              ? { kind: 'cloud' as const }
              : {
                  kind: 'agent' as const,
                  clusterId: r.checker_cluster_id,
                  clusterName: r.cluster_name,
                  clusterKind: r.cluster_kind,
                  host: r.checker_host,
                },
          channelIds: r.channel_ids,
          paused,
          state,
          stateSince:
            state === 'paused'
              ? paused!.at
              : state === 'not_checked' && r.checker === 'cloud' && prober.since
                ? prober.since
                : r.state_since.getTime(),
          error:
            r.state === 'down' && r.state_error_kind
              ? { kind: r.state_error_kind, text: r.state_error }
              : null,
          lastCheck: last.get(r.id) ?? null,
          uptime30d: u30.uptime,
          last24h: strip(h, t - 86_400_000, t, 48, 1),
          usual: await engine.usualOf(r),
          certificate: c
            ? {
                notAfter: c.not_after.getTime(),
                daysLeft: Math.floor((c.not_after.getTime() - t) / 86_400_000),
                issuer: c.issuer_org || c.issuer,
                names: c.names,
                chain: c.chain,
                nameMismatch: c.name_mismatch,
              }
            : null,
          createdAt: r.created_at.getTime(),
          servedBy: served.get(r.id) ?? null,
          why: state === 'down' ? whyOut(whyOf.get(r.id)) : null,
        };
      }),
    );
  }

  async function summaryOf(
    orgId: string,
    monitors: MonitorOut[],
    figures: { downMs: number; checkedMs: number }[],
  ) {
    const checked = figures.reduce((a, f) => a + f.checkedMs, 0);
    const down = figures.reduce((a, f) => a + f.downMs, 0);
    const p50s = monitors
      .filter((m) => m.state !== 'paused')
      .map((m) => m.usual?.p50)
      .filter((v): v is number => typeof v === 'number')
      .sort((a, b) => a - b);
    const mid = p50s.length >> 1;
    const typicalMs = p50s.length
      ? p50s.length % 2
        ? p50s[mid]!
        : Math.round((p50s[mid - 1]! + p50s[mid]!) / 2)
      : null;
    const d = new Date(now());
    const month = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    const ids = monitors.map((m) => m.id);
    const incidents = ids.length
      ? await db
          .selectFrom('uptime_incidents')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('org_id', '=', orgId)
          .where('monitor_id', 'in', ids)
          .where('kind', '=', 'down')
          .where('started_at', '>=', month)
          .executeTakeFirst()
      : undefined;
    const downs = monitors.filter((m) => m.state === 'down');
    return {
      uptime30d: checked > 0 ? Math.max(0, 1 - down / checked) : null,
      typicalMs,
      incidentsThisMonth: Number(incidents?.n ?? 0),
      downNow: downs.length,
      downSince: downs.length ? Math.min(...downs.map((m) => m.stateSince)) : null,
    };
  }

  /** Checks what a writer sent and turns it into a monitor; replies and returns null on a refusal. */
  async function input(
    orgId: string,
    reply: Parameters<typeof sendProblem>[0],
    body: MonitorBody,
    replacing: string | null,
  ): Promise<MonitorInput | null> {
    let parsed;
    try {
      parsed = parseTarget(body.kind, body.target);
    } catch (err) {
      if (err instanceof TargetError) {
        sendProblem(
          reply,
          400,
          err.message,
          err.kind === 'blocked' ? ProblemType.uptimeTarget : undefined,
        );
        return null;
      }
      throw err;
    }
    const expectMin = body.expectMin ?? 200;
    const expectMax = body.expectMax ?? 399;
    if (expectMin > expectMax) {
      sendProblem(reply, 400, 'The lowest expected status is above the highest');
      return null;
    }
    if (body.kind === 'keyword' && !body.keyword) {
      sendProblem(reply, 400, 'A keyword monitor needs the word to look for');
      return null;
    }
    let checkerClusterId: string | null = null;
    let checkerHost = '';
    if (body.checker.kind === 'cloud') {
      if (!cloudRules) {
        sendProblem(
          reply,
          400,
          'Checks from WatchLog Cloud are not available here: check it from your own agent',
        );
        return null;
      }
      try {
        await checkCloudTarget(parsed, cloudRules);
      } catch (err) {
        if (err instanceof TargetError) {
          sendProblem(reply, 400, err.message, ProblemType.uptimeTarget);
          return null;
        }
        throw err;
      }
      const target = await checkTarget(systemDb, parsed.host, body.intervalS, replacing);
      if (target) {
        sendProblem(reply, 409, target.detail, ProblemType.uptimeTarget);
        return null;
      }
    } else {
      if (!body.checker.clusterId) {
        sendProblem(reply, 400, 'Say which cluster or server fleet checks it');
        return null;
      }
      const cluster = await db
        .selectFrom('clusters')
        .select(['id', 'kind'])
        .where('org_id', '=', orgId)
        .where('id', '=', body.checker.clusterId)
        .executeTakeFirst();
      if (!cluster) {
        sendProblem(reply, 400, 'The cluster or fleet to check from is not one of yours');
        return null;
      }
      checkerHost = cluster.kind === 'kubernetes' ? '' : (body.checker.host ?? '').trim();
      const collector = await db
        .selectFrom('integration_collectors')
        .select(['version'])
        .where('cluster_id', '=', cluster.id)
        .where('host', '=', checkerHost)
        .executeTakeFirst();
      if (!collector) {
        sendProblem(
          reply,
          400,
          cluster.kind === 'kubernetes'
            ? 'This cluster has no integrations collector yet: install or upgrade the agent first'
            : `No integrations collector runs on ${checkerHost || 'that server'} yet`,
        );
        return null;
      }
      if (!versionAtLeast(collector.version, AGENT_CHECKS_FROM)) {
        sendProblem(
          reply,
          400,
          `Checks from your own agent need its collector on ${AGENT_CHECKS_FROM} or later`,
        );
        return null;
      }
      checkerClusterId = cluster.id;
    }
    let servedBy: ServedBy | null | undefined;
    if (body.servedBy === null) servedBy = null;
    else if (body.servedBy) {
      const checked = await checkServedBy(db, orgId, body.servedBy);
      if ('error' in checked) {
        sendProblem(reply, 400, checked.error);
        return null;
      }
      servedBy = checked.value;
    }
    const channelIds = [...new Set(body.channelIds ?? [])];
    if (channelIds.length) {
      const found = await db
        .selectFrom('alert_channels')
        .select('id')
        .where('org_id', '=', orgId)
        .where('id', 'in', channelIds)
        .execute();
      if (found.length !== channelIds.length) {
        sendProblem(reply, 400, 'An alert channel is not one of yours');
        return null;
      }
    }
    return {
      name: body.name?.trim() || parsed.host,
      kind: body.kind,
      target: parsed.target,
      host: parsed.host,
      intervalS: body.intervalS,
      timeoutS: body.timeoutS ?? 10,
      downAfter: body.downAfter ?? 2,
      expectMin,
      expectMax,
      keyword: body.kind === 'keyword' ? body.keyword!.trim() : null,
      checker: body.checker.kind,
      checkerClusterId,
      checkerHost,
      channelIds,
      servedBy,
    };
  }

  app.get(
    '/uptime/monitors',
    {
      preHandler: read,
      schema: {
        summary: "The organisation's uptime monitors, each with its state and recent history",
        tags: TAGS,
        response: {
          200: Type.Object({
            monitors: Type.Array(MonitorS),
            limits: Type.Union([
              Type.Object({ monitors: Type.Number(), minIntervalS: Type.Number() }),
              Type.Null(),
            ]),
            cloudChecks: Type.Object({
              ok: Type.Boolean(),
              since: N,
              reason: Type.Union([Type.Literal('network'), Type.Literal('silent'), Type.Null()]),
            }),
            /** After a downgrade: the monitors that pause on `dueAt` (ADR-290). */
            downgrade: Type.Union([
              Type.Object({ dueAt: Type.Number(), monitorIds: Type.Array(Type.String()) }),
              Type.Null(),
            ]),
            /** The list's head: every monitor not paused, together. */
            summary: Type.Object({
              /** Time down over time checked, all of them, the last 30 days; null before any. */
              uptime30d: N,
              /** The median of their usual response times (ms); null before a usual. */
              typicalMs: N,
              /** Down periods that began this month (UTC). */
              incidentsThisMonth: Type.Number(),
              downNow: Type.Number(),
              /** When the longest of those went down. */
              downSince: N,
            }),
          }),
          401: ProblemSchema,
          403: ProblemSchema,
        },
      },
    },
    async (request) => {
      const orgId = request.user!.org.id;
      const plan = await planOf(orgId);
      const p = plan ? uptimePlan(plan) : null;
      const figures: { downMs: number; checkedMs: number }[] = [];
      const monitors = await shown(orgId, await loadRows(db, orgId), figures);
      return {
        monitors,
        limits: p ? { monitors: p.monitors, minIntervalS: p.minIntervalS } : null,
        cloudChecks: engine.proberStatus(),
        downgrade: await pendingDowngrade(db, orgId),
        summary: await summaryOf(orgId, monitors, figures),
      };
    },
  );

  app.get(
    '/uptime/monitors/:id',
    {
      preHandler: read,
      schema: {
        summary: 'One uptime monitor',
        tags: TAGS,
        params: IdParams,
        response: { 200: MonitorS, 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const rows = await loadRows(db, orgId, request.params.id);
      if (!rows.length) return sendProblem(reply, 404, 'Monitor not found');
      return (await shown(orgId, rows))[0]!;
    },
  );

  app.post(
    '/uptime/monitors',
    {
      preHandler: write,
      schema: {
        summary: 'Add an uptime monitor',
        tags: TAGS,
        body: MonitorBodyS,
        response: {
          201: MonitorS,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.user!;
      const orgId = user.org.id;
      // A verified address before the first monitor (ADR-290, ADR-311): checks run from our
      // server.
      if (refuseUnverified(reply, user, opts.edition)) return reply;
      const plan = await planOf(orgId);
      const refused = await checkPlan(db, orgId, plan, request.body.intervalS, true);
      if (refused && refused.limit !== 'target') {
        return sendPlanLimit(reply, 409, refused.limit, refused.max, refused.detail);
      }
      const m = await input(orgId, reply, request.body, null);
      if (!m) return reply;
      const id = await insertMonitor(db, orgId, user.id, m);
      // Its alerts' rules, at once (the alert worker adds them on its next cycle too).
      await ensureDefaultRules(db, orgId, UPTIME_RULES);
      // Its first check now, not at its place in the interval (ADR-311).
      await engine
        .firstCheck(id)
        .catch((err: Error) =>
          request.log.warn({ err: err.message }, 'uptime: first check not asked'),
        );
      engine.changed([m.checkerClusterId]);
      // The funnel (ADR-311): the kind and who checks it, never the address.
      await recordFunnelEvent(request.server, {
        name: 'monitor_created',
        userId: user.id,
        orgId,
        props: { kind: m.kind, checker: m.checkerClusterId ? 'agent' : 'cloud' },
      });
      const rows = await loadRows(db, orgId, id);
      return reply.code(201).send((await shown(orgId, rows))[0]!);
    },
  );

  app.patch(
    '/uptime/monitors/:id',
    {
      preHandler: write,
      schema: {
        summary: 'Change an uptime monitor',
        tags: TAGS,
        params: IdParams,
        body: MonitorBodyS,
        response: {
          200: MonitorS,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const [before] = await loadRows(db, orgId, request.params.id);
      if (!before) return sendProblem(reply, 404, 'Monitor not found');
      const plan = await planOf(orgId);
      const refused = await checkPlan(db, orgId, plan, request.body.intervalS, false);
      if (refused && refused.limit !== 'target') {
        return sendPlanLimit(reply, 409, refused.limit, refused.max, refused.detail);
      }
      const m = await input(orgId, reply, request.body, before.id);
      if (!m) return reply;
      // A new target or checker starts its state again: its history was another address's.
      const fresh =
        m.target !== before.target ||
        m.kind !== before.kind ||
        m.checker !== before.checker ||
        m.checkerClusterId !== before.checker_cluster_id ||
        m.checkerHost !== before.checker_host;
      await db
        .updateTable('uptime_monitors')
        .set({
          name: m.name,
          kind: m.kind,
          target: m.target,
          host: m.host,
          interval_s: m.intervalS,
          timeout_s: m.timeoutS,
          down_after: m.downAfter,
          expect_min: m.expectMin,
          expect_max: m.expectMax,
          keyword: m.keyword,
          checker: m.checker,
          checker_cluster_id: m.checkerClusterId,
          checker_host: m.checkerHost,
          channel_ids: m.channelIds,
          ...(m.servedBy !== undefined
            ? { served_by: m.servedBy ? JSON.stringify(m.servedBy) : null }
            : {}),
          ...(fresh
            ? {
                state: 'waiting',
                state_since: new Date(now()),
                state_error: null,
                state_error_kind: null,
              }
            : {}),
        })
        .where('org_id', '=', orgId)
        .where('id', '=', before.id)
        .execute();
      if (fresh) {
        engine.forget(before.id);
        await db
          .updateTable('uptime_incidents')
          .set({ ended_at: new Date(now()) })
          .where('monitor_id', '=', before.id)
          .where('ended_at', 'is', null)
          .execute();
      }
      engine.changed([before.checker_cluster_id, m.checkerClusterId]);
      return (await shown(orgId, await loadRows(db, orgId, before.id)))[0]!;
    },
  );

  app.delete(
    '/uptime/monitors/:id',
    {
      preHandler: write,
      schema: {
        summary: 'Delete an uptime monitor and its history',
        tags: TAGS,
        params: IdParams,
        response: { 204: Type.Null(), 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const gone = await db
        .deleteFrom('uptime_monitors')
        .where('org_id', '=', orgId)
        .where('id', '=', request.params.id)
        .returning(['id', 'checker_cluster_id'])
        .executeTakeFirst();
      if (!gone) return sendProblem(reply, 404, 'Monitor not found');
      engine.forget(gone.id);
      engine.changed([gone.checker_cluster_id]);
      return reply.code(204).send(null);
    },
  );

  for (const action of ['pause', 'resume'] as const) {
    app.post(
      `/uptime/monitors/:id/${action}`,
      {
        preHandler: write,
        schema: {
          summary: action === 'pause' ? 'Pause a monitor' : 'Check a paused monitor again',
          tags: TAGS,
          params: IdParams,
          response: {
            200: MonitorS,
            401: ProblemSchema,
            403: ProblemSchema,
            404: ProblemSchema,
            409: ProblemSchema,
          },
        },
      },
      async (request, reply) => {
        const orgId = request.user!.org.id;
        const [row] = await loadRows(db, orgId, request.params.id);
        if (!row) return sendProblem(reply, 404, 'Monitor not found');
        const at = new Date(now());
        if (action === 'pause' && !row.paused_at) {
          await db.transaction().execute(async (tx) => {
            await tx
              .updateTable('uptime_monitors')
              .set({ paused_at: at, pause_reason: 'person' })
              .where('id', '=', row.id)
              .execute();
            await tx
              .updateTable('uptime_gaps')
              .set({ ended_at: at })
              .where('monitor_id', '=', row.id)
              .where('ended_at', 'is', null)
              .execute();
            await tx
              .insertInto('uptime_gaps')
              .values({
                id: newId(),
                org_id: orgId,
                monitor_id: row.id,
                reason: 'paused',
                started_at: at,
              })
              .execute();
          });
        }
        if (action === 'resume' && row.paused_at) {
          if (row.pause_reason === 'blocked') {
            return sendProblem(
              reply,
              409,
              `The owner of ${row.host} asked WatchLog not to check it.`,
            );
          }
          const plan = await planOf(orgId);
          if (plan && row.pause_reason === 'plan') {
            const active = await db
              .selectFrom('uptime_monitors')
              .select((eb) => eb.fn.countAll<string>().as('n'))
              .where('org_id', '=', orgId)
              .where('paused_at', 'is', null)
              .executeTakeFirstOrThrow();
            if (Number(active.n) >= uptimePlan(plan).monitors) {
              return sendPlanLimit(
                reply,
                409,
                'monitors',
                uptimePlan(plan).monitors,
                `Your plan checks ${uptimePlan(plan).monitors} monitors. Pause or remove another first, or upgrade to Pro.`,
              );
            }
          }
          await db.transaction().execute(async (tx) => {
            await tx
              .updateTable('uptime_monitors')
              .set({ paused_at: null, pause_reason: null, state: 'waiting', state_since: at })
              .where('id', '=', row.id)
              .execute();
            await tx
              .updateTable('uptime_gaps')
              .set({ ended_at: at })
              .where('monitor_id', '=', row.id)
              .where('ended_at', 'is', null)
              .execute();
            // A pause ends whatever incident was open: nothing is known while it lasted.
            await tx
              .updateTable('uptime_incidents')
              .set({ ended_at: at })
              .where('monitor_id', '=', row.id)
              .where('ended_at', 'is', null)
              .execute();
          });
          engine.forget(row.id);
        }
        engine.changed([row.checker_cluster_id]);
        return (await shown(orgId, await loadRows(db, orgId, row.id)))[0]!;
      },
    );
  }

  app.get(
    '/uptime/monitors/:id/checks',
    {
      preHandler: read,
      schema: {
        summary: "A monitor's response time over the last minutes or hours",
        description:
          "Points are [unix ms, ms or null]: null where a check got no answer, so a chart stops there. The response time leaves out the checker's DNS lookups; `dns` has them on their own, [unix ms, ms or null] on the same steps (ADR-305).",
        tags: TAGS,
        params: IdParams,
        querystring: Type.Object({
          minutes: Type.Optional(Type.Integer({ minimum: 10, maximum: 1440 })),
        }),
        response: {
          200: Type.Object({
            // [unix ms, ms or null] pairs (a tuple with a null trips the serializer).
            points: Type.Array(Type.Array(N)),
            /** The DNS lookups of the same checks, worst of each step; null where none. */
            dns: Type.Array(Type.Array(N)),
            stepS: Type.Number(),
          }),
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const [row] = await loadRows(db, orgId, request.params.id);
      if (!row) return sendProblem(reply, 404, 'Monitor not found');
      const minutes = request.query.minutes ?? 60;
      const stepS = Math.max(row.interval_s, Math.ceil((minutes * 60) / 240 / 60) * 60);
      // Buckets of one step on a grid, each point the end of its bucket: the first holds
      // `minutes` ago, the last ends at or just after now, so the newest checks are in it.
      const nowS = Math.floor(now() / 1000);
      const end = Math.ceil(nowS / stepS) * stepS;
      const start = Math.floor((nowS - minutes * 60) / stepS) * stepS + stepS;
      if (!victoria) return { points: [], dns: [], stepS };
      const sel = `{monitor_id="${row.id}"}`;
      const scope = authorisedScope(orgId);
      const [ups, ms, lookups] = await Promise.all([
        victoria.queryRange(
          scope,
          `min_over_time(${UPTIME_SERIES.up}${sel}[${stepS}s])`,
          start,
          end,
          stepS,
        ),
        victoria.queryRange(
          scope,
          `max_over_time(${UPTIME_SERIES.response}${sel}[${stepS}s])`,
          start,
          end,
          stepS,
        ),
        // The lookups on their own line: a slow DNS of the customer's is worth seeing.
        victoria.queryRange(
          scope,
          `max_over_time(${UPTIME_SERIES.phase}{monitor_id="${row.id}",phase="dns"}[${stepS}s])`,
          start,
          end,
          stepS,
        ),
      ]);
      const failed = new Set((ups[0]?.points ?? []).filter(([, v]) => v === 0).map(([t]) => t));
      const msAt = new Map((ms[0]?.points ?? []).map(([t, v]) => [t, v]));
      const dnsAt = new Map((lookups[0]?.points ?? []).map(([t, v]) => [t, v]));
      const points: [number, number | null][] = [];
      const dns: [number, number | null][] = [];
      for (let t = start; t <= end; t += stepS) {
        points.push([t * 1000, failed.has(t) ? null : (msAt.get(t) ?? null)]);
        dns.push([t * 1000, failed.has(t) ? null : (dnsAt.get(t) ?? null)]);
      }
      return { points, dns: dnsAt.size ? dns : [], stepS };
    },
  );

  app.get(
    '/uptime/monitors/:id/incidents',
    {
      preHandler: read,
      schema: {
        summary: "A monitor's down and slow periods, newest first",
        tags: TAGS,
        params: IdParams,
        querystring: Type.Object({
          days: Type.Optional(Type.Integer({ minimum: 1, maximum: 400 })),
          to: Type.Optional(
            Type.Integer({
              minimum: 0,
              description:
                "Unix ms: only incidents that began at or before it, newest first (an alert's page asks for the ones around its own time, ADR-313).",
            }),
          ),
        }),
        response: {
          200: Type.Object({
            incidents: Type.Array(
              Type.Object({
                id: Type.String(),
                kind: lits(['down', 'slow'] as const),
                startedAt: Type.Number(),
                endedAt: N,
                error: Type.Union([Type.Object({ kind: Type.String(), text: S }), Type.Null()]),
                /** A down incident of a linked monitor: why, as it was found (kept). */
                why: Type.Union([WhyS, Type.Null()]),
              }),
            ),
            last90d: Type.Array(BarS),
            uptime90d: N,
          }),
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const [row] = await loadRows(db, orgId, request.params.id);
      if (!row) return sendProblem(reply, 404, 'Monitor not found');
      const t = now();
      const days = request.query.days ?? 90;
      const rows = await db
        .selectFrom('uptime_incidents')
        .select(['id', 'kind', 'started_at', 'ended_at', 'error_kind', 'error', 'why'])
        .where('monitor_id', '=', row.id)
        .where('started_at', '>=', new Date(t - days * 86_400_000))
        .$if(request.query.to !== undefined, (q) =>
          q.where('started_at', '<=', new Date(request.query.to!)),
        )
        .orderBy('started_at', 'desc')
        .limit(200)
        .execute();
      const from90 = t - 90 * 86_400_000;
      const h = (await histories(db, systemDb, [row], from90, t)).get(row.id)!;
      return {
        incidents: rows.map((i) => ({
          id: i.id,
          kind: i.kind as 'down' | 'slow',
          startedAt: i.started_at.getTime(),
          endedAt: i.ended_at?.getTime() ?? null,
          error: i.error_kind ? { kind: i.error_kind, text: i.error } : null,
          why: i.kind === 'down' ? whyOut(i.why) : null,
        })),
        last90d: strip(h, from90, t, 90, 15 * 60_000),
        uptime90d: uptimeOver(h, from90, t).uptime,
      };
    },
  );

  app.get(
    '/uptime/served-by',
    {
      preHandler: read,
      schema: {
        summary: 'What could serve a monitor: suggestions for an address, things by name',
        description:
          "`host`: what the agents already know serves that host (an Ingress's Service, the workload behind it). `q`: workloads, Services, containers, a server's services and process groups, and applications whose name contains it.",
        tags: TAGS,
        querystring: Type.Object({
          host: Type.Optional(Type.String({ maxLength: 253 })),
          q: Type.Optional(Type.String({ maxLength: 100 })),
        }),
        response: {
          200: Type.Object({
            suggestions: Type.Array(ServedByOutS),
            things: Type.Array(ServedByOutS),
          }),
          401: ProblemSchema,
          403: ProblemSchema,
        },
      },
    },
    async (request) => {
      const orgId = request.user!.org.id;
      const { host, q } = request.query;
      const [suggestions, things] = await Promise.all([
        host ? suggestionsFor(db, orgId, host) : Promise.resolve([]),
        q ? findThings(db, victoria, orgId, q) : Promise.resolve([]),
      ]);
      return { suggestions, things };
    },
  );

  app.post(
    '/uptime/trials',
    {
      preHandler: write,
      schema: {
        summary: 'Try an address once, as a monitor would check it, without saving anything',
        tags: TAGS,
        body: Type.Omit(MonitorBodyS, ['name', 'channelIds', 'downAfter', 'servedBy']),
        response: {
          202: Type.Object({ id: Type.String() }),
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          409: ProblemSchema,
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const t = now();
      const recent = (trialsByOrg.get(orgId) ?? []).filter((x) => x > t - 60_000);
      if (recent.length >= UPTIME_TARGET_LIMITS.trialsPerMinutePerOrg) {
        reply.header('retry-after', '10');
        return sendProblem(reply, 429, 'Too many tries in a minute; wait a few seconds');
      }
      const m = await input(orgId, reply, { ...request.body, downAfter: 2 } as MonitorBody, null);
      if (!m) return reply;
      recent.push(t);
      trialsByOrg.set(orgId, recent);
      const trial = engine.startTrial(
        orgId,
        workItem({
          id: '',
          kind: m.kind,
          target: m.target,
          timeout_s: m.timeoutS,
          expect_min: m.expectMin,
          expect_max: m.expectMax,
          keyword: m.keyword,
          interval_s: m.intervalS,
          down_after: m.downAfter,
        }),
        m.checker === 'cloud'
          ? { kind: 'cloud' }
          : { kind: 'agent', clusterId: m.checkerClusterId!, host: m.checkerHost },
      );
      return reply.code(202).send({ id: trial.id });
    },
  );

  app.get(
    '/uptime/trials/:id',
    {
      preHandler: write,
      schema: {
        summary: 'What a try found, once its checker has answered',
        tags: TAGS,
        params: Type.Object({ id: Type.String({ pattern: '^trial_[0-9a-f-]{36}$' }) }),
        response: {
          200: Type.Object({
            done: Type.Boolean(),
            result: Type.Union([Type.Unknown(), Type.Null()]),
          }),
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const trial = engine.trial(request.user!.org.id, request.params.id);
      if (!trial) return sendProblem(reply, 404, 'Try not found, or it expired');
      if (!trial.result) return { done: false, result: null };
      // Everything the check found but the trial's own id. The checkers send the certificate's
      // times in Unix seconds; every time the API gives is in milliseconds (as a monitor's
      // certificate, routes' `not_after.getTime()`), so the try's are too.
      const result: Record<string, unknown> = Object.fromEntries(
        Object.entries(trial.result).filter(([k]) => k !== 'id'),
      );
      // The response time the monitor's pages would show: without the lookups (ADR-305).
      const response = responseMs(trial.item.kind, trial.result);
      if (response !== null) result.response_ms = Math.round(response * 10) / 10;
      const cert = trial.result.cert;
      if (cert) {
        const ms = (s: number | undefined) =>
          typeof s === 'number' && Number.isFinite(s) ? s * 1000 : undefined;
        result.cert = { ...cert, notBefore: ms(cert.notBefore), notAfter: ms(cert.notAfter) };
      }
      return { done: true, result };
    },
  );
};
