// SPDX-License-Identifier: AGPL-3.0-only
// Down monitors as problems (ADR-290). A monitor is a problem while its uptime.down alert
// fires, unheld and unsilenced: in the Problems of the cluster or fleet it is linked to or
// checked from (and no other), explained as its linked thing; on "All clusters and fleets" and
// Vitals, every one, counted in its clusters' pills. Time is passed in; nothing waits.
import { sql } from 'kysely';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { newId } from '../src/lib/ids.js';
import { evaluateOrg } from '../src/modules/alerts/engine.js';
import { ensureDefaultRules, lookupEvaluator } from '../src/modules/alerts/rules.js';
import { UPTIME_RULES, useUptimeWhy } from '../src/modules/uptime/alerts.js';
import { uptimeProblems } from '../src/modules/uptime/problems.js';
import { closeTestContext, createTestContext, type TestContext, markVerified } from './helpers.js';

const MIN = 60_000;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  accounts: { turnstile: {}, supportEmail: 'support@watchlog.io', sampleUrl: 'https://x' },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;

let ctx: TestContext | undefined;
afterEach(async () => {
  useUptimeWhy(null);
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});
afterAll(() => useUptimeWhy(null));

/**
 * A Pro org with clusters prod and staging, a fleet "servers", and four monitors: checkout
 * (Cloud, linked to prod's checkout-api), billing (checked from the fleet's web-1), landing
 * (Cloud, linked to nothing) down, and docs (linked to prod) up.
 */
async function setup() {
  const c = await createTestContext(CLOUD, { fetch: offline, now: () => NOW });
  ctx = c;
  await c.db.deleteFrom('uptime_prober_gaps').execute();
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    payload: { email: `owner-${newId()}@acme.example`, password: 'a long enough password' },
  });
  expect(res.statusCode, res.body).toBe(201);
  const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
  await markVerified(c.db, cookie);
  const read = (url: string) =>
    c.app.inject({ method: 'GET', url: `/api/v1${url}`, cookies: { wl_session: cookie } });
  const orgId = (await read('/me')).json().user.org.id as string;
  await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
  const cluster = async (name: string, kind: 'kubernetes' | 'server') => {
    const r = await c.app.inject({
      method: 'POST',
      url: '/api/v1/clusters',
      cookies: { wl_session: cookie },
      payload: { name, kind },
    });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().cluster.id as string;
  };
  const prod = await cluster('prod', 'kubernetes');
  const staging = await cluster('staging', 'kubernetes');
  const fleet = await cluster('servers', 'server');
  await c.db
    .insertInto('objects')
    .values({
      id: newId(),
      org_id: orgId,
      cluster_id: prod,
      source: 'kubernetes',
      kind: 'Deployment',
      uid: newId(),
      namespace: 'shop',
      name: 'checkout-api',
      node: '',
      spec_summary: JSON.stringify({}),
      status_summary: JSON.stringify({}),
    })
    .execute();
  await ensureDefaultRules(c.db, orgId, UPTIME_RULES);

  const monitor = async (name: string, over: Record<string, unknown>, down: boolean) => {
    const id = newId();
    const since = new Date(NOW - (down ? 10 : 60) * MIN);
    await c.db
      .insertInto('uptime_monitors')
      .values({
        id,
        org_id: orgId,
        name,
        kind: 'http',
        target: `https://${name}.acme.example/`,
        host: `${name}.acme.example`,
        interval_s: 60,
        checker: 'cloud',
        state: down ? 'down' : 'up',
        state_since: since,
        ...(down ? { state_error_kind: 'status', state_error: 'HTTP 503' } : {}),
        created_at: new Date(NOW - 86_400_000),
        ...over,
      })
      .execute();
    if (down) {
      await c.db
        .insertInto('uptime_incidents')
        .values({
          id: newId(),
          org_id: orgId,
          monitor_id: id,
          kind: 'down',
          started_at: since,
          error_kind: 'status',
          error: 'HTTP 503',
        })
        .execute();
    }
    return id;
  };
  const linked = JSON.stringify({
    kind: 'workload',
    clusterId: prod,
    namespace: 'shop',
    workloadKind: 'Deployment',
    name: 'checkout-api',
  });
  const checkout = await monitor('checkout', { served_by: linked }, true);
  const billing = await monitor(
    'billing',
    { checker: 'agent', checker_cluster_id: fleet, checker_host: 'web-1' },
    true,
  );
  const landing = await monitor('landing', {}, true);
  await monitor('docs', { served_by: linked }, false);
  const evaluate = async () => {
    const r = await evaluateOrg({ db: c.db, evaluators: lookupEvaluator }, orgId, NOW, () => true);
    expect(r.errors).toEqual([]);
  };
  await evaluate();
  return { c, read, orgId, prod, staging, fleet, checkout, billing, landing, evaluate };
}

