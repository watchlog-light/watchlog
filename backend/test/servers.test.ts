// SPDX-License-Identifier: AGPL-3.0-only
// Server fleets' pages (ADR-207): the servers, a server with its workloads of the three
// sources, and one workload with its last hour of exits, on series shaped as the 0.9 agent
// sends them (measured on Ubuntu 24.04 and Rocky 9 in slice 1) and a container snapshot.
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { serverCause } from '../src/modules/servers/cause.js';
import { insertRule } from './support/alerts.js';
import { mcpClient } from './support/mcp.js';
import { crashLoopSince } from '../src/modules/servers/routes.js';
import {
  assembleWorkloads,
  isSystemUnit,
  parseWorkloadId,
} from '../src/modules/servers/workloads.js';
import {
  closeTestContext,
  createTestContext,
  setupAdmin,
  TEST_VM_URL,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = `srv-${Date.now()}`;
const HOST = 'app-1';

afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});

describe('workload assembly', () => {
  const s = (labels: Record<string, string>, v: number) => ({
    labels,
    points: [[0, v]] as [number, number][],
  });
  const empty = {
    serviceState: [],
    serviceCpu: [],
    serviceMemory: [],
    serviceMemoryLimit: [],
    serviceRestarts10m: [],
    serviceRestarts24h: [],
    serviceFailedExits10m: [],
    serviceOom10m: [],
    serviceLastExit: [],
    groupInstances: [],
    groupCpu: [],
    groupMemory: [],
    groupFailedExits10m: [],
    groupRestarts24h: [],
    groupOom10m: [],
    listen: [],
    containerCpu: [],
    containerRestarts24h: [],
  };

  it("hides WatchLog's own by unit and binary or image, never a foreign process named watchlog-agent", () => {
    const by = assembleWorkloads(
      {
        ...empty,
        serviceState: [
          s({ host: HOST, unit: 'watchlog-agent.service', state: 'active', sub: 'running' }, 1),
          s({ host: HOST, unit: 'php8.2-fpm.service', state: 'active', sub: 'running' }, 1),
        ],
        serviceExe: [
          s({ host: HOST, unit: 'watchlog-agent.service', exe: 'watchlog-agent', own: 'true' }, 1),
          s({ host: HOST, unit: 'php8.2-fpm.service', exe: 'php-fpm8.2' }, 1),
        ],
        groupInstances: [
          // Another product's agent (the owner's v1, on :3774) under pm2 or by hand.
          s({ host: HOST, unit: '', group: 'watchlog-agent', by: 'exe', exe: 'watchlog-agent' }, 1),
          s({ host: HOST, unit: '', group: 'bash', by: 'exe', exe: 'bash' }, 2),
          s(
            { host: HOST, unit: 'containerd.service', group: 'containerd-shim-runc-v2', by: 'exe' },
            3,
          ),
        ],
      },
      [
        {
          node: HOST,
          name: 'watchlog-agent',
          status: { state: 'running' },
          memoryBytes: 1,
          memoryLimitBytes: null,
          ports: [],
          compose: null,
          image: 'ghcr.io/watchlog-light/agent:0.6.0',
        },
        {
          node: HOST,
          name: 'watchlog-agent-v1',
          status: { state: 'running' },
          memoryBytes: 1,
          memoryLimitBytes: null,
          ports: [],
          compose: null,
          image: 'example/watchlog-agent:1.2',
        },
      ],
    ).get(HOST)!;
    const sys = (id: string) => by.find((w) => w.id === id)?.system;
    expect(sys('service:watchlog-agent.service')).toBe(true);
    expect(sys('service:php8.2-fpm.service')).toBe(false);
    expect(sys('process:watchlog-agent')).toBe(false);
    expect(sys('process:bash')).toBe(true);
    expect(sys('process:containerd-shim-runc-v2')).toBe(true);
    expect(sys('container:watchlog-agent')).toBe(true);
    expect(sys('container:watchlog-agent-v1')).toBe(false);
    expect(by.find((w) => w.id === 'service:php8.2-fpm.service')?.runs).toBe('php-fpm8.2');
    expect(by.find((w) => w.id === 'container:watchlog-agent')?.runs).toBe('agent:0.6.0');
  });

  it('drops a group 10 minutes after its last process, and calls a recent one gone', () => {
    const by =
      assembleWorkloads(
        {
          ...empty,
          groupInstances: [
            s({ host: HOST, unit: '', group: 'backup.sh', by: 'script' }, 0),
            s({ host: HOST, unit: '', group: 'report.py', by: 'script' }, 0),
          ],
          groupRecent: [
            s({ host: HOST, group: 'backup.sh' }, 0),
            s({ host: HOST, group: 'report.py' }, 1),
          ],
        },
        [],
      ).get(HOST) ?? [];
    expect(by.map((w) => w.id)).toEqual(['process:report.py']);
    expect(by[0]!.problem?.kind).toBe('gone');
  });

  // The demo's catalog.js: three units of one script, 160 MB in all, were "168 % of the limit"
  // of the first one's 96 MiB.
  it('a script that runs in several units has no one unit limit; in one, that unit has it', () => {
    const units = (n: number) =>
      ['catalog@1.service', 'catalog@2.service', 'catalog@3.service'].slice(0, n);
    const of = (n: number) =>
      assembleWorkloads(
        {
          ...empty,
          serviceState: units(n).map((unit) =>
            s({ host: HOST, unit, state: 'active', sub: 'running' }, 1),
          ),
          serviceMemoryLimit: units(n).map((unit) => s({ host: HOST, unit }, 100e6)),
          groupInstances: units(n).map((unit) =>
            s({ host: HOST, unit, group: 'catalog.js', by: 'script', exe: 'node' }, 1),
          ),
          groupMemory: [s({ host: HOST, group: 'catalog.js' }, n * 55e6)],
        },
        [],
      )
        .get(HOST)!
        .find((w) => w.id === 'process:catalog.js')!;
    expect(of(3)).toMatchObject({ instances: 3, memoryLimitBytes: null, problem: null });
    expect(of(1)).toMatchObject({ instances: 1, memoryLimitBytes: 100e6, problem: null });
  });

  it('a service that just failed is failed, not what it was a minute ago', () => {
    const unit = { host: HOST, unit: 'mailer.service' };
    const by = assembleWorkloads(
      {
        ...empty,
        serviceState: [
          s({ ...unit, state: 'activating', sub: 'start' }, 1_798_000_000),
          s({ ...unit, state: 'failed', sub: 'failed' }, 1_798_000_015),
        ],
      },
      [],
    ).get(HOST)!;
    expect(by.map((w) => [w.state, w.problem?.kind])).toEqual([['failed', 'failed']]);
  });

  it("nests pm2's apps under pm2 outside systemd, under their unit inside it", () => {
    const by = assembleWorkloads(
      {
        ...empty,
        serviceState: [
          s({ host: HOST, unit: 'pm2-root.service', state: 'active', sub: 'running' }, 1),
        ],
        groupInstances: [
          s({ host: HOST, unit: '', group: 'pm2', by: 'pm2' }, 1),
          s({ host: HOST, unit: '', group: 'activity2', by: 'pm2' }, 1),
          s({ host: HOST, unit: 'user@0.service', group: 'teleboost', by: 'pm2' }, 1),
          s({ host: HOST, unit: 'pm2-root.service', group: 'api', by: 'pm2' }, 1),
        ],
      },
      [],
    ).get(HOST)!;
    const parent = (id: string) => by.find((w) => w.id === id)?.parent;
    expect(parent('process:activity2')).toBe('process:pm2');
    expect(parent('process:teleboost')).toBe('process:pm2');
    expect(by.find((w) => w.id === 'process:teleboost')?.unit).toBeNull();
    expect(parent('process:api')).toBe('service:pm2-root.service');
    expect(parent('process:pm2')).toBeNull();
  });

  it('counts restarts in 24 h, 0 when there were none (never null)', () => {
    const by = assembleWorkloads(
      {
        ...empty,
        serviceState: [
          s({ host: HOST, unit: 'orders.service', state: 'active', sub: 'running' }, 1),
          s({ host: HOST, unit: 'nginx.service', state: 'active', sub: 'running' }, 1),
        ],
        serviceRestarts24h: [s({ host: HOST, unit: 'orders.service' }, 4.2)],
        groupInstances: [
          s({ host: HOST, unit: 'pm2-app.service', group: 'api', by: 'pm2' }, 2),
          s({ host: HOST, unit: '', group: 'sync.py', by: 'script' }, 1),
        ],
        groupRestarts24h: [s({ host: HOST, group: 'api' }, 3)],
      },
      [],
    ).get(HOST)!;
    const r = (id: string) => by.find((w) => w.id === id)?.restarts24h;
    expect(r('service:orders.service')).toBe(4);
    expect(r('service:nginx.service')).toBe(0);
    expect(r('process:api')).toBe(3);
    expect(r('process:sync.py')).toBe(0);
  });

  it('names the three sources, their problems and ports, problems first', () => {
    const by = assembleWorkloads(
      {
        ...empty,
        serviceState: [
          s({ host: HOST, unit: 'nginx.service', state: 'active', sub: 'running' }, 1),
          s({ host: HOST, unit: 'billing.service', state: 'failed', sub: 'failed' }, 1),
          s({ host: HOST, unit: 'ssh.service', state: 'active', sub: 'running' }, 1),
        ],
        serviceLastExit: [s({ host: HOST, unit: 'billing.service' }, 3)],
        groupInstances: [
          s({ host: HOST, unit: 'pm2-app.service', group: 'api', by: 'pm2' }, 4),
          s({ host: HOST, unit: '', group: 'billing.jar', by: 'java' }, 1),
        ],
        groupFailedExits10m: [s({ host: HOST, group: 'api' }, 5)],
        listen: [
          s({ host: HOST, source: 'service', workload: 'nginx.service', port: '443' }, 1),
          s({ host: HOST, source: 'service', workload: 'nginx.service', port: '80' }, 1),
          s({ host: HOST, source: 'process', workload: 'api', port: '3000' }, 1),
        ],
      },
      [
        {
          node: HOST,
          name: 'redis',
          status: { state: 'running', health: 'healthy' },
          memoryBytes: 1,
          memoryLimitBytes: null,
          ports: [6379],
          compose: 'app',
        },
      ],
    );
    const list = by.get(HOST)!;
    expect(
      list
        .map((w) => w.id)
        .slice(0, 2)
        .sort(),
    ).toEqual(['process:api', 'service:billing.service']);
    const get = (id: string) => list.find((w) => w.id === id)!;
    expect(get('service:billing.service').problem).toEqual({
      kind: 'failed',
      severity: 'critical',
      code: 3,
    });
    expect(get('process:api')).toMatchObject({
      unit: 'pm2-app.service',
      note: 'pm2',
      instances: 4,
      ports: [3000],
      problem: { kind: 'crash_looping' },
    });
    expect(get('service:nginx.service')).toMatchObject({
      state: 'active · running',
      ports: [80, 443],
    });
    expect(get('process:billing.jar').unit).toBeNull();
    expect(get('container:redis')).toMatchObject({
      note: 'compose:app',
      state: 'running · healthy',
      problem: null,
    });
    expect(get('service:ssh.service').system).toBe(true);
    expect(get('service:nginx.service').system).toBe(false);
  });

  it('parses workload ids and knows the OS services', () => {
    expect(parseWorkloadId('process:pool www')).toEqual({ source: 'process', name: 'pool www' });
    expect(parseWorkloadId('pod:x')).toBeNull();
    expect(parseWorkloadId('service:')).toBeNull();
    expect(isSystemUnit('systemd-journald.service')).toBe(true);
    // WatchLog's own is told by unit and binary together (the agent's own="true"), not a name.
    expect(isSystemUnit('watchlog-agent.service')).toBe(false);
    expect(isSystemUnit('orders.service')).toBe(false);
  });

  it('dates a crash loop from its first crash, and only while it lasts', () => {
    const pts = (crashes: number[]) => crashes.map((c, i) => [1000 + i * 60, c, 0, 0, 0]);
    expect(crashLoopSince(pts([0, 0, 1, 0, 1, 1, 1, 1]))).toBe(1000 + 2 * 60);
    expect(crashLoopSince(pts([1, 1, 1, ...Array(12).fill(0)]))).toBeNull();
    expect(crashLoopSince(pts([0, 0, 0]))).toBeNull();
  });
});

