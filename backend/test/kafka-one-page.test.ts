// SPDX-License-Identifier: AGPL-3.0-only
// Kafka's page on one scroll (1.7, docs/dev/application-page.md): the hero, the chart's four
// views, the flow, the groups, why it lags and the cards from the collector's series; one
// source per number (the hero's numbers are the chart's lines at their end; the hero, the
// causes, the rows and the group's drawer say the same cause); a group's time behind from
// the topic's end offsets; broken on a Docker host, calm on Kubernetes.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { behindOf, behindText, atLeast } from '../src/modules/integrations/pages/kafka-page.js';

const RUN = `kafka-one-page-${Date.now()}`;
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

/** 30 minutes of a series, every 15 s, from `value(i)` (i = 0…120). */
async function write(
  clusterId: string,
  name: string,
  labels: Record<string, string>,
  value: (i: number) => number,
) {
  const series: TestSeries[] = [];
  for (let i = 0, t = NOW - 30 * MIN; t <= NOW; i++, t += 15_000) {
    series.push({
      labels: { __name__: name, run: RUN, ...labels },
      value: value(i),
      timestampMs: t,
    });
  }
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

async function container(
  clusterId: string,
  host: string,
  name: string,
  ip: string,
  status: Record<string, unknown>,
) {
  await ctx.db
    .insertInto('objects')
    .values({
      id: newId(),
      cluster_id: clusterId,
      source: 'docker',
      kind: 'DockerContainer',
      namespace: 'kafka-e2e',
      name,
      uid: newId(),
      node: host,
      spec_summary: JSON.stringify({ ips: [ip], compose_service: name.split('-')[2] }),
      status_summary: JSON.stringify(status),
    })
    .execute();
}

type Panel = { id: string; kind: string; state: string; [k: string]: unknown };
type Hero = {
  severity: string;
  sentence: { key: string; values?: Record<string, unknown> };
  cause?: { key: string; values?: Record<string, unknown> }[];
  open?: { kind: string; id: string };
  numbers: { id: string; value: number | null; severity?: string }[];
};
type Chart = {
  views: {
    id: string;
    series: { id: string; name?: string; points: [number, number | null][] }[];
  }[];
  markers: { at: number; text: { key: string }; severity?: string }[];
};
const lastOf = (pts: [number, number | null][]) => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1];
  return null;
};
/** The consumer was killed at i = 100 (5 minutes before now). */
const KILLED = 100;

