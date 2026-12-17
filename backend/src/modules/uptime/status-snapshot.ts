// SPDX-License-Identifier: AGPL-3.0-only
// The public snapshots of a status page (ADR-290, slice 3; ADR-291): the only things the
// status host ever reads. Two functions build them, the page's and one service's, from an
// allow-list of columns (the monitors' state, creation time and interval, their down and slow
// periods, the gaps) and, when the page shows them, response times from VictoriaMetrics,
// under the page's own org; a schema with `additionalProperties: false` at every level checks
// each before it is used, so a field added by mistake fails loudly instead of reaching the
// page. Addresses, kinds, methods, status codes, errors, causes, checkers, clusters, servers,
// people and database ids never enter them. A paused monitor isn't on the page.
import { Type, type Static } from 'typebox';
import Value from 'typebox/value';
import type { Database } from '../../db/index.js';
import { withOrg } from '../../db/org-context.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import type { CloudPlan } from '../entitlements/plans.js';
import { uptimePlan } from '../entitlements/plans.js';
import { UPTIME_SERIES, type UptimeEngine } from './engine.js';
import { dayFacts, merge, strip, uptimeOver, type MonitorHistory, type Span } from './history.js';
import { histories } from './service.js';

/** 3-40 lowercase letters, digits and hyphens, not at either end (as the table's check). */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
/** A service's public id (status-page.ts's SERVICE_ID_RE, as the table's check). */
const SERVICE_ID = /^[a-z0-9]{8}$/;

const strict = { additionalProperties: false } as const;
const N = Type.Union([Type.Number(), Type.Null()]);
const PublicState = Type.Union([
  Type.Literal('operational'),
  Type.Literal('slow'),
  Type.Literal('down'),
  /** Paused, not checked (its checker silent or cut off), or no result yet. */
  Type.Literal('unknown'),
]);
const PublicBar = Type.Union([
  Type.Literal('none'),
  Type.Literal('unchecked'),
  Type.Literal('up'),
  Type.Literal('slow'),
  Type.Literal('down'),
]);
/** One day's bar as drawn (ADR-303): its colour and its box's figures. */
const PublicDay = Type.Object(
  {
    kind: Type.Union([
      Type.Literal('none'),
      Type.Literal('unchecked'),
      Type.Literal('clean'),
      Type.Literal('some'),
      Type.Literal('long'),
    ]),
    /** Time without an answer that day (ms). */
    downMs: Type.Number({ minimum: 0 }),
    stretches: Type.Integer({ minimum: 0 }),
    /** The share of its checked time answered, 0..1; null when it wasn't checked. */
    answered: N,
  },
  strict,
);
const PublicDays = Type.Array(PublicDay, { maxItems: 90 });

export const PublicSnapshotS = Type.Object(
  {
    /** The page's name, plain text. */
    name: Type.String({ minLength: 1, maxLength: 80 }),
    slug: Type.String({ pattern: SLUG_RE.source }),
    /** The logo's version (when it was set, ms), for its URL; null without one. */
    logo: N,
    /** When this snapshot was made (ms): the page's script compares it with the clock. */
    generatedAt: Type.Number(),
    overall: Type.Object(
      {
        state: PublicState,
        /** When the oldest current problem began (ms); null when there is none. */
        since: N,
      },
      strict,
    ),
    monitors: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 60 }),
          state: PublicState,
          /** Down or slow: since when (ms); null otherwise. */
          since: N,
          /** 0..1 over the last 90 days; null when nothing was checked. */
          uptime90d: N,
          /** 90 days, oldest first. */
          days: Type.Array(PublicBar, { maxItems: 90 }),
          /** The same 90 days as drawn (ADR-303): colour, downtime, stretches, share answered. */
          dayFacts: PublicDays,
          // ADR-291, the service's own page; new fields only.
          /** The service's page: `<slug>/<id>` (and `/<id>` on the root page). */
          id: Type.String({ pattern: SERVICE_ID.source }),
          /** How often it is checked (s). */
          checkedEveryS: Type.Number(),
          uptime24h: N,
          uptime7d: N,
          uptime30d: N,
          /** When its last outage in the last 90 days ended (ms); null when there was none. */
          lastOutageEndedAt: N,
          /**
           * Its usual (median) response time over the last 24 hours (ms); null without an
           * answer. Absent when the page doesn't show response times.
           */
          responseMs: Type.Optional(N),
        },
        strict,
      ),
      { maxItems: 100 },
    ),
    /** Past outages of the shown monitors, the last 90 days, newest first. */
    outages: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 60 }),
          startedAt: Type.Number(),
          endedAt: Type.Number(),
        },
        strict,
      ),
      { maxItems: 20 },
    ),
    noindex: Type.Boolean(),
    /** "Status page by WatchLog · Get your own, free". */
    watchlogLine: Type.Boolean(),
  },
  strict,
);
export type PublicSnapshot = Static<typeof PublicSnapshotS>;
export type PublicState = PublicSnapshot['overall']['state'];

