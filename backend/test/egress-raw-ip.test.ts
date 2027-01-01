// SPDX-License-Identifier: AGPL-3.0-only
// Raw IP egress, merged (quiet alerts): one alert per server (or Compose project) or Kubernetes
// namespace × public network × port, listing its sources; members joining or leaving send
// nothing; the upgrade folds the open per-source alerts with no message; the resolve level
// (`condition.clear`) keeps an open alert open; expectations for one source, some sources, a
// scope or everything leave covered members out; Large upload still fires. Then the route:
// POST /egress/expected with alertId resolves the alert at once with no message, as expected
// and by whom, and records it; GET changes nothing. Every time from an injected clock.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import type { ClusterScope, QuerySeries, VictoriaQueryClient } from '../src/lib/victoria.js';
import { ensureDefaultRules, lookupEvaluator } from '../src/modules/alerts/rules.js';
import type { AlertWorker } from '../src/modules/alerts/worker.js';
import { covers, parsePattern, type ParsedExpectation } from '../src/modules/egress/expected.js';
import {
  clearError,
  RAW_IP_CLEAR,
  RAW_IP_FOR_SECONDS,
  rawIpGroup,
} from '../src/modules/egress/rules.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';
import { createOrgCluster, insertChannel, testWorker } from './support/alerts.js';

const MIN = 60_000;
/** When a new Raw IP alert fires: its default hold. */
const HOLD = RAW_IP_FOR_SECONDS * 1000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 16, 8, 0, 0);
const RAW = 'egress.raw_ip';
const UPLOAD = 'egress.large_upload_new';
const NET = '203.0.113.0/24';

class FakeVictoria {
  raw: QuerySeries[] = [];
  sent: QuerySeries[] = [];
  async query(_scope: ClusterScope, expr: string): Promise<QuerySeries[]> {
    if (expr.includes('watchlog_flow_connections_total')) return this.raw;
    if (expr.includes('watchlog_flow_bytes_total')) return this.sent;
    return [];
  }
}
const series = (labels: Record<string, string>, value: number): QuerySeries => ({
  labels,
  points: [[0, value]],
});
const kube = (workload: string, port = '443', namespace = 'shop', dst = NET) => ({
  namespace,
  workload_kind: 'Deployment',
  workload,
  dst_kind: 'external',
  dst,
  dst_port: port,
});
/** A server's process group on its host (ADR-212). */
const proc = (workload: string, port = '80', host = 'web-01', dst = NET) => ({
  host,
  workload_kind: 'ProcessGroup',
  workload,
  dst_kind: 'external',
  dst,
  dst_port: port,
});
const container = (name: string, port = '80', host = 'web-01') => ({
  host,
  container: name,
  dst_kind: 'external',
  dst: NET,
  dst_port: port,
});

let ctx: TestContext;
let worker: AlertWorker | undefined;
let vm: FakeVictoria;
let orgId: string;
let clusterId: string;
const clock = { now: T0 };

async function setup(kind: 'kubernetes' | 'server') {
  ({ orgId, clusterId } = await createOrgCluster(ctx.db, kind));
  await ctx.db
    .updateTable('clusters')
    .set({
      first_seen_at: new Date(T0 - 30 * DAY),
      egress_backfilled_at: new Date(T0 - 30 * DAY),
    })
    .where('id', '=', clusterId)
    .execute();
  vm = new FakeVictoria();
  worker = testWorker(ctx.db, clock, lookupEvaluator, {
    prepareOrg: (id) => ensureDefaultRules(ctx.db, id),
    victoria: vm as unknown as VictoriaQueryClient,
  });
  await cycle(T0 - HOUR); // the default rules
  // A webhook on the rule: every message it would send is an outbox row.
  const channel = await insertChannel(ctx.db, orgId);
  await ctx.db
    .updateTable('alert_rules')
    .set({ channel_ids: [channel] })
    .where('org_id', '=', orgId)
    .execute();
}

