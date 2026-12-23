// SPDX-License-Identifier: AGPL-3.0-only
// PostgreSQL's page on one scroll (1.7, ADR-254): the pure parts (the statements worst first,
// a statement's verb, who uses what from statement → client sightings, two lists when nothing
// pairs), then the whole page from series and the collector's status: a lock held by an idle
// transaction on Kubernetes (the hero, the causes and the drawers name the same holder with the
// same numbers), the same database on a server, and a calm one.
import { sql } from 'kysely';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  PG,
  type StatementFact,
  type StatementStats,
} from '../src/modules/integrations/pages/db-deep.js';
import {
  catalogTables,
  changeBefore,
  cut,
  flowPanel,
  sameFacts,
  statementText,
  verbOf,
  worstFirst,
} from '../src/modules/integrations/pages/db-page.js';
import { longestNumber } from '../src/modules/integrations/pages/postgres-page.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const stat = (
  id: string,
  seconds: number,
  extra: Partial<StatementStats> = {},
): StatementStats => ({
  id,
  calls: 10,
  seconds,
  rows: 10,
  mean: seconds / 10,
  usual: seconds / 10,
  share: null,
  slower: null,
  ...extra,
});
const fact = (id: string, text: string, extra: Partial<StatementFact> = {}): StatementFact => ({
  id,
  text,
  blocks: 1,
  rows: 1,
  calls: 10,
  ...extra,
});

