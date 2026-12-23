// SPDX-License-Identifier: AGPL-3.0-only
// Traefik's page on one scroll (1.7, ADR-254; the design AppTraefik in the one-page style):
// "Right now", the chart with its views (Status, Latency, Bandwidth, Connections), 01 where
// requests go (hosts → services), 02 routers worst first, 03 why it fails, and four cards
// (Certificates, Middlewares, Traefik itself, Clients).
//
// Two sources, either or both: the access log the agents read on the machine
// (watchlog_traefik_*, by Traefik's workload, container or unit) and Traefik's own metrics
// (traefik_*, service=<id>). Requests, 5xx and p95 come from the log when it is read (it has
// hosts, URLs and finer latency), else from the metrics, else from eBPF; one source per number,
// so the hero, the chart and the sections agree. Servers up, certificates, reloads and Traefik's
// process only the metrics have; hosts, URLs, retries per request and clients only the log.
import { escapeLabelValue } from '../../query/catalog.js';
import { sourceMatchers } from '../../query/nginx.js';
import { isInternal } from '../traefik-backends.js';
import { lastPoint, rate, sumPoints } from './nginx-page.js';
import {
  changeWords,
  CHANGE_LOOKBACK_S,
  chartMarkers,
  goingSince,
  lastBefore,
  type Marker,
} from './changes.js';
import { history, pastEvents, rightNow, showsNow, zoomed } from './one-page.js';
import { ago } from './owners.js';
import { instant, one, peaks, peakStack, range, windowOf } from './query.js';
import {
  answeredItselfExpr,
  traefikExtra,
  traefikServices,
  type TraefikService,
} from './traefik.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  CausesPanel,
  ChartPanel,
  HeroPanel,
  Link,
  PageContext,
  Panel,
  RowsPanel,
  SankeyNode,
  SankeyPanel,
  Severity,
  SummariesPanel,
  Text,
} from './types.js';
import { NOT_KNOWN } from './types.js';

export const P = 'integrations.traefik.page';
/**
 * The item tabs (a drawer each) by the query parameter the panels route accepts: a service is
 * Traefik's upstream, a host its site; a router goes by `group` until the route takes
 * `router` (a shared request, phases/apps-web.md).
 */
export const TAB = { service: 'service', host: 'host', router: 'router' } as const;
const DAY = 86_400;
/** Every rate and p95 on the page is over this window, the hero's and the sections' alike. */
export const W = '5m';
/**
 * W in seconds. A rate over W is increase(W) / WS, never rate(): a series that stops inside W
 * (a reader restarted and names the upstream "-" now) keeps its whole rate() until it leaves
 * W, so the old and the new series would count the same requests twice.
 */
export const WS = 300;
const EP = 'entrypoint!~"metrics|traefik"';

const v = (rows: QuerySeries[]) => rows[0]?.points[0]?.[1] ?? null;
export const ms = (s: number) =>
  s >= 1 ? `${Math.round(s * 10) / 10} s` : `${Math.round(s * 1000)} ms`;
export const pct = (x: number | null) =>
  x === null ? null : Math.round(x * 100 * (x < 0.1 ? 10 : 1)) / (x < 0.1 ? 10 : 1);
const sev5 = (r: number | null): Severity | undefined =>
  r === null ? undefined : r >= 0.05 ? 'critical' : r >= 0.01 ? 'warning' : undefined;
export const itemLink = (tab: string, id: string, name = id): Link => ({
  kind: 'item',
  tab,
  id,
  name,
});
/** "cart@file" → "cart"; Kubernetes names keep their namespace part. */
export const short = (name: string) => name.replace(/@[a-z0-9-]+$/i, '');
const q = (s: string) => `"${escapeLabelValue(s)}"`;

// ---- Sources -------------------------------------------------------------------------

export interface Src {
  /** The access log's owner matchers, when its series are there. */
  log: string | null;
  /** Traefik's metrics are read (the collector found them). */
  metrics: boolean;
  /** What requests, 5xx and p95 come from. */
  kind: 'log' | 'metrics' | 'ebpf';
  s: string;
  /** A counter of requests with a `code` label (or `class` for eBPF), with extra matchers. */
  req: (m?: string) => string;
  bucket: string;
  /** The routers' requests: log (router, upstream, class) or metrics (router, traefik_service, code). */
}

export async function sourceOf(ctx: PageContext): Promise<Src> {
  const s = one(ctx.row.id);
  const owner = sourceMatchers(ctx.row.target as Parameters<typeof sourceMatchers>[0]);
  const [logs, mets] = await Promise.all([
    owner
      ? instant(ctx, `sum(increase(watchlog_traefik_requests_total{${owner}}[1h]))`)
      : Promise.resolve([] as QuerySeries[]),
    instant(ctx, `count(last_over_time(traefik_entrypoint_requests_total{${s}}[1h]))`),
  ]);
  const log = owner && (v(logs) ?? 0) > 0 ? owner : null;
  const metrics = (v(mets) ?? 0) > 0;
  if (log)
    return {
      log,
      metrics,
      kind: 'log',
      s,
      req: (m = '') => `watchlog_traefik_requests_total{${log}${m && `,${m}`}}`,
      bucket: `watchlog_traefik_request_seconds_bucket{${log}}`,
    };
  if (metrics || !owner)
    return {
      log: null,
      metrics,
      kind: 'metrics',
      s,
      req: (m = '') => `traefik_entrypoint_requests_total{${s},${EP}${m && `,${m}`}}`,
      bucket: `traefik_entrypoint_request_duration_seconds_bucket{${s},${EP}}`,
    };
  return {
    log: null,
    metrics: false,
    kind: 'ebpf',
    s,
    req: (m = '') =>
      `watchlog_http_server_requests_total{${owner}${m && `,${m.replace('code=~"5.."', 'class="5xx"')}`}}`,
    bucket: `watchlog_http_server_request_duration_seconds_bucket{${owner}}`,
  };
}

const classExpr = (src: Src, w = '2m') =>
  src.kind === 'ebpf'
    ? `sum by (class) (rate(${src.req()}[${w}]))`
    : `sum by (class) (label_replace(rate(${src.req()}[${w}]), "class", "\${1}xx", "code", "([1-5])..")) `;
export const quantileExpr = (qn: number, bucket: string, by = '', w = W) =>
  `histogram_quantile(${qn}, sum by (${by ? `${by}, ` : ''}le) (rate(${bucket}[${w}])))`;

// ---- Services and routers: one query each, every section reads them ------------------------

export interface Svc {
  /** Traefik's name ("cart@file"). */
  name: string;
  label: string;
  rps: number;
  failed: number;
  /** Requests Traefik answered itself for it (no server up), a second. */
  answered: number;
  p95: number | null;
  up: number | null;
  servers: number | null;
  ready: number | null;
  down: boolean;
  open?: Link;
  meta?: TraefikService;
  severity?: Severity;
}

export interface Router {
  name: string;
  service: string | null;
  rps: number;
  failed: number;
  p95: number | null;
  severity?: Severity;
}

/** host → service or router → service pairs: [requests, 5xx] a second over W. */
interface Pair {
  from: string;
  to: string;
  value: number;
  failed: number;
}

export interface Flow {
  /** 'hosts' (json log), 'routers' (common log or metrics). */
  left: 'hosts' | 'routers';
  pairs: Pair[];
}

