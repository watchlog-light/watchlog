// SPDX-License-Identifier: AGPL-3.0-only
// A verified address before Cloud's first cluster, fleet or monitor (ADR-311). A Cloud
// account created a fleet before verifying: POST /clusters had no check, only monitors did.
// A self-hosted account is never marked verified, so it is never asked (Uptime is Cloud's).
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import type { Resolver } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import {
  closeTestContext,
  createTestContext,
  markVerified,
  setupAdmin,
  type TestContext,
} from './helpers.js';

const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  ingestUrl: 'https://ingest.watchlog.example',
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: {
    enabled: true,
    proberToken: 'prober-token-for-tests-0123456789abcdef',
    deny: [],
  },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;
const resolve: Resolver = async () => [{ address: '93.184.216.34', family: 4 }];

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

function as(c: TestContext, cookie: string) {
  return (method: 'GET' | 'POST', url: string, payload?: object) =>
    c.app.inject({
      method,
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
}

describe('a verified address first (ADR-311)', () => {
  it('Cloud: no cluster, fleet or monitor until the address is verified; then each is made', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline, resolve });
    const c = ctx;
    const res = await c.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: `new-${newId()}@acme.example`, password: 'a long enough password' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
    const call = as(c, cookie);
    const monitor = {
      kind: 'http',
      target: 'shop.example.org',
      intervalS: 300,
      checker: { kind: 'cloud' },
    };

    for (const [url, body] of [
      ['/clusters', { name: 'prod', kind: 'kubernetes' }],
      ['/clusters', { name: 'hosts', kind: 'server' }],
      ['/clusters', { name: 'box', kind: 'docker' }],
      ['/uptime/monitors', monitor],
    ] as const) {
      const r = await call('POST', url, body);
      expect(r.statusCode, `${url} ${JSON.stringify(body)}`).toBe(403);
      expect(r.json()).toMatchObject({
        type: 'urn:watchlog:problem:email-unverified',
        detail: expect.stringMatching(/Verify your email address first/),
      });
    }
    const orgId = (await call('GET', '/me')).json().user.org.id as string;
    for (const table of ['clusters', 'uptime_monitors'] as const) {
      const rows = await c.db.selectFrom(table).select('id').where('org_id', '=', orgId).execute();
      expect(rows, table).toEqual([]);
    }

    await markVerified(c.db, cookie);
    const fleet = await call('POST', '/clusters', { name: 'hosts', kind: 'server' });
    expect(fleet.statusCode, fleet.body).toBe(201);
    const m = await call('POST', '/uptime/monitors', monitor);
    expect(m.statusCode, m.body).toBe(201);
  });

  it('self-hosted: the first admin makes a cluster and a fleet without verifying', async () => {
    ctx = await createTestContext();
    const call = as(ctx, await setupAdmin(ctx.app));
    for (const kind of ['kubernetes', 'server'] as const) {
      const r = await call('POST', '/clusters', { name: kind, kind });
      expect(r.statusCode, r.body).toBe(201);
    }
  });
});