describe('the statements, worst first', () => {
  it('puts a lock wait first, then far slower, then a probable missing index, then the costliest', () => {
    const stats = new Map([
      ['a', stat('a', 5, { share: 0.5 })],
      ['b', stat('b', 1, { share: 0.1, slower: 4 })],
      ['c', stat('c', 2, { share: 0.2 })],
      ['d', stat('d', 0.1, { share: 0.01 })],
    ]);
    const facts = new Map([
      ['a', fact('a', 'SELECT * FROM products WHERE sku = $1')],
      [
        'c',
        fact('c', 'SELECT count(*) FROM events WHERE created_at > $1', { blocks: 9000, rows: 1 }),
      ],
    ]);
    const scans = new Map([['events', 1e6]]);
    expect(worstFirst(PG, ['a', 'b', 'c', 'd'], stats, facts, scans, new Set(['d']))).toEqual([
      'd',
      'b',
      'c',
      'a',
    ]);
  });
  it('splits a statement into its verb and the rest', () => {
    expect(verbOf('UPDATE stock SET qty = qty - $1 WHERE sku = $2')).toEqual({
      method: 'UPDATE',
      name: 'stock SET qty = qty - $1 WHERE sku = $2',
    });
    expect(verbOf('queryid 123')).toEqual({ name: 'queryid 123' });
    expect(verbOf('insert · shop.events')).toEqual({ method: 'INSERT', name: 'shop.events' });
    expect(verbOf('SELECT TYPE , COUNT ( * ) FROM EVENTS WHERE `created_at` > ?').name).toBe(
      'EVENTS WHERE created_at > ?',
    );
    expect(verbOf('UPDATE `stock` SET `qty` = `qty` - ? WHERE `sku` = ?').name).toBe(
      'stock SET qty = qty - ? WHERE sku = ?',
    );
    expect(verbOf('SELECT `a` . `b` , f ( x ) FROM t').name).toBe('t');
    expect(verbOf('INSERT INTO orders (customer_id, total) VALUES ($1, $2)').name).toBe(
      'orders (customer_id, total) VALUES ($1, $2)',
    );
    expect(verbOf('SELECT type, count(*) FROM events WHERE created_at > now()').name).toBe(
      'events WHERE created_at > now()',
    );
    expect(verbOf('SELECT `type` , COUNT ( * ) FROM `events` WHERE `created_at` > ?').name).toBe(
      'events WHERE created_at > ?',
    );
  });
  it('reads a statement whole for its drawer’s title, from MySQL’s digests as recorded', () => {
    // Digests from the demo's MySQL (performance_schema.events_statements_summary_by_digest).
    const cases: [string, string][] = [
      [
        'SELECT TYPE , COUNT ( * ) FROM EVENTS WHERE `created_at` > NOW ( ) - INTERVAL ? SQL_TSI_DAY GROUP BY TYPE',
        'SELECT TYPE, COUNT(*) FROM EVENTS WHERE created_at > NOW() - INTERVAL ? SQL_TSI_DAY GROUP BY TYPE',
      ],
      [
        'INSERT INTO EVENTS ( TYPE , `created_at` , `size` ) VALUES ( ? , NOW ( ) - INTERVAL ? SQL_TSI_SECOND , ? )',
        'INSERT INTO EVENTS (TYPE, created_at, size) VALUES (?, NOW() - INTERVAL ? SQL_TSI_SECOND, ?)',
      ],
      ['INSERT INTO `products` VALUES (...) /* , ... */', 'INSERT INTO products VALUES (...)'],
      ['SELECT COUNT ( * ) FROM `shop` . `events`', 'SELECT COUNT(*) FROM shop.events'],
      [
        'UPDATE `stock` SET `qty` = `qty` - ? WHERE `sku` = ?',
        'UPDATE stock SET qty = qty - ? WHERE sku = ?',
      ],
      [
        'SELECT * FROM `orders` WHERE `id` IN ( ? , ? ) AND ( `a` = ? OR `b` = ? )',
        'SELECT * FROM orders WHERE id IN (?, ?) AND (a = ? OR b = ?)',
      ],
      // PostgreSQL's text stays as written.
      [
        "SELECT o.id, count(*) FROM orders o JOIN items i ON i.order_id = o.id WHERE o.created_at > now() - interval '1 day'",
        "SELECT o.id, count(*) FROM orders o JOIN items i ON i.order_id = o.id WHERE o.created_at > now() - interval '1 day'",
      ],
    ];
    for (const [digest, plain] of cases) expect(statementText(digest)).toBe(plain);
  });
  it('cuts a statement for a sentence at a word, with "…"', () => {
    const insert =
      'INSERT INTO EVENTS (TYPE, created_at, size) VALUES (?, NOW() - INTERVAL ? SQL_TSI_SECOND, ?)';
    expect(cut(insert)).toBe(
      'INSERT INTO EVENTS (TYPE, created_at, size) VALUES (?, NOW() - INTERVAL ?…',
    );
    expect(cut(insert).length).toBeLessThanOrEqual(80);
    expect(cut('UPDATE stock SET qty = qty - $1 WHERE sku = $2')).toBe(
      'UPDATE stock SET qty = qty - $1 WHERE sku = $2',
    );
    // No space to cut at: the characters, still with "…".
    expect(cut('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`);
  });
  it('fills a statement drawer’s facts from the drawer’s own numbers', () => {
    const facts = {
      id: 'facts',
      kind: 'facts',
      rows: [
        { labelKey: 'integrations.mysql.panels.statement.text', value: 'SELECT 1' },
        { labelKey: 'integrations.mysql.panels.statement.share', value: 0.18 },
        { labelKey: 'integrations.mysql.panels.statement.mean', value: 0.2 },
      ],
    };
    const [out] = sameFacts([facts], { calls: 1, mean: 0.351, usual: null, share: 0.19 });
    expect((out as typeof facts).rows.map((r) => r.value)).toEqual(['SELECT 1', 0.19, 0.351]);
  });
  it('finds a statement’s tables in the catalog, by full name or last part, in any case', () => {
    const catalog = [
      { id: 'shop/public.stock', names: ['public.stock', 'stock'] },
      { id: 'shop/public.orders', names: ['public.orders', 'orders'] },
    ];
    expect(
      catalogTables('UPDATE STOCK SET qty = 1; INSERT INTO public.orders VALUES ($1)', catalog),
    ).toEqual(['shop/public.stock', 'shop/public.orders']);
    expect(catalogTables('SELECT 1', catalog)).toEqual([]);
  });
});

describe('the change a finding began after', () => {
  const ev = (at: number, title: string, severity = 'critical') => ({
    at,
    kind: 'event' as const,
    text: { key: 'integrations.postgres.page.marker.event', values: { title, at } },
    severity: severity as 'critical',
  });
  const ro = (at: number, name: string) => ({
    at,
    kind: 'rollout' as const,
    text: { key: 'integrations.postgres.page.marker.rollout', values: { name, at } },
    severity: 'critical' as const,
  });
  const lock = {
    at: 1000,
    kind: 'event' as const,
    text: { key: 'integrations.postgres.page.marker.lock', values: { name: 'inventory-sync' } },
    severity: 'critical' as const,
  };

  it('is the culprit’s latest change before the finding began, not a later one of another', () => {
    const ms = [
      ev(100, 'inventory-sync 2.4.0 rolled out'),
      ev(700, 'inventory-sync 2.4.1 rolled out'),
      ev(950, 'inventory-sync 2.4.0 rolled out'),
      lock,
      ro(1050, 'checkout-api'),
      ev(1500, 'inventory-sync 2.4.1 rolled out'),
    ];
    expect(changeBefore(ms, 1000, 'shop/inventory-sync')?.at).toBe(950);
    // Without a culprit: the last red change before it, never the lock itself or a later one.
    expect(changeBefore(ms, 1000)?.at).toBe(950);
    expect(changeBefore([lock], 1000)).toBeUndefined();
  });

  it('skips a change that did not touch a client with a finding', () => {
    expect(changeBefore([ev(900, 'catalog-api 1.2', 'info')], 1000)).toBeUndefined();
    expect(changeBefore([ro(900, 'report-worker')], 1000, 'shop/report-worker')?.at).toBe(900);
  });
});

describe('who uses what', () => {
  const owners = new Map([
    [
      '10.0.0.1',
      { kind: 'workload' as const, name: 'shop/checkout-api', id: 'shop/Deployment/checkout-api' },
    ],
    [
      '10.0.0.2',
      { kind: 'workload' as const, name: 'shop/report-cron', id: 'shop/Deployment/report-cron' },
    ],
  ]);
  const base = {
    e: PG,
    owners,
    tablesOf: (f: StatementFact | undefined) =>
      f
        ? catalogTables(f.text, [
            { id: 'shop/stock', names: ['stock'] },
            { id: 'shop/events', names: ['events'] },
          ])
        : [],
    tableName: (id: string) => id.split('/')[1]!,
    connections: new Map([
      ['shop/checkout-api', 8],
      ['shop/report-cron', 1],
    ]),
    clientSeverity: new Map(),
    tableSeverity: new Map(),
  };
  it('splits each statement’s time over its senders and its tables, as shares of the time', () => {
    const p = flowPanel({
      ...base,
      stats: new Map([
        ['1', stat('1', 3)],
        ['2', stat('2', 1)],
      ]),
      facts: new Map([
        ['1', fact('1', 'UPDATE stock SET qty = $1')],
        ['2', fact('2', 'SELECT count(*) FROM events')],
      ]),
      sightings: new Map([
        ['1', new Map([['10.0.0.1', 30]])],
        [
          '2',
          new Map([
            ['10.0.0.2', 3],
            ['10.0.0.1', 1],
          ]),
        ],
      ]),
    });
    expect(p.pairs).toBe(true);
    expect(p.unit).toBe('ratio');
    const left = Object.fromEntries(p.left.map((n) => [n.id, n.value]));
    expect(left['shop/checkout-api']).toBeCloseTo(0.8125);
    expect(left['shop/report-cron']).toBeCloseTo(0.1875);
    expect(p.left[0]!.name).toBe('checkout-api');
    expect(p.left[0]!.link).toMatchObject({ kind: 'item', tab: 'client', id: 'shop/checkout-api' });
    expect(p.right.map((n) => n.id)).toEqual(['shop/stock', 'shop/events']);
    const sum = p.links.reduce((a, l) => a + l.value, 0);
    expect(sum).toBeCloseTo(1);
  });
  it('draws two ranked lists, no ribbons, when no statement pairs with a sender', () => {
    const p = flowPanel({
      ...base,
      stats: new Map([['1', stat('1', 3)]]),
      facts: new Map([['1', fact('1', 'queryid 1')]]),
      sightings: new Map(),
      fallback: {
        right: [{ id: 'shop/stock', name: 'stock', value: 10, text: { key: 'x' } }],
        rightKey: 'integrations.postgres.page.flow.noPairs',
      },
    });
    expect(p.pairs).toBe(false);
    expect(p.links).toEqual([]);
    expect(p.left.map((n) => n.id)).toEqual(['shop/checkout-api', 'shop/report-cron']);
    expect(p.note?.key).toBe('integrations.postgres.page.flow.noPairs');
  });
});

// ---------------------------------------------------------------------------- the page

const RUN = `postgres-one-page-${Date.now()}`;
const MIN = 60_000;
// A little back: VictoriaMetrics hides the newest 30 s, and this file may run faster than that.
const NOW = Math.floor((Date.now() - 40_000) / 15_000) * 15_000;
const vm = new VictoriaQueryClient(TEST_VM_URL);

let ctx: TestContext;
let cookie: string;
const api = (method: string, url: string, payload?: object) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    cookies: { wl_session: cookie },
    ...(payload ? { payload } : {}),
  });

