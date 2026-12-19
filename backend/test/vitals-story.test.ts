// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay, the story of one problem (1.17.0, ADR-310): the pure rules on generated data
// and a fixed clock, on both sides (ADR-124): a Server fleet's systemd services, process groups
// and containers, and a Kubernetes cluster's workloads, nodes and applications. What links two
// things (calls, routes, inside, the same node or server), what is left out (before it started,
// after its window, unlinked, the same thing again), the change before it, the cap of six steps
// with the dependencies first, and the end ("Fixing … should clear the others" only when every
// thing hangs on where it started).
import { describe, expect, it } from 'vitest';
import type { ClusterRef, Subject } from '../src/modules/all-clusters/service.js';
import {
  buildStory,
  linkBetween,
  STORY_MAX_STEPS,
  type StoryAlert,
  type StoryEdge,
  type StoryInput,
  type StoryRoute,
} from '../src/modules/all-clusters/story.js';
import {
  endpoint,
  flowEnds,
  whereaboutsOf,
  type Places,
} from '../src/modules/all-clusters/story-read.js';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 19, 14, 21, 0);
const at = (minutesAgo: number) => NOW - minutesAgo * MIN;

const FLEET: ClusterRef = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'demo-docker',
  kind: 'server',
};
const K8S: ClusterRef = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'sample-cluster',
  kind: 'kubernetes',
};

const subj = (
  cluster: ClusterRef,
  kind: Subject['kind'],
  name: string,
  extra: Partial<Pick<Subject, 'namespace' | 'id' | 'type'>> = {},
): Subject => ({
  kind,
  name,
  namespace: extra.namespace ?? null,
  id: extra.id ?? null,
  type: extra.type ?? null,
  cluster,
});

let seq = 0;
const alert = (
  subject: Subject | null,
  firedMinAgo: number,
  extra: Partial<StoryAlert> = {},
): StoryAlert => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  title: `${subject?.name ?? 'something'} is failing`,
  severity: 'critical',
  firedAt: at(firedMinAgo),
  resolvedAt: null,
  subject,
  ...extra,
});

/** A fleet's places: one server, a pm2 group inside its unit, two Compose containers. */
const fleetPlaces: Places = {
  kind: 'server',
  podNodes: new Map(),
  groupUnit: new Map([['demo-server/api', 'pm2-app.service']]),
  integrations: new Map([
    [
      'nginx-id',
      {
        id: 'nginx-id',
        name: 'demo-server/nginx.service',
        type: 'nginx',
        cluster_id: FLEET.id,
        target: {
          kind: 'native',
          host: 'demo-server',
          source: 'service',
          workload: 'nginx.service',
          port: 80,
        },
      },
    ],
    [
      'redis-id',
      {
        id: 'redis-id',
        name: 'app/redis',
        type: 'redis',
        cluster_id: FLEET.id,
        target: {
          kind: 'compose',
          host: 'demo-server',
          compose_project: 'app',
          compose_service: 'redis',
          port: 6379,
        },
      },
    ],
  ]),
  composeOf: (h, c) =>
    h === 'demo-server' && c === 'app-redis-1'
      ? 'redis'
      : h === 'demo-server' && c === 'app-sessions-1'
        ? 'sessions'
        : c,
};

const k8sPlaces: Places = {
  kind: 'kubernetes',
  podNodes: new Map([
    ['shop/api', new Set(['node-a'])],
    ['shop/frontend', new Set(['node-a', 'node-b'])],
    ['shop/report', new Set(['node-b'])],
    ['traefik/traefik', new Set(['node-b'])],
  ]),
  groupUnit: new Map(),
  integrations: new Map([
    [
      'traefik-id',
      {
        id: 'traefik-id',
        name: 'traefik/traefik',
        type: 'traefik',
        cluster_id: K8S.id,
        target: {
          kind: 'workload',
          namespace: 'traefik',
          workload_kind: 'Deployment',
          workload: 'traefik',
          port: 8080,
        },
      },
    ],
  ]),
  composeOf: (_h, c) => c,
};

const base = (over: Partial<StoryInput> & Pick<StoryInput, 'origin' | 'cluster'>): StoryInput => ({
  nowMs: NOW,
  end: null,
  candidates: [],
  whereabouts: (s) => whereaboutsOf(s, over.cluster.kind === 'server' ? fleetPlaces : k8sPlaces),
  edges: [],
  routes: [],
  change: null,
  cause: null,
  ...over,
});

