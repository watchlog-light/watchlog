// SPDX-License-Identifier: AGPL-3.0-only
// Nginx from its logs (1.5, ADR-251): the Errors, Latency, Clients, Cache, Connections and
// workers, TLS and Connection tabs. Shared helpers are in nginx-logs.ts.
import { sql } from 'kysely';
import { instant, pointsOf, range, valueOf, peaks } from './query.js';
import {
  byLabel,
  hasRequests,
  itemLink,
  logSel,
  ms,
  noLogs,
  patternId,
  patternRows,
  pct,
  q,
  quantileExpr,
  RATE,
  v,
} from './nginx-logs.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import { ownAddressMatcher } from './nginx-clients.js';
import type { Panel, PageContext, Severity, StatPanel, TablePanel } from './types.js';

const P = 'integrations.nginx.logs';

const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

/** What each error-log cause means, for the table's last column (i18n keys). */
export const CAUSES = [
  'upstream_refused',
  'upstream_unreachable',
  'upstream_timeout',
  'upstream_reset',
  'no_live_upstreams',
  'upstream_closed',
  'upstream_big_header',
  'worker_connections',
  'too_many_open_files',
  'limit_req',
  'limit_conn',
  'body_too_large',
  'ssl_handshake',
  'emerg',
  'alert',
] as const;
export const CAUSE_SEVERITY: Record<string, Severity> = {
  upstream_refused: 'critical',
  upstream_unreachable: 'critical',
  no_live_upstreams: 'critical',
  upstream_timeout: 'critical',
  worker_connections: 'critical',
  too_many_open_files: 'critical',
  emerg: 'critical',
  upstream_reset: 'warning',
  upstream_closed: 'warning',
  upstream_big_header: 'warning',
  limit_req: 'warning',
  limit_conn: 'warning',
  ssl_handshake: 'warning',
  alert: 'warning',
  body_too_large: 'info',
};

