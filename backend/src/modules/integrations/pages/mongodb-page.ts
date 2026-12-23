// SPDX-License-Identifier: AGPL-3.0-only
// MongoDB's page on one scroll (1.7, ADR-254; the designs MongoNew, MongoQueries and
// MongoChartViews), the shape of PostgreSQL's and MySQL's (postgres-page.ts, mysql-page.ts):
// "Right now" from the page's findings, the chart (busy with, operations by type, latency,
// connections), who uses what (services → collections by their share of the database's time),
// the operation shapes worst first, why it is slow ($currentOp's waits, each with its reason),
// and four cards (cache, replica set, storage, connections). A shape, a collection and a client
// open in drawers. Every number shown twice is read once here.
//
// The shapes come from the slow log (operations over slowms) or $queryStats where the server
// keeps it. With neither, Who uses what and the operations say so, with the one step that fills
// them; Why it is slow still reads $currentOp, which needs neither.
import { anyOf } from '../../query/catalog.js';
import {
  MG,
  clientOf,
  missingIndex,
  ownersOf,
  sentBy,
  statementFacts,
  statementRows,
  statementStats,
  waitsOver,
  type StatementFact,
  type StatementStats,
  usualIf,
} from './db-deep.js';
import {
  addrsOf,
  causesPanel,
  changeBefore,
  cut,
  nowLegends,
  sameFacts,
  clientMarkers,
  foldRepeats,
  type Change,
  duration,
  flowPanel,
  heroPanel,
  lockedStatements,
  ms,
  pct,
  rowsPanel,
  sightingsOf,
  statementSparks,
  worstFirst,
  type CauseItem,
  type Marker,
} from './db-page.js';
import * as deep from './mongodb-deep.js';
import {
  busiestMember,
  connsBy,
  extraOf,
  unusedEverywhere,
  type MongoMember,
} from './mongodb-deep.js';
import type { Owner } from './owners.js';
import { bytes } from './owners.js';
import { runStart } from './changes.js';
import { history, rightNow, zoomed } from './one-page.js';
import { instant, one, peaks, peakStack, pointsOf, range, valueOf, windowOf } from './query.js';
import type {
  CausePanel,
  ChartPanel,
  HeroPanel,
  Link,
  PageContext,
  Panel,
  Reason,
  Severity,
  SummariesPanel,
  Text,
} from './types.js';
import { NOT_KNOWN } from './types.js';

const E = MG;
const P = 'integrations.mongodb.page';
const RATE = '2m';
const HEALTHY = new Set(['PRIMARY', 'SECONDARY', 'ARBITER']);

/** "shop.events" → the drawer's id "shop/events" (the collection page's), and back. */
export const nsId = (ns: string) => {
  const i = ns.indexOf('.');
  return i > 0 ? `${ns.slice(0, i)}/${ns.slice(i + 1)}` : ns;
};
const nsOf = (id: string) => id.replace('/', '.');

/** "shop/analytics" → "analytics". */
const short = (name: string) => {
  const i = name.indexOf('/');
  return i > 0 && !/^\d/.test(name) ? name.slice(i + 1) : name;
};

/**
 * The period "Why it is slow" looks at: the one dragged on the chart, else the last 15 minutes
 * (the findings' window, so the causes and the hero speak of the same moment).
 */
const waitWindow = (ctx: PageContext) =>
  ctx.params?.from && ctx.params?.to ? Math.max(300, ctx.range) : Math.min(ctx.range, 900);

interface Cache {
  used: number | null;
  dirty: number | null;
  max: number | null;
}

/** Everything the page and its drawers read, once. */
export interface MgData {
  now: number;
  /** When the slow collection scans going on now began; null when over six hours ago. */
  scansSince?: number | null;
  reasons: Reason[];
  owners: Map<string, Owner>;
  stats: Map<string, StatementStats>;
  facts: Map<string, StatementFact>;
  sightings: Map<string, Map<string, number>>;
  locked: Set<string>;
  waits: { by: Record<string, number>; total: number };
  /** Connections by client name, the collector's own left out. */
  conns: Map<string, number>;
  /** The busiest member's connections and its limit (current + available). */
  c: number | null;
  max: number | null;
  ops: number | null;
  opsUsual: number | null;
  p95: number | null;
  p95Usual: number | null;
  cache: Cache;
  replicaSet: boolean;
  members: MongoMember[];
  /** Seconds a second each collection took (15 min, top), by drawer id. */
  collTime: Map<string, number>;
  /** Each collection's size, by drawer id. */
  sizes: Map<string, number>;
  /** Open transactions ($currentOp). */
  txns: { addr: string; app: string; age: number; idle: number; state: string; member: string }[];
  /** Where the shapes come from: $queryStats, the slow log, or nothing yet. */
  source: 'querystats' | 'slowlog' | null;
}