async function cycle(at = clock.now) {
  clock.now = at;
  const r = await worker!.runCycle();
  expect(r.errors).toEqual([]);
}

async function alerts(key = RAW) {
  return ctx.db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .select(['s.id', 's.state', 's.fingerprint', 's.labels', 's.details', 's.started_at'])
    .where('r.rule_key', '=', key)
    .where('s.cluster_id', '=', clusterId)
    .orderBy('s.state')
    .orderBy('s.fingerprint')
    .execute();
}
const open = async (key = RAW) =>
  (await alerts(key)).filter((a) => a.state !== 'resolved').map((a) => a.fingerprint);
const messages = async () =>
  Number(
    (
      await ctx.db
        .selectFrom('notifications')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('org_id', '=', orgId)
        .executeTakeFirstOrThrow()
    ).n,
  );

async function expect_(o: {
  pattern?: string;
  port?: number;
  source?: Record<string, string>;
  sources?: Record<string, string>[];
  scope?: Record<string, string>;
}) {
  await ctx.db
    .insertInto('egress_expected')
    .values({
      org_id: orgId,
      cluster_id: clusterId,
      pattern: o.pattern ?? NET,
      port: o.port ?? null,
      source: o.source ? JSON.stringify(o.source) : null,
      sources: o.sources ? JSON.stringify(o.sources) : null,
      scope: o.scope ? JSON.stringify(o.scope) : null,
    })
    .execute();
}

beforeEach(async () => {
  ctx = await createTestContext();
  clock.now = T0;
  worker = undefined;
});
afterEach(async () => {
  await worker?.stop();
  await closeTestContext(ctx);
});

