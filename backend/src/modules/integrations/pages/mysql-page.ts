// SPDX-License-Identifier: AGPL-3.0-only
// MySQL's page on one scroll (1.7, ADR-254), the shape of PostgreSQL's (postgres-page.ts):
// "Right now" from the page's findings, the chart (busy with, statements by type, rows,
// connections), who uses what (services → tables by their share of the database's time), the
// statements worst first, why it is slow (the waits, each with its reason), and four cards
// (connections, replication, storage, InnoDB). A statement, a table, a client and the blocking
// tree open in drawers. Every number shown twice is read once here.
import { anyOf } from '../../query/catalog.js';
import {
  MY,
  clientOf,
  longTxn,
  missingIndex,
  ownersOf,
  scopedAlerts,
  statementFacts,
  statementRows,
  statementStats,
  tablesIn,
  sentBy,
  transactionsOf,
  treePanel,
  treeSessions,
  waitsOver,
  type StatementFact,
  type StatementStats,
  type TreeSession,
  type Txn,
  usualIf,
} from './db-deep.js';
import {
  addrsOf,
  catalogTables,
  causesPanel,
  changeBefore,
  cut,
  nowLegends,
  sameFacts,
  statementText,
  clientMarkers,
  foldRepeats,
  leakStart,
  type Change,
  duration,
  flowPanel,
  heroPanel,
  lockedStatements,
  ms,
  pct,
  rootOf,
  rowsPanel,
  sightingsOf,
  statementSparks,
  workloadLink,
  worstFirst,
  type CauseItem,
  type Marker,
} from './db-page.js';
import * as deep from './mysql-deep.js';
import type { Owner } from './owners.js';
import { bytes } from './owners.js';
import { history, rightNow, zoomed } from './one-page.js';
import { instant, one, peakStack, pointsOf, range, valueOf, windowOf } from './query.js';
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

const E = MY;
const P = 'integrations.mysql.page';
const RATE = '2m';

const connsOf = (s: string) => `sum(watchlog_mysql_threads_connected{${s}})`;

/** The tables MySQL reported (every 10 minutes): their drawer ids and the names a statement may use. */
async function catalogOf(ctx: PageContext) {
  const r = await instant(
    ctx,
    `max by (db, table) (last_over_time(watchlog_mysql_table_size_bytes_estimate{${one(ctx.row.id)}}[30m]))`,
  );
  return r.map((x) => {
    const db = x.labels.db ?? '';
    const table = x.labels.table ?? '';
    const k = table.toLowerCase();
    return {
      id: `${db}/${table}`,
      names: [k, k.split('.').pop()!],
      size: x.points[0]?.[1] ?? 0,
    };
  });
}
type Catalog = Awaited<ReturnType<typeof catalogOf>>;

/** "shop/stock" → "stock". */
const tableName = (id: string) => id.slice(id.indexOf('/') + 1);

/** Rows read by full scans per table over 6 h, by lower-case name (the index hint's input). */
async function fullScans(ctx: PageContext): Promise<Map<string, number>> {
  const r = await instant(
    ctx,
    `sum by (table) (increase(watchlog_mysql_table_full_scan_rows_total{${one(ctx.row.id)}}[6h]))`,
  );
  const out = new Map<string, number>();
  for (const x of r) {
    const k = (x.labels.table ?? '').toLowerCase();
    out.set(k, (out.get(k) ?? 0) + (x.points[0]?.[1] ?? 0));
  }
  return out;
}

interface ClientRow {
  addr: string;
  /** The MySQL user: a client's name where its address isn't known. */
  app: string;
  connections: number;
  idle?: number;
  idle_min?: number;
}
const clientRows = (ctx: PageContext): ClientRow[] =>
  (
    (ctx.row.status_details as { extra?: { clients?: Record<string, unknown>[] } }).extra
      ?.clients ?? []
  ).map((x) => ({
    addr: String(x.addr ?? ''),
    app: String(x.user ?? ''),
    connections: Number(x.connections ?? 0),
    idle: Number(x.sleeping ?? 0),
    idle_min: Number(x.idle_min ?? 0),
  }));

/**
 * The period "Why it is slow" looks at: the one dragged on the chart, else the last 15 minutes
 * (the findings' window, so the causes and the hero speak of the same moment).
 */
export const waitWindow = (ctx: PageContext) =>
  ctx.params?.from && ctx.params?.to ? Math.max(300, ctx.range) : Math.min(ctx.range, 900);

/** Everything the page and its drawers read, once. */
export interface MyData {
  now: number;
  /** When the connection leak going on now began, when there is one and it is known. */
  leakSince?: number | null;
  reasons: Reason[];
  owners: Map<string, Owner>;
  stats: Map<string, StatementStats>;
  facts: Map<string, StatementFact>;
  scans: Map<string, number>;
  catalog: Catalog;
  sightings: Map<string, Map<string, number>>;
  locked: Set<string>;
  waits: { by: Record<string, number>; total: number };
  tree: TreeSession[];
  txns: Txn[];
  conns: Map<string, number>;
  c: number | null;
  max: number | null;
  blocked: number;
  longestBlock: number;
  tps: number | null;
  tpsUsual: number | null;
  lockedTable: string | null;
}

