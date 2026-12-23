// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's page on one scroll without its logs (1.7): ingress-nginx's own metrics, or eBPF
// (the requests Nginx answers and those it sends upstream). The same blocks as with the logs,
// with what that data supports: Right now, the chart (Status, Latency, Bandwidth when
// ingress-nginx says it, Connections with stub_status), 01 where requests go (ingress →
// Service; with eBPF Nginx → upstream), 03 why it fails from the status codes and the
// Services' ready endpoints, and cards. 02 URLs need the access log: the section says what
// reading it adds, as Setup does. Nothing here is guessed from what the data can't say.
import { escapeLabelValue } from '../../query/catalog.js';
import { itemLink, pct, severityOf5xx, type Head, type UpRow } from './nginx-logs.js';
import { chartOf, heroOf, sankey, type ChartData, type FlowData } from './nginx-page.js';
import { CHANGE_LOOKBACK_S, chartMarkers, lastBefore, type Marker } from './changes.js';
import { episodeStart, pastRuns } from './nginx-failures.js';
import { rightNow, showsNow, zoomed } from './one-page.js';
import { instant, peaks, peakStack, range, windowOf } from './query.js';
import type { Q, Upstream } from './nginx.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  CausesPanel,
  PageContext,
  Panel,
  Reason,
  RowsPanel,
  SummariesPanel,
} from './types.js';

const P = 'integrations.nginx.page';
const N = P + '.nolog';
const W = '15m';
const v = (rows: QuerySeries[]) => rows[0]?.points[0]?.[1] ?? null;

/** What the no-logs page needs from nginx.ts (passed in: no import cycle). */
export interface Deps {
  queries: (ctx: PageContext) => Q;
  upstreams: (ctx: PageContext, q: Q) => Promise<Upstream[]>;
  reasons: (ctx: PageContext) => Promise<Reason[]>;
  upstreamName: (l: Record<string, string>) => string;
}

const quantile = (qn: number, bucket: string, by = '', w = '5m') =>
  `histogram_quantile(${qn}, sum by (${by ? `${by}, ` : ''}le) (rate(${bucket}[${w}])))`;

/** Requests by class from a request counter (ingress-nginx's `status`, eBPF's `class`). */
const classOf = (q: Q, expr: string, by: string, w: string) =>
  q.src.ingress
    ? `sum by (${by}${by ? ', ' : ''}class) (label_replace(rate(${expr}[${w}]), "class", "\${1}xx", "status", "([1-5]).."))`
    : `sum by (${by}${by ? ', ' : ''}class) (rate(${expr}[${w}]))`;

// ---- The data ---------------------------------------------------------------------------------

interface Data {
  head: Head;
  ups: UpRow[];
  ready: Upstream[];
  reasons: Reason[];
  chart: ChartData;
  flow: FlowData;
  codes: QuerySeries[];
  codesR: QuerySeries[];
  conns: number | null;
  dropped: number | null;
}

