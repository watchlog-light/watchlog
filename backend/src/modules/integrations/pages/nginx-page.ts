// SPDX-License-Identifier: AGPL-3.0-only
// The Nginx page on one scroll (1.6, ADR-252; the design NginxNew): the status hero, the
// large chart with its views, where requests go (site → upstream), the URLs worst first, why
// requests fail, and four summary cards. Every list and detail of the earlier tabs stays
// reachable: the web opens the tabs and item pages in drawers. Each number shown in two
// places on this page comes from one query here (the hero's 5xx share and its sentence, the
// p95 of the hero, the Status and Latency views, the upstreams' rates in the flow and the
// hero's count of healthy ones).
import { escapeLabelValue } from '../../query/catalog.js';
import {
  byLabel,
  classExpr,
  hasRequests,
  head,
  itemLink,
  logSel,
  ms,
  patternId,
  patternRows,
  pct,
  quantileExpr,
  RATE,
  rolloutBefore,
  severityOf5xx,
  siteRows,
  upstreamRows,
  v,
  type LogSel,
  type PatternRow,
  type UpRow,
} from './nginx-logs.js';
import { hasCache } from './nginx-logs-tabs.js';
import { logReasons } from './nginx-items.js';
import { failureQueries, failures, failuresPanel, type Failure } from './nginx-failures.js';
import { ownAddressMatcher } from './nginx-clients.js';
import { CHANGE_LOOKBACK_S, chartMarkers, lastBefore, type Marker } from './changes.js';
import { instant, one, peaks, peakStack, range, windowOf } from './query.js';
import { rightNow, showsNow, zoomed } from './one-page.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  ChartPanel,
  HeroPanel,
  Link,
  PageContext,
  Panel,
  Point,
  Reason,
  RowsPanel,
  SankeyNode,
  SankeyPanel,
  Severity,
  SummariesPanel,
  Text,
  Tone,
} from './types.js';

const P = 'integrations.nginx.page';
const DAY = 86_400;
/** Every p95 on the page and in its drawers is over this window (1.6.1). */
export const P95_WINDOW = '5m';
// The period dragged on the chart is every application page's (one-page.ts).
export { MIN_ZOOM, zoomed } from './one-page.js';

/** "1,640/s", "4.2/s", "0.3/s". */
export function rate(x: number): string {
  const r = x >= 100 ? Math.round(x) : x >= 10 ? Math.round(x) : Math.round(x * 10) / 10;
  return `${r.toLocaleString('en-US')}/s`;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The last value of a line, or null. */
export const lastPoint = (pts: Point[]): number | null => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1];
  return null;
};

/** Sums series of one query by timestamp into one line (the Status view's groups). */
export function sumPoints(rows: QuerySeries[]): Point[] {
  const m = new Map<number, number>();
  for (const r of rows)
    for (const [t, y] of r.points) if (y !== null) m.set(t, (m.get(t) ?? 0) + y);
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}

/** What "Right now" reads, over its own window. */
async function readOf(ctx: PageContext, sel: LogSel) {
  const [h, ups, reasons, flowData, fails] = await Promise.all([
    head(ctx, sel),
    upstreamRows(ctx, sel),
    logReasons(ctx),
    flowQueries(ctx, sel),
    failureQueries(ctx, sel),
  ]);
  return { h, ups, reasons, flowData, list: failures(fails) };
}

/** The page's sections, from the logs. */
export async function nginxOnePage(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [];
  const at = rightNow(input);
  const b = `watchlog_nginx_request_seconds_bucket{${sel.L}}`;
  const [d, other, pats, chartData, cards, names, p95Line] = await Promise.all([
    readOf(ctx, sel),
    showsNow(input) ? null : readOf(at, sel),
    patternRows(ctx, sel),
    chartQueries(ctx, sel),
    cardQueries(ctx, sel),
    upstreamNames(ctx),
    // The hero's p95 is the end of the chart's p95 line over the last hour: one series, one
    // number (1.6.1), and the current one whatever the chart's range (1.26.3).
    range(at, quantileExpr(0.95, b, '', P95_WINDOW)),
  ]);
  const now = other ?? d;
  const all = await markersOf(ctx, [...d.ups, ...now.ups], chartData.reloads, input.now);
  const p95Now = lastPoint(p95Line[0]?.points ?? []);
  const change = namedChange(now.ups, now.list, all);
  const markers = chartMarkers(all, windowOf(ctx.range, ctx.now, ctx.step), change);
  const flow = sankey(ctx, sel, d.ups, d.flowData, names);
  const nowFlow = other ? sankey(at, sel, now.ups, now.flowData, names) : flow;
  const hero = heroOf(
    { ...now.h, p95: p95Now ?? now.h.p95 },
    now.ups,
    now.reasons,
    nowFlow,
    hostOf(ctx),
    {
      failures: now.list,
      markers: all,
      names,
    },
  );
  return [
    hero,
    chartOf(chartData, markers),
    flow,
    await rowsOf(ctx, sel, pats),
    failuresPanel(d.list, ctx.range / 60),
    summaries(d.h, d.reasons, cards, all),
  ];
}

/** The upstream that sends most of the 5xx, and its largest failure: the hero's cause. */
export const worstUpstream = (ups: UpRow[]): UpRow | undefined =>
  [...ups].sort((a, b) => b.rps * (b.r5 ?? 0) - a.rps * (a.r5 ?? 0))[0];
export const failureOf = (list: Failure[], up: UpRow | undefined): Failure | undefined =>
  list.find((x) => x.upstream === up?.name && x.server);

/** The change the hero names, for the chart's one red pill. */
function namedChange(ups: UpRow[], list: Failure[], all: Marker[]): Marker | undefined {
  const top = worstUpstream(ups);
  const f = (top?.r5 ?? 0) > 0 ? failureOf(list, top) : undefined;
  return f ? changeBefore(f, all) : undefined;
}

// ---- The hero ------------------------------------------------------------------------