// A fleet, the design's story: orders.service got a new version, crash-loops, demo-load.service
// calls it and fails, nginx routes shop.demo to it and finds no server answering.
const orders = subj(FLEET, 'unit', 'orders.service', { namespace: 'demo-server' });
const demoLoad = subj(FLEET, 'unit', 'demo-load.service', { namespace: 'demo-server' });
const nginx = subj(FLEET, 'application', 'demo-server/nginx.service', {
  id: 'nginx-id',
  type: 'nginx',
});
const aptTimer = subj(FLEET, 'job', 'apt-daily.timer', { namespace: 'demo-server' });
const elsewhere = subj(FLEET, 'unit', 'backup.service', { namespace: 'db-1' });
const ordersEp = endpoint.unit('demo-server', 'orders.service');
const demoLoadEp = endpoint.unit('demo-server', 'demo-load.service');
const nginxEp = endpoint.unit('demo-server', 'nginx.service');
const route: StoryRoute = {
  source: 'nginx',
  node: 'demo-server',
  host: 'shop.demo',
  target: ordersEp,
};

describe('a Server fleet: services', () => {
  it("the design's story: the change, where it started, what it reached and why, now", () => {
    const origin = alert(orders, 18);
    const load = alert(demoLoad, 14, {
      title: 'demo-load.service cannot reach orders.service',
      severity: 'warning',
    });
    const proxy = alert(nginx, 12, { title: 'Nginx upstream with no server answering' });
    const story = buildStory(
      base({
        cluster: FLEET,
        origin,
        // In any order; an unrelated thing on another server and a timer that failed before.
        candidates: [proxy, alert(elsewhere, 10), load, alert(aptTimer, 30)],
        edges: [
          { from: demoLoadEp, to: ordersEp, perMin: 41, failed: 0.62 },
          { from: nginxEp, to: ordersEp, perMin: 12, failed: null },
        ],
        routes: [route],
        change: {
          at: at(19),
          name: 'orders.service',
          kind: null,
          step: { code: 'executable_changed', facts: {} },
          facts: {},
        },
        cause: {
          state: 'likely',
          headline: { code: 'bad_change_crash', facts: { name: 'orders.service', exitCode: 1 } },
        },
      }),
    );
    expect(story.steps.map((s) => s.kind)).toEqual([
      'change',
      'started',
      'reached',
      'reached',
      'now',
    ]);
    expect(story.from).toBe(new Date(at(19)).toISOString());
    expect(story.to).toBeNull();
    expect(story.now).toBe(new Date(NOW).toISOString());
    expect(story.things.map((t) => [t.n, t.subject?.name])).toEqual([
      [1, 'orders.service'],
      [2, 'demo-load.service'],
      [3, 'demo-server/nginx.service'],
    ]);
    const [change, started, r1, r2, end] = story.steps;
    expect(change!.change).toEqual({
      name: 'orders.service',
      kind: null,
      step: { code: 'executable_changed', facts: {} },
      facts: {},
      before: 60,
    });
    expect(started).toMatchObject({ thing: 1, at: new Date(at(18)).toISOString() });
    expect(started!.cause?.headline.code).toBe('bad_change_crash');
    expect(r1!.link).toEqual({
      code: 'calls',
      from: 2,
      to: 1,
      facts: { caller: 'demo-load.service', callee: 'orders.service', perMin: 41, failedPct: 62 },
    });
    // nginx both calls orders and routes to it: the call is the stronger fact.
    expect(r2!.link).toMatchObject({
      code: 'calls',
      from: 3,
      to: 1,
      facts: { caller: 'demo-server/nginx.service' },
    });
    expect(end).toEqual({
      kind: 'now',
      at: new Date(NOW).toISOString(),
      thing: null,
      end: { count: 3, seconds: 18 * 60, clears: true },
    });
  });

  it('a route Served by knows links an nginx to what it routes, without a call', () => {
    const origin = alert(orders, 18);
    const story = buildStory(
      base({ cluster: FLEET, origin, candidates: [alert(nginx, 12)], routes: [route] }),
    );
    expect(story.steps[1]!.link).toEqual({
      code: 'routes',
      from: 2,
      to: 1,
      facts: { proxy: 'demo-server/nginx.service', host: 'shop.demo', target: 'orders.service' },
    });
    // A route of another server's nginx is not this one's.
    const other = buildStory(
      base({
        cluster: FLEET,
        origin,
        candidates: [alert(subj(FLEET, 'unit', 'x.service', { namespace: 'db-1' }), 12)],
        routes: [{ ...route, node: 'db-1' }],
      }),
    );
    expect(other.steps.map((s) => s.kind)).toEqual(['started', 'now']);
  });

  it('the same server links two services, but "should clear the others" needs a dependency', () => {
    const origin = alert(orders, 18);
    const story = buildStory(base({ cluster: FLEET, origin, candidates: [alert(demoLoad, 10)] }));
    expect(story.steps[1]!.link).toEqual({
      code: 'same_host',
      from: 2,
      to: 1,
      facts: { host: 'demo-server', thing: null },
    });
    expect(story.steps.at(-1)!.end).toEqual({ count: 2, seconds: 18 * 60, clears: false });
  });

  it('a server problem reaches what runs on it: "runs on"', () => {
    const server = subj(FLEET, 'server', 'demo-server');
    const story = buildStory(
      base({ cluster: FLEET, origin: alert(server, 18), candidates: [alert(orders, 10)] }),
    );
    expect(story.steps[1]!.link).toMatchObject({
      code: 'same_host',
      facts: { host: 'demo-server', thing: 'orders.service' },
    });
  });
});

