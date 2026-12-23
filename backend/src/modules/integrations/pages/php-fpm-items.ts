// SPDX-License-Identifier: AGPL-3.0-only
// PHP-FPM's drawers and "All …" views (1.7): a pool (?pool=), a script (?script=), every
// pool, every slow request, memory, restarts, and Setup (what is read, what is missing, the
// one step). Every number is read the way the page reads it (php-fpm-page.ts).
import { escapeLabelValue } from '../../query/catalog.js';
import { sourceMatchers } from '../../query/nginx.js';
import { genericPage } from './generic.js';
import {
  causesOf,
  destsOf,
  P,
  poolsOf,
  slowOf,
  sourceOf,
  TAB,
  W,
  itemLink,
  leftOf,
  type Src,
} from './php-fpm-page.js';
import { instant, pointsOf, range, peaks, peakStack } from './query.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type { PageContext, Panel, Severity, TablePanel } from './types.js';

const I = P + '.item';
const v = (rows: QuerySeries[]) => rows[0]?.points[0]?.[1] ?? null;
const q = (s: string) => `"${escapeLabelValue(s)}"`;
const round = (x: number | null, d = 10) => (x === null ? null : Math.round(x * d) / d);

// ---- A pool ---------------------------------------------------------------------------------

export async function poolPage(ctx: PageContext): Promise<Panel[]> {
  // The flow's middle column names its nodes "pool <name>".
  const name = (ctx.params?.[TAB.pool] ?? '').replace(/^pool /, '');
  if (!name) return [];
  const src = await sourceOf(ctx);
  const s = `${src.s},pool=${q(name)}`;
  const n = src.node;
  const none = Promise.resolve([] as QuerySeries[]);
  const [pools, dests, slow, states, queue, rps, time, mem, settings, info] = await Promise.all([
    poolsOf(ctx, src),
    destsOf(ctx, src),
    slowOf(ctx, src),
    peakStack(ctx, `sum by (state) (watchlog_phpfpm_processes{${s}})`, (at) =>
      at({ state: 'active' }),
    ),
    peaks(ctx, `sum(watchlog_phpfpm_listen_queue{${s}})`),
    range(ctx, `sum(rate(watchlog_phpfpm_accepted_connections_total{${s}}[2m]))`),
    peaks(ctx, `max by (quantile) (watchlog_phpfpm_request_duration_seconds{${s}})`),
    n ? range(ctx, `sum(watchlog_phpfpm_workers_memory_bytes{${n},pool=${q(name)}})`) : none,
    n
      ? instant(
          ctx,
          `max by (setting) (last_over_time(watchlog_phpfpm_pool_setting{${n},pool=${q(name)}}[1h]))`,
        )
      : none,
    instant(ctx, `max by (pm) (last_over_time(watchlog_phpfpm_info{${s}}[1h]))`),
  ]);
  const pool = pools.find((p) => p.name === name);
  // Cause first: the page's causes for this pool's workers.
  const causes = causesOf(
    pools.filter((p) => p.name === name),
    dests.filter((d) => d.pool === name || d.pool === null),
    { ...slow, rows: slow.rows.filter((r) => r.pool === name) },
  );
  const st = (x: string) => pointsOf(states.find((r) => r.labels.state === x));
  const quant = (qn: string) => pointsOf(time.find((r) => r.labels.quantile === qn));
  const out: Panel[] = [];
  if (causes.items.length) out.push({ ...causes, span: 2 });
  out.push(
    {
      id: 'workers',
      title: `${I}.workers`,
      kind: 'stack',
      span: 2,
      unit: 'count',
      state: states.length ? 'ok' : 'empty',
      ...(pool?.limit ? { note: { key: `${I}.limit`, values: { n: pool.limit } } } : {}),
      series: [
        { nameKey: `${I}.busy`, points: st('active'), severity: 'warning' },
        { nameKey: `${I}.idle`, points: st('idle'), severity: 'ok' },
      ],
    },
    {
      id: 'queue',
      title: `${I}.queue`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: queue.length ? 'ok' : 'empty',
      series: [{ nameKey: `${I}.waiting`, points: pointsOf(queue[0]) }],
    },
    {
      id: 'requests',
      title: `${I}.requests`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: rps.length ? 'ok' : 'empty',
      series: [{ nameKey: `${I}.rps`, points: pointsOf(rps[0]) }],
    },
    {
      id: 'time',
      title: `${I}.time`,
      kind: 'line',
      span: 1,
      unit: 'seconds',
      state: time.length ? 'ok' : 'empty',
      note: { key: `${I}.timeNote` },
      series: [
        { nameKey: `${I}.p50`, points: quant('0.5') },
        { nameKey: `${I}.p95`, points: quant('0.95') },
        { nameKey: `${I}.max`, points: quant('1'), dashed: true },
      ],
    },
    {
      id: 'memory',
      title: `${I}.memory`,
      kind: 'line',
      span: 1,
      unit: 'bytes',
      state: mem.length ? 'ok' : 'empty',
      ...(n ? {} : { note: { key: `${I}.needsAgent` } }),
      series: [{ nameKey: `${I}.memorySeries`, points: pointsOf(mem[0]) }],
    },
  );
  const rows: TablePanel['rows'] = [
    { cells: ['pm', info[0]?.labels.pm ?? pool?.pm ?? '—'] },
    ...settings
      .sort((a, b) => (a.labels.setting ?? '').localeCompare(b.labels.setting ?? ''))
      .map((r) => ({ cells: [r.labels.setting ?? '', r.points[0]?.[1] ?? null] })),
  ];
  out.push({
    id: 'settings',
    title: `${I}.settings`,
    kind: 'table',
    span: 2,
    state: 'ok',
    ...(settings.length ? {} : { note: { key: n ? `${I}.settingsPod` : `${I}.needsAgent` } }),
    columns: [`${I}.col.setting`, `${I}.col.value`],
    rows,
  });
  const fns = slow.rows.filter((r) => r.pool === name);
  if (fns.length)
    out.push({
      id: 'slowFns',
      title: `${I}.slowFns`,
      kind: 'table',
      span: 2,
      state: 'ok',
      columns: [`${I}.col.script`, `${I}.col.function`, `${I}.col.kind`, `${I}.col.count`],
      rows: fns.map((r) => ({
        cells: [r.script, `${r.fn}()`, `${P}.slow.kind.${r.kind}`, r.n],
        link: itemLink(TAB.script, r.script),
      })),
    });
  return out;
}

