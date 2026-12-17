// SPDX-License-Identifier: AGPL-3.0-only
// Measurements (ADR-296), the rules the system enforces and the private report. Staff act
// through the internal admin API as the panel does; the report is read through the app.
//   - only the company and the address are required; without a promise nothing is compared;
//   - one address per company, one measurement per registrable domain, ever;
//   - "Mark as sent" once; 45 days after it, an unclaimed one ends and its data goes;
//   - "Stop" from either side ends it at once and puts the domain on the never-again list;
//   - a domain that used the opt-out can't be measured, and one being measured stops;
//   - at most WATCHLOG_MEASUREMENTS_MAX run at once;
//   - the report: one plain 404 for any wrong token, no cookies, no script, noindex; its uptime
//     is the share of time outside the stretches with no answer (ADR-303), its checks counted
//     without their repeats; the top card says what we measured, plainly, never red, and the
//     promise appears once, in the claim box; the contact never on it;
//   - its day row reads like a status page's, from the same code: today on the right, the days
//     before it began grey on the left, each bar with its box, how many days are measured;
//     short stretches on one day share a line;
//   - staff can change its address once before it is sent, within its domain: its data goes and
//     its period starts again.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { registrableDomain, emailRefusal } from '../src/modules/measurements/domains.js';
import {
  HOW_TEXT,
  RESPONSE_TEXT,
  minutesOf,
  shortLength,
  stretchLines,
  stretchText,
  uptimeText,
} from '../src/modules/measurements/report.js';
import { dayBars, dayRow, dayShare } from '../src/modules/uptime/day-row.js';
import type { DayFact } from '../src/modules/uptime/history.js';
import { day } from '../src/modules/uptime/status-chart.js';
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

/**
 * Its monitor's checks every 5 minutes since it started, failing in `down`, and the stretches;
 * `misses`: single checks that fail and answer on their 30-second repeat (no stretch).
 */