async function dataOf(ctx: PageContext, q: Q, d: Deps): Promise<Data> {
  const req = q.req()!;
  const up = q.upReq();
  const none = Promise.resolve([] as QuerySeries[]);
  const [
    rps,
    r5,
    p50,
    p95,
    upClass,
    upP95,
    ready,
    reasons,
    classes,
    p50s,
    p95s,
    p99s,
    bytes,
    conns,
    codes,
    codesR,
    connNow,
    accepted,
    handled,
  ] = await Promise.all([
    instant(ctx, `sum(rate(${req}[2m]))`),
    instant(
      ctx,
      `(sum(increase(${q.req('5xx')}[${W}])) or vector(0)) / (sum(increase(${req}[${W}])) > 0)`,
    ),
    q.bucket ? instant(ctx, quantile(0.5, q.bucket)) : none,
    q.bucket ? instant(ctx, quantile(0.95, q.bucket)) : none,
    // With ingress-nginx, by ingress too: the flow's left column.
    up ? instant(ctx, classOf(q, up, q.src.ingress ? `${q.upBy}, ingress` : q.upBy, W)) : none,
    q.upBucket ? instant(ctx, quantile(0.95, q.upBucket, q.upBy)) : none,
    d.upstreams(ctx, q),
    d.reasons(ctx),
    peakStack(ctx, classOf(q, req, '', '2m'), (at) => at({ class: '5xx' })),
    q.bucket ? peaks(ctx, quantile(0.5, q.bucket)) : none,
    q.bucket ? peaks(ctx, quantile(0.95, q.bucket)) : none,
    q.bucket ? peaks(ctx, quantile(0.99, q.bucket)) : none,
    q.bytesOut
      ? range(ctx, `label_replace(sum(rate(${q.bytesOut}[2m])), "dir", "out", "", "")`)
      : none,
    q.conns ? peakStack(ctx, `sum by (state) (${q.conns})`) : none,
    // The failures by upstream and code over the range, and when each began.
    up
      ? instant(
          ctx,
          q.src.ingress
            ? `sum by (${q.upBy}, status) (increase(${q.upReq('5xx')}[${ctx.range}s])) > 0`
            : `sum by (${q.upBy}, class) (increase(${q.upReq('5xx')}[${ctx.range}s])) > 0`,
        )
      : none,
    up ? pastRuns(ctx, `sum by (${q.upBy}) (increase(${q.upReq('5xx')}[1m]))`) : none,
    q.conns ? instant(ctx, `sum(${q.conns.replace(/\}$/, ',state="active"}')})`) : none,
    q.accepted ? instant(ctx, `sum(increase(${q.accepted}[15m]))`) : none,
    q.handled ? instant(ctx, `sum(increase(${q.handled}[15m]))`) : none,
  ]);
  // The upstreams with their numbers (the flow's right column, the hero's "upstreams up").
  const byName = new Map<string, UpRow>();
  const readyBy = new Map(ready.map((r) => [r.name, r]));
  const pairs: QuerySeries[] = [];
  const site = siteName(ctx, q);
  for (const r of upClass) {
    const name = d.upstreamName(r.labels);
    const y = r.points[0]?.[1] ?? 0;
    const u =
      byName.get(name) ??
      ({
        name,
        rps: 0,
        r5: 0,
        p95: null,
        servers: 0,
        answering: 0,
        backends: [],
        retried: null,
        lastRollout: null,
      } as UpRow);
    u.rps += y;
    if (r.labels.class === '5xx') u.r5 = (u.r5 ?? 0) + y;
    byName.set(name, u);
    pairs.push({
      labels: {
        site: q.src.ingress ? ingressOf(r.labels) : site,
        upstream: name,
        class: r.labels.class === '5xx' ? '5xx' : 'ok',
      },
      points: r.points,
    });
  }
  for (const r of upP95) {
    const u = byName.get(d.upstreamName(r.labels));
    if (u) u.p95 = r.points[0]?.[1] ?? null;
  }
  for (const u of byName.values()) {
    u.r5 = u.rps > 0 ? (u.r5 ?? 0) / u.rps : null;
    const rd = readyBy.get(u.name);
    if (rd?.readyEndpoints !== undefined) {
      u.servers = Math.max(rd.readyEndpoints, rd.ready === false ? 1 : 0);
      u.answering = rd.readyEndpoints;
    }
    if (rd?.workload) u.backends = [{ ...rd.workload, dstKind: 'workload' }];
    else {
      const l = upClass.find((x) => d.upstreamName(x.labels) === u.name)?.labels ?? {};
      if (l.dst_workload && l.dst_workload_kind)
        u.backends = [
          {
            kind: l.dst_workload_kind,
            namespace: l.dst_namespace ?? '',
            name: l.dst_workload,
            dstKind: l.dst_kind ?? 'workload',
          },
        ];
    }
    const sev = severityOf5xx(u.r5);
    u.severity = rd?.ready === false ? 'critical' : sev;
  }
  // An upstream with no ready endpoint and no traffic still belongs on the page.
  for (const rd of ready)
    if (rd.ready === false && !byName.has(rd.name))
      byName.set(rd.name, {
        name: rd.name,
        rps: 0,
        r5: null,
        p95: null,
        servers: 1,
        answering: 0,
        backends: rd.workload ? [{ ...rd.workload, dstKind: 'workload' }] : [],
        retried: null,
        lastRollout: null,
        severity: 'critical',
      });
  const a = v(accepted);
  const h = v(handled);
  const head: Head = {
    rps: v(rps),
    peak: null,
    usual: null,
    https: null,
    out: null,
    r5: v(r5),
    r5Before: null,
    r4: null,
    r2: null,
    p50: v(p50),
    p95: v(p95),
    p95Usual: null,
    answeredHere: null,
    upRate: null,
    active: v(connNow),
    waiting: null,
    dropped: a !== null && h !== null ? Math.max(0, a - h) : null,
    wc: null,
    workers: null,
    certDays: null,
    certSite: null,
    instances: 0,
    configs: 0,
    stub: !!q.conns,
    hasTimes: !!q.bucket,
  };
  return {
    head,
    ups: [...byName.values()].sort((x, y) => sevRank(y) - sevRank(x) || y.rps - x.rps),
    ready,
    reasons,
    chart: {
      classes,
      p50: p50s,
      p95: p95s,
      p99: p99s,
      bytes,
      conns,
      reloads: [],
    },
    flow: { pairs, sites: null },
    codes,
    codesR,
    conns: v(connNow),
    dropped: head.dropped,
  };
}