describe("Kafka's page on one scroll", () => {
  it('Docker, broken: a group 5 minutes behind with no members, its OOM-killed member, one number per source', async () => {
    const docker = await cluster('fleet', 'server');
    await container(docker.id, 'h1', 'kafka-e2e-audit-1', '172.24.0.4', {
      state: 'exited',
      oom_killed: true,
      exit_code: 137,
      finished_at: new Date(NOW - 5 * MIN).toISOString(),
    });
    const id = (
      await api('POST', '/applications', {
        clusterId: docker.id,
        type: 'kafka',
        target: {
          kind: 'compose',
          host: 'h1',
          compose_project: 'kafka-e2e',
          compose_service: 'kafka',
          port: 9092,
        },
      })
    ).json().application.id as string;
    const leftAt = Math.floor((NOW - 4 * MIN) / 1000);
    await status(docker.token, 'h1', [
      {
        id,
        state: 'ok',
        service_version: '4.1',
        members: [{ name: 'kafka-e2e-kafka-1', up: true }],
        extra: {
          brokers: [{ id: 1, host: 'kafka', port: 9092, rack: null, controller: true, up: true }],
          partitions: [],
          groups: [{ group: 'audit', state: 'Empty', members: 0, topics: 'orders', lag: 6000 }],
          members: [],
          last_members: [
            { group: 'audit', client_id: 'audit', client_host: '172.24.0.4', left_at: leftAt },
          ],
          partition_lag: [
            { group: 'audit', topic: 'orders', partition: 2, lag: 2100 },
            { group: 'audit', topic: 'orders', partition: 0, lag: 2000 },
          ],
          events: [
            {
              at: leftAt,
              kind: 'member_left',
              group: 'audit',
              client_id: 'audit',
              client_host: '172.24.0.4',
            },
          ],
          quorum: [{ leader: 1, voters: 1, observers: 0 }],
        },
      },
    ]);
    const svc = (extra: Record<string, string> = {}) => ({
      service: id,
      service_type: 'kafka',
      host: 'h1',
      ...extra,
    });
    const lag = (i: number) => (i > KILLED ? (i - KILLED) * 300 : 15);
    await Promise.all([
      write(docker.id, 'watchlog_kafka_brokers', svc(), () => 1),
      write(docker.id, 'watchlog_kafka_brokers_up', svc(), () => 1),
      write(docker.id, 'watchlog_kafka_partitions_offline', svc(), () => 0),
      write(docker.id, 'watchlog_kafka_partitions_under_replicated', svc(), () => 0),
      write(docker.id, 'watchlog_kafka_partitions_under_min_isr', svc(), () => 0),
      write(
        docker.id,
        'watchlog_kafka_broker_log_bytes',
        svc({ broker: '1' }),
        (i) => 2e6 + i * 1e4,
      ),
      write(docker.id, 'watchlog_kafka_broker_disk_usable_bytes', svc({ broker: '1' }), () => 8e9),
      write(docker.id, 'watchlog_kafka_broker_disk_total_bytes', svc({ broker: '1' }), () => 6e10),
      write(docker.id, 'watchlog_kafka_topic_end_offset', svc({ topic: 'orders' }), (i) => i * 300),
      write(docker.id, 'watchlog_kafka_topic_partitions', svc({ topic: 'orders' }), () => 3),
      write(
        docker.id,
        'watchlog_kafka_topic_offline_partitions',
        svc({ topic: 'orders' }),
        () => 0,
      ),
      write(
        docker.id,
        'watchlog_kafka_topic_under_replicated_partitions',
        svc({ topic: 'orders' }),
        () => 0,
      ),
      write(docker.id, 'watchlog_kafka_topic_size_bytes', svc({ topic: 'orders' }), () => 2.3e6),
      write(
        docker.id,
        'watchlog_kafka_topic_retention_seconds',
        svc({ topic: 'orders' }),
        () => 604800,
      ),
      write(docker.id, 'watchlog_kafka_group_members', svc({ group: 'audit' }), (i) =>
        i > KILLED + 3 ? 0 : 1,
      ),
      write(
        docker.id,
        'watchlog_kafka_group_state',
        svc({ group: 'audit', state: 'Empty' }),
        () => 1,
      ),
      write(docker.id, 'watchlog_kafka_group_rebalances_total', svc({ group: 'audit' }), (i) =>
        i > KILLED + 3 ? 1 : 0,
      ),
      write(docker.id, 'watchlog_kafka_group_lag', svc({ group: 'audit', topic: 'orders' }), lag),
      write(
        docker.id,
        'watchlog_kafka_group_committed_offset',
        svc({ group: 'audit', topic: 'orders' }),
        (i) => i * 300 - lag(i),
      ),
      write(
        docker.id,
        'watchlog_kafka_group_partition_lag',
        svc({ group: 'audit', topic: 'orders', partition: '2' }),
        (i) => lag(i) / 3,
      ),
      write(docker.id, 'watchlog_kafka_leader_moves_total', svc(), () => 0),
      write(docker.id, 'watchlog_kafka_isr_shrinks_total', svc(), () => 0),
      write(docker.id, 'watchlog_kafka_controller_moves_total', svc(), () => 0),
    ]);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);

    const panels = async (q: string) =>
      (await api('GET', `/applications/${id}/panels?tab=${q}`)).json().panels as Panel[];
    // The page and the group's drawer are two requests, each at its own now: one clock, so a
    // chart step that ends between them can't give the hero and the facts different points.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const page = await panels('page&range=3600');
    expect(page.map((p) => p.kind)).toEqual([
      'hero',
      'chart',
      'sankey',
      'rows',
      'causes',
      'summaries',
    ]);
    const hero = page[0] as unknown as Hero;
    expect(hero.severity).toBe('critical');
    expect(hero.sentence.key).toBe('integrations.kafka.page.hero.nobody');
    expect(hero.sentence.values).toMatchObject({ name: 'audit', behind: '5 min' });
    expect(hero.cause![0]).toMatchObject({
      key: 'integrations.kafka.page.hero.lost',
      values: { name: 'kafka-e2e-audit-1', how: 'OOMKilled' },
    });
    expect(hero.open).toEqual({
      kind: 'container',
      id: 'kafka-e2e-audit-1',
      name: 'kafka-e2e-audit-1',
    });
    expect(hero.numbers.map((n) => n.id)).toEqual(['in', 'out', 'lag', 'partitions']);

    // One source per number: the hero's are the chart's lines at their end.
    const chart = page[1] as unknown as Chart;
    expect(chart.views.map((v) => v.id)).toEqual(['messages', 'lag', 'bytes', 'health']);
    const view = (v: string) => chart.views.find((x) => x.id === v)!;
    const n = (k: string) => hero.numbers.find((x) => x.id === k)!;
    expect(n('in').value).toBe(lastOf(view('messages').series[0]!.points));
    expect(n('in').value).toBeCloseTo(20, 0);
    expect(n('out').value).toBe(lastOf(view('messages').series[1]!.points));
    expect(view('lag').series[0]).toMatchObject({ id: 'group:audit', name: 'audit' });
    expect(n('lag').value).toBe(lastOf(view('lag').series[0]!.points));
    expect(n('lag')).toMatchObject({ severity: 'critical' });
    expect(n('partitions').value).toBe(0);
    expect(
      chart.markers.some(
        (m) => m.text.key.endsWith('marker.member_left') && m.severity === 'critical',
      ),
    ).toBe(true);

    // The same cause in the hero, the causes, the rows and the group's drawer.
    const causes = page[4] as unknown as {
      items: { id: string; share: number; text: { key: string } }[];
    };
    expect(causes.items[0]).toMatchObject({ id: 'group:audit', share: 1 });
    expect(causes.items[0]!.text.key).toBe('integrations.kafka.page.causes.nobody.lost');
    const rows = page[3] as unknown as {
      rows: { id: string; values: { value: number | null }[]; severity?: string }[];
    };
    expect(rows.rows[0]).toMatchObject({ id: 'audit', severity: 'critical' });
    expect(rows.rows[0]!.values[1]!.value).toBe(n('lag').value);
    expect(rows.rows[0]!.values[2]!.value).toBeGreaterThan(240);
    const flow = page[2] as unknown as {
      middle: { id: string }[];
      right: { id: string }[];
      links: unknown[];
      pairs: boolean;
    };
    expect(flow.middle.map((m) => m.id)).toEqual(['orders']);
    expect(flow.right.map((m) => m.id)).toEqual(['audit']);
    expect(flow.pairs).toBe(true);
    const cards = page[5] as unknown as { cards: { id: string }[] };
    expect(cards.cards.map((c) => c.id)).toEqual(['brokers', 'partitions', 'disk', 'controller']);

    const group = await panels('group&group=audit&range=3600');
    expect(group[0]!.kind).toBe('causes');
    expect((group[0] as unknown as { items: { id: string }[] }).items[0]!.id).toBe('group:audit');
    const facts = group.find((p) => p.id === 'facts') as unknown as { rows: { value: unknown }[] };
    expect(facts.rows.map((r) => r.value).slice(0, 4)).toEqual([
      'Empty',
      0,
      n('lag').value,
      '5 min',
    ]);
    const parts = group.find((p) => p.id === 'partitions') as unknown as {
      rows: { cells: unknown[] }[];
    };
    expect(parts.rows[0]!.cells.slice(0, 3)).toEqual(['orders', 2, 2100]);
    const members = group.find((p) => p.id === 'members') as unknown as {
      rows: { cells: unknown[]; severity?: string }[];
    };
    expect(members.rows[0]).toMatchObject({ severity: 'critical' });
    expect(group.find((p) => p.id === 'events')!.state).toBe('ok');
    const topic = await panels('topic&topic=orders&range=3600');
    expect(topic.find((p) => p.id === 'facts')!.state).toBe('ok');
    expect(topic.find((p) => p.id === 'readers')!.state).toBe('ok');
    const broker = await panels('broker&broker=1&range=3600');
    expect(broker.find((p) => p.id === 'facts')!.state).toBe('ok');
    expect(broker.find((p) => p.id === 'disk')!.state).toBe('ok');
  });

  // The demo's story: the member is OOM-killed when the group loses it, then crash-loops;
  // Kubernetes (and Docker) keep only its last end, minutes later. The hero and the chart date
  // each event by itself: the group's loss when the collector saw the member leave, the end
  // when it was.
  it.each(['kubernetes', 'server'] as const)(
    'a crash-looping member: the loss and its last end, each at its own time (%s)',
    async (kind) => {
      const c = await cluster(`loop-${kind}`, kind);
      const k8s = kind === 'kubernetes';
      const lastEnd = new Date(NOW - 1 * MIN).toISOString();
      const ip = k8s ? '10.244.2.22' : '172.24.0.4';
      if (k8s)
        await ctx.db
          .insertInto('objects')
          .values({
            id: newId(),
            cluster_id: c.id,
            source: 'kubernetes',
            kind: 'Pod',
            namespace: 'shop',
            name: 'audit-fb96cbd75-xf8n7',
            uid: newId(),
            spec_summary: JSON.stringify({ workload: { kind: 'Deployment', name: 'audit' } }),
            status_summary: JSON.stringify({
              phase: 'Running',
              pod_ip: ip,
              containers: [
                {
                  name: 'audit',
                  state: 'waiting',
                  reason: 'CrashLoopBackOff',
                  restart_count: 5,
                  last_termination: { reason: 'OOMKilled', exit_code: 137, finished_at: lastEnd },
                },
              ],
            }),
          })
          .execute();
      else
        await container(c.id, 'h1', 'kafka-e2e-audit-1', ip, {
          state: 'restarting',
          oom_killed: true,
          exit_code: 137,
          restart_count: 5,
          finished_at: lastEnd,
        });
      const id = (
        await api('POST', '/applications', {
          clusterId: c.id,
          type: 'kafka',
          target: k8s
            ? {
                kind: 'workload',
                namespace: 'shop',
                workload_kind: 'StatefulSet',
                workload: 'kafka',
                port: 9092,
              }
            : {
                kind: 'compose',
                host: 'h1',
                compose_project: 'kafka-e2e',
                compose_service: 'kafka',
                port: 9092,
              },
        })
      ).json().application.id as string;
      // The collector saw the member leave at i = 104 (4 minutes before now).
      const leftAt = Math.floor((NOW - 4 * MIN) / 1000);
      await status(c.token, k8s ? '' : 'h1', [
        {
          id,
          state: 'ok',
          service_version: '4.1',
          members: [{ name: 'kafka-0', up: true }],
          extra: {
            brokers: [{ id: 1, host: 'kafka', port: 9092, rack: null, controller: true, up: true }],
            partitions: [],
            groups: [{ group: 'audit', state: 'Empty', members: 0, topics: 'orders', lag: 6000 }],
            members: [],
            last_members: [
              { group: 'audit', client_id: 'audit', client_host: ip, left_at: leftAt },
            ],
            events: [
              {
                at: leftAt,
                kind: 'member_left',
                group: 'audit',
                client_id: 'audit',
                client_host: ip,
              },
            ],
          },
        },
      ]);
      const svc = (extra: Record<string, string> = {}) => ({
        service: id,
        service_type: 'kafka',
        ...(k8s ? { namespace: 'shop' } : { host: 'h1' }),
        ...extra,
      });
      const lag = (i: number) => (i > KILLED ? (i - KILLED) * 300 : 15);
      await Promise.all([
        write(c.id, 'watchlog_kafka_partitions_offline', svc(), () => 0),
        write(c.id, 'watchlog_kafka_topic_end_offset', svc({ topic: 'orders' }), (i) => i * 300),
        write(c.id, 'watchlog_kafka_group_members', svc({ group: 'audit' }), (i) =>
          i > KILLED + 3 ? 0 : 1,
        ),
        write(c.id, 'watchlog_kafka_group_state', svc({ group: 'audit', state: 'Empty' }), () => 1),
        write(c.id, 'watchlog_kafka_group_lag', svc({ group: 'audit', topic: 'orders' }), lag),
        write(
          c.id,
          'watchlog_kafka_group_committed_offset',
          svc({ group: 'audit', topic: 'orders' }),
          (i) => i * 300 - lag(i),
        ),
      ]);
      await fetch(`${TEST_VM_URL}/internal/force_flush`);

      const page = (await api('GET', `/applications/${id}/panels?tab=page&range=3600`)).json()
        .panels as Panel[];
      const hero = page[0] as unknown as Hero;
      expect(hero.sentence.key).toBe('integrations.kafka.page.hero.nobody');
      expect(hero.cause![0]).toMatchObject({
        key: 'integrations.kafka.page.hero.lostThenEnded',
        values: { how: expect.stringContaining('OOMKilled') },
      });
      const { at, lostAt } = hero.cause![0]!.values as { at: number; lostAt: number };
      expect(at).toBe(Date.parse(lastEnd) / 1000);
      // The member_left the collector saw is the loss, to the second.
      expect(lostAt).toBe(leftAt);
      // The chart marks both at the hero's times: the member leaving, and its last end.
      const chart = page[1] as unknown as Chart;
      expect(chart.markers.find((m) => m.text.key.endsWith('marker.member_left'))?.at).toBe(lostAt);
      expect(chart.markers.find((m) => m.text.key.endsWith('marker.ended'))?.at).toBe(at);
      // No second marker for the same loss.
      expect(chart.markers.filter((m) => m.text.key.endsWith('marker.lost'))).toEqual([]);
    },
  );

  // Kubernetes, and servers with a systemd service and a process group (ADR-207; the
  // container is the Docker test above).
  it.each([
    [
      'Kubernetes',
      'kubernetes',
      '',
      {
        kind: 'workload',
        namespace: 'kafka',
        workload_kind: 'StatefulSet',
        workload: 'kafka',
        port: 9092,
      },
    ],
    [
      'a server service',
      'server',
      'mq-01',
      { kind: 'native', host: 'mq-01', source: 'service', workload: 'kafka.service', port: 9092 },
    ],
    [
      'a server process group',
      'server',
      'mq-01',
      { kind: 'native', host: 'mq-01', source: 'process', workload: 'kafka', port: 9092 },
    ],
  ] as const)(
    '%s, healthy: the calm hero with the same four numbers, nothing red',
    async (what, kind, host, target) => {
      const k8s = await cluster(`prod-${what.split(' ').pop()!.toLowerCase()}`, kind);
      const id = (
        await api('POST', '/applications', { clusterId: k8s.id, type: 'kafka', target })
      ).json().application.id as string;
      await status(k8s.token, host, [
        {
          id,
          state: 'ok',
          service_version: '3.9',
          members: [{ name: 'kafka-0', up: true }],
          extra: {
            brokers: [
              { id: 0, host: 'kafka-0.kafka', port: 9092, rack: null, controller: true, up: true },
            ],
            partitions: [],
            groups: [{ group: 'billing', state: 'Stable', members: 2, topics: 'orders', lag: 12 }],
            members: [
              { group: 'billing', client_id: 'billing', client_host: '10.244.1.7', assigned: 2 },
              { group: 'billing', client_id: 'billing', client_host: '10.244.1.8', assigned: 1 },
            ],
          },
        },
      ]);
      const svc = (extra: Record<string, string> = {}) => ({
        service: id,
        service_type: 'kafka',
        namespace: 'kafka',
        ...extra,
      });
      await Promise.all([
        write(k8s.id, 'watchlog_kafka_partitions_offline', svc(), () => 0),
        write(k8s.id, 'watchlog_kafka_partitions_under_replicated', svc(), () => 0),
        write(k8s.id, 'watchlog_kafka_topic_end_offset', svc({ topic: 'orders' }), (i) => i * 150),
        write(k8s.id, 'watchlog_kafka_topic_partitions', svc({ topic: 'orders' }), () => 3),
        write(k8s.id, 'watchlog_kafka_group_members', svc({ group: 'billing' }), () => 2),
        write(
          k8s.id,
          'watchlog_kafka_group_state',
          svc({ group: 'billing', state: 'Stable' }),
          () => 1,
        ),
        write(
          k8s.id,
          'watchlog_kafka_group_lag',
          svc({ group: 'billing', topic: 'orders' }),
          () => 12,
        ),
        write(
          k8s.id,
          'watchlog_kafka_group_committed_offset',
          svc({ group: 'billing', topic: 'orders' }),
          (i) => i * 150 - 12,
        ),
      ]);
      await fetch(`${TEST_VM_URL}/internal/force_flush`);
      const page = (await api('GET', `/applications/${id}/panels?tab=page&range=3600`)).json()
        .panels as Panel[];
      const hero = page[0] as unknown as Hero;
      expect(hero.severity).toBe('ok');
      expect(hero.sentence.key).toBe('integrations.kafka.page.hero.healthy');
      expect(hero.cause![0]!.values).toMatchObject({ groups: 1, name: 'billing' });
      expect(hero.numbers.map((n) => n.id)).toEqual(['in', 'out', 'lag', 'partitions']);
      expect(hero.numbers.filter((n) => n.severity)).toEqual([]);
      expect(hero.numbers.find((n) => n.id === 'in')!.value).toBeCloseTo(10, 0);
      expect(hero.numbers.find((n) => n.id === 'lag')!.value).toBe(12);
      expect((page[4] as unknown as { items: unknown[] }).items).toEqual([]);
      // Kafka 3.9 reports its disk; without the numbers the card says none came, not "too old".
      const cards = (
        page.find((p) => p.kind === 'summaries') as unknown as {
          cards: { id: string; text: { key: string } }[];
        }
      ).cards;
      expect(cards.find((c) => c.id === 'disk')!.text.key).toBe(
        'integrations.kafka.page.cards.noDiskReported',
      );
    },
  );
});

