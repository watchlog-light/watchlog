// SPDX-License-Identifier: AGPL-3.0-only
// Activation (ADR-311): where a sign-up came from and the disposable flag, the page events,
// the welcome page's state, "Email the steps" with its limits, "Remind me tomorrow", the
// server-side events (monitor created, returned), the 180 days, and Paths' sentences.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import type { Resolver } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import { hostAndPath, signupSource } from '../src/modules/accounts/source.js';
import { deleteOldFunnelRows } from '../src/modules/funnel/retention.js';
import { sendLifecycleEmails } from '../src/modules/lifecycle/job.js';
import {
  pathOf,
  sourceLabel,
  timelineOf,
  type PathEvent,
} from '../src/modules/internal/admin-paths.js';
import {
  closeTestContext,
  createTestContext,
  markVerified,
  TEST_SECRET_KEY,
  type TestContext,
} from './helpers.js';
import { mailpitMessages, mailpitText, TEST_SMTP_URL } from './support/mock-providers.js';

const FROM = 'Ada at WatchLog <founder@watchlog.test>';
const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  ingestUrl: 'https://ingest.watchlog.example',
  publicUrl: 'https://cloud.watchlog.example',
  lifecycleFrom: FROM,
  smtp: { url: TEST_SMTP_URL, from: 'WatchLog <alerts@watchlog.test>' },
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: { enabled: true, proberToken: 'prober-token-for-tests-0123456789abcdef', deny: [] },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;
const resolve: Resolver = async () => [{ address: '93.184.216.34', family: 4 }];
const run = `${Date.now()}`;

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

async function cloud(over: Partial<Config> = {}) {
  ctx = await createTestContext({ ...CLOUD, ...over }, { fetch: offline, resolve });
  return ctx;
}

