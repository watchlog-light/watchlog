// SPDX-License-Identifier: AGPL-3.0-only
// Redis's and Valkey's page on one scroll (1.7, docs/dev/application-page.md; the design
// AppRedis): "Right now", the chart (Memory against maxmemory, Commands, Hit rate, Clients),
// 01 who uses what (the busiest clients and the heaviest commands, as two lists: Redis doesn't
// say which client sends which command), 02 what fills the memory (key prefixes, worst first),
// 03 why it is slow or full, and the cards (Persistence, Replication, Clients and buffers,
// Streams when there are any). Every earlier tab stays a view in a drawer.
//
// One source per number: the hero's four numbers are the chart's lines at their end (memory,
// the commands' sum, the hit rate, evictions); the hero's cause is the first of "Why it is slow
// or full", built once here and given to the item drawers with the same shares.
import { duration } from './mysql.js';
import { bytes } from './owners.js';
import { ownersOf } from './db-deep.js';
import { clientRows } from './rabbitmq-clients.js';
import { aligned } from './rabbitmq-tabs.js';
import { chartMarkers, lastBefore, redChanges, type Marker } from './changes.js';
import { history, readPage, showsNow, zoomed } from './one-page.js';
import { instant, one, peaks, pointsOf, range, valueOf, windowOf } from './query.js';
import * as deep from './redis-deep.js';
import {
  changeMarkers,
  clientDrawer,
  clientId,
  shortName,
  stateValues,
  type ClientRow,
} from './queue-clients.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  CausesPanel,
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
} from './types.js';
import { NOT_KNOWN } from './types.js';

const P = 'integrations.redis.page';
/** Findings about the settings, not about now: never the hero's sentence. */
export const ADVICE = new Set([
  'no_password',
  'no_maxmemory',
  'noeviction_cache',
  'no_persistence_store',
  'overcommit_off',
  'thp_always',
  'backlog_short',
]);

/** The commands drawn one by one in the Commands view; the rest stack as one. */
export const TOP_COMMANDS = 5;
const COMMAND_TONES = ['blue', 'green', 'violet', 'amber', 'red'] as const;

/**
 * The Commands view's stack: the busiest commands by name (by their calls over the range), then
 * the rest summed, so the stack's top is every command's sum, as the hero's commands a second.
 */
export function topCommands(
  commands: QuerySeries[],
  n = TOP_COMMANDS,
): { id: string; name?: string; points: Point[] }[] {
  const times = [...new Set(commands.flatMap((s) => s.points.map((p) => p[0])))].sort(
    (a, b) => a - b,
  );
  const total = (s: QuerySeries) => s.points.reduce((a, p) => a + (p[1] ?? 0), 0);
  const ranked = commands.filter((s) => total(s) > 0).sort((a, b) => total(b) - total(a));
  const at = (s: QuerySeries) => new Map(s.points.map((p) => [p[0], p[1] ?? 0]));
  const out: { id: string; name?: string; points: Point[] }[] = ranked.slice(0, n).map((s) => {
    const m = at(s);
    const c = s.labels.command ?? '';
    return { id: c, name: c.toUpperCase(), points: times.map((t) => [t, m.get(t) ?? 0] as Point) };
  });
  const rest = ranked.slice(n);
  if (rest.length) {
    const ms = rest.map(at);
    out.push({
      id: 'other',
      points: times.map((t) => [t, ms.reduce((a, m) => a + (m.get(t) ?? 0), 0)] as Point),
    });
  }
  return out;
}

/** The last value of a line, or null. */
export const lastOf = (pts: Point[]): number | null => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1];
  return null;
};
const pct = (x: number) => Math.round(x * 100);
/** A link's id, for the kinds that have one. */
const idOf = (l: Link | undefined): string | undefined => (l && 'id' in l ? l.id : undefined);
/** The window of a rate a peak is taken of, and of "now"'s: an hour chart's. */
const RATE = '120s';
const rateWin = (ctx: PageContext) =>
  `${Math.max(120, 2 * windowOf(ctx.range, ctx.now, ctx.step).step)}s`;

/** The chart's lines. */
export interface RedisLines {
  used: Point[];
  max: Point[];
  hit: Point[];
  evicted: Point[];
  commands: QuerySeries[];
  connected: Point[];
  blocked: Point[];
  prefixSeries: QuerySeries[];
}

/** Every number the page shows, each read once. */
export interface RedisData extends RedisLines {
  /** When the evictions going on now began; null when none, or over six hours ago. */
  evictingSince: number | null;
  /** When the memory went over 90 % of its maximum, the same way. */
  fullSince: number | null;
  prefixes: Awaited<ReturnType<typeof deep.prefixStats>>['rows'];
  stats: Awaited<ReturnType<typeof deep.commandStats>>;
  groups: deep.GroupStat[];
  clients: ClientRow[];
  listed: ReturnType<typeof deep.clientRows>;
  maxclients: number | null;
  policy: string | null;
  mainThread: number | null;
  lastSave: number | null;
  saveOk: number | null;
  aof: number | null;
  aofOk: number | null;
  primary: boolean;
  replicasOnline: number | null;
  replicasKnown: number | null;
  replicaLag: number | null;
  linkUp: number | null;
  bufferRatio: number | null;
  fit: Awaited<ReturnType<typeof deep.nextSave>>;
  slow: deep.SlowEntry[];
  reasons: Reason[];
  now: number;
}

/**
 * The chart's lines over the page's window. Memory, evictions and clients keep each step's peak:
 * at 6 hours a step is 10 minutes, and evictions that lasted 5 fell between two points.
 */