type Head = Awaited<ReturnType<typeof head>>;

type WorkloadLink = { kind: 'workload'; id: string; name: string };
/**
 * The workload behind an upstream: its Kubernetes namespace, or on a server the host it runs
 * on (an address map's local process has no namespace: it is Nginx's own host).
 */
const workloadOf = (u: UpRow | undefined, host: string | null): WorkloadLink | undefined => {
  const b =
    u?.backends.find((x) => x.namespace && x.kind) ??
    (host ? u?.backends.find((x) => x.kind) : undefined);
  if (!b) return undefined;
  return { kind: 'workload', id: `${b.namespace || host}/${b.kind}/${b.name}`, name: b.name };
};

/** A server's Nginx: its host, where the processes it proxies to run. */
const hostOf = (ctx: PageContext): string | null => {
  const t = ctx.row.target as { kind?: string; host?: string };
  return t.kind === 'native' && t.host ? t.host : null;
};

/** An upstream's name as the page shows it (a socket by what listens there). */
const shown = (name: string, names?: Map<string, UpName>) => names?.get(name)?.label ?? name;

/** "usually 49 ms", and the slowest upstream when it is far slower than the whole (1.6.1). */
function p95Sub(h: Head, ups: UpRow[], names?: Map<string, UpName>): { sub?: Text } {
  const slowest = [...ups].filter((u) => u.p95 !== null).sort((a, b) => b.p95! - a.p95!)[0];
  const far = slowest && h.p95 !== null && slowest.p95! >= 0.5 && slowest.p95! >= 3 * h.p95;
  if (h.p95Usual === null && !far) return {};
  return {
    sub: far
      ? {
          key: h.p95Usual !== null ? `${P}.n.usuallySlowest` : `${P}.n.slowest`,
          values: {
            usual: h.p95Usual !== null ? ms(h.p95Usual) : '',
            name: shown(slowest.name, names),
            p95: ms(slowest.p95!),
          },
        }
      : { key: `${P}.n.usually`, values: { usual: ms(h.p95Usual!) } },
  };
}

/**
 * The hero's second line (1.6.1): what the server at fault does, since when, and the change
 * nearest before it. Only what is known: no change found, no "after".
 */
export function whyLine(f: Failure, markers: Marker[]): Text[] {
  const out: Text[] = [
    {
      key: `${P}.hero.why.${f.kind}${f.retried ? 'Retried' : ''}`,
      values: { server: f.server, backend: f.backend || f.server, share: pct(f.share) },
    },
  ];
  if (f.since) {
    const before = changeBefore(f, markers);
    out.push(
      before
        ? {
            key: `${P}.hero.sinceAfter`,
            values: { at: f.since, change: markerWords(before), changeAt: before.at },
          }
        : { key: `${P}.hero.since`, values: { at: f.since } },
    );
  }
  return out;
}

/**
 * The change that most likely started a failure: the last one that names its upstream, its
 * backend or its server's port in the 30 minutes before it began; else the last of any in the
 * 5 minutes before. Nothing otherwise, and never a change after it: an unrelated or later
 * change is never given as the reason.
 */
export function changeBefore(f: Failure, markers: Marker[]): Marker | undefined {
  const port = f.server.match(/:(\d+)$/)?.[1];
  const words = [f.upstream, f.backend.replace(/\.[a-z]+$/i, ''), port ? `:${port}` : '']
    .filter((w) => w && w.length > 1)
    .map((w) => w.toLowerCase());
  const says = (m: Marker) => {
    const t = markerWords(m).toLowerCase();
    return words.some((w) => t.includes(w));
  };
  return lastBefore(markers.filter(says), f.since, 1800) ?? lastBefore(markers, f.since, 300);
}

/** A marker in the hero's words: the event's own title, or "checkout-api rolled out". */
const markerWords = (m: Marker): string =>
  typeof m.text.values?.title === 'string'
    ? m.text.values.title
    : m.kind === 'reload'
      ? 'a configuration reload'
      : `${String(m.text.values?.name ?? '')} rolled out`;

