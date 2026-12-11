// SPDX-License-Identifier: AGPL-3.0-only
// GET /api/v1/causes (ADR-148) on a seeded backend: a Kubernetes cluster (the kind fixtures)
// and a Docker fleet. Sign-in, 400 on a bad subject, 404 on an unknown object or cluster, a
// well-formed "no clear cause" answer for a pod, a workload, a container, a Compose service
// and an alert on each, read as the session or as an API token, kept 15 s.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { insertRule } from './support/alerts.js';
import { container, dockerFleet, kindCluster } from './support/mcp-fixtures.js';
import { explain, type CausesAnswer } from '../src/modules/causes/engine.js';
import { CausesService } from '../src/modules/causes/likely.js';
import type { ClusterRef } from '../src/modules/causes/resolve.js';
import { parseSubject, type Subject } from '../src/modules/causes/subject.js';
import {
  BEFORE_SLICE_4,
  beforeSlice4,
  recording,
  replay,
  type RecordingName,
} from './support/causes.js';

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

async function seeded(deps: Parameters<typeof createTestContext>[1] = {}) {
  ctx = await createTestContext({}, deps);
  const cookie = await setupAdmin(ctx.app);
  const kube = await kindCluster(ctx, cookie);
  const fleet = await dockerFleet(ctx, cookie, {
    'docker-01': [
      container('a', 'shop-web-1', { compose_service: 'web' }),
      container('b', 'shop-api-1', {
        compose_service: 'api',
        state: 'restarting',
        exit_code: 1,
        restart_count: 6,
        restarting: true,
      }),
    ],
  });
  const org = await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow();
  return { cookie, kube, fleet, orgId: org.id };
}

const get = (cookie: string | null, query: Record<string, string>, headers = {}) =>
  ctx!.app.inject({
    method: 'GET',
    url: `/api/v1/causes?${new URLSearchParams(query)}`,
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
    headers,
  });

async function alert(
  orgId: string,
  clusterId: string,
  ruleKey: string,
  labels: Record<string, string>,
  resolved = false,
) {
  const ruleId = await insertRule(ctx!.db, orgId, { rule_key: ruleKey, name: ruleKey });
  const id = newId();
  const at = new Date(Date.now() - 5 * 60_000);
  await ctx!.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: `f-${id}`,
      state: resolved ? 'resolved' : 'firing',
      severity: 'critical',
      labels: JSON.stringify(labels),
      started_at: at,
      fired_at: at,
      resolved_at: resolved ? new Date(Date.now() - 60_000) : null,
    })
    .execute();
  return { id, firedAt: at.toISOString() };
}

/** What every answer has, whatever the subject. */
function wellFormed(body: Record<string, unknown>) {
  expect(body).toMatchObject({
    state: expect.stringMatching(/^(likely|possible|none)$/),
    checkedAt: expect.any(String),
    window: { from: expect.any(String), to: expect.any(String) },
    headline: { code: expect.any(String), facts: expect.any(Object) },
    causes: expect.any(Array),
    checks: expect.any(Array),
  });
  for (const c of body.checks as { topic: string; code: string; result: string }[]) {
    expect(c.code.startsWith(`${c.topic}_`), c.code).toBe(true);
    expect(['explains', 'possible', 'ok', 'not_run', 'not_applicable']).toContain(c.result);
  }
}

