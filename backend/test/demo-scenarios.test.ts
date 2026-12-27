// SPDX-License-Identifier: AGPL-3.0-only
// The demo's scenarios (ADR-314): GET /demo/scenarios answers, in demo mode only, each
// scenario's newest occurrence, the firing one first, else the last resolved within 7 days,
// from the visitor's own org only.
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { DEMO_SCENARIOS, occurrenceOf } from '../src/modules/demo/scenarios.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  sessionCookie,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { createOrgCluster, insertRule } from './support/alerts.js';

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

const DAY = 86_400_000;
// The route reads the real clock: a fixed date falls out of its 7 days one morning.
const NOW = Date.now();

const api = (url: string, cookie?: string) =>
  ctx!.app.inject({
    method: 'GET',
    url: `/api/v1${url}`,
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
  });

async function cluster(orgId: string, name: string) {
  const id = newId();
  await ctx!.db
    .insertInto('clusters')
    .values({ id, org_id: orgId, name, kind: 'kubernetes' })
    .execute();
  return id;
}

const rules = new Map<string, string>();
afterEach(() => rules.clear());

/** One alert of a rule key, with labels, firing or resolved at an offset from NOW. */
async function alert(
  orgId: string,
  clusterId: string,
  o: {
    key: string;
    labels: Record<string, string>;
    firedAgo: number;
    resolvedAgo?: number;
    byDefault?: boolean;
    held?: boolean;
  },
) {
  const id = newId();
  // One rule per key in an org: its alerts are the occurrences.
  const known = `${orgId}:${o.key}`;
  const ruleId =
    rules.get(known) ??
    (await insertRule(
      ctx!.db,
      orgId,
      o.byDefault
        ? {
            type: 'threshold',
            rule_key: null,
            default_key: o.key,
            metric: 'test.metric',
            name: `${o.key} ${id}`,
          }
        : { rule_key: o.key, name: `${o.key} ${id}` },
    ));
  rules.set(known, ruleId);
  await ctx!.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: `f-${id}`,
      state: o.resolvedAgo === undefined ? 'firing' : 'resolved',
      severity: 'warning',
      held: o.held ?? false,
      labels: JSON.stringify(o.labels),
      started_at: new Date(NOW - o.firedAgo - 60_000),
      fired_at: new Date(NOW - o.firedAgo),
      resolved_at: o.resolvedAgo === undefined ? null : new Date(NOW - o.resolvedAgo),
    })
    .execute();
  return id;
}

const scenario = (id: string) => DEMO_SCENARIOS.find((s) => s.id === id)!;

