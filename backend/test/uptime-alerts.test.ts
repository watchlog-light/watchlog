// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's alerts (ADR-290): the three default rules through the existing engine, evaluated
// once per organisation (their alerts have no cluster), one alert per monitor, sent to the
// rule's channels and the monitor's own. A monitor whose checker isn't reporting is held, never
// called down; a linked monitor carries its thing's Why in the alert and keeps it on its
// incident. Time is passed in; nothing waits.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { evaluateOrg } from '../src/modules/alerts/engine.js';
import { buildOutboxRows, type MessagePayload } from '../src/modules/alerts/outbox.js';
import { renderMessage } from '../src/modules/alerts/render.js';
import { ensureDefaultRules, lookupEvaluator } from '../src/modules/alerts/rules.js';
import { alertText } from '../src/modules/alerts/text.js';
import type { CausesAnswer } from '../src/modules/causes/engine.js';
import { UPTIME_RULES, useUptimeWhy } from '../src/modules/uptime/alerts.js';
import { WHY_EVERY_MS, type WhyAsk } from '../src/modules/uptime/why.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  type TestContext,
} from './helpers.js';
import { createOrgCluster, insertChannel, T0 } from './support/alerts.js';

const MIN = 60_000;
const DAY = 86_400_000;

let ctx: TestContext;
let orgId: string;
let clusterId: string;
beforeEach(async () => {
  ctx = await createTestContext();
  ({ orgId, clusterId } = await createOrgCluster(ctx.db, 'kubernetes', 'prod'));
  // The prober's gaps are the installation's, not an org's: none left from another test.
  await ctx.db.deleteFrom('uptime_prober_gaps').execute();
  await ensureDefaultRules(ctx.db, orgId, UPTIME_RULES);
  useUptimeWhy(null);
});
afterEach(async () => {
  useUptimeWhy(null);
  await closeTestContext(ctx);
});

async function monitor(over: Record<string, unknown> = {}): Promise<string> {
  const id = newId();
  await ctx.db
    .insertInto('uptime_monitors')
    .values({
      id,
      org_id: orgId,
      name: 'Checkout',
      kind: 'http',
      target: 'https://shop.example.com/checkout',
      host: 'shop.example.com',
      interval_s: 60,
      checker: 'cloud',
      state: 'up',
      state_since: new Date(T0 - 60 * MIN),
      ...over,
    })
    .execute();
  return id;
}

async function goDown(id: string, at: number, error = 'timeout after 10 s') {
  await ctx.db
    .updateTable('uptime_monitors')
    .set({
      state: 'down',
      state_since: new Date(at),
      state_error_kind: 'timeout',
      state_error: error,
    })
    .where('id', '=', id)
    .execute();
  await ctx.db
    .insertInto('uptime_incidents')
    .values({
      id: newId(),
      org_id: orgId,
      monitor_id: id,
      kind: 'down',
      started_at: new Date(at),
      error_kind: 'timeout',
      error,
    })
    .execute();
}

const evaluate = (now: number) =>
  evaluateOrg({ db: ctx.db, evaluators: lookupEvaluator }, orgId, now, () => true);

const alerts = () =>
  ctx.db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .select([
      's.id',
      's.state',
      's.severity',
      's.cluster_id',
      's.labels',
      's.details',
      'r.rule_key',
    ])
    .where('s.org_id', '=', orgId)
    .orderBy('s.created_at')
    .execute();

const messages = () =>
  ctx.db
    .selectFrom('notifications')
    .select(['channel_id', 'kind', 'cluster_id', 'payload'])
    .where('org_id', '=', orgId)
    .orderBy('created_at')
    .execute();

