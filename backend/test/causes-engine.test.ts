// SPDX-License-Identifier: AGPL-3.0-only
// The engine over a fake API (ADR-146): the subject resolved, the evidence gathered, no rule
// → no clear cause with its checks; a rule at the far end of a failing edge → the edge put in
// front of its chain (the two-hop walk), likely, with the rule's headline.
import { describe, expect, it } from 'vitest';
import { explain, rulesFor } from '../src/modules/causes/engine.js';
import type { Evidence, Reader } from '../src/modules/causes/evidence.js';
import { gather } from '../src/modules/causes/gather.js';
import { RULES } from '../src/modules/causes/rules.js';
import { parseSubject } from '../src/modules/causes/subject.js';
import { dependenciesOf, fitChain, throughEdge } from '../src/modules/causes/walk.js';
import { ApiReadError } from '../src/modules/mcp/reader.js';
import { candidate, evidence, fakeRule, recording, replay, step } from './support/causes.js';

const CLUSTER = {
  id: '00000000-0000-4000-8000-00000000000a',
  name: 'kind',
  kind: 'kubernetes' as const,
};
const NOW = Date.parse('2026-11-10T10:10:00.000Z');

/** The kind fixture's web → api, as the API answers: api has 0 ready pods; the edge fails. */
function api(failing: boolean): Reader {
  const healthy = evidence('kube-workload-healthy');
  const workload = (name: string, ready: number) => ({
    ...healthy.workload!,
    name,
    ready,
    podStates: ready ? ['ready'] : [],
  });
  const edge = {
    ...healthy.map.outgoing[0]!,
    ...(failing ? { failedRatio: 0.38, failedLastMinute: 15, health: 'critical' } : {}),
  };
  const routes: Record<string, unknown> = {
    [`/clusters/${CLUSTER.id}/workloads`]: { workloads: [workload('web', 1), workload('api', 0)] },
    [`/clusters/${CLUSTER.id}/events`]: { events: [] },
    [`/clusters/${CLUSTER.id}/change-markers`]: {
      markers: [
        {
          kind: 'scale',
          target: 'Deployment/causes-e2e/api',
          namespace: 'causes-e2e',
          details: { from: 1, to: 0 },
          ts: '2026-11-10T10:00:12.000Z',
        },
      ],
    },
    [`/clusters/${CLUSTER.id}/service-map`]: {
      mode: 'flows',
      agents: healthy.map.agents,
      nodes: healthy.map.nodes,
      edges: [edge],
      dns: healthy.map.dns,
    },
    [`/clusters/${CLUSTER.id}/overview`]: { problems: { items: [] } },
    '/alerts': { alerts: [] },
  };
  return {
    async get<T>(path: string, query: Record<string, unknown> = {}) {
      if (path === `/clusters/${CLUSTER.id}/pods`)
        return { pods: query.workload === 'web' ? healthy.pods : [] } as T;
      if (path.startsWith(`/clusters/${CLUSTER.id}/nodes/`)) return { node: healthy.nodes[0] } as T;
      if (path in routes) return routes[path] as T;
      throw new ApiReadError(404, `no fake for ${path}`);
    },
  };
}

const apiDown = fakeRule('dependency_down', (ev) =>
  ev.workload?.name === 'api'
    ? {
        code: 'dependency_down',
        since: '2026-11-10T10:00:12.000Z',
        chain: [
          step({ code: 'no_ready_pods', next: 'because' }),
          step({ code: 'scaled_to_zero', source: 'change_marker' }),
        ],
        headline: { code: 'dependency_down', facts: { name: 'web', target: 'api' } },
        explains: ['dependencies'],
      }
    : null,
);