// ---- A script --------------------------------------------------------------------------------

export async function scriptPage(ctx: PageContext): Promise<Panel[]> {
  const raw = ctx.params?.[TAB.script] ?? '';
  // The flow's left column: "script <name>", or "url <site> <pattern>" from the Nginx in front.
  if (raw.startsWith('url ')) return urlPage(ctx, raw.slice(4));
  const name = raw.replace(/^script /, '');
  if (!name) return [];
  const src = await sourceOf(ctx);
  const n = src.node;
  const w = Math.max(60, Math.floor(ctx.range / 60));
  const none = Promise.resolve([] as QuerySeries[]);
  const [busy, slow, slowR] = await Promise.all([
    range(ctx, `sum by (pool) (watchlog_phpfpm_busy_workers{${src.s},script=${q(name)}})`),
    n
      ? instant(
          ctx,
          `sum by (pool, function, kind) (increase(watchlog_phpfpm_slow_requests_logged_total{${n},script=${q(name)}}[${ctx.range}s])) > 0`,
        )
      : none,
    n
      ? range(
          ctx,
          `sum by (kind) (increase(watchlog_phpfpm_slow_requests_logged_total{${n},script=${q(name)}}[${w}s]))`,
        )
      : none,
  ]);
  const out: Panel[] = [];
  const total = slow.reduce((s, r) => s + (r.points[0]?.[1] ?? 0), 0);
  if (slow.length)
    out.push({
      id: 'functions',
      title: `${I}.functions`,
      kind: 'table',
      span: 2,
      state: 'ok',
      note: { key: `${I}.functionsNote`, values: { n: Math.round(total) } },
      columns: [
        `${I}.col.function`,
        `${I}.col.kind`,
        `${I}.col.pool`,
        `${I}.col.count`,
        `${I}.col.share`,
      ],
      rows: slow
        .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
        .map((r) => {
          const c = r.points[0]?.[1] ?? 0;
          return {
            cells: [
              `${r.labels.function ?? ''}()`,
              `${P}.slow.kind.${r.labels.kind ?? 'php'}`,
              r.labels.pool ?? '',
              Math.round(c),
              `${Math.round((c / (total || 1)) * 100)}%`,
            ],
            ...(c / (total || 1) >= 0.5 ? { severity: 'warning' as Severity } : {}),
          };
        }),
    });
  out.push(
    {
      id: 'slowOverTime',
      title: `${I}.slowOverTime`,
      kind: 'stack',
      span: 2,
      unit: 'count',
      state: slowR.length ? 'ok' : 'empty',
      ...(n ? {} : { note: { key: `${I}.needsAgent` } }),
      series: slowR.map((r) => ({
        nameKey: `${P}.slow.kind.${r.labels.kind ?? 'php'}`,
        points: pointsOf(r),
        ...(r.labels.kind === 'database' ? { severity: 'warning' as Severity } : {}),
      })),
    },
    {
      id: 'busy',
      title: `${I}.busyScript`,
      kind: 'line',
      span: 2,
      unit: 'count',
      state: busy.length ? 'ok' : 'empty',
      series: busy.map((r) => ({ name: r.labels.pool ?? '', points: pointsOf(r) })),
    },
  );
  return out;
}

