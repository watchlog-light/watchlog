// SPDX-License-Identifier: AGPL-3.0-only
// PostgreSQL's page on one scroll (1.7, ADR-254): "Right now" from the page's findings, the
// chart (busy with, transactions, rows, connections), who uses what (services → tables by
// their share of the database's time), the queries worst first, why it is slow (the waits,
// each with its reason), and four cards (connections, replication, storage, vacuum). The
// earlier tabs stay as views; a statement, a table, a client and the blocking tree open in
// drawers. Every number shown twice is read once here (db-page.ts says how).
import { anyOf } from '../../query/catalog.js';
import {
  LONG_QUERY,
  PG,
  clientOf,
  longTxn,
  missingIndex,
  ownersOf,
  scopedAlerts,
  statementFacts,
  statementRows,
  statementStats,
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
  pgBackendMax,
} from './db-deep.js';
import {
  addrsOf,
  catalogTables,
  causesPanel,
  compact,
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
import * as deep from './postgres-deep.js';
import type { Owner } from './owners.js';
import { bytes } from './owners.js';
import { history, rightNow, zoomed } from './one-page.js';
import { appAlerts } from './last-problem.js';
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

const E = PG;
const P = 'integrations.postgres.page';
const RATE = '2m';

const connsOf = (s: string) =>
  `(sum(watchlog_postgres_backends{${s}, db=""}) or 0 * max(watchlog_postgres_setting{${s}, name="max_connections"}))`;

/** The tables PostgreSQL reported (every 10 minutes): their drawer ids and the names a statement may use. */
async function catalogOf(ctx: PageContext) {
  const s = one(ctx.row.id);
  const [r, sessions] = await Promise.all([
    instant(
      ctx,
      `max by (db, table) (last_over_time(watchlog_postgres_table_size_bytes{${s}}[30m]))`,
    ),
    // Each database's sessions: the busier one's table when two share a name.
    instant(ctx, `sum by (db) (avg_over_time(watchlog_postgres_sessions{${s}}[1h]))`),
  ]);
  const busy = new Map(sessions.map((x) => [x.labels.db ?? '', x.points[0]?.[1] ?? 0]));
  return r.map((x) => {
    const db = x.labels.db ?? '';
    const table = x.labels.table ?? '';
    const k = table.toLowerCase();
    return {
      id: `${db}/${table}`,
      names: [k, k.split('.').pop()!],
      size: x.points[0]?.[1] ?? 0,
      busy: busy.get(db) ?? 0,
    };
  });
}
type Catalog = Awaited<ReturnType<typeof catalogOf>>;

/** "public.stock" → "stock": the schema only when it isn't public. */
const tableName = (id: string) => {
  const t = id.slice(id.indexOf('/') + 1);
  return t.startsWith('public.') ? t.slice(7) : t;
};

/** Rows read by full scans per table over 6 h, by lower-case name (the index hint's input). */
async function fullScans(ctx: PageContext): Promise<Map<string, number>> {
  const r = await instant(
    ctx,
    `sum by (table) (increase(watchlog_postgres_table_seq_rows_read_total{${one(ctx.row.id)}}[6h]))`,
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
  app: string;
  connections: number;
  idle?: number;
  idle_in_xact?: number;
  idle_min?: number;
}
const clientRows = (ctx: PageContext): ClientRow[] =>
  ((ctx.row.status_details as { extra?: { clients?: ClientRow[] } }).extra?.clients ?? []).map(
    (x) => ({ ...x, connections: Number(x.connections ?? 0) }),
  );

/**
 * The period "Why it is slow" looks at: the one dragged on the chart, else the last 15 minutes
 * (the findings' window, so the causes and the hero speak of the same moment).
 */
export const waitWindow = (ctx: PageContext) =>
  ctx.params?.from && ctx.params?.to ? Math.max(300, ctx.range) : Math.min(ctx.range, 900);

/** Everything the page and its drawers read, once. */
export interface PgData {
  now: number;
  /** When the connection leak going on now began, when there is one and it is known. */
  leakSince?: number | null;
  /** The server's major version (0 when unknown): who runs a query needs 14. */
  major: number;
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
  /** The oldest active query's age now (seconds), lock waits included; null without data. */
  longestQuery: number | null;
  /** What it usually is: outside the lock alert's periods (longestUsualOf). */
  longestUsual: number | null;
  tps: number | null;
  tpsUsual: number | null;
  lockedTable: string | null;
}

/** The lock alert (the default rule postgres_blocking, ADR-245): a wait over a minute. */
const LOCK_ALERT_METRIC = 'postgres.blocked.longest';
const LOCK_ALERT_AT = 60;

/**
 * When this database's lock alert was firing (unix seconds), within a window: each episode from
 * 90 s before it fired (its wait had to pass a minute first) to a minute after it resolved (the
 * writes it held up finish then). Its rules are this database's alerts (appAlerts).
 */
export async function lockAlertPeriods(
  ctx: PageContext,
  from: number,
  to: number,
): Promise<[number, number][]> {
  const rows = await ctx.db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .select(['s.fired_at', 's.resolved_at'])
    .where('s.cluster_id', '=', ctx.row.cluster_id)
    .where('r.metric', '=', LOCK_ALERT_METRIC)
    .where(appAlerts(ctx))
    .where('s.fired_at', 'is not', null)
    .where('s.fired_at', '<', new Date(to * 1000))
    .where((eb) =>
      eb.or([eb('s.resolved_at', 'is', null), eb('s.resolved_at', '>', new Date(from * 1000))]),
    )
    .execute();
  const at = (v: Date | string) => Math.floor(new Date(v).getTime() / 1000);
  return rows.map((r) => [
    at(r.fired_at as Date) - 90,
    r.resolved_at ? at(r.resolved_at as Date) + 60 : to,
  ]);
}

/** The minutes "usually" needs outside the lock periods: an hour of the six. */
const LONGEST_USUAL_MINUTES = 60;

/**
 * What the longest running query usually is: the median, minute by minute, of the 6 hours
 * before the last 15 minutes (the other numbers' usual), leaving out every minute the lock alert
 * was firing and every minute its condition held (a wait over a minute), so a database that
 * locks often doesn't call its waits usual, with the rule on or off. Null with under an hour
 * left.
 */
export async function longestUsualOf(ctx: PageContext, now: number): Promise<number | null> {
  if (!ctx.vm) return null;
  const s = one(ctx.row.id);
  const end = Math.floor((now - 900) / 60) * 60;
  const start = end - 6 * 3600;
  const [active, block, periods] = await Promise.all([
    // The plain series: see pgBackendMax for why the range query takes no window.
    ctx.vm.queryRange(
      ctx.scope,
      `max(watchlog_postgres_backend_max_seconds{${s}, kind="active"})`,
      start,
      end,
      60,
    ),
    ctx.vm.queryRange(
      ctx.scope,
      `max(watchlog_postgres_longest_block_seconds{${s}})`,
      start,
      end,
      60,
    ),
    lockAlertPeriods(ctx, start, end),
  ]);
  const waitAt = new Map(pointsOf(block[0]).map(([t, v]) => [t, v ?? 0]));
  const kept: number[] = [];
  for (const [t, v] of pointsOf(active[0])) {
    if (v === null) continue;
    const wait = waitAt.get(t) ?? 0;
    if (wait > LOCK_ALERT_AT || periods.some(([a, z]) => t >= a && t <= z)) continue;
    kept.push(Math.max(v, wait));
  }
  if (kept.length < LONGEST_USUAL_MINUTES) return null;
  kept.sort((a, b) => a - b);
  const mid = kept.length >> 1;
  return kept.length % 2 ? kept[mid]! : (kept[mid - 1]! + kept[mid]!) / 2;
}

/** "84 ms", "1.9 s", "4 min": a usual duration as the number beside it is written. */
const usualText = (s: number) => (s >= 90 ? duration(s) : ms(s));

/**
 * The longest running query now and its colour, from its own value only, on the alerts' lines:
 * red for a lock wait over a minute (the lock alert), yellow for a query over 5 minutes (the
 * long-query alert), or one of 10 s and more that is 10 times its usual or waits on a lock;
 * white otherwise. Never a small number in red, never a long one in white.
 */
export function longestNumber(
  longest: number | null,
  usual: number | null,
  lock: { waiting: number; longest: number } | null,
): HeroPanel['numbers'][number] {
  const value =
    longest === null && !lock?.waiting ? null : Math.max(longest ?? 0, lock?.longest ?? 0);
  const waits = !!lock && lock.waiting > 0;
  const severity: Severity | undefined =
    value === null
      ? undefined
      : waits && lock!.longest > LOCK_ALERT_AT
        ? 'critical'
        : value > LONG_QUERY || (value >= 10 && (waits || (usual !== null && value > 10 * usual)))
          ? 'warning'
          : undefined;
  return {
    id: 'longest',
    labelKey: `${P}.n.longest`,
    value,
    unit: 'seconds',
    ...(usual !== null && value !== null
      ? { sub: { key: `${P}.n.usually`, values: { usual: usualText(usual) } } }
      : {}),
    ...(severity ? { severity } : {}),
  };
}

export async function pgData(ctx: PageContext): Promise<PgData> {
  const s = one(ctx.row.id);
  const now = Math.floor(ctx.now / 1000);
  const tps = (off = '', w = RATE) =>
    `sum(rate(watchlog_postgres_xact_commit_total{${s}}[${w}]${off})) + sum(rate(watchlog_postgres_xact_rollback_total{${s}}[${w}]${off}))`;
  const { postgresReasons } = await import('./postgres.js');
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
    longestQuery,
    longestUsual,
    tpsNow,
    tpsUsual,
    lockedRel,
  ] = await Promise.all([
    postgresReasons(ctx),
    ownersOf(ctx),
    statementStats(ctx, E),
    fullScans(ctx),
    catalogOf(ctx),
    sightingsOf(ctx, E),
    lockedStatements(ctx, E),
    waitsOver(ctx, E, now, waitWindow(ctx)),
    instant(ctx, connsOf(s)),
    instant(ctx, `max(watchlog_postgres_setting{${s}, name="max_connections"})`),
    instant(ctx, `sum(watchlog_postgres_blocked_sessions{${s}})`),
    instant(ctx, `max(watchlog_postgres_longest_block_seconds{${s}})`),
    instant(ctx, pgBackendMax(s, 'active')),
    longestUsualOf(ctx, now),
    instant(ctx, tps()),
    usualIf(ctx, tps(' offset 15m', '6h'), `watchlog_postgres_xact_commit_total{${s}}`),
    instant(ctx, `topk(1, max by (table) (watchlog_postgres_locked_relation{${s}}))`),
  ]);
  const conns = new Map<string, number>();
  for (const x of clientRows(ctx)) {
    const name = clientOf(owners, x.addr, x.app).name;
    conns.set(name, (conns.get(name) ?? 0) + x.connections);
  }
  // The table the lock is on: the most locked table the server named (it names those of the
  // database WatchLog connects to), else the table the longest waiting statement writes.
  const rel = lockedRel[0]?.labels.table;
  const byName = rel ? catalog.find((t) => t.names.includes(rel.toLowerCase()))?.id : undefined;
  const waiting = [
    ...((
      ctx.row.status_details as {
        extra?: { blocking?: { blocked_query?: string; seconds?: number }[] };
      }
    ).extra?.blocking ?? []),
  ].sort((a, b) => Number(b.seconds ?? 0) - Number(a.seconds ?? 0))[0];
  const byText = waiting?.blocked_query
    ? catalogTables(String(waiting.blocked_query), catalog)[0]
    : undefined;
  // When a leak going on now began, from the connections of the last six hours.
  const leak = reasons.find((r) => r.code === 'connection_leak');
  const leakSince = leak
    ? leakStart(
        pointsOf(
          (
            await range(history(ctx), `sum(watchlog_postgres_backends{${one(ctx.row.id)}, db=""})`)
          )[0],
        ),
        Number(leak.facts.n ?? 0),
      )
    : null;
  return {
    now,
    leakSince,
    major: Number((ctx.row.version ?? '').split('.')[0]) || 0,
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
    longestQuery: valueOf(longestQuery),
    longestUsual,
    tps: valueOf(tpsNow),
    tpsUsual: valueOf(tpsUsual),
    lockedTable: byName ?? byText ?? null,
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

export function lockStory(d: PgData): LockStory | null {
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
function waitingOn(d: PgData, lock: LockStory, name: string): number {
  if (lock.holder.name === name) return 0;
  return d.tree.filter((t) => t.blockedBy.length && clientOf(d.owners, t.addr, t.app).name === name)
    .length;
}

/** The client leaking connections (the finding's), with its numbers. */
const leakOf = (d: PgData) => d.reasons.find((r) => r.code === 'connection_leak');

/** Clients and tables with a finding: the flow's red and the drawers' cause. */
function flagged(d: PgData) {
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

/**
 * "Right now"'s four numbers (1.24.0, ADR-325): transactions, the longest running query (in
 * place of the mean query, which counts a statement only once it ends and so reads low during a
 * lock and high after it: the Queries view keeps it), sessions waiting on a lock, connections.
 * Each is coloured by its own value: a number that looks fine is never red, and one that doesn't
 * is never white.
 */
function numbers(d: PgData): HeroPanel['numbers'] {
  const lock = lockStory(d);
  const waiting = lock ? lock.waiting : d.blocked;
  const waitLongest = lock ? lock.longest : d.longestBlock;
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
      // Below 60% of a usual of at least 1 a second: a quiet database's 0.2 against 0.5 isn't.
      ...(d.tps !== null && d.tpsUsual !== null && d.tpsUsual >= 1 && d.tps < d.tpsUsual * 0.6
        ? { severity: 'warning' as Severity }
        : {}),
    },
    longestNumber(
      d.longestQuery,
      d.longestUsual,
      waiting > 0 ? { waiting, longest: waitLongest } : null,
    ),
    {
      id: 'blocked',
      labelKey: `${P}.n.blocked`,
      // As many as the lock's sentence says wait (the blocking tree, or the count if larger).
      value: waiting,
      unit: 'count',
      ...(waiting > 0
        ? { severity: (waitLongest > LOCK_ALERT_AT ? 'critical' : 'warning') as Severity }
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
export function pgChange(d: PgData, markers: Marker[]): Marker | undefined {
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

export function pgHero(d: PgData, markers: Marker[]): HeroPanel {
  const change = pgChange(d, markers);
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
  const [waits, tx, rows, states, max] = await Promise.all([
    // Each step's worst moment: sessions waiting on a lock first, else the most active.
    peakStack(
      ctx,
      `sum by (wait) (avg_over_time(watchlog_postgres_active_sessions{${s}}[2m]))`,
      (at) => at({ wait: 'lock' }),
    ),
    peakStack(
      ctx,
      [
        `label_replace(sum(rate(watchlog_postgres_xact_commit_total{${s}}[${RATE}])), "part", "commits", "", "")`,
        `label_replace(sum(rate(watchlog_postgres_xact_rollback_total{${s}}[${RATE}])), "part", "rollbacks", "", "")`,
      ],
      (at) => at({ part: 'rollbacks' }),
    ),
    Promise.all(
      (['fetched', 'inserted', 'updated', 'deleted'] as const).map((o) =>
        range(ctx, `sum(rate(watchlog_postgres_tup_${o}_total{${s}}[${RATE}]))`),
      ),
    ),
    peakStack(
      ctx,
      `sum by (state) (label_replace(watchlog_postgres_backends{${s}, db=""}, "state", "idle_tx", "state", "idle in transaction.*"))`,
    ),
    range(ctx, `max(watchlog_postgres_setting{${s}, name="max_connections"})`),
  ]);
  const by = (r: typeof waits, label: string, v: string) =>
    r.find((x) => x.labels[label] === v)?.points ?? [];
  const C = P + '.chart'; // a prefix, not a key
  return {
    id: 'chart',
    title: `${C}.title`,
    kind: 'chart',
    span: 2,
    state: waits.length || tx.length ? 'ok' : 'empty',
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
        id: 'transactions',
        titleKey: `${C}.transactions`,
        unit: 'per_second',
        totalKey: `${C}.allTx`,
        series: [
          {
            id: 'commits',
            nameKey: `${C}.commits`,
            tone: 'green',
            points: by(tx, 'part', 'commits'),
            stacked: true,
            gradient: true,
          },
          {
            id: 'rollbacks',
            nameKey: `${C}.rollbacks`,
            tone: 'red',
            points: by(tx, 'part', 'rollbacks'),
            stacked: true,
          },
        ],
      },
      {
        id: 'rows',
        titleKey: `${C}.rows`,
        unit: 'per_second',
        series: (['fetched', 'inserted', 'updated', 'deleted'] as const).map((o, i) => ({
          id: o,
          nameKey: `${C}.${o}`,
          tone: (['blue', 'green', 'violet', 'amber'] as const)[i]!,
          points: pointsOf(rows[i]![0]),
        })),
      },
      {
        id: 'connections',
        titleKey: `${C}.connections`,
        unit: 'count',
        totalKey: `${C}.allConns`,
        series: [
          {
            id: 'active',
            nameKey: `${C}.cActive`,
            tone: 'green',
            points: by(states, 'state', 'active'),
            stacked: true,
            gradient: true,
          },
          {
            id: 'idle_tx',
            nameKey: `${C}.cIdleTx`,
            tone: 'amber',
            points: by(states, 'state', 'idle_tx'),
            stacked: true,
          },
          {
            id: 'idle',
            nameKey: `${C}.cIdle`,
            tone: 'blue',
            points: by(states, 'state', 'idle'),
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
async function changesOf(ctx: PageContext, d: PgData, at = ctx.now): Promise<Change[]> {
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

function pillsOf(ctx: PageContext, d: PgData, changes: Change[]): Marker[] {
  const lock = lockStory(d);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const out = foldRepeats(E, changes, w, pgChange(d, changes));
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

export function pgCauses(d: PgData): ReturnType<typeof causesPanel> {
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
      .filter((f) => (f.blocks ?? 0) > 0)
      .sort((a, b) => (b.blocks ?? 0) - (a.blocks ?? 0))[0];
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

export async function cardsOf(ctx: PageContext, d: PgData): Promise<SummariesPanel> {
  const s = one(ctx.row.id);
  const [lag, replay, replicas, slots, size, growth, bloat, xid, autovacuum, volume] =
    await Promise.all([
      instant(ctx, `max(watchlog_postgres_replica_lag_seconds{${s}})`),
      instant(ctx, `max(watchlog_postgres_replay_lag_seconds{${s}})`),
      instant(ctx, `max(watchlog_postgres_replicas{${s}})`),
      instant(ctx, `max by (slot) (watchlog_postgres_slot_active{${s}})`),
      instant(ctx, `sum(max by (db) (watchlog_postgres_database_size_bytes{${s}}))`),
      instant(
        ctx,
        `sum(max by (db) (deriv(watchlog_postgres_database_size_bytes{${s}}[7d]) and last_over_time(watchlog_postgres_database_size_bytes{${s}}[1h] offset 1d))) * 86400`,
      ),
      instant(
        ctx,
        `sum(max by (db, table) (last_over_time(watchlog_postgres_table_bloat_bytes_estimate{${s}}[30m])))`,
      ),
      instant(ctx, `max(watchlog_postgres_xid_age{${s}})`),
      instant(ctx, `max(watchlog_postgres_setting{${s}, name="autovacuum"})`),
      import('./postgres.js').then((m) => m.volumeOf(ctx)),
    ]);
  const C = P + '.cards'; // a prefix, not a key
  const sevOf = (codes: RegExp): Severity | undefined =>
    worst(d.reasons.filter((r) => codes.test(r.code) && r.severity !== 'info'))[0]?.severity;
  // Connections: the share of the limit, who holds most.
  const used = d.c !== null && d.max ? d.c / d.max : null;
  const top = [...d.conns].sort((a, b) => b[1] - a[1]);
  const leak = leakOf(d);
  const connSev = sevOf(/connections_near_max|connection_leak/);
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
      open: 'connections',
    },
  ];
  // Replication: the lag, replicas and slots.
  const lagS = valueOf(lag) ?? valueOf(replay);
  const nRep = valueOf(replicas) ?? 0;
  const inactive = slots.filter((x) => (x.points[0]?.[1] ?? 1) === 0).length;
  const repSev = sevOf(/replica_lag|slot/);
  cards.push({
    id: 'replication',
    titleKey: `${C}.replication`,
    value: lagS ?? (nRep || null),
    unit: lagS !== null ? 'seconds' : 'count',
    words: { key: lagS !== null ? `${C}.behind` : nRep ? `${C}.replicas` : `${C}.noReplicas` },
    text: {
      key: lagS !== null || nRep ? `${C}.repText` : `${C}.repNone`,
      values: { n: nRep, slots: slots.length, inactive },
    },
    bar: nRep
      ? Array.from({ length: nRep }, () => ({
          share: 1 / nRep,
          tone: (repSev ? 'amber' : 'green') as 'amber' | 'green',
        }))
      : [{ share: 1, tone: 'empty' }],
    legend: nRep
      ? [{ text: { key: `${C}.streaming`, values: { n: nRep } }, tone: repSev ? 'amber' : 'green' }]
      : [],
    ...(repSev ? { severity: repSev } : {}),
    open: 'replication',
  });
  // Storage: the size, its growth and the days the volume lasts; bloat.
  const sz = valueOf(size);
  const g = valueOf(growth);
  const days =
    volume && volume.perDay && volume.perDay > 0
      ? Math.floor((volume.capacity - volume.used) / volume.perDay)
      : null;
  const bl = valueOf(bloat) ?? 0;
  const gib = sz !== null ? sz / 2 ** 30 : null;
  const storeSev = sevOf(/slot_fills_disk/) ?? (days !== null && days < 14 ? 'warning' : undefined);
  cards.push({
    id: 'storage',
    titleKey: `${C}.storage`,
    value: gib === null ? null : gib >= 1 ? gib : (sz ?? 0) / 2 ** 20,
    unit: 'count',
    words: { key: gib === null ? NOT_KNOWN : gib >= 1 ? `${C}.gib` : `${C}.mib` },
    text: {
      key: days !== null ? `${C}.storeDays` : g !== null ? `${C}.storeGrows` : `${C}.storeFlat`,
      values: { grows: bytes(Math.abs(g ?? 0)), days, bloat: bytes(bl) },
    },
    bar: volume
      ? [
          { share: Math.min(1, volume.used / volume.capacity), tone: 'blue' },
          ...(bl > 0 ? [{ share: Math.min(1, bl / volume.capacity), tone: 'amber' as const }] : []),
        ]
      : sz
        ? [
            { share: Math.max(0, 1 - bl / sz), tone: 'blue' },
            { share: Math.min(1, bl / sz), tone: 'amber' },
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
        : []),
      { text: { key: `${C}.bloat`, values: { size: bytes(bl) } }, tone: 'amber' },
    ],
    ...(storeSev ? { severity: storeSev } : {}),
    open: 'tables',
  });
  // Vacuum and the oldest transaction ID.
  const xidAge = valueOf(xid);
  const age = xidAge ?? 0;
  const vacSev = sevOf(/wraparound|autovacuum_not_finishing|setting_risky/);
  const due = (
    (ctx.row.status_details as { extra?: { vacuum?: { live: number; dead: number }[] } }).extra
      ?.vacuum ?? []
  ).filter((x) => x.dead > 0 && x.dead / (x.live + x.dead) > 0.2).length;
  cards.push({
    id: 'vacuum',
    titleKey: `${C}.vacuum`,
    value: xidAge === null ? null : age / 2 ** 31,
    unit: 'ratio',
    words: { key: xidAge === null ? NOT_KNOWN : `${C}.toWraparound` },
    text: {
      key:
        xidAge === null
          ? `${C}.vacUnknown`
          : valueOf(autovacuum) === 0
            ? `${C}.vacOff`
            : `${C}.vacText`,
      values: { age: compact(age), n: due },
    },
    bar: [
      { share: Math.min(1, age / 2 ** 31), tone: age > 1e9 ? 'amber' : 'green' },
      { share: Math.max(0, 1 - age / 2 ** 31), tone: 'empty' },
    ],
    legend: [{ text: { key: `${C}.waiting`, values: { n: due } }, tone: due ? 'amber' : 'green' }],
    ...(vacSev ? { severity: vacSev } : {}),
    open: 'vacuum',
  });
  return { id: 'cards', title: `${P}.else`, kind: 'summaries', span: 2, state: 'ok', cards };
}

// ---------------------------------------------------------------------------- the page

export function pgFlow(d: PgData) {
  const f = flagged(d);
  const sizes = [...d.catalog].sort((a, b) => b.size - a.size);
  // Two databases with a table of the same name: each says its database ("shop.orders").
  const short = new Map<string, number>();
  for (const t of d.catalog) short.set(tableName(t.id), (short.get(tableName(t.id)) ?? 0) + 1);
  const named = (id: string) =>
    (short.get(tableName(id)) ?? 0) > 1
      ? `${id.slice(0, id.indexOf('/'))}.${tableName(id)}`
      : tableName(id);
  return flowPanel({
    e: E,
    owners: d.owners,
    stats: d.stats,
    facts: d.facts,
    sightings: d.sightings,
    tablesOf: (fact) => (fact ? catalogTables(fact.text, d.catalog) : []),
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
      rightKey: !d.stats.size
        ? `${P}.flow.noStatements`
        : d.major && d.major < 14
          ? `${P}.flow.noPairs`
          : `${P}.flow.noSightings`,
    },
  });
}

/** The page's sections (the hidden tab `page`). */
export async function postgresOnePage(input: PageContext): Promise<Panel[]> {
  const ctx = zoomed(input);
  // A period dragged on the chart is the sections'; "Right now" stays now.
  const at = ctx === input ? null : rightNow(input);
  const [d, past] = await Promise.all([pgData(ctx), at ? pgData(at) : null]);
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
    pgHero(now, nowChanges ?? changes),
    chart,
    pgFlow(d),
    rowsPanel(E, order, d.stats, d.facts, d.scans, d.locked, sparks, ids.length),
    pgCauses(d),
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
  const [d, base] = await Promise.all([pgData(ctx), deep.statementPage(ctx)]);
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
  const [d, base] = await Promise.all([pgData(ctx), deep.tablePage(ctx)]);
  const lock = lockStory(d);
  const f = flagged(d).tables.get(id);
  const text: Text | null =
    lock && lock.table === id
      ? { key: `${P}.drawer.tableLock`, values: { name: short(lock.holder.name), n: lock.waiting } }
      : f
        ? { key: `${P}.drawer.tableScanned` }
        : null;
  const flow = pgFlow(d);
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
  const d = await pgData(ctx);
  const rows = clientRows(ctx);
  const known = [
    ...rows.map((r) => r.addr),
    ...[...d.sightings.values()].flatMap((m) => [...m.keys()]),
  ];
  const addrs = addrsOf(d.owners, name, known);
  const mine = rows.filter((r) => clientOf(d.owners, r.addr, r.app).name === name);
  const flow = pgFlow(d);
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
      `sum by (wait) (avg_over_time(watchlog_postgres_client_active_sessions{${one(ctx.row.id)}, addr=~"${anyOf(addrs)}"}[${Math.max(120, 2 * windowOf(ctx.range, ctx.now, ctx.step).step)}s]))`,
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
  const d = await pgData(ctx);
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
  const [stmts, io, sight] = await Promise.all([
    instant(ctx, `count(last_over_time(watchlog_postgres_statement_calls_total{${s}}[30m]))`),
    instant(ctx, `max(watchlog_postgres_setting{${s}, name="track_io_timing"})`),
    instant(ctx, `count(last_over_time(watchlog_postgres_statement_client_sessions{${s}}[1h]))`),
  ]);
  const perms =
    (ctx.row.status_details as { permissions?: { tab: string; missing: string }[] }).permissions ??
    [];
  const major = Number((ctx.row.version ?? '').split('.')[0]) || 0;
  const hasStatements =
    (valueOf(stmts) ?? 0) > 0 && !perms.some((p) => p.missing === 'pg_stat_statements');
  const hasIo = valueOf(io) === 1;
  const hasPairs = (valueOf(sight) ?? 0) > 0;
  const rows = [
    { what: 'pgMonitor', ok: !perms.some((p) => p.missing === 'pg_monitor') },
    { what: 'statements', ok: hasStatements },
    { what: 'pairs', ok: hasPairs, why: major && major < 14 ? 'pairsVersion' : 'pairs' },
    { what: 'io', ok: hasIo },
  ];
  const step = !hasStatements
    ? "-- postgresql.conf, then restart PostgreSQL:\nshared_preload_libraries = 'pg_stat_statements'\n\n-- then, in the database:\nCREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
    : !hasPairs && major >= 14
      ? 'ALTER SYSTEM SET compute_query_id = on;\nSELECT pg_reload_conf();'
      : !hasIo
        ? 'ALTER SYSTEM SET track_io_timing = on;\nSELECT pg_reload_conf();'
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
          r.ok ? `${P}.setup.reading` : `${P}.setup.hides.${r.why ?? r.what}`,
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
              key: `${P}.setup.lead.${!hasStatements ? 'statements' : !hasPairs ? 'pairs' : 'io'}`,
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
