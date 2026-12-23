// SPDX-License-Identifier: AGPL-3.0-only
// Nginx from its logs (1.5, ADR-251): the agents read the access and error logs on the
// machine and send counters, histograms and bounded top lists (sites, URL patterns,
// upstream servers, client addresses). This file holds what the tabs share and the
// Overview, Sites, URLs and Upstreams tabs; nginx-logs-tabs.ts the others and
// nginx-items.ts the item pages and the findings. Every number shown twice on a page comes
// from one query here.
import { escapeLabelValue } from '../../query/catalog.js';
import { nginxSource, sourceMatchers } from '../../query/nginx.js';
import { lastBefore } from './changes.js';
import { ago } from './owners.js';
import { instant, peaks, peakStack, pointsOf, range, valueOf } from './query.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  ChecksPanel,
  FlowPanel,
  Link,
  PageContext,
  Panel,
  Point,
  Severity,
  StatPanel,
  TabFilter,
  TablePanel,
} from './types.js';

export const P = 'integrations.nginx.logs';
export const RATE = '2m';
const DAY = 86_400;

/** The owner matchers of a service's log series and the chosen site, if any. */
export interface LogSel {
  /** The owner's matchers ("namespace=…,workload_kind=…,workload=…"). */
  owner: string;
  /** owner plus the site filter. */
  L: string;
  site: string | null;
}

export function logSel(ctx: PageContext): LogSel | null {
  const owner = sourceMatchers(ctx.row.target as Parameters<typeof sourceMatchers>[0]);
  if (!owner) return null;
  const site = ctx.params?.site ?? null;
  return { owner, site, L: site ? `${owner},site="${escapeLabelValue(site)}"` : owner };
}

/** A selector with extra matchers. */
export const S = (L: string, ...extra: string[]) => `{${[L, ...extra].filter(Boolean).join(',')}}`;
export const q = (v: string) => `"${escapeLabelValue(v)}"`;

/** Whether the agents send this Nginx's log series (the last hour). */
export async function hasLogs(ctx: PageContext): Promise<boolean> {
  const sel = logSel(ctx);
  if (!sel) return false;
  const r = await instant(ctx, `count(last_over_time(watchlog_nginx_log_info{${sel.owner}}[1h]))`);
  return (valueOf(r) ?? 0) > 0;
}

/** Whether the access log is read and parsed (requests seen in the last hour). */
export async function hasRequests(ctx: PageContext, sel: LogSel): Promise<boolean> {
  const r = await instant(ctx, `sum(increase(watchlog_nginx_requests_total{${sel.owner}}[1h]))`);
  return (valueOf(r) ?? 0) > 0;
}

export const v = (rows: QuerySeries[]) => rows[0]?.points[0]?.[1] ?? null;
export const byLabel = (rows: QuerySeries[], label: string) => {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.labels[label] ?? '', r.points[0]?.[1] ?? 0);
  return m;
};
const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
export const pct = (x: number | null) => (x === null ? null : round(x * 100, x < 0.1 ? 1 : 0));

export const itemLink = (tab: string, id: string, name = id): Link => ({
  kind: 'item',
  tab,
  id,
  name,
});

export const severityOf5xx = (r: number | null): Severity | undefined =>
  r === null ? undefined : r >= 0.05 ? 'critical' : r >= 0.01 ? 'warning' : undefined;

/** The site filter's chips (every tab): the sites of the last range, busiest first. */
export async function siteFilter(ctx: PageContext): Promise<TabFilter | null> {
  const sel = logSel(ctx);
  if (!sel) return null;
  const rows = await instant(
    ctx,
    `sort_desc(sum by (site) (increase(watchlog_nginx_requests_total{${sel.owner}}[${ctx.range}s])) > 0)`,
  );
  const r5 = byLabel(
    await instant(
      ctx,
      `sum by (site) (increase(watchlog_nginx_requests_total{${sel.owner},code=~"5.."}[15m])) / (sum by (site) (increase(watchlog_nginx_requests_total{${sel.owner}}[15m])) > 0)`,
    ),
    'site',
  );
  const sites = rows.map((r) => r.labels.site ?? '').filter((s) => s && s !== '-');
  if (sites.length < 2 && !sel.site) return null;
  return {
    param: 'site',
    allKey: `${P}.allSites`,
    value: sel.site,
    options: sites.slice(0, 20).map((s) => ({
      value: s,
      label: s === 'default' ? 'default' : s,
      ...(severityOf5xx(r5.get(s) ?? null) ? { severity: severityOf5xx(r5.get(s) ?? null)! } : {}),
    })),
  };
}

/** The series of requests by status class (2xx … 5xx, 499 apart). */
export const classExpr = (L: string, w = RATE) =>
  `sum by (class) (label_replace(label_replace(rate(watchlog_nginx_requests_total{${L}}[${w}]), "class", "\${1}xx", "code", "([1-5]).."), "class", "499", "code", "499"))`;

export function classSeries(rows: QuerySeries[]) {
  const order = ['2xx', '3xx', '4xx', '499', '5xx', '1xx'];
  const sev: Record<string, Severity | undefined> = {
    '5xx': 'critical',
    '4xx': 'warning',
    '499': 'warning',
  };
  return [...rows]
    .sort((a, b) => order.indexOf(a.labels.class ?? '') - order.indexOf(b.labels.class ?? ''))
    .map((r) => ({
      name: r.labels.class ?? '',
      points: r.points,
      ...(sev[r.labels.class ?? ''] ? { severity: sev[r.labels.class ?? '']! } : {}),
    }));
}

export const quantileExpr = (qn: number, bucket: string, by = '', w = RATE) =>
  `histogram_quantile(${qn}, sum by (${by ? `${by}, ` : ''}le) (rate(${bucket}[${w}])))`;

/** One upstream's row (Overview, Upstreams tab). */
export interface UpRow {
  name: string;
  rps: number;
  r5: number | null;
  p95: number | null;
  servers: number;
  answering: number;
  /** The workloads behind its servers ("checkout-api"), from the agents' address map. */
  backends: { kind: string; namespace: string; name: string; dstKind: string }[];
  retried: number | null;
  lastRollout: number | null;
  /** Every rollout of the last 30 days, unix seconds: which one came before a failure. */
  rollouts?: number[];
  severity?: Severity;
}