export async function mgData(ctx: PageContext): Promise<MgData> {
  const s = one(ctx.row.id);
  const now = Math.floor(ctx.now / 1000);
  const ops = (off = '', w = RATE) => `sum(rate(watchlog_mongodb_ops_total{${s}}[${w}]${off}))`;
  const p95 = (w: string, off = '') =>
    `histogram_quantile(0.95, sum by (le) (rate(watchlog_mongodb_op_latency_bucket{${s}, type="reads"}[${w}]${off})))`;
  const { mongodbReasons } = await import('./mongodb.js');
  const [
    reasons,
    owners,
    stats,
    sightings,
    locked,
    waits,
    conns,
    opsNow,
    opsUsual,
    p95Now,
    p95Usual,
    cache,
    isSet,
    collTime,
    sizes,
    source,
    scans,
  ] = await Promise.all([
    mongodbReasons(ctx),
    ownersOf(ctx),
    statementStats(ctx, E),
    sightingsOf(ctx, E),
    lockedStatements(ctx, E),
    waitsOver(ctx, E, now, waitWindow(ctx)),
    instant(ctx, connsBy(s)),
    instant(ctx, ops()),
    usualIf(ctx, ops(' offset 15m', '6h'), `watchlog_mongodb_ops_total{${s}}`),
    instant(ctx, p95('15m')),
    usualIf(
      ctx,
      p95('6h', ' offset 15m'),
      `watchlog_mongodb_op_latency_bucket{${s}, type="reads"}`,
    ),
    instant(ctx, `max by (state) (watchlog_mongodb_cache_bytes{${s}})`),
    instant(ctx, `max(watchlog_mongodb_replica_set{${s}})`),
    instant(
      ctx,
      `topk(20, sum by (ns) (rate(watchlog_mongodb_collection_time_seconds_total{${s}}[15m])))`,
    ),
    instant(
      ctx,
      `topk(50, max by (ns) (last_over_time(watchlog_mongodb_collection_size_bytes{${s}}[30m])))`,
    ),
    instant(ctx, `max by (source) (last_over_time(watchlog_mongodb_shape_source{${s}}[10m]))`),
    range(
      history(ctx),
      `sum(increase(watchlog_mongodb_slow_ops_total{${s}, plan="collscan"}[2m]))`,
    ),
  ]);
  const ex = extraOf(ctx);
  const byClient = new Map<string, number>();
  for (const x of ex.clients ?? []) {
    const name = clientOf(owners, x.addr, x.app).name;
    byClient.set(name, (byClient.get(name) ?? 0) + x.connections);
  }
  const busiest = busiestMember(conns).get('');
  const st = (k: string) => cache.find((x) => x.labels.state === k)?.points[0]?.[1] ?? null;
  const byNs = (r: typeof sizes) =>
    new Map(
      r
        .filter((x) => x.labels.ns && (x.points[0]?.[1] ?? 0) > 0)
        .map((x) => [nsId(x.labels.ns!), x.points[0]![1]!] as [string, number]),
    );
  return {
    now,
    scansSince: runStart(pointsOf(scans[0])),
    reasons,
    owners,
    stats,
    facts: statementFacts(ctx, E),
    sightings,
    locked,
    waits,
    conns: byClient,
    c: busiest?.c ?? null,
    max: busiest ? busiest.c + busiest.a : null,
    ops: valueOf(opsNow),
    opsUsual: valueOf(opsUsual),
    p95: finite(valueOf(p95Now)),
    p95Usual: finite(valueOf(p95Usual)),
    cache: { used: st('used'), dirty: st('dirty'), max: st('max') },
    replicaSet: valueOf(isSet) === 1,
    members: ex.members ?? [],
    collTime: byNs(collTime),
    sizes: byNs(sizes),
    txns: ex.transactions ?? [],
    source: source.some((x) => x.labels.source === 'querystats')
      ? 'querystats'
      : source.length
        ? 'slowlog'
        : null,
  };
}

const finite = (v: number | null) => (v !== null && Number.isFinite(v) ? v : null);

/** No shape from either source: Who uses what and the operations can't be told. */
export const blind = (d: MgData) => !d.stats.size && !d.facts.size;

// ---------------------------------------------------------------------------- findings

/** The collection scan the findings name: its shape, its sender, its collection. */
export interface ScanStory {
  reason: Reason;
  shape: string;
  ns: string | null;
  fields: string | null;
  perMin: number | null;
  examined: string | null;
  who: string | null;
  fills: boolean;
  slower: number | null;
}

export function scanStory(d: MgData): ScanStory | null {
  const r = d.reasons.find((x) => x.code === 'collscan_fills_cache' || x.code === 'slow_collscan');
  if (!r) return null;
  const f = r.facts;
  return {
    reason: r,
    shape: String(f.shape ?? ''),
    ns: (f.ns as string | null | undefined) ?? null,
    fields: (f.fields as string | null | undefined) ?? null,
    perMin: (f.perMin as number | null | undefined) ?? null,
    examined: (f.examined as string | null | undefined) ?? null,
    who: (f.holder as string | null | undefined) ?? (f.client as string | null | undefined) ?? null,
    fills: r.code === 'collscan_fills_cache',
    slower: (f.slower as number | null | undefined) ?? null,
  };
}

const scanSeverity = (s: ScanStory): Severity =>
  s.fills || (s.slower ?? 0) >= 2 ? 'critical' : 'warning';

const cachePct = (c: Cache) => (c.max && c.used !== null ? c.used / c.max : null);

/** Clients and collections with a finding: the flow's red and the drawers' cause. */
function flagged(d: MgData) {
  const clients = new Map<string, { severity: Severity; key: string; values?: Text['values'] }>();
  const tables = new Map<string, { severity: Severity; key: string; values?: Text['values'] }>();
  const scan = scanStory(d);
  if (scan) {
    if (scan.who)
      clients.set(scan.who, {
        severity: scanSeverity(scan),
        key: `${P}.flow.scans`,
        values: { perMin: scan.perMin },
      });
    if (scan.ns)
      tables.set(nsId(scan.ns), {
        severity: scanSeverity(scan),
        key: `${P}.flow.scanned`,
        values: { perMin: scan.perMin },
      });
  }
  for (const f of d.facts.values()) {
    if (!f.ns || !missingIndex(E, f, new Map())) continue;
    const id = nsId(f.ns);
    if (!tables.has(id)) tables.set(id, { severity: 'info', key: `${P}.flow.noIndex`, values: {} });
  }
  return { clients, tables };
}

// ---------------------------------------------------------------------------- the hero

function membersUp(d: MgData): { up: number; all: number } {
  const ms = d.members;
  return { up: ms.filter((m) => m.health && HEALTHY.has(m.state)).length, all: ms.length };
}

function numbers(d: MgData): HeroPanel['numbers'] {
  const cp = cachePct(d.cache);
  const m = membersUp(d);
  const pctUsed = d.c !== null && d.max ? d.c / d.max : null;
  return [
    {
      id: 'ops',
      labelKey: `${P}.n.ops`,
      value: d.ops,
      unit: 'per_second',
      ...(d.opsUsual !== null && d.ops !== null
        ? {
            sub: {
              key: `${P}.n.usually`,
              values: { usual: Math.round(d.opsUsual).toLocaleString('en-US') },
            },
          }
        : {}),
    },
    {
      id: 'p95',
      labelKey: `${P}.n.p95`,
      value: d.p95,
      unit: 'seconds',
      ...(d.p95Usual !== null
        ? { sub: { key: `${P}.n.usually`, values: { usual: ms(d.p95Usual) } } }
        : {}),
      ...(d.p95 !== null && d.p95Usual && d.p95 > 2 * d.p95Usual && d.p95 - d.p95Usual > 0.005
        ? { severity: (d.p95 > 3 * d.p95Usual ? 'critical' : 'warning') as Severity }
        : {}),
    },
    {
      id: 'cache',
      labelKey: `${P}.n.cache`,
      value: cp,
      unit: 'ratio',
      ...(cp !== null && cp > 0.9 ? { severity: 'warning' as Severity } : {}),
    },
    d.replicaSet && m.all
      ? {
          id: 'members',
          labelKey: `${P}.n.members`,
          value: m.up,
          of: m.all,
          unit: 'count',
          ...(m.up < m.all ? { severity: 'critical' as Severity } : {}),
        }
      : {
          id: 'connections',
          labelKey: `${P}.n.connections`,
          value: d.c,
          of: d.max,
          unit: 'count',
          ...(pctUsed !== null && pctUsed > 0.9
            ? { severity: (pctUsed > 0.97 ? 'critical' : 'warning') as Severity }
            : {}),
        },
  ];
}

