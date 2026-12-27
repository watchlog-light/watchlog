// SPDX-License-Identifier: AGPL-3.0-only
// One trigger + resolve test per metric default rule against a real VictoriaMetrics
// (ADR-072, ADR-086). Series are written for the last 40 minutes and evaluated on a
// fake clock in that past, so VictoriaMetrics' latency offset (30 s in CI) never hides
// the newest samples.
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import type { DefaultRule } from '../src/modules/alerts/defaults.js';
import { DEFAULT_RULES, ensureDefaultRules, lookupEvaluator } from '../src/modules/alerts/rules.js';
import type { AlertWorker } from '../src/modules/alerts/worker.js';
import { TEST_VM_URL, closeTestContext, createTestContext, type TestContext } from './helpers.js';
import { createOrgCluster, testWorker } from './support/alerts.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = `alerts-${Date.now()}`;
const MIN = 60_000;
const SCRAPE = 15_000;
/** Start of the written history; tests evaluate between A and A + 35 min. */
const A = Math.floor((Date.now() - 40 * MIN) / SCRAPE) * SCRAPE;
const vm = new VictoriaQueryClient(TEST_VM_URL);

let ctx: TestContext;
let worker: AlertWorker;
let clusterId: string;
const clock = { now: A };

afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await worker.stop();
  await closeTestContext(ctx);
});

const rule = (key: string): DefaultRule => DEFAULT_RULES.find((r) => r.key === key)!;

async function setup(key: string, kind: 'kubernetes' | 'server' = 'kubernetes') {
  const created = await createOrgCluster(ctx.db, kind);
  clusterId = created.clusterId;
  worker = testWorker(ctx.db, clock, lookupEvaluator, {
    victoria: vm,
    prepareOrg: (id) => ensureDefaultRules(ctx.db, id, [rule(key)]),
  });
}

/**
 * Writes one series per label set, a sample every 15 s from A to A + 35 min, or over `span`
 * (minutes after A; negative: before it).
 */
async function write(
  name: string,
  labels: Record<string, string>,
  value: (t: number) => number,
  span: [number, number] = [0, 35],
): Promise<void> {
  const series: TestSeries[] = [];
  for (let t = A + span[0] * MIN; t <= A + span[1] * MIN; t += SCRAPE) {
    // NaN: no sample (a unit the agent no longer reports).
    if (Number.isNaN(value(t))) continue;
    series.push({
      labels: { __name__: name, run: RUN, ...labels },
      value: value(t),
      timestampMs: t,
    });
  }
  await vm.write(authorisedScope(clusterId), encode(series));
  await fetch(`${TEST_VM_URL}/internal/force_flush`); // make fresh samples searchable
}

/** A counter growing at `rate(t)` per second. */
function counter(rate: (t: number) => number): (t: number) => number {
  return (t) => {
    let v = 0;
    for (let s = A; s < t; s += SCRAPE) v += rate(s) * (SCRAPE / 1000);
    return v;
  };
}

/** Runs cycles every 30 s from `from` to `to` (minutes after A). */
async function evaluate(from: number, to: number) {
  for (clock.now = A + from * MIN; clock.now <= A + to * MIN; clock.now += 30_000) {
    const report = await worker.runCycle();
    expect(report.errors).toEqual([]);
  }
}

async function alerts() {
  return ctx.db
    .selectFrom('alert_states')
    .select(['state', 'fingerprint', 'severity', 'labels', 'details'])
    .orderBy('fingerprint')
    .orderBy('created_at')
    .execute();
}