describe('Raw IP egress: one alert per server or namespace × network × port', () => {
  it('Server fleet: 11 process groups on web-01 are one alert; members join and leave silently', async () => {
    await setup('server');
    vm.raw = Array.from({ length: 11 }, (_, i) => series(proc(`worker-${i + 1}`), 5));
    await cycle(T0);
    // Held for RAW_IP_FOR_SECONDS before it fires.
    expect((await alerts()).map((a) => a.state)).toEqual(['pending']);
    await cycle(T0 + RAW_IP_FOR_SECONDS * 1000);
    const [a] = await alerts();
    expect(a).toMatchObject({
      state: 'firing',
      fingerprint: `egressip:web-01>${NET}:80`,
      labels: { node: 'web-01', destination: NET, port: '80' },
      details: {
        destination: NET,
        port: 80,
        class: 'public_network',
        connections: 5,
        threshold: 4,
        memberCount: 11,
      },
    });
    const members = (a!.details as { members: { labels: Record<string, string> }[] }).members;
    expect(members[0]).toEqual({
      labels: { node: 'web-01', workload_kind: 'ProcessGroup', workload: 'worker-1' },
      connections: 5,
    });
    expect(members.map((m) => m.labels.workload)).toEqual(
      [...Array.from({ length: 11 }, (_, i) => `worker-${i + 1}`)].sort(),
    );
    // Messages until now: whatever firing sends. A member joining (2: past the resolve level of an
    // open alert), then two leaving: nothing.
    await cycle(T0 + 20 * MIN);
    const before = await messages();
    vm.raw = [...vm.raw, series(proc('worker-12'), 2)];
    await cycle(T0 + 21 * MIN);
    vm.raw = vm.raw.slice(2);
    await cycle(T0 + 22 * MIN);
    expect(await messages()).toBe(before);
    const [b] = await alerts();
    expect(b!.id).toBe(a!.id);
    expect((b!.details as { memberCount: number }).memberCount).toBe(10);
  });

  it('Server fleet: another port or network is another alert; another server too; containers join their server', async () => {
    await setup('server');
    vm.raw = [
      series(proc('worker-1', '80'), 5),
      series(container('cache', '80'), 6),
      series(proc('worker-1', '443'), 5),
      series(proc('worker-1', '80', 'web-01', '198.51.100.0/24'), 5),
      series(proc('worker-1', '80', 'web-02'), 5),
      series(proc('worker-1', '5432', 'web-01', '10.0.0.0/24'), 99), // private: never
    ];
    await cycle(T0);
    await cycle(T0 + RAW_IP_FOR_SECONDS * 1000);
    expect(await open()).toEqual([
      'egressip:web-01>198.51.100.0/24:80',
      `egressip:web-01>${NET}:443`,
      `egressip:web-01>${NET}:80`,
      `egressip:web-02>${NET}:80`,
    ]);
    const merged = (await alerts()).find((a) => a.fingerprint === `egressip:web-01>${NET}:80`)!;
    expect(merged.details).toMatchObject({ connections: 6, memberCount: 2 });
    // One member keeps its own labels (today's title).
    const single = (await alerts()).find((a) => a.fingerprint === `egressip:web-02>${NET}:80`)!;
    expect(single.labels).toEqual({
      node: 'web-02',
      workload_kind: 'ProcessGroup',
      workload: 'worker-1',
      destination: NET,
      port: '80',
    });
  });

  it('Kubernetes: workloads of one namespace are one alert; another namespace has its own', async () => {
    await setup('kubernetes');
    vm.raw = [
      series(kube('orders'), 5),
      series(kube('billing'), 6),
      series(kube('search', '443', 'catalog'), 6),
    ];
    await cycle(T0);
    await cycle(T0 + RAW_IP_FOR_SECONDS * 1000);
    const list = await alerts();
    expect(
      list.map((a) => [a.fingerprint, (a.details as { memberCount: number }).memberCount]),
    ).toEqual([
      [`egressip:catalog>${NET}:443`, 1],
      [`egressip:shop>${NET}:443`, 2],
    ]);
    expect(list[1]!.labels).toEqual({ namespace: 'shop', destination: NET, port: '443' });
    expect(
      (list[1]!.details as { members: { labels: { workload: string } }[] }).members.map(
        (m) => m.labels.workload,
      ),
    ).toEqual(['billing', 'orders']);
  });

  it('Compose services group by their project', () => {
    expect(rawIpGroup({ compose_project: 'shop', compose_service: 'api' })).toEqual({
      ref: 'compose:shop',
      labels: { compose_project: 'shop' },
    });
    expect(rawIpGroup({ host: 'web-01', container: 'cache' }).ref).toBe('web-01');
    expect(rawIpGroup({ namespace: 'shop', workload_kind: 'Deployment', workload: 'x' }).ref).toBe(
      'shop',
    );
  });
});