const sevRank = (u: UpRow) => (u.severity === 'critical' ? 2 : u.severity === 'warning' ? 1 : 0);
const ingressOf = (l: Record<string, string>) =>
  l.ingress ? (l.ingress_namespace ? `${l.ingress_namespace}/${l.ingress}` : l.ingress) : '-';
/** eBPF has no sites: Nginx's port stands in for the flow's left column. */
const siteName = (ctx: PageContext, q: Q) => {
  void q;
  const t = ctx.row.target as { port?: number };
  return t.port ? `:${t.port}` : 'nginx';
};

// ---- The page ----------------------------------------------------------------------------

/** The page on one scroll from ingress-nginx's metrics or eBPF; [] when neither is there. */
export async function noLogOnePage(input: PageContext, d: Deps): Promise<Panel[]> {
  const ctx = zoomed(input);
  const q = d.queries(ctx);
  if (!q.req()) return [];
  const at = rightNow(input);
  const [data, other] = await Promise.all([
    dataOf(ctx, q, d),
    showsNow(input) ? null : dataOf(at, d.queries(at), d),
  ]);
  if (data.head.rps === null && !data.ups.length) return [];
  const now = other ?? data;
  const all = await markersOf(ctx, [...data.ups, ...now.ups], input.now);
  const causes = causesOf(ctx, q, data, d);
  // The one red pill: the last change before the worst upstream's 5xx began.
  const nowCauses = other ? causesOf(at, q, now, d) : causes;
  const worst = nowCauses.items.find((i) => i.since);
  const change = lastBefore(
    all.filter((m) => m.severity === 'critical'),
    worst?.since,
    1800,
  );
  const markers = chartMarkers(all, windowOf(ctx.range, ctx.now, ctx.step), change);
  const sel = { owner: '', L: '', site: null };
  const flow = sankey(ctx, sel, data.ups, data.flow);
  if (q.src.ingress) flow.note = { key: `${N}.flowIngress` };
  else flow.note = { key: `${N}.flowEbpf` };
  const chart = chartOf(data.chart, markers);
  // Bandwidth only ingress-nginx says (its response sizes); without, the view says so.
  const bw = chart.views.find((x) => x.id === 'bandwidth');
  if (bw && !data.chart.bytes.length) bw.emptyKey = `${N}.noBytes`;
  const p95Now = lastPoint(now.chart.p95[0]?.points ?? []);
  const hero = heroOf(
    { ...now.head, p95: p95Now ?? now.head.p95 },
    now.ups,
    now.reasons,
    other ? sankey(at, sel, now.ups, now.flow) : flow,
  );
  return [hero, chart, flow, rowsOf(q), causes, cardsOf(data, q)];
}

const lastPoint = (pts: [number, number | null][]) =>
  [...pts].reverse().find((p) => p[1] !== null)?.[1] ?? null;

