// SPDX-License-Identifier: AGPL-3.0-only
// PHP-FPM's page on one scroll (1.7; the design AppPhpFpm in the one-page style): "Right
// now", the chart with its views (Workers, Requests, Request time, Memory), 01 where the work
// goes (URLs or scripts → pools → what the workers hold open), 02 slow requests worst first,
// 03 why workers are busy, and four cards (Pools, Memory, Listen queue, Restarts).
//
// Two sources: the pool's status page (watchlog_phpfpm_*{service=<id>}, every pool) and what
// the agents read where PHP-FPM runs (watchlog_phpfpm_*{<owner>}: the error and slow logs
// counted, the workers' processes and the connections they hold; nginxlog/phpfpm.go). Busy
// and idle workers, the queue and request times come from the status page only; the hero's
// numbers are the chart's last points, so they agree.
import { anyOf, escapeLabelValue } from '../../query/catalog.js';
import { sourceMatchers } from '../../query/nginx.js';
import { lastPoint, sumPoints } from './nginx-page.js';
import {
  changeWords,
  CHANGE_LOOKBACK_S,
  chartMarkers,
  goingSince,
  lastBefore,
  type Marker,
} from './changes.js';
import { history, pastEvents, rightNow, showsNow, zoomed } from './one-page.js';
import { instant, one, peaks, peakStack, range, windowOf } from './query.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  CausesPanel,
  ChartPanel,
  HeroPanel,
  Link,
  PageContext,
  Panel,
  Point,
  RowsPanel,
  SankeyNode,
  SankeyPanel,
  Severity,
  SummariesPanel,
  Text,
} from './types.js';
import { NOT_KNOWN } from './types.js';

export const P = 'integrations.php-fpm.page';
/** The item tabs (a drawer each), by the panels route's parameters. */
export const TAB = { pool: 'pool', script: 'script' } as const;
/** Every rate and average on the page is over this window. */
export const W = '5m';

const v = (rows: QuerySeries[]) => rows[0]?.points[0]?.[1] ?? null;
const q = (s: string) => `"${escapeLabelValue(s)}"`;
export const itemLink = (tab: string, id: string, name = id): Link => ({
  kind: 'item',
  tab,
  id,
  name,
});
const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
/** "26 MB", "1.2 GB" (a card's words). */
export const mb = (b: number | null) =>
  b === null ? '—' : b >= 1e9 ? `${round(b / 1e9)} GB` : `${Math.round(b / 1e6)} MB`;

// ---- Sources -------------------------------------------------------------------------

export interface Src {
  /** The status page's matcher (service=<id>). */
  s: string;
  /** The agents' series on PHP-FPM's machine (its workload, container or unit), when there. */
  node: string | null;
  /** The status page answers (its series are there). */
  status: boolean;
  /**
   * How the agent tied the open connections to the pool's processes: their own sockets
   * (servers), the workers' user (nobody else beside it runs as that user), or not at all
   * (another process shares the user and the network: nothing is drawn).
   */
  attribution: 'sockets' | 'uid' | 'none' | null;
}

export async function sourceOf(ctx: PageContext): Promise<Src> {
  const s = one(ctx.row.id);
  const owner = sourceMatchers(ctx.row.target as Parameters<typeof sourceMatchers>[0]);
  const [st, node, attr] = await Promise.all([
    instant(ctx, `count(last_over_time(watchlog_phpfpm_processes{${s}}[1h]))`),
    owner
      ? instant(ctx, `count(last_over_time(watchlog_phpfpm_workers_running{${owner}}[1h]))`)
      : Promise.resolve([] as QuerySeries[]),
    owner
      ? instant(
          ctx,
          `max by (method) (last_over_time(watchlog_phpfpm_worker_connections_attribution{${owner}}[15m]))`,
        )
      : Promise.resolve([] as QuerySeries[]),
  ]);
  const m = attr.map((r) => r.labels.method);
  const attribution = m.includes('none')
    ? 'none'
    : m.includes('uid')
      ? 'uid'
      : m.includes('sockets')
        ? 'sockets'
        : null;
  return {
    s,
    node: owner && (v(node) ?? 0) > 0 ? owner : null,
    status: (v(st) ?? 0) > 0,
    attribution,
  };
}

// ---- Pools: one query each, every section reads them --------------------------------------

export interface Pool {
  name: string;
  busy: number;
  idle: number;
  /** The last read, not W's average: "Right now"'s sentence and its numbers. */
  now?: { busy: number; idle: number; queue: number };
  /** pm.max_children (servers: the configuration; static pools: all their workers). */
  limit: number | null;
  queue: number;
  /** Times pm.max_children was reached in W. */
  reached: number;
  rps: number;
  p95: number | null;
  memory: number | null;
  pm: string | null;
  severity?: Severity;
}

export async function poolsOf(ctx: PageContext, src: Src): Promise<Pool[]> {
  const s = src.s;
  const n = src.node;
  const none = Promise.resolve([] as QuerySeries[]);
  const [st, queue, reached, rps, p95, info, limit, mem, logReached, stNow, queueNow] =
    await Promise.all([
      instant(ctx, `sum by (pool, state) (avg_over_time(watchlog_phpfpm_processes{${s}}[${W}]))`),
      instant(ctx, `max by (pool) (max_over_time(watchlog_phpfpm_listen_queue{${s}}[${W}]))`),
      instant(
        ctx,
        `sum by (pool) (increase(watchlog_phpfpm_max_children_reached_total{${s}}[${W}]))`,
      ),
      instant(ctx, `sum by (pool) (rate(watchlog_phpfpm_accepted_connections_total{${s}}[${W}]))`),
      instant(
        ctx,
        `max by (pool) (max_over_time(watchlog_phpfpm_request_duration_seconds{${s},quantile="0.95"}[${W}]))`,
      ),
      instant(ctx, `max by (pool, pm) (last_over_time(watchlog_phpfpm_info{${s}}[1h]))`),
      n
        ? instant(
            ctx,
            `max by (pool) (last_over_time(watchlog_phpfpm_pool_setting{${n},setting="pm.max_children"}[1h]))`,
          )
        : none,
      n
        ? instant(
            ctx,
            `sum by (pool) (last_over_time(watchlog_phpfpm_workers_memory_bytes{${n}}[${W}]))`,
          )
        : none,
      n
        ? instant(
            ctx,
            `sum by (pool) (increase(watchlog_phpfpm_log_events_total{${n},event="max_children"}[${W}]))`,
          )
        : none,
      instant(ctx, `sum by (pool, state) (watchlog_phpfpm_processes{${s}})`),
      instant(ctx, `max by (pool) (watchlog_phpfpm_listen_queue{${s}})`),
    ]);
  const by = (rows: QuerySeries[], pool: string) =>
    rows.find((r) => (r.labels.pool ?? '') === pool)?.points[0]?.[1] ?? null;
  const names = new Set<string>();
  for (const r of [...st, ...info, ...mem]) if (r.labels.pool) names.add(r.labels.pool);
  const out: Pool[] = [];
  for (const name of names) {
    const busy = st.find((r) => r.labels.pool === name && r.labels.state === 'active');
    const idle = st.find((r) => r.labels.pool === name && r.labels.state === 'idle');
    const b = busy?.points[0]?.[1] ?? 0;
    const i = idle?.points[0]?.[1] ?? 0;
    const pm = info.find((r) => r.labels.pool === name)?.labels.pm ?? null;
    const lim = by(limit, name) ?? (pm === 'static' && b + i > 0 ? Math.round(b + i) : null);
    const last = (state: string) =>
      stNow.find((r) => r.labels.pool === name && r.labels.state === state)?.points[0]?.[1] ?? 0;
    const p: Pool = {
      name,
      busy: b,
      idle: i,
      now: { busy: last('active'), idle: last('idle'), queue: by(queueNow, name) ?? 0 },
      limit: lim,
      queue: by(queue, name) ?? 0,
      reached: Math.max(by(reached, name) ?? 0, by(logReached, name) ?? 0),
      rps: by(rps, name) ?? 0,
      p95: by(p95, name),
      memory: by(mem, name),
      pm,
    };
    const full = p.limit ? p.busy >= p.limit - 0.5 : p.idle < 0.5 && p.busy > 0;
    p.severity =
      p.reached >= 1 || (full && p.queue > 0)
        ? 'critical'
        : p.queue > 0 || (p.limit && p.busy / p.limit >= 0.8)
          ? 'warning'
          : undefined;
    out.push(p);
  }
  return out.sort((a, b) => sevRank(b.severity) - sevRank(a.severity) || b.busy - a.busy);
}

