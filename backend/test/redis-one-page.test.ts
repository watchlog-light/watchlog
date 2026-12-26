// SPDX-License-Identifier: AGPL-3.0-only
// Redis's page on one scroll (1.7, docs/dev/application-page.md): the hero, the chart's four
// views, who uses what, what fills the memory, why it is slow or full and the cards, from the
// collector's series; one source per number (the hero's numbers are the chart's lines at their
// end; the hero, the causes, the rows and the prefix's drawer say the same cause with the same
// share); broken on Kubernetes, calm on a server.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';
import { topCommands } from '../src/modules/integrations/pages/redis-page.js';

const RUN = `redis-one-page-${Date.now()}`;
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

/** `minutes` of a series up to now, every 30 s, from `value(i, minutesAgo)`. */
async function write(
  clusterId: string,
  name: string,
  labels: Record<string, string>,
  value: (i: number, ago: number) => number,
  minutes = 180,
) {
  const series: TestSeries[] = [];
  for (let i = 0, t = NOW - minutes * MIN; t <= NOW; i++, t += 30_000)
    series.push({
      labels: { __name__: name, run: RUN, ...labels },
      value: value(i, (NOW - t) / MIN),
      timestampMs: t,
    });
  await vm.write(authorisedScope(clusterId), encode(series));
}

async function status(token: string, host: string, id: string) {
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
      targets: [
        {
          id,
          state: 'ok',
          service_version: '7.2.5',
          members: [{ name: 'redis-0', up: true }],
          extra: {
            prefixes: [{ prefix: 'session:', type: 'string', ttl_share: 0.08, member: 'redis-0' }],
          },
        },
      ],
    },
  });
  expect(r.statusCode, r.body).toBe(204);
}

const GB = 2 ** 30;
type Panel = { kind: string; id: string; [k: string]: unknown };
const panelsOf = async (id: string, q = 'tab=page') =>
  (await api('GET', `/applications/${id}/panels?${q}&range=3600`)).json().panels as Panel[];
const last = (pts: [number, number | null][]) => [...pts].reverse().find((p) => p[1] !== null)?.[1];