beforeEach(async () => {
  ctx = await createTestContext();
  cookie = await setupAdmin(ctx.app);
});
afterEach(() => {
  vi.useRealTimers();
  return closeTestContext(ctx);
});
afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});

async function cluster(name: string, kind: 'kubernetes' | 'server') {
  const res = await api('POST', '/clusters', { name, kind });
  return { id: res.json().cluster.id as string, token: res.json().token.value as string };
}

/** 7 hours of a series, every 15 s for the last 30 minutes and every minute before. */
async function write(
  clusterId: string,
  name: string,
  labels: Record<string, string>,
  value: (ago: number) => number,
  minutes = 7 * 60,
) {
  const series: TestSeries[] = [];
  for (let t = NOW - minutes * MIN; t <= NOW; t += t < NOW - 30 * MIN ? MIN : 15_000)
    series.push({
      labels: { __name__: name, run: RUN, ...labels },
      value: value(NOW - t),
      timestampMs: t,
    });
  await vm.write(authorisedScope(clusterId), encode(series));
}

async function status(token: string, host: string, targets: object[]) {
  const r = await ctx.app.inject({
    method: 'POST',
    url: '/ingest/v1/integrations/status',
    headers: { authorization: `Bearer ${token}`, 'x-watchlog-agent': 'integrations' },
    payload: {
      host,
      mode: host ? 'docker' : 'kubernetes',
      version: 't',
      config_version: '',
      self: {},
      targets,
    },
  });
  expect(r.statusCode, r.body).toBe(204);
}

async function pod(clusterId: string, name: string, workload: string, ip: string) {
  await ctx.db
    .insertInto('objects')
    .values({
      id: newId(),
      cluster_id: clusterId,
      source: 'kubernetes',
      kind: 'Pod',
      namespace: 'shop',
      name,
      uid: newId(),
      node: 'w1',
      spec_summary: JSON.stringify({ workload: { kind: 'Deployment', name: workload } }),
      status_summary: JSON.stringify({ pod_ip: ip, phase: 'Running' }),
    })
    .execute();
}

type Panel = { id: string; kind: string; state: string; [k: string]: unknown };
const panels = async (id: string, query: string) => {
  const r = await api('GET', `/applications/${id}/panels?${query}&range=3600`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().panels as Panel[];
};
const kind = (ps: Panel[], k: string) => ps.find((p) => p.kind === k)!;

/**
 * A database with a lock story: checkout (10.0.0.1) sends UPDATE stock, which now waits on a
 * lock held by inventory-sync (10.0.0.9) in a transaction open 6 minutes and idle 5; report
 * (10.0.0.2) scans events. `broken` false: no lock, the time is running.
 */
async function story(clusterId: string, id: string, broken: boolean) {
  const svc = (extra: Record<string, string> = {}) => ({
    service: id,
    service_type: 'postgres',
    member: 'pg-0',
    ...extra,
  });
  const lockedFor = 6 * MIN;
  const wait = (w: string) => (ago: number) =>
    broken && ago < lockedFor
      ? { cpu: 0.6, io: 0.2, lock: 7.5, client: 0.9, other: 0.1 }[w]!
      : { cpu: 1.2, io: 0.3, lock: 0, client: 0.2, other: 0.1 }[w]!;
  const stmt = (q: string, perSec: number, mean: (ago: number) => number) => {
    // Counters: calls and seconds accumulate from 7 hours ago.
    const calls = (ago: number) => (7 * 3600 - ago / 1000) * perSec;
    const secs = (ago: number) => {
      let s = 0;
      const t = 7 * 3600 - ago / 1000;
      for (let x = 0; x < t; x += 60)
        s += Math.min(60, t - x) * perSec * mean(7 * 3600e3 - x * 1000);
      return s;
    };
    return Promise.all([
      write(clusterId, 'watchlog_postgres_statement_calls_total', svc({ queryid: q }), calls),
      write(clusterId, 'watchlog_postgres_statement_seconds_total', svc({ queryid: q }), secs),
      write(clusterId, 'watchlog_postgres_statement_rows_total', svc({ queryid: q }), calls),
    ]);
  };
  await Promise.all([
    ...['cpu', 'io', 'lock', 'client', 'other'].map((w) =>
      write(clusterId, 'watchlog_postgres_active_sessions', svc({ wait: w }), wait(w)),
    ),
    stmt('101', 20, (ago) => (broken && ago < lockedFor ? 2 : 0.004)),
    stmt('102', 1, () => 0.05),
    write(
      clusterId,
      'watchlog_postgres_statement_client_sessions',
      svc({ queryid: '101', addr: '10.0.0.1' }),
      () => 8,
    ),
    write(
      clusterId,
      'watchlog_postgres_statement_client_sessions',
      svc({ queryid: '101', addr: '10.0.0.9' }),
      () => 1,
    ),
    write(
      clusterId,
      'watchlog_postgres_statement_client_sessions',
      svc({ queryid: '102', addr: '10.0.0.2' }),
      () => 1,
    ),
    ...(broken
      ? [
          write(
            clusterId,
            'watchlog_postgres_statement_active_sessions',
            svc({ queryid: '101', wait: 'lock' }),
            (ago) => (ago < lockedFor ? 7.5 : 0),
          ),
          write(clusterId, 'watchlog_postgres_blocked_sessions', svc(), (ago) =>
            ago < lockedFor ? 8 : 0,
          ),
          write(clusterId, 'watchlog_postgres_longest_block_seconds', svc(), (ago) =>
            ago < lockedFor ? (lockedFor - ago) / 1000 : 0,
          ),
          write(clusterId, 'watchlog_postgres_lock_waits', svc(), (ago) =>
            ago < lockedFor ? 8 : 0,
          ),
          write(clusterId, 'watchlog_postgres_locked_relation', svc({ table: 'stock' }), (ago) =>
            ago < lockedFor ? 8 : 0,
          ),
        ]
      : []),
    write(clusterId, 'watchlog_postgres_backends', svc({ db: '', state: 'active' }), () =>
      broken ? 9 : 2,
    ),
    write(clusterId, 'watchlog_postgres_backends', svc({ db: '', state: 'idle' }), () => 12),
    write(clusterId, 'watchlog_postgres_setting', svc({ name: 'max_connections' }), () => 100),
    write(
      clusterId,
      'watchlog_postgres_xact_commit_total',
      svc({ db: 'shop' }),
      (ago) => (7 * 3600 - ago / 1000) * 25,
    ),
    write(clusterId, 'watchlog_postgres_xact_rollback_total', svc({ db: 'shop' }), () => 0),
    write(
      clusterId,
      'watchlog_postgres_database_size_bytes',
      svc({ db: 'shop' }),
      () => 3 * 2 ** 30,
    ),
    write(clusterId, 'watchlog_postgres_xid_age', svc({ db: 'shop' }), () => 2e8),
    write(
      clusterId,
      'watchlog_postgres_table_size_bytes',
      svc({ db: 'shop', table: 'public.stock' }),
      () => 2 ** 20,
    ),
    write(
      clusterId,
      'watchlog_postgres_table_size_bytes',
      svc({ db: 'shop', table: 'public.events' }),
      () => 2 ** 28,
    ),
    write(
      clusterId,
      'watchlog_postgres_table_seq_rows_read_total',
      svc({ db: 'shop', table: 'public.events' }),
      (ago) => (7 * 3600e3 - ago) * 50,
    ),
  ]);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

const extra = (broken: boolean, holderAddr: string, app = '') => ({
  clients: [
    { addr: '10.0.0.1', app: '', connections: 8, idle: 0, member: 'pg-0' },
    { addr: '10.0.0.2', app: '', connections: 1, idle: 1, member: 'pg-0' },
    { addr: holderAddr, app, connections: 1, idle: 0, member: 'pg-0' },
  ],
  statements: [
    {
      queryid: '101',
      query: 'UPDATE stock SET qty = qty - $1 WHERE sku = $2',
      calls: 1000,
      blocks: 10,
      rows: 1000,
    },
    {
      queryid: '102',
      query: 'SELECT type, count(*) FROM events WHERE created_at > $1 GROUP BY type',
      calls: 10,
      blocks: 900000,
      rows: 4,
    },
  ],
  lock_tree: broken
    ? [
        {
          pid: 900,
          blocked_by: '',
          addr: holderAddr,
          app,
          state: 'idle in transaction',
          wait: 'ClientRead',
          seconds: 300,
          xact: 360,
          query: 'UPDATE stock SET qty = qty WHERE sku IN (…)',
        },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
          pid: 100 + i,
          blocked_by: '900',
          addr: '10.0.0.1',
          app: '',
          state: 'active',
          wait: 'Lock transactionid',
          seconds: 340 - i * 10,
          xact: 340 - i * 10,
          query: 'UPDATE stock SET qty = qty - $1 WHERE sku = $2',
        })),
      ]
    : [],
  transactions: broken
    ? [
        {
          pid: 900,
          addr: holderAddr,
          app,
          state: 'idle in transaction',
          age: 360,
          idle: 300,
          blocks: 8,
          holds_xmin: true,
          query: 'UPDATE stock …',
        },
      ]
    : [],
});