export async function myData(ctx: PageContext): Promise<MyData> {
  const s = one(ctx.row.id);
  const now = Math.floor(ctx.now / 1000);
  const tps = (off = '', w = RATE) => `sum(rate(watchlog_mysql_questions_total{${s}}[${w}]${off}))`;
  const { mysqlReasons } = await import('./mysql.js');
  const [
    reasons,
    owners,
    stats,
    scans,
    catalog,
    sightings,
    locked,
    waits,
    c,
    m,
    blocked,
    longestBlock,
    tpsNow,
    tpsUsual,
    lockedRel,
  ] = await Promise.all([
    mysqlReasons(ctx),
    ownersOf(ctx),
    statementStats(ctx, E),
    fullScans(ctx),
    catalogOf(ctx),
    sightingsOf(ctx, E),
    lockedStatements(ctx, E),
    waitsOver(ctx, E, now, waitWindow(ctx)),
    instant(ctx, connsOf(s)),
    instant(ctx, `max(watchlog_mysql_setting{${s}, name="max_connections"})`),
    instant(ctx, `sum(watchlog_mysql_blocked_sessions{${s}})`),
    instant(ctx, `max(watchlog_mysql_longest_block_seconds{${s}})`),
    instant(ctx, tps()),
    usualIf(ctx, tps(' offset 15m', '6h'), `watchlog_mysql_questions_total{${s}}`),
    Promise.resolve([] as { labels: Record<string, string> }[]),
  ]);
  const conns = new Map<string, number>();
  for (const x of clientRows(ctx)) {
    const name = clientOf(owners, x.addr, x.app).name;
    conns.set(name, (conns.get(name) ?? 0) + x.connections);
  }
  void lockedRel;
  // The table the longest wait is on ("shop.stock"), as the drawer's id.
  const worstWait = [
    ...((
      ctx.row.status_details as { extra?: { blocking?: { table?: string; seconds?: number }[] } }
    ).extra?.blocking ?? []),
  ].sort((a, b) => Number(b.seconds ?? 0) - Number(a.seconds ?? 0))[0];
  const lockedName = (worstWait?.table ?? '').replace(/`/g, '');
  // When a leak going on now began, from the connections of the last six hours.
  const leak = reasons.find((r) => r.code === 'connection_leak');
  const leakSince = leak
    ? leakStart(
        pointsOf(
          (
            await range(history(ctx), `sum(watchlog_mysql_threads_connected{${one(ctx.row.id)}})`)
          )[0],
        ),
        Number(leak.facts.n ?? 0),
      )
    : null;
  return {
    now,
    leakSince,
    reasons,
    owners,
    stats,
    facts: statementFacts(ctx, E),
    scans,
    catalog,
    sightings,
    locked,
    waits,
    tree: treeSessions(ctx),
    txns: transactionsOf(ctx),
    conns,
    c: valueOf(c),
    max: valueOf(m),
    blocked: valueOf(blocked) ?? 0,
    longestBlock: valueOf(longestBlock) ?? 0,
    tps: valueOf(tpsNow),
    tpsUsual: valueOf(tpsUsual),
    lockedTable: lockedName
      ? (catalog.find((t) => t.id === lockedName.replace('.', '/'))?.id ??
        lockedName.replace('.', '/'))
      : null,
  };
}

// ---------------------------------------------------------------------------- findings

/** The lock everyone waits on: its holder, its open transaction, who waits. */
export interface LockStory {
  root: TreeSession;
  holder: { name: string; link?: Link };
  txn: Txn | null;
  waiting: number;
  longest: number;
  table: string | null;
}

export function lockStory(d: MyData): LockStory | null {
  const root = rootOf(d.tree);
  if (!root) return null;
  const waiting = d.tree.filter((t) => t.blockedBy.length);
  return {
    root,
    holder: clientOf(d.owners, root.addr, root.app),
    txn: d.txns.find((t) => t.id === root.id) ?? null,
    waiting: Math.max(waiting.length, d.blocked),
    longest: Math.max(d.longestBlock, ...waiting.map((t) => t.seconds)),
    table: d.lockedTable,
  };
}

/** How many of a client's sessions wait on the lock (the blocking tree's waiting nodes). */
function waitingOn(d: MyData, lock: LockStory, name: string): number {
  if (lock.holder.name === name) return 0;
  return d.tree.filter((t) => t.blockedBy.length && clientOf(d.owners, t.addr, t.app).name === name)
    .length;
}

/** The client leaking connections (the finding's), with its numbers. */
const leakOf = (d: MyData) => d.reasons.find((r) => r.code === 'connection_leak');

/** Clients and tables with a finding: the flow's red and the drawers' cause. */
function flagged(d: MyData) {
  const clients = new Map<string, { severity: Severity; key: string; values?: Text['values'] }>();
  const tables = new Map<string, { severity: Severity; key: string; values?: Text['values'] }>();
  const lock = lockStory(d);
  if (lock) {
    clients.set(lock.holder.name, {
      severity: 'critical',
      key: `${P}.flow.holdsLock`,
      values: { held: lock.txn ? duration(lock.txn.age) : null },
    });
    if (lock.table)
      tables.set(lock.table, {
        severity: 'critical',
        key: `${P}.flow.lockedTable`,
        values: { n: lock.waiting },
      });
  }
  const leak = leakOf(d);
  if (leak)
    clients.set(String(leak.facts.who ?? null), {
      severity: leak.severity,
      key: `${P}.flow.leaks`,
      values: { idle: leak.facts.n ?? null },
    });
  for (const f of d.facts.values()) {
    const idx = missingIndex(E, f, d.scans);
    if (!idx) continue;
    for (const t of catalogTables(f.text, d.catalog))
      if (!tables.has(t)) tables.set(t, { severity: 'info', key: `${P}.flow.scanned`, values: {} });
  }
  return { clients, tables };
}

// ---------------------------------------------------------------------------- the hero

function numbers(d: MyData): HeroPanel['numbers'] {
  let calls = 0;
  let secs = 0;
  let callsU = 0;
  let secsU = 0;
  for (const st of d.stats.values()) {
    calls += st.calls;
    secs += st.seconds;
    if (st.usual !== null && st.calls > 0) {
      callsU += st.calls;
      secsU += st.usual * st.calls;
    }
  }
  const mean = calls > 0 ? secs / calls : null;
  const usual = callsU > 0 ? secsU / callsU : null;
  const pctUsed = d.c !== null && d.max ? d.c / d.max : null;
  return [
    {
      id: 'tps',
      labelKey: `${P}.n.tps`,
      value: d.tps,
      unit: 'per_second',
      ...(d.tpsUsual !== null && d.tps !== null
        ? {
            sub: {
              key: `${P}.n.usually`,
              values: { usual: Math.round(d.tpsUsual).toLocaleString('en-US') },
            },
          }
        : {}),
      ...(d.tps !== null && d.tpsUsual && d.tps < d.tpsUsual * 0.6
        ? { severity: 'warning' as Severity }
        : {}),
    },
    {
      id: 'mean',
      labelKey: `${P}.n.mean`,
      value: mean,
      unit: 'seconds',
      ...(usual !== null ? { sub: { key: `${P}.n.usually`, values: { usual: ms(usual) } } } : {}),
      ...(mean !== null && usual !== null && mean > 3 * usual && mean - usual > 0.005
        ? { severity: 'warning' as Severity }
        : {}),
    },
    {
      id: 'blocked',
      labelKey: `${P}.n.blocked`,
      value: d.blocked,
      unit: 'count',
      ...(d.blocked > 0
        ? { severity: (d.longestBlock > 60 ? 'critical' : 'warning') as Severity }
        : {}),
    },
    {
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

const worst = (r: Reason[]) =>
  [...r].sort(
    (a, b) =>
      (b.severity === 'critical' ? 2 : b.severity === 'warning' ? 1 : 0) -
      (a.severity === 'critical' ? 2 : a.severity === 'warning' ? 1 : 0),
  );

/** "It began after “…” at 15:56.": the change as the chart's pill names it. */
const afterOf = (m: Marker | undefined): Text[] =>
  !m
    ? []
    : m.kind === 'rollout'
      ? [
          {
            key: `${P}.hero.afterRollout`,
            values: { name: String(m.text.values?.name ?? ''), changeAt: m.at },
          },
        ]
      : [
          {
            key: `${P}.hero.after`,
            values: { change: String(m.text.values?.title ?? ''), changeAt: m.at },
          },
        ];

/** The change the hero's finding began after: before the lock's transaction, or the leak. */
export function myChange(d: MyData, markers: Marker[]): Marker | undefined {
  const bad = d.reasons.filter((r) => r.severity === 'critical' || r.severity === 'warning');
  const lock = lockStory(d);
  if (
    lock &&
    bad.some(
      (r) =>
        r.code === 'lock_waits' || (r.code === 'long_transaction' && Number(r.facts.blocks) > 0),
    )
  ) {
    // Before the transaction began (else before it went idle).
    const began = lock.txn
      ? d.now - lock.txn.age
      : lock.root.xact
        ? d.now - lock.root.xact
        : d.now - lock.longest;
    return changeBefore(markers, Math.min(began, d.now), lock.holder.name);
  }
  const leak = bad.find((r) => r.code === 'connection_leak');
  if (!leak) return undefined;
  // Every one of the leaked connections has been idle this long; the first opened before.
  const idle = d.now - Number(leak.facts.idleFor ?? 0);
  return changeBefore(markers, Math.min(d.leakSince ?? idle, idle), String(leak.facts.who ?? ''));
}

export function myHero(d: MyData, markers: Marker[]): HeroPanel {
  const change = myChange(d, markers);
  const n = numbers(d);
  const bad = worst(d.reasons.filter((r) => r.severity === 'critical' || r.severity === 'warning'));
  const lock = lockStory(d);
  const lockReason = bad.find(
    (r) => r.code === 'lock_waits' || (r.code === 'long_transaction' && Number(r.facts.blocks) > 0),
  );
  if (lock && lockReason) {
    const cause: Text[] = [];
    const idleSince = lock.txn?.idle ? d.now - lock.txn.idleFor : null;
    cause.push({
      key: lock.txn?.idle ? `${P}.hero.lockIdle` : `${P}.hero.lockHeld`,
      values: {
        name: short(lock.holder.name),
        table: lock.table ? tableName(lock.table) : null,
        held: lock.txn ? duration(lock.txn.age) : lock.root.xact ? duration(lock.root.xact) : null,
        at: idleSince,
      },
    });
    cause.push({
      key: `${P}.hero.lockWaiting`,
      values: { n: lock.waiting, longest: duration(lock.longest) },
    });
    cause.push(...afterOf(change));
    return heroPanel({
      e: E,
      severity: lock.longest > 60 || lockReason.severity === 'critical' ? 'critical' : 'warning',
      sentence: { key: `${P}.hero.lock` },
      // The longest wait began when the writes started to wait.
      since: Math.round(d.now - lock.longest),
      cause,
      target: 'causes',
      ...(workloadLink(lock.holder) ? { open: workloadLink(lock.holder)! } : {}),
      numbers: n,
    });
  }
  const leak = bad.find((r) => r.code === 'connection_leak');
  const near = bad.find((r) => r.code === 'connections_near_max');
  if (leak || near) {
    const holder = leak
      ? [...d.owners.values()].find((o) => o.name === (leak.facts.who ?? null))
      : undefined;
    return heroPanel({
      e: E,
      severity: (leak ?? near)!.severity,
      sentence: { key: `${P}.hero.connections` },
      cause: leak
        ? [
            {
              key: `${P}.hero.leak`,
              values: {
                name: short(String(leak.facts.who ?? null)),
                n: leak.facts.n ?? null,
                idle: leak.facts.idle ?? null,
                pct: leak.facts.pct ?? null,
              },
            },
            ...afterOf(change),
          ]
        : [
            {
              key: `${P}.hero.near`,
              values: { pct: near!.facts.pct ?? null, top: near!.facts.top ?? null },
            },
          ],
      target: 'card-connections',
      ...(holder?.id
        ? { open: { kind: holder.kind, id: holder.id, name: holder.name } as Link }
        : leak?.links?.[0]
          ? { open: leak.links[0] as Link }
          : {}),
      numbers: n,
    });
  }
  const slow = bad.find((r) => r.code === 'statement_slower');
  if (slow) {
    const st = d.stats.get(String(slow.facts.statement ?? null));
    const sb = [...(d.sightings.get(String(slow.facts.statement ?? null)) ?? new Map())].sort(
      (a, b) => b[1] - a[1],
    )[0];
    const sender = sb ? clientOf(d.owners, sb[0]) : null;
    return heroPanel({
      e: E,
      severity: 'warning',
      sentence: {
        key: `${P}.hero.slower`,
        values: { x: Number(slow.facts.x ?? null), word: times(Number(slow.facts.x ?? null)) },
      },
      cause: [
        {
          key: (slow.facts.sinceAt ?? null) ? `${P}.hero.slowerSince` : `${P}.hero.slowerNow`,
          values: {
            name: cut(statementText(String(slow.facts.query ?? null))),
            mean: st?.mean ? ms(st.mean) : String(slow.facts.mean ?? null),
            usual: st?.usual ? ms(st.usual) : null,
            at: (slow.facts.sinceAt as number | null | undefined) ?? null,
          },
        },
        ...(sender && sender.name !== 'local'
          ? [{ key: `${P}.hero.sentBy`, values: { who: short(sender.name) } }]
          : []),
      ],
      target: 'statements',
      ...(workloadLink(sender) ? { open: workloadLink(sender)! } : {}),
      numbers: n,
    });
  }
  const first = bad[0];
  if (first) {
    const target = /replica|slot|wraparound|autovacuum|vacuum|setting|sequence/.test(first.code)
      ? 'cards'
      : /query|statement|waits/.test(first.code)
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

/** The calm hero's line, as the other applications have one: the rate and the connections. */
function calmLine(d: { tps: number | null; c: number | null; max: number | null }): Text[] {
  if (d.tps === null) return [];
  const rate = Math.round(d.tps).toLocaleString('en-US');
  return [
    d.c !== null && d.max
      ? { key: `${P}.hero.okLine`, values: { rate, n: d.c, max: d.max } }
      : { key: `${P}.hero.okRate`, values: { rate } },
  ];
}

/** The hero's sentence for a finding the page has no story of its own for. */
function sentenceOf(code: string): string {
  if (/long_query/.test(code)) return 'longQuery';
  if (/replica_lag/.test(code)) return 'lag';
  if (/slot/.test(code)) return 'slot';
  if (/wraparound/.test(code)) return 'wraparound';
  if (/waits_mostly/.test(code)) return 'waits';
  if (/idle_in_transaction|long_transaction/.test(code)) return 'idleTx';
  if (/deadlock/.test(code)) return 'deadlocks';
  if (/autovacuum/.test(code)) return 'vacuum';
  return 'other';
}

const times = (x: number) =>
  ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][x] ?? `${x}`;

/** "shop/checkout-api" → "checkout-api". */
const short = (name: string) => {
  const i = name.indexOf('/');
  return i > 0 && !/^\d/.test(name) ? name.slice(i + 1) : name;
};

// ---------------------------------------------------------------------------- the chart

export async function chartOf(ctx: PageContext, markers: Marker[]): Promise<ChartPanel> {
  const s = one(ctx.row.id);
  const [waits, commands, rows, threads, max] = await Promise.all([
    // Each step's worst moment: sessions waiting on a lock first, else the most active.
    peakStack(
      ctx,
      `sum by (wait) (avg_over_time(watchlog_mysql_active_sessions{${s}}[2m]))`,
      (at) => at({ wait: 'lock' }),
    ),
    range(ctx, `sum by (command) (rate(watchlog_mysql_commands_total{${s}}[${RATE}]))`),
    range(ctx, `sum by (op) (rate(watchlog_mysql_rows_total{${s}}[${RATE}]))`),
    peakStack(
      ctx,
      [
        `label_replace(sum(watchlog_mysql_threads_connected{${s}}), "part", "connected", "", "")`,
        `label_replace(sum(watchlog_mysql_threads_running{${s}}), "part", "running", "", "")`,
      ],
      (at) => at({ part: 'connected' }),
    ),
    range(ctx, `max(watchlog_mysql_setting{${s}, name="max_connections"})`),
  ]);
  const by = (r: typeof waits, label: string, v: string) =>
    r.find((x) => x.labels[label] === v)?.points ?? [];
  // Sleeping connections: connected less running, at each step.
  const running = by(threads, 'part', 'running');
  const run = new Map(running.map(([t, y]) => [t, y]));
  const sleeping = by(threads, 'part', 'connected').map(([t, y]) => [
    t,
    y === null ? null : Math.max(0, y - (run.get(t) ?? 0)),
  ]) as [number, number | null][];
  const C = P + '.chart'; // a prefix, not a key
  return {
    id: 'chart',
    title: `${C}.title`,
    kind: 'chart',
    span: 2,
    state: waits.length || commands.length ? 'ok' : 'empty',
    views: [
      {
        id: 'busy',
        titleKey: `${C}.busy`,
        unit: 'count',
        totalKey: `${C}.active`,
        // The page shows it only when none of these lines has a reading; idle is a line at zero.
        emptyKey: `${C}.noWaits`,
        series: [
          {
            id: 'cpu',
            nameKey: `${C}.cpu`,
            tone: 'green',
            points: by(waits, 'wait', 'cpu'),
            stacked: true,
            gradient: true,
          },
          {
            id: 'io',
            nameKey: `${C}.io`,
            tone: 'amber',
            points: by(waits, 'wait', 'io'),
            stacked: true,
          },
          {
            id: 'lock',
            nameKey: `${C}.lock`,
            tone: 'red',
            points: by(waits, 'wait', 'lock'),
            stacked: true,
          },
          {
            id: 'client',
            nameKey: `${C}.client`,
            tone: 'blue',
            points: by(waits, 'wait', 'client'),
            stacked: true,
          },
          {
            id: 'other',
            nameKey: `${C}.other`,
            tone: 'grey',
            points: by(waits, 'wait', 'other'),
            stacked: true,
          },
        ],
      },
      {
        id: 'statements',
        titleKey: `${C}.statements`,
        unit: 'per_second',
        totalKey: `${C}.allStatements`,
        series: (
          [
            ['select', 'green'],
            ['insert', 'blue'],
            ['update', 'violet'],
            ['delete', 'amber'],
            ['other', 'grey'],
          ] as const
        ).map(([c, tone], i) => ({
          id: c,
          nameKey: `${C}.${c}`,
          tone,
          points: by(commands, 'command', c),
          stacked: true,
          ...(i === 0 ? { gradient: true } : {}),
        })),
      },
      {
        id: 'rows',
        titleKey: `${C}.rows`,
        unit: 'per_second',
        series: (['read', 'inserted', 'updated', 'deleted'] as const).map((o, i) => ({
          id: o,
          nameKey: `${C}.${o}`,
          tone: (['blue', 'green', 'violet', 'amber'] as const)[i]!,
          points: by(rows, 'op', o),
        })),
      },
      {
        id: 'connections',
        titleKey: `${C}.connections`,
        unit: 'count',
        totalKey: `${C}.allConns`,
        series: [
          {
            id: 'running',
            nameKey: `${C}.cRunning`,
            tone: 'green',
            points: running,
            stacked: true,
            gradient: true,
          },
          {
            id: 'sleeping',
            nameKey: `${C}.cSleeping`,
            tone: 'blue',
            points: sleeping,
            stacked: true,
          },
          { id: 'max', nameKey: `${C}.cMax`, tone: 'grey', points: pointsOf(max[0]) },
        ],
      },
    ],
    markers,
  };
}

/** Rollouts and events of the clients; the moment the lock was taken. */
async function changesOf(ctx: PageContext, d: MyData, at = ctx.now): Promise<Change[]> {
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

function pillsOf(ctx: PageContext, d: MyData, changes: Change[]): Marker[] {
  const lock = lockStory(d);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const out = foldRepeats(E, changes, w, myChange(d, changes));
  const taken = lock?.txn ? d.now - lock.txn.age : lock?.root.xact ? d.now - lock.root.xact : null;
  if (lock && taken && taken >= w.start)
    out.push({
      at: taken,
      kind: 'event',
      text: { key: `${P}.marker.lock`, values: { name: short(lock.holder.name), at: taken } },
      severity: 'critical',
    });
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------------------- the causes

export function myCauses(d: MyData): ReturnType<typeof causesPanel> {
  const total = d.waits.total;
  if (total < 0.05) return causesPanel(E, [], { key: `${P}.quiet` });
  const share = (w: string) => (d.waits.by[w] ?? 0) / total;
  const lock = lockStory(d);
  const items: CauseItem[] = [];
  const text = (id: string | undefined) =>
    id ? cut(statementText(d.facts.get(id)?.text ?? `queryid ${id}`)) : null;
  // Locks: who holds it and since when.
  if (share('lock') > 0)
    items.push({
      id: 'lock',
      share: share('lock'),
      title: { key: `${P}.why.lock.title` },
      text: lock
        ? {
            key: lock.txn?.idle ? `${P}.why.lock.idle` : `${P}.why.lock.held`,
            values: {
              name: short(lock.holder.name),
              table: lock.table ? tableName(lock.table) : null,
              held: lock.txn ? duration(lock.txn.age) : null,
              n: lock.waiting,
            },
          }
        : { key: `${P}.why.lock.short` },
      phrase: `${P}.why.lock.phrase`,
      severity: lock && lock.longest > 60 ? 'critical' : 'warning',
      since: lock?.txn ? d.now - lock.txn.age : null,
      ...(lock
        ? {
            link: {
              kind: 'item',
              tab: 'blocking',
              id: lock.root.id,
              name: lock.holder.name,
            } as Link,
          }
        : {}),
    });
  // The disk: the statement reading the most blocks, a missing index when it says so.
  if (share('io') > 0) {
    const reader = [...d.facts.values()]
      .filter((f) => (f.blocks ?? f.examined ?? 0) > 0)
      .sort((a, b) => (b.blocks ?? b.examined ?? 0) - (a.blocks ?? a.examined ?? 0))[0];
    const idx = reader ? missingIndex(E, reader, d.scans) : null;
    items.push({
      id: 'io',
      share: share('io'),
      title: { key: `${P}.why.io.title` },
      text: idx
        ? { key: `${P}.why.io.index`, values: { name: text(reader!.id), table: idx.table } }
        : reader
          ? { key: `${P}.why.io.reader`, values: { name: text(reader.id) } }
          : { key: `${P}.why.io.short` },
      phrase: `${P}.why.io.phrase`,
      severity: share('io') >= 0.5 ? 'warning' : 'info',
      ...(reader
        ? { link: { kind: 'item', tab: 'statement', id: reader.id, name: 'statement' } as Link }
        : {}),
    });
  }
  // Running: the statement with the most time; its index hint when it has one.
  // Its words match its share: a statement is named only when running is a real part of the
  // time (5%), among the statements that don't wait on a lock, with its share of their time.
  if (share('cpu') > 0) {
    const free = [...d.stats.values()].filter((s) => s.seconds > 0 && !d.locked.has(s.id));
    const freeTotal = free.reduce((a, s) => a + s.seconds, 0);
    const top = share('cpu') >= 0.05 ? free.sort((a, b) => b.seconds - a.seconds)[0] : undefined;
    const idx = top ? missingIndex(E, d.facts.get(top.id), d.scans) : null;
    items.push({
      id: 'cpu',
      share: share('cpu'),
      title: { key: `${P}.why.cpu.title` },
      text: idx
        ? { key: `${P}.why.cpu.index`, values: { name: text(top!.id), table: idx.table } }
        : top
          ? {
              key: `${P}.why.cpu.top`,
              values: { name: text(top.id), pct: pct(top.seconds / freeTotal) },
            }
          : { key: `${P}.why.cpu.short` },
      phrase: `${P}.why.cpu.phrase`,
      severity: idx ? 'warning' : 'info',
      ...(top
        ? { link: { kind: 'item', tab: 'statement', id: top.id, name: 'statement' } as Link }
        : {}),
    });
  }
  if (share('client') > 0) {
    const idle = d.txns.filter((t) => t.idle).sort((a, b) => b.idleFor - a.idleFor)[0];
    items.push({
      id: 'client',
      share: share('client'),
      title: { key: `${P}.why.client.title` },
      text: idle
        ? {
            key: `${P}.why.client.idle`,
            values: {
              name: short(clientOf(d.owners, idle.addr, idle.app).name),
              idle: duration(idle.idleFor),
            },
          }
        : { key: `${P}.why.client.short` },
      phrase: `${P}.why.client.phrase`,
      severity: 'info',
    });
  }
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

export async function cardsOf(ctx: PageContext, d: MyData): Promise<SummariesPanel> {
  const s = one(ctx.row.id);
  const [
    lag,
    isReplica,
    running,
    size,
    growth,
    binlog,
    reads,
    requests,
    hll,
    redoUse,
    redoCap,
    volume,
  ] = await Promise.all([
    instant(ctx, `max(watchlog_mysql_replica_lag_seconds{${s}})`),
    instant(ctx, `max(watchlog_mysql_is_replica{${s}})`),
    instant(ctx, `min(watchlog_mysql_replica_running{${s}})`),
    instant(
      ctx,
      `sum(max by (db, table) (last_over_time(watchlog_mysql_table_size_bytes_estimate{${s}}[30m])))`,
    ),
    instant(
      ctx,
      `sum(max by (db, table) (deriv(watchlog_mysql_table_size_bytes_estimate{${s}}[7d]) and last_over_time(watchlog_mysql_table_size_bytes_estimate{${s}}[1h] offset 1d))) * 86400`,
    ),
    instant(ctx, `max(watchlog_mysql_binlog_bytes{${s}})`),
    instant(ctx, `sum(rate(watchlog_mysql_buffer_pool_reads_total{${s}}[15m]))`),
    instant(ctx, `sum(rate(watchlog_mysql_buffer_pool_read_requests_total{${s}}[15m]))`),
    instant(ctx, `max(watchlog_mysql_history_list_length{${s}})`),
    instant(ctx, `max(watchlog_mysql_redo_in_use_bytes{${s}})`),
    instant(ctx, `max(watchlog_mysql_redo_capacity_bytes{${s}})`),
    import('./postgres.js').then((m) => m.volumeOf(ctx)),
  ]);
  const C = P + '.cards'; // a prefix, not a key
  const sevOf = (codes: RegExp): Severity | undefined =>
    worst(d.reasons.filter((r) => codes.test(r.code) && r.severity !== 'info'))[0]?.severity;
  const used = d.c !== null && d.max ? d.c / d.max : null;
  const top = [...d.conns].sort((a, b) => b[1] - a[1]);
  const leak = leakOf(d);
  const connSev = sevOf(/connections_near_max|connection_leak|connections_refused/);
  const TONES = ['blue', 'violet', 'green', 'amber'] as const;
  const cards: SummariesPanel['cards'] = [
    {
      id: 'connections',
      titleKey: `${C}.connections`,
      value: used,
      unit: 'ratio',
      words: { key: used === null ? NOT_KNOWN : `${C}.ofLimit` },
      text:
        used === null
          ? { key: `${C}.connUnknown` }
          : leak
            ? {
                key: `${C}.connLeak`,
                values: {
                  n: d.c,
                  max: d.max,
                  who: short(String(leak.facts.who ?? null)),
                  k: leak.facts.n ?? null,
                },
              }
            : top[0]
              ? {
                  key: `${C}.connTop`,
                  values: { n: d.c, max: d.max, who: short(top[0][0]), k: top[0][1] },
                }
              : { key: `${C}.connNone`, values: { n: d.c, max: d.max } },
      bar:
        d.max && d.c !== null
          ? [
              ...top.slice(0, 3).map(([, k], i) => ({
                share: k / d.max!,
                tone: (leak && top[i]![0] === leak.facts.who ? 'red' : TONES[i]!) as
                  'red' | (typeof TONES)[number],
              })),
              {
                share: Math.max(0, (d.c - top.slice(0, 3).reduce((a, [, k]) => a + k, 0)) / d.max),
                tone: 'grey' as const,
              },
            ]
          : [],
      legend: top.slice(0, 3).map(([name, k], i) => ({
        text: { key: `${C}.legendN`, values: { name: short(name), n: k } },
        tone: (leak && name === leak.facts.who ? 'red' : TONES[i]!) as
          'red' | (typeof TONES)[number],
      })),
      ...(connSev ? { severity: connSev } : {}),
      open: 'connections',
    },
  ];
  // Replication: a replica's lag and its threads; a source says it has none to show.
  const lagS = valueOf(lag);
  const replica = (valueOf(isReplica) ?? 0) > 0;
  const repSev = sevOf(/replica_lag|replica_stopped/);
  cards.push({
    id: 'replication',
    titleKey: `${C}.replication`,
    // A source has no replica that WatchLog reads: the words say it, without a 0.
    value: replica ? lagS : null,
    unit: replica ? 'seconds' : 'count',
    words: {
      key: !replica ? `${C}.source` : lagS === null ? `${C}.lagUnknown` : `${C}.behind`,
    },
    text: {
      key: replica ? (valueOf(running) === 0 ? `${C}.repStopped` : `${C}.repText`) : `${C}.repNone`,
      values: { binlog: bytes(valueOf(binlog) ?? 0) },
    },
    bar: [{ share: 1, tone: replica ? (repSev ? 'amber' : 'green') : 'empty' }],
    legend: replica
      ? [{ text: { key: `${C}.replicating` }, tone: repSev ? 'amber' : 'green' }]
      : [],
    ...(repSev ? { severity: repSev } : {}),
    open: 'replication',
  });
  // Storage: the tables' size, their growth and the days the volume lasts; the binary logs.
  const sz = valueOf(size);
  const g = valueOf(growth);
  const days =
    volume && volume.perDay && volume.perDay > 0
      ? Math.floor((volume.capacity - volume.used) / volume.perDay)
      : null;
  const blRead = valueOf(binlog);
  const bl = blRead ?? 0;
  const gib = sz !== null ? sz / 2 ** 30 : null;
  const storeSev =
    sevOf(/binlog_fills_disk/) ?? (days !== null && days < 14 ? 'warning' : undefined);
  cards.push({
    id: 'storage',
    titleKey: `${C}.storage`,
    // Without the tables' sizes (no SELECT on mysql.innodb_table_stats), the binary logs'.
    value:
      gib === null
        ? blRead === null
          ? null
          : bl >= 2 ** 30
            ? bl / 2 ** 30
            : bl / 2 ** 20
        : gib >= 1
          ? gib
          : (sz ?? 0) / 2 ** 20,
    unit: 'count',
    words: {
      key:
        gib === null
          ? blRead === null
            ? NOT_KNOWN
            : bl >= 2 ** 30
              ? `${C}.binlogGib`
              : `${C}.binlogMib`
          : gib >= 1
            ? `${C}.gib`
            : `${C}.mib`,
    },
    text: {
      key: days !== null ? `${C}.storeDays` : g !== null ? `${C}.storeGrows` : `${C}.storeFlat`,
      values: { grows: bytes(Math.abs(g ?? 0)), days, binlog: bytes(bl) },
    },
    bar: volume
      ? [
          { share: Math.min(1, (sz ?? 0) / volume.capacity), tone: 'blue' },
          { share: Math.min(1, bl / volume.capacity), tone: 'violet' },
        ]
      : sz
        ? [
            { share: sz / (sz + bl), tone: 'blue' },
            { share: bl / (sz + bl), tone: 'violet' },
          ]
        : [],
    legend: [
      ...(volume
        ? [
            {
              text: { key: `${C}.ofVolume`, values: { pct: pct(volume.used / volume.capacity) } },
              tone: 'blue' as const,
            },
          ]
        : gib !== null
          ? [{ text: { key: `${C}.tables` }, tone: 'blue' as const }]
          : []),
      { text: { key: `${C}.binlog`, values: { size: bytes(bl) } }, tone: 'violet' },
    ],
    ...(storeSev ? { severity: storeSev } : {}),
    open: 'tables',
  });
  // InnoDB: the buffer pool's hit, the history list, the redo log.
  const rd = valueOf(reads) ?? 0;
  const rq = valueOf(requests) ?? 0;
  const hit = rq > 0 ? Math.max(0, 1 - rd / rq) : null;
  const ru = valueOf(redoUse);
  const rc = valueOf(redoCap);
  const innoSev = sevOf(/buffer_pool|history_list|redo/);
  cards.push({
    id: 'innodb',
    titleKey: `${C}.innodb`,
    value: hit,
    unit: 'ratio',
    words: { key: hit === null ? `${C}.noReads` : `${C}.hit` },
    text: {
      key: `${C}.innoText`,
      values: {
        hll: Math.round(valueOf(hll) ?? 0).toLocaleString('en-US'),
        redo: ru !== null && rc ? pct(ru / rc) : '–',
      },
    },
    bar:
      hit !== null
        ? [
            { share: hit, tone: hit < 0.95 ? 'amber' : 'green' },
            { share: 1 - hit, tone: 'empty' },
          ]
        : [],
    legend:
      hit !== null
        ? [{ text: { key: `${C}.fromMemory` }, tone: hit < 0.95 ? 'amber' : 'green' }]
        : [],
    ...(innoSev ? { severity: innoSev } : {}),
    open: 'storage',
  });
  return { id: 'cards', title: `${P}.else`, kind: 'summaries', span: 2, state: 'ok', cards };
}

// ---------------------------------------------------------------------------- the page

export function myFlow(d: MyData) {
  const f = flagged(d);
  const sizes = [...d.catalog].sort((a, b) => b.size - a.size);
  // Two databases with a table of the same name: each says its database ("shop.orders").
  const short = new Map<string, number>();
  for (const t of d.catalog) short.set(tableName(t.id), (short.get(tableName(t.id)) ?? 0) + 1);
  const named = (id: string) =>
    (short.get(tableName(id)) ?? 0) > 1 ? id.replace('/', '.') : tableName(id);
  return flowPanel({
    e: E,
    owners: d.owners,
    stats: d.stats,
    facts: d.facts,
    sightings: d.sightings,
    // Without the tables' sizes (no SELECT on mysql.innodb_table_stats) the statement's own
    // table names, their database unknown ("/events").
    tablesOf: (fact) =>
      !fact
        ? []
        : d.catalog.length
          ? catalogTables(fact.text, d.catalog)
          : [
              ...new Set(
                tablesIn(fact.text).map((t) => {
                  const k = t.toLowerCase().replace(/`/g, '');
                  return k.includes('.') ? k.replace('.', '/') : `/${k}`;
                }),
              ),
            ],
    tableName: named,
    connections: d.conns,
    clientSeverity: f.clients,
    tableSeverity: f.tables,
    fallback: {
      right: sizes.slice(0, 5).map((t) => ({
        id: t.id,
        name: named(t.id),
        value: t.size,
        text: { key: `${P}.flow.tableSize`, values: { size: bytes(t.size) } },
        link: { kind: 'item', tab: 'table', id: t.id, name: named(t.id) } as Link,
      })),
      rightKey: d.stats.size ? `${P}.flow.noPairs` : `${P}.flow.noStatements`,
    },
  });
}

