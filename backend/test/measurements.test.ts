// SPDX-License-Identifier: AGPL-3.0-only
// Measurements (ADR-296), the rules the system enforces and the private report. Staff act
// through the internal admin API as the panel does; the report is read through the app.
//   - only the company and the address are required; without a promise nothing is compared;
//   - one address per company, one measurement per registrable domain, ever;
//   - "Mark as sent" once; 45 days after it, an unclaimed one ends and its data goes;
//   - "Stop" from either side ends it at once and puts the domain on the never-again list;
//   - a domain that used the opt-out can't be measured, and one being measured stops;
//   - at most WATCHLOG_MEASUREMENTS_MAX run at once;
//   - the report: one plain 404 for any wrong token, no cookies, no script, noindex; it says
//     what the address answered, never sets it against the company's promise (that is about
//     the service they sell), never colours a figure red; the contact never on it;
//   - its day row: always 30 equal slots, filled from the left, the days to come grey.
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { registrableDomain, emailRefusal } from '../src/modules/measurements/domains.js';
import { dayRow, measuredText, minutesOf } from '../src/modules/measurements/report.js';
import { STATUS_CSP } from '../src/modules/uptime/status-public.js';
import { TEST_VM_URL } from './helpers.js';
import {
  DAY,
  HOUR,
  MIN,
  measurementWorld,
  writeChecks,
  type World,
} from './support/measurements.js';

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
  contactRole: 'Head of Platform',
  contactEmail: 'priya@northwind.example',
};

const report = (token: string, headers: Record<string, string> = {}) =>
  w!.ctx.app.inject({ method: 'GET', url: `/measurement/${token}`, headers });

async function row(id: string) {
  return w!.ctx.db
    .selectFrom('measurements')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}
const listOf = async (domain: string) =>
  (
    await w!.ctx.db
      .selectFrom('measurement_domains')
      .select('list')
      .where('domain', '=', domain)
      .executeTakeFirst()
  )?.list;
const view = async (id: string) =>
  (await w!.staff('GET', `/internal/admin/measurements/${id}`)).json() as Record<string, unknown>;

/** Its monitor's checks every 5 minutes since it started, failing in `down`; and the stretches. */
async function seedChecks(id: string, down: [number, number][] = []) {
  const m = await row(id);
  const sys = await w!.ctx.app.measurements!.systemOrg();
  const failed = (t: number) => down.some(([a, b]) => t >= a && t < b);
  // Up to a minute ago: VictoriaMetrics shows a sample to queries 30 s after its time.
  const figures = await writeChecks(
    sys,
    m.monitor_id!,
    m.started_at.getTime(),
    w!.clock.now - MIN,
    5 * MIN,
    failed,
  );
  for (const [a, b] of down) {
    await w!.ctx.db
      .insertInto('uptime_incidents')
      .values({
        id: newId(),
        org_id: sys,
        monitor_id: m.monitor_id!,
        kind: 'down',
        started_at: new Date(a),
        ended_at: new Date(b),
        error_kind: 'timeout',
        error: 'timeout after 10s',
      })
      .execute();
  }
  return { ...figures, monitorId: m.monitor_id!, sys };
}

async function seriesCount(sys: string, monitorId: string) {
  const u = new URL('/api/v1/series', TEST_VM_URL);
  u.searchParams.set('match[]', `{monitor_id="${monitorId}",cluster_id="${sys}"}`);
  u.searchParams.set('start', '0');
  const r = (await (await fetch(u)).json()) as { data: unknown[] };
  return r.data.length;
}

