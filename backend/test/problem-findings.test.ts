// SPDX-License-Identifier: AGPL-3.0-only
// The list holds what the sidebar's badges count (ADR-334): certificates, scheduled jobs and
// applications that need a look with no alert of their own (the rules can be off), each once: an
// alert and its object are one row, a silence hides the row, and another namespace's reader
// doesn't see it. On a Server fleet and a Kubernetes cluster, from stored rows and a fixed clock.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/index.js';
import { newId } from '../src/lib/ids.js';
import type { ApplicationFinding } from '../src/modules/overview/findings.js';
import { clusterProblems } from '../src/modules/overview/problems-input.js';
import { closeTestContext, createTestContext, type TestContext } from './helpers.js';
import { createOrgCluster, insertRule } from './support/alerts.js';

const NOW = Date.UTC(2026, 11, 25, 12);
const DAY = 86_400_000;
const HOUR = 3_600_000;

let ctx: TestContext;
let db: Database;
beforeEach(async () => {
  ctx = await createTestContext();
  db = ctx.db;
});
afterEach(() => closeTestContext(ctx));

const listOf = (
  o: { orgId: string; clusterId: string },
  kind: 'kubernetes' | 'server',
  apps: ApplicationFinding[] = [],
  namespaces?: string[],
) =>
  clusterProblems(
    db,
    async () => [],
    { id: o.clusterId, name: 'fleet', kind, orgId: o.orgId },
    NOW,
    namespaces,
    async () => apps,
  );

async function certificate(
  o: { orgId: string; clusterId: string },
  name: string,
  days: number,
  over: object = {},
) {
  const certId = newId().replace(/-/g, '').slice(-16);
  await db
    .insertInto('certificates')
    .values({
      org_id: o.orgId,
      cluster_id: o.clusterId,
      node: 'web-1',
      cert_id: certId,
      fingerprint: certId.repeat(4),
      names: [name],
      issuer_org: "Let's Encrypt",
      not_before: new Date(NOW + (days - 90) * DAY),
      not_after: new Date(NOW + days * DAY),
      chain: 'complete',
      endpoints: JSON.stringify([{ kind: 'service', workload: 'nginx.service', port: 443 }]),
      ...over,
    } as never)
    .execute();
  return certId;
}

async function job(
  o: { orgId: string; clusterId: string },
  name: string,
  state: string,
  over: object = {},
  runs: [hoursAgo: number, result: string, code: number][] = [],
) {
  const jobId = newId().replace(/-/g, '').slice(-16);
  const node = (over as { node?: string }).node ?? 'web-1';
  await db
    .insertInto('scheduled_jobs')
    .values({
      org_id: o.orgId,
      cluster_id: o.clusterId,
      node,
      job_id: jobId,
      kind: 'timer',
      name,
      state,
      enabled: true,
      every_sec: 3600,
      ...over,
    } as never)
    .execute();
  if (runs.length)
    await db
      .insertInto('job_runs')
      .values(
        runs.map(([h, result, code]) => ({
          org_id: o.orgId,
          cluster_id: o.clusterId,
          node,
          job_id: jobId,
          started_at: new Date(NOW - h * HOUR),
          ended_at: new Date(NOW - h * HOUR + 5000),
          code,
          result,
        })) as never,
      )
      .execute();
  return jobId;
}

async function fire(
  o: { orgId: string; clusterId: string },
  ruleKey: string,
  labels: Record<string, string>,
  details: object,
  silenced = false,
) {
  const ruleId = await insertRule(db, o.orgId, { rule_key: ruleKey, name: ruleKey });
  await db
    .insertInto('alert_states')
    .values({
      id: newId(),
      org_id: o.orgId,
      rule_id: ruleId,
      cluster_id: o.clusterId,
      fingerprint: newId(),
      severity: 'warning',
      state: 'firing',
      silenced,
      labels: JSON.stringify(labels),
      details: JSON.stringify(details),
      started_at: new Date(NOW - HOUR),
      fired_at: new Date(NOW - HOUR),
    } as never)
    .execute();
}