describe('metric rules: trigger and resolve', () => {
  it('network.connections.failed: half of the connections failing for 5 min fires, recovery resolves', async () => {
    await setup('network.connections.failed');
    const edge = {
      namespace: 'shop',
      workload_kind: 'Deployment',
      workload: 'frontend',
      dst_kind: 'workload',
      dst_namespace: 'shop',
      dst_workload_kind: 'Deployment',
      dst_workload: 'cart',
      dst_service: 'cart',
      dst_port: '8080',
    };
    // 2 connections a second; half of them refused for the first 15 minutes (cart
    // scaled to 0), none afterwards.
    await write(
      'watchlog_flow_connections_total',
      edge,
      counter(() => 2),
    );
    await write(
      'watchlog_flow_connect_failed_total',
      edge,
      counter((t) => (t < A + 15 * MIN ? 1 : 0)),
    );
    // An idle edge whose only connection fails is not an outage.
    const idle = { ...edge, dst_workload: 'audit', dst_service: 'audit' };
    await write(
      'watchlog_flow_connections_total',
      idle,
      counter(() => 0.01),
    );
    await write(
      'watchlog_flow_connect_failed_total',
      idle,
      counter(() => 0.01),
    );
    await evaluate(3, 6);
    expect((await alerts()).map((a) => a.state)).toEqual(['pending']);
    await evaluate(8.5, 12);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'flow:shop/frontend>workload:shop/cart',
        labels: { workload: 'frontend', dst_workload: 'cart', dst_kind: 'workload' },
        details: { value: 0.5, threshold: 0.05 },
      },
    ]);
    await evaluate(16, 21);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('network.connections.failed on a server: the alert carries the server, one per server', async () => {
    await setup('network.connections.failed');
    // Two servers run a unit of the same name; only web-01's fails.
    const edge = (host: string) => ({
      host,
      workload_kind: 'Service',
      workload: 'demo-load.service',
      dst_kind: 'workload',
      dst_workload_kind: 'Service',
      dst_workload: 'orders.service',
      dst_port: '8080',
    });
    for (const host of ['web-01', 'web-02']) {
      await write(
        'watchlog_flow_connections_total',
        edge(host),
        counter(() => 2),
      );
      await write(
        'watchlog_flow_connect_failed_total',
        edge(host),
        counter(() => (host === 'web-01' ? 1 : 0)),
      );
    }
    await evaluate(3, 6);
    await evaluate(8.5, 12);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'flow:web-01:/demo-load.service>workload:/orders.service',
        labels: {
          node: 'web-01',
          workload: 'demo-load.service',
          workload_kind: 'Service',
          dst_workload: 'orders.service',
        },
      },
    ]);
  });

  it('network.connections.failed: the share never reads above 100 %', async () => {
    await setup('network.connections.failed');
    const edge = {
      namespace: 'shop',
      workload_kind: 'Deployment',
      workload: 'frontend',
      dst_kind: 'workload',
      dst_namespace: 'shop',
      dst_workload_kind: 'Deployment',
      dst_workload: 'cart',
      dst_service: 'cart',
      dst_port: '8080',
    };
    // Scraped apart, the failed counter can run a little ahead of the total (measured: 102 %).
    await write(
      'watchlog_flow_connections_total',
      edge,
      counter(() => 2),
    );
    await write(
      'watchlog_flow_connect_failed_total',
      edge,
      counter(() => 2.04),
    );
    await evaluate(3, 12);
    expect(await alerts()).toMatchObject([{ state: 'firing', details: { value: 1 } }]);
  });

  it('node.cpu.high: a node above 90 % for 10 min fires, below resolves', async () => {
    await setup('node.cpu.high');
    // Busy 95 % for the first 20 minutes, then 10 %.
    const busy = (t: number) => (t < A + 20 * MIN ? 0.95 : 0.1);
    await write(
      'watchlog_node_cpu_seconds_total',
      { node: 'worker-1', mode: 'user' },
      counter(busy),
    );
    await write(
      'watchlog_node_cpu_seconds_total',
      { node: 'worker-1', mode: 'idle' },
      counter((t) => 1 - busy(t)),
    );
    await write(
      'watchlog_node_cpu_seconds_total',
      { node: 'worker-2', mode: 'idle' },
      counter(() => 1),
    );
    await evaluate(3, 12);
    expect((await alerts()).map((a) => a.state)).toEqual(['pending']);
    await evaluate(13.5, 19);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'node:worker-1',
        severity: 'warning',
        labels: { node: 'worker-1' },
        details: { summary: 'CPU 95%' },
      },
    ]);
    await evaluate(20, 25);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('node.disk.usage: warning above 85 %, escalates above 95 %, per mount, on a Docker host', async () => {
    await setup('node.disk.usage', 'server');
    const avail = (t: number) => (t < A + 10 * MIN ? 10 : t < A + 20 * MIN ? 3 : 50);
    for (const mount of ['/', '/data']) {
      await write(
        'watchlog_node_filesystem_bytes',
        { host: 'host-1', mount, state: 'size' },
        () => 100,
      );
      await write(
        'watchlog_node_filesystem_bytes',
        { host: 'host-1', mount, state: 'avail' },
        mount === '/' ? avail : () => 60,
      );
    }
    await evaluate(5, 6);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'host:host-1:/',
        severity: 'warning',
        labels: { node: 'host-1', mount: '/' },
        details: { summary: '/ 90% used' },
      },
    ]);
    await evaluate(15, 16);
    expect(await alerts()).toMatchObject([{ state: 'firing', severity: 'critical' }]);
    const sent = await ctx.db
      .selectFrom('alert_states')
      .select('notify_seq')
      .executeTakeFirstOrThrow();
    expect(sent.notify_seq).toBe(2); // firing, then escalated
    await evaluate(25, 26);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('node.inodes.usage: above 90 % for 5 min, on a node and on a server', async () => {
    await setup('node.inodes.usage');
    const used = (t: number) => (t < A + 15 * MIN ? 0.97 : 0.2);
    await write('watchlog_node_filesystem_inodes_used_ratio', { node: 'n1', mount: '/' }, used);
    await write(
      'watchlog_node_filesystem_inodes_used_ratio',
      { node: 'n1', mount: '/data' },
      () => 0.5,
    );
    await evaluate(2, 10);
    expect(await alerts()).toMatchObject([
      { state: 'firing', fingerprint: 'node:n1:/', severity: 'warning', labels: { mount: '/' } },
    ]);
    await evaluate(16, 17);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('node.disk.readonly: one that turned read-only, for as long as it is; never one that always was', async () => {
    await setup('node.disk.readonly', 'server');
    const metric = 'watchlog_node_filesystem_readonly';
    await write(metric, { host: 'h1', mount: '/' }, (t) => (t < A + 70 * MIN ? 1 : 0), [5, 80]);
    await write(metric, { host: 'h1', mount: '/' }, () => 0, [-10, 4.75]);
    await write(metric, { host: 'h1', mount: '/media/iso' }, () => 1, [-70, 80]);
    await evaluate(0, 4);
    expect(await alerts()).toEqual([]);
    await evaluate(6, 10);
    expect(await alerts()).toMatchObject([
      { state: 'firing', fingerprint: 'host:h1:/', details: { summary: '/ is read-only' } },
    ]);
    // More than an hour later nothing of the hour was written: still the same open alert.
    await evaluate(67, 69);
    expect((await alerts()).map((a) => a.state)).toEqual(['firing']);
    await evaluate(71, 72);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('node.conntrack.usage: a server’s connection table above 90 %', async () => {
    await setup('node.conntrack.usage', 'server');
    await write('watchlog_node_conntrack_used_ratio', { host: 'h1' }, () => 0.99);
    await write('watchlog_node_conntrack_used_ratio', { host: 'h2' }, () => 0.4);
    await evaluate(2, 6);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'host:h1',
        details: { summary: 'connection table 99% full' },
      },
    ]);
  });

  it('node.disk.usage: a disk filling steadily says when it will be full (ADR-095)', async () => {
    await setup('node.disk.usage');
    // 86 % at A rising 6 points an hour: 89.5 % after 35 min.
    const used = (t: number) => 0.86 + (0.06 * (t - A)) / 3_600_000;
    await write(
      'watchlog_node_filesystem_bytes',
      { node: 'worker-7', mount: '/var', state: 'size' },
      () => 1e9,
    );
    await write(
      'watchlog_node_filesystem_bytes',
      { node: 'worker-7', mount: '/var', state: 'avail' },
      (t) => 1e9 * (1 - used(t)),
    );
    await evaluate(30, 30);
    const [a] = await alerts();
    expect(a!.details).toMatchObject({ risePerHour: 6, threshold: 0.85 });
    // (1 - 0.89) / 6 % per hour ≈ 1.8 h, in 10-minute steps.
    expect((a!.details as { fullInSeconds: number }).fullInSeconds).toBeGreaterThanOrEqual(6000);
    expect((a!.details as { fullInSeconds: number }).fullInSeconds).toBeLessThanOrEqual(7200);
  });

  it('k8s.pvc.usage: a PVC above 85 % fires and resolves when space is freed', async () => {
    await setup('k8s.pvc.usage');
    const pvc = { namespace: 'wl-test', persistentvolumeclaim: 'data-db-0' };
    await write('watchlog_pod_volume_bytes', { ...pvc, state: 'capacity' }, () => 1000);
    await write('watchlog_pod_volume_bytes', { ...pvc, state: 'used' }, (t) =>
      t < A + 10 * MIN ? 900 : 500,
    );
    await evaluate(5, 6);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'pvc:wl-test/data-db-0',
        labels: { namespace: 'wl-test', pvc: 'data-db-0' },
        details: { summary: '90% used' },
      },
    ]);
    await evaluate(15, 16);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('k8s.container.throttling: throttled > 25 % of the time for 15 min fires per workload container', async () => {
    await setup('k8s.container.throttling');
    const labels = {
      namespace: 'wl-test',
      workload_kind: 'Deployment',
      workload: 'web',
      container: 'nginx',
    };
    for (const pod of ['web-1', 'web-2']) {
      await write(
        'watchlog_container_cpu_seconds_total',
        { ...labels, pod },
        counter(() => 0.5),
      );
      await write(
        'watchlog_container_cpu_throttled_seconds_total',
        { ...labels, pod },
        counter((t) => (t < A + 25 * MIN ? (pod === 'web-1' ? 0.4 : 0.1) : 0)),
      );
    }
    await evaluate(3, 17);
    expect((await alerts()).map((a) => a.state)).toEqual(['pending']);
    await evaluate(18.5, 24);
    // The most throttled pod's share: 0.4 s a second, not throttled ÷ used (0.8).
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'pod:wl-test/Deployment/web:nginx',
        details: { summary: 'nginx: throttled 40% of the time' },
      },
    ]);
    await evaluate(25, 30);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('k8s.container.throttling: a near-idle container throttled for a moment never fires (ADR-160)', async () => {
    await setup('k8s.container.throttling');
    const labels = {
      namespace: 'causes-e2e',
      workload_kind: 'Deployment',
      workload: 'web',
      container: 'web',
    };
    // Measured on the e2e kind cluster under load: 0.0024 s/s throttled against 0.00055 cores
    // used read "433 %" as throttled ÷ used; as a share it is 0.24 %.
    await write(
      'watchlog_container_cpu_seconds_total',
      { ...labels, pod: 'web-1' },
      counter(() => 0.00055),
    );
    await write(
      'watchlog_container_cpu_throttled_seconds_total',
      { ...labels, pod: 'web-1' },
      counter(() => 0.0024),
    );
    await evaluate(3, 30);
    expect(await alerts()).toEqual([]);
  });

  it('the migration puts a stored throttling threshold back to 25 %, keeping the rest (ADR-160, ADR-107)', async () => {
    await setup('k8s.container.throttling');
    const { orgId } = await ctx.db
      .selectFrom('clusters')
      .select('org_id as orgId')
      .where('id', '=', clusterId)
      .executeTakeFirstOrThrow();
    await ensureDefaultRules(ctx.db, orgId, [
      rule('k8s.container.throttling'),
      rule('node.cpu.high'),
    ]);
    // Throttled ÷ used could be set above 100 %; the old rule's own default stays as it is.
    await ctx.db
      .updateTable('alert_rules')
      .set({
        condition: JSON.stringify({ op: '>', value: 4, critical: 8 }),
        enabled: false,
        for_seconds: 600,
      })
      .where('rule_key', '=', 'k8s.container.throttling')
      .execute();
    await ctx.db
      .updateTable('alert_rules')
      .set({ condition: JSON.stringify({ op: '>', value: 0.8 }) })
      .where('rule_key', '=', 'node.cpu.high')
      .execute();
    const up = readFileSync(
      new URL('../migrations/1794200000000_throttling-share.sql', import.meta.url),
      'utf8',
    );
    await sql.raw(up).execute(ctx.db);
    const rows = await ctx.db
      .selectFrom('alert_rules')
      .select(['rule_key', 'condition', 'enabled', 'for_seconds'])
      .where('org_id', '=', orgId)
      .orderBy('rule_key')
      .execute();
    expect(rows).toEqual([
      {
        rule_key: 'k8s.container.throttling',
        condition: { op: '>', value: 0.25 },
        enabled: false,
        for_seconds: 600,
      },
      {
        rule_key: 'node.cpu.high',
        condition: { op: '>', value: 0.8 },
        enabled: true,
        for_seconds: 600,
      },
    ]);
  });

  it('docker.container.throttling: the same share per container; a share is at most 100 %', async () => {
    await setup('docker.container.throttling', 'server');
    // A multi-threaded container throttled on two CPUs at once: 1.25 s a second, read as 100 %.
    await write(
      'watchlog_container_cpu_throttled_seconds_total',
      { host: 'host-1', container: 'hot' },
      counter((t) => (t < A + 25 * MIN ? 1.25 : 0)),
    );
    await write(
      'watchlog_container_cpu_throttled_seconds_total',
      { host: 'host-1', container: 'idle' },
      counter(() => 0.0024),
    );
    await evaluate(3, 17);
    expect((await alerts()).map((a) => a.state)).toEqual(['pending']);
    await evaluate(18.5, 24);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'docker:host-1/hot',
        labels: { node: 'host-1', container: 'hot' },
        details: { summary: 'throttled 100% of the time', value: 1 },
      },
    ]);
    await evaluate(25, 30);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('docker.container.restarts: more than 3 restarts in 10 min fires, a quiet container resolves', async () => {
    await setup('docker.container.restarts', 'server');
    // One restart a minute until A + 15 min, then none.
    const restarts = (t: number) => Math.floor((Math.min(t, A + 15 * MIN) - A) / MIN);
    await write(
      'watchlog_container_restarts_total',
      { host: 'host-1', container: 'fx-crashloop' },
      restarts,
    );
    await write(
      'watchlog_container_restarts_total',
      { host: 'host-1', container: 'steady' },
      () => 2,
    );
    await evaluate(10, 11);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'docker:host-1/fx-crashloop',
        labels: { node: 'host-1', container: 'fx-crashloop' },
      },
    ]);
    await evaluate(25, 26);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('keeps alerts when VictoriaMetrics is unreachable and reports the error', async () => {
    await setup('k8s.pvc.usage');
    const pvc = { namespace: 'wl-test', persistentvolumeclaim: 'data' };
    await write('watchlog_pod_volume_bytes', { ...pvc, state: 'capacity' }, () => 100);
    await write('watchlog_pod_volume_bytes', { ...pvc, state: 'used' }, () => 99);
    await evaluate(5, 5);
    await worker.stop();
    worker = testWorker(ctx.db, clock, lookupEvaluator, {
      victoria: new VictoriaQueryClient('http://127.0.0.1:9', 1000, 1000),
    });
    for (let i = 0; i < 3; i++) {
      const report = await worker.runCycle();
      expect(report.errors[0]).toMatch(/VictoriaMetrics unreachable/);
      clock.now += 30_000;
    }
    expect((await alerts()).map((a) => a.state)).toEqual(['firing']);
  });
});