describe('measurements: what staff give (ADR-296)', () => {
  it('needs only the company and the address; without a promise nothing is compared', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 10 * DAY);
    const m = await w.start({ company: 'Brightdesk', target: 'https://brightdesk.example' });
    expect(m.domain).toBe('brightdesk.example');
    const v = await view(m.id);
    expect(v).toMatchObject({
      company: 'Brightdesk',
      domain: 'brightdesk.example',
      promised: null,
      promiseUrl: null,
      contact: null,
      state: 'measuring',
      early: true,
    });
    // An ordinary Cloud monitor of the system org: every 5 minutes, 10 s, down after 2.
    const r = await row(m.id);
    const mon = await w.ctx.db
      .selectFrom('uptime_monitors')
      .selectAll()
      .where('id', '=', r.monitor_id!)
      .executeTakeFirstOrThrow();
    expect(mon).toMatchObject({
      org_id: await w.ctx.app.measurements!.systemOrg(),
      kind: 'http',
      target: 'https://brightdesk.example/',
      interval_s: 300,
      timeout_s: 10,
      down_after: 2,
      checker: 'cloud',
    });
    w.clock.now = now;
    await seedChecks(m.id, [[now - 3 * DAY, now - 3 * DAY + 20 * MIN]]);
    const res = await report(m.token);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('brightdesk.example answered');
    expect(res.body).toContain('We measured');
    expect(res.body).toContain('min</p><p class="m-sub">without an answer.</p>');
    expect(res.body).not.toContain('Your promise');
    expect(res.body).not.toContain('promise your customers');
    expect(res.body).not.toContain('too short to compare');
    expect(res.body).toContain('Your customers have no page to check. This one is ready.');
    // The admin's list: no promise (the panel shows a dash), but the figures.
    const list = (await w.staff('GET', '/internal/admin/measurements')).json();
    expect(list.measurements[0]).toMatchObject({ promised: null, state: 'measuring' });
    expect(list.measurements[0].checks).toBeGreaterThan(2000);
  });

  it('refuses what it must: a bad promise, an IP address, a local name', async () => {
    w = await measurementWorld();
    const bad = async (body: Record<string, unknown>, status = 400) => {
      const res = await w!.staff('POST', '/internal/admin/measurements', body);
      expect(res.statusCode, res.body).toBe(status);
      return res.json().detail as string;
    };
    await bad({ company: 'X', target: 'https://x.example', promised: 89 });
    await bad({ company: 'X', target: 'https://x.example', promised: 100 });
    expect(await bad({ company: 'X', target: 'https://93.184.215.14' })).toMatch(/no domain/);
    await bad({ company: 'X', target: 'https://x.example', contactEmail: 'not an address' });
    await bad({ target: 'https://x.example' });
  });
});