export async function redisLines(ctx: PageContext): Promise<RedisLines> {
  const s = one(ctx.row.id);
  const w = rateWin(ctx);
  const [used, max, hit, evicted, commands, connected, blocked, prefixSeries] = await Promise.all([
    peaks(ctx, `max(watchlog_redis_memory_used_bytes{${s}})`),
    range(ctx, `max(watchlog_redis_memory_max_bytes{${s}} > 0)`),
    range(
      ctx,
      `sum(rate(watchlog_redis_keyspace_hits_total{${s}}[${w}])) / (sum(rate(watchlog_redis_keyspace_hits_total{${s}}[${w}])) + sum(rate(watchlog_redis_keyspace_misses_total{${s}}[${w}])) > 0)`,
    ),
    peaks(ctx, `sum(rate(watchlog_redis_evicted_keys_total{${s}}[${RATE}]))`),
    range(ctx, `sum by (command) (rate(watchlog_redis_command_calls_total{${s}}[${w}]))`),
    peaks(ctx, `max(watchlog_redis_connected_clients{${s}})`),
    peaks(ctx, `sum(watchlog_redis_blocked_clients{${s}})`),
    peaks(
      ctx,
      `sum by (prefix) (max by (prefix, member) (watchlog_redis_prefix_memory_bytes{${s}}))`,
    ),
  ]);
  return {
    used: pointsOf(used[0]),
    max: pointsOf(max[0]),
    hit: pointsOf(hit[0]),
    evicted: pointsOf(evicted[0]),
    commands,
    connected: pointsOf(connected[0]),
    blocked: pointsOf(blocked[0]),
    prefixSeries,
  };
}

