// SPDX-License-Identifier: AGPL-3.0-only
// The Cloud admin's Paths (ADR-311) through the internal API: staff only, the counters, test
// and throwaway-address accounts hidden unless asked for, one account's timeline, and marking
// a test account. Never a session's or another token's.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { STAFF_HEADER } from '../src/modules/internal/admin.js';
import { buildInternalApp } from '../src/modules/internal/app.js';
import { cloudWorld, type CloudWorld } from './isolation/cloud.js';

const TOKEN = 'admin-token-for-tests-0123456789abcdef';
const OTHER = 'billing-token-for-tests-0123456789abc';
const STAFF = 'grace@watchlog.test';
const run = `${Date.now()}`;

let w: CloudWorld;
let internal: FastifyInstance;

beforeAll(async () => {
  w = await cloudWorld();
  internal = await buildInternalApp(
    { token: OTHER, adminToken: TOKEN, host: '127.0.0.1', port: 0 },
    {
      systemDb: w.owner,
      entitlements: w.app.entitlements!,
      funnel: w.app.funnel,
      logLevel: 'silent',
    },
  );
  await internal.ready();
}, 120_000);

afterAll(async () => {
  await internal?.close();
  await w?.close();
});

const staff = (method: 'GET' | 'POST', url: string, payload?: object) =>
  internal.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}`, [STAFF_HEADER]: STAFF },
    ...(payload ? { payload } : {}),
  });

async function account(email: string, events: [string, number, Record<string, string>?][]) {
  const orgId = newId();
  const userId = newId();
  const created = new Date(Date.now() - 3_600_000);
  await w.owner
    .insertInto('orgs')
    .values({ id: orgId, name: email, slug: `p-${newId()}`, plan: 'free' })
    .execute();
  await w.owner
    .insertInto('users')
    .values({
      id: userId,
      email,
      name: 'Pat',
      password_hash: 'x',
      created_at: created,
      email_verified_at: new Date(created.getTime() + 60_000),
      signup_source: JSON.stringify({
        method: 'password',
        refHost: 'news.ycombinator.com',
        utmSource: 'hn',
      }),
    })
    .execute();
  await w.owner
    .insertInto('memberships')
    .values({ id: newId(), org_id: orgId, user_id: userId, role: 'owner' })
    .execute();
  for (const [name, s, props] of events) {
    await w.owner
      .insertInto('funnel_events')
      .values({
        org_id: orgId,
        user_id: userId,
        name,
        props: JSON.stringify(props ?? {}),
        ts: new Date(created.getTime() + s * 1000),
      })
      .execute();
  }
  return { orgId, userId };
}

describe('Paths (ADR-311)', () => {
  it('lists new accounts with where they stopped; test and throwaway ones hidden unless asked', async () => {
    const real = await account(`priya-${run}@kettle.io`, [
      ['signup_completed', 0],
      ['email_verified', 60],
      ['welcome_seen', 61],
      ['start_picked', 85, { start: 'servers' }],
      ['install_page_seen', 90, { kind: 'server' }],
      ['install_command_copied', 120, { method: 'script' }],
      ['not_connected_shown', 240, { kind: 'server' }],
    ]);
    const throwaway = await account(`x-${run}@linuzer.com`, [['signup_completed', 0]]);
    const test = await account(`qa-${run}@acme.example`, [['signup_completed', 0]]);

    const list = await staff('GET', '/internal/admin/paths?days=30');
    expect(list.statusCode, list.body).toBe(200);
    const body = list.json();
    const ids = body.rows.map((r: { userId: string }) => r.userId);
    expect(ids).toContain(real.userId);
    expect(ids).not.toContain(throwaway.userId);
    expect(ids).not.toContain(test.userId);
    expect(body.hidden).toBeGreaterThanOrEqual(2);
    expect(body.counters.signedUp).toBe(body.rows.length);
    const row = body.rows.find((r: { userId: string }) => r.userId === real.userId);
    expect(row).toMatchObject({
      email: `priya-${run}@kettle.io`,
      source: 'Show HN',
      gotTo: { stage: 'copied', tone: 'going' },
      stoppedAt: 'Waited 2 minutes, nothing connected',
      hidden: false,
    });
    const all = (await staff('GET', '/internal/admin/paths?days=30&all=true')).json();
    expect(all.rows.map((r: { userId: string }) => r.userId)).toEqual(
      expect.arrayContaining([throwaway.userId, test.userId]),
    );

    // The way to Pro (ADR-363): four counts, and where it stopped.
    const pro = async (who: string, events: [string, number, Record<string, string>?][]) =>
      account(`${who}-${run}@kettle.io`, [['signup_completed', 0], ...events]);
    const [step, opened, paid, notNow] = [
      await pro('step', [['pro_step_seen', 5]]),
      await pro('opened', [
        ['pro_step_seen', 5],
        ['checkout_opened', 20, { from: 'welcome', interval: 'annual' }],
      ]),
      await pro('paid', [
        ['pro_step_seen', 5],
        ['checkout_opened', 20, { from: 'welcome', interval: 'monthly' }],
        ['pro_started', 80, { source: 'billing' }],
        ['pro_paid', 80],
      ]),
      await pro('notnow', [
        ['pro_step_seen', 5],
        ['pro_not_now', 9],
      ]),
    ];
    const later = (await staff('GET', '/internal/admin/paths?days=30')).json();
    const grew = (k: string) => later.counters[k] - body.counters[k];
    expect([grew('proStep'), grew('proOpened'), grew('proPaid'), grew('proNotNow')]).toEqual([
      4, 2, 1, 1,
    ]);
    const stopped = (u: { userId: string }) =>
      later.rows.find((r: { userId: string }) => r.userId === u.userId).stoppedAt;
    expect(stopped(step)).toBe('Chose Pro, stopped at "How many servers?"');
    expect(stopped(opened)).toBe("Opened the payment page, didn't pay");
    expect(stopped(paid)).not.toMatch(/pay|Pro/);
    expect(stopped(notNow)).not.toMatch(/pay|Pro/);
    const way = (await staff('GET', `/internal/admin/paths/${paid.userId}`)).json().timeline;
    expect(way.map((e: { label: string }) => e.label)).toEqual(
      expect.arrayContaining([
        'Chose Pro: saw "How many servers?"',
        'Opened the payment page',
        'Paid: Pro is on',
      ]),
    );

    // One account's timeline.
    const one = await staff('GET', `/internal/admin/paths/${real.userId}`);
    expect(one.statusCode, one.body).toBe(200);
    const labels = one.json().timeline.map((e: { label: string }) => e.label);
    expect(labels).toEqual([
      'Signed up',
      'Verified email',
      'Saw onboarding',
      'Picked Linux servers and Docker',
      'Saw the install page',
      'Copied the install command',
      '"Not connected after 2 minutes" shown',
      'Left',
      "Hasn't been back",
    ]);
    expect(one.json().timeline[0].detail).toContain('Came from news.ycombinator.com');
    expect((await staff('GET', `/internal/admin/paths/${newId()}`)).statusCode).toBe(404);

    // Marking a test account hides it.
    const mark = await staff('POST', `/internal/admin/paths/${real.userId}/test-account`, {
      test: true,
    });
    expect(mark.json()).toEqual({ testAccount: true });
    const after = (await staff('GET', '/internal/admin/paths?days=30')).json();
    expect(after.rows.map((r: { userId: string }) => r.userId)).not.toContain(real.userId);
  });

  it('answers only staff with the admin token: not billing’s token, a session, or no staff header', async () => {
    for (const headers of [
      { authorization: `Bearer ${OTHER}`, [STAFF_HEADER]: STAFF },
      { authorization: `Bearer ${TOKEN}` },
      { [STAFF_HEADER]: STAFF },
    ]) {
      const r = await internal.inject({ method: 'GET', url: '/internal/admin/paths', headers });
      expect([400, 401]).toContain(r.statusCode);
    }
    // The public app has no such route.
    const pub = await w.app.inject({ method: 'GET', url: '/internal/admin/paths' });
    expect(pub.statusCode).toBe(404);
  });
});