/** The page's sections (the hidden tab `page`). */
export async function mysqlOnePage(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  // A period dragged on the chart is the sections'; "Right now" stays now.
  const at = ctx === input ? null : rightNow(input);
  const [d, past] = await Promise.all([myData(ctx), at ? myData(at) : null]);
  const now = past ?? d;
  if (d.c === null && !d.stats.size && !d.waits.total) return [];
  const ids = [...new Set([...d.stats.keys(), ...d.facts.keys()])].filter((x) => x !== 'other');
  const order = worstFirst(E, ids, d.stats, d.facts, d.scans, d.locked).slice(0, 5);
  const [changes, nowChanges, sparks] = await Promise.all([
    changesOf(ctx, d, input.now),
    at ? changesOf(at, now) : null,
    statementSparks(ctx, E, order),
  ]);
  const markers = pillsOf(ctx, d, changes);
  const [chart, cards] = await Promise.all([chartOf(ctx, markers), cardsOf(ctx, d)]);
  return [
    myHero(now, nowChanges ?? changes),
    chart,
    myFlow(d),
    rowsPanel(E, order, d.stats, d.facts, d.scans, d.locked, sparks, ids.length),
    myCauses(d),
    cards,
  ];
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

/** A statement: why first (its lock, its slowdown, its index hint), then its own page. */
export async function statementDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const id = ctx.params?.statement ?? '';
  const [d, base] = await Promise.all([myData(ctx), deep.statementPage(ctx)]);
  const st = d.stats.get(id);
  const f = d.facts.get(id);
  const lock = lockStory(d);
  const idx = missingIndex(E, f, d.scans);
  const text: Text | null =
    d.locked.has(id) && lock
      ? {
          key: `${P}.drawer.stmtLock`,
          values: { name: short(lock.holder.name), held: lock.txn ? duration(lock.txn.age) : null },
        }
      : st?.slower
        ? {
            key: `${P}.drawer.stmtSlower`,
            values: { x: Math.round(st.slower), mean: ms(st.mean ?? 0), usual: ms(st.usual ?? 0) },
          }
        : idx
          ? { key: `${P}.drawer.stmtIndex`, values: { table: idx.table } }
          : null;
  const link = d.locked.has(id) && lock ? workloadLink(lock.holder) : undefined;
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
          id: 'calls',
          labelKey: `${P}.drawer.calls`,
          value: st?.calls ?? null,
          unit: 'per_second',
        },
        { id: 'mean', labelKey: `${P}.drawer.mean`, value: st?.mean ?? null, unit: 'seconds' },
        { id: 'share', labelKey: `${P}.drawer.share`, value: st?.share ?? null, unit: 'ratio' },
      ],
    },
    ...nowLegends(E, sameFacts(base, st)),
  ];
}