/** The upstreams of the range with their numbers, busiest first. */
export async function upstreamRows(ctx: PageContext, sel: LogSel): Promise<UpRow[]> {
  const L = sel.owner;
  const w = '15m';
  const [rps, r5, p95, tries, ok, retries, info] = await Promise.all([
    instant(ctx, `sum by (upstream) (rate(watchlog_nginx_upstream_requests_total{${L}}[${w}]))`),
    instant(
      ctx,
      `sum by (upstream) (rate(watchlog_nginx_upstream_requests_total{${L},class="5xx"}[${w}])) / (sum by (upstream) (rate(watchlog_nginx_upstream_requests_total{${L}}[${w}])) > 0)`,
    ),
    // p95 over 5 minutes, as every p95 of the page (1.6.1).
    instant(
      ctx,
      quantileExpr(0.95, `watchlog_nginx_upstream_seconds_bucket{${L}}`, 'upstream', '5m'),
    ),
    instant(
      ctx,
      `sum by (upstream, server) (increase(watchlog_nginx_upstream_server_tries_total{${L}}[${ctx.range}s])) > 0`,
    ),
    instant(
      ctx,
      `sum by (upstream, server) (increase(watchlog_nginx_upstream_server_tries_total{${L},outcome=~"ok|5xx"}[5m]))`,
    ),
    instant(
      ctx,
      `sum by (upstream) (rate(watchlog_nginx_upstream_retries_total{${L}}[${w}])) / (sum by (upstream) (rate(watchlog_nginx_upstream_requests_total{${L}}[${w}])) > 0)`,
    ),
    instant(
      ctx,
      `max by (upstream, server, dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst) (last_over_time(watchlog_nginx_upstream_server_info{${L}}[1h]))`,
    ),
  ]);
  const names = new Set<string>();
  for (const r of [...rps, ...tries]) if (r.labels.upstream) names.add(r.labels.upstream);
  const rpsM = byLabel(rps, 'upstream');
  const r5M = byLabel(r5, 'upstream');
  const p95M = byLabel(p95, 'upstream');
  const retM = byLabel(retries, 'upstream');
  const out: UpRow[] = [];
  for (const n of names) {
    if (n === 'other') continue;
    const srv = tries.filter((t) => t.labels.upstream === n && t.labels.server);
    const answering = srv.filter((t) =>
      ok.some(
        (o) =>
          o.labels.upstream === n &&
          o.labels.server === t.labels.server &&
          (o.points[0]?.[1] ?? 0) > 0,
      ),
    ).length;
    const backends = new Map<string, UpRow['backends'][number]>();
    for (const i of info.filter((x) => x.labels.upstream === n)) {
      const l = i.labels;
      // A workload or container names the backend; an outside network (an address the
      // agent couldn't map yet) doesn't.
      const name = l.dst_workload ?? (l.dst_kind === 'external' ? '' : (l.dst ?? ''));
      if (name)
        backends.set(name, {
          kind: l.dst_workload_kind ?? '',
          namespace: l.dst_namespace ?? '',
          name,
          dstKind: l.dst_kind ?? '',
        });
    }
    const r5v = r5M.has(n) ? r5M.get(n)! : rpsM.has(n) ? 0 : null;
    const row: UpRow = {
      name: n,
      rps: rpsM.get(n) ?? 0,
      r5: r5v,
      p95: p95M.get(n) ?? null,
      servers: srv.length,
      answering,
      backends: [...backends.values()],
      retried: retM.get(n) ?? null,
      lastRollout: null,
    };
    row.severity =
      srv.length > 0 && answering === 0
        ? 'critical'
        : answering < srv.length || (r5v ?? 0) >= 0.05
          ? (r5v ?? 0) >= 0.05
            ? 'critical'
            : 'warning'
          : undefined;
    out.push(row);
  }
  // The last rollout of each upstream's Kubernetes workload (change markers).
  const targets = new Map<string, string>();
  for (const u of out)
    for (const b of u.backends)
      if (b.namespace && b.kind) targets.set(`${b.kind}/${b.namespace}/${b.name}`, u.name);
  if (targets.size) {
    const rows = await ctx.db
      .selectFrom('change_markers')
      .select(['target', 'ts'])
      .where('cluster_id', '=', ctx.row.cluster_id)
      .where('kind', 'in', ['rollout', 'image'])
      .where('target', 'in', [...targets.keys()])
      .where('ts', '>', new Date(ctx.now - 30 * DAY * 1000))
      .execute();
    for (const r of rows) {
      const u = out.find((x) => x.name === targets.get(r.target));
      const t = new Date(r.ts).getTime() / 1000;
      if (!u) continue;
      if (u.lastRollout === null || t > u.lastRollout) u.lastRollout = t;
      (u.rollouts ??= []).push(t);
    }
  }
  return out.sort((a, b) => b.rps - a.rps);
}

/** The upstream's last rollout in the 30 minutes before its failure began, unix seconds. */
export const rolloutBefore = (u: UpRow | undefined, since: number | null | undefined) =>
  lastBefore(
    (u?.rollouts ?? []).map((at) => ({ at })),
    since,
    1800,
  )?.at ?? null;

export const backendText = (u: UpRow): string =>
  u.backends.length
    ? u.backends
        .slice(0, 2)
        .map((b) => (b.namespace ? `${b.namespace}/${b.name}` : b.name))
        .join(', ') + (u.backends.length > 2 ? ` +${u.backends.length - 2}` : '')
    : '—';