/** The Errors tab (the design NginxErrors). */
export async function errorsTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const L = sel.L;
  const O = sel.owner;
  const code = (c: string) => `sum(rate(watchlog_nginx_requests_total{${L},code=${q(c)}}[15m]))`;
  const H = `hour="${Math.floor(ctx.now / 3_600_000)}"`;
  const [
    c502,
    c504,
    c499,
    c429,
    c404,
    c503,
    limited,
    scanners404,
    drops,
    byCode,
    causes,
    first,
    patterns,
  ] = await Promise.all([
    instant(ctx, code('502')),
    instant(ctx, code('504')),
    instant(ctx, code('499')),
    instant(ctx, code('429')),
    instant(ctx, code('404')),
    instant(ctx, code('503')),
    instant(ctx, `sum(rate(watchlog_nginx_errors_total{${O},cause=~"limit_req|limit_conn"}[15m]))`),
    instant(
      ctx,
      // The share of this hour's 404s sent to addresses that mostly get 404 or 403: counts,
      // not rates (an address's counters restart when it re-enters the busiest 50).
      `sum(last_over_time(watchlog_nginx_client_requests_total{${L},kind="404",${H}}[15m]) and on (site, client) (sum by (site, client) (last_over_time(watchlog_nginx_client_requests_total{${L},kind=~"404|403",${H}}[15m])) / sum by (site, client) (last_over_time(watchlog_nginx_client_requests_total{${L},${H}}[15m])) > 0.8)) / sum(last_over_time(watchlog_nginx_client_requests_total{${L},kind="404",${H}}[15m]))`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_errors_total{${O},cause=~"worker_connections|too_many_open_files"}[15m])) * 60`,
    ),
    range(
      ctx,
      `sum by (code) (rate(watchlog_nginx_requests_total{${L},code=~"5..|499|429|404"}[${RATE}]))`,
    ),
    instant(
      ctx,
      `sum by (cause, site, upstream, server, zone, detail) (increase(watchlog_nginx_errors_total{${O}${sel.site ? `,site=${q(sel.site)}` : ''}}[${ctx.range}s])) > 0`,
    ),
    // When each cause was first seen in the range: the first step its count rose.
    instant(
      ctx,
      `min by (cause) (min_over_time((timestamp(increase(watchlog_nginx_errors_total{${O}}[5m]) > 0))[${ctx.range}s:5m]))`,
    ),
    patternRows(ctx, sel),
  ]);
  // Requests by status code over the range: counts, the same as a count of the file.
  const totals = await instant(
    ctx,
    `sort_desc(sum by (code) (increase(watchlog_nginx_requests_total{${L}}[${ctx.range}s])) > 0)`,
  );
  const val = (r: QuerySeries[]) => v(r) ?? 0;
  const rateLimited = val(c429) > 0 ? val(c429) : val(limited);
  // The pattern with the most 499s, and its p95 against its 499s over the range.
  const top499 = [...patterns]
    .filter((p) => (p.r499 ?? 0) > 0 && p.pattern !== 'other')
    .sort((a, b) => b.rps * (b.r499 ?? 0) - a.rps * (a.r499 ?? 0))[0];
  const [r499Series, p95Series] = top499
    ? await Promise.all([
        peaks(
          ctx,
          `sum(rate(watchlog_nginx_pattern_requests_total{${L},site=${q(top499.site)},pattern=${q(top499.pattern)},class="499"}[${RATE}]))`,
        ),
        peaks(
          ctx,
          `max(watchlog_nginx_pattern_seconds{${L},site=${q(top499.site)},pattern=${q(top499.pattern)},quantile="0.95"})`,
        ),
      ])
    : [[], []];
  const minutes = ctx.range / 60;
  const firstM = byLabel(first, 'cause');
  const seen = new Set(causes.map((c) => c.labels.cause ?? ''));
  const tiles: StatPanel = {
    id: 'codes',
    title: `${P}.panels.errorTiles`,
    kind: 'stat',
    span: 2,
    state: 'ok',
    tiles: [
      {
        id: '502',
        labelKey: `${P}.tile.c502`,
        value: val(c502),
        unit: 'per_second',
        sub: { key: `${P}.tile.badGateway` },
        ...(val(c502) > 0 ? { severity: 'critical' as Severity } : {}),
      },
      {
        id: '504',
        labelKey: `${P}.tile.c504`,
        value: val(c504),
        unit: 'per_second',
        sub: { key: `${P}.tile.gatewayTimeout` },
        ...(val(c504) > 0 ? { severity: 'critical' as Severity } : {}),
      },
      {
        id: '499',
        labelKey: `${P}.tile.c499`,
        value: val(c499),
        unit: 'per_second',
        sub: { key: `${P}.tile.gaveUp` },
        ...(val(c499) > 0 ? { severity: 'warning' as Severity } : {}),
      },
      {
        id: 'limited',
        labelKey: val(c429) > 0 ? `${P}.tile.c429` : `${P}.tile.limited`,
        value: rateLimited,
        unit: 'per_second',
        sub:
          val(c429) > 0 || val(limited) === 0
            ? { key: `${P}.tile.rateLimited` }
            : { key: `${P}.tile.limitedAs503`, values: { n: round(val(c503), 1) } },
      },
      {
        id: '404',
        labelKey: `${P}.tile.c404`,
        value: val(c404),
        unit: 'per_second',
        sub: {
          key: `${P}.tile.fromScanners`,
          values: { n: round(val(c404) * Math.min(1, val(scanners404)), 1) },
        },
      },
      {
        id: 'dropped',
        labelKey: `${P}.tile.droppedConnections`,
        value: round(val(drops), 0),
        unit: 'count',
        sub: { key: `${P}.tile.aMinute` },
        ...(val(drops) > 0 ? { severity: 'warning' as Severity } : {}),
      },
    ],
  };
  const why: TablePanel = {
    id: 'why',
    title: `${P}.panels.why`,
    kind: 'table',
    span: 2,
    state: causes.length ? 'ok' : 'empty',
    note: { key: `${P}.note.errorLog` },
    columns: [
      `${P}.col.cause`,
      `${P}.col.perMinute`,
      `${P}.col.site`,
      `${P}.col.upstreamServer`,
      `${P}.col.firstSeen`,
      `${P}.col.means`,
    ],
    clock: [4],
    rows: [...causes]
      .filter((c) => (CAUSES as readonly string[]).includes(c.labels.cause ?? ''))
      .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
      .slice(0, 12)
      .map((c) => {
        const l = c.labels;
        const n = c.points[0]?.[1] ?? 0;
        return {
          cells: [
            `${P}.cause.${l.cause}`,
            round(n / minutes, n / minutes < 10 ? 1 : 0),
            l.site || '—',
            [l.upstream, l.server].filter(Boolean).join(' · ') || (l.zone ? `zone ${l.zone}` : '—'),
            firstM.get(l.cause ?? '') ?? null,
            `${P}.means.${l.cause}${l.detail ? `_${l.detail}` : ''}`,
          ],
          severity: CAUSE_SEVERITY[l.cause ?? ''] ?? 'warning',
          ...(l.upstream ? { link: itemLink('upstream', l.upstream) } : {}),
        };
      }),
  };
  const watched = CAUSES.filter((c) => !seen.has(c));
  why.note = {
    key: `${P}.note.errorLogWatched`,
    values: { never: watched.length },
  };
  const errs = patterns
    .filter((p) => p.pattern !== 'other' && ((p.r5 ?? 0) > 0 || (p.r499 ?? 0) > 0))
    .map((p) => ({ p, errs: p.rps * ((p.r5 ?? 0) + (p.r499 ?? 0)) }))
    .sort((a, b) => b.errs - a.errs);
  return [
    tiles,
    {
      id: 'byCode',
      title: `${P}.panels.errorsByCode`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: byCode.length ? 'ok' : 'empty',
      zeroKey: `${P}.zero.noErrors`,
      series: byCode
        .sort((a, b) => (a.labels.code ?? '').localeCompare(b.labels.code ?? ''))
        .map((r) => ({
          name: r.labels.code ?? '',
          points: r.points,
          ...((r.labels.code ?? '').startsWith('5') ? { severity: 'critical' as Severity } : {}),
        })),
    },
    {
      id: 'gaveUp',
      title: `${P}.panels.gaveUpVsLatency`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: top499 ? 'ok' : 'empty',
      ...(top499
        ? { note: { key: `${P}.note.onPattern`, values: { pattern: top499.pattern } } }
        : {}),
      zeroKey: `${P}.zero.no499`,
      series: [
        { nameKey: `${P}.series.p95`, points: pointsOf(p95Series[0]), severity: 'warning' },
        { nameKey: `${P}.series.r499`, points: pointsOf(r499Series[0]) },
      ],
    },
    {
      id: 'totals',
      title: `${P}.panels.codesInRange`,
      kind: 'bars',
      span: 2,
      unit: 'count',
      state: totals.length ? 'ok' : 'empty',
      items: totals.map((r) => ({
        label: r.labels.code ?? '',
        value: Math.round(r.points[0]?.[1] ?? 0),
        ...((r.labels.code ?? '').startsWith('5')
          ? { severity: 'critical' as Severity }
          : r.labels.code === '499'
            ? { severity: 'warning' as Severity }
            : {}),
      })),
    },
    why,
    {
      id: 'urls',
      title: `${P}.panels.urlsErrors`,
      kind: 'table',
      span: 2,
      state: errs.length ? 'ok' : 'empty',
      columns: [
        `${P}.col.pattern`,
        `${P}.col.site`,
        `${P}.col.errorsPerSecond`,
        `${P}.col.mostly`,
        `${P}.col.shareOfIts`,
        `${P}.col.upstream`,
      ],
      rows: errs.slice(0, 10).map(({ p, errs: e }) => ({
        cells: [
          p.pattern,
          p.site,
          round(e, e < 10 ? 1 : 0),
          (p.r5 ?? 0) >= (p.r499 ?? 0) ? '5xx' : '499',
          `${pct((p.r5 ?? 0) + (p.r499 ?? 0))}%`,
          p.upstream ?? '—',
        ],
        severity: ((p.r5 ?? 0) >= 0.05 ? 'critical' : 'warning') as Severity,
        link: itemLink('pattern', patternId(p), p.pattern),
      })),
    },
  ];
}

/** The Latency tab: the distribution, percentiles, where the time goes, the slowest. */
export async function latencyTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const L = sel.L;
  const O = sel.owner;
  const has =
    valueOf(
      await instant(
        ctx,
        `max(last_over_time(watchlog_nginx_format_has{${O},var="request_time"}[1h]))`,
      ),
    ) ?? 0;
  if (!has)
    return [
      {
        id: 'needsTimes',
        title: `${P}.panels.latency`,
        kind: 'facts',
        span: 2,
        state: 'needs_permission',
        missing: { key: `${P}.missing.requestTime` },
        rows: [],
      },
    ];
  const B = `watchlog_nginx_request_seconds_bucket{${L}}`;
  const [buckets, p50, p95, p99, phases, ups, pats] = await Promise.all([
    instant(ctx, `sum by (le) (increase(${B}[${ctx.range}s]))`),
    peaks(ctx, quantileExpr(0.5, B)),
    peaks(ctx, quantileExpr(0.95, B)),
    peaks(ctx, quantileExpr(0.99, B)),
    range(
      ctx,
      `sum by (phase) (rate(watchlog_nginx_upstream_phase_seconds_sum{${O}}[${RATE}])) / (sum by (phase) (rate(watchlog_nginx_upstream_phase_seconds_count{${O}}[${RATE}])) > 0)`,
    ),
    instant(
      ctx,
      `sort_desc(${quantileExpr(0.95, `watchlog_nginx_upstream_seconds_bucket{${O}}`, 'upstream', '15m')})`,
    ),
    patternRows(ctx, sel),
  ]);
  const sorted = [...buckets]
    .map((b) => ({
      le: b.labels.le === '+Inf' ? Infinity : Number(b.labels.le),
      n: b.points[0]?.[1] ?? 0,
    }))
    .sort((a, b) => a.le - b.le);
  const total = sorted.at(-1)?.n ?? 0;
  const hist = sorted.map((b, i) => {
    const count = Math.max(0, b.n - (i ? sorted[i - 1]!.n : 0));
    return {
      label: b.le === Infinity ? `> ${ms(sorted[i - 1]?.le ?? 60)}` : `≤ ${ms(b.le)}`,
      share: total ? count / total : 0,
      count: Math.round(count),
    };
  });
  const phaseOrder = ['connect', 'header', 'response'];
  return [
    {
      id: 'hist',
      title: `${P}.panels.requestTime`,
      kind: 'hist',
      span: 1,
      state: total ? 'ok' : 'empty',
      buckets: hist,
    },
    {
      id: 'percentiles',
      title: `${P}.panels.latency`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95.length ? 'ok' : 'empty',
      series: [
        { nameKey: `${P}.series.p50`, points: pointsOf(p50[0]) },
        { nameKey: `${P}.series.p95`, points: pointsOf(p95[0]), severity: 'warning' },
        { nameKey: `${P}.series.p99`, points: pointsOf(p99[0]), severity: 'critical' },
      ],
    },
    {
      id: 'phases',
      title: `${P}.panels.whereTime`,
      kind: 'line',
      span: 2,
      unit: 'seconds',
      state: phases.length ? 'ok' : 'empty',
      note: { key: `${P}.note.phases` },
      series: [...phases]
        .sort(
          (a, b) =>
            phaseOrder.indexOf(a.labels.phase ?? '') - phaseOrder.indexOf(b.labels.phase ?? ''),
        )
        .map((r) => ({ nameKey: `${P}.phase.${r.labels.phase}`, points: r.points })),
    },
    {
      id: 'slowUrls',
      title: `${P}.panels.slowest`,
      kind: 'table',
      span: 1,
      state: pats.length ? 'ok' : 'empty',
      note: { key: `${P}.note.p95Pattern` },
      columns: [`${P}.col.pattern`, `${P}.col.p95`, `${P}.col.inBackend`],
      rows: pats
        .filter((p) => p.p95 !== null && p.pattern !== 'other')
        .sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0))
        .slice(0, 8)
        .map((p) => ({
          cells: [p.pattern, ms(p.p95!), p.inBackend === null ? '—' : `${pct(p.inBackend)}%`],
          ...((p.p95 ?? 0) > 1 ? { severity: 'warning' as Severity } : {}),
          link: itemLink('pattern', patternId(p), p.pattern),
        })),
    },
    {
      id: 'slowUpstreams',
      title: `${P}.panels.slowUpstreams`,
      kind: 'bars',
      span: 1,
      unit: 'seconds',
      state: ups.length ? 'ok' : 'empty',
      items: ups
        .filter((u) => Number.isFinite(u.points[0]?.[1] ?? NaN))
        .slice(0, 8)
        .map((u) => ({ label: u.labels.upstream ?? '', value: u.points[0]?.[1] ?? 0 })),
    },
  ];
}

/** The org's client address setting (Settings → General → Client addresses (Nginx), 1.5). */
async function clientSetting(ctx: PageContext): Promise<'on' | 'shorten' | 'off'> {
  try {
    const r = await sql<{
      s: string;
    }>`select nginx_client_addresses as s from orgs where id = (select org_id from clusters where id = ${ctx.row.cluster_id})`.execute(
      ctx.db,
    );
    const s = r.rows[0]?.s;
    return s === 'shorten' || s === 'off' ? s : 'on';
  } catch {
    return 'on';
  }
}

const CLASS_ORDER = ['browser', 'mobile_app', 'crawler', 'script', 'monitoring', 'empty'];

/** The Clients tab (the design NginxClients, top half). */
export async function clientsTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel || !(await hasRequests(ctx, sel))) return [await noLogs(ctx)];
  const L = sel.L;
  const hourNow = Math.floor(ctx.now / 1000 / 3600);
  const H = `hour=~"${hourNow}|${hourNow - 1}"`;
  const [setting, total, seen, byClass, crawlers, clients, info, tls] = await Promise.all([
    clientSetting(ctx),
    instant(ctx, `sum(rate(watchlog_nginx_requests_total{${L}}[15m]))`),
    instant(ctx, `sum(last_over_time(watchlog_nginx_clients_seen{${L},hour="${hourNow}"}[15m]))`),
    instant(ctx, `sum by (class) (rate(watchlog_nginx_ua_requests_total{${L}}[1h]))`),
    instant(
      ctx,
      `topk(3, sum by (name) (rate(watchlog_nginx_ua_requests_total{${L},class="crawler"}[1h])))`,
    ),
    instant(
      ctx,
      `sum by (site, client, kind) (last_over_time(watchlog_nginx_client_requests_total{${L},${H}}[15m]))`,
    ),
    instant(
      ctx,
      `max by (site, client, class, name, pattern) (last_over_time(watchlog_nginx_client_info{${L},${H}}[15m]))`,
    ),
    instant(ctx, `sum by (protocol) (rate(watchlog_nginx_tls_requests_total{${L}}[1h]))`),
  ]);
  // Per address: this hour's (and the last hour's) requests, by kind.
  const per = new Map<
    string,
    { site: string; client: string; n: number; kinds: Map<string, number> }
  >();
  for (const r of clients) {
    const k = `${r.labels.site}\u0000${r.labels.client}`;
    const e = per.get(k) ?? {
      site: r.labels.site ?? '',
      client: r.labels.client ?? '',
      n: 0,
      kinds: new Map(),
    };
    const n = r.points[0]?.[1] ?? 0;
    e.n += n;
    e.kinds.set(r.labels.kind ?? '', (e.kinds.get(r.labels.kind ?? '') ?? 0) + n);
    per.set(k, e);
  }
  const infoM = new Map(info.map((i) => [`${i.labels.site}\u0000${i.labels.client}`, i.labels]));
  const all = [...per.values()].sort((a, b) => b.n - a.n);
  const sumAll = all.reduce((s, e) => s + e.n, 0);
  const tot = v(total) ?? 0;
  const classTotal = byClass.reduce((s, r) => s + (r.points[0]?.[1] ?? 0), 0);
  const classM = byLabel(byClass, 'class');
  const share = (k: string) => (classTotal ? (classM.get(k) ?? 0) / classTotal : null);
  const scanners = all.filter(
    (e) => e.n >= 10 && ((e.kinds.get('404') ?? 0) + (e.kinds.get('403') ?? 0)) / e.n >= 0.8,
  );
  const limited = all.filter((e) => (e.kinds.get('429') ?? 0) > 0);
  const tlsTotal = tls.reduce((s, r) => s + (r.points[0]?.[1] ?? 0), 0);
  const tlsTop = [...tls].sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))[0];
  // The busiest address's share of every request this period: its count over the
  // tracked total (the hour so far).
  // This server's own addresses (loopback, its interfaces) are "this server", not "one
  // address" (1.6.1).
  const own = await ownAddressMatcher(ctx);
  const busiest = all.find((e) => !own(e.client));
  const busiestShare = busiest && sumAll ? busiest.n / Math.max(sumAll, busiest.n) : null;
  const off = setting === 'off';
  const panels: Panel[] = [
    {
      id: 'tiles',
      title: `${P}.panels.clientTiles`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        {
          id: 'requests',
          labelKey: `${P}.tile.requests`,
          value: tot,
          unit: 'per_second',
          ...(v(seen) !== null
            ? { sub: { key: `${P}.tile.fromAddresses`, values: { n: Math.round(v(seen)!) } } }
            : {}),
        },
        {
          id: 'busiest',
          labelKey: `${P}.tile.busiest`,
          value: off ? null : busiestShare,
          unit: 'ratio',
          sub: off
            ? { key: `${P}.tile.addressesOff` }
            : { key: `${P}.tile.ofAll`, values: { addr: busiest?.client ?? '—' } },
          ...(busiestShare !== null && busiestShare >= 0.25
            ? { severity: 'warning' as Severity }
            : {}),
        },
        {
          id: 'crawlers',
          labelKey: `${P}.tile.crawlers`,
          value: share('crawler'),
          unit: 'ratio',
          sub: {
            key: `${P}.tile.crawlerNames`,
            values: {
              names:
                crawlers
                  .map((c) => c.labels.name || '—')
                  .filter((n) => n !== 'other')
                  .join(', ') || '—',
            },
          },
        },
        {
          id: 'scanners',
          labelKey: `${P}.tile.scanners`,
          value: off ? null : scanners.length,
          unit: 'count',
          sub: { key: `${P}.tile.scannersSub` },
          ...(scanners.length ? { severity: 'warning' as Severity } : {}),
        },
        {
          id: 'limited',
          labelKey: `${P}.tile.rateLimitedAddresses`,
          value: off ? null : limited.length,
          unit: 'count',
          sub: { key: `${P}.tile.got429` },
        },
        {
          id: 'tls',
          labelKey: `${P}.tile.tls`,
          value: tlsTop && tlsTotal ? (tlsTop.points[0]?.[1] ?? 0) / tlsTotal : null,
          unit: 'ratio',
          sub: tlsTop
            ? { key: `${P}.tile.tlsTop`, values: { proto: tlsTop.labels.protocol ?? '' } }
            : { key: `${P}.tile.noTls` },
        },
      ],
    },
  ];
  const note = (e: (typeof all)[number]) => {
    const s404 = ((e.kinds.get('404') ?? 0) + (e.kinds.get('403') ?? 0)) / e.n;
    if (e.n >= 10 && s404 >= 0.8) return { key: `${P}.client.scanner`, sev: 'warning' as Severity };
    if ((e.kinds.get('429') ?? 0) / e.n >= 0.2)
      return { key: `${P}.client.rateLimited`, sev: 'warning' as Severity };
    if (sumAll && e.n / sumAll >= 0.25)
      return { key: `${P}.client.heavy`, sev: 'warning' as Severity };
    return null;
  };
  panels.push({
    id: 'busiest',
    title: `${P}.panels.busiestAddresses`,
    kind: 'table',
    span: 1,
    layout: 'main',
    state: all.length ? 'ok' : 'empty',
    note: {
      key: off
        ? `${P}.missing.clientsOff`
        : setting === 'shorten'
          ? `${P}.note.clientsShort`
          : `${P}.note.clients`,
    },
    columns: [
      `${P}.col.address`,
      `${P}.col.class`,
      `${P}.col.requestsHour`,
      `${P}.col.share`,
      `${P}.col.errors`,
      `${P}.col.mostlyAsks`,
      `${P}.col.note`,
    ],
    rows: all.slice(0, 50).map((e) => {
      const i = infoM.get(`${e.site}\u0000${e.client}`);
      const errN = [...e.kinds.entries()]
        .filter(([k]) => k !== '2xx' && k !== '3xx')
        .reduce((s, [, n]) => s + n, 0);
      const worst = [...e.kinds.entries()]
        .filter(([k]) => k !== '2xx' && k !== '3xx')
        .sort((a, b) => b[1] - a[1])[0];
      const n = note(e);
      return {
        cells: [
          own(e.client) ? `${e.client} (this server)` : e.client,
          i ? `${P}.uaClass.${i.class}${i.name && i.name !== 'other' ? `|${i.name}` : ''}` : '—',
          Math.round(e.n),
          sumAll ? `${pct(e.n / sumAll)}%` : null,
          errN ? `${pct(errN / e.n)}%${worst ? ` ${worst[0]}` : ''}` : '0%',
          i?.pattern ?? '—',
          n ? n.key : '',
        ],
        ...(n ? { severity: n.sev } : {}),
        link: itemLink('client', `${e.site} ${e.client}`, e.client),
      };
    }),
  });
  panels.push({
    id: 'classes',
    title: `${P}.panels.whoSends`,
    kind: 'bars',
    span: 1,
    layout: 'side',
    unit: 'ratio',
    state: classTotal ? 'ok' : 'empty',
    note: { key: `${P}.note.uaClasses` },
    items: CLASS_ORDER.filter((c) => (classM.get(c) ?? 0) > 0).map((c) => ({
      label: `${P}.uaClasses.${c}`,
      value: classTotal ? (classM.get(c) ?? 0) / classTotal : 0,
    })),
  });
  return panels;
}

/** Whether there's a cache to show (the Cache tab only then). */
export async function hasCache(ctx: PageContext): Promise<boolean> {
  const sel = logSel(ctx);
  if (!sel) return false;
  return (
    (valueOf(await instant(ctx, `sum(increase(watchlog_nginx_cache_total{${sel.owner}}[1d]))`)) ??
      0) > 0
  );
}

/** The Cache tab: hit share over time, by status, by site and URL pattern. */
export async function cacheTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel) return [await noLogs(ctx)];
  const L = sel.L;
  const C = `watchlog_nginx_cache_total{${L}}`;
  const [hit, hitUsual, byStatus, hitSeries, sites, pats, zones] = await Promise.all([
    instant(
      ctx,
      `sum(rate(watchlog_nginx_cache_total{${L},status="HIT"}[15m])) / (sum(rate(${C}[15m])) > 0)`,
    ),
    instant(
      ctx,
      `sum(rate(watchlog_nginx_cache_total{${L},status="HIT"}[1d] offset 1h)) / (sum(rate(${C}[1d] offset 1h)) > 0)`,
    ),
    range(ctx, `sum by (status) (rate(${C}[${RATE}]))`),
    range(
      ctx,
      `sum(rate(watchlog_nginx_cache_total{${L},status="HIT"}[5m])) / (sum(rate(${C}[5m])) > 0)`,
    ),
    instant(ctx, `sum by (site, status) (rate(${C}[1h]))`),
    instant(
      ctx,
      `sum by (site, pattern, status) (rate(watchlog_nginx_pattern_cache_total{${L}}[1h]))`,
    ),
    instant(
      ctx,
      `max by (zone) (last_over_time(watchlog_nginx_cache_zone_max_bytes{${sel.owner}}[1h]))`,
    ),
  ]);
  const group = (rows: QuerySeries[], key: (l: Record<string, string>) => string) => {
    const m = new Map<string, { total: number; s: Map<string, number> }>();
    for (const r of rows) {
      const k = key(r.labels);
      const e = m.get(k) ?? { total: 0, s: new Map() };
      const n = r.points[0]?.[1] ?? 0;
      e.total += n;
      e.s.set(r.labels.status ?? '', n);
      m.set(k, e);
    }
    return [...m.entries()].sort((a, b) => b[1].total - a[1].total);
  };
  const cols = ['HIT', 'MISS', 'EXPIRED', 'STALE', 'UPDATING', 'BYPASS'];
  const row = (e: { total: number; s: Map<string, number> }) =>
    cols.map((c) => (e.total ? `${pct((e.s.get(c) ?? 0) / e.total)}%` : '—'));
  const h = v(hit);
  const hu = v(hitUsual);
  return [
    {
      id: 'tiles',
      title: `${P}.panels.cacheTiles`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        {
          id: 'hit',
          labelKey: `${P}.tile.hitShare`,
          value: h,
          unit: 'ratio',
          ...(hu !== null ? { sub: { key: `${P}.tile.usualDay`, values: { pct: pct(hu) } } } : {}),
          ...(h !== null && hu !== null && h < hu / 2 ? { severity: 'warning' as Severity } : {}),
        },
        ...zones.map((z) => ({
          id: `zone-${z.labels.zone}`,
          labelKey: `${P}.tile.cacheZone`,
          value: z.points[0]?.[1] ?? null,
          unit: 'bytes' as const,
          sub: { key: `${P}.tile.zoneMax`, values: { zone: z.labels.zone ?? '' } },
        })),
      ],
    },
    {
      id: 'hitShare',
      title: `${P}.panels.hitShare`,
      kind: 'line',
      span: 1,
      unit: 'ratio',
      state: hitSeries.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.series.hit`, points: pointsOf(hitSeries[0]) }],
    },
    {
      id: 'byStatus',
      title: `${P}.panels.cacheByStatus`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: byStatus.length ? 'ok' : 'empty',
      series: byStatus.map((r) => ({ name: r.labels.status ?? '', points: r.points })),
    },
    {
      id: 'sites',
      title: `${P}.panels.cacheBySite`,
      kind: 'table',
      span: 2,
      state: sites.length ? 'ok' : 'empty',
      columns: [`${P}.col.site`, ...cols.map((c) => `${P}.cache.${c}`)],
      rows: group(sites, (l) => l.site ?? '').map(([k, e]) => ({
        cells: [k, ...row(e)],
        link: itemLink('site', k),
      })),
    },
    {
      id: 'urls',
      title: `${P}.panels.cacheByUrl`,
      kind: 'table',
      span: 2,
      state: pats.length ? 'ok' : 'empty',
      note: { key: `${P}.note.cacheTop` },
      columns: [`${P}.col.pattern`, ...cols.map((c) => `${P}.cache.${c}`)],
      rows: group(pats, (l) => `${l.site} ${l.pattern}`)
        .slice(0, 20)
        .map(([k, e]) => ({
          cells: [k.slice(k.indexOf(' ') + 1), ...row(e)],
          link: itemLink('pattern', k, k.slice(k.indexOf(' ') + 1)),
        })),
    },
  ];
}