describe('probable cause on a server (ADR-213)', () => {
  const base = {
    id: 'service:orders.service',
    source: 'service' as const,
    name: 'orders.service',
    unit: null,
    note: null,
    state: 'active · running',
    cpuCores: 0.2,
    memoryBytes: 190e6,
    memoryLimitBytes: 200e6,
    instances: null,
    ports: [8080],
    restarts24h: 9,
    lastExitCode: 137,
    system: false,
    runs: 'orders',
    cpuLimitCores: null,
    changedAt: null,
    expected: 1,
    parent: null,
    problem: { kind: 'crash_looping' as const, severity: 'critical' as const, code: 137 },
  };
  const minutes = (crashFrom: number, oomAt?: number) =>
    Array.from({ length: 60 }, (_, i) => [
      1000 + i * 60,
      0,
      i >= crashFrom ? 1 : 0,
      i >= crashFrom ? 1 : 0,
      i === oomAt ? 1 : 0,
    ]);

  it('says memory when it was OOM-killed at its MemoryMax', () => {
    const c = serverCause({
      workload: base,
      points: minutes(50, 52),
      crashLoopSince: 1000 + 50 * 60,
      releaseAt: null,
      oomKillsHour: 1,
      throttledShare: 0,
      connections: [],
    });
    expect(c).toMatchObject({ state: 'likely', code: 'memory_limit', facts: { limit: 200e6 } });
    expect(c.symptom).toMatchObject({ exitCode: 137, failedExits: 10, restarts: 10 });
  });

  it('a release long before is not the cause; a failing dependency is possible', () => {
    const c = serverCause({
      workload: { ...base, memoryBytes: 50e6 },
      points: minutes(50),
      crashLoopSince: 1000 + 50 * 60,
      releaseAt: 1000 + 50 * 60 - 7200,
      oomKillsHour: 0,
      throttledShare: null,
      connections: [{ to: 'db-1', port: 5432, rate: 2, failed: 1.5 }],
    });
    expect(c).toMatchObject({ state: 'possible', code: 'dependency', facts: { to: 'db-1' } });
    expect(c.checks[0]).toMatchObject({ topic: 'changes', result: 'ok' });
  });

  it('nothing to explain a healthy workload', () => {
    const c = serverCause({
      workload: { ...base, problem: null },
      points: minutes(99),
      crashLoopSince: null,
      releaseAt: null,
      oomKillsHour: 0,
      throttledShare: null,
      connections: [],
    });
    expect(c).toMatchObject({ state: 'none', code: null });
  });
});