describe('explain', () => {
  it('no rule: no clear cause, with what was checked', async () => {
    const a = await explain(api(false), CLUSTER, parseSubject('workload:causes-e2e/web'), {
      rules: [],
      now: NOW,
    });
    expect(a).toMatchObject({
      subject: { kind: 'workload', ref: 'causes-e2e/Deployment/web', platform: 'kubernetes' },
      state: 'none',
      causes: [],
      symptomSince: null,
      resolvedAt: null,
      checkedAt: new Date(NOW).toISOString(),
      window: { from: '2026-11-10T09:10:00.000Z', to: '2026-11-10T10:10:00.000Z' },
      headline: { code: 'none_no_changes' },
      flowsOff: null,
    });
    expect(a.checks.map((c) => c.topic)).toEqual([
      'self',
      'events',
      'changes',
      'node',
      'cpu',
      'dependencies',
      'dns',
    ]);
  });

  it('follows the failing edge: the cause at api, with the edge in front', async () => {
    const a = await explain(api(true), CLUSTER, parseSubject('workload:causes-e2e/web'), {
      rules: [apiDown],
      now: NOW,
    });
    expect(a.state).toBe('likely');
    expect(a.headline).toEqual({ code: 'dependency_down', facts: { name: 'web', target: 'api' } });
    expect(a.causes).toHaveLength(1);
    const [edge, ...rest] = a.causes[0]!.chain;
    expect(edge).toMatchObject({
      object: { kind: 'edge', ref: 'w:causes-e2e/Deployment/web>w:causes-e2e/Deployment/api:9898' },
      source: 'service_map',
      code: 'edge_failed',
      facts: { pct: 38, port: 9898 },
      next: 'calls',
    });
    expect(rest.map((s) => s.code)).toEqual(['no_ready_pods', 'scaled_to_zero']);
    expect(a.checks.find((c) => c.topic === 'dependencies')!.result).toBe('explains');
  });

  it('does not follow edges that are fine', async () => {
    let asked = 0;
    const rule = fakeRule('dependency_down', () => {
      asked++;
      return null;
    });
    await explain(api(false), CLUSTER, parseSubject('workload:causes-e2e/web'), {
      rules: [rule],
      now: NOW,
    });
    expect(asked).toBe(1);
  });
});

describe('walk', () => {
  it('only failing or slow edges to a workload or container, worst first, at most three', () => {
    const ev = evidence('kube-workload-healthy', (e) => {
      const base = e.map.outgoing[0]!;
      e.map.outgoing = [
        { ...base, id: 'a', target: 'w:x/Deployment/a', failedRatio: 0.02, failedLastMinute: 3 },
        { ...base, id: 'b', target: 'w:x/Deployment/b', failedRatio: 0.5, failedLastMinute: 9 },
        {
          ...base,
          id: 'c',
          target: 'x:db.example.com:5432',
          failedRatio: 0.9,
          failedLastMinute: 9,
        },
        { ...base, id: 'd', target: 'w:x/Deployment/d', http: { ...base.http!, p95Seconds: 2.4 } },
        {
          ...base,
          id: 'e',
          target: 'c:shop-api-1',
          http: { ...base.http!, serverErrorRatio: 0.2 },
        },
        { ...base, id: 'f', target: 'w:x/Deployment/f' },
      ];
    });
    expect(dependenciesOf(ev).map((d) => d.edge.id)).toEqual(['b', 'a', 'e']);
  });

  it('keeps the symptom and where it starts when a chain grows past three steps', () => {
    const chain = [1, 2, 3, 4].map((i) => step({ code: `s${i}` }));
    expect(fitChain(chain).map((s) => s.code)).toEqual(['s1', 's3', 's4']);
    const ev = evidence('kube-workload-healthy');
    const dep = {
      edge: { ...ev.map.outgoing[0]!, failedRatio: 0.5, failedLastMinute: 9 },
      target: 'w:causes-e2e/Deployment/api',
    };
    const c = throughEdge(ev, dep, candidate({ hops: 1, chain: chain.slice(0, 2) }));
    expect(c.hops).toBe(2);
    expect(c.chain.map((s) => s.code)).toEqual(['edge_failed', 's1', 's2']);
  });
});

