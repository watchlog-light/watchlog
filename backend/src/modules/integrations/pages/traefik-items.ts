// SPDX-License-Identifier: AGPL-3.0-only
// Traefik's drawers (1.7): a router, a service and a host, each with its cause first (the
// page's failures, with the page's shares), and the "All …" views (routers, URL patterns,
// clients, what Traefik answered itself) and Setup. Every number a drawer shares with the page
// comes from the same function in traefik-page.ts.
import { escapeLabelValue } from '../../query/catalog.js';
import { genericPage } from './generic.js';
import { metricsSetting, traefikExtra } from './traefik.js';
import {
  causesOf,
  failuresOf,
  pastFailures,
  flowOf,
  itemLink,
  ms,
  P,
  pct,
  ROUTER,
  quantileExpr,
  routerServicesOf,
  routersOf,
  servicesOf,
  short,
  sourceOf,
  TAB,
  W,
  WS,
  type Src,
} from './traefik-page.js';
import { instant, pointsOf, range, peaks, peakStack } from './query.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type { PageContext, Panel, Severity, TablePanel } from './types.js';

const I = P + '.item';
const v = (rows: QuerySeries[]) => rows[0]?.points[0]?.[1] ?? null;
const q = (s: string) => `"${escapeLabelValue(s)}"`;
const sev5 = (r: number | null): Severity | undefined =>
  r === null ? undefined : r >= 0.05 ? 'critical' : r >= 0.01 ? 'warning' : undefined;
const round = (x: number | null, d = 10) => (x === null ? null : Math.round(x * d) / d);

const CLASS_SEV: Record<string, Severity | undefined> = { '4xx': 'warning', '5xx': 'critical' };
function classSeries(rows: QuerySeries[]) {
  return ['2xx', '3xx', '4xx', '5xx']
    .map((c) => rows.find((r) => r.labels.class === c))
    .filter((r): r is QuerySeries => !!r)
    .map((r) => ({
      name: r.labels.class!,
      points: pointsOf(r),
      ...(CLASS_SEV[r.labels.class!] ? { severity: CLASS_SEV[r.labels.class!] } : {}),
    }));
}

const relabel = (expr: string) =>
  `sum by (class) (label_replace(${expr}, "class", "\${1}xx", "code", "([1-5])..")) `;

/** The page's failures for one service, with the page's shares. */
async function causesFor(ctx: PageContext, src: Src, service: string | null): Promise<Panel[]> {
  if (!service) return [];
  const svcOf = await routerServicesOf(ctx, src);
  const flow = await flowOf(ctx, src, svcOf);
  const [fails, past, svcs] = await Promise.all([
    failuresOf(ctx, src, svcOf),
    pastFailures(ctx, src, svcOf),
    servicesOf(ctx, src, flow),
  ]);
  const all = causesOf(fails, svcs, past);
  const items = all.items.filter((i) => i.id.endsWith(`:${service}`));
  return items.length ? [{ ...all, items }] : [];
}

// ---- A router ---------------------------------------------------------------------------