export function upstreamTable(id: string, rows: UpRow[], now: number, full: boolean): TablePanel {
  const shown = full ? rows : rows.slice(0, 8);
  return {
    id,
    title: `${P}.panels.upstreams`,
    kind: 'table',
    span: full ? 2 : 1,
    ...(full ? {} : { layout: 'main' as const }),
    state: rows.length ? 'ok' : 'empty',
    ...(!full && rows.length > 8 ? { more: { key: `${P}.allUpstreams`, tab: 'upstreams' } } : {}),
    columns: [
      `${P}.col.upstream`,
      `${P}.col.backend`,
      `${P}.col.rps`,
      `${P}.col.r5`,
      `${P}.col.p95`,
      `${P}.col.serversUp`,
      `${P}.col.retried`,
      `${P}.col.lastRollout`,
    ],
    rows: shown.map((u) => ({
      cells: [
        u.name,
        backendText(u),
        round(u.rps, u.rps < 10 ? 1 : 0),
        u.r5 === null ? null : `${pct(u.r5)}%`,
        u.p95 === null ? null : ms(u.p95),
        u.servers ? `${u.answering} / ${u.servers}` : '—',
        u.retried === null ? null : `${pct(u.retried)}%`,
        u.lastRollout ? ago(u.lastRollout, now) : '—',
      ],
      ...(u.severity ? { severity: u.severity } : {}),
      link: itemLink('upstream', u.name),
    })),
  };
}

export const ms = (s: number) =>
  s >= 1 ? `${round(s, s >= 10 ? 0 : 1)} s` : `${Math.round(s * 1000)} ms`;

/** The numbers of the Overview's flow, tiles and checks: each from one query. */
export interface Head {
  rps: number | null;
  peak: number | null;
  usual: number | null;
  https: number | null;
  out: number | null;
  r5: number | null;
  r5Before: number | null;
  r4: number | null;
  r2: number | null;
  p50: number | null;
  p95: number | null;
  p95Usual: number | null;
  answeredHere: number | null;
  upRate: number | null;
  active: number | null;
  waiting: number | null;
  dropped: number | null;
  wc: number | null;
  workers: number | null;
  certDays: number | null;
  certSite: string | null;
  instances: number;
  configs: number;
  stub: boolean;
  hasTimes: boolean;
}

export async function head(ctx: PageContext, sel: LogSel): Promise<Head> {
  const L = sel.L;
  const O = sel.owner;
  const s = `service="${escapeLabelValue(ctx.row.id)}"`;
  const req = `watchlog_nginx_requests_total{${L}}`;
  const [
    rps,
    peak,
    usual,
    https,
    out,
    r5,
    r5b,
    r4,
    r2,
    p50,
    p95,
    p95u,
    up,
    conns,
    acc,
    drops,
    wc,
    wp,
    certs,
    inst,
    cfg,
    stub,
    times,
  ] = await Promise.all([
    instant(ctx, `sum(rate(${req}[${RATE}]))`),
    instant(ctx, `max_over_time(sum(rate(${req}[${RATE}]))[1d:5m])`),
    instant(ctx, `sum(rate(${req}[1h] offset 1d))`),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_requests_by_total{${O},by="scheme",value="https"}[15m])) / (sum(rate(watchlog_nginx_requests_by_total{${O},by="scheme"}[15m])) > 0)`,
    ),
    instant(ctx, `sum(rate(watchlog_nginx_bytes_total{${L},dir="out"}[${RATE}]))`),
    instant(
      ctx,
      `(sum(increase(watchlog_nginx_requests_total{${L},code=~"5.."}[15m])) or vector(0)) / (sum(increase(${req}[15m])) > 0)`,
    ),
    instant(
      ctx,
      `(sum(increase(watchlog_nginx_requests_total{${L},code=~"5.."}[1h] offset 1h)) or vector(0)) / (sum(increase(${req}[1h] offset 1h)) > 0)`,
    ),
    instant(
      ctx,
      `(sum(increase(watchlog_nginx_requests_total{${L},code=~"4.."}[15m])) or vector(0)) / (sum(increase(${req}[15m])) > 0)`,
    ),
    instant(
      ctx,
      `(sum(increase(watchlog_nginx_requests_total{${L},code=~"[23].."}[15m])) or vector(0)) / (sum(increase(${req}[15m])) > 0)`,
    ),
    instant(ctx, quantileExpr(0.5, `watchlog_nginx_request_seconds_bucket{${L}}`, '', '5m')),
    instant(ctx, quantileExpr(0.95, `watchlog_nginx_request_seconds_bucket{${L}}`, '', '5m')),
    instant(
      ctx,
      `quantile_over_time(0.5, ${quantileExpr(0.95, `watchlog_nginx_request_seconds_bucket{${L}}`, '', '5m')}[1d:15m] offset 15m)`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_pattern_requests_total{${L}}[${RATE}])) - sum(rate(watchlog_nginx_upstream_requests_total{${O}}[${RATE}]))`,
    ),
    // stub_status: what the integrations collector reads (labelled with the service id).
    instant(
      ctx,
      `sum by (state) (label_replace(watchlog_nginx_connections_active{${s}}, "state", "active", "", "") or watchlog_nginx_connections{${s}})`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_connections_accepted_total{${s}}[5m])) - sum(rate(watchlog_nginx_connections_handled_total{${s}}[5m]))`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_errors_total{${O},cause=~"worker_connections|too_many_open_files"}[5m])) * 60`,
    ),
    instant(ctx, `max(last_over_time(watchlog_nginx_worker_connections{${O}}[1h]))`),
    instant(ctx, `max(last_over_time(watchlog_nginx_worker_processes{${O}}[1h]))`),
    instant(
      ctx,
      `bottomk(1, min by (site) (last_over_time(watchlog_nginx_certificate_expiry_seconds{${O}}[1h])) - time())`,
    ),
    instant(ctx, `count(last_over_time(watchlog_nginx_workers{${O},state="running"}[10m]))`),
    instant(ctx, `count(count by (hash) (last_over_time(watchlog_nginx_config_info{${O}}[10m])))`),
    instant(ctx, `count(last_over_time(watchlog_nginx_connections_active{${s}}[10m]))`),
    instant(ctx, `max(last_over_time(watchlog_nginx_format_has{${O},var="request_time"}[1h]))`),
  ]);
  const st = byLabel(conns, 'state');
  const acceptedMinusHandled = v(acc);
  const fromErrors = v(drops);
  const c0 = certs[0];
  return {
    rps: v(rps),
    peak: v(peak),
    usual: v(usual),
    https: v(https),
    out: v(out),
    r5: v(r5),
    r5Before: v(r5b),
    r4: v(r4),
    r2: v(r2),
    p50: v(p50),
    p95: v(p95),
    p95Usual: v(p95u),
    answeredHere: v(up),
    upRate: null,
    active: st.get('active') ?? null,
    waiting: st.get('waiting') ?? null,
    dropped:
      acceptedMinusHandled !== null || fromErrors !== null
        ? Math.max((acceptedMinusHandled ?? 0) * 60, fromErrors ?? 0)
        : null,
    wc: v(wc) !== null && v(wp) !== null ? (v(wc) ?? 0) * (v(wp) ?? 0) : null,
    workers: v(wp),
    certDays: c0 ? Math.floor((c0.points[0]?.[1] ?? 0) / DAY) : null,
    certSite: c0?.labels.site ?? null,
    instances: v(inst) ?? 0,
    configs: v(cfg) ?? 0,
    stub: (v(stub) ?? 0) > 0,
    hasTimes: (v(times) ?? 0) > 0,
  };
}