/** Connections and workers: stub_status, worker_connections and open files, processes. */
export async function workersTab(ctx: PageContext, stubPanels: Panel[]): Promise<Panel[]> {
  const sel = logSel(ctx);
  const O = sel?.owner;
  if (!O) return stubPanels;
  const s = `service="${ctx.row.id.replace(/"/g, '')}"`;
  const [
    active,
    wc,
    wp,
    files,
    limit,
    workers,
    cpu,
    mem,
    reloads,
    restarts,
    old,
    reloadLines,
    emerg,
  ] = await Promise.all([
    instant(ctx, `sum(watchlog_nginx_connections_active{${s}})`),
    instant(ctx, `max(last_over_time(watchlog_nginx_worker_connections{${O}}[1h]))`),
    instant(ctx, `max(last_over_time(watchlog_nginx_worker_processes{${O}}[1h]))`),
    instant(ctx, `max(last_over_time(watchlog_nginx_open_files{${O}}[10m]))`),
    instant(ctx, `max(last_over_time(watchlog_nginx_open_files_limit{${O}}[1h]))`),
    range(ctx, `sum by (state) (watchlog_nginx_workers{${O}})`),
    range(ctx, `sum(rate(watchlog_nginx_cpu_seconds_total{${O}}[${RATE}]))`),
    range(ctx, `sum(watchlog_nginx_memory_bytes{${O}})`),
    instant(ctx, `sum(increase(watchlog_nginx_reloads_total{${O}}[${ctx.range}s]))`),
    instant(
      ctx,
      `count(changes(watchlog_nginx_master_start_time_seconds{${O}}[${ctx.range}s]) > 0)`,
    ),
    instant(ctx, `max(watchlog_nginx_old_workers_seconds{${O}})`),
    // Reloads from the error log, as events on a timeline.
    range(ctx, `sum(increase(watchlog_nginx_errors_total{${O},cause="reload"}[5m]))`),
    range(ctx, `sum(increase(watchlog_nginx_errors_total{${O},cause="emerg"}[5m]))`),
  ]);
  const wcap = v(wc) !== null && v(wp) !== null ? (v(wc) ?? 0) * (v(wp) ?? 0) : null;
  const events: {
    at: number;
    text: { key: string; values?: Record<string, string | number | null> };
    sourceKey: string;
    severity?: Severity;
  }[] = [];
  for (const p of pointsOf(reloadLines[0]))
    if ((p[1] ?? 0) >= 0.5)
      events.push({
        at: p[0],
        text: { key: `${P}.event.reload` },
        sourceKey: `${P}.source.errorLog`,
      });
  for (const p of pointsOf(emerg[0]))
    if ((p[1] ?? 0) >= 0.5)
      events.push({
        at: p[0],
        text: { key: `${P}.event.emerg` },
        sourceKey: `${P}.source.errorLog`,
        severity: 'critical',
      });
  const gauges: Panel = {
    id: 'limits',
    title: `${P}.panels.limits`,
    kind: 'gauge',
    span: 1,
    state: wcap !== null || v(limit) !== null ? 'ok' : 'empty',
    note: { key: `${P}.note.limits` },
    items: [
      ...(wcap !== null && v(active) !== null
        ? [
            {
              labelKey: `${P}.gauge.workerConnections`,
              value: v(active)!,
              max: wcap,
              unit: 'count' as const,
            },
          ]
        : []),
      ...(v(files) !== null && v(limit)
        ? [
            {
              labelKey: `${P}.gauge.openFiles`,
              value: v(files)!,
              max: v(limit)!,
              unit: 'count' as const,
            },
          ]
        : []),
    ],
  };
  return [
    ...stubPanels,
    gauges,
    {
      id: 'procTiles',
      title: `${P}.panels.processes`,
      kind: 'stat',
      span: 1,
      state: 'ok',
      tiles: [
        {
          id: 'reloads',
          labelKey: `${P}.tile.reloads`,
          value: Math.round(v(reloads) ?? 0),
          unit: 'count',
        },
        { id: 'restarts', labelKey: `${P}.tile.restarts`, value: v(restarts) ?? 0, unit: 'count' },
        {
          id: 'old',
          labelKey: `${P}.tile.oldWorkers`,
          value: v(old),
          unit: 'seconds',
          ...((v(old) ?? 0) > 300 ? { severity: 'warning' as Severity } : {}),
          sub: { key: `${P}.tile.oldWorkersSub` },
        },
      ],
    },
    {
      id: 'workers',
      title: `${P}.panels.workers`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: workers.length ? 'ok' : 'empty',
      series: workers.map((r) => ({
        nameKey: `${P}.workers.${r.labels.state}`,
        points: r.points,
        ...(r.labels.state === 'shutting_down' ? { severity: 'warning' as Severity } : {}),
      })),
    },
    {
      id: 'cpu',
      title: `${P}.panels.cpu`,
      kind: 'line',
      span: 1,
      unit: 'cores',
      state: cpu.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.series.cpu`, points: pointsOf(cpu[0]) }],
    },
    {
      id: 'memory',
      title: `${P}.panels.memory`,
      kind: 'line',
      span: 1,
      unit: 'bytes',
      state: mem.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.series.memory`, points: pointsOf(mem[0]) }],
    },
    {
      id: 'events',
      title: `${P}.panels.reloadEvents`,
      kind: 'timeline',
      span: 2,
      state: events.length ? 'ok' : 'empty',
      events: events.sort((a, b) => a.at - b.at).slice(-30),
    },
  ];
}