export async function routerPage(ctx: PageContext): Promise<Panel[]> {
  const name = ctx.params?.[TAB.router] ?? '';
  const src = await sourceOf(ctx);
  const routers = await routersOf(ctx, src);
  const r = routers.find((x) => x.name === name);
  const R = q(name);
  const [classes, p95, pats, patP95] = await Promise.all([
    src.log
      ? peakStack(
          ctx,
          `sum by (class) (rate(watchlog_traefik_route_requests_total{${src.log},router=${R}}[2m]))`,
          (at) => at({ class: '5xx' }),
        )
      : range(ctx, relabel(`rate(traefik_router_requests_total{${src.s},router=${R}}[2m])`)),
    src.log
      ? peaks(ctx, `max(watchlog_traefik_router_seconds{${src.log},router=${R},quantile="0.95"})`)
      : peaks(
          ctx,
          quantileExpr(
            0.95,
            `traefik_router_request_duration_seconds_bucket{${src.s},router=${R}}`,
          ),
        ),
    src.log
      ? instant(
          ctx,
          `sum by (site, pattern, class) (increase(watchlog_traefik_pattern_requests_total{${src.log},router=${R}}[${W}]) / ${WS})`,
        )
      : Promise.resolve([] as QuerySeries[]),
    src.log
      ? instant(
          ctx,
          `max by (site, pattern) (max_over_time(watchlog_traefik_pattern_seconds{${src.log},quantile="0.95"}[${W}]))`,
        )
      : Promise.resolve([] as QuerySeries[]),
  ]);
  const r5 = r && r.rps > 0 ? r.failed / r.rps : null;
  return [
    ...(await causesFor(ctx, src, r?.service ?? null)),
    {
      id: 'tiles',
      title: `${I}.numbers`,
      kind: 'stat',
      span: 2,
      state: r ? 'ok' : 'empty',
      tiles: [
        { id: 'rps', labelKey: `${I}.rps`, value: r?.rps ?? null, unit: 'per_second' },
        {
          id: '5xx',
          labelKey: `${I}.r5`,
          value: r5,
          unit: 'ratio',
          ...(sev5(r5) ? { severity: sev5(r5)! } : {}),
        },
        { id: 'p95', labelKey: `${I}.p95`, value: r?.p95 ?? null, unit: 'seconds' },
      ],
    },
    {
      id: 'requests',
      title: `${I}.requests`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classSeries(classes),
    },
    {
      id: 'latency',
      title: `${I}.latency`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95.length ? 'ok' : 'empty',
      series: [{ nameKey: `${I}.p95`, points: pointsOf(p95[0]) }],
    },
    ...(r?.service
      ? [
          {
            id: 'service',
            title: `${I}.serviceOf`,
            kind: 'table' as const,
            span: 2 as const,
            state: 'ok' as const,
            columns: [`${I}.col.service`],
            rows: [{ cells: [short(r.service)], link: itemLink(TAB.service, r.service) }],
          },
        ]
      : []),
    patternTable(pats, patP95, `${I}.urls`, src.log ? undefined : `${I}.urlsNeedLog`),
  ];
}

function patternTable(
  pats: QuerySeries[],
  p95: QuerySeries[],
  title: string,
  noteKey?: string,
): TablePanel {
  const m = new Map<string, { site: string; pattern: string; rps: number; failed: number }>();
  for (const r of pats) {
    const k = `${r.labels.site}\u0000${r.labels.pattern}`;
    const x = m.get(k) ?? {
      site: r.labels.site ?? '',
      pattern: r.labels.pattern ?? '',
      rps: 0,
      failed: 0,
    };
    const y = r.points[0]?.[1] ?? 0;
    x.rps += y;
    if (r.labels.class === '5xx') x.failed += y;
    m.set(k, x);
  }
  const p95Of = new Map(p95.map((r) => [`${r.labels.site}\u0000${r.labels.pattern}`, v([r])]));
  const rows = [...m.values()]
    .filter((x) => x.rps > 0 && x.pattern !== 'other')
    .sort((a, b) => b.failed - a.failed || b.rps - a.rps)
    .slice(0, 100);
  return {
    id: 'urls',
    title,
    kind: 'table',
    span: 2,
    state: rows.length ? 'ok' : 'empty',
    ...(noteKey ? { note: { key: noteKey } } : {}),
    columns: [`${I}.col.url`, `${I}.col.host`, `${I}.col.rps`, `${I}.col.r5`, `${I}.col.p95`],
    rows: rows.map((x) => {
      const r5 = x.rps > 0 ? x.failed / x.rps : 0;
      const p = p95Of.get(`${x.site}\u0000${x.pattern}`) ?? null;
      return {
        cells: [
          x.pattern,
          x.site,
          round(x.rps),
          `${pct(r5)}%`,
          p === null || Number.isNaN(p) ? null : ms(p),
        ],
        ...(sev5(r5) ? { severity: sev5(r5)! } : {}),
      };
    }),
  };
}

// ---- A service ---------------------------------------------------------------------------