/** A URL pattern of the Nginx in front: the workers it takes, and its own page in Nginx. */
async function urlPage(ctx: PageContext, id: string): Promise<Panel[]> {
  const sp = id.indexOf(' ');
  const site = id.slice(0, sp);
  const pattern = id.slice(sp + 1);
  const src = await sourceOf(ctx);
  const left = await leftOf(ctx, src);
  const n = left.nginx;
  if (!n) return [];
  const sel = await nginxOwner(ctx, n.id);
  const busy = sel
    ? await range(
        ctx,
        `sum(rate(watchlog_nginx_pattern_upstream_seconds_sum{${sel},site=${q(site)},pattern=${q(pattern)}}[2m]))`,
      )
    : [];
  return [
    {
      id: 'busy',
      title: `${I}.urlBusy`,
      kind: 'line',
      span: 2,
      unit: 'count',
      state: busy.length ? 'ok' : 'empty',
      note: { key: `${I}.urlNote`, values: { name: n.name } },
      series: [{ nameKey: `${I}.busy`, points: pointsOf(busy[0]) }],
    },
  ];
}

async function nginxOwner(ctx: PageContext, id: string): Promise<string | null> {
  const row = await ctx.db
    .selectFrom('integrations')
    .select(['target'])
    .where('id', '=', id)
    .executeTakeFirst();
  return row ? sourceMatchers(row.target as Parameters<typeof sourceMatchers>[0]) : null;
}

// ---- All pools, all slow requests, memory, restarts --------------------------------------------

export async function poolsView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const pools = await poolsOf(ctx, src);
  return [
    {
      id: 'pools',
      title: `${I}.allPools`,
      kind: 'table',
      span: 2,
      state: pools.length ? 'ok' : 'empty',
      columns: [
        `${I}.col.pool`,
        `${I}.col.pm`,
        `${I}.col.busy`,
        `${I}.col.idle`,
        `${I}.col.limit`,
        `${I}.col.queue`,
        `${I}.col.reached`,
        `${I}.col.rps`,
        `${I}.col.p95`,
      ],
      rows: pools.map((p) => ({
        cells: [
          p.name,
          p.pm ?? '—',
          round(p.busy),
          round(p.idle),
          p.limit,
          Math.round(p.queue),
          Math.round(p.reached),
          round(p.rps),
          p.p95 === null ? null : `${Math.round(p.p95 * 1000)} ms`,
        ],
        ...(p.severity ? { severity: p.severity } : {}),
        link: itemLink(TAB.pool, p.name),
      })),
    },
  ];
}

