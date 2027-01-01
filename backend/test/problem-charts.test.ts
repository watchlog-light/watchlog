// SPDX-License-Identifier: AGPL-3.0-only
// Each problem's one chart (ADR-334): which of the four kinds every rule gets, the window, and
// the charts themselves from generated series on a Kubernetes cluster and a Server fleet
// (services, process groups and containers), Uptime monitors, jobs and certificates. The clock is
// given; nothing waits.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/index.js';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import { alertChart } from '../src/modules/alerts/alert-chart.js';
import { DEFAULT_RULES } from '../src/modules/alerts/rules.js';
import { alertDefaultByKey } from '../src/modules/integrations/alert-defaults.js';
import { UPTIME_RULES } from '../src/modules/uptime/alerts.js';
import {
  CHART_IDS_MAX,
  chartKind,
  FINDING_RULE,
  parseItemId,
  problemCharts,
  problemWindow,
  thin,
  type LineChart,
  type ProblemChart,
  type StripChart,
} from '../src/modules/overview/charts.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { createOrgCluster, insertRule } from './support/alerts.js';
import { encode, type TestSeries } from './support/remote-write.js';

const H = 3600;

describe('the kind of chart', () => {
  it('of every default rule', () => {
    const kinds = Object.fromEntries(
      [...DEFAULT_RULES, ...UPTIME_RULES].map((r) => [r.key, chartKind(r.key, !!r.metrics)]),
    );
    expect(kinds).toEqual({
      'k8s.pod.crashloop': 'strip',
      'k8s.container.oomkilled': 'strip',
      'k8s.pod.pending': 'strip',
      'k8s.pod.imagepull': 'strip',
      'k8s.node.notready': 'strip',
      'k8s.node.pressure': 'strip',
      'k8s.deployment.unavailable': 'strip',
      'docker.container.unhealthy': 'strip',
      'docker.container.restarts': 'strip',
      'server.unit.failed': 'strip',
      'server.unit.crashloop': 'strip',
      'server.unit.oom': 'strip',
      'server.process.crashloop': 'strip',
      'server.process.oom': 'strip',
      'server.process.gone': 'strip',
      'agent.not_reporting': 'strip',
      'watchlog.ingest.failing': 'strip',
      'uptime.down': 'strip',
      'network.connections.failed': 'line',
      'node.cpu.high': 'line',
      'node.disk.usage': 'line',
      'node.inodes.usage': 'line',
      'node.conntrack.usage': 'line',
      'node.disk.readonly': 'strip',
      'node.clock.wrong': null,
      'security.break_in': null,
      'k8s.pvc.usage': 'line',
      'k8s.container.throttling': 'line',
      'docker.container.throttling': 'line',
      'server.unit.memory': 'line',
      'server.unit.throttling': 'line',
      'server.memory.high': 'line',
      'uptime.slow': 'line',
      'job.failed': 'runs',
      'job.missed': 'runs',
      'job.slow': 'runs',
      'cert.expiring': 'validity',
      'cert.problem': 'validity',
      'uptime.cert_expiring': 'validity',
      'egress.new_destination': null,
      'egress.raw_ip': null,
      'egress.shut_open': null,
      'egress.large_upload_new': null,
    });
  });
  it('of a service rule, an unusual metric, a rule of the user’s own and one without data', () => {
    expect(chartKind('unreachable', true)).toBe('strip');
    expect(chartKind('redis_memory_high', true)).toBe('line');
    expect(chartKind('nginx_certificate_expiring', true)).toBe('validity');
    expect(chartKind('anomaly.unusual', false)).toBe('line');
    expect(chartKind(null, true)).toBe('line');
    expect(chartKind(null, false)).toBeNull();
  });
  it('an application’s finding reads the metric of a rule that exists', () => {
    for (const [code, key] of Object.entries(FINDING_RULE))
      expect(alertDefaultByKey(key), code).toBeDefined();
  });
});