export async function servicePage(ctx: PageContext): Promise<Panel[]> {
  const name = ctx.params?.[TAB.service] ?? '';
  const src = await sourceOf(ctx);
  const flow = await flowOf(ctx, src, await routerServicesOf(ctx, src));
  const svcs = await servicesOf(ctx, src, flow);
  const s = svcs.find((x) => x.name === name);
  const N = q(name);
  const [classes, p95, servers, tries, routers] = await Promise.all([
    src.log
      ? peakStack(
          ctx,
          `sum by (class) (label_replace(rate(watchlog_traefik_site_upstream_requests_total{${src.log},upstream=${N}}[2m]), "class", "2xx", "class", "ok"))`,
          (at) => at({ class: '5xx' }),
        )
      : range(
          ctx,
          relabel(`rate(traefik_router_requests_total{${src.s},traefik_service=${N}}[2m])`),
        ),
    src.log
      ? peaks(
          ctx,
          quantileExpr(0.95, `watchlog_traefik_upstream_seconds_bucket{${src.log},upstream=${N}}`),
        )
      : peaks(
          ctx,
          quantileExpr(
            0.95,
            `traefik_service_request_duration_seconds_bucket{${src.s},traefik_service=${N}}`,
          ),
        ),
    src.metrics
      ? instant(ctx, `max by (url) (traefik_service_server_up{${src.s},traefik_service=${N}})`)
      : Promise.resolve([] as QuerySeries[]),
    src.log
      ? instant(
          ctx,
          `sum by (server, outcome) (increase(watchlog_traefik_upstream_server_tries_total{${src.log},upstream=${N}}[${W}]) / ${WS})`,
        )
      : Promise.resolve([] as QuerySeries[]),
    routersOf(ctx, src),
  ]);
  const r5 = s && s.rps > 0 ? s.failed / s.rps : null;
  // Each server: up (health checks) and what its tries got (the log).
  const urls = new Map<string, { up: number | null; ok: number; failed: number }>();
  for (const x of servers) {
    const host = (x.labels.url ?? '').replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '');
    urls.set(host, { up: v([x]), ok: 0, failed: 0 });
  }
  for (const x of tries) {
    const srv = x.labels.server ?? '';
    if (!srv) continue;
    const u = urls.get(srv) ?? { up: null, ok: 0, failed: 0 };
    const y = x.points[0]?.[1] ?? 0;
    if (x.labels.outcome === 'ok') u.ok += y;
    else u.failed += y;
    urls.set(srv, u);
  }
  // A server Traefik no longer tries and no health check reports isn't "answering": while a
  // service has no server up, its old addresses would read as fine.
  for (const [addr, u] of urls) if (u.up === null && u.ok + u.failed <= 0) urls.delete(addr);
  return [
    ...(await causesFor(ctx, src, name)),
    {
      id: 'tiles',
      title: `${I}.numbers`,
      kind: 'stat',
      span: 2,
      state: s ? 'ok' : 'empty',
      tiles: [
        { id: 'rps', labelKey: `${I}.rps`, value: s?.rps ?? null, unit: 'per_second' },
        {
          id: '5xx',
          labelKey: `${I}.r5`,
          value: r5,
          unit: 'ratio',
          ...(sev5(r5) ? { severity: sev5(r5)! } : {}),
        },
        { id: 'p95', labelKey: `${I}.p95backend`, value: s?.p95 ?? null, unit: 'seconds' },
      ],
    },
    ...(urls.size
      ? [
          {
            id: 'servers',
            title: `${I}.servers`,
            kind: 'cards' as const,
            span: 2 as const,
            state: 'ok' as const,
            items: [...urls.entries()].map(([addr, u]) => {
              const down = u.up === 0;
              const failing = u.ok + u.failed > 0 && u.failed / (u.ok + u.failed) >= 0.05;
              return {
                name: addr,
                state: {
                  key: down ? `${I}.serverDown` : failing ? `${I}.serverFailing` : `${I}.serverUp`,
                },
                ...(down
                  ? { severity: 'critical' as Severity }
                  : failing
                    ? { severity: 'warning' as Severity }
                    : {}),
                rows: [
                  ...(u.up !== null
                    ? [
                        {
                          labelKey: `${I}.healthCheck`,
                          value: null,
                          text: { key: u.up ? `${I}.passes` : `${I}.fails` },
                        },
                      ]
                    : []),
                  ...(u.ok + u.failed > 0
                    ? [
                        {
                          labelKey: `${I}.rps`,
                          value: round(u.ok + u.failed),
                          unit: 'per_second' as const,
                        },
                        {
                          labelKey: `${I}.failedShare`,
                          value: u.failed / (u.ok + u.failed),
                          unit: 'ratio' as const,
                        },
                      ]
                    : []),
                ],
              };
            }),
          },
        ]
      : []),
    {
      id: 'requests',
      title: `${I}.requests`,
      kind: 'stack',
      span: 1,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classSeries(classes),
    },
    {
      id: 'latency',
      title: `${I}.backendLatency`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: p95.length ? 'ok' : 'empty',
      series: [{ nameKey: `${I}.p95`, points: pointsOf(p95[0]) }],
    },
    {
      id: 'routers',
      title: `${I}.routersTo`,
      kind: 'table',
      span: 2,
      state: 'ok',
      columns: [`${I}.col.router`, `${I}.col.rps`, `${I}.col.r5`, `${I}.col.p95`],
      rows: routers
        .filter((r) => r.service === name)
        .map((r) => ({
          cells: [
            short(r.name),
            round(r.rps),
            `${pct(r.rps ? r.failed / r.rps : 0)}%`,
            r.p95 === null ? null : ms(r.p95),
          ],
          link: itemLink(TAB.router, r.name),
          ...(r.severity ? { severity: r.severity } : {}),
        })),
    },
    ...(s?.meta
      ? [
          {
            id: 'backend',
            title: `${I}.backend`,
            kind: 'facts' as const,
            span: 2 as const,
            state: 'ok' as const,
            rows: [
              { labelKey: `${I}.backendName`, value: s.label },
              ...(s.ready !== null
                ? [{ labelKey: `${I}.readyPods`, value: s.ready, unit: 'count' as const }]
                : []),
              ...(s.servers !== null
                ? [{ labelKey: `${I}.serversUp`, value: `${s.up ?? 0} / ${s.servers}` }]
                : []),
            ],
          },
        ]
      : []),
  ];
}