const sevRank = (s?: Severity) =>
  s === 'critical' ? 3 : s === 'warning' ? 2 : s === 'info' ? 1 : 0;

// ---- What the workers hold open ------------------------------------------------------------

export interface Dest {
  /** "172.27.0.2:3306" */
  addr: string;
  /** The workload or container behind it, when the agents know it. */
  label: string;
  pool: string | null;
  conns: number;
  open?: Link;
  /** A monitored application listening there. */
  app?: { id: string; name: string; type: string };
  /** For a monitored database: connections in use and its limit. */
  dbUsed?: number | null;
  dbMax?: number | null;
}

export async function destsOf(ctx: PageContext, src: Src): Promise<Dest[]> {
  if (!src.node) return [];
  const rows = await instant(
    ctx,
    `max by (pool, dest, dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst_service, dst) (avg_over_time(watchlog_phpfpm_worker_connections{${src.node}}[${W}]))`,
  );
  if (!rows.length) return [];
  const apps = await ctx.db
    .selectFrom('integrations')
    .select(['id', 'name', 'type', 'target'])
    .where('cluster_id', '=', ctx.row.cluster_id)
    .where('type', 'in', ['mysql', 'postgres', 'redis', 'mongodb', 'rabbitmq', 'kafka'])
    .execute();
  const out: Dest[] = [];
  for (const r of rows) {
    const l = r.labels;
    const conns = r.points[0]?.[1] ?? 0;
    if (conns <= 0) continue;
    const port = (l.dest ?? '').split(':').pop() ?? '';
    let open: Link | undefined;
    let label = l.dest ?? '';
    if (l.dst_workload && l.dst_namespace && l.dst_workload_kind) {
      open = {
        kind: 'workload',
        id: `${l.dst_namespace}/${l.dst_workload_kind}/${l.dst_workload}`,
        name: l.dst_workload,
      };
      label = l.dst_workload;
    } else if (l.dst_kind === 'container' && l.dst) {
      open = { kind: 'container', id: l.dst, name: l.dst };
      label = l.dst;
    } else if (l.dst_service || l.dst) label = l.dst_service || l.dst || label;
    const app = apps.find((a) => {
      const t = (a.target ?? {}) as Record<string, unknown>;
      if (t.port !== undefined && String(t.port) !== port) return false;
      if (t.kind === 'workload')
        return t.namespace === l.dst_namespace && t.workload === l.dst_workload;
      if (t.kind === 'container') return t.container === l.dst;
      if (t.kind === 'compose') return t.compose_service === l.dst || t.compose_service === label;
      if (t.kind === 'address') return t.address === l.dest;
      return false;
    });
    out.push({
      addr: l.dest ?? '',
      label,
      pool: l.pool || null,
      conns,
      ...(open ? { open } : {}),
      ...(app ? { app: { id: app.id, name: app.name, type: app.type } } : {}),
    });
  }
  // A monitored database: how full its connections are (out of connections is the demo's cause).
  await Promise.all(
    out
      .filter((d) => d.app && (d.app.type === 'mysql' || d.app.type === 'postgres'))
      .map(async (d) => {
        const s = one(d.app!.id);
        const [used, max] =
          d.app!.type === 'mysql'
            ? await Promise.all([
                instant(ctx, `sum(watchlog_mysql_threads_connected{${s}})`),
                instant(ctx, `max(watchlog_mysql_setting{${s},name="max_connections"})`),
              ])
            : await Promise.all([
                instant(ctx, `sum(watchlog_postgres_backends{${s},db=""})`),
                instant(ctx, `max(watchlog_postgres_setting{${s},name="max_connections"})`),
              ]);
        d.dbUsed = v(used);
        d.dbMax = v(max);
      }),
  );
  return out.sort((a, b) => b.conns - a.conns);
}

/** A database at (or within one of) its connection limit. */
const dbFull = (d: Dest) =>
  d.dbUsed != null && d.dbMax != null && d.dbMax > 0 && d.dbUsed >= d.dbMax - 1;

// ---- The slow log --------------------------------------------------------------------------

export interface Slow {
  pool: string;
  script: string;
  fn: string;
  kind: string;
  /** Entries in the page's range. */
  n: number;
  /** When the current run of them began (six hours back); null when it is over or older. */
  since: number | null;
}

export interface SlowData {
  rows: Slow[];
  /** PHP-FPM couldn't trace (no CAP_SYS_PTRACE): its slow log stays empty. */
  ptraceDenied: number;
  /** The status page's own count of slow requests in the range. */
  statusSlow: number;
  events: Record<string, number>;
  eventsSince: Record<string, number | null>;
}