describe('the PostgreSQL page on one scroll', () => {
  it('tells the lock story on Kubernetes: the hero, the causes and the drawers agree', async () => {
    const k8s = await cluster('prod', 'kubernetes');
    await pod(k8s.id, 'checkout-api-1', 'checkout-api', '10.0.0.1');
    await pod(k8s.id, 'report-cron-1', 'report-cron', '10.0.0.2');
    await pod(k8s.id, 'inventory-sync-1', 'inventory-sync', '10.0.0.9');
    const id = (
      await api('POST', '/applications', {
        clusterId: k8s.id,
        type: 'postgres',
        target: {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'postgres',
          port: 5432,
        },
      })
    ).json().application.id as string;
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '16.4',
        members: [{ name: 'pg-0', up: true }],
        extra: extra(true, '10.0.0.9'),
      },
    ]);
    await story(k8s.id, id, true);
    // The demo's loop: 2.4.0 broke it, 2.4.1 fixed it, 2.4.0 came back a minute before the
    // transaction began; checkout-api rolled out while it waited.
    const org = await ctx.db
      .selectFrom('clusters')
      .select('org_id')
      .where('id', '=', k8s.id)
      .executeTakeFirstOrThrow();
    const change = (ago: number, target: string, kind: string, title?: string) => ({
      id: newId(),
      cluster_id: k8s.id,
      org_id: org.org_id,
      kind,
      target,
      namespace: 'shop',
      details: JSON.stringify(title ? { what: 'deploy', title } : { from: '1', to: '2' }),
      ts: new Date(NOW - ago),
    });
    const bad = 'inventory-sync 2.4.0 rolled out: the batch sync keeps its transaction open';
    await ctx.db
      .insertInto('change_markers')
      .values([
        change(21 * MIN, 'Deployment/shop/inventory-sync', 'external', bad),
        change(11 * MIN, 'Deployment/shop/inventory-sync', 'external', 'inventory-sync 2.4.1'),
        change(7 * MIN, 'Deployment/shop/inventory-sync', 'external', bad),
        change(5 * MIN, 'Deployment/shop/checkout-api', 'rollout'),
      ])
      .execute();

    // The page and the drawers are separate requests, each at its own now: one clock, so a
    // chart step that ends between them can't give the row and the drawer different windows
    // (CI on 1.12.1: 0.6361 against 0.6028).
    // VictoriaMetrics moves a query within 30 s of its own clock back to that clock less 30 s
    // (-search.latencyOffset), so a frozen now that recent still drifts on a slow runner:
    // freeze it 31 s back (CI on 1.16.6: 0.6361 against 0.6028 again).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 31_000 });
    const d = (await api('GET', `/applications/${id}`)).json();
    expect(d.page.onePage).toBe(true);
    const page = await panels(id, 'tab=page');
    expect(page.map((p) => p.kind)).toEqual([
      'hero',
      'chart',
      'sankey',
      'rows',
      'causes',
      'summaries',
    ]);

    // Right now: the lock, its holder by its workload, its idle transaction.
    const hero = kind(page, 'hero') as unknown as {
      severity: string;
      sentence: { key: string };
      cause: { key: string; values: Record<string, unknown> }[];
      open: { kind: string; id: string };
      numbers: { id: string; value: number; of?: number }[];
      target: string;
      since: number;
    };
    expect(hero.severity).toBe('critical');
    expect(hero.sentence.key).toBe('integrations.postgres.page.hero.lock');
    expect(hero.cause[0]).toMatchObject({
      key: 'integrations.postgres.page.hero.lockIdle',
      values: { name: 'inventory-sync', table: 'stock', held: '6 min' },
    });
    expect(hero.open).toMatchObject({ kind: 'workload', id: 'shop/Deployment/inventory-sync' });
    expect(hero.target).toBe('causes');
    // Since when: the longest wait's start, minutes ago.
    expect(hero.since).toBeGreaterThan(Math.floor(NOW / 1000) - 15 * 60);
    expect(hero.since).toBeLessThan(Math.floor(NOW / 1000) - 60);
    // The Applications list says the same "Right now" as the page's hero.
    const list = (await api('GET', '/applications/right-now')).json() as {
      rightNow: Record<string, unknown>;
    };
    expect(list.rightNow[id]).toEqual({ severity: 'critical', sentence: hero.sentence });
    // The change it began after is the holder's latest before the transaction, and the chart
    // draws that one event once, at the same time, naming the first time it rolled out.
    const now = Math.floor(NOW / 1000);
    const after = hero.cause.find((c) => c.key === 'integrations.postgres.page.hero.after')!;
    expect(after.values).toEqual({ change: bad, changeAt: now - 7 * 60 });
    const markers = (
      kind(page, 'chart') as unknown as {
        markers: { at: number; text: { key: string; values: Record<string, unknown> } }[];
      }
    ).markers.filter((m) => String(m.text.values.title ?? '').startsWith('inventory-sync'));
    // 2.4.1 between the two folds into it: a drawer's one-row chart shows this pill first.
    expect(markers).toEqual([
      expect.objectContaining({
        at: now - 7 * 60,
        severity: 'critical',
        text: {
          key: 'integrations.postgres.page.marker.againAfter',
          values: {
            title: bad,
            at: now - 7 * 60,
            firstAt: now - 21 * 60,
            betweenAt: now - 11 * 60,
          },
        },
      }),
    ]);
    const blocked = hero.numbers.find((n) => n.id === 'blocked')!.value;
    expect(blocked).toBe(8);
    expect(hero.numbers.find((n) => n.id === 'connections')).toMatchObject({ value: 21, of: 100 });
    // The longest running query is the longest wait (6 minutes), red as the lock alert is; the
    // numbers that look fine stay white.
    const sev = Object.fromEntries(
      (hero.numbers as { id: string; severity?: string }[]).map((n) => [n.id, n.severity ?? '']),
    );
    expect(sev).toEqual({ tps: '', longest: 'critical', blocked: 'critical', connections: '' });
    expect(hero.numbers.find((n) => n.id === 'longest')!.value).toBeGreaterThanOrEqual(330);
    // No last problem on a broken page.
    expect((hero as { last?: unknown }).last).toBeUndefined();

    // Why it is slow: the lock first, the same holder and the same count, opening the tree.
    const causes = kind(page, 'causes') as unknown as {
      items: {
        id: string;
        severity: string;
        text: { values: Record<string, unknown> };
        link?: { tab: string; id: string };
      }[];
    };
    expect(causes.items[0]).toMatchObject({ id: 'lock', severity: 'critical' });
    expect(causes.items[0]!.text.values).toMatchObject({ name: 'inventory-sync', n: blocked });
    expect(causes.items[0]!.link).toMatchObject({ tab: 'blocking', id: '900' });
    expect(causes.items.at(-1)!.id).toBe('other');
    // Running names a statement only when it is a real part of the time, and never the one
    // that waits on the lock: its words match its share.
    const cpu = causes.items.find((x) => x.id === 'cpu') as
      { share: number; text: { key: string; values?: Record<string, unknown> } } | undefined;
    if (cpu) {
      if (cpu.share < 0.05) expect(cpu.text.key).toBe('integrations.postgres.page.why.cpu.short');
      expect(String(cpu.text.values?.name ?? '')).not.toMatch(/^UPDATE stock/);
    }

    // Who uses what: checkout on stock, report-cron on events, the holder red.
    const flow = kind(page, 'sankey') as unknown as {
      pairs: boolean;
      left: { id: string; value: number; severity?: string }[];
      right: { id: string; severity?: string }[];
    };
    expect(flow.pairs).toBe(true);
    expect(flow.left.find((n) => n.id === 'shop/inventory-sync')?.severity).toBe('critical');
    expect(flow.right.find((n) => n.id === 'shop/public.stock')?.severity).toBe('critical');

    // Queries worst first: the update that waits on the lock.
    const rows = kind(page, 'rows') as unknown as {
      rows: {
        id: string;
        method: string;
        pill: { severity: string };
        values: { value: number }[];
      }[];
    };
    expect(rows.rows[0]).toMatchObject({
      id: '101',
      method: 'UPDATE',
      pill: { severity: 'critical' },
    });

    // The cards: connections first, opening the earlier tab.
    const cards = kind(page, 'summaries') as unknown as { cards: { id: string; open: string }[] };
    expect(cards.cards.map((c) => [c.id, c.open])).toEqual([
      ['connections', 'connections'],
      ['replication', 'replication'],
      ['storage', 'tables'],
      ['vacuum', 'vacuum'],
    ]);

    // The drawers: the statement's share is the row's, the client's is the flow's, the tree's
    // holder is the hero's.
    const st = await panels(id, 'tab=statement&statement=101');
    expect(st[0]).toMatchObject({ kind: 'cause' });
    const mean = (
      kind(st, 'stat') as unknown as { tiles: { id: string; value: number }[] }
    ).tiles.find((t) => t.id === 'mean')!.value;
    // Each request reads its window up to its own now: on a slow runner a 15 s step can pass
    // between two of them, so they agree to 3 decimals, not 6 (CI on 1.11.0: 0.88541/0.88522).
    expect(mean).toBeCloseTo(rows.rows[0]!.values[1]!.value, 3);
    const cl = await panels(id, 'tab=client&client=shop%2Fcheckout-api');
    // A client whose sessions wait: the cause names the holder.
    expect(JSON.stringify(cl[0])).toContain('drawer.clientBlocked');
    expect(JSON.stringify(cl[0])).toContain('inventory-sync');
    const clShare = (
      kind(cl, 'stat') as unknown as { tiles: { id: string; value: number }[] }
    ).tiles.find((t) => t.id === 'share')!.value;
    expect(clShare).toBeCloseTo(flow.left.find((n) => n.id === 'shop/checkout-api')!.value, 3);
    const holder = await panels(id, 'tab=client&client=shop%2Finventory-sync');
    expect(holder[0]).toMatchObject({
      kind: 'cause',
      text: { key: 'integrations.postgres.page.drawer.clientLockIdle' },
    });
    const tree = await panels(id, 'tab=blocking&blocking=900');
    expect(tree[0]).toMatchObject({
      kind: 'cause',
      text: { values: { name: 'inventory-sync', n: blocked } },
    });
    expect(tree.find((p) => p.kind === 'tree')).toBeTruthy();
    const table = await panels(id, 'tab=table&table=shop%2Fpublic.stock');
    expect(table[0]).toMatchObject({
      kind: 'cause',
      text: { key: 'integrations.postgres.page.drawer.tableLock' },
    });

    // Setup: what is read, and nothing missing here.
    const setup = await panels(id, 'tab=connection');
    expect(setup[0]).toMatchObject({ id: 'reads', kind: 'table' });

    // Dragged to before the lock: calm, the same four numbers, no red.
    const before = await panels(id, `tab=page&from=${now - 40 * 60}&to=${now - 20 * 60}`);
    expect(before.find((p) => p.kind === 'causes')).toBeTruthy();
    const calmCauses = kind(before, 'causes') as unknown as {
      items: { id: string; severity: string }[];
    };
    expect(calmCauses.items.find((x) => x.id === 'lock')).toBeUndefined();
  });

  it('tells it on a server too, naming a client by its application when it comes over loopback', async () => {
    const fleet = await cluster('servers', 'server');
    const id = (
      await api('POST', '/applications', {
        clusterId: fleet.id,
        type: 'postgres',
        target: {
          kind: 'native',
          host: 'db-01',
          source: 'service',
          workload: 'postgresql.service',
          port: 5432,
        },
      })
    ).json().application.id as string;
    await status(fleet.token, 'db-01', [
      {
        id,
        state: 'ok',
        service_version: '16.4',
        members: [{ name: 'pg-0', up: true }],
        extra: extra(true, '', 'inventory-sync'),
      },
    ]);
    await story(fleet.id, id, true);
    const page = await panels(id, 'tab=page');
    const hero = kind(page, 'hero') as unknown as {
      sentence: { key: string };
      cause: { values: Record<string, unknown> }[];
      open?: unknown;
    };
    expect(hero.sentence.key).toBe('integrations.postgres.page.hero.lock');
    expect(hero.cause[0]!.values.name).toBe('inventory-sync');
    expect(hero.open).toBeUndefined();
    const cl = await panels(id, 'tab=client&client=inventory-sync');
    expect(cl[0]).toMatchObject({ kind: 'cause' });
  });

  it('says what is usual only over a baseline with data: through a counter reset, not after 20 minutes', async () => {
    const app = async (name: string) => {
      const c = await cluster(name, 'kubernetes');
      const id = (
        await api('POST', '/applications', {
          clusterId: c.id,
          type: 'postgres',
          target: {
            kind: 'workload',
            namespace: 'shop',
            workload_kind: 'StatefulSet',
            workload: 'pg',
            port: 5432,
          },
        })
      ).json().application.id as string;
      await status(c.token, '', [
        {
          id,
          state: 'ok',
          service_version: '16.4',
          members: [{ name: 'pg-0', up: true }],
          extra: extra(false, '10.0.0.9'),
        },
      ]);
      return { id, c: c.id };
    };
    const old = await app('usual-old');
    const fresh = await app('usual-new');
    const svc = (id: string, extraLabels: Record<string, string> = {}) => ({
      service: id,
      service_type: 'postgres',
      member: 'pg-0',
      db: 'shop',
      ...extraLabels,
    });
    // Connections, so the page has something to say (the old one 7 hours, the new 20 minutes).
    for (const [a, minutes] of [
      [old, 7 * 60],
      [fresh, 20],
    ] as const)
      await write(
        a.c,
        'watchlog_postgres_backends',
        { ...svc(a.id), db: '', state: 'active' },
        () => 3,
        minutes,
      );
    // 7 hours at 20 a second; the server restarted 3 hours ago and its counter began at 0.
    const restart = 3 * 3600;
    await write(old.c, 'watchlog_postgres_xact_commit_total', svc(old.id), (ago) => {
      const s = ago / 1000;
      return s > restart ? (7 * 3600 - s) * 20 : (restart - s) * 20;
    });
    await write(old.c, 'watchlog_postgres_xact_rollback_total', svc(old.id), () => 0);
    // A new install: 20 minutes of the same, at 200 a second, a burst like a seed.
    await write(
      fresh.c,
      'watchlog_postgres_xact_commit_total',
      svc(fresh.id),
      (ago) => (1200 - ago / 1000) * 200,
      20,
    );
    await write(fresh.c, 'watchlog_postgres_xact_rollback_total', svc(fresh.id), () => 0, 20);
    await write(
      fresh.c,
      'watchlog_postgres_statement_calls_total',
      svc(fresh.id, { queryid: '7' }),
      (ago) => (1200 - ago / 1000) * 10,
      20,
    );
    await write(
      fresh.c,
      'watchlog_postgres_statement_seconds_total',
      svc(fresh.id, { queryid: '7' }),
      (ago) => (1200 - ago / 1000) * 0.01,
      20,
    );

    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    type Hero = {
      numbers: {
        id: string;
        value: number;
        sub?: { key: string; values: Record<string, unknown> };
      }[];
    };
    const tps = async (id: string) =>
      (kind(await panels(id, 'tab=page'), 'hero') as unknown as Hero).numbers.find(
        (n) => n.id === 'tps',
      )!;
    const was = await tps(old.id);
    expect(was.value).toBeCloseTo(20, 0);
    // The reset is a rate's business: usually 20, not a gap and not a jump.
    expect(was.sub).toEqual({
      key: 'integrations.postgres.page.n.usually',
      values: { usual: '20' },
    });
    const now = await tps(fresh.id);
    expect(now.value).toBeCloseTo(200, -1);
    expect(now.sub).toBeUndefined();
    const longest = (
      kind(await panels(fresh.id, 'tab=page'), 'hero') as unknown as Hero
    ).numbers.find((n) => n.id === 'longest')!;
    expect(longest.sub).toBeUndefined();
    // The mean query stays on the Queries view, without a usual over 20 minutes either.
    const mean = (await panels(fresh.id, 'tab=queries')).find(
      (p) => p.id === 'mean',
    ) as unknown as {
      kind: string;
      tiles: { id: string; value: number; sub?: unknown }[];
    };
    expect(mean.kind).toBe('stat');
    expect(mean.tiles[0]!.value).toBeCloseTo(0.001, 4);
    expect(mean.tiles[0]!.sub).toBeUndefined();
  });

  it('is calm when nothing waits: everything answers, the same four numbers, no red', async () => {
    const k8s = await cluster('calm', 'kubernetes');
    const id = (
      await api('POST', '/applications', {
        clusterId: k8s.id,
        type: 'postgres',
        target: {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'pg',
          port: 5432,
        },
      })
    ).json().application.id as string;
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '16.4',
        members: [{ name: 'pg-0', up: true }],
        extra: extra(false, '10.0.0.9'),
      },
    ]);
    await story(k8s.id, id, false);
    const page = await panels(id, 'tab=page');
    const hero = kind(page, 'hero') as unknown as {
      severity: string;
      sentence: { key: string };
      cause?: { key: string; values: Record<string, unknown> }[];
      numbers: { id: string; severity?: string }[];
    };
    expect(hero.severity).toBe('ok');
    expect(hero.sentence.key).toBe('integrations.postgres.page.hero.ok');
    // The calm says its rate and its connections, as the other applications' calm does.
    expect(hero.cause?.[0]?.key).toMatch(/^integrations\.postgres\.page\.hero\.ok(Line|Rate)$/);
    // The Applications list says the same "Right now" as the page's hero.
    const list = (await api('GET', '/applications/right-now')).json() as {
      rightNow: Record<string, { severity: string; sentence: { key: string } }>;
    };
    expect(list.rightNow[id]).toEqual({ severity: 'ok', sentence: hero.sentence });
    expect(hero.numbers.map((n) => n.id)).toEqual(['tps', 'longest', 'blocked', 'connections']);
    expect(hero.numbers.some((n) => n.severity === 'critical')).toBe(false);
    const causes = kind(page, 'causes') as unknown as { items: { severity: string }[] };
    expect(causes.items.some((x) => x.severity === 'critical')).toBe(false);
    const cards = kind(page, 'summaries') as unknown as { cards: { severity?: string }[] };
    expect(cards.cards.some((c) => c.severity === 'critical')).toBe(false);
  });
});

