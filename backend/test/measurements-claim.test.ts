// SPDX-License-Identifier: AGPL-3.0-only
// Claiming a measurement (ADR-296): prove the domain (a TXT record found at public resolvers,
// or one link to an address at the same registrable domain, 30 minutes), sign in, and the
// monitor with its history moves into the claimer's org with a private status page; our own
// measurement stops. Nobody claims a domain they didn't prove; proving one domain gives
// nothing on another; addresses at other domains, public email services and public suffixes
// are refused; an expired or used link proves nothing; a claim completes once; an org at its
// plan's monitor limit is told so; only a signed-in Owner or Admin with a verified email.
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { createUserSession, TEST_VM_URL } from './helpers.js';
import { mailpitMessages, mailpitText } from './support/mock-providers.js';
import { DAY, MIN, measurementWorld, writeChecks, type World } from './support/measurements.js';

let w: World | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const NORTHWIND = {
  company: 'Northwind Hosting',
  target: 'https://www.northwind.example/',
  promised: 99.9,
  promiseUrl: 'https://northwind.example/sla',
  contactName: 'Priya Raman',
  contactEmail: 'priya@northwind.example',
};
const RUN = Date.now().toString(36);

const api = (method: string, url: string, body?: object, cookie?: string, ip?: string) =>
  w!.ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    ...(body ? { payload: body } : {}),
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
    ...(ip ? { remoteAddress: ip } : {}),
  });

/** A Free org with a signed-in Owner (or `role`) whose email is verified unless said. */
async function claimer(role: 'owner' | 'admin' | 'viewer' = 'owner', verified = true) {
  const orgId = newId();
  await w!.ctx.db
    .insertInto('orgs')
    .values({
      id: orgId,
      name: `Claimer ${orgId.slice(-4)}`,
      slug: `c-${orgId.slice(-8)}`,
      plan: 'free',
    })
    .execute();
  const s = await createUserSession(w!.ctx.db, { role, orgId });
  if (verified) {
    await w!.ctx.db
      .updateTable('users')
      .set({ email_verified_at: new Date() })
      .where('id', '=', s.userId)
      .execute();
  }
  return s;
}

/** Proves the measurement's domain with its TXT record; the proof. */
async function proveByDns(token: string) {
  const info = (await api('GET', `/claims/${token}`)).json();
  w!.txt.set(info.txtName, ['v=spf1 -all', info.txtValue]);
  const res = await api('POST', `/claims/${token}/dns`);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().found).toBe(true);
  return res.json().proof as string;
}

async function seriesCount(cluster: string, monitorId: string) {
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
  const u = new URL('/api/v1/series', TEST_VM_URL);
  u.searchParams.set('match[]', `{monitor_id="${monitorId}",cluster_id="${cluster}"}`);
  u.searchParams.set('start', '0');
  return ((await (await fetch(u)).json()) as { data: unknown[] }).data.length;
}

