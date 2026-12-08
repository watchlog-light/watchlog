// SPDX-License-Identifier: AGPL-3.0-only
// MongoDB's application-thread eviction (1.11.2, ADR-275), on a Kubernetes cluster and a
// Server fleet. "Above 0" fired on a healthy 8.0 server, whose application threads spend a
// few microseconds a second evicting, and showed it as "0/s". Now: that server stays quiet,
// real pressure fires with its share of time, MongoDB before 8.0 has the pages rule, and the
// upgrade moves rules at the old default and adds the pages rule beside each.
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import { lookupEvaluator } from '../src/modules/alerts/rules.js';
import { alertText } from '../src/modules/alerts/text.js';
import {
  closeTestContext,
  createTestContext,
  setupAdmin,
  TEST_VM_URL,
  type TestContext,
} from './helpers.js';
import { createOrgCluster, insertChannel, insertRule, testWorker } from './support/alerts.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = `mongo-evict-${Date.now()}`;
const MIN = 60_000;
const A = Math.floor((Date.now() - 30 * MIN) / 15_000) * 15_000;
const vm = new VictoriaQueryClient(TEST_VM_URL);
const up = readFileSync(
  new URL('../migrations/1798400000000_mongodb-eviction-rules.sql', import.meta.url),
  'utf8',
).split('-- Down Migration')[0]!;

let ctx: TestContext;
let cookie: string;
beforeEach(async () => {
  ctx = await createTestContext();
  cookie = await setupAdmin(ctx.app);
});
afterEach(() => closeTestContext(ctx));
afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});

const api = (method: string, url: string, payload?: object) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    cookies: { wl_session: cookie },
    ...(payload ? { payload } : {}),
  });