async function signup(c: TestContext, email: string, extra: object = {}) {
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    remoteAddress: `10.31.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
    payload: { email, password: 'a long enough password', ...extra },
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
  return { cookie, call, userId: me.id as string, orgId: me.org.id as string };
}

const eventsOf = (c: TestContext, orgId: string, name?: string) => {
  let q = c.db.selectFrom('funnel_events').selectAll().where('org_id', '=', orgId);
  if (name) q = q.where('name', '=', name);
  return q.orderBy('ts').execute();
};

describe('where a sign-up came from (ADR-311)', () => {
  it('keeps host and path only: no query, fragment, credentials or port', () => {
    expect(hostAndPath('https://www.Reddit.com/r/kubernetes/comments/x?utm=1#top')).toEqual({
      host: 'reddit.com',
      path: '/r/kubernetes/comments/x',
    });
    expect(hostAndPath('user:pw@news.ycombinator.com:8443/item?id=1')).toEqual({
      host: 'news.ycombinator.com',
      path: '/item',
    });
    expect(hostAndPath('javascript:alert(1)')).toBeNull();
    expect(hostAndPath('localhost')).toBeNull();
    expect(
      signupSource('password', {
        ref: 'https://github.com/watchlog-light/watchlog',
        page: 'watchlog.io/pricing?x=1',
        utm: 'show-hn',
      }),
    ).toEqual({
      method: 'password',
      refHost: 'github.com',
      refPath: '/watchlog-light/watchlog',
      pageHost: 'watchlog.io',
      pagePath: '/pricing',
      utmSource: 'show-hn',
    });
    expect(signupSource('google', { utm: 'bad value!' })).toEqual({ method: 'google' });
  });

  it('is stored at sign-up; a throwaway address is flagged, never refused', async () => {
    const c = await cloud();
    const a = await signup(c, `src-${run}@acme.example`, {
      source: {
        ref: 'https://news.ycombinator.com/item?id=42',
        page: 'https://watchlog.io/',
        utm: 'hn',
      },
    });
    const b = await signup(c, `tmp-${run}@linuzer.com`);
    const rows = await c.db
      .selectFrom('users')
      .select(['id', 'signup_source', 'disposable'])
      .where('id', 'in', [a.userId, b.userId])
      .execute();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(a.userId)).toMatchObject({
      disposable: false,
      signup_source: {
        method: 'password',
        refHost: 'news.ycombinator.com',
        refPath: '/item',
        pageHost: 'watchlog.io',
        utmSource: 'hn',
      },
    });
    expect(JSON.stringify(byId.get(a.userId)!.signup_source)).not.toContain('42');
    expect(byId.get(b.userId)).toMatchObject({
      disposable: true,
      signup_source: { method: 'password' },
    });
  });
});

describe('the welcome page and Get started (ADR-311)', () => {
  it('shows the welcome once, to an org that watches nothing; three items, two without Uptime', async () => {
    const c = await cloud();
    const a = await signup(c, `start-${run}@acme.example`);
    const start = async () => (await a.call('GET', '/onboarding/start')).json();
    expect(await start()).toMatchObject({
      welcome: true,
      watching: false,
      uptime: true,
      items: {
        website: { done: false },
        agent: { done: false },
        alerts: { done: false, email: false },
      },
      done: 0,
      total: 3,
      verified: false,
      pending: [],
    });
    expect((await a.call('POST', '/funnel', { name: 'welcome_seen' })).statusCode).toBe(204);
    expect((await start()).welcome).toBe(false);
    // The page's events: only the allow-list's names and values.
    expect(
      (await a.call('POST', '/funnel', { name: 'start_picked', props: { start: 'servers' } }))
        .statusCode,
    ).toBe(204);
    expect(
      (await a.call('POST', '/funnel', { name: 'start_picked', props: { start: 'mars' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await a.call('POST', '/funnel', {
          name: 'email_link_followed',
          props: { which: 'welcome-email' },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await a.call('POST', '/funnel', {
          name: 'email_link_followed',
          props: { which: 'https://evil' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await a.call('POST', '/funnel', {
          name: 'install_page_seen',
          props: { kind: 'server', target: 'shop.example.org' },
        })
      ).statusCode,
    ).toBe(204);
    // Anything outside the allow-list is dropped before it is stored.
    expect((await eventsOf(c, a.orgId, 'install_page_seen'))[0]!.props).toEqual({ kind: 'server' });
    expect((await eventsOf(c, a.orgId)).map((e) => e.name)).toEqual(
      expect.arrayContaining(['welcome_seen', 'start_picked', 'email_link_followed']),
    );
    // A Kubernetes cluster made: no welcome page for this org any more, and it waits to connect.
    await markVerified(c.db, a.cookie);
    const k = await a.call('POST', '/clusters', { name: 'my-cluster', kind: 'kubernetes' });
    expect(k.statusCode, k.body).toBe(201);
    const after = await start();
    expect(after).toMatchObject({ welcome: false, watching: true, verified: true });
    expect(after.pending).toEqual([
      { id: k.json().cluster.id, name: 'my-cluster', kind: 'kubernetes' },
    ]);
    await closeTestContext(c);

    const off = await cloud({ uptime: { enabled: false, deny: [] } });
    const b = await signup(off, `start-off-${run}@acme.example`);
    expect((await b.call('GET', '/onboarding/start')).json()).toMatchObject({
      uptime: false,
      items: { website: null },
      total: 2,
    });
    ctx = off;
  });

  it('a monitor made records monitor_created without its address; a visit on a later day records returned once', async () => {
    const c = await cloud();
    const a = await signup(c, `mon-${run}@acme.example`);
    await markVerified(c.db, a.cookie);
    const m = await a.call('POST', '/uptime/monitors', {
      kind: 'http',
      target: 'shop.example.org',
      intervalS: 300,
      checker: { kind: 'cloud' },
    });
    expect(m.statusCode, m.body).toBe(201);
    const made = await eventsOf(c, a.orgId, 'monitor_created');
    expect(made).toHaveLength(1);
    expect(made[0]!.props).toEqual({ kind: 'http', checker: 'cloud' });
    expect(JSON.stringify(made)).not.toContain('shop.example.org');
    // Same day: no return. A day later: one, however many pages ask /me.
    await a.call('GET', '/me');
    expect(await eventsOf(c, a.orgId, 'returned')).toHaveLength(0);
    await c.db
      .updateTable('users')
      .set({ created_at: new Date(Date.now() - 2 * 86_400_000) })
      .where('id', '=', a.userId)
      .execute();
    for (let i = 0; i < 3; i++) await a.call('GET', '/me');
    await vi.waitFor(async () => expect(await eventsOf(c, a.orgId, 'returned')).toHaveLength(1));
  });
});

describe('"Email the steps" and "Remind me tomorrow" (ADR-311)', () => {
  it('emails a link to the install page, never the command; 5 an org a day, one a recipient a day', async () => {
    const c = await cloud();
    const a = await signup(c, `steps-${run}@acme.example`);
    const fleet = async () => {
      await markVerified(c.db, a.cookie);
      const r = await a.call('POST', '/clusters', { name: 'my-servers', kind: 'server' });
      expect(r.statusCode, r.body).toBe(201);
      return r.json() as { cluster: { id: string }; token: { value: string } };
    };
    // Unverified: refused, like the cluster itself.
    await c.db
      .updateTable('users')
      .set({ email_verified_at: null })
      .where('id', '=', a.userId)
      .execute();
    const someId = newId();
    const unverified = await a.call('POST', '/onboarding/email-steps', {
      clusterId: someId,
      to: `x-${run}@acme.example`,
    });
    expect(unverified.statusCode).toBe(403);
    const made = await fleet();
    const id = made.cluster.id;
    const mate = `mate-${run}@acme.example`;
    const sent = await a.call('POST', '/onboarding/email-steps', { clusterId: id, to: mate });
    expect(sent.statusCode, sent.body).toBe(202);
    const mails = await mailpitMessages(mate);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.Subject).toBe('Three steps to connect a Linux server to WatchLog');
    const text = await mailpitText(mails[0]!.ID);
    expect(text).toContain(`steps-${run}@acme.example asked us to send you this`);
    expect(text).toContain(
      `https://cloud.watchlog.example/welcome/install?id=${id}&from=steps-email`,
    );
    expect(text).toContain('You won’t hear from us again');
    // The key never leaves in an email.
    expect(text).not.toContain(made.token.value);
    expect(text).not.toMatch(/wl_(ct|ic)_/);
    // The recipient is kept as an HMAC only.
    const row = await c.db
      .selectFrom('onboarding_emails')
      .selectAll()
      .where('org_id', '=', a.orgId)
      .executeTakeFirstOrThrow();
    expect(row.recipient_hmac).toBeInstanceOf(Buffer);
    expect(JSON.stringify(row)).not.toContain('mate-');
    expect((await eventsOf(c, a.orgId, 'steps_emailed'))[0]!.props).toEqual({
      kind: 'server',
      to: 'other',
    });
    expect((await eventsOf(c, a.orgId, 'email_sent'))[0]!.props).toEqual({ which: 'steps-email' });
    // One a recipient a day.
    const again = await a.call('POST', '/onboarding/email-steps', {
      clusterId: id,
      to: mate.toUpperCase(),
    });
    expect(again.statusCode).toBe(429);
    // Five an org a day.
    for (let i = 1; i < 5; i++) {
      const r = await a.call('POST', '/onboarding/email-steps', {
        clusterId: id,
        to: `m${i}-${run}@acme.example`,
      });
      expect(r.statusCode, r.body).toBe(202);
    }
    const sixth = await a.call('POST', '/onboarding/email-steps', {
      clusterId: id,
      to: `m6-${run}@acme.example`,
    });
    expect(sixth.statusCode).toBe(429);
    expect(await mailpitMessages(`m6-${run}@acme.example`)).toHaveLength(0);
  });

  it('reminds once, about a day later, only if nothing connected', async () => {
    const c = await cloud();
    const a = await signup(c, `remind-${run}@acme.example`);
    await markVerified(c.db, a.cookie);
    const mk = async (name: string) =>
      (await a.call('POST', '/clusters', { name, kind: 'server' })).json().cluster.id as string;
    const quiet = await mk('quiet');
    const r1 = await a.call('POST', '/onboarding/remind', { clusterId: quiet });
    expect(r1.statusCode, r1.body).toBe(200);
    const due = Date.parse(r1.json().dueAt);
    expect(due - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
    // Asking again keeps the first.
    expect((await a.call('POST', '/onboarding/remind', { clusterId: quiet })).json().dueAt).toBe(
      r1.json().dueAt,
    );
    expect(await eventsOf(c, a.orgId, 'reminder_requested')).toHaveLength(1);
    const job = (now: number) =>
      sendLifecycleEmails(
        {
          systemDb: c.db,
          db: c.db,
          secretKey: Buffer.from(TEST_SECRET_KEY, 'base64'),
          from: FROM,
          settings: async () => ({
            smtp: { transport: TEST_SMTP_URL, from: 'WatchLog <alerts@watchlog.test>' },
            publicUrl: 'https://cloud.watchlog.example',
          }),
          log: { info: () => {}, warn: () => {} },
          uptime: true,
          demoUrl: 'https://demo.watchlog.io',
          funnel: c.app.funnel,
        },
        now,
      );
    const reminders = async () =>
      (await mailpitMessages(`remind-${run}@acme.example`)).filter(
        (m) => m.Subject === 'Your WatchLog install, as you asked',
      );
    await job(Date.now() + 3_600_000);
    expect(await reminders()).toHaveLength(0);
    await job(due + 60_000);
    expect(await reminders()).toHaveLength(1);
    const text = await mailpitText((await reminders())[0]!.ID);
    expect(text).toContain(`/welcome/install?id=${quiet}&from=reminder-email`);
    await job(due + 120_000);
    expect(await reminders()).toHaveLength(1);
    // Connected before it was due: no email, and the row goes (a second fleet needs Pro).
    await c.app.entitlements!.put(a.orgId, { plan: 'pro', source: 'staff' });
    const busy = await mk('busy');
    await a.call('POST', '/onboarding/remind', { clusterId: busy });
    await c.db
      .updateTable('clusters')
      .set({ first_seen_at: new Date() })
      .where('id', '=', busy)
      .execute();
    await job(Date.now() + 25 * 3_600_000);
    expect(await reminders()).toHaveLength(1);
    expect(
      await c.db
        .selectFrom('onboarding_emails')
        .select('id')
        .where('cluster_id', '=', busy)
        .execute(),
    ).toEqual([]);
  });
});