describe('the window, the ids and the points', () => {
  const now = 1_000_000;
  it('is the last hour for a problem that began in it, else the last 24 hours', () => {
    expect(problemWindow(now, true, null)).toEqual({ from: now - H, to: now });
    expect(problemWindow(now, false, null)).toEqual({ from: now - 24 * H, to: now });
  });
  it('of a solved one: the last hour or day it is in, else the day around it', () => {
    const at = (started: number, ended: number) =>
      problemWindow(now, false, { started: now - started, ended: now - ended });
    expect(at(1800, 600)).toEqual({ from: now - H, to: now });
    expect(at(6 * H, 5 * H)).toEqual({ from: now - 24 * H, to: now });
    expect(at(90 * H, 80 * H)).toEqual({ from: now - 103 * H, to: now - 79 * H });
  });
  it('reads every item id, and nothing else', () => {
    const id = newId();
    expect(parseItemId(`alert:${id}`)).toEqual({ alert: id });
    expect(parseItemId('object:Pod:shop/web')).toEqual({ kind: 'Pod', where: 'shop', name: 'web' });
    expect(parseItemId('object:Node:/w1')).toEqual({ kind: 'Node', where: '', name: 'w1' });
    expect(parseItemId(`object:Monitor:${id}`)).toEqual({ kind: 'Monitor', where: '', name: id });
    expect(parseItemId('nonsense')).toBeNull();
  });
  it('thins a line to the worst value of each piece, so a peak stays', () => {
    const points = Array.from(
      { length: 1000 },
      (_, i) => [i, i === 503 ? 99 : 1] as [number, number],
    );
    const high = thin(points, '>', 100);
    expect(high).toHaveLength(100);
    expect(Math.max(...high.map(([, v]) => v!))).toBe(99);
    expect(Math.max(...thin(points, '<', 100).map(([, v]) => v!))).toBe(1);
  });
});

// ------------------------------------------------------------------------------ with series

const RUN = `pcharts-${Date.now()}`;
const vm = new VictoriaQueryClient(TEST_VM_URL);
const NOW = Math.floor(Date.now() / 60_000) * 60_000;
const T = (min: number) => NOW + min * 60_000;
const sec = (min: number) => T(min) / 1000;

let ctx: TestContext;
let db: Database;
beforeEach(async () => {
  ctx = await createTestContext();
  db = ctx.db;
});
afterEach(() => closeTestContext(ctx));
afterAll(() =>
  fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  ),
);

const CRON = 'c'.repeat(16);
const NIGHTLY = 'a'.repeat(16);
type Org = { orgId: string; clusterId: string };

/** A series sampled every 15 s over the last 70 minutes; null skips a sample. */
function gen(name: string, labels: Record<string, string>, value: (min: number) => number | null) {
  const out: TestSeries[] = [];
  for (let t = T(-70); t <= T(0); t += 15_000) {
    const v = value((t - NOW) / 60_000);
    if (v !== null)
      out.push({ labels: { __name__: name, run: RUN, ...labels }, value: v, timestampMs: t });
  }
  return out;
}
async function write(scope: string, series: TestSeries[]) {
  await vm.write(authorisedScope(scope), encode(series));
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}
async function alertOf(
  o: { orgId: string; clusterId: string | null },
  ruleKey: string | null,
  labels: Record<string, string>,
  over: { details?: object; rule?: object; resolvedMin?: number } = {},
) {
  const rule = await insertRule(db, o.orgId, {
    rule_key: ruleKey,
    name: ruleKey ?? 'Own rule',
    ...(over.rule as object),
  });
  const id = newId();
  await db
    .insertInto('alert_states')
    .values({
      id,
      org_id: o.orgId,
      rule_id: rule,
      cluster_id: o.clusterId,
      fingerprint: newId(),
      severity: 'warning',
      state: over.resolvedMin === undefined ? 'firing' : 'resolved',
      labels: JSON.stringify(labels),
      details: JSON.stringify(over.details ?? {}),
      started_at: new Date(T(-30)),
      fired_at: new Date(T(-30)),
      resolved_at: over.resolvedMin === undefined ? null : new Date(T(over.resolvedMin)),
    } as never)
    .execute();
  return `alert:${id}`;
}
async function chartsOf(
  o: Org | { orgId: string; clusterId: null },
  kind: 'kubernetes' | 'server',
  ids: string[],
) {
  const errors: Error[] = [];
  const charts = await problemCharts({
    db,
    victoria: vm,
    orgId: o.orgId,
    cluster: o.clusterId ? { id: o.clusterId, kind } : null,
    ids,
    recent: new Set(ids),
    now: NOW,
    warn: (e) => errors.push(e),
  });
  expect(errors).toEqual([]);
  return charts;
}
/** The minutes a strip is off, to the nearest minute. */
const offFor = (c: ProblemChart | null | undefined) =>
  Math.round(
    (c as StripChart).segments.filter((s) => !s.on).reduce((n, s) => n + s.to - s.from, 0) / 60,
  );