/** The Overview from the logs (the design AppNginx). */
export async function logOverview(ctx: PageContext, sel: LogSel): Promise<Panel[]> {
  const L = sel.L;
  const [h, ups, classes, p50s, p95s, p99s] = await Promise.all([
    head(ctx, sel),
    upstreamRows(ctx, sel),
    peakStack(ctx, classExpr(L), (at) => at({ class: '5xx' })),
    peaks(ctx, quantileExpr(0.5, `watchlog_nginx_request_seconds_bucket{${L}}`)),
    peaks(ctx, quantileExpr(0.95, `watchlog_nginx_request_seconds_bucket{${L}}`)),
    peaks(ctx, quantileExpr(0.99, `watchlog_nginx_request_seconds_bucket{${L}}`)),
  ]);
  const upAll = ups.length;
  const healthy = ups.filter((u) => !u.severity).length;
  const worst = [...ups]
    .sort((a, b) => (b.r5 ?? 0) - (a.r5 ?? 0))
    .filter((u) => (u.r5 ?? 0) > 0 || u.severity);
  const markers = ups
    .filter((u) => u.lastRollout && u.lastRollout * 1000 > ctx.now - ctx.range * 1000)
    .slice(0, 3)
    .map((u) => ({
      at: u.lastRollout!,
      text: { key: `${P}.marker.rollout`, values: { upstream: u.name } },
      // Calm: this tab doesn't know whether the errors began after it (the page does).
      severity: 'info' as Severity,
    }));
  const r5sev = severityOf5xx(h.r5);
  const flow: FlowPanel = {
    id: 'flow',
    title: `${P}.flow.title`,
    kind: 'flow',
    span: 2,
    state: h.rps === null ? 'empty' : 'ok',
    note: { key: `${P}.flow.note` },
    columns: [
      {
        id: 'in',
        title: { key: `${P}.flow.in` },
        value: h.rps,
        unit: 'per_second',
        valueKey: `${P}.flow.reqps`,
        rows: [
          { name: '', nameKey: `${P}.flow.peakToday`, value: h.peak, unit: 'per_second' },
          ...(h.https !== null ? [{ name: 'HTTPS', value: h.https, unit: 'ratio' as const }] : []),
          { name: '', nameKey: `${P}.flow.bandwidthOut`, value: h.out, unit: 'bytes_per_second' },
        ],
        next: h.rps,
      },
      {
        id: 'nginx',
        title: { key: `${P}.flow.nginx`, values: { n: h.instances } },
        value: h.active,
        unit: 'count',
        valueKey: `${P}.flow.connections`,
        rows: [
          {
            name: '',
            nameKey: `${P}.flow.activeWaiting`,
            value: null,
            unit: 'count',
            text: h.stub
              ? { key: `${P}.flow.pair`, values: { a: h.active, b: h.waiting } }
              : { key: `${P}.flow.noStub` },
          },
          {
            name: '',
            nameKey: `${P}.flow.dropped`,
            value: h.dropped,
            unit: 'count',
            ...((h.dropped ?? 0) > 0 ? { severity: 'warning' as Severity } : {}),
          },
          {
            name: '',
            nameKey: `${P}.flow.answeredHere`,
            value: h.answeredHere,
            unit: 'per_second',
          },
        ],
        next:
          h.rps !== null && h.answeredHere !== null ? Math.max(0, h.rps - h.answeredHere) : null,
      },
      {
        id: 'upstreams',
        title: { key: `${P}.flow.upstreams`, values: { n: upAll } },
        value: upAll ? healthy : null,
        unit: 'count',
        valueKey: `${P}.flow.healthy`,
        ...(ups.some((u) => u.severity === 'critical')
          ? { severity: 'critical' as Severity }
          : ups.some((u) => u.severity)
            ? { severity: 'warning' as Severity }
            : {}),
        rows: [
          ...worst.slice(0, 2).map((u) => ({
            name: u.name,
            value: null,
            unit: 'count' as const,
            text: {
              key: `${P}.flow.upstreamRow`,
              values: { pct: pct(u.r5 ?? 0), up: u.answering, of: u.servers },
            },
            ...(u.severity ? { severity: u.severity } : {}),
            link: itemLink('upstream', u.name),
          })),
          ...(upAll > worst.slice(0, 2).length
            ? [
                {
                  name: '',
                  nameKey: `${P}.flow.more`,
                  value: upAll - worst.slice(0, 2).length,
                  unit: 'count' as const,
                },
              ]
            : []),
        ],
        nextText: { key: `${P}.flow.toResponses` },
      },
      {
        id: 'responses',
        title: { key: `${P}.flow.responses` },
        value: h.r5,
        unit: 'ratio',
        valueKey: `${P}.flow.share5xx`,
        ...(r5sev ? { severity: r5sev } : {}),
        rows: [
          { name: '2xx / 3xx', value: h.r2, unit: 'ratio' },
          { name: '4xx', value: h.r4, unit: 'ratio' },
          {
            name: 'p95',
            value: h.p95,
            unit: 'seconds',
            ...(h.p95 !== null && h.p95Usual && h.p95 > 2 * h.p95Usual
              ? { severity: 'warning' as Severity }
              : {}),
          },
        ],
      },
    ],
  };
  const tiles: StatPanel = {
    id: 'summary',
    title: `${P}.panels.summary`,
    kind: 'stat',
    span: 2,
    state: h.rps === null ? 'empty' : 'ok',
    tiles: [
      {
        id: 'rps',
        labelKey: `${P}.tile.requests`,
        value: h.rps,
        unit: 'per_second',
        sub:
          h.usual !== null
            ? { key: `${P}.tile.usualYesterday`, values: { n: round(h.usual, 0) } }
            : { key: `${P}.tile.peakToday`, values: { n: round(h.peak ?? 0, 0) } },
      },
      {
        id: '5xx',
        labelKey: `${P}.tile.r5`,
        value: h.r5,
        unit: 'ratio',
        ...(r5sev ? { severity: r5sev } : {}),
        ...(h.r5Before !== null
          ? { sub: { key: `${P}.tile.anHourBefore`, values: { pct: pct(h.r5Before) } } }
          : {}),
      },
      {
        id: 'p95',
        labelKey: `${P}.tile.p95`,
        value: h.hasTimes ? h.p95 : null,
        unit: 'seconds',
        sub: h.hasTimes
          ? h.p95Usual !== null
            ? {
                key: `${P}.tile.p95Usual`,
                values: { usual: ms(h.p95Usual), p50: h.p50 === null ? '—' : ms(h.p50) },
              }
            : { key: `${P}.tile.p50`, values: { p50: h.p50 === null ? '—' : ms(h.p50) } }
          : { key: `${P}.tile.noTimes` },
        ...(h.p95 !== null && h.p95Usual && h.p95 > 2 * h.p95Usual
          ? { severity: 'warning' as Severity }
          : {}),
      },
      {
        id: 'connections',
        labelKey: `${P}.tile.connections`,
        value: h.active,
        unit: 'count',
        sub: h.stub
          ? { key: `${P}.tile.dropped`, values: { n: round(h.dropped ?? 0, 0) } }
          : { key: `${P}.tile.noStub` },
        ...((h.dropped ?? 0) > 0 ? { severity: 'warning' as Severity } : {}),
      },
      {
        id: 'upstreams',
        labelKey: `${P}.tile.upstreams`,
        value: upAll ? `${healthy} / ${upAll}` : null,
        ...(ups.find((u) => u.severity)
          ? {
              sub: {
                key: `${P}.tile.degraded`,
                values: { name: ups.find((u) => u.severity)!.name },
              },
              severity: ups.some((u) => u.severity === 'critical') ? 'critical' : 'warning',
            }
          : upAll
            ? { sub: { key: `${P}.tile.allHealthy` } }
            : {}),
      },
      {
        id: 'certificates',
        labelKey: `${P}.tile.certificates`,
        value: h.certDays === null ? null : `${h.certDays} d`,
        ...(h.certDays !== null
          ? {
              sub: { key: `${P}.tile.soonest`, values: { site: h.certSite } },
              ...(h.certDays < 14
                ? { severity: (h.certDays < 3 ? 'critical' : 'warning') as Severity }
                : {}),
            }
          : { sub: { key: `${P}.tile.noCerts` } }),
      },
    ],
  };
  const checks = healthChecks(h, ups);
  return [
    flow,
    tiles,
    {
      id: 'classes',
      title: `${P}.panels.byClass`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      note: { key: `${P}.note.fromLog` },
      markers,
      series: classSeries(classes),
    },
    {
      id: 'latency',
      title: `${P}.panels.latency`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95s.length ? 'ok' : h.hasTimes ? 'empty' : 'needs_permission',
      ...(h.hasTimes ? {} : { missing: { key: `${P}.missing.requestTime` } }),
      series: [
        { nameKey: `${P}.series.p50`, points: pointsOf(p50s[0]) },
        { nameKey: `${P}.series.p95`, points: pointsOf(p95s[0]), severity: 'warning' },
        { nameKey: `${P}.series.p99`, points: pointsOf(p99s[0]), severity: 'critical' },
      ],
    },
    checks,
    upstreamTable('upstreams', ups, ctx.now, false),
  ];
}