const rank = (s: Severity) => (s === 'critical' ? 2 : s === 'warning' ? 1 : 0);
const worst = (r: Reason[]) => [...r].sort((a, b) => rank(b.severity) - rank(a.severity));

const times = (x: number) =>
  ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][x] ?? `${x}`;

/** The change the collection scans going on now began after: the sender's last before them. */
export const mgChange = (d: MgData, markers: Marker[]): Marker | undefined => {
  const scan = scanStory(d);
  return scan ? changeBefore(markers, d.scansSince, scan.who) : undefined;
};

export function mgHero(d: MgData, markers: Marker[]): HeroPanel {
  const n = numbers(d);
  const bad = worst(d.reasons.filter((r) => r.severity === 'critical' || r.severity === 'warning'));
  const scan = scanStory(d);
  if (scan) {
    const x = d.p95 && d.p95Usual ? Math.round(d.p95 / d.p95Usual) : 0;
    const change = mgChange(d, markers);
    const who = scan.who ? short(scan.who) : null;
    const cause: Text[] = [
      {
        key: change ? `${P}.hero.scanSince` : `${P}.hero.scan`,
        values: {
          name: who,
          ns: scan.ns,
          perMin: scan.perMin,
          ...(change ? { at: change.at } : {}),
        },
      },
    ];
    if (scan.fills) cause.push({ key: `${P}.hero.fills` });
    const holder = scan.reason.links?.[0] as Link | undefined;
    return heroPanel({
      e: E,
      severity: scanSeverity(scan),
      sentence:
        x >= 2
          ? { key: `${P}.hero.slower`, values: { x, word: times(x) } }
          : { key: `${P}.hero.scanning` },
      cause,
      target: 'causes',
      ...(holder ? { open: holder } : {}),
      numbers: n,
    });
  }
  const noPrimary = bad.find((r) => r.code === 'no_primary' || r.code === 'member_down');
  if (noPrimary)
    return heroPanel({
      e: E,
      severity: noPrimary.severity,
      sentence: {
        key: noPrimary.code === 'no_primary' ? `${P}.hero.noPrimary` : `${P}.hero.memberDown`,
      },
      cause: [{ key: `integrations.reasons.${noPrimary.code}`, values: noPrimary.facts }],
      target: 'card-replica',
      numbers: n,
    });
  const near = bad.find((r) => r.code === 'connections_near_max');
  if (near)
    return heroPanel({
      e: E,
      severity: near.severity,
      sentence: { key: `${P}.hero.connections` },
      cause: [
        {
          key: `${P}.hero.near`,
          values: { pct: near.facts.pct ?? null, top: near.facts.top ?? null },
        },
      ],
      target: 'card-connections',
      numbers: n,
    });
  const cache = bad.find((r) => r.code === 'cache_pressure');
  if (cache)
    return heroPanel({
      e: E,
      severity: cache.severity,
      sentence: { key: `${P}.hero.cache` },
      cause: [{ key: `integrations.reasons.${cache.code}`, values: cache.facts }],
      target: 'card-cache',
      numbers: n,
    });
  const first = bad[0];
  if (first) {
    const target = /replica|oplog|member|voting|primary/.test(first.code)
      ? 'card-replica'
      : /waits|queued|transaction|cursor/.test(first.code)
        ? 'causes'
        : 'cards';
    return heroPanel({
      e: E,
      severity: first.severity,
      sentence: { key: `${P}.hero.finding.${sentenceOf(first.code)}`, values: first.facts },
      cause: [{ key: `integrations.reasons.${first.code}`, values: first.facts }],
      target,
      ...(first.links?.[0] ? { open: first.links[0] as Link } : {}),
      numbers: n,
    });
  }
  return heroPanel({
    e: E,
    severity: 'ok',
    sentence: { key: `${P}.hero.ok` },
    cause: calmLine(d),
    numbers: n,
  });
}

/** The calm hero's line, as the other applications have one: the rate, the cache, the members. */
function calmLine(d: MgData): Text[] {
  if (d.ops === null) return [];
  const rate = Math.round(d.ops).toLocaleString('en-US');
  const cp = cachePct(d.cache);
  const m = membersUp(d);
  const cache = cp === null ? null : `${Math.round(cp * 100)}%`;
  return [
    d.replicaSet && m.all
      ? { key: `${P}.hero.okMembers`, values: { rate, up: m.up, n: m.all, cache: cache ?? '–' } }
      : { key: cache ? `${P}.hero.okLine` : `${P}.hero.okRate`, values: { rate, cache } },
  ];
}

/** The hero's sentence for a finding the page has no story of its own for. */
function sentenceOf(code: string): string {
  if (/replica_lag/.test(code)) return 'lag';
  if (/oplog/.test(code)) return 'oplog';
  if (/waits_mostly/.test(code)) return 'waits';
  if (/operations_queued/.test(code)) return 'queued';
  if (/long_transaction/.test(code)) return 'transaction';
  return 'other';
}

// ---------------------------------------------------------------------------- the chart