export function heroOf(
  h: Head,
  ups: UpRow[],
  reasons: Reason[],
  flow: SankeyPanel,
  host: string | null = null,
  why: { failures?: Failure[]; markers?: Marker[]; names?: Map<string, UpName> } = {},
): HeroPanel {
  const r5 = h.r5;
  const failing = r5 !== null && r5 >= 0.01;
  const healthy = ups.filter((u) => !u.severity).length;
  const sick = ups.filter((u) => u.severity);
  // The hero's rate is the flow's: the sum of its sites (one query), else the 2-minute rate.
  const flowTotal = flow.left.reduce((s, n) => s + n.value, 0);
  const rps = flow.left.length ? flowTotal : h.rps;
  const slow = h.p95 !== null && h.p95Usual !== null && h.p95 > 0.3 && h.p95 >= 2 * h.p95Usual;
  const numbers: HeroPanel['numbers'] = [
    { id: 'rps', labelKey: `${P}.n.rps`, value: rps, unit: 'per_second' },
    {
      id: '5xx',
      labelKey: `${P}.n.r5`,
      value: r5,
      unit: 'ratio',
      ...(severityOf5xx(r5) ? { severity: severityOf5xx(r5)! } : {}),
    },
    {
      id: 'p95',
      labelKey: `${P}.n.p95`,
      value: h.p95,
      unit: 'seconds',
      ...p95Sub(h, ups, why.names),
      ...(slow ? { severity: 'warning' as Severity } : {}),
    },
    {
      id: 'upstreams',
      labelKey: `${P}.n.upstreams`,
      value: ups.length ? healthy : null,
      of: ups.length || null,
      unit: 'count',
      ...(sick.length
        ? {
            severity: (sick.some((u) => u.severity === 'critical')
              ? 'critical'
              : 'warning') as Severity,
          }
        : {}),
    },
  ];
  const bad = reasons.filter((r) => r.severity === 'critical' || r.severity === 'warning');
  const base = { id: 'hero', title: `${P}.hero.title`, span: 2 as const, state: 'ok' as const };
  if (failing) {
    // The upstream that sends most of the errors, and its rollout when they began after it.
    const top = worstUpstream(ups);
    const f = failureOf(why.failures ?? [], top);
    const rollout = rolloutBefore(top, f?.since);
    const errRate = (rps ?? 0) * r5;
    const share = top && errRate > 0 ? Math.min(1, (top.rps * (top.r5 ?? 0)) / errRate) : null;
    const cause: HeroPanel['cause'] = [];
    if (top && (top.r5 ?? 0) > 0 && share !== null)
      cause.push(
        rollout !== null
          ? {
              key: `${P}.hero.rollout`,
              values: { name: shown(top.name, why.names), share: pct(share), at: rollout },
            }
          : {
              key: `${P}.hero.upstream`,
              values: { name: shown(top.name, why.names), share: pct(share) },
            },
      );
    // Why, from the same failures "Why it fails" lists: the largest of this upstream's, since
    // when, and the change nearest before it (a rollout, a deploy event, a reload).
    if (f) cause.push(...whyLine(f, why.markers ?? []));
    const srv = bad.find(
      (r) => r.facts.upstream === top?.name && /^nginx_(server|upstream_none)/.test(r.code),
    );
    if (srv && !f) {
      const kind = srv.code.includes('refuses')
        ? 'refuses'
        : srv.code.includes('times_out')
          ? 'timesOut'
          : srv.code.includes('upstream_none')
            ? 'none'
            : 'fails';
      const of = Number(srv.facts.of ?? 0);
      const up = Number(srv.facts.up ?? 0);
      cause.push({ key: `${P}.hero.server.${kind}`, values: { n: of - up, of } });
    }
    const open: WorkloadLink | undefined =
      workloadOf(top, host) ??
      (srv?.links?.find((l) => l.kind === 'workload') as WorkloadLink | undefined);
    return {
      ...base,
      kind: 'hero',
      severity: r5 >= 0.05 ? 'critical' : 'warning',
      sentence: { key: `${P}.hero.failing`, values: { pct: pct(r5) } },
      ...(cause.length ? { cause } : {}),
      target: 'causes',
      ...(open ? { open: { kind: 'workload', id: open.id, name: open.name } as Link } : {}),
      numbers,
    };
  }
  // Not failing, but something else is wrong: the finding is the sentence.
  const first = bad.find((r) => r.code !== 'nginx_one_address');
  if (first || slow) {
    const target = first
      ? /client|give_up|504/.test(first.code)
        ? 'urls'
        : /cache|worker|reload/.test(first.code)
          ? 'cards'
          : 'flow'
      : 'urls';
    return {
      ...base,
      kind: 'hero',
      severity: 'warning',
      sentence: first
        ? { key: `integrations.reasons.${first.code}`, values: first.facts }
        : { key: `${P}.hero.slow`, values: { p95: ms(h.p95!), usual: ms(h.p95Usual!) } },
      target,
      ...(first?.links?.[0] && first.links[0].kind !== 'alert'
        ? {
            open: {
              kind: first.links[0].kind,
              id: first.links[0].id,
              name: first.links[0].name,
            } as Link,
          }
        : {}),
      numbers,
    };
  }
  return {
    ...base,
    kind: 'hero',
    severity: 'ok',
    sentence: { key: `${P}.hero.healthy` },
    cause: [{ key: `${P}.hero.healthyLine`, values: { n: ups.length } }],
    numbers,
  };
}

// ---- The chart -----------------------------------------------------------------------

export interface ChartData {
  classes: QuerySeries[];
  p50: QuerySeries[];
  p95: QuerySeries[];
  p99: QuerySeries[];
  bytes: QuerySeries[];
  conns: QuerySeries[];
  reloads: QuerySeries[];
}

async function chartQueries(ctx: PageContext, sel: LogSel): Promise<ChartData> {
  const L = sel.L;
  const b = `watchlog_nginx_request_seconds_bucket{${L}}`;
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const [classes, p50, p95, p99, bytes, conns, reloads] = await Promise.all([
    // Each step's worst moment: the most 5xx, else the most requests.
    peakStack(ctx, classExpr(L), (at) => at({ class: '5xx' })),
    // One window for every p95 on the page and in its drawers: 5 minutes (1.6.1).
    peaks(ctx, quantileExpr(0.5, b, '', P95_WINDOW)),
    peaks(ctx, quantileExpr(0.95, b, '', P95_WINDOW)),
    peaks(ctx, quantileExpr(0.99, b, '', P95_WINDOW)),
    range(ctx, `sum by (dir) (rate(watchlog_nginx_bytes_total{${L}}[${RATE}]))`),
    // stub_status's reading, writing and waiting (the integrations collector's series).
    peakStack(ctx, `sum by (state) (watchlog_nginx_connections{${one(ctx.row.id)}})`),
    range(
      ctx,
      `sum(increase(watchlog_nginx_reloads_total{${sel.owner}}[${w.step}s])) > 0 or sum(increase(watchlog_nginx_errors_total{${sel.owner},cause="reload"}[${w.step}s])) > 0`,
    ),
  ]);
  return { classes, p50, p95, p99, bytes, conns, reloads };
}