function healthChecks(h: Head, ups: UpRow[]): ChecksPanel {
  const items: ChecksPanel['items'] = [];
  const st = (fail: boolean, warn = false) =>
    (fail ? 'fail' : warn ? 'warn' : 'pass') as 'pass' | 'warn' | 'fail';
  items.push({
    id: 'r5',
    labelKey: `${P}.check.r5`,
    state: st((h.r5 ?? 0) >= 0.05, (h.r5 ?? 0) >= 0.01),
    value: { key: `${P}.check.pct`, values: { pct: pct(h.r5 ?? 0) } },
  });
  const down = ups.filter((u) => u.servers > 0 && u.answering < u.servers);
  items.push({
    id: 'upstreams',
    labelKey: `${P}.check.upstreams`,
    state: st(
      down.some((u) => u.answering === 0),
      down.length > 0,
    ),
    value: down[0]
      ? {
          key: `${P}.check.upstreamDown`,
          values: { name: down[0].name, up: down[0].answering, of: down[0].servers },
        }
      : { key: `${P}.check.upstreamsAll`, values: { n: ups.length } },
    ...(down[0] ? { link: itemLink('upstream', down[0].name) } : {}),
  });
  if (h.hasTimes)
    items.push({
      id: 'p95',
      labelKey: `${P}.check.p95`,
      state: st(false, h.p95 !== null && h.p95Usual !== null && h.p95 > 2 * h.p95Usual),
      value: { key: `${P}.check.text`, values: { text: h.p95 === null ? '—' : ms(h.p95) } },
    });
  if (h.dropped !== null)
    items.push({
      id: 'dropped',
      labelKey: `${P}.check.dropped`,
      state: st(false, (h.dropped ?? 0) > 0),
      value: { key: `${P}.check.text`, values: { text: String(round(h.dropped, 0)) } },
    });
  if (h.wc !== null && h.active !== null)
    items.push({
      id: 'wc',
      labelKey: `${P}.check.workerConnections`,
      state: st(h.active / h.wc >= 0.95, h.active / h.wc >= 0.8),
      value: { key: `${P}.check.pct`, values: { pct: pct(h.active / h.wc) } },
      link: { kind: 'tab', tab: 'connections', name: 'connections' },
    });
  if (h.certDays !== null)
    items.push({
      id: 'certs',
      labelKey: `${P}.check.certs`,
      state: st(h.certDays < 3, h.certDays < 14),
      value: { key: `${P}.check.soonestDays`, values: { n: h.certDays } },
      link: { kind: 'tab', tab: 'tls', name: 'tls' },
    });
  if (h.instances > 1)
    items.push({
      id: 'config',
      labelKey: `${P}.check.sameConfig`,
      state: st(false, h.configs > 1),
      value: { key: `${P}.check.configs`, values: { n: h.configs } },
    });
  items.push({
    id: 'stub',
    labelKey: `${P}.check.stub`,
    state: st(false, !h.stub),
    value: h.stub ? { key: `${P}.check.found` } : { key: `${P}.check.missing` },
    link: { kind: 'tab', tab: 'connection', name: 'connection' },
  });
  return {
    id: 'checks',
    title: `${P}.panels.checks`,
    kind: 'checks',
    span: 1,
    layout: 'side',
    state: 'ok',
    note: {
      key: `${P}.check.passing`,
      values: { n: items.filter((i) => i.state === 'pass').length, of: items.length },
    },
    items,
  };
}