describe('on a Kubernetes cluster', () => {
  it('a crash loop: off while it waits, and every restart, however short', async () => {
    const o = await createOrgCluster(db);
    const pod = { namespace: 'shop', workload: 'api', workload_kind: 'Deployment', pod: 'api-1' };
    await write(o.clusterId, [
      ...gen('watchlog_kube_pod_status_phase', { ...pod, phase: 'Running' }, () => 1),
      ...gen(
        'watchlog_kube_pod_container_status_waiting_reason',
        { ...pod, container: 'main', reason: 'CrashLoopBackOff' },
        (m) => (m >= -30 && m < -20 ? 1 : null),
      ),
      ...gen('watchlog_kube_pod_container_restarts_total', { ...pod, container: 'main' }, (m) =>
        m < -30 ? 0 : m < -10 ? 1 : 2,
      ),
    ]);
    const firing = await alertOf(o, 'k8s.pod.crashloop', pod, { details: { pods: ['api-1'] } });
    const charts = await chartsOf(o, 'kubernetes', [firing, 'object:Pod:shop/api']);
    const c = charts[firing] as StripChart;
    expect(c).toMatchObject({ kind: 'strip', words: 'running', from: sec(-60), to: sec(0) });
    expect(offFor(c)).toBeGreaterThanOrEqual(9);
    expect(offFor(c)).toBeLessThanOrEqual(11);
    // The second restart came back at once: no gap to see, but it is there.
    expect(c.crashes).toHaveLength(2);
    // The pod without an alert draws the same.
    expect(charts['object:Pod:shop/api']).toEqual(c);
  });

  it('a deployment short of replicas, and a node that is not ready', async () => {
    const o = await createOrgCluster(db);
    const d = { namespace: 'shop', workload: 'web' };
    await write(o.clusterId, [
      ...gen('watchlog_kube_deployment_replicas', { ...d, state: 'desired' }, () => 3),
      ...gen('watchlog_kube_deployment_replicas', { ...d, state: 'ready' }, (m) =>
        m < -15 ? 3 : 1,
      ),
      ...gen(
        'watchlog_kube_node_condition',
        { node: 'w1', condition: 'Ready', status: 'true' },
        (m) => (m < -20 ? 1 : null),
      ),
      ...gen(
        'watchlog_kube_node_condition',
        { node: 'w1', condition: 'Ready', status: 'unknown' },
        (m) => (m >= -20 ? 1 : null),
      ),
    ]);
    const short = await alertOf(o, 'k8s.deployment.unavailable', d);
    const charts = await chartsOf(o, 'kubernetes', [short, 'object:Node:/w1']);
    expect(charts[short]).toMatchObject({ kind: 'strip', words: 'ready' });
    expect(offFor(charts[short])).toBe(15);
    expect(charts['object:Node:/w1']).toMatchObject({ kind: 'strip', words: 'node_ready' });
    expect(offFor(charts['object:Node:/w1'])).toBeGreaterThanOrEqual(19);
  });

  it('a disk that turned read-only: off since then, also after its first hour', async () => {
    const at = { node: 'w1', mount: '/data' };
    const chart = async (value: (min: number) => number) => {
      const o = await createOrgCluster(db);
      await write(o.clusterId, gen('watchlog_node_filesystem_readonly', at, value));
      const id = await alertOf(o, 'node.disk.readonly', at);
      return (await chartsOf(o, 'kubernetes', [id]))[id];
    };
    const turned = await chart((m) => (m < -15 ? 0 : 1));
    expect(turned).toMatchObject({ kind: 'strip', words: 'writable' });
    expect(offFor(turned)).toBeGreaterThanOrEqual(14);
    expect(offFor(turned)).toBeLessThanOrEqual(16);
    // The catalog says 0.5 by then.
    expect(offFor(await chart(() => 1))).toBeGreaterThanOrEqual(59);
  });

  it('a cron job of the cluster: a block per run', async () => {
    const o = await createOrgCluster(db);
    await jobOf(o, '', CRON, 'failed', 0, ['success', 'failed']);
    const c = await chartsOf(o, 'kubernetes', [`object:Job:/${CRON}`]);
    expect(c[`object:Job:/${CRON}`]).toMatchObject({
      kind: 'runs',
      runs: [{ result: 'worked' }, { result: 'failed' }],
    });
  });
});