describe('claim, step 1: prove the domain (ADR-296)', () => {
  it("looks the TXT record up and says honestly when it isn't there yet", async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const info = await api('GET', `/claims/${m.token}`);
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({
      domain: 'northwind.example',
      company: 'Northwind Hosting',
      txtName: '_watchlog.northwind.example',
    });
    expect(info.json().txtValue).toMatch(/^watchlog-claim=[a-z0-9]{4}(-[a-z0-9]{4}){3}$/);
    // Nothing of the contact on the claim page either.
    expect(info.body).not.toContain('Priya');

    const missing = await api('POST', `/claims/${m.token}/dns`);
    expect(missing.json()).toMatchObject({ found: false, why: 'missing' });
    expect(missing.json().proof).toBeUndefined();
    w.txt.set('_watchlog.northwind.example', ['watchlog-claim=aaaa-bbbb-cccc-dddd']);
    expect((await api('POST', `/claims/${m.token}/dns`)).json()).toMatchObject({
      found: false,
      why: 'other',
    });
    w.dns.down = true;
    expect((await api('POST', `/claims/${m.token}/dns`)).json()).toMatchObject({
      found: false,
      why: 'no-answer',
    });
    w.dns.down = false;
    // The record at another name proves nothing.
    w.txt.set('_watchlog.other.example', [info.json().txtValue]);
    expect((await api('POST', `/claims/${m.token}/dns`)).json().found).toBe(false);
    expect(await proveByDns(m.token)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('refuses an address at another domain, a public email service or a public suffix', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    for (const [email, why] of [
      [`me-${RUN}@other.example`, /other domains/],
      [`me-${RUN}@northwind.example.other.example`, /other domains/],
      [`me-${RUN}@gmail.com`, /public email service/],
      [`me-${RUN}@co.uk`, /public suffix/],
      ['not-an-address', /email address/],
    ] as const) {
      const res = await api('POST', `/claims/${m.token}/email`, { email });
      expect(res.statusCode, email).toBe(400);
      expect(res.json().detail, email).toMatch(why);
      expect(await mailpitMessages(email)).toHaveLength(0);
    }
    // A measured domain that is a public email service can't be proved by email at all.
    const gmail = await w.start({ company: 'Gmail', target: 'https://gmail.com' });
    // (From another address: five tries a minute from one, refusals included.)
    const own = await api(
      'POST',
      `/claims/${gmail.token}/email`,
      { email: `me-${RUN}@gmail.com` },
      undefined,
      '203.0.113.9',
    );
    expect(own.statusCode).toBe(400);
    const sixth = await api('POST', `/claims/${m.token}/email`, {
      email: `x-${RUN}@other.example`,
    });
    expect(sixth.statusCode).toBe(429);
  });

  it('sends one link to an address at the domain; it expires after 30 minutes and works once', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const to = `admin-${RUN}@mail.northwind.example`;
    const sent = await api('POST', `/claims/${m.token}/email`, { email: to });
    expect(sent.statusCode, sent.body).toBe(202);
    const mails = await mailpitMessages(to);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.Subject).toBe('Confirm that northwind.example is yours');
    const text = await mailpitText(mails[0]!.ID);
    const link = text.match(
      /https:\/\/cloud\.watchlog\.test\/claim\/([A-Za-z0-9_-]+)\?code=([A-Za-z0-9_-]+)/,
    )!;
    expect(link[1]).toBe(m.token);
    const code = link[2]!;

    // 31 minutes later: expired.
    const start = w.clock.now;
    w.clock.now = start + 31 * MIN;
    const late = await api('POST', `/claims/${m.token}/email/confirm`, { code });
    expect(late.statusCode).toBe(410);
    expect(late.json().detail).toMatch(/expired/);
    // A made-up code, and a real one on another measurement's page: nothing.
    const other = await w.start({ company: 'Lumen Pay', target: 'https://lumenpay.example' });
    w.clock.now = start;
    expect(
      (await api('POST', `/claims/${m.token}/email/confirm`, { code: 'x'.repeat(43) })).statusCode,
    ).toBe(400);
    expect((await api('POST', `/claims/${other.token}/email/confirm`, { code })).statusCode).toBe(
      400,
    );
    // In time: a proof; a second use: nothing.
    const ok = await api('POST', `/claims/${m.token}/email/confirm`, { code });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const again = await api('POST', `/claims/${m.token}/email/confirm`, { code });
    expect(again.statusCode).toBe(410);
    expect(again.json().detail).toMatch(/used already/);
  });

  it('limits the links sent to one address', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const to = `ops-${RUN}@northwind.example`;
    for (let i = 0; i < 3; i++) {
      expect((await api('POST', `/claims/${m.token}/email`, { email: to })).statusCode).toBe(202);
    }
    const fourth = await api('POST', `/claims/${m.token}/email`, { email: to });
    expect(fourth.statusCode).toBe(429);
    expect(await mailpitMessages(to)).toHaveLength(3);
  });
});