// ---- A host ---------------------------------------------------------------------------

export async function hostPage(ctx: PageContext): Promise<Panel[]> {
  const name = ctx.params?.[TAB.host] ?? '';
  // The flow's left column is routers when there are no hosts: their nodes open here.
  if (name.startsWith(ROUTER))
    return routerPage({
      ...ctx,
      params: { ...ctx.params, [TAB.router]: name.slice(ROUTER.length) },
    });
  const src = await sourceOf(ctx);
  if (!src.log) return [];
  const H = q(name);
  const [now, classes, pats, p95, svcs] = await Promise.all([
    instant(
      ctx,
      `sum by (upstream, class) (increase(watchlog_traefik_site_upstream_requests_total{${src.log},site=${H}}[${W}]) / ${WS})`,
    ),
    peakStack(
      ctx,
      `sum by (class) (label_replace(rate(watchlog_traefik_requests_total{${src.log},site=${H}}[2m]), "class", "\${1}xx", "code", "([1-5])..")) `,
      (at) => at({ class: '5xx' }),
    ),
    instant(
      ctx,
      `sum by (site, pattern, class) (increase(watchlog_traefik_pattern_requests_total{${src.log},site=${H}}[${W}]) / ${WS})`,
    ),
    instant(
      ctx,
      `max by (site, pattern) (max_over_time(watchlog_traefik_pattern_seconds{${src.log},site=${H},quantile="0.95"}[${W}]))`,
    ),
    routerServicesOf(ctx, src)
      .then((m) => flowOf(ctx, src, m))
      .then((f) => servicesOf(ctx, src, f)),
  ]);
  let rps = 0;
  let failed = 0;
  const by = new Map<string, { rps: number; failed: number }>();
  for (const r of now) {
    const y = r.points[0]?.[1] ?? 0;
    rps += y;
    const u = by.get(r.labels.upstream ?? '-') ?? { rps: 0, failed: 0 };
    u.rps += y;
    if (r.labels.class === '5xx') {
      failed += y;
      u.failed += y;
    }
    by.set(r.labels.upstream ?? '-', u);
  }
  const r5 = rps > 0 ? failed / rps : null;
  const worst = [...by.entries()].sort((a, b) => b[1].failed - a[1].failed)[0];
  return [
    ...(worst && worst[1].failed > 0 ? await causesFor(ctx, src, worst[0]) : []),
    {
      id: 'tiles',
      title: `${I}.numbers`,
      kind: 'stat',
      span: 2,
      state: rps ? 'ok' : 'empty',
      tiles: [
        { id: 'rps', labelKey: `${I}.rps`, value: rps, unit: 'per_second' },
        {
          id: '5xx',
          labelKey: `${I}.r5`,
          value: r5,
          unit: 'ratio',
          ...(sev5(r5) ? { severity: sev5(r5)! } : {}),
        },
      ],
    },
    {
      id: 'requests',
      title: `${I}.requests`,
      kind: 'stack',
      span: 2,
      unit: 'per_second',
      state: classes.length ? 'ok' : 'empty',
      series: classSeries(classes),
    },
    {
      id: 'services',
      title: `${I}.servicesOf`,
      kind: 'table',
      span: 2,
      state: by.size ? 'ok' : 'empty',
      columns: [`${I}.col.service`, `${I}.col.rps`, `${I}.col.r5`],
      rows: [...by.entries()]
        .filter(([n]) => n !== '-')
        .map(([n, u]) => ({
          cells: [
            svcs.find((s) => s.name === n)?.label ?? short(n),
            round(u.rps),
            `${pct(u.rps ? u.failed / u.rps : 0)}%`,
          ],
          link: itemLink(TAB.service, n),
          ...(sev5(u.rps ? u.failed / u.rps : 0) ? { severity: sev5(u.failed / u.rps)! } : {}),
        })),
    },
    patternTable(pats, p95, `${I}.urls`),
  ];
}