export class SnapshotSchemaError extends Error {}

/** Throws unless the snapshot is exactly the allow-listed shape. */
export function checkSnapshot(s: unknown): PublicSnapshot {
  if (!Value.Check(PublicSnapshotS, s)) {
    const first = [...Value.Errors(PublicSnapshotS, s)][0];
    throw new SnapshotSchemaError(
      `The public snapshot has a field it may not have: ${first ? JSON.stringify(first) : 'unknown'}`,
    );
  }
  return s;
}

/** A page as the status host finds it (by slug or as the root's), never its logo bytes. */
export interface PageRow {
  org_id: string;
  slug: string;
  name: string;
  noindex: boolean;
  watchlog_line: boolean;
  /** "Show response times" (ADR-291). */
  show_response_times: boolean;
  logo_updated_at: Date | null;
  updated_at: Date;
}

export interface SnapshotDeps {
  /** The org-scoped pool: every read runs under the page's org (Row-Level Security). */
  db: Database;
  /** The owner's connection, for the prober's gaps only (the installation's, no org's rows). */
  systemDb: Database;
  engine: UptimeEngine;
  /** Response times, under the page's org (its uptime series' cluster_id); none: no times. */
  victoria?: VictoriaQueryClient | null;
  planOf: (orgId: string) => Promise<CloudPlan | null>;
  now?: () => number;
}

const DAY = 86_400_000;
const OUTAGES = 20;

/** A shown monitor as the snapshots read it: the allow-list of its columns. */
interface ShownRow {
  id: string;
  checker: string;
  checker_cluster_id: string | null;
  created_at: Date;
  interval_s: number;
  state: string;
  state_since: Date;
  paused_at: Date | null;
  public_name: string;
  public_id: string;
}

/** The page's shown monitors, in order; one when `publicId` names it. Paused ones aren't. */
async function shownRows(db: Database, orgId: string, publicId?: string): Promise<ShownRow[]> {
  // The allow-list: no target, host, kind, keyword, error, checker cluster or link.
  return db
    .selectFrom('status_page_monitors as s')
    .innerJoin('uptime_monitors as m', (j) =>
      j.onRef('m.id', '=', 's.monitor_id').onRef('m.org_id', '=', 's.org_id'),
    )
    .select([
      'm.id',
      'm.checker',
      'm.checker_cluster_id',
      'm.created_at',
      'm.interval_s',
      'm.state',
      'm.state_since',
      'm.paused_at',
      's.public_name',
      's.public_id',
    ])
    .where('s.org_id', '=', orgId)
    .where('m.paused_at', 'is', null)
    .$if(publicId !== undefined, (q) => q.where('s.public_id', '=', publicId!))
    .orderBy('s.position')
    .orderBy('s.public_name')
    .limit(100)
    .execute();
}