describe('uptime.down', () => {
  it("fires at once with no cluster, says the check's error, and goes to the monitor's channels", async () => {
    const mine = await insertChannel(ctx.db, orgId, 'email', { to: 'ops@acme.example' });
    const other = await insertChannel(ctx.db, orgId, 'slack');
    const id = await monitor({ channel_ids: [mine] });
    await goDown(id, T0 - 2 * MIN);

    const res = await evaluate(T0);
    expect(res.errors).toEqual([]);
    const [a] = await alerts();
    expect(a).toMatchObject({
      state: 'firing',
      severity: 'critical',
      cluster_id: null,
      rule_key: 'uptime.down',
      labels: { monitor_id: id, monitor: 'Checkout' },
    });
    expect(a!.details).toMatchObject({
      summary: 'timeout after 10 s',
      checker: 'WatchLog Cloud',
      channelIds: [mine],
    });

    // Only the monitor's channel: the rule has none, the other channel isn't the monitor's.
    const sent = await messages();
    expect(sent.map((m) => [m.channel_id, m.kind, m.cluster_id])).toEqual([[mine, 'firing', null]]);
    expect(sent.some((m) => m.channel_id === other)).toBe(false);
    const p = sent[0]!.payload as unknown as MessagePayload;
    expect(p.cluster).toEqual({ id: null, name: 'Uptime', kind: 'uptime' });

    // The words: the monitor, its error, where it is checked from; the link is its page.
    const text = alertText({
      ruleKey: 'uptime.down',
      ruleName: 'Uptime monitor down',
      labels: a!.labels as Record<string, string>,
      details: a!.details as Record<string, unknown>,
      cluster: { name: 'Uptime' },
      now: T0,
    });
    expect(text.title).toBe('Checkout is down');
    expect(text.why).toBe('timeout after 10 s · checked from WatchLog Cloud');
    const msg = renderMessage(p, 'https://cloud.watchlog.example');
    expect(msg.subject).toBe('[Critical] Checkout is down');
    expect(msg.items[0]!.link).toBe(`https://cloud.watchlog.example/uptime/${id}`);
    expect(msg.items[0]!.context).not.toContain('cluster');
    expect(msg.text).not.toContain('cluster Uptime');

    // Up again: resolved (after the engine's two false cycles), to the same channel.
    await ctx.db.updateTable('uptime_monitors').set({ state: 'up' }).where('id', '=', id).execute();
    await evaluate(T0 + MIN);
    await evaluate(T0 + 2 * MIN);
    expect((await alerts())[0]!.state).toBe('resolved');
    expect((await messages()).map((m) => [m.channel_id, m.kind])).toEqual([
      [mine, 'firing'],
      [mine, 'resolved'],
    ]);
  });

  it("sends the rule's channels every monitor, and each monitor's own only its own", async () => {
    const all = await insertChannel(ctx.db, orgId, 'slack');
    const a = await insertChannel(ctx.db, orgId, 'email', { to: 'a@acme.example' });
    const b = await insertChannel(ctx.db, orgId, 'email', { to: 'b@acme.example' });
    await ctx.db
      .updateTable('alert_rules')
      .set({ channel_ids: [all] })
      .where('org_id', '=', orgId)
      .where('rule_key', '=', 'uptime.down')
      .execute();
    const one = await monitor({ name: 'One', channel_ids: [a] });
    const two = await monitor({ name: 'Two', channel_ids: [b, newId()] });
    await goDown(one, T0 - MIN);
    await goDown(two, T0 - MIN);
    await evaluate(T0);
    const sent = await messages();
    const itemsOf = (ch: string) =>
      sent
        .filter((m) => m.channel_id === ch)
        .flatMap((m) => (m.payload as unknown as MessagePayload).items.map((i) => i.labels.monitor))
        .sort();
    expect(itemsOf(all)).toEqual(['One', 'Two']);
    expect(itemsOf(a)).toEqual(['One']);
    expect(itemsOf(b)).toEqual(['Two']);
    // A channel that is gone gets nothing.
    expect(sent).toHaveLength(3);
  });

  it('holds a monitor whose checker is cut off: no new alert, an open one stays', async () => {
    const before = await monitor({ name: 'Before' });
    await goDown(before, T0 - 5 * MIN);
    await evaluate(T0 - 4 * MIN);
    expect((await alerts())[0]!.state).toBe('firing');

    // The prober loses its own network: Cloud checks prove nothing.
    await ctx.db
      .insertInto('uptime_prober_gaps')
      .values({ id: newId(), reason: 'network', started_at: new Date(T0 - 3 * MIN) })
      .execute();
    const during = await monitor({ name: 'During' });
    await goDown(during, T0 - 2 * MIN);
    // And an agent check whose collector went silent.
    const agent = await monitor({
      name: 'Agent',
      checker: 'agent',
      checker_cluster_id: clusterId,
    });
    await goDown(agent, T0 - 2 * MIN);
    await ctx.db
      .insertInto('uptime_gaps')
      .values({
        id: newId(),
        org_id: orgId,
        monitor_id: agent,
        reason: 'not_checked',
        started_at: new Date(T0 - 3 * MIN),
      })
      .execute();
    // Even if the stored state said up, a held alert isn't resolved.
    await ctx.db
      .updateTable('uptime_monitors')
      .set({ state: 'up' })
      .where('id', '=', before)
      .execute();

    await evaluate(T0);
    const now = await alerts();
    expect(now.map((x) => [(x.labels as Record<string, string>).monitor, x.state])).toEqual([
      ['Before', 'firing'],
    ]);
  });

  it('leaves a paused monitor alone and resolves its alert', async () => {
    const id = await monitor();
    await goDown(id, T0 - 2 * MIN);
    await evaluate(T0);
    await ctx.db
      .updateTable('uptime_monitors')
      .set({ paused_at: new Date(T0), pause_reason: 'person' })
      .where('id', '=', id)
      .execute();
    await evaluate(T0 + MIN);
    await evaluate(T0 + 2 * MIN);
    expect((await alerts())[0]!.state).toBe('resolved');
  });

  it('keeps one open alert per monitor across cycles (NULL cluster is one value)', async () => {
    const id = await monitor();
    await goDown(id, T0 - 2 * MIN);
    await evaluate(T0);
    await evaluate(T0 + MIN);
    await evaluate(T0 + 2 * MIN);
    expect(await alerts()).toHaveLength(1);
    // The unique index holds even when written directly.
    const rule = await ctx.db
      .selectFrom('alert_rules')
      .select('id')
      .where('org_id', '=', orgId)
      .where('rule_key', '=', 'uptime.down')
      .executeTakeFirstOrThrow();
    await expect(
      ctx.db
        .insertInto('alert_states')
        .values({
          id: newId(),
          org_id: orgId,
          rule_id: rule.id,
          cluster_id: null,
          fingerprint: `uptime:${id}`,
          state: 'firing',
          severity: 'critical',
          started_at: new Date(T0),
        })
        .execute(),
    ).rejects.toThrow(/alert_states_open_idx/);
  });
});