describe('a program that ended because a call of its own failed (ADR-338)', () => {
  /** web crash-loops; its last line says that port `port` refused it (or something else). */
  function crashing(failing: boolean, code: string, facts: object, last = true): Reader {
    const base = api(failing);
    const crash = evidence('kube-workload-crash').pods[0]!;
    return {
      async get<T>(path: string, query: Record<string, never> = {}) {
        if (path === `/clusters/${CLUSTER.id}/pods` && String(query.workload) === 'web') {
          const { pods } = await base.get<{ pods: object[] }>(path, query);
          return {
            pods: pods.map((p) => ({
              ...p,
              ready: false,
              failing: crash.failing,
              restarts: crash.restarts,
              lastTermination: {
                ...crash.lastTermination!,
                finishedAt: '2026-11-10T10:09:00.000Z',
              },
            })),
          } as T;
        }
        if (path === `/clusters/${CLUSTER.id}/log-findings`)
          return {
            findings: [
              {
                object: { kind: 'pod', namespace: 'causes-e2e', name: 'web-1', container: 'web' },
                workload: { kind: 'Deployment', name: 'web' },
                unit: null,
                code,
                facts,
                last,
                endedAt: '2026-11-10T10:09:00.000Z',
                exitCode: null,
              },
            ],
          } as T;
        return base.get<T>(path, query);
      },
    };
  }
  const ask = (r: Reader) =>
    explain(r, CLUSTER, parseSubject('workload:causes-e2e/web'), {
      rules: [...RULES.filter((x) => x.code !== 'dependency_down'), apiDown],
      now: NOW,
    });

  it.each(['refused', 'connect_timeout'])(
    '%s: the cause is what it calls, not its own exit',
    async (code) => {
      const a = await ask(crashing(true, code, { host: 'api', port: 9898 }));
      expect(a.state).toBe('likely');
      expect(a.causes.map((c) => c.rule)).toEqual(['dependency_down']);
    },
  );
  it('another port refused it: its own exit stays, and what it calls is not blamed for it', async () => {
    const a = await ask(crashing(true, 'refused', { host: 'cache', port: 6379 }));
    expect(a.causes.map((c) => c.rule)).toContain('crash_exit');
  });
  it('it ended on something else, or went on after the refusal: the walk stops at its own exit', async () => {
    for (const r of [
      crashing(true, 'file_missing', { path: '/etc/app.yaml' }),
      crashing(true, 'refused', { host: 'api', port: 9898 }, false),
    ]) {
      const a = await ask(r);
      expect(a.causes.map((c) => c.rule)).not.toContain('dependency_down');
    }
  });
  it('nothing it calls fails: the timeout is the cause, with what it called', async () => {
    const a = await ask(crashing(false, 'connect_timeout', { host: '10.0.0.9', port: 5432 }));
    expect(a.causes[0]).toMatchObject({
      rule: 'connect_timeout',
      strength: 'likely',
      facts: { target: '10.0.0.9:5432' },
    });
  });
});

describe('a container that runs again after a crash (ADR-339)', () => {
  // Recorded: Docker says "running, exit code 0" of a container whose events say how it ended.
  const rec = recording('docker-refused');
  const asks = async (died: boolean) => {
    let asked = false;
    const r = replay(rec, (reads) => {
      for (const { body } of Object.values(reads)) {
        const b = body as { events?: { reason: string }[] } | null;
        if (!died && b?.events) b.events = b.events.filter((e) => e.reason !== 'Died');
      }
    });
    const reader: Reader = {
      ...r,
      get: (path, query) => {
        asked ||= path.endsWith('/log-findings');
        return r.get(path, query);
      },
    };
    await explain(reader, rec.cluster, parseSubject(rec.subject), { rules: [], now: rec.now });
    return asked;
  };
  it('asks what its last lines said, though Docker has forgotten how it ended', async () => {
    expect(await asks(true)).toBe(true);
    expect(await asks(false)).toBe(false);
  });
});

