// SPDX-License-Identifier: AGPL-3.0-only
// Failures no alert sees, on the Problems page (ADR-337): a new pod that never gets ready while the
// old one serves, pods the cluster refuses to make, a container Docker couldn't start.
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { needsAttention, type ObjectRow } from '../src/modules/kubernetes/views.js';
import { dockerProblem } from '../src/modules/overview/docker-problems.js';
import { kubernetesProblems } from '../src/modules/overview/cluster-problems.js';
import { refusedWorkloads, shortOf } from '../src/modules/overview/refused.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';

const NOW = Date.parse('2026-12-27T10:00:00Z');
const ago = (min: number, from = NOW) => new Date(from - min * 60_000).toISOString();

const pod = (status: object, workload = { kind: 'Deployment', name: 'web' }): ObjectRow =>
  ({
    kind: 'Pod',
    namespace: 'shop',
    name: 'web-7c9-abcde',
    node: 'n1',
    spec_summary: { workload, created_at: ago(60) },
    status_summary: { phase: 'Running', ready: false, containers: [], ...status },
  }) as unknown as ObjectRow;
const kinds = (p: ObjectRow) => needsAttention([], [p], [], NOW).items.map((i) => i.kind);

describe('a pod that runs and is not ready', () => {
  it('is a problem after ten minutes', () => {
    expect(kinds(pod({ not_ready_since: ago(12) }))).toEqual(['NotReady']);
  });
  it('is none while it starts, once ready, for a job, or from an agent before 1.28', () => {
    expect(kinds(pod({ not_ready_since: ago(4) }))).toEqual([]);
    expect(kinds(pod({ ready: true }))).toEqual([]);
    expect(kinds(pod({ not_ready_since: ago(12) }, { kind: 'Job', name: 'import' }))).toEqual([]);
    expect(kinds(pod({}))).toEqual([]);
  });
  it('is one row, and none when an alert already names its workload', () => {
    const list = (alerts: object[]) =>
      kubernetesProblems({
        alerts: alerts as never,
        nodes: [],
        pods: [pod({ not_ready_since: ago(12) })],
        pvc: [],
        clusterName: 'kind',
        now: NOW,
      }).items;
    expect(list([])).toMatchObject([
      {
        rule: { key: 'k8s.pod.not_ready' },
        class: 'broken',
        severity: 'warning',
        since: ago(12),
        labels: { namespace: 'shop', workload: 'web', pod: 'web-7c9-abcde' },
      },
    ]);
    const alert = {
      id: 'a',
      ruleId: 'r',
      ruleKey: 'k8s.deployment.unavailable',
      defaultKey: null,
      ruleName: 'x',
      severity: 'critical',
      silenced: false,
      labels: { namespace: 'shop', workload: 'web' },
      details: { ready: 0, desired: 1 },
      startedAt: new Date(NOW),
      firedAt: new Date(NOW),
    };
    expect(list([alert]).map((p) => p.source)).toEqual(['alert']);
  });
});

describe('a container Docker could not start', () => {
  const made = (min: number) => ({ created_at: NOW / 1000 - min * 60 });
  const st = { state: 'created', error: 'exec: "/app/missing": no such file or directory' };
  it('is a problem for a day; one made on purpose without starting it is none', () => {
    expect(dockerProblem(st, NOW, null, null, made(5))).toMatchObject({
      ruleKey: 'docker.container.not_started',
      details: { error: st.error },
      since: ago(5),
    });
    expect(dockerProblem({ state: 'created' }, NOW, null, null, made(5))).toBeNull();
    expect(dockerProblem(st, NOW, null, null, made(25 * 60))).toBeNull();
    expect(dockerProblem(st, NOW)).toBeNull();
  });
});