describe('Raw IP egress: hold and resolve level', () => {
  it.each(['kubernetes', 'server'] as const)(
    '%s: a new alert needs more than the threshold; an open one stays while above clear',
    async (k) => {
      await setup(k);
      const src = (n: number) => [
        series(k === 'kubernetes' ? kube('orders') : proc('worker-1'), n),
      ];
      // 3 is above clear but not the threshold (4): nothing new opens.
      vm.raw = src(3);
      await cycle(T0);
      await cycle(T0 + 15 * MIN);
      expect(await alerts()).toEqual([]);
      vm.raw = src(5);
      const t1 = T0 + 16 * MIN;
      const fire = t1 + RAW_IP_FOR_SECONDS * 1000;
      await cycle(t1);
      await cycle(fire);
      expect((await alerts()).map((a) => a.state)).toEqual(['firing']);
      // Down to 3, then to just above clear: still open. Down to clear: it resolves.
      vm.raw = src(3);
      await cycle(fire + 4 * MIN);
      await cycle(fire + 5 * MIN);
      vm.raw = src(RAW_IP_CLEAR + 1);
      await cycle(fire + 6 * MIN);
      await cycle(fire + 7 * MIN);
      expect((await alerts()).map((a) => a.state)).toEqual(['firing']);
      vm.raw = src(RAW_IP_CLEAR);
      await cycle(fire + 8 * MIN);
      await cycle(fire + 9 * MIN);
      expect((await alerts()).map((a) => a.state)).toEqual(['resolved']);
    },
  );

  it.each(['kubernetes', 'server'] as const)(
    '%s: the hold needs more than the threshold all along; the resolve level is for a firing alert',
    async (k) => {
      await setup(k);
      const src = (n: number) => [
        series(k === 'kubernetes' ? kube('orders') : proc('worker-1'), n),
      ];
      // One spike past the threshold, then 3 (past the resolve level) for the rest of the hold.
      vm.raw = src(5);
      await cycle(T0);
      vm.raw = src(3);
      for (let t = T0 + MIN; t <= T0 + HOLD + 5 * MIN; t += 5 * MIN) await cycle(t);
      expect(await alerts()).toEqual([]);
    },
  );

  it('clear is optional and below the threshold', () => {
    expect(clearError({ op: '>', value: 4 })).toBeNull();
    expect(clearError({ op: '>', value: 4, clear: 1 })).toBeNull();
    expect(clearError({ op: '>', value: 4, clear: 4 })).toMatch(/less than/);
    expect(clearError({ op: '>', value: 4, clear: 'x' })).toMatch(/number/);
  });

  it('an invalid clear on the rule is an evaluation error, never "condition false"', async () => {
    await setup('server');
    await ctx.db
      .updateTable('alert_rules')
      .set({ condition: JSON.stringify({ op: '>', value: 4, clear: 9 }) })
      .where('org_id', '=', orgId)
      .where('rule_key', '=', RAW)
      .execute();
    vm.raw = [series(proc('worker-1'), 9)];
    clock.now = T0;
    const r = await worker!.runCycle();
    expect(r.errors.join()).toMatch(/clear must be less/);
  });
});

describe('Raw IP egress: the upgrade folds the open per-source alerts, with no message', () => {
  it.each(['kubernetes', 'server'] as const)('%s', async (k) => {
    await setup(k);
    const rule = await ctx.db
      .selectFrom('alert_rules')
      .select('id')
      .where('org_id', '=', orgId)
      .where('rule_key', '=', RAW)
      .executeTakeFirstOrThrow();
    const labelsOf = (name: string, port: string) =>
      k === 'kubernetes'
        ? { namespace: 'shop', workload_kind: 'Deployment', workload: name }
        : { node: 'web-01', workload_kind: 'ProcessGroup', workload: name, port };
    const ref = (name: string) =>
      k === 'kubernetes' ? `shop/Deployment/${name}` : `web-01/ProcessGroup/${name}`;
    const old = async (name: string, port: string, started: number) => {
      const id = newId();
      await ctx.db
        .insertInto('alert_states')
        .values({
          id,
          org_id: orgId,
          rule_id: rule.id,
          cluster_id: clusterId,
          fingerprint: `egress:${ref(name)}>${NET}:${port}`,
          state: 'firing',
          severity: 'warning',
          labels: JSON.stringify({ ...labelsOf(name, port), destination: NET, port }),
          details: JSON.stringify({ destination: NET, port: Number(port), connections: 6 }),
          started_at: new Date(started),
          fired_at: new Date(started),
          last_notified_at: new Date(T0 - HOUR),
          notified_firing: true,
          notify_seq: 1,
        })
        .execute();
      return id;
    };
    const oldest = await old('worker-1', '443', T0 - 3 * DAY);
    await old('worker-2', '443', T0 - DAY);
    await old('worker-3', '443', T0 - 2 * HOUR);
    const otherPort = await old('worker-1', '8443', T0 - 2 * HOUR);
    const src = (name: string, port: string) =>
      k === 'kubernetes' ? kube(name, port) : proc(name, port);
    vm.raw = [
      series(src('worker-1', '443'), 6),
      series(src('worker-2', '443'), 6),
      series(src('worker-3', '443'), 6),
      series(src('worker-1', '8443'), 6),
    ];
    const group = k === 'kubernetes' ? 'shop' : 'web-01';
    await cycle(T0);
    await cycle(T0 + MIN);
    const list = await alerts();
    expect(list.filter((a) => a.state === 'firing').map((a) => [a.id, a.fingerprint])).toEqual([
      [oldest, `egressip:${group}>${NET}:443`],
      [otherPort, `egressip:${group}>${NET}:8443`],
    ]);
    expect(list.filter((a) => a.state === 'resolved')).toHaveLength(2);
    expect(
      (list.find((a) => a.id === oldest)!.details as { memberCount: number }).memberCount,
    ).toBe(3);
    // The upgrade sent nothing: no firing, no resolved, no reminder.
    expect(await messages()).toBe(0);
  });
});