export function backendLink(b: TraefikService['backend']): Link | undefined {
  if (b.kind === 'workload' && b.namespace && b.workloadKind && b.name)
    return { kind: 'workload', id: `${b.namespace}/${b.workloadKind}/${b.name}`, name: b.name };
  if (b.kind === 'container' && b.name) return { kind: 'container', id: b.name, name: b.name };
  return undefined;
}

export async function flowOf(
  ctx: PageContext,
  src: Src,
  svcOf: Map<string, string> = new Map(),
): Promise<Flow> {
  if (src.log) {
    // By router too, so a 503 without its service name is drawn to its router's service.
    const routes = withRouterServices(
      await instant(
        ctx,
        `sum by (site, router, upstream, class) (increase(watchlog_traefik_route_requests_total{${src.log}}[${W}]) / ${WS})`,
      ),
      svcOf,
    );
    if (routes.some((r) => r.labels.site && r.labels.site !== '-'))
      return {
        left: 'hosts',
        pairs: pairsOf(routes, 'site', 'upstream', (r) => r.labels.class === '5xx'),
      };
    return {
      left: 'routers',
      pairs: pairsOf(routes, 'router', 'upstream', (r) => r.labels.class === '5xx'),
    };
  }
  const routes = await instant(
    ctx,
    `sum by (router, traefik_service, code) (increase(traefik_router_requests_total{${src.s}}[${W}]) / ${WS})`,
  );
  return {
    left: 'routers',
    pairs: pairsOf(routes, 'router', 'traefik_service', (r) => /^5/.test(r.labels.code ?? '')),
  };
}

function pairsOf(
  rows: QuerySeries[],
  from: string,
  to: string,
  failed: (r: QuerySeries) => boolean,
): Pair[] {
  const m = new Map<string, Pair>();
  for (const r of rows) {
    const f = r.labels[from] ?? '-';
    const t = r.labels[to] ?? '-';
    if (isInternal(f) || isInternal(t)) continue;
    const k = `${f}\u0000${t}`;
    const p = m.get(k) ?? { from: f, to: t, value: 0, failed: 0 };
    const y = r.points[0]?.[1] ?? 0;
    p.value += y;
    if (failed(r)) p.failed += y;
    m.set(k, p);
  }
  return [...m.values()].filter((p) => p.value > 0);
}

/**
 * Each router's service, from the log lines that named it (or Traefik's metrics). While a
 * service has no server up, Traefik's 503 lines have no ServiceName, so a reader that started
 * then never learns it: those lines carry upstream "-" and the router alone says whose they are.
 */
export async function routerServicesOf(ctx: PageContext, src: Src): Promise<Map<string, string>> {
  const [log, met] = await Promise.all([
    src.log
      ? instant(
          ctx,
          `count by (router, upstream) (last_over_time(watchlog_traefik_route_requests_total{${src.log},upstream!="-"}[1d]))`,
        )
      : Promise.resolve([] as QuerySeries[]),
    src.metrics
      ? instant(
          ctx,
          `count by (router, traefik_service) (last_over_time(traefik_router_requests_total{${src.s}}[1d]))`,
        )
      : Promise.resolve([] as QuerySeries[]),
  ]);
  const seen = new Map<string, Set<string>>();
  for (const r of [...log, ...met]) {
    const router = r.labels.router;
    const svc = r.labels.upstream ?? r.labels.traefik_service;
    if (!router || router === '-' || !svc || svc === '-') continue;
    seen.set(router, (seen.get(router) ?? new Set()).add(svc));
  }
  // Only a router with one service: a weighted or mirrored router can't be told apart.
  return new Map([...seen].filter(([, s]) => s.size === 1).map(([r, s]) => [r, [...s][0]!]));
}

/** Rows whose upstream is "-" take their router's service when it is known. */
export function withRouterServices(rows: QuerySeries[], svcOf: Map<string, string>): QuerySeries[] {
  return rows.map((r) => {
    const svc = r.labels.upstream === '-' && r.labels.router ? svcOf.get(r.labels.router) : null;
    return svc ? { ...r, labels: { ...r.labels, upstream: svc } } : r;
  });
}

/** Every service: the flow's numbers, its servers (metrics) and its backend. */
export async function servicesOf(ctx: PageContext, src: Src, flow: Flow): Promise<Svc[]> {
  const [meta, p95s, answered, itself] = await Promise.all([
    src.metrics ? traefikServices(ctx) : Promise.resolve([] as TraefikService[]),
    src.log
      ? instant(
          ctx,
          quantileExpr(0.95, `watchlog_traefik_upstream_seconds_bucket{${src.log}}`, 'upstream'),
        )
      : src.metrics
        ? instant(
            ctx,
            quantileExpr(
              0.95,
              `traefik_service_request_duration_seconds_bucket{${src.s}}`,
              'traefik_service',
            ),
          )
        : Promise.resolve([] as QuerySeries[]),
    answeredOf(ctx, src),
    // Without router labels (Traefik's default) its own 503s are counted on no service: the
    // entrypoints' 503s less the services', as the no_server_up finding reads them.
    !src.log && src.metrics
      ? instant(ctx, `(${answeredItselfExpr(src.s, W)}) / ${WS}`)
      : Promise.resolve([] as QuerySeries[]),
  ]);
  if (!answered.size) {
    // Each service with no server up answers them (the finding says the same number for each).
    const n = Math.max(0, v(itself) ?? 0);
    if (n >= 0.05) for (const m of meta) if (m.down) answered.set(m.name, n);
  }
  const p95Of = new Map(
    p95s.map((r) => [r.labels.upstream ?? r.labels.traefik_service ?? '', v([r])]),
  );
  const totals = new Map<string, { value: number; failed: number }>();
  for (const p of flow.pairs) {
    const t = totals.get(p.to) ?? { value: 0, failed: 0 };
    t.value += p.value;
    t.failed += p.failed;
    totals.set(p.to, t);
  }
  const names = new Set([...totals.keys(), ...meta.map((m) => m.name)]);
  names.delete('-');
  names.delete('other');
  return [...names]
    .map((name) => {
      const m = meta.find((x) => x.name === name);
      const t = totals.get(name) ?? { value: 0, failed: 0 };
      const ans = answered.get(name) ?? 0;
      const down = m ? m.down : t.value > 0 && ans >= 0.9 * t.value && t.failed >= 0.9 * t.value;
      const r5 = t.value > 0 ? t.failed / t.value : null;
      const p = p95Of.get(name) ?? null;
      const severity: Severity | undefined = down ? 'critical' : sev5(r5);
      return {
        name,
        label: m && m.backend.kind !== 'unknown' ? m.backend.label : short(name),
        rps: t.value,
        failed: t.failed,
        answered: ans,
        p95: p === null || Number.isNaN(p) ? null : p,
        up: m?.serversUp ?? null,
        servers: m?.servers ?? null,
        ready: m?.backend.readyEndpoints ?? null,
        down,
        ...(m && backendLink(m.backend) ? { open: backendLink(m.backend)! } : {}),
        ...(m ? { meta: m } : {}),
        ...(severity ? { severity } : {}),
      };
    })
    .sort((a, b) => Number(b.down) - Number(a.down) || b.rps - a.rps);
}