export function chartOf(d: ChartData, markers: Marker[]): ChartPanel {
  const group = (cls: string[]) =>
    sumPoints(d.classes.filter((r) => cls.includes(r.labels.class ?? '')));
  const by = (rows: QuerySeries[], label: string, value: string) =>
    rows.find((r) => r.labels[label] === value)?.points ?? [];
  const C = P + '.chart';
  return {
    id: 'chart',
    title: `${C}.title`,
    kind: 'chart',
    span: 2,
    state: d.classes.length ? 'ok' : 'empty',
    views: [
      {
        id: 'status',
        titleKey: `${C}.status`,
        unit: 'per_second',
        totalKey: `${C}.all`,
        series: [
          {
            id: 'ok',
            nameKey: `${C}.ok`,
            tone: 'green',
            points: group(['1xx', '2xx', '3xx']),
            stacked: true,
            gradient: true,
          },
          {
            id: '4xx',
            nameKey: `${C}.c4xx`,
            tone: 'amber',
            points: group(['4xx', '499']),
            stacked: true,
          },
          { id: '5xx', nameKey: `${C}.c5xx`, tone: 'red', points: group(['5xx']), stacked: true },
          {
            id: 'p95',
            nameKey: `${C}.p95`,
            tone: 'violet',
            points: d.p95[0]?.points ?? [],
            right: 'seconds',
          },
        ],
      },
      {
        id: 'latency',
        titleKey: `${C}.latency`,
        unit: 'seconds',
        series: [
          { id: 'p50', nameKey: `${C}.p50`, tone: 'green', points: d.p50[0]?.points ?? [] },
          { id: 'p95', nameKey: `${C}.p95short`, tone: 'violet', points: d.p95[0]?.points ?? [] },
          { id: 'p99', nameKey: `${C}.p99`, tone: 'amber', points: d.p99[0]?.points ?? [] },
        ],
      },
      {
        id: 'bandwidth',
        titleKey: `${C}.bandwidth`,
        unit: 'bytes_per_second',
        totalKey: `${C}.both`,
        series: [
          {
            id: 'out',
            nameKey: `${C}.out`,
            tone: 'blue',
            points: by(d.bytes, 'dir', 'out'),
            stacked: true,
            gradient: true,
          },
          {
            id: 'in',
            nameKey: `${C}.in`,
            tone: 'green',
            points: by(d.bytes, 'dir', 'in'),
            stacked: true,
          },
        ],
      },
      {
        id: 'connections',
        titleKey: `${C}.connections`,
        unit: 'count',
        totalKey: `${C}.active`,
        ...(d.conns.length ? {} : { emptyKey: `${C}.noStub` }),
        series: [
          {
            id: 'waiting',
            nameKey: `${C}.waiting`,
            tone: 'green',
            points: by(d.conns, 'state', 'waiting'),
            stacked: true,
            gradient: true,
          },
          {
            id: 'reading',
            nameKey: `${C}.reading`,
            tone: 'blue',
            points: by(d.conns, 'state', 'reading'),
            stacked: true,
          },
          {
            id: 'writing',
            nameKey: `${C}.writing`,
            tone: 'violet',
            points: by(d.conns, 'state', 'writing'),
            stacked: true,
          },
        ],
      },
    ],
    markers,
  };
}