export async function chartOf(ctx: PageContext, markers: Marker[]): Promise<ChartPanel> {
  const s = one(ctx.row.id);
  const [waits, p95, ops, latency, current, limit] = await Promise.all([
    // Each step's worst moment: operations waiting on a lock first, else the most active.
    peakStack(
      ctx,
      `sum by (wait) (avg_over_time(watchlog_mongodb_active_sessions{${s}}[2m]))`,
      (at) => at({ wait: 'lock' }) + at({ wait: 'ticket' }) + at({ wait: 'flow_control' }),
    ),
    peaks(
      ctx,
      `histogram_quantile(0.95, sum by (le) (rate(watchlog_mongodb_op_latency_bucket{${s}, type="reads"}[2m])))`,
    ),
    range(ctx, `sum by (op) (rate(watchlog_mongodb_ops_total{${s}}[${RATE}]))`),
    peaks(
      ctx,
      `sum by (type) (rate(watchlog_mongodb_op_latency_seconds_total{${s}}[${RATE}])) / (sum by (type) (rate(watchlog_mongodb_op_latency_ops_total{${s}}[${RATE}])) > 0)`,
    ),
    peaks(ctx, `max(watchlog_mongodb_connections{${s}, state="current"})`),
    range(
      ctx,
      `max(sum by (member) (watchlog_mongodb_connections{${s}, state=~"current|available"}))`,
    ),
  ]);
  const by = (r: typeof waits, label: string, v: string) =>
    r.find((x) => x.labels[label] === v)?.points ?? [];
  const C = P + '.chart'; // a prefix, not a key
  return {
    id: 'chart',
    title: `${C}.title`,
    kind: 'chart',
    span: 2,
    state: waits.length || ops.length ? 'ok' : 'empty',
    views: [
      {
        id: 'busy',
        titleKey: `${C}.busy`,
        unit: 'count',
        totalKey: `${C}.active`,
        // The page shows it only when none of these lines has a reading; idle is a line at zero.
        emptyKey: `${C}.noWaits`,
        series: [
          ...(
            [
              ['running', 'green'],
              ['ticket', 'amber'],
              ['lock', 'red'],
              ['flow_control', 'blue'],
              ['other', 'grey'],
            ] as const
          ).map(([wait, tone], i) => ({
            id: wait,
            nameKey: `${C}.${wait}`,
            tone,
            points: by(waits, 'wait', wait),
            stacked: true,
            ...(i === 0 ? { gradient: true } : {}),
          })),
          {
            id: 'p95',
            nameKey: `${C}.p95`,
            tone: 'violet' as const,
            points: pointsOf(p95[0]).map(
              ([t, y]) =>
                [t, y !== null && Number.isFinite(y) ? y : null] as [number, number | null],
            ),
            right: 'seconds' as const,
          },
        ],
      },
      {
        id: 'operations',
        titleKey: `${C}.operations`,
        unit: 'per_second',
        totalKey: `${C}.allOps`,
        series: (
          [
            ['query', 'green'],
            ['insert', 'blue'],
            ['update', 'amber'],
            ['delete', 'red'],
            ['getmore', 'violet'],
            ['command', 'grey'],
          ] as const
        ).map(([op, tone], i) => ({
          id: op,
          nameKey: `${C}.${op}`,
          tone,
          points: by(ops, 'op', op),
          stacked: true,
          ...(i === 0 ? { gradient: true } : {}),
        })),
      },
      {
        id: 'latency',
        titleKey: `${C}.latency`,
        unit: 'seconds',
        series: (
          [
            ['reads', 'blue'],
            ['writes', 'amber'],
            ['commands', 'grey'],
          ] as const
        ).map(([t, tone]) => ({
          id: t,
          nameKey: `${C}.${t}`,
          tone,
          points: by(latency, 'type', t),
        })),
      },
      {
        id: 'connections',
        titleKey: `${C}.connections`,
        unit: 'count',
        series: [
          {
            id: 'current',
            nameKey: `${C}.current`,
            tone: 'green',
            points: pointsOf(current[0]),
            stacked: true,
            gradient: true,
          },
          { id: 'limit', nameKey: `${C}.limit`, tone: 'grey', points: pointsOf(limit[0]) },
        ],
      },
    ],
    markers,
  };
}

/** Rollouts and events of the clients. */
async function changesOf(ctx: PageContext, d: MgData, at = ctx.now): Promise<Change[]> {
  const f = flagged(d);
  return clientMarkers(
    ctx,
    E,
    d.owners,
    [
      ...d.conns.keys(),
      ...[...d.sightings.values()].flatMap((m) =>
        [...m.keys()].map((a) => clientOf(d.owners, a).name),
      ),
    ],
    new Set([...f.clients].filter(([, v]) => v.severity !== 'info').map(([k]) => k)),
    at,
  );
}

// ---------------------------------------------------------------------------- the causes

export function mgCauses(d: MgData): ReturnType<typeof causesPanel> {
  const total = d.waits.total;
  if (total < 0.05) return causesPanel(E, [], { key: `${P}.quiet` });
  const share = (w: string) => (d.waits.by[w] ?? 0) / total;
  const items: CauseItem[] = [];
  const scan = scanStory(d);
  const text = (id: string | undefined) =>
    id ? cut(d.facts.get(id)?.text ?? `shape ${id}`) : null;
  const cp = cachePct(d.cache);
  // Running: one shape reading a whole collection, else the shape with the most time.
  if (share('running') > 0) {
    // A shape is named only when running is a real part of the time (5%), so the words match
    // the share; its share is of the operations' time.
    const top =
      share('running') >= 0.05
        ? [...d.stats.values()]
            .filter((s) => s.seconds > 0)
            .sort((a, b) => (b.share ?? 0) - (a.share ?? 0))[0]
        : undefined;
    const scanning = scan && scan.shape ? scan : null;
    items.push({
      id: 'running',
      share: share('running'),
      title: { key: scanning ? `${P}.why.scan.title` : `${P}.why.running.title` },
      text: scanning
        ? {
            key: scanning.fills
              ? `${P}.why.scan.fills`
              : scanning.fields
                ? `${P}.why.scan.fields`
                : `${P}.why.scan.text`,
            values: {
              name: scanning.who ? short(scanning.who) : null,
              ns: scanning.ns,
              fields: scanning.fields,
              examined: scanning.examined,
              cache: cp !== null ? pct(cp) : null,
            },
          }
        : top
          ? {
              key: `${P}.why.running.top`,
              values: { name: text(top.id), pct: pct(top.share ?? 0) },
            }
          : { key: `${P}.why.running.short` },
      phrase: scanning ? `${P}.why.scan.phrase` : `${P}.why.running.phrase`,
      severity: scanning ? scanSeverity(scanning) : 'info',
      since: null,
      ...(scanning
        ? {
            link: { kind: 'item', tab: 'statement', id: scanning.shape, name: 'shape' } as Link,
          }
        : top
          ? { link: { kind: 'item', tab: 'statement', id: top.id, name: 'shape' } as Link }
          : {}),
    });
  }
  if (share('ticket') > 0)
    items.push({
      id: 'ticket',
      share: share('ticket'),
      title: { key: `${P}.why.ticket.title` },
      text: { key: `${P}.why.ticket.text` },
      phrase: `${P}.why.ticket.phrase`,
      severity: share('ticket') >= 0.3 ? 'warning' : 'info',
    });
  if (share('lock') > 0) {
    const txn = [...d.txns].sort((a, b) => b.age - a.age)[0];
    items.push({
      id: 'lock',
      share: share('lock'),
      title: { key: `${P}.why.lock.title` },
      text: txn
        ? {
            key: `${P}.why.lock.txn`,
            values: {
              name: short(clientOf(d.owners, txn.addr, txn.app).name),
              held: duration(txn.age),
            },
          }
        : { key: `${P}.why.lock.text` },
      phrase: `${P}.why.lock.phrase`,
      severity: share('lock') >= 0.3 ? 'critical' : 'warning',
    });
  }
  if (share('flow_control') > 0)
    items.push({
      id: 'flow_control',
      share: share('flow_control'),
      title: { key: `${P}.why.flow.title` },
      text: { key: `${P}.why.flow.text` },
      phrase: `${P}.why.flow.phrase`,
      severity: 'warning',
    });
  if (share('other') > 0)
    items.push({
      id: 'other',
      share: share('other'),
      title: { key: `${P}.why.other.title` },
      text: { key: `${P}.why.other.text` },
      phrase: `${P}.why.other.phrase`,
      severity: 'info',
    });
  return causesPanel(E, items);
}