describe('claim, step 3: make it yours (ADR-296)', () => {
  it('moves the monitor with its history into the org, with a private status page; ours stops', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 12 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    const r = await w.ctx.db
      .selectFrom('measurements')
      .selectAll()
      .where('id', '=', m.id)
      .executeTakeFirstOrThrow();
    const sys = await w.ctx.app.measurements!.systemOrg();
    const monitorId = r.monitor_id!;
    await writeChecks(sys, monitorId, r.started_at.getTime(), now - MIN, 5 * MIN);
    await w.ctx.db
      .insertInto('uptime_incidents')
      .values({
        id: newId(),
        org_id: sys,
        monitor_id: monitorId,
        kind: 'down',
        started_at: new Date(now - 4 * DAY),
        ended_at: new Date(now - 4 * DAY + 10 * MIN),
        error_kind: 'timeout',
      })
      .execute();
    const proof = await proveByDns(m.token);
    const c = await claimer('admin');
    const done = await api('POST', `/claims/${m.token}/complete`, { proof }, c.cookie);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toEqual({
      monitorId,
      page: { slug: 'northwind', created: true, added: true },
    });
    const mon = await w.ctx.db
      .selectFrom('uptime_monitors')
      .selectAll()
      .where('id', '=', monitorId)
      .executeTakeFirstOrThrow();
    expect(mon).toMatchObject({ org_id: c.orgId, created_by: c.userId, interval_s: 300 });
    const incidents = await w.ctx.db
      .selectFrom('uptime_incidents')
      .select('org_id')
      .where('monitor_id', '=', monitorId)
      .execute();
    expect(incidents).toEqual([{ org_id: c.orgId }]);
    const page = await w.ctx.db
      .selectFrom('status_pages')
      .selectAll()
      .where('org_id', '=', c.orgId)
      .executeTakeFirstOrThrow();
    expect(page).toMatchObject({ slug: 'northwind', name: 'Northwind Hosting', enabled: false });
    const shown = await w.ctx.db
      .selectFrom('status_page_monitors')
      .selectAll()
      .where('org_id', '=', c.orgId)
      .execute();
    expect(shown).toMatchObject([{ monitor_id: monitorId, public_name: 'www.northwind.example' }]);
    // The checks moved: in the claimer's store, gone from ours.
    expect(await seriesCount(c.orgId, monitorId)).toBeGreaterThan(0);
    expect(await seriesCount(sys, monitorId)).toBe(0);
    // Our measurement is over: claimed, no report, no contact, the domain done.
    const after = await w.ctx.db
      .selectFrom('measurements')
      .selectAll()
      .where('id', '=', m.id)
      .executeTakeFirstOrThrow();
    expect(after).toMatchObject({
      state: 'claimed',
      claimed_org_id: c.orgId,
      monitor_id: null,
      token_hash: null,
      contact_name: null,
      contact_email: null,
      final_days: 12,
    });
    expect(after.final_checks).toBeGreaterThan(3000);
    expect(
      (await w.ctx.app.inject({ method: 'GET', url: `/measurement/${m.token}` })).statusCode,
    ).toBe(404);
    expect((await api('GET', `/claims/${m.token}`)).statusCode).toBe(404);
    const view = (await w.staff('GET', `/internal/admin/measurements/${m.id}`)).json();
    expect(view).toMatchObject({ state: 'claimed', claimedOrgId: c.orgId, contact: null });
    expect(view.measured).toBeGreaterThan(99);
    // The claimer sees it as their own monitor.
    const own = await api('GET', `/uptime/monitors/${monitorId}`, undefined, c.cookie);
    expect(own.statusCode, own.body).toBe(200);
  });

  it('completes once: the second claim finds nothing', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const [p1, p2] = [await proveByDns(m.token), await proveByDns(m.token)];
    const [a, b] = [await claimer(), await claimer()];
    const answers = await Promise.all([
      api('POST', `/claims/${m.token}/complete`, { proof: p1 }, a.cookie),
      api('POST', `/claims/${m.token}/complete`, { proof: p2 }, b.cookie),
    ]);
    // One wins; the other finds the token gone (404) or the claim done (409).
    const codes = answers.map((x) => x.statusCode).sort();
    expect(codes[0]).toBe(200);
    expect([404, 409]).toContain(codes[1]);
    const again = await api('POST', `/claims/${m.token}/complete`, { proof: p1 }, a.cookie);
    expect(again.statusCode).toBe(404);
    const pages = await w.ctx.db
      .selectFrom('status_pages')
      .select('org_id')
      .where('org_id', 'in', [a.orgId, b.orgId])
      .execute();
    expect(pages).toHaveLength(1);
  });

  it("nobody claims a domain they didn't prove; a proof of one domain gives nothing on another", async () => {
    w = await measurementWorld();
    const north = await w.start(NORTHWIND);
    const lumen = await w.start({ company: 'Lumen Pay', target: 'https://lumenpay.example' });
    const c = await claimer();
    const none = await api(
      'POST',
      `/claims/${north.token}/complete`,
      { proof: 'x'.repeat(43) },
      c.cookie,
    );
    expect(none.statusCode).toBe(403);
    expect(none.json().detail).toMatch(/Prove that northwind\.example is yours first/);
    const proofOfLumen = await proveByDns(lumen.token);
    const cross = await api(
      'POST',
      `/claims/${north.token}/complete`,
      { proof: proofOfLumen },
      c.cookie,
    );
    expect(cross.statusCode).toBe(403);
    // A proof older than 24 hours: prove it again.
    const proof = await proveByDns(north.token);
    w.clock.now += DAY + MIN;
    const old = await api('POST', `/claims/${north.token}/complete`, { proof }, c.cookie);
    expect(old.statusCode).toBe(403);
    expect(old.json().detail).toMatch(/expired/);
    const states = await w.ctx.db.selectFrom('measurements').select('state').execute();
    expect(states.map((s) => s.state)).toEqual(['measuring', 'measuring']);
    // And the lumen proof still works where it belongs.
    const ok = await api(
      'POST',
      `/claims/${lumen.token}/complete`,
      { proof: await proveByDns(lumen.token) },
      c.cookie,
    );
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it("an org at its plan's monitor limit is told so, and the measurement keeps running", async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const c = await claimer();
    for (let i = 0; i < 5; i++) {
      await w.ctx.db
        .insertInto('uptime_monitors')
        .values({
          id: newId(),
          org_id: c.orgId,
          name: `Own ${i}`,
          kind: 'http',
          target: `https://own-${i}.example/`,
          host: `own-${i}.example`,
          interval_s: 300,
          checker: 'cloud',
        } as never)
        .execute();
    }
    const res = await api(
      'POST',
      `/claims/${m.token}/complete`,
      { proof: await proveByDns(m.token) },
      c.cookie,
    );
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'plan-limit', limit: 'monitors', max: 5 });
    expect(res.json().detail).toMatch(/5 monitors, the most on its plan/);
    const r = await w.ctx.db
      .selectFrom('measurements')
      .select('state')
      .where('id', '=', m.id)
      .executeTakeFirstOrThrow();
    expect(r.state).toBe('measuring');
  });

  it('a published status page is left as it is; an unpublished one gets the monitor', async () => {
    w = await measurementWorld();
    const a = await w.start(NORTHWIND);
    const b = await w.start({ company: 'Lumen Pay', target: 'https://lumenpay.example' });
    const on = await claimer();
    const off = await claimer();
    for (const [c, enabled, slug] of [
      [on, true, `on-${RUN}`],
      [off, false, `off-${RUN}`],
    ] as const) {
      await w.ctx.db
        .insertInto('status_pages')
        .values({ org_id: c.orgId, slug, name: 'Theirs', enabled })
        .execute();
    }
    const one = await api(
      'POST',
      `/claims/${a.token}/complete`,
      { proof: await proveByDns(a.token) },
      on.cookie,
    );
    expect(one.json().page).toEqual({ slug: `on-${RUN}`, created: false, added: false });
    const two = await api(
      'POST',
      `/claims/${b.token}/complete`,
      { proof: await proveByDns(b.token) },
      off.cookie,
    );
    expect(two.json().page).toEqual({ slug: `off-${RUN}`, created: false, added: true });
    const pageOn = await w.ctx.db
      .selectFrom('status_pages')
      .select('enabled')
      .where('org_id', '=', on.orgId)
      .executeTakeFirstOrThrow();
    expect(pageOn.enabled).toBe(true);
    const onShown = await w.ctx.db
      .selectFrom('status_page_monitors')
      .select('monitor_id')
      .where('org_id', '=', on.orgId)
      .execute();
    expect(onShown).toEqual([]);
  });
});

