// SPDX-License-Identifier: AGPL-3.0-only
// Nginx from its logs (1.5, ADR-251): the pages at their own address (one site, one URL
// pattern, one upstream with its servers side by side, one client address) and the
// findings with their probable cause.
import { sql } from 'kysely';
import { escapeLabelValue } from '../../query/catalog.js';
import { ago } from './owners.js';
import {
  episodeStart,
  failureQueries,
  failures,
  failuresPanel,
  pastRuns,
} from './nginx-failures.js';
import { ownAddressMatcher } from './nginx-clients.js';
import { instant, pointsOf, range, peaks, peakStack } from './query.js';
import {
  byLabel,
  classExpr,
  classSeries,
  hasRequests,
  itemLink,
  logSel,
  ms,
  noLogs,
  patternRows,
  patternTable,
  pct,
  q,
  quantileExpr,
  RATE,
  severityOf5xx,
  upstreamRows,
  v,
  type LogSel,
  type UpRow,
  rolloutBefore,
} from './nginx-logs.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  CardsPanel,
  CausePanel,
  Link,
  Panel,
  PageContext,
  Reason,
  ScopedAlertsPanel,
  Severity,
  StatPanel,
} from './types.js';

const P = 'integrations.nginx.logs';

const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const DAY = 86_400;

/** "site GET /orders/{id}" → its site and pattern. */
export function splitItem(id: string): { site: string; rest: string } {
  const i = id.indexOf(' ');
  return i < 0 ? { site: '', rest: id } : { site: id.slice(0, i), rest: id.slice(i + 1) };
}

/** The alerts scoped to one site, pattern or upstream, and the ones the page can add. */
async function itemAlerts(
  ctx: PageContext,
  scope: { site?: string; pattern?: string; upstream?: string },
): Promise<ScopedAlertsPanel> {
  const key = scope.pattern ? 'pattern' : scope.upstream ? 'upstream' : 'site';
  const value = scope.pattern ?? scope.upstream ?? scope.site ?? '';
  const rules = await ctx.db
    .selectFrom('alert_rules')
    .select(['id', 'name', 'enabled'])
    .where(sql<boolean>`scope->>'service' = ${ctx.row.id}`)
    .where(sql<boolean>`scope->'nginx'->>${key} = ${value}`)
    .orderBy('name')
    .execute();
  const firing = rules.length
    ? await ctx.db
        .selectFrom('alert_states')
        .select('rule_id')
        .where(
          'rule_id',
          'in',
          rules.map((r) => r.id),
        )
        .where('state', '=', 'firing')
        .execute()
    : [];
  const on = new Set(firing.map((f) => f.rule_id));
  return {
    id: 'alerts',
    title: `${P}.panels.itemAlerts`,
    kind: 'scoped_alerts',
    span: 2,
    state: 'ok',
    scope: { nginx: scope },
    rules: rules.map((r) => ({
      id: r.id,
      name: r.name,
      state: !r.enabled ? 'off' : on.has(r.id) ? 'firing' : 'quiet',
    })),
    presets: [
      {
        key: 'r5',
        nameKey: `${P}.preset.r5`,
        metric: 'nginx.5xx.ratio',
        op: '>',
        value: 0.05,
        forSeconds: 300,
        severity: 'critical',
      },
      {
        key: 'p95',
        nameKey: `${P}.preset.p95`,
        metric: 'nginx.latency.vs_usual',
        op: '>',
        value: 2,
        forSeconds: 600,
        severity: 'warning',
      },
      ...(scope.upstream
        ? [
            {
              key: 'down',
              nameKey: `${P}.preset.down`,
              metric: 'nginx.upstream.down',
              op: '>' as const,
              value: 0,
              forSeconds: 60,
              severity: 'critical' as const,
            },
          ]
        : []),
    ],
  };
}