describe('measurements: the rules the system enforces (ADR-296)', () => {
  it('one measurement per registrable domain, ever, and one address per company', async () => {
    w = await measurementWorld();
    const a = await w.start(NORTHWIND);
    expect(a.domain).toBe('northwind.example');
    const again = await w.staff('POST', '/internal/admin/measurements', {
      company: 'Someone Else',
      target: 'https://status.northwind.example/health',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().detail).toMatch(/northwind\.example was measured already/);
    const sameCompany = await w.staff('POST', '/internal/admin/measurements', {
      company: ' northwind   HOSTING ',
      target: 'https://northwind-hosting.example',
    });
    expect(sameCompany.statusCode).toBe(409);
    expect(sameCompany.json().detail).toMatch(/one address per company/);
    // Once over, still never again.
    expect((await w.staff('POST', `/internal/admin/measurements/${a.id}/stop`)).statusCode).toBe(
      200,
    );
    const after = await w.staff('POST', '/internal/admin/measurements', {
      company: 'Northwind Two',
      target: 'https://northwind.example',
    });
    expect(after.statusCode).toBe(409);
  });

  it('"Mark as sent" once; 45 days later an unclaimed one ends and its data goes', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 20 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    const { monitorId, sys } = await seedChecks(m.id, [[now - 5 * DAY, now - 5 * DAY + 15 * MIN]]);
    const sent = await w.staff('POST', `/internal/admin/measurements/${m.id}/sent`);
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toMatchObject({ state: 'sent', early: false });
    expect(sent.json().endsAt).toBe(new Date(now + 45 * DAY).toISOString());
    const twice = await w.staff('POST', `/internal/admin/measurements/${m.id}/sent`);
    expect(twice.statusCode).toBe(409);
    // The report says when it goes.
    expect((await report(m.token)).body).toContain(
      `deleted on <time datetime="${new Date(now + 45 * DAY).toISOString()}">`,
    );

    const svc = w.ctx.app.measurements!;
    expect(await svc.runJobs(now + 45 * DAY - MIN)).toBe(0);
    expect((await row(m.id)).state).toBe('sent');
    expect(await svc.runJobs(now + 45 * DAY)).toBe(1);
    const r = await row(m.id);
    expect(r).toMatchObject({
      state: 'ended',
      end_reason: 'unclaimed',
      monitor_id: null,
      token_hash: null,
      token_sealed: null,
      contact_name: null,
      contact_role: null,
      contact_email: null,
      final_days: 65,
    });
    const left = await w.ctx.db
      .selectFrom('uptime_incidents')
      .select('id')
      .where('monitor_id', '=', monitorId)
      .execute();
    expect(left).toEqual([]);
    const mon = await w.ctx.db
      .selectFrom('uptime_monitors')
      .select('id')
      .where('id', '=', monitorId)
      .executeTakeFirst();
    expect(mon).toBeUndefined();
    expect(await seriesCount(sys, monitorId)).toBe(0);
    expect((await report(m.token)).statusCode).toBe(404);
    expect(await listOf('northwind.example')).toBe('done');
    const again = await w.staff('POST', '/internal/admin/measurements', {
      company: 'Northwind Again',
      target: 'https://northwind.example',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().detail).toMatch(/one measurement per domain, ever/);
    // The staff's table keeps the row: Ended, how long it ran, nothing of the contact.
    const v = await view(m.id);
    expect(v).toMatchObject({ state: 'ended', contact: null, checks: null, days: 65 });
  });

  it('"Stop" from staff or from the company ends it at once, never again', async () => {
    w = await measurementWorld();
    const a = await w.start(NORTHWIND);
    const stopped = await w.staff('POST', `/internal/admin/measurements/${a.id}/stop`);
    expect(stopped.json()).toMatchObject({ state: 'ended', endReason: 'staff', contact: null });
    expect(await listOf('northwind.example')).toBe('never');
    expect((await report(a.token)).statusCode).toBe(404);

    const b = await w.start({ company: 'Harbor Mail', target: 'https://harbormail.example' });
    const byCompany = await w.ctx.app.inject({
      method: 'POST',
      url: `/api/v1/claims/${b.token}/stop`,
    });
    expect(byCompany.statusCode).toBe(204);
    expect((await row(b.id)).state).toBe('stopped');
    expect(await listOf('harbormail.example')).toBe('never');
    const again = await w.staff('POST', '/internal/admin/measurements', {
      company: 'Harbor Mail 2',
      target: 'https://www.harbormail.example',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().detail).toMatch(/never-again list/);
    // A second stop: the token is gone, the same 404.
    const twice = await w.ctx.app.inject({ method: 'POST', url: `/api/v1/claims/${b.token}/stop` });
    expect(twice.statusCode).toBe(404);
  });

  it("a domain that used the opt-out can't be measured, and one being measured stops", async () => {
    w = await measurementWorld();
    await w.ctx.db
      .insertInto('uptime_blocked_hosts')
      .values({ host: 'www.optout.example', created_by: 'test' })
      .execute();
    const refused = await w.staff('POST', '/internal/admin/measurements', {
      company: 'Opt Out',
      target: 'https://optout.example',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().detail).toMatch(/asked WatchLog not to check it/);
    // A look-alike domain is not the same domain.
    const other = await w.start({ company: 'Not Optout', target: 'https://notoptout.example' });
    expect(other.domain).toBe('notoptout.example');

    const m = await w.start({ company: 'Kettle CRM', target: 'https://kettlecrm.example' });
    await w.ctx.db
      .insertInto('uptime_blocked_hosts')
      .values({ host: 'app.kettlecrm.example', created_by: 'test' })
      .execute();
    expect(await w.ctx.app.measurements!.runJobs(w.clock.now)).toBe(1);
    expect((await row(m.id)).state).toBe('stopped');
    expect(await listOf('kettlecrm.example')).toBe('never');
    expect((await row(other.id)).state).toBe('measuring');
  });

  it('at most WATCHLOG_MEASUREMENTS_MAX run at once', async () => {
    w = await measurementWorld({ uptime: { enabled: true, deny: [], measurementsMax: 2 } });
    const a = await w.start({ company: 'A', target: 'https://a-one.example' });
    await w.start({ company: 'B', target: 'https://b-two.example' });
    const third = await w.staff('POST', '/internal/admin/measurements', {
      company: 'C',
      target: 'https://c-three.example',
    });
    expect(third.statusCode).toBe(409);
    expect(third.json().detail).toMatch(/2 measurements are running/);
    await w.staff('POST', `/internal/admin/measurements/${a.id}/stop`);
    await w.start({ company: 'C', target: 'https://c-three.example' });
  });

  it("keeps every staff action in the measurement's log", async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    await w.staff('POST', `/internal/admin/measurements/${m.id}/link`, { why: 'open' });
    await w.staff('POST', `/internal/admin/measurements/${m.id}/sent`);
    await w.staff('POST', `/internal/admin/measurements/${m.id}/stop`);
    const events = await w.ctx.db
      .selectFrom('measurement_events')
      .select(['action', 'actor'])
      .where('measurement_id', '=', m.id)
      .orderBy('at')
      .orderBy('id')
      .execute();
    expect(events.map((e) => e.action)).toEqual([
      'created',
      'link_copied',
      'report_opened',
      'sent',
      'ended_staff',
    ]);
    expect(new Set(events.map((e) => e.actor))).toEqual(new Set(['staff:grace@watchlog.test']));
  });
});

describe('the private report (ADR-296)', () => {
  it('opens only with its token: anything else is one plain 404, without cookies', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const made = 'Q'.repeat(32);
    const answers = await Promise.all(
      [made, 'short', `${m.token}x`, `${m.token}/more`].map((t) => report(t)),
    );
    for (const a of answers) {
      expect(a.statusCode).toBe(404);
      expect(a.body).toBe('Not found\n');
      expect(a.headers['set-cookie']).toBeUndefined();
      expect(a.headers['x-robots-tag']).toMatch(/noindex/);
    }
    const ended = await w.start({ company: 'Lumen Pay', target: 'https://lumenpay.example' });
    await w.staff('POST', `/internal/admin/measurements/${ended.id}/stop`);
    const gone = await report(ended.token);
    expect(gone.statusCode).toBe(404);
    expect(gone.body).toBe(answers[0]!.body);
    expect(gone.headers['content-type']).toBe(answers[0]!.headers['content-type']);
  });

  it('is never indexed, keeps no referrer, runs no script and sets no cookie', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    // A session cookie that isn't valid would be cleared elsewhere; here it isn't even read.
    const res = await report(m.token, {
      cookie: 'wl_session=not-a-session',
      authorization: 'Bearer x',
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['content-security-policy']).toBe(STATUS_CSP);
    expect(res.headers['x-robots-tag']).toMatch(/noindex/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body).toContain('<meta name="robots" content="noindex');
    expect(res.body).toContain('<meta name="referrer" content="no-referrer">');
    expect(res.body).not.toMatch(/<script/i);
    expect(res.body).not.toMatch(/\sstyle=/i);
    expect(res.body).not.toMatch(/\son[a-z]+=/i);
    const css = res.body.match(/href="(\/measurement\/report\.css\?v=[0-9a-f]+)"/)![1]!;
    const sheet = await w.ctx.app.inject({ method: 'GET', url: css });
    expect(sheet.statusCode).toBe(200);
    expect(sheet.headers['content-type']).toMatch(/text\/css/);
    expect(sheet.headers['set-cookie']).toBeUndefined();
    // The banner, always; the contact, never.
    expect(res.body).toContain(
      'An independent measurement by WatchLog. This is not an official page of Northwind Hosting.',
    );
    expect(res.body).toContain('It is private: only someone with this link can open it');
    for (const secret of ['Priya', 'priya@', 'Head of Platform']) {
      expect(res.body).not.toContain(secret);
    }
    // The links at the bottom.
    expect(res.body).toContain(`href="/claim/${m.token}?stop=1"`);
    expect(res.body).toContain('href="mailto:support@watchlog.io?subject=');
    expect(res.body).toContain('href="https://watchlog.io/uptime-checks/"');
    // Not sent yet: no deletion date.
    expect(res.body).not.toContain('deleted on');
  });

  it('says how it measured, as the prober does, with its place from the configuration', async () => {
    w = await measurementWorld();
    const m = await w.start(NORTHWIND);
    const body = (await report(m.token)).body;
    expect(body).toContain('GET https://www.northwind.example/');
    expect(body).toContain('Every 5 minutes');
    expect(body).toContain('One place, in Germany');
    expect(body).toContain('A status from 200 to 399 within 10 seconds');
    expect(body).toContain('tried again 30 seconds later; two in a row start a stretch');
    expect(body).toContain('One place can be wrong');
  });

  it('under 7 days: the measured number and its checks, no comparison in minutes', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 3 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    const f = await seedChecks(m.id, [[now - DAY, now - DAY + 2 * HOUR]]);
    expect(f.answered).toBeLessThan(f.checks);
    const body = (await report(m.token)).body;
    expect(body).toContain('too short to compare with a monthly promise yet');
    expect(body).toContain(
      `${f.checks.toLocaleString('en-US')} checks, ${f.checks - f.answered} with no answer`,
    );
    expect(body).not.toContain('allows');
    expect(body).not.toMatch(/m-below|critical/);
    expect(body).toContain('<h1 id="result">www.northwind.example answered 9');
    expect(body).toContain('of our checks in the last 3 days.</h1>');
  });

  it('7 days or more: the minutes without an answer; the promise only as context, never a verdict', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 30 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    await seedChecks(m.id, [
      [now - 22 * DAY, now - 22 * DAY + 15 * MIN],
      [now - 11 * DAY, now - 11 * DAY + 65 * MIN],
    ]);
    const body = (await report(m.token)).body;
    // What we measured first, never red; then the promise, as context; then the minutes.
    expect(body).toMatch(
      /We measured<\/p><p class="m-value mono">99\.8\d%<\/p>.*Your promise<\/p><p class="m-value mono m-context">99\.9%<\/p><p class="m-sub">to your customers, for your service, on <a href="https:\/\/northwind\.example\/sla"/s,
    );
    expect(body).toContain('80 min</p><p class="m-sub">without an answer.</p>');
    expect(body).toContain(
      "You promise your customers 99.9% for your service. We measured your public address, www.northwind.example, which isn't the same thing.",
    );
    expect(body).not.toMatch(/allows|m-below|meets|better than|below your|missed/i);
    expect(body).toContain('of our checks in the last 30 days.</h1>');
    expect(body).toContain(
      'Your customers are promised uptime and have no page to check it. This one is ready.',
    );
    expect(body).toContain('No answer for 15 minutes, from');
    expect(body).toContain('The connection timed out.');
    expect(body).not.toMatch(/was down|downtime/i);
    // Day bars for the 30 days, two with a stretch with no answer; past 30 days, the row slides.
    expect(body.match(/<li class="down"/g)).toHaveLength(2);
    expect(body.match(/<li class="(up|down|unchecked|none)"/g)).toHaveLength(30);
    expect(body).not.toContain('<li class="none"');
    expect(body).toContain('<h2 id="days">Day by day</h2><span>last 30 days</span>');
    // The chart, drawn on the server.
    expect(body).toContain('<svg');
  });

  it('Day by day on the first day: one slot of 30, its checks in its title, the rest grey', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 21 * MIN);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    const f = await seedChecks(m.id);
    const started = (await row(m.id)).started_at.getTime();
    // Day 1, or day 2 when midnight UTC fell in these 21 minutes.
    const n = Math.floor(now / DAY) - Math.floor(started / DAY) + 1;
    const body = (await report(m.token)).body;
    expect(body).toContain(`<h2 id="days">Day by day</h2><span>day ${n} of 30</span>`);
    const slots = [...body.matchAll(/<li class="(up|down|unchecked|none)" title="([^"]*)"/g)];
    expect(slots).toHaveLength(30);
    expect(slots.slice(n).every((s) => s[1] === 'none')).toBe(true);
    expect(slots.slice(n).every((s) => s[2]!.endsWith(': not monitored yet'))).toBe(true);
    expect(slots.slice(0, n).every((s) => s[1] === 'up')).toBe(true);
    if (n === 1) {
      expect(slots[0]![2]).toMatch(
        new RegExp(`^[A-Z][a-z]{2} \\d+, the first day, ${f.checks} checks: answered$`),
      );
    }
    expect(body).toContain(`aria-label="Day ${n} of 30: no stretch with no answer"`);
  });

  it("Day by day twelve days in: the days so far from the left, the first day's own checks", async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 11 * DAY - 6 * HOUR);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    // A stretch with no answer at noon UTC four days ago: one day, whatever the time now.
    const noon = Math.floor(now / DAY) * DAY - 4 * DAY + 12 * HOUR;
    await seedChecks(m.id, [[noon, noon + 30 * MIN]]);
    const started = (await row(m.id)).started_at.getTime();
    const n = Math.floor(now / DAY) - Math.floor(started / DAY) + 1; // 12, or 13
    const firstEnd = Math.floor(started / DAY) * DAY + DAY;
    let firstChecks = 0;
    for (let t = started; t <= now - MIN && t < firstEnd; t += 5 * MIN) firstChecks++;
    const body = (await report(m.token)).body;
    expect(body).toContain(`<span>day ${n} of 30</span>`);
    const slots = [...body.matchAll(/<li class="(up|down|unchecked|none)" title="([^"]*)"/g)];
    expect(slots).toHaveLength(30);
    expect(slots.map((s) => s[1])).toEqual([
      ...Array<string>(n - 5).fill('up'),
      'down',
      ...Array<string>(4).fill('up'),
      ...Array<string>(30 - n).fill('none'),
    ]);
    expect(slots[0]![2]).toContain(`, the first day, ${firstChecks} checks: answered`);
    expect(slots[1]![2]).not.toContain('checks');
    expect(body).toContain(`aria-label="Day ${n} of 30: a stretch with no answer on 1 day"`);
  });

  it('says only what the address answered, whatever the promise', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 8 * DAY);
    const m = await w.start({ ...NORTHWIND, promised: 99.5 });
    w.clock.now = now;
    await seedChecks(m.id, [[now - 2 * DAY, now - 2 * DAY + 10 * MIN]]);
    const body = (await report(m.token)).body;
    const h1 = body.match(/<h1 id="result">(.*)<\/h1>/)![1]!;
    expect(h1).toMatch(
      /^www\.northwind\.example answered 99\.\d+% of our checks in the last 8 days\.$/,
    );
    expect(body).not.toMatch(/meets|better than|m-below/);
  });
});