describe('time behind', () => {
  it("is when the topic's end was where the group's committed offset is now", () => {
    const h: [number, number | null][] = [
      [1000, 100],
      [1030, 200],
      [1060, null],
      [1090, 400],
    ];
    expect(behindOf(200, h, 1100)).toEqual({ seconds: 70, more: false });
    expect(behindOf(250, h, 1100)).toEqual({ seconds: 10, more: false });
    expect(behindOf(400, h, 1100)).toEqual({ seconds: 0, more: false });
    expect(behindOf(50, h, 1100)).toEqual({ seconds: 100, more: true });
    expect(behindOf(50, [], 1100)).toBeNull();
    expect(behindText(40)).toBe('40 s');
    expect(behindText(0)).toBe('< 30 s');
    expect(behindText(22 * 60)).toBe('22 min');
    expect(behindText(3 * 3600 + 600)).toBe('3 h 10 min');
    expect(behindText(6 * 3600, true)).toBe('> 6 h');
  });
});

describe("the brokers' version", () => {
  it('says whether a version is at least 3.3, and no when it is unknown', () => {
    expect(atLeast('4.1', 3, 3)).toBe(true);
    expect(atLeast('3.3.2', 3, 3)).toBe(true);
    expect(atLeast('3.2', 3, 3)).toBe(false);
    expect(atLeast('2.8', 3, 3)).toBe(false);
    expect(atLeast(null, 3, 3)).toBe(false);
    expect(atLeast('', 3, 3)).toBe(false);
  });
});