/** One site's page. */
export async function sitePage(input: PageContext): Promise<Panel[]> {
  const site = input.params?.site ?? '';
  const ctx = { ...input, params: { ...input.params, site } };
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const L = sel.L;
  const req = `watchlog_nginx_requests_total{${L}}`;
  const [rps, r5, p95, out, hit, cert, classes, p95s, pats, alerts] = await Promise.all([
    instant(ctx, `sum(rate(${req}[15m]))`),
    instant(
      ctx,
      `(sum(rate(watchlog_nginx_requests_total{${L},code=~"5.."}[15m])) or vector(0)) / (sum(rate(${req}[15m])) > 0)`,
    ),
    instant(ctx, quantileExpr(0.95, `watchlog_nginx_request_seconds_bucket{${L}}`, '', '15m')),
    instant(ctx, `sum(rate(watchlog_nginx_bytes_total{${L},dir="out"}[15m]))`),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_cache_total{${L},status="HIT"}[1h])) / (sum(rate(watchlog_nginx_cache_total{${L}}[1h])) > 0)`,
    ),
    instant(
      ctx,
      `min(last_over_time(watchlog_nginx_certificate_expiry_seconds{${sel.owner},site=${q(site)}}[1h])) - time()`,
    ),
    peakStack(ctx, classExpr(L), (at) => at({ class: '5xx' })),
    peaks(ctx, quantileExpr(0.95, `watchlog_nginx_request_seconds_bucket{${L}}`)),
    patternRows(ctx, sel),
    itemAlerts(ctx, { site }),
  ]);
  const r5v = v(r5);
  const certDays = v(cert) === null ? null : Math.floor(v(cert)! / DAY);
  return [
    {
      id: 'tiles',
      title: `${P}.panels.summary`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        { id: 'rps', labelKey: `${P}.tile.requests`, value: v(rps), unit: 'per_second' },
        {
          id: '5xx',
          labelKey: `${P}.tile.r5`,
          value: r5v,
          unit: 'ratio',
          ...(severityOf5xx(r5v) ? { severity: severityOf5xx(r5v)! } : {}),
        },
        { id: 'p95', labelKey: `${P}.tile.p95`, value: v(p95), unit: 'seconds' },
        { id: 'out', labelKey: `${P}.tile.out`, value: v(out), unit: 'bytes_per_second' },
        { id: 'hit', labelKey: `${P}.tile.hitShare`, value: v(hit), unit: 'ratio' },
        {
          id: 'cert',
          labelKey: `${P}.tile.certificates`,
          value: certDays === null ? null : `${certDays} d`,
          ...(certDays !== null && certDays < 14
            ? { severity: (certDays < 3 ? 'critical' : 'warning') as Severity }
            : {}),
        },
      ],
    },
    {
      id: 'classes',
      title: `${P}.panels.byClass`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classSeries(classes),
    },
    {
      id: 'p95',
      title: `${P}.panels.p95`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95s.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.series.p95`, points: pointsOf(p95s[0]) }],
    },
    patternTable('urls', pats, true),
    alerts,
  ];
}

/** One URL pattern's page. */
export async function patternPage(ctx: PageContext): Promise<Panel[]> {
  const { site, rest: pattern } = splitItem(ctx.params?.pattern ?? '');
  const base = logSel(ctx);
  if (!base) return [await noLogs(ctx)];
  const L = `${base.owner},site=${q(site)},pattern=${q(pattern)}`;
  const REQ = `watchlog_nginx_pattern_requests_total{${L}}`;
  const H = `hour="${Math.floor(ctx.now / 3_600_000)}"`;
  const C = `${base.owner},site=${q(site)},${H}`;
  const own = await ownAddressMatcher(ctx);
  const [rows, classes, p95s, ups, alerts, codes, clients, fails] = await Promise.all([
    patternRows(ctx, { ...base, L: `${base.owner},site=${q(site)}` }, `pattern=${q(pattern)}`),
    peakStack(ctx, `sum by (class) (rate(${REQ}[${RATE}]))`, (at) => at({ class: '5xx' })),
    peaks(ctx, `max(watchlog_nginx_pattern_seconds{${L},quantile="0.95"})`),
    instant(ctx, `sum by (upstream) (rate(watchlog_nginx_pattern_upstream_seconds_sum{${L}}[1h]))`),
    itemAlerts(ctx, { site, pattern }),
    // 1.6.1, what the 1.5 URL page had: the last hour's answers, the clients that ask most.
    instant(ctx, `sum by (class) (increase(${REQ}[1h])) > 0`),
    instant(
      ctx,
      `topk(5, sum by (client) (last_over_time(watchlog_nginx_client_requests_total{${C}}[15m])) and on (client) max by (client) (last_over_time(watchlog_nginx_client_info{${C},pattern=${q(pattern)}}[15m])))`,
    ),
    failureQueries(ctx, base),
  ]);
  const r = rows[0];
  const upstream = [...ups].sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))[0]
    ?.labels.upstream;
  return [
    {
      id: 'tiles',
      title: `${P}.panels.summary`,
      kind: 'stat',
      span: 2,
      state: r ? 'ok' : 'empty',
      tiles: [
        { id: 'rps', labelKey: `${P}.tile.requests`, value: r?.rps ?? null, unit: 'per_second' },
        {
          id: '5xx',
          labelKey: `${P}.tile.r5`,
          value: r?.r5 ?? null,
          unit: 'ratio',
          ...(severityOf5xx(r?.r5 ?? null) ? { severity: severityOf5xx(r!.r5)! } : {}),
        },
        {
          id: '499',
          labelKey: `${P}.tile.c499share`,
          value: r?.r499 ?? null,
          unit: 'ratio',
          ...((r?.r499 ?? 0) >= 0.01 ? { severity: 'warning' as Severity } : {}),
        },
        { id: 'p95', labelKey: `${P}.tile.p95`, value: r?.p95 ?? null, unit: 'seconds' },
        {
          id: 'backend',
          labelKey: `${P}.tile.inBackend`,
          value: r?.inBackend ?? null,
          unit: 'ratio',
          ...(upstream
            ? { sub: { key: `${P}.tile.upstreamName`, values: { name: upstream } } }
            : {}),
        },
        { id: 'retried', labelKey: `${P}.tile.retried`, value: r?.retried ?? null, unit: 'ratio' },
      ],
    },
    {
      id: 'classes',
      title: `${P}.panels.byClass`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classSeries(classes.map((c) => ({ ...c, labels: { class: c.labels.class ?? '' } }))),
    },
    {
      id: 'p95',
      title: `${P}.panels.p95`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95s.length ? 'ok' : 'empty',
      note: { key: `${P}.note.p95Pattern` },
      series: [{ nameKey: `${P}.series.p95`, points: pointsOf(p95s[0]) }],
    },
    // Why it fails: its upstream's failures, as on the page and in the upstream's drawer.
    ...((r?.r5 ?? 0) >= 0.01 && upstream
      ? [failuresPanel(failures(fails), ctx.range / 60, { id: 'failures', upstream })]
      : []),
    {
      id: 'split',
      title: 'integrations.nginx.page.drawer.split',
      kind: 'bars' as const,
      span: 1 as const,
      unit: 'ratio' as const,
      state: r?.inBackend != null ? ('ok' as const) : ('empty' as const),
      items:
        r?.inBackend != null
          ? [
              { label: 'integrations.nginx.page.drawer.inBackend', value: r.inBackend },
              {
                label: 'integrations.nginx.page.drawer.inNginx',
                value: Math.max(0, 1 - r.inBackend),
              },
            ]
          : [],
    },
    {
      id: 'codes',
      title: 'integrations.nginx.page.drawer.codes',
      kind: 'bars' as const,
      span: 1 as const,
      unit: 'count' as const,
      state: codes.length ? ('ok' as const) : ('empty' as const),
      items: [...codes]
        .sort((a, b) => (a.labels.class ?? '').localeCompare(b.labels.class ?? ''))
        .map((c) => ({
          label: c.labels.class ?? '',
          value: Math.round(c.points[0]?.[1] ?? 0),
          ...(c.labels.class === '5xx'
            ? { severity: 'critical' as Severity }
            : c.labels.class === '4xx' || c.labels.class === '499'
              ? { severity: 'warning' as Severity }
              : {}),
        })),
    },
    {
      id: 'clients',
      title: 'integrations.nginx.page.drawer.clients',
      kind: 'table' as const,
      span: 2 as const,
      state: clients.length ? ('ok' as const) : ('empty' as const),
      columns: ['integrations.nginx.logs.col.address', 'integrations.nginx.page.drawer.thisHour'],
      rows: [...clients]
        .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
        .map((c) => {
          const a = c.labels.client ?? '';
          return {
            cells: [own(a) ? `${a} (this server)` : a, Math.round(c.points[0]?.[1] ?? 0)],
            ...(own(a) ? {} : { link: itemLink('client', `${site} ${a}`, a) }),
          };
        }),
    },
    {
      id: 'facts',
      title: `${P}.panels.patternFacts`,
      kind: 'facts',
      span: 2,
      state: 'ok',
      rows: [
        { labelKey: `${P}.fact.site`, value: site },
        { labelKey: `${P}.fact.upstream`, value: upstream ?? '—' },
        { labelKey: `${P}.fact.meanSize`, value: r?.bytes ?? null, unit: 'bytes' },
      ],
    },
    alerts,
  ];
}