export async function slowView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const slow = await slowOf(ctx, src);
  const total = slow.rows.reduce((s, r) => s + r.n, 0);
  return [
    {
      id: 'slow',
      title: `${I}.allSlow`,
      kind: 'table',
      span: 2,
      state: slow.rows.length ? 'ok' : 'empty',
      ...(slow.rows.length
        ? {}
        : {
            note: {
              key: !src.node
                ? `${P}.slow.noAgent`
                : slow.ptraceDenied
                  ? `${P}.slow.noPtrace`
                  : `${P}.slow.none`,
            },
          }),
      clock: [6],
      columns: [
        `${I}.col.script`,
        `${I}.col.pool`,
        `${I}.col.function`,
        `${I}.col.kind`,
        `${I}.col.count`,
        `${I}.col.share`,
        `${I}.col.since`,
      ],
      rows: slow.rows.map((r) => ({
        cells: [
          r.script,
          r.pool,
          `${r.fn}()`,
          `${P}.slow.kind.${r.kind}`,
          r.n,
          `${Math.round((r.n / (total || 1)) * 100)}%`,
          r.since,
        ],
        link: itemLink(TAB.script, r.script),
      })),
    },
  ];
}

export async function memoryView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const n = src.node;
  const none = Promise.resolve([] as QuerySeries[]);
  const [byPool, maxW, req, running] = await Promise.all([
    n ? range(ctx, `sum by (pool) (watchlog_phpfpm_workers_memory_bytes{${n}})`) : none,
    n ? range(ctx, `max by (pool) (watchlog_phpfpm_worker_memory_max_bytes{${n}})`) : none,
    range(ctx, `max by (pool) (watchlog_phpfpm_request_memory_bytes_max{${src.s}})`),
    n
      ? instant(ctx, `sum by (pool) (last_over_time(watchlog_phpfpm_workers_running{${n}}[${W}]))`)
      : none,
  ]);
  return [
    {
      id: 'byPool',
      title: `${I}.memoryByPool`,
      kind: 'stack',
      span: 2,
      unit: 'bytes',
      state: byPool.length ? 'ok' : 'empty',
      ...(n ? {} : { note: { key: `${I}.needsAgent` } }),
      series: byPool.map((r) => ({ name: r.labels.pool ?? '', points: pointsOf(r) })),
    },
    {
      id: 'largestWorker',
      title: `${I}.largestWorker`,
      kind: 'line',
      span: 1,
      unit: 'bytes',
      state: maxW.length ? 'ok' : 'empty',
      series: maxW.map((r) => ({ name: r.labels.pool ?? '', points: pointsOf(r) })),
    },
    {
      id: 'largestRequest',
      title: `${I}.largestRequest`,
      kind: 'line',
      span: 1,
      unit: 'bytes',
      state: req.length ? 'ok' : 'empty',
      note: { key: `${I}.largestRequestNote` },
      series: req.map((r) => ({ name: r.labels.pool ?? '', points: pointsOf(r) })),
    },
    {
      id: 'workersRunning',
      title: `${I}.workersRunning`,
      kind: 'table',
      span: 2,
      state: running.length ? 'ok' : 'empty',
      columns: [`${I}.col.pool`, `${I}.col.workers`],
      rows: running.map((r) => ({ cells: [r.labels.pool ?? '', r.points[0]?.[1] ?? null] })),
    },
  ];
}