/** A table: locked or scanned first, then its own page. */
export async function tableDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const id = ctx.params?.table ?? '';
  const [d, base] = await Promise.all([myData(ctx), deep.tablePage(ctx)]);
  const lock = lockStory(d);
  const f = flagged(d).tables.get(id);
  const text: Text | null =
    lock && lock.table === id
      ? { key: `${P}.drawer.tableLock`, values: { name: short(lock.holder.name), n: lock.waiting } }
      : f
        ? { key: `${P}.drawer.tableScanned` }
        : null;
  const flow = myFlow(d);
  const node = flow.right.find((n) => n.id === id);
  const total = flow.right.reduce((a, n) => a + n.value, 0);
  return [
    ...(text
      ? [
          causePanel(
            text,
            lock && lock.table === id && workloadLink(lock.holder)
              ? [workloadLink(lock.holder)!]
              : [],
          ),
        ]
      : []),
    {
      id: 'numbers',
      title: `${P}.drawer.numbers`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        {
          id: 'share',
          labelKey: `${P}.drawer.share`,
          value: flow.pairs && node && total > 0 ? node.value / total : null,
          unit: 'ratio',
        },
        {
          id: 'size',
          labelKey: `${P}.drawer.size`,
          value: d.catalog.find((t) => t.id === id)?.size ?? null,
          unit: 'bytes',
        },
      ],
    },
    ...base,
  ];
}

