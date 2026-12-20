// SPDX-License-Identifier: AGPL-3.0-only
// GET /api/v1/overview/all/replay?problem= (1.17.0, ADR-310): Vitals' replay, the story of one
// problem, through the route. The gate (Pro 200, Free 403 `pro-feature`, Community 404), an
// id that names no problem of the org (another org's, malformed, never fired: 404, nothing of
// theirs), and both sides from stored rows (ADR-124): a fleet's services, with the change from
// the server's events, a connection alert's own call and a route Served by knows; a Kubernetes
// cluster's workloads, with a rollout from Recent changes, calls from the eBPF flows in
// VictoriaMetrics and a node from the pods; the probable cause's change and headline; a resolved
// problem's story up to when it resolved. The clock is injected.
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { newId } from '../src/lib/ids.js';
import { CausesService } from '../src/modules/causes/likely.js';
import type { CausesAnswer, explain } from '../src/modules/causes/engine.js';
import { insertCluster } from '../src/modules/clusters/service.js';
import {
  closeTestContext,
  createTestContext,
  setupAdmin,
  TEST_VM_URL,
  type TestContext,
} from './helpers.js';

const MIN = 60_000;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const ago = (m: number) => new Date(NOW - m * MIN);
const iso = (m: number) => ago(m).toISOString();

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  version: '1.17.0',
  accounts: { turnstile: {}, supportEmail: 'support@watchlog.io', sampleUrl: 'https://x' },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;

async function signup(c: TestContext) {
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    payload: { email: `owner-${newId()}@acme.example`, password: 'a long enough password' },
  });
  expect(res.statusCode, res.body).toBe(201);
  const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
  const me = await c.app.inject({
    method: 'GET',
    url: '/api/v1/me',
    cookies: { wl_session: cookie },
  });
  return { cookie, orgId: me.json().user.org.id as string };
}

async function cloud(opts: { free?: boolean; causes?: CausesService } = {}) {
  ctx = await createTestContext(CLOUD, {
    fetch: offline,
    now: () => NOW,
    ...(opts.causes ? { causes: opts.causes } : {}),
  });
  const c = ctx;
  const a = await signup(c);
  if (!opts.free) await c.app.entitlements!.put(a.orgId, { plan: 'pro', source: 'staff' });
  return { c, ...a };
}

const story = (c: TestContext, cookie: string, problem?: string) =>
  c.app.inject({
    method: 'GET',
    url: '/api/v1/overview/all/replay',
    query: problem === undefined ? {} : { problem },
    cookies: { wl_session: cookie },
  });

async function rule(c: TestContext, orgId: string, ruleKey: string, name = ruleKey) {
  const id = newId();
  await c.db
    .insertInto('alert_rules')
    .values({
      id,
      org_id: orgId,
      name,
      type: 'default',
      rule_key: ruleKey,
      default_key: ruleKey,
      severity: 'warning',
    })
    .execute();
  return id;
}

interface Ep {
  labels: Record<string, string>;
  fired: number;
  resolved?: number;
  severity?: 'critical' | 'warning';
  details?: Record<string, unknown>;
}
async function fire(c: TestContext, orgId: string, clusterId: string, ruleId: string, e: Ep) {
  const id = newId();
  await c.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: `fp-${id}`,
      state: e.resolved !== undefined ? 'resolved' : 'firing',
      severity: e.severity ?? 'critical',
      labels: JSON.stringify(e.labels),
      details: JSON.stringify(e.details ?? {}),
      started_at: ago(e.fired + 1),
      fired_at: ago(e.fired),
      resolved_at: e.resolved !== undefined ? ago(e.resolved) : null,
      silenced: false,
      held: false,
    })
    .execute();
  return id;
}