describe('the Why of a linked monitor', () => {
  const answer = (state: 'likely' | 'none'): CausesAnswer =>
    ({
      subject: { kind: 'workload', ref: 'shop/Deployment/checkout-api', name: 'shop/checkout-api' },
      state,
      headline:
        state === 'likely'
          ? { code: 'oom_limit', facts: { name: 'checkout-api', limit: '512 MiB', n: 3 } }
          : { code: 'none_found', facts: { name: 'checkout-api', n: 4, found: 0 } },
      causes:
        state === 'likely'
          ? [
              {
                rule: 'oom_limit',
                code: 'oom_limit',
                facts: {},
                strength: 'likely',
                since: null,
                chain: [
                  {
                    code: 'restarts',
                    facts: { n: 3 },
                    object: { kind: 'workload', name: 'shop/checkout-api' },
                  },
                ],
              },
            ]
          : [],
      checks: [],
    }) as unknown as CausesAnswer;

  it('asks Probable cause about the linked workload, says it in the alert and keeps it', async () => {
    const asked: unknown[] = [];
    let state: 'likely' | 'none' = 'likely';
    const ask: WhyAsk = async (_org, jobs) => {
      asked.push(...jobs.map((j) => j.subject));
      return jobs.map(() => answer(state));
    };
    useUptimeWhy(ask);
    const id = await monitor({
      served_by: JSON.stringify({
        kind: 'workload',
        clusterId,
        namespace: 'shop',
        workloadKind: 'Deployment',
        name: 'checkout-api',
        source: 'ingress',
      }),
    });
    await goDown(id, T0 - 2 * MIN);
    await evaluate(T0);

    expect(asked).toEqual([
      { kind: 'workload', namespace: 'shop', workloadKind: 'Deployment', name: 'checkout-api' },
    ]);
    const why =
      'checkout-api is OOM-killed when it reaches its 512 MiB memory limit: 3 times in the last hour.';
    const [a] = await alerts();
    expect((a!.details as { why: { text: string } }).why.text).toBe(why);
    const text = alertText({
      ruleKey: 'uptime.down',
      ruleName: 'Uptime monitor down',
      labels: a!.labels as Record<string, string>,
      details: a!.details as Record<string, unknown>,
      cluster: { name: 'Uptime' },
      now: T0,
    });
    expect(text.why).toBe(`why: ${why} · timeout after 10 s · checked from WatchLog Cloud`);
    const incident = await ctx.db
      .selectFrom('uptime_incidents')
      .select('why')
      .where('monitor_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(incident.why).toMatchObject({
      state: 'likely',
      text: why,
      subject: 'workload:shop/Deployment/checkout-api',
      clusterId,
      chain: [{ code: 'restarts', name: 'shop/checkout-api' }],
    });

    // Within a minute it isn't asked again; after one, a `none` keeps the cause it had.
    await evaluate(T0 + 30_000);
    expect(asked).toHaveLength(1);
    state = 'none';
    await evaluate(T0 + WHY_EVERY_MS + 1);
    expect(asked).toHaveLength(2);
    const kept = await ctx.db
      .selectFrom('uptime_incidents')
      .select('why')
      .where('monitor_id', '=', id)
      .executeTakeFirstOrThrow();
    expect((kept.why as { text: string }).text).toBe(why);
  });

  it("asks nothing for a monitor with no link, and says the check's error only", async () => {
    const asked: unknown[] = [];
    useUptimeWhy(async (_o, jobs) => {
      asked.push(...jobs);
      return jobs.map(() => undefined);
    });
    const id = await monitor();
    await goDown(id, T0 - 2 * MIN, 'HTTP 503');
    await evaluate(T0);
    expect(asked).toEqual([]);
    expect((await alerts())[0]!.details).not.toHaveProperty('why');
  });

  it("asks about a Service's workload, and a server's service through its firing alert", async () => {
    const asked: unknown[] = [];
    useUptimeWhy(async (_o, jobs) => {
      asked.push(...jobs.map((j) => j.subject));
      return jobs.map(() => undefined);
    });
    await ctx.db
      .insertInto('objects')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: clusterId,
        source: 'kubernetes',
        kind: 'Service',
        uid: newId(),
        namespace: 'shop',
        name: 'checkout',
        spec_summary: JSON.stringify({}),
        status_summary: JSON.stringify({
          workloads: [{ kind: 'Deployment', name: 'checkout-api' }],
          ready_endpoints: 2,
        }),
      })
      .execute();
    const svc = await monitor({
      served_by: JSON.stringify({
        kind: 'service',
        clusterId,
        namespace: 'shop',
        name: 'checkout',
      }),
    });
    await goDown(svc, T0 - 2 * MIN);

    const fleet = await createOrgCluster(ctx.db, 'server', 'web-servers');
    // The fleet's org is another one: put the server cluster in this org.
    await ctx.db
      .updateTable('clusters')
      .set({ org_id: orgId })
      .where('id', '=', fleet.clusterId)
      .execute();
    const rule = await ctx.db
      .insertInto('alert_rules')
      .values({
        id: newId(),
        org_id: orgId,
        name: 'Service failed',
        type: 'default',
        rule_key: 'server.service_failed',
        condition: JSON.stringify({}),
        for_seconds: 0,
        severity: 'critical',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const unitAlert = newId();
    await ctx.db
      .insertInto('alert_states')
      .values({
        id: unitAlert,
        org_id: orgId,
        rule_id: rule.id,
        cluster_id: fleet.clusterId,
        fingerprint: 'unit:web-1/nginx.service',
        state: 'firing',
        severity: 'critical',
        labels: JSON.stringify({ node: 'web-1', unit: 'nginx.service' }),
        started_at: new Date(T0 - 10 * MIN),
        fired_at: new Date(T0 - 10 * MIN),
      })
      .execute();
    const unit = await monitor({
      name: 'Web',
      served_by: JSON.stringify({
        kind: 'unit',
        clusterId: fleet.clusterId,
        host: 'web-1',
        name: 'nginx.service',
      }),
    });
    await goDown(unit, T0 - 2 * MIN);
    await evaluate(T0);
    expect(asked).toEqual(
      expect.arrayContaining([
        { kind: 'workload', namespace: 'shop', workloadKind: 'Deployment', name: 'checkout-api' },
        { kind: 'alert', id: unitAlert },
      ]),
    );
  });
});