const monitorItems = (body: { problems: { items: { monitorId?: string }[] } }) =>
  body.problems.items.filter((p) => p.monitorId);

describe('Down monitors in Problems (ADR-290)', () => {
  it('are problems of the cluster they are linked to or checked from, and of no other', async () => {
    const { read, prod, staging, fleet, checkout, billing } = await setup();
    const inProd = await read(`/problems?cluster=${prod}&causes=0`);
    expect(inProd.statusCode, inProd.body).toBe(200);
    expect(monitorItems(inProd.json())).toEqual([
      expect.objectContaining({
        source: 'alert',
        severity: 'critical',
        title: 'checkout is down',
        monitorId: checkout,
        alertId: expect.any(String),
        why: expect.stringContaining('HTTP 503'),
      }),
    ]);
    expect(inProd.json().problems.critical).toBeGreaterThanOrEqual(1);
    const inFleet = (await read(`/problems?cluster=${fleet}&causes=0`)).json();
    expect(monitorItems(inFleet)).toMatchObject([
      { monitorId: billing, title: 'billing is down', why: expect.stringContaining('web-1') },
    ]);
    expect(monitorItems((await read(`/problems?cluster=${staging}&causes=0`)).json())).toEqual([]);
    // The cluster's Overview lists the same.
    const overview = (await read(`/clusters/${prod}/overview`)).json();
    expect(monitorItems(overview).map((p) => p.monitorId)).toEqual([checkout]);
  });

  it('are explained as their linked thing; one only checked from here has no cause', async () => {
    const { c, orgId, prod, fleet } = await setup();
    const [here] = await uptimeProblems(c.db, orgId, { id: prod, name: 'prod' }, NOW);
    expect(here!.causeSubject).toEqual({
      kind: 'workload',
      namespace: 'shop',
      workloadKind: 'Deployment',
      name: 'checkout-api',
    });
    const [checked] = await uptimeProblems(c.db, orgId, { id: fleet, name: 'servers' }, NOW);
    expect(checked!.causeSubject).toBeNull();
  });

  it('a silenced or held alert is no problem', async () => {
    const { c, read, prod, fleet, checkout, billing } = await setup();
    await c.db
      .updateTable('alert_states')
      .set({ silenced: true })
      .where(sql<string>`labels->>'monitor_id'`, '=', checkout)
      .execute();
    await c.db
      .updateTable('alert_states')
      .set({ held: true })
      .where(sql<string>`labels->>'monitor_id'`, '=', billing)
      .execute();
    expect(monitorItems((await read(`/problems?cluster=${prod}&causes=0`)).json())).toEqual([]);
    expect(monitorItems((await read(`/problems?cluster=${fleet}&causes=0`)).json())).toEqual([]);
    const all = (await read('/overview/all')).json();
    expect(all.uptime.down.map((m: { name: string }) => m.name)).toEqual(['landing']);
  });
});