// ---- "All …" views ------------------------------------------------------------------------

export async function routersView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const routers = await routersOf(ctx, src);
  return [
    {
      id: 'routers',
      title: `${I}.allRouters`,
      kind: 'table',
      span: 2,
      state: routers.length ? 'ok' : 'empty',
      columns: [
        `${I}.col.router`,
        `${I}.col.provider`,
        `${I}.col.service`,
        `${I}.col.rps`,
        `${I}.col.r5`,
        `${I}.col.p95`,
      ],
      rows: routers
        .filter((r) => r.name !== '-')
        .sort((a, b) => b.failed - a.failed || b.rps - a.rps)
        .map((r) => ({
          cells: [
            short(r.name),
            r.name.includes('@') ? r.name.slice(r.name.lastIndexOf('@') + 1) : null,
            r.service ? short(r.service) : null,
            round(r.rps),
            `${pct(r.rps ? r.failed / r.rps : 0)}%`,
            r.p95 === null ? null : ms(r.p95),
          ],
          link: itemLink(TAB.router, r.name),
          ...(r.severity ? { severity: r.severity } : {}),
        })),
    },
  ];
}

export async function urlsView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  if (!src.log)
    return [
      {
        ...patternTable([], [], `${I}.allUrls`, `${I}.urlsNeedLog`),
        state: 'needs_permission',
        missing: { key: `${I}.urlsNeedLog` },
      },
    ];
  const [pats, p95] = await Promise.all([
    instant(
      ctx,
      `sum by (site, pattern, class) (increase(watchlog_traefik_pattern_requests_total{${src.log}}[${W}]) / ${WS})`,
    ),
    instant(
      ctx,
      `max by (site, pattern) (max_over_time(watchlog_traefik_pattern_seconds{${src.log},quantile="0.95"}[${W}]))`,
    ),
  ]);
  return [patternTable(pats, p95, `${I}.allUrls`)];
}

export async function clientsView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  if (!src.log)
    return [
      {
        id: 'clients',
        title: `${I}.clients`,
        kind: 'table',
        span: 2,
        state: 'needs_permission',
        missing: { key: `${I}.clientsNeedLog` },
        columns: [],
        rows: [],
      },
    ];
  const [reqs, info] = await Promise.all([
    instant(
      ctx,
      `sum by (client, kind) (last_over_time(watchlog_traefik_client_requests_total{${src.log}}[1h]))`,
    ),
    instant(
      ctx,
      `max by (client, class, name, pattern) (last_over_time(watchlog_traefik_client_info{${src.log}}[1h]))`,
    ),
  ]);
  const m = new Map<string, { total: number; failed: number; client4: number }>();
  for (const r of reqs) {
    const c = r.labels.client ?? '';
    const x = m.get(c) ?? { total: 0, failed: 0, client4: 0 };
    const y = v([r]) ?? 0;
    x.total += y;
    if (r.labels.kind === '5xx') x.failed += y;
    if (/^4/.test(r.labels.kind ?? '') || r.labels.kind === '429') x.client4 += y;
    m.set(c, x);
  }
  const all = [...m.values()].reduce((s, x) => s + x.total, 0);
  return [
    {
      id: 'clients',
      title: `${I}.clients`,
      kind: 'table',
      span: 2,
      state: m.size ? 'ok' : 'empty',
      note: { key: `${I}.clientsNote` },
      columns: [
        `${I}.col.client`,
        `${I}.col.share`,
        `${I}.col.requests`,
        `${I}.col.r4`,
        `${I}.col.kind`,
        `${I}.col.top`,
      ],
      rows: [...m.entries()]
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, 50)
        .map(([c, x]) => {
          const i = info.find((r) => r.labels.client === c)?.labels ?? {};
          return {
            cells: [
              c,
              `${pct(all ? x.total / all : 0)}%`,
              Math.round(x.total),
              `${pct(x.total ? x.client4 / x.total : 0)}%`,
              i.name || i.class || null,
              i.pattern || null,
            ],
            ...(all && x.total / all >= 0.5 ? { severity: 'warning' as Severity } : {}),
          };
        }),
    },
  ];
}