describe('on a Server fleet', () => {
  it('lists the certificates and jobs the badges count, with every rule off', async () => {
    const o = await createOrgCluster(db, 'server', 'fleet');
    await certificate(o, 'follizo.com', -30);
    await certificate(o, 'shop.demo', 11);
    await certificate(o, 'api.shop.demo', 60, { chain: 'incomplete' });
    await certificate(o, 'fine.demo', 60);
    await job(o, 'certbot.timer', 'failed', { failed_streak: 3 }, [
      [1, 'failed', 2],
      [2, 'failed', 2],
      [3, 'failed', 2],
      [4, 'success', 0],
    ]);
    await job(o, 'motd.timer', 'missed', { missed_runs: 2, missed_at: new Date(NOW - 2 * DAY) });
    await job(o, 'working.timer', 'working');
    const p = await listOf(o, 'server');
    const by = Object.fromEntries(p.items.map((i) => [i.about.name, i]));
    expect(Object.keys(by).sort()).toEqual([
      'api.shop.demo',
      'certbot.timer',
      'follizo.com',
      'motd.timer',
      'shop.demo',
    ]);
    expect(p.rows).toBe(5);
    // Expired: broken since the day it expired. Expiring: soon, and it hasn't begun.
    expect(by['follizo.com']).toMatchObject({
      class: 'broken',
      kind: 'certificate',
      severity: 'critical',
      since: new Date(NOW - 30 * DAY).toISOString(),
      about: { where: 'web-1' },
      facts: { servedAt: ['nginx.service :443'], renewedBy: 'certbot.timer' },
    });
    expect(by['shop.demo']).toMatchObject({ class: 'soon', since: null });
    expect(by['api.shop.demo']).toMatchObject({ class: 'broken', rule: { key: 'cert.problem' } });
    expect(by['certbot.timer']).toMatchObject({
      class: 'broken',
      kind: 'job',
      since: new Date(NOW - 3 * HOUR).toISOString(),
      facts: { failedRuns: 3, exitCode: 2 },
    });
    expect(by['motd.timer']).toMatchObject({ class: 'broken', facts: { missed: 2 } });
  });

  it('is one row with its alert, and gone with a silenced one', async () => {
    const o = await createOrgCluster(db, 'server', 'fleet');
    const cert = await certificate(o, 'follizo.com', -30);
    const failed = await job(o, 'backup.timer', 'failed', { failed_streak: 1 });
    await fire(
      o,
      'cert.expiring',
      { node: 'web-1', certificate: 'follizo.com' },
      { certId: cert, value: -30 * 86_400, notAfter: new Date(NOW - 30 * DAY).toISOString() },
    );
    await fire(o, 'job.failed', { node: 'web-1', job: 'backup.timer' }, { jobId: failed }, true);
    const p = await listOf(o, 'server');
    expect(p.items).toHaveLength(1);
    expect(p.items[0]).toMatchObject({
      source: 'alert',
      class: 'broken',
      since: new Date(NOW - 30 * DAY).toISOString(),
    });
    expect(p.silenced).toBe(1);
  });

  it('is hidden by a snooze of that one thing, and only that one', async () => {
    const o = await createOrgCluster(db, 'server', 'fleet');
    await certificate(o, 'a.demo', -1);
    await certificate(o, 'b.demo', -1);
    const rule = await insertRule(db, o.orgId, { rule_key: 'cert.expiring', enabled: false });
    expect((await listOf(o, 'server')).items.map((i) => i.rule?.id)).toEqual([rule, rule]);
    const silence = (over: object) => ({
      id: newId(),
      org_id: o.orgId,
      matchers: JSON.stringify({
        rule,
        cluster: o.clusterId,
        node: 'web-1',
        certificate: 'a.demo',
      }),
      starts_at: new Date(NOW - HOUR),
      ends_at: new Date(NOW + HOUR),
      comment: '',
      ...over,
    });
    await db
      .insertInto('silences')
      .values(silence({ ends_at: new Date(NOW - 1) }) as never)
      .execute();
    expect((await listOf(o, 'server')).rows).toBe(2);
    await db
      .insertInto('silences')
      .values(silence({}) as never)
      .execute();
    const p = await listOf(o, 'server');
    expect(p.items.map((i) => i.about.name)).toEqual(['b.demo']);
    expect(p.silenced).toBe(1);
  });

  it('lists an application that needs a look, once', async () => {
    const o = await createOrgCluster(db, 'server', 'fleet');
    const app = (id: string, health: string, finding?: object): ApplicationFinding =>
      ({
        id,
        type: 'redis',
        name: `redis-${id.slice(-4)}`,
        product: null,
        cluster: { id: o.clusterId },
        health,
        reason: { code: 'connected', facts: {} },
        finding: finding ?? null,
      }) as ApplicationFinding;
    const [bad, slow, fine] = [newId(), newId(), newId()];
    const apps = [
      app(bad, 'critical', { code: 'replica_down', facts: { n: 1 } }),
      app(slow, 'warning', { code: 'evicting', facts: { perMin: 330 } }),
      app(fine, 'ok'),
    ];
    const p = await listOf(o, 'server', apps);
    expect(p.items.map((i) => [i.about.id, i.class, i.facts.finding])).toEqual([
      [bad, 'broken', 'replica_down'],
      [slow, 'slower', 'evicting'],
    ]);
    await fire(o, 'test.fake', { service: slow, service_name: 'redis' }, { value: 5 });
    const again = await listOf(o, 'server', apps);
    expect(again.items.map((i) => [i.source, i.about.id])).toEqual([
      ['object', bad],
      ['alert', slow],
    ]);
  });

  it("reads when an application's finding began, never from words for the reader", async () => {
    const o = await createOrgCluster(db, 'server', 'fleet');
    const at = Math.floor(Date.now() / 1000) - 180;
    const iso = new Date(at * 1000).toISOString();
    const app = (code: string, facts: object, reason?: object): ApplicationFinding =>
      ({
        id: newId(),
        type: 'kafka',
        name: 'kafka',
        product: null,
        cluster: { id: o.clusterId },
        health: 'critical',
        reason: reason ?? { code: 'connected', facts: {} },
        finding: reason ? null : { code, facts },
      }) as ApplicationFinding;
    // Kafka's and RabbitMQ's pages write `since` for the reader, with the time in `sinceAt`.
    const p = await listOf(o, 'server', [
      app('group_no_members', { group: 'audit', since: '3 min ago', sinceAt: at }),
      app('queue_no_consumers', { queue: 'mail', since: '3 min ago' }),
      app('', {}, { code: 'collector_stopped', facts: { since: iso } }),
      app('no_time', { since: null, sinceAt: null }),
    ]);
    const since = Object.fromEntries(p.items.map((i) => [i.facts.finding, i.since]));
    expect(since).toEqual({
      group_no_members: iso,
      queue_no_consumers: null,
      collector_stopped: iso,
      no_time: null,
    });
  });
});

describe('on a Kubernetes cluster', () => {
  it("lists a CronJob by its namespace, once with its alert, and not to another namespace's reader", async () => {
    const o = await createOrgCluster(db, 'kubernetes', 'prod');
    await job(o, 'shop/report', 'failed', { node: '', kind: 'cronjob', failed_streak: 5 });
    const p = await listOf(o, 'kubernetes');
    expect(p.items[0]).toMatchObject({
      kind: 'job',
      about: { name: 'report', where: 'shop' },
      labels: { namespace: 'shop', workload: 'report', workload_kind: 'CronJob' },
    });
    expect((await listOf(o, 'kubernetes', [], ['shop'])).rows).toBe(1);
    expect((await listOf(o, 'kubernetes', [], ['other'])).rows).toBe(0);
    await fire(o, 'k8s.pod.crashloop', { namespace: 'shop', workload: 'report' }, {});
    expect((await listOf(o, 'kubernetes')).items.map((i) => i.source)).toEqual(['alert']);
  });
});