async function markersOf(ctx: PageContext, ups: UpRow[], at: number): Promise<Marker[]> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const now = Math.floor(at / 1000);
  const targets = new Map<string, UpRow>();
  for (const u of ups)
    for (const b of u.backends)
      if (b.namespace && b.kind) targets.set(`${b.kind}/${b.namespace}/${b.name}`, u);
  if (!targets.size) return [];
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
  return rows
    .map((r): Marker => {
      const u = targets.get(r.target)!;
      const at = Math.floor(new Date(r.ts).getTime() / 1000);
      const det = (typeof r.details === 'string' ? JSON.parse(r.details) : r.details) as {
        title?: string;
      } | null;
      return {
        at,
        kind: 'rollout',
        text:
          r.kind === 'external' && det?.title
            ? { key: `${P}.marker.event`, values: { title: det.title, at } }
            : { key: `${P}.marker.rollout`, values: { name: u.name, at } },
        severity: u.severity === 'critical' ? 'critical' : 'info',
      };
    })
    .sort((a, b) => a.at - b.at);
}

/** 02 URLs: only the access log has them. The section says what reading it adds. */
function rowsOf(q: Q): RowsPanel {
  return {
    id: 'urls',
    title: `${P}.urls.title`,
    kind: 'rows',
    span: 1,
    state: 'empty',
    note: { key: q.src.ingress ? `${N}.urlsIngress` : `${N}.urlsEbpf` },
    rows: [],
    total: 0,
  };
}

/** 03 Why it fails, from what the status codes and the Services' endpoints can say. */
function causesOf(ctx: PageContext, q: Q, data: Data, d: Deps): CausesPanel {
  const C = N + '.causes';
  const ready = new Map(data.ready.map((r) => [r.name, r]));
  const by = new Map<string, { kind: string; up: string; n: number; code: string }>();
  for (const r of data.codes) {
    const up = d.upstreamName(r.labels);
    const code = r.labels.status ?? '5xx';
    const rd = ready.get(up);
    const kind =
      code === '503' && rd?.ready === false
        ? 'noEndpoints'
        : code === '502'
          ? 'badGateway'
          : code === '504'
            ? 'timeout'
            : q.src.ingress
              ? 'backend5xx'
              : 'upstream5xx';
    const k = `${kind}:${up}`;
    const x = by.get(k) ?? { kind, up, n: 0, code };
    x.n += r.points[0]?.[1] ?? 0;
    by.set(k, x);
  }
  // No traffic reached an upstream with no ready endpoint: still the cause, said plainly.
  for (const rd of data.ready)
    if (rd.ready === false && ![...by.values()].some((x) => x.up === rd.name))
      by.set(`noEndpoints:${rd.name}`, { kind: 'noEndpoints', up: rd.name, n: 0, code: '503' });
  const total = [...by.values()].reduce((s, x) => s + x.n, 0);
  const minutes = ctx.range / 60;
  const first = (up: string) => {
    const r = data.codesR.find((x) => d.upstreamName(x.labels) === up);
    return episodeStart(r?.points ?? []);
  };
  const items: CausesPanel['items'] = [...by.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, 4)
    .map(([id, x]) => ({
      id,
      share: total ? x.n / total : x.kind === 'noEndpoints' ? 1 : 0,
      title: { key: `${C}.${x.kind}.title`, values: { name: x.up } },
      text: {
        key: `${C}.${x.kind}.text`,
        values: { name: x.up, n: Math.round(x.n), code: x.code, pct: pct(total ? x.n / total : 0) },
      },
      phrase: `${C}.${x.kind}.phrase`,
      perMinute: Math.round((x.n / minutes) * 10) / 10,
      since: first(x.up),
      severity: x.kind === 'noEndpoints' || (total && x.n / total >= 0.5) ? 'critical' : 'warning',
      link: itemLink('upstream', x.up),
    }));
  return {
    id: 'causes',
    title: `${P}.causes.title`,
    kind: 'causes',
    span: 1,
    state: 'ok',
    note: { key: `${C}.note` },
    items,
    ...(items.length ? {} : { quiet: { key: `${C}.quiet` } }),
  };
}