describe('Raw IP egress: expectations for raw addresses', () => {
  const pe = (o: Partial<ParsedExpectation>): ParsedExpectation => {
    const p = parsePattern(o.pattern ?? NET);
    if (!p.ok) throw new Error(p.reason);
    return {
      id: 'e',
      kind: 'expected',
      pattern: NET,
      port: null,
      source: null,
      sources: null,
      scope: null,
      alert_state_id: null,
      created_by: null,
      created_at: new Date(T0),
      comment: null,
      ...o,
      parsed: p.pattern,
    };
  };
  const row = (source: Record<string, string>) => ({
    source,
    destination: NET,
    port: 80,
    destination_class: 'public_network',
  });
  const w1 = { host: 'web-01', workload_kind: 'ProcessGroup', workload: 'worker-1' };
  const w2 = { host: 'web-01', workload_kind: 'ProcessGroup', workload: 'worker-2' };
  const other = { host: 'web-02', workload_kind: 'ProcessGroup', workload: 'worker-1' };
  const orders = { namespace: 'shop', workload_kind: 'Deployment', workload: 'orders' };

  it('covers one source, any of some sources, a scope (server, namespace) or everything', () => {
    expect(covers(pe({ source: w1 }), row(w1))).toBe(true);
    expect(covers(pe({ source: w1 }), row(w2))).toBe(false);
    expect(covers(pe({ sources: [w2, w1] }), row(w1))).toBe(true);
    expect(covers(pe({ sources: [w2] }), row(w1))).toBe(false);
    expect(covers(pe({ scope: { node: 'web-01' } }), row(w2))).toBe(true);
    expect(covers(pe({ scope: { node: 'web-01' } }), row(other))).toBe(false);
    expect(covers(pe({ scope: { namespace: 'shop' } }), row(orders))).toBe(true);
    expect(covers(pe({ scope: { namespace: 'other' } }), row(orders))).toBe(false);
    expect(covers(pe({}), row(other))).toBe(true);
    expect(covers(pe({ pattern: '198.51.100.0/24' }), row(w1))).toBe(false);
  });

  it('Server fleet: covered members are left out; all covered, the alert ends; another server stays', async () => {
    await setup('server');
    vm.raw = [
      series(proc('worker-1'), 5),
      series(proc('worker-2'), 5),
      series(proc('worker-3'), 5),
      series(proc('worker-1', '80', 'web-02'), 6),
    ];
    await cycle(T0);
    await cycle(T0 + HOLD);
    expect(await open()).toEqual([`egressip:web-01>${NET}:80`, `egressip:web-02>${NET}:80`]);
    // These sources: the rest stays, with fewer members.
    await expect_({ sources: [w1, w2] });
    await cycle(T0 + HOLD + 1 * MIN);
    const part = (await alerts()).find((a) => a.fingerprint === `egressip:web-01>${NET}:80`)!;
    expect(part).toMatchObject({ state: 'firing', details: { memberCount: 1, connections: 5 } });
    // Everything on web-01: the alert disappears; web-02's stays.
    await expect_({ scope: { node: 'web-01' } });
    await cycle(T0 + HOLD + 2 * MIN);
    await cycle(T0 + HOLD + 3 * MIN);
    expect(await open()).toEqual([`egressip:web-02>${NET}:80`]);
    // The whole fleet, one port: nothing left.
    await expect_({ port: 80 });
    await cycle(T0 + HOLD + 4 * MIN);
    await cycle(T0 + HOLD + 5 * MIN);
    expect(await open()).toEqual([]);
  });

  it('Kubernetes: one workload, then the namespace', async () => {
    await setup('kubernetes');
    vm.raw = [series(kube('orders'), 5), series(kube('billing'), 5)];
    await cycle(T0);
    await cycle(T0 + HOLD);
    expect(await open()).toEqual([`egressip:shop>${NET}:443`]);
    await expect_({ source: orders });
    await cycle(T0 + HOLD + 1 * MIN);
    expect((await alerts())[0]!.details).toMatchObject({ memberCount: 1 });
    await expect_({ scope: { namespace: 'shop' } });
    await cycle(T0 + HOLD + 2 * MIN);
    await cycle(T0 + HOLD + 3 * MIN);
    expect(await open()).toEqual([]);
  });

  it('Large upload still fires for an expected network', async () => {
    await setup('kubernetes');
    await expect_({});
    await ctx.db
      .insertInto('egress_destinations')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: clusterId,
        source: JSON.stringify(orders),
        destination: NET,
        dst_kind: 'external',
        port: 443,
        destination_class: 'public_network',
        first_seen: new Date(T0 - HOUR),
        last_seen: new Date(T0),
      })
      .execute();
    vm.sent = [series({ ...kube('orders'), dir: 'sent' }, 200 * 2 ** 20)];
    await cycle(T0);
    expect(await open(UPLOAD)).toHaveLength(1);
  });
});