// ---------------------------------------------------------------------------- the cards

export async function cardsOf(ctx: PageContext, d: MgData): Promise<SummariesPanel> {
  const s = one(ctx.row.id);
  const [usualCache, lag, window, data, fs, growth] = await Promise.all([
    usualIf(
      ctx,
      `avg_over_time(max(watchlog_mongodb_cache_bytes{${s}, state="used"})[6h:5m] offset 15m) / max(watchlog_mongodb_cache_bytes{${s}, state="max"})`,
      `watchlog_mongodb_cache_bytes{${s}, state="used"}`,
    ),
    instant(ctx, `max(watchlog_mongodb_replication_lag_seconds{${s}})`),
    instant(ctx, `min(watchlog_mongodb_oplog_window_seconds{${s}})`),
    instant(ctx, `sum(max by (db) (watchlog_mongodb_db_data_bytes{${s}}))`),
    instant(ctx, `max by (state) (watchlog_mongodb_fs_bytes{${s}})`),
    instant(
      ctx,
      `(deriv(max(watchlog_mongodb_fs_bytes{${s}, state="used"})[7d:1h]) and max(last_over_time(watchlog_mongodb_fs_bytes{${s}, state="used"}[1h] offset 1d))) * 86400`,
    ),
  ]);
  const C = P + '.cards'; // a prefix, not a key
  const sevOf = (codes: RegExp): Severity | undefined =>
    worst(d.reasons.filter((r) => codes.test(r.code) && r.severity !== 'info'))[0]?.severity;
  const cards: SummariesPanel['cards'] = [];
  // Cache: how full, as usual at this hour, how much is dirty.
  const cp = cachePct(d.cache);
  const dirty = d.cache.max && d.cache.dirty !== null ? d.cache.dirty / d.cache.max : null;
  const usual = valueOf(usualCache);
  const cacheSev = sevOf(/cache_pressure|collscan_fills_cache/);
  cards.push({
    id: 'cache',
    titleKey: `${C}.cache`,
    value: cp,
    unit: 'ratio',
    words: { key: cp === null ? NOT_KNOWN : `${C}.used` },
    text: {
      key:
        cp === null ? `${C}.cacheUnknown` : usual !== null ? `${C}.cacheUsual` : `${C}.cacheText`,
      values: {
        usual: usual !== null ? pct(usual) : null,
        dirty: dirty !== null ? pct(dirty) : '–',
      },
    },
    bar:
      cp !== null
        ? [
            { share: Math.max(0, cp - (dirty ?? 0)), tone: cp > 0.9 ? 'amber' : 'green' },
            { share: dirty ?? 0, tone: (dirty ?? 0) > 0.2 ? 'red' : 'violet' },
            { share: Math.max(0, 1 - cp), tone: 'empty' },
          ]
        : [],
    legend:
      cp !== null
        ? [
            {
              text: { key: `${C}.clean`, values: { pct: pct(Math.max(0, cp - (dirty ?? 0))) } },
              tone: cp > 0.9 ? 'amber' : 'green',
            },
            {
              text: { key: `${C}.dirty`, values: { pct: pct(dirty ?? 0) } },
              tone: (dirty ?? 0) > 0.2 ? 'red' : 'violet',
            },
          ]
        : [],
    ...(cacheSev ? { severity: cacheSev } : {}),
    open: 'storage',
  });
  // Replica set: the lag, who is primary, the oplog's window.
  const m = membersUp(d);
  const primary = d.members.find((x) => x.state === 'PRIMARY');
  const repSev = sevOf(/no_primary|member_down|replica_lag|oplog|voting/);
  const lagS = valueOf(lag);
  const w = valueOf(window);
  cards.push({
    id: 'replica',
    titleKey: `${C}.replica`,
    value: d.replicaSet ? (lagS ?? 0) : null,
    unit: 'seconds',
    words: { key: d.replicaSet ? `${C}.behind` : `${C}.standalone` },
    text: d.replicaSet
      ? {
          key: primary ? `${C}.repText` : `${C}.repNoPrimary`,
          values: {
            primary: primary?.name ?? null,
            n: Math.max(0, m.up - (primary ? 1 : 0)),
            window: w !== null ? duration(w) : '–',
          },
        }
      : { key: `${C}.repNone` },
    bar: d.replicaSet
      ? d.members.map((x) => ({
          share: 1 / Math.max(1, d.members.length),
          tone: x.health && HEALTHY.has(x.state) ? ('green' as const) : ('red' as const),
        }))
      : [{ share: 1, tone: 'empty' }],
    legend: d.replicaSet
      ? [
          {
            text: { key: `${C}.membersUp`, values: { up: m.up, all: m.all } },
            tone: m.up < m.all ? 'red' : 'green',
          },
        ]
      : [],
    ...(repSev ? { severity: repSev } : {}),
    open: 'replica',
  });
  // Storage: the data, its growth and the days the volume lasts; unused indexes.
  const sz = valueOf(data);
  const f = (k: string) => fs.find((x) => x.labels.state === k)?.points[0]?.[1] ?? null;
  const used = f('used');
  const total = f('total');
  const g = valueOf(growth);
  const days = used !== null && total && g && g > 0 ? Math.floor((total - used) / g) : null;
  const unused = unusedEverywhere(extraOf(ctx));
  const unusedBytes = unused.reduce((a, r) => a + (r.bytes ?? 0), 0);
  const gib = sz !== null ? sz / 2 ** 30 : null;
  const storeSev = days !== null && days < 14 ? 'warning' : undefined;
  cards.push({
    id: 'storage',
    titleKey: `${C}.storage`,
    value: gib === null ? null : gib >= 1 ? gib : (sz ?? 0) / 2 ** 20,
    unit: 'count',
    words: { key: gib === null ? NOT_KNOWN : gib >= 1 ? `${C}.gib` : `${C}.mib` },
    text: {
      key: days !== null ? `${C}.storeDays` : `${C}.storeFlat`,
      values: { grows: bytes(Math.abs(g ?? 0)), days },
    },
    bar: total
      ? [
          { share: Math.min(1, (used ?? 0) / total), tone: 'blue' },
          { share: Math.min(1, unusedBytes / total), tone: 'grey' },
        ]
      : [],
    legend: [
      ...(total
        ? [
            {
              text: { key: `${C}.ofVolume`, values: { pct: pct((used ?? 0) / total) } },
              tone: 'blue' as const,
            },
          ]
        : []),
      ...(unused.length
        ? [
            {
              text: { key: `${C}.unused`, values: { n: unused.length, size: bytes(unusedBytes) } },
              tone: 'grey' as const,
            },
          ]
        : []),
    ],
    ...(storeSev ? { severity: storeSev as Severity } : {}),
    open: 'collections',
  });
  // Connections: of the busiest member's limit, by client.
  const ratio = d.c !== null && d.max ? d.c / d.max : null;
  const top = [...d.conns].sort((a, b) => b[1] - a[1]);
  const TONES = ['blue', 'violet', 'green'] as const;
  const connSev = sevOf(/connections_near_max/);
  cards.push({
    id: 'connections',
    titleKey: `${C}.connections`,
    value: ratio,
    unit: 'ratio',
    words: { key: ratio === null ? NOT_KNOWN : `${C}.ofLimit` },
    text:
      ratio === null
        ? { key: `${C}.connUnknown` }
        : top[0]
          ? {
              key: top[1] ? `${C}.connTop2` : `${C}.connTop`,
              values: {
                n: d.c,
                max: d.max,
                who: short(top[0][0]),
                k: top[0][1],
                who2: top[1] ? short(top[1][0]) : null,
                k2: top[1]?.[1] ?? null,
              },
            }
          : { key: `${C}.connNone`, values: { n: d.c, max: d.max } },
    bar:
      d.max && d.c !== null
        ? [
            ...top.slice(0, 3).map(([, k], i) => ({ share: k / d.max!, tone: TONES[i]! })),
            {
              share: Math.max(0, (d.c - top.slice(0, 3).reduce((a, [, k]) => a + k, 0)) / d.max),
              tone: 'grey' as const,
            },
          ]
        : [],
    legend: top.slice(0, 3).map(([name, k], i) => ({
      text: { key: `${C}.legendN`, values: { name: short(name), n: k } },
      tone: TONES[i]!,
    })),
    ...(connSev ? { severity: connSev } : {}),
    open: 'clients',
  });
  return { id: 'cards', title: `${P}.else`, kind: 'summaries', span: 2, state: 'ok', cards };
}