/** The public state of each row: checkers cut off read as unknown. */
async function statesOf(
  deps: SnapshotDeps,
  rows: readonly ShownRow[],
): Promise<Map<string, PublicState>> {
  const ids = rows.map((r) => r.id);
  const openGaps = ids.length
    ? await deps.db
        .selectFrom('uptime_gaps')
        .select('monitor_id')
        .where('monitor_id', 'in', ids)
        .where('ended_at', 'is', null)
        .where('reason', '=', 'not_checked')
        .execute()
    : [];
  const prober = deps.engine.proberStatus();
  const notChecked = new Set(openGaps.map((g) => g.monitor_id));
  return new Map(
    rows.map((r) => {
      const cutOff =
        (r.checker === 'cloud' && !prober.ok) ||
        (r.checker === 'agent' && (notChecked.has(r.id) || !r.checker_cluster_id));
      const state: PublicState =
        r.paused_at || cutOff
          ? 'unknown'
          : r.state === 'up'
            ? 'operational'
            : r.state === 'slow'
              ? 'slow'
              : r.state === 'down'
                ? 'down'
                : 'unknown';
      return [r.id, state];
    }),
  );
}

/** When the last outage that has ended ended (ms), within the history read; null if none. */
function lastOutageEnd(h: MonitorHistory, t: number): number | null {
  const ends = h.down.map(([, b]) => b).filter((b) => b < t);
  return ends.length ? Math.max(...ends) : null;
}

/** The figures every service carries, from its history: uptime over each window. */
function figures(h: MonitorHistory, t: number) {
  return {
    uptime24h: uptimeOver(h, t - DAY, t).uptime,
    uptime7d: uptimeOver(h, t - 7 * DAY, t).uptime,
    uptime30d: uptimeOver(h, t - 30 * DAY, t).uptime,
    uptime90d: uptimeOver(h, t - 90 * DAY, t).uptime,
  };
}

const sel = (ids: readonly string[]) =>
  ids.length === 1 ? `{monitor_id="${ids[0]}"}` : `{monitor_id=~"${ids.join('|')}"}`;
const rounded = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v);

/**
 * Each monitor's median response over the last 24 hours (ms), from VictoriaMetrics, as the
 * monitor page reads it; an empty map when the store doesn't answer (the page shows none).
 */
async function usual24h(
  deps: SnapshotDeps,
  orgId: string,
  ids: readonly string[],
  t: number,
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (!deps.victoria || !ids.length) return out;
  try {
    const series = await deps.victoria.query(
      authorisedScope(orgId),
      `quantile_over_time(0.5, ${UPTIME_SERIES.response}${sel(ids)}[1d])`,
      Math.floor(t / 1000),
    );
    for (const s of series) {
      const id = s.labels.monitor_id;
      if (id && ids.includes(id)) out.set(id, rounded(s.points[0]?.[1]));
    }
  } catch {
    // The page shows no time rather than fail.
  }
  return out;
}