describe('the longest running query, coloured by its own value', () => {
  // [now, usual, lock waits] → colour: a small number is never red, a long one never white.
  const cases: [
    number | null,
    number | null,
    { waiting: number; longest: number } | null,
    string,
  ][] = [
    [0.004, 0.003, null, ''],
    [2, 0.003, null, ''],
    [45, 0.003, null, 'warning'],
    [45, 20, null, ''],
    [400, 300, null, 'warning'],
    [5, 0.003, { waiting: 3, longest: 5 }, ''],
    [0.01, 0.003, { waiting: 3, longest: 12 }, 'warning'],
    [0.01, 0.003, { waiting: 2, longest: 70 }, 'critical'],
    [null, null, null, ''],
  ];
  it.each(cases)('%s s now, usually %s, waits %o: %s', (now, usual, lock, colour) => {
    const n = longestNumber(now, usual, lock);
    expect(n.severity ?? '').toBe(colour);
    // A wait counts: the number is at least the longest wait.
    if (lock) expect(n.value).toBeGreaterThanOrEqual(lock.longest);
    if (n.severity === 'critical') expect(n.value).toBeGreaterThan(60);
    if (n.severity === 'warning') expect(n.value).toBeGreaterThanOrEqual(10);
    if (n.value !== null && n.value > 300) expect(n.severity).toBeTruthy();
  });
});