// ---------------------------------------------------------------------------- the page

export function mgFlow(d: MgData) {
  const f = flagged(d);
  const timeTotal = [...d.collTime.values()].reduce((a, b) => a + b, 0);
  const byTime = [...d.collTime].sort((a, b) => b[1] - a[1]);
  const bySize = [...d.sizes].sort((a, b) => b[1] - a[1]);
  return flowPanel({
    e: E,
    owners: d.owners,
    stats: d.stats,
    facts: d.facts,
    sightings: d.sightings,
    tablesOf: (fact) => (fact?.ns ? [nsId(fact.ns)] : []),
    tableName: nsOf,
    connections: d.conns,
    clientSeverity: f.clients,
    tableSeverity: f.tables,
    fallback: {
      // The collections by their share of the time ($top needs neither source), else by size.
      right:
        timeTotal > 0
          ? byTime.slice(0, 5).map(([id, v]) => ({
              id,
              name: nsOf(id),
              value: v,
              text: f.tables.get(id)
                ? {
                    key: f.tables.get(id)!.key,
                    values: { ...(f.tables.get(id)!.values ?? {}), pct: pct(v / timeTotal) },
                  }
                : { key: `${P}.flow.table`, values: { pct: pct(v / timeTotal) } },
              link: { kind: 'item', tab: 'table', id, name: nsOf(id) } as Link,
            }))
          : bySize.slice(0, 5).map(([id, v]) => ({
              id,
              name: nsOf(id),
              value: v,
              text: { key: `${P}.flow.tableSize`, values: { size: bytes(v) } },
              link: { kind: 'item', tab: 'table', id, name: nsOf(id) } as Link,
            })),
      rightKey: blind(d) ? `${P}.flow.blind` : `${P}.flow.noPairs`,
    },
  });
}

/** The page's sections (the hidden tab `page`). */
export async function mongodbOnePage(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  // A period dragged on the chart is the sections'; "Right now" stays now.
  const at = ctx === input ? null : rightNow(input);
  const [d, past] = await Promise.all([mgData(ctx), at ? mgData(at) : null]);
  const now = past ?? d;
  if (d.c === null && d.ops === null && !d.stats.size && !d.waits.total) return [];
  const ids = [...new Set([...d.stats.keys(), ...d.facts.keys()])].filter(
    (x) => x !== 'other' && (d.facts.has(x) || (d.stats.get(x)?.calls ?? 0) > 0),
  );
  const none = new Map<string, number>();
  const order = worstFirst(E, ids, d.stats, d.facts, none, d.locked).slice(0, 5);
  const [changes, nowChanges, sparks] = await Promise.all([
    changesOf(ctx, d, input.now),
    at ? changesOf(at, now) : null,
    statementSparks(ctx, E, order),
  ]);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const markers = foldRepeats(E, changes, w, mgChange(d, changes));
  const [chart, cards] = await Promise.all([chartOf(ctx, markers), cardsOf(ctx, d)]);
  const rows = rowsPanel(E, order, d.stats, d.facts, none, d.locked, sparks, ids.length);
  return [mgHero(now, nowChanges ?? changes), chart, mgFlow(d), rows, mgCauses(d), cards];
}