export async function middlewaresView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const R = `${ctx.range}s`;
  const [answered, retries] = await Promise.all([
    src.log
      ? instant(
          ctx,
          `sum by (router, upstream, code) (increase(watchlog_traefik_answered_total{${src.log}}[${R}]))`,
        )
      : src.metrics
        ? instant(
            ctx,
            `sum by (router, traefik_service, code) (increase(traefik_router_requests_total{${src.s},code=~"429|503"}[${R}]))`,
          )
        : Promise.resolve([] as QuerySeries[]),
    src.log
      ? instant(
          ctx,
          `sum by (upstream) (increase(watchlog_traefik_retry_attempts_total{${src.log}}[${R}]))`,
        )
      : src.metrics
        ? instant(
            ctx,
            `sum by (traefik_service) (increase(traefik_service_retries_total{${src.s}}[${R}]))`,
          )
        : Promise.resolve([] as QuerySeries[]),
  ]);
  const what = (code: string) =>
    code === '429'
      ? `${I}.answered.limit`
      : code === '503'
        ? `${I}.answered.noServer`
        : code === '404'
          ? `${I}.answered.noRoute`
          : `${I}.answered.other`;
  return [
    {
      id: 'answered',
      title: `${I}.answeredTitle`,
      kind: 'table',
      span: 2,
      state: answered.length ? 'ok' : 'empty',
      note: { key: `${I}.answeredNote` },
      columns: [
        `${I}.col.router`,
        `${I}.col.service`,
        `${I}.col.code`,
        `${I}.col.what`,
        `${I}.col.requests`,
      ],
      rows: answered
        .filter((r) => (v([r]) ?? 0) >= 0.5)
        .sort((a, b) => (v([b]) ?? 0) - (v([a]) ?? 0))
        .map((r) => {
          const code = r.labels.code ?? '';
          const svc = r.labels.upstream ?? r.labels.traefik_service ?? '-';
          return {
            cells: [
              r.labels.router && r.labels.router !== '-' ? short(r.labels.router) : null,
              svc !== '-' ? short(svc) : null,
              code,
              what(code),
              Math.round(v([r]) ?? 0),
            ],
            ...(code === '503'
              ? { severity: 'critical' as Severity }
              : code === '429'
                ? { severity: 'warning' as Severity }
                : {}),
          };
        }),
    },
    {
      id: 'retries',
      title: `${I}.retriesTitle`,
      kind: 'table',
      span: 2,
      state: retries.length ? 'ok' : 'empty',
      columns: [`${I}.col.service`, `${I}.col.retries`],
      rows: retries
        .filter((r) => (v([r]) ?? 0) >= 0.5)
        .map((r) => {
          const svc = r.labels.upstream ?? r.labels.traefik_service ?? '';
          return { cells: [short(svc), Math.round(v([r]) ?? 0)], link: itemLink(TAB.service, svc) };
        }),
    },
  ];
}

// ---- Setup ---------------------------------------------------------------------------