describe('server rules (ADR-208): trigger and resolve', () => {
  const unit = { host: 'app-1', unit: 'orders.service' };
  const api = { host: 'app-1', unit: 'pm2-deploy.service', group: 'api' };

  it('server.unit.crashloop: restarts every minute for 6 min fire, then quiet resolves', async () => {
    await setup('server.unit.crashloop', 'server');
    // systemd restarts it once a minute from minute 5 to 11 (NRestarts), with exit 1 each time.
    const looping = (t: number) => (t >= A + 5 * MIN && t < A + 11 * MIN ? 1 / 60 : 0);
    await write('watchlog_service_restarts_total', unit, (t) => Math.floor(counter(looping)(t)));
    await write('watchlog_service_exits_total', { ...unit, exit: 'error' }, (t) =>
      Math.floor(counter(looping)(t)),
    );
    // A healthy unit next to it.
    await write(
      'watchlog_service_restarts_total',
      { host: 'app-1', unit: 'nginx.service' },
      () => 0,
    );
    await evaluate(3, 6);
    expect(await alerts()).toEqual([]);
    await evaluate(9, 10);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'unit:app-1/orders.service',
        severity: 'critical',
        labels: { node: 'app-1', unit: 'orders.service' },
      },
    ]);
    await evaluate(23, 25);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('server.process.crashloop: a pm2 app exiting with errors fires per group', async () => {
    await setup('server.process.crashloop', 'server');
    await write('watchlog_process_group_exits_total', { ...api, exit: 'error' }, (t) =>
      Math.floor(counter(() => (t > A + 5 * MIN ? 1 / 30 : 0))(t)),
    );
    await write(
      'watchlog_process_group_exits_total',
      { ...api, group: 'worker', exit: 'ok' },
      () => 0,
    );
    await evaluate(9, 10);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'group:app-1/api',
        labels: { node: 'app-1', group: 'api', unit: 'pm2-deploy.service' },
      },
    ]);
  });

  it('server.unit.failed and server.unit.oom fire from the state and the OOM counter', async () => {
    await setup('server.unit.failed', 'server');
    await write(
      'watchlog_service_state',
      { ...unit, unit: 'billing.service', state: 'failed', sub: 'failed' },
      (t) => (t > A + 5 * MIN ? 1 : 0),
    );
    await write('watchlog_service_state', { ...unit, state: 'active', sub: 'running' }, () => 1);
    await evaluate(7, 9);
    expect(await alerts()).toMatchObject([
      { state: 'firing', fingerprint: 'unit:app-1/billing.service', severity: 'critical' },
    ]);
    await worker.stop();
    await closeTestContext(ctx);
    ctx = await createTestContext();
    await setup('server.unit.oom', 'server');
    await write('watchlog_service_oom_kills_total', unit, (t) => (t > A + 5 * MIN ? 1 : 0));
    await evaluate(7, 8);
    expect(await alerts()).toMatchObject([
      { state: 'firing', fingerprint: 'unit:app-1/orders.service' },
    ]);
    await evaluate(18, 19);
    expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
  });

  it('server.process.gone: a group that ran for long and has no process fires; a short job never does', async () => {
    await setup('server.process.gone', 'server');
    // sync.py ran 20 minutes, then every instance exited (the agent keeps it at 0).
    await write(
      'watchlog_process_group_instances',
      { host: 'app-1', unit: '', group: 'sync.py', by: 'script' },
      (t) => (t < A + 20 * MIN ? 1 : 0),
    );
    // A backup job that ran 3 minutes.
    await write(
      'watchlog_process_group_instances',
      { host: 'app-1', unit: '', group: 'backup.sh', by: 'script' },
      (t) => (t > A + 15 * MIN && t < A + 18 * MIN ? 1 : 0),
    );
    await evaluate(21, 23);
    expect(await alerts()).toMatchObject([
      {
        state: 'firing',
        fingerprint: 'group:app-1/sync.py',
        labels: { node: 'app-1', group: 'sync.py' },
      },
    ]);
  });
  it("server.process.gone: never for a one-off job that finished, or a cron job; still for a running service's group", async () => {
    await setup('server.process.gone', 'server');
    // A timer's oneshot ran 15 minutes and finished: the agent stops reporting its unit.
    await write(
      'watchlog_process_group_instances',
      { host: 'app-1', unit: 'backup.service', group: 'restic', by: 'exe' },
      (t) => (t < A + 15 * MIN ? 1 : 0),
    );
    await write(
      'watchlog_service_state',
      { host: 'app-1', unit: 'backup.service', state: 'activating', sub: 'start' },
      (t) => (t < A + 15 * MIN ? 1 : NaN),
    );
    // A cron job's script ran 12 minutes under cron.service, which keeps running.
    await write(
      'watchlog_process_group_instances',
      { host: 'app-1', unit: 'cron.service', group: 'rotate-logs.sh', by: 'script' },
      (t) => (t < A + 12 * MIN ? 1 : 0),
    );
    await write(
      'watchlog_service_state',
      { host: 'app-1', unit: 'cron.service', state: 'active', sub: 'running' },
      () => 1,
    );
    // A long-running service's worker died while the unit still runs: that one is gone.
    await write(
      'watchlog_process_group_instances',
      { host: 'app-1', unit: 'pm2-app.service', group: 'mailer', by: 'pm2' },
      (t) => (t < A + 20 * MIN ? 1 : 0),
    );
    await write(
      'watchlog_service_state',
      { host: 'app-1', unit: 'pm2-app.service', state: 'active', sub: 'running' },
      () => 1,
    );
    await evaluate(21, 23);
    expect((await alerts()).map((a) => [a.state, a.fingerprint])).toEqual([
      ['firing', 'group:app-1/mailer'],
    ]);
  });

  it('server.process.gone: never for processes replaced all the time, or a PHP-FPM pool (1.19.1)', async () => {
    await setup('server.process.gone', 'server');
    const active = (u: string) =>
      write(
        'watchlog_service_state',
        { host: 'app-1', unit: u, state: 'active', sub: 'running' },
        () => 1,
      );
    // A load loop's `sleep 1`: one at a time, a new one at every read, none while curl waits.
    const loop = { host: 'app-1', unit: 'load.service', group: 'sleep', by: 'exe' };
    await write('watchlog_process_group_instances', loop, (t) => (t < A + 20 * MIN ? 1 : 0));
    await write('watchlog_process_group_starts_total', loop, (t) =>
      Math.floor((Math.min(t, A + 20 * MIN) - A) / 15_000),
    );
    await active('load.service');
    // PHP-FPM's status pool: a worker only while a status request runs.
    const pool = {
      host: 'app-1',
      unit: 'php-fpm.service',
      group: 'pool www_status',
      by: 'php-fpm',
    };
    await write('watchlog_process_group_instances', pool, (t) => (t < A + 20 * MIN ? 1 : 0));
    await active('php-fpm.service');
    // A worker that ran the whole time and died: still gone.
    const mailer = { host: 'app-1', unit: 'load.service', group: 'mailer', by: 'exe' };
    await write('watchlog_process_group_instances', mailer, (t) => (t < A + 20 * MIN ? 1 : 0));
    await write('watchlog_process_group_starts_total', mailer, () => 1);
    await evaluate(21, 23);
    expect((await alerts()).map((a) => [a.state, a.fingerprint])).toEqual([
      ['firing', 'group:app-1/mailer'],
    ]);
  });

  // 1.22.0 (ADR-319): it resolved about 50 minutes after the group died, when "ran 10 minutes
  // of the last hour" stopped being true, though the group never came back.
  it('server.process.gone: stays open while the group has no process, after the hour and after the agent forgets it', async () => {
    await setup('server.process.gone', 'server');
    // sync.py ran 15 minutes from A − 70 and died at A − 55. The agent reports it at 0 for an
    // hour (GoneKeep), so nothing from A + 5; it starts again at A + 25.
    const labels = { host: 'app-1', unit: '', group: 'sync.py', by: 'script' };
    const start = A - 70 * MIN;
    await write(
      'watchlog_process_group_instances',
      labels,
      (t) => (t < start + 15 * MIN ? 1 : t < A + 5 * MIN ? 0 : t >= A + 25 * MIN ? 1 : NaN),
      [-70, 35],
    );
    // The server reports its units all along.
    await write(
      'watchlog_service_state',
      { host: 'app-1', unit: 'ssh.service', state: 'active', sub: 'running' },
      () => 1,
      [-70, 35],
    );
    const states = async () => (await alerts()).map((a) => [a.state, a.fingerprint]);
    await evaluate(-53, -50);
    expect(await states()).toEqual([['firing', 'group:app-1/sync.py']]);
    // The opening condition no longer holds from about A − 5: still open.
    await evaluate(-4, -1);
    expect(await states()).toEqual([['firing', 'group:app-1/sync.py']]);
    // The agent no longer reports the group: still open.
    await evaluate(12, 15);
    expect(await states()).toEqual([['firing', 'group:app-1/sync.py']]);
    // A process of the group again: resolved.
    await evaluate(26, 28);
    expect(await states()).toEqual([['resolved', 'group:app-1/sync.py']]);
  });

  it('server.process.gone: an open alert ends when its unit is stopped on purpose', async () => {
    await setup('server.process.gone', 'server');
    const labels = { host: 'app-1', unit: 'pm2-app.service', group: 'mailer', by: 'pm2' };
    await write(
      'watchlog_process_group_instances',
      labels,
      (t) => (t < A - 50 * MIN ? 1 : 0),
      [-70, 35],
    );
    // The unit runs until A + 10, then is stopped: the agent no longer lists it.
    await write(
      'watchlog_service_state',
      { host: 'app-1', unit: 'pm2-app.service', state: 'active', sub: 'running' },
      (t) => (t < A + 10 * MIN ? 1 : NaN),
      [-70, 35],
    );
    await write(
      'watchlog_service_state',
      { host: 'app-1', unit: 'ssh.service', state: 'active', sub: 'running' },
      () => 1,
      [-70, 35],
    );
    const states = async () => (await alerts()).map((a) => [a.state, a.fingerprint]);
    await evaluate(-48, -45);
    expect(await states()).toEqual([['firing', 'group:app-1/mailer']]);
    await evaluate(5, 8);
    expect(await states()).toEqual([['firing', 'group:app-1/mailer']]);
    await evaluate(14, 16);
    expect(await states()).toEqual([['resolved', 'group:app-1/mailer']]);
  });
});