/** Rollouts of the workloads behind the upstreams, and Nginx's reloads: the window's and the last six hours'. */
async function markersOf(
  ctx: PageContext,
  ups: UpRow[],
  reloads: QuerySeries[],
  at: number,
): Promise<Marker[]> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const now = Math.floor(at / 1000);
  const from = new Date((Math.min(w.start, now - CHANGE_LOOKBACK_S) - 1800) * 1000);
  const to = new Date(Math.max(w.end + w.step, now) * 1000);
  const targets = new Map<string, UpRow>();
  for (const u of ups)
    for (const b of u.backends)
      if (b.namespace && b.kind) targets.set(`${b.kind}/${b.namespace}/${b.name}`, u);
  const out: Marker[] = [];
  // Change events (a deploy or restart a script reported, 1.6.1): about a backend's workload,
  // or about the server this Nginx runs on.
  const host = hostOf(ctx);
  const eventTargets = [...targets.keys(), ...(host ? [`Node/${host}`] : [])];
  if (eventTargets.length) {
    const events = await ctx.db
      .selectFrom('change_markers')
      .select(['target', 'ts', 'details'])
      .where('cluster_id', '=', ctx.row.cluster_id)
      .where('kind', '=', 'external')
      .where('target', 'in', eventTargets)
      .where('ts', '>=', from)
      .where('ts', '<=', to)
      .orderBy('ts', 'desc')
      .limit(200)
      .execute();
    // Red only for a change that names a failing upstream (its name, backend or port).
    const sickWords = ups
      .filter((u) => u.severity === 'critical')
      .flatMap((u) => [u.name, ...u.backends.map((b) => b.name.replace(/\.[a-z]+$/i, ''))])
      .filter((w) => w.length > 1)
      .map((w) => w.toLowerCase());
    for (const e of events) {
      const d = (typeof e.details === 'string' ? JSON.parse(e.details) : e.details) as {
        title?: string;
      } | null;
      const at = Math.floor(new Date(e.ts).getTime() / 1000);
      const u = targets.get(e.target);
      out.push({
        at,
        kind: 'rollout',
        text: { key: `${P}.marker.event`, values: { title: d?.title ?? '', at } },
        severity:
          u?.severity === 'critical' ||
          sickWords.some((w) => (d?.title ?? '').toLowerCase().includes(w))
            ? 'critical'
            : 'info',
      });
    }
  }
  if (targets.size) {
    const rows = await ctx.db
      .selectFrom('change_markers')
      .select(['target', 'ts'])
      .where('cluster_id', '=', ctx.row.cluster_id)
      .where('kind', 'in', ['rollout', 'image'])
      .where('target', 'in', [...targets.keys()])
      .where('ts', '>=', from)
      .where('ts', '<=', to)
      .orderBy('ts', 'desc')
      .limit(200)
      .execute();
    const seen = new Set<string>();
    for (const r of rows) {
      const u = targets.get(r.target)!;
      const at = Math.floor(new Date(r.ts).getTime() / 1000);
      // An image change and its rollout are one event.
      const k = `${u.name}/${Math.floor(at / 120)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        at,
        kind: 'rollout',
        text: { key: `${P}.marker.rollout`, values: { name: u.name, at } },
        severity: u.severity === 'critical' ? 'critical' : u.severity ? 'warning' : 'info',
      });
    }
  }
  let last = -Infinity;
  for (const [t, y] of reloads[0]?.points ?? []) {
    if (!y || t - last < w.step * 3) continue;
    last = t;
    out.push({ at: t, kind: 'reload', text: { key: `${P}.marker.reload`, values: { at: t } } });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---- Where requests go ---------------------------------------------------------------

export interface FlowData {
  pairs: QuerySeries[];
  sites: Awaited<ReturnType<typeof siteRows>> | null;
}

async function flowQueries(ctx: PageContext, sel: LogSel): Promise<FlowData> {
  const pairs = await instant(
    ctx,
    `sum by (site, upstream, class) (rate(watchlog_nginx_site_upstream_requests_total{${sel.L}}[15m]))`,
  );
  // Before 1.6 the agents don't send the pairs: the sites' own numbers for the lists.
  return { pairs, sites: pairs.length ? null : await siteRows(ctx, sel.L) };
}

const MAX_SITES = 5;
const REST = '__rest';
const NGINX = '-';

export function sankey(
  ctx: PageContext,
  sel: LogSel,
  ups: UpRow[],
  d: FlowData,
  names: Map<string, UpName> = new Map(),
): SankeyPanel {
  void ctx;
  const F = P + '.flow';
  const upBy = new Map(ups.map((u) => [u.name, u]));
  const base = {
    id: 'flow',
    title: `${F}.title`,
    kind: 'sankey' as const,
    span: 2 as const,
    unit: 'per_second' as const,
  };
  const upNode = (name: string, value: number, failed: number | null): SankeyNode => {
    if (name === NGINX)
      return {
        id: NGINX,
        name: '',
        nameKey: `${F}.nginx`,
        value,
        muted: true,
        text: { key: `${F}.nginxText`, values: { rate: rate(value) } },
      };
    if (name === 'other')
      return {
        id: 'other',
        name: '',
        nameKey: `${F}.otherUps`,
        value,
        muted: true,
        text: { key: `${F}.restText`, values: { rate: rate(value) } },
      };
    const u = upBy.get(name);
    const r5 = failed !== null && value > 0 ? failed / value : (u?.r5 ?? null);
    const sev = u?.severity;
    const text: Text = sev
      ? u!.servers
        ? {
            key: `${F}.upFailing`,
            values: { rate: rate(value), up: u!.answering, of: u!.servers, pct: pct(r5 ?? 0) },
          }
        : { key: `${F}.upFailingNoServers`, values: { rate: rate(value), pct: pct(r5 ?? 0) } }
      : u?.servers
        ? {
            key: `${F}.up`,
            values: {
              rate: rate(value),
              up: u.answering,
              of: u.servers,
              p95: u.p95 === null ? '—' : ms(u.p95),
            },
          }
        : {
            key: `${F}.upNoServers`,
            values: { rate: rate(value), p95: u?.p95 == null ? '—' : ms(u.p95) },
          };
    const n = names.get(name);
    return {
      id: name,
      name: n?.label ?? name,
      ...(n?.path ? { sub: n.path } : {}),
      ...(n?.app ? { app: n.app } : {}),
      value,
      text,
      ...(sev ? { severity: sev } : {}),
      link: itemLink('upstream', name),
    };
  };
  const siteNode = (site: string, value: number, failed: number): SankeyNode => {
    const r5 = value > 0 ? failed / value : 0;
    const sev = severityOf5xx(r5);
    return {
      id: site,
      name: site,
      value,
      text: { key: `${F}.site`, values: { rate: rate(value), pct: pct(r5) } },
      ...(sev ? { severity: sev } : {}),
      link: itemLink('site', site),
    };
  };
  if (!d.pairs.length) {
    const sites = d.sites ?? [];
    return {
      ...base,
      state: sites.length || ups.length ? 'ok' : 'empty',
      note: { key: `${F}.noPairs` },
      pairs: false,
      left: sites.slice(0, 8).map((s) => siteNode(s.site, s.rps, s.rps * (s.r5 ?? 0))),
      right: ups.slice(0, 8).map((u) => upNode(u.name, u.rps, u.rps * (u.r5 ?? 0))),
      links: [],
    };
  }
  // Pairs: (site, upstream) → [requests, 5xx].
  const pair = new Map<string, { site: string; up: string; value: number; failed: number }>();
  for (const r of d.pairs) {
    const site = r.labels.site ?? '';
    const up = r.labels.upstream ?? NGINX;
    const k = `${site}\u0000${up}`;
    const p = pair.get(k) ?? { site, up, value: 0, failed: 0 };
    const y = r.points[0]?.[1] ?? 0;
    p.value += y;
    if (r.labels.class === '5xx') p.failed += y;
    pair.set(k, p);
  }
  const siteTotal = new Map<string, { value: number; failed: number }>();
  const upTotal = new Map<string, { value: number; failed: number }>();
  for (const p of pair.values()) {
    const s = siteTotal.get(p.site) ?? { value: 0, failed: 0 };
    s.value += p.value;
    s.failed += p.failed;
    siteTotal.set(p.site, s);
    const u = upTotal.get(p.up) ?? { value: 0, failed: 0 };
    u.value += p.value;
    u.failed += p.failed;
    upTotal.set(p.up, u);
  }
  const named = [...siteTotal.entries()]
    .filter(([s, t]) => s && s !== '-' && s !== 'other' && t.value > 0)
    .sort((a, b) => b[1].value - a[1].value);
  const shown = new Set(named.slice(0, sel.site ? named.length : MAX_SITES).map(([s]) => s));
  const siteOf = (s: string) => (shown.has(s) ? s : REST);
  const left: SankeyNode[] = named
    .filter(([s]) => shown.has(s))
    .map(([s, t]) => siteNode(s, t.value, t.failed));
  const rest = [...siteTotal.entries()].filter(([s]) => !shown.has(s));
  const restValue = rest.reduce((a, [, t]) => a + t.value, 0);
  if (restValue > 0)
    left.push({
      id: REST,
      name: '',
      nameKey: `${F}.rest`,
      value: restValue,
      muted: true,
      text: { key: `${F}.restSites`, values: { rate: rate(restValue) } },
    });
  const right = [...upTotal.entries()]
    .filter(([, t]) => t.value > 0)
    .sort((a, b) => {
      // Nginx itself and "other" at the bottom.
      const rank = (n: string) => (n === NGINX ? 2 : n === 'other' ? 1 : 0);
      return rank(a[0]) - rank(b[0]) || b[1].value - a[1].value;
    })
    .map(([n, t]) => upNode(n, t.value, t.failed));
  const sevOf = new Map(right.map((n) => [n.id, n.severity]));
  const links = new Map<string, SankeyPanel['links'][number]>();
  for (const p of pair.values()) {
    if (p.value <= 0) continue;
    const from = siteOf(p.site);
    const k = `${from}\u0000${p.up}`;
    const l = links.get(k) ?? { from, to: p.up, value: 0, failed: 0 };
    l.value += p.value;
    l.failed = (l.failed ?? 0) + p.failed;
    const sev = sevOf.get(p.up);
    if (sev === 'critical' || sev === 'warning') l.severity = sev;
    links.set(k, l);
  }
  return {
    ...base,
    state: left.length ? 'ok' : 'empty',
    pairs: true,
    left,
    right,
    links: [...links.values()].sort((a, b) => b.value - a.value),
  };
}

// ---- URLs ------------------------------------------------------------------------------

const FAIL = 0.01;
const GIVE_UP = 0.02;

/** Worst first: failing by failed requests, then giving up, then the busiest. */
export function worstFirst(rows: PatternRow[]): PatternRow[] {
  const state = (p: PatternRow) => ((p.r5 ?? 0) >= FAIL ? 0 : (p.r499 ?? 0) >= GIVE_UP ? 1 : 2);
  const weight = (p: PatternRow) =>
    state(p) === 0 ? p.rps * (p.r5 ?? 0) : state(p) === 1 ? p.rps * (p.r499 ?? 0) : p.rps;
  return rows
    .filter((p) => p.pattern !== 'other')
    .sort((a, b) => state(a) - state(b) || weight(b) - weight(a));
}

async function rowsOf(ctx: PageContext, sel: LogSel, pats: PatternRow[]): Promise<RowsPanel> {
  const U = P + '.urls';
  const all = worstFirst(pats);
  const top = all.slice(0, 5);
  // The same pattern on two sites: each says its site.
  const twice = new Set(
    top.filter((p, i) => top.findIndex((x) => x.pattern === p.pattern) !== i).map((p) => p.pattern),
  );
  const spark = top.length
    ? await range(
        ctx,
        `max by (site, pattern) (watchlog_nginx_pattern_seconds{${sel.L},quantile="0.95",pattern=~"${escapeLabelValue(
          [...new Set(top.map((p) => reEsc(p.pattern)))].join('|'),
        )}"})`,
      )
    : [];
  return {
    id: 'urls',
    title: `${U}.title`,
    kind: 'rows',
    span: 1,
    state: all.length ? 'ok' : 'empty',
    note: { key: `${U}.note` },
    ...(all.length ? { more: { key: `${U}.all`, tab: 'urls' } } : {}),
    total: all.length,
    rows: top.map((p) => {
      const sp = p.pattern.indexOf(' ');
      const failing = (p.r5 ?? 0) >= FAIL;
      const giving = !failing && (p.r499 ?? 0) >= GIVE_UP;
      const severity: Severity | undefined = failing
        ? (p.r5 ?? 0) >= 0.05
          ? 'critical'
          : 'warning'
        : giving
          ? 'warning'
          : undefined;
      return {
        id: patternId(p),
        ...(sp > 0 ? { method: p.pattern.slice(0, sp) } : {}),
        name: sp > 0 ? p.pattern.slice(sp + 1) : p.pattern,
        ...(twice.has(p.pattern) ? { sub: p.site } : {}),
        pill: failing
          ? { text: { key: `${U}.fail`, values: { pct: pct(p.r5) } }, severity }
          : giving
            ? { text: { key: `${U}.giveUp`, values: { pct: pct(p.r499) } }, severity }
            : { text: { key: `${U}.fine` } },
        rate: p.rps,
        p95: p.p95,
        ...(severity ? { severity } : {}),
        spark:
          spark.find((s) => s.labels.site === p.site && s.labels.pattern === p.pattern)?.points ??
          [],
        link: itemLink('pattern', patternId(p), p.pattern),
      };
    }),
  };
}

