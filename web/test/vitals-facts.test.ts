// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' facts about a healthy thing (the "Healthy" card and its hover line): per kind, the facts
// from its own page's endpoint (fixtures trimmed from the live demo's answers), the state and
// since when for a kind without such data, the minute's cache and a failure that never throws.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppI18n } from '@/i18n';
import type { Subject } from '@/lib/all-clusters-board';
import { formatWhen } from '@/lib/format';
import {
  cachedFacts,
  clearFactsCache,
  factsSummary,
  loadFacts,
  thingKey,
  type ThingFacts,
} from '@/lib/vitals-facts';
import { mockFetch, problem, type Routes } from './fetch-mock';

const { t } = createAppI18n().global;
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

/** The demo's clock when the fixtures were read. */
const NOW = 1797262550;
const K8S = {
  id: '01a1b869-739a-7082-aa66-1f7ce7fcbc32',
  name: 'sample-cluster',
  kind: 'kubernetes',
};
const FLEET = { id: '01a1d458-8e06-725a-b079-6c6b1fceddc7', name: 'demo-docker', kind: 'server' };
const subject = (s: Partial<Subject> & Pick<Subject, 'kind' | 'name'>, fleet = false): Subject =>
  ({ namespace: null, id: null, type: null, cluster: fleet ? FLEET : K8S, ...s }) as Subject;
const at = (unix: number) => formatWhen(new Date(unix * 1000).toISOString());
const rows = (f: ThingFacts) => f.facts.map((x) => [x.label, x.value]);

const NODE = {
  node: {
    name: 'k3d-watchlog-demo-server-0',
    status: 'Ready',
    createdAt: '2026-11-07T23:47:24Z',
    cpu: { usageCores: 0.5181291311807639, requestsCores: 0.699, allocatableCores: 2 },
    memory: { usageBytes: 3859292160, requestsBytes: 1518338048, allocatableBytes: 5368709120 },
    conditions: [
      {
        type: 'MemoryPressure',
        status: 'False',
        reason: '',
        message: '',
        since: '2026-11-07T23:47:24Z',
        bad: false,
      },
      {
        type: 'Ready',
        status: 'True',
        reason: 'KubeletReady',
        message: '',
        since: '2026-11-07T23:47:24Z',
        bad: false,
      },
    ],
    pods: [],
  },
  events: [],
};
const SERVER = {
  server: {
    name: 'demo-server',
    status: 'active',
    cores: 1,
    memoryBytes: 1073741824,
    bootTime: 1796239251.33,
    cpuUtilization: 0.06137388131094475,
    memoryUtilization: 0.6175041198730469,
  },
};
const COREDNS = {
  kind: 'Deployment',
  namespace: 'kube-system',
  name: 'coredns',
  desired: 1,
  ready: 1,
  restarts: 0,
  restartsInRange: 0,
  cpuCores: 0.012945550907477343,
  memoryBytes: 26398720,
};
const UNIT = {
  workload: {
    id: 'service:chaos-release.service',
    source: 'service',
    name: 'chaos-release.service',
    state: 'activating · start',
    cpuCores: 0,
    memoryBytes: 647168,
    instances: 0,
    restarts24h: 0,
    changedAt: null,
  },
};
const GROUP = {
  workload: {
    id: 'process:api',
    source: 'process',
    name: 'api',
    state: '2',
    cpuCores: 0.003833333333333311,
    memoryBytes: 126971904,
    instances: 2,
    restarts24h: 38,
    changedAt: null,
  },
};
const CONTAINERS = {
  containers: [
    {
      name: 'app-redis-1',
      host: 'demo-server',
      state: 'running',
      status: 'Up 11 days',
      startedAt: '2026-12-02T19:20:54.232709142Z',
      cpuCores: 0.002879316666659785,
      memoryBytes: 3739648,
      restartsInRange: 0,
    },
  ],
  range: 86400,
  step: 1800,
};
const APP_ID = '01a2384d-3de9-705c-97be-aa8e962ca62d';
const APP = {
  application: {
    id: APP_ID,
    type: 'php-fpm',
    name: 'demo-server/pool www',
    health: 'ok',
    reason: { code: 'connected', facts: { up: 1, members: 1 } },
    members: { up: 1, total: 1 },
    monitoredSince: '2026-12-02T19:48:35.946Z',
  },
};
const APP_METRICS = {
  metrics: {
    [APP_ID]: {
      keyMetrics: [
        { id: 'busy', labelKey: 'integrations.php-fpm.tiles.busyShare', value: 0, unit: 'ratio' },
        {
          id: 'rps',
          labelKey: 'integrations.php-fpm.tiles.rps',
          value: 2.002112044985892,
          unit: 'per_second',
        },
        { id: 'queue', labelKey: 'integrations.php-fpm.tiles.queue', value: 0, unit: 'count' },
      ],
      spark: [],
    },
  },
};
/** shop/analytics: running now, then a run every 30 min that took 1203 s, one of them failed. */
const JOB = {
  job: {
    id: 'ada97d322c7e8b11',
    node: '',
    name: 'shop/analytics',
    nextAt: 1797264300,
    state: 'running',
  },
  runs: [
    { startedAt: 1797262500, endedAt: null, seconds: null, code: null, result: 'running' },
    ...Array.from({ length: 60 }, (_, i) => ({
      startedAt: 1797260700 - i * 1800,
      endedAt: 1797260700 - i * 1800 + 1203,
      seconds: 1203,
      code: i === 5 ? 1 : 0,
      result: i === 5 ? 'failed' : 'success',
    })),
  ],
  hours: [],
};
const CERT = {
  certificate: {
    id: 'f7addbe1a44760c8',
    issuer: 'localhost-ca@1794095261',
    issuerOrg: '',
    notBefore: 1794091660,
    notAfter: 1825627660,
    daysLeft: 328,
    status: 'ok',
  },
};
const DEVICE = {
  device: {
    id: '01a2111a-322f-7451-94af-dad8381003ce',
    status: 'ok',
    uptimeS: 4733326,
    polledAt: '2026-12-14T15:35:32.912Z',
  },
  kind: { ap: { clients: 10, weak: 3 } },
};