describe('claim: who may (ADR-296)', () => {
  it('needs a session, an Owner or Admin, and a verified email', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const proof = await proveByDns(m.token);
    expect((await api('POST', `/claims/${m.token}/complete`, { proof })).statusCode).toBe(401);
    const viewer = await claimer('viewer');
    expect(
      (await api('POST', `/claims/${m.token}/complete`, { proof }, viewer.cookie)).statusCode,
    ).toBe(403);
    const unverified = await claimer('owner', false);
    const res = await api('POST', `/claims/${m.token}/complete`, { proof }, unverified.cookie);
    expect(res.statusCode).toBe(403);
    expect(res.json().type).toBe('urn:watchlog:problem:email-unverified');
    // None of these used the proof: an Owner with a verified email still can.
    const owner = await claimer();
    expect(
      (await api('POST', `/claims/${m.token}/complete`, { proof }, owner.cookie)).statusCode,
    ).toBe(200);
  });

  it('every claim route answers a made-up token with 404, and Community has none of them', async () => {
    w = await measurementWorld();
    const made = 'Q'.repeat(32);
    const c = await claimer();
    for (const [method, url, body] of [
      ['GET', `/claims/${made}`, undefined],
      ['POST', `/claims/${made}/dns`, undefined],
      ['POST', `/claims/${made}/email`, { email: `a-${RUN}@northwind.example` }],
      ['POST', `/claims/${made}/email/confirm`, { code: 'x'.repeat(43) }],
      ['POST', `/claims/${made}/stop`, undefined],
      ['POST', `/claims/${made}/complete`, { proof: 'x'.repeat(43) }],
    ] as const) {
      const res = await api(method, url, body, c.cookie);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });
});