// ---------------------------------------------------------------------------- drawers

const causePanel = (text: Text | null, links: Link[] = []): CausePanel => ({
  id: 'cause',
  title: `${P}.drawer.cause`,
  kind: 'cause',
  span: 2,
  state: text ? 'ok' : 'empty',
  text,
  caveat: { key: `${P}.drawer.caveat` },
  links,
});

/** The index a scanning shape's fields suggest: `db.events.createIndex({ type: 1, … })`. */
export function indexHint(f: StatementFact | undefined): string | null {
  if (!f?.ns || !f.fields) return null;
  const coll = f.ns.slice(f.ns.indexOf('.') + 1);
  const keys = f.fields
    .split(',')
    .filter(Boolean)
    .map((k) => `${k}: 1`)
    .join(', ');
  return keys ? `db.${coll}.createIndex({ ${keys} })` : null;
}

/** A shape: why first (a collection scan, its slowdown), the index it suggests, then its page. */
export async function statementDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const id = ctx.params?.statement ?? '';
  const [d, base] = await Promise.all([mgData(ctx), deep.shapePage(ctx)]);
  const st = d.stats.get(id);
  const f = d.facts.get(id);
  const scan = scanStory(d);
  const idx = missingIndex(E, f, new Map());
  const hint = idx ? indexHint(f) : null;
  const mine = scan && scan.shape === id ? scan : null;
  const text: Text | null = mine
    ? {
        key: mine.fields ? `${P}.drawer.shapeScanFields` : `${P}.drawer.shapeScan`,
        values: {
          fields: mine.fields ? mine.fields.split(',').join(', ') : null,
          examined: mine.examined,
          perMin: mine.perMin,
        },
      }
    : st?.slower
      ? {
          key: `${P}.drawer.shapeSlower`,
          values: { x: Math.round(st.slower), mean: ms(st.mean ?? 0), usual: ms(st.usual ?? 0) },
        }
      : idx
        ? { key: `${P}.drawer.shapeIndex`, values: { ns: f?.ns ?? null } }
        : null;
  const who = mine?.reason.links?.[0] as Link | undefined;
  const per = f && (f.calls ?? 0) > 0 ? (f.examined ?? 0) / (f.calls ?? 1) : null;
  return [
    ...(text ? [causePanel(text, who ? [who] : [])] : []),
    {
      id: 'numbers',
      title: `${P}.drawer.numbers`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        {
          id: 'calls',
          labelKey: `${P}.drawer.calls`,
          value: st?.calls ?? null,
          unit: 'per_second',
        },
        { id: 'mean', labelKey: `${P}.drawer.mean`, value: st?.mean ?? null, unit: 'seconds' },
        { id: 'examined', labelKey: `${P}.drawer.examined`, value: per, unit: 'count' },
        { id: 'share', labelKey: `${P}.drawer.share`, value: st?.share ?? null, unit: 'ratio' },
      ],
    },
    ...(hint
      ? [
          {
            id: 'index',
            title: `${P}.drawer.indexTitle`,
            kind: 'code' as const,
            span: 2 as const,
            state: 'ok' as const,
            lead: { key: `${P}.drawer.indexLead` },
            code: hint,
            foot: { key: `${P}.drawer.indexFoot` },
          },
        ]
      : []),
    ...nowLegends(E, sameFacts(base, st)),
  ];
}

/** A collection: scanned first, its share and size, then its own page. */
export async function tableDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const id = ctx.params?.table ?? '';
  const [d, base] = await Promise.all([mgData(ctx), deep.collectionPage(ctx)]);
  const scan = scanStory(d);
  const flag = flagged(d).tables.get(id);
  const text: Text | null =
    scan && scan.ns && nsId(scan.ns) === id
      ? {
          key: `${P}.drawer.collScanned`,
          values: { name: scan.who ? short(scan.who) : null, perMin: scan.perMin },
        }
      : flag
        ? { key: `${P}.drawer.collNoIndex` }
        : null;
  const flow = mgFlow(d);
  const node = flow.right.find((n) => n.id === id);
  const total = flow.right.reduce((a, n) => a + n.value, 0);
  const timeTotal = [...d.collTime.values()].reduce((a, b) => a + b, 0);
  const share = flow.pairs
    ? node && total > 0
      ? node.value / total
      : null
    : timeTotal > 0
      ? (d.collTime.get(id) ?? 0) / timeTotal
      : null;
  const who = scan && scan.ns && nsId(scan.ns) === id ? (scan.reason.links?.[0] as Link) : null;
  return [
    ...(text ? [causePanel(text, who ? [who] : [])] : []),
    {
      id: 'numbers',
      title: `${P}.drawer.numbers`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        { id: 'share', labelKey: `${P}.drawer.share`, value: share, unit: 'ratio' },
        { id: 'size', labelKey: `${P}.drawer.size`, value: d.sizes.get(id) ?? null, unit: 'bytes' },
      ],
    },
    ...base,
  ];
}