describe('a Server fleet: process groups and containers', () => {
  it('a process group inside its systemd service', () => {
    const pm2 = subj(FLEET, 'unit', 'pm2-app.service', { namespace: 'demo-server' });
    const api = subj(FLEET, 'group', 'api', { namespace: 'demo-server' });
    const story = buildStory(
      base({ cluster: FLEET, origin: alert(pm2, 20), candidates: [alert(api, 15)] }),
    );
    expect(story.steps[1]!.link).toEqual({
      code: 'inside',
      from: 2,
      to: 1,
      facts: { group: 'api', unit: 'pm2-app.service' },
    });
    expect(story.steps.at(-1)!.end!.clears).toBe(true);
  });

  it('containers by their Compose service: the flow names the container, the map the service', () => {
    const sessions = subj(FLEET, 'container', 'sessions', { namespace: 'demo-server' });
    const redis = subj(FLEET, 'application', 'app/redis', { id: 'redis-id', type: 'redis' });
    // The flow as the agent sends it: from the container with its Compose labels, to the
    // container's own name.
    const { from, to } = flowEnds(
      {
        host: 'demo-server',
        container: 'app-sessions-1',
        compose_service: 'sessions',
        dst_kind: 'container',
        dst: 'app-redis-1',
      },
      'server',
      fleetPlaces.composeOf,
    );
    expect([from, to]).toEqual([
      endpoint.container('demo-server', 'sessions'),
      endpoint.container('demo-server', 'redis'),
    ]);
    const story = buildStory(
      base({
        cluster: FLEET,
        origin: alert(redis, 20),
        candidates: [alert(sessions, 15)],
        edges: [{ from: from!, to: to!, perMin: 30, failed: 1 }],
      }),
    );
    expect(story.steps[1]!.link).toEqual({
      code: 'calls',
      from: 2,
      to: 1,
      facts: { caller: 'sessions', callee: 'app/redis', perMin: 30, failedPct: 100 },
    });
  });

  it("a service's and a process group's flows, as the agent labels them", () => {
    expect(
      flowEnds(
        {
          host: 'demo-server',
          workload_kind: 'Service',
          workload: 'demo-load.service',
          dst_kind: 'workload',
          dst_workload_kind: 'Service',
          dst_workload: 'orders.service',
        },
        'server',
        fleetPlaces.composeOf,
      ),
    ).toEqual({ from: demoLoadEp, to: ordersEp });
    expect(
      flowEnds(
        {
          node: 'demo-server',
          workload_kind: 'ProcessGroup',
          workload: 'load.js',
          dst_kind: 'workload',
          dst_workload_kind: 'ProcessGroup',
          dst_workload: 'catalog.js',
        },
        'server',
        fleetPlaces.composeOf,
      ),
    ).toEqual({
      from: endpoint.group('demo-server', 'load.js'),
      to: endpoint.group('demo-server', 'catalog.js'),
    });
    // The Internet and an address outside are no thing of the story.
    expect(
      flowEnds(
        {
          host: 'demo-server',
          workload_kind: 'Service',
          workload: 'x.service',
          dst_kind: 'external',
          dst: '10.0.0.9',
        },
        'server',
        fleetPlaces.composeOf,
      ).to,
    ).toBeNull();
  });

  it('where things run on a server', () => {
    expect(whereaboutsOf(nginx, fleetPlaces)).toEqual({
      hosts: ['demo-server'],
      endpoints: [nginxEp],
      proxy: { source: 'nginx', host: 'demo-server' },
    });
    expect(
      whereaboutsOf(subj(FLEET, 'group', 'api', { namespace: 'demo-server' }), fleetPlaces),
    ).toEqual({
      hosts: ['demo-server'],
      endpoints: [endpoint.group('demo-server', 'api')],
      inside: endpoint.unit('demo-server', 'pm2-app.service'),
    });
    expect(
      whereaboutsOf(
        subj(FLEET, 'certificate', 'shop.demo', { namespace: 'demo-server' }),
        fleetPlaces,
      ),
    ).toEqual({
      hosts: ['demo-server'],
      endpoints: [],
    });
    // A device names no server of its own.
    expect(whereaboutsOf(subj(FLEET, 'device', 'sw-access-1'), fleetPlaces)).toEqual({
      hosts: [],
      endpoints: [],
    });
  });
});

