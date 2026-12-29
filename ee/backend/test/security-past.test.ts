// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// Past attacks (Pro, ADR-358): GET /api/v1/security/past through the real app, for a server
// fleet and a Kubernetes cluster alike. Pro gets each attack's findings, Cloud Free only how many
// there were, self-hosted without `pro` the feature gate's 404, the public demo no whole address.
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../../../backend/src/config.js';
import type { Database } from '../../../backend/src/db/index.js';
import { newId } from '../../../backend/src/lib/ids.js';
import { insertCluster } from '../../../backend/src/modules/clusters/service.js';
import { ensureDemoUser } from '../../../backend/src/modules/demo/service.js';
import {
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from '../../../backend/test/helpers.js';
import { DAY, licenseKey, TEST_KEYS } from '../../../backend/test/license-keys.js';
import { mcpClient } from '../../../backend/test/support/mcp.js';
import { DAYS, MAX_ATTACKS } from '../src/security-past/routes.js';

const MIN = 60_000;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const ago = (days: number) => new Date(NOW - days * DAY);

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

/** What an attack was made of: a stranger logs in, and a program of theirs runs. */
const items = (node: string, at: Date) => [
  {
    id: `login_after_guessing ${node} zztest`,
    code: 'login_after_guessing',
    key: `${node} zztest`,
    level: 'break-in',
    link: 'sign',
    facts: { node, user: 'zztest', addr: '203.0.113.77', way: 'password', at: at.toISOString() },
    at: at.toISOString(),
    found: at.toISOString(),
    over: new Date(at.getTime() + 6 * MIN).toISOString(),
    about: [`login ${node} zztest`],
  },
];

async function attack(
  db: Database,
  where: { orgId: string; clusterId: string },
  o: { node: string; days: number; how?: 'quiet' | 'done' | 'ours'; open?: boolean },
): Promise<string> {
  const id = newId();
  const at = ago(o.days);
  await db
    .insertInto('security_incidents')
    .values({
      id,
      org_id: where.orgId,
      cluster_id: where.clusterId,
      began_at: at,
      opened_at: new Date(at.getTime() + MIN),
      changed_at: at,
      ended_at: o.open ? null : new Date(at.getTime() + 6 * MIN),
      how: o.open ? null : (o.how ?? 'done'),
      items: JSON.stringify(items(o.node, at)),
      marks: JSON.stringify({ [`move ${o.node}`]: { at: at.toISOString() } }),
    })
    .execute();
  return id;
}

/** Three over in the fleet (one of them theirs, one forgotten soon), one in the cluster. */
async function story(db: Database, orgId: string) {
  const fleet = await insertCluster(db, orgId, 'web-fleet', 'server');
  const k8s = await insertCluster(db, orgId, 'prod', 'kubernetes');
  const inFleet = { orgId, clusterId: fleet.id };
  const older = await attack(db, inFleet, { node: 'zzweb-1', days: 20, how: 'quiet' });
  const newer = await attack(db, inFleet, { node: 'zzweb-2', days: 3 });
  await attack(db, inFleet, { node: 'zzours', days: 5, how: 'ours' });
  await attack(db, inFleet, { node: 'zzold', days: DAYS + 1 });
  await attack(db, inFleet, { node: 'zznow', days: 0, open: true });
  const one = await attack(db, { orgId, clusterId: k8s.id }, { node: 'zzworker', days: 1 });
  return { fleet: fleet.id, k8s: k8s.id, older, newer, one };
}

const get = (cluster: string, cookie?: string) =>
  ctx!.app.inject({
    method: 'GET',
    url: '/api/v1/security/past',
    query: { cluster },
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
  });
const orgOf = async () =>
  (await ctx!.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
const trusted = { licenseTest: { trusted: [TEST_KEYS.x], now: () => NOW }, now: () => NOW };

describe('GET /api/v1/security/past', () => {
  it('Pro (a licence with pro): what each attack was, the newest first', async () => {
    ctx = await createTestContext(
      { license: { key: licenseKey(NOW, { features: ['pro'] }) } } as Partial<Config>,
      trusted,
    );
    const cookie = await setupAdmin(ctx.app);
    const its = await story(ctx.db, await orgOf());

    const res = await get(its.fleet, cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ access: 'pro', days: DAYS, count: 2 });
    expect(body.attacks.map((a: { id: string }) => a.id)).toEqual([its.newer, its.older]);
    expect(body.attacks[0]).toMatchObject({
      how: 'done',
      beganAt: ago(3).toISOString(),
      openedAt: new Date(ago(3).getTime() + MIN).toISOString(),
      endedAt: new Date(ago(3).getTime() + 6 * MIN).toISOString(),
      marks: { 'move zzweb-2': { at: ago(3).toISOString() } },
      items: [
        {
          id: 'login_after_guessing zzweb-2 zztest',
          link: 'sign',
          facts: { user: 'zztest', addr: '203.0.113.77' },
          over: new Date(ago(3).getTime() + 6 * MIN).toISOString(),
        },
      ],
    });
    // Their own work, one that was forgotten, one that is still on, and the core's own field.
    for (const s of ['zzours', 'zzold', 'zznow', 'about']) expect(res.body).not.toContain(s);

    expect((await get(its.k8s, cookie)).json()).toMatchObject({
      count: 1,
      attacks: [{ id: its.one }],
    });

    // Another organisation's, an unknown one, a bad id, signed out.
    const other = newId();
    await ctx.db
      .insertInto('orgs')
      .values({ id: other, name: 'Other', slug: 'other', plan: 'community' })
      .execute();
    const theirs = await story(ctx.db, other);
    for (const id of [theirs.fleet, newId()]) {
      const r = await get(id, cookie);
      expect(r.statusCode).toBe(404);
      expect(r.json()).toMatchObject({ status: 404, detail: 'Cluster not found' });
    }
    expect((await get('not-a-uuid', cookie)).statusCode).toBe(400);
    expect((await get(its.fleet)).statusCode).toBe(401);
  });

  it('MCP: the tool lists and tells them, though a token itself is refused here', async () => {
    ctx = await createTestContext(
      { license: { key: licenseKey(NOW, { features: ['pro'] }) } } as Partial<Config>,
      trusted,
    );
    const cookie = await setupAdmin(ctx.app);
    const its = await story(ctx.db, await orgOf());
    // The worker has looked at both, a minute ago.
    await ctx.db
      .insertInto('security_state')
      .values(
        [its.fleet, its.k8s].map((cluster_id) => ({
          cluster_id,
          started_at: ago(10),
          looked_at: new Date(NOW - MIN),
        })),
      )
      .execute();
    const mcp = await mcpClient(ctx, cookie);
    try {
      const { data } = await mcp.call('get_security', { cluster: 'web-fleet' });
      expect(data.pastAttacks).toMatchObject({
        count: 2,
        days: DAYS,
        list: [{ id: its.newer, names: { where: 'zzweb-2' } }, { id: its.older }],
      });
      const one = await mcp.call('get_security', { cluster: 'web-fleet', pastAttack: its.newer });
      expect(one.isError, one.text).toBe(false);
      expect(one.data.attack).toMatchObject({
        state: 'over',
        beganAt: ago(3).toISOString(),
        happened: expect.arrayContaining([
          { at: ago(3).toISOString(), what: 'They log in as {user}' },
          { at: new Date(ago(3).getTime() + 6 * MIN).toISOString(), what: 'It is over' },
        ]),
        names: { user: 'zztest' },
      });
      // One of another cluster, and one that was their own work.
      for (const pastAttack of [its.one, newId()]) {
        const no = await mcp.call('get_security', { cluster: 'web-fleet', pastAttack });
        expect(no.data.error).toBe('No past attack with this id in this cluster.');
      }
      const direct = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/security/past',
        query: { cluster: its.fleet },
        headers: { authorization: `Bearer ${mcp.token}` },
      });
      expect(direct.statusCode).toBe(403);
      expect(direct.json().type).toBe('urn:watchlog:problem:token-scope');
    } finally {
      await mcp.close();
    }
  });

  it(`tells how many there were, and lists the newest ${MAX_ATTACKS}`, async () => {
    ctx = await createTestContext(
      { license: { key: licenseKey(NOW, { features: ['pro'] }) } } as Partial<Config>,
      trusted,
    );
    const cookie = await setupAdmin(ctx.app);
    const orgId = await orgOf();
    const { id: clusterId } = await insertCluster(ctx.db, orgId, 'web-fleet', 'server');
    for (let i = 0; i < MAX_ATTACKS + 2; i++)
      await attack(ctx.db, { orgId, clusterId }, { node: `web-${i}`, days: 1 + i / 100 });
    const body = (await get(clusterId, cookie)).json();
    expect(body.count).toBe(MAX_ATTACKS + 2);
    expect(body.attacks).toHaveLength(MAX_ATTACKS);
    expect(body.attacks[0].items[0].facts.node).toBe('web-0');
  });

  it('self-hosted without pro: 404 as if absent; an ended licence: 403 license-ended', async () => {
    for (const [license, status] of [
      [null, 404],
      [{ key: licenseKey(NOW, { features: ['network'] }) }, 404],
      [
        {
          key: licenseKey(NOW, {
            features: ['pro'],
            issuedAt: new Date(NOW - 400 * DAY).toISOString(),
            expiresAt: new Date(NOW - 100 * DAY).toISOString(),
          }),
        },
        403,
      ],
    ] as const) {
      if (ctx) await closeTestContext(ctx);
      ctx = await createTestContext((license ? { license } : {}) as Partial<Config>, trusted);
      const cookie = await setupAdmin(ctx.app);
      const its = await story(ctx.db, await orgOf());
      for (const id of [its.fleet, its.k8s]) {
        const res = await get(id, cookie);
        expect(res.statusCode, res.body).toBe(status);
        expect(res.body).not.toContain('zz');
      }
      // What the core's own page says to everybody: how many there were.
      const page = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/security',
        query: { cluster: its.fleet },
        cookies: { wl_session: cookie },
      });
      expect(page.json().past).toBe(2);
    }
  });

  it('Cloud: Free gets only how many there were, Pro the attacks', async () => {
    ctx = await createTestContext(
      {
        edition: 'cloud',
        cookieSecure: 'always',
        accounts: { turnstile: {}, supportEmail: 'support@watchlog.io', sampleUrl: 'https://x' },
      } as Partial<Config>,
      {
        fetch: (async () => new Response('offline', { status: 599 })) as typeof fetch,
        now: () => NOW,
      },
    );
    const signup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: `owner-${newId()}@acme.example`, password: 'a long enough password' },
    });
    expect(signup.statusCode, signup.body).toBe(201);
    const cookie = signup.cookies.find((x) => x.name === 'wl_session')!.value;
    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      cookies: { wl_session: cookie },
    });
    const orgId = me.json().user.org.id as string;
    const its = await story(ctx.db, orgId);
    for (const [id, count] of [
      [its.fleet, 2],
      [its.k8s, 1],
    ] as const) {
      const res = await get(id, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ access: 'locked', days: DAYS, count });
      for (const s of ['zz', '203.0.113', 'login', 'attacks']) expect(res.body).not.toContain(s);
    }
    await ctx.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    expect((await get(its.fleet, cookie)).json()).toMatchObject({
      access: 'pro',
      count: 2,
      attacks: [{ id: its.newer }, { id: its.older }],
    });
  });

  it('the public demo shows them without a whole address', async () => {
    ctx = await createTestContext({ demoMode: true }, { now: () => NOW });
    await ensureDemoUser(ctx.db);
    const its = await story(ctx.db, await orgOf());
    const visit = await ctx.app.inject({ method: 'POST', url: '/api/v1/demo/session' });
    const cookie = visit.cookies.find((x) => x.name === 'wl_session')!.value;
    const res = await get(its.fleet, cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ access: 'pro', count: 2 });
    expect(res.body).toContain('203.0.113.x');
    expect(res.body).not.toContain('203.0.113.77');
  });
});