/** A client: its finding, its share of the time, the statements it sends, its waits. */
export async function clientDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const name = ctx.params?.client ?? '';
  const d = await myData(ctx);
  const rows = clientRows(ctx);
  const known = [
    ...rows.map((r) => r.addr),
    ...[...d.sightings.values()].flatMap((m) => [...m.keys()]),
  ];
  const addrs = addrsOf(d.owners, name, known);
  const mine = rows.filter((r) => clientOf(d.owners, r.addr, r.app).name === name);
  const flow = myFlow(d);
  const node = flow.left.find((n) => n.id === name);
  const total = flow.left.reduce((a, n) => a + n.value, 0);
  const lock = lockStory(d);
  const leak = leakOf(d);
  const c = [...d.owners.values()].find((o) => o.name === name);
  const link: Link | undefined = c?.id
    ? ({ kind: c.kind, id: c.id, name: c.name } as Link)
    : undefined;
  const text: Text | null =
    lock && lock.holder.name === name
      ? {
          key: lock.txn?.idle ? `${P}.drawer.clientLockIdle` : `${P}.drawer.clientLock`,
          values: {
            table: lock.table ? tableName(lock.table) : null,
            held: lock.txn ? duration(lock.txn.age) : null,
            idle: lock.txn?.idle ? duration(lock.txn.idleFor) : null,
            n: lock.waiting,
          },
        }
      : lock && waitingOn(d, lock, name)
        ? {
            key: `${P}.drawer.clientBlocked`,
            values: {
              n: waitingOn(d, lock, name),
              holder: lock.holder.name.slice(lock.holder.name.lastIndexOf('/') + 1),
              table: lock.table ? tableName(lock.table) : null,
            },
          }
        : leak && (leak.facts.who ?? null) === name
          ? {
              key: `${P}.drawer.clientLeak`,
              values: { n: leak.facts.n ?? null, idle: leak.facts.idle ?? null },
            }
          : null;
  // The statements it sends: those it holds a tenth or more of the sightings of.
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
      `sum by (wait) (avg_over_time(watchlog_mysql_client_active_sessions{${one(ctx.row.id)}, addr=~"${anyOf(addrs)}"}[${Math.max(120, 2 * windowOf(ctx.range, ctx.now, ctx.step).step)}s]))`,
    ),
  ]);
  const txns = d.txns.filter((t) => clientOf(d.owners, t.addr, t.app).name === name);
  const conns = mine.reduce((a, r) => a + r.connections, 0);
  return [
    ...(text ? [causePanel(text, link ? [link] : [])] : []),
    {
      id: 'numbers',
      title: `${P}.drawer.numbers`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        { id: 'connections', labelKey: `${P}.drawer.connections`, value: conns, unit: 'count' },
        {
          id: 'idle',
          labelKey: `${P}.drawer.idle`,
          value: mine.reduce((a, r) => a + Number(r.idle ?? 0), 0),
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
      series: ['cpu', 'io', 'lock', 'client', 'other'].map((w) => ({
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
      rows: statementRows(E, sends.slice(0, 10), d.stats, d.facts, senders, d.owners, d.scans),
    },
    {
      id: 'transactions',
      title: `${P}.drawer.transactions`,
      kind: 'table',
      span: 2,
      state: txns.length ? 'ok' : 'empty',
      columns: [`${P}.cols.open`, `${P}.cols.state`, `${P}.cols.blocks`, `${P}.cols.query`],
      rows: txns.map((t) => ({
        cells: [
          duration(t.age),
          t.idle ? `${P}.cols.idleFor|${duration(t.idleFor)}` : `${P}.cols.active`,
          t.blocks,
          t.query ?? '–',
        ],
        ...(longTxn(t) ? { severity: 'warning' as Severity } : {}),
      })),
    },
  ];
}

/** The blocking tree: who holds the lock, its transaction, everyone waiting under it. */
export async function blockingDrawer(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  const d = await myData(ctx);
  const lock = lockStory(d);
  const link = lock ? workloadLink(lock.holder) : undefined;
  const base = await deep.locksDeep(ctx);
  return [
    ...(lock
      ? [
          causePanel(
            {
              key: lock.txn?.idle ? `${P}.drawer.blockIdle` : `${P}.drawer.blockHeld`,
              values: {
                name: short(lock.holder.name),
                table: lock.table ? tableName(lock.table) : null,
                held: lock.txn ? duration(lock.txn.age) : null,
                idle: lock.txn?.idle ? duration(lock.txn.idleFor) : null,
                n: lock.waiting,
                longest: duration(lock.longest),
              },
            },
            link ? [link] : [],
          ),
        ]
      : []),
    {
      id: 'numbers',
      title: `${P}.drawer.numbers`,
      kind: 'stat',
      span: 2,
      state: 'ok',
      tiles: [
        {
          id: 'waiting',
          labelKey: `${P}.drawer.waiting`,
          value: lock?.waiting ?? 0,
          unit: 'count',
        },
        {
          id: 'longest',
          labelKey: `${P}.drawer.longest`,
          value: lock?.longest ?? 0,
          unit: 'seconds',
        },
      ],
    },
    ...(base.length ? base : [treePanel(E, d.tree, d.owners)]),
  ];
}

// ---------------------------------------------------------------------------- Setup

/** What WatchLog reads, what is missing and what that hides, and the one step that adds it. */
export async function setupPanels(ctx: PageContext): Promise<Panel[]> {
  const s = one(ctx.row.id);
  const [ps, stmts, sight, tables] = await Promise.all([
    instant(ctx, `max(watchlog_mysql_setting{${s}, name="performance_schema"})`),
    instant(ctx, `count(last_over_time(watchlog_mysql_statement_calls_total{${s}}[30m]))`),
    instant(ctx, `count(last_over_time(watchlog_mysql_statement_client_sessions{${s}}[1h]))`),
    instant(ctx, `count(last_over_time(watchlog_mysql_table_size_bytes_estimate{${s}}[30m]))`),
  ]);
  const perms =
    (ctx.row.status_details as { permissions?: { tab: string; missing: string }[] }).permissions ??
    [];
  const psOn = valueOf(ps) !== 0;
  const hasStatements = psOn && (valueOf(stmts) ?? 0) > 0;
  const hasPairs = (valueOf(sight) ?? 0) > 0;
  const hasTables = (valueOf(tables) ?? 0) > 0 && !perms.some((p) => /SELECT/i.test(p.missing));
  const rows = [
    { what: 'process', ok: !perms.some((p) => /PROCESS/i.test(p.missing)) },
    { what: 'statements', ok: hasStatements },
    { what: 'pairs', ok: hasPairs },
    { what: 'tables', ok: hasTables },
  ];
  const step = !psOn
    ? '# my.cnf, then restart MySQL:\n[mysqld]\nperformance_schema = ON'
    : !hasStatements || !hasPairs
      ? "UPDATE performance_schema.setup_consumers SET ENABLED = 'YES'\n  WHERE NAME IN ('events_statements_current', 'events_statements_history', 'statements_digest');"
      : !hasTables
        ? // The sizes and full scans come from InnoDB's persistent statistics.
          "GRANT SELECT ON mysql.innodb_table_stats TO 'watchlog'@'%';"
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
          r.ok
            ? `${P}.setup.reading`
            : `${P}.setup.hides.${!psOn && r.what !== 'process' ? 'performanceSchema' : r.what}`,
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
            lead: {
              key: `${P}.setup.lead.${!psOn ? 'performanceSchema' : !hasStatements || !hasPairs ? 'consumers' : 'tables'}`,
            },
            code: step,
            foot: { key: `${P}.setup.foot` },
          },
        ]
      : []),
  ];
}

/** The scoped alerts of a statement, as its page had them. */
export { scopedAlerts };