async function seedChecks(id: string, down: [number, number][] = [], misses: number[] = []) {
  const m = await row(id);
  const sys = await w!.ctx.app.measurements!.systemOrg();
  const failed = (t: number) => down.some(([a, b]) => t >= a && t < b) || misses.includes(t);
  // Up to a minute ago: VictoriaMetrics shows a sample to queries 30 s after its time.
  const figures = await writeChecks(
    sys,
    m.monitor_id!,
    m.started_at.getTime(),
    w!.clock.now - MIN,
    5 * MIN,
    failed,
    true,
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
    expect(res.body).toContain("We've checked brightdesk.example every 5 minutes since");
    expect(res.body).toContain(
      '<p class="m-value mono">20 min</p><p class="m-sub">without an answer, in 1 stretch</p>',
    );
    expect(res.body).not.toContain('promise your customers');
    expect(res.body).toContain('Your customers have no page to check. This one is ready.');
    // The admin's list: no promise (the panel shows a dash), and the report's own figure:
    // the time outside the stretch, over the 10 days checked.
    const list = (await w.staff('GET', '/internal/admin/measurements')).json();
    expect(list.measurements[0]).toMatchObject({ promised: null, state: 'measuring' });
    expect(list.measurements[0].checks).toBeGreaterThan(2000);
    expect(list.measurements[0].measured).toBeCloseTo(100 * (1 - 20 / (10 * 1440)), 6);
    expect(res.body).toContain(
      `<p class="m-value mono">${uptimeText(1 - 20 / (10 * 1440))}</p><p class="m-sub">of the time, it answered</p>`,
    );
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
    // The definition, word for word (ADR-303).
    expect(body).toContain(`<p class="m-how-text">${HOW_TEXT}</p>`);
    expect(HOW_TEXT).toBe(
      'A check without an answer is tried again 30 seconds later. Two in a row start a stretch with no answer, which lasts until the next answer. The percentage is the share of time outside those stretches; a single miss that answers on the retry is not downtime.',
    );
    // What the response time is, and isn't (ADR-305).
    expect(body).toContain(`<p class="m-how-text">${RESPONSE_TEXT}</p>`);
    expect(RESPONSE_TEXT).toBe(
      "The response time is connecting, TLS and the first byte of the answer. Our checker's own DNS lookup isn't counted: a slow resolver of ours is not your site being slow.",
    );
    expect(body).toContain(
      "One place can be wrong: a network problem near our checker looks the same as your site not answering, and a site may slow down or block a checker it doesn't know. If ours are off, tell us and we'll correct or remove this.",
    );
  });

  /** The top card's section. */
  const top = (body: string) =>
    body.match(/<section class="panel m-result[^"]*"[\s\S]*?<\/section>/)![0];

  it('with downtime: a neutral headline, two plain facts and one place; the promise once, in the claim box', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 3 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    const f = await seedChecks(m.id, [[now - DAY, now - DAY + 2 * HOUR]]);
    // Each failed check was repeated 30 s later: more samples than checks.
    expect(f.samples).toBeGreaterThan(f.checks);
    const body = (await report(m.token)).body;
    const card = top(body);
    const started = (await row(m.id)).started_at.getTime();
    expect(card).toContain(
      `<h1 id="result">We've checked www.northwind.example every 5 minutes since <time datetime="${new Date(started).toISOString()}">${day(started)}</time>.</h1>`,
    );
    // The share of the time: 2 hours without an answer in 3 days.
    expect(card).toContain(
      '<p class="m-value mono">97.22%</p><p class="m-sub">of the time, it answered</p>',
    );
    expect(card).toContain(
      '<p class="m-value mono">2 h</p><p class="m-sub">without an answer, in 1 stretch</p>',
    );
    expect(card).toContain(
      'We check from one place, so some of this may be on our side. Your own monitoring is the reference.',
    );
    // Never the promise in the top card, never red, no comparison anywhere.
    expect(card).not.toMatch(/99\.9|promise|critical|warning|tip-|class="(some|long)/);
    expect(body).not.toMatch(/too short to compare|m-context|meets|better than|below your|missed/);
    // The promise appears once, in the green claim box.
    expect(body.match(/99\.9%/g)).toHaveLength(1);
    expect(body).toContain(
      '<h2 id="claim">You promise your customers 99.9%. Give them a page where they can see it.</h2>',
    );
    expect(body).toContain(
      'Prove the domain is yours and these checks become your own status page, free. It stays private until you publish it.',
    );
    // The checks in the header are the checks, not their repeats.
    expect(body).toContain(`UTC · ${f.checks.toLocaleString('en-US')} checks</span>`);
    expect(body).not.toContain('northwind.example/sla');
  });

  it('every check answered: the green check, the checks, the days and the usual time', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 11 * DAY - 6 * HOUR);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    // Two single misses that answered on their repeat: no stretch, no downtime.
    const started = (await row(m.id)).started_at.getTime();
    const f = await seedChecks(m.id, [], [started + 3 * DAY, started + 9 * DAY]);
    expect(f.answered).toBe(f.checks - 2);
    const body = (await report(m.token)).body;
    const card = top(body);
    expect(card).toContain('<section class="panel m-result m-clean"');
    expect(card).toContain('<span class="m-ok"><svg');
    expect(card).toContain(
      `<h1 id="result">www.northwind.example has answered every check since <time datetime="${new Date(started).toISOString()}">${day(started)}</time>.</h1>`,
    );
    expect(card).toMatch(
      new RegExp(
        `<p class="m-lede">${f.checks.toLocaleString('en-US')} checks over 12 days, from one place\\. Usually in \\d+ ms\\.</p>`,
      ),
    );
    expect(body).toContain(
      '<p class="empty m-measured">Measured for 12 days so far. No stretch with no answer.</p>',
    );
    expect(body).not.toContain('m-stretches');
    // Every day green.
    expect(body.match(/<li class="clean /g)).toHaveLength(12);
    expect(body).not.toMatch(/<li class="(some|long) /);
  });

  it('30 days or more: the last 30 days; the stretches each on its line, with what failed', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 30 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    await seedChecks(m.id, [
      [now - 22 * DAY, now - 22 * DAY + 15 * MIN],
      [now - 11 * DAY, now - 11 * DAY + 65 * MIN],
    ]);
    const body = (await report(m.token)).body;
    const card = top(body);
    expect(card).toContain(
      '<h1 id="result">In the last 30 days, we\'ve checked www.northwind.example every 5 minutes.</h1>',
    );
    expect(card).toContain('<p class="m-value mono">99.81%</p>');
    expect(card).toContain(
      '<p class="m-value mono">1 h 20 min</p><p class="m-sub">without an answer, in 2 stretches</p>',
    );
    expect(body).toContain('No answer for 15 minutes, from');
    expect(body).toContain('No answer for 1 hour 5 minutes, from');
    expect(body).toContain('The connection timed out.');
    // Day bars for the 30 days, two amber, none grey: all measured.
    expect(body.match(/<li class="some /g)).toHaveLength(2);
    expect(body.match(/<li class="(clean|some|long|unchecked|none) /g)).toHaveLength(30);
    expect(body).not.toContain('<li class="none');
    expect(body).toContain('<h2 id="days">Day by day</h2><span>last 30 days</span>');
    expect(body).toContain('Measured for 30 days so far.');
    // The chart, drawn on the server, with its usual time in its unit line.
    expect(body).toContain('<svg');
    expect(body).toMatch(/<span class="mono">ms · usually \d+<\/span>/);
  });

  it('several short stretches on one day share a line', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 5 * DAY);
    const m = await w.start({ company: 'Fieldnote', target: 'https://fieldnote.example/' });
    w.clock.now = now;
    const d = Math.floor((now - 2 * DAY) / DAY) * DAY;
    await seedChecks(m.id, [
      [d + 3 * HOUR + 43 * MIN, d + 3 * HOUR + 48 * MIN],
      [d + 4 * HOUR + 10 * MIN, d + 4 * HOUR + 15 * MIN],
      [d + 5 * HOUR, d + 5 * HOUR + 5 * MIN],
      [d + 6 * HOUR + 38 * MIN, d + 6 * HOUR + 43 * MIN],
      [d + 9 * HOUR, d + 9 * HOUR + 5 * 60 * MIN],
    ]);
    const body = (await report(m.token)).body;
    const lines = [...body.matchAll(/<ul class="outages m-stretches">([\s\S]*?)<\/ul>/g)][0]![1]!;
    expect(lines.match(/<li>/g)).toHaveLength(2);
    expect(lines).toContain(
      'No answer for 20 minutes in 4 short stretches, between <time datetime="',
    );
    expect(lines).toMatch(/>03:43<\/time> and <time datetime="[^"]+">06:43<\/time>\./);
    expect(lines).toContain('No answer for 5 hours, from');
    expect(top(body)).toContain('in 5 stretches');
  });

  it('Day by day on the first day: today on the right, the 29 days before it grey', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 21 * MIN);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    // No check back yet: nothing answered, so nothing green.
    const before = (await report(m.token)).body;
    expect(before.match(/<li class="(clean|some|long|unchecked|none) /g)!.slice(-1)).toEqual([
      '<li class="unchecked ',
    ]);
    expect(before).toContain('No checks have come back yet.');
    await seedChecks(m.id);
    const body = (await report(m.token)).body;
    expect(body).toContain('<h2 id="days">Day by day</h2><span>last 30 days</span>');
    const slots = [
      ...body.matchAll(
        /<li class="(clean|some|long|unchecked|none) at\d+" tabindex="-1"><span class="tip"><span class="tip-date mono">([^<]*)<\/span><span class="tip-what">([^<]*)<\/span>(?:<span class="tip-more">([^<]*)<\/span>)?/g,
      ),
    ];
    expect(slots.map((s) => s[1])).toEqual([...Array<string>(29).fill('none'), 'clean']);
    expect(slots.slice(0, 29).every((s) => s[3] === 'Not monitored yet' && !s[4])).toBe(true);
    expect(slots[29]!.slice(2)).toEqual([
      `${day(now)} · so far`,
      'No downtime',
      'Answered 100% of the day so far',
    ]);
    expect(body).toContain(
      '<div class="bars-ends"><span>30 days ago</span><span>Today</span></div>',
    );
    expect(body).toContain('Measured for 1 day so far. No stretch with no answer.');
    expect(body).toContain('aria-label="The last 30 days, measured on 1 day: no downtime"');
  });

  it('Day by day twelve days in: the twelve on the right, a stretch on its day', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 11 * DAY - 6 * HOUR);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    // A bar is the 24 hours ending at its right edge: 4.5 days ago is the fifth from the right.
    const at = now - 4 * DAY - 12 * HOUR;
    await seedChecks(m.id, [[at, at + 30 * MIN]]);
    const body = (await report(m.token)).body;
    const slots = [...body.matchAll(/<li class="(clean|some|long|unchecked|none) /g)].map(
      (s) => s[1],
    );
    expect(slots).toEqual([
      ...Array<string>(18).fill('none'),
      ...Array<string>(7).fill('clean'),
      'some',
      ...Array<string>(4).fill('clean'),
    ]);
    expect(body).toContain(
      '<span class="tip-what tip-some">Down for 30 minutes</span><span class="tip-more">in 1 stretch · answered 97.9% of the day</span>',
    );
    expect(body).toMatch(
      /<p class="empty m-measured">Measured for 12 days so far\.<\/p>\n<ul class="outages m-stretches">/,
    );
    expect(body).toContain('aria-label="The last 30 days, measured on 12 days: down on 1 day"');
    // The headline names the start, not a count that could disagree with the 12 above.
    const started = (await row(m.id)).started_at.getTime();
    expect(body).toContain(
      `every 5 minutes since <time datetime="${new Date(started).toISOString()}">${day(started)}</time>.</h1>`,
    );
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
      /^We've checked www\.northwind\.example every 5 minutes since <time datetime="[^"]+">[A-Z][a-z]{2} \d+<\/time>\.$/,
    );
    expect(top(body)).not.toContain('99.5');
    expect(body.match(/99\.5%/g)).toHaveLength(1);
  });
});