/** Requests Traefik answered itself with a 5xx, a second, by service (no server up). */
async function answeredOf(ctx: PageContext, src: Src): Promise<Map<string, number>> {
  const rows = src.log
    ? await instant(
        ctx,
        `sum by (upstream) (increase(watchlog_traefik_answered_total{${src.log},code=~"5.."}[${W}]) / ${WS})`,
      )
    : src.metrics
      ? // 3.6 counts a 503 it answers itself on the router, never on the service.
        await instant(
          ctx,
          `sum by (traefik_service) (increase(traefik_router_requests_total{${src.s},code="503"}[${W}]) / ${WS}) - on (traefik_service) (sum by (traefik_service) (increase(traefik_service_requests_total{${src.s},code="503"}[${W}]) / ${WS}) or sum by (traefik_service) (increase(traefik_router_requests_total{${src.s}}[${W}]) / ${WS}) * 0)`,
        )
      : [];
  return new Map(
    rows.map((r) => [
      r.labels.upstream ?? r.labels.traefik_service ?? '',
      Math.max(0, v([r]) ?? 0),
    ]),
  );
}

export async function routersOf(ctx: PageContext, src: Src): Promise<Router[]> {
  const [reqs, p95, svcOf] = await Promise.all([
    src.log
      ? instant(
          ctx,
          `sum by (router, upstream, class) (increase(watchlog_traefik_route_requests_total{${src.log}}[${W}]) / ${WS})`,
        )
      : instant(
          ctx,
          `sum by (router, traefik_service, code) (increase(traefik_router_requests_total{${src.s}}[${W}]) / ${WS})`,
        ),
    src.log
      ? instant(
          ctx,
          `max by (router) (max_over_time(watchlog_traefik_router_seconds{${src.log},quantile="0.95"}[${W}]))`,
        )
      : instant(
          ctx,
          quantileExpr(0.95, `traefik_router_request_duration_seconds_bucket{${src.s}}`, 'router'),
        ),
    routerServicesOf(ctx, src),
  ]);
  const m = new Map<string, Router>();
  for (const r of reqs) {
    const name = r.labels.router ?? '-';
    if (isInternal(name)) continue;
    const x = m.get(name) ?? { name, service: null, rps: 0, failed: 0, p95: null };
    const y = r.points[0]?.[1] ?? 0;
    x.rps += y;
    if (r.labels.class === '5xx' || /^5/.test(r.labels.code ?? '')) x.failed += y;
    const svc = r.labels.upstream ?? r.labels.traefik_service;
    if (svc && svc !== '-' && y > 0) x.service = svc;
    // Every line "-" while its service has no server up: the router's earlier lines name it.
    x.service ??= svcOf.get(name) ?? null;
    m.set(name, x);
  }
  for (const r of p95) {
    const x = m.get(r.labels.router ?? '');
    const y = v([r]);
    if (x && y !== null && !Number.isNaN(y)) x.p95 = y;
  }
  return [...m.values()]
    .filter((r) => r.rps > 0)
    .map((r) => {
      const s = sev5(r.rps > 0 ? r.failed / r.rps : null);
      return s ? { ...r, severity: s } : r;
    });
}

// ---- The page ------------------------------------------------------------------------

/** What the sections and "Right now" read, over `ctx`'s window. */
async function readOf(ctx: PageContext, src: Src, svcOf: Map<string, string>) {
  const flow = await flowOf(ctx, src, svcOf);
  const [svcs, head, fails, past, cards] = await Promise.all([
    servicesOf(ctx, src, flow),
    headOf(ctx, src),
    failuresOf(ctx, src, svcOf),
    // When each failure going on now began: six hours a minute at a time.
    pastFailures(ctx, src, svcOf),
    cardQueries(ctx, src),
  ]);
  return { flow, svcs, head, cards, causes: causesOf(fails, svcs, past) };
}

export async function traefikOnePage(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const src = await sourceOf(ctx);
  const svcOf = await routerServicesOf(ctx, src);
  const [d, past, routers, chart, p95Now] = await Promise.all([
    readOf(ctx, src, svcOf),
    showsNow(input) ? null : readOf(rightNow(input), src, svcOf),
    routersOf(ctx, src),
    chartQueries(ctx, src),
    range(rightNow(input), quantileExpr(0.95, src.bucket)),
  ]);
  const now = past ?? d;
  const all = await markersOf(ctx, [...d.svcs, ...now.svcs], chart.reloads, input.now);
  const top = topOf(now.causes, now.svcs);
  const change = changeBefore(top?.since ?? null, all);
  const markers = withCause(
    chartMarkers(all, windowOf(ctx.range, ctx.now, ctx.step), change, false),
    change,
    top?.severity,
  );
  const sankey = sankeyOf(d.flow, d.svcs, src);
  const p95 = lastPoint(p95Now[0]?.points ?? []);
  return [
    heroOf(
      ctx,
      { ...now.head, p95 },
      now.svcs,
      past ? sankeyOf(now.flow, now.svcs, src) : sankey,
      now.causes,
      all,
      now.cards,
    ),
    chartOf(chart, markers, src),
    sankey,
    rowsOf(routers, d.svcs),
    d.causes,
    summariesOf(d.cards, src),
  ];
}

/** The cause "Right now" tells: the down service's own, else the largest. */
const topOf = (causes: CausesPanel, svcs: Svc[]): CausesPanel['items'][number] | undefined => {
  const down = svcs.find((x) => x.down);
  return (down && causes.items.find((c) => c.id === `noServer:${down.name}`)) || causes.items[0];
};

// ---- Right now -------------------------------------------------------------------------

interface Head {
  rps: number | null;
  r5: number | null;
  p95: number | null;
}

async function headOf(ctx: PageContext, src: Src): Promise<Head> {
  const [rps, r5] = await Promise.all([
    instant(ctx, `sum(increase(${src.req()}[${W}]) / ${WS})`),
    instant(
      ctx,
      `(sum(increase(${src.req('code=~"5.."')}[${W}]) / ${WS}) or vector(0)) / (sum(increase(${src.req()}[${W}]) / ${WS}) > 0)`,
    ),
  ]);
  return { rps: v(rps), r5: v(r5), p95: null };
}