/** One site's row. */
export interface SiteRow {
  site: string;
  rps: number;
  r5: number | null;
  r4: number | null;
  r499: number | null;
  p95: number | null;
  out: number | null;
  hit: number | null;
  certDays: number | null;
}

export async function siteRows(ctx: PageContext, owner: string): Promise<SiteRow[]> {
  const w = '15m';
  const req = `watchlog_nginx_requests_total{${owner}}`;
  const share = (m: string) =>
    `sum by (site) (rate(watchlog_nginx_requests_total{${owner},${m}}[${w}])) / (sum by (site) (rate(${req}[${w}])) > 0)`;
  const [rps, r5, r4, r499, p95, out, hit, certs] = await Promise.all([
    instant(ctx, `sum by (site) (rate(${req}[${w}]))`),
    instant(ctx, share('code=~"5.."')),
    instant(ctx, share('code=~"4..",code!="499"')),
    instant(ctx, share('code="499"')),
    instant(ctx, quantileExpr(0.95, `watchlog_nginx_request_seconds_bucket{${owner}}`, 'site', w)),
    instant(ctx, `sum by (site) (rate(watchlog_nginx_bytes_total{${owner},dir="out"}[${w}]))`),
    instant(
      ctx,
      `sum by (site) (rate(watchlog_nginx_cache_total{${owner},status="HIT"}[1h])) / (sum by (site) (rate(watchlog_nginx_cache_total{${owner}}[1h])) > 0)`,
    ),
    instant(
      ctx,
      `min by (site) (last_over_time(watchlog_nginx_certificate_expiry_seconds{${owner}}[1h])) - time()`,
    ),
  ]);
  const M = (r: QuerySeries[]) => byLabel(r, 'site');
  const [a, b, c, d, e, f, g, hc] = [
    M(rps),
    M(r5),
    M(r4),
    M(r499),
    M(p95),
    M(out),
    M(hit),
    M(certs),
  ];
  return [...a.keys()]
    .filter((s) => s)
    .map((s) => ({
      site: s,
      rps: a.get(s) ?? 0,
      r5: b.get(s) ?? 0,
      r4: c.get(s) ?? 0,
      r499: d.get(s) ?? 0,
      p95: e.get(s) ?? null,
      out: f.get(s) ?? null,
      hit: g.get(s) ?? null,
      certDays: hc.has(s) ? Math.floor(hc.get(s)! / DAY) : null,
    }))
    .sort((x, y) => y.rps - x.rps);
}

const siteName = (s: string) =>
  s === '-' ? '(no server name in the format)' : s === 'default' ? 'default (no matching name)' : s;

/** The Sites tab (the design NginxSites, top half). */
export async function sitesTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const [rows, bySite, r5BySite, pats, totals] = await Promise.all([
    siteRows(ctx, sel.owner),
    range(ctx, `topk(6, sum by (site) (rate(watchlog_nginx_requests_total{${sel.L}}[${RATE}])))`),
    range(
      ctx,
      `topk(6, sum by (site) (rate(watchlog_nginx_requests_total{${sel.L},code=~"5.."}[${RATE}])) / (sum by (site) (rate(watchlog_nginx_requests_total{${sel.L}}[${RATE}])) > 0))`,
    ),
    patternRows(ctx, sel),
    instant(
      ctx,
      `sort_desc(sum by (site) (increase(watchlog_nginx_requests_total{${sel.L}}[${ctx.range}s])) > 0)`,
    ),
  ]);
  const shown = sel.site ? rows.filter((r) => r.site === sel.site) : rows;
  return [
    {
      id: 'sites',
      title: `${P}.panels.sites`,
      kind: 'table',
      span: 2,
      state: rows.length ? 'ok' : 'empty',
      note: { key: `${P}.note.sites` },
      columns: [
        `${P}.col.site`,
        `${P}.col.rps`,
        `${P}.col.r5`,
        `${P}.col.r4`,
        `${P}.col.r499`,
        `${P}.col.p95`,
        `${P}.col.out`,
        `${P}.col.cacheHit`,
        `${P}.col.certificate`,
      ],
      rows: shown.map((r) => ({
        cells: [
          siteName(r.site),
          round(r.rps, r.rps < 10 ? 1 : 0),
          r.r5 === null ? null : `${pct(r.r5)}%`,
          r.r4 === null ? null : `${pct(r.r4)}%`,
          r.r499 === null ? null : `${pct(r.r499)}%`,
          r.p95 === null ? '—' : ms(r.p95),
          r.out === null ? '—' : mbit(r.out),
          r.hit === null ? '—' : `${pct(r.hit)}%`,
          r.certDays === null ? '—' : `${r.certDays} d`,
        ],
        ...(severityOf5xx(r.r5)
          ? { severity: severityOf5xx(r.r5)! }
          : (r.r4 ?? 0) >= 0.25 || (r.r499 ?? 0) >= 0.005
            ? { severity: 'warning' as Severity }
            : {}),
        link: itemLink('site', r.site, siteName(r.site)),
      })),
    },
    {
      id: 'bySite',
      title: `${P}.panels.requestsBySite`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: bySite.length ? 'ok' : 'empty',
      series: bySite.map((r) => ({ name: r.labels.site ?? '', points: r.points })),
    },
    {
      id: 'r5BySite',
      title: `${P}.panels.r5BySite`,
      kind: 'line',
      span: 1,
      unit: 'ratio',
      state: r5BySite.length ? 'ok' : 'empty',
      note: { key: `${P}.note.ofSite` },
      zeroKey: `${P}.zero.no5xx`,
      series: r5BySite.map((r) => ({ name: r.labels.site ?? '', points: r.points })),
    },
    {
      id: 'totals',
      title: `${P}.panels.sitesInRange`,
      kind: 'bars',
      span: 2,
      unit: 'count',
      state: totals.length ? 'ok' : 'empty',
      items: totals.map((r) => ({
        label: siteName(r.labels.site ?? ''),
        value: Math.round(r.points[0]?.[1] ?? 0),
      })),
    },
    patternTable('urls', pats, false),
  ];
}