// ADR-270: CPU throttling resolves below 12 %, about half its 25 % threshold, so throttling that
// hovers around 25 % is one alert while it stays busy. Recorded on a Kubernetes cluster: one
// container throttled 25–35 % with dips to 15–25 % fired 46 times in 14 days, 25 of them for
// less than 30 minutes; with the resolve level, 7, each one 85 minutes or longer.
describe('CPU throttling: the resolve level (ADR-270)', () => {
  // 30 % throttled, a dip to 18 % (below the threshold, above the resolve level) from 20 to
  // 27 min, 30 % again, idle (2 %) from 31 min.
  const hovering = (t: number) =>
    t < A + 20 * MIN ? 0.3 : t < A + 27 * MIN ? 0.18 : t < A + 31 * MIN ? 0.3 : 0.02;
  // 30 % for 10 minutes only (pending, never firing), then 18 % to the end.
  const short = (t: number) => (t < A + 10 * MIN ? 0.3 : 0.18);

  const cases = [
    {
      key: 'k8s.container.throttling',
      kind: 'kubernetes' as const,
      fingerprint: 'pod:wl-test/Deployment/web:nginx',
      series: async (share: (t: number) => number) => {
        const labels = {
          namespace: 'wl-test',
          workload_kind: 'Deployment',
          workload: 'web',
          container: 'nginx',
          pod: 'web-1',
        };
        await write(
          'watchlog_container_cpu_seconds_total',
          labels,
          counter(() => 0.5),
        );
        await write('watchlog_container_cpu_throttled_seconds_total', labels, counter(share));
      },
    },
    {
      key: 'docker.container.throttling',
      kind: 'server' as const,
      fingerprint: 'docker:host-1/web',
      series: async (share: (t: number) => number) => {
        await write(
          'watchlog_container_cpu_throttled_seconds_total',
          { host: 'host-1', container: 'web' },
          counter(share),
        );
      },
    },
    {
      key: 'server.unit.throttling',
      kind: 'server' as const,
      fingerprint: 'unit:host-1/web.service',
      series: async (share: (t: number) => number) => {
        await write(
          'watchlog_service_cpu_throttled_seconds_total',
          { host: 'host-1', unit: 'web.service' },
          counter(share),
        );
      },
    },
  ];

  it.each(cases)(
    '$key ($kind): a dip below 25 % but above 12 % keeps the firing alert open; idle resolves it',
    async ({ key, kind, fingerprint, series }) => {
      await setup(key, kind);
      await series(hovering);
      await evaluate(3, 17);
      expect((await alerts()).map((a) => a.state)).toEqual(['pending']);
      await evaluate(17.5, 19);
      expect((await alerts()).map((a) => [a.state, a.fingerprint])).toEqual([
        ['firing', fingerprint],
      ]);
      // The dip (18 %): still one firing alert, which a 25 % resolve level would have resolved.
      await evaluate(19.5, 30);
      expect((await alerts()).map((a) => a.state)).toEqual(['firing']);
      expect((await alerts())[0]!.details).toMatchObject({ threshold: 0.25, clear: 0.12 });
      // Idle from 31 min: resolved, and it was one alert all along.
      await evaluate(30.5, 35);
      expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
    },
  );

  it.each(cases)(
    '$key ($kind): the resolve level holds only a firing alert; 18 % never fires one',
    async ({ key, kind, series }) => {
      await setup(key, kind);
      await series(short);
      await evaluate(3, 35);
      const rows = await ctx.db.selectFrom('alert_states').select(['state', 'fired_at']).execute();
      expect(rows.every((r) => r.fired_at === null)).toBe(true);
    },
  );
});