export function heroOf(
  ctx: PageContext,
  h: Head,
  svcs: Svc[],
  flow: SankeyPanel,
  causes: CausesPanel,
  markers: Marker[],
  cards: CardData,
): HeroPanel {
  const H = P + '.hero';
  // The hero's rate is the flow's: the sum of its left column (one query, W).
  const flowTotal = flow.left.reduce((s, n) => s + n.value, 0);
  const rps = flow.left.length ? flowTotal : h.rps;
  // And its 5xx share the flow's too: the traefik node beside it reads the same percent.
  const flowFailed = flow.links.reduce((s, l) => s + (l.failed ?? 0), 0);
  const r5 = flow.left.length && flowTotal > 0 ? flowFailed / flowTotal : h.r5;
  const withServers = svcs.filter((x) => x.servers !== null || x.ready !== null || x.down);
  const upN = withServers.filter((x) => !x.down).length;
  const down = svcs.filter((x) => x.down);
  const numbers: HeroPanel['numbers'] = [
    { id: 'rps', labelKey: `${H}.n.rps`, value: rps, unit: 'per_second' },
    {
      id: '5xx',
      labelKey: `${H}.n.r5`,
      value: r5,
      unit: 'ratio',
      ...(sev5(r5) ? { severity: sev5(r5)! } : {}),
    },
    {
      id: 'p95',
      labelKey: `${H}.n.p95`,
      value: h.p95,
      unit: 'seconds',
      ...(h.p95 !== null && h.p95 > 1 ? { severity: 'warning' as Severity } : {}),
    },
    {
      id: 'services',
      labelKey: `${H}.n.services`,
      value: withServers.length ? upN : svcs.length ? svcs.length : null,
      of: withServers.length || null,
      unit: 'count',
      ...(down.length ? { severity: 'critical' as Severity } : {}),
    },
  ];
  const base = { id: 'hero', title: `${H}.title`, span: 2 as const, state: 'ok' as const };
  const top = topOf(causes, svcs);
  const since = top?.since ?? null;
  const change = changeBefore(since, markers);
  const changeLine = (): Text[] =>
    since
      ? [
          change
            ? {
                key: `${H}.sinceAfter`,
                values: { at: since, change: changeWords(change), changeAt: change.at },
              }
            : { key: `${H}.since`, values: { at: since } },
        ]
      : [];
  if (down.length) {
    const d = down[0]!;
    const cause: Text[] = [
      {
        key: `${H}.answers503`,
        values: { name: short(d.name), rate: rate(d.answered || d.failed) },
      },
    ];
    if (d.ready !== null && d.meta?.backend.kind === 'workload')
      cause.push({
        key: `${H}.backendReady`,
        values: { name: d.label, ready: d.ready ?? 0 },
      });
    else if (d.servers !== null)
      cause.push({
        key: `${H}.serversUp`,
        values: { name: d.label, up: d.up ?? 0, of: d.servers },
      });
    cause.push(...changeLine());
    return {
      ...base,
      kind: 'hero',
      severity: 'critical',
      sentence: {
        key: down.length > 1 ? `${H}.noServerMany` : `${H}.noServer`,
        values: { name: short(d.name), n: down.length },
      },
      cause,
      target: 'causes',
      ...(d.open ? { open: d.open } : {}),
      numbers,
    };
  }
  if (r5 !== null && r5 >= 0.01) {
    const worst = [...svcs].sort((a, b) => b.failed - a.failed)[0];
    const cause: Text[] = [];
    if (worst && worst.failed > 0 && top)
      cause.push({
        key: `${H}.why.${top.id.slice(0, top.id.indexOf(':'))}`,
        values: { name: String(top.text.values?.name ?? worst.label), share: pct(top.share) },
      });
    cause.push(...changeLine());
    return {
      ...base,
      kind: 'hero',
      severity: r5 >= 0.05 ? 'critical' : 'warning',
      sentence: { key: `${H}.failing`, values: { pct: pct(r5) } },
      ...(cause.length ? { cause } : {}),
      target: 'causes',
      ...(worst?.open ? { open: worst.open } : {}),
      numbers,
    };
  }
  // Not failing: a certificate about to expire, or a failed reload, is the sentence.
  if (cards.certDays !== null && cards.certDays < 14)
    return {
      ...base,
      kind: 'hero',
      severity: cards.certDays < 3 ? 'critical' : 'warning',
      sentence: { key: `${H}.cert`, values: { name: cards.certCn ?? '', days: cards.certDays } },
      target: 'cards',
      numbers,
    };
  if (cards.reloadFailed)
    return {
      ...base,
      kind: 'hero',
      severity: 'warning',
      sentence: { key: `${H}.reloadFailed`, values: { at: cards.reloadFailed } },
      target: 'cards',
      numbers,
    };
  return {
    ...base,
    kind: 'hero',
    severity: 'ok',
    sentence: { key: `${H}.healthy` },
    cause: [
      withServers.length
        ? { key: `${H}.healthyLine`, values: { n: withServers.length } }
        : { key: `${H}.healthyNoChecks`, values: { n: svcs.length } },
    ],
    numbers,
  };
}

/** The last change in the 30 minutes before a failure began, else none: never a later one. */
export function changeBefore(since: number | null, markers: Marker[]): Marker | undefined {
  return lastBefore(
    markers.filter((m) => m.kind !== 'reload'),
    since,
    1800,
  );
}

/** The change the hero names takes the cause's severity; the others stay calm. */
export function withCause(
  markers: Marker[],
  change: Marker | undefined,
  severity: Severity | undefined,
): Marker[] {
  if (!change || !severity || severity === 'ok' || severity === 'info') return markers;
  return markers.map((m) => (m === change ? { ...m, severity } : m));
}

// ---- The chart -------------------------------------------------------------------------

interface ChartData {
  classes: QuerySeries[];
  p50: QuerySeries[];
  p95: QuerySeries[];
  p99: QuerySeries[];
  bytes: QuerySeries[];
  conns: QuerySeries[];
  reloads: QuerySeries[];
}

async function chartQueries(ctx: PageContext, src: Src): Promise<ChartData> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const none = Promise.resolve([] as QuerySeries[]);
  const [classes, p50, p95, p99, bytes, conns, reloads] = await Promise.all([
    // Each step's worst moment: the most 5xx, else the most requests.
    peakStack(ctx, classExpr(src), (at) => at({ class: '5xx' })),
    peaks(ctx, quantileExpr(0.5, src.bucket)),
    peaks(ctx, quantileExpr(0.95, src.bucket)),
    peaks(ctx, quantileExpr(0.99, src.bucket)),
    src.metrics
      ? range(
          ctx,
          `label_replace(sum(rate(traefik_entrypoint_responses_bytes_total{${src.s},${EP}}[2m])), "dir", "out", "", "") or label_replace(sum(rate(traefik_entrypoint_requests_bytes_total{${src.s},${EP}}[2m])), "dir", "in", "", "")`,
        )
      : src.log
        ? range(ctx, `sum by (dir) (rate(watchlog_traefik_bytes_total{${src.log}}[2m]))`)
        : none,
    src.metrics
      ? peakStack(ctx, `sum by (entrypoint) (traefik_open_connections{${src.s},${EP}})`)
      : none,
    src.metrics
      ? range(ctx, `sum(increase(traefik_config_reloads_total{${src.s}}[${w.step}s])) > 0`)
      : none,
  ]);
  return { classes, p50, p95, p99, bytes, conns, reloads };
}

export function chartOf(d: ChartData, markers: Marker[], src: Src): ChartPanel {
  const C = P + '.chart';
  const group = (cls: string[]) =>
    sumPoints(d.classes.filter((r) => cls.includes(r.labels.class ?? '')));
  const by = (label: string, value: string) =>
    d.bytes.find((r) => r.labels[label] === value)?.points ?? [];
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
          { id: '4xx', nameKey: `${C}.c4xx`, tone: 'amber', points: group(['4xx']), stacked: true },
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
        ...(d.bytes.length ? {} : { emptyKey: `${C}.noBytes` }),
        series: [
          {
            id: 'out',
            nameKey: `${C}.out`,
            tone: 'blue',
            points: by('dir', 'out'),
            stacked: true,
            gradient: true,
          },
          { id: 'in', nameKey: `${C}.in`, tone: 'green', points: by('dir', 'in'), stacked: true },
        ],
      },
      {
        id: 'connections',
        titleKey: `${C}.connections`,
        unit: 'count',
        totalKey: `${C}.open`,
        ...(d.conns.length ? {} : { emptyKey: src.metrics ? `${C}.noConns` : `${C}.needsMetrics` }),
        // One series per entrypoint (web, websecure), named as Traefik names them.
        series: d.conns.map((r, i) => ({
          id: `ep-${r.labels.entrypoint ?? i}`,
          name: r.labels.entrypoint ?? '',
          tone: (['blue', 'green', 'violet', 'amber'] as const)[i % 4]!,
          points: r.points,
          stacked: true,
          ...(i === 0 ? { gradient: true } : {}),
        })),
      },
    ],
    markers,
  };
}