describe('the 180 days (ADR-311)', () => {
  it('deletes funnel events and onboarding emails older than 180 days, keeps the rest', async () => {
    const c = await cloud();
    const a = await signup(c, `old-${run}@acme.example`);
    const old = new Date(Date.now() - 181 * 86_400_000);
    await c.db
      .insertInto('funnel_events')
      .values([
        { org_id: a.orgId, name: 'start_picked', props: '{}', ts: old },
        { org_id: a.orgId, name: 'welcome_seen', props: '{}', ts: new Date() },
      ])
      .execute();
    await c.db
      .insertInto('onboarding_emails')
      .values({ org_id: a.orgId, kind: 'steps', created_at: old })
      .execute();
    expect(await deleteOldFunnelRows(c.db, Date.now())).toBeGreaterThanOrEqual(2);
    const names = (await eventsOf(c, a.orgId)).map((e) => e.name);
    expect(names).not.toContain('start_picked');
    expect(names).toContain('welcome_seen');
    expect(
      await c.db
        .selectFrom('onboarding_emails')
        .select('id')
        .where('org_id', '=', a.orgId)
        .execute(),
    ).toEqual([]);
  });
});

describe("Paths' sentences (ADR-311)", () => {
  const t0 = new Date('2026-12-16T09:02:00Z');
  const at = (s: number) => new Date(t0.getTime() + s * 1000);
  const ev = (name: string, s: number, props: Record<string, string> = {}): PathEvent => ({
    name,
    props,
    ts: at(s),
    userId: 'u',
  });
  const acct = (over: object = {}) => ({
    createdAt: t0,
    emailVerifiedAt: at(60),
    lastSeenAt: at(300),
    ...over,
  });
  const since = new Date('2026-12-01T00:00:00Z');

  it('says where each account stopped, in plain words', () => {
    const base = [ev('signup_completed', 0), ev('email_verified', 60), ev('welcome_seen', 61)];
    expect(
      pathOf(acct({ emailVerifiedAt: null }), [ev('signup_completed', 0)], since).stoppedAt,
    ).toBe("Didn't verify the email");
    // How long is only told when it is known (the session's last-seen is refreshed hourly).
    expect(pathOf(acct({ lastSeenAt: at(0) }), base, since).stoppedAt).toBe(
      'Looked around, picked nothing',
    );
    expect(pathOf(acct({ lastSeenAt: at(400) }), base, since).stoppedAt).toBe(
      'Looked around for 6 minutes, picked nothing',
    );
    const servers = [
      ...base,
      ev('start_picked', 85, { start: 'servers' }),
      ev('install_page_seen', 90, { kind: 'server' }),
    ];
    expect(pathOf(acct({ lastSeenAt: at(110) }), servers, since)).toMatchObject({
      stage: 'install_page',
      label: 'Install page',
      tone: 'going',
      stoppedAt: "Didn't copy the command",
    });
    const copied = [...servers, ev('install_command_copied', 120, { method: 'script' })];
    expect(pathOf(acct(), copied, since).stoppedAt).toBe('Copied the command, nothing connected');
    expect(pathOf(acct(), [...copied, ev('not_connected_shown', 240)], since).stoppedAt).toBe(
      'Waited 2 minutes, nothing connected',
    );
    const connected = [...copied, ev('agent_first_heartbeat', 200)];
    expect(pathOf(acct(), connected, since)).toMatchObject({
      stage: 'agent_connected',
      tone: 'done',
      stoppedAt: "Got a first result, hasn't been back",
      firstResult: true,
    });
    expect(pathOf(acct(), [...connected, ev('returned', 90_000)], since)).toMatchObject({
      stoppedAt: null,
      cameBack: true,
    });
    const site = [...base, ev('start_picked', 70, { start: 'website' })];
    expect(pathOf(acct(), site, since).stoppedAt).toBe("Picked a website, didn't add an address");
    expect(
      pathOf(
        acct(),
        [...site, ev('monitor_created', 80), ev('first_check_result', 90, { result: 'up' })],
        since,
      ),
    ).toMatchObject({ stage: 'first_result', label: 'First result', tone: 'done' });
    // Before the release: no path recorded.
    expect(pathOf(acct({ createdAt: new Date('2026-11-01T00:00:00Z') }), [], since).stoppedAt).toBe(
      'No path recorded',
    );
  });

  it('the timeline puts "Left" after the person’s own last step, never a system one', () => {
    const events = [
      ev('signup_completed', 0),
      ev('welcome_seen', 5),
      ev('start_picked', 20, { start: 'servers' }),
      ev('install_page_seen', 22, { kind: 'server' }),
      ev('install_command_copied', 40, { method: 'script' }),
      // An agent connects an hour later, without them.
      ev('agent_first_heartbeat', 3600),
    ];
    // The session's last-seen is the sign-in, refreshed only hourly.
    const a = {
      ...acct({ lastSeenAt: at(0) }),
      userId: 'u',
      orgId: 'o',
      email: 'p@x.example',
      plan: 'free',
      signupSource: null,
      disposable: false,
      testAccount: false,
    };
    const labels = timelineOf(a as never, events, [], pathOf(a, events, since)).map((e) => e.label);
    expect(labels.indexOf('Left')).toBe(labels.indexOf('Copied the install command') + 1);
    expect(labels.indexOf('Left')).toBeLessThan(labels.findIndex((l) => /connected/i.test(l)));
  });

  it('names the source as a person would', () => {
    expect(sourceLabel(null)).toBe('direct');
    expect(sourceLabel({ method: 'password', utmSource: 'hn' })).toBe('Show HN');
    expect(
      sourceLabel({
        method: 'password',
        refHost: 'github.com',
        refPath: '/watchlog-light/watchlog',
      }),
    ).toBe('GitHub README');
    expect(sourceLabel({ method: 'google', refHost: 'google.com' })).toBe('search');
    expect(
      sourceLabel({
        method: 'password',
        refHost: 'watchlog.io',
        pageHost: 'watchlog.io',
        pagePath: '/features/uptime',
      }),
    ).toBe('watchlog.io/features/uptime');
  });
});