async function jobOf(
  o: Org,
  node: string,
  id: string,
  state: string,
  missed: number,
  runs: string[],
) {
  await db
    .insertInto('scheduled_jobs')
    .values({
      org_id: o.orgId,
      cluster_id: o.clusterId,
      node,
      job_id: id,
      kind: node ? 'timer' : 'cronjob',
      name: id,
      state,
      missed_runs: missed,
      enabled: true,
      every_sec: 3600,
    } as never)
    .execute();
  await db
    .insertInto('job_runs')
    .values(
      runs.map((result, i) => ({
        org_id: o.orgId,
        cluster_id: o.clusterId,
        node,
        job_id: id,
        started_at: new Date(T(-60 * (runs.length - i))),
        result,
      })) as never,
    )
    .execute();
}

describe('on a Server fleet', () => {
  it('a service, a process group and a container, each a strip', async () => {
    const o = await createOrgCluster(db, 'server');
    const unit = { host: 'web-1', unit: 'pay.service' };
    const group = { host: 'web-1', group: 'worker' };
    const box = { host: 'web-1', container: 'cart' };
    await write(o.clusterId, [
      ...gen('watchlog_service_state', { ...unit, state: 'active', sub: 'running' }, (m) =>
        m < -10 ? 1 : null,
      ),
      ...gen('watchlog_service_state', { ...unit, state: 'failed', sub: 'failed' }, (m) =>
        m >= -10 ? 1 : null,
      ),
      ...gen('watchlog_process_group_instances', group, (m) => (m < -20 ? 2 : 0)),
      ...gen('watchlog_container_state', { ...box, state: 'running' }, () => 1),
      ...gen('watchlog_container_restarts_total', box, (m) => (m < -5 ? 0 : 1)),
      ...gen('watchlog_container_health', { ...box, status: 'healthy' }, (m) =>
        m < -25 ? 1 : null,
      ),
      ...gen('watchlog_container_health', { ...box, status: 'unhealthy' }, (m) =>
        m >= -25 ? 1 : null,
      ),
    ]);
    const failed = await alertOf(o, 'server.unit.failed', { node: 'web-1', unit: 'pay.service' });
    const gone = await alertOf(o, 'server.process.gone', { node: 'web-1', group: 'worker' });
    const sick = await alertOf(o, 'docker.container.unhealthy', {
      node: 'web-1',
      container: 'cart',
    });
    const restarting = 'object:Container:web-1/cart';
    const c = await chartsOf(o, 'server', [failed, gone, sick, restarting]);
    expect(offFor(c[failed])).toBeGreaterThanOrEqual(9);
    expect(offFor(c[failed])).toBeLessThanOrEqual(11);
    expect(offFor(c[gone])).toBe(20);
    expect(c[sick]).toMatchObject({ kind: 'strip', words: 'healthy' });
    expect(offFor(c[sick])).toBeGreaterThanOrEqual(24);
    // It runs, and restarted once in between: a crash of a few seconds is still told.
    expect(c[restarting]).toMatchObject({ kind: 'strip', words: 'running' });
    expect((c[restarting] as StripChart).crashes).toHaveLength(1);
  });

  it('a threshold rule: its line, past which value it is wrong, and the threshold', async () => {
    const o = await createOrgCluster(db, 'server');
    await write(o.clusterId, [
      ...gen('watchlog_node_memory_bytes', { host: 'db-1', state: 'total' }, () => 100),
      ...gen('watchlog_node_memory_bytes', { host: 'db-1', state: 'available' }, (m) =>
        m < -10 ? 50 : 4,
      ),
    ]);
    const id = await alertOf(
      o,
      'server.memory.high',
      { node: 'db-1' },
      { rule: { condition: JSON.stringify({ op: '>', value: 0.9 }) } },
    );
    const c = (await chartsOf(o, 'server', [id]))[id] as LineChart;
    expect(c).toMatchObject({
      kind: 'line',
      metric: 'host.memory.utilization',
      unit: 'ratio',
      bad: { op: '>', value: 0.9 },
      limit: 0.9,
    });
    expect(c.points.length).toBeLessThanOrEqual(240);
    expect(c.points.at(-1)![1]).toBeCloseTo(0.96);
    expect(c.points[5]![1]).toBeCloseTo(0.5);
  });

  it('a job that did not run, a certificate’s life, and nothing for a question', async () => {
    const o = await createOrgCluster(db, 'server');
    await jobOf(o, 'web-1', NIGHTLY, 'missed', 2, ['success', 'success', 'unknown']);
    await db
      .insertInto('certificates')
      .values({
        org_id: o.orgId,
        cluster_id: o.clusterId,
        node: 'web-1',
        cert_id: 'c'.repeat(16),
        fingerprint: 'f'.repeat(64),
        names: ['shop.example'],
        not_before: new Date(T(-80 * 1440)),
        not_after: new Date(T(10 * 1440)),
        chain: 'complete',
        endpoints: '[]',
      } as never)
      .execute();
    const asked = await alertOf(o, 'egress.raw_ip', { node: 'web-1', destination: '8.8.8.0/24' });
    const ids = [
      `object:Job:web-1/${NIGHTLY}`,
      `object:Certificate:web-1/${'c'.repeat(16)}`,
      asked,
      'object:Node:/x',
    ];
    const c = await chartsOf(o, 'server', ids);
    // The unknown run is left out; the two that never started close the row.
    expect((c[ids[0]!] as { runs: { result: string }[] }).runs.map((r) => r.result)).toEqual([
      'worked',
      'worked',
      'missed',
      'missed',
    ]);
    expect(c[ids[1]!]).toEqual({
      kind: 'validity',
      from: sec(-80 * 1440),
      to: sec(10 * 1440),
      now: sec(0),
    });
    expect(c[asked]).toBeNull();
    // Nothing stored for it: no chart, not an empty one.
    expect(c[ids[3]!]).toBeNull();
  });

  it('an application’s rule: that application only, on the page and on the alert', async () => {
    const o = await createOrgCluster(db, 'server');
    const app = async (type: string, name: string, target: object) => {
      const id = newId();
      await db
        .insertInto('integrations')
        .values({
          id,
          org_id: o.orgId,
          cluster_id: o.clusterId,
          type,
          name,
          target: JSON.stringify(target),
        } as never)
        .execute();
      return id;
    };
    const busy = await app('redis', 'web-1/cache', { host: 'web-1', port: 6379 });
    const calm = await app('redis', 'web-1/sessions', { host: 'web-1', port: 6380 });
    const nginx = await app('nginx', 'web-1/nginx.service', {
      kind: 'native',
      host: 'web-1',
      source: 'service',
      workload: 'nginx.service',
      port: 80,
    });
    const of = (service: string) => ({ service, service_type: 'redis' });
    const nginxLabels = { host: 'web-1', workload_kind: 'Service', workload: 'nginx.service' };
    await write(o.clusterId, [
      ...gen('watchlog_redis_evicted_keys_total', of(busy), (m) => (m + 70) * 60 * 50),
      ...gen('watchlog_redis_evicted_keys_total', of(calm), (m) => (m + 70) * 60 * 2),
      ...gen(
        'watchlog_nginx_requests_total',
        { ...nginxLabels, code: '200' },
        (m) => (m + 70) * 90,
      ),
      ...gen(
        'watchlog_nginx_requests_total',
        { ...nginxLabels, code: '502' },
        (m) => (m + 70) * 10,
      ),
    ]);
    const rule = (metric: string, value: number) => ({
      rule: { type: 'threshold', metric, condition: JSON.stringify({ op: '>', value }) },
    });
    const evicting = await alertOf(
      o,
      null,
      { service: calm, service_name: 'web-1/sessions', service_type: 'redis' },
      rule('redis.evicted.rate', 0),
    );
    const errors = await alertOf(
      o,
      null,
      { service: nginx, service_name: 'web-1/nginx.service', service_type: 'nginx' },
      rule('nginx.5xx.ratio', 0.05),
    );
    const c = await chartsOf(o, 'server', [evicting, errors]);
    // The calm one's own rate, not the busiest Redis of the fleet.
    expect((c[evicting] as LineChart).points.at(-1)![1]).toBeCloseTo(2, 0);
    // Nginx's series name its unit, not its id: they are found all the same.
    expect((c[errors] as LineChart).points.at(-1)![1]).toBeCloseTo(0.1, 1);
    const page = async (id: string) =>
      (await alertChart({ db, victoria: vm }, o.orgId, id.slice('alert:'.length), { now: NOW }))!
        .panels[0]!;
    expect((await page(evicting)).lines).toHaveLength(1);
    expect((await page(evicting)).lines[0]!.points.at(-1)![1]).toBeCloseTo(2, 0);
    expect((await page(errors)).lines).toHaveLength(1);
  });

  it('an application’s finding: the number behind it; a finding without one draws nothing', async () => {
    const o = await createOrgCluster(db, 'server');
    const c = await chartsOf(o, 'server', [
      'object:Application:a1@no_auth',
      'object:Application:a1@evicting',
    ]);
    expect(Object.values(c)).toEqual([null, null]);
  });
});