/** Rollouts and change events of the services' backends, and Traefik's reloads. */
async function markersOf(
  ctx: PageContext,
  svcs: Svc[],
  reloads: QuerySeries[],
  at: number,
): Promise<Marker[]> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const now = Math.floor(at / 1000);
  const targets = new Map<string, Svc>();
  for (const s of svcs) {
    const b = s.meta?.backend;
    if (b?.kind === 'workload' && b.namespace && b.workloadKind && b.name)
      targets.set(`${b.workloadKind}/${b.namespace}/${b.name}`, s);
  }
  const t = ctx.row.target as { kind?: string; host?: string };
  // On a server (a unit, a process group, a container or a Compose service): its server's
  // events, as Nginx's page has them.
  const host = t.kind !== 'workload' && t.host ? `Node/${t.host}` : null;
  const keys = [...targets.keys(), ...(host ? [host] : [])];
  const out: Marker[] = [];
  if (keys.length) {
    const rows = await ctx.db
      .selectFrom('change_markers')
      .select(['kind', 'target', 'ts', 'details'])
      .where('cluster_id', '=', ctx.row.cluster_id)
      .where('kind', 'in', ['rollout', 'image', 'external'])
      .where('target', 'in', keys)
      .where('ts', '>=', new Date((Math.min(w.start, now - CHANGE_LOOKBACK_S) - 1800) * 1000))
      .where('ts', '<=', new Date(Math.max(w.end + w.step, now) * 1000))
      .orderBy('ts', 'desc')
      .limit(200)
      .execute();
    for (const r of rows) {
      const d = (typeof r.details === 'string' ? JSON.parse(r.details) : r.details) as {
        title?: string;
      } | null;
      const at = Math.floor(new Date(r.ts).getTime() / 1000);
      const s = targets.get(r.target);
      out.push({
        at,
        kind: 'rollout',
        text:
          r.kind === 'external' && d?.title
            ? { key: `${P}.marker.event`, values: { title: d.title, at } }
            : { key: `${P}.marker.rollout`, values: { name: s?.label ?? r.target, at } },
        // Calm until the hero names it: a fix after the break must never read red.
        severity: 'info',
      });
    }
  }
  for (const r of reloads)
    for (const [at, y] of r.points)
      if ((y ?? 0) > 0)
        out.push({ at, kind: 'reload', text: { key: `${P}.marker.reload`, values: { at } } });
  return out.sort((a, b) => a.at - b.at);
}

// ---- 01 Where requests go ---------------------------------------------------------------

const MAX_LEFT = 6;
const REST = '__rest';
/** The prefix of a router's node id in the flow's left column. */
export const ROUTER = 'router ';
const TRAEFIK = '-';

export function sankeyOf(flow: Flow, svcs: Svc[], src: Src): SankeyPanel {
  const F = P + '.flow';
  const byName = new Map(svcs.map((s) => [s.name, s]));
  const leftTotals = new Map<string, { value: number; failed: number }>();
  for (const p of flow.pairs) {
    const t = leftTotals.get(p.from) ?? { value: 0, failed: 0 };
    t.value += p.value;
    t.failed += p.failed;
    leftTotals.set(p.from, t);
  }
  const named = [...leftTotals.entries()]
    .filter(([k]) => k !== '-' && k !== 'other')
    .sort((a, b) => b[1].value - a[1].value);
  const shown = new Set(named.slice(0, MAX_LEFT).map(([k]) => k));
  // A router on the left opens the host drawer's router form ("router <name>"): node ids are
  // unique across columns, and a router may share its name with its service.
  const leftId = (k: string) => (flow.left === 'hosts' ? k : `${ROUTER}${k}`);
  const left: SankeyNode[] = named
    .filter(([k]) => shown.has(k))
    .map(([k, t]) => {
      const r5 = t.value > 0 ? t.failed / t.value : 0;
      const s = sev5(r5);
      return {
        id: leftId(k),
        name: flow.left === 'hosts' ? k : short(k),
        value: t.value,
        text: { key: `${F}.left`, values: { rate: rate(t.value), pct: pct(r5) } },
        ...(s ? { severity: s } : {}),
        link: itemLink(TAB.host, leftId(k), k),
      };
    });
  const rest = [...leftTotals.entries()].filter(([k]) => !shown.has(k));
  const restValue = rest.reduce((a, [, t]) => a + t.value, 0);
  if (restValue > 0)
    left.push({
      id: REST,
      name: '',
      nameKey: flow.left === 'hosts' ? `${F}.restHosts` : `${F}.restRouters`,
      value: restValue,
      muted: true,
      text: { key: `${F}.restText`, values: { rate: rate(restValue) } },
    });
  const rightTotals = new Map<string, { value: number; failed: number }>();
  for (const p of flow.pairs) {
    const t = rightTotals.get(p.to) ?? { value: 0, failed: 0 };
    t.value += p.value;
    t.failed += p.failed;
    rightTotals.set(p.to, t);
  }
  const right: SankeyNode[] = [...rightTotals.entries()]
    .sort((a, b) => {
      const rank = (n: string) => (n === TRAEFIK ? 2 : n === 'other' ? 1 : 0);
      return rank(a[0]) - rank(b[0]) || b[1].value - a[1].value;
    })
    .map(([name, t]) => {
      if (name === TRAEFIK || name === 'other')
        return {
          id: name,
          name: '',
          nameKey: name === TRAEFIK ? `${F}.traefik` : `${F}.otherSvcs`,
          value: t.value,
          muted: true,
          text: { key: `${F}.traefikText`, values: { rate: rate(t.value) } },
        };
      const s = byName.get(name);
      const r5 = t.value > 0 ? t.failed / t.value : 0;
      const text: Text = s?.down
        ? {
            key: s.servers !== null ? `${F}.svcDown` : `${F}.svcDownReady`,
            values: { rate: rate(t.value), up: s.up ?? 0, of: s.servers ?? s.ready ?? 0 },
          }
        : s?.servers
          ? {
              key: `${F}.svcServers`,
              values: {
                rate: rate(t.value),
                up: s.up ?? 0,
                of: s.servers,
                p95: s.p95 === null ? '—' : ms(s.p95),
                pct: pct(r5),
              },
            }
          : {
              key: r5 >= 0.01 ? `${F}.svcFailing` : `${F}.svc`,
              values: { rate: rate(t.value), p95: s?.p95 == null ? '—' : ms(s.p95), pct: pct(r5) },
            };
      const severity = s?.severity ?? sev5(r5);
      return {
        id: name,
        name: s?.label ?? short(name),
        ...(s && s.label !== short(name) ? { sub: name } : {}),
        value: t.value,
        text,
        ...(severity ? { severity } : {}),
        link: itemLink(TAB.service, name, name),
      };
    });
  const sevOf = new Map(right.map((n) => [n.id, n.severity]));
  const links = new Map<string, SankeyPanel['links'][number]>();
  for (const p of flow.pairs) {
    const from = shown.has(p.from) ? leftId(p.from) : REST;
    const to = p.to;
    const k = `${from}\u0000${to}`;
    const l = links.get(k) ?? { from, to, value: 0, failed: 0 };
    l.value += p.value;
    l.failed = (l.failed ?? 0) + p.failed;
    const sv = sevOf.get(to);
    if (sv === 'critical' || sv === 'warning') l.severity = sv;
    links.set(k, l);
  }
  return {
    id: 'flow',
    title: `${F}.title`,
    kind: 'sankey',
    span: 2,
    unit: 'per_second',
    state: left.length ? 'ok' : 'empty',
    ...(flow.left === 'routers'
      ? { note: { key: src.log ? `${F}.noHosts` : `${F}.metricsOnly` } }
      : {}),
    pairs: true,
    left,
    right,
    links: [...links.values()].sort((a, b) => b.value - a.value),
  };
}

