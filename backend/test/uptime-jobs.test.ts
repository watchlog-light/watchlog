// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's worker jobs (ADR-290): the hourly summaries from VictoriaMetrics, retention by
// plan (Free 90 days, Pro 13 months; hours 14 days), and a downgrade: named to the Owners by
// email and in Uptime before the grace ends, then the newest beyond Free's 5 paused and the
// short intervals lengthened. Time is passed in; nothing waits.
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import type { Resolver } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  applyRetention,
  pauseBlocked,
  rollupHours,
  runDowngrades,
  runUptimeJobs,
  type UptimeJobDeps,
} from '../src/modules/uptime/jobs.js';
import { rewriteResponse } from '../src/modules/uptime/rewrite-response.js';
import { responseOf } from '../src/modules/uptime/status-snapshot.js';
import { closeTestContext, createTestContext, TEST_VM_URL, type TestContext } from './helpers.js';
import { mailpitMessages, mailpitText, TEST_SMTP_URL } from './support/mock-providers.js';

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
  uptime: { enabled: true, proberToken: PROBER_TOKEN, deny: [] },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;
const resolve: Resolver = async () => [{ address: '93.184.216.34', family: 4 }];
const silent = { warn: () => {}, info: () => {} };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

async function cloud() {
  ctx = await createTestContext(CLOUD, { fetch: offline, resolve });
  const c = ctx;
  const email = `owner-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@acme.example`;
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
  await c.db
    .updateTable('users')
    .set({ email_verified_at: new Date() })
    .where('id', '=', me.id)
    .execute();
  const add = async (target: string, intervalS = 300) => {
    const r = await call('POST', '/uptime/monitors', {
      kind: 'http',
      target,
      intervalS,
      checker: { kind: 'cloud' },
    });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const deps: UptimeJobDeps = {
    systemDb: c.db,
    victoria: new VictoriaQueryClient(TEST_VM_URL),
    entitlements: c.app.entitlements,
    settings: async () => ({
      smtp: { transport: TEST_SMTP_URL, from: 'WatchLog <cloud@watchlog.test>' },
      publicUrl: 'https://cloud.watchlog.example',
    }),
    log: silent,
  };
  return { c, call, add, deps, email, orgId: me.org.id as string };
}

describe('Uptime jobs (ADR-290)', () => {
  it('summarises the last hours: checks, failures and percentiles per monitor', async () => {
    const { c, add, deps } = await cloud();
    const id = await add('shop.example.org');
    // Two hours ago: 12 checks of 100..210 ms, 2 failures among them.
    const hourStart = Math.floor(Date.now() / HOUR) * HOUR - 2 * HOUR;
    const results = Array.from({ length: 12 }, (_, i) => ({
      id,
      at_ms: hourStart + 60_000 + i * 300_000,
      ok: i !== 3 && i !== 4,
      total_ms: 100 + i * 10,
      ...(i === 3 || i === 4 ? { error_kind: 'timeout' } : { status: 200 }),
    }));
    const r = await c.app.inject({
      method: 'POST',
      url: '/ingest/v1/uptime/results',
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
      payload: { network_ok: true, results },
    });
    expect(r.json()).toEqual({ taken: 12, dropped: 0 });
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    const written = await rollupHours(deps, Date.now());
    expect(written).toBeGreaterThanOrEqual(1);
    const hours = await c.db
      .selectFrom('uptime_hours')
      .selectAll()
      .where('monitor_id', '=', id)
      .execute();
    expect(hours).toHaveLength(1);
    const h = hours[0]!;
    expect(h.hour.getTime()).toBe(hourStart);
    expect(h).toMatchObject({ checks: 12, failures: 2 });
    // The successful ones: 100, 110, 120, 150 … 210 ms.
    expect(h.p50_ms).toBeGreaterThanOrEqual(150);
    expect(h.p50_ms).toBeLessThanOrEqual(170);
    expect(h.p25_ms!).toBeLessThan(h.p50_ms!);
    expect(h.p75_ms!).toBeGreaterThan(h.p50_ms!);
    expect(h.p90_ms!).toBeGreaterThanOrEqual(h.p75_ms!);
    // Again: the same row, not a second one.
    await rollupHours(deps, Date.now());
    expect(await c.db.selectFrom('uptime_hours').selectAll().execute()).toHaveLength(1);
  });

  it('rewrites the checks stored before 1.16.6 without DNS, once, and summarises their hours again (ADR-305)', async () => {
    const { c, call, add, deps, orgId } = await cloud();
    const web = await add('shop.example.org');
    const tcpRes = await call('POST', '/uptime/monitors', {
      kind: 'tcp',
      target: 'db.example.org:5432',
      intervalS: 300,
      checker: { kind: 'cloud' },
    });
    expect(tcpRes.statusCode, tcpRes.body).toBe(201);
    const tcp = tcpRes.json().id as string;
    // Six hours of checks as 1.16.5 stored them: the whole time and the phases, nothing else.
    // The site answers in 100 ms; every third lookup took 4 s (a slow resolver of ours).
    const now = Date.now();
    const from = Math.floor(now / HOUR) * HOUR - 6 * HOUR;
    const l = (id: string, extra = '') => `{monitor_id="${id}",cluster_id="${orgId}"${extra}}`;
    const lines: string[] = [];
    let n = 0;
    for (let t = from; t < from + 6 * HOUR; t += 300_000, n++) {
      const dns = n % 3 === 0 ? 4_000 : 5;
      lines.push(`watchlog_uptime_up${l(web)} 1 ${t}`);
      lines.push(`watchlog_uptime_response_ms${l(web)} ${100 + dns} ${t}`);
      lines.push(`watchlog_uptime_phase_ms${l(web, ',phase="dns"')} ${dns} ${t}`);
      lines.push(`watchlog_uptime_up${l(tcp)} 1 ${t}`);
      // A TCP check's time is its connect: the lookup was never in it.
      lines.push(`watchlog_uptime_response_ms${l(tcp)} 30 ${t}`);
      lines.push(`watchlog_uptime_phase_ms${l(tcp, ',phase="dns"')} 4000 ${t}`);
    }
    const imported = await fetch(`${TEST_VM_URL}/api/v1/import/prometheus`, {
      method: 'POST',
      body: lines.join('\n'),
    });
    expect(imported.ok).toBe(true);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    // The hours as 1.16.5 summarised them, from the whole time.
    await c.db
      .insertInto('uptime_hours')
      .values(
        Array.from({ length: 6 }, (_, h) => ({
          monitor_id: web,
          org_id: orgId,
          hour: new Date(from + h * HOUR),
          checks: 12,
          failures: 0,
          p25_ms: 105,
          p50_ms: 105,
          p75_ms: 4_005,
          p90_ms: 4_005,
        })),
      )
      .execute();
    const vm = new VictoriaQueryClient(TEST_VM_URL);
    const scope = authorisedScope(orgId);
    const one = async (expr: string) =>
      (await vm.query(scope, expr, Math.floor(now / 1000)))[0]?.points[0]?.[1];
    const NEW = 'watchlog_uptime_response_no_dns_ms';

    await runUptimeJobs(deps, now);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    // Every check has the new time: the site's 100 ms, its 4-second lookups gone; TCP as it was.
    expect(await one(`count_over_time(${NEW}{monitor_id="${web}"}[7h])`)).toBe(72);
    expect(await one(`max_over_time(${NEW}{monitor_id="${web}"}[7h])`)).toBe(100);
    expect(await one(`max_over_time(${NEW}{monitor_id="${tcp}"}[7h])`)).toBe(30);
    // The whole time stays as it was.
    expect(await one(`max_over_time(watchlog_uptime_response_ms{monitor_id="${web}"}[7h])`)).toBe(
      4_100,
    );
    // Each of the six hours summarised again from the new time, the older three too.
    const hours = await c.db
      .selectFrom('uptime_hours')
      .select(['hour', 'p50_ms', 'p75_ms', 'p90_ms', 'checks'])
      .where('monitor_id', '=', web)
      .orderBy('hour')
      .execute();
    expect(hours).toHaveLength(6);
    for (const h of hours) expect(h).toMatchObject({ p50_ms: 100, p75_ms: 100, p90_ms: 100 });
    // The status page's and the report's figures: no 4-second slowest.
    const shown = await responseOf(
      { victoria: vm },
      orgId,
      { id: web, interval_s: 300, created_at: new Date(from - HOUR) },
      [],
      '24h',
      now,
    );
    expect(shown).toMatchObject({ usualMs: 100, fastestMs: 100, slowestMs: 100 });
    // Again: every check has its new time, nothing is written twice.
    expect((await rewriteResponse(deps, now)).size).toBe(0);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    expect(await one(`count_over_time(${NEW}{monitor_id="${web}"}[7h])`)).toBe(72);
  });

  it('keeps history by plan: Free 90 days, Pro 13 months; hours 14 days; open ones stay', async () => {
    const { c, add, deps, orgId } = await cloud();
    const id = await add('shop.example.org');
    const now = Date.now();
    const incident = (endedDaysAgo: number | null) => ({
      id: newId(),
      org_id: orgId,
      monitor_id: id,
      kind: 'down',
      started_at: new Date(now - ((endedDaysAgo ?? 400) + 1) * DAY),
      ended_at: endedDaysAgo === null ? null : new Date(now - endedDaysAgo * DAY),
    });
    // Ended 100 days ago, 89 days ago, 200 days ago, and one still open from long ago.
    await c.db
      .insertInto('uptime_incidents')
      .values([incident(100), incident(89), incident(200)])
      .execute();
    await c.db
      .insertInto('uptime_incidents')
      .values({ ...incident(null), kind: 'slow' })
      .execute();
    await c.db
      .insertInto('uptime_hours')
      .values(
        [15, 13].map((d) => ({
          monitor_id: id,
          org_id: orgId,
          hour: new Date(now - d * DAY),
          checks: 12,
          failures: 0,
        })),
      )
      .execute();
    await applyRetention(deps, now);
    const left = async () =>
      (
        await c.db
          .selectFrom('uptime_incidents')
          .select('ended_at')
          .where('monitor_id', '=', id)
          .execute()
      )
        .map((i) => (i.ended_at ? Math.round((now - i.ended_at.getTime()) / DAY) : null))
        .sort();
    expect(await left()).toEqual([89, null]);
    expect(await c.db.selectFrom('uptime_hours').selectAll().execute()).toHaveLength(1);
    // Pro keeps 13 months.
    await c.db
      .insertInto('uptime_incidents')
      .values([incident(100), incident(200), incident(400)])
      .execute();
    await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    await applyRetention(deps, now);
    expect(await left()).toEqual([100, 200, 89, null].sort());
  });

  it('a downgrade: the Owners are told which monitors pause and when, then they pause', async () => {
    const { c, call, add, deps, email, orgId } = await cloud();
    await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await add(`m${i}.example.org`, i === 0 ? 60 : 300));
    // Created in order: the last two are the newest.
    for (const [i, id] of ids.entries()) {
      await c.db
        .updateTable('uptime_monitors')
        .set({ created_at: new Date(Date.now() - (10 - i) * HOUR), name: `Monitor ${i}` })
        .where('id', '=', id)
        .execute();
    }
    const ent = await c.app.entitlements!.put(orgId, { plan: 'free', source: 'staff' });
    expect(ent.graceUntil).not.toBeNull();
    const due = ent.graceUntil!.getTime();
    const now = Date.now();
    await runDowngrades(deps, now);
    const row = await c.db.selectFrom('uptime_downgrades').selectAll().executeTakeFirstOrThrow();
    expect(row.due_at.getTime()).toBe(due);
    expect([...row.monitors].sort()).toEqual([ids[5], ids[6]].sort());
    expect(row.notified_at).not.toBeNull();
    expect(row.applied_at).toBeNull();
    // Shown in Uptime too.
    const shown = await call('GET', '/uptime/monitors');
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json().downgrade).toEqual({
      dueAt: due,
      monitorIds: row.monitors,
    });
    // The email: once, naming the monitors and the day.
    await runDowngrades(deps, now + HOUR);
    const mails = (await mailpitMessages(email)).filter((m) => m.Subject.includes('will pause'));
    expect(mails).toHaveLength(1);
    const text = (await mailpitText(mails[0]!.ID)).replace(/\s+/g, ' ');
    expect(text).toContain('Monitor 5 pauses.');
    expect(text).toContain('Monitor 6 pauses.');
    expect(text).toContain('Monitor 0 is checked every 5 minutes.');
    expect(text).not.toContain('Monitor 1 pauses');
    // Nothing changes before the day.
    expect(
      await c.db
        .selectFrom('uptime_monitors')
        .select('id')
        .where('paused_at', 'is not', null)
        .execute(),
    ).toEqual([]);
    // The day comes.
    await runDowngrades(deps, due + 60_000);
    const monitors = await c.db
      .selectFrom('uptime_monitors')
      .select(['id', 'paused_at', 'pause_reason', 'interval_s'])
      .execute();
    const byId = new Map(monitors.map((m) => [m.id, m]));
    expect(byId.get(ids[5]!)).toMatchObject({ pause_reason: 'plan' });
    expect(byId.get(ids[6]!)).toMatchObject({ pause_reason: 'plan' });
    expect(byId.get(ids[4]!)).toMatchObject({ paused_at: null });
    expect(byId.get(ids[0]!)).toMatchObject({ interval_s: 300, paused_at: null });
    const gaps = await c.db.selectFrom('uptime_gaps').selectAll().execute();
    expect(gaps.map((g) => g.monitor_id).sort()).toEqual([ids[5], ids[6]].sort());
    expect(
      (await c.db.selectFrom('uptime_downgrades').selectAll().executeTakeFirstOrThrow()).applied_at,
    ).not.toBeNull();
    expect((await call('GET', '/uptime/monitors')).json().downgrade).toBeNull();
    // Nothing was deleted.
    expect(monitors).toHaveLength(7);
  });

  it("a host whose owner asked us to stop: out of the prober's work at once, then paused", async () => {
    const { c, call, add, deps } = await cloud();
    const kept = await add('kept.example.org');
    const stopped = await add('https://Stop.Example.org/health');
    const work = async () =>
      (
        await c.app.inject({
          method: 'GET',
          url: '/ingest/v1/uptime/work',
          headers: { authorization: `Bearer ${PROBER_TOKEN}` },
        })
      ).json() as { monitors: { id: string }[] };
    expect((await work()).monitors.map((m) => m.id).sort()).toEqual([kept, stopped].sort());
    await c.db
      .insertInto('uptime_blocked_hosts')
      .values({
        host: 'stop.example.org',
        reason: 'abuse@ request',
        created_by: 'staff@watchlog.io',
      })
      .execute();
    // The prober's next poll no longer has it, before any job ran.
    expect((await work()).monitors.map((m) => m.id)).toEqual([kept]);
    expect(await pauseBlocked(deps, Date.now())).toBe(1);
    const row = await c.db
      .selectFrom('uptime_monitors')
      .select(['paused_at', 'pause_reason'])
      .where('id', '=', stopped)
      .executeTakeFirstOrThrow();
    expect(row.pause_reason).toBe('blocked');
    expect(row.paused_at).not.toBeNull();
    const gaps = await c.db
      .selectFrom('uptime_gaps')
      .select(['reason', 'ended_at'])
      .where('monitor_id', '=', stopped)
      .execute();
    expect(gaps).toEqual([{ reason: 'paused', ended_at: null }]);
    // Nobody resumes it, and a second run changes nothing.
    expect((await call('POST', `/uptime/monitors/${stopped}/resume`)).statusCode).toBe(409);
    expect(await pauseBlocked(deps, Date.now())).toBe(0);
    const keptRow = await c.db
      .selectFrom('uptime_monitors')
      .select('paused_at')
      .where('id', '=', kept)
      .executeTakeFirstOrThrow();
    expect(keptRow.paused_at).toBeNull();
  });

  it('an org that comes back under the limits loses its pending downgrade', async () => {
    const { c, call, add, deps, orgId } = await cloud();
    await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await add(`m${i}.example.org`));
    await c.app.entitlements!.put(orgId, { plan: 'free', source: 'staff' });
    await runDowngrades(deps, Date.now());
    expect(await c.db.selectFrom('uptime_downgrades').selectAll().execute()).toHaveLength(1);
    const gone = await call('DELETE', `/uptime/monitors/${ids[5]}`);
    expect(gone.statusCode, gone.body).toBe(204);
    await runDowngrades(deps, Date.now());
    expect(await c.db.selectFrom('uptime_downgrades').selectAll().execute()).toEqual([]);
  });
});