export const mbit = (bps: number) => {
  const b = bps * 8;
  return b >= 1e6 ? `${round(b / 1e6, b >= 1e8 ? 0 : 1)} Mbit/s` : `${round(b / 1e3, 0)} kbit/s`;
};

/** One URL pattern's row. */
export interface PatternRow {
  site: string;
  pattern: string;
  rps: number;
  r5: number | null;
  r499: number | null;
  p95: number | null;
  /** The share of its time spent waiting on the upstream. */
  inBackend: number | null;
  upstream: string | null;
  retried: number | null;
  bytes: number | null;
}

export async function patternRows(
  ctx: PageContext,
  sel: LogSel,
  extra = '',
): Promise<PatternRow[]> {
  const L = [sel.L, extra].filter(Boolean).join(',');
  const w = '15m';
  const req = `watchlog_nginx_pattern_requests_total{${L}}`;
  const by = 'site, pattern';
  const share = (m: string) =>
    `sum by (${by}) (rate(watchlog_nginx_pattern_requests_total{${L},${m}}[${w}])) / (sum by (${by}) (rate(${req}[${w}])) > 0)`;
  const [rps, r5, r499, p95, inb, ups, retr, bytes] = await Promise.all([
    instant(ctx, `topk(100, sum by (${by}) (rate(${req}[${w}])))`),
    instant(ctx, share('class="5xx"')),
    instant(ctx, share('class="499"')),
    instant(
      ctx,
      `max by (${by}) (avg_over_time(watchlog_nginx_pattern_seconds{${L},quantile="0.95"}[${w}]))`,
    ),
    instant(
      ctx,
      `sum by (${by}) (rate(watchlog_nginx_pattern_upstream_seconds_sum{${L}}[${w}])) / (sum by (${by}) (rate(watchlog_nginx_pattern_seconds_sum{${L}}[${w}])) > 0)`,
    ),
    instant(
      ctx,
      `topk by (${by}) (1, sum by (${by}, upstream) (rate(watchlog_nginx_pattern_upstream_seconds_sum{${L}}[${w}])))`,
    ),
    instant(
      ctx,
      `sum by (${by}) (rate(watchlog_nginx_pattern_retried_total{${L}}[${w}])) / (sum by (${by}) (rate(${req}[${w}])) > 0)`,
    ),
    instant(
      ctx,
      `sum by (${by}) (rate(watchlog_nginx_pattern_bytes_total{${L}}[${w}])) / (sum by (${by}) (rate(${req}[${w}])) > 0)`,
    ),
  ]);
  const key = (r: QuerySeries) => `${r.labels.site}\u0000${r.labels.pattern}`;
  const M = (rs: QuerySeries[]) => new Map(rs.map((r) => [key(r), r.points[0]?.[1] ?? 0]));
  const [a, b, c, d, e, g, h] = [M(r5), M(r499), M(p95), M(inb), M(retr), M(bytes), null];
  void h;
  const upM = new Map(ups.map((r) => [key(r), r.labels.upstream ?? null]));
  return rps
    .map((r) => {
      const k = key(r);
      return {
        site: r.labels.site ?? '',
        pattern: r.labels.pattern ?? '',
        rps: r.points[0]?.[1] ?? 0,
        r5: a.get(k) ?? 0,
        r499: b.get(k) ?? 0,
        p95: c.get(k) ?? null,
        inBackend: d.has(k) ? Math.min(1, d.get(k)!) : null,
        upstream: upM.get(k) ?? null,
        retried: e.get(k) ?? null,
        bytes: g.get(k) ?? null,
      };
    })
    .sort((x, y) => y.rps - x.rps);
}

export const patternId = (r: { site: string; pattern: string }) => `${r.site} ${r.pattern}`;

export function patternTable(id: string, rows: PatternRow[], full: boolean): TablePanel {
  const shown = full ? rows : rows.slice(0, 8);
  const other = rows.find((r) => r.pattern === 'other');
  const total = rows.reduce((s, r) => s + r.rps, 0);
  return {
    id,
    title: `${P}.panels.urls`,
    kind: 'table',
    span: 2,
    state: rows.length ? 'ok' : 'empty',
    note: { key: `${P}.note.patterns` },
    ...(!full && rows.length > 8 ? { more: { key: `${P}.allUrls`, tab: 'urls' } } : {}),
    columns: [
      `${P}.col.pattern`,
      `${P}.col.site`,
      `${P}.col.rps`,
      `${P}.col.r5`,
      `${P}.col.r499`,
      `${P}.col.p95`,
      `${P}.col.inBackend`,
      `${P}.col.upstream`,
    ],
    rows: shown
      .filter((r) => r.pattern !== 'other')
      .map((r) => ({
        cells: [
          r.pattern,
          siteName(r.site),
          round(r.rps, r.rps < 10 ? 1 : 0),
          r.r5 === null ? null : `${pct(r.r5)}%`,
          r.r499 === null ? null : `${pct(r.r499)}%`,
          r.p95 === null ? '—' : ms(r.p95),
          r.inBackend === null ? '—' : `${pct(r.inBackend)}%`,
          r.upstream ?? '—',
        ],
        ...((r.r5 ?? 0) >= 0.05
          ? { severity: 'critical' as Severity }
          : (r.r499 ?? 0) >= 0.01 || (r.r5 ?? 0) >= 0.01
            ? { severity: 'warning' as Severity }
            : {}),
        link: itemLink('pattern', patternId(r), r.pattern),
      })),
    ...(other && total > 0 && full ? {} : {}),
  };
}