export function cardsOf(data: Data, q: Q): SummariesPanel {
  const K = N + '.cards';
  const ups = data.ups;
  const up = ups.filter((u) => u.severity !== 'critical').length;
  const sick = ups.length - up;
  const st = (s: string) =>
    lastPoint(data.chart.conns.find((r) => r.labels.state === s)?.points ?? []) ?? 0;
  const reading = st('reading');
  const writing = st('writing');
  const waiting = st('waiting');
  const all = reading + writing + waiting;
  return {
    id: 'cards',
    title: `${P}.card.title`,
    kind: 'summaries',
    span: 2,
    state: 'ok',
    cards: [
      {
        id: 'upstreams',
        titleKey: `${K}.upstreams`,
        value: ups.length ? up : null,
        unit: 'count',
        words: ups.length
          ? { key: `${K}.upstreamsWords`, values: { of: ups.length } }
          : { key: `${K}.upstreamsNone` },
        text: !ups.length
          ? { key: `${K}.upstreamsNoneText` }
          : sick
            ? { key: `${K}.upstreamsSick`, values: { n: sick } }
            : { key: `${K}.upstreamsText` },
        bar: ups.length
          ? [
              { share: up / ups.length, tone: 'green' },
              { share: sick / ups.length, tone: 'red' },
            ]
          : [{ share: 1, tone: 'empty' }],
        legend: [
          { text: { key: `${K}.ready`, values: { n: up } }, tone: 'green' },
          { text: { key: `${K}.notReady`, values: { n: sick } }, tone: 'red' },
        ],
        ...(sick ? { severity: 'critical' as const } : {}),
        open: 'upstreams',
      },
      {
        id: 'connections',
        titleKey: `${K}.connections`,
        value: data.conns,
        unit: 'count',
        words: { key: data.conns === null ? `${K}.connsNone` : `${K}.connsWords` },
        text:
          data.conns === null
            ? { key: q.src.ingress ? `${K}.connsIngressNone` : `${K}.connsStub` }
            : data.dropped
              ? { key: `${K}.connsDropped`, values: { n: Math.round(data.dropped) } }
              : { key: `${K}.connsText` },
        bar: all
          ? [
              { share: waiting / all, tone: 'green' },
              { share: reading / all, tone: 'blue' },
              { share: writing / all, tone: 'violet' },
            ]
          : [{ share: 1, tone: 'empty' }],
        legend: [
          { text: { key: `${K}.waiting`, values: { n: Math.round(waiting) } }, tone: 'green' },
          { text: { key: `${K}.reading`, values: { n: Math.round(reading) } }, tone: 'blue' },
          { text: { key: `${K}.writing`, values: { n: Math.round(writing) } }, tone: 'violet' },
        ],
        ...(data.dropped ? { severity: 'warning' as const } : {}),
        open: 'connections',
      },
      {
        id: 'logs',
        titleKey: `${K}.logs`,
        value: null,
        unit: 'count',
        words: { key: `${K}.logsWords` },
        text: { key: q.src.ingress ? `${K}.logsIngress` : `${K}.logsEbpf` },
        bar: [{ share: 1, tone: 'empty' }],
        legend: [],
        open: 'connection',
      },
    ],
  };
}

// ---- Drawers without the logs -------------------------------------------------------------------

