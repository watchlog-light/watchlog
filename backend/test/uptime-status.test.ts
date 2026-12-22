// SPDX-License-Identifier: AGPL-3.0-only
// The public status pages (ADR-290, slice 3): served only on the status host, from the
// public snapshot only. An org whose monitors carry addresses, clusters, servers, workloads,
// causes, log lines and errors shows none of them; another org's monitors never appear; an
// unknown, switched-off or taken-down page is the same plain 404; the headers (a strict
// policy without inline script, nosniff, the cache, noindex, no cookie); the session cookie
// stays host-only; the slug rules; the logo pipeline; roles, API tokens and the plan's line.
import { crc32, deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { newId } from '../src/lib/ids.js';
import { insertCluster } from '../src/modules/clusters/service.js';
import { buildInternalApp } from '../src/modules/internal/app.js';
import { LOGO_BOX, processLogo } from '../src/modules/uptime/status-logo.js';
import { slugRefusal } from '../src/modules/uptime/status-page.js';
import { STATUS_CSP, statusTokens } from '../src/modules/uptime/status-public.js';
import { PublicSnapshotS, checkSnapshot } from '../src/modules/uptime/status-snapshot.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  type TestContext,
} from './helpers.js';

const STATUS_URL = 'https://status.watchlog.test';
const SH = 'status.watchlog.test';
const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  ingestUrl: 'https://ingest.watchlog.example',
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: { enabled: true, deny: [], statusUrl: STATUS_URL },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;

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
  const setCookie = [res.headers['set-cookie']].flat().join('\n');
  const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
  const call = (method: string, url: string, payload?: object) =>
    c.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
  const me = (await call('GET', '/me')).json().user;
  return { call, cookie, setCookie, orgId: me.org.id as string, userId: me.id as string };
}

/** What may never reach a public page, per org. */
const secretsOf = (label: string) => [
  `secret-host-${label}.example.org`,
  `SECRET_TOKEN_${label}`,
  `private-name-${label}`,
  `cluster-secret-${label}`,
  `node-secret-${label}`,
  `workload-secret-${label}`,
  `SECRET_ERROR_${label}`,
  `LOGLINE_SECRET_${label}`,
  `CAUSE_SECRET_${label}`,
  `keyword-secret-${label}`,
  `hidden-monitor-${label}`,
];

/**
 * An org with four monitors (one not on its page) full of things the page must not show, a
 * past outage, a current one with its Why, and its page saved as `acme-<label>`.
 */
async function seedOrg(c: TestContext, label: string) {
  const owner = await signup(c, `owner-${label}-${Date.now()}@acme.example`);
  const { orgId } = owner;
  const cluster = await insertCluster(c.db, orgId, `cluster-secret-${label}`, 'server');
  const now = Date.now();
  const monitor = async (n: number, extra: Record<string, unknown>) => {
    const id = newId();
    await c.db
      .insertInto('uptime_monitors')
      .values({
        id,
        org_id: orgId,
        name: `private-name-${label}-${n}`,
        kind: 'keyword',
        keyword: `keyword-secret-${label}`,
        target: `https://secret-host-${label}.example.org/health?key=SECRET_TOKEN_${label}`,
        host: `secret-host-${label}.example.org`,
        interval_s: 60,
        checker: 'cloud',
        state: 'up',
        created_at: new Date(now - 100 * 86_400_000),
        ...extra,
      } as never)
      .execute();
    return id;
  };
  const why = {
    state: 'likely',
    text: `CAUSE_SECRET_${label}: workload-secret-${label} crashed`,
    headline: { code: 'crash', facts: { name: `workload-secret-${label}` } },
    subject: `workload:default/Deployment/workload-secret-${label}`,
    clusterId: cluster.id,
    chain: [],
    log: `LOGLINE_SECRET_${label} panic: nil pointer`,
    at: now,
  };
  const down = await monitor(1, {
    checker: 'agent',
    checker_cluster_id: cluster.id,
    checker_host: `node-secret-${label}`,
    state: 'down',
    state_since: new Date(now - 6 * 60_000),
    state_error_kind: 'http',
    state_error: `SECRET_ERROR_${label} HTTP 503`,
    served_by: JSON.stringify({
      kind: 'workload',
      clusterId: cluster.id,
      namespace: 'default',
      workloadKind: 'Deployment',
      name: `workload-secret-${label}`,
    }),
  });
  const up = await monitor(2, {});
  const slow = await monitor(3, { state: 'slow', state_since: new Date(now - 20 * 60_000) });
  const hidden = await monitor(4, { name: `hidden-monitor-${label}` });
  // The agent's collector is reporting, so the down monitor is checked.
  await c.db
    .insertInto('uptime_incidents')
    .values([
      {
        id: newId(),
        org_id: orgId,
        monitor_id: down,
        kind: 'down',
        started_at: new Date(now - 6 * 60_000),
        ended_at: null,
        error_kind: 'http',
        error: `SECRET_ERROR_${label} HTTP 503`,
        why: JSON.stringify(why),
      },
      {
        id: newId(),
        org_id: orgId,
        monitor_id: up,
        kind: 'down',
        started_at: new Date(now - 3 * 86_400_000 - 6 * 3_600_000),
        ended_at: new Date(now - 3 * 86_400_000 - 6 * 3_600_000 + 11 * 60_000),
        error_kind: 'timeout',
        error: `SECRET_ERROR_${label} timeout after 10 s`,
        why: JSON.stringify(why),
      },
      {
        id: newId(),
        org_id: orgId,
        monitor_id: hidden,
        kind: 'down',
        started_at: new Date(now - 2 * 86_400_000),
        ended_at: new Date(now - 2 * 86_400_000 + 5 * 60_000),
        error_kind: 'timeout',
        error: `SECRET_ERROR_${label}`,
      },
    ])
    .execute();
  const put = await owner.call('PUT', '/uptime/status-page', {
    slug: `acme-${label}`,
    name: `Acme ${label}`,
    enabled: true,
    noindex: false,
    watchlogLine: true,
    monitors: [
      { id: down, publicName: `Checkout ${label}` },
      { id: up, publicName: `Shop ${label}` },
      { id: slow, publicName: `Search ${label}` },
    ],
  });
  expect(put.statusCode, put.body).toBe(200);
  return { ...owner, cluster, ids: { down, up, slow, hidden } };
}