export async function slowOf(ctx: PageContext, src: Src): Promise<SlowData> {
  // Six hours a minute at a time, whatever the range: the first entry of a long range is an
  // earlier fault's, and a step of ten minutes dates this one late.
  const past = history(ctx);
  const R = `${ctx.range}s`;
  const n = src.node;
  const none = Promise.resolve([] as QuerySeries[]);
  const [rows, since, events, evSince, statusSlow] = await Promise.all([
    n
      ? instant(
          ctx,
          `sum by (pool, script, function, kind) (increase(watchlog_phpfpm_slow_requests_logged_total{${n}}[${R}])) > 0`,
        )
      : none,
    n
      ? range(
          past,
          `sum by (pool, script, function, kind) (increase(watchlog_phpfpm_slow_requests_logged_total{${n}}[1m]))`,
        )
      : none,
    n
      ? instant(ctx, `sum by (event) (increase(watchlog_phpfpm_log_events_total{${n}}[${R}])) > 0`)
      : none,
    n ? range(past, `sum by (event) (increase(watchlog_phpfpm_log_events_total{${n}}[1m]))`) : none,
    instant(ctx, `sum(increase(watchlog_phpfpm_slow_requests_total{${src.s}}[${R}]))`),
  ]);
  // Entries come now and then: five quiet minutes end a run.
  const first = (pts: Point[]) => goingSince(pastEvents(ctx, pts), 5);
  const ev: Record<string, number> = {};
  const evS: Record<string, number | null> = {};
  for (const r of events) ev[r.labels.event ?? ''] = Math.round(r.points[0]?.[1] ?? 0);
  for (const r of evSince) evS[r.labels.event ?? ''] = first(r.points);
  return {
    rows: rows
      .map((r) => {
        const l = r.labels;
        const s = since.find(
          (x) =>
            x.labels.pool === l.pool &&
            x.labels.script === l.script &&
            x.labels.function === l.function,
        );
        return {
          pool: l.pool ?? '',
          script: l.script ?? '',
          fn: l.function ?? '',
          kind: l.kind ?? 'php',
          n: Math.round(r.points[0]?.[1] ?? 0),
          since: s ? first(s.points) : null,
        };
      })
      .filter((r) => r.n > 0)
      .sort((a, b) => b.n - a.n),
    ptraceDenied: ev.ptrace_denied ?? 0,
    statusSlow: Math.round(v(statusSlow) ?? 0),
    events: ev,
    eventsSince: evS,
  };
}

// ---- The page ------------------------------------------------------------------------------

/** What "Right now", its sentence and its cause read: the last hour's, whatever the chart shows. */
async function nowOf(ctx: PageContext, src: Src) {
  const [pools, dests, slow, chart, queue] = await Promise.all([
    poolsOf(ctx, src),
    destsOf(ctx, src),
    slowOf(ctx, src),
    chartQueries(ctx, src),
    range(history(ctx), `sum(watchlog_phpfpm_listen_queue{${src.s}})`),
  ]);
  const causes = causesOf(pools, dests, slow);
  // When the pool's trouble began: requests waiting, else the top cause.
  const since = pools[0]?.severity
    ? (goingSince(queue[0]?.points ?? []) ?? causes.items[0]?.since ?? null)
    : null;
  return { pools, dests, slow, chart, causes, since };
}

export async function phpFpmOnePage(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const src = await sourceOf(ctx);
  const same = showsNow(input);
  const [d, past, leftIn, cards] = await Promise.all([
    nowOf(ctx, src),
    same ? null : nowOf(rightNow(input), src),
    leftOf(ctx, src),
    cardQueries(ctx, src),
  ]);
  const now = past ?? d;
  const all = await markersOf(ctx, d.chart, [...d.dests, ...now.dests], input.now);
  // The change that explains the trouble is the one red pill; a later fix stays calm.
  const change = changeBefore(now.since, all);
  const sev = now.pools[0]?.severity;
  const markers = chartMarkers(all, windowOf(ctx.range, ctx.now, ctx.step), change, false).map(
    (m) => (m === change && sev ? { ...m, severity: sev } : m),
  );
  return [
    heroOf(
      chartOf(now.chart, []),
      now.pools,
      now.dests,
      now.causes,
      now.slow,
      src,
      now.since,
      change,
    ),
    chartOf(d.chart, markers),
    sankeyOf(leftIn, d.pools, d.dests, src),
    rowsOf(d.slow, leftIn, src),
    d.causes,
    summariesOf(cards, d.pools, d.slow, src),
  ];
}

// ---- Right now -----------------------------------------------------------------------------

const seriesOf = (chart: ChartPanel, view: string, id: string) =>
  chart.views.find((x) => x.id === view)?.series.find((s) => s.id === id)?.points ?? [];

/** The last change in the 30 minutes before the trouble began, else none: never a later one. */
export function changeBefore(since: number | null, markers: Marker[]): Marker | undefined {
  return lastBefore(
    markers.filter((m) => m.kind === 'rollout'),
    since,
    1800,
  );
}