// ---- Upstreams by what listens there --------------------------------------------------

/** An upstream's name on the page: a unix socket by what listens there (1.6.1). */
export interface UpName {
  label: string;
  /** The socket's path, said in muted text beside it. */
  path?: string;
  /** The application that listens there, when it is monitored. */
  app?: Link;
}

/** "unix:/run/php/php8.2-fpm.sock" → "PHP-FPM · www" (its pool), linked when monitored. */
export function socketName(
  upstream: string,
  fpm: { id: string; name: string; pools: string[] }[],
): UpName | null {
  if (!upstream.startsWith('unix:')) return null;
  const path = upstream.slice('unix:'.length);
  const file = path.split('/').pop() ?? path;
  const isFpm = /php.*fpm|fpm/i.test(file);
  if (!isFpm) return { label: file, path };
  const app = fpm[0];
  const pool = app?.pools.length === 1 ? app.pools[0] : null;
  return {
    label: pool ? `PHP-FPM · ${pool}` : 'PHP-FPM',
    path,
    ...(app ? { app: { kind: 'application' as const, id: app.id, name: app.name } } : {}),
  };
}

/** The page's sockets named: PHP-FPM monitored on the same server (its pools from its series). */
export async function upstreamNames(ctx: PageContext): Promise<Map<string, UpName>> {
  const out = new Map<string, UpName>();
  const sel = logSel({ ...ctx, params: {} });
  if (!sel) return out;
  const ups = await instant(
    ctx,
    `count by (upstream) (last_over_time(watchlog_nginx_upstream_requests_total{${sel.owner},upstream=~"unix:.*"}[1h]))`,
  );
  if (!ups.length) return out;
  const host = hostOf(ctx);
  const rows = await ctx.db
    .selectFrom('integrations')
    .select(['id', 'name', 'target'])
    .where('cluster_id', '=', ctx.row.cluster_id)
    .where('type', '=', 'php-fpm')
    .execute();
  const fpm = await Promise.all(
    rows
      .filter((r) => !host || (r.target as { host?: string } | null)?.host === host)
      .map(async (r) => ({
        id: r.id,
        name: r.name,
        pools: (
          await instant(
            ctx,
            `count by (pool) (last_over_time(watchlog_phpfpm_processes{${one(r.id)}}[1h]))`,
          )
        )
          .map((x) => x.labels.pool ?? '')
          .filter(Boolean),
      })),
  );
  for (const u of ups) {
    const name = u.labels.upstream ?? '';
    const n = socketName(name, fpm);
    if (n) out.set(name, n);
  }
  return out;
}