/** What WatchLog reads, what is missing and what that hides, and the one step that adds it. */
export async function setupPanels(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const e = traefikExtra(ctx.row);
  const owner = src.log ?? null;
  const [info, has, lines, readCost] = await Promise.all([
    owner
      ? instant(
          ctx,
          `max by (path, state, format) (last_over_time(watchlog_traefik_log_info{${owner}}[1h]))`,
        )
      : Promise.resolve([] as QuerySeries[]),
    owner
      ? instant(ctx, `max by (var) (last_over_time(watchlog_traefik_format_has{${owner}}[1h]))`)
      : Promise.resolve([] as QuerySeries[]),
    owner
      ? instant(ctx, `sum(rate(watchlog_traefik_log_lines_total{${owner}}[15m]))`)
      : Promise.resolve([] as QuerySeries[]),
    owner
      ? instant(ctx, `sum(rate(watchlog_traefik_read_seconds_total{${owner}}[15m]))`)
      : Promise.resolve([] as QuerySeries[]),
  ]);
  const json = info.some((i) => i.labels.format === 'traefik-json');
  // A path read before its format was known (the first lines after a restart) is the same
  // path: one entry per path, with its format when any series has one.
  const reading = [
    ...new Map(
      [...info]
        .sort((a, b) => (a.labels.format ? 1 : 0) - (b.labels.format ? 1 : 0))
        .map((i) => [i.labels.path ?? '', i.labels.format ?? '']),
    ),
  ];
  const t = ctx.row.target as { kind: string };
  const S = P + '.setup';
  const reads: Panel = {
    id: 'reads',
    title: `${S}.reads`,
    kind: 'table',
    span: 2,
    state: 'ok',
    note: owner
      ? {
          key: `${S}.cost`,
          values: {
            lines: Math.round(v(lines) ?? 0),
            cpu: v(readCost) === null ? '—' : `${Math.round((v(readCost) ?? 0) * 1000) / 10}%`,
          },
        }
      : undefined,
    columns: [`${S}.col.what`, `${S}.col.state`, `${S}.col.gives`],
    rows: [
      {
        cells: [
          `${S}.metrics`,
          src.metrics ? `${S}.on|${e.metrics_at ?? ''}` : `${S}.off`,
          `${S}.metricsGives`,
        ],
        ...(src.metrics ? {} : { severity: 'warning' as Severity }),
      },
      {
        cells: [
          `${S}.log`,
          owner
            ? `${S}.reading|${reading.map(([path, f]) => (f ? `${path} (${f})` : path)).join(', ')}`
            : `${S}.logOff`,
          json ? `${S}.logGivesJson` : owner ? `${S}.logGivesCommon` : `${S}.logGives`,
        ],
        ...(owner ? {} : { severity: 'warning' as Severity }),
      },
      {
        cells: [`${S}.healthChecks`, e.health_checks ? `${S}.yes` : `${S}.no`, `${S}.healthGives`],
        ...(e.health_checks || !src.metrics ? {} : { severity: 'info' as Severity }),
      },
    ],
  };
  const out: Panel[] = [reads];
  // The one step: the access log in json (it adds hosts, URLs, the backend's time, retries,
  // clients), or json in place of common, or the metrics.
  const needLog = !owner || !json;
  void has;
  if (needLog) {
    const k8s = t.kind === 'workload';
    out.push({
      id: 'step-log',
      title: `${S}.stepLog`,
      kind: 'code',
      span: 2,
      state: 'ok',
      lead: { key: owner ? `${S}.leadJson` : `${S}.leadLog` },
      code: k8s
        ? `# Helm (the traefik chart): values.yaml\nlogs:\n  access:\n    enabled: true\n    format: json\n\n# or Traefik's flags\n--accesslog=true\n--accesslog.format=json`
        : `# traefik.yml (static configuration)\naccessLog:\n  format: json\n  # a file on a server whose standard output is the journal:\n  filePath: /var/log/traefik/access.log\n\n# or Traefik's flags\n--accesslog=true --accesslog.format=json`,
      foot: { key: `${S}.footLog` },
    });
  }
  if (!src.metrics) {
    const how = await metricsSetting(ctx);
    out.push({
      id: 'step-metrics',
      title: `${S}.stepMetrics`,
      kind: 'code',
      span: 2,
      state: 'ok',
      lead: { key: `${S}.leadMetrics` },
      code: how.command,
    });
  }
  return out;
}

export async function connectionTab(ctx: PageContext): Promise<Panel[]> {
  return [...(await setupPanels(ctx)), ...(await genericPage.tabs[0]!.panels(ctx))];
}
