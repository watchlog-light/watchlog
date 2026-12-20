// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's API in Cloud (ADR-290): a verified email before the first monitor, the plan's
// limits (monitors, interval), the Cloud target rules at save (internal addresses after DNS,
// blocked ports, blocked hosts, WatchLog's own addresses), the per-target limit across orgs,
// roles and API tokens, checks from the org's own collector (1.15 or later), pause and resume,
// changing a target, deleting, and trials.
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, uptimeOn, type Config } from '../src/config.js';
import type { Resolver } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import { closeTestContext, createTestContext, type TestContext } from './helpers.js';

const PROBER_TOKEN = 'prober-token-for-tests-0123456789abcdef';
const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  ingestUrl: 'https://ingest.watchlog.example',
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: { enabled: true, proberToken: PROBER_TOKEN, deny: ['34.120.0.0/24'] },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;

/** Public names answer a public address; the others what their name says. */
const resolve: Resolver = async (host) => {
  if (host === 'metadata.example.org') return [{ address: '169.254.169.254', family: 4 }];
  if (host === 'inside.example.org') return [{ address: '10.1.2.3', family: 4 }];
  if (host === 'mixed.example.org')
    return [
      { address: '93.184.216.34', family: 4 },
      { address: 'fd00::1', family: 6 },
    ];
  if (host === 'watchlog-own.example.org') return [{ address: '34.120.0.7', family: 4 }];
  if (host === 'nowhere.example.org') return [];
  return [{ address: '93.184.216.34', family: 4 }];
};

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

async function signup(c: TestContext, email: string) {
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    payload: { email, password: 'a long enough password' },
  });
  expect(res.statusCode, res.body).toBe(201);
  const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
  const call = (method: string, url: string, payload?: object) =>
    c.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
  const me = (await call('GET', '/me')).json().user;
  const verify = () =>
    c.db
      .updateTable('users')
      .set({ email_verified_at: new Date() })
      .where('id', '=', me.id)
      .execute();
  return { call, cookie, orgId: me.org.id as string, userId: me.id as string, verify };
}

async function cloud() {
  ctx = await createTestContext(CLOUD, { fetch: offline, resolve });
  const owner = await signup(ctx, `owner-${Date.now()}@acme.example`);
  await owner.verify();
  return { c: ctx, ...owner };
}

const http = (target: string, extra: object = {}) => ({
  kind: 'http',
  target,
  intervalS: 300,
  checker: { kind: 'cloud' },
  ...extra,
});