// ---- Everything else -----------------------------------------------------------------

interface CardData {
  topClient: QuerySeries[];
  classes: QuerySeries[];
  cache: boolean;
  cacheBy: QuerySeries[];
  cacheSites: QuerySeries[];
  openFiles: QuerySeries[];
  tls: QuerySeries[];
  /** This server's own addresses: never the busiest "one address" (1.6.1). */
  own: (a: string) => boolean;
}

async function cardQueries(ctx: PageContext, sel: LogSel): Promise<CardData> {
  const L = sel.L;
  const H = `hour="${Math.floor(ctx.now / 3_600_000)}"`;
  const cache = await hasCache(ctx);
  const [topClient, classes, cacheBy, cacheSites, openFiles, tls] = await Promise.all([
    instant(
      ctx,
      `topk(6, sum by (site, client) (last_over_time(watchlog_nginx_client_requests_total{${L},${H}}[15m]))) / scalar(sum(last_over_time(watchlog_nginx_client_requests_total{${L},${H}}[15m])))`,
    ),
    instant(ctx, `sum by (class) (rate(watchlog_nginx_ua_requests_total{${L}}[1h]))`),
    cache
      ? instant(ctx, `sum by (status) (rate(watchlog_nginx_cache_total{${L}}[15m]))`)
      : Promise.resolve([]),
    cache
      ? instant(
          ctx,
          `topk(2, sum by (site) (rate(watchlog_nginx_cache_total{${L},status="HIT"}[1h])) / (sum by (site) (rate(watchlog_nginx_cache_total{${L}}[1h])) > 0))`,
        )
      : Promise.resolve([]),
    instant(
      ctx,
      `max(last_over_time(watchlog_nginx_open_files{${sel.owner}}[1h]) / last_over_time(watchlog_nginx_open_files_limit{${sel.owner}}[1h]))`,
    ),
    instant(ctx, `sum by (protocol) (rate(watchlog_nginx_tls_requests_total{${L}}[1h]))`),
  ]);
  return {
    topClient,
    classes,
    cache,
    cacheBy,
    cacheSites,
    openFiles,
    tls,
    own: await ownAddressMatcher(ctx),
  };
}

const shareOf = (m: Map<string, number>, keys: string[]) => {
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  return total > 0 ? keys.reduce((s, k) => s + (m.get(k) ?? 0), 0) / total : 0;
};

