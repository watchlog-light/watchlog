// SPDX-License-Identifier: AGPL-3.0-only
// The org's privacy settings (ADR-251): who reads and changes "client addresses (Nginx)",
// in Community and in Cloud, and the heartbeat's answer that carries it to the agents.
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { PrivacySettings, PRIVACY_CACHE_MS } from '../src/modules/settings/privacy.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  type TestContext,
  markVerified,
} from './helpers.js';

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

function client(c: TestContext, cookie: string) {
  return (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) =>
    c.app.inject({
      method,
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
}

async function heartbeatAs(c: TestContext, token: string) {
  return c.app.inject({
    method: 'POST',
    url: '/ingest/v1/heartbeat',
    headers: { authorization: `Bearer ${token}`, 'x-watchlog-agent': 'web-1' },
    payload: { agent_version: '1.1.0', mode: 'docker', node: 'web-1', capabilities: {}, series: 1 },
  });
}

describe('privacy settings (Community)', () => {
  it('everyone reads it, Owners and Admins change it, and the heartbeat answers it', async () => {
    ctx = await createTestContext();
    const c = ctx;
    const owner = client(c, await setupAdmin(c.app));
    const orgId = (await owner('GET', '/me')).json().user.org.id as string;
    const admin = client(c, (await createUserSession(c.db, { role: 'admin', orgId })).cookie);
    const viewer = client(c, (await createUserSession(c.db, { role: 'viewer', orgId })).cookie);

    // The default.
    for (const as of [owner, admin, viewer]) {
      const r = await as('GET', '/settings/privacy');
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ nginxClientAddresses: 'on' });
    }
    // Without a session.
    expect(
      (await c.app.inject({ method: 'GET', url: '/api/v1/settings/privacy' })).statusCode,
    ).toBe(401);

    const created = await owner('POST', '/clusters', { name: 'fleet', kind: 'server' });
    expect(created.statusCode, created.body).toBe(201);
    const token = created.json().token.value as string;
    const first = await heartbeatAs(c, token);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ settings: { nginx_client_addresses: 'on' } });

    // A viewer can't change it; a bad value is refused.
    expect(
      (await viewer('PUT', '/settings/privacy', { nginxClientAddresses: 'off' })).statusCode,
    ).toBe(403);
    expect(
      (await owner('PUT', '/settings/privacy', { nginxClientAddresses: 'hide' })).statusCode,
    ).toBe(400);

    // An admin shortens them: read back, and the next heartbeat answers it at once.
    const set = await admin('PUT', '/settings/privacy', { nginxClientAddresses: 'shorten' });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toEqual({ nginxClientAddresses: 'shorten' });
    expect((await viewer('GET', '/settings/privacy')).json()).toEqual({
      nginxClientAddresses: 'shorten',
    });
    expect((await heartbeatAs(c, token)).json()).toEqual({
      settings: { nginx_client_addresses: 'shorten' },
    });

    const off = await owner('PUT', '/settings/privacy', { nginxClientAddresses: 'off' });
    expect(off.json()).toEqual({ nginxClientAddresses: 'off' });
    expect((await heartbeatAs(c, token)).json()).toEqual({
      settings: { nginx_client_addresses: 'off' },
    });
    const row = await c.db
      .selectFrom('orgs')
      .select('nginx_client_addresses')
      .where('id', '=', orgId)
      .executeTakeFirstOrThrow();
    expect(row.nginx_client_addresses).toBe('off');
  });

  it('keeps a value a minute for the heartbeat, then reads it again', async () => {
    ctx = await createTestContext();
    const c = ctx;
    const owner = client(c, await setupAdmin(c.app));
    const orgId = (await owner('GET', '/me')).json().user.org.id as string;
    let now = 1_000_000;
    const privacy = new PrivacySettings(c.db, () => now);
    expect(await privacy.cachedNginxClientAddresses(orgId)).toBe('on');
    // Changed by another process: this one's cache still answers until the minute is over.
    await c.db
      .updateTable('orgs')
      .set({ nginx_client_addresses: 'off' })
      .where('id', '=', orgId)
      .execute();
    expect(await privacy.cachedNginxClientAddresses(orgId)).toBe('on');
    now += PRIVACY_CACHE_MS;
    expect(await privacy.cachedNginxClientAddresses(orgId)).toBe('off');
    // Changed through this process: seen at once.
    await privacy.setNginxClientAddresses(orgId, 'shorten');
    expect(await privacy.cachedNginxClientAddresses(orgId)).toBe('shorten');
  });
});

describe('privacy settings (Cloud)', () => {
  const CLOUD: Partial<Config> = {
    edition: 'cloud',
    cookieSecure: 'always',
    ingestUrl: 'https://ingest.watchlog.example',
    accounts: {
      turnstile: {},
      supportEmail: 'support@watchlog.io',
      sampleUrl: 'https://demo.watchlog.io',
    },
  };
  const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;

  it("is each org's own and can be changed in Cloud", async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const c = ctx;
    const signup = async (email: string) => {
      const res = await c.app.inject({
        method: 'POST',
        url: '/api/v1/auth/signup',
        payload: { email, password: 'a long enough password' },
      });
      expect(res.statusCode, res.body).toBe(201);
      const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
      await markVerified(c.db, cookie);
      return client(c, cookie);
    };
    const a = await signup(`privacy-a-${Date.now()}@acme.example`);
    const b = await signup(`privacy-b-${Date.now()}@other.example`);
    const put = await a('PUT', '/settings/privacy', { nginxClientAddresses: 'off' });
    expect(put.statusCode, put.body).toBe(200);
    expect((await a('GET', '/settings/privacy')).json()).toEqual({ nginxClientAddresses: 'off' });
    // The other org keeps its own.
    expect((await b('GET', '/settings/privacy')).json()).toEqual({ nginxClientAddresses: 'on' });

    const created = await b('POST', '/clusters', { name: 'fleet', kind: 'server' });
    expect(created.statusCode, created.body).toBe(201);
    const hb = await heartbeatAs(c, created.json().token.value as string);
    expect(hb.statusCode, hb.body).toBe(200);
    expect(hb.json()).toEqual({ settings: { nginx_client_addresses: 'on' } });
  });
});