export async function restartsView(ctx: PageContext): Promise<Panel[]> {
  const src = await sourceOf(ctx);
  const n = src.node;
  if (!n)
    return [
      {
        id: 'restarts',
        title: `${I}.restarts`,
        kind: 'line',
        span: 2,
        unit: 'count',
        state: 'empty',
        note: { key: `${I}.needsAgent` },
        series: [],
      },
    ];
  const w = Math.max(60, Math.floor(ctx.range / 60));
  const [events, started, total] = await Promise.all([
    range(ctx, `sum by (event) (increase(watchlog_phpfpm_log_events_total{${n}}[${w}s]))`),
    range(ctx, `sum by (pool) (increase(watchlog_phpfpm_workers_started_total{${n}}[${w}s]))`),
    instant(
      ctx,
      `sum by (pool, event) (increase(watchlog_phpfpm_log_events_total{${n}}[${ctx.range}s])) > 0`,
    ),
  ]);
  const EV_SEV: Record<string, Severity> = {
    killed: 'critical',
    crashed: 'critical',
    terminated: 'warning',
    max_children: 'warning',
  };
  return [
    {
      id: 'events',
      title: `${I}.events`,
      kind: 'stack',
      span: 2,
      unit: 'count',
      state: events.length ? 'ok' : 'empty',
      series: events
        .filter((r) => r.labels.event !== 'ptrace_denied')
        .map((r) => ({
          nameKey: `${I}.event.${r.labels.event ?? ''}`,
          points: pointsOf(r),
          ...(EV_SEV[r.labels.event ?? ''] ? { severity: EV_SEV[r.labels.event ?? ''] } : {}),
        })),
    },
    {
      id: 'started',
      title: `${I}.started`,
      kind: 'line',
      span: 2,
      unit: 'count',
      state: started.length ? 'ok' : 'empty',
      series: started.map((r) => ({ name: r.labels.pool ?? '', points: pointsOf(r) })),
    },
    {
      id: 'eventsTable',
      title: `${I}.eventsTable`,
      kind: 'table',
      span: 2,
      state: total.length ? 'ok' : 'empty',
      columns: [`${I}.col.pool`, `${I}.col.event`, `${I}.col.count`],
      rows: total
        .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))
        .map((r) => ({
          cells: [
            r.labels.pool ?? '',
            `${I}.event.${r.labels.event ?? ''}`,
            Math.round(r.points[0]?.[1] ?? 0),
          ],
          ...(EV_SEV[r.labels.event ?? ''] ? { severity: EV_SEV[r.labels.event ?? ''] } : {}),
        })),
    },
  ];
}

// ---- Setup ---------------------------------------------------------------------------------