/** Imports counter samples into the test VictoriaMetrics, under the cluster's id. */
async function flows(
  clusterId: string,
  series: { labels: Record<string, string>; metric: string; perMin: number }[],
) {
  const lines: string[] = [];
  for (const s of series) {
    const values: number[] = [];
    const timestamps: number[] = [];
    for (let m = 60; m >= 0; m--) {
      values.push((60 - m) * s.perMin);
      timestamps.push(NOW - m * MIN);
    }
    lines.push(
      JSON.stringify({
        metric: { __name__: s.metric, cluster_id: clusterId, ...s.labels },
        values,
        timestamps,
      }),
    );
  }
  const res = await fetch(`${TEST_VM_URL}/api/v1/import`, {
    method: 'POST',
    body: lines.join('\n'),
  });
  expect(res.ok).toBe(true);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

describe('the gate', { timeout: 30_000 }, () => {
  it('Community answers 404, as if the route were not there', async () => {
    ctx = await createTestContext({ version: '1.17.0' });
    const cookie = await setupAdmin(ctx.app);
    const res = await story(ctx, cookie, `${newId()}:alert:${newId()}`);
    expect(res.statusCode).toBe(404);
  });

  it("Cloud Free answers 403 `pro-feature` and nothing of the org's", async () => {
    const { c, cookie, orgId } = await cloud({ free: true });
    const s = await insertCluster(c.db, orgId, 'acme-servers', 'server');
    const a = await fire(c, orgId, s.id, await rule(c, orgId, 'server.service.crashloop'), {
      labels: { node: 'web-1', unit: 'orders.service' },
      fired: 10,
    });
    const res = await story(c, cookie, `${s.id}:alert:${a}`);
    expect(res.statusCode).toBe(403);
    expect(res.json().type).toMatch(/pro-feature/);
    expect(res.body).not.toContain('orders.service');
  });

  it('Pro: the problem is asked for; an id that names no problem of the org is 404', async () => {
    const { c, cookie, orgId } = await cloud();
    const s = await insertCluster(c.db, orgId, 'acme-servers', 'server');
    const r = await rule(c, orgId, 'server.service.crashloop');
    const a = await fire(c, orgId, s.id, r, {
      labels: { node: 'web-1', unit: 'orders.service' },
      fired: 10,
    });
    expect((await story(c, cookie)).statusCode).toBe(400);
    for (const bad of [
      'orders',
      `${s.id}:alert:${newId()}`,
      `${newId()}:alert:${a}`,
      `${s.id}:object:${a}`,
    ])
      expect((await story(c, cookie, bad)).statusCode, bad).toBe(404);
    // Pending (never fired) is no problem.
    const pending = newId();
    await c.db
      .insertInto('alert_states')
      .values({
        id: pending,
        org_id: orgId,
        rule_id: r,
        cluster_id: s.id,
        fingerprint: `fp-${pending}`,
        state: 'pending',
        severity: 'critical',
        labels: JSON.stringify({ node: 'web-1', unit: 'pending.service' }),
        details: '{}',
        started_at: ago(2),
      })
      .execute();
    expect((await story(c, cookie, `${s.id}:alert:${pending}`)).statusCode).toBe(404);
    const ok = await story(c, cookie, `${s.id}:alert:${a}`);
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it("isolation: another org's problem is 404 and nothing of it shows", async () => {
    const { c, cookie: cookieA, orgId: orgA } = await cloud();
    const s = await insertCluster(c.db, orgA, 'acme-servers', 'server');
    const a = await fire(c, orgA, s.id, await rule(c, orgA, 'server.service.crashloop'), {
      labels: { node: 'web-1', unit: 'secret-orders.service' },
      fired: 10,
    });
    const b = await signup(c);
    await c.app.entitlements!.put(b.orgId, { plan: 'pro', source: 'staff' });
    const res = await story(c, b.cookie, `${s.id}:alert:${a}`);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('secret-orders');
    expect(res.body).not.toContain('acme-servers');
    // A still reads its own.
    expect((await story(c, cookieA, `${s.id}:alert:${a}`)).json().things[0].subject.name).toBe(
      'secret-orders.service',
    );
  });
});

describe('Pro: the story of one problem', { timeout: 30_000 }, () => {
  it('a Server fleet: the release, where it started, the call and the route that link what it reached', async () => {
    const { c, cookie, orgId } = await cloud();
    const s = await insertCluster(c.db, orgId, 'demo-docker', 'server');
    const nginxId = newId();
    await c.db
      .insertInto('integrations')
      .values({
        id: nginxId,
        org_id: orgId,
        cluster_id: s.id,
        name: 'demo-server/nginx.service',
        type: 'nginx',
        target: JSON.stringify({
          kind: 'native',
          host: 'demo-server',
          source: 'service',
          workload: 'nginx.service',
          port: 80,
        }),
      })
      .execute();
    // nginx routes shop.demo to orders.service (Served by, from the agent's nginx reading).
    await c.db
      .insertInto('served_routes')
      .values({
        org_id: orgId,
        cluster_id: s.id,
        node: 'demo-server',
        host: 'shop.demo',
        kind: 'unit',
        name: 'orders.service',
        source: 'nginx',
      })
      .execute();
    // The new executable, a minute before (the server's own event).
    await c.db
      .insertInto('k8s_events')
      .values({
        org_id: orgId,
        cluster_id: s.id,
        involved_key: 'Service/demo-server/orders.service',
        involved_kind: 'Service',
        involved_name: 'orders.service',
        host: 'demo-server',
        reason: 'Release',
        type: 'Normal',
        message: 'a new executable',
        count: 1,
        first_ts: ago(19),
        last_ts: ago(19),
        day: new Date(Math.floor((NOW - 19 * MIN) / 86_400_000) * 86_400_000),
      })
      .execute();
    const crash = await rule(c, orgId, 'server.service.crashloop', 'Service crash-looping');
    const conn = await rule(c, orgId, 'network.connections.failed', 'Connections failing');
    const up = await rule(
      c,
      orgId,
      'nginx_upstream_down',
      'Nginx upstream with no server answering',
    );
    const timer = await rule(c, orgId, 'job.failed', 'A scheduled job failed');
    const origin = await fire(c, orgId, s.id, crash, {
      labels: { node: 'demo-server', unit: 'orders.service' },
      fired: 18,
    });
    const load = await fire(c, orgId, s.id, conn, {
      labels: {
        node: 'demo-server',
        workload_kind: 'Service',
        workload: 'demo-load.service',
        dst_kind: 'workload',
        dst_workload_kind: 'Service',
        dst_workload: 'orders.service',
      },
      fired: 14,
      severity: 'warning',
      details: { value: 0.62, threshold: 0.05 },
    });
    await fire(c, orgId, s.id, up, { labels: { service: nginxId }, fired: 12 });
    // Before it started: not reached.
    await fire(c, orgId, s.id, timer, {
      labels: { node: 'demo-server', job: 'apt-daily.timer' },
      fired: 40,
    });

    const res = await story(c, cookie, `${s.id}:alert:${origin}`);
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(b.cluster).toEqual({ id: s.id, name: 'demo-docker', kind: 'server' });
    expect(b.to).toBeNull();
    expect(b.now).toBe(new Date(NOW).toISOString());
    expect(b.steps.map((x: { kind: string }) => x.kind)).toEqual([
      'change',
      'started',
      'reached',
      'reached',
      'now',
    ]);
    expect(b.steps[0]).toMatchObject({
      at: iso(19),
      change: { name: 'orders.service', kind: 'release', step: null, before: 60 },
    });
    expect(
      b.things.map((t: { n: number; subject: { kind: string; name: string } }) => [
        t.n,
        t.subject.kind,
        t.subject.name,
      ]),
    ).toEqual([
      [1, 'unit', 'orders.service'],
      [2, 'unit', 'demo-load.service'],
      [3, 'application', 'demo-server/nginx.service'],
    ]);
    expect(b.things[1].title).toBe('demo-load.service cannot reach orders.service');
    expect(b.steps[2].link).toEqual({
      code: 'calls',
      from: 2,
      to: 1,
      facts: { caller: 'demo-load.service', callee: 'orders.service', perMin: null, failedPct: 62 },
    });
    expect(b.steps[3].link).toEqual({
      code: 'routes',
      from: 3,
      to: 1,
      facts: { proxy: 'demo-server/nginx.service', host: 'shop.demo', target: 'orders.service' },
    });
    expect(b.steps[4].end).toEqual({ count: 3, seconds: 18 * 60, clears: true });
    // The page's problem id for the connection alert names the service, not the server.
    const all = await c.app.inject({
      method: 'GET',
      url: '/api/v1/overview/all',
      cookies: { wl_session: cookie },
    });
    const row = all
      .json()
      .problems.find((p: { alerts: { id: string }[] }) => p.alerts.some((a) => a.id === load));
    expect(row.subject).toMatchObject({
      kind: 'unit',
      name: 'demo-load.service',
      namespace: 'demo-server',
    });
  });

  it('a Kubernetes cluster: a rollout, calls from the flows, a node from the pods', async () => {
    const { c, cookie, orgId } = await cloud();
    const k = await insertCluster(c.db, orgId, 'sample-cluster', 'kubernetes');
    for (const [name, node] of [
      ['api', 'node-a'],
      ['frontend', 'node-a'],
      ['report', 'node-b'],
    ] as const)
      await c.db
        .insertInto('objects')
        .values({
          id: newId(),
          org_id: orgId,
          cluster_id: k.id,
          kind: 'Pod',
          uid: newId(),
          name: `${name}-1`,
          namespace: 'shop',
          node,
          source: 'kubernetes',
          spec_summary: JSON.stringify({ workload: { kind: 'Deployment', name } }),
        })
        .execute();
    await c.db
      .insertInto('change_markers')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: k.id,
        kind: 'rollout',
        target: 'Deployment/shop/api',
        namespace: 'shop',
        details: JSON.stringify({ from: 4, to: 5 }),
        ts: ago(8),
      })
      .execute();
    await flows(k.id, [
      {
        metric: 'watchlog_flow_connections_total',
        perMin: 120,
        labels: {
          namespace: 'shop',
          workload_kind: 'Deployment',
          workload: 'frontend',
          dst_kind: 'workload',
          dst_namespace: 'shop',
          dst_workload_kind: 'Deployment',
          dst_workload: 'api',
          dst_port: '8080',
        },
      },
      {
        metric: 'watchlog_flow_connect_failed_total',
        perMin: 30,
        labels: {
          namespace: 'shop',
          workload_kind: 'Deployment',
          workload: 'frontend',
          dst_kind: 'workload',
          dst_namespace: 'shop',
          dst_workload_kind: 'Deployment',
          dst_workload: 'api',
          dst_port: '8080',
        },
      },
    ]);
    const crash = await rule(c, orgId, 'k8s.pod.crashloop', 'Pod crash-looping');
    const slow = await rule(c, orgId, 'workload.http.p95', 'Slow answers');
    const job = await rule(c, orgId, 'k8s.job.failed', 'Job failed');
    const notReady = await rule(c, orgId, 'k8s.node.not_ready', 'Node not ready');
    const origin = await fire(c, orgId, k.id, crash, {
      labels: { namespace: 'shop', workload: 'api', workload_kind: 'Deployment', pod: 'api-1' },
      fired: 6,
    });
    await fire(c, orgId, k.id, slow, {
      labels: { namespace: 'shop', workload: 'frontend', workload_kind: 'Deployment' },
      fired: 4,
    });
    // On another node, calling nothing: not linked.
    await fire(c, orgId, k.id, job, {
      labels: { namespace: 'shop', workload: 'report', workload_kind: 'Deployment' },
      fired: 3,
    });
    // The node api runs on.
    await fire(c, orgId, k.id, notReady, { labels: { node: 'node-a' }, fired: 2 });

    const res = await story(c, cookie, `${k.id}:alert:${origin}`);
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(b.steps.map((x: { kind: string }) => x.kind)).toEqual([
      'change',
      'started',
      'reached',
      'reached',
      'now',
    ]);
    expect(b.steps[0].change).toMatchObject({
      name: 'api',
      kind: 'rollout',
      facts: { from: 4, to: 5 },
    });
    expect(b.things.map((t: { subject: { name: string } }) => t.subject.name)).toEqual([
      'api',
      'frontend',
      'node-a',
    ]);
    // 120 calls a minute over the window, a quarter failed.
    expect(b.steps[2].link.code).toBe('calls');
    expect(b.steps[2].link.facts.caller).toBe('frontend');
    expect(b.steps[2].link.facts.perMin).toBeGreaterThan(100);
    expect(b.steps[2].link.facts.failedPct).toBeCloseTo(25, 0);
    expect(b.steps[3].link).toMatchObject({
      code: 'same_host',
      to: 1,
      facts: { host: 'node-a', thing: 'api' },
    });
    // The node is no dependency: nothing promises that fixing api clears it.
    expect(b.steps[4].end).toEqual({ count: 3, seconds: 6 * 60, clears: false });
  });

  it("the probable cause's headline, and its change step before Recent changes", async () => {
    const answer = (subjectId: string): CausesAnswer => ({
      subject: { kind: 'alert', ref: subjectId, name: 'orders', platform: 'server' },
      object: null,
      cluster: { id: '', name: '', kind: 'server' } as CausesAnswer['cluster'],
      state: 'likely',
      checkedAt: new Date(NOW).toISOString(),
      symptomSince: iso(10),
      resolvedAt: null,
      window: { from: iso(70), to: new Date(NOW).toISOString() },
      headline: { code: 'bad_change_crash', facts: { name: 'orders.service', exitCode: 1 } },
      causes: [
        {
          rule: 'bad_change',
          code: 'bad_change',
          facts: {},
          strength: 'likely',
          since: iso(11),
          chain: [
            {
              object: {
                kind: 'host',
                ref: 'web-1',
                name: 'orders.service',
                platform: 'server',
                host: 'web-1',
              },
              source: 'metrics',
              code: 'exit_code_docker',
              facts: { exitCode: 1 },
              at: null,
              since: iso(10),
              next: 'after',
            },
            {
              object: {
                kind: 'change',
                ref: 'Service/web-1/orders.service',
                name: 'orders.service',
                platform: 'server',
                host: 'web-1',
              },
              source: 'metrics',
              code: 'executable_changed',
              facts: {},
              at: iso(11),
              since: null,
              next: null,
            },
          ],
        },
      ],
      checks: [],
      flowsOff: null,
    });
    const asked: string[] = [];
    const fake = (async (
      _reader: unknown,
      _cluster: unknown,
      subject: { kind: string; id: string },
    ) => {
      asked.push(`${subject.kind}:${subject.id}`);
      return answer(subject.id);
    }) as unknown as typeof explain;
    const { c, cookie, orgId } = await cloud({ causes: new CausesService({ explainFn: fake }) });
    const s = await insertCluster(c.db, orgId, 'acme-servers', 'server');
    const r = await rule(c, orgId, 'server.service.crashloop');
    // Two services under the same rule while both fire: two problems (1.22.0, ADR-317), each
    // story starting at its own alert.
    const first = await fire(c, orgId, s.id, r, {
      labels: { node: 'web-1', unit: 'orders.service' },
      fired: 10,
    });
    const second = await fire(c, orgId, s.id, r, {
      labels: { node: 'web-1', unit: 'billing.service' },
      fired: 5,
    });
    const res = await story(c, cookie, `${s.id}:alert:${first}`);
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(asked).toEqual([`alert:${first}`]);
    expect(b.things[0].alertId).toBe(first);
    expect(b.steps[0]).toMatchObject({
      kind: 'change',
      at: iso(11),
      change: {
        name: 'orders.service',
        kind: null,
        step: { code: 'executable_changed', facts: {} },
        before: 60,
      },
    });
    expect(b.steps[1].cause).toEqual({
      state: 'likely',
      headline: { code: 'bad_change_crash', facts: { name: 'orders.service', exitCode: 1 } },
    });
    // The newer one's story starts at billing.service, never at orders.service's older alert
    // (1.9.0 grouped them by rule, and its replay opened the other service's release).
    asked.length = 0;
    const other = await story(c, cookie, `${s.id}:alert:${second}`);
    expect(other.statusCode, other.body).toBe(200);
    expect(asked).toEqual([`alert:${second}`]);
    expect(other.json().things[0].alertId).toBe(second);
  });

  it('a resolved problem: its story up to when it resolved', async () => {
    const { c, cookie, orgId } = await cloud();
    const k = await insertCluster(c.db, orgId, 'sample-cluster', 'kubernetes');
    const r = await rule(c, orgId, 'k8s.pod.crashloop');
    const a = await fire(c, orgId, k.id, r, {
      labels: { namespace: 'shop', workload: 'api', workload_kind: 'Deployment' },
      fired: 50,
      resolved: 30,
    });
    // After it resolved: not part of it.
    await fire(c, orgId, k.id, r, {
      labels: { namespace: 'shop', workload: 'api', workload_kind: 'Deployment' },
      fired: 10,
    });
    const res = await story(c, cookie, `${k.id}:alert:${a}`);
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(b.to).toBe(iso(30));
    expect(b.steps.map((x: { kind: string; at: string }) => [x.kind, x.at])).toEqual([
      ['started', iso(50)],
      ['resolved', iso(30)],
    ]);
    // Resolved, nothing kept while it fired (ADR-313): Started here says so, never a cause
    // worked out from today's data.
    expect(b.steps[0].cause).toMatchObject({
      state: 'none',
      headline: { code: 'none_not_recorded' },
    });
    expect(b.steps[1]).toEqual({
      kind: 'resolved',
      at: iso(30),
      thing: null,
      end: { count: 1, seconds: 20 * 60, clears: false },
    });
    // The cause kept while it fired is the one the replay tells, as the alert's page does.
    const kept = {
      state: 'likely',
      headline: { code: 'crash_exit', facts: { name: 'api', exitCode: 1 } },
      causes: [],
    };
    await c.db
      .updateTable('alert_states')
      .set({ cause_seen: JSON.stringify(kept), cause_seen_at: ago(40) })
      .where('id', '=', a)
      .execute();
    const again = (await story(c, cookie, `${k.id}:alert:${a}`)).json();
    expect(again.steps[0].cause).toEqual({ state: 'likely', headline: kept.headline });
  });
});