/** The URLs tab: every pattern, the slowest and the largest, and where 499s land. */
export async function urlsTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const rows = await patternRows(ctx, sel);
  const named = rows.filter((r) => r.pattern !== 'other');
  const other = rows.find((r) => r.pattern === 'other');
  const total = rows.reduce((s, r) => s + r.rps, 0);
  const slow = named.filter((r) => r.p95 !== null).sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0));
  const big = named.filter((r) => r.bytes !== null).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  const gaveUp = named
    .filter((r) => (r.r499 ?? 0) > 0)
    .sort((a, b) => b.rps * (b.r499 ?? 0) - a.rps * (a.r499 ?? 0));
  const t = patternTable('urls', rows, true);
  t.note = {
    key: `${P}.note.patternsOther`,
    values: { pct: other && total > 0 ? pct(other.rps / total) : 0 },
  };
  return [
    t,
    {
      id: 'slowest',
      title: `${P}.panels.slowest`,
      kind: 'bars',
      span: 1,
      unit: 'seconds',
      state: slow.length ? 'ok' : 'empty',
      note: { key: `${P}.note.p95Pattern` },
      items: slow.slice(0, 8).map((r) => ({
        label: r.pattern,
        value: r.p95 ?? 0,
        ...((r.p95 ?? 0) > 1 ? { severity: 'warning' as Severity } : {}),
      })),
    },
    {
      id: 'largest',
      title: `${P}.panels.largest`,
      kind: 'bars',
      span: 1,
      unit: 'bytes',
      state: big.length ? 'ok' : 'empty',
      note: { key: `${P}.note.meanSize` },
      items: big.slice(0, 8).map((r) => ({ label: r.pattern, value: r.bytes ?? 0 })),
    },
    {
      id: 'gaveUp',
      title: `${P}.panels.gaveUp`,
      kind: 'table',
      span: 2,
      state: gaveUp.length ? 'ok' : 'empty',
      note: { key: `${P}.note.r499` },
      columns: [
        `${P}.col.pattern`,
        `${P}.col.site`,
        `${P}.col.per499`,
        `${P}.col.r499`,
        `${P}.col.p95`,
      ],
      rows: gaveUp.slice(0, 10).map((r) => ({
        cells: [
          r.pattern,
          siteName(r.site),
          round(r.rps * (r.r499 ?? 0), 2),
          `${pct(r.r499)}%`,
          r.p95 === null ? '—' : ms(r.p95),
        ],
        severity: 'warning' as Severity,
        link: itemLink('pattern', patternId(r), r.pattern),
      })),
    },
  ];
}

/** The Upstreams tab. */
export async function upstreamsTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const [rows, r5, p95] = await Promise.all([
    upstreamRows(ctx, sel),
    peaks(
      ctx,
      `topk(6, sum by (upstream) (rate(watchlog_nginx_upstream_requests_total{${sel.owner},class="5xx"}[${RATE}])))`,
    ),
    peaks(
      ctx,
      `topk(6, ${quantileExpr(0.95, `watchlog_nginx_upstream_seconds_bucket{${sel.owner}}`, 'upstream')})`,
    ),
  ]);
  return [
    upstreamTable('upstreams', rows, ctx.now, true),
    {
      id: 'r5',
      title: `${P}.panels.r5ByUpstream`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: rows.length ? 'ok' : 'empty',
      zeroKey: `${P}.zero.no5xx`,
      series: r5.map((r) => ({
        name: r.labels.upstream ?? '',
        points: r.points,
        severity: 'critical' as Severity,
      })),
    },
    {
      id: 'p95',
      title: `${P}.panels.p95ByUpstream`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95.length ? 'ok' : 'empty',
      series: p95.map((r) => ({ name: r.labels.upstream ?? '', points: r.points })),
    },
  ];
}

/**
 * Said instead of a tab's panels when the access log isn't read: which log, what state,
 * and the one step that fixes it (the Connection tab has the details).
 */
export async function noLogs(ctx: PageContext): Promise<Panel> {
  const sel = logSel(ctx);
  const info = sel
    ? await instant(
        ctx,
        `max by (log, path, state, format) (last_over_time(watchlog_nginx_log_info{${sel.owner}}[1h]))`,
      )
    : [];
  // Over the hour a reader may have seen the log read and then turned off: what stops it wins.
  const isAccess = (i: QuerySeries) => i.labels.log === 'access' || i.labels.log === 'both';
  const access =
    info.find((i) => isAccess(i) && i.labels.state !== 'reading') ?? info.find(isAccess);
  const state = access?.labels.state ?? 'none';
  const key =
    state === 'off'
      ? 'off'
      : state === 'syslog'
        ? 'syslog'
        : state === 'unreadable'
          ? 'unreadable'
          : state === 'missing'
            ? 'missing'
            : access?.labels.format === 'unknown'
              ? 'unknownFormat'
              : access
                ? 'quiet'
                : 'notRead';
  return {
    id: 'nologs',
    title: `${P}.panels.noLogs`,
    kind: 'facts',
    span: 2,
    state: 'needs_permission',
    missing: { key: `${P}.missing.${key}`, values: { path: access?.labels.path ?? null } },
    rows: [],
  };
}

/** A range's points scaled (a share as percent stays a ratio: the web formats it). */
export const scale = (pts: Point[], k: number): Point[] =>
  pts.map(([t, x]) => [t, x === null ? null : x * k]);
export { nginxSource };