/** An upstream's drawer: its requests by class, its p95, its ready endpoints, its causes. */
export async function noLogUpstream(ctx: PageContext, d: Deps): Promise<Panel[]> {
  const name = ctx.params?.upstream ?? '';
  const q = d.queries(ctx);
  const up = q.upReq();
  if (!name || !up) return [];
  const data = await dataOf(ctx, q, d);
  const u = data.ups.find((x) => x.name === name);
  const matcher = upstreamMatcher(q, name);
  const [classes, p95] = await Promise.all([
    matcher
      ? peakStack(ctx, classOf(q, up.replace(/\}$/, `,${matcher}}`), '', '2m'), (at) =>
          at({ class: '5xx' }),
        )
      : [],
    matcher && q.upBucket
      ? peaks(ctx, quantile(0.95, q.upBucket.replace(/\}$/, `,${matcher}}`)))
      : [],
  ]);
  const all = causesOf(ctx, q, data, d);
  const items = all.items.filter((i) => i.id.endsWith(`:${name}`));
  const out: Panel[] = [];
  if (items.length) out.push({ ...all, span: 2, items });
  out.push(
    {
      id: 'stat',
      title: `${N}.item.now`,
      kind: 'stat',
      span: 2,
      state: u ? 'ok' : 'empty',
      tiles: [
        { id: 'rps', labelKey: `${P}.n.rps`, value: u?.rps ?? null, unit: 'per_second' },
        {
          id: '5xx',
          labelKey: `${P}.n.r5`,
          value: u?.r5 ?? null,
          unit: 'ratio',
          ...(severityOf5xx(u?.r5 ?? null) ? { severity: severityOf5xx(u!.r5)! } : {}),
        },
        { id: 'p95', labelKey: `${P}.n.p95`, value: u?.p95 ?? null, unit: 'seconds' },
        {
          id: 'ready',
          labelKey: `${N}.item.ready`,
          value: u && u.servers ? `${u.answering}/${u.servers}` : null,
          ...(u?.severity === 'critical' ? { severity: 'critical' as const } : {}),
        },
      ],
    },
    {
      id: 'classes',
      title: `${N}.item.requests`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classes.map((r) => ({
        name: r.labels.class ?? '',
        points: r.points,
        ...(r.labels.class === '5xx' ? { severity: 'critical' as const } : {}),
      })),
    },
    {
      id: 'p95',
      title: `${N}.item.p95`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95.length ? 'ok' : 'empty',
      series: [{ nameKey: `${N}.item.p95Series`, points: p95[0]?.points ?? [] }],
    },
  );
  return out;
}

/** An ingress's (or, with eBPF, Nginx's) drawer: its requests by class and its backends. */
export async function noLogSite(ctx: PageContext, d: Deps): Promise<Panel[]> {
  const site = ctx.params?.site ?? '';
  const q = d.queries(ctx);
  const req = q.req();
  if (!site || !req) return [];
  let expr = req;
  if (q.src.ingress) {
    const [ns, ing] = site.includes('/') ? site.split('/') : ['', site];
    expr = req.replace(
      /\}$/,
      `,ingress="${escapeLabelValue(ing ?? '')}"${ns ? `,ingress_namespace="${escapeLabelValue(ns)}"` : ''}}`,
    );
  }
  const [classes, p95] = await Promise.all([
    peakStack(ctx, classOf(q, expr, '', '2m'), (at) => at({ class: '5xx' })),
    q.src.ingress && q.bucket
      ? peaks(ctx, quantile(0.95, q.bucket.replace(/\}$/, expr.slice(req.length - 1))))
      : q.bucket
        ? peaks(ctx, quantile(0.95, q.bucket))
        : Promise.resolve([] as QuerySeries[]),
  ]);
  return [
    {
      id: 'classes',
      title: `${N}.item.requests`,
      kind: 'stack',
      span: 2,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classes.map((r) => ({
        name: r.labels.class ?? '',
        points: r.points,
        ...(r.labels.class === '5xx' ? { severity: 'critical' as const } : {}),
      })),
    },
    {
      id: 'p95',
      title: `${N}.item.p95`,
      kind: 'line',
      span: 2,
      unit: 'seconds',
      state: p95.length ? 'ok' : 'empty',
      series: [{ nameKey: `${N}.item.p95Series`, points: p95[0]?.points ?? [] }],
    },
    {
      id: 'urls',
      title: `${N}.item.urls`,
      kind: 'facts',
      span: 2,
      state: 'needs_permission',
      missing: { key: q.src.ingress ? `${N}.urlsIngress` : `${N}.urlsEbpf` },
      rows: [],
    },
  ];
}

/** The matchers of one upstream by its shown name ("ns/backend", "ns/service", "dst:port"). */
function upstreamMatcher(q: Q, name: string): string | null {
  const e = escapeLabelValue;
  const [a, b] = name.includes('/') ? name.split('/') : ['', name];
  if (q.src.ingress)
    return a ? `ingress_namespace="${e(a)}",backend="${e(b ?? '')}"` : `backend="${e(b ?? '')}"`;
  if (a)
    return `dst_namespace="${e(a)}",dst_service=~"${e(b ?? '')}|",dst_workload=~"${e(b ?? '')}|"`;
  const m = /^(.*):(\d+)$/.exec(name);
  return m ? `dst="${e(m[1]!)}",dst_port="${m[2]}"` : `dst="${e(name)}"`;
}