describe('an Uptime monitor', () => {
  it('down: its checks as a strip; slow: its response times against the usual', async () => {
    const o = await createOrgCluster(db, 'server');
    const id = newId();
    await db
      .insertInto('uptime_monitors')
      .values({
        id,
        org_id: o.orgId,
        name: 'Shop',
        kind: 'http',
        target: 'https://shop.example/',
        host: 'shop.example',
        interval_s: 60,
        checker: 'cloud',
        state: 'down',
      } as never)
      .execute();
    const each = (f: (m: number) => number) => (m: number) => (Number.isInteger(m) ? f(m) : null);
    await write(o.orgId, [
      ...gen(
        'watchlog_uptime_up',
        { monitor_id: id },
        each((m) => (m > -12 ? 0 : 1)),
      ),
      ...gen(
        'watchlog_uptime_response_no_dns_ms',
        { monitor_id: id },
        each((m) => (m > -5 ? 900 : 80)),
      ),
    ]);
    const own = { orgId: o.orgId, clusterId: null };
    const slow = await alertOf(own, 'uptime.slow', { monitor_id: id, monitor: 'Shop' });
    const down = `object:Monitor:${id}`;
    const c = await chartsOf(own, 'server', [down, slow]);
    expect(c[down]).toMatchObject({ kind: 'strip', words: 'up' });
    expect(offFor(c[down])).toBe(12);
    expect(c[slow]).toMatchObject({ kind: 'line', unit: 'milliseconds', limit: null });
    expect((c[slow] as LineChart).points.at(-1)![1]).toBe(900);
  });
});