export function heroOf(
  chart: ChartPanel,
  pools: Pool[],
  dests: Dest[],
  causes: CausesPanel,
  slow: SlowData,
  src: Src,
  /** When the trouble began, and the change before it. */
  since: number | null = null,
  change?: Marker,
): HeroPanel {
  const H = P + '.hero';
  // The numbers are the chart's last points: Workers (busy, all), Requests, Request time.
  const busy = lastPoint(seriesOf(chart, 'workers', 'busy'));
  const idle = lastPoint(seriesOf(chart, 'workers', 'idle'));
  const queue = lastPoint(seriesOf(chart, 'workers', 'queue'));
  const rps = lastPoint(sumPoints(rowsOfView(chart, 'requests')));
  const p95 = lastPoint(seriesOf(chart, 'time', 'p95'));
  const limit = pools.every((p) => p.limit !== null)
    ? pools.reduce((s, p) => s + (p.limit ?? 0), 0)
    : null;
  const all = busy === null && idle === null ? null : (busy ?? 0) + (idle ?? 0);
  const of = limit ?? all;
  const worst = pools[0];
  // A pool's severity looks five minutes back (the finding's window). The sentence is about
  // now: a pool that ran out and has free workers again says that, in the numbers beside it.
  const at = (p: Pool) =>
    pools.length === 1 && busy !== null
      ? { busy, idle: idle ?? 0, queue: queue ?? 0 }
      : (p.now ?? { busy: p.busy, idle: p.idle, queue: p.queue });
  const holds = (p: Pool, share: number) => {
    const n = at(p);
    const size = p.limit ?? n.busy + n.idle;
    return n.queue > 0 || (size > 0 && n.busy >= size * share);
  };
  const outNow = !!worst && holds(worst, 0.95);
  const nearNow = !!worst && holds(worst, 0.8);
  // Without the status page nothing says how many are busy now: the finding stands.
  const blind = busy === null;
  const numbers: HeroPanel['numbers'] = [
    {
      id: 'busy',
      labelKey: `${H}.n.busy`,
      value: busy === null ? null : Math.round(busy),
      of: of === null ? null : Math.round(of),
      unit: 'count',
      ...(worst?.severity && (nearNow || blind) ? { severity: worst.severity } : {}),
    },
    {
      id: 'queue',
      labelKey: `${H}.n.queue`,
      value: queue === null ? null : Math.round(queue),
      unit: 'count',
      ...((queue ?? 0) > 0 ? { severity: 'warning' as Severity } : {}),
    },
    { id: 'rps', labelKey: `${H}.n.rps`, value: rps, unit: 'per_second' },
    {
      id: 'p95',
      labelKey: `${H}.n.p95`,
      value: p95,
      unit: 'seconds',
      ...(p95 !== null && p95 > 1 ? { severity: 'warning' as Severity } : {}),
    },
  ];
  const base = { id: 'hero', title: `${H}.title`, span: 2 as const, state: 'ok' as const };
  if (!src.status && !src.node)
    return {
      ...base,
      kind: 'hero',
      severity: 'info',
      sentence: { key: `${H}.noData` },
      numbers,
    };
  const top = causes.items[0];
  // With one pool the sentence reads the numbers beside it, so the two never disagree.
  const allBusy = (pool: Pool): Text => {
    const t = allBusyOf(pool);
    // "and 0 requests wait for one" says nothing: without a queue, the busy workers alone.
    return t.values?.queue ? t : { ...t, key: `${H}.allBusyNoQueue` };
  };
  const allBusyOf = (pool: Pool): Text => ({
    key: `${H}.allBusy`,
    values:
      pools.length === 1 && busy !== null
        ? {
            busy: Math.round(busy),
            of: of ?? Math.round(busy + (idle ?? 0)),
            queue: Math.round(queue ?? 0),
          }
        : {
            busy: Math.round(at(pool).busy),
            of: pool.limit ?? Math.round(at(pool).busy + at(pool).idle),
            queue: Math.round(at(pool).queue),
          },
  });
  const waitLine = (pool: Pool): Text[] => {
    const d = dests.find((x) => x.pool === pool.name || x.pool === null);
    const out: Text[] = [];
    if (top && !top.id.startsWith('children:')) {
      const kind = top.id.slice(0, top.id.indexOf(':'));
      // Without a destination's name: "on a database", "on the network".
      const unnamed = (kind === 'database' || kind === 'network') && !top.title.values?.name;
      out.push({
        key: `${H}.why.${kind}${unnamed ? 'Any' : ''}`,
        values: top.title.values ?? {},
      });
    }
    if (d)
      out.push({
        key: dbFull(d) ? `${H}.holdFull` : `${H}.hold`,
        values: {
          n: Math.round(d.conns),
          name: d.label,
          used: d.dbUsed ?? null,
          max: d.dbMax ?? null,
        },
      });
    return out;
  };
  const sinceLine = (): Text[] =>
    since === null
      ? []
      : change
        ? [
            {
              key: `${H}.sinceAfter`,
              values: { at: since, change: changeWords(change), changeAt: change.at },
            },
          ]
        : [{ key: `${H}.since`, values: { at: since } }];
  if (worst?.severity === 'critical') {
    const d = dests.find((x) => x.pool === worst.name || x.pool === null);
    if (!outNow && !blind)
      return {
        ...base,
        kind: 'hero',
        severity: 'warning',
        sentence: { key: `${H}.ranOut`, values: { name: worst.name } },
        cause: [allBusy(worst), ...waitLine(worst), ...sinceLine()],
        target: 'causes',
        ...(d?.open ? { open: d.open } : {}),
        numbers,
      };
    return {
      ...base,
      kind: 'hero',
      severity: 'critical',
      sentence: { key: `${H}.outOfWorkers`, values: { name: worst.name } },
      cause: [allBusy(worst), ...waitLine(worst), ...sinceLine()],
      target: 'causes',
      ...(d?.open ? { open: d.open } : {}),
      numbers,
    };
  }
  const dWorst = worst && dests.find((x) => x.pool === worst.name || x.pool === null);
  const terminated = slow.events.terminated ?? 0;
  const crashed = (slow.events.crashed ?? 0) + (slow.events.killed ?? 0);
  if (worst?.severity === 'warning' && (nearNow || blind))
    return {
      ...base,
      kind: 'hero',
      severity: 'warning',
      sentence: { key: `${H}.nearlyOut`, values: { name: worst.name } },
      cause: [allBusy(worst), ...waitLine(worst), ...sinceLine()],
      target: 'causes',
      ...(dWorst?.open ? { open: dWorst.open } : {}),
      numbers,
    };
  if (terminated > 0 || crashed > 0)
    return {
      ...base,
      kind: 'hero',
      severity: 'warning',
      sentence: {
        key: terminated > 0 ? `${H}.terminated` : `${H}.crashed`,
        values: { n: terminated || crashed },
      },
      target: 'causes',
      numbers,
    };
  return {
    ...base,
    kind: 'hero',
    severity: 'ok',
    sentence: { key: `${H}.healthy` },
    cause: [
      {
        key: `${H}.healthyLine`,
        values: {
          n: pools.length,
          busy: Math.round(busy ?? 0),
          of: of === null ? null : Math.round(of),
        },
      },
    ],
    numbers,
  };
}

const rowsOfView = (chart: ChartPanel, view: string) =>
  (chart.views.find((x) => x.id === view)?.series ?? []).map((s) => ({
    labels: {},
    points: s.points,
  }));

// ---- The chart -----------------------------------------------------------------------------

interface ChartData {
  states: QuerySeries[];
  queue: QuerySeries[];
  limit: QuerySeries[];
  rps: QuerySeries[];
  time: QuerySeries[];
  memory: QuerySeries[];
  reqMemory: QuerySeries[];
  started: QuerySeries[];
}

async function chartQueries(ctx: PageContext, src: Src): Promise<ChartData> {
  const s = src.s;
  const n = src.node;
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const none = Promise.resolve([] as QuerySeries[]);
  const [states, queue, limit, rps, time, memory, reqMemory, started] = await Promise.all([
    // Each step's worst moment: the most busy workers, with the idle ones beside them then.
    peakStack(ctx, `sum by (state) (watchlog_phpfpm_processes{${s}})`, (at) =>
      at({ state: 'active' }),
    ),
    peaks(ctx, `sum(watchlog_phpfpm_listen_queue{${s}})`),
    n ? range(ctx, `sum(watchlog_phpfpm_pool_setting{${n},setting="pm.max_children"})`) : none,
    range(ctx, `sum by (pool) (rate(watchlog_phpfpm_accepted_connections_total{${s}}[2m]))`),
    peaks(ctx, `max by (quantile) (watchlog_phpfpm_request_duration_seconds{${s}})`),
    n ? peakStack(ctx, `sum by (pool) (watchlog_phpfpm_workers_memory_bytes{${n}})`) : none,
    peaks(ctx, `max(watchlog_phpfpm_request_memory_bytes_max{${s}})`),
    n
      ? range(
          ctx,
          `sum by (event) (increase(watchlog_phpfpm_log_events_total{${n},event=~"killed|crashed|max_children"}[${w.step}s])) > 0`,
        )
      : none,
  ]);
  return { states, queue, limit, rps, time, memory, reqMemory, started };
}

const TONES = ['blue', 'green', 'violet', 'amber'] as const;