/** The outcome of an upstream server's tries, the last 5 minutes. */
interface ServerRow {
  server: string;
  tries: number;
  ok: number;
  failed: number;
  timeout: number;
  r5: number;
  p95: number | null;
  connect: number | null;
  dst: Record<string, string> | null;
  cause: string | null;
  since: number | null;
}

async function serverRows(ctx: PageContext, sel: LogSel, up: string): Promise<ServerRow[]> {
  const U = `${sel.owner},upstream=${q(up)}`;
  const [tries, p95, conn, info, errs, firstFail] = await Promise.all([
    instant(
      ctx,
      `sum by (server, outcome) (rate(watchlog_nginx_upstream_server_tries_total{${U}}[5m]))`,
    ),
    instant(
      ctx,
      `max by (server) (avg_over_time(watchlog_nginx_upstream_server_seconds{${U},quantile="0.95"}[15m]))`,
    ),
    instant(
      ctx,
      `sum by (server) (rate(watchlog_nginx_upstream_server_connect_seconds_sum{${U}}[15m])) / (sum by (server) (rate(watchlog_nginx_upstream_server_connect_seconds_count{${U}}[15m])) > 0)`,
    ),
    instant(
      ctx,
      `max by (server, dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst) (last_over_time(watchlog_nginx_upstream_server_info{${U}}[1h]))`,
    ),
    instant(
      ctx,
      `topk by (server) (1, sum by (server, cause) (rate(watchlog_nginx_errors_total{${sel.owner},server!=""}[15m])))`,
    ),
    instant(
      ctx,
      `min by (server) (min_over_time((timestamp(sum by (server) (increase(watchlog_nginx_upstream_server_tries_total{${U},outcome=~"failed|timeout"}[2m])) > 0))[${Math.max(ctx.range, 3600)}s:1m]))`,
    ),
  ]);
  const m = new Map<string, ServerRow>();
  for (const t of tries) {
    const s = t.labels.server ?? '';
    if (!s) continue;
    const e = m.get(s) ?? {
      server: s,
      tries: 0,
      ok: 0,
      failed: 0,
      timeout: 0,
      r5: 0,
      p95: null,
      connect: null,
      dst: null,
      cause: null,
      since: null,
    };
    const n = t.points[0]?.[1] ?? 0;
    e.tries += n;
    if (t.labels.outcome === 'ok') e.ok += n;
    else if (t.labels.outcome === 'failed') e.failed += n;
    else if (t.labels.outcome === 'timeout') e.timeout += n;
    else if (t.labels.outcome === '5xx') e.r5 += n;
    m.set(s, e);
  }
  const p95M = byLabel(p95, 'server');
  const connM = byLabel(conn, 'server');
  const firstM = byLabel(firstFail, 'server');
  for (const e of m.values()) {
    e.p95 = p95M.get(e.server) ?? null;
    e.connect = connM.get(e.server) ?? null;
    // The mapped workload first; an outside network only when nothing else is known.
    const mine = info.filter((i) => i.labels.server === e.server);
    e.dst = (mine.find((i) => i.labels.dst_workload) ?? mine[0])?.labels ?? null;
    e.cause = errs.find((x) => x.labels.server === e.server)?.labels.cause ?? null;
    e.since = e.failed + e.timeout > 0 ? (firstM.get(e.server) ?? null) : null;
  }
  return [...m.values()].sort((a, b) =>
    a.server.localeCompare(b.server, undefined, { numeric: true }),
  );
}