describe('a Kubernetes cluster', () => {
  const api = subj(K8S, 'workload', 'api', { namespace: 'shop', type: 'Deployment' });
  const frontend = subj(K8S, 'workload', 'frontend', { namespace: 'shop', type: 'Deployment' });
  const report = subj(K8S, 'workload', 'report', { namespace: 'shop', type: 'CronJob' });
  const traefik = subj(K8S, 'application', 'traefik/traefik', {
    id: 'traefik-id',
    type: 'traefik',
  });
  const apiEp = endpoint.workload('shop', 'api');
  const frontendEp = endpoint.workload('shop', 'frontend');
  const traefikEp = endpoint.workload('traefik', 'traefik');

  it('spreads through the calls: traefik calls frontend, which calls api; "should clear the others"', () => {
    const story = buildStory(
      base({
        cluster: K8S,
        origin: alert(api, 6),
        candidates: [alert(traefik, 2), alert(frontend, 4)],
        edges: [
          { from: frontendEp, to: apiEp, perMin: 180, failed: 0.95 },
          { from: traefikEp, to: frontendEp, perMin: 600, failed: 0 },
        ],
        change: {
          at: at(7),
          name: 'api',
          kind: 'scale',
          step: null,
          facts: { from: 1, to: 0, workloadKind: 'Deployment' },
        },
      }),
    );
    expect(story.steps.map((s) => [s.kind, s.thing])).toEqual([
      ['change', null],
      ['started', 1],
      ['reached', 2],
      ['reached', 3],
      ['now', null],
    ]);
    expect(story.steps[2]!.link).toMatchObject({
      code: 'calls',
      from: 2,
      to: 1,
      facts: { caller: 'frontend', callee: 'api' },
    });
    // traefik is linked to frontend, the thing reached before it.
    expect(story.steps[3]!.link).toMatchObject({
      code: 'calls',
      from: 3,
      to: 2,
      facts: { caller: 'traefik/traefik', callee: 'frontend', perMin: 600, failedPct: 0 },
    });
    expect(story.steps.at(-1)!.end).toEqual({ count: 3, seconds: 6 * 60, clears: true });
  });

  it('the same node from the pods; a node problem reaches its workloads', () => {
    // report runs on node-b only, api on node-a only: nothing shared.
    expect(
      linkBetween(alert(report, 1), alert(api, 2), (s) => whereaboutsOf(s, k8sPlaces), [], []),
    ).toBeNull();
    // frontend runs on both nodes.
    expect(
      linkBetween(alert(frontend, 1), alert(api, 2), (s) => whereaboutsOf(s, k8sPlaces), [], []),
    ).toEqual({
      code: 'same_host',
      facts: { host: 'node-a', thing: null },
    });
    const node = subj(K8S, 'node', 'node-b');
    const story = buildStory(
      base({ cluster: K8S, origin: alert(node, 9), candidates: [alert(report, 5)] }),
    );
    expect(story.steps[1]!.link).toMatchObject({
      code: 'same_host',
      facts: { host: 'node-b', thing: 'report' },
    });
  });

  it("a workload's flows by namespace and name; a Service-only target is left out", () => {
    expect(
      flowEnds(
        {
          namespace: 'shop',
          workload_kind: 'Deployment',
          workload: 'frontend',
          dst_kind: 'workload',
          dst_namespace: 'shop',
          dst_workload_kind: 'Deployment',
          dst_workload: 'api',
          dst_service: 'api',
        },
        'kubernetes',
        k8sPlaces.composeOf,
      ),
    ).toEqual({ from: frontendEp, to: apiEp });
    expect(
      flowEnds(
        {
          namespace: 'shop',
          workload: 'frontend',
          dst_kind: 'service',
          dst_namespace: 'shop',
          dst_service: 'api',
        },
        'kubernetes',
        k8sPlaces.composeOf,
      ).to,
    ).toBeNull();
  });

  it('an application on Kubernetes runs where its workload does', () => {
    expect(whereaboutsOf(traefik, k8sPlaces)).toEqual({
      hosts: ['node-b'],
      endpoints: [traefikEp],
    });
  });
});