export function chartOf(d: ChartData, markers: Marker[]): ChartPanel {
  const C = P + '.chart';
  const st = (state: string) => d.states.find((r) => r.labels.state === state)?.points ?? [];
  const quant = (qn: string) => d.time.find((r) => r.labels.quantile === qn)?.points ?? [];
  return {
    id: 'chart',
    title: `${C}.title`,
    kind: 'chart',
    span: 2,
    state: d.states.length || d.memory.length ? 'ok' : 'empty',
    views: [
      {
        id: 'workers',
        titleKey: `${C}.workers`,
        unit: 'count',
        totalKey: `${C}.all`,
        ...(d.states.length ? {} : { emptyKey: `${C}.needsStatus` }),
        series: [
          { id: 'busy', nameKey: `${C}.busy`, tone: 'amber', points: st('active'), stacked: true },
          {
            id: 'idle',
            nameKey: `${C}.idle`,
            tone: 'green',
            points: st('idle'),
            stacked: true,
            gradient: true,
          },
          ...(d.limit.length
            ? [
                {
                  id: 'limit',
                  nameKey: `${C}.limit`,
                  tone: 'red' as const,
                  points: d.limit[0]!.points,
                },
              ]
            : []),
          {
            id: 'queue',
            nameKey: `${C}.queue`,
            tone: 'violet',
            points: d.queue[0]?.points ?? [],
            right: 'count',
          },
        ],
      },
      {
        id: 'requests',
        titleKey: `${C}.requests`,
        unit: 'per_second',
        totalKey: `${C}.allRequests`,
        ...(d.rps.length ? {} : { emptyKey: `${C}.needsStatus` }),
        // One series per pool, named as PHP-FPM names them.
        series: d.rps.map((r, i) => ({
          id: `pool-${r.labels.pool ?? i}`,
          name: r.labels.pool ?? '',
          tone: TONES[i % 4]!,
          points: r.points,
          stacked: true,
          ...(i === 0 ? { gradient: true } : {}),
        })),
      },
      {
        id: 'time',
        titleKey: `${C}.time`,
        unit: 'seconds',
        ...(d.time.length ? {} : { emptyKey: `${C}.needsFull` }),
        series: [
          { id: 'p50', nameKey: `${C}.p50`, tone: 'green', points: quant('0.5') },
          { id: 'p95', nameKey: `${C}.p95`, tone: 'violet', points: quant('0.95') },
          { id: 'max', nameKey: `${C}.max`, tone: 'amber', points: quant('1') },
        ],
      },
      {
        id: 'memory',
        titleKey: `${C}.memory`,
        unit: 'bytes',
        ...(d.memory.length || d.reqMemory.length ? {} : { emptyKey: `${C}.needsAgent` }),
        series: d.memory.length
          ? d.memory.map((r, i) => ({
              id: `mem-${r.labels.pool ?? i}`,
              name: r.labels.pool ?? '',
              tone: TONES[i % 4]!,
              points: r.points,
              stacked: true,
              ...(i === 0 ? { gradient: true } : {}),
            }))
          : [
              {
                id: 'request',
                nameKey: `${C}.requestMemory`,
                tone: 'blue',
                points: d.reqMemory[0]?.points ?? [],
              },
            ],
      },
    ],
    markers,
  };
}