describe('Uptime API (ADR-290)', () => {
  it('is off in Cloud until WATCHLOG_UPTIME=on: no routes, no prober, and /setup says so', async () => {
    const base = {
      DATABASE_URL: 'postgres://u@h/db',
      WATCHLOG_SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    expect(loadConfig(base).uptime.enabled).toBe(false);
    expect(
      uptimeOn({ edition: 'cloud', demoMode: false, uptime: { enabled: false, deny: [] } }),
    ).toBe(false);
    expect(
      uptimeOn({ edition: 'cloud', demoMode: false, uptime: { enabled: true, deny: [] } }),
    ).toBe(true);
    // The demo has it through its flag; Community never, whatever the variable says.
    expect(
      uptimeOn({ edition: 'community', demoMode: true, uptime: { enabled: false, deny: [] } }),
    ).toBe(true);
    expect(
      uptimeOn({ edition: 'community', demoMode: false, uptime: { enabled: true, deny: [] } }),
    ).toBe(false);

    ctx = await createTestContext(
      { ...CLOUD, uptime: { ...CLOUD.uptime!, enabled: false } },
      {
        fetch: offline,
        resolve,
      },
    );
    const o = await signup(ctx, `off-${Date.now()}@acme.example`);
    await o.verify();
    expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/setup' })).json().uptime).toBe(
      false,
    );
    for (const [method, url] of [
      ['GET', '/uptime/monitors'],
      ['POST', '/uptime/monitors'],
      ['POST', '/uptime/trials'],
      ['GET', '/uptime/served-by?host=shop.example.org'],
    ] as const) {
      const r = await o.call(method, url, method === 'POST' ? http('shop.example.org') : undefined);
      expect(r.statusCode, `${method} ${url}`).toBe(404);
    }
    const work = await ctx.app.inject({
      method: 'GET',
      url: '/ingest/v1/uptime/work',
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
    });
    expect(work.statusCode).toBe(404);
    await closeTestContext(ctx);

    // Switched on, the same Cloud has it.
    ctx = await createTestContext(CLOUD, { fetch: offline, resolve });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/setup' })).json().uptime).toBe(
      true,
    );
  });

  it('needs a verified email before the first monitor', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline, resolve });
    const o = await signup(ctx, `new-${Date.now()}@acme.example`);
    const r = await o.call('POST', '/uptime/monitors', http('shop.example.org'));
    expect(r.statusCode).toBe(403);
    expect(r.json().type).toBe('urn:watchlog:problem:email-unverified');
    await o.verify();
    const ok = await o.call('POST', '/uptime/monitors', http('shop.example.org'));
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json()).toMatchObject({
      name: 'shop.example.org',
      target: 'https://shop.example.org/',
      host: 'shop.example.org',
      state: 'waiting',
      expectMin: 200,
      expectMax: 399,
      downAfter: 2,
      checker: { kind: 'cloud' },
    });
  });

  it("refuses what the plan doesn't allow: Free's 5 monitors and 5 minutes; Pro's 1 minute", async () => {
    const { c, call, orgId } = await cloud();
    const oneMinute = await call(
      'POST',
      '/uptime/monitors',
      http('a.example.org', { intervalS: 60 }),
    );
    expect(oneMinute.statusCode).toBe(409);
    expect(oneMinute.json()).toMatchObject({
      type: 'urn:watchlog:problem:plan-limit',
      limit: 'interval',
      max: 300,
    });
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/uptime/monitors', http(`m${i}.example.org`));
      expect(r.statusCode, r.body).toBe(201);
    }
    const sixth = await call('POST', '/uptime/monitors', http('m6.example.org'));
    expect(sixth.statusCode).toBe(409);
    expect(sixth.json()).toMatchObject({ limit: 'monitors', max: 5 });
    const list = await call('GET', '/uptime/monitors');
    expect(list.json().limits).toEqual({ monitors: 5, minIntervalS: 300 });
    expect(list.json().monitors).toHaveLength(5);
    // Pro: 1-minute checks and 50 monitors.
    await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    const pro = await call('POST', '/uptime/monitors', http('m6.example.org', { intervalS: 60 }));
    expect(pro.statusCode, pro.body).toBe(201);
    expect((await call('GET', '/uptime/monitors')).json().limits).toEqual({
      monitors: 50,
      minIntervalS: 60,
    });
  });

  it('refuses internal, local and own addresses, blocked ports and hosts, and names that do not resolve', async () => {
    const { c, call } = await cloud();
    await c.db
      .insertInto('uptime_blocked_hosts')
      .values({ host: 'asked-us.example.org', reason: 'owner asked by email', created_by: 'staff' })
      .execute();
    const refused: [object, RegExp][] = [
      [http('localhost:8080'), /local name/],
      [http('api.internal'), /local name/],
      [http('printer.local'), /local name/],
      [http('intranet'), /local name/],
      [http('http://10.0.0.1/'), /public addresses only/],
      [http('http://127.0.0.1/'), /public addresses only/],
      [http('http://[::1]/'), /public addresses only/],
      [http('http://[fd00::1]/'), /public addresses only/],
      [http('http://100.64.0.1/'), /public addresses only/],
      [http('http://169.254.169.254/latest/meta-data/'), /public addresses only/],
      [http('metadata.example.org'), /public addresses only/],
      [http('inside.example.org'), /public addresses only/],
      // Every answer counts: one internal address among public ones refuses the name.
      [http('mixed.example.org'), /public addresses only/],
      [http('watchlog-own.example.org'), /WatchLog's own addresses/],
      [http('nowhere.example.org'), /doesn't resolve/],
      [http('asked-us.example.org'), /asked WatchLog not to check it/],
      [{ ...http('x'), kind: 'tcp', target: 'mail.example.org:25' }, /port 25/],
      [{ ...http('x'), kind: 'tcp', target: 'files.example.org:445' }, /port 445/],
      [http('https://shop.example.org:23/'), /port 23/],
    ];
    for (const [body, message] of refused) {
      const r = await call('POST', '/uptime/monitors', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().type, JSON.stringify(body)).toBe('urn:watchlog:problem:uptime-target');
      expect(r.json().detail, JSON.stringify(body)).toMatch(message);
    }
    // Not addresses at all: 400 without the type.
    for (const body of [
      http('ftp://files.example.org/'),
      http('https://user:pass@shop.example.org/'),
      { ...http('x'), kind: 'tcp', target: 'shop.example.org' },
      { ...http('x'), kind: 'keyword', target: 'shop.example.org' },
    ]) {
      const r = await call('POST', '/uptime/monitors', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await c.db.selectFrom('uptime_monitors').selectAll().execute()).toEqual([]);
  });

  it('limits one host to 20 monitors across every org', async () => {
    const { c, call } = await cloud();
    // 20 monitors of one host in other orgs.
    for (let i = 0; i < 20; i++) {
      const org = newId();
      await c.db
        .insertInto('orgs')
        .values({ id: org, name: `other ${i}`, slug: `other-${org.slice(-8)}`, plan: 'free' })
        .execute();
      await c.db
        .insertInto('uptime_monitors')
        .values({
          id: newId(),
          org_id: org,
          name: 'victim',
          kind: 'http',
          target: 'https://victim.example.org/',
          host: 'victim.example.org',
          interval_s: 300,
          checker: 'cloud',
        })
        .execute();
    }
    const r = await call('POST', '/uptime/monitors', http('victim.example.org/login'));
    expect(r.statusCode).toBe(409);
    expect(r.json().type).toBe('urn:watchlog:problem:uptime-target');
    expect(r.json().detail).toMatch(/support@watchlog\.io/);
    // The answer says nothing of the other orgs.
    expect(r.body).not.toMatch(/other \d/);
    // A paused one doesn't count.
    await c.db
      .updateTable('uptime_monitors')
      .set({ paused_at: new Date(), pause_reason: 'person' })
      .where('host', '=', 'victim.example.org')
      .where('name', '=', 'victim')
      .where(
        'id',
        '=',
        (
          await c.db
            .selectFrom('uptime_monitors')
            .select('id')
            .where('host', '=', 'victim.example.org')
            .executeTakeFirstOrThrow()
        ).id,
      )
      .execute();
    const now = await call('POST', '/uptime/monitors', http('victim.example.org/login'));
    expect(now.statusCode, now.body).toBe(201);
  });

  it('lets Viewers read and only Owners and Admins change; an API token gets 403', async () => {
    const { c, call, orgId } = await cloud();
    const m = (await call('POST', '/uptime/monitors', http('shop.example.org'))).json();
    const { createUserSession } = await import('./helpers.js');
    const viewer = await createUserSession(c.db, { role: 'viewer', orgId });
    const as = (method: string, url: string, payload?: object) =>
      c.app.inject({
        method: method as 'GET',
        url: `/api/v1${url}`,
        cookies: { wl_session: viewer.cookie },
        ...(payload ? { payload } : {}),
      });
    expect((await as('GET', '/uptime/monitors')).statusCode).toBe(200);
    expect((await as('GET', `/uptime/monitors/${m.id}`)).statusCode).toBe(200);
    expect((await as('POST', '/uptime/monitors', http('x.example.org'))).statusCode).toBe(403);
    expect((await as('POST', `/uptime/monitors/${m.id}/pause`)).statusCode).toBe(403);
    expect((await as('DELETE', `/uptime/monitors/${m.id}`)).statusCode).toBe(403);
    expect((await as('POST', '/uptime/trials', http('x.example.org'))).statusCode).toBe(403);
    const token = (await call('POST', '/api-tokens', { name: 'read' })).json().value as string;
    const t = await c.app.inject({
      method: 'GET',
      url: '/api/v1/uptime/monitors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(t.statusCode).toBe(403);
    expect(t.json().type).toBe('urn:watchlog:problem:token-scope');
  });

  it("checks from the org's own collector, on 1.15 or later, by cluster and server", async () => {
    const { c, call, orgId } = await cloud();
    // Pro: a cluster and a fleet (Free has one).
    await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    const cluster = async (name: string, kind: 'kubernetes' | 'server') => {
      const r = await call('POST', '/clusters', { name, kind });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().cluster.id as string;
    };
    const k8s = await cluster('prod', 'kubernetes');
    const fleet = await cluster('servers', 'server');
    const agent = (clusterId: string, host = '') => ({
      kind: 'http',
      target: 'http://api.internal:8080/health',
      intervalS: 300,
      checker: { kind: 'agent', clusterId, host },
    });
    const none = await call('POST', '/uptime/monitors', agent(k8s));
    expect(none.statusCode).toBe(400);
    expect(none.json().detail).toMatch(/no integrations collector/);
    const seen = (clusterId: string, host: string, version: string) =>
      c.db
        .insertInto('integration_collectors')
        .values({
          id: newId(),
          org_id: orgId,
          cluster_id: clusterId,
          host,
          mode: host ? 'docker' : 'kubernetes',
          version,
          last_seen_at: new Date(),
        })
        .execute();
    await seen(k8s, '', '1.14.1');
    const old = await call('POST', '/uptime/monitors', agent(k8s));
    expect(old.statusCode).toBe(400);
    expect(old.json().detail).toMatch(/1\.15\.0 or later/);
    await c.db.updateTable('integration_collectors').set({ version: '1.15.0' }).execute();
    // Internal names are fine from the user's own network: their choice (ADR-290).
    const ok = await call('POST', '/uptime/monitors', agent(k8s, 'ignored-on-kubernetes'));
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().checker).toMatchObject({
      kind: 'agent',
      clusterId: k8s,
      clusterName: 'prod',
      clusterKind: 'kubernetes',
      host: '',
    });
    // A server fleet: a server that runs a collector.
    expect((await call('POST', '/uptime/monitors', agent(fleet, 'web-1'))).statusCode).toBe(400);
    await seen(fleet, 'web-1', '1.15.2');
    const srv = await call('POST', '/uptime/monitors', agent(fleet, 'web-1'));
    expect(srv.statusCode, srv.body).toBe(201);
    expect(srv.json().checker).toMatchObject({ clusterId: fleet, host: 'web-1' });
  });

  it('pauses and resumes, changes a target, and deletes', async () => {
    const { c, call, orgId } = await cloud();
    const m = (await call('POST', '/uptime/monitors', http('shop.example.org'))).json();
    const paused = await call('POST', `/uptime/monitors/${m.id}/pause`);
    expect(paused.statusCode).toBe(200);
    expect(paused.json()).toMatchObject({ state: 'paused', paused: { reason: 'person' } });
    const gaps = await c.db
      .selectFrom('uptime_gaps')
      .selectAll()
      .where('monitor_id', '=', m.id)
      .execute();
    expect(gaps).toMatchObject([{ reason: 'paused', ended_at: null }]);
    const resumed = await call('POST', `/uptime/monitors/${m.id}/resume`);
    expect(resumed.json()).toMatchObject({ state: 'waiting', paused: null });
    const closed = await c.db
      .selectFrom('uptime_gaps')
      .selectAll()
      .where('monitor_id', '=', m.id)
      .execute();
    expect(closed[0]!.ended_at).not.toBeNull();
    // A monitor that was down, with its target changed, starts again.
    await c.db
      .updateTable('uptime_monitors')
      .set({ state: 'down', state_error_kind: 'status', state_error: '503' })
      .where('id', '=', m.id)
      .execute();
    await c.db
      .insertInto('uptime_incidents')
      .values({
        id: newId(),
        org_id: orgId,
        monitor_id: m.id,
        kind: 'down',
        started_at: new Date(Date.now() - 600_000),
      })
      .execute();
    const changed = await call(
      'PATCH',
      `/uptime/monitors/${m.id}`,
      http('shop.example.org/health', { name: 'Shop health' }),
    );
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({
      name: 'Shop health',
      target: 'https://shop.example.org/health',
      state: 'waiting',
      error: null,
    });
    const open = await c.db
      .selectFrom('uptime_incidents')
      .selectAll()
      .where('monitor_id', '=', m.id)
      .where('ended_at', 'is', null)
      .execute();
    expect(open).toEqual([]);
    // A name alone keeps the state.
    await c.db.updateTable('uptime_monitors').set({ state: 'up' }).where('id', '=', m.id).execute();
    const renamed = await call(
      'PATCH',
      `/uptime/monitors/${m.id}`,
      http('shop.example.org/health', { name: 'Shop' }),
    );
    expect(renamed.json()).toMatchObject({ name: 'Shop', state: 'up' });
    expect((await call('DELETE', `/uptime/monitors/${m.id}`)).statusCode).toBe(204);
    expect((await call('GET', `/uptime/monitors/${m.id}`)).statusCode).toBe(404);
    expect(await c.db.selectFrom('uptime_incidents').selectAll().execute()).toEqual([]);
  });

  it("lists a monitor's incidents up to a time, with the why each was found with (ADR-313)", async () => {
    const { c, call, orgId } = await cloud();
    const m = (await call('POST', '/uptime/monitors', http('shop.example.org'))).json();
    const hour = 3_600_000;
    const now = Date.now();
    const why = {
      state: 'likely',
      text: 'shop/api has no pod.',
      headline: { code: 'dependency_down_scaled', facts: { name: 'api' } },
      subject: 'workload:shop/Deployment/api',
      clusterId: newId(),
      chain: [],
      at: Date.now() - 5 * 3_600_000,
    };
    for (const [ago, w] of [
      [5 * hour, why],
      [3 * hour, null],
      [1 * hour, null],
    ] as const) {
      await c.db
        .insertInto('uptime_incidents')
        .values({
          id: newId(),
          org_id: orgId,
          monitor_id: m.id,
          kind: 'down',
          started_at: new Date(now - ago),
          ended_at: new Date(now - ago + 600_000),
          why: w ? JSON.stringify(w) : null,
        })
        .execute();
    }
    const all = (await call('GET', `/uptime/monitors/${m.id}/incidents`)).json();
    expect(all.incidents).toHaveLength(3);
    const res = await call('GET', `/uptime/monitors/${m.id}/incidents?days=1&to=${now - 4 * hour}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().incidents).toMatchObject([
      { startedAt: now - 5 * hour, why: { text: 'shop/api has no pod.' } },
    ]);
  });

  it('a monitor paused by the plan resumes only within the limit; one blocked never', async () => {
    const { c, call } = await cloud();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await call('POST', '/uptime/monitors', http(`m${i}.example.org`))).json().id);
    }
    await c.db
      .updateTable('uptime_monitors')
      .set({ paused_at: new Date(), pause_reason: 'plan' })
      .where('id', '=', ids[4]!)
      .execute();
    // Another fills the fifth place, so the paused one can't come back.
    expect((await call('POST', '/uptime/monitors', http('m5.example.org'))).statusCode).toBe(409);
    await c.db
      .updateTable('uptime_monitors')
      .set({ paused_at: null, pause_reason: null })
      .where('id', '=', ids[4]!)
      .execute();
    await call('POST', `/uptime/monitors/${ids[4]}/pause`);
    await c.db
      .updateTable('uptime_monitors')
      .set({ pause_reason: 'plan' })
      .where('id', '=', ids[4]!)
      .execute();
    const back = await call('POST', `/uptime/monitors/${ids[4]}/resume`);
    expect(back.statusCode, back.body).toBe(200);
    await c.db
      .updateTable('uptime_monitors')
      .set({ paused_at: new Date(), pause_reason: 'blocked' })
      .where('id', '=', ids[0]!)
      .execute();
    const blocked = await call('POST', `/uptime/monitors/${ids[0]}/resume`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().detail).toMatch(/asked WatchLog not to check it/);
  });

  it('a trial goes to the prober and comes back with its result, for its own org only', async () => {
    const { c, call } = await cloud();
    const t = await call('POST', '/uptime/trials', http('shop.example.org'));
    expect(t.statusCode, t.body).toBe(202);
    const id = t.json().id as string;
    expect(id).toMatch(/^trial_/);
    expect((await call('GET', `/uptime/trials/${id}`)).json()).toEqual({
      done: false,
      result: null,
    });
    const work = await c.app.inject({
      method: 'GET',
      url: '/ingest/v1/uptime/work',
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
    });
    expect(work.statusCode).toBe(200);
    expect(work.json().trials).toEqual([
      expect.objectContaining({ id, target: 'https://shop.example.org/' }),
    ]);
    const posted = await c.app.inject({
      method: 'POST',
      url: '/ingest/v1/uptime/results',
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
      payload: {
        network_ok: true,
        results: [{ id, at_ms: Date.now(), ok: true, status: 200, total_ms: 123, dns_ms: 40 }],
      },
    });
    expect(posted.statusCode, posted.body).toBe(200);
    const done = (await call('GET', `/uptime/trials/${id}`)).json();
    // The response time as the monitor's pages show it: without the lookup (ADR-305).
    expect(done).toMatchObject({
      done: true,
      result: { ok: true, status: 200, total_ms: 123, dns_ms: 40, response_ms: 83 },
    });
    // A certificate's times, sent in Unix seconds by the checkers (the prober's real shape),
    // come back in milliseconds, as every other time: the try read "Certificate expired"
    // for every https address in 1.15.0.
    const notAfterS = Math.floor(Date.now() / 1000) + 61 * 86_400;
    const notBeforeS = notAfterS - 90 * 86_400;
    const t2 = await call('POST', '/uptime/trials', http('cert.example.org'));
    const id2 = t2.json().id as string;
    await c.app.inject({
      method: 'GET',
      url: '/ingest/v1/uptime/work',
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
    });
    const posted2 = await c.app.inject({
      method: 'POST',
      url: '/ingest/v1/uptime/results',
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
      payload: {
        network_ok: true,
        results: [
          {
            id: id2,
            at_ms: Date.now(),
            ok: true,
            status: 200,
            total_ms: 80,
            cert: {
              names: ['cert.example.org'],
              subject: 'CN=cert.example.org',
              issuer: 'CN=R11,O=Let’s Encrypt,C=US',
              issuerOrg: 'Let’s Encrypt',
              notBefore: notBeforeS,
              notAfter: notAfterS,
              fingerprint: 'a'.repeat(64),
              chain: 'complete',
            },
          },
        ],
      },
    });
    expect(posted2.statusCode, posted2.body).toBe(200);
    const cert = (await call('GET', `/uptime/trials/${id2}`)).json().result.cert;
    expect(cert).toMatchObject({ notAfter: notAfterS * 1000, notBefore: notBeforeS * 1000 });
    expect(Math.floor((cert.notAfter - Date.now()) / 86_400_000)).toBe(60);
    // Another org can't read it.
    const other = await signup(c, `other-${Date.now()}@acme.example`);
    expect((await other.call('GET', `/uptime/trials/${id}`)).statusCode).toBe(404);
    // Ten tries a minute per org.
    for (let i = 0; i < 9; i++) await call('POST', '/uptime/trials', http('shop.example.org'));
    const tooMany = await call('POST', '/uptime/trials', http('shop.example.org'));
    expect(tooMany.statusCode).toBe(429);
    // Nothing was saved as a monitor.
    expect(await c.db.selectFrom('uptime_monitors').selectAll().execute()).toEqual([]);
  });
});