// ---- 02 Routers, worst first ------------------------------------------------------------

/** Worst first: failing by failed requests, then the slowest over a second, then the busiest. */
export function worstRouters(rows: Router[]): Router[] {
  const state = (r: Router) => (r.failed / (r.rps || 1) >= 0.01 ? 0 : (r.p95 ?? 0) > 1 ? 1 : 2);
  const weight = (r: Router) => (state(r) === 0 ? r.failed : state(r) === 1 ? r.p95! : r.rps);
  return [...rows]
    .filter((r) => r.name !== '-' && r.name !== 'other')
    .sort((a, b) => state(a) - state(b) || weight(b) - weight(a));
}

export function rowsOf(routers: Router[], svcs: Svc[]): RowsPanel {
  const U = P + '.routers';
  const all = worstRouters(routers);
  const byName = new Map(svcs.map((s) => [s.name, s]));
  return {
    id: 'routers',
    title: `${U}.title`,
    kind: 'rows',
    span: 1,
    state: all.length ? 'ok' : 'empty',
    ...(all.length ? { more: { key: `${U}.all`, tab: 'routers' } } : {}),
    total: all.length,
    rows: all.slice(0, 6).map((r) => {
      const r5 = r.rps > 0 ? r.failed / r.rps : 0;
      const svc = r.service ? byName.get(r.service) : undefined;
      const failing = r5 >= 0.01;
      const slow = !failing && (r.p95 ?? 0) > 1;
      const severity: Severity | undefined = failing
        ? r5 >= 0.05
          ? 'critical'
          : 'warning'
        : slow
          ? 'warning'
          : undefined;
      return {
        id: r.name,
        name: short(r.name),
        ...(r.service ? { sub: svc?.label ?? short(r.service) } : {}),
        pill: svc?.down
          ? { text: { key: `${U}.noServer` }, severity: 'critical' as Severity }
          : failing
            ? { text: { key: `${U}.fail`, values: { pct: pct(r5) } }, severity }
            : slow
              ? { text: { key: `${U}.slow` }, severity }
              : { text: { key: `${U}.fine` } },
        rate: r.rps,
        p95: r.p95,
        ...(severity ? { severity } : {}),
        link: itemLink(TAB.router, r.name, r.name),
      };
    }),
  };
}

// ---- 03 Why it fails --------------------------------------------------------------------

export type CauseKind = 'noServer' | 'unreachable' | 'timeout' | 'backend5xx' | 'other5xx';

export interface Fail {
  kind: CauseKind;
  service: string;
  /** Failed requests in the window, and a second now (W). */
  count: number;
  points: [number, number | null][];
  /** The raw evidence. */
  phrase: string;
}

/** Failed requests by service and kind, over the window: one source for the hero, 03 and drawers. */
/** The same over six hours, a point a minute: when each failure going on now began. */
export const pastFailures = async (ctx: PageContext, src: Src, svcOf: Map<string, string>) =>
  (await failuresOf(history(ctx), src, svcOf)).map((f) => ({
    ...f,
    points: pastEvents(ctx, f.points),
  }));

export async function failuresOf(
  ctx: PageContext,
  src: Src,
  svcOf: Map<string, string> = new Map(),
): Promise<Fail[]> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const R = `${ctx.range}s`;
  if (src.log) {
    const L = src.log;
    const [ansRaw, ansRRaw, tries, triesR] = await Promise.all([
      instant(
        ctx,
        `sum by (router, upstream, code) (increase(watchlog_traefik_answered_total{${L},code=~"5.."}[${R}]))`,
      ),
      range(
        ctx,
        `sum by (router, upstream, code) (increase(watchlog_traefik_answered_total{${L},code=~"5.."}[${w.step}s]))`,
      ),
      instant(
        ctx,
        `sum by (upstream, outcome) (increase(watchlog_traefik_upstream_server_tries_total{${L},outcome=~"5xx|failed|timeout"}[${R}]))`,
      ),
      range(
        ctx,
        `sum by (upstream, outcome) (increase(watchlog_traefik_upstream_server_tries_total{${L},outcome=~"5xx|failed|timeout"}[${w.step}s]))`,
      ),
    ]);
    // A 503 line without its service is its router's service's (see routerServicesOf).
    const ans = byUpstreamCode(withRouterServices(ansRaw, svcOf));
    const ansR = byUpstreamCode(withRouterServices(ansRRaw, svcOf));
    const out: Fail[] = [];
    for (const r of ans) {
      const svc = r.labels.upstream ?? '-';
      const code = r.labels.code ?? '503';
      out.push({
        kind: code === '503' ? 'noServer' : 'other5xx',
        service: svc,
        count: v([r]) ?? 0,
        points: ansR.find((x) => x.labels.upstream === svc && x.labels.code === code)?.points ?? [],
        phrase: `${code} · OriginStatus 0 · no ServiceAddr`,
      });
    }
    for (const r of tries) {
      const svc = r.labels.upstream ?? '-';
      const o = r.labels.outcome ?? '5xx';
      out.push({
        kind: o === 'failed' ? 'unreachable' : o === 'timeout' ? 'timeout' : 'backend5xx',
        service: svc,
        count: v([r]) ?? 0,
        points:
          triesR.find((x) => x.labels.upstream === svc && x.labels.outcome === o)?.points ?? [],
        phrase:
          o === 'failed'
            ? '502 · OriginStatus 502 · OriginDuration short'
            : o === 'timeout'
              ? '504 · Gateway Timeout'
              : 'DownstreamStatus = OriginStatus 5xx',
      });
    }
    return out.filter((f) => f.count >= 0.5);
  }
  if (!src.metrics) return [];
  const s = src.s;
  const [rt, rtR, sv, svR, ep, epR] = await Promise.all([
    instant(
      ctx,
      `sum by (traefik_service) (increase(traefik_router_requests_total{${s},code="503"}[${R}]))`,
    ),
    range(
      ctx,
      `sum by (traefik_service) (increase(traefik_router_requests_total{${s},code="503"}[${w.step}s]))`,
    ),
    instant(
      ctx,
      `sum by (traefik_service, code) (increase(traefik_service_requests_total{${s},code=~"5.."}[${R}]))`,
    ),
    range(
      ctx,
      `sum by (traefik_service, code) (increase(traefik_service_requests_total{${s},code=~"5.."}[${w.step}s]))`,
    ),
    instant(ctx, answeredItselfExpr(s, R)),
    range(ctx, answeredItselfExpr(s, `${w.step}s`)),
  ]);
  const out: Fail[] = [];
  const svc503 = new Map(
    sv
      .filter((r) => r.labels.code === '503')
      .map((r) => [r.labels.traefik_service ?? '', v([r]) ?? 0]),
  );
  for (const r of rt) {
    const name = r.labels.traefik_service ?? '-';
    const n = (v([r]) ?? 0) - (svc503.get(name) ?? 0);
    if (n >= 0.5)
      out.push({
        kind: 'noServer',
        service: name,
        count: n,
        points: rtR.find((x) => x.labels.traefik_service === name)?.points ?? [],
        phrase:
          'traefik_router_requests_total{code="503"} − traefik_service_requests_total{code="503"}',
      });
  }
  // No router labels (Traefik's default): its own 503s from its entrypoints, the service with no
  // server up's when one is down, else Traefik's own row (1.22.0; before, none were counted).
  const itself = v(ep) ?? 0;
  if (!rt.length && itself >= 0.5) {
    const down = (await traefikServices(ctx)).filter((x) => x.down);
    out.push({
      kind: 'noServer',
      service: down.length === 1 ? down[0]!.name : '-',
      count: itself,
      points: (epR[0]?.points ?? []).map(([t, y]) => [t, y === null ? null : Math.max(0, y)]),
      phrase:
        'traefik_entrypoint_requests_total{code="503"} − traefik_service_requests_total{code="503"}',
    });
  }
  for (const r of sv) {
    const name = r.labels.traefik_service ?? '-';
    const code = r.labels.code ?? '500';
    out.push({
      kind: code === '502' ? 'unreachable' : code === '504' ? 'timeout' : 'backend5xx',
      service: name,
      count: v([r]) ?? 0,
      points:
        svR.find((x) => x.labels.traefik_service === name && x.labels.code === code)?.points ?? [],
      phrase: `traefik_service_requests_total{code="${code}"}`,
    });
  }
  return out.filter((f) => f.count >= 0.5);
}