/** The org of a cluster. */
const orgOf = async (clusterId: string) =>
  (
    await ctx.db
      .selectFrom('clusters')
      .select('org_id')
      .where('id', '=', clusterId)
      .executeTakeFirstOrThrow()
  ).org_id;

/** One alert episode of a default rule of the service, fired and resolved minutes ago. */
async function episode(
  clusterId: string,
  serviceId: string,
  defaultKey: string,
  firedAgo: number,
  resolvedAgo: number | null,
  cause: object | null = null,
) {
  const rule = await ctx.db
    .selectFrom('alert_rules')
    .select('id')
    .where('default_key', '=', defaultKey)
    .where(sql<boolean>`scope->>'service' = ${serviceId}`)
    .executeTakeFirstOrThrow();
  const id = newId();
  await ctx.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: await orgOf(clusterId),
      rule_id: rule.id,
      cluster_id: clusterId,
      fingerprint: `fp-${id}`,
      state: resolvedAgo === null ? 'firing' : 'resolved',
      severity: 'warning',
      labels: JSON.stringify({ service: serviceId, service_type: 'postgres', member: 'pg-0' }),
      details: '{}',
      started_at: new Date(NOW - firedAgo * MIN),
      fired_at: new Date(NOW - firedAgo * MIN),
      resolved_at: resolvedAgo === null ? null : new Date(NOW - resolvedAgo * MIN),
      cause: cause ? JSON.stringify(cause) : null,
    })
    .execute();
  return id;
}