async function seed(clusterId: string, id: string, broken: boolean, evictedFor = 10) {
  const svc = (extra: Record<string, string> = {}) => ({
    service: id,
    service_type: 'redis',
    member: 'redis-0',
    ...extra,
  });
  // Broken: session:* grew from 30% to 60% of the memory in two hours, keys are evicted for
  // the last `evictedFor` minutes. Calm: 40% of a 1 GB maxmemory, nothing evicted.
  await Promise.all([
    write(clusterId, 'watchlog_redis_memory_used_bytes', svc(), (_, ago) =>
      broken ? Math.min(0.97, 0.6 + (180 - ago) / 400) * GB : 0.4 * GB,
    ),
    write(clusterId, 'watchlog_redis_memory_max_bytes', svc(), () => GB),
    write(
      clusterId,
      'watchlog_redis_maxmemory_policy_info',
      svc({ policy: 'allkeys-lru' }),
      () => 1,
    ),
    write(clusterId, 'watchlog_redis_keyspace_hits_total', svc(), (i) => i * 900),
    write(clusterId, 'watchlog_redis_keyspace_misses_total', svc(), (i) => i * 100),
    write(clusterId, 'watchlog_redis_evicted_keys_total', svc(), (i, ago) =>
      broken && ago < evictedFor ? (evictedFor - ago) * 1200 : 0,
    ),
    write(clusterId, 'watchlog_redis_connected_clients', svc(), () => 15),
    write(clusterId, 'watchlog_redis_blocked_clients', svc(), () => 0),
    write(clusterId, 'watchlog_redis_maxclients', svc(), () => 10_000),
    write(clusterId, 'watchlog_redis_is_primary', svc(), () => 1),
    write(clusterId, 'watchlog_redis_keys', svc({ db: 'db0' }), () => 100_000),
    write(clusterId, 'watchlog_redis_keys_expiring', svc({ db: 'db0' }), () => 40_000),
    write(clusterId, 'watchlog_redis_rdb_last_save_ok', svc(), () => 1),
    write(
      clusterId,
      'watchlog_redis_rdb_last_save_timestamp_seconds',
      svc(),
      () => NOW / 1000 - 240,
    ),
    ...(
      [
        ['get', 1000, 2000],
        ['set', 400, 1200],
        ['keys', 0.02, 2000],
      ] as const
    ).flatMap(([command, calls, usec]) => [
      write(
        clusterId,
        'watchlog_redis_command_calls_total',
        svc({ command }),
        (i) => i * calls * 30,
      ),
      write(clusterId, 'watchlog_redis_command_usec_total', svc({ command }), (i) => i * usec * 30),
    ]),
    ...(
      [
        ['session:', (ago: number) => (broken ? 0.3 + (180 - ago) / 600 : 0.2)],
        ['cart:', () => 0.25],
        ['product:', () => 0.15],
      ] as const
    ).flatMap(([prefix, share]) => [
      write(
        clusterId,
        'watchlog_redis_prefix_memory_bytes',
        svc({ prefix }),
        (_, ago) => share(ago) * 0.9 * GB,
      ),
      write(clusterId, 'watchlog_redis_prefix_keys', svc({ prefix }), () => 30_000),
      write(clusterId, 'watchlog_redis_prefix_ttl_keys', svc({ prefix }), () =>
        prefix === 'session:' ? 2_400 : 30_000,
      ),
    ]),
  ]);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

describe('the Redis page on one scroll', () => {
  it('shows twelve minutes of evictions on a 6-hour chart, and the same Right now as on an hour', async () => {
    const k8s = await cluster('long', 'kubernetes');
    const target = {
      kind: 'workload',
      namespace: 'shop',
      workload_kind: 'StatefulSet',
      workload: 'redis',
      port: 6379,
    };
    const id = (
      await api('POST', '/applications', { clusterId: k8s.id, type: 'redis', target })
    ).json().application.id as string;
    await status(k8s.token, '', id);
    // A 6-hour chart ends at the last whole 10 minutes, up to 10:31 before now with the clock below:
    // evictions of 10 minutes could begin after its end.
    await seed(k8s.id, id, true, 12);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 31_000 });
    const read = async (range: number) =>
      (await api('GET', `/applications/${id}/panels?tab=page&range=${range}`)).json()
        .panels as Panel[];
    const [hour, six] = [await read(3600), await read(21_600)];
    expect(six[0]).toEqual(hour[0]);
    const evicted = (
      six[1] as unknown as {
        views: { series: { id: string; points: [number, number | null][] }[] }[];
      }
    ).views
      .flatMap((v) => v.series)
      .find((x) => x.id === 'evicted')!.points;
    expect(Math.max(...evicted.map((p) => p[1] ?? 0))).toBeGreaterThan(0);
  });

  it('names the prefix that fills the memory, the same in the hero, the rows, the causes and the drawer (Kubernetes)', async () => {
    const k8s = await cluster('prod', 'kubernetes');
    const id = (
      await api('POST', '/applications', {
        clusterId: k8s.id,
        type: 'redis',
        target: {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'redis',
          port: 6379,
        },
      })
    ).json().application.id as string;
    await status(k8s.token, '', id);
    await seed(k8s.id, id, true);

    // The page and the prefix's drawer are separate requests, each at its own now: one clock,
    // so a chart step that ends between them can't give the two shares different windows.
    // VictoriaMetrics moves a query within 30 s of its own clock back to that clock less 30 s
    // (-search.latencyOffset), so a frozen now that recent still drifts on a slow runner:
    // freeze it 31 s back (the PostgreSQL page, CI on 1.16.6).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 31_000 });
    const detail = (await api('GET', `/applications/${id}`)).json();
    expect(detail.page.onePage).toBe(true);
    const panels = await panelsOf(id);
    expect(panels.map((p) => p.kind)).toEqual([
      'hero',
      'chart',
      'sankey',
      'rows',
      'causes',
      'summaries',
    ]);
    const hero = panels[0] as Panel & {
      severity: string;
      sentence: { key: string };
      cause: { key: string; values: Record<string, unknown> }[];
      numbers: { id: string; value: number | null }[];
    };
    expect(hero.severity).toBe('critical');
    expect(hero.sentence.key).toBe('integrations.redis.page.hero.evicting');
    expect(hero.numbers.map((n) => n.id)).toEqual(['memory', 'hit', 'ops', 'evicted']);

    // One source: the hero's numbers are the chart's lines at their end.
    const chart = panels[1] as Panel & {
      views: {
        id: string;
        series: { id: string; name?: string; points: [number, number | null][] }[];
      }[];
    };
    expect(chart.views.map((v) => v.id)).toEqual(['memory', 'commands', 'hits', 'clients']);
    const view = (v: string) => chart.views.find((x) => x.id === v)!;
    const used = last(view('memory').series.find((s) => s.id === 'used')!.points)!;
    const max = last(view('memory').series.find((s) => s.id === 'max')!.points)!;
    expect(hero.numbers[0]!.value).toBeCloseTo(used / max, 6);
    const ops = view('commands').series.reduce((a, s) => a + (last(s.points) ?? 0), 0);
    expect(hero.numbers[2]!.value).toBeCloseTo(ops, 6);
    // The busiest commands by name, as Redis calls them.
    expect(view('commands').series.map((s) => s.name)).toEqual(['GET', 'SET', 'KEYS']);
    const ev = last(view('hits').series.find((s) => s.id === 'evicted')!.points)!;
    expect(hero.numbers[3]!.value).toBe(Math.round(ev * 60));
    expect(hero.numbers[3]!.value).toBeGreaterThan(0);

    // The cause: session:* in the hero, first in the causes, red in the rows.
    const causes = panels[4] as Panel & {
      items: {
        id: string;
        share: number;
        text: { values: Record<string, unknown> };
        link?: { id: string };
      }[];
    };
    expect(causes.items[0]!.id).toBe('prefix');
    expect(causes.items[0]!.text.values.name).toBe('session:*');
    expect(hero.cause[0]!.values).toEqual(causes.items[0]!.text.values);
    const rows = panels[3] as Panel & {
      rows: { id: string; severity?: string; values: { value: number }[] }[];
    };
    expect(rows.rows[0]!.id).toBe('session:');
    expect(rows.rows[0]!.severity).toBe('critical');
    expect(rows.rows[0]!.values[0]!.value).toBeCloseTo(causes.items[0]!.share, 6);

    // The prefix's drawer starts with the same cause and share.
    const drawer = await panelsOf(id, `tab=prefix&prefix=${encodeURIComponent('session:')}`);
    expect(drawer[0]!.kind).toBe('causes');
    const dc = drawer[0] as typeof causes;
    expect(dc.items[0]!.share).toBeCloseTo(causes.items[0]!.share, 6);
    expect(dc.items[0]!.text.values.name).toBe('session:*');

    // Cards: persistence, replication, clients; no streams without groups.
    const cards = panels[5] as Panel & { cards: { id: string; open: string }[] };
    expect(cards.cards.map((c) => c.id)).toEqual(['persistence', 'replication', 'clients']);
    // Every card opens an earlier tab.
    const tabs = detail.page.tabs.map((t: { id: string }) => t.id);
    for (const c of cards.cards) expect(tabs).toContain(c.open);
    // Who uses what: no flows here, so two lists; commands by their time.
    const flow = panels[2] as Panel & { pairs: boolean; right: { id: string }[] };
    expect(flow.pairs).toBe(false);
    expect(flow.right[0]!.id).toBe('get');
  });

  // Servers, all three sources (ADR-207): a systemd service, a process group, a container.
  it.each([
    [
      'a service',
      {
        kind: 'native',
        host: 'web-01',
        source: 'service',
        workload: 'redis-server.service',
        port: 6379,
      },
    ],
    [
      'a process group',
      { kind: 'native', host: 'web-01', source: 'process', workload: 'redis-server', port: 6379 },
    ],
    ['a container', { kind: 'container', host: 'web-01', container: 'redis', port: 6379 }],
  ])(
    'is calm with the same four numbers when nothing is wrong (server, %s)',
    async (what, target) => {
      const srv = await cluster(`fleet-${what.split(' ').pop()}`, 'server');
      const id = (
        await api('POST', '/applications', { clusterId: srv.id, type: 'redis', target })
      ).json().application.id as string;
      await status(srv.token, 'web-01', id);
      await seed(srv.id, id, false);
      const panels = await panelsOf(id);
      const hero = panels[0] as Panel & {
        severity: string;
        sentence: { key: string };
        numbers: { id: string; value: number | null; severity?: string }[];
      };
      expect(hero.severity).toBe('ok');
      expect(hero.sentence.key).toBe('integrations.redis.page.hero.healthy');
      expect(hero.numbers.map((n) => n.id)).toEqual(['memory', 'hit', 'ops', 'evicted']);
      expect(hero.numbers.some((n) => n.severity)).toBe(false);
      expect(hero.numbers[0]!.value).toBeCloseTo(0.4, 2);
      const causes = panels.find((p) => p.kind === 'causes') as Panel & { items: unknown[] };
      expect(causes.items).toEqual([]);
    },
  );
});

describe('the Commands view', () => {
  it('draws the busiest commands by name and stacks the rest as one', () => {
    const s = (command: string, v: number) => ({
      labels: { command },
      points: [
        [1, v],
        [2, v],
      ] as [number, number | null][],
    });
    const out = topCommands([s('get', 2), s('mget', 1), s('set', 0), s('del', 0.5)], 2);
    expect(out.map((c) => [c.id, c.name])).toEqual([
      ['get', 'GET'],
      ['mget', 'MGET'],
      ['other', undefined],
    ]);
    expect(out[2]!.points).toEqual([
      [1, 0.5],
      [2, 0.5],
    ]);
  });
});