/** A client: its finding, its connections and share, the shapes it sends, its waits. */
export async function clientDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const name = ctx.params?.client ?? '';
  const d = await mgData(ctx);
  const ex = extraOf(ctx);
  const rows = ex.clients ?? [];
  const known = [
    ...rows.map((r) => r.addr),
    ...[...d.sightings.values()].flatMap((m) => [...m.keys()]),
  ];
  const addrs = addrsOf(d.owners, name, known);
  const mine = rows.filter((r) => clientOf(d.owners, r.addr, r.app).name === name);
  const flow = mgFlow(d);
  const node = flow.left.find((n) => n.id === name);
  const total = flow.left.reduce((a, n) => a + n.value, 0);
  const scan = scanStory(d);
  const c = [...d.owners.values()].find((o) => o.name === name);
  const link: Link | undefined = c?.id
    ? ({ kind: c.kind, id: c.id, name: c.name } as Link)
    : undefined;
  const text: Text | null =
    scan && scan.who === name
      ? {
          key: scan.fills ? `${P}.drawer.clientScanFills` : `${P}.drawer.clientScan`,
          values: { ns: scan.ns, perMin: scan.perMin, examined: scan.examined },
        }
      : null;
  // The shapes it sends: those it holds a tenth or more of the sightings of.
  const sends: string[] = [];
  for (const [id, m] of d.sightings) {
    const all = [...m.values()].reduce((a, b) => a + b, 0);
    const its = [...m].filter(([a]) => addrs.includes(a)).reduce((a, [, n]) => a + n, 0);
    if (all > 0 && its / all >= 0.1 && id !== 'other') sends.push(id);
  }
  sends.sort((a, b) => (d.stats.get(b)?.share ?? 0) - (d.stats.get(a)?.share ?? 0));
  const [senders, waits] = await Promise.all([
    sentBy(ctx, E),
    range(
      ctx,
      `sum by (wait) (avg_over_time(watchlog_mongodb_client_active_sessions{${one(ctx.row.id)}, addr=~"${anyOf(addrs)}"}[${Math.max(120, 2 * windowOf(ctx.range, ctx.now, ctx.step).step)}s]))`,
    ),
  ]);
  const txns = (ex.transactions ?? []).filter(
    (t) => clientOf(d.owners, t.addr, t.app).name === name,
  );
  return [
    ...(text ? [causePanel(text, link ? [link] : [])] : []),
    {
      id: 'numbers',
      title: `${P}.drawer.numbers`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        {
          id: 'connections',
          labelKey: `${P}.drawer.connections`,
          value: mine.reduce((a, r) => a + r.connections, 0),
          unit: 'count',
        },
        {
          id: 'share',
          labelKey: `${P}.drawer.share`,
          value: flow.pairs && node && total > 0 ? node.value / total : null,
          unit: 'ratio',
        },
      ],
    },
    {
      id: 'waits',
      title: `${P}.drawer.clientWaits`,
      kind: 'stack',
      span: 2,
      unit: 'count',
      state: waits.length ? 'ok' : 'empty',
      series: ['running', 'ticket', 'lock', 'flow_control', 'other'].map((w) => ({
        nameKey: `${P}.chart.${w}`,
        points: pointsOf(waits.find((x) => x.labels.wait === w)),
        ...(w === 'lock' ? { severity: 'critical' as Severity } : {}),
      })),
    },
    {
      id: 'statements',
      title: `${P}.drawer.sends`,
      kind: 'statements',
      span: 2,
      state: sends.length ? 'ok' : 'empty',
      note: { key: `${P}.drawer.sendsNote` },
      shareOf: 'time',
      full: true,
      total: sends.length,
      words: {
        text: 'integrations.mongodb.panels.cols.shape',
        rows: 'integrations.mongodb.panels.cols.returned',
      },
      rows: statementRows(E, sends.slice(0, 10), d.stats, d.facts, senders, d.owners, new Map()),
    },
    {
      id: 'transactions',
      title: `${P}.drawer.transactions`,
      kind: 'table',
      span: 2,
      state: txns.length ? 'ok' : 'empty',
      columns: [`${P}.cols.open`, `${P}.cols.state`, `${P}.cols.member`],
      rows: txns.map((t) => ({
        cells: [
          duration(t.age),
          t.state === 'idleSession' ? `${P}.cols.idleFor|${duration(t.idle)}` : `${P}.cols.active`,
          t.member,
        ],
        ...(t.age >= deep.TXN_LONG ? { severity: 'warning' as Severity } : {}),
      })),
    },
  ];
}

// ---------------------------------------------------------------------------- Setup

/** The step that fills the operations when neither source has any: lower slowms. */
export const SLOWMS_STEP = 'db.setProfilingLevel(0, { slowms: 20 })';

/** What WatchLog reads, what is missing and what that hides, and the one step that adds it. */
export async function setupPanels(ctx: PageContext): Promise<Panel[]> {
  const s = one(ctx.row.id);
  const [shapes, sight, colls, source] = await Promise.all([
    instant(ctx, `count(last_over_time(watchlog_mongodb_statement_calls_total{${s}}[30m]))`),
    instant(ctx, `count(last_over_time(watchlog_mongodb_statement_client_sessions{${s}}[1h]))`),
    instant(ctx, `count(last_over_time(watchlog_mongodb_collection_size_bytes{${s}}[30m]))`),
    instant(ctx, `max by (source) (last_over_time(watchlog_mongodb_shape_source{${s}}[10m]))`),
  ]);
  const perms =
    (ctx.row.status_details as { permissions?: { tab: string; missing: string }[] }).permissions ??
    [];
  const monitor = !perms.some((p) => p.missing === 'clusterMonitor');
  const querystats = source.some((x) => x.labels.source === 'querystats');
  const hasShapes = (valueOf(shapes) ?? 0) > 0 || statementFacts(ctx, E).size > 0;
  const hasPairs = (valueOf(sight) ?? 0) > 0;
  const hasColls = (valueOf(colls) ?? 0) > 0;
  const rows = [
    { what: 'monitor', ok: monitor },
    { what: 'shapes', ok: hasShapes, hide: querystats ? 'shapes' : 'slowlog' },
    { what: 'pairs', ok: hasPairs },
    { what: 'collections', ok: hasColls },
  ];
  const step = !monitor
    ? 'db.getSiblingDB("admin").grantRolesToUser("watchlog", [{ role: "clusterMonitor", db: "admin" }])'
    : !hasShapes
      ? SLOWMS_STEP
      : null;
  return [
    {
      id: 'reads',
      title: `${P}.setup.reads`,
      kind: 'table',
      span: 2,
      state: 'ok',
      note: { key: `${P}.setup.never` },
      columns: [`${P}.setup.what`, `${P}.setup.state`],
      rows: rows.map((r) => ({
        cells: [
          `${P}.setup.item.${r.what}`,
          r.ok ? `${P}.setup.reading` : `${P}.setup.hides.${r.hide ?? r.what}`,
        ],
        ...(r.ok ? {} : { severity: 'warning' as Severity }),
      })),
    },
    ...(step
      ? [
          {
            id: 'step',
            title: `${P}.setup.step`,
            kind: 'code' as const,
            span: 2 as const,
            state: 'ok' as const,
            lead: { key: `${P}.setup.lead.${!monitor ? 'monitor' : 'slowms'}` },
            code: step,
            foot: { key: `${P}.setup.foot` },
          },
        ]
      : []),
  ];
}