const onStatus = (c: TestContext, url: string, headers: Record<string, string> = {}) =>
  c.app.inject({ method: 'GET', url, headers: { host: SH, ...headers } });

function expectStatusHeaders(r: { headers: Record<string, unknown> }) {
  expect(r.headers['content-security-policy']).toBe(STATUS_CSP);
  expect(r.headers['x-content-type-options']).toBe('nosniff');
  expect(r.headers['set-cookie']).toBeUndefined();
}

describe('public status pages (ADR-290, slice 3)', () => {
  it('shows the public names and states from the snapshot, and none of what the monitors carry', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    const html = await onStatus(ctx, '/acme-zza');
    expect(html.statusCode, html.body).toBe(200);
    expect(html.headers['content-type']).toMatch(/^text\/html/);
    expect(html.body).toContain('Acme zza status');
    expect(html.body).toContain('Checkout zza is down');
    expect(html.body).toContain('Shop zza');
    expect(html.body).toContain('Search zza');
    expect(html.body).toContain('Report this page');
    expect(html.body).toContain('mailto:abuse@watchlog.io');
    expect(html.body).toContain('Get your own, free');
    // An outage of a shown monitor; the hidden monitor's never.
    expect(html.body).toContain('<strong>Shop zza</strong> was down for 11 minutes');
    const json = await onStatus(ctx, '/acme-zza/status.json');
    expect(json.statusCode).toBe(200);
    expect(json.headers['content-type']).toMatch(/^application\/json/);
    const snap = json.json();
    expect(Object.keys(snap).sort()).toEqual(Object.keys(PublicSnapshotS.properties).sort());
    expect(snap.monitors.map((m: { name: string; state: string }) => [m.name, m.state])).toEqual([
      ['Checkout zza', 'down'],
      ['Shop zza', 'operational'],
      ['Search zza', 'slow'],
    ]);
    expect(snap.monitors[1].days).toHaveLength(90);
    expect(snap.monitors[1].days.filter((d: string) => d === 'down')).toHaveLength(1);
    // The same days as drawn (ADR-303): one with an 11-minute stretch, amber.
    const drawn = snap.monitors[1].dayFacts as { kind: string; downMs: number }[];
    expect(drawn).toHaveLength(90);
    expect(
      drawn.filter((d) => d.kind === 'some').map((d) => Math.round(d.downMs / 60_000)),
    ).toEqual([11]);
    expect(drawn.some((d) => d.kind === 'long')).toBe(false);
    expect(snap.outages).toHaveLength(1);
    expect(snap.overall.state).toBe('down');
    for (const body of [html.body, json.body]) {
      for (const secret of [
        ...secretsOf('zza'),
        a.orgId,
        a.userId,
        a.cluster.id,
        ...Object.values(a.ids),
        'owner-zza',
        '@acme.example',
        'keyword',
        'agent',
        'interval',
      ]) {
        expect(body, secret).not.toContain(secret);
      }
    }
    // The page's markup: one script, a file; no inline script or style anywhere.
    expect(html.body.match(/<script/g)).toHaveLength(1);
    expect(html.body).toMatch(/<script type="module" src="\/status\.js\?v=[0-9a-f]+"><\/script>/);
    expect(html.body).not.toMatch(/\sstyle=|<style|\son[a-z]+=/i);
  });

  it("never shows another org's monitors, and can't be given them", async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    const b = await seedOrg(ctx, 'zzb');
    for (const url of ['/acme-zzb', '/acme-zzb/status.json']) {
      const r = await onStatus(ctx, url);
      expect(r.statusCode).toBe(200);
      for (const s of [...secretsOf('zza'), 'Checkout zza', 'Shop zza', 'Acme zza', a.orgId]) {
        expect(r.body, `${url}: ${s}`).not.toContain(s);
      }
      expect(r.body).toContain('Checkout zzb');
    }
    // B names A's monitor: refused, and B's page is unchanged.
    const put = await b.call('PUT', '/uptime/status-page', {
      slug: 'acme-zzb',
      name: 'Acme zzb',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [{ id: a.ids.up, publicName: 'Stolen' }],
    });
    expect(put.statusCode).toBe(400);
    expect(put.body).not.toContain(a.ids.up.slice(0, 8) + 'x');
    const rows = await ctx.db
      .selectFrom('status_page_monitors')
      .select('monitor_id')
      .where('org_id', '=', b.orgId)
      .execute();
    expect(rows.map((r) => r.monitor_id).sort()).toEqual([b.ids.down, b.ids.up, b.ids.slow].sort());
    // B's settings hold nothing of A's.
    const settings = await b.call('GET', '/uptime/status-page');
    for (const s of [...secretsOf('zza'), a.orgId, ...Object.values(a.ids)]) {
      expect(settings.body).not.toContain(s);
    }
    // A slug taken by A is refused for B without naming A.
    const taken = await b.call('PUT', '/uptime/status-page', {
      slug: 'acme-zza',
      name: 'Acme zzb',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [],
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.body).not.toContain('Acme zza');
    expect(taken.body).not.toContain(a.orgId);
  });

  it('answers the same plain 404 for an unknown, switched-off or taken-down page', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    const notFound = async (url: string) => {
      const r = await onStatus(ctx!, url);
      expect(r.statusCode, url).toBe(404);
      expect(r.headers['content-type'], url).toMatch(/^text\/plain/);
      expect(r.body, url).toBe('Not found\n');
      expectStatusHeaders(r);
      return r;
    };
    for (const url of [
      '/nothing-here',
      '/nothing-here/status.json',
      '/nothing-here/logo',
      '/A',
      '/acme-zza/other',
      '/acme-zza/logo', // no logo yet
      '/', // no root org configured
      '/favicon.ico',
      '/robots.txt',
    ]) {
      await notFound(url);
    }
    // Switched off.
    const base = {
      slug: 'acme-zza',
      name: 'Acme zza',
      noindex: false,
      watchlogLine: true,
      monitors: [],
    };
    expect(
      (await a.call('PUT', '/uptime/status-page', { ...base, enabled: false })).statusCode,
    ).toBe(200);
    await notFound('/acme-zza');
    await notFound('/acme-zza/status.json');
    expect(
      (await a.call('PUT', '/uptime/status-page', { ...base, enabled: true })).statusCode,
    ).toBe(200);
    expect((await onStatus(ctx, '/acme-zza')).statusCode).toBe(200);

    // Taken down by staff through the internal admin API, then restored.
    const ADMIN = 'a'.repeat(48);
    const internal = await buildInternalApp(
      { token: 'i'.repeat(48), adminToken: ADMIN, host: '127.0.0.1', port: 0 },
      { systemDb: ctx.db, entitlements: ctx.app.entitlements!, logLevel: 'silent' },
    );
    try {
      const staff = (method: 'GET' | 'POST', url: string, payload?: object) =>
        internal.inject({
          method,
          url: `/internal/admin/status-pages${url}`,
          headers: { authorization: `Bearer ${ADMIN}`, 'x-watchlog-staff': 'grace@watchlog.io' },
          ...(payload ? { payload } : {}),
        });
      expect((await staff('GET', '/nothing-here')).statusCode).toBe(404);
      const down = await staff('POST', '/acme-zza/take-down', { reason: 'phishing report #12' });
      expect(down.statusCode, down.body).toBe(200);
      expect(down.json()).toMatchObject({
        orgId: a.orgId,
        slug: 'acme-zza',
        takenDown: { by: 'grace@watchlog.io', reason: 'phishing report #12' },
      });
      await notFound('/acme-zza');
      await notFound('/acme-zza/status.json');
      // The org sees it, and can't lift it with its own settings.
      const settings = await a.call('GET', '/uptime/status-page');
      expect(settings.json().page.takenDown).toBe(true);
      expect(settings.body).not.toContain('phishing');
      await a.call('PUT', '/uptime/status-page', { ...base, enabled: true });
      await notFound('/acme-zza');
      const restored = await staff('POST', '/acme-zza/restore');
      expect(restored.json().takenDown).toBeNull();
      expect((await onStatus(ctx, '/acme-zza')).statusCode).toBe(200);
      // Without the admin's token: 401.
      const anon = await internal.inject({
        method: 'POST',
        url: '/internal/admin/status-pages/acme-zza/take-down',
        payload: { reason: 'x' },
      });
      expect(anon.statusCode).toBe(401);
    } finally {
      await internal.close();
    }

    // A suspended org's page is gone too.
    await ctx.db
      .updateTable('orgs')
      .set({ suspended_at: new Date() })
      .where('id', '=', a.orgId)
      .execute();
    await notFound('/acme-zza');
  });

  it('keeps the status host and the app apart', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    // The app's host never serves a status page: its usual 404.
    for (const host of [undefined, 'cloud.watchlog.test', 'status.watchlog.test.evil.example']) {
      const r = await ctx.app.inject({
        method: 'GET',
        url: '/acme-zza',
        ...(host ? { headers: { host } } : {}),
      });
      expect(r.statusCode, String(host)).toBe(404);
      expect(r.headers['content-type']).toMatch(/^application\/problem\+json/);
    }
    // The status host serves nothing of the app, signed in or not.
    for (const url of [
      '/api/v1/me',
      '/api/v1/uptime/status-page',
      '/api/v1/uptime/monitors',
      '/api/v1/health',
      '/ingest/v1/uptime/work',
      '/install.sh',
      '/mcp',
    ]) {
      const r = await onStatus(ctx, url, { cookie: `wl_session=${a.cookie}` });
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).toBe('Not found\n');
    }
    const post = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { host: SH },
      payload: { email: 'x@acme.example', password: 'whatever whatever' },
    });
    expect(post.statusCode).toBe(404);
    expect(post.headers['set-cookie']).toBeUndefined();
    // Any letter case of the host is the status host.
    expect((await onStatus(ctx, '/acme-zza', { host: 'STATUS.watchlog.TEST' })).statusCode).toBe(
      200,
    );
    // A cookie or token sent to it changes nothing, and none is set.
    const withCreds = await onStatus(ctx, '/acme-zza', {
      cookie: `wl_session=${a.cookie}`,
      authorization: 'Bearer wl_whatever',
    });
    expect(withCreds.statusCode).toBe(200);
    expect(withCreds.headers['set-cookie']).toBeUndefined();
  });

  it('sends the strict headers: policy, nosniff, cache, noindex when asked, no cookie', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    for (const url of ['/acme-zza', '/acme-zza/status.json']) {
      const r = await onStatus(ctx, url);
      expectStatusHeaders(r);
      expect(r.headers['cache-control']).toBe(
        'public, max-age=30, stale-while-revalidate=60, stale-if-error=86400',
      );
      expect(r.headers['x-robots-tag']).toBeUndefined();
    }
    const csp = STATUS_CSP;
    const script = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    expect(script).toBe("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    // The page's files.
    const page = (await onStatus(ctx, '/acme-zza')).body;
    const css = page.match(/href="(\/status\.css\?v=[0-9a-f]+)"/)![1]!;
    const js = page.match(/src="(\/status\.js\?v=[0-9a-f]+)"/)![1]!;
    const cssRes = await onStatus(ctx, css);
    expect(cssRes.statusCode).toBe(200);
    expect(cssRes.headers['content-type']).toMatch(/^text\/css/);
    expect(cssRes.body).toContain('--bg:');
    expect(cssRes.body).toContain('prefers-color-scheme: light');
    expect(cssRes.body).not.toContain(":root[data-theme='light']");
    expectStatusHeaders(cssRes);
    const jsRes = await onStatus(ctx, js);
    expect(jsRes.headers['content-type']).toMatch(/^text\/javascript/);
    expect(jsRes.body).toContain('export function staleSince');
    // Keep out of search engines.
    await a.call('PUT', '/uptime/status-page', {
      slug: 'acme-zza',
      name: 'Acme zza',
      enabled: true,
      noindex: true,
      watchlogLine: true,
      monitors: [],
    });
    for (const url of ['/acme-zza', '/acme-zza/status.json']) {
      const r = await onStatus(ctx, url);
      expect(r.headers['x-robots-tag'], url).toBe('noindex, nofollow');
    }
    expect((await onStatus(ctx, '/acme-zza')).body).toContain(
      '<meta name="robots" content="noindex, nofollow">',
    );
    // Cloud's session cookie is host-only: never a Domain, so never sent to the status host.
    expect(a.setCookie).toMatch(/wl_session=/);
    expect(a.setCookie).not.toMatch(/domain=/i);
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nobody@acme.example', password: 'wrong wrong wrong' },
    });
    expect([login.headers['set-cookie']].flat().join('')).not.toMatch(/domain=/i);
  });

  it('serves WatchLog’s own page at the root, which alone may use a reserved slug', async () => {
    const rootId = newId();
    ctx = await createTestContext(
      { ...CLOUD, uptime: { ...CLOUD.uptime!, statusRootOrg: rootId } },
      { fetch: offline },
    );
    await ctx.db
      .insertInto('orgs')
      .values({ id: rootId, name: 'WatchLog', slug: 'watchlog-own', plan: 'free' })
      .execute();
    const root = await createUserSession(ctx.db, { role: 'owner', orgId: rootId });
    const other = await signup(ctx, `other-${Date.now()}@acme.example`);
    const body = {
      slug: 'watchlog',
      name: 'WatchLog',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [],
    };
    const reserved = await other.call('PUT', '/uptime/status-page', body);
    expect(reserved.statusCode).toBe(400);
    expect(reserved.json().detail).toMatch(/reserved/);
    // Before WatchLog's page exists, the root is a 404.
    expect((await onStatus(ctx, '/')).statusCode).toBe(404);
    const own = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/uptime/status-page',
      cookies: { wl_session: root.cookie },
      payload: body,
    });
    expect(own.statusCode, own.body).toBe(200);
    const r = await onStatus(ctx, '/');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.body).toContain('WatchLog status');
    expect(r.body).toContain('data-json="/watchlog/status.json"');
    expect((await onStatus(ctx, '/watchlog')).statusCode).toBe(200);
  });

  it('refuses bad and reserved slugs', async () => {
    for (const bad of ['ab', 'A-b-c', '-abc', 'abc-', 'a_bc', 'a.bc', 'a'.repeat(41), 'ab c']) {
      expect(slugRefusal(bad), bad).toMatch(/3 to 40/);
    }
    for (const word of ['api', 'www', 'admin', 'status', 'login', 'watchlog', 'watchlog-acme']) {
      expect(slugRefusal(word), word).toMatch(/reserved/);
      expect(slugRefusal(word, true), word).toBeNull();
    }
    for (const good of ['acme', 'acme-shop', 'a1b', '123', 'x'.repeat(40)]) {
      expect(slugRefusal(good), good).toBeNull();
    }
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const o = await signup(ctx, `slugs-${Date.now()}@acme.example`);
    const put = (slug: string) =>
      o.call('PUT', '/uptime/status-page', {
        slug,
        name: 'Acme',
        enabled: true,
        noindex: false,
        watchlogLine: true,
        monitors: [],
      });
    expect((await put('admin')).statusCode).toBe(400);
    expect((await put('a_b_c')).statusCode).toBe(400);
    // Upper case is taken as lower case.
    const ok = await put('Acme-Shop');
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().page.slug).toBe('acme-shop');
    expect(ok.json().url).toBe(`${STATUS_URL}/acme-shop`);
    expect(ok.json().base).toBe(STATUS_URL);
    // Names are plain text on one line.
    const named = await o.call('PUT', '/uptime/status-page', {
      slug: 'acme-shop',
      name: 'Acme\n<b>Shop</b>‮',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [],
    });
    expect(named.json().page.name).toBe('Acme <b>Shop</b>');
    const html = (await onStatus(ctx, '/acme-shop')).body;
    expect(html).toContain('Acme &lt;b&gt;Shop&lt;/b&gt; status');
    expect(html).not.toContain('<b>Shop</b>');
  });

  it('keeps the WatchLog line on Free; Pro may remove it', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    const body = {
      slug: 'acme-zza',
      name: 'Acme zza',
      enabled: true,
      noindex: false,
      watchlogLine: false,
      monitors: [],
    };
    const free = await a.call('PUT', '/uptime/status-page', body);
    expect(free.statusCode).toBe(409);
    expect(free.json()).toMatchObject({ code: 'plan-limit', limit: 'status-page-line' });
    expect((await onStatus(ctx, '/acme-zza')).body).toContain('Status page by');
    await ctx.app.entitlements!.put(a.orgId, { plan: 'pro', source: 'staff' });
    const pro = await a.call('PUT', '/uptime/status-page', body);
    expect(pro.statusCode, pro.body).toBe(200);
    expect(pro.json().canRemoveWatchlogLine).toBe(true);
    const html = (await onStatus(ctx, '/acme-zza')).body;
    expect(html).not.toContain('Status page by');
    expect(html).toContain('Report this page');
    // Back on Free, the line comes back on the page by itself.
    await ctx.app.entitlements!.put(a.orgId, { plan: 'free', source: 'staff' });
    await a.call('PUT', '/uptime/status-page', { ...body, watchlogLine: true, name: 'Acme zz' });
    expect((await onStatus(ctx, '/acme-zza')).body).toContain('Status page by');
  });

  it('lets Viewers read and only Owners and Admins change; an API token gets 403', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    const v = await createUserSession(ctx.db, { role: 'viewer', orgId: a.orgId });
    const viewer = (method: string, url: string, payload?: object) =>
      ctx!.app.inject({
        method: method as 'GET',
        url: `/api/v1${url}`,
        cookies: { wl_session: v.cookie },
        ...(payload ? { payload } : {}),
      });
    expect((await viewer('GET', '/uptime/status-page')).statusCode).toBe(200);
    for (const [method, url, payload] of [
      [
        'PUT',
        '/uptime/status-page',
        {
          slug: 'x-y-z',
          name: 'x',
          enabled: false,
          noindex: false,
          watchlogLine: true,
          monitors: [],
        },
      ],
      ['PUT', '/uptime/status-page/logo', { image: 'iVBORw0KGgo=' }],
      ['DELETE', '/uptime/status-page/logo'],
    ] as [string, string, object?][]) {
      expect((await viewer(method, url, payload)).statusCode, `${method} ${url}`).toBe(403);
    }
    const token = (await a.call('POST', '/api-tokens', { name: 'read' })).json().value as string;
    for (const [method, url] of [
      ['GET', '/api/v1/uptime/status-page'],
      ['PUT', '/api/v1/uptime/status-page'],
      ['PUT', '/api/v1/uptime/status-page/logo'],
      ['DELETE', '/api/v1/uptime/status-page/logo'],
    ] as const) {
      const r = await ctx.app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
        ...(method === 'PUT' ? { payload: {} } : {}),
      });
      expect(r.statusCode, `${method} ${url}`).toBe(403);
      expect(r.json().type).toBe('urn:watchlog:problem:token-scope');
    }
  });

  it('re-encodes the logo: PNG and JPEG by their bytes, never SVG, never over the limits', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seedOrg(ctx, 'zza');
    const upload = (bytes: Buffer) =>
      a.call('PUT', '/uptime/status-page/logo', { image: bytes.toString('base64') });

    // A PNG with a text chunk and a colour profile: what is served is a new PNG without them.
    const png = withChunks(solidPng(600, 300), [
      ['tEXt', Buffer.from('Comment\u0000SECRET_TEXT_CHUNK')],
      ['iCCP', Buffer.concat([Buffer.from('icc\u0000\u0000'), deflateSync(Buffer.alloc(64, 7))])],
    ]);
    const ok = await upload(png);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().page.logo.dataUrl).toMatch(/^data:image\/png;base64,/);
    const html = (await onStatus(ctx, '/acme-zza')).body;
    const logoUrl = html.match(/<img class="logo" src="([^"]+)"/)![1]!;
    expect(logoUrl).toMatch(/^\/acme-zza\/logo\?v=\d+$/);
    const served = await onStatus(ctx, logoUrl);
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expectStatusHeaders(served);
    const bytes = served.rawPayload;
    expect(bytes.equals(png)).toBe(false);
    expect(bytes.includes(Buffer.from('SECRET_TEXT_CHUNK'))).toBe(false);
    expect(bytes.includes(Buffer.from('iCCP'))).toBe(false);
    const decoded = PNG.sync.read(bytes);
    // 600 × 300 fits the 256 × 96 box as 192 × 96.
    expect([decoded.width, decoded.height]).toEqual([192, LOGO_BOX.height]);
    // The colour survives the trip.
    expect([...decoded.data.subarray(0, 4)]).toEqual([200, 30, 30, 255]);

    // A JPEG works too, and comes out as a PNG.
    const jpg = jpeg.encode({ data: Buffer.alloc(40 * 40 * 4, 255), width: 40, height: 40 }, 80)
      .data as Buffer;
    expect((await upload(jpg)).statusCode).toBe(200);
    expect(PNG.sync.read((await onStatus(ctx, '/acme-zza/logo')).rawPayload).height).toBe(96);

    // Refused: SVG (even named as a PNG), other bytes, over 256 KB, a huge picture announced in
    // a small file (before decoding), a broken file.
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const refusals: [string, Buffer, RegExp][] = [
      ['svg', svg, /PNG or JPEG/],
      ['gif', Buffer.from('GIF89a\u0001\u0000\u0001\u0000'), /PNG or JPEG/],
      ['huge png', hugePngHeader(60_000, 60_000), /pixels/],
      ['huge jpeg', hugeJpegHeader(30_000, 30_000), /pixels/],
      [
        'broken png',
        Buffer.concat([solidPng(10, 10).subarray(0, 40), Buffer.alloc(20)]),
        /readable/,
      ],
    ];
    for (const [what, bytes, detail] of refusals) {
      const r = await upload(bytes);
      expect(r.statusCode, what).toBe(400);
      expect(r.json().detail, what).toMatch(detail);
    }
    const big = Buffer.concat([solidPng(4, 4), Buffer.alloc(300 * 1024)]);
    expect((await upload(big)).statusCode).toBeGreaterThanOrEqual(400);
    expect(() => processLogo(big)).toThrow(/256 KB/);
    // After every refusal the logo is still the last good one.
    expect(PNG.sync.read((await onStatus(ctx, '/acme-zza/logo')).rawPayload).height).toBe(96);
    // Removed: the page shows its letter again, and the logo is 404.
    const removed = await a.call('DELETE', '/uptime/status-page/logo');
    expect(removed.json().page.logo).toBeNull();
    expect((await onStatus(ctx, '/acme-zza/logo')).statusCode).toBe(404);
    expect((await onStatus(ctx, '/acme-zza')).body).toContain('class="letter"');
  });

  it('exists only in Cloud with Uptime on and a status host', async () => {
    const base = {
      DATABASE_URL: 'postgres://u@h/db',
      WATCHLOG_SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    expect(() => loadConfig({ ...base, WATCHLOG_STATUS_URL: STATUS_URL })).toThrow(/cloud/);
    expect(() =>
      loadConfig({
        ...base,
        WATCHLOG_EDITION: 'cloud',
        DATABASE_SYSTEM_URL: 'postgres://o@h/db',
        DATABASE_URL: 'postgres://watchlog_app@h/db',
        WATCHLOG_PUBLIC_URL: 'https://cloud.watchlog.io',
        WATCHLOG_STATUS_URL: 'https://cloud.watchlog.io',
      }),
    ).toThrow(/host of its own/);
    expect(() =>
      loadConfig({
        ...base,
        WATCHLOG_EDITION: 'cloud',
        DATABASE_SYSTEM_URL: 'postgres://o@h/db',
        DATABASE_URL: 'postgres://watchlog_app@h/db',
        WATCHLOG_PUBLIC_URL: 'https://cloud.watchlog.io',
        WATCHLOG_STATUS_URL: 'https://status.watchlog.io/acme',
      }),
    ).toThrow(/origin only/);

    // Cloud with Uptime off: the status host answers 404, and so does the settings API.
    ctx = await createTestContext(
      { ...CLOUD, uptime: { ...CLOUD.uptime!, enabled: false } },
      { fetch: offline },
    );
    const o = await signup(ctx, `off-${Date.now()}@acme.example`);
    await ctx.db
      .insertInto('status_pages')
      .values({ org_id: o.orgId, slug: 'acme-off', name: 'Acme', enabled: true })
      .execute();
    for (const url of ['/acme-off', '/acme-off/status.json', '/', '/status.css']) {
      expect((await onStatus(ctx, url)).statusCode, url).toBe(404);
    }
    expect((await o.call('GET', '/uptime/status-page')).statusCode).toBe(404);
    await closeTestContext(ctx);

    // Community: no status host at all, whatever the Host header says.
    ctx = await createTestContext({}, {});
    for (const url of ['/acme-off', '/acme-off/status.json', '/', '/status.css', '/status.js']) {
      expect((await onStatus(ctx, url)).statusCode, url).toBe(404);
    }
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/api/v1/uptime/status-page' })).statusCode,
    ).toBe(404);
  });

  it('builds the snapshot at most every 30 s', async () => {
    let t = Date.now();
    ctx = await createTestContext(CLOUD, { fetch: offline, now: () => t });
    const a = await seedOrg(ctx, 'zza');
    const first = (await onStatus(ctx, '/acme-zza/status.json')).json();
    await ctx.db
      .updateTable('uptime_monitors')
      .set({ state: 'up' })
      .where('id', '=', a.ids.down)
      .execute();
    t += 10_000;
    const cached = (await onStatus(ctx, '/acme-zza/status.json')).json();
    expect(cached.generatedAt).toBe(first.generatedAt);
    expect(cached.overall.state).toBe('down');
    t += 21_000;
    const fresh = (await onStatus(ctx, '/acme-zza/status.json')).json();
    expect(fresh.generatedAt).toBe(t);
    expect(fresh.overall.state).toBe('slow');
    expect((await onStatus(ctx, '/acme-zza')).body).toContain(`data-generated="${t}"`);
  });
});