describe('a workload at 0 on purpose (ADR-321)', () => {
  const TRAEFIK = '00000000-0000-4000-8000-0000000000aa';
  /** api scaled to 0 at 10:00:12 by a deploy; Traefik's finding names it; web calls it. */
  function atZero(opts: { change: boolean; failing: boolean; finding: boolean }): Reader {
    const base = api(opts.failing);
    return {
      async get<T>(
        path: string,
        query: Record<string, string | number | boolean | null | undefined> = {},
      ) {
        if (path === `/clusters/${CLUSTER.id}/workloads`) {
          const r = await base.get<{ workloads: { name: string; desired: number | null }[] }>(
            path,
            query,
          );
          return {
            workloads: r.workloads.map((w) => (w.name === 'api' ? { ...w, desired: 0 } : w)),
          } as T;
        }
        if (path === `/clusters/${CLUSTER.id}/change-markers`) {
          const r = await base.get<{ markers: object[] }>(path, query);
          return {
            markers: [
              ...r.markers,
              ...(opts.change
                ? [
                    {
                      kind: 'external',
                      target: 'Deployment/causes-e2e/api',
                      namespace: 'causes-e2e',
                      details: {
                        what: 'deploy',
                        title: 'Scaled api to 0 for a maintenance window',
                        source: 'demo scripts',
                      },
                      ts: '2026-11-10T10:00:11.000Z',
                    },
                  ]
                : []),
            ],
          } as T;
        }
        if (path === '/applications')
          return {
            applications: [
              {
                id: TRAEFIK,
                name: 'traefik/traefik',
                health: opts.finding ? 'critical' : 'ok',
                cluster: { id: CLUSTER.id },
                target: {
                  kind: 'workload',
                  namespace: 'traefik',
                  workload_kind: 'Deployment',
                  workload: 'traefik',
                },
              },
            ],
          } as T;
        if (path === `/applications/${TRAEFIK}`)
          return {
            application: { id: TRAEFIK, type: 'traefik', name: 'traefik/traefik' },
            reasons: [
              {
                severity: 'critical',
                code: 'no_server_up',
                facts: {
                  service: 'causes-e2e-api-9898@kubernetes',
                  backend: 'causes-e2e/api',
                  answered: 0.4,
                },
                links: [{ kind: 'workload', id: 'causes-e2e/Deployment/api', name: 'api' }],
              },
            ],
          } as T;
        return base.get<T>(path, query);
      },
    };
  }

  it('says it is scaled to 0, since when, the change that did it, and whose calls fail', async () => {
    const a = await explain(
      atZero({ change: true, failing: true, finding: true }),
      CLUSTER,
      parseSubject('workload:causes-e2e/api'),
      { rules: [], now: NOW },
    );
    // A statement, not a cause: the state stays the rules' (nothing counted because of it).
    expect(a.state).toBe('none');
    expect(a.causes).toEqual([]);
    expect(a.headline).toEqual({
      code: 'scaled_to_zero_change_callers',
      facts: {
        name: 'api',
        at: '2026-11-10T10:00:12.000Z',
        replicas: 1,
        change: 'Scaled api to 0 for a maintenance window',
        source: 'demo scripts',
        callers: 'traefik/traefik, causes-e2e/web',
        n: 2,
      },
    });
    expect(a.atZero).toMatchObject({
      kind: 'scaled',
      since: '2026-11-10T10:00:12.000Z',
      from: 1,
      change: { title: 'Scaled api to 0 for a maintenance window', source: 'demo scripts' },
      callers: [
        {
          object: { kind: 'application', ref: TRAEFIK, name: 'traefik/traefik' },
          via: 'finding',
          finding: { code: 'no_server_up' },
        },
        {
          object: { kind: 'workload', ref: 'causes-e2e/Deployment/web' },
          via: 'edge',
          pct: 38,
        },
      ],
    });
  });

  it('with no failing caller and no recorded change, just says it is scaled to 0', async () => {
    const a = await explain(
      atZero({ change: false, failing: false, finding: false }),
      CLUSTER,
      parseSubject('workload:causes-e2e/api'),
      { rules: [], now: NOW },
    );
    expect(a.headline).toEqual({
      code: 'scaled_to_zero_at',
      facts: { name: 'api', at: '2026-11-10T10:00:12.000Z', replicas: 1 },
    });
    expect(a.atZero).toMatchObject({ change: null, callers: [] });
  });

  it("a caller's own answer keeps its wording, with no statement of its own", async () => {
    const web = await explain(
      atZero({ change: true, failing: true, finding: true }),
      CLUSTER,
      parseSubject('workload:causes-e2e/web'),
      { rules: [apiDown], now: NOW },
    );
    expect(web.headline.code).toBe('dependency_down');
    expect(web.atZero).toBeUndefined();
  });
});