describe('POST /egress/expected with alertId', () => {
  let cookie: string;
  beforeEach(async () => {
    cookie = await setupAdmin(ctx.app);
  });

  async function apiCluster(kind: 'kubernetes' | 'server') {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: cookie },
      payload: { name: kind === 'server' ? 'acme-fleet' : 'prod', kind },
    });
    clusterId = res.json().cluster.id as string;
    ({ org_id: orgId } = await ctx.db
      .selectFrom('clusters')
      .select('org_id')
      .where('id', '=', clusterId)
      .executeTakeFirstOrThrow());
    await ensureDefaultRules(ctx.db, orgId);
    const rule = await ctx.db
      .selectFrom('alert_rules')
      .select('id')
      .where('org_id', '=', orgId)
      .where('rule_key', '=', RAW)
      .executeTakeFirstOrThrow();
    return rule.id;
  }

  async function mergedAlert(ruleId: string, kind: 'kubernetes' | 'server') {
    const id = newId();
    const members =
      kind === 'server'
        ? [
            { labels: { node: 'web-01', workload_kind: 'ProcessGroup', workload: 'worker-1' } },
            { labels: { node: 'web-01', workload_kind: 'ProcessGroup', workload: 'worker-2' } },
          ]
        : [
            { labels: { namespace: 'shop', workload_kind: 'Deployment', workload: 'billing' } },
            { labels: { namespace: 'shop', workload_kind: 'Deployment', workload: 'orders' } },
          ];
    await ctx.db
      .insertInto('alert_states')
      .values({
        id,
        org_id: orgId,
        rule_id: ruleId,
        cluster_id: clusterId,
        fingerprint: `egressip:${kind === 'server' ? 'web-01' : 'shop'}>${NET}:80`,
        state: 'firing',
        severity: 'warning',
        labels: JSON.stringify(
          kind === 'server'
            ? { node: 'web-01', destination: NET, port: '80' }
            : { namespace: 'shop', destination: NET, port: '80' },
        ),
        details: JSON.stringify({
          destination: NET,
          port: 80,
          class: 'public_network',
          connections: 8,
          threshold: 4,
          members: members.map((m) => ({ ...m, connections: 4 })),
          memberCount: 2,
        }),
        started_at: new Date(Date.now() - HOUR),
        fired_at: new Date(Date.now() - HOUR),
        notified_firing: true,
        last_notified_at: new Date(Date.now() - HOUR),
        notify_seq: 1,
      })
      .execute();
    return id;
  }

  const mark = (body: Record<string, unknown>) =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/v1/egress/expected',
      cookies: { wl_session: cookie },
      payload: body,
    });
  const state = (id: string) =>
    ctx.db
      .selectFrom('alert_states')
      .select(['state', 'resolved_reason', 'resolved_by', 'resolved_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  it.each(['kubernetes', 'server'] as const)(
    '%s: the scope covers the whole alert: resolved now, no message, as expected, by me, recorded',
    async (k) => {
      const ruleId = await apiCluster(k);
      const alertId = await mergedAlert(ruleId, k);
      const notesBefore = await messages();
      const res = await mark({
        cluster: clusterId,
        pattern: NET,
        port: 80,
        scope: k === 'server' ? { node: 'web-01' } : { namespace: 'shop' },
        comment: 'Our CDN',
        alertId,
      });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json()).toMatchObject({
        alertResolved: true,
        expectation: {
          scope: k === 'server' ? { node: 'web-01' } : { namespace: 'shop' },
          sources: null,
          source: null,
          comment: 'Our CDN',
          alertStateId: alertId,
          createdBy: expect.any(String),
        },
      });
      const s = await state(alertId);
      expect(s.state).toBe('resolved');
      expect(s.resolved_reason).toBe('expected');
      expect(s.resolved_by).toBeTruthy();
      expect(await messages()).toBe(notesBefore);
      const act = await ctx.db
        .selectFrom('alert_activity')
        .select(['kind', 'user_id', 'rule_id', 'org_id'])
        .where('alert_state_id', '=', alertId)
        .execute();
      expect(act).toEqual([
        { kind: 'marked_expected', user_id: s.resolved_by, rule_id: ruleId, org_id: orgId },
      ]);
      // GET lists it with who and why, and changes nothing.
      const before = await ctx.db.selectFrom('egress_expected').selectAll().execute();
      const got = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/egress/expected',
        query: { cluster: clusterId },
        cookies: { wl_session: cookie },
      });
      expect(got.statusCode).toBe(200);
      expect(got.json().items[0]).toMatchObject({ comment: 'Our CDN', alertStateId: alertId });
      expect(await ctx.db.selectFrom('egress_expected').selectAll().execute()).toEqual(before);
      expect(await state(alertId)).toEqual(s);
    },
  );

  it('Server fleet: these sources, only one of two members: the alert stays open, the action is recorded', async () => {
    const ruleId = await apiCluster('server');
    const alertId = await mergedAlert(ruleId, 'server');
    const res = await mark({
      cluster: clusterId,
      pattern: NET,
      sources: [{ host: 'web-01', workloadKind: 'ProcessGroup', workload: 'worker-1' }],
      alertId,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().alertResolved).toBe(false);
    expect(res.json().expectation.sources).toEqual([
      { host: 'web-01', workloadKind: 'ProcessGroup', workload: 'worker-1' },
    ]);
    expect((await state(alertId)).state).toBe('firing');
    expect(
      await ctx.db
        .selectFrom('alert_activity')
        .select('kind')
        .where('alert_state_id', '=', alertId)
        .execute(),
    ).toEqual([{ kind: 'marked_expected' }]);
  });

  it('validation: one of source, sources or scope; a scope in the cluster’s vocabulary; the alert of this cluster', async () => {
    await apiCluster('kubernetes');
    const two = await mark({
      cluster: clusterId,
      pattern: NET,
      scope: { namespace: 'shop' },
      source: { namespace: 'shop', workloadKind: 'Deployment', workload: 'orders' },
    });
    expect(two.statusCode).toBe(400);
    const wrong = await mark({ cluster: clusterId, pattern: NET, scope: { node: 'web-01' } });
    expect(wrong.statusCode).toBe(400);
    const missing = await mark({ cluster: clusterId, pattern: NET, alertId: newId() });
    expect(missing.statusCode).toBe(404);
  });
});