async function calmApp(kind: 'kubernetes' | 'server', name: string) {
  const c = await cluster(name, kind);
  const target =
    kind === 'kubernetes'
      ? {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'pg',
          port: 5432,
        }
      : {
          kind: 'native',
          host: 'db-01',
          source: 'service',
          workload: 'postgresql.service',
          port: 5432,
        };
  const id = (
    await api('POST', '/applications', { clusterId: c.id, type: 'postgres', target })
  ).json().application.id as string;
  await status(c.token, kind === 'kubernetes' ? '' : 'db-01', [
    {
      id,
      state: 'ok',
      service_version: '16.4',
      members: [{ name: 'pg-0', up: true }],
      extra: extra(false, '10.0.0.9'),
    },
  ]);
  return { id, c: c.id };
}

type HeroOf = {
  severity: string;
  last?: { alert: string; headline: unknown; name: string; endedAt: number; for: number };
  numbers: {
    id: string;
    value: number | null;
    severity?: string;
    sub?: { values: { usual: string } };
  }[];
};

describe('what the longest running query usually is', () => {
  it('leaves out the minutes a lock alert fired, and those its condition held with no alert', async () => {
    const { id, c } = await calmApp('kubernetes', 'usual-locks');
    const svc = { service: id, service_type: 'postgres', member: 'pg-0' };
    // Four locks in the 6 hours before the last 15 minutes (ago, in minutes): the first only in
    // the metrics (a wait over a minute, the alert's own condition, with no episode), the other
    // three only as the lock alert's episodes. 600 s queries then, 50 ms otherwise.
    const byCondition: [number, number] = [20, 60];
    const byAlert: [number, number][] = [
      [70, 140],
      [150, 220],
      [230, 290],
    ];
    const inside = (ago: number, [a, z]: [number, number]) => ago >= a * MIN && ago < z * MIN;
    await write(
      c,
      'watchlog_postgres_backend_max_seconds',
      { ...svc, state: 'active', wait: '', kind: 'active' },
      (ago) => (inside(ago, byCondition) || byAlert.some((p) => inside(ago, p)) ? 600 : 0.05),
    );
    await write(c, 'watchlog_postgres_longest_block_seconds', svc, (ago) =>
      inside(ago, byCondition) ? 600 : 0,
    );
    await write(c, 'watchlog_postgres_backends', { ...svc, db: '', state: 'active' }, () => 2);
    await write(c, 'watchlog_postgres_setting', { ...svc, name: 'max_connections' }, () => 100);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    // At the time of the last report: the live value reads only the last 45 s.
    vi.useFakeTimers({ toFake: ['Date'], now: NOW + 5_000 });
    const longest = async () =>
      (kind(await panels(id, 'tab=page'), 'hero') as unknown as HeroOf).numbers.find(
        (n) => n.id === 'longest',
      )!;
    // Without the episodes, three of the locks pass for usual: 200 of the 320 minutes left.
    const before = await longest();
    expect(before.sub?.values.usual).toBe('10 min');
    // Each episode fired a minute into its lock (the wait passed a minute) and resolved at its end.
    for (const [a, z] of byAlert) await episode(c, id, 'postgres_blocking', z - 1, a);
    const after = await longest();
    expect(after.value).toBeCloseTo(0.05, 3);
    expect(after.sub?.values.usual).toBe('50 ms');
    expect(after.severity).toBeUndefined();
  });
});