describe('Server fleet routes', () => {
  let ctx: TestContext;
  let cookie: string;
  let cluster: { id: string; token: string };
  let kube: string;

  beforeEach(async () => {
    ctx = await createTestContext();
    cookie = await setupAdmin(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: cookie },
      payload: { name: 'acme-servers', kind: 'server' },
    });
    cluster = { id: res.json().cluster.id, token: res.json().token.value };
    const k = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: cookie },
      payload: { name: 'prod', kind: 'kubernetes' },
    });
    kube = k.json().cluster.id;
  });

  afterEach(() => closeTestContext(ctx));

  const api = (url: string) =>
    ctx.app.inject({ method: 'GET', url: `/api/v1${url}`, cookies: { wl_session: cookie } });

  async function seed() {
    const h = { authorization: `Bearer ${cluster.token}`, 'x-watchlog-agent': HOST };
    const now = Date.now();
    const out: TestSeries[] = [];
    // Every minute for 12 minutes; api crashes every minute from minute 6 (a loop).
    for (let i = 0; i <= 12; i++) {
      const t = now - (12 - i) * 60_000;
      const add = (name: string, labels: Record<string, string>, value: number) =>
        out.push({
          labels: { __name__: name, host: HOST, run: RUN, ...labels },
          value,
          timestampMs: t,
        });
      add(
        'watchlog_server_info',
        { os: 'Debian GNU/Linux 12 (bookworm)', kernel: '6.1.0-53', systemd: '252' },
        1,
      );
      add('watchlog_node_cpu_count', {}, 4);
      add('watchlog_node_memory_bytes', { state: 'total' }, 8e9);
      add('watchlog_node_memory_bytes', { state: 'available' }, 2e9);
      add('watchlog_service_state', { unit: 'nginx.service', state: 'active', sub: 'running' }, 1);
      add(
        'watchlog_service_state',
        { unit: 'pm2-app.service', state: 'active', sub: 'running' },
        1,
      );
      add('watchlog_service_cpu_seconds_total', { unit: 'nginx.service' }, 10 + i * 6);
      add('watchlog_service_memory_working_set_bytes', { unit: 'nginx.service' }, 40e6);
      add(
        'watchlog_listen_info',
        { source: 'service', workload: 'nginx.service', proto: 'tcp', port: '80' },
        1,
      );
      add(
        'watchlog_process_group_instances',
        { group: 'api', unit: 'pm2-app.service', by: 'pm2' },
        1,
      );
      add(
        'watchlog_process_group_memory_rss_bytes',
        { group: 'api', unit: 'pm2-app.service' },
        60e6,
      );
      add(
        'watchlog_process_group_exits_total',
        { group: 'api', unit: 'pm2-app.service', exit: 'error' },
        Math.max(0, i - 6),
      );
      add(
        'watchlog_process_group_starts_total',
        { group: 'api', unit: 'pm2-app.service' },
        Math.max(0, i - 6),
      );
      add(
        'watchlog_process_group_releases_total',
        { group: 'api', unit: 'pm2-app.service' },
        i >= 5 ? 1 : 0,
      );
    }
    const w = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/write',
      headers: { ...h, 'content-type': 'application/x-protobuf', 'content-encoding': 'snappy' },
      payload: encode(out),
    });
    expect(w.statusCode).toBe(204);
    const o = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/objects',
      headers: { ...h, 'content-type': 'application/json', 'content-encoding': 'gzip' },
      payload: gzipSync(
        JSON.stringify({
          kind: 'snapshot',
          source: 'docker',
          node: HOST,
          inventory: {
            host: {
              docker_version: '27.3.1',
              api_version: '1.47',
              os: 'linux',
              arch: 'arm64',
              kernel_version: '6.1.0',
            },
            containers: [
              {
                id: 'c'.repeat(64),
                name: 'redis',
                image: 'redis:7',
                state: 'running',
                status: 'Up',
                health: 'healthy',
                restart_count: 0,
                exit_code: 0,
                oom_killed: false,
                created_at: 1793400000,
                ports: [{ public_port: 6379, private_port: 6379, protocol: 'tcp' }],
                compose_project: 'app',
                compose_service: 'redis',
              },
            ],
          },
        }),
      ),
    });
    expect(o.statusCode).toBe(204);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
  }

  // ADR-321: stopped is not failed. A service that was stopped leaves the agent's list and
  // leaves "Stopped" behind; a container a docker stop ended (1.23.0 agents: "Stopped" just
  // before its exit 137, measured on Docker 27). Both say "stopped since", neither counts.
  it('a stopped service and a container someone stopped say since when, and are no problem (ADR-321)', async () => {
    await seed();
    const h = { authorization: `Bearer ${cluster.token}`, 'x-watchlog-agent': HOST };
    const stop = new Date(Date.now() - 5 * 60_000);
    const ev = (kind: string, name: string, reason: string, at: Date, type = 'Normal') => ({
      uid: `${name}:${reason}:${at.getTime()}`,
      host: HOST,
      involved: { kind, name },
      type,
      reason,
      message: reason.toLowerCase(),
      count: 1,
      first_ts: at.toISOString(),
      last_ts: at.toISOString(),
    });
    const earlier = new Date(stop.getTime() - 3600_000);
    const posted = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/events',
      headers: h,
      payload: {
        events: [
          ev('Service', 'reports.service', 'Started', earlier),
          ev('Service', 'reports.service', 'Stopped', stop),
          // Stopped once, then failed: its newest event says it failed.
          ev('Service', 'mailer.service', 'Stopped', earlier),
          ev('Service', 'mailer.service', 'Failed', stop, 'Warning'),
          ev('Container', 'worker', 'Stopped', stop),
          ev('Container', 'worker', 'Died', new Date(stop.getTime() + 5), 'Warning'),
          // Exited by itself: no stop came with its exit.
          ev('Container', 'crasher', 'Died', stop, 'Warning'),
        ],
      },
    });
    expect(posted.statusCode, posted.body).toBeLessThan(300);
    const exited = (name: string) => ({
      id: (name === 'worker' ? 'a' : 'b').repeat(64),
      name,
      image: 'busybox:1.37',
      state: 'exited',
      status: 'Exited (137)',
      restart_count: 0,
      exit_code: 137,
      oom_killed: false,
      created_at: 1793400000,
      finished_at: new Date(stop.getTime() + 5).toISOString(),
    });
    const o = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/objects',
      headers: { ...h, 'content-type': 'application/json', 'content-encoding': 'gzip' },
      payload: gzipSync(
        JSON.stringify({
          kind: 'snapshot',
          source: 'docker',
          node: HOST,
          inventory: {
            host: {
              docker_version: '27.4.0',
              api_version: '1.47',
              os: 'linux',
              arch: 'arm64',
              kernel_version: '6.1.0',
            },
            containers: [exited('worker'), exited('crasher')],
          },
        }),
      ),
    });
    expect(o.statusCode, o.body).toBe(204);

    const page = await api(
      `/clusters/${cluster.id}/servers/${HOST}/workloads/service:reports.service`,
    );
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().workload).toMatchObject({
      id: 'service:reports.service',
      state: 'inactive · dead',
      problem: null,
      stoppedAt: Math.floor(stop.getTime() / 1000),
    });
    expect(page.json().events[0]).toMatchObject({ reason: 'Stopped' });
    // A unit whose newest event is a failure, or one never seen, is not "stopped".
    for (const unit of ['mailer.service', 'never.service'])
      expect(
        (await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/service:${unit}`)).statusCode,
      ).toBe(404);

    const list = (await api(`/clusters/${cluster.id}/servers/${HOST}/workloads`)).json()
      .workloads as { id: string; problem: { kind: string } | null; stoppedAt?: number }[];
    const of = (id: string) => list.find((w) => w.id === id)!;
    expect(of('container:worker')).toMatchObject({
      problem: null,
      stoppedAt: Math.floor(stop.getTime() / 1000),
    });
    expect(of('container:crasher').problem).toMatchObject({ kind: 'exited' });
    expect(of('container:crasher').stoppedAt).toBeUndefined();
    // Not listed: a stopped service is no workload of the server's list.
    expect(list.some((w) => w.id === 'service:reports.service')).toBe(false);

    const one = await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/container:worker`);
    expect(one.json().workload.stoppedAt).toBe(Math.floor(stop.getTime() / 1000));
  });

  it('lists the servers with their facts, workloads and problems', async () => {
    await seed();
    const res = await api(`/clusters/${cluster.id}/servers`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.servers).toHaveLength(1);
    expect(body.servers[0]).toMatchObject({
      name: HOST,
      servicesAvailable: true,
      os: 'Debian GNU/Linux 12 (bookworm)',
      systemd: '252',
      docker: '27.3.1',
      cores: 4,
      workloads: { services: 2, processes: 1, containers: 1 },
      problemCount: 1,
      problems: [{ id: 'process:api', kind: 'crash_looping' }],
    });
    const all = (await api(`/clusters/${cluster.id}/servers?workloads=1`)).json().workloads;
    expect(all[0]).toMatchObject({ id: 'process:api', server: HOST });
    expect(all).toHaveLength(4);
    expect(body.workloads).toBeUndefined();
    expect(body.totals).toMatchObject({
      servers: 1,
      needAttention: 1,
      crashLooping: 1,
      containers: 1,
    });

    const one = await api(`/clusters/${cluster.id}/servers/${HOST}`);
    expect(one.statusCode).toBe(200);
    expect(
      one
        .json()
        .events.map((e: { kind: string; workloadId: string }) => `${e.kind} ${e.workloadId}`),
    ).toEqual(expect.arrayContaining(['exited process:api', 'release process:api']));

    const wl = await api(`/clusters/${cluster.id}/servers/${HOST}/workloads`);
    expect(
      wl
        .json()
        .workloads.map((w: { id: string }) => w.id)
        .sort(),
    ).toEqual([
      'container:redis',
      'process:api',
      'service:nginx.service',
      'service:pm2-app.service',
    ]);
    expect(
      wl.json().workloads.find((w: { id: string }) => w.id === 'service:nginx.service').ports,
    ).toEqual([80]);

    const api1 = await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/process:api`);
    expect(api1.statusCode).toBe(200);
    const d = api1.json();
    expect(d.workload).toMatchObject({ note: 'pm2', unit: 'pm2-app.service' });
    expect(d.related.map((w: { id: string }) => w.id)).toEqual(['service:pm2-app.service']);
    const exits = d.timeline.points.reduce((n: number, p: number[]) => n + p[1]!, 0);
    expect(exits).toBeGreaterThanOrEqual(4);
    expect(d.timeline.releases.length).toBeGreaterThanOrEqual(1);
    expect(d.crashLoopSince).toBeGreaterThan(0);
    // The release came first: likely the cause.
    expect(d.cause).toMatchObject({ state: 'likely', code: 'release' });
    expect(
      d.cause.checks.map((c: { topic: string; result: string }) => `${c.topic}:${c.result}`),
    ).toEqual(['changes:explains', 'memory:ok', 'dependencies:not_run']);

    // The crash-loop alert on api: probable cause through the causes engine (ADR-213).
    const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
    const ruleId = await insertRule(ctx.db, orgId, {
      rule_key: 'server.process.crashloop',
      name: 'Process group crash-looping',
    });
    const alertId = newId();
    const firedAt = new Date(Date.now() - 4 * 60_000);
    await ctx.db
      .insertInto('alert_states')
      .values({
        id: alertId,
        org_id: orgId,
        rule_id: ruleId,
        cluster_id: cluster.id,
        fingerprint: 'group:app-1/api',
        state: 'firing',
        severity: 'critical',
        labels: JSON.stringify({ node: HOST, group: 'api', unit: 'pm2-app.service' }),
        started_at: firedAt,
        fired_at: firedAt,
      })
      .execute();
    const causes = await api(`/causes?cluster=${cluster.id}&subject=alert:${alertId}`);
    expect(causes.statusCode, causes.body).toBe(200);
    expect(causes.json()).toMatchObject({
      state: 'likely',
      headline: { code: 'bad_change', facts: { name: 'api' } },
      causes: [
        { rule: 'bad_change', chain: [{ code: 'restarts' }, { code: 'executable_changed' }] },
      ],
    });
    for (const c of causes.json().checks as { topic: string; code: string }[])
      expect(c.code.startsWith(`${c.topic}_`), c.code).toBe(true);

    const parent = await api(
      `/clusters/${cluster.id}/servers/${HOST}/workloads/service:pm2-app.service`,
    );
    expect(parent.json().related.map((w: { id: string }) => w.id)).toEqual(['process:api']);
  });

  it('a server alert whose service or process group is gone: no clear cause, never a 500 (ADR-287)', async () => {
    await seed();
    const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
    const alertOn = async (rule: string, labels: Record<string, string>) => {
      const ruleId = await insertRule(ctx.db, orgId, { rule_key: rule, name: rule });
      const id = newId();
      const at = new Date(Date.now() - 10 * 60_000);
      await ctx.db
        .insertInto('alert_states')
        .values({
          id,
          org_id: orgId,
          rule_id: ruleId,
          cluster_id: cluster.id,
          fingerprint: `${rule}:${JSON.stringify(labels)}`,
          state: 'firing',
          severity: 'critical',
          labels: JSON.stringify(labels),
          started_at: at,
          fired_at: at,
        })
        .execute();
      return id;
    };
    // Neither is in the server's inventory any more.
    const unit = await alertOn('server.unit.failed', { node: HOST, unit: 'gone.service' });
    const group = await alertOn('server.process.crashloop', {
      node: HOST,
      group: 'gone-worker',
      unit: 'pm2-app.service',
    });
    for (const [id, name] of [
      [unit, 'gone.service'],
      [group, 'gone-worker'],
    ] as const) {
      const res = await api(`/causes?cluster=${cluster.id}&subject=alert:${id}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({
        state: 'none',
        headline: { code: 'none_gone', facts: { name, host: HOST } },
        causes: [],
        checks: [{ topic: 'self', result: 'not_run', code: 'self_gone', facts: { name } }],
      });
    }
    // Problems lists them with no clear cause, and the page answers.
    const problems = await api(`/problems?cluster=${cluster.id}`);
    expect(problems.statusCode, problems.body).toBe(200);
    const row = problems
      .json()
      .problems.items.find((p: { alertId?: string }) => p.alertId === unit);
    expect(row).toMatchObject({ causeState: 'none', causeHeadline: { code: 'none_gone' } });
    // MCP: explain_alert says the same.
    const mcp = await mcpClient(ctx, cookie);
    try {
      const e = await mcp.call('explain_alert', { alertId: unit });
      expect(e.isError).toBe(false);
      expect(JSON.stringify(e.data)).toContain('none_gone');
    } finally {
      await mcp.close();
    }
  });

  it('an alert whose pod, container or application is gone: no clear cause, never a 500 (ADR-287)', async () => {
    await seed();
    const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
    // Firing: a resolved alert is answered from the cause kept while it fired (ADR-313).
    const alertOn = async (
      clusterId: string,
      rule: string,
      labels: Record<string, string>,
      state: 'firing' | 'resolved' = 'firing',
    ) => {
      const ruleId = await insertRule(ctx.db, orgId, { rule_key: rule, name: rule });
      const id = newId();
      const at = new Date(Date.now() - 10 * 60_000);
      await ctx.db
        .insertInto('alert_states')
        .values({
          id,
          org_id: orgId,
          rule_id: ruleId,
          cluster_id: clusterId,
          fingerprint: `${rule}:${JSON.stringify(labels)}`,
          state,
          severity: 'critical',
          labels: JSON.stringify(labels),
          started_at: at,
          fired_at: at,
          resolved_at: state === 'resolved' ? new Date(at.getTime() + 60_000) : null,
        })
        .execute();
      return [clusterId, id] as const;
    };
    const gone = [
      await alertOn(kube, 'k8s.pod.crashloop', {
        namespace: 'shop',
        pod: 'payments-5db46d547d-wmdc7',
        workload: 'payments',
        workload_kind: 'Deployment',
      }),
      await alertOn(cluster.id, 'docker.container.restarts', { node: HOST, container: 'gone-web' }),
      await alertOn(kube, 'app.redis.down', { service: newId(), service_type: 'redis' }),
    ];
    for (const [clusterId, id] of gone) {
      const res = await api(`/causes?cluster=${clusterId}&subject=alert:${id}`);
      expect(res.statusCode, res.body).toBe(200);
      const a = res.json();
      expect(a.state).toBe('none');
      expect(a.causes).toEqual([]);
      expect(
        a.checks.map((c: { topic: string; code: string }) => `${c.topic}:${c.code}`),
        `${clusterId === kube ? 'kube' : 'fleet'} ${a.object?.kind}`,
      ).toContain('self:self_gone');
    }
    // Resolved with nothing kept while it fired: one line, never worked out from now.
    const [, resolvedId] = await alertOn(
      cluster.id,
      'docker.container.oomkilled',
      { node: HOST, container: 'gone-web' },
      'resolved',
    );
    const past = await api(`/causes?cluster=${cluster.id}&subject=alert:${resolvedId}`);
    expect(past.statusCode, past.body).toBe(200);
    expect(past.json()).toMatchObject({
      state: 'none',
      headline: { code: 'none_not_recorded' },
      checks: [],
    });
    // Asked by name, an object that isn't there is a 404 (as the API says), never a 500.
    for (const subject of ['pod:shop/payments-5db46d547d-wmdc7', 'container:app-1/gone-web']) {
      const c = subject.startsWith('pod') ? kube : cluster.id;
      expect((await api(`/causes?cluster=${c}&subject=${subject}`)).statusCode).toBe(404);
    }
    // MCP: explain_problem answers the alert with no clear cause, and the name with a plain miss.
    const mcp = await mcpClient(ctx, cookie);
    try {
      for (const [clusterId, id] of gone) {
        const e = await mcp.call('explain_problem', { cluster: clusterId, subject: `alert:${id}` });
        expect(e.isError, e.text).toBe(false);
        expect(e.data).toMatchObject({ state: 'none' });
      }
      // The resolved one: the same answer as its page, from what was kept (ADR-313).
      const kept = await mcp.call('explain_alert', { alertId: resolvedId });
      expect(kept.isError, kept.text).toBe(false);
      expect(kept.data).toMatchObject({
        causes: {
          state: 'none',
          headline: { code: 'none_not_recorded' },
          recorded: { at: null, firing: false },
        },
      });
      const miss = await mcp.call('explain_problem', {
        cluster: kube,
        subject: 'pod:shop/payments-5db46d547d-wmdc7',
      });
      expect(miss.isError).toBe(true);
      expect(miss.text).toContain('finds nothing');
    } finally {
      await mcp.close();
    }
  });

  // The live demo after its server was rebuilt (2026-12-27): invoices.service had lain failed for
  // weeks, and its new copy failed the same way.
  it('says whether a service already failed before its last release (1.29.0)', async () => {
    const now = Date.now();
    const out: TestSeries[] = [];
    const units = { 'lay.service': 'failed', 'fine.service': 'active' };
    for (let i = 0; i <= 80; i++) {
      const released = i > 60;
      for (const [unit, before] of Object.entries(units)) {
        const add = (name: string, labels: Record<string, string>, value: number) =>
          out.push({
            labels: { __name__: name, host: HOST, run: RUN, unit, ...labels },
            value,
            timestampMs: now - (80 - i) * 15_000,
          });
        add('watchlog_service_state', { state: released ? 'failed' : before, sub: 'x' }, 1);
        add('watchlog_service_releases_total', {}, released ? 1 : 0);
        add('watchlog_service_exits_total', { exit: 'error' }, released ? 3 : 0);
      }
    }
    const w = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/write',
      headers: {
        authorization: `Bearer ${cluster.token}`,
        'x-watchlog-agent': HOST,
        'content-type': 'application/x-protobuf',
        'content-encoding': 'snappy',
      },
      payload: encode(out),
    });
    expect(w.statusCode).toBe(204);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    for (const [unit, failed] of [
      ['lay.service', true],
      ['fine.service', false],
    ] as const) {
      const d = (
        await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/service:${unit}?evidence=true`)
      ).json();
      expect(d.releaseAt, unit).toBeGreaterThan(now / 1000 - 400);
      expect(d.evidence.failedBeforeRelease, unit).toBe(failed);
    }
  });

  // Lab, `surge` and `dns-down` on services: the agent gives an interpreter's flows to its script's
  // group ("work.py"), so the service that runs it looked as if nothing ever called it.
  it("a service's traffic is also that of the groups that run in it alone (ADR-337)", async () => {
    const now = Date.now();
    const out: TestSeries[] = [];
    for (let i = 0; i <= 10; i++) {
      const add = (name: string, labels: Record<string, string>, value: number) =>
        out.push({
          labels: { __name__: name, host: HOST, run: RUN, ...labels },
          value,
          timestampMs: now - (10 - i) * 60_000,
        });
      for (const [unit, group] of [
        ['solo.service', 'solo.py'],
        ['one.service', 'shared.py'],
        ['two.service', 'shared.py'],
      ] as const) {
        add('watchlog_service_state', { unit, state: 'active', sub: 'running' }, 1);
        add('watchlog_process_group_instances', { unit, group, by: 'script' }, 1);
      }
      for (const group of ['solo.py', 'shared.py']) {
        const of = { workload_kind: 'ProcessGroup', workload: group };
        add(
          'watchlog_flow_connections_total',
          { ...of, dst_kind: 'external', dst: 'db.example.com', dst_port: '5432' },
          i * 60,
        );
        add('watchlog_dns_requests_total', { ...of, rcode: 'timeout' }, i * 60);
      }
    }
    const w = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/write',
      headers: {
        authorization: `Bearer ${cluster.token}`,
        'x-watchlog-agent': HOST,
        'content-type': 'application/x-protobuf',
        'content-encoding': 'snappy',
      },
      payload: encode(out),
    });
    expect(w.statusCode).toBe(204);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    const read = async (id: string) =>
      (await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/${id}?evidence=true`)).json();

    const solo = await read('service:solo.service');
    expect(solo.connections).toHaveLength(1);
    expect(solo.connections[0]).toMatchObject({ from: 'solo.py', to: 'db.example.com' });
    expect(solo.evidence.dns.timeoutPerSecond).toBeGreaterThan(0.5);
    // The other one that looks names up; itself isn't one of the others.
    expect(solo.evidence.dnsOthers).toEqual({ lookingUp: 1, failing: 1 });
    // Two units run this script: nobody can say whose its traffic is.
    const one = await read('service:one.service');
    expect(one.connections).toEqual([]);
    expect(one.evidence.dns.requestsPerSecond).toBe(0);
    expect((await read('process:shared.py')).connections).toHaveLength(1);
  });

  it('answers 404 and 400 where it should', async () => {
    await seed();
    expect((await api(`/clusters/${cluster.id}/servers/nope`)).statusCode).toBe(404);
    expect((await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/pod:x`)).statusCode).toBe(
      400,
    );
    expect(
      (await api(`/clusters/${cluster.id}/servers/${HOST}/workloads/process:none`)).statusCode,
    ).toBe(404);
    // A Kubernetes cluster has no servers.
    expect((await api(`/clusters/${kube}/servers`)).json().servers).toEqual([]);
    expect((await api(`/clusters/${kube}/servers/${HOST}`)).statusCode).toBe(404);
  });

  it("names a systemd timer whose last run failed as the cause of its service's alert (0.10)", async () => {
    await seed();
    const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
    // nginx.service is (in this test) what backup.timer starts; its last run exited 2.
    await ctx.db
      .insertInto('scheduled_jobs')
      .values({
        org_id: orgId,
        cluster_id: cluster.id,
        node: HOST,
        job_id: 'abcdefabcdefabcd',
        kind: 'timer',
        name: 'backup.timer',
        unit: 'nginx.service',
        enabled: true,
        state: 'failed',
        failed_streak: 1,
      })
      .execute();
    const ranAt = new Date(Date.now() - 5 * 60_000);
    await ctx.db
      .insertInto('job_runs')
      .values({
        org_id: orgId,
        cluster_id: cluster.id,
        node: HOST,
        job_id: 'abcdefabcdefabcd',
        started_at: ranAt,
        ended_at: new Date(ranAt.getTime() + 3000),
        code: 2,
        result: 'failed',
      })
      .execute();
    const ruleId = await insertRule(ctx.db, orgId, {
      rule_key: 'server.unit.failed',
      name: 'Service failed',
    });
    const alertId = newId();
    const firedAt = new Date(Date.now() - 4 * 60_000);
    await ctx.db
      .insertInto('alert_states')
      .values({
        id: alertId,
        org_id: orgId,
        rule_id: ruleId,
        cluster_id: cluster.id,
        fingerprint: 'unit:app-1/nginx.service',
        state: 'firing',
        severity: 'critical',
        labels: JSON.stringify({ node: HOST, unit: 'nginx.service' }),
        started_at: firedAt,
        fired_at: firedAt,
      })
      .execute();
    const causes = await api(`/causes?cluster=${cluster.id}&subject=alert:${alertId}`);
    expect(causes.statusCode, causes.body).toBe(200);
    expect(causes.json()).toMatchObject({
      state: 'likely',
      headline: {
        code: 'scheduled_job_failed_exit',
        facts: { name: 'nginx.service', job: 'backup.timer', exitCode: 2 },
      },
      causes: [
        {
          rule: 'job_failed',
          strength: 'likely',
          chain: [
            { code: 'scheduled_run_failed_exit', facts: { job: 'backup.timer', exitCode: 2 } },
          ],
        },
      ],
    });
  });
});

describe('process-group rules (ADR-207)', () => {
  let ctx: TestContext;
  let cookie: string;
  let cluster: { id: string; token: string };

  beforeEach(async () => {
    ctx = await createTestContext();
    cookie = await setupAdmin(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: cookie },
      payload: { name: 'acme-servers', kind: 'server' },
    });
    cluster = { id: res.json().cluster.id, token: res.json().token.value };
  });

  afterEach(() => closeTestContext(ctx));

  const put = (rules: object[]) =>
    ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/clusters/${cluster.id}/process-rules`,
      cookies: { wl_session: cookie },
      payload: { rules },
    });
  const agent = (etag?: string) =>
    ctx.app.inject({
      method: 'GET',
      url: '/ingest/v1/process-rules',
      headers: {
        authorization: `Bearer ${cluster.token}`,
        'x-watchlog-agent': HOST,
        ...(etag ? { 'if-none-match': etag } : {}),
      },
    });

  it('stores the ordered list, checks each rule, and serves it to the agents with an ETag', async () => {
    const first = await agent();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ rules: [] });

    const rules = [
      { exe: 'python*', args: '-m (\\w+)', name: 'py $1' },
      { unit: 'pm2-*.service', name: 'pm2 apps' },
    ];
    const ok = await put(rules);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().rules).toEqual(rules);

    const got = await agent(first.headers.etag as string);
    expect(got.statusCode).toBe(200);
    expect(got.json().rules).toEqual(rules);
    expect((await agent(got.headers.etag as string)).statusCode).toBe(304);

    const read = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/clusters/${cluster.id}/process-rules`,
      cookies: { wl_session: cookie },
    });
    expect(read.json()).toMatchObject({ rules, matches: [] });

    for (const [bad, why] of [
      [{ name: 'x' }, 'matches on'],
      [{ args: '(?=a)b', name: 'x' }, 'lookaround'],
      [{ args: '(', name: 'x' }, 'not a valid'],
      [{ args: '-m (\\w+)', name: '$2' }, '1 capture'],
    ] as const) {
      const res = await put([bad]);
      expect(res.statusCode).toBe(400);
      expect(res.json().detail).toContain(why);
    }
    expect(
      (await put(Array.from({ length: 51 }, () => ({ exe: 'x', name: 'x' })))).statusCode,
    ).toBe(400);
    // Unchanged after the refusals.
    expect((await agent(got.headers.etag as string)).statusCode).toBe(304);
  });
});