/** The TLS tab: protocols, ciphers, certificates, handshake failures. */
export async function tlsTab(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel) return [await noLogs(ctx)];
  const L = sel.L;
  const O = sel.owner;
  const [protos, bySite, ciphers, certs, hs, has] = await Promise.all([
    instant(ctx, `sum by (protocol) (rate(watchlog_nginx_tls_requests_total{${L}}[1h]))`),
    instant(ctx, `sum by (site, protocol) (rate(watchlog_nginx_tls_requests_total{${L}}[1h]))`),
    instant(
      ctx,
      `topk(10, sum by (cipher) (rate(watchlog_nginx_tls_cipher_requests_total{${O}}[1h])))`,
    ),
    instant(
      ctx,
      `min by (site, subject) (last_over_time(watchlog_nginx_certificate_expiry_seconds{${O}}[1h]))`,
    ),
    peaks(ctx, `sum(rate(watchlog_nginx_errors_total{${O},cause="ssl_handshake"}[${RATE}])) * 60`),
    instant(ctx, `max(last_over_time(watchlog_nginx_format_has{${O},var="ssl_protocol"}[1h]))`),
  ]);
  const total = protos.reduce((s, r) => s + (r.points[0]?.[1] ?? 0), 0);
  const siteM = new Map<string, Map<string, number>>();
  for (const r of bySite) {
    const m = siteM.get(r.labels.site ?? '') ?? new Map();
    m.set(r.labels.protocol ?? '', r.points[0]?.[1] ?? 0);
    siteM.set(r.labels.site ?? '', m);
  }
  const names = [...new Set(bySite.map((r) => r.labels.protocol ?? ''))].sort().reverse();
  const nowS = ctx.now / 1000;
  return [
    {
      id: 'protocols',
      title: `${P}.panels.protocols`,
      kind: 'bars',
      span: 1,
      unit: 'ratio',
      state: total ? 'ok' : (valueOf(has) ?? 0) ? 'empty' : 'needs_permission',
      ...((valueOf(has) ?? 0) ? {} : { missing: { key: `${P}.missing.sslProtocol` } }),
      items: [...protos]
        .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
        .map((r) => ({
          label: r.labels.protocol ?? '',
          value: total ? (r.points[0]?.[1] ?? 0) / total : 0,
          ...(/TLSv1(\.[01])?$/.test(r.labels.protocol ?? '')
            ? { severity: 'warning' as Severity }
            : {}),
        })),
    },
    {
      id: 'ciphers',
      title: `${P}.panels.ciphers`,
      kind: 'bars',
      span: 1,
      unit: 'per_second',
      state: ciphers.length ? 'ok' : 'empty',
      items: ciphers.map((r) => ({ label: r.labels.cipher ?? '', value: r.points[0]?.[1] ?? 0 })),
    },
    {
      id: 'bySite',
      title: `${P}.panels.protocolsBySite`,
      kind: 'table',
      span: 2,
      state: siteM.size ? 'ok' : 'empty',
      columns: [`${P}.col.site`, ...names],
      rows: [...siteM.entries()].map(([site, m]) => {
        const t = [...m.values()].reduce((a, b) => a + b, 0);
        return {
          cells: [site, ...names.map((n) => (t ? `${pct((m.get(n) ?? 0) / t)}%` : '—'))],
          link: itemLink('site', site),
        };
      }),
    },
    {
      id: 'certs',
      title: `${P}.panels.certificates`,
      kind: 'table',
      span: 1,
      state: certs.length ? 'ok' : 'empty',
      note: { key: `${P}.note.certs` },
      columns: [`${P}.col.site`, `${P}.col.subject`, `${P}.col.expires`],
      rows: certs
        .sort((a, b) => (a.points[0]?.[1] ?? 0) - (b.points[0]?.[1] ?? 0))
        .map((c) => {
          const days = Math.floor(((c.points[0]?.[1] ?? 0) - nowS) / 86_400);
          return {
            cells: [c.labels.site ?? '', c.labels.subject ?? '', `${days} d`],
            ...(days < 14 ? { severity: (days < 3 ? 'critical' : 'warning') as Severity } : {}),
          };
        }),
    },
    {
      id: 'handshakes',
      title: `${P}.panels.handshakes`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: 'ok',
      note: { key: `${P}.note.handshakes` },
      zeroKey: `${P}.zero.noHandshakeFailures`,
      series: [{ nameKey: `${P}.series.perMinute`, points: pointsOf(hs[0]) }],
    },
  ];
}