/** Builds the public snapshot of one page. The only reader of an org's data for the status host. */
export async function buildSnapshot(deps: SnapshotDeps, page: PageRow): Promise<PublicSnapshot> {
  const t = (deps.now ?? Date.now)();
  const from90 = t - 90 * DAY;
  return withOrg(page.org_id, async () => {
    const { db } = deps;
    const rows = await shownRows(db, page.org_id);
    const ids = rows.map((r) => r.id);
    const [hist, states, outages, plan, usual] = await Promise.all([
      histories(db, deps.systemDb, rows, from90, t),
      statesOf(deps, rows),
      ids.length
        ? db
            .selectFrom('uptime_incidents')
            .select(['monitor_id', 'started_at', 'ended_at'])
            .where('monitor_id', 'in', ids)
            .where('kind', '=', 'down')
            .where('ended_at', 'is not', null)
            .where('started_at', '>=', new Date(from90))
            .orderBy('started_at', 'desc')
            .limit(OUTAGES)
            .execute()
        : Promise.resolve([]),
      deps.planOf(page.org_id),
      page.show_response_times
        ? usual24h(deps, page.org_id, ids, t)
        : Promise.resolve(new Map<string, number | null>()),
    ]);
    const nameOf = new Map(rows.map((r) => [r.id, r.public_name]));

    const monitors = rows.map((r) => {
      const h = hist.get(r.id)!;
      const state = states.get(r.id)!;
      const f = figures(h, t);
      return {
        name: r.public_name,
        state,
        since: state === 'down' || state === 'slow' ? r.state_since.getTime() : null,
        uptime90d: f.uptime90d,
        days: strip(h, from90, t, 90, 15 * 60_000),
        dayFacts: dayFacts(h, from90, t, 90),
        id: r.public_id,
        checkedEveryS: r.interval_s,
        uptime24h: f.uptime24h,
        uptime7d: f.uptime7d,
        uptime30d: f.uptime30d,
        lastOutageEndedAt: lastOutageEnd(h, t),
        ...(page.show_response_times ? { responseMs: usual.get(r.id) ?? null } : {}),
      };
    });

    const worst = monitors.some((m) => m.state === 'down')
      ? 'down'
      : monitors.some((m) => m.state === 'slow')
        ? 'slow'
        : monitors.some((m) => m.state === 'operational')
          ? 'operational'
          : 'unknown';
    const problemSince = monitors
      .filter((m) => m.state === worst && m.since !== null)
      .map((m) => m.since!);
    const removable = plan ? uptimePlan(plan).removeWatchlogLine : false;

    return checkSnapshot({
      name: page.name,
      slug: page.slug,
      logo: page.logo_updated_at ? page.logo_updated_at.getTime() : null,
      generatedAt: t,
      overall: {
        state: worst,
        since: problemSince.length ? Math.min(...problemSince) : null,
      },
      monitors,
      outages: outages.map((o) => ({
        name: nameOf.get(o.monitor_id)!,
        startedAt: o.started_at.getTime(),
        endedAt: o.ended_at!.getTime(),
      })),
      noindex: page.noindex,
      watchlogLine: removable ? page.watchlog_line : true,
    });
  });
}

// ---------------------------------------------------------------- one service (ADR-291)

/** The response chart's ranges, as `?range=` names them. */
export const RANGES = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY } as const;
export type RangeName = keyof typeof RANGES;
/**
 * `?range=` as the page reads it: anything else is the first. Its own keys only: `toString`
 * or `constructor` is not a range (the status host's cache keeps one copy for all of those).
 */
export const rangeOf = (raw: unknown): RangeName =>
  typeof raw === 'string' && Object.hasOwn(RANGES, raw) ? (raw as RangeName) : '24h';
/** At most this many points a chart (the monitor page's rule). */
const MAX_POINTS = 240;
/**
 * The 24 hours show each check (ADR-292) when there are at most about this many: a monitor
 * checked every 5 minutes or less often, or one newer than that many checks.
 */
const MAX_CHECKS = 300;

const Stretch = Type.Object({ from: Type.Number(), to: Type.Number() }, strict);

export const PublicServiceS = Type.Object(
  {
    /** The page around it: its header and footer. */
    page: Type.Object(
      {
        name: Type.String({ minLength: 1, maxLength: 80 }),
        slug: Type.String({ pattern: SLUG_RE.source }),
        logo: N,
        noindex: Type.Boolean(),
        watchlogLine: Type.Boolean(),
      },
      strict,
    ),
    generatedAt: Type.Number(),
    service: Type.Object(
      {
        id: Type.String({ pattern: SERVICE_ID.source }),
        name: Type.String({ minLength: 1, maxLength: 60 }),
        state: PublicState,
        /** Down or slow: since when (ms); null otherwise. */
        since: N,
        checkedEveryS: Type.Number(),
        /** When it was added (ms): nothing is drawn before it. */
        checkedSince: Type.Number(),
        uptime24h: N,
        uptime7d: N,
        uptime30d: N,
        uptime90d: N,
        lastOutageEndedAt: N,
        /** 90 days, oldest first. */
        days: Type.Array(PublicBar, { maxItems: 90 }),
        /** The same 90 days as drawn (ADR-303). */
        dayFacts: PublicDays,
        /** Its outages that ended, the last 90 days, newest first. */
        outages: Type.Array(
          Type.Object({ startedAt: Type.Number(), endedAt: Type.Number() }, strict),
          {
            maxItems: OUTAGES,
          },
        ),
      },
      strict,
    ),
    /** Absent when the page doesn't show response times. */
    response: Type.Optional(
      Type.Object(
        {
          range: Type.Union([Type.Literal('24h'), Type.Literal('7d'), Type.Literal('30d')]),
          /** The chart's span (ms): from the range's start, or the monitor's if newer. */
          from: Type.Number(),
          to: Type.Number(),
          stepS: Type.Number(),
          /**
           * Each point is one check (its time and answer), not a step's median (ADR-292): the
           * 24 hours, when the checks fit. Then stepS is the monitor's interval.
           */
          perCheck: Type.Optional(Type.Boolean()),
          /** Over the range (ms): the median, the fastest and the slowest answer. */
          usualMs: N,
          fastestMs: N,
          slowestMs: N,
          /**
           * [time (ms), the step's median (ms), or the check's answer, or null: no answer]. A
           * step without a check has no point (ADR-292); the line breaks across it.
           */
          points: Type.Array(Type.Array(N, { minItems: 2, maxItems: 2 }), {
            maxItems: MAX_CHECKS + 30,
          }),
          /** Its outages in the span: the line stops there. */
          noAnswer: Type.Array(Stretch, { maxItems: 200 }),
        },
        strict,
      ),
    ),
  },
  strict,
);
export type PublicService = Static<typeof PublicServiceS>;

