// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's ingest (ADR-290): the prober's token is good for its two routes only; its work is
// every Cloud monitor of an org in good standing, long-polled; checks are taken only from the
// monitor's own checker; down needs `down_after` failures in a row (the recheck), counted from
// the first; a prober that lost its own network calls nothing down and opens a gap; checks
// reach VictoriaMetrics under the org's own id; a collector gets its monitors in `uptime`. A
// new monitor's first check goes out at once as a trial whose result is the monitor's (ADR-311).
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import type { Resolver } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import { closeTestContext, createTestContext, TEST_VM_URL, type TestContext } from './helpers.js';

const PROBER_TOKEN = 'prober-token-for-tests-0123456789abcdef';
const OLD_PROBER_TOKEN = 'prober-token-being-replaced-0123456789ab';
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
    proberToken: PROBER_TOKEN,
    previousProberToken: OLD_PROBER_TOKEN,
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

async function cloud(
  now?: () => number,
  uptimeAfter?: (ms: number, fn: () => Promise<void>) => void,
) {
  ctx = await createTestContext(CLOUD, {
    fetch: offline,
    resolve,
    ...(now ? { now } : {}),
    ...(uptimeAfter ? { uptimeAfter } : {}),
  });
  const c = ctx;
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    payload: { email: `owner-${Date.now()}@acme.example`, password: 'a long enough password' },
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
  const orgId = me.org.id as string;
  const add = async (target: string, extra: object = {}) => {
    const r = await call('POST', '/uptime/monitors', {
      kind: 'http',
      target,
      intervalS: 300,
      checker: { kind: 'cloud' },
      ...extra,
    });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  return { c, call, orgId, add };
}

const prober = (
  c: TestContext,
  method: 'GET' | 'POST',
  url: string,
  payload?: object,
  token = PROBER_TOKEN,
) =>
  c.app.inject({
    method,
    url: `/ingest/v1${url}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });

const results = (c: TestContext, list: object[], networkOk = true) =>
  prober(c, 'POST', '/uptime/results', { network_ok: networkOk, results: list });

const stateOf = async (c: TestContext, id: string) =>
  c.db
    .selectFrom('uptime_monitors')
    .select(['state', 'state_since', 'state_error_kind'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

describe('Uptime ingest (ADR-290)', () => {
  it("the prober's token: its two routes only; no token, a cluster's or a wrong one is refused", async () => {
    const { c, call } = await cloud();
    expect((await c.app.inject({ method: 'GET', url: '/ingest/v1/uptime/work' })).statusCode).toBe(
      401,
    );
    expect(
      (await prober(c, 'GET', '/uptime/work', undefined, 'not-the-prober-token-0123456789abcdef'))
        .statusCode,
    ).toBe(401);
    // The previous token still works while it is replaced.
    expect((await prober(c, 'GET', '/uptime/work', undefined, OLD_PROBER_TOKEN)).statusCode).toBe(
      200,
    );
    for (const [method, url] of [
      ['POST', '/heartbeat'],
      ['POST', '/write'],
      ['GET', '/integrations/config'],
      ['POST', '/metrics'],
    ] as const) {
      const r = await prober(c, method, url, method === 'POST' ? {} : undefined);
      expect(r.statusCode, url).toBe(403);
    }
    const k8s = await call('POST', '/clusters', { name: 'prod', kind: 'kubernetes' });
    const clusterToken = k8s.json().token.value as string;
    const asCluster = await prober(c, 'GET', '/uptime/work', undefined, clusterToken);
    expect(asCluster.statusCode).toBe(403);
  });

  it('work: the Cloud monitors of orgs in good standing, not paused, not agent; ETag and long-poll', async () => {
    const { c, call, orgId, add } = await cloud();
    const a = await add('shop.example.org');
    const b = await add('api.example.org', { kind: 'keyword', keyword: 'healthy' });
    await call('POST', `/uptime/monitors/${b}/pause`);
    const first = await prober(c, 'GET', '/uptime/work');
    expect(first.statusCode).toBe(200);
    expect(first.json().monitors).toEqual([
      {
        id: a,
        kind: 'http',
        target: 'https://shop.example.org/',
        timeout_s: 10,
        expect_min: 200,
        expect_max: 399,
        interval_s: 300,
        down_after: 2,
      },
    ]);
    const etag = first.headers.etag as string;
    const same = await c.app.inject({
      method: 'GET',
      url: '/ingest/v1/uptime/work',
      headers: { authorization: `Bearer ${PROBER_TOKEN}`, 'if-none-match': etag },
    });
    expect(same.statusCode).toBe(304);
    // A long-poll wakes when a monitor changes.
    const started = Date.now();
    const waiting = c.app.inject({
      method: 'GET',
      url: '/ingest/v1/uptime/work?wait=30',
      headers: { authorization: `Bearer ${PROBER_TOKEN}`, 'if-none-match': etag },
    });
    await new Promise((r) => setTimeout(r, 200));
    await call('POST', `/uptime/monitors/${b}/resume`);
    const woke = await waiting;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(woke.statusCode).toBe(200);
    expect(
      woke
        .json()
        .monitors.map((m: { id: string }) => m.id)
        .sort(),
    ).toEqual([a, b].sort());
    expect(woke.json().monitors.find((m: { id: string }) => m.id === b).keyword).toBe('healthy');
    // A suspended org's monitors aren't checked.
    await c.db
      .updateTable('orgs')
      .set({ suspended_at: new Date() })
      .where('id', '=', orgId)
      .execute();
    expect((await prober(c, 'GET', '/uptime/work')).json().monitors).toEqual([]);
  });

  it("slow goes by the time without the checker's DNS: a slow lookup is never a slow site (ADR-305)", async () => {
    let clock = Date.now();
    const { c, orgId, add } = await cloud(() => clock);
    const id = await add('shop.example.org');
    // A usual range: 30 hours of p25 80, p50 90, p75 100 ms, so slow is above 600 ms.
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    await c.db
      .insertInto('uptime_hours')
      .values(
        Array.from({ length: 30 }, (_, i) => ({
          monitor_id: id,
          org_id: orgId,
          hour: new Date(hour - (i + 1) * 3_600_000),
          checks: 12,
          failures: 0,
          p25_ms: 80,
          p50_ms: 90,
          p75_ms: 100,
          p90_ms: 110,
        })),
      )
      .execute();
    // The monitor's page cached "no usual range yet" when it was added: an hour on, it reads it.
    clock += 2 * 3_600_000;
    const t0 = Date.now() - 3_600_000;
    const check = (at: number, total: number, dns: number) => ({
      id,
      at_ms: at,
      ok: true,
      status: 200,
      total_ms: total,
      dns_ms: dns,
      connect_ms: 5,
      tls_ms: 12,
      first_byte_ms: total - dns - 17,
    });
    await results(c, [check(t0, 95, 3)]);
    expect((await stateOf(c, id)).state).toBe('up');
    // Five checks of 4.1 s, 4 of them the lookup (the 1.16.5 morning): still up.
    await results(
      c,
      [1, 2, 3, 4, 5].map((i) => check(t0 + i * 300_000, 4_100, 4_000)),
    );
    expect((await stateOf(c, id)).state).toBe('up');
    // Three of 4.1 s where the site took the time: slow, from the first of them.
    await results(
      c,
      [6, 7, 8].map((i) => check(t0 + i * 300_000, 4_100, 4)),
    );
    const slow = await stateOf(c, id);
    expect(slow.state).toBe('slow');
    expect(slow.state_since.getTime()).toBe(t0 + 6 * 300_000);
  });

  it('down after two failures in a row, from the first; one success brings it back', async () => {
    const { c, add } = await cloud();
    const id = await add('shop.example.org');
    const t0 = Date.now() - 600_000;
    const ok = (at: number, ms = 120) => ({ id, at_ms: at, ok: true, status: 200, total_ms: ms });
    const fail = (at: number) => ({
      id,
      at_ms: at,
      ok: false,
      status: 503,
      error_kind: 'status',
      error: 'HTTP 503',
    });
    expect((await results(c, [ok(t0)])).json()).toEqual({ taken: 1, dropped: 0 });
    expect((await stateOf(c, id)).state).toBe('up');
    // One failure: rechecked 30 s later, not down yet.
    await results(c, [fail(t0 + 300_000)]);
    expect((await stateOf(c, id)).state).toBe('up');
    await results(c, [fail(t0 + 330_000)]);
    const down = await stateOf(c, id);
    expect(down).toMatchObject({ state: 'down', state_error_kind: 'status' });
    expect(down.state_since.getTime()).toBe(t0 + 300_000);
    const incidents = await c.db
      .selectFrom('uptime_incidents')
      .selectAll()
      .where('monitor_id', '=', id)
      .execute();
    expect(incidents).toMatchObject([{ kind: 'down', ended_at: null, error: 'HTTP 503' }]);
    expect(incidents[0]!.started_at.getTime()).toBe(t0 + 300_000);
    await results(c, [ok(t0 + 360_000)]);
    expect((await stateOf(c, id)).state).toBe('up');
    const ended = await c.db
      .selectFrom('uptime_incidents')
      .selectAll()
      .where('monitor_id', '=', id)
      .execute();
    expect(ended[0]!.ended_at!.getTime()).toBe(t0 + 360_000);
    // A failure between successes is no incident.
    await results(c, [fail(t0 + 660_000), ok(t0 + 690_000)]);
    expect((await stateOf(c, id)).state).toBe('up');
    expect(await c.db.selectFrom('uptime_incidents').selectAll().execute()).toHaveLength(1);
  });

  it("a new monitor's first check goes out at once, as a trial whose result is the monitor's (ADR-311)", async () => {
    const later: number[] = [];
    const { c, call, add } = await cloud(undefined, (ms) => later.push(ms));
    const id = await add('shop.example.org');
    const work = (await prober(c, 'GET', '/uptime/work')).json();
    // In the work at its place in the interval (up to 5 minutes away), and now as a trial.
    expect(work.monitors.map((m: { id: string }) => m.id)).toEqual([id]);
    expect(work.trials).toEqual([
      expect.objectContaining({
        kind: 'http',
        target: 'https://shop.example.org/',
        interval_s: 300,
        down_after: 2,
      }),
    ]);
    const trialId = work.trials[0].id as string;
    expect(trialId).toMatch(/^trial_/);
    // Not a trial of the person's to read.
    expect((await call('GET', `/uptime/trials/${trialId}`)).statusCode).toBe(404);
    const at = Date.now() - 1_000;
    const taken = await results(c, [
      { id: trialId, at_ms: at, ok: true, status: 200, total_ms: 140, dns_ms: 20 },
    ]);
    expect(taken.json()).toEqual({ taken: 1, dropped: 0 });
    const s = await stateOf(c, id);
    expect(s.state).toBe('up');
    expect(s.state_since.getTime()).toBe(at);
    const shown = (await call('GET', `/uptime/monitors/${id}`)).json();
    expect(shown.lastCheck).toMatchObject({ at, ok: true, status: 200, ms: 120 });
    // Asked once, answered: no second trial, none tried again, and a late copy is dropped.
    expect((await prober(c, 'GET', '/uptime/work')).json().trials).toEqual([]);
    expect(later).toEqual([]);
    expect(
      (await results(c, [{ id: trialId, at_ms: at, ok: false, error_kind: 'timeout' }])).json(),
    ).toEqual({ taken: 0, dropped: 1 });
    expect((await stateOf(c, id)).state).toBe('up');
  });

  it('a failed first check is tried again 30 s later, up to down_after times; then it is down', async () => {
    const later: { ms: number; run: () => Promise<void> }[] = [];
    const { c, add } = await cloud(undefined, (ms, run) => later.push({ ms, run }));
    const id = await add('down.example.org');
    const trial = async () => {
      const list = (await prober(c, 'GET', '/uptime/work')).json().trials as { id: string }[];
      expect(list).toHaveLength(1);
      return list[0]!.id;
    };
    const fail = (trialId: string, at: number) => ({
      id: trialId,
      at_ms: at,
      ok: false,
      error_kind: 'connect',
      error: 'connection refused',
    });
    const t0 = Date.now() - 120_000;
    // The prober's network was down: it doesn't count, and it is asked again.
    await results(c, [fail(await trial(), t0 - 30_000)], false);
    expect((await stateOf(c, id)).state).toBe('waiting');
    expect(later.map((l) => l.ms)).toEqual([30_000]);
    await later.shift()!.run();
    await results(c, [fail(await trial(), t0)]);
    expect((await stateOf(c, id)).state).toBe('waiting');
    expect(later.map((l) => l.ms)).toEqual([30_000]);
    await later.shift()!.run();
    await results(c, [fail(await trial(), t0 + 30_000)]);
    const down = await stateOf(c, id);
    expect(down).toMatchObject({ state: 'down', state_error_kind: 'connect' });
    expect(down.state_since.getTime()).toBe(t0);
    // Down: nothing more to try; its checks go on at its place in the interval.
    expect(later).toEqual([]);
    // The prober's gaps belong to no org: none left for the tests after this one.
    await c.db.deleteFrom('uptime_prober_gaps').execute();
  });

  it('no first check again once the monitor is paused or checked, nor past down_after + 1 tries', async () => {
    const later: { ms: number; run: () => Promise<void> }[] = [];
    const { c, call, add } = await cloud(undefined, (ms, run) => later.push({ ms, run }));
    const trials = async () =>
      (await prober(c, 'GET', '/uptime/work')).json().trials as { id: string }[];
    const failed = (trialId: string, networkOk = true) =>
      results(c, [{ id: trialId, at_ms: Date.now(), ok: false, error_kind: 'timeout' }], networkOk);
    // Paused before the next try: none asked.
    const a = await add('shop.example.org');
    await failed((await trials())[0]!.id);
    await call('POST', `/uptime/monitors/${a}/pause`);
    await later.shift()!.run();
    expect(await trials()).toEqual([]);
    // Checked at its place in the interval before the next try: none asked.
    const b = await add('api.example.org');
    await failed((await trials())[0]!.id);
    await results(c, [{ id: b, at_ms: Date.now(), ok: true, status: 200, total_ms: 90 }]);
    expect((await stateOf(c, b)).state).toBe('up');
    await later.shift()!.run();
    expect(await trials()).toEqual([]);
    // The prober's network down at every try: three tries for down_after 2, then none.
    const d = await add('www.example.org');
    for (let i = 0; i < 3; i++) {
      const list = await trials();
      expect(list).toHaveLength(1);
      await failed(list[0]!.id, false);
      if (i < 2) await later.shift()!.run();
    }
    expect(later).toEqual([]);
    expect((await stateOf(c, d)).state).toBe('waiting');
    // The prober's gaps belong to no org: none left for the tests after this one.
    await c.db.deleteFrom('uptime_prober_gaps').execute();
  });

  it('a prober that lost its own network calls nothing down, and its time counts as unchecked', async () => {
    const { c, call, add } = await cloud();
    const id = await add('shop.example.org');
    const t0 = Date.now() - 600_000;
    await results(c, [{ id, at_ms: t0, ok: true, status: 200, total_ms: 90 }]);
    const fails = [1, 2, 3, 4].map((i) => ({
      id,
      at_ms: t0 + i * 30_000,
      ok: false,
      error_kind: 'timeout',
      error: 'timed out',
    }));
    const r = await results(c, fails, false);
    expect(r.statusCode).toBe(200);
    expect((await stateOf(c, id)).state).toBe('up');
    expect(await c.db.selectFrom('uptime_incidents').selectAll().execute()).toEqual([]);
    const gaps = await c.db.selectFrom('uptime_prober_gaps').selectAll().execute();
    expect(gaps).toMatchObject([{ reason: 'network', ended_at: null }]);
    const list = (await call('GET', '/uptime/monitors')).json();
    expect(list.cloudChecks).toMatchObject({ ok: false, reason: 'network' });
    expect(list.monitors[0].state).toBe('not_checked');
    // Back: the gap closes and checks count again.
    await results(c, [{ id, at_ms: Date.now(), ok: true, status: 200, total_ms: 80 }]);
    const closed = await c.db.selectFrom('uptime_prober_gaps').selectAll().execute();
    expect(closed[0]!.ended_at).not.toBeNull();
    expect((await call('GET', '/uptime/monitors')).json().monitors[0].state).toBe('up');
  });

  it("takes a check only from the monitor's own checker", async () => {
    const { c, call, orgId, add } = await cloud();
    await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    const cloudId = await add('shop.example.org');
    const mk = async (name: string) => {
      const r = await call('POST', '/clusters', { name, kind: 'kubernetes' });
      return { id: r.json().cluster.id as string, token: r.json().token.value as string };
    };
    const prod = await mk('prod');
    const stage = await mk('stage');
    await c.db
      .insertInto('integration_collectors')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: prod.id,
        host: '',
        mode: 'kubernetes',
        version: '1.15.0',
        last_seen_at: new Date(),
      })
      .execute();
    const agentId = await add('http://api.shop.svc:8080/health', {
      checker: { kind: 'agent', clusterId: prod.id, host: '' },
    });
    const at = Date.now() - 60_000;
    const check = (id: string) => ({ id, at_ms: at, ok: true, status: 200, total_ms: 10 });
    // The prober can't report the agent's monitor.
    expect((await results(c, [check(agentId), check(cloudId)])).json()).toEqual({
      taken: 1,
      dropped: 1,
    });
    const collector = (token: string, list: object[], host = '') =>
      c.app.inject({
        method: 'POST',
        url: '/ingest/v1/uptime/results',
        headers: { authorization: `Bearer ${token}` },
        payload: { host, results: list },
      });
    // Another cluster's collector, or the right one for a Cloud monitor: dropped.
    expect((await collector(stage.token, [check(agentId)])).json()).toEqual({
      taken: 0,
      dropped: 1,
    });
    expect((await collector(prod.token, [check(cloudId)])).json()).toEqual({
      taken: 0,
      dropped: 1,
    });
    expect((await collector(prod.token, [check(agentId)], 'other-host')).json()).toEqual({
      taken: 0,
      dropped: 1,
    });
    expect((await collector(prod.token, [check(agentId)])).json()).toEqual({
      taken: 1,
      dropped: 0,
    });
    // Unknown ids: dropped, without an error.
    expect((await collector(prod.token, [check(newId()), check('nonsense')])).json()).toEqual({
      taken: 0,
      dropped: 2,
    });
    // The collector's configuration carries its monitors.
    const config = await c.app.inject({
      method: 'GET',
      url: '/ingest/v1/integrations/config',
      headers: { authorization: `Bearer ${prod.token}` },
    });
    expect(config.statusCode).toBe(200);
    expect(config.json().modules.uptime.monitors).toEqual([
      expect.objectContaining({ id: agentId, target: 'http://api.shop.svc:8080/health' }),
    ]);
    // Its first check went to this collector only, as a trial (ADR-311).
    const firstTrials = config.json().modules.uptime.trials as { id: string; target: string }[];
    expect(firstTrials).toEqual([
      expect.objectContaining({ target: 'http://api.shop.svc:8080/health' }),
    ]);
    const other = await c.app.inject({
      method: 'GET',
      url: '/ingest/v1/integrations/config',
      headers: { authorization: `Bearer ${stage.token}` },
    });
    expect(other.json().modules?.uptime).toBeUndefined();
  });

  it("writes checks to VictoriaMetrics under the org's own id, and reads them back", async () => {
    const { c, call, orgId, add } = await cloud();
    const id = await add('shop.example.org');
    const now = Date.now();
    await results(c, [
      // 390 s apart: always in different 5-minute buckets.
      {
        id,
        at_ms: now - 450_000,
        ok: true,
        status: 200,
        total_ms: 140,
        dns_ms: 5,
        connect_ms: 20,
        tls_ms: 40,
        first_byte_ms: 70,
      },
      { id, at_ms: now - 60_000, ok: false, error_kind: 'timeout', error: 'timed out' },
    ]);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    const q = async (expr: string) => {
      const u = new URL(`${TEST_VM_URL}/api/v1/query`);
      u.searchParams.set('query', expr);
      return (
        (await (await fetch(u)).json()) as {
          data: { result: { metric: Record<string, string>; value: [number, string] }[] };
        }
      ).data.result;
    };
    const up = await q(`last_over_time(watchlog_uptime_up{monitor_id="${id}"}[10m])`);
    expect(up).toHaveLength(1);
    expect(up[0]!.metric.cluster_id).toBe(orgId);
    expect(up[0]!.value[1]).toBe('0');
    // The response time leaves the checker's lookup out (ADR-305); the whole time stays.
    const ms = await q(
      `max_over_time(watchlog_uptime_response_no_dns_ms{monitor_id="${id}"}[10m])`,
    );
    expect(ms[0]!.value[1]).toBe('135');
    const total = await q(`max_over_time(watchlog_uptime_response_ms{monitor_id="${id}"}[10m])`);
    expect(total[0]!.value[1]).toBe('140');
    const phases = await q(
      `count(last_over_time(watchlog_uptime_phase_ms{monitor_id="${id}"}[10m])) by (phase)`,
    );
    expect(phases.map((p) => p.metric.phase).sort()).toEqual([
      'connect',
      'dns',
      'first_byte',
      'tls',
    ]);
    // The API's chart: the failed check is a gap (null), not a zero.
    const res = await call('GET', `/uptime/monitors/${id}/checks?minutes=10`);
    expect(res.statusCode, res.body).toBe(200);
    const chart = res.json();
    const values = chart.points.map(([, v]: [number, number | null]) => v);
    expect(values).toContain(135);
    expect(values.filter((v: number | null) => v === 0)).toEqual([]);
    // The lookup on its own line, on the same steps.
    expect(chart.dns).toHaveLength(chart.points.length);
    expect(chart.dns.map(([, v]: [number, number | null]) => v)).toContain(5);
  });
});
