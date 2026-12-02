// SPDX-License-Identifier: AGPL-3.0-only
// MongoDB's page on one scroll (1.7, ADR-254; the designs MongoNew and MongoQueries): a service
// sending an unindexed query that fills the cache on Kubernetes (the hero, the flow, the causes,
// the cards and the drawers name the same service and collection with the same numbers), the
// same on a server, a server with neither $queryStats nor slow operations (the sections say
// so, with the one step), and a calm one.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

// ---------------------------------------------------------------------------- the page

const RUN = `mongodb-one-page-${Date.now()}`;
const MIN = 60_000;
const NOW = Math.floor(Date.now() / 15_000) * 15_000;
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
afterEach(() => closeTestContext(ctx));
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
) {
  const series: TestSeries[] = [];
  for (let t = NOW - 7 * 60 * MIN; t <= NOW; t += t < NOW - 30 * MIN ? MIN : 15_000)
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

const SCAN = 'f4cca5f6a9615ca6';
const FIND = 'aa01';

/** A counter whose rate is `before` until 20 minutes ago and `during` since (when broken). */
const counter =
  (before: number, during = before) =>
  (ago: number) =>
    before * (7 * 3600 - Math.max(ago, 20 * MIN) / 1000) +
    during * Math.max(0, (20 * MIN - ago) / 1000);

/**
 * A MongoDB used by catalog-api (10.0.0.1, finds products by SKU) and analytics (10.0.0.9).
 * `broken`: for the last 20 minutes analytics scans all of shop.events 290 times a minute, the
 * cache is 97% full and application threads evict pages; reads' p95 goes from ~9 ms to ~97 ms.
 */
async function story(clusterId: string, id: string, broken: boolean, shapes = true) {
  const svc = (extra: Record<string, string> = {}) => ({
    service: id,
    service_type: 'mongodb',
    member: 'mongo-0',
    ...extra,
  });
  const b = (x: number, y: number) => (broken ? counter(x, y) : counter(x));
  const live = (ago: number) => broken && ago < 20 * MIN;
  await Promise.all([
    ...Object.entries({
      running: [0.6, 5],
      ticket: [0, 1.2],
      lock: [0, 0],
      other: [0.05, 0.3],
    }).map(([w, [calm, bad]]) =>
      write(clusterId, 'watchlog_mongodb_active_sessions', svc({ wait: w }), (ago) =>
        live(ago) ? bad! : calm!,
      ),
    ),
    ...(shapes
      ? [
          write(clusterId, 'watchlog_mongodb_shape_source', svc({ source: 'slowlog' }), () => 1),
          write(
            clusterId,
            'watchlog_mongodb_statement_calls_total',
            svc({ shape: SCAN }),
            b(0, 290 / 60),
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_seconds_total',
            svc({ shape: SCAN }),
            b(0, (290 / 60) * 1.4),
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_docs_examined_total',
            svc({ shape: SCAN }),
            b(0, (290 / 60) * 4.1e6),
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_calls_total',
            svc({ shape: FIND }),
            counter(0.5),
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_seconds_total',
            svc({ shape: FIND }),
            counter(0.5 * 0.15),
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_docs_examined_total',
            svc({ shape: FIND }),
            counter(0.5),
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_client_sessions',
            svc({ shape: FIND, addr: '10.0.0.1' }),
            () => 2,
          ),
          write(
            clusterId,
            'watchlog_mongodb_statement_client_sessions',
            svc({ shape: SCAN, addr: '10.0.0.9' }),
            (ago) => (live(ago) ? 4 : 0),
          ),
          write(
            clusterId,
            'watchlog_mongodb_slow_ops_total',
            svc({ plan: 'collscan' }),
            b(0, 290 / 60),
          ),
        ]
      : []),
    write(clusterId, 'watchlog_mongodb_connections', svc({ state: 'current' }), () => 212),
    write(clusterId, 'watchlog_mongodb_connections', svc({ state: 'available' }), () => 607),
    ...['query', 'insert', 'update', 'getmore', 'command'].map((op, j) =>
      write(clusterId, 'watchlog_mongodb_ops_total', svc({ op }), counter(100 * (j + 1))),
    ),
    ...Object.entries({
      '0.001': [50, 10],
      '0.01': [98, 40],
      '0.1': [100, 97],
      '1': [100, 100],
      '+Inf': [100, 100],
    }).map(([le, [x, y]]) =>
      write(clusterId, 'watchlog_mongodb_op_latency_bucket', svc({ type: 'reads', le }), b(x!, y!)),
    ),
    write(clusterId, 'watchlog_mongodb_replica_set', svc(), () => 1),
    write(clusterId, 'watchlog_mongodb_primary_seen', svc(), () => 1),
    write(clusterId, 'watchlog_mongodb_voting_members', svc(), () => 3),
    write(
      clusterId,
      'watchlog_mongodb_replication_lag_seconds',
      svc({ rs_member: 'mongo-1' }),
      () => 2,
    ),
    write(clusterId, 'watchlog_mongodb_oplog_window_seconds', svc(), () => 31 * 3600),
    write(
      clusterId,
      'watchlog_mongodb_cache_bytes',
      svc({ state: 'used' }),
      (ago) => (live(ago) ? 0.97 : 0.71) * 2 ** 30,
    ),
    write(clusterId, 'watchlog_mongodb_cache_bytes', svc({ state: 'dirty' }), () => 0.05 * 2 ** 30),
    write(clusterId, 'watchlog_mongodb_cache_bytes', svc({ state: 'max' }), () => 2 ** 30),
    write(clusterId, 'watchlog_mongodb_app_eviction_seconds_total', svc(), b(0, 0.4)),
    write(clusterId, 'watchlog_mongodb_fs_bytes', svc({ state: 'used' }), () => 64e9),
    write(clusterId, 'watchlog_mongodb_fs_bytes', svc({ state: 'total' }), () => 170e9),
    write(clusterId, 'watchlog_mongodb_db_data_bytes', svc({ db: 'shop' }), () => 60e9),
    write(
      clusterId,
      'watchlog_mongodb_collection_time_seconds_total',
      svc({ ns: 'shop.events' }),
      b(0.02, 6.8),
    ),
    write(
      clusterId,
      'watchlog_mongodb_collection_time_seconds_total',
      svc({ ns: 'shop.products' }),
      counter(0.08),
    ),
    write(
      clusterId,
      'watchlog_mongodb_collection_size_bytes',
      svc({ ns: 'shop.events' }),
      () => 9.8 * 2 ** 30,
    ),
    write(
      clusterId,
      'watchlog_mongodb_collection_size_bytes',
      svc({ ns: 'shop.products' }),
      () => 2 ** 26,
    ),
  ]);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

const member = (name: string, state: string) => ({
  name,
  state,
  health: 1,
  lag: 0,
  uptime: 9000,
  seen_by: 'mongo-0',
  set: 'rs0',
  votes: 1,
  priority: 1,
});

const extra = (scanAddr: string, shapes = true) => ({
  members: [
    member('mongo-0', 'PRIMARY'),
    member('mongo-1', 'SECONDARY'),
    member('mongo-2', 'SECONDARY'),
  ],
  shapes: shapes
    ? [
        {
          shape: SCAN,
          ns: 'shop.events',
          op: 'find',
          plan: 'COLLSCAN',
          collscan: true,
          calls: 290,
          examined: 290 * 4.1e6,
          keys: 0,
          returned: 290 * 50,
          member: 'mongo-0',
          query: '{type: ?, createdAt: {$gt: ?}} sort {createdAt: ?}',
          fields: 'type,createdAt',
        },
        {
          shape: FIND,
          ns: 'shop.products',
          op: 'find',
          plan: 'IXSCAN { sku: 1 }',
          collscan: false,
          calls: 300,
          examined: 300,
          keys: 300,
          returned: 300,
          member: 'mongo-0',
          query: '{sku: {$in: [?]}}',
          fields: 'sku',
        },
      ]
    : [],
  clients: [
    { addr: '10.0.0.1', app: 'catalog-api', connections: 96, member: 'mongo-0' },
    { addr: scanAddr, app: 'analytics', connections: 18, member: 'mongo-0' },
  ],
});

async function app(clusterId: string, target: object) {
  return (await api('POST', '/applications', { clusterId, type: 'mongodb', target })).json()
    .application.id as string;
}
const K8S = {
  kind: 'workload',
  namespace: 'shop',
  workload_kind: 'StatefulSet',
  workload: 'mongo',
  port: 27017,
};

type Hero = {
  severity: string;
  sentence: { key: string; values?: Record<string, unknown> };
  cause: { key: string; values: Record<string, unknown> }[];
  open?: { id: string };
  target: string;
  numbers: { id: string; value: number; of?: number; severity?: string }[];
};
const W = 'integrations.mongodb.page';

describe('the MongoDB page on one scroll', () => {
  it('tells the scan story on Kubernetes: the hero, the flow, the causes and the drawers agree', async () => {
    const k8s = await cluster('prod', 'kubernetes');
    await pod(k8s.id, 'catalog-api-1', 'catalog-api', '10.0.0.1');
    await pod(k8s.id, 'analytics-1', 'analytics', '10.0.0.9');
    const id = await app(k8s.id, K8S);
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '7.0.14',
        members: [{ name: 'mongo-0', up: true }],
        extra: extra('10.0.0.9'),
      },
    ]);
    await story(k8s.id, id, true);
    expect((await api('GET', `/applications/${id}`)).json().page.onePage).toBe(true);
    const page = await panels(id, 'tab=page');
    expect(page.map((p) => p.kind)).toEqual([
      'hero',
      'chart',
      'sankey',
      'rows',
      'causes',
      'summaries',
    ]);
    const hero = kind(page, 'hero') as unknown as Hero;
    expect(hero.severity).toBe('critical');
    expect(hero.sentence.key).toBe(`${W}.hero.slower`);
    expect(hero.sentence.values!.x).toBeGreaterThanOrEqual(5);
    expect(hero.cause[0]).toMatchObject({
      key: `${W}.hero.scan`,
      values: { name: 'analytics', ns: 'shop.events' },
    });
    expect(hero.cause[1]!.key).toBe(`${W}.hero.fills`);
    expect(hero.open!.id).toBe('shop/Deployment/analytics');
    expect(hero.target).toBe('causes');
    expect(hero.numbers.map((n) => n.id)).toEqual(['ops', 'p95', 'cache', 'members']);
    expect(hero.numbers.find((n) => n.id === 'members')).toMatchObject({ value: 3, of: 3 });
    expect(hero.numbers.find((n) => n.id === 'cache')!.value).toBeCloseTo(0.97);
    const chart = kind(page, 'chart') as unknown as { views: { id: string }[] };
    expect(chart.views.map((v) => v.id)).toEqual(['busy', 'operations', 'latency', 'connections']);
    const flow = kind(page, 'sankey') as unknown as {
      pairs: boolean;
      left: { id: string; severity?: string }[];
      right: { id: string; name: string; severity?: string }[];
    };
    expect(flow.pairs).toBe(true);
    expect(flow.left[0]).toMatchObject({ id: 'shop/analytics', severity: 'critical' });
    expect(flow.right[0]).toMatchObject({
      id: 'shop/events',
      name: 'shop.events',
      severity: 'critical',
    });
    const rows = kind(page, 'rows') as unknown as {
      rows: { id: string; method: string; pill: { text: { key: string } } }[];
    };
    expect(rows.rows[0]).toMatchObject({
      id: SCAN,
      method: 'FIND',
      pill: { text: { key: `${W}.pill.reads` } },
    });
    const causes = kind(page, 'causes') as unknown as {
      items: { id: string; title: { key: string }; link?: { tab: string; id: string } }[];
    };
    expect(causes.items[0]).toMatchObject({
      id: 'running',
      title: { key: `${W}.why.scan.title` },
      link: { tab: 'statement', id: SCAN },
    });
    expect(causes.items.map((c) => c.id)).toContain('ticket');
    const cards = kind(page, 'summaries') as unknown as {
      cards: { id: string; value: number; severity?: string }[];
    };
    expect(cards.cards.map((c) => c.id)).toEqual(['cache', 'replica', 'storage', 'connections']);
    expect(cards.cards[0]!.severity).toBeDefined();
    expect(cards.cards[3]!.value).toBeCloseTo(212 / 819);
    // The shape's drawer: why first, its numbers, the index it suggests, then its 1.4 page.
    const shape = await panels(id, `tab=statement&statement=${SCAN}`);
    expect(shape[0]).toMatchObject({ kind: 'cause', text: { key: `${W}.drawer.shapeScanFields` } });
    expect(shape.find((p) => p.id === 'index')).toMatchObject({
      kind: 'code',
      code: 'db.events.createIndex({ type: 1, createdAt: 1 })',
    });
    const share = (ps: Panel[]) =>
      (kind(ps, 'stat') as unknown as { tiles: { id: string; value: number }[] }).tiles.find(
        (t) => t.id === 'share',
      )!.value;
    const coll = await panels(id, 'tab=table&table=shop%2Fevents');
    expect(coll[0]).toMatchObject({ kind: 'cause', text: { key: `${W}.drawer.collScanned` } });
    const cl = await panels(id, 'tab=client&client=shop%2Fanalytics');
    expect(cl[0]).toMatchObject({ kind: 'cause', text: { key: `${W}.drawer.clientScanFills` } });
    // One number, read once: the flow's share is the drawers' share.
    const total = (xs: { value: number }[]) => xs.reduce((a, n) => a + n.value, 0);
    const fl = flow as unknown as {
      left: { id: string; value: number }[];
      right: { id: string; value: number }[];
    };
    expect(share(cl)).toBeCloseTo(
      fl.left.find((n) => n.id === 'shop/analytics')!.value / total(fl.left),
    );
    expect(share(coll)).toBeCloseTo(
      fl.right.find((n) => n.id === 'shop/events')!.value / total(fl.right),
    );
    const setup = await panels(id, 'tab=connection');
    expect(setup[0]).toMatchObject({ id: 'reads', kind: 'table' });
    expect(setup.find((p) => p.id === 'step')).toBeUndefined();
    // The zoomed page reads the dragged period: before the scans, calm.
    const from = Math.floor(NOW / 1000) - 3 * 3600;
    const calm = await api(
      'GET',
      `/applications/${id}/panels?tab=page&range=3600&from=${from}&to=${from + 3600}`,
    );
    expect(calm.statusCode, calm.body).toBe(200);
  });

  it('tells it on a server, naming the client by its application name', async () => {
    const fleet = await cluster('servers', 'server');
    const id = await app(fleet.id, {
      kind: 'native',
      host: 'db-01',
      source: 'service',
      workload: 'mongod.service',
      port: 27017,
    });
    await status(fleet.token, 'db-01', [
      {
        id,
        state: 'ok',
        service_version: '7.0.14',
        members: [{ name: 'mongo-0', up: true }],
        extra: extra('local'),
      },
    ]);
    await story(fleet.id, id, true);
    const page = await panels(id, 'tab=page');
    const hero = kind(page, 'hero') as unknown as Hero;
    expect(hero.sentence.key).toBe(`${W}.hero.slower`);
    expect(hero.cause[0]!.key).toBe(`${W}.hero.scan`);
    expect(hero.open).toBeUndefined();
    const cards = kind(page, 'summaries') as unknown as { cards: { id: string }[] };
    expect(cards.cards.map((c) => c.id)).toEqual(['cache', 'replica', 'storage', 'connections']);
  });

  it('says what it cannot see with neither $queryStats nor slow operations, with the one step', async () => {
    const k8s = await cluster('blind', 'kubernetes');
    await pod(k8s.id, 'catalog-api-1', 'catalog-api', '10.0.0.1');
    const id = await app(k8s.id, K8S);
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '6.0.19',
        members: [{ name: 'mongo-0', up: true }],
        extra: extra('10.0.0.9', false),
      },
    ]);
    await story(k8s.id, id, false, false);
    const page = await panels(id, 'tab=page');
    const flow = kind(page, 'sankey') as unknown as {
      pairs: boolean;
      note: { key: string };
      right: { id: string }[];
    };
    expect(flow.pairs).toBe(false);
    expect(flow.note.key).toBe(`${W}.flow.blind`);
    expect(flow.right.map((r) => r.id)).toContain('shop/products');
    expect((kind(page, 'rows') as unknown as { rows: unknown[] }).rows).toEqual([]);
    const setup = await panels(id, 'tab=connection');
    expect(setup.find((p) => p.id === 'step')).toMatchObject({
      code: 'db.setProfilingLevel(0, { slowms: 20 })',
    });
  });

  it('is calm with no finding: the same four numbers, no red', async () => {
    const k8s = await cluster('calm', 'kubernetes');
    const id = await app(k8s.id, K8S);
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '7.0.14',
        members: [{ name: 'mongo-0', up: true }],
        extra: extra('10.0.0.9'),
      },
    ]);
    await story(k8s.id, id, false);
    const page = await panels(id, 'tab=page');
    const hero = kind(page, 'hero') as unknown as Hero;
    expect(hero.sentence.key).toBe(`${W}.hero.ok`);
    expect((hero as unknown as { cause?: { key: string }[] }).cause?.[0]?.key).toBe(
      `${W}.hero.okMembers`,
    );
    expect(hero.numbers.map((n) => n.id)).toEqual(['ops', 'p95', 'cache', 'members']);
    expect(hero.numbers.some((n) => n.severity === 'critical')).toBe(false);
    const cards = kind(page, 'summaries') as unknown as { cards: { severity?: string }[] };
    expect(cards.cards.some((c) => c.severity === 'critical')).toBe(false);
  });
});