/** Throws unless the service's snapshot is exactly the allow-listed shape. */
export function checkService(s: unknown): PublicService {
  if (!Value.Check(PublicServiceS, s)) {
    const first = [...Value.Errors(PublicServiceS, s)][0];
    throw new SnapshotSchemaError(
      `The service snapshot has a field it may not have: ${first ? JSON.stringify(first) : 'unknown'}`,
    );
  }
  return s;
}

type Points = (number | null)[][];

/**
 * Each check in the span (ADR-292), read a minute at a time: the last check of each minute,
 * its time, and whether a check in it failed. Null when there are more than MAX_CHECKS (a
 * monitor whose interval was shorter earlier in the day): the steps are drawn instead.
 */
async function checksOf(
  victoria: VictoriaQueryClient,
  orgId: string,
  s: string,
  from: number,
  t: number,
  inOutage: (a: number, b: number) => boolean,
): Promise<Points | null> {
  const scope = authorisedScope(orgId);
  const start = Math.floor(from / 1000 / 60) * 60 + 60;
  const end = Math.ceil(t / 1000 / 60) * 60;
  const [ups, times, answers] = await Promise.all([
    victoria.queryRange(scope, `min_over_time(${UPTIME_SERIES.up}${s}[60s])`, start, end, 60),
    victoria.queryRange(scope, `tlast_over_time(${UPTIME_SERIES.up}${s}[60s])`, start, end, 60),
    victoria.queryRange(
      scope,
      `last_over_time(${UPTIME_SERIES.response}${s}[60s])`,
      start,
      end,
      60,
    ),
  ]);
  const timeAt = new Map((times[0]?.points ?? []).map(([x, v]) => [x, v]));
  const msAt = new Map((answers[0]?.points ?? []).map(([x, v]) => [x, v]));
  const points: Points = [];
  for (const [x, up] of ups[0]?.points ?? []) {
    if (up === null) continue;
    const at = Math.round((timeAt.get(x) ?? x) * 1000);
    if (at < from || at > t) continue;
    const ms = msAt.get(x);
    if (up === 0 || inOutage(at, at + 1)) points.push([at, null]);
    else if (ms !== undefined && ms !== null) points.push([at, Math.round(ms)]);
    if (points.length > MAX_CHECKS + 20) return null;
  }
  return points;
}

/**
 * The response chart of one monitor over a range, from VictoriaMetrics, never its raw points
 * past a day. The 24 hours show each check when they fit (ADR-292); otherwise each point is a
 * step's median (at most 240 steps, at least its interval). One quantile query gives the
 * range's median, fastest and slowest. The span starts where the monitor does when it is newer
 * than the range. A failed check, a step with one, or one inside an outage is null: the line
 * stops there. A step without a check has no point. A measurement's private report draws
 * its chart with it too (measurements/report.ts).
 */