describe('Down monitors on All clusters and Vitals (ADR-290)', () => {
  it('lists every one, with where it belongs, and counts it in those clusters’ pills', async () => {
    const { read, prod, staging, fleet, checkout, billing, landing } = await setup();
    const res = await read('/overview/all');
    expect(res.statusCode, res.body).toBe(200);
    const all = res.json();
    expect(all.uptime.monitors).toBe(4);
    const byId = new Map(all.uptime.down.map((m: { monitorId: string }) => [m.monitorId, m]));
    expect([...byId.keys()].sort()).toEqual([checkout, billing, landing].sort());
    expect(byId.get(checkout)).toMatchObject({
      name: 'checkout',
      target: 'https://checkout.acme.example/',
      error: 'HTTP 503',
      why: null,
      servedBy: { kind: 'workload', name: 'shop/checkout-api', clusterName: 'prod', gone: false },
      checkedFrom: null,
      clusters: [{ id: prod, name: 'prod', kind: 'kubernetes' }],
    });
    expect(byId.get(billing)).toMatchObject({
      servedBy: null,
      checkedFrom: { id: fleet, name: 'servers', kind: 'server' },
      clusters: [{ id: fleet }],
    });
    expect(byId.get(landing)).toMatchObject({ clusters: [], checkedFrom: null });
    const row = (id: string) => all.clusters.find((c: { id: string }) => c.id === id);
    expect(row(prod).problems.critical).toBe(1);
    expect(row(fleet).problems.critical).toBe(1);
    expect(row(staging).problems.critical).toBe(0);
    // The problem rows are the clusters' alerts only; the totals count each down monitor once,
    // as the Everything scope's Problems (the sidebar) does (1.22.0, ADR-317).
    expect(all.problems).toEqual([]);
    expect(all.totals).toEqual({ alerts: 0, problems: 3, critical: 3, warning: 0 });
    const everything = (await read('/problems/all?causes=0')).json().problems;
    expect(all.totals.problems).toBe(everything.items.length);

    // A kind keeps the down monitors of its clusters; one of none shows under All only.
    const servers = (await read('/overview/all?kind=server')).json();
    expect(servers.uptime.down.map((m: { monitorId: string }) => m.monitorId)).toEqual([billing]);
    expect(servers.totals).toEqual({ alerts: 0, problems: 1, critical: 1, warning: 0 });
  });

  it('with no monitors: 0 and none', async () => {
    const { c, read, orgId } = await setup();
    await c.db.deleteFrom('uptime_monitors').where('org_id', '=', orgId).execute();
    expect((await read('/overview/all')).json().uptime).toEqual({ monitors: 0, down: [] });
  });
});