describe('the usual of a quiet database', () => {
  it('has one, though its sessions are seen only now and then', async () => {
    const { id, c } = await calmApp('kubernetes', 'quiet-usual');
    const svc = { service: id, service_type: 'postgres', member: 'pg-0', kind: 'active' };
    // A session is caught running every 10 minutes, a few milliseconds old (the demo outside its
    // locks: a group is reported only while a session exists).
    const series: TestSeries[] = [];
    for (let t = NOW - 7 * 60 * MIN; t <= NOW; t += 10 * MIN)
      series.push({
        labels: {
          __name__: 'watchlog_postgres_backend_max_seconds',
          run: RUN,
          ...svc,
          state: 'active',
          wait: '',
        },
        value: 0.003,
        timestampMs: t,
      });
    await vm.write(authorisedScope(c), encode(series));
    await write(c, 'watchlog_postgres_backends', { ...svc, db: '', state: 'active' }, () => 1);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    vi.useFakeTimers({ toFake: ['Date'], now: NOW + 5_000 });
    const longest = (kind(await panels(id, 'tab=page'), 'hero') as unknown as HeroOf).numbers.find(
      (n) => n.id === 'longest',
    )!;
    expect(longest.sub?.values.usual).toBe('3 ms');
  });
});

describe('the longest running query now', () => {
  for (const platform of ['kubernetes', 'server'] as const)
    it(`reads only the groups reported now: the waits of a lock that ended 3 minutes ago are gone (${platform})`, async () => {
      const { id, c } = await calmApp(platform, `longest-stale-${platform}`);
      const svc = { service: id, service_type: 'postgres', member: 'pg-0', kind: 'active' };
      await write(
        c,
        'watchlog_postgres_backend_max_seconds',
        { ...svc, state: 'active', wait: '' },
        () => 0.05,
      );
      // The writes that waited on the lock: their group is reported until the lock ends, 3 minutes
      // ago, aged 20 minutes by then, and never again.
      const series: TestSeries[] = [];
      for (let t = NOW - 23 * MIN; t <= NOW - 3 * MIN; t += 15_000)
        series.push({
          labels: {
            __name__: 'watchlog_postgres_backend_max_seconds',
            run: RUN,
            ...svc,
            state: 'active',
            wait: 'Lock',
          },
          value: (t - (NOW - 23 * MIN)) / 1000,
          timestampMs: t,
        });
      await vm.write(authorisedScope(c), encode(series));
      await write(c, 'watchlog_postgres_backends', { ...svc, db: '', state: 'active' }, () => 2);
      await fetch(`${TEST_VM_URL}/internal/force_flush`);
      // The page at the time of the last report, so VictoriaMetrics' own lookback is what is tested.
      vi.useFakeTimers({ toFake: ['Date'], now: NOW + 5_000 });
      const longest = (
        kind(await panels(id, 'tab=page'), 'hero') as unknown as HeroOf
      ).numbers.find((n) => n.id === 'longest')!;
      expect(longest.value).toBeCloseTo(0.05, 3);
      expect(longest.severity).toBeUndefined();
    });
});

describe("the healthy line's last problem", () => {
  const headline = {
    code: 'app_lock_held',
    facts: { name: 'shop/pg', table: 'stock', holder: 'shop/stock-sync', held: '6 min' },
  };
  const cause = { state: 'likely', ms: 90, likely: { code: 'application_finding', headline } };

  for (const platform of ['kubernetes', 'server'] as const)
    it(`is the newest resolved alert, with its stored headline (${platform})`, async () => {
      const { id, c } = await calmApp(platform, `last-${platform}`);
      await story(c, id, false);
      const page = async (q = '') =>
        kind(await panels(id, `tab=page${q}`), 'hero') as unknown as HeroOf;
      // None kept: nothing extra.
      expect((await page()).last).toBeUndefined();
      await episode(c, id, 'postgres_long_query', 300, 280);
      const newest = await episode(c, id, 'postgres_blocking', 50, 30, cause);
      // Still firing: not a last problem.
      await episode(c, id, 'postgres_connections_high', 10, null);
      const hero = await page();
      expect(hero.severity).toBe('ok');
      expect(hero.last).toEqual({
        alert: newest,
        headline,
        name: 'PostgreSQL session blocked over 1 minute',
        endedAt: Math.floor(NOW / 1000) - 30 * 60,
        for: 20 * 60,
      });
      // A dragged window is not "right now".
      const now = Math.floor(NOW / 1000);
      expect((await page(`&from=${now - 40 * 60}&to=${now - 20 * 60}`)).last).toBeUndefined();
    });

  it('names the rule when no cause was stored', async () => {
    const { id, c } = await calmApp('kubernetes', 'last-no-cause');
    await story(c, id, false);
    await episode(c, id, 'postgres_long_query', 90, 60);
    const hero = kind(await panels(id, 'tab=page'), 'hero') as unknown as HeroOf;
    expect(hero.last).toMatchObject({
      headline: null,
      name: 'PostgreSQL query running over 5 minutes',
    });
  });
});
