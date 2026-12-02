// SPDX-License-Identifier: AGPL-3.0-only
// MySQL's page on one scroll (1.7, ADR-254), the shape of PostgreSQL's: a service leaking
// connections on Kubernetes (the hero, the connections card, the flow and the client drawer
// name the same service with the same numbers), the same on a server, and a calm one.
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

const RUN = `mysql-one-page-${Date.now()}`;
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

/**
 * A MySQL used by checkout (10.0.0.1, SELECT and UPDATE stock) and report-worker (10.0.0.9).
 * `broken`: report-worker keeps 120 connections asleep for 15 minutes, of 151.
 */
async function story(clusterId: string, id: string, broken: boolean) {
  const svc = (extra: Record<string, string> = {}) => ({
    service: id,
    service_type: 'mysql',
    member: 'mysql-0',
    ...extra,
  });
  const counter = (perSec: number) => (ago: number) => (7 * 3600 - ago / 1000) * perSec;
  await Promise.all([
    ...Object.entries({ cpu: 1.5, io: 0.4, lock: 0, client: 0.2, other: 0.1 }).map(([w, v]) =>
      write(clusterId, 'watchlog_mysql_active_sessions', svc({ wait: w }), () => v),
    ),
    write(clusterId, 'watchlog_mysql_statement_calls_total', svc({ digest: 'aa' }), counter(30)),
    write(
      clusterId,
      'watchlog_mysql_statement_seconds_total',
      svc({ digest: 'aa' }),
      counter(30 * 0.003),
    ),
    write(
      clusterId,
      'watchlog_mysql_statement_rows_sent_total',
      svc({ digest: 'aa' }),
      counter(30),
    ),
    write(clusterId, 'watchlog_mysql_statement_calls_total', svc({ digest: 'bb' }), counter(2)),
    write(
      clusterId,
      'watchlog_mysql_statement_seconds_total',
      svc({ digest: 'bb' }),
      counter(2 * 0.2),
    ),
    write(clusterId, 'watchlog_mysql_statement_rows_sent_total', svc({ digest: 'bb' }), counter(2)),
    write(
      clusterId,
      'watchlog_mysql_statement_client_sessions',
      svc({ digest: 'aa', addr: '10.0.0.1' }),
      () => 6,
    ),
    write(
      clusterId,
      'watchlog_mysql_statement_client_sessions',
      svc({ digest: 'bb', addr: '10.0.0.9' }),
      () => 2,
    ),
    write(clusterId, 'watchlog_mysql_threads_connected', svc(), (ago) =>
      broken && ago < 20 * MIN ? 140 : 20,
    ),
    write(clusterId, 'watchlog_mysql_threads_running', svc(), () => 3),
    write(clusterId, 'watchlog_mysql_setting', svc({ name: 'max_connections' }), () => 151),
    write(clusterId, 'watchlog_mysql_setting', svc({ name: 'performance_schema' }), () => 1),
    write(clusterId, 'watchlog_mysql_questions_total', svc(), counter(40)),
    write(clusterId, 'watchlog_mysql_commands_total', svc({ command: 'select' }), counter(30)),
    write(clusterId, 'watchlog_mysql_commands_total', svc({ command: 'update' }), counter(8)),
    write(clusterId, 'watchlog_mysql_rows_total', svc({ op: 'read' }), counter(300)),
    write(clusterId, 'watchlog_mysql_buffer_pool_read_requests_total', svc(), counter(1000)),
    write(clusterId, 'watchlog_mysql_buffer_pool_reads_total', svc(), counter(1)),
    write(
      clusterId,
      'watchlog_mysql_table_size_bytes_estimate',
      svc({ db: 'shop', table: 'stock' }),
      () => 2 ** 24,
    ),
    write(
      clusterId,
      'watchlog_mysql_table_size_bytes_estimate',
      svc({ db: 'shop', table: 'events' }),
      () => 2 ** 28,
    ),
  ]);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

const extra = (broken: boolean, leakAddr: string, user = 'report') => ({
  clients: [
    {
      addr: '10.0.0.1',
      user: 'shop',
      connections: 12,
      sleeping: 9,
      idle_min: 2,
      member: 'mysql-0',
    },
    broken
      ? { addr: leakAddr, user, connections: 120, sleeping: 120, idle_min: 900, member: 'mysql-0' }
      : { addr: leakAddr, user, connections: 2, sleeping: 1, idle_min: 5, member: 'mysql-0' },
  ],
  statements: [
    {
      digest: 'aa',
      query: 'UPDATE `stock` SET `qty` = `qty` - ? WHERE `sku` = ?',
      calls: 1000,
      rows_examined: 1000,
      rows_sent: 0,
      no_index: 0,
    },
    {
      digest: 'bb',
      query: 'SELECT `type` , COUNT ( * ) FROM `events` WHERE `created_at` > ? GROUP BY `type`',
      calls: 50,
      rows_examined: 4000000,
      rows_sent: 200,
      no_index: 50,
    },
  ],
});

describe('the MySQL page on one scroll', () => {
  it('tells the leak story on Kubernetes: the hero, the card, the flow and the drawer agree', async () => {
    const k8s = await cluster('prod', 'kubernetes');
    await pod(k8s.id, 'checkout-api-1', 'checkout-api', '10.0.0.1');
    await pod(k8s.id, 'report-worker-1', 'report-worker', '10.0.0.9');
    const id = (
      await api('POST', '/applications', {
        clusterId: k8s.id,
        type: 'mysql',
        target: {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'mysql',
          port: 3306,
        },
      })
    ).json().application.id as string;
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '8.4.3',
        members: [{ name: 'mysql-0', up: true }],
        extra: extra(true, '10.0.0.9'),
      },
    ]);
    await story(k8s.id, id, true);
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
    const hero = kind(page, 'hero') as unknown as {
      severity: string;
      sentence: { key: string };
      cause: { key: string; values: Record<string, unknown> }[];
      open: { id: string };
      target: string;
      numbers: { id: string; value: number; of?: number }[];
    };
    expect(hero.sentence.key).toBe('integrations.mysql.page.hero.connections');
    expect(hero.severity).toBe('critical');
    expect(hero.cause[0]).toMatchObject({
      key: 'integrations.mysql.page.hero.leak',
      values: { name: 'report-worker', n: 120 },
    });
    expect(hero.open.id).toBe('shop/Deployment/report-worker');
    expect(hero.target).toBe('card-connections');
    expect(hero.numbers.find((n) => n.id === 'connections')).toMatchObject({ value: 140, of: 151 });
    const cards = kind(page, 'summaries') as unknown as {
      cards: {
        id: string;
        value: number;
        severity?: string;
        text: { values: Record<string, unknown> };
      }[];
    };
    const conn = cards.cards.find((c) => c.id === 'connections')!;
    expect(conn.value).toBeCloseTo(140 / 151);
    expect(conn.severity).toBe('critical');
    expect(conn.text.values).toMatchObject({ who: 'report-worker', k: 120 });
    expect(cards.cards.map((c) => c.id)).toEqual([
      'connections',
      'replication',
      'storage',
      'innodb',
    ]);
    const flow = kind(page, 'sankey') as unknown as {
      pairs: boolean;
      left: { id: string; severity?: string }[];
    };
    expect(flow.pairs).toBe(true);
    expect(flow.left.find((n) => n.id === 'shop/report-worker')?.severity).toBe('critical');
    const rows = kind(page, 'rows') as unknown as {
      rows: { id: string; method: string; pill: { text: { key: string } } }[];
    };
    // The full scan reads 80 000 rows for each call: first, with its pill.
    expect(rows.rows[0]).toMatchObject({
      id: 'bb',
      method: 'SELECT',
      pill: { text: { key: 'integrations.mysql.page.pill.reads' } },
    });
    const cl = await panels(id, 'tab=client&client=shop%2Freport-worker');
    expect(cl[0]).toMatchObject({
      kind: 'cause',
      text: { key: 'integrations.mysql.page.drawer.clientLeak', values: { n: 120 } },
    });
    const tiles = (kind(cl, 'stat') as unknown as { tiles: { id: string; value: number }[] }).tiles;
    expect(tiles.find((t) => t.id === 'connections')!.value).toBe(120);
    const setup = await panels(id, 'tab=connection');
    expect(setup[0]).toMatchObject({ id: 'reads', kind: 'table' });
    for (const tab of [
      'statement&statement=bb',
      'table&table=shop%2Fevents',
      'blocking&blocking=1',
    ])
      expect((await panels(id, `tab=${tab}`)).length).toBeGreaterThan(0);
  });

  it('tells it on a server, naming a client by its user when its address is the server itself', async () => {
    const fleet = await cluster('servers', 'server');
    const id = (
      await api('POST', '/applications', {
        clusterId: fleet.id,
        type: 'mysql',
        target: {
          kind: 'native',
          host: 'db-01',
          source: 'service',
          workload: 'mysql.service',
          port: 3306,
        },
      })
    ).json().application.id as string;
    await status(fleet.token, 'db-01', [
      {
        id,
        state: 'ok',
        service_version: '8.4.3',
        members: [{ name: 'mysql-0', up: true }],
        extra: extra(true, 'local', 'report'),
      },
    ]);
    await story(fleet.id, id, true);
    const hero = kind(await panels(id, 'tab=page'), 'hero') as unknown as {
      sentence: { key: string };
      cause: { values: Record<string, unknown> }[];
      open?: unknown;
    };
    expect(hero.sentence.key).toBe('integrations.mysql.page.hero.connections');
    expect(hero.cause[0]!.values.name).toBe('report');
    expect(hero.open).toBeUndefined();
  });

  it('is calm with no finding: the same four numbers, no red', async () => {
    const k8s = await cluster('calm', 'kubernetes');
    const id = (
      await api('POST', '/applications', {
        clusterId: k8s.id,
        type: 'mysql',
        target: {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'my',
          port: 3306,
        },
      })
    ).json().application.id as string;
    await status(k8s.token, '', [
      {
        id,
        state: 'ok',
        service_version: '8.4.3',
        members: [{ name: 'mysql-0', up: true }],
        extra: extra(false, '10.0.0.9'),
      },
    ]);
    await story(k8s.id, id, false);
    const page = await panels(id, 'tab=page');
    const hero = kind(page, 'hero') as unknown as {
      severity: string;
      numbers: { id: string; severity?: string }[];
    };
    expect(hero.numbers.map((n) => n.id)).toEqual(['tps', 'mean', 'blocked', 'connections']);
    expect(hero.numbers.some((n) => n.severity === 'critical')).toBe(false);
    const cards = kind(page, 'summaries') as unknown as { cards: { severity?: string }[] };
    expect(cards.cards.some((c) => c.severity === 'critical')).toBe(false);
  });
});