const dstName = (d: Record<string, string> | null) =>
  !d
    ? null
    : d.dst_workload
      ? `${d.dst_namespace ? `${d.dst_namespace}/` : ''}${d.dst_workload}`
      : d.dst_kind === 'external'
        ? null
        : (d.dst ?? null);

const dstLink = (d: Record<string, string> | null, ctx: PageContext): Link | undefined => {
  if (!d?.dst_workload) return undefined;
  if (d.dst_namespace && d.dst_workload_kind)
    return {
      kind: 'workload',
      id: `${d.dst_namespace}/${d.dst_workload_kind}/${d.dst_workload}`,
      name: d.dst_workload,
    };
  // A server's service or process group (1.6): on the host Nginx runs on.
  const t = ctx.row.target as { kind?: string; host?: string };
  if (t.kind === 'native' && t.host && d.dst_workload_kind)
    return {
      kind: 'workload',
      id: `${t.host}/${d.dst_workload_kind}/${d.dst_workload}`,
      name: d.dst_workload,
    };
  return undefined;
};

/** What a failing server does, in the card's words. */
const cardState = (s: ServerRow) =>
  s.cause === 'upstream_refused'
    ? 'refusing'
    : s.cause === 'upstream_unreachable'
      ? 'unreachable'
      : s.timeout > s.failed || s.cause === 'upstream_timeout'
        ? 'timingOut'
        : 'failing';