export async function responseOf(
  deps: Pick<SnapshotDeps, 'victoria'>,
  orgId: string,
  r: Pick<ShownRow, 'id' | 'interval_s' | 'created_at'>,
  down: readonly Span[],
  range: RangeName,
  t: number,
): Promise<NonNullable<PublicService['response']>> {
  const from = Math.max(t - RANGES[range], r.created_at.getTime());
  const spanS = Math.max(0, Math.floor((t - from) / 1000));
  const stepS = Math.max(r.interval_s, Math.ceil(spanS / MAX_POINTS / 60) * 60, 60);
  const noAnswer = merge(down, from, t).map(([a, b]) => ({ from: a, to: b }));
  const empty = {
    range,
    from,
    to: t,
    stepS,
    usualMs: null,
    fastestMs: null,
    slowestMs: null,
    points: [] as Points,
    noAnswer,
  };
  if (!deps.victoria || spanS < 60) return empty;
  const victoria = deps.victoria;
  // Steps on a grid, each point the end of its step (the monitor page's), the last one now.
  const nowS = Math.floor(t / 1000);
  const end = Math.ceil(nowS / stepS) * stepS;
  const start = Math.floor(from / 1000 / stepS) * stepS + stepS;
  const scope = authorisedScope(orgId);
  const s = sel([r.id]);
  const outage = merge(down);
  const inOutage = (a: number, b: number) => outage.some(([x, y]) => x < b && y > a);
  const steps = async (): Promise<Points> => {
    const [medians, ups] = await Promise.all([
      victoria.queryRange(
        scope,
        `quantile_over_time(0.5, ${UPTIME_SERIES.response}${s}[${stepS}s])`,
        start,
        end,
        stepS,
      ),
      victoria.queryRange(
        scope,
        `min_over_time(${UPTIME_SERIES.up}${s}[${stepS}s])`,
        start,
        end,
        stepS,
      ),
    ]);
    const failed = new Set((ups[0]?.points ?? []).filter(([, v]) => v === 0).map(([x]) => x));
    const medianAt = new Map((medians[0]?.points ?? []).map(([x, v]) => [x, v]));
    const points: Points = [];
    for (let x = start; x <= end; x += stepS) {
      const at = Math.min(x * 1000, t);
      const stepFrom = Math.max((x - stepS) * 1000, from);
      const v = medianAt.get(x);
      if (failed.has(x) || inOutage(stepFrom, at)) points.push([at, null]);
      else if (v !== undefined && v !== null) points.push([at, Math.round(v)]);
    }
    return points;
  };
  try {
    const perCheck = range === '24h' && spanS <= r.interval_s * MAX_CHECKS;
    const [q, checks] = await Promise.all([
      victoria.query(
        scope,
        `quantiles_over_time("phi", 0, 0.5, 1, ${UPTIME_SERIES.response}${s}[${spanS}s])`,
        nowS,
      ),
      perCheck ? checksOf(victoria, orgId, s, from, t, inOutage) : Promise.resolve(null),
    ]);
    const phi = (p: string) => rounded(q.find((x) => x.labels.phi === p)?.points[0]?.[1]);
    return {
      ...empty,
      ...(checks ? { stepS: r.interval_s, perCheck: true } : {}),
      usualMs: phi('0.5'),
      fastestMs: phi('0'),
      slowestMs: phi('1'),
      points: checks ?? (await steps()),
    };
  } catch {
    // The store didn't answer: the section says there is nothing to show.
    return empty;
  }
}

