// SPDX-License-Identifier: AGPL-3.0-only
// GET /api/v1/overview/all/replay (1.14.0): Vitals' replay, the last 24 hours of problems from
// the alerts' history. The gate (Pro 200, Free 403 `pro-feature`, Community 404), both kinds
// with what each episode was about as the tiles name it, what is left out (pending, silenced,
// held back, resolved before the window, another org's), the kind filter and the cap. The clock
// is injected.
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { newId } from '../src/lib/ids.js';
import { insertCluster } from '../src/modules/clusters/service.js';
import { REPLAY_MAX } from '../src/modules/all-clusters/replay.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';

const MIN = 60_000;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const VERSION = '0.11.0';

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  version: VERSION,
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

async function cloudOrg(free = false) {
  ctx = await createTestContext(CLOUD, { fetch: offline, now: () => NOW });
  const c = ctx;
  const { cookie, orgId } = await signup(c);
  if (!free) await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
  return { c, cookie, orgId };
}

const replay = (c: TestContext, cookie: string, query: Record<string, string> = {}) =>
  c.app.inject({
    method: 'GET',
    url: '/api/v1/overview/all/replay',
    query,
    cookies: { wl_session: cookie },
  });

async function rule(c: TestContext, orgId: string, ruleKey: string) {
  const id = newId();
  await c.db
    .insertInto('alert_rules')
    .values({
      id,
      org_id: orgId,
      name: ruleKey,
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
  /** Minutes ago it fired; null: never fired (pending). */
  fired: number | null;
  /** Minutes ago it resolved; null: still firing. */
  resolved?: number | null;
  severity?: 'critical' | 'warning';
  silenced?: boolean;
  held?: boolean;
}
async function episode(c: TestContext, orgId: string, clusterId: string, ruleId: string, e: Ep) {
  const id = newId();
  const started = (e.fired ?? 3) + 1;
  await c.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: `fp-${id}`,
      state: e.fired === null ? 'pending' : e.resolved != null ? 'resolved' : 'firing',
      severity: e.severity ?? 'warning',
      labels: JSON.stringify(e.labels),
      details: JSON.stringify({}),
      started_at: new Date(NOW - started * MIN),
      fired_at: e.fired === null ? null : new Date(NOW - e.fired * MIN),
      resolved_at: e.resolved != null ? new Date(NOW - e.resolved * MIN) : null,
      silenced: e.silenced ?? false,
      held: e.held ?? false,
    })
    .execute();
  return id;
}

describe('the gate', { timeout: 20_000 }, () => {
  it('Community answers 404, as if the route were not there', async () => {
    ctx = await createTestContext({ version: VERSION });
    const cookie = await setupAdmin(ctx.app);
    expect((await replay(ctx, cookie)).statusCode).toBe(404);
  });

  it("Cloud Free answers 403 `pro-feature` and nothing of the org's", async () => {
    const { c, cookie, orgId } = await cloudOrg(true);
    const k = await insertCluster(c.db, orgId, 'acme-prod', 'kubernetes');
    await episode(c, orgId, k.id, await rule(c, orgId, 'workload.crashloop'), {
      labels: { namespace: 'shop', workload: 'api' },
      fired: 30,
    });
    const res = await replay(c, cookie);
    expect(res.statusCode).toBe(403);
    expect(res.json().type).toMatch(/pro-feature/);
    expect(res.body).not.toContain('acme-prod');
  });
});