/** What is read, what is missing or hidden, and the one step that adds the most. */
export async function setupPanels(ctx: PageContext): Promise<Panel[]> {
  const src: Src = await sourceOf(ctx);
  const n = src.node;
  const S = P + '.setup';
  const none = Promise.resolve([] as QuerySeries[]);
  const [full, logs, slowOn, ptrace, slowLines, config, readCost, conns] = await Promise.all([
    instant(ctx, `count(last_over_time(watchlog_phpfpm_request_duration_seconds{${src.s}}[1h]))`),
    n
      ? instant(ctx, `max by (path, state) (last_over_time(watchlog_phpfpm_log_info{${n}}[1h]))`)
      : none,
    n
      ? instant(ctx, `max by (pool, slowlog) (last_over_time(watchlog_phpfpm_pool_info{${n}}[1h]))`)
      : none,
    n
      ? instant(
          ctx,
          `sum(increase(watchlog_phpfpm_log_events_total{${n},event="ptrace_denied"}[24h]))`,
        )
      : none,
    n ? instant(ctx, `sum(increase(watchlog_phpfpm_slow_requests_logged_total{${n}}[24h]))`) : none,
    n ? instant(ctx, `max(last_over_time(watchlog_phpfpm_config_read{${n}}[1h]))`) : none,
    n ? instant(ctx, `sum(rate(watchlog_phpfpm_read_seconds_total{${n}}[15m]))`) : none,
    n ? instant(ctx, `count(last_over_time(watchlog_phpfpm_worker_connections{${n}}[1h]))`) : none,
  ]);
  const t = ctx.row.target as { kind: string };
  const k8s = t.kind === 'workload';
  const reading = logs.filter((l) => l.labels.state === 'reading');
  const ptraceDenied = (v(ptrace) ?? 0) > 0;
  const slowSeen = (v(slowLines) ?? 0) > 0;
  const slowOff = slowOn.length > 0 && slowOn.every((r) => r.labels.slowlog === 'off');
  const yes = (on: boolean, sev: Severity = 'warning') => (on ? {} : { severity: sev });
  const reads: Panel = {
    id: 'reads',
    title: `${S}.reads`,
    kind: 'table',
    span: 2,
    state: 'ok',
    ...(n
      ? {
          note: {
            key: `${S}.cost`,
            values: {
              cpu: v(readCost) === null ? '—' : `${Math.round((v(readCost) ?? 0) * 1000) / 10}%`,
            },
          },
        }
      : {}),
    columns: [`${S}.col.what`, `${S}.col.state`, `${S}.col.gives`],
    rows: [
      {
        cells: [`${S}.status`, src.status ? `${S}.on` : `${S}.off`, `${S}.statusGives`],
        ...yes(src.status),
      },
      {
        cells: [`${S}.full`, (v(full) ?? 0) > 0 ? `${S}.on` : `${S}.off`, `${S}.fullGives`],
        ...yes((v(full) ?? 0) > 0, 'info'),
      },
      {
        cells: [
          `${S}.logs`,
          reading.length
            ? `${S}.reading|${reading.map((l) => l.labels.path ?? '').join(', ')}`
            : n
              ? `${S}.notFound`
              : `${S}.noAgent`,
          `${S}.logsGives`,
        ],
        ...yes(reading.length > 0),
      },
      {
        cells: [
          `${S}.slowlog`,
          slowSeen
            ? `${S}.on`
            : ptraceDenied
              ? `${S}.noPtrace`
              : slowOff
                ? `${S}.off`
                : `${S}.notSeen`,
          `${S}.slowGives`,
        ],
        ...yes(slowSeen, 'info'),
      },
      {
        cells: [`${S}.workers`, n ? `${S}.on` : `${S}.noAgent`, `${S}.workersGives`],
        ...yes(!!n),
      },
      {
        cells: [
          `${S}.conns`,
          src.attribution === 'none'
            ? `${S}.unattributed`
            : (v(conns) ?? 0) > 0
              ? `${S}.on`
              : n
                ? `${S}.none`
                : `${S}.noAgent`,
          `${S}.connsGives`,
        ],
      },
      {
        cells: [
          `${S}.config`,
          (v(config) ?? 0) > 0 ? `${S}.on` : k8s ? `${S}.configPod` : `${S}.off`,
          `${S}.configGives`,
        ],
      },
    ],
  };
  const out: Panel[] = [reads];
  // The one step, in order of what it adds: the status page, then the slow log.
  if (!src.status)
    out.push({
      id: 'step-status',
      title: `${S}.stepStatus`,
      kind: 'code',
      span: 2,
      state: 'ok',
      lead: { key: `${S}.leadStatus` },
      code: `; the pool's configuration (www.conf)\npm.status_path = /status\n; when the pool listens on a socket, a TCP listener for the status page:\npm.status_listen = 127.0.0.1:9001`,
      foot: { key: `${S}.footReload` },
    });
  else if (!slowSeen)
    out.push({
      id: 'step-slowlog',
      title: `${S}.stepSlow`,
      kind: 'code',
      span: 2,
      state: 'ok',
      lead: { key: ptraceDenied ? `${S}.leadPtrace` : `${S}.leadSlow` },
      code: k8s
        ? `# the pool's configuration (www.conf)\nrequest_slowlog_timeout = 1s\nslowlog = /proc/self/fd/2\n\n# the PHP-FPM container (PHP-FPM traces its own workers)\nsecurityContext:\n  capabilities:\n    add: ["SYS_PTRACE"]`
        : `; the pool's configuration (www.conf)\nrequest_slowlog_timeout = 1s\nslowlog = /var/log/php-fpm/$pool.slow.log\n\n# in a container, PHP-FPM traces its own workers:\n#   docker run --cap-add SYS_PTRACE …  (Compose: cap_add: [SYS_PTRACE])`,
      foot: { key: `${S}.footSlow` },
    });
  return out;
}

export async function connectionTab(ctx: PageContext): Promise<Panel[]> {
  return [...(await setupPanels(ctx)), ...(await genericPage.tabs[0]!.panels(ctx))];
}