export async function redisData(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<RedisData> {
  const s = one(ctx.row.id);
  const past = history(ctx);
  const [
    lines,
    evictions,
    fullness,
    prefixes,
    stats,
    groups,
    clients,
    owners,
    maxclients,
    policy,
    mainThread,
    lastSave,
    saveOk,
    aof,
    aofOk,
    primary,
    replicasOnline,
    replicasKnown,
    replicaLag,
    linkUp,
    bufferRatio,
    cow,
    rss,
    reasons,
  ] = await Promise.all([
    redisLines(ctx),
    range(past, `sum(rate(watchlog_redis_evicted_keys_total{${s}}[${RATE}]))`),
    range(
      past,
      `max(watchlog_redis_memory_used_bytes{${s}}) / max(watchlog_redis_memory_max_bytes{${s}} > 0) >bool 0.9`,
    ),
    deep.prefixStats(ctx),
    deep.commandStats(ctx),
    deep.groupStats(ctx),
    clientRows(ctx),
    ownersOf(ctx),
    instant(ctx, `max(watchlog_redis_maxclients{${s}})`),
    instant(ctx, `max by (policy) (watchlog_redis_maxmemory_policy_info{${s}})`),
    instant(ctx, `max(rate(watchlog_redis_main_thread_cpu_seconds_total{${s}}[5m]))`),
    instant(ctx, `max(watchlog_redis_rdb_last_save_timestamp_seconds{${s}})`),
    instant(ctx, `min(watchlog_redis_rdb_last_save_ok{${s}})`),
    instant(ctx, `max(watchlog_redis_aof_enabled{${s}})`),
    instant(ctx, `min(watchlog_redis_aof_last_write_ok{${s}})`),
    instant(ctx, `max(watchlog_redis_is_primary{${s}})`),
    instant(ctx, `sum(watchlog_redis_replica_online{${s}})`),
    instant(ctx, `max(watchlog_redis_connected_replicas{${s}})`),
    instant(ctx, `max(watchlog_redis_replica_offset_lag_bytes{${s}})`),
    instant(ctx, `min(watchlog_redis_master_link_up{${s}})`),
    instant(ctx, `max(watchlog_redis_client_output_buffer_ratio{${s}})`),
    instant(ctx, `max(watchlog_redis_rdb_cow_bytes{${s}})`),
    instant(ctx, `max(watchlog_redis_memory_rss_bytes{${s}})`),
    reasonsOf(ctx),
  ]);
  const ex = deep.extraOf(ctx);
  return {
    ...lines,
    evictingSince: evictionStart(pointsOf(evictions[0])),
    fullSince: evictionStart(pointsOf(fullness[0])),
    prefixes: prefixes.rows,
    stats,
    groups,
    clients,
    listed: deep.clientRows(ex, owners),
    maxclients: valueOf(maxclients),
    policy: policy[0]?.labels.policy ?? null,
    mainThread: valueOf(mainThread),
    lastSave: valueOf(lastSave),
    saveOk: valueOf(saveOk),
    aof: valueOf(aof),
    aofOk: valueOf(aofOk),
    primary: valueOf(primary) !== 0,
    replicasOnline: valueOf(replicasOnline),
    replicasKnown: valueOf(replicasKnown),
    replicaLag: valueOf(replicaLag),
    linkUp: valueOf(linkUp),
    bufferRatio: valueOf(bufferRatio),
    fit: await deep.nextSave(ctx, valueOf(cow), valueOf(rss)),
    slow: [...(ex.slowlog ?? [])].filter((x) => x.at * 1000 >= ctx.now - 3_600_000),
    reasons,
    now: ctx.now,
  };
}

/** The numbers "now", each the end of its chart line. */
export function nowOf(d: RedisData) {
  const used = lastOf(d.used);
  const max = lastOf(d.max);
  const evPerSec = lastOf(d.evicted) ?? 0;
  const ops = d.commands.length
    ? d.commands.reduce((a, c) => a + (lastOf(c.points) ?? 0), 0)
    : null;
  return {
    used,
    max,
    ratio: used !== null && max ? used / max : null,
    hit: lastOf(d.hit),
    ops,
    evMin: evPerSec * 60,
  };
}

/** When evictions started: the first point of the last run above zero in the range. */
export function evictionStart(points: Point[]): number | null {
  let start: number | null = null;
  for (let i = points.length - 1; i >= 0; i--) {
    if ((points[i]![1] ?? 0) <= 0) break;
    start = points[i]![0];
  }
  return start !== null && points[0] && start > points[0][0] ? start : null;
}

/** The row of WatchLog's own key sample among the commands. */
export const SAMPLE = 'watchlog:sample';

/**
 * WatchLog's key sample's calls of one command, a second (ADR-247). Per name sampled it
 * sends one MEMORY USAGE, one TYPE and one PTTL, and a SCAN per hundred names (COUNT 100).
 * Applications hardly send MEMORY USAGE, so its calls are the names sampled a second.
 */
function sampled(command: string, calls: number, names: number): number {
  if (command === 'memory|usage') return calls;
  if (command === 'type' || command === 'pttl') return Math.min(calls, names);
  if (command === 'scan') return Math.min(calls, names / 100);
  return 0;
}

/**
 * Each command's share of the time Redis spends on commands (15 min). WatchLog's key sample
 * is one row of its own (SAMPLE), its calls taken out of the commands it sends, so the
 * application's commands read as the application's.
 */
export function timeShares(stats: RedisData['stats']) {
  const names = stats.find((x) => x.command === 'memory|usage')?.calls ?? 0;
  let own = 0;
  let ownTime = 0;
  const time = stats.flatMap((x) => {
    const mine = sampled(x.command, x.calls, names);
    own += mine;
    ownTime += (x.mean ?? 0) * mine;
    const calls = x.calls - mine;
    return calls > 1e-9 || mine === 0 ? [{ ...x, calls, time: (x.mean ?? 0) * calls }] : [];
  });
  if (own > 0)
    time.push({
      command: SAMPLE,
      calls: own,
      mean: ownTime / own,
      p50: null,
      p99: null,
      p999: null,
      failed: 0,
      time: ownTime,
    });
  const total = time.reduce((a, x) => a + x.time, 0);
  return time
    .map((x) => ({ ...x, share: total > 0 ? x.time / total : 0 }))
    .sort((a, b) => b.share - a.share);
}

// ---- Why it is slow or full ---------------------------------------------------------

type Cause = CausesPanel['items'][number];

/** The causes, worst first; the hero says the first. */
export function causesOf(d: RedisData): Cause[] {
  const n = nowOf(d);
  const out: Cause[] = [];
  const evStart = d.evictingSince;
  const big = d.prefixes.find((x) => x.prefix !== 'other');
  const grew = big && big.share2h !== null ? big.share - big.share2h : null;
  const full = n.evMin > 0 || (n.ratio !== null && n.ratio > 0.9);
  const sev: Severity = n.evMin > 0 || (n.ratio ?? 0) > 0.98 ? 'critical' : 'warning';
  // "{from}% two hours ago" only when it grew: the same share then and now says nothing.
  const grows = (grew ?? 0) >= deep.PREFIX_GREW;
  if (full && big && big.share >= 0.3 && (grows || (big.ttl ?? 1) < 0.5)) {
    out.push({
      id: 'prefix',
      share: big.share,
      title: { key: `${P}.causes.prefix.${(big.ttl ?? 1) < 0.5 ? 'title' : 'titleGrows'}` },
      text: {
        key: `${P}.causes.prefix.${grows ? 'text' : 'textNow'}`,
        values: {
          name: deep.star(big.prefix),
          pct: pct(big.share),
          from: grows ? pct(big.share2h!) : null,
          noTtl: big.ttl === null ? 0 : pct(1 - big.ttl),
        },
      },
      phrase: `${P}.ev.sampler|${P}.ev.ttl`,
      perMinute: n.evMin > 0 ? Math.round(n.evMin) : null,
      since: evStart,
      severity: sev,
      link: deep.itemLink('prefix', big.prefix, deep.star(big.prefix)),
    });
  } else if (full) {
    out.push({
      id: 'full',
      share: 1,
      title: { key: `${P}.causes.full.title` },
      text: {
        key: `${P}.causes.full.${n.evMin > 0 ? 'evicting' : 'text'}`,
        values: { pct: pct(n.ratio ?? 1), name: d.policy ?? 'noeviction' },
      },
      phrase: `${P}.ev.evicted|${P}.ev.policy`,
      perMinute: n.evMin > 0 ? Math.round(n.evMin) : null,
      since: evStart,
      severity: sev,
    });
  }
  // One command holds the main thread: saturated, or an O(N) command in the slow log.
  const on = d.slow.filter((x) => deep.ON_COMMANDS.test(x.command));
  const shares = timeShares(d.stats).filter((x) => x.command !== SAMPLE);
  const saturated = d.mainThread !== null && d.mainThread >= 0.9;
  if (saturated || on.length) {
    const slowCmd = on[0]?.command.split(' ')[0]?.toLowerCase();
    const top = (slowCmd ? shares.find((x) => x.command === slowCmd) : undefined) ?? shares[0];
    if (top)
      out.push({
        id: 'command',
        share: top.share,
        title: { key: `${P}.causes.command.${saturated ? 'title' : 'titleSlow'}` },
        text: {
          key: `${P}.causes.command.text`,
          values: {
            name: top.command.toUpperCase(),
            pct: pct(top.share),
            mean: top.mean === null ? '–' : ms(top.mean),
            main: d.mainThread === null ? '–' : pct(d.mainThread),
          },
        },
        phrase: `${P}.ev.commandstats|${P}.ev.slowlog`,
        perMinute: on.length ? Math.round(on.length / 60) || null : null,
        since: on.length ? Math.min(...on.map((x) => x.at)) : null,
        severity: saturated ? 'critical' : 'warning',
        link: deep.itemLink('command', top.command, top.command.toUpperCase()),
      });
  }
  for (const g of d.groups.filter(deep.orphaned).slice(0, 2))
    out.push({
      id: `group:${g.stream}/${g.group}`,
      share: 1,
      title: { key: `${P}.causes.group.title` },
      text: {
        key: `${P}.causes.group.text`,
        values: { name: `${g.stream} → ${g.group}`, n: (g.lag ?? g.pending).toLocaleString('en') },
      },
      phrase: `${P}.ev.xinfo`,
      perMinute: null,
      since: null,
      severity: 'critical',
      link: deep.itemLink('group', `${g.stream}\u0000${g.group}`, `${g.stream} → ${g.group}`),
    });
  if (d.fit && !d.fit.fits)
    out.push({
      id: 'save',
      share: 1,
      title: { key: `${P}.causes.save.title` },
      text: {
        key: `${P}.causes.save.text`,
        values: { need: bytes(d.fit.need), left: bytes(d.fit.left) },
      },
      phrase: `${P}.ev.cow`,
      perMinute: null,
      since: null,
      severity: 'warning',
    });
  // What the reasons know besides: a failed save, a lost replica, refused clients, a buffer.
  for (const r of d.reasons)
    if (
      [
        'save_failed',
        'replica_down',
        'clients_rejected',
        'client_buffer_near_limit',
        'cluster_unhealthy',
        'sentinel_master_down',
      ].includes(r.code)
    )
      out.push({
        id: r.code,
        share: 1,
        title: { key: `${P}.causes.${r.code}` },
        text: { key: `integrations.reasons.${r.code}`, values: r.facts },
        phrase: `${P}.ev.${r.code}`,
        perMinute: null,
        since: null,
        severity: r.severity === 'critical' ? 'critical' : 'warning',
      });
  return out;
}

const ms = (s: number) =>
  s >= 1
    ? `${+s.toFixed(1)} s`
    : s >= 0.001
      ? `${+(s * 1000).toFixed(1)} ms`
      : `${Math.round(s * 1e6)} µs`;

export function causesPanel(items: Cause[]): CausesPanel {
  return {
    id: 'causes',
    title: `${P}.causes.title`,
    kind: 'causes',
    span: 1,
    state: 'ok',
    items,
    quiet: { key: `${P}.causes.quiet` },
  };
}

// ---- The hero -------------------------------------------------------------------------

/** The client that sends most of the bytes Redis receives, when one clearly does (≥ 50%). */
export function topSender(clients: ClientRow[]): { c: ClientRow; share: number } | null {
  const total = clients.reduce((a, c) => a + (c.sends ?? 0), 0);
  const top = [...clients].sort((a, b) => (b.sends ?? 0) - (a.sends ?? 0))[0];
  if (!top || !total || (top.sends ?? 0) / total < 0.5) return null;
  return { c: top, share: (top.sends ?? 0) / total };
}

/**
 * The change the memory filled after: the sender's last one before the evictions began, else
 * (none yet) before the memory was nearly full. The same release rolled out twice is two
 * markers, and the older one explained nothing (1.26.3).
 */
export const changeOf = (d: RedisData, markers: Marker[]): Marker | undefined =>
  lastBefore(
    redChanges(markers).filter((m) => m.kind === 'event'),
    d.evictingSince ?? (nowOf(d).evMin > 0 ? null : d.fullSince),
  );

export function heroOf(d: RedisData, causes: Cause[], markers: ChartPanel['markers']): HeroPanel {
  const n = nowOf(d);
  const numbers: HeroPanel['numbers'] = [
    n.ratio !== null
      ? {
          id: 'memory',
          labelKey: `${P}.n.memory`,
          value: n.ratio,
          unit: 'ratio',
          sub: { key: `${P}.n.memoryOf`, values: { used: bytes(n.used ?? 0), max: bytes(n.max!) } },
          ...(n.ratio > 0.9
            ? { severity: (n.ratio > 0.98 ? 'critical' : 'warning') as Severity }
            : {}),
        }
      : {
          id: 'memory',
          labelKey: `${P}.n.memoryUsed`,
          value: n.used,
          unit: 'bytes',
          sub: { key: `${P}.n.noMax` },
        },
    {
      id: 'hit',
      labelKey: `${P}.n.hit`,
      value: n.hit,
      unit: 'ratio',
    },
    { id: 'ops', labelKey: `${P}.n.ops`, value: n.ops, unit: 'per_second' },
    {
      id: 'evicted',
      labelKey: `${P}.n.evicted`,
      value: Math.round(n.evMin),
      unit: 'count',
      ...(n.evMin > 0 ? { severity: 'critical' as Severity } : {}),
    },
  ];
  const base = { id: 'hero', title: `${P}.hero.title`, span: 2 as const, state: 'ok' as const };
  const first = causes[0];
  // Advice about the settings (no password, no persistence…) stays in the cards and the checks:
  // "Right now" is about what happens now.
  const bad = d.reasons.filter(
    (r) => (r.severity === 'critical' || r.severity === 'warning') && !ADVICE.has(r.code),
  );
  if (!first && !bad.length) {
    return {
      ...base,
      kind: 'hero',
      severity: 'ok',
      sentence: { key: `${P}.hero.healthy` },
      cause: [
        n.ratio !== null
          ? {
              key: `${P}.hero.healthyLine`,
              values: { hit: n.hit === null ? '–' : pct(n.hit), mem: pct(n.ratio) },
            }
          : { key: `${P}.hero.healthyNoMax`, values: { hit: n.hit === null ? '–' : pct(n.hit) } },
      ],
      numbers,
    };
  }
  if (!first) {
    const r = bad[0]!;
    return {
      ...base,
      kind: 'hero',
      severity: r.severity,
      sentence: { key: `integrations.reasons.${r.code}`, values: r.facts },
      target: 'cards',
      ...(r.links?.[0] && r.links[0].kind !== 'alert' ? { open: r.links[0] as Link } : {}),
      numbers,
    };
  }
  const cause: Text[] = [{ key: first.text.key, values: first.text.values }];
  let open: Link | undefined;
  let sentence: Text;
  switch (first.id) {
    case 'prefix':
    case 'full': {
      sentence = { key: `${P}.hero.${n.evMin > 0 ? 'evicting' : 'nearlyFull'}` };
      if (n.evMin > 0)
        cause.push({
          key: first.since ? `${P}.hero.evictedSince` : `${P}.hero.evicted`,
          values: {
            n: Math.round(n.evMin).toLocaleString('en'),
            at: first.since,
            policy: d.policy ?? '–',
          },
        });
      const top = topSender(d.clients);
      if (top) {
        const name = shortName(top.c);
        const ev = changeOf(d, markers);
        cause.push(
          ev
            ? {
                key: `${P}.hero.senderAfter`,
                values: {
                  name,
                  share: pct(top.share),
                  change: String(ev.text.values?.title ?? ''),
                  changeAt: ev.at,
                },
              }
            : { key: `${P}.hero.sender`, values: { name, share: pct(top.share) } },
        );
        if (top.c.link) open = top.c.link;
      }
      break;
    }
    case 'command':
      sentence = {
        key: `${P}.hero.${(d.mainThread ?? 0) >= 0.9 ? 'saturated' : 'slowCommand'}`,
      };
      break;
    case 'save':
      sentence = { key: `${P}.hero.save` };
      break;
    default:
      sentence = first.id.startsWith('group:')
        ? { key: `${P}.hero.group` }
        : { key: first.title.key };
  }
  return {
    ...base,
    kind: 'hero',
    severity: first.severity,
    sentence,
    cause,
    target: 'causes',
    ...(open ? { open } : {}),
    numbers,
  };
}

// ---- The chart --------------------------------------------------------------------------

export function chartOf(d: RedisData, markers: ChartPanel['markers']): ChartPanel {
  const top = d.prefixes.find((x) => x.prefix !== 'other');
  const topSeries = top ? d.prefixSeries.find((x) => x.labels.prefix === top.prefix) : undefined;
  const cmds = topCommands(d.commands);
  return {
    id: 'chart',
    title: `${P}.chart.title`,
    kind: 'chart',
    span: 2,
    state: d.used.length ? 'ok' : 'empty',
    views: [
      {
        id: 'memory',
        titleKey: `${P}.chart.memory`,
        unit: 'bytes',
        series: [
          { id: 'used', nameKey: `${P}.chart.used`, tone: 'blue', points: d.used, gradient: true },
          ...(top && topSeries
            ? [
                {
                  id: 'prefix',
                  nameKey: `${P}.chart.prefix`,
                  tone: 'amber' as const,
                  points: pointsOf(topSeries),
                },
              ]
            : []),
          ...(d.max.length
            ? [{ id: 'max', nameKey: `${P}.chart.maxmemory`, tone: 'grey' as const, points: d.max }]
            : []),
        ],
      },
      {
        id: 'commands',
        titleKey: `${P}.chart.commands`,
        unit: 'per_second',
        totalKey: `${P}.chart.allCommands`,
        series: cmds.map((c, i) => ({
          id: c.id,
          ...(c.name !== undefined ? { name: c.name } : { nameKey: `${P}.chart.otherCommands` }),
          tone: c.name !== undefined ? COMMAND_TONES[i % COMMAND_TONES.length]! : ('grey' as const),
          points: c.points,
          stacked: true,
          ...(i === 0 ? { gradient: true } : {}),
        })),
      },
      {
        id: 'hits',
        titleKey: `${P}.chart.hits`,
        unit: 'ratio',
        series: [
          { id: 'hit', nameKey: `${P}.chart.hitRate`, tone: 'green', points: d.hit },
          {
            id: 'evicted',
            nameKey: `${P}.chart.evicted`,
            tone: 'red',
            points: d.evicted,
            right: 'per_second',
          },
        ],
      },
      {
        id: 'clients',
        titleKey: `${P}.chart.clients`,
        unit: 'count',
        series: [
          {
            id: 'connected',
            nameKey: `${P}.chart.connected`,
            tone: 'blue',
            points: d.connected,
            gradient: true,
          },
          { id: 'blocked', nameKey: `${P}.chart.blocked`, tone: 'amber', points: d.blocked },
        ],
      },
    ],
    markers,
  };
}

// ---- 01 Who uses what --------------------------------------------------------------------

export function flowOf(d: RedisData): SankeyPanel {
  const nodes: SankeyNode[] = [];
  if (d.clients.length) {
    for (const c of d.clients.slice(0, 6))
      nodes.push({
        id: clientId(c),
        name: c.name,
        value: (c.sends ?? 0) + (c.receives ?? 0),
        text:
          c.severity && c.state.key === 'ended'
            ? { key: `${P}.flow.ended`, values: stateValues(c, d.now) }
            : {
                key: `${P}.flow.client`,
                values: {
                  sent: `${bytes(c.sends ?? 0)}/s`,
                  received: `${bytes(c.receives ?? 0)}/s`,
                },
              },
        ...(c.severity ? { severity: c.severity } : {}),
        link: { kind: 'item', tab: 'client', id: clientId(c), name: c.name },
      });
  } else {
    // No network flows: the clients Redis itself lists (CLIENT LIST), by connections.
    for (const c of d.listed.slice(0, 6))
      nodes.push({
        id: idOf(c.link) ?? c.name,
        name: c.name,
        value: c.connections,
        text: {
          key: c.cmd ? `${P}.flow.listed` : `${P}.flow.listedNoCmd`,
          values: { n: c.connections, cmd: c.cmd.toUpperCase() },
        },
        ...(idOf(c.link)
          ? { link: { kind: 'item' as const, tab: 'client', id: idOf(c.link)!, name: c.name } }
          : {}),
      });
  }
  const commands: SankeyNode[] = timeShares(d.stats)
    .slice(0, 6)
    .map((x) => ({
      id: x.command,
      name: x.command === SAMPLE ? 'WatchLog' : x.command.toUpperCase(),
      ...(x.command === SAMPLE ? { nameKey: `${P}.flow.sample` } : {}),
      value: x.calls,
      text: {
        key: `${P}.flow.command`,
        values: {
          rate:
            x.calls >= 10
              ? Math.round(x.calls).toLocaleString('en')
              : x.calls >= 0.1 || x.calls === 0
                ? +x.calls.toFixed(1)
                : '< 0.1',
          pct: pct(x.share),
          mean: x.mean === null ? '–' : ms(x.mean),
        },
      },
      ...(deep.ON_COMMANDS.test(x.command.toUpperCase()) && x.share >= 0.3
        ? { severity: 'warning' as Severity }
        : {}),
      ...(x.command === SAMPLE
        ? {}
        : { link: deep.itemLink('command', x.command, x.command.toUpperCase()) }),
    }));
  return {
    id: 'flow',
    title: `${P}.flow.title`,
    kind: 'sankey',
    span: 2,
    state: nodes.length || commands.length ? 'ok' : 'empty',
    note: { key: d.clients.length ? `${P}.flow.note` : `${P}.flow.noteListed` },
    unit: 'per_second',
    left: nodes,
    right: commands,
    links: [],
    pairs: false,
  };
}

// ---- 02 What fills the memory ------------------------------------------------------------

export function rowsOf(d: RedisData, causes: Cause[]): RowsPanel {
  const cause = causes.find((c) => c.id === 'prefix');
  const list = d.prefixes.filter((x) => x.prefix !== 'other');
  const sevOf = (x: (typeof list)[number]): Severity | undefined => {
    const g = x.share2h === null ? 0 : x.share - x.share2h;
    if (cause?.link?.kind === 'item' && cause.link.id === x.prefix) return cause.severity;
    return g >= 0.05 && (x.ttl ?? 1) < 0.5 ? 'warning' : undefined;
  };
  const rank = (s: Severity | undefined) => (s === 'critical' ? 0 : s === 'warning' ? 1 : 2);
  const rows = list
    .map((x) => ({ x, sev: sevOf(x) }))
    .sort((a, b) => rank(a.sev) - rank(b.sev) || b.x.bytes - a.x.bytes)
    .slice(0, 8);
  return {
    id: 'prefixes',
    title: `${P}.rows.title`,
    kind: 'rows',
    span: 1,
    state: rows.length ? 'ok' : 'empty',
    note: { key: `${P}.rows.note` },
    more: { key: `${P}.rows.all`, tab: 'memory' },
    rows: rows.map(({ x, sev }) => {
      const g = x.share2h === null ? null : x.share - x.share2h;
      const noTtl = x.ttl !== null && x.ttl < 0.5;
      const pill: Text =
        g !== null && g >= 0.05 && noTtl
          ? { key: `${P}.rows.noTtlGrowing`, values: { pt: pct(g) } }
          : g !== null && g >= 0.05
            ? { key: `${P}.rows.growing`, values: { pt: pct(g) } }
            : noTtl
              ? { key: `${P}.rows.noTtl`, values: { pct: pct(1 - (x.ttl ?? 0)) } }
              : { key: `${P}.rows.fine` };
      return {
        id: x.prefix,
        name: deep.star(x.prefix),
        ...(x.type ? { sub: x.type } : {}),
        pill: { text: pill, ...(sev ? { severity: sev } : {}) },
        values: [
          { value: x.share, unit: 'ratio' as const },
          { value: Math.round(x.keys), unit: 'count' as const },
          { value: x.ttl, unit: 'ratio' as const },
        ],
        ...(sev ? { severity: sev } : {}),
        spark: pointsOf(d.prefixSeries.find((s) => s.labels.prefix === x.prefix)),
        link: deep.itemLink('prefix', x.prefix, deep.star(x.prefix)),
      };
    }),
    total: list.length,
  };
}

// ---- The cards ---------------------------------------------------------------------------

export function cardsOf(d: RedisData, now: number): SummariesPanel {
  const cards: SummariesPanel['cards'] = [];
  // Persistence: since the last save, whether the next one fits.
  const saveOff = d.lastSave === null && (d.aof ?? 0) === 0;
  const since = d.lastSave ? Math.max(0, Math.floor(now / 1000) - d.lastSave) : null;
  const failed = d.saveOk === 0 || ((d.aof ?? 0) > 0 && d.aofOk === 0);
  const fits = d.fit;
  cards.push({
    id: 'persistence',
    titleKey: `${P}.cards.persistence`,
    value: saveOff ? null : since,
    unit: 'seconds',
    words: {
      key: saveOff
        ? `${P}.cards.saveOff`
        : since === null
          ? `${P}.cards.saveUnknown`
          : `${P}.cards.sinceSave`,
    },
    text: failed
      ? { key: `${P}.cards.saveFailed` }
      : fits
        ? {
            key: fits.fits ? `${P}.cards.fits` : `${P}.cards.wontFit`,
            values: {
              need: bytes(fits.need),
              left: bytes(fits.left),
              aof: (d.aof ?? 0) > 0 ? 'on' : 'off',
            },
          }
        : { key: (d.aof ?? 0) > 0 ? `${P}.cards.aofOn` : `${P}.cards.aofOff` },
    bar: fits
      ? [
          {
            share: Math.min(1, fits.need / Math.max(1, fits.need + fits.left)),
            tone: fits.fits ? 'blue' : 'red',
          },
          { share: Math.max(0, fits.left / Math.max(1, fits.need + fits.left)), tone: 'empty' },
        ]
      : [{ share: 1, tone: failed ? 'red' : 'green' }],
    legend: fits
      ? [
          {
            text: { key: `${P}.cards.forkNeeds`, values: { v: bytes(fits.need) } },
            tone: fits.fits ? 'blue' : 'red',
          },
          { text: { key: `${P}.cards.left`, values: { v: bytes(fits.left) } }, tone: 'empty' },
        ]
      : d.saveOk === null && !failed
        ? []
        : [
            {
              text: { key: failed ? `${P}.cards.lastFailed` : `${P}.cards.lastOk` },
              tone: failed ? 'red' : 'green',
            },
          ],
    ...(failed
      ? { severity: 'critical' as Severity }
      : fits && !fits.fits
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'persistence',
  });
  // Replication: a primary's replicas in sync, or a replica's link.
  const known = Math.max(d.replicasKnown ?? 0, d.replicasOnline ?? 0);
  const online = d.replicasOnline ?? 0;
  const linkDown = !d.primary && d.linkUp === 0;
  cards.push({
    id: 'replication',
    titleKey: `${P}.cards.replication`,
    // A replica has a link, up or down: words, not a count.
    value: d.primary && known ? online : null,
    unit: 'count',
    words: {
      key: d.primary
        ? known
          ? `${P}.cards.replicas`
          : `${P}.cards.noReplicas`
        : d.linkUp === null
          ? NOT_KNOWN
          : linkDown
            ? `${P}.cards.linkDown`
            : `${P}.cards.linkUp`,
      values: { of: known },
    },
    text: d.primary
      ? known
        ? { key: `${P}.cards.behind`, values: { size: bytes(d.replicaLag ?? 0) } }
        : { key: `${P}.cards.noReplica` }
      : { key: linkDown ? `${P}.cards.replicaDown` : `${P}.cards.replicaOk` },
    bar: known
      ? [
          { share: online / known, tone: 'green' },
          { share: (known - online) / known, tone: 'red' },
        ]
      : [{ share: 1, tone: linkDown ? 'red' : 'empty' }],
    legend: known
      ? [
          { text: { key: `${P}.cards.inSync`, values: { n: online } }, tone: 'green' },
          ...(known > online
            ? [
                {
                  text: { key: `${P}.cards.down`, values: { n: known - online } },
                  tone: 'red' as const,
                },
              ]
            : []),
        ]
      : [],
    ...((d.primary && known > online) || linkDown ? { severity: 'critical' as Severity } : {}),
    open: 'replication',
  });
  // Clients and buffers.
  const conn = lastOf(d.connected);
  const blocked = lastOf(d.blocked) ?? 0;
  const near = (d.bufferRatio ?? 0) > 0.8;
  const mc = d.maxclients;
  cards.push({
    id: 'clients',
    titleKey: `${P}.cards.clients`,
    value: conn,
    unit: 'count',
    words:
      conn === null
        ? { key: NOT_KNOWN }
        : mc
          ? { key: `${P}.cards.ofMaxclients`, values: { n: mc.toLocaleString('en') } }
          : { key: `${P}.cards.connected` },
    text: near
      ? { key: `${P}.cards.bufferNear`, values: { pct: pct(d.bufferRatio!) } }
      : { key: `${P}.cards.buffersFine`, values: { n: blocked } },
    bar:
      mc && conn !== null
        ? [
            { share: Math.min(1, conn / mc), tone: near ? 'amber' : 'blue' },
            { share: Math.max(0, 1 - conn / mc), tone: 'empty' },
          ]
        : [{ share: 1, tone: 'blue' }],
    legend: [
      {
        text: { key: `${P}.cards.blocked`, values: { n: blocked } },
        tone: blocked > 0 ? 'amber' : 'grey',
      },
    ],
    ...(near ? { severity: 'warning' as Severity } : {}),
    open: 'clients',
  });
  // Streams, only when there are any.
  if (d.groups.length) {
    const orphans = d.groups.filter(deep.orphaned);
    const waiting = d.groups.reduce((a, g) => a + (g.lag ?? g.pending), 0);
    cards.push({
      id: 'streams',
      titleKey: `${P}.cards.streams`,
      value: d.groups.length,
      unit: 'count',
      words: { key: `${P}.cards.groups` },
      text: orphans.length
        ? {
            key: `${P}.cards.orphaned`,
            values: {
              name: `${orphans[0]!.stream} → ${orphans[0]!.group}`,
              n: (orphans[0]!.lag ?? orphans[0]!.pending).toLocaleString('en'),
            },
          }
        : { key: `${P}.cards.read`, values: { n: waiting.toLocaleString('en') } },
      bar: [
        { share: (d.groups.length - orphans.length) / d.groups.length, tone: 'green' },
        { share: orphans.length / d.groups.length, tone: 'red' },
      ],
      legend: [
        {
          text: { key: `${P}.cards.groupsRead`, values: { n: d.groups.length - orphans.length } },
          tone: 'green',
        },
        ...(orphans.length
          ? [
              {
                text: { key: `${P}.cards.groupsUnread`, values: { n: orphans.length } },
                tone: 'red' as const,
              },
            ]
          : []),
      ],
      ...(orphans.length ? { severity: 'critical' as Severity } : {}),
      open: 'streams',
    });
  }
  return { id: 'cards', title: `${P}.cards.title`, kind: 'summaries', span: 2, state: 'ok', cards };
}

// ---- The page and the drawers --------------------------------------------------------------

export async function redisOnePage(
  input: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<Panel[]> {
  const { ctx, now, d } = await readPage(input, (c) => redisData(c, reasonsOf), aligned);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  // A long chart has lines of its own, with each step's peak.
  const lines = d === now && !showsNow(input) ? await redisLines(ctx) : d;
  if (!lines.used.length && !lines.commands.length) return [];
  const causes = causesOf(d);
  const nowCauses = d === now ? causes : causesOf(now);
  const sender = topSender(now.clients);
  const all = await changeMarkers(
    ctx,
    [...d.clients, ...now.clients]
      .filter((c) => c.link?.kind === 'workload')
      .map((c) => ({ id: idOf(c.link)! })),
    P,
    sender && nowCauses[0] && ['prefix', 'full'].includes(nowCauses[0].id) ? [sender.c.name] : [],
    input.now,
  );
  const markers = chartMarkers(all, w, changeOf(now, all));
  const evStart = d.evictingSince ?? evictionStart(lines.evicted);
  if (evStart && evStart >= w.start)
    markers.push({
      at: evStart,
      kind: 'event',
      text: { key: `${P}.marker.evictions` },
      severity: 'warning',
    });
  markers.sort((a, b) => a.at - b.at);
  return [
    heroOf(now, nowCauses, all),
    chartOf({ ...d, ...lines }, markers),
    flowOf(d),
    rowsOf(d, causes),
    causesPanel(causes),
    cardsOf(d, ctx.now),
  ];
}

/** The page's causes that are about one item (a prefix, a command, a group), first in its drawer. */
async function causesAbout(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
  tab: string,
  id: string,
): Promise<Panel[]> {
  const d = await redisData(ctx, reasonsOf);
  const mine = causesOf(d).filter(
    (c) => c.link?.kind === 'item' && c.link.tab === tab && c.link.id === id,
  );
  return mine.length ? [causesPanel(mine)] : [];
}

export function drawers(reasonsOf: (ctx: PageContext) => Promise<Reason[]>) {
  const withCause =
    (tab: string, f: (ctx: PageContext) => Promise<Panel[]>) =>
    async (input: PageContext): Promise<Panel[]> => {
      const ctx = aligned(zoomed(input));
      const id = ctx.params?.[tab] ?? '';
      const [c, body] = await Promise.all([causesAbout(ctx, reasonsOf, tab, id), f(input)]);
      return [...c, ...body];
    };
  return {
    prefix: withCause('prefix', deep.prefixPage),
    command: withCause('command', deep.commandPage),
    group: withCause('group', deep.groupPage),
    client: async (input: PageContext) => {
      const ctx = aligned(zoomed(input));
      const owners = await ownersOf(ctx);
      const listed = deep.clientRows(deep.extraOf(ctx), owners);
      return clientDrawer(ctx, P, async (row) => {
        const id = ctx.params?.client ?? '';
        const mine = listed.filter(
          (x) => (row && x.name === row.name) || idOf(x.link) === id || x.name === id,
        );
        if (!mine.length) return [];
        const x = mine[0]!;
        return [
          {
            id: 'listed',
            title: `${P}.client.listed`,
            kind: 'facts',
            span: 2,
            state: 'ok',
            note: { key: `${P}.client.listedNote` },
            rows: [
              { labelKey: `${P}.client.connections`, value: x.connections, unit: 'count' },
              { labelKey: `${P}.client.blocked`, value: x.blocked, unit: 'count' },
              { labelKey: `${P}.client.subscribed`, value: x.subscribed, unit: 'count' },
              {
                labelKey: `${P}.client.idle`,
                value: Number.isFinite(x.idle) ? duration(x.idle) : null,
              },
              {
                labelKey: `${P}.client.buffer`,
                value: x.limit > 0 ? `${bytes(x.omem)} / ${bytes(x.limit)}` : bytes(x.omem),
              },
              { labelKey: `${P}.client.lastCommand`, value: x.cmd ? x.cmd.toUpperCase() : null },
            ],
          },
        ];
      });
    },
  };
}