describe('Pro: the last 24 hours', { timeout: 30_000 }, () => {
  it('both kinds, what each was about as the tiles name it, the newest first; nothing made up', async () => {
    const { c, cookie, orgId } = await cloudOrg();
    const k = await insertCluster(c.db, orgId, 'acme-prod', 'kubernetes');
    const s = await insertCluster(c.db, orgId, 'shop-servers', 'server');
    const integrationId = newId();
    await c.db
      .insertInto('integrations')
      .values({
        id: integrationId,
        org_id: orgId,
        cluster_id: k.id,
        name: 'shop/postgres',
        type: 'postgres',
        target: JSON.stringify({ host: 'postgres.shop', port: 5432 }),
      })
      .execute();
    const crash = await rule(c, orgId, 'workload.crashloop');
    const nodeMem = await rule(c, orgId, 'node.memory');
    const unitFailed = await rule(c, orgId, 'server.unit_failed');
    const pg = await rule(c, orgId, 'postgres.locks');
    const wifi = await rule(c, orgId, 'wifi.overlap');
    // Kept: a workload that crashed for an hour this morning, a node still firing, a fleet's
    // service that failed and came back, a database by its integration, two access points.
    const a1 = await episode(c, orgId, k.id, crash, {
      labels: { namespace: 'shop', workload: 'api', workload_kind: 'Deployment', pod: 'api-1' },
      fired: 300,
      resolved: 240,
      severity: 'critical',
    });
    const a2 = await episode(c, orgId, k.id, nodeMem, { labels: { node: 'node-a' }, fired: 20 });
    const a3 = await episode(c, orgId, s.id, unitFailed, {
      labels: { node: 'web-01', unit: 'invoices.service' },
      fired: 90,
      resolved: 60,
      severity: 'critical',
    });
    const a4 = await episode(c, orgId, k.id, pg, {
      labels: { service: integrationId },
      fired: 10,
    });
    const a5 = await episode(c, orgId, k.id, wifi, {
      labels: { device: 'ap-office', other: 'ap-lobby' },
      fired: 1300,
      resolved: 1200,
    });
    // Left out: resolved before the window, never fired, silenced, held back, another org's.
    await episode(c, orgId, k.id, crash, {
      labels: { namespace: 'shop', workload: 'old' },
      fired: 1600,
      resolved: 1500,
    });
    await episode(c, orgId, k.id, crash, {
      labels: { namespace: 'shop', workload: 'pending' },
      fired: null,
    });
    await episode(c, orgId, k.id, crash, {
      labels: { namespace: 'shop', workload: 'quiet' },
      fired: 5,
      silenced: true,
    });
    await episode(c, orgId, s.id, unitFailed, {
      labels: { node: 'web-02', unit: 'held.service' },
      fired: 5,
      held: true,
    });
    const other = await signup(c);
    await c.app.entitlements!.put(other.orgId, { plan: 'pro', source: 'staff' });
    const theirs = await insertCluster(c.db, other.orgId, 'their-prod', 'kubernetes');
    await episode(c, other.orgId, theirs.id, await rule(c, other.orgId, 'workload.crashloop'), {
      labels: { namespace: 'shop', workload: 'theirs' },
      fired: 30,
    });

    const res = await replay(c, cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.from).toBe(new Date(NOW - 86_400_000).toISOString());
    expect(body.to).toBe(new Date(NOW).toISOString());
    expect(body.truncated).toBe(false);
    expect(body.episodes.map((e: { alertId: string }) => e.alertId)).toEqual([a4, a2, a3, a1, a5]);
    const by = Object.fromEntries(
      body.episodes.map((e: { alertId: string }) => [e.alertId, e]),
    ) as Record<string, Record<string, unknown>>;
    expect(by[a1]).toMatchObject({
      cluster: { id: k.id, name: 'acme-prod', kind: 'kubernetes' },
      severity: 'critical',
      from: new Date(NOW - 300 * MIN).toISOString(),
      to: new Date(NOW - 240 * MIN).toISOString(),
      subjects: [{ kind: 'workload', name: 'api', namespace: 'shop', type: 'Deployment' }],
    });
    expect(typeof by[a1]!.title).toBe('string');
    expect((by[a1]!.title as string).length).toBeGreaterThan(0);
    expect(by[a2]).toMatchObject({ to: null, subjects: [{ kind: 'node', name: 'node-a' }] });
    expect(by[a3]).toMatchObject({
      cluster: { id: s.id, kind: 'server' },
      subjects: [{ kind: 'unit', name: 'invoices.service', namespace: 'web-01' }],
    });
    expect(by[a4]).toMatchObject({
      subjects: [
        { kind: 'application', name: 'shop/postgres', id: integrationId, type: 'postgres' },
      ],
    });
    expect((by[a5]!.subjects as { name: string }[]).map((x) => x.name)).toEqual([
      'ap-office',
      'ap-lobby',
    ]);
    for (const left of ['old', 'pending', 'quiet', 'held.service', 'their-prod', 'theirs'])
      expect(res.body).not.toContain(left);

    // Server fleets only.
    const servers = await replay(c, cookie, { kind: 'server' });
    expect(servers.json().episodes.map((e: { alertId: string }) => e.alertId)).toEqual([a3]);
  });

  it(`at most ${REPLAY_MAX}, the newest, and says so`, async () => {
    const { c, cookie, orgId } = await cloudOrg();
    const k = await insertCluster(c.db, orgId, 'acme-prod', 'kubernetes');
    const crash = await rule(c, orgId, 'workload.crashloop');
    const rows = Array.from({ length: REPLAY_MAX + 5 }, (_, i) => {
      const id = newId();
      return {
        id,
        org_id: orgId,
        rule_id: crash,
        cluster_id: k.id,
        fingerprint: `fp-${id}`,
        state: 'resolved' as const,
        severity: 'warning' as const,
        labels: JSON.stringify({ namespace: 'shop', workload: `w-${i}` }),
        details: JSON.stringify({}),
        started_at: new Date(NOW - (i + 2) * MIN),
        fired_at: new Date(NOW - (i + 1) * MIN),
        resolved_at: new Date(NOW - i * MIN + 30_000),
      };
    });
    await c.db.insertInto('alert_states').values(rows).execute();
    const body = (await replay(c, cookie)).json();
    expect(body.truncated).toBe(true);
    expect(body.episodes).toHaveLength(REPLAY_MAX);
    expect(body.episodes[0].subjects[0].name).toBe('w-0');
  });

  it('an org with no cluster answers an empty day', async () => {
    const { c, cookie } = await cloudOrg();
    const body = (await replay(c, cookie)).json();
    expect(body.episodes).toEqual([]);
    expect(body.truncated).toBe(false);
  });
});