/** Rollouts of PHP-FPM's own workload and of what its workers hold open; its crashes. */
async function markersOf(
  ctx: PageContext,
  chart: ChartData,
  dests: Dest[],
  at: number,
): Promise<Marker[]> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const now = Math.floor(at / 1000);
  const t = ctx.row.target as {
    kind?: string;
    namespace?: string;
    workload_kind?: string;
    workload?: string;
    host?: string;
  };
  const targets = new Map<string, string>();
  if (t.kind === 'workload' && t.namespace && t.workload_kind && t.workload)
    targets.set(`${t.workload_kind}/${t.namespace}/${t.workload}`, t.workload);
  // On a server, whatever runs PHP-FPM (a unit, a container, a Compose service): its server's.
  if (t.kind !== 'workload' && t.host) targets.set(`Node/${t.host}`, t.host);
  for (const d of dests)
    if (d.open?.kind === 'workload') {
      const [ns, kind, name] = d.open.id.split('/');
      targets.set(`${kind}/${ns}/${name}`, d.label);
    }
  const out: Marker[] = [];
  if (targets.size) {
    const rows = await ctx.db
      .selectFrom('change_markers')
      .select(['kind', 'target', 'ts', 'details'])
      .where('cluster_id', '=', ctx.row.cluster_id)
      .where('kind', 'in', ['rollout', 'image', 'external'])
      .where('target', 'in', [...targets.keys()])
      .where('ts', '>=', new Date((Math.min(w.start, now - CHANGE_LOOKBACK_S) - 1800) * 1000))
      .where('ts', '<=', new Date(Math.max(w.end + w.step, now) * 1000))
      .orderBy('ts', 'desc')
      .limit(200)
      .execute();
    for (const r of rows) {
      const det = (typeof r.details === 'string' ? JSON.parse(r.details) : r.details) as {
        title?: string;
      } | null;
      const at = Math.floor(new Date(r.ts).getTime() / 1000);
      out.push({
        at,
        kind: 'rollout',
        text:
          r.kind === 'external' && det?.title
            ? { key: `${P}.marker.event`, values: { title: det.title, at } }
            : {
                key: `${P}.marker.rollout`,
                values: { name: targets.get(r.target) ?? r.target, at },
              },
        severity: 'info',
      });
    }
  }
  for (const r of chart.started) {
    const ev = r.labels.event ?? '';
    if (ev === 'max_children') continue;
    for (const [at, y] of r.points)
      if ((y ?? 0) > 0)
        out.push({
          at,
          kind: 'event',
          text: { key: `${P}.marker.${ev}`, values: { n: Math.round(y ?? 0), at } },
          severity: 'warning',
        });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---- 01 Where the work goes ---------------------------------------------------------------

/** The left column: URL patterns from a monitored Nginx in front, else the busy scripts. */
export interface Left {
  kind: 'urls' | 'scripts';
  /** Busy workers each takes (time in PHP-FPM a second), by pool when known. */
  items: { id: string; name: string; pool: string | null; busy: number; link?: Link }[];
  /** The Nginx in front, when its URLs are the left column. */
  nginx?: { id: string; name: string };
}

const MAX_LEFT = 6;

export async function leftOf(ctx: PageContext, src: Src): Promise<Left> {
  const urls = await nginxUrlsOf(ctx, src);
  if (urls) return urls;
  const rows = await instant(
    ctx,
    `sum by (pool, script) (avg_over_time(watchlog_phpfpm_busy_workers{${src.s}}[${W}]))`,
  );
  return {
    kind: 'scripts',
    items: rows
      .map((r) => ({
        id: `script ${r.labels.script ?? ''}`,
        name: r.labels.script ?? '',
        pool: r.labels.pool ?? null,
        busy: r.points[0]?.[1] ?? 0,
        link: itemLink(TAB.script, r.labels.script ?? '', r.labels.script ?? ''),
      }))
      .filter((x) => x.busy > 0)
      .sort((a, b) => b.busy - a.busy),
  };
}

/**
 * Nginx's URL patterns that reach this PHP-FPM: an Nginx monitored in the same cluster whose
 * upstream is this PHP-FPM's socket (same server), an address the agents resolve to its
 * workload, or a loopback address in the same pod. The time each pattern spends in the
 * upstream a second is the busy workers it takes.
 */
async function nginxUrlsOf(ctx: PageContext, src: Src): Promise<Left | null> {
  const t = ctx.row.target as Record<string, unknown>;
  const nginx = await ctx.db
    .selectFrom('integrations')
    .select(['id', 'name', 'target'])
    .where('cluster_id', '=', ctx.row.cluster_id)
    .where('type', '=', 'nginx')
    .execute();
  for (const n of nginx) {
    const nt = n.target as Parameters<typeof sourceMatchers>[0];
    const owner = sourceMatchers(nt);
    if (!owner) continue;
    let ups: string[] = [];
    const same = owner === sourceMatchers(t as Parameters<typeof sourceMatchers>[0]);
    if (same) {
      const r = await instant(
        ctx,
        `count by (upstream) (last_over_time(watchlog_nginx_upstream_requests_total{${owner},upstream=~"unix:.*|127\\\\..*|localhost.*|\\\\[::1\\\\].*"}[1h]))`,
      );
      ups = r.map((x) => x.labels.upstream ?? '');
    } else if (t.kind === 'native' && (nt as { host?: string }).host === t.host) {
      const r = await instant(
        ctx,
        `count by (upstream) (last_over_time(watchlog_nginx_upstream_requests_total{${owner},upstream=~"unix:.*fpm.*"}[1h]))`,
      );
      ups = r.map((x) => x.labels.upstream ?? '');
    } else if (t.kind === 'workload' || t.kind === 'container' || t.kind === 'compose') {
      const m =
        t.kind === 'workload'
          ? `dst_namespace=${q(String(t.namespace))},dst_workload=${q(String(t.workload))}`
          : t.kind === 'container'
            ? `dst=${q(String(t.container))}`
            : `dst=~${q(`.*${String(t.compose_service)}.*`)}`;
      const r = await instant(
        ctx,
        `count by (upstream) (last_over_time(watchlog_nginx_upstream_server_info{${owner},${m}}[1h]))`,
      );
      ups = r.map((x) => x.labels.upstream ?? '');
    }
    ups = ups.filter(Boolean);
    if (!ups.length) continue;
    const rows = await instant(
      ctx,
      `sum by (site, pattern) (rate(watchlog_nginx_pattern_upstream_seconds_sum{${owner},upstream=~"${anyOf(ups)}"}[${W}]))`,
    );
    const pools = await instant(
      ctx,
      `count by (pool) (last_over_time(watchlog_phpfpm_processes{${src.s}}[1h]))`,
    );
    const pool = pools.length === 1 ? (pools[0]!.labels.pool ?? null) : null;
    const items = rows
      .map((r) => ({
        id: `url ${r.labels.site ?? ''} ${r.labels.pattern ?? ''}`,
        name: r.labels.pattern ?? '',
        pool,
        busy: r.points[0]?.[1] ?? 0,
        link: {
          kind: 'application' as const,
          id: n.id,
          name: r.labels.pattern ?? '',
        },
      }))
      .filter((x) => x.busy > 0)
      .sort((a, b) => b.busy - a.busy);
    if (items.length) return { kind: 'urls', items, nginx: { id: n.id, name: n.name } };
  }
  return null;
}

export function sankeyOf(left: Left, pools: Pool[], dests: Dest[], src: Src): SankeyPanel {
  const F = P + '.flow';
  const shown = left.items.slice(0, MAX_LEFT);
  const rest = left.items.slice(MAX_LEFT).reduce((s, x) => s + x.busy, 0);
  const leftNodes: SankeyNode[] = shown.map((x) => ({
    id: x.id,
    name: x.name,
    value: x.busy,
    text: { key: `${F}.busy`, values: { n: round(x.busy) } },
    ...(x.link ? { link: x.link } : {}),
  }));
  if (rest > 0)
    leftNodes.push({
      id: '__rest',
      name: '',
      nameKey: `${F}.rest`,
      value: rest,
      text: { key: `${F}.busy`, values: { n: round(rest) } },
      muted: true,
    });
  const middle: SankeyNode[] = pools.map((p) => ({
    id: `pool ${p.name}`,
    name: p.name,
    value: p.busy,
    text: (p.limit !== null
      ? { key: `${F}.poolOf`, values: { busy: Math.round(p.busy), of: p.limit } }
      : { key: `${F}.busy`, values: { n: round(p.busy) } }) as Text,
    ...(p.severity ? { severity: p.severity } : {}),
    link: itemLink(TAB.pool, p.name),
  }));
  const right: SankeyNode[] = dests.slice(0, MAX_LEFT).map((d) => ({
    id: `dest ${d.addr}`,
    name: d.label,
    ...(d.label !== d.addr ? { sub: d.addr } : {}),
    value: d.conns,
    text: (dbFull(d)
      ? { key: `${F}.dbFull`, values: { used: d.dbUsed ?? 0, max: d.dbMax ?? 0 } }
      : { key: `${F}.holds`, values: { n: round(d.conns) } }) as Text,
    ...(dbFull(d) ? { severity: 'critical' as Severity } : {}),
    ...(d.open ? { link: d.open } : {}),
    ...(d.app ? { app: { kind: 'application' as const, id: d.app.id, name: d.app.name } } : {}),
  }));
  const links: SankeyPanel['links'] = [];
  const onePool = pools.length === 1 ? pools[0]!.name : null;
  for (const x of shown) {
    const pool = x.pool ?? onePool;
    if (pool) links.push({ from: x.id, to: `pool ${pool}`, value: x.busy, failed: null });
  }
  if (rest > 0 && onePool)
    links.push({ from: '__rest', to: `pool ${onePool}`, value: rest, failed: null });
  for (const d of dests.slice(0, MAX_LEFT)) {
    const pool = d.pool ?? onePool;
    if (pool)
      links.push({
        from: `pool ${pool}`,
        to: `dest ${d.addr}`,
        value: d.conns,
        failed: null,
        ...(dbFull(d) ? { severity: 'critical' as Severity } : {}),
      });
  }
  const note: Text | undefined = !src.node
    ? { key: `${F}.noAgent` }
    : src.attribution === 'none'
      ? { key: `${F}.unattributed` }
      : left.kind === 'scripts'
        ? { key: `${F}.scripts` }
        : { key: `${F}.urls`, values: { name: left.nginx?.name ?? '' } };
  return {
    id: 'flow',
    title: `${F}.title`,
    kind: 'sankey',
    span: 2,
    unit: 'count',
    state: middle.length ? 'ok' : 'empty',
    ...(note ? { note } : {}),
    // Ribbons only where the pool is known (one pool, or a pool with a user of its own).
    pairs: links.length > 0,
    left: leftNodes,
    middle,
    right,
    links,
  };
}

// ---- 02 Slow requests ------------------------------------------------------------------------

export function rowsOf(slow: SlowData, left: Left, src: Src): RowsPanel {
  const S = P + '.slow';
  const perScript = new Map<string, Slow[]>();
  for (const r of slow.rows) {
    const k = `${r.pool}\u0000${r.script}`;
    perScript.set(k, [...(perScript.get(k) ?? []), r]);
  }
  const all = [...perScript.values()]
    .map((rs) => ({ rs, n: rs.reduce((s, r) => s + r.n, 0) }))
    .sort((a, b) => b.n - a.n);
  const total = all.reduce((s, x) => s + x.n, 0);
  const sevOf = (share: number): Severity | undefined =>
    share >= 0.5 ? 'critical' : share >= 0.2 ? 'warning' : undefined;
  if (all.length)
    return {
      id: 'slow',
      title: `${S}.title`,
      kind: 'rows',
      span: 1,
      state: 'ok',
      more: { key: `${S}.all`, tab: 'slow' },
      total: all.length,
      rows: all.slice(0, 6).map(({ rs, n }) => {
        const top = [...rs].sort((a, b) => b.n - a.n)[0]!;
        const sev = sevOf(total ? n / total : 0);
        return {
          id: top.script,
          name: top.script,
          // The function beside the name, its kind in the pill: short enough for a phone.
          sub: `${top.fn}()`,
          pill: {
            text: { key: `${S}.kind.${top.kind}` },
            ...(sev ? { severity: sev } : {}),
          },
          values: [
            { value: n, unit: 'count' as const },
            { value: total ? n / total : null, unit: 'ratio' as const },
          ],
          ...(sev ? { severity: sev } : {}),
          link: itemLink(TAB.script, top.script),
        };
      }),
    };
  // No slow log: the scripts the workers are busy in now, and why there is no slow log.
  const busy = left.kind === 'scripts' ? left.items : [];
  return {
    id: 'slow',
    title: `${S}.title`,
    kind: 'rows',
    span: 1,
    state: busy.length ? 'ok' : 'empty',
    note: {
      key: !src.node
        ? `${S}.noAgent`
        : slow.ptraceDenied > 0
          ? `${S}.noPtrace`
          : slow.statusSlow > 0
            ? `${S}.notRead`
            : `${S}.none`,
    },
    total: busy.length,
    rows: busy.slice(0, 6).map((x) => ({
      id: x.id,
      name: x.name,
      ...(x.pool ? { sub: x.pool } : {}),
      pill: { text: { key: `${S}.busyNow`, values: { n: round(x.busy) } } },
      values: [{ value: round(x.busy), unit: 'count' as const }],
      ...(x.link ? { link: x.link } : {}),
    })),
  };
}

// ---- 03 Why workers are busy ----------------------------------------------------------------

export function causesOf(pools: Pool[], dests: Dest[], slow: SlowData): CausesPanel {
  const C = P + '.causes';
  const items: CausesPanel['items'] = [];
  // The slow log by kind: database, network, sleep, php (the function a slow request was in).
  const kinds = new Map<string, { n: number; since: number | null; fn: Map<string, number> }>();
  for (const r of slow.rows) {
    const k = kinds.get(r.kind) ?? { n: 0, since: null, fn: new Map() };
    k.n += r.n;
    k.since = k.since === null ? r.since : r.since === null ? k.since : Math.min(k.since, r.since);
    k.fn.set(r.fn, (k.fn.get(r.fn) ?? 0) + r.n);
    kinds.set(r.kind, k);
  }
  const terminated = slow.events.terminated ?? 0;
  const crashed = (slow.events.crashed ?? 0) + (slow.events.killed ?? 0);
  const total = [...kinds.values()].reduce((s, k) => s + k.n, 0) + terminated + crashed;
  const outOfWorkers = pools.some((p) => p.severity === 'critical');
  for (const [kind, k] of [...kinds.entries()].sort((a, b) => b[1].n - a[1].n)) {
    const fn = [...k.fn.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    const d =
      kind === 'database'
        ? (dests.find((x) => /:(3306|5432|1433|1521|27017)$/.test(x.addr)) ?? dests[0])
        : kind === 'network'
          ? dests.find((x) => !/:(3306|5432|1433|1521|27017|6379|11211)$/.test(x.addr))
          : undefined;
    const full = d ? dbFull(d) : false;
    items.push({
      id: `${kind}:${d?.label ?? fn}`,
      share: total ? k.n / total : 0,
      // Without a destination (no agent data, or none held open) the title names no one.
      title: {
        key:
          d || (kind !== 'database' && kind !== 'network')
            ? `${C}.${kind}.title`
            : `${C}.${kind}.titleAny`,
        values: { name: d?.label ?? '', fn: `${fn}()` },
      },
      text: {
        key: d ? (full ? `${C}.textFull` : `${C}.textHold`) : `${C}.text`,
        values: {
          n: k.n,
          fn: `${fn}()`,
          name: d?.label ?? '',
          conns: d ? Math.round(d.conns) : null,
          used: d?.dbUsed ?? null,
          max: d?.dbMax ?? null,
        },
      },
      phrase: `${C}.${kind}.phrase`,
      perMinute: null,
      since: k.since,
      // Critical while it hurts: a pool out of workers or a database at its limit. Slow
      // requests on their own, earlier in the range, are a warning.
      severity: full || (outOfWorkers && total && k.n / total >= 0.5) ? 'critical' : 'warning',
      ...(d?.open ? { link: d.open } : {}),
    });
  }
  // No slow log: what the workers hold open says where they are, when a pool is full.
  const full = pools.filter((p) => p.severity === 'critical');
  if (!kinds.size && full.length && dests.length) {
    const conns = dests.reduce((s, d) => s + d.conns, 0);
    for (const d of dests.slice(0, 3))
      items.push({
        id: `hold:${d.label}`,
        share: conns ? d.conns / conns : 0,
        title: { key: `${C}.hold.title`, values: { name: d.label } },
        text: {
          key: dbFull(d) ? `${C}.textFull` : `${C}.hold.text`,
          values: {
            conns: Math.round(d.conns),
            name: d.label,
            used: d.dbUsed ?? null,
            max: d.dbMax ?? null,
            n: null,
            fn: '',
          },
        },
        phrase: `${C}.hold.phrase`,
        perMinute: null,
        since: null,
        severity: dbFull(d) ? 'critical' : 'warning',
        ...(d.open ? { link: d.open } : {}),
      });
  }
  if (terminated > 0)
    items.push({
      id: 'terminated:timeout',
      share: total ? terminated / total : 0,
      title: { key: `${C}.terminated.title` },
      text: { key: `${C}.terminated.text`, values: { n: terminated } },
      phrase: `${C}.terminated.phrase`,
      perMinute: null,
      since: slow.eventsSince.terminated ?? null,
      severity: 'warning',
    });
  if (crashed > 0)
    items.push({
      id: 'crashed:workers',
      share: total ? crashed / total : 0,
      title: { key: `${C}.crashed.title` },
      text: {
        key: `${C}.crashed.text`,
        values: { killed: slow.events.killed ?? 0, crashed: slow.events.crashed ?? 0 },
      },
      phrase: `${C}.crashed.phrase`,
      perMinute: null,
      since: slow.eventsSince.killed ?? slow.eventsSince.crashed ?? null,
      severity: 'warning',
    });
  for (const p of full)
    if (p.reached > 0 && !items.length)
      items.push({
        id: `children:${p.name}`,
        share: 1,
        title: { key: `${C}.children.title`, values: { name: p.name } },
        text:
          p.limit === null
            ? { key: `${C}.children.textNoLimit`, values: { n: Math.round(p.reached) } }
            : { key: `${C}.children.text`, values: { n: Math.round(p.reached), of: p.limit } },
        phrase: `${C}.children.phrase`,
        perMinute: null,
        since: null,
        severity: 'critical',
        link: itemLink(TAB.pool, p.name),
      });
  items.sort((a, b) => b.share - a.share);
  return {
    id: 'causes',
    title: `${C}.title`,
    kind: 'causes',
    span: 1,
    state: 'ok',
    items,
    ...(items.length ? {} : { quiet: { key: `${C}.quiet` } }),
  };
}

// ---- Cards -----------------------------------------------------------------------------------

interface CardData {
  memory: number | null;
  memoryMax: number | null;
  queueMax: number | null;
  queueLen: number | null;
  started: number;
  events: Record<string, number>;
}

async function cardQueries(ctx: PageContext, src: Src): Promise<CardData> {
  const R = `${ctx.range}s`;
  const n = src.node;
  const none = Promise.resolve([] as QuerySeries[]);
  const [memory, memoryMax, queueMax, queueLen, started, events] = await Promise.all([
    n
      ? instant(ctx, `sum(last_over_time(watchlog_phpfpm_workers_memory_bytes{${n}}[${W}]))`)
      : none,
    n
      ? instant(ctx, `max(max_over_time(watchlog_phpfpm_worker_memory_max_bytes{${n}}[${R}]))`)
      : none,
    instant(ctx, `max(max_over_time(watchlog_phpfpm_listen_queue{${src.s}}[${R}]))`),
    instant(ctx, `max(last_over_time(watchlog_phpfpm_listen_queue_length{${src.s}}[1h]))`),
    n ? instant(ctx, `sum(increase(watchlog_phpfpm_workers_started_total{${n}}[${R}]))`) : none,
    n
      ? instant(ctx, `sum by (event) (increase(watchlog_phpfpm_log_events_total{${n}}[${R}]))`)
      : none,
  ]);
  const ev: Record<string, number> = {};
  for (const r of events) ev[r.labels.event ?? ''] = Math.round(r.points[0]?.[1] ?? 0);
  return {
    memory: v(memory),
    memoryMax: v(memoryMax),
    queueMax: v(queueMax),
    queueLen: v(queueLen),
    started: Math.round(v(started) ?? 0),
    events: ev,
  };
}

export function summariesOf(c: CardData, pools: Pool[], slow: SlowData, src: Src): SummariesPanel {
  const K = P + '.cards';
  const busy = pools.reduce((s, p) => s + p.busy, 0);
  const idle = pools.reduce((s, p) => s + p.idle, 0);
  const all = busy + idle;
  const full = pools.filter((p) => p.severity === 'critical').length;
  const queueNow = pools.reduce((s, p) => Math.max(s, p.queue), 0);
  // Without the status page nobody read the queue: 0 would say it is empty.
  const queueRead = c.queueMax !== null || queueNow > 0;
  const killed = (c.events.killed ?? 0) + (c.events.crashed ?? 0);
  const recycled = c.events.recycled ?? 0;
  const other = Math.max(0, c.started - killed - recycled - (c.events.terminated ?? 0));
  const restartsAll = killed + recycled + (c.events.terminated ?? 0) + other;
  void slow;
  return {
    id: 'cards',
    title: `${K}.title`,
    kind: 'summaries',
    span: 2,
    state: 'ok',
    cards: [
      {
        id: 'pools',
        titleKey: `${K}.pools`,
        value: pools.length || null,
        unit: 'count',
        words: { key: pools.length ? `${K}.poolsWords` : `${K}.poolsNone` },
        text: full
          ? { key: `${K}.poolsFull`, values: { n: full } }
          : !pools.length
            ? { key: `${K}.poolsNoneText` }
            : { key: `${K}.poolsText`, values: { busy: Math.round(busy), of: Math.round(all) } },
        bar: all
          ? [
              { share: busy / all, tone: full ? 'red' : 'amber' },
              { share: idle / all, tone: 'green' },
            ]
          : [{ share: 1, tone: 'empty' }],
        legend: [
          {
            text: { key: `${K}.busy`, values: { n: Math.round(busy) } },
            tone: full ? 'red' : 'amber',
          },
          { text: { key: `${K}.idle`, values: { n: Math.round(idle) } }, tone: 'green' },
        ],
        ...(full ? { severity: 'critical' as Severity } : {}),
        open: 'pools',
      },
      {
        id: 'memory',
        titleKey: `${K}.memory`,
        value: c.memory,
        unit: 'bytes',
        words: { key: c.memory === null ? `${K}.memoryNone` : `${K}.memoryWords` },
        text:
          c.memory === null
            ? { key: src.node ? `${K}.memoryNoneText` : `${K}.needsAgent` }
            : { key: `${K}.memoryText`, values: { max: mb(c.memoryMax) } },
        bar:
          c.memory && pools.length
            ? pools.map((p, i) => ({
                share: (p.memory ?? 0) / c.memory!,
                tone: TONES[i % 4]!,
              }))
            : [{ share: 1, tone: 'empty' }],
        legend: pools.slice(0, 4).map((p, i) => ({
          text: { key: `${K}.poolMemory`, values: { name: p.name, bytes: mb(p.memory) } },
          tone: TONES[i % 4]!,
        })),
        open: 'memory',
      },
      {
        id: 'queue',
        titleKey: `${K}.queue`,
        value: queueRead ? Math.round(queueNow) : null,
        unit: 'count',
        words: { key: queueRead ? `${K}.queueWords` : NOT_KNOWN },
        text:
          c.queueMax === null
            ? { key: `${K}.queueNone` }
            : c.queueLen
              ? { key: `${K}.queueText`, values: { max: c.queueMax, len: c.queueLen } }
              : { key: `${K}.queueTextNoLen`, values: { max: c.queueMax } },
        bar:
          c.queueLen && c.queueMax !== null
            ? [
                {
                  share: Math.min(1, (c.queueMax ?? 0) / c.queueLen),
                  tone: queueNow > 0 ? 'red' : 'amber',
                },
                { share: Math.max(0, 1 - (c.queueMax ?? 0) / c.queueLen), tone: 'empty' },
              ]
            : [{ share: 1, tone: 'empty' }],
        legend: [
          ...(c.queueMax !== null
            ? [
                {
                  text: { key: `${K}.queuePeak`, values: { n: c.queueMax } },
                  tone: 'amber' as const,
                },
              ]
            : []),
          ...(c.queueLen
            ? [
                {
                  text: { key: `${K}.queueLen`, values: { n: c.queueLen } },
                  tone: 'empty' as const,
                },
              ]
            : []),
        ],
        ...(queueNow > 0 ? { severity: 'warning' as Severity } : {}),
        open: 'overview',
      },
      {
        id: 'restarts',
        titleKey: `${K}.restarts`,
        value: src.node ? c.started : null,
        unit: 'count',
        words: { key: src.node ? `${K}.restartsWords` : `${K}.restartsNone` },
        text: !src.node
          ? { key: `${K}.needsAgent` }
          : killed
            ? { key: `${K}.restartsKilled`, values: { n: killed } }
            : { key: `${K}.restartsText`, values: { recycled } },
        bar: restartsAll
          ? [
              { share: recycled / restartsAll, tone: 'green' },
              { share: (c.events.terminated ?? 0) / restartsAll, tone: 'amber' },
              { share: killed / restartsAll, tone: 'red' },
              { share: other / restartsAll, tone: 'grey' },
            ]
          : [{ share: 1, tone: 'empty' }],
        legend: [
          { text: { key: `${K}.recycled`, values: { n: recycled } }, tone: 'green' },
          {
            text: { key: `${K}.terminated`, values: { n: c.events.terminated ?? 0 } },
            tone: 'amber',
          },
          { text: { key: `${K}.killed`, values: { n: killed } }, tone: 'red' },
        ],
        ...(killed ? { severity: 'warning' as Severity } : {}),
        open: 'restarts',
      },
    ],
  };
}