/** One upstream's page (the design NginxUpstream): its servers side by side. */
export async function upstreamPage(ctx: PageContext): Promise<Panel[]> {
  const up = ctx.params?.upstream ?? '';
  const sel = logSel({ ...ctx, params: {} });
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const U = `${sel.owner},upstream=${q(up)}`;
  const [all, servers, codes, p95Before, phases, pats, reused, alerts, fails] = await Promise.all([
    upstreamRows(ctx, sel),
    serverRows(ctx, sel, up),
    instant(
      ctx,
      `sum by (code) (rate(watchlog_nginx_requests_total{${sel.owner},code=~"502|504"}[15m]))`,
    ),
    instant(
      ctx,
      quantileExpr(0.95, `watchlog_nginx_upstream_seconds_bucket{${U}}`, '', '1h') + ' offset 1h',
    ),
    range(
      ctx,
      `sum by (phase) (rate(watchlog_nginx_upstream_phase_seconds_sum{${U}}[${RATE}])) / (sum by (phase) (rate(watchlog_nginx_upstream_phase_seconds_count{${U}}[${RATE}])) > 0)`,
    ),
    patternRows(ctx, sel),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_upstream_reused_total{${U}}[15m])) / (sum(rate(watchlog_nginx_upstream_server_tries_total{${U}}[15m])) > 0)`,
    ),
    itemAlerts(ctx, { upstream: up }),
    failureQueries(ctx, sel),
  ]);
  // Its definition, where the configuration is read (servers).
  const def = (
    await instant(
      ctx,
      `max by (balance, keepalive) (last_over_time(watchlog_nginx_upstream_info{${U}}[1h]))`,
    )
  )[0];
  const u: UpRow | undefined = all.find((x) => x.name === up);
  const own = pats.filter((p) => p.upstream === up);
  const answering = servers.filter((s) => s.ok + s.r5 > 0).length;
  const down = servers.filter((s) => s.tries > 0 && s.ok + s.r5 === 0);
  const codeM = byLabel(codes, 'code');
  const totalReq = u?.rps ?? 0;
  const before = v(p95Before);
  const tiles: StatPanel = {
    id: 'tiles',
    title: `${P}.panels.summary`,
    kind: 'stat',
    span: 2,
    state: u ? 'ok' : 'empty',
    ...(def
      ? {
          note: {
            key: `${P}.note.upstreamDef`,
            values: {
              balance: def.labels.balance ?? 'round_robin',
              n: Math.round(def.points[0]?.[1] ?? 0),
              keepalive: def.labels.keepalive ?? '0',
            },
          },
        }
      : {}),
    tiles: [
      { id: 'rps', labelKey: `${P}.tile.requests`, value: u?.rps ?? null, unit: 'per_second' },
      {
        id: '5xx',
        labelKey: `${P}.tile.r5`,
        value: u?.r5 ?? null,
        unit: 'ratio',
        ...(severityOf5xx(u?.r5 ?? null) ? { severity: severityOf5xx(u!.r5)! } : {}),
        ...(totalReq
          ? {
              sub: {
                key: `${P}.tile.r502r504`,
                values: {
                  a: pct((codeM.get('502') ?? 0) / totalReq),
                  b: pct((codeM.get('504') ?? 0) / totalReq),
                },
              },
            }
          : {}),
      },
      {
        id: 'p95',
        labelKey: `${P}.tile.p95`,
        value: u?.p95 ?? null,
        unit: 'seconds',
        ...(before !== null
          ? { sub: { key: `${P}.tile.wasBefore`, values: { v: ms(before) } } }
          : {}),
        ...(u?.p95 && before && u.p95 > 2 * before ? { severity: 'warning' as Severity } : {}),
      },
      {
        id: 'answering',
        labelKey: `${P}.tile.serversAnswering`,
        value: servers.length ? `${answering} / ${servers.length}` : null,
        ...(down.length
          ? {
              severity: (answering ? 'warning' : 'critical') as Severity,
              sub: { key: `${P}.tile.refuses`, values: { server: down[0]!.server } },
            }
          : {}),
      },
      {
        id: 'retried',
        labelKey: `${P}.tile.retriedNext`,
        value: u?.retried ?? null,
        unit: 'ratio',
        ...((u?.retried ?? 0) >= 0.05 ? { severity: 'warning' as Severity } : {}),
      },
      {
        id: 'reused',
        labelKey: `${P}.tile.reused`,
        value: v(reused),
        unit: 'ratio',
        sub: {
          key: (v(reused) ?? 0) >= 0.5 ? `${P}.tile.keepaliveWorks` : `${P}.tile.keepaliveOff`,
        },
      },
    ],
  };
  const cards: CardsPanel = {
    id: 'servers',
    title: `${P}.panels.servers`,
    kind: 'cards',
    span: 2,
    state: servers.length ? 'ok' : 'empty',
    items: servers.slice(0, 12).map((s) => {
      const bad = s.tries > 0 && s.ok + s.r5 === 0;
      const name = dstName(s.dst);
      const link = dstLink(s.dst, ctx);
      return {
        name: s.server,
        ...(name ? { sub: { key: `${P}.card.backend`, values: { name } } } : {}),
        ...(link ? { link } : {}),
        state: {
          key: bad ? `${P}.card.${cardState(s)}` : `${P}.card.answering`,
        },
        ...(bad
          ? { severity: 'critical' as Severity }
          : s.r5 / Math.max(s.tries, 1e-9) >= 0.05
            ? { severity: 'warning' as Severity }
            : {}),
        rows: bad
          ? [
              {
                labelKey: `${P}.card.tried`,
                value: s.tries,
                unit: 'per_second' as const,
                severity: 'critical' as Severity,
              },
              {
                labelKey: `${P}.card.failed`,
                value: 1,
                unit: 'ratio' as const,
                severity: 'critical' as Severity,
              },
              ...(s.cause
                ? [
                    {
                      labelKey: `${P}.card.errorLog`,
                      value: null,
                      text: { key: `${P}.cause.${s.cause}` },
                      severity: 'critical' as Severity,
                    },
                  ]
                : []),
              ...(s.since
                ? [
                    {
                      labelKey: `${P}.card.since`,
                      value: null,
                      text: {
                        key: `${P}.card.sinceText`,
                        values: {
                          at: ago(s.since, ctx.now),
                          n: Math.round((s.failed + s.timeout) * 60),
                        },
                      },
                      severity: 'critical' as Severity,
                    },
                  ]
                : []),
            ]
          : [
              { labelKey: `${P}.card.requests`, value: s.tries, unit: 'per_second' as const },
              {
                labelKey: `${P}.card.r5`,
                value: s.tries ? s.r5 / s.tries : 0,
                unit: 'ratio' as const,
                ...(s.r5 / Math.max(s.tries, 1e-9) >= 0.05
                  ? { severity: 'warning' as Severity }
                  : {}),
              },
              { labelKey: `${P}.card.p95`, value: s.p95, unit: 'seconds' as const },
              { labelKey: `${P}.card.connect`, value: s.connect, unit: 'seconds' as const },
            ],
      };
    }),
  };
  const tg = ctx.row.target as { kind?: string; host?: string };
  const cause = upstreamCause(u, servers, down, tg.kind === 'native' ? (tg.host ?? null) : null);
  const order = ['header', 'connect', 'response'];
  return [
    tiles,
    cards,
    {
      id: 'phases',
      title: `${P}.panels.whereTime`,
      kind: 'line',
      span: 1,
      layout: 'main',
      unit: 'seconds',
      state: phases.length ? 'ok' : 'empty',
      note: { key: `${P}.note.phases` },
      series: [...phases]
        .sort((a, b) => order.indexOf(a.labels.phase ?? '') - order.indexOf(b.labels.phase ?? ''))
        .map((r) => ({
          nameKey: `${P}.phase.${r.labels.phase}`,
          points: r.points,
          ...(r.labels.phase === 'connect' && down.length
            ? { severity: 'critical' as Severity }
            : {}),
        })),
    },
    cause,
    // Why it fails, from the page's own source with the page's shares (1.6.1).
    failuresPanel(failures(fails), ctx.range / 60, { id: 'failures', upstream: up }),
    { ...patternTable('urls', own, true), title: `${P}.panels.urlsToUpstream` },
    alerts,
  ];
}

function upstreamCause(
  u: UpRow | undefined,
  servers: ServerRow[],
  down: ServerRow[],
  host: string | null = null,
): CausePanel {
  const backend = u?.backends[0];
  // On a server (1.6), a local process's namespace is the host Nginx runs on.
  const ns = backend?.namespace || (backend?.kind ? host : null);
  const links: Link[] =
    backend && ns
      ? [
          {
            kind: 'workload',
            id: `${ns}/${backend.kind}/${backend.name}`,
            name: backend.name,
          },
        ]
      : [];
  let text: CausePanel['text'] = null;
  if (down.length) {
    const d = down[0]!;
    const kind =
      d.cause === 'upstream_refused' ? 'refuses' : d.timeout > d.failed ? 'timesOut' : 'fails';
    const who = dstName(d.dst) ?? backend?.name ?? null;
    text = {
      key: `${P}.why.server.${kind}${who ? '_backend' : ''}`,
      values: {
        server: d.server,
        since: d.since ? ago(d.since, Date.now()) : '—',
        of: servers.length,
        backend: who,
        retried: u?.retried === null || u?.retried === undefined ? 0 : pct(u.retried),
      },
    };
  } else if ((u?.r5 ?? 0) >= 0.01) {
    text = {
      key: `${P}.why.answers5xx`,
      values: { pct: pct(u!.r5), backend: backend?.name ?? u!.name },
    };
  } else if (u && u.p95 !== null && u.p95 > 1) {
    text = { key: `${P}.why.slow`, values: { p95: ms(u.p95), backend: backend?.name ?? u.name } };
  }
  return {
    id: 'cause',
    title: `${P}.panels.probableCause`,
    kind: 'cause',
    span: 1,
    layout: 'side',
    state: 'ok',
    text,
    caveat: { key: `${P}.why.caveat` },
    links,
  };
}

/** One client address's page (this hour and the last; addresses are kept 24 hours). */
export async function clientPage(ctx: PageContext): Promise<Panel[]> {
  const { site, rest: client } = splitItem(ctx.params?.client ?? '');
  const base = logSel(ctx);
  if (!base) return [await noLogs(ctx)];
  const C = `${base.owner},site=${q(site)},client=${q(client)}`;
  const [kinds, info, siteTotal, series] = await Promise.all([
    instant(
      ctx,
      `sum by (kind) (max by (kind, hour) (last_over_time(watchlog_nginx_client_requests_total{${C}}[1d])))`,
    ),
    instant(
      ctx,
      `max by (class, name, pattern, hour) (last_over_time(watchlog_nginx_client_info{${C}}[1d]))`,
    ),
    instant(ctx, `sum(increase(watchlog_nginx_requests_total{${base.owner},site=${q(site)}}[1d]))`),
    range(ctx, `sum by (kind) (rate(watchlog_nginx_client_requests_total{${C}}[5m]))`),
  ]);
  const total = kinds.reduce((s, k) => s + (k.points[0]?.[1] ?? 0), 0);
  const latest = [...info].sort((a, b) => Number(b.labels.hour) - Number(a.labels.hour))[0]?.labels;
  return [
    {
      id: 'facts',
      title: `${P}.panels.clientFacts`,
      kind: 'facts',
      span: 1,
      state: total ? 'ok' : 'empty',
      note: { key: `${P}.note.clientKept` },
      rows: [
        { labelKey: `${P}.fact.site`, value: site },
        {
          labelKey: `${P}.fact.class`,
          value: null,
          text: { key: `${P}.uaClass.${latest?.class ?? 'empty'}` },
        },
        ...(latest?.name ? [{ labelKey: `${P}.fact.crawler`, value: latest.name }] : []),
        { labelKey: `${P}.fact.mostlyAsks`, value: latest?.pattern ?? '—' },
        { labelKey: `${P}.fact.requests24h`, value: Math.round(total), unit: 'count' as const },
        {
          labelKey: `${P}.fact.shareOfSite`,
          value: v(siteTotal) ? total / v(siteTotal)! : null,
          unit: 'ratio' as const,
        },
      ],
    },
    {
      id: 'kinds',
      title: `${P}.panels.clientKinds`,
      kind: 'bars',
      span: 1,
      unit: 'count',
      state: kinds.length ? 'ok' : 'empty',
      items: [...kinds]
        .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
        .map((k) => ({
          label: k.labels.kind ?? '',
          value: Math.round(k.points[0]?.[1] ?? 0),
          ...((k.labels.kind ?? '').startsWith('5')
            ? { severity: 'critical' as Severity }
            : /^4|^40/.test(k.labels.kind ?? '')
              ? { severity: 'warning' as Severity }
              : {}),
        })),
    },
    {
      id: 'series',
      title: `${P}.panels.clientRequests`,
      kind: 'stack',
      span: 2,
      unit: 'per_second',
      state: series.length ? 'ok' : 'empty',
      series: series.map((s) => ({ name: s.labels.kind ?? '', points: s.points })),
    },
  ];
}

// ------------------------------------------------------------------------- findings

/**
 * The findings from the logs, cause first (the Overview's banner is the first): 5xx with
 * the upstream that sends them and its rollout; a server refusing connections; 504s on
 * one URL; clients giving up; worker_connections reached; one address sending a large
 * share; the cache hit share falling after a reload; a failed reload; and the setup hints.
 */
export async function logReasons(ctx: PageContext): Promise<Reason[]> {
  const sel = logSel({ ...ctx, params: {} });
  if (!sel) return [];
  const O = sel.owner;
  const req = `watchlog_nginx_requests_total{${O}}`;
  const [
    r5,
    ups,
    emerg,
    emergAt,
    drops,
    info,
    has,
    pats,
    c504,
    cacheNow,
    cacheBefore,
    reloadAt,
    clients,
    total,
  ] = await Promise.all([
    instant(
      ctx,
      `(sum(increase(watchlog_nginx_requests_total{${O},code=~"5.."}[5m])) or vector(0)) / (sum(increase(${req}[5m])) > 0)`,
    ),
    upstreamRows(ctx, sel),
    instant(
      ctx,
      `sum by (detail) (increase(watchlog_nginx_errors_total{${O},cause="emerg"}[30m]))`,
    ),
    instant(
      ctx,
      `max(timestamp(increase(watchlog_nginx_errors_total{${O},cause="emerg"}[1m]) > 0))`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_errors_total{${O},cause=~"worker_connections|too_many_open_files"}[5m])) * 60`,
    ),
    instant(
      ctx,
      `max by (log, path, state, format) (last_over_time(watchlog_nginx_log_info{${O}}[1h]))`,
    ),
    instant(ctx, `max by (var) (last_over_time(watchlog_nginx_format_has{${O}}[1h]))`),
    patternRows(ctx, sel),
    instant(
      ctx,
      `topk(1, sum by (site, pattern) (rate(watchlog_nginx_pattern_requests_total{${O},class="5xx"}[10m])) and on (site, pattern) (max by (site, pattern) (avg_over_time(watchlog_nginx_pattern_seconds{${O},quantile="0.95"}[10m])) > 30))`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_cache_total{${O},status="HIT"}[15m])) / (sum(rate(watchlog_nginx_cache_total{${O}}[15m])) > 0)`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_cache_total{${O},status="HIT"}[1h] offset 1h)) / (sum(rate(watchlog_nginx_cache_total{${O}}[1h] offset 1h)) > 0)`,
    ),
    instant(
      ctx,
      `max(timestamp(increase(watchlog_nginx_reloads_total{${O}}[2m]) > 0)) or max(timestamp(increase(watchlog_nginx_errors_total{${O},cause="reload"}[2m]) > 0))`,
    ),
    instant(
      ctx,
      `topk(6, sum by (site, client) (last_over_time(watchlog_nginx_client_requests_total{${O},hour="${Math.floor(ctx.now / 3_600_000)}"}[15m]))) / scalar(sum(last_over_time(watchlog_nginx_client_requests_total{${O},hour="${Math.floor(ctx.now / 3_600_000)}"}[15m])))`,
    ),
    instant(ctx, `sum(rate(${req}[15m]))`),
  ]);
  const out: Reason[] = [];
  const share = v(r5);
  if (share !== null && share >= 0.01) {
    const top = [...ups].sort((a, b) => b.rps * (b.r5 ?? 0) - a.rps * (a.r5 ?? 0))[0];
    const totalReq = v(total) ?? 0;
    const topShare =
      top && totalReq && share ? (top.rps * (top.r5 ?? 0)) / (totalReq * share) : null;
    const b = top?.backends[0];
    const named = top && (top.r5 ?? 0) > 0;
    // Its rollout is the reason only when the 5xx began after it: the last one before them.
    const past =
      named && top.rollouts?.length
        ? await pastRuns(
            ctx,
            `sum(increase(watchlog_nginx_upstream_requests_total{${O},upstream="${escapeLabelValue(top.name)}",class="5xx"}[1m]))`,
          )
        : [];
    const rollout = rolloutBefore(top, episodeStart(past[0]?.points ?? []));
    out.push({
      severity: share >= 0.05 ? 'critical' : 'warning',
      code: `nginx_log_5xx${named ? (rollout ? '_rollout' : '_upstream') : ''}`,
      facts: {
        pct: pct(share),
        upstream: top && (top.r5 ?? 0) > 0 ? top.name : null,
        upstreamPct: topShare === null ? null : pct(Math.min(1, topShare)),
        rollout: rollout ? ago(rollout, ctx.now) : null,
      },
      ...(b?.namespace
        ? {
            links: [
              { kind: 'workload' as const, id: `${b.namespace}/${b.kind}/${b.name}`, name: b.name },
            ],
          }
        : {}),
    });
  }
  for (const u of ups.filter((x) => x.servers > 0 && x.answering < x.servers).slice(0, 3)) {
    const servers = await serverRows(ctx, sel, u.name);
    const d = servers.find((s) => s.tries > 0 && s.ok + s.r5 === 0);
    if (!d) continue;
    const name = dstName(d.dst);
    const kind =
      d.cause === 'upstream_refused' ? 'refuses' : d.timeout > d.failed ? 'times_out' : 'fails';
    out.push({
      severity: u.answering === 0 ? 'critical' : 'warning',
      code: `${u.answering === 0 ? 'nginx_upstream_none' : `nginx_server_${kind}`}${name ? '_backend' : ''}`,
      facts: {
        upstream: u.name,
        server: d.server,
        backend: name,
        up: u.answering,
        of: u.servers,
      },
      ...(d.dst?.dst_namespace && d.dst.dst_workload_kind && d.dst.dst_workload
        ? {
            links: [
              {
                kind: 'workload' as const,
                id: `${d.dst.dst_namespace}/${d.dst.dst_workload_kind}/${d.dst.dst_workload}`,
                name: d.dst.dst_workload,
              },
            ],
          }
        : {}),
    });
  }
  const t504 = c504[0];
  if (t504 && (t504.points[0]?.[1] ?? 0) > 0) {
    const p = pats.find((x) => x.site === t504.labels.site && x.pattern === t504.labels.pattern);
    out.push({
      severity: 'warning',
      code: p?.p95 ? 'nginx_504_url' : 'nginx_504_url_plain',
      facts: { pattern: t504.labels.pattern ?? '', seconds: p?.p95 ? round(p.p95, 0) : null },
    });
  }
  const gave = pats
    .filter((p) => p.pattern !== 'other' && (p.r499 ?? 0) >= 0.02 && p.rps * (p.r499 ?? 0) >= 0.05)
    .sort((a, b) => b.rps * (b.r499 ?? 0) - a.rps * (a.r499 ?? 0))[0];
  if (gave)
    out.push({
      severity: 'warning',
      code: gave.p95 === null ? 'nginx_clients_give_up_plain' : 'nginx_clients_give_up',
      facts: {
        pattern: gave.pattern,
        pct: pct(gave.r499),
        p95: gave.p95 === null ? null : ms(gave.p95),
      },
    });
  const dr = v(drops);
  if (dr !== null && dr >= 1)
    out.push({
      severity: 'warning',
      code: 'nginx_worker_connections',
      facts: { n: Math.round(dr) },
    });
  // This server's own requests (loopback, its addresses) are never "one address" (1.6.1).
  const own = await ownAddressMatcher(ctx);
  const c = [...clients]
    .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
    .find((x) => !own(x.labels.client ?? ''));
  if (c && (v(total) ?? 0) > 1) {
    // Its share of this hour's requests from the busiest addresses.
    const s = c.points[0]?.[1] ?? 0;
    if (s >= 0.25)
      out.push({
        severity: 'info',
        code: 'nginx_one_address',
        facts: { pct: pct(s), address: c.labels.client ?? '' },
      });
  }
  const hn = v(cacheNow);
  const hb = v(cacheBefore);
  if (hn !== null && hb !== null && hb >= 0.3 && hn < hb / 2) {
    const at = v(reloadAt);
    const recent = at && at * 1000 > ctx.now - 3 * 3600_000 ? at : null;
    out.push({
      severity: 'warning',
      code: recent ? 'nginx_cache_drop_reload' : 'nginx_cache_drop',
      facts: { before: pct(hb), now: pct(hn), reload: recent ? ago(recent, ctx.now) : null },
    });
  }
  const em = emerg.reduce((s, x) => s + (x.points[0]?.[1] ?? 0), 0);
  if (em >= 1)
    out.push({
      severity: 'critical',
      code: 'nginx_reload_failed',
      facts: {
        detail:
          emerg.sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))[0]?.labels
            .detail ?? 'other',
        when: v(emergAt) ? ago(v(emergAt)!, ctx.now) : null,
      },
    });
  // Setup hints: what isn't read, and what a missing variable hides. While the log gives no
  // request, the page's requests and latency come from eBPF and its "not read" block says why.
  if (!(v(total) ?? 0)) return out;
  // Requests come from the log here, so the entry it is read by says what the log has.
  const isAccess = (i: QuerySeries) => i.labels.log === 'access' || i.labels.log === 'both';
  const access =
    info.find((i) => isAccess(i) && i.labels.state === 'reading') ?? info.find(isAccess);
  if (access && access.labels.state !== 'reading')
    out.push({
      severity: 'info',
      code: `nginx_log_${access.labels.state}`,
      facts: { path: access.labels.path ?? null },
    });
  else if (access?.labels.format === 'unknown')
    out.push({ severity: 'info', code: 'nginx_log_format_unknown', facts: {} });
  else if (access && !(byLabel(has, 'var').get('request_time') ?? 0))
    out.push({ severity: 'info', code: 'nginx_log_no_times', facts: {} });
  return out;
}

export type { QuerySeries };