/** What a missing variable costs, in the Connection tab's table. */
const VARS: { v: string; key: string }[] = [
  { v: 'request_time', key: 'requestTime' },
  { v: 'upstream_times', key: 'upstreamTimes' },
  { v: 'upstream_addr', key: 'upstreamAddr' },
  { v: 'cache_status', key: 'cacheStatus' },
  { v: 'server_name', key: 'serverName' },
  { v: 'ssl_protocol', key: 'sslProtocol' },
  { v: 'request_length', key: 'requestLength' },
  { v: 'proxy_host', key: 'proxyHost' },
];

/** The log_format line the Connection tab offers (the agent's Recommended). */
export const LOG_FORMAT = `log_format watchlog '$remote_addr - $remote_user [$time_local] "$request" '
                    '$status $body_bytes_sent "$http_referer" "$http_user_agent" '
                    'rt=$request_time uct=$upstream_connect_time uht=$upstream_header_time '
                    'urt=$upstream_response_time ua="$upstream_addr" us="$upstream_status" '
                    'cs=$upstream_cache_status sn="$server_name" rl=$request_length '
                    'bs=$bytes_sent scheme=$scheme tls=$ssl_protocol uh="$proxy_host"';`;

/** The Connection tab's log panels (before the generic connection panels). */
export async function connectionLogPanels(ctx: PageContext): Promise<Panel[]> {
  const sel = logSel(ctx);
  if (!sel) return [];
  const O = sel.owner;
  const [info, has, lines, sampled, readCost, setting, modules] = await Promise.all([
    instant(
      ctx,
      `max by (log, path, state, format) (last_over_time(watchlog_nginx_log_info{${O}}[1h]))`,
    ),
    instant(ctx, `max by (var) (last_over_time(watchlog_nginx_format_has{${O}}[1h]))`),
    instant(ctx, `sum(rate(watchlog_nginx_log_lines_total{${O}}[15m]))`),
    instant(ctx, `max(watchlog_nginx_sampled_ratio{${O}})`),
    instant(ctx, `sum(rate(watchlog_nginx_read_seconds_total{${O}}[15m]))`),
    clientSetting(ctx),
    instant(ctx, `max by (module) (last_over_time(watchlog_nginx_module_info{${O}}[1h]))`),
  ]);
  const t = ctx.row.target as {
    kind: string;
    host?: string;
    container?: string;
    namespace?: string;
    workload?: string;
  };
  const hasM = byLabel(has, 'var');
  const access = info.some(
    (i) => (i.labels.log === 'access' || i.labels.log === 'both') && i.labels.state === 'reading',
  );
  const reload =
    t.kind === 'native'
      ? 'sudo nginx -t && sudo systemctl reload nginx'
      : t.kind === 'container' || t.kind === 'compose'
        ? `docker exec ${t.container ?? '<container>'} nginx -t && docker exec ${t.container ?? '<container>'} nginx -s reload`
        : `kubectl -n ${t.namespace ?? '<namespace>'} rollout restart deployment/${t.workload ?? '<name>'}`;
  const missing = VARS.filter((x) => !(hasM.get(x.v) ?? 0));
  const panels: Panel[] = [
    {
      id: 'reads',
      title: `${P}.panels.reads`,
      kind: 'table',
      span: 2,
      state: info.length ? 'ok' : 'empty',
      note: {
        key: `${P}.note.reads`,
        values: {
          lines: Math.round(v(lines) ?? 0),
          cpu: v(readCost) === null ? '—' : `${round(v(readCost)! * 100, 1)}%`,
          sampled: pct(v(sampled) ?? 0),
        },
      },
      columns: [`${P}.col.what`, `${P}.col.state`],
      rows: [
        ...info.map((i) => ({
          cells: [
            i.labels.path || `${P}.log.${i.labels.log}`,
            i.labels.format
              ? `${P}.state.${i.labels.state}|${i.labels.format}`
              : `${P}.state.${i.labels.state === 'reading' ? 'readable' : i.labels.state}`,
          ],
          ...(i.labels.state === 'reading' ? {} : { severity: 'warning' as Severity }),
        })),
        ...modules
          .filter((m) => m.labels.module !== 'stub_status')
          .map((m) => ({ cells: [`${P}.module.${m.labels.module}`, `${P}.state.detected`] })),
        ...VARS.map((x) => ({
          cells: [`$${x.v}`, (hasM.get(x.v) ?? 0) ? `${P}.state.present` : `${P}.costs.${x.key}`],
          ...((hasM.get(x.v) ?? 0) ? {} : { severity: 'warning' as Severity }),
        })),
      ],
    },
  ];
  if (missing.length || !access)
    panels.push({
      id: 'format',
      title: `${P}.panels.logFormat`,
      kind: 'code',
      span: 2,
      state: 'ok',
      lead: { key: t.kind === 'workload' ? `${P}.code.leadK8s` : `${P}.code.lead` },
      code: `${LOG_FORMAT}\naccess_log /var/log/nginx/access.log watchlog;\n\n# then, yourself:\n${reload}`,
      foot: { key: `${P}.code.foot` },
      setting: [
        {
          labelKey: `${P}.setting.clients`,
          value: { key: `${P}.setting.${setting}` },
          link: { href: '/settings#privacy', key: `${P}.setting.change` },
        },
      ],
    });
  else
    panels.push({
      id: 'privacy',
      title: `${P}.panels.privacy`,
      kind: 'code',
      span: 2,
      state: 'ok',
      lead: { key: `${P}.code.allPresent` },
      code: `# ${reload}`,
      foot: { key: `${P}.code.foot` },
      setting: [
        {
          labelKey: `${P}.setting.clients`,
          value: { key: `${P}.setting.${setting}` },
          link: { href: '/settings#privacy', key: `${P}.setting.change` },
        },
      ],
    });
  return panels;
}

export { patternRows };