describe('GET /causes', () => {
  it('needs a session, a known subject form and a known cluster', async () => {
    const { cookie, kube, fleet } = await seeded();
    expect((await get(null, { cluster: kube.id, subject: 'pod:wl-test/oom' })).statusCode).toBe(
      401,
    );
    const bad = await get(cookie, { cluster: kube.id, subject: 'pods:wl-test/oom' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().detail).toMatch(/pod:<namespace>\/<pod>/);
    expect((await get(cookie, { cluster: kube.id, subject: 'pod:oom' })).statusCode).toBe(400);
    expect(
      (await get(cookie, { cluster: 'not-a-uuid', subject: 'pod:wl-test/oom' })).statusCode,
    ).toBe(400);
    // Kubernetes words on a Docker fleet, and the other way round.
    const words = await get(cookie, { cluster: fleet.id, subject: 'pod:wl-test/oom' });
    expect(words.statusCode).toBe(400);
    expect(words.json().detail).toMatch(/Docker fleet/);
    expect(
      (await get(cookie, { cluster: kube.id, subject: 'container:shop-web-1' })).statusCode,
    ).toBe(400);
    const nope = await get(cookie, { cluster: randomUUID(), subject: 'pod:wl-test/oom' });
    expect(nope.statusCode).toBe(404);
    expect(nope.json().detail).toBe('Cluster not found');
  });

  it('answers 404 for objects that do not exist', async () => {
    const { cookie, kube, fleet } = await seeded();
    for (const [cluster, subject, detail] of [
      [kube.id, 'pod:wl-test/nope', 'No pod with this name in this namespace'],
      [kube.id, 'workload:wl-test/nope', 'No workload with this name in this namespace'],
      [kube.id, `alert:${randomUUID()}`, 'Alert not found'],
      [
        kube.id,
        'application:shop/redis',
        'No monitored service with this id or name in this cluster',
      ],
      [
        kube.id,
        'edge:w:wl-test/Deployment/web>w:wl-test/StatefulSet/db:5432',
        'This edge is not on the service map (last hour)',
      ],
      [fleet.id, 'container:nope', 'No container with this name'],
      [fleet.id, 'compose_service:shop/nope', 'No Compose service with this name'],
    ] as const) {
      const res = await get(cookie, { cluster, subject });
      expect(res.statusCode, subject).toBe(404);
      expect(res.json().detail, subject).toBe(detail);
    }
  });

  it('keeps clusters of other orgs out', async () => {
    const { kube } = await seeded();
    const other = await createUserSession(ctx!.db, { role: 'owner' });
    const res = await get(other.cookie, { cluster: kube.id, subject: 'pod:wl-test/oom' });
    expect(res.statusCode).toBe(404);
  });

  it('Kubernetes: a pod, a workload and an alert, with what was checked', async () => {
    const { cookie, kube, orgId } = await seeded();
    const pod = await get(cookie, { cluster: kube.id, subject: 'pod:wl-test/crashloop' });
    expect(pod.statusCode, pod.body).toBe(200);
    const p = pod.json();
    wellFormed(p);
    expect(p).toMatchObject({
      subject: { kind: 'pod', ref: 'wl-test/crashloop', platform: 'kubernetes' },
      object: { kind: 'pod', ref: 'wl-test/crashloop' },
      cluster: { id: kube.id, name: 'kind', kind: 'kubernetes' },
      // Its container exits with a code (the seed's crash loop): crash_exit, on the pod itself.
      state: 'likely',
      causes: [{ rule: 'crash_exit', strength: 'likely' }],
      resolvedAt: null,
    });
    expect(p.headline.code).toMatch(/^crash_exit/);
    expect(p.checks.map((c: { topic: string }) => c.topic)).toEqual(
      expect.arrayContaining(['self', 'changes', 'node']),
    );
    expect(p.checks.find((c: { topic: string }) => c.topic === 'node')).toMatchObject({
      object: { kind: 'node', ref: 'watchlog-worker' },
    });
    // No agent reports flows: the checks of the services it calls could not run.
    expect(p.flowsOff).not.toBeNull();

    // The kind is filled in.
    const w = await get(cookie, { cluster: kube.id, subject: 'workload:wl-test/web' });
    expect(w.statusCode, w.body).toBe(200);
    wellFormed(w.json());
    expect(w.json().subject).toMatchObject({
      kind: 'workload',
      ref: 'wl-test/Deployment/web',
      name: 'wl-test/web',
      workloadKind: 'Deployment',
    });

    const a = await alert(orgId, kube.id, 'k8s.pod.crashloop', {
      namespace: 'wl-test',
      pod: 'crashloop',
      workload: 'crashloop',
      workload_kind: 'Pod',
      node: 'watchlog-worker',
    });
    const res = await get(cookie, { cluster: kube.id, subject: `alert:${a.id}` });
    expect(res.statusCode, res.body).toBe(200);
    wellFormed(res.json());
    expect(res.json()).toMatchObject({
      subject: { kind: 'alert', ref: a.id, name: 'k8s.pod.crashloop' },
      object: { kind: 'pod', ref: 'wl-test/crashloop' },
      symptomSince: a.firedAt,
      resolvedAt: null,
    });
    // Its pod's problem starts when the alert fired.
    const again = await get(cookie, { cluster: kube.id, subject: 'pod:wl-test/oom' });
    expect(again.statusCode).toBe(200);
    // Another cluster's alert is not this one's.
    const fleetRes = await get(cookie, {
      cluster: (
        await ctx!.db
          .selectFrom('clusters')
          .select('id')
          .where('kind', '=', 'server')
          .executeTakeFirstOrThrow()
      ).id,
      subject: `alert:${a.id}`,
    });
    expect(fleetRes.statusCode).toBe(404);
  });

  it('a resolved alert says when it resolved ("was likely")', async () => {
    const { cookie, kube, orgId } = await seeded();
    const a = await alert(
      orgId,
      kube.id,
      'k8s.container.oomkilled',
      { namespace: 'wl-test', pod: 'oom' },
      true,
    );
    const res = await get(cookie, { cluster: kube.id, subject: `alert:${a.id}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().resolvedAt).toEqual(expect.any(String));
    expect(Date.parse(res.json().window.to)).toBe(Date.parse(res.json().resolvedAt));
  });

  it('an alert about no object: the changes only', async () => {
    const { cookie, kube, orgId } = await seeded();
    const a = await alert(orgId, kube.id, 'custom.metric', {});
    const res = await get(cookie, { cluster: kube.id, subject: `alert:${a.id}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ object: null, state: 'none' });
    expect(res.json().checks.map((c: { code: string }) => c.code)).toEqual([
      'self_no_object',
      expect.stringMatching(/^changes_cluster/),
    ]);
  });

  it('an alert on a node or a host: its own state, no "itself" line', async () => {
    const { cookie, kube, fleet, orgId } = await seeded();
    const n = await alert(orgId, kube.id, 'k8s.node.notready', { node: 'watchlog-worker' });
    const res = await get(cookie, { cluster: kube.id, subject: `alert:${n.id}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().object).toMatchObject({ kind: 'node', ref: 'watchlog-worker' });
    expect(res.json().checks.map((c: { topic: string }) => c.topic)).toEqual([
      'events',
      'changes',
      'node',
    ]);
    const h = await alert(orgId, fleet.id, 'node.agent.silent', {
      node: 'docker-01',
      agent: 'docker',
    });
    const host = await get(cookie, { cluster: fleet.id, subject: `alert:${h.id}` });
    expect(host.statusCode, host.body).toBe(200);
    expect(host.json().object).toMatchObject({
      kind: 'host',
      ref: 'docker-01',
      platform: 'server',
    });
    expect(host.json().checks.map((c: { code: string }) => c.code)).toContain('host_ok');
  });

  it('Docker: a container, a Compose service and an alert', async () => {
    const { cookie, fleet, orgId } = await seeded();
    const c = await get(cookie, { cluster: fleet.id, subject: 'container:shop-api-1' });
    expect(c.statusCode, c.body).toBe(200);
    wellFormed(c.json());
    expect(c.json()).toMatchObject({
      subject: {
        kind: 'container',
        ref: 'docker-01/shop-api-1',
        host: 'docker-01',
        platform: 'server',
      },
      cluster: { kind: 'server' },
      state: 'none',
    });
    expect(c.json().checks.find((x: { topic: string }) => x.topic === 'host')).toMatchObject({
      code: 'host_ok',
      object: { kind: 'host', ref: 'docker-01' },
    });
    // The host's name works too.
    const named = await get(cookie, {
      cluster: fleet.id,
      subject: 'container:docker-01/shop-api-1',
    });
    expect(named.statusCode).toBe(200);

    const s = await get(cookie, { cluster: fleet.id, subject: 'compose_service:web' });
    expect(s.statusCode, s.body).toBe(200);
    wellFormed(s.json());
    expect(s.json().subject).toMatchObject({
      kind: 'compose_service',
      ref: 'shop/web',
      name: 'shop/web',
    });
    expect(s.json().checks[0]).toMatchObject({ topic: 'self', code: 'self_ok', result: 'ok' });

    const a = await alert(orgId, fleet.id, 'docker.container.restarting', {
      container: 'shop-api-1',
      node: 'docker-01',
    });
    const res = await get(cookie, { cluster: fleet.id, subject: `alert:${a.id}` });
    expect(res.statusCode, res.body).toBe(200);
    wellFormed(res.json());
    expect(res.json()).toMatchObject({
      subject: { kind: 'alert', ref: a.id },
      object: { kind: 'container', ref: 'docker-01/shop-api-1' },
      symptomSince: a.firedAt,
    });
  });

  it('reads as an API token too, and keeps an answer 15 s', async () => {
    const { cookie, fleet } = await seeded();
    const created = await ctx!.app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { wl_session: cookie },
      payload: { name: 'causes' },
    });
    const token = created.json().value as string;
    const q = { cluster: fleet.id, subject: 'compose_service:shop/api' };
    const first = await get(null, q, { authorization: `Bearer ${token}` });
    expect(first.statusCode, first.body).toBe(200);
    wellFormed(first.json());
    const second = await get(cookie, q);
    expect(second.json().checkedAt).toBe(first.json().checkedAt);
  });
});

const read = (cookie: string, url: string, headers = {}) =>
  ctx!.app.inject({
    method: 'GET',
    url: `/api/v1${url}`,
    cookies: { wl_session: cookie },
    headers,
  });

interface Item {
  alertId: string | null;
  object: { kind: string; namespace: string | null; name: string } | null;
  likelyCause?: Record<string, unknown>;
}

async function recorded(name: RecordingName): Promise<CausesAnswer> {
  const rec = recording(name);
  const reader = replay(rec, undefined, beforeSlice4(rec) ? BEFORE_SLICE_4 : undefined);
  return explain(reader, rec.cluster, parseSubject(rec.subject), { now: rec.now });
}

describe('likelyCause on the overview, the alert detail and the applications (ADR-148)', () => {
  it('Kubernetes: the engine itself, through the same cache as GET /causes', async () => {
    const { cookie, kube, orgId } = await seeded();
    const ov = await read(cookie, `/clusters/${kube.id}/overview`);
    expect(ov.statusCode, ov.body).toBe(200);
    const items = ov.json().problems.items as Item[];
    // The seed's crash loop: crash_exit, on the pod itself.
    const crash = items.find((p) => p.object?.kind === 'Pod' && p.object.name === 'crashloop');
    expect(crash?.likelyCause).toEqual({
      rule: 'crash_exit',
      code: 'crash_exit',
      facts: expect.any(Object),
      since: expect.toSatisfy((v: unknown) => v === null || typeof v === 'string'),
      headline: { code: expect.stringMatching(/^crash_exit/), facts: expect.any(Object) },
      subject: 'pod:wl-test/crashloop',
    });
    const full = await get(cookie, { cluster: kube.id, subject: 'pod:wl-test/crashloop' });
    expect(full.json().headline).toEqual(crash!.likelyCause!.headline);
    expect(full.json().causes[0]).toMatchObject({ rule: 'crash_exit', strength: 'likely' });
    // A node problem has no subject.
    for (const p of items.filter((x) => x.object?.kind === 'Node'))
      expect(p.likelyCause).toBeUndefined();

    // The alert detail has the field exactly when GET /causes is likely for the alert.
    const a = await alert(orgId, kube.id, 'k8s.pod.crashloop', {
      namespace: 'wl-test',
      pod: 'crashloop',
      workload: 'crashloop',
      workload_kind: 'Pod',
    });
    const d = await read(cookie, `/alerts/${a.id}`);
    expect(d.statusCode, d.body).toBe(200);
    const asked = (await get(cookie, { cluster: kube.id, subject: `alert:${a.id}` })).json();
    expect('likelyCause' in d.json()).toBe(asked.state === 'likely');

    // The engine's own reads leave the field out, and so may anyone.
    const plain = await read(cookie, `/clusters/${kube.id}/overview`, {
      'x-watchlog-no-cause': '1',
    });
    expect((plain.json().problems.items as Item[]).some((p) => p.likelyCause)).toBe(false);
  });

  it('from recorded answers, on both platforms: the problems, the alert detail, the subjects asked', async () => {
    const answers = {
      kubernetes: await recorded('kube-dependency-down'),
      server: await recorded('docker-host-silent'),
    };
    const asked: string[] = [];
    const fake = async (_r: unknown, c: ClusterRef, s: Subject) => {
      asked.push(`${c.kind} ${s.kind}`);
      return answers[c.kind];
    };
    const { cookie, kube, fleet, orgId } = await seeded({
      causes: new CausesService({ explainFn: fake as unknown as typeof explain }),
    });
    const ka = await alert(orgId, kube.id, 'network.connections.failed', {
      namespace: 'causes-e2e',
      workload: 'web',
      workload_kind: 'Deployment',
      dst_kind: 'workload',
      dst_namespace: 'causes-e2e',
      dst_workload: 'api',
    });
    // An alert about web; api's restarts stay an object problem.
    const da = await alert(orgId, fleet.id, 'docker.container.unhealthy', {
      container: 'shop-web-1',
      node: 'docker-01',
    });
    const kItems = (await read(cookie, `/clusters/${kube.id}/overview`)).json().problems
      .items as Item[];
    expect(kItems.find((p) => p.alertId === ka.id)?.likelyCause).toEqual({
      rule: 'dependency_down',
      code: answers.kubernetes.causes[0]!.code,
      facts: answers.kubernetes.causes[0]!.facts,
      since: answers.kubernetes.causes[0]!.since,
      headline: { code: 'dependency_down_scaled', facts: answers.kubernetes.headline.facts },
      subject: 'workload:causes-e2e/Deployment/web',
    });
    const dItems = (await read(cookie, `/clusters/${fleet.id}/overview`)).json().problems
      .items as Item[];
    expect(dItems.find((p) => p.alertId === da.id)?.likelyCause).toMatchObject({
      rule: 'node_or_host',
      headline: { code: 'node_or_host_silent' },
    });
    expect(dItems.find((p) => p.object?.name === 'shop-api-1')?.likelyCause).toMatchObject({
      rule: 'node_or_host',
    });
    const kd = (await read(cookie, `/alerts/${ka.id}`)).json();
    expect(kd.likelyCause).toMatchObject({ rule: 'dependency_down' });
    expect(kd.alert.id).toBe(ka.id);
    const dd = (await read(cookie, `/alerts/${da.id}`)).json();
    expect(dd.likelyCause).toMatchObject({ rule: 'node_or_host' });
    // Alerts are asked as alerts, Docker object problems as containers, pods as pods.
    expect(new Set(asked)).toEqual(
      new Set(['kubernetes alert', 'kubernetes pod', 'server alert', 'server container']),
    );
    // A list answer reads its causes from the cache: no second explain within 15 s.
    const before = asked.length;
    await read(cookie, `/clusters/${kube.id}/overview`);
    await read(cookie, `/alerts/${ka.id}`);
    expect(asked.length).toBe(before);
    // Applications without a finding have nothing to explain.
    const apps = (await read(cookie, '/applications')).json().applications as Item[];
    expect(apps.every((x) => x.likelyCause === undefined)).toBe(true);
  });
});

describe('causeState and possibleCauses on the problems (ADR-156)', () => {
  it('a possible answer gives its first two possible causes, a none answer its state, on both platforms', async () => {
    const base = await recorded('kube-dependency-down');
    const top = base.causes[0]!;
    const possible: CausesAnswer = {
      ...base,
      state: 'possible',
      headline: { code: 'possible', facts: { name: 'web', n: 3 } },
      causes: [
        { ...top, strength: 'possible' },
        { ...top, rule: 'cpu_throttled', code: 'cpu_throttled', strength: 'possible' },
        { ...top, rule: 'bad_change', code: 'bad_change', strength: 'possible' },
      ],
    };
    const silent = await recorded('docker-host-silent');
    const none: CausesAnswer = {
      ...silent,
      state: 'none',
      headline: { code: 'none_found', facts: { name: 'pg', n: 6, found: 1 } },
      causes: [],
    };
    const fake = async (_r: unknown, c: ClusterRef) => (c.kind === 'kubernetes' ? possible : none);
    const { cookie, kube, fleet, orgId } = await seeded({
      causes: new CausesService({ explainFn: fake as unknown as typeof explain }),
    });
    const ka = await alert(orgId, kube.id, 'network.connections.failed', {
      namespace: 'causes-e2e',
      workload: 'web',
      workload_kind: 'Deployment',
      dst_kind: 'workload',
      dst_namespace: 'causes-e2e',
      dst_workload: 'api',
    });
    type Line = Item & { causeState?: string; possibleCauses?: Record<string, unknown>[] };
    const k = (await read(cookie, `/clusters/${kube.id}/overview`)).json().problems.items as Line[];
    const kp = k.find((p) => p.alertId === ka.id)!;
    expect(kp.causeState).toBe('possible');
    expect(kp.likelyCause).toBeUndefined();
    const last = top.chain.at(-1)!;
    const where = {
      code: last.code,
      facts: last.facts,
      name: last.object.name,
      kind: last.object.kind,
    };
    expect(kp.possibleCauses).toEqual([
      { rule: 'dependency_down', code: top.code, facts: top.facts, since: top.since, where },
      { rule: 'cpu_throttled', code: 'cpu_throttled', facts: top.facts, since: top.since, where },
    ]);
    // Where api's failure starts: it was scaled to 0.
    expect(where).toMatchObject({ code: 'scaled', name: 'api' });
    const d = (await read(cookie, `/clusters/${fleet.id}/overview`)).json().problems
      .items as Line[];
    const dp = d.find((p) => p.object?.name === 'shop-api-1')!;
    expect(dp.causeState).toBe('none');
    expect(dp.likelyCause).toBeUndefined();
    expect(dp.possibleCauses).toBeUndefined();
    // Nodes are no subject: no state either.
    for (const p of [...k, ...d].filter((x) => x.object?.kind === 'Node'))
      expect(p.causeState).toBeUndefined();
  });
});