describe('GET /problems/charts', () => {
  const get = (url: string, cookie?: string) =>
    ctx.app.inject({
      method: 'GET',
      url: `/api/v1/problems/charts?${url}`,
      ...(cookie ? { cookies: { wl_session: cookie } } : {}),
    });
  it('answers for the caller’s own clusters and alerts only', async () => {
    const cookie = await setupAdmin(ctx.app);
    const org = await db.selectFrom('orgs').select('id').executeTakeFirstOrThrow();
    const mine = newId();
    await db
      .insertInto('clusters')
      .values({ id: mine, org_id: org.id, name: 'mine', kind: 'server' })
      .execute();
    const other = await createOrgCluster(db, 'server', 'theirs');
    await jobOf(other, 'web-1', NIGHTLY, 'failed', 0, ['failed']);
    const theirs = await alertOf(
      other,
      'job.failed',
      { node: 'web-1' },
      { details: { jobId: NIGHTLY } },
    );

    expect((await get('ids=x')).statusCode).toBe(401);
    expect((await get(`cluster=${other.clusterId}&ids=${theirs}`, cookie)).statusCode).toBe(404);
    // Another org's alert id under one's own cluster, or without one: nothing to draw.
    for (const url of [`cluster=${mine}&ids=${theirs}`, `ids=${theirs}`]) {
      const res = await get(url, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ charts: { [theirs]: null } });
    }
    const many = Array.from({ length: CHART_IDS_MAX + 1 }, (_, i) => `object:Node:/n${i}`);
    expect((await get(`cluster=${mine}&ids=${many.join(',')}`, cookie)).statusCode).toBe(400);
  });

  it('sends each of the four kinds, a gap in a line included', async () => {
    const cookie = await setupAdmin(ctx.app);
    const org = await db.selectFrom('orgs').select('id').executeTakeFirstOrThrow();
    const o = { orgId: org.id, clusterId: newId() };
    await db
      .insertInto('clusters')
      .values({ id: o.clusterId, org_id: org.id, name: 'mine', kind: 'server' })
      .execute();
    const gap = (v: number) => (m: number) => (m > -40 && m < -20 ? null : v);
    await write(o.clusterId, [
      ...gen('watchlog_node_memory_bytes', { host: 'db-1', state: 'total' }, gap(100)),
      ...gen('watchlog_node_memory_bytes', { host: 'db-1', state: 'available' }, gap(4)),
      ...gen(
        'watchlog_service_state',
        { host: 'db-1', unit: 'pay.service', state: 'active' },
        () => 1,
      ),
    ]);
    await jobOf(o, 'db-1', NIGHTLY, 'failed', 0, ['success', 'failed']);
    await db
      .insertInto('certificates')
      .values({
        org_id: o.orgId,
        cluster_id: o.clusterId,
        node: 'db-1',
        cert_id: 'c'.repeat(16),
        fingerprint: 'f'.repeat(64),
        names: ['shop.example'],
        not_before: new Date(T(-80 * 1440)),
        not_after: new Date(T(10 * 1440)),
        chain: 'complete',
        endpoints: '[]',
      } as never)
      .execute();
    const line = await alertOf(o, 'server.memory.high', { node: 'db-1' });
    const strip = await alertOf(o, 'server.unit.failed', { node: 'db-1', unit: 'pay.service' });
    const runs = `object:Job:db-1/${NIGHTLY}`;
    const life = `object:Certificate:db-1/${'c'.repeat(16)}`;
    const ids = [line, strip, runs, life];
    const res = await get(
      `cluster=${o.clusterId}&ids=${ids.join(',')}&recent=${ids.join(',')}`,
      cookie,
    );
    expect(res.statusCode, res.body).toBe(200);
    const { charts } = res.json() as { charts: Record<string, ProblemChart> };
    expect(ids.map((id) => charts[id]?.kind)).toEqual(['line', 'strip', 'runs', 'validity']);
    const points = (charts[line] as LineChart).points;
    expect(points.some(([, v]) => v === null)).toBe(true);
    expect(points.findLast(([, v]) => v !== null)![1]).toBeCloseTo(0.96);
  });
});