describe('the public snapshot schema', () => {
  const valid = {
    name: 'Acme',
    slug: 'acme',
    logo: null,
    generatedAt: 1,
    overall: { state: 'operational', since: null },
    monitors: [
      {
        name: 'Shop',
        state: 'operational',
        since: null,
        uptime90d: 1,
        days: ['up'],
        dayFacts: [{ kind: 'clean', downMs: 0, stretches: 0, answered: 1 }],
        id: 'k3x9p2qa',
        checkedEveryS: 60,
        uptime24h: 1,
        uptime7d: 1,
        uptime30d: 1,
        lastOutageEndedAt: null,
        responseMs: 120,
      },
    ],
    outages: [{ name: 'Shop', startedAt: 1, endedAt: 2 }],
    noindex: false,
    watchlogLine: true,
  };
  it('takes exactly its allow-list, at every level', () => {
    expect(checkSnapshot(valid)).toBe(valid);
    expect(() => checkSnapshot({ ...valid, orgId: 'x' })).toThrow(/may not have/);
    expect(() =>
      checkSnapshot({ ...valid, monitors: [{ ...valid.monitors[0], target: 'https://x' }] }),
    ).toThrow(/may not have/);
    expect(() =>
      checkSnapshot({ ...valid, outages: [{ ...valid.outages[0], error: 'HTTP 503' }] }),
    ).toThrow(/may not have/);
    expect(() => checkSnapshot({ ...valid, overall: { ...valid.overall, why: 'crash' } })).toThrow(
      /may not have/,
    );
    // A service's id is its public one, never a database id.
    expect(() =>
      checkSnapshot({ ...valid, monitors: [{ ...valid.monitors[0], id: newId() }] }),
    ).toThrow(/may not have/);
    // Response times off: the field is left out.
    const withoutMs: Record<string, unknown> = { ...valid.monitors[0]! };
    delete withoutMs.responseMs;
    expect(() => checkSnapshot({ ...valid, monitors: [withoutMs] })).not.toThrow();
  });

  it('serves the light tokens under the visitor’s preference', () => {
    const css = statusTokens(
      ":root {\n  --bg: #000;\n}\n:root[data-theme='light'] {\n  --bg: #fff;\n}\n",
    );
    expect(css).toBe(
      ':root {\n  --bg: #000;\n}\n@media (prefers-color-scheme: light) {\n  :root {\n  --bg: #fff;\n  }\n}\n',
    );
    // A rule that names a scope too (ADR-326), as tokens.css does.
    expect(
      statusTokens(
        ":root,\n.scope-dark {\n  --bg: #000;\n}\n:root[data-theme='light'],\n.scope-light {\n  --bg: #fff;\n}\n",
      ),
    ).toContain('@media (prefers-color-scheme: light) {\n  :root {\n  --bg: #fff;\n  }\n}');
    // The marketing site's own values (ADR-329) don't reach a status page.
    expect(
      statusTokens(
        ":root {\n  --bg: #000;\n}\n:root[data-theme='light'] {\n  --bg: #fff;\n}\n\n/* The site. */\n.scope-dark {\n  --bg: #111;\n}\n\n.scope-light {\n  --bg: #eee;\n}\n",
      ),
    ).toBe(css);
  });
});

// ------------------------------------------------------------------------------- images

function solidPng(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) png.data.set([200, 30, 30, 255], i * 4);
  return PNG.sync.write(png);
}

const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
};

/** The PNG with chunks added right after its header. */
function withChunks(png: Buffer, extra: [string, Buffer][]): Buffer {
  const ihdrEnd = 8 + 12 + 13;
  return Buffer.concat([
    png.subarray(0, ihdrEnd),
    ...extra.map(([t, d]) => chunk(t, d)),
    png.subarray(ihdrEnd),
  ]);
}

/** A small PNG whose header announces a huge picture. */
function hugePngHeader(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(1024))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A small JPEG whose frame header announces a huge picture. */
function hugeJpegHeader(width: number, height: number): Buffer {
  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\u0000\u0001\u0001\u0000\u0000\u0001\u0000\u0001\u0000\u0000', 'latin1'),
    sof,
    Buffer.from([0xff, 0xd9]),
  ]);
}