describe("the report's day row (ADR-296, 1.16.1)", () => {
  const D0 = Date.UTC(2026, 11, 1);
  const history = (started: number, down: [number, number][] = []) => ({
    createdAtMs: started,
    down,
    slow: [],
    gaps: [],
  });

  it('always 30 equal UTC days, filled from the left; the days to come not monitored yet', () => {
    const started = D0 + 18 * HOUR + 34 * MIN;
    const one = dayRow(history(started), started, started + 20 * MIN);
    expect(one.dayNumber).toBe(1);
    expect(one.days.map((d) => d.start)).toEqual(
      Array.from({ length: 30 }, (_, i) => D0 + i * DAY),
    );
    expect(one.days.map((d) => d.bar)).toEqual(['up', ...Array<string>(29).fill('none')]);
    const twelve = dayRow(
      history(started, [[D0 + 3 * DAY + HOUR, D0 + 3 * DAY + 2 * HOUR]]),
      started,
      D0 + 11 * DAY + 9 * HOUR,
    );
    expect(twelve.dayNumber).toBe(12);
    expect(twelve.days.map((d) => d.bar)).toEqual([
      ...Array<string>(3).fill('up'),
      'down',
      ...Array<string>(8).fill('up'),
      ...Array<string>(18).fill('none'),
    ]);
  });

  it('a day is a UTC date: ten minutes past midnight is day 2', () => {
    const started = D0 + 23 * HOUR + 50 * MIN;
    expect(dayRow(history(started), started, D0 + DAY + 10 * MIN).dayNumber).toBe(2);
    expect(dayRow(history(started), started, D0 + DAY - MIN).dayNumber).toBe(1);
  });

  it('day 30 is the last that fills; after it the row is the last 30 days, today last', () => {
    const at30 = dayRow(history(D0), D0, D0 + 29 * DAY + HOUR);
    expect(at30.dayNumber).toBe(30);
    expect(at30.days.every((d) => d.bar === 'up')).toBe(true);
    const later = dayRow(history(D0), D0, D0 + 40 * DAY + 5 * HOUR);
    expect(later.dayNumber).toBeNull();
    expect(later.days).toHaveLength(30);
    expect(later.days.every((d) => d.bar === 'up')).toBe(true);
    expect(later.days[0]!.start).toBe(D0 + 11 * DAY);
    expect(later.days[29]!.start).toBe(D0 + 40 * DAY);
  });
});