describe('the demo scenarios (ADR-314)', () => {
  it('answers 404 outside demo mode, and 401 without a session', async () => {
    ctx = await createTestContext();
    const cookie = await setupAdmin(ctx.app);
    const res = await api('/demo/scenarios', cookie);
    expect(res.statusCode).toBe(404);
    expect(res.json().detail).toBe('This server is not a demo');
    expect((await api('/demo/scenarios')).statusCode).toBe(401);
  });

  it('finds the firing occurrence first, else the newest resolved within 7 days', async () => {
    ctx = await createTestContext();
    const { orgId, clusterId } = await createOrgCluster(ctx.db);
    const rabbit = scenario('rabbitmq-queue');
    const labels = { ...rabbit.labels, vhost: '/', service_name: 'shop/rabbitmq' };
    const old = await alert(orgId, clusterId, {
      key: rabbit.rule,
      labels,
      firedAgo: 3 * 3600_000,
      resolvedAgo: 2 * 3600_000,
      byDefault: true,
    });
    const newer = await alert(orgId, clusterId, {
      key: rabbit.rule,
      labels,
      firedAgo: 40 * 60_000,
      resolvedAgo: 20 * 60_000,
      byDefault: true,
    });
    const now = new Date(NOW);
    expect((await occurrenceOf(ctx.db, orgId, rabbit, now))?.alertId).toBe(newer);
    expect(old).not.toBe(newer);

    const firing = await alert(orgId, clusterId, {
      key: rabbit.rule,
      labels,
      firedAgo: 5 * 60_000,
      byDefault: true,
    });
    expect(await occurrenceOf(ctx.db, orgId, rabbit, now)).toEqual({
      alertId: firing,
      clusterId,
      firing: true,
      firedAt: new Date(NOW - 5 * 60_000).toISOString(),
      resolvedAt: null,
      labels,
    });

    // Another queue, another rule key, or held while the cluster is silent: not this scenario.
    const pg = scenario('postgres-lock');
    await alert(orgId, clusterId, {
      key: pg.rule,
      labels: { service_name: 'shop/other' },
      firedAgo: 60_000,
    });
    await alert(orgId, clusterId, {
      key: 'postgres_long_query',
      labels: pg.labels,
      firedAgo: 60_000,
    });
    await alert(orgId, clusterId, {
      key: pg.rule,
      labels: pg.labels,
      firedAgo: 60_000,
      held: true,
    });
    expect(await occurrenceOf(ctx.db, orgId, pg, now)).toBeNull();

    // Resolved 8 days ago: too old to show.
    const crash = scenario('crashing-workload');
    await alert(orgId, clusterId, {
      key: crash.rule,
      labels: { ...crash.labels, pod: 'pricing-1' },
      firedAgo: 9 * DAY,
      resolvedAgo: 8 * DAY,
    });
    expect(await occurrenceOf(ctx.db, orgId, crash, now)).toBeNull();
  });

  it("serves the visitor's own org only, and never another org's occurrence", async () => {
    ctx = await createTestContext({ demoMode: true });
    const enter = await ctx.app.inject({ method: 'POST', url: '/api/v1/demo/session' });
    expect(enter.statusCode).toBe(200);
    const cookie = sessionCookie(enter)!;
    const demoOrg = enter.json().user.org.id as string;
    const demoCluster = await cluster(demoOrg, 'sample-cluster');
    const other = await createOrgCluster(ctx.db, 'kubernetes', 'theirs');

    const crash = scenario('crashing-workload');
    const labels = { ...crash.labels, pod: 'pricing-1' };
    const mine = await alert(demoOrg, demoCluster, {
      key: crash.rule,
      labels,
      firedAgo: 2 * 3600_000,
      resolvedAgo: 3600_000,
    });
    // Another org's firing one, newer and firing: it must never show.
    const theirs = await alert(other.orgId, other.clusterId, {
      key: crash.rule,
      labels,
      firedAgo: 60_000,
    });
    const srv = scenario('server-release');
    await alert(other.orgId, other.clusterId, {
      key: srv.rule,
      labels: srv.labels,
      firedAgo: 60_000,
    });

    const res = await api('/demo/scenarios', cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      scenarios: { id: string; occurrence: { alertId: string; firing: boolean } | null }[];
    };
    expect(body.scenarios.map((s) => s.id)).toEqual(DEMO_SCENARIOS.map((s) => s.id));
    const byId = Object.fromEntries(body.scenarios.map((s) => [s.id, s.occurrence]));
    expect(byId['crashing-workload']).toMatchObject({ alertId: mine, firing: false });
    expect(byId['server-release']).toBeNull();
    expect(JSON.stringify(body)).not.toContain(theirs);
    expect(JSON.stringify(body)).not.toContain(other.clusterId);

    // A member of the other org in a normal install has no such page at all (404 above); a
    // second session in demo mode is still the demo viewer's own org.
    const again = await ctx.app.inject({ method: 'POST', url: '/api/v1/demo/session' });
    expect(again.json().user.org.id).toBe(demoOrg);
  });

  it('answers a member outside the demo org nothing of the demo org, in demo mode too', async () => {
    ctx = await createTestContext({ demoMode: true });
    const enter = await ctx.app.inject({ method: 'POST', url: '/api/v1/demo/session' });
    const demoOrg = enter.json().user.org.id as string;
    const demoCluster = await cluster(demoOrg, 'sample-cluster');
    const rabbit = scenario('rabbitmq-queue');
    const mine = await alert(demoOrg, demoCluster, {
      key: rabbit.rule,
      labels: rabbit.labels,
      firedAgo: 60_000,
      byDefault: true,
    });
    const other = await createOrgCluster(ctx.db, 'kubernetes', 'theirs');
    const { cookie } = await createUserSession(ctx.db, { orgId: other.orgId, role: 'admin' });
    const res = await api('/demo/scenarios', cookie);
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain(mine);
    expect(res.json().scenarios.every((s: { occurrence: unknown }) => s.occurrence === null)).toBe(
      true,
    );
  });
});