describe('The Everything scope (1.15.0)', () => {
  it("lists every cluster's problems and every down monitor's, each once, with its cluster", async () => {
    const { read, prod, fleet, checkout, billing, landing } = await setup();
    const res = await read('/problems/all?causes=0');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.clusters.map((c: { name: string }) => c.name)).toEqual([
      'prod',
      'servers',
      'staging',
    ]);
    const items = monitorItems(body) as { monitorId: string; clusterId?: string }[];
    expect(items.map((p) => p.monitorId).sort()).toEqual([checkout, billing, landing].sort());
    const where = new Map(items.map((p) => [p.monitorId, p.clusterId]));
    expect(where.get(checkout)).toBe(prod);
    expect(where.get(billing)).toBe(fleet);
    // Linked to nothing: in the list on its own, without a cluster.
    expect(where.get(landing)).toBeUndefined();
    expect(body.problems.critical).toBe(
      body.problems.items.filter((p: { severity: string }) => p.severity === 'critical').length,
    );
    // The count the sidebar reads is the same list.
    const count = (await read('/problems/all?causes=0')).json().problems.items.length;
    expect(count).toBe(body.problems.items.length);
  });

  it('lists a monitor linked to two clusters once', async () => {
    const { c, read, prod, checkout } = await setup();
    // checkout is served from prod and now also checked from staging's agent.
    const staging = (await read('/clusters'))
      .json()
      .clusters.find((x: { name: string }) => x.name === 'staging').id as string;
    await c.db
      .updateTable('uptime_monitors')
      .set({ checker: 'agent', checker_cluster_id: staging, checker_host: 'node-1' })
      .where('id', '=', checkout)
      .execute();
    const items = monitorItems((await read('/problems/all?causes=0')).json()) as {
      monitorId: string;
      clusterId?: string;
    }[];
    expect(items.filter((p) => p.monitorId === checkout)).toHaveLength(1);
    expect(items.find((p) => p.monitorId === checkout)!.clusterId).toBe(prod);
  });

  it("gives a cluster's Alerts its own and its linked monitors', and Everything all of them", async () => {
    const { read, prod, staging, fleet, checkout, billing, landing } = await setup();
    const monitors = (url: string) =>
      read(url).then((r) => {
        expect(r.statusCode, r.body).toBe(200);
        return r
          .json()
          .alerts.map((a: { labels: Record<string, string> }) => a.labels.monitor_id)
          .filter(Boolean)
          .sort();
      });
    expect(await monitors(`/alerts?clusterId=${prod}&scope=all`)).toEqual([checkout]);
    expect(await monitors(`/alerts?clusterId=${fleet}&scope=all`)).toEqual([billing]);
    expect(await monitors(`/alerts?clusterId=${staging}&scope=all`)).toEqual([]);
    expect(await monitors('/alerts?scope=all')).toEqual([checkout, billing, landing].sort());
    // Without scope=all, a cluster's Alerts are its own, as before.
    expect(await monitors(`/alerts?clusterId=${prod}`)).toEqual([]);
    // The counts follow the same alerts.
    const firing = async (url: string) => (await read(url)).json().counts.firing as number;
    expect(await firing(`/alerts?clusterId=${prod}&scope=all`)).toBe(
      (await firing(`/alerts?clusterId=${prod}`)) + 1,
    );
    expect(await firing('/alerts')).toBe((await firing('/alerts?scope=all')) - 3);
  });

  it("gives a cluster's alert summary the same alerts, and their messages", async () => {
    const { c, read, orgId, prod, staging, checkout } = await setup();
    // One message sent about checkout's alert (an Uptime alert: no cluster on either row).
    const state = await c.db
      .selectFrom('alert_states')
      .select('id')
      .where('org_id', '=', orgId)
      .where(sql<boolean>`labels->>'monitor_id' = ${checkout}`)
      .executeTakeFirstOrThrow();
    const channel = newId();
    await c.db
      .insertInto('alert_channels')
      .values({ id: channel, org_id: orgId, name: 'ops', type: 'slack', config: '{}' })
      .execute();
    const note = newId();
    await c.db
      .insertInto('notifications')
      .values({
        id: note,
        org_id: orgId,
        channel_id: channel,
        kind: 'firing',
        status: 'sent',
        payload: '{}',
        dedupe_key: note,
        created_at: new Date(),
      })
      .execute();
    await c.db
      .insertInto('notification_alerts')
      .values({ notification_id: note, alert_state_id: state.id })
      .execute();
    const summary = async (url: string) => {
      const r = await read(url);
      expect(r.statusCode, r.body).toBe(200);
      return r.json() as { openNow: number; critical: number; messagesSent7d: number };
    };
    const own = await summary(`/alerts/summary?clusterId=${prod}`);
    const withLinked = await summary(`/alerts/summary?clusterId=${prod}&scope=all`);
    expect(withLinked.openNow).toBe(own.openNow + 1);
    expect(withLinked.critical).toBe(own.critical + 1);
    expect(withLinked.messagesSent7d).toBe(own.messagesSent7d + 1);
    // The count matches the list's.
    expect(withLinked.openNow).toBe(
      (await read(`/alerts?clusterId=${prod}&scope=all`)).json().counts.firing,
    );
    // Another cluster gets neither the alert nor its message; the organisation's has both.
    expect(await summary(`/alerts/summary?clusterId=${staging}&scope=all`)).toMatchObject({
      messagesSent7d: 0,
    });
    expect((await summary('/alerts/summary')).messagesSent7d).toBe(1);
  });
});