describe('what the story leaves out', () => {
  it('nothing linked: Started here and "Nothing else was affected"', () => {
    const story = buildStory(
      base({ cluster: FLEET, origin: alert(orders, 18), candidates: [alert(elsewhere, 10)] }),
    );
    expect(story.steps.map((s) => s.kind)).toEqual(['started', 'now']);
    expect(story.things).toHaveLength(1);
    expect(story.steps[1]!.end).toEqual({ count: 1, seconds: 18 * 60, clears: false });
  });

  it('before it started, after it resolved, the same thing again, a thing with no page', () => {
    const origin = alert(orders, 60);
    const story = buildStory(
      base({
        cluster: FLEET,
        origin,
        end: at(30),
        candidates: [
          alert(demoLoad, 61), // before
          alert(demoLoad, 20), // after it resolved
          alert(orders, 50, { title: 'orders.service failed' }), // where it started, again
          alert(null, 40), // names nothing
        ],
        edges: [{ from: demoLoadEp, to: ordersEp, perMin: 41, failed: 0 }],
      }),
    );
    expect(story.steps.map((s) => s.kind)).toEqual(['started', 'resolved']);
    expect(story.to).toBe(new Date(at(30)).toISOString());
    expect(story.steps[1]).toEqual({
      kind: 'resolved',
      at: new Date(at(30)).toISOString(),
      thing: null,
      end: { count: 1, seconds: 30 * 60, clears: false },
    });
  });

  it("a thing's first alert in the window is its step", () => {
    const story = buildStory(
      base({
        cluster: FLEET,
        origin: alert(orders, 18),
        candidates: [
          alert(demoLoad, 9, { title: 'second' }),
          alert(demoLoad, 14, { title: 'first' }),
        ],
        edges: [{ from: demoLoadEp, to: ordersEp, perMin: 41, failed: 0 }],
      }),
    );
    expect(story.things[1]!.title).toBe('first');
    expect(story.steps[1]!.at).toBe(new Date(at(14)).toISOString());
  });

  it('a change too early, or after the first alert, is no step', () => {
    const origin = alert(orders, 18);
    const change = { name: 'orders.service', kind: 'release' as const, step: null, facts: {} };
    for (const when of [at(18) - 31 * MIN, at(17)])
      expect(
        buildStory(base({ cluster: FLEET, origin, change: { ...change, at: when } })).steps[0]!
          .kind,
      ).toBe('started');
    expect(
      buildStory(base({ cluster: FLEET, origin, change: { ...change, at: at(48) } })).steps[0]!
        .kind,
    ).toBe('change');
  });

  it('at most six steps: the dependencies first, then the same server; in time order', () => {
    const units = ['a', 'b', 'c', 'd', 'e'].map((n) =>
      subj(FLEET, 'unit', `${n}.service`, { namespace: 'demo-server' }),
    );
    // a, b and c share the server only; d and e call orders, and come last.
    const candidates = units.map((u, i) => alert(u, 15 - i));
    const edges: StoryEdge[] = [
      { from: endpoint.unit('demo-server', 'd.service'), to: ordersEp, perMin: 5, failed: 0 },
      { from: endpoint.unit('demo-server', 'e.service'), to: ordersEp, perMin: 5, failed: 0 },
    ];
    const change = {
      at: at(17),
      name: 'orders.service',
      kind: 'release' as const,
      step: null,
      facts: {},
    };
    const story = buildStory(
      base({ cluster: FLEET, origin: alert(orders, 16), candidates, edges, change }),
    );
    expect(story.steps).toHaveLength(STORY_MAX_STEPS);
    // Room for three: d and e by their calls, then a, the first on the same server.
    expect(story.things.map((t) => t.subject?.name)).toEqual([
      'orders.service',
      'a.service',
      'd.service',
      'e.service',
    ]);
    expect(story.steps.filter((s) => s.kind === 'reached').map((s) => s.link!.code)).toEqual([
      'same_host',
      'calls',
      'calls',
    ]);
    // Without the change, room for four.
    expect(
      buildStory(base({ cluster: FLEET, origin: alert(orders, 16), candidates, edges })).things,
    ).toHaveLength(5);
  });
});