describe('pods the cluster refuses to make', () => {
  it('counts the pods of the newest version', () => {
    expect(shortOf('Deployment', { replicas: 2 }, { ready: 2, updated: 0 })).toEqual({
      made: 0,
      desired: 2,
    });
    expect(shortOf('Deployment', { replicas: 2 }, { ready: 1, updated: 2 })).toBeNull();
    expect(shortOf('StatefulSet', { replicas: 3 }, { replicas: 1 })?.made).toBe(1);
    expect(shortOf('DaemonSet', {}, { desired: 3, updated: 3 })).toBeNull();
    expect(shortOf('Deployment', { replicas: 0 }, { updated: 0 })).toBeNull();
  });

  let ctx: TestContext;
  let token: string;
  let clusterId: string;
  const now = Date.now();
  beforeEach(async () => {
    ctx = await createTestContext();
    await ctx.app.ready();
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: await setupAdmin(ctx.app) },
      payload: { name: 'kind', kind: 'kubernetes' },
    });
    token = res.json().token.value;
    clusterId = res.json().cluster.id;
  });
  afterEach(() => closeTestContext(ctx));
  const post = async (path: string, body: object) => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/ingest/v1/${path}`,
      headers: {
        authorization: `Bearer ${token}`,
        'x-watchlog-agent': 'cluster-agent',
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      payload: gzipSync(JSON.stringify(body)),
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
  };
  const said =
    'Error creating: pods "web-7c9f5-x" is forbidden: exceeded quota: team, requested: cpu=1, used: cpu=2, limited: cpu=2';
  const refusal = (first: number, last: number) => ({
    uid: 'e1',
    namespace: 'shop',
    involved: { kind: 'ReplicaSet', namespace: 'shop', name: 'web-7c9f5', uid: 'rs1' },
    type: 'Warning',
    reason: 'FailedCreate',
    message: said,
    count: 14,
    first_ts: ago(first, now),
    last_ts: ago(last, now),
    reporting_controller: 'replicaset-controller',
  });
  const web = (updated: number) =>
    ctx.db
      .insertInto('objects')
      .values({
        id: randomUUID(),
        cluster_id: clusterId,
        source: 'kubernetes',
        kind: 'Deployment',
        uid: 'd1',
        namespace: 'shop',
        name: 'web',
        spec_summary: JSON.stringify({ replicas: 1 }),
        status_summary: JSON.stringify({ replicas: 1, ready: 1, updated }),
      } as never)
      .execute();

  it('are a row while the old pods still serve, and gone once the new pod is made', async () => {
    await web(0);
    await post('events', { events: [refusal(12, 2)] });
    const found = await refusedWorkloads(ctx.db, [clusterId], now);
    expect(found.get(clusterId)).toMatchObject([
      { kind: 'CreateRefused', name: 'web', workloadKind: 'Deployment', facts: { desired: 1 } },
    ]);
    const { items } = kubernetesProblems({
      alerts: [],
      nodes: [],
      pods: [],
      pvc: [],
      refused: found.get(clusterId),
      clusterName: 'kind',
      now,
    });
    expect(items).toMatchObject([
      {
        rule: { key: 'k8s.workload.refused' },
        title: "web can't get new pods",
        object: { kind: 'Deployment', namespace: 'shop', name: 'web' },
        labels: { workload: 'web', workload_kind: 'Deployment' },
      },
    ]);
    expect(items[0]!.labels).not.toHaveProperty('pod');
    await ctx.db
      .updateTable('objects')
      .set({ status_summary: JSON.stringify({ replicas: 1, ready: 1, updated: 1 }) })
      .execute();
    expect((await refusedWorkloads(ctx.db, [clusterId], now)).size).toBe(0);
  });

  it('are none for a refusal of a moment ago, or of an hour ago', async () => {
    await web(0);
    await post('events', { events: [refusal(2, 1)] });
    expect((await refusedWorkloads(ctx.db, [clusterId], now)).size).toBe(0);
    expect((await refusedWorkloads(ctx.db, [clusterId], now + 60 * 60_000)).size).toBe(0);
  });
});