describe('an alert open for months, or a cluster with many changes (ADR-337)', () => {
  const DAY = 86_400_000;
  const run = async (days: number, truncated: boolean) => {
    const inner = api(false);
    const asked: Record<string, unknown>[] = [];
    const reader: Reader = {
      async get<T>(path: string, query: Record<string, unknown> = {}) {
        if (!path.endsWith('/change-markers') && !path.endsWith('/events'))
          return inner.get<T>(path, query as never);
        const to = Number(query.to ?? NOW / 1000);
        // As the routes answer: at most 31 days apart.
        if (to - Number(query.from) > 31 * 86_400) throw new ApiReadError(400, 'too long');
        if (path.endsWith('/events')) return { events: [] } as T;
        asked.push(query);
        const own = {
          kind: 'image',
          target: 'Deployment/causes-e2e/web',
          namespace: 'causes-e2e',
          details: { from: 'web:1', to: 'web:2' },
          ts: new Date(NOW - (days - 1) * DAY).toISOString(),
        };
        const at = Date.parse(own.ts) / 1000;
        const mine = query.target === own.target && at >= Number(query.from) && at <= to;
        return { markers: mine ? [own] : [], truncated: truncated && !query.target } as T;
      },
    };
    const ev = await gather(reader, {
      clusterId: CLUSTER.id,
      platform: 'kubernetes',
      focus: { kind: 'workload', namespace: 'causes-e2e', workloadKind: 'Deployment', name: 'web' },
      window: { from: new Date(NOW - days * DAY).toISOString(), to: new Date(NOW).toISOString() },
      symptomAt: new Date(NOW - days * DAY + 3_600_000).toISOString(),
      now: NOW,
    });
    return { ev, asked };
  };

  it.each([
    [80, false],
    [19, true],
  ])('%i days: the own change is found by its target', async (days, truncated) => {
    const { ev, asked } = await run(days, truncated);
    expect(ev.changes.map((m) => m.target)).toEqual(['Deployment/causes-e2e/web']);
    expect(ev.changesCut).toBe(false);
    expect(asked.length).toBe(days > 30 ? 4 : 2);
  });

  it('a year: read back half of it, and said to be cut', async () => {
    const { ev } = await run(365, false);
    expect(ev.changesCut).toBe(true);
  });
});

describe('rulesFor', () => {
  // The demo's server: nginx's certificate ran out while 5 % of its answers were 5xx.
  it('explains an expiring certificate by nothing, and any other alert by every rule', () => {
    const alert = (metric: string | null, key: string | null = null) =>
      ({ rule: { id: 'r', key, name: 'x', metric } }) as Evidence['alert'];
    expect(rulesFor(alert('nginx.certificate.expiry'))).toEqual([]);
    expect(rulesFor(alert('traefik.certificate.expiry'))).toEqual([]);
    expect(rulesFor(alert('nginx.requests.5xx_ratio'))).toBe(RULES);
    expect(rulesFor(alert(null, 'k8s.container.oom_killed'))).toBe(RULES);
    expect(rulesFor(null)).toBe(RULES);
  });
});
