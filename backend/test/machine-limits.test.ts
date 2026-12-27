// SPDX-License-Identifier: AGPL-3.0-only
// GET /clusters/:id/machine-limits (ADR-339) against VictoriaMetrics: every limit's expression
// answers for what is at its limit, and says nothing of a healthy machine.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import type { MachineLimit } from '../src/modules/causes/limits.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = newId();
const NOW = Math.floor(Date.now() / 60_000) * 60_000;
let ctx: TestContext;
let cookie: string;
const clusters: Record<'kubernetes' | 'server', string> = { kubernetes: '', server: '' };

/** A series every 30 s of the last 70 minutes; null skips a point. */
function gen(
  name: string,
  labels: Record<string, string>,
  value: (min: number) => number | null,
): TestSeries[] {
  const out: TestSeries[] = [];
  for (let m = -70; m <= 0; m += 0.5) {
    const v = value(m);
    if (v !== null)
      out.push({
        labels: { __name__: name, run: RUN, ...labels },
        value: v,
        timestampMs: NOW + m * 60_000,
      });
  }
  return out;
}
/** A counter that rises by `perMinute` from `from` on. */
const rising =
  (perMinute: number, from = -70) =>
  (m: number) =>
    1000 + Math.max(0, m - from) * perMinute;

function machine(at: Record<string, string>, bad: boolean): TestSeries[] {
  return [
    ...gen('watchlog_node_filesystem_inodes_used_ratio', { ...at, mount: '/' }, () =>
      bad ? 0.999 : 0.2,
    ),
    ...gen('watchlog_node_filesystem_readonly', { ...at, mount: '/data' }, (m) =>
      bad && m >= -20 ? 1 : 0,
    ),
    ...gen('watchlog_node_conntrack_used_ratio', at, () => (bad ? 1 : 0.1)),
    ...gen('watchlog_node_listen_overflows_total', at, bad ? rising(6) : () => 1000),
    ...gen(
      'watchlog_node_disk_io_time_seconds_total',
      { ...at, dev: 'sda' },
      rising(bad ? 60 * 60 * 0.2 : 60 * 60 * 0.001),
    ),
    ...gen('watchlog_node_disk_ios_total', { ...at, dev: 'sda' }, rising(60 * 60)),
    ...['io', 'memory'].flatMap((resource) =>
      gen(
        'watchlog_node_pressure_seconds_total',
        { ...at, resource, kind: 'some' },
        rising(bad ? 30 : 0.5),
      ),
    ),
  ];
}

const limits = async (kind: keyof typeof clusters): Promise<MachineLimit[]> => {
  const r = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/clusters/${clusters[kind]}/machine-limits`,
    cookies: { wl_session: cookie },
  });
  expect(r.statusCode).toBe(200);
  return r.json().limits;
};
const names = (l: MachineLimit[], machineName: string) =>
  [...new Set(l.filter((x) => x.machine === machineName).map((x) => x.limit))].sort();

beforeAll(async () => {
  ctx = await createTestContext();
  cookie = await setupAdmin(ctx.app);
  for (const kind of ['kubernetes', 'server'] as const) {
    const r = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: cookie },
      payload: { name: kind, kind },
    });
    clusters[kind] = r.json().cluster.id;
  }
  const vm = new VictoriaQueryClient(TEST_VM_URL);
  const onServer = { host: 'bad-1' };
  const onNode = { node: 'bad-1' };
  const pod = { ...onNode, namespace: 'shop', pod: 'api-1', container: 'api' };
  await vm.write(
    authorisedScope(clusters.server),
    encode([
      ...machine(onServer, true),
      ...machine({ host: 'good-1' }, false),
      ...gen(
        'watchlog_listen_queue',
        { ...onServer, source: 'service', workload: 'api.service', proto: 'tcp', port: '8080' },
        () => 129,
      ),
      ...gen(
        'watchlog_process_group_open_files_ratio',
        { ...onServer, group: 'node api', unit: 'api.service' },
        () => 0.93,
      ),
      ...gen('watchlog_container_open_files_ratio', { ...onServer, container: 'web' }, () => 0.6),
    ]),
  );
  await vm.write(
    authorisedScope(clusters.kubernetes),
    encode([
      ...machine(onNode, true).filter((s) => !s.labels.__name__!.includes('conntrack')),
      ...machine({ node: 'good-1' }, false),
      ...gen('watchlog_container_open_files_ratio', pod, () => 0.9),
      // The agent sends it from the first drop on.
      ...gen('watchlog_container_listen_overflows_total', pod, (m) =>
        m >= -10 ? (m + 10) * 4 + 1 : null,
      ),
      ...gen(
        'watchlog_pod_volume_inodes_used_ratio',
        { ...onNode, namespace: 'shop', pod: 'api-1', persistentvolumeclaim: 'spool' },
        () => 1,
      ),
    ]),
  );
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
  for (const [node, offset] of [
    ['bad-1', 3_600_000],
    ['good-1', 200],
  ] as const)
    await ctx.db
      .insertInto('agent_instances')
      .values({
        id: newId(),
        cluster_id: clusters.server,
        node,
        mode: 'docker',
        agent_version: '1',
        last_seen_at: new Date(),
        clock_offset_ms: offset,
      })
      .execute();
});
afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
  await closeTestContext(ctx);
});

describe('GET /clusters/:id/machine-limits', () => {
  it('a server: everything it has run out of or waits for, and nothing of the healthy one', async () => {
    const l = await limits('server');
    expect(names(l, 'bad-1')).toEqual([
      'clock',
      'conntrack',
      'disk_wait',
      'inodes',
      'io_stall',
      'memory_stall',
      'not_accepted',
      'open_files_group',
      'read_only',
      'waiting',
    ]);
    expect(names(l, 'good-1')).toEqual([]);
    const of = (x: string) => l.find((y) => y.limit === x)!;
    expect(of('waiting')).toMatchObject({
      object: { kind: 'service', name: 'api.service' },
      port: 8080,
      value: 129,
    });
    expect(of('open_files_group')).toMatchObject({
      object: { kind: 'process', name: 'node api' },
      unit: 'api.service',
    });
    expect(of('inodes')).toMatchObject({ at: '/', since: null });
    expect(of('read_only')).toMatchObject({ at: '/data', value: 1 });
    expect(Date.parse(of('read_only').since!)).toBeGreaterThanOrEqual(NOW - 20 * 60_000);
    expect(of('clock').value).toBe(3600);
    expect(of('disk_wait').value).toBeCloseTo(200, 0);
    expect(of('io_stall').value).toBeCloseTo(0.5, 1);
  });

  it('a cluster: a pod’s own limits and its claim’s', async () => {
    const l = await limits('kubernetes');
    expect(names(l, 'good-1')).toEqual([]);
    expect(names(l, 'bad-1')).toContain('not_accepted_container');
    expect(l.find((x) => x.limit === 'not_accepted_container')).toMatchObject({
      object: { kind: 'pod', namespace: 'shop', name: 'api-1' },
    });
    expect(l.find((x) => x.limit === 'volume_inodes')).toMatchObject({
      machine: null,
      object: { kind: 'claim', namespace: 'shop', name: 'spool' },
      value: 1,
    });
    expect(l.map((x) => x.limit)).not.toContain('conntrack');
  });
});