/** Rows summed by (upstream, code), the router dropped: their points added up. */
function byUpstreamCode(rows: QuerySeries[]): QuerySeries[] {
  const m = new Map<string, QuerySeries[]>();
  for (const r of rows) {
    const k = `${r.labels.upstream ?? '-'}\u0000${r.labels.code ?? ''}`;
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m.values()].map((rs) => ({
    labels: { upstream: rs[0]!.labels.upstream ?? '-', code: rs[0]!.labels.code ?? '' },
    points: sumPoints(rs),
  }));
}

const CAUSE_SEVERITY: Record<CauseKind, Severity> = {
  noServer: 'critical',
  unreachable: 'critical',
  timeout: 'critical',
  backend5xx: 'critical',
  other5xx: 'warning',
};

export function causesOf(
  fails: Fail[],
  svcs: Svc[],
  /** The same failures over six hours, a point a minute: when each began. */
  past: Fail[] = fails,
): CausesPanel {
  const C = P + '.causes';
  const total = fails.reduce((s, f) => s + f.count, 0);
  const byName = new Map(svcs.map((s) => [s.name, s]));
  const items = [...fails]
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((f) => {
      const s = byName.get(f.service);
      const name = s?.label ?? short(f.service);
      // Traefik's own 503s counted from its entrypoints, with no service down now to give them
      // to (the service came back within the range): said without a name or a link (ADR-318).
      const nobody = f.service === '-' && f.kind === 'noServer';
      const minutes = Math.max(
        1,
        ((f.points.length || 1) * ((f.points[1]?.[0] ?? 60) - (f.points[0]?.[0] ?? 0))) / 60,
      );
      return {
        id: `${f.kind}:${f.service}`,
        share: total > 0 ? f.count / total : 0,
        title: { key: `${C}.${f.kind}.title`, values: { name } },
        text: {
          key: nobody ? `${C}.noServer.textAny` : `${C}.${f.kind}.text`,
          values: {
            name,
            service: short(f.service),
            up: s?.up ?? 0,
            of: s?.servers ?? s?.ready ?? 0,
            n: Math.round(f.count),
          },
        },
        phrase: f.phrase,
        perMinute: Math.round((f.count / minutes) * 10) / 10,
        since: goingSince(
          past.find((x) => x.kind === f.kind && x.service === f.service)?.points ?? [],
          3,
          5,
        ),
        // Critical while the service still fails (down, or 5xx now); a cause earlier in the
        // range that has stopped is a warning, as Nginx's are.
        severity:
          CAUSE_SEVERITY[f.kind] === 'critical' &&
          !(s ? s.down || s.severity === 'critical' : (f.points.at(-1)?.[1] ?? 0) > 0)
            ? 'warning'
            : CAUSE_SEVERITY[f.kind],
        ...(s?.open
          ? { link: s.open }
          : nobody
            ? {}
            : { link: itemLink(TAB.service, f.service, f.service) }),
      };
    });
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

// ---- Cards -------------------------------------------------------------------------------

export interface CardData {
  certDays: number | null;
  certCn: string | null;
  certs: number;
  certsSoon: number;
  limited: number;
  retries: number;
  answered: number;
  memory: number | null;
  cpu: number | null;
  started: number | null;
  restarts: number;
  reloads: number;
  reloadFailed: string | null;
  lastReload: string | null;
  clients: number | null;
  topClient: number | null;
  clientsOff: boolean;
  requests: number;
}

async function cardQueries(ctx: PageContext, src: Src): Promise<CardData> {
  const s = src.s;
  const R = `${ctx.range}s`;
  const none = Promise.resolve([] as QuerySeries[]);
  const now = ctx.now / 1000;
  const [
    certs,
    limited,
    retries,
    answered,
    mem,
    cpu,
    started,
    restarts,
    reloads,
    ok,
    fail,
    clients,
    top,
    total,
  ] = await Promise.all([
    src.metrics ? instant(ctx, `min by (cn) (traefik_tls_certs_not_after{${s}})`) : none,
    src.log
      ? instant(ctx, `sum(increase(watchlog_traefik_answered_total{${src.log},code="429"}[${R}]))`)
      : src.metrics
        ? instant(
            ctx,
            `sum(increase(traefik_entrypoint_requests_total{${s},${EP},code="429"}[${R}]))`,
          )
        : none,
    src.log
      ? instant(ctx, `sum(increase(watchlog_traefik_retry_attempts_total{${src.log}}[${R}]))`)
      : src.metrics
        ? instant(ctx, `sum(increase(traefik_service_retries_total{${s}}[${R}]))`)
        : none,
    src.log
      ? instant(ctx, `sum(increase(watchlog_traefik_answered_total{${src.log}}[${R}]))`)
      : src.metrics
        ? // No access lines (the demo's): its own 503s as the finding counts them, and the
          // limits' 429s, which reach no service either. It said 0 here before 1.22.2.
          instant(
            ctx,
            `(${answeredItselfExpr(s, R)}) + (sum(increase(traefik_entrypoint_requests_total{${s},${EP},code="429"}[${R}])) or vector(0))`,
          )
        : none,
    src.metrics ? instant(ctx, `sum(traefik_process_resident_memory_bytes{${s}})`) : none,
    src.metrics
      ? instant(ctx, `sum(increase(traefik_process_cpu_seconds_total{${s}}[${W}]) / ${WS})`)
      : none,
    src.metrics ? instant(ctx, `max(traefik_process_start_time_seconds{${s}})`) : none,
    src.metrics
      ? instant(ctx, `sum(changes(traefik_process_start_time_seconds{${s}}[${R}]))`)
      : none,
    src.metrics ? instant(ctx, `sum(increase(traefik_config_reloads_total{${s}}[${R}]))`) : none,
    src.metrics ? instant(ctx, `max(traefik_config_last_reload_success{${s}})`) : none,
    src.metrics ? instant(ctx, `max(traefik_config_last_reload_failure{${s}})`) : none,
    src.log
      ? instant(
          ctx,
          `sum(max by (site) (last_over_time(watchlog_traefik_clients_seen{${src.log}}[1h])))`,
        )
      : none,
    src.log
      ? instant(
          ctx,
          `max(sum by (client) (last_over_time(watchlog_traefik_client_requests_total{${src.log}}[1h])))`,
        )
      : none,
    src.log
      ? instant(ctx, `sum(last_over_time(watchlog_traefik_client_requests_total{${src.log}}[1h]))`)
      : none,
  ]);
  const soonest = [...certs].sort((a, b) => (v([a]) ?? 0) - (v([b]) ?? 0))[0];
  const okAt = v(ok);
  const failAt = v(fail);
  const tot = v(total);
  return {
    certDays: soonest ? Math.max(0, Math.floor(((v([soonest]) ?? 0) - now) / DAY)) : null,
    certCn: soonest?.labels.cn ?? null,
    certs: certs.length,
    certsSoon: certs.filter((c) => (v([c]) ?? 0) - now < 14 * DAY).length,
    limited: Math.round(v(limited) ?? 0),
    retries: Math.round(v(retries) ?? 0),
    answered: Math.max(0, Math.round(v(answered) ?? 0)),
    memory: v(mem),
    cpu: v(cpu),
    started: v(started),
    restarts: Math.round(v(restarts) ?? 0),
    reloads: Math.round(v(reloads) ?? 0),
    reloadFailed: failAt !== null && okAt !== null && failAt > okAt ? ago(failAt, ctx.now) : null,
    lastReload: okAt !== null ? ago(okAt, ctx.now) : null,
    clients: v(clients),
    topClient: tot && tot > 0 ? (v(top) ?? 0) / tot : null,
    clientsOff: !src.log,
    requests: tot ?? 0,
  };
}

export function summariesOf(c: CardData, src: Src): SummariesPanel {
  const K = P + '.cards';
  const certSev: Severity | undefined =
    c.certDays === null
      ? undefined
      : c.certDays < 3
        ? 'critical'
        : c.certDays < 14
          ? 'warning'
          : undefined;
  return {
    id: 'cards',
    title: `${K}.title`,
    kind: 'summaries',
    span: 2,
    state: 'ok',
    cards: [
      {
        id: 'certificates',
        titleKey: `${K}.certificates`,
        value: c.certDays,
        unit: 'count',
        words: c.certDays === null ? { key: `${K}.certNone` } : { key: `${K}.certWords` },
        text:
          c.certDays === null
            ? { key: src.metrics ? `${K}.certNoneText` : `${K}.needsMetrics` }
            : { key: `${K}.certText`, values: { cn: c.certCn ?? '', n: c.certs } },
        bar: c.certs
          ? [
              { share: (c.certs - c.certsSoon) / c.certs, tone: 'green' },
              { share: c.certsSoon / c.certs, tone: certSev === 'critical' ? 'red' : 'amber' },
            ]
          : [{ share: 1, tone: 'empty' }],
        legend: c.certs
          ? [
              {
                text: { key: `${K}.certFine`, values: { n: c.certs - c.certsSoon } },
                tone: 'green',
              },
              { text: { key: `${K}.certSoon`, values: { n: c.certsSoon } }, tone: 'amber' },
            ]
          : [],
        ...(certSev ? { severity: certSev } : {}),
        open: 'entrypoints',
      },
      {
        id: 'middlewares',
        titleKey: `${K}.middlewares`,
        value: c.limited,
        unit: 'count',
        words: { key: `${K}.limitedWords` },
        text: { key: `${K}.middlewaresText`, values: { retries: c.retries, answered: c.answered } },
        bar:
          c.limited + c.retries > 0
            ? [
                { share: c.limited / (c.limited + c.retries), tone: 'amber' },
                { share: c.retries / (c.limited + c.retries), tone: 'blue' },
              ]
            : [{ share: 1, tone: 'empty' }],
        legend: [
          { text: { key: `${K}.limited`, values: { n: c.limited } }, tone: 'amber' },
          { text: { key: `${K}.retries`, values: { n: c.retries } }, tone: 'blue' },
        ],
        open: 'middlewares',
      },
      {
        id: 'traefik',
        titleKey: `${K}.itself`,
        value: c.memory,
        unit: 'bytes',
        words: c.memory === null ? { key: `${K}.noProcess` } : { key: `${K}.memoryWords` },
        text:
          c.memory === null
            ? { key: `${K}.needsMetrics` }
            : {
                key: c.reloadFailed ? `${K}.itselfReloadFailed` : `${K}.itselfText`,
                values: {
                  cpu: c.cpu === null ? '—' : `${Math.round(c.cpu * 1000) / 10}%`,
                  reloads: c.reloads,
                  last: c.reloadFailed ?? c.lastReload ?? '—',
                  restarts: c.restarts,
                },
              },
        // Amber like the number: a failed reload or a restart in the range.
        bar: [
          {
            share: 1,
            tone:
              c.reloadFailed || c.restarts > 0 ? 'amber' : c.memory === null ? 'empty' : 'green',
          },
        ],
        legend: [],
        ...(c.reloadFailed || c.restarts > 0 ? { severity: 'warning' as Severity } : {}),
        open: 'entrypoints',
      },
      {
        id: 'clients',
        titleKey: `${K}.clients`,
        value: c.clients === null ? null : Math.round(c.clients),
        unit: 'count',
        words: {
          key: c.clientsOff ? `${K}.noLog` : c.clients === null ? NOT_KNOWN : `${K}.clientsWords`,
        },
        text: c.clientsOff
          ? { key: `${K}.needsLog` }
          : c.topClient === null
            ? { key: `${K}.clientsNone` }
            : { key: `${K}.clientsText`, values: { pct: pct(c.topClient) ?? 0 } },
        bar:
          c.topClient !== null
            ? [
                { share: c.topClient, tone: c.topClient >= 0.5 ? 'amber' : 'blue' },
                { share: 1 - c.topClient, tone: 'grey' },
              ]
            : [{ share: 1, tone: 'empty' }],
        legend:
          c.topClient !== null
            ? [
                { text: { key: `${K}.topClient` }, tone: c.topClient >= 0.5 ? 'amber' : 'blue' },
                { text: { key: `${K}.otherClients` }, tone: 'grey' },
              ]
            : [],
        ...(c.topClient !== null && c.topClient >= 0.5 ? { severity: 'warning' as Severity } : {}),
        open: 'clients',
      },
    ],
  };
}

export { q, traefikExtra };