describe("a measurement's address, changed once before it is sent (ADR-303)", () => {
  it('within its domain: its data goes, its period starts again, its log keeps both addresses', async () => {
    const now = Date.now();
    w = await measurementWorld({}, now - 6 * DAY);
    const m = await w.start(NORTHWIND);
    w.clock.now = now;
    const { monitorId, sys } = await seedChecks(m.id, [[now - 2 * DAY, now - 2 * DAY + HOUR]]);
    expect(await seriesCount(sys, monitorId)).toBeGreaterThan(0);
    // Another domain, the same address, or not an address: refused, nothing changes.
    const other = await w.staff('POST', `/internal/admin/measurements/${m.id}/address`, {
      target: 'https://northwind.other/',
    });
    expect(other.statusCode).toBe(400);
    expect(other.json().detail).toMatch(/isn't on northwind\.example/);
    const same = await w.staff('POST', `/internal/admin/measurements/${m.id}/address`, {
      target: 'https://www.northwind.example/',
    });
    expect(same.statusCode).toBe(400);
    expect((await row(m.id)).monitor_id).toBe(monitorId);

    w.clock.now = now + HOUR;
    const changed = await w.staff('POST', `/internal/admin/measurements/${m.id}/address`, {
      target: 'https://northwind.example',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({
      target: 'https://northwind.example/',
      domain: 'northwind.example',
      state: 'measuring',
      startedAt: new Date(now + HOUR).toISOString(),
      addressChangedAt: new Date(now + HOUR).toISOString(),
      days: 0,
      early: true,
    });
    const r = await row(m.id);
    expect(r.host).toBe('northwind.example');
    expect(r.monitor_id).not.toBe(monitorId);
    // The old monitor, its stretches and its stored checks are gone.
    expect(
      await w.ctx.db
        .selectFrom('uptime_monitors')
        .select('id')
        .where('id', '=', monitorId)
        .executeTakeFirst(),
    ).toBeUndefined();
    expect(
      await w.ctx.db
        .selectFrom('uptime_incidents')
        .select('id')
        .where('monitor_id', '=', monitorId)
        .execute(),
    ).toEqual([]);
    expect(await seriesCount(sys, monitorId)).toBe(0);
    const mon = await w.ctx.db
      .selectFrom('uptime_monitors')
      .selectAll()
      .where('id', '=', r.monitor_id!)
      .executeTakeFirstOrThrow();
    expect(mon).toMatchObject({ target: 'https://northwind.example/', interval_s: 300 });
    // Its log: both addresses.
    const events = await w.ctx.db
      .selectFrom('measurement_events')
      .select(['action', 'actor', 'detail'])
      .where('measurement_id', '=', m.id)
      .where('action', '=', 'address_changed')
      .execute();
    expect(events).toEqual([
      {
        action: 'address_changed',
        actor: 'staff:grace@watchlog.test',
        detail: 'https://www.northwind.example/ → https://northwind.example/',
      },
    ]);
    // The report, at the same link: the new address, measured from now.
    const body = (await report(m.token)).body;
    expect(body).toContain('GET https://northwind.example/');
    expect(body).toContain('Measured for 1 day so far.');
    expect(body).not.toContain('www.northwind.example');
    // Once only.
    const again = await w.staff('POST', `/internal/admin/measurements/${m.id}/address`, {
      target: 'https://status.northwind.example/',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().detail).toMatch(/changed once already/);
  });

  it('not once it is marked as sent', async () => {
    w = await measurementWorld();
    const m = await w.start({ company: 'Lumen Pay', target: 'https://app.lumenpay.example/' });
    expect((await w.staff('POST', `/internal/admin/measurements/${m.id}/sent`)).statusCode).toBe(
      200,
    );
    const res = await w.staff('POST', `/internal/admin/measurements/${m.id}/address`, {
      target: 'https://lumenpay.example/',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().detail).toMatch(/marked as sent/);
    expect((await row(m.id)).target).toBe('https://app.lumenpay.example/');
  });
});

describe('the day row, shared by the status pages and the report (ADR-298, ADR-303)', () => {
  const fact = (kind: DayFact['kind'], downMs = 0, stretches = 0): DayFact => ({
    kind,
    downMs,
    stretches,
    answered: kind === 'none' || kind === 'unchecked' ? null : 1 - downMs / DAY,
  });
  it('today is the rightmost bar; each has its box: the date, what happened, its figures', () => {
    const to = Date.UTC(2026, 11, 17, 7, 43);
    const html = dayBars(
      [
        fact('none'),
        fact('unchecked'),
        fact('clean'),
        fact('some', 20 * MIN, 4),
        fact('long', 5 * HOUR + 10 * MIN, 1),
        fact('clean'),
      ],
      to,
      true,
    );
    const tips = [
      ...html.matchAll(
        /<li class="([a-z]+) at(\d+)" tabindex="-1"><span class="tip"><span class="tip-date mono">([^<]*)<\/span><span class="tip-what([^"]*)">([^<]*)<\/span>(?:<span class="tip-more">([^<]*)<\/span>)?<\/span><\/li>/g,
      ),
    ].map((t) => t.slice(1));
    expect(tips).toEqual([
      ['none', '1', 'Dec 12', '', 'Not monitored yet', undefined],
      ['unchecked', '5', 'Dec 13', '', 'No data', undefined],
      ['clean', '8', 'Dec 14', '', 'No downtime', 'Answered 100% of the day'],
      [
        'some',
        '11',
        'Dec 15',
        ' tip-some',
        'Down for 20 minutes',
        'in 4 stretches · answered 98.6% of the day',
      ],
      [
        'long',
        '15',
        'Dec 16',
        ' tip-long',
        'Down for 5 hours 10 minutes',
        'in 1 stretch · answered 78.4% of the day',
      ],
      ['clean', '18', 'Dec 17 · so far', '', 'No downtime', 'Answered 100% of the day so far'],
    ]);
    // In a status page's list the row is a link: its bars take no focus.
    expect(dayBars([fact('clean')], to, false)).not.toContain('tabindex');
    const row = dayRow({ days: Array(30).fill(fact('clean')), to, label: 'L', className: 'x' });
    expect(row).toMatch(/^<ol class="bars bars-big x" role="img" aria-label="L">/);
    expect(row).toContain(
      '<div class="bars-ends"><span>30 days ago</span><span>Today</span></div>',
    );
    // Thirty bars: the first four and the last four turn their box inwards (status.css).
    expect([...row.matchAll(/ at(\d+)"/g)].map((x) => Number(x[1]))).toEqual(
      Array.from({ length: 30 }, (_, i) => Math.floor((20 * (i + 0.5)) / 30)),
    );
  });

  it("a day's share answered is cut, never rounded up to 100%", () => {
    expect(dayShare(1)).toBe('100%');
    expect(dayShare(1 - 1 / 1440)).toBe('99.9%');
    expect(dayShare(0.99999)).toBe('99.9%');
    expect(dayShare(0.785)).toBe('78.5%');
    expect(dayShare(0.5)).toBe('50%');
  });

  it('draws both from day-row.ts: no page builds its own bars', () => {
    for (const f of [
      '../src/modules/uptime/status-html.ts',
      '../src/modules/measurements/report.ts',
    ]) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).toMatch(/from '(\.\.\/uptime|\.)\/day-row\.js'/);
      expect(src).not.toMatch(/<li class="\$\{/);
    }
  });
});

describe("the report's words (ADR-296)", () => {
  it('the share of the time it answered: cut, never rounded up; 100% only without downtime', () => {
    expect(uptimeText(1)).toBe('100%');
    expect(uptimeText(0.999999)).toBe('99.99%');
    expect(uptimeText(0.98099)).toBe('98.09%');
    expect(uptimeText(0.981)).toBe('98.1%');
    expect(uptimeText(0.97)).toBe('97%');
    expect(shortLength(20 * MIN)).toBe('20 min');
    expect(shortLength(5 * HOUR)).toBe('5 h');
    expect(shortLength(5 * HOUR + 30 * MIN)).toBe('5 h 30 min');
    expect(minutesOf(0)).toBe(0);
    expect(minutesOf(10_000)).toBe(1);
  });

  it('groups two or more short stretches of one day; long, open and lone ones keep their line', () => {
    const d = Date.UTC(2026, 11, 9);
    const s = (h: number, m: number, minutes: number | null, kind = 'timeout') => ({
      from: d + h * HOUR + m * MIN,
      to: minutes === null ? null : d + h * HOUR + m * MIN + minutes * MIN,
      kind,
    });
    const now = d + 2 * DAY;
    const lines = stretchLines(
      [
        s(4, 10, 5),
        s(3, 43, 5),
        s(5, 0, 5, 'refused'),
        s(6, 38, 5),
        s(9, 0, 310),
        // The next day: one short one alone, then one still open.
        s(24 + 2, 0, 10),
        s(24 + 20, 0, null),
      ],
      now,
    );
    expect(lines.map((l) => [l.count, Math.round(l.downMs / MIN)])).toEqual([
      [4, 20],
      [1, 310],
      [1, 10],
      [1, 4 * 60],
    ]);
    const text = lines.map((l) => stretchText(l, now).replace(/<[^>]+>/g, ''));
    expect(text).toEqual([
      'No answer for 20 minutes in 4 short stretches, between 03:43 and 06:43.',
      'No answer for 5 hours 10 minutes, from 09:00 to 14:10. The connection timed out.',
      'No answer for 10 minutes, from 02:00 to 02:10. The connection timed out.',
      'No answer since 20:00, 4 hours so far. The connection timed out.',
    ]);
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