const ok = (body: unknown) => ({ status: 200, body });

async function factsOf(s: Subject, routes: Routes) {
  const m = mockFetch(routes);
  const f = await loadFacts(s, tr);
  return { f, calls: m.calls };
}

describe('vitals facts', () => {
  beforeEach(() => {
    clearFactsCache();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a node: CPU and memory of what it can use, and how long it has been ready', async () => {
    const s = subject({ kind: 'node', name: 'k3d-watchlog-demo-server-0' });
    const { f, calls } = await factsOf(s, {
      [`GET /api/v1/clusters/${K8S.id}/nodes/k3d-watchlog-demo-server-0`]: ok(NODE),
    });
    expect(calls).toHaveLength(1);
    expect(rows(f)).toEqual([
      ['CPU', '26% of 2 cores'],
      ['Memory', '72% of 5 GiB'],
      ['Ready for', '36 d 16 h'],
    ]);
    expect(f.state).toBe('Ready');
    expect(f.since).toBe('2026-11-07T23:47:24Z');
    expect(factsSummary(f)).toBe('CPU 26% of 2 cores · Memory 72% of 5 GiB');
  });

  it('a server: CPU, memory and uptime', async () => {
    const s = subject({ kind: 'server', name: 'demo-server' }, true);
    const { f } = await factsOf(s, {
      [`GET /api/v1/clusters/${FLEET.id}/servers/demo-server`]: ok(SERVER),
    });
    expect(rows(f)).toEqual([
      ['CPU', '6.1% of 1 core'],
      ['Memory', '62% of 1 GiB'],
      ['Up for', '11 d 20 h'],
    ]);
    expect(f.state).toBe('Reporting');
    expect(f.since).toBe(new Date(1796239251.33 * 1000).toISOString());
  });

  it('a Kubernetes workload: replicas, restarts in 24 h, CPU and memory, from its namespace only', async () => {
    const s = subject({
      kind: 'workload',
      name: 'coredns',
      namespace: 'kube-system',
      type: 'Deployment',
    });
    const { f, calls } = await factsOf(s, {
      [`GET /api/v1/clusters/${K8S.id}/workloads?range=86400&namespaces=kube-system&kind=Deployment`]:
        ok({ workloads: [{ ...COREDNS, name: 'other' }, COREDNS], range: 86400, step: 1800 }),
    });
    expect(calls).toHaveLength(1);
    expect(rows(f)).toEqual([
      ['Replicas', '1 of 1 ready'],
      ['Restarts in 24 h', '0'],
      ['CPU · memory', '0.01 cores · 25.2 MiB'],
    ]);
  });

  it("a server's service: systemd's state, restarts in 24 h, CPU and memory", async () => {
    const s = subject(
      { kind: 'unit', name: 'chaos-release.service', namespace: 'demo-server' },
      true,
    );
    const { f } = await factsOf(s, {
      [`GET /api/v1/clusters/${FLEET.id}/servers/demo-server/workloads/service%3Achaos-release.service`]:
        ok(UNIT),
    });
    expect(rows(f)).toEqual([
      ['State', 'activating · start'],
      ['Restarts in 24 h', '0'],
      ['CPU · memory', '0.00 cores · 632 KiB'],
    ]);
    expect(f.state).toBe('activating · start');
    expect(f.since).toBeNull();
  });

  it('a process group: how many processes run, restarts in 24 h, CPU and memory', async () => {
    const s = subject({ kind: 'group', name: 'api', namespace: 'demo-server' }, true);
    const { f } = await factsOf(s, {
      [`GET /api/v1/clusters/${FLEET.id}/servers/demo-server/workloads/process%3Aapi`]: ok(GROUP),
    });
    expect(rows(f)).toEqual([
      ['Processes', '2'],
      ['Restarts in 24 h', '38'],
      ['CPU · memory', '<0.01 cores · 121 MiB'],
    ]);
  });

  it("a Docker container: Docker's status, restarts in 24 h, CPU and memory", async () => {
    const s = subject({ kind: 'container', name: 'app-redis-1', namespace: 'demo-server' }, true);
    const { f } = await factsOf(s, {
      [`GET /api/v1/clusters/${FLEET.id}/docker/containers?host=demo-server&range=86400`]:
        ok(CONTAINERS),
    });
    expect(rows(f)).toEqual([
      ['State', 'Up 11 days'],
      ['Restarts in 24 h', '0'],
      ['CPU · memory', '<0.01 cores · 3.6 MiB'],
    ]);
    expect(f.state).toBe('running');
    expect(f.since).toBe('2026-12-02T19:20:54.232709142Z');
  });

  it('an application: its members and the first two key numbers its page shows', async () => {
    const s = subject(
      { kind: 'application', name: 'demo-server/pool www', id: APP_ID, type: 'php-fpm' },
      true,
    );
    const { f, calls } = await factsOf(s, {
      [`GET /api/v1/applications/${APP_ID}`]: ok(APP),
      'GET /api/v1/applications/metrics': ok(APP_METRICS),
    });
    expect(calls).toHaveLength(2);
    expect(rows(f)).toEqual([
      ['State', '1 of 1 up'],
      [t('integrations.php-fpm.tiles.busyShare'), '0%'],
      [t('integrations.php-fpm.tiles.rps'), '2/s'],
    ]);
    expect(f.state).toBe('Healthy');
  });

  it("an application whose key numbers can't be loaded still says its state", async () => {
    const s = subject({ kind: 'application', name: 'demo-server/pool www', id: APP_ID }, true);
    const { f } = await factsOf(s, {
      [`GET /api/v1/applications/${APP_ID}`]: ok(APP),
      'GET /api/v1/applications/metrics': problem(503, 'down'),
    });
    expect(rows(f)).toEqual([['State', '1 of 1 up']]);
  });

  it('a job: the last run and how long it took, the next run, and the last 24 hours', async () => {
    const s = subject({ kind: 'job', name: 'shop/analytics', id: 'ada97d322c7e8b11' });
    const { f } = await factsOf(s, {
      [`GET /api/v1/clusters/${K8S.id}/scheduled-jobs/ada97d322c7e8b11`]: ok(JOB),
    });
    expect(rows(f)).toEqual([
      ['Last run', `${at(1797260700)} · took 20 min 3 s`],
      ['Next run', at(1797264300)],
      ['Last 24 hours', '46 of 47 runs succeeded'],
    ]);
    expect(factsSummary(f)).toBe(
      `Last run ${at(1797260700)}, took 20 min 3 s · next ${at(1797264300)}`,
    );
  });

  it("a frequent job whose last 100 runs don't reach back a day counts those runs", async () => {
    const runs = Array.from({ length: 100 }, (_, i) => ({
      startedAt: NOW - 60 - i * 60,
      endedAt: NOW - 60 - i * 60 + 4,
      seconds: 4,
      code: 0,
      result: 'success',
    }));
    const s = subject(
      { kind: 'job', name: 'tick.timer', id: '86236d0d5ccec727', namespace: 'demo-server' },
      true,
    );
    const { f, calls } = await factsOf(s, {
      [`GET /api/v1/clusters/${FLEET.id}/scheduled-jobs/86236d0d5ccec727?node=demo-server`]: ok({
        job: { ...JOB.job, nextAt: NOW + 60 },
        runs,
        hours: [],
      }),
    });
    expect(calls).toHaveLength(1);
    expect(f.facts[2]).toEqual({ label: 'Last 100 runs', value: '100 of 100 runs succeeded' });
  });

  it('a certificate: days left and its issuer; on a fleet, asked with its server', async () => {
    const k8s = subject({ kind: 'certificate', name: 'localhost', id: 'f7addbe1a44760c8' });
    const { f } = await factsOf(k8s, {
      [`GET /api/v1/clusters/${K8S.id}/certificates/f7addbe1a44760c8`]: ok(CERT),
    });
    expect(rows(f)).toEqual([
      ['Days left', '328 days'],
      ['Issuer', 'localhost-ca@1794095261'],
    ]);
    const fleet = subject(
      { kind: 'certificate', name: 'localhost', id: '49960de5880e8c68', namespace: 'demo-server' },
      true,
    );
    const { calls } = await factsOf(fleet, {
      [`GET /api/v1/clusters/${FLEET.id}/certificates/49960de5880e8c68?node=demo-server`]: ok(CERT),
    });
    expect(calls).toHaveLength(1);
  });

  it('an access point: its state, clients and uptime', async () => {
    const s = subject({ kind: 'device', name: 'ap-warehouse', id: DEVICE.device.id, type: 'ap' });
    const { f } = await factsOf(s, {
      [`GET /api/v1/network/devices/${DEVICE.device.id}`]: ok(DEVICE),
    });
    expect(rows(f)).toEqual([
      ['State', 'Healthy'],
      ['Clients', '10'],
      ['Up for', '54 d 19 h'],
    ]);
  });

  it('a kind without such data (or without an id): its state and since when, no request', async () => {
    const m = mockFetch({});
    const unknown = {
      ...subject({ kind: 'node', name: 'x' }),
      kind: 'gadget',
    } as unknown as Subject;
    const f = await loadFacts(unknown, tr);
    expect(f).toMatchObject({ facts: [], state: 'Healthy', since: null });
    expect(factsSummary(f)).toBe('Healthy');
    const noId = await loadFacts(
      subject({ kind: 'certificate', name: 'nginx certificate' }, true),
      tr,
    );
    expect(noId.facts).toEqual([]);
    expect(m.calls).toHaveLength(0);
  });

  it('caches for a minute and asks once for two calls at the same time', async () => {
    const s = subject({ kind: 'server', name: 'demo-server' }, true);
    const m = mockFetch({ [`GET /api/v1/clusters/${FLEET.id}/servers/demo-server`]: ok(SERVER) });
    const [a, b] = await Promise.all([loadFacts(s, tr), loadFacts(s, tr)]);
    expect(a).toBe(b);
    expect(cachedFacts(s)).toBe(a);
    await loadFacts(s, tr);
    expect(m.calls).toHaveLength(1);
    vi.setSystemTime((NOW + 61) * 1000);
    expect(cachedFacts(s)).toBeUndefined();
  });

  it('a failure resolves to no facts and never throws', async () => {
    const s = subject({ kind: 'node', name: 'gone' });
    const { f } = await factsOf(s, {
      [`GET /api/v1/clusters/${K8S.id}/nodes/gone`]: problem(500, 'boom'),
    });
    expect(f).toMatchObject({ facts: [], state: 'Healthy', since: null });
    // Not kept: the next click asks again.
    expect(cachedFacts(s)).toBeUndefined();
  });

  it('keys a thing by its cluster, kind, place and name or id', () => {
    const a = subject({ kind: 'unit', name: 'nginx.service', namespace: 'web-1' }, true);
    const b = subject({ kind: 'unit', name: 'nginx.service', namespace: 'web-2' }, true);
    expect(thingKey(a)).not.toBe(thingKey(b));
  });
});