describe("the report's words (ADR-296)", () => {
  it('never rounds the measured share up; 100% only when every check answered', () => {
    expect(measuredText(99.899999, 99.9)).toBe('99.89%');
    expect(measuredText(99.99999, 99.99)).toBe('99.999%');
    expect(measuredText(99.999999, 99.9)).toBe('99.99%');
    expect(measuredText(100, 99.9)).toBe('100%');
    expect(measuredText(99.5, null)).toBe('99.5%');
    expect(minutesOf(0)).toBe(0);
    expect(minutesOf(10_000)).toBe(1);
  });

  it('knows a registrable domain, and which addresses prove one', () => {
    expect(registrableDomain('www.northwind.example')).toBe('northwind.example');
    expect(registrableDomain('status.shop.co.uk')).toBe('shop.co.uk');
    expect(registrableDomain('93.184.215.14')).toBeNull();
    expect(emailRefusal('admin@northwind.example', 'northwind.example')).toBeNull();
    expect(emailRefusal('ops@mail.northwind.example', 'northwind.example')).toBeNull();
    expect(emailRefusal('me@other.example', 'northwind.example')).toMatch(/other domains/);
    expect(emailRefusal('me@outlook.com', 'northwind.example')).toMatch(/public email service/);
    expect(emailRefusal('me@co.uk', 'shop.co.uk')).toMatch(/public suffix/);
  });
});