describe('uptime.slow and uptime.cert_expiring', () => {
  it('fires a slow monitor after 10 minutes, as a warning', async () => {
    const id = await monitor();
    await ctx.db
      .updateTable('uptime_monitors')
      .set({ state: 'slow', state_since: new Date(T0) })
      .where('id', '=', id)
      .execute();
    await evaluate(T0);
    expect((await alerts())[0]).toMatchObject({ state: 'pending', rule_key: 'uptime.slow' });
    await evaluate(T0 + 10 * MIN);
    expect((await alerts())[0]).toMatchObject({ state: 'firing', severity: 'warning' });
  });

  it("warns 14 days before the check's certificate expires, critical at 3, once per certificate", async () => {
    const soon = await monitor({ name: 'Soon' });
    const very = await monitor({ name: 'Very soon' });
    const served = await monitor({ name: 'Served here' });
    const cert = (m: string, fp: string, days: number) =>
      ctx.db
        .insertInto('uptime_certificates')
        .values({
          monitor_id: m,
          org_id: orgId,
          fingerprint: fp.repeat(64),
          names: ['shop.example.com'],
          issuer: "CN=R11,O=Let's Encrypt",
          issuer_org: "Let's Encrypt",
          not_before: new Date(T0 - 80 * DAY),
          not_after: new Date(T0 + days * DAY),
          chain: 'complete',
        })
        .execute();
    await cert(soon, 'a', 10);
    await cert(very, 'b', 2);
    await cert(served, 'c', 5);
    // The cluster already reports certificate "c": its own cert.expiring alert stands.
    await ctx.db
      .insertInto('certificates')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        cert_id: 'c1c1c1c1c1c1c1c1',
        fingerprint: 'c'.repeat(64),
        names: ['shop.example.com'],
        not_before: new Date(T0 - 80 * DAY),
        not_after: new Date(T0 + 5 * DAY),
        chain: 'complete',
      })
      .execute();
    await evaluate(T0);
    // Both open in the same round, in either order.
    const name = (a: { labels: unknown }) => (a.labels as Record<string, string>).monitor ?? '';
    const fired = (await alerts())
      .filter((a) => a.rule_key === 'uptime.cert_expiring')
      .sort((a, b) => name(a).localeCompare(name(b)));
    expect(fired.map((a) => [name(a), a.severity, a.state])).toEqual([
      ['Soon', 'warning', 'firing'],
      ['Very soon', 'critical', 'firing'],
    ]);
    const text = alertText({
      ruleKey: 'uptime.cert_expiring',
      ruleName: 'Uptime certificate expiring',
      labels: fired[0]!.labels as Record<string, string>,
      details: fired[0]!.details as Record<string, unknown>,
      cluster: { name: 'Uptime' },
      now: T0,
    });
    expect(text.title).toBe('The certificate of Soon expires in 10 days');
    expect(text.why).toContain("issued by Let's Encrypt");
  });
});