/** A counter that grows `perSecond` a second from `start`, every 15 s for 25 minutes. */
async function counter(
  clusterId: string,
  name: string,
  service: string,
  start: number,
  perSecond: number,
) {
  const series: TestSeries[] = [];
  for (let t = A; t <= A + 25 * MIN; t += 15_000) {
    series.push({
      labels: { __name__: name, run: RUN, service, service_type: 'mongodb' },
      value: start + ((t - A) / 1000) * perSecond,
      timestampMs: t,
    });
  }
  await vm.write(authorisedScope(clusterId), encode(series));
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

describe.each(['kubernetes', 'server'] as const)('MongoDB eviction rules: %s', (kind) => {
  const target = (name: string) =>
    kind === 'kubernetes'
      ? {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: name,
          port: 27017,
        }
      : {
          kind: 'compose',
          host: 'srv-1',
          compose_project: 'shop',
          compose_service: name,
          port: 27017,
        };

  it('a healthy server stays quiet; pressure fires with its share of time; pages before 8.0', async () => {
    const res = await api('POST', '/clusters', { name: 'prod', kind });
    const clusterId = res.json().cluster.id as string;
    const monitor = async (name: string) => {
      const r = await api('POST', '/applications', {
        clusterId,
        type: 'mongodb',
        target: target(name),
        defaultAlerts: ['mongodb_app_eviction', 'mongodb_app_evicted_pages'],
      });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().application.id as string;
    };
    const healthy = await monitor('mongo-healthy');
    const pressed = await monitor('mongo-pressed');
    const older = await monitor('mongo-older');
    // The reviewer's 8.0 server as measured (12.865 s since start, 15 µs a second at most).
    await counter(
      clusterId,
      'watchlog_mongodb_app_eviction_seconds_total',
      healthy,
      12.865,
      0.000015,
    );
    // Application threads evicting 100 ms of every second.
    await counter(clusterId, 'watchlog_mongodb_app_eviction_seconds_total', pressed, 40, 0.1);
    // MongoDB 7.0: 5 pages a second evicted by application threads.
    await counter(clusterId, 'watchlog_mongodb_app_evicted_pages_total', older, 1000, 5);

    const clock = { now: A + 10 * MIN };
    const worker = testWorker(ctx.db, clock, lookupEvaluator, { victoria: vm });
    for (let i = 0; i < 14; i++) {
      await worker.runCycle();
      clock.now += 30_000;
    }
    await worker.stop();
    const open = await ctx.db
      .selectFrom('alert_states as s')
      .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
      .select(['r.name', 'r.metric', 's.state', 's.labels', 's.details'])
      .where('s.state', '<>', 'resolved')
      .execute();
    const of = (svc: string) =>
      open.filter((s) => (s.labels as { service?: string }).service === svc);
    // Nothing for the healthy server: not firing, not pending.
    expect(of(healthy)).toEqual([]);
    expect(of(pressed).map((s) => [s.metric, s.state])).toEqual([
      ['mongodb.cache.app_eviction', 'firing'],
    ]);
    expect(of(older).map((s) => [s.metric, s.state])).toEqual([
      ['mongodb.cache.app_evicted_pages', 'firing'],
    ]);
    const hot = of(pressed)[0]!;
    expect(hot.details).toMatchObject({ summary: '10 %', threshold: 0.05 });
    expect(
      alertText({
        ruleKey: null,
        ruleName: hot.name,
        metric: hot.metric,
        labels: hot.labels as Record<string, string>,
        details: hot.details as Record<string, unknown>,
        cluster: { name: 'prod' },
        now: clock.now,
      }),
    ).toEqual({
      title: `MongoDB application threads evicting from the cache: shop/mongo-pressed at 10 %`,
      why: 'above 5 % · for 5 min',
    });
    expect((of(older)[0]!.details as { summary: string }).summary).toBe('5/s');
  });

  it('the upgrade: the old default moves, an edited rule keeps its own, the pages rule joins each', async () => {
    const { orgId, clusterId } = await createOrgCluster(ctx.db, kind);
    const channel = await insertChannel(ctx.db, orgId);
    const old = {
      type: 'threshold',
      rule_key: null,
      default_key: 'mongodb_app_eviction',
      metric: 'mongodb.cache.app_eviction',
      cluster_id: clusterId,
      name: 'MongoDB application threads evicting from the cache',
      for_seconds: 300,
      severity: 'warning',
      channel_ids: [channel],
    };
    const atDefault = await insertRule(ctx.db, orgId, {
      ...old,
      scope: JSON.stringify({ service: 'svc-a' }),
      condition: JSON.stringify({ op: '>', value: 0 }),
      enabled: true,
    });
    const edited = await insertRule(ctx.db, orgId, {
      ...old,
      scope: JSON.stringify({ service: 'svc-b' }),
      condition: JSON.stringify({ op: '>', value: 0.5 }),
      enabled: false,
    });
    await sql.raw(up).execute(ctx.db);
    // Twice: the pages rule is added once per service.
    await sql.raw(up).execute(ctx.db);

    const rules = await ctx.db
      .selectFrom('alert_rules')
      .select([
        'id',
        'default_key',
        'metric',
        'condition',
        'enabled',
        'channel_ids',
        'scope',
        'cluster_id',
      ])
      .where('org_id', '=', orgId)
      .execute();
    expect(rules.find((r) => r.id === atDefault)!.condition).toEqual({ op: '>', value: 0.05 });
    expect(rules.find((r) => r.id === edited)!.condition).toEqual({ op: '>', value: 0.5 });
    const pages = rules
      .filter((r) => r.default_key === 'mongodb_app_evicted_pages')
      .map((r) => ({
        service: (r.scope as { service: string }).service,
        metric: r.metric,
        condition: r.condition,
        enabled: r.enabled,
        channels: r.channel_ids,
        cluster: r.cluster_id,
      }))
      .sort((a, b) => a.service.localeCompare(b.service));
    expect(pages).toEqual([
      {
        service: 'svc-a',
        metric: 'mongodb.cache.app_evicted_pages',
        condition: { op: '>', value: 1 },
        enabled: true,
        channels: [channel],
        cluster: clusterId,
      },
      {
        service: 'svc-b',
        metric: 'mongodb.cache.app_evicted_pages',
        condition: { op: '>', value: 1 },
        enabled: false,
        channels: [channel],
        cluster: clusterId,
      },
    ]);
  });
});