export function summaries(
  h: Head,
  reasons: Reason[],
  d: CardData,
  markers: Marker[],
): SummariesPanel {
  const K = P + '.card';
  const cards: SummariesPanel['cards'] = [];
  // Clients: the busiest address's share of this hour, and who asks (user agents).
  const ua = byLabel(d.classes, 'class');
  const parts: { keys: string[]; id: string; tone: Tone }[] = [
    { id: 'browsers', keys: ['browser'], tone: 'blue' },
    { id: 'crawlers', keys: ['crawler'], tone: 'violet' },
    { id: 'apps', keys: ['mobile_app'], tone: 'green' },
    { id: 'other', keys: ['script', 'monitoring', 'empty'], tone: 'grey' },
  ];
  const uaShares = parts.map((p) => ({ ...p, share: shareOf(ua, p.keys) }));
  const ranked = [...d.topClient].sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0));
  const top = ranked.find((r) => !d.own(r.labels.client ?? ''));
  const topShare = top?.points[0]?.[1] ?? null;
  // This server's own requests, said apart when they are a large share.
  const self = ranked
    .filter((r) => d.own(r.labels.client ?? ''))
    .reduce((a, r) => a + (r.points[0]?.[1] ?? 0), 0);
  cards.push({
    id: 'clients',
    titleKey: `${K}.clients.title`,
    value: topShare,
    unit: 'ratio',
    words: { key: top ? `${K}.clients.words` : `${K}.clients.wordsNone` },
    text: top
      ? self >= 0.1
        ? {
            key: `${K}.clients.textSelf`,
            values: { address: top.labels.client ?? '', self: pct(self) },
          }
        : { key: `${K}.clients.text`, values: { address: top.labels.client ?? '' } }
      : self > 0
        ? { key: `${K}.clients.onlySelf`, values: { self: pct(self) } }
        : { key: `${K}.clients.off` },
    bar: uaShares.filter((p) => p.share > 0).map((p) => ({ share: p.share, tone: p.tone })),
    legend: uaShares
      .filter((p) => p.share > 0)
      .map((p) => ({
        text: { key: `${K}.clients.${p.id}`, values: { pct: pct(p.share) } },
        tone: p.tone,
      })),
    ...(topShare !== null && topShare >= 0.25 ? { severity: 'warning' as Severity } : {}),
    open: 'clients',
  });
  // Cache, only where there is one.
  if (d.cache) {
    const st = byLabel(d.cacheBy, 'status');
    const asked = [...st.values()].some((x) => x > 0);
    const hit = shareOf(st, ['HIT']);
    const miss = shareOf(st, ['MISS', 'BYPASS']);
    const other = asked ? Math.max(0, 1 - hit - miss) : 0;
    const drop = reasons.find((r) => r.code.startsWith('nginx_cache_drop'));
    const sites = d.cacheSites.map((r) => ({
      site: r.labels.site ?? '',
      pct: pct(r.points[0]?.[1] ?? 0),
    }));
    cards.push({
      id: 'cache',
      titleKey: `${K}.cache.title`,
      value: asked ? hit : null,
      unit: 'ratio',
      words: { key: asked ? `${K}.cache.words` : `${K}.cache.wordsNone` },
      text: {
        key:
          sites.length > 1 ? `${K}.cache.two` : sites.length ? `${K}.cache.one` : `${K}.cache.none`,
        values: {
          a: sites[0]?.site ?? '',
          ap: sites[0]?.pct ?? null,
          b: sites[1]?.site ?? '',
          bp: sites[1]?.pct ?? null,
          saved: rate(st.get('HIT') ?? 0).replace('/s', ''),
        },
      },
      bar: [
        { share: hit, tone: 'green' as Tone },
        { share: miss, tone: 'grey' as Tone },
        { share: other, tone: 'amber' as Tone },
      ].filter((b) => b.share > 0),
      legend: (
        [
          { text: { key: `${K}.cache.hit`, values: { pct: pct(hit) } }, tone: 'green', share: hit },
          {
            text: { key: `${K}.cache.miss`, values: { pct: pct(miss) } },
            tone: 'grey',
            share: miss,
          },
          {
            text: { key: `${K}.cache.other`, values: { pct: pct(other) } },
            tone: 'amber',
            share: other,
          },
        ] as const
      )
        .filter((l) => l.share > 0)
        .map(({ text, tone }) => ({ text, tone })),
      ...(drop ? { severity: 'warning' as Severity } : {}),
      open: 'cache',
    });
  }
  // Nginx itself: connections against worker_connections, workers, drops, the last reload.
  const used = h.active !== null && h.wc ? Math.min(1, h.active / h.wc) : null;
  const reload = [...markers].reverse().find((m) => m.kind === 'reload');
  const failedReload = reasons.some((r) => r.code === 'nginx_reload_failed');
  const files = v(d.openFiles);
  const dropped = Math.round(h.dropped ?? 0);
  cards.push({
    id: 'nginx',
    titleKey: `${K}.nginx.title`,
    value: used,
    unit: 'ratio',
    words: { key: used === null ? `${K}.nginx.wordsNoStub` : `${K}.nginx.words` },
    text: {
      key: !h.instances ? `${K}.nginx.none` : reload ? `${K}.nginx.reload` : `${K}.nginx.text`,
      values: {
        instances: h.instances,
        workers: h.workers ?? '—',
        dropped,
        ...(reload ? { at: reload.at } : {}),
      },
    },
    bar:
      used === null
        ? []
        : [
            { share: used, tone: 'green' },
            { share: 1 - used, tone: 'empty' },
          ],
    legend: [
      ...(h.active !== null
        ? [
            {
              text: { key: `${K}.nginx.connections`, values: { n: Math.round(h.active) } },
              tone: 'green' as Tone,
            },
          ]
        : []),
      ...(files !== null
        ? [{ text: { key: `${K}.nginx.files`, values: { pct: pct(files) } }, tone: 'grey' as Tone }]
        : []),
    ],
    ...(failedReload || (used ?? 0) >= 0.95
      ? { severity: 'critical' as Severity }
      : dropped > 0 || (used ?? 0) >= 0.8
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'connections',
  });
  // Certificates: the first to expire, and the TLS versions in use.
  // Without a TLS connection in the window there are no shares: "older 100%" was false.
  const tls = new Map([...byLabel(d.tls, 'protocol')].filter((x) => x[1] > 0));
  const t13 = shareOf(tls, ['TLSv1.3']);
  const t12 = shareOf(tls, ['TLSv1.2']);
  const old = tls.size ? Math.max(0, 1 - t13 - t12) : 0;
  const days = h.certDays;
  cards.push({
    id: 'certs',
    titleKey: `${K}.certs.title`,
    value: days,
    unit: 'count',
    words: { key: days === null ? `${K}.certs.wordsNone` : `${K}.certs.words` },
    text:
      days === null
        ? { key: tls.size ? `${K}.certs.tlsOnly` : `${K}.certs.none`, values: { pct: pct(t13) } }
        : {
            key: tls.size ? `${K}.certs.text` : `${K}.certs.textNoTls`,
            values: { site: h.certSite ?? '', pct: pct(t13) },
          },
    bar: tls.size
      ? [
          { share: t13, tone: 'green' as Tone },
          { share: t12, tone: 'amber' as Tone },
          { share: old, tone: 'red' as Tone },
        ].filter((b) => b.share > 0)
      : [],
    legend: tls.size
      ? [
          { text: { key: `${K}.certs.t13`, values: { pct: pct(t13) } }, tone: 'green' as Tone },
          ...(t12 > 0
            ? [
                {
                  text: { key: `${K}.certs.t12`, values: { pct: pct(t12) } },
                  tone: 'amber' as Tone,
                },
              ]
            : []),
          ...(old > 0
            ? [{ text: { key: `${K}.certs.old`, values: { pct: pct(old) } }, tone: 'red' as Tone }]
            : []),
        ]
      : [],
    ...(days !== null && days < 3
      ? { severity: 'critical' as Severity }
      : days !== null && days < 14
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'tls',
  });
  return {
    id: 'cards',
    title: `${K}.title`,
    kind: 'summaries',
    span: 2,
    state: 'ok',
    note: { key: `${K}.note` },
    cards,
  };
}

export { DAY };