describe('the alerts API and the outbox', () => {
  it('lists an uptime alert under "Uptime", and its detail page opens', async () => {
    const id = await monitor();
    await goDown(id, T0 - 2 * MIN);
    await evaluate(Date.now());
    const { cookie } = await createUserSession(ctx.db, { role: 'viewer', orgId });
    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/alerts?view=firing',
      cookies: { wl_session: cookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    // Without scope=all the public list is the clusters' alerts, as before (ADR-126).
    expect(list.json().alerts).toEqual([]);
    const all = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/alerts?view=firing&scope=all',
      cookies: { wl_session: cookie },
    });
    const [a] = all.json().alerts;
    expect(a).toMatchObject({
      title: 'Checkout is down',
      cluster: { id: '', name: 'Uptime', kind: 'uptime' },
    });
    const one = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/alerts/${a.id}`,
      cookies: { wl_session: cookie },
    });
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json().alert.cluster).toEqual({ id: '', name: 'Uptime', kind: 'uptime' });
    // Its chart opens too (1.15.0 answered 404: the alert has no cluster): no rule chart, its
    // markers and no past episodes of another alert.
    const chart = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/alerts/${a.id}/chart`,
      cookies: { wl_session: cookie },
    });
    expect(chart.statusCode, chart.body).toBe(200);
    expect(chart.json()).toMatchObject({ panels: [], episodes: [] });
    expect(chart.json().markers.map((m: { kind: string }) => m.kind)).toContain('started');
  });

  it('keeps one message per kind for every channel of a cluster rule (unchanged)', () => {
    const ep = {
      state: 'firing' as const,
      severity: 'warning' as const,
      labels: { pod: 'p' },
      details: {},
      startedAt: T0,
      firedAt: T0,
      resolvedAt: null,
      falseSince: null,
      falseCycles: 0,
      lastNotifiedAt: T0,
      notifiedFiring: true,
      silenced: false,
      flapping: false,
      notifySeq: 1,
      quietSince: null,
    };
    const rows = buildOutboxRows(
      orgId,
      { id: 'r', rule_key: 'pod.crashloop', name: 'Crash', channel_ids: ['c1', 'c2'] },
      { id: clusterId, name: 'prod', kind: 'kubernetes' },
      [
        { alertId: 'a1', episode: ep, notify: 'firing' },
        { alertId: 'a2', episode: ep, notify: 'firing' },
      ],
      T0,
    );
    expect(rows.map((r) => [r.channel_id, r.alertIds])).toEqual([
      ['c1', ['a1', 'a2']],
      ['c2', ['a1', 'a2']],
    ]);
    expect(rows[0]!.dedupe_key).toBe(rows[1]!.dedupe_key);
  });
});