export async function buildService(
  deps: SnapshotDeps,
  page: PageRow,
  publicId: string,
  range: RangeName,
): Promise<PublicService | null> {
  if (!SERVICE_ID.test(publicId)) return null;
  const t = (deps.now ?? Date.now)();
  const from90 = t - 90 * DAY;
  return withOrg(page.org_id, async () => {
    const { db } = deps;
    const [r] = await shownRows(db, page.org_id, publicId);
    if (!r) return null;
    const [hist, states, outages, plan] = await Promise.all([
      histories(db, deps.systemDb, [r], from90, t),
      statesOf(deps, [r]),
      db
        .selectFrom('uptime_incidents')
        .select(['started_at', 'ended_at'])
        .where('monitor_id', '=', r.id)
        .where('kind', '=', 'down')
        .where('ended_at', 'is not', null)
        .where('started_at', '>=', new Date(from90))
        .orderBy('started_at', 'desc')
        .limit(OUTAGES)
        .execute(),
      deps.planOf(page.org_id),
    ]);
    const h = hist.get(r.id)!;
    const state = states.get(r.id)!;
    const f = figures(h, t);
    const removable = plan ? uptimePlan(plan).removeWatchlogLine : false;
    const response = page.show_response_times
      ? await responseOf(deps, page.org_id, r, h.down, range, t)
      : undefined;
    return checkService({
      page: {
        name: page.name,
        slug: page.slug,
        logo: page.logo_updated_at ? page.logo_updated_at.getTime() : null,
        noindex: page.noindex,
        watchlogLine: removable ? page.watchlog_line : true,
      },
      generatedAt: t,
      service: {
        id: r.public_id,
        name: r.public_name,
        state,
        since: state === 'down' || state === 'slow' ? r.state_since.getTime() : null,
        checkedEveryS: r.interval_s,
        checkedSince: r.created_at.getTime(),
        ...f,
        lastOutageEndedAt: lastOutageEnd(h, t),
        days: strip(h, from90, t, 90, 15 * 60_000),
        dayFacts: dayFacts(h, from90, t, 90),
        outages: outages.map((o) => ({
          startedAt: o.started_at.getTime(),
          endedAt: o.ended_at!.getTime(),
        })),
      },
      ...(response ? { response } : {}),
    });
  });
}

/** How long a snapshot is served before it is built again. */
export const SNAPSHOT_TTL_MS = 30_000;
const MAX_CACHED = 5_000;

/**
 * Snapshots per page, rebuilt at most every 30 s (and when the page's settings change). One
 * build at a time per page: visitors arriving together share it.
 */
export class StatusSnapshots {
  private cache = new Map<string, { at: number; key: string; snap: Promise<PublicSnapshot> }>();

  constructor(private deps: SnapshotDeps) {}

  get(page: PageRow): Promise<PublicSnapshot> {
    const now = (this.deps.now ?? Date.now)();
    const key = `${page.slug}|${page.updated_at.getTime()}`;
    const hit = this.cache.get(page.org_id);
    if (hit && hit.key === key && now - hit.at < SNAPSHOT_TTL_MS) return hit.snap;
    const snap = buildSnapshot(this.deps, page);
    // A failed build isn't kept: the next visitor tries again.
    snap.catch(() => {
      if (this.cache.get(page.org_id)?.snap === snap) this.cache.delete(page.org_id);
    });
    this.cache.delete(page.org_id);
    this.cache.set(page.org_id, { at: now, key, snap });
    if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
    return snap;
  }

  private services = new Map<
    string,
    { at: number; key: string; snap: Promise<PublicService | null> }
  >();

  /** One service's snapshot per range, kept as the page's: 30 s, or until the page changes. */
  service(page: PageRow, publicId: string, range: RangeName): Promise<PublicService | null> {
    const now = (this.deps.now ?? Date.now)();
    const key = `${page.slug}|${page.updated_at.getTime()}`;
    const at = `${page.org_id}|${publicId}|${range}`;
    const hit = this.services.get(at);
    if (hit && hit.key === key && now - hit.at < SNAPSHOT_TTL_MS) return hit.snap;
    const snap = buildService(this.deps, page, publicId, range);
    snap.catch(() => {
      if (this.services.get(at)?.snap === snap) this.services.delete(at);
    });
    this.services.delete(at);
    this.services.set(at, { at: now, key, snap });
    if (this.services.size > MAX_CACHED) {
      this.services.delete(this.services.keys().next().value!);
    }
    return snap;
  }
}
