// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// "Has this happened before?" (Pro): the cause key, the writer that copies resolved alerts'
// likely causes into cause_history (run with an injected clock, never a timer), and
// GET /api/v1/cause-history through the real app: Pro gets the causes, Cloud Free only the
// count, self-hosted without `pro` the feature gate's 404, for a Kubernetes cluster and a
// server fleet alike.
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../../../backend/src/config.js';
import type { Database } from '../../../backend/src/db/index.js';
import { eeHost } from '../../../backend/src/ee.js';
import { newId } from '../../../backend/src/lib/ids.js';
import { createSession } from '../../../backend/src/modules/auth/sessions.js';
import { insertCluster } from '../../../backend/src/modules/clusters/service.js';
import {
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from '../../../backend/test/helpers.js';
import { cloudWorld } from '../../../backend/test/isolation/cloud.js';
import { DAY, licenseKey, TEST_KEYS } from '../../../backend/test/license-keys.js';
import { causeKey, readLikely } from '../src/cause-history/key.js';
import { BATCH, runCauseHistory, type WriterState } from '../src/cause-history/writer.js';

const MIN = 60_000;
// The real clock, rounded: sessions and licences read it too.
const NOW = Math.floor(Date.now() / MIN) * MIN;

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

// ------------------------------------------------------------------------------- seeds

/** A likely cause as the alert-worker stores it (causes/likely.ts). */
function likely(rule: string, facts: Record<string, string | number>, subject: string) {
  return {
    rule,
    code: rule,
    facts: { ...facts, extra: 1 },
    since: null,
    headline: { code: rule, facts },
    subject,
  };
}
const OOM = (pod: string) =>
  likely('oom_limit', { name: 'zzcheckout', limit: '256Mi' }, `pod:shop/zzcheckout-${pod}`);
const REFUSED = likely(
  'connection_refused',
  { name: 'zzorders', target: 'zzpostgres', port: 5432 },
  'container:web-1/zzorders',
);
const DNS = likely('dns_nxdomain', { name: 'zzmailer', host: 'smtp.example' }, 'pod:x/zzmailer');

async function org(db: Database, name = 'Other'): Promise<string> {
  const id = newId();
  await db
    .insertInto('orgs')
    .values({ id, name, slug: `org-${id.slice(-8)}`, plan: 'community' })
    .execute();
  return id;
}

async function rule(db: Database, orgId: string): Promise<string> {
  const id = newId();
  await db
    .insertInto('alert_rules')
    .values({
      id,
      org_id: orgId,
      name: 'r',
      type: 'default',
      rule_key: `k-${id}`,
      default_key: `k-${id}`,
      severity: 'warning',
    })
    .execute();
  return id;
}

interface AlertSeed {
  state: 'firing' | 'resolved';
  cause: unknown;
  /** Minutes before NOW. */
  startedAgo: number;
  resolvedAgo?: number;
  labels?: Record<string, string>;
}

async function alert(
  db: Database,
  orgId: string,
  clusterId: string,
  ruleId: string,
  a: AlertSeed,
): Promise<string> {
  const id = newId();
  await db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: `fp-${id}`,
      state: a.state,
      severity: 'warning',
      labels: JSON.stringify(a.labels ?? {}),
      details: JSON.stringify({}),
      started_at: new Date(NOW - a.startedAgo * MIN),
      fired_at: new Date(NOW - a.startedAgo * MIN),
      resolved_at: a.resolvedAgo === undefined ? null : new Date(NOW - a.resolvedAgo * MIN),
      cause: a.cause === null ? null : JSON.stringify(a.cause),
    })
    .execute();
  return id;
}

const resolvedDaysAgo = (cause: unknown, days: number, labels?: Record<string, string>) => ({
  state: 'resolved' as const,
  cause: { state: 'likely', ms: 40, likely: cause },
  startedAgo: days * 1440 + 30,
  resolvedAgo: days * 1440,
  ...(labels ? { labels } : {}),
});

/** A host as the alert-worker builds it, on the test database, with a stub licence. */
function hostFor(
  db: Database,
  config: { edition: 'community' | 'cloud'; demoMode: boolean },
  features: string[] | null = null,
) {
  const check = features
    ? {
        state: 'valid',
        reason: '',
        payload: {
          v: 1,
          id: 'test',
          customer: 'Acme',
          edition: 'enterprise',
          units: 10,
          features,
          issuedAt: new Date(NOW - 30 * DAY).toISOString(),
          expiresAt: new Date(NOW + 300 * DAY).toISOString(),
        },
        graceEndsAt: null,
      }
    : null;
  return eeHost(
    config,
    { current: async () => ({ check }) } as never,
    null,
    { info: () => {}, warn: () => {}, error: () => {} },
    {
      db,
      systemDb: db,
      secretKey: Buffer.alloc(32, 7),
      victoria: null,
      notifier: null,
      eventsRetentionDays: 15,
      now: () => NOW,
    },
  );
}
const CLOUD_HOST = { edition: 'cloud', demoMode: false } as const;

async function history(db: Database) {
  return (await db
    .selectFrom('cause_history' as never)
    .selectAll()
    .orderBy('resolved_at' as never)
    .execute()) as unknown as {
    alert_id: string;
    org_id: string;
    cluster_id: string;
    rule: string;
    code: string;
    cause_key: string;
    subject: string;
    name: string;
    headline: unknown;
    facts: unknown;
    started_at: Date;
    resolved_at: Date;
  }[];
}

// ------------------------------------------------------------------------------- the key

describe('the cause key', () => {
  it('is rule|name|target, the same for every pod of a workload', () => {
    const a = readLikely(OOM('7d9f-abc'))!;
    const b = readLikely(OOM('5c2e-xyz'))!;
    expect(causeKey(a)).toEqual({ key: 'oom_limit|zzcheckout|', name: 'zzcheckout' });
    expect(causeKey(b).key).toBe(causeKey(a).key);
    expect(causeKey(readLikely(REFUSED)!)).toEqual({
      key: 'connection_refused|zzorders|zzpostgres',
      name: 'zzorders',
    });
  });

  it("falls back on the alert's object when the headline names none", () => {
    const l = readLikely({
      rule: 'cpu_throttled',
      code: 'cpu_throttled',
      facts: {},
      headline: { code: 'cpu_throttled', facts: { pct: 40 } },
      subject: 'workload:shop/Deployment/api',
    })!;
    expect(causeKey(l, { namespace: 'shop', workload: 'api', pod: 'api-1' })).toEqual({
      key: 'cpu_throttled|api|',
      name: 'api',
    });
    expect(causeKey(l, { node: 'web-1', unit: 'nginx.service' }).name).toBe('nginx.service');
    expect(causeKey(l).key).toBe('cpu_throttled||');
  });

  it('names a pod by its workload, so every rollout of it is one cause (ADR-287)', () => {
    const pod = (name: string) =>
      readLikely(likely('oom_limit', { name, limit: '256Mi' }, `pod:shop/${name}`))!;
    const labels = (name: string) => ({ namespace: 'shop', workload: 'payments', pod: name });
    const a = causeKey(pod('payments-5db46d547d-wmdc7'), labels('payments-5db46d547d-wmdc7'));
    const b = causeKey(pod('payments-7f9c8b6d4-x2k9q'), labels('payments-7f9c8b6d4-x2k9q'));
    expect(a).toEqual({ key: 'oom_limit|payments|', name: 'payments' });
    expect(b.key).toBe(a.key);
    // A name that isn't the alert's pod (a container, a service, the workload itself) stays.
    expect(causeKey(pod('sidecar'), labels('payments-5db46d547d-wmdc7')).name).toBe('sidecar');
    expect(causeKey(pod('payments-1'), { pod: 'payments-1' }).name).toBe('payments-1');
  });

  it('re-keys the rows kept by a pod name, where their alert names its workload', async () => {
    ctx = await createTestContext();
    const db = ctx.db;
    const a = await org(db, 'A');
    const k = await insertCluster(db, a, 'prod', 'kubernetes');
    const r = await rule(db, a);
    const podName = 'payments-5db46d547d-wmdc7';
    const kept = await alert(
      db,
      a,
      k.id,
      r,
      resolvedDaysAgo(likely('oom_limit', { name: podName }, `pod:shop/${podName}`), 2, {
        namespace: 'shop',
        workload: 'payments',
        pod: podName,
      }),
    );
    const row = (alertId: string, name: string, target = '') => ({
      alert_id: alertId,
      org_id: a,
      cluster_id: k.id,
      rule: 'connection_refused',
      code: 'connection_refused',
      cause_key: `connection_refused|${name}|${target}`,
      subject: `pod:shop/${name}`,
      name,
      headline: JSON.stringify({ code: 'connection_refused', facts: { name, target } }),
      facts: '{}',
      started_at: new Date(NOW - 3 * DAY),
      resolved_at: new Date(NOW - 2 * DAY),
    });
    await db
      .insertInto('cause_history' as never)
      .values([row(kept, podName, 'api'), row(newId(), 'gone-7d9f8c-abcde')] as never)
      .execute();
    const up = readFileSync(
      new URL('../migrations/1798600000000_cause-history-workloads.sql', import.meta.url),
      'utf8',
    ).split('-- Down Migration')[0]!;
    await sql.raw(up).execute(db);
    const rows = await history(db);
    expect(rows.find((x) => x.alert_id === kept)).toMatchObject({
      name: 'payments',
      cause_key: 'connection_refused|payments|api',
    });
    // Its alert is gone: the row keeps its key until it ages out.
    expect(rows.find((x) => x.alert_id !== kept)!.cause_key).toBe(
      'connection_refused|gone-7d9f8c-abcde|',
    );
  });

  it('reads a stored cause defensively', () => {
    expect(readLikely(null)).toBeNull();
    expect(readLikely({ rule: 'x', code: 'x' })).toBeNull();
    expect(readLikely({ rule: '', code: 'x', headline: { code: 'x', facts: {} } })).toBeNull();
    expect(
      readLikely({ rule: 'x', code: 'x', headline: { code: 'x', facts: { a: true, b: [1] } } }),
    ).toEqual({
      rule: 'x',
      code: 'x',
      facts: {},
      headline: { code: 'x', facts: { a: 'true', b: '[1]' } },
      subject: '',
    });
  });
});

// ------------------------------------------------------------------------------- the writer

describe('the writer', () => {
  it('copies resolved likely causes once, of every org, and prunes after 30 days', async () => {
    ctx = await createTestContext();
    const db = ctx.db;
    const a = await org(db, 'A');
    const b = await org(db, 'B');
    const ka = await insertCluster(db, a, 'prod', 'kubernetes');
    const sb = await insertCluster(db, b, 'fleet', 'server');
    const ra = await rule(db, a);
    const rb = await rule(db, b);
    const copied = await alert(db, a, ka.id, ra, resolvedDaysAgo(OOM('1'), 2, { pod: 'p1' }));
    // Resolved with no likely cause, with none worked out, too old, still firing: not copied.
    await alert(db, a, ka.id, ra, {
      state: 'resolved',
      cause: { state: 'possible', ms: 20 },
      startedAgo: 100,
      resolvedAgo: 90,
    });
    await alert(db, a, ka.id, ra, {
      state: 'resolved',
      cause: null,
      startedAgo: 100,
      resolvedAgo: 90,
    });
    await alert(db, a, ka.id, ra, resolvedDaysAgo(OOM('old'), 31));
    await alert(db, a, ka.id, ra, {
      state: 'firing',
      cause: { state: 'likely', ms: 30, likely: OOM('now') },
      startedAgo: 10,
    });
    const other = await alert(db, b, sb.id, rb, resolvedDaysAgo(REFUSED, 3));

    const host = hostFor(db, CLOUD_HOST);
    const state: WriterState = { lastPrune: null };
    expect(await runCauseHistory(host, state, NOW)).toEqual({ copied: 2, pruned: 0 });
    const rows = await history(db);
    expect(rows.map((r) => [r.alert_id, r.org_id, r.cluster_id])).toEqual([
      [other, b, sb.id],
      [copied, a, ka.id],
    ]);
    expect(rows[1]).toMatchObject({
      rule: 'oom_limit',
      code: 'oom_limit',
      cause_key: 'oom_limit|zzcheckout|',
      name: 'zzcheckout',
      subject: 'pod:shop/zzcheckout-1',
      headline: { code: 'oom_limit', facts: { name: 'zzcheckout', limit: '256Mi' } },
      facts: { name: 'zzcheckout', limit: '256Mi', extra: 1 },
    });
    expect(rows[1]!.started_at.getTime()).toBe(NOW - (2 * 1440 + 30) * MIN);
    expect(rows[1]!.resolved_at.getTime()).toBe(NOW - 2 * 1440 * MIN);

    // Idempotent: a second run copies nothing new.
    expect(await runCauseHistory(host, state, NOW + MIN)).toEqual({ copied: 0, pruned: 0 });
    expect(await history(db)).toHaveLength(2);

    // A rejoin (ADR-268) reopened the copied alert, and it resolved again later: still one
    // row, with the later end.
    await db
      .updateTable('alert_states')
      .set({ resolved_at: new Date(NOW - 5 * MIN) })
      .where('id', '=', copied)
      .execute();
    expect((await runCauseHistory(host, state, NOW + 2 * MIN)).copied).toBe(1);
    const again = await history(db);
    expect(again).toHaveLength(2);
    expect(again.find((r) => r.alert_id === copied)!.resolved_at.getTime()).toBe(NOW - 5 * MIN);

    // Pruning: rows resolved more than 30 days before, once an hour. 27 days and 30 minutes
    // on, B's row (resolved 3 days before NOW) is past the 30 days; A's (5 minutes) isn't.
    const later = NOW + 27 * DAY + 30 * MIN;
    state.lastPrune = later - 10 * MIN;
    expect(await runCauseHistory(host, state, later)).toEqual({ copied: 0, pruned: 0 });
    expect(await history(db)).toHaveLength(2);
    expect(await runCauseHistory(host, state, later + 50 * MIN)).toEqual({ copied: 0, pruned: 1 });
    expect((await history(db)).map((r) => r.alert_id)).toEqual([copied]);
  });

  it('backfills more than one batch in a run', async () => {
    ctx = await createTestContext();
    const db = ctx.db;
    const a = await org(db);
    const k = await insertCluster(db, a, 'prod', 'kubernetes');
    const r = await rule(db, a);
    const n = BATCH + 20;
    await db
      .insertInto('alert_states')
      .values(
        Array.from({ length: n }, (_, i) => ({
          id: newId(),
          org_id: a,
          rule_id: r,
          cluster_id: k.id,
          fingerprint: `fp-${i}`,
          state: 'resolved',
          severity: 'warning',
          labels: JSON.stringify({}),
          details: JSON.stringify({}),
          started_at: new Date(NOW - (i + 60) * MIN),
          resolved_at: new Date(NOW - (i + 30) * MIN),
          cause: JSON.stringify({ state: 'likely', ms: 1, likely: OOM(String(i)) }),
        })),
      )
      .execute();
    const state: WriterState = { lastPrune: null };
    expect((await runCauseHistory(hostFor(db, CLOUD_HOST), state, NOW)).copied).toBe(n);
    expect(await history(db)).toHaveLength(n);
  });

  it('reads only what resolved since its last complete run, less 10 minutes', async () => {
    ctx = await createTestContext();
    const db = ctx.db;
    const a = await org(db);
    const k = await insertCluster(db, a, 'prod', 'kubernetes');
    const r = await rule(db, a);
    const host = hostFor(db, CLOUD_HOST);
    const state: WriterState = { lastPrune: null };
    expect(await runCauseHistory(host, state, NOW)).toEqual({ copied: 0, pruned: 0 });
    expect(state.copiedTo).toBe(NOW);
    // Committed late, resolved 8 minutes before the last run: still read.
    await alert(db, a, k.id, r, { ...resolvedDaysAgo(DNS, 0), resolvedAgo: 8 });
    // Resolved two days before it: the last run has read that stretch already.
    await alert(db, a, k.id, r, resolvedDaysAgo(DNS, 2));
    expect((await runCauseHistory(host, state, NOW + MIN)).copied).toBe(1);
    // A new process starts from the 30 days again.
    expect((await runCauseHistory(host, { lastPrune: null }, NOW + 2 * MIN)).copied).toBe(1);
    expect(await history(db)).toHaveLength(2);
  });

  it('writes only where someone can read it: Cloud, the demo, a licence with pro', async () => {
    ctx = await createTestContext();
    const db = ctx.db;
    const a = await org(db);
    const k = await insertCluster(db, a, 'prod', 'kubernetes');
    const r = await rule(db, a);
    await alert(db, a, k.id, r, resolvedDaysAgo(DNS, 1));
    const community = { edition: 'community', demoMode: false } as const;
    const run = (h: ReturnType<typeof hostFor>) => runCauseHistory(h, { lastPrune: null }, NOW);

    expect((await run(hostFor(db, community))).copied).toBe(0);
    expect((await run(hostFor(db, community, ['network']))).copied).toBe(0);
    expect(await history(db)).toEqual([]);
    expect((await run(hostFor(db, community, ['pro']))).copied).toBe(1);
    await db.deleteFrom('cause_history' as never).execute();
    expect((await run(hostFor(db, { edition: 'community', demoMode: true }))).copied).toBe(1);
    await db.deleteFrom('cause_history' as never).execute();
    expect((await run(hostFor(db, CLOUD_HOST))).copied).toBe(1);
  });
});

// ------------------------------------------------------------------------------- the route

const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  accounts: { turnstile: {}, supportEmail: 'support@watchlog.io', sampleUrl: 'https://x' },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;

async function signup(c: TestContext) {
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    payload: { email: `owner-${newId()}@acme.example`, password: 'a long enough password' },
  });
  expect(res.statusCode, res.body).toBe(201);
  const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
  const me = await c.app.inject({
    method: 'GET',
    url: '/api/v1/me',
    cookies: { wl_session: cookie },
  });
  return { cookie, orgId: me.json().user.org.id as string };
}

/**
 * The same story in a Kubernetes cluster and a server fleet: the OOM came back three times
 * in the cluster (the third firing now, on another pod), a DNS failure happened once; the
 * fleet's refused connection came back twice. Written by the writer, as in production.
 */
async function story(db: Database, orgId: string) {
  const k8s = await insertCluster(db, orgId, 'prod', 'kubernetes');
  const fleet = await insertCluster(db, orgId, 'web-fleet', 'server');
  const r = await rule(db, orgId);
  await alert(db, orgId, k8s.id, r, resolvedDaysAgo(OOM('a1'), 20, { pod: 'zzcheckout-a1' }));
  await alert(db, orgId, k8s.id, r, resolvedDaysAgo(OOM('b2'), 4, { pod: 'zzcheckout-b2' }));
  await alert(db, orgId, k8s.id, r, resolvedDaysAgo(DNS, 2));
  // Too old for the 30 days: not counted.
  await alert(db, orgId, k8s.id, r, resolvedDaysAgo(OOM('z9'), 40));
  await alert(db, orgId, k8s.id, r, {
    state: 'firing',
    cause: { state: 'likely', ms: 50, likely: OOM('c3') },
    startedAgo: 15,
    labels: { pod: 'zzcheckout-c3' },
  });
  await alert(db, orgId, fleet.id, r, resolvedDaysAgo(REFUSED, 6, { container: 'zzorders' }));
  await alert(db, orgId, fleet.id, r, resolvedDaysAgo(REFUSED, 1, { container: 'zzorders' }));
  await runCauseHistory(hostFor(db, CLOUD_HOST), { lastPrune: null }, NOW);
  return { k8s: k8s.id, fleet: fleet.id };
}

const get = (c: Pick<TestContext, 'app'>, cluster: string | null, cookie?: string) =>
  c.app.inject({
    method: 'GET',
    url: '/api/v1/cause-history',
    query: cluster === null ? {} : { cluster },
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
  });

const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN).toISOString();

describe('GET /api/v1/cause-history', () => {
  it('Pro (a licence with pro): the causes that came back, per cluster or fleet', async () => {
    ctx = await createTestContext(
      { license: { key: licenseKey(NOW, { features: ['pro'] }) } } as Partial<Config>,
      { licenseTest: { trusted: [TEST_KEYS.x], now: () => NOW }, now: () => NOW },
    );
    const cookie = await setupAdmin(ctx.app);
    const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
    const { k8s, fleet } = await story(ctx.db, orgId);

    const res = await get(ctx, k8s, cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ access: 'pro', days: 30, recurring: 1 });
    const checkout = body.causes.find((c: { name: string }) => c.name === 'zzcheckout');
    expect(checkout).toMatchObject({
      key: 'oom_limit|zzcheckout|',
      rule: 'oom_limit',
      code: 'oom_limit',
      facts: { name: 'zzcheckout', limit: '256Mi', extra: 1 },
      headline: { code: 'oom_limit', facts: { name: 'zzcheckout', limit: '256Mi' } },
      // The newest occurrence's: the one firing now.
      subject: 'pod:shop/zzcheckout-c3',
      count: 3,
      lastAt: iso(15),
      solvedAt: null,
      open: true,
      clusterId: k8s,
    });
    // One block per day: 20 days ago, 4 days ago and today.
    expect(checkout.days).toHaveLength(30);
    expect(checkout.days.flatMap((n: number, i: number) => (n ? [[i, n]] : []))).toEqual([
      [9, 1],
      [25, 1],
      [29, 1],
    ]);
    expect(checkout.openAlertIds).toEqual([checkout.alertId]);
    // Every cause is listed, one that happened once too; most frequent first.
    const counts = body.causes.map((c: { count: number }) => c.count);
    expect(counts).toEqual([...counts].sort((x: number, y: number) => y - x));
    expect(counts.filter((n: number) => n >= 2)).toHaveLength(1);

    const f = (await get(ctx, fleet, cookie)).json();
    expect(f).toMatchObject({ access: 'pro', recurring: 1 });
    expect(f.causes[0]).toMatchObject({
      key: 'connection_refused|zzorders|zzpostgres',
      name: 'zzorders',
      count: 2,
      open: false,
      openAlertIds: [],
      solvedAt: expect.any(String),
      clusterId: fleet,
      lastAt: iso(1440 + 30),
      headline: { code: 'connection_refused', facts: { port: 5432, target: 'zzpostgres' } },
    });
    // Neither sees the other's causes.
    expect(res.body).not.toContain('zzorders');
    expect(JSON.stringify(f)).not.toContain('zzcheckout');

    // Without a cluster: both, each with its own (the Everything scope).
    const every = (await get(ctx, null, cookie)).json();
    expect(every.recurring).toBe(2);
    expect(new Set(every.causes.map((c: { clusterId: string }) => c.clusterId))).toEqual(
      new Set([k8s, fleet]),
    );

    // Another org's cluster, an unknown one, a bad id, signed out.
    const other = await org(ctx.db);
    const theirs = await insertCluster(ctx.db, other, 'theirs', 'kubernetes');
    for (const id of [theirs.id, newId()]) {
      const r = await get(ctx, id, cookie);
      expect(r.statusCode).toBe(404);
      expect(r.json()).toMatchObject({ status: 404, detail: 'Cluster not found' });
    }
    expect((await get(ctx, 'not-a-uuid', cookie)).statusCode).toBe(400);
    expect((await get(ctx, k8s)).statusCode).toBe(401);
  });

  it('counts alerts of one cause that overlap in time once (ADR-337)', async () => {
    ctx = await createTestContext(
      { license: { key: licenseKey(NOW, { features: ['pro'] }) } } as Partial<Config>,
      { licenseTest: { trusted: [TEST_KEYS.x], now: () => NOW }, now: () => NOW },
    );
    const cookie = await setupAdmin(ctx.app);
    const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
    const c = await insertCluster(ctx.db, orgId, 'pairs', 'kubernetes');
    const r = await rule(ctx.db, orgId);
    const cause = { state: 'likely', ms: 1, likely: OOM('a1') };
    const at = (startedAgo: number, resolvedAgo?: number) =>
      alert(ctx!.db, orgId, c.id, r, {
        state: resolvedAgo === undefined ? 'firing' : 'resolved',
        cause,
        startedAgo,
        ...(resolvedAgo === undefined ? {} : { resolvedAgo }),
      });
    // Three hours ago: a crash loop and its Deployment, one inside the other, and a third that
    // begins as they end. Two hours ago: one alone. Now: two, one of them already over.
    await at(180, 150);
    await at(175, 170);
    await at(150, 145);
    await at(120, 110);
    await at(20, 5);
    const open = await at(15);
    await runCauseHistory(
      hostFor(ctx.db, { edition: 'cloud', demoMode: false }),
      { lastPrune: null },
      NOW,
    );

    const [row] = (await get(ctx, c.id, cookie)).json().causes;
    expect(row).toMatchObject({ count: 3, open: true, solvedAt: null, alertId: open });
    expect(row.openAlertIds).toEqual([open]);
    expect(row.lastAt).toBe(iso(20));
    expect(row.days.reduce((n: number, d: number) => n + d, 0)).toBe(3);
  });

  it('self-hosted without pro: 404 as if absent; an ended licence: 403 license-ended', async () => {
    for (const [license, status] of [
      [null, 404],
      [{ key: licenseKey(NOW, { features: ['network'] }) }, 404],
      [
        {
          key: licenseKey(NOW, {
            features: ['pro'],
            issuedAt: new Date(NOW - 400 * DAY).toISOString(),
            expiresAt: new Date(NOW - 100 * DAY).toISOString(),
          }),
        },
        403,
      ],
    ] as const) {
      if (ctx) await closeTestContext(ctx);
      ctx = await createTestContext((license ? { license } : {}) as Partial<Config>, {
        licenseTest: { trusted: [TEST_KEYS.x], now: () => NOW },
        now: () => NOW,
      });
      const cookie = await setupAdmin(ctx.app);
      const orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
      const { k8s, fleet } = await story(ctx.db, orgId);
      for (const id of [k8s, fleet]) {
        const res = await get(ctx, id, cookie);
        expect(res.statusCode, res.body).toBe(status);
        expect(res.body).not.toContain('zz');
        if (status === 403) expect(res.json().type).toBe('urn:watchlog:problem:license-ended');
      }
    }
  });

  it('Cloud Free: only how many came back, nothing about them', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline, now: () => NOW });
    const { cookie, orgId } = await signup(ctx);
    const { k8s, fleet } = await story(ctx.db, orgId);
    for (const id of [k8s, fleet]) {
      const res = await get(ctx, id, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ access: 'locked', days: 30, recurring: 1 });
      // No row, name, rule or sentence in the raw answer.
      for (const s of ['causes', 'zz', 'oom', 'refused', 'headline', 'subject'])
        expect(res.body).not.toContain(s);
    }
    // Another org's cluster is still 404.
    const other = await org(ctx.db);
    const theirs = await insertCluster(ctx.db, other, 'theirs', 'server');
    expect((await get(ctx, theirs.id, cookie)).statusCode).toBe(404);
  });

  it('Cloud Pro: the causes', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline, now: () => NOW });
    const { cookie, orgId } = await signup(ctx);
    await ctx.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
    const { k8s, fleet } = await story(ctx.db, orgId);
    const k = (await get(ctx, k8s, cookie)).json();
    expect(k).toMatchObject({ access: 'pro', recurring: 1 });
    const often = (h: { causes: { key: string; count: number }[] }) =>
      h.causes.filter((c) => c.count > 1).map((c) => [c.key, c.count]);
    expect(often(k)).toEqual([['oom_limit|zzcheckout|', 3]]);
    const f = (await get(ctx, fleet, cookie)).json();
    expect(often(f)).toEqual([['connection_refused|zzorders|zzpostgres', 2]]);
  });
});

describe('Cloud under Row-Level Security (watchlog_app, as in production)', () => {
  it("A (Pro) gets its causes; B never A's cluster, and only its own count", async () => {
    const w = await cloudWorld();
    try {
      const orgOf = async (label: string) => {
        const orgId = newId();
        const userId = newId();
        await w.owner
          .insertInto('orgs')
          .values({ id: orgId, name: label, slug: label, plan: 'free' })
          .execute();
        await w.owner
          .insertInto('users')
          .values({ id: userId, email: `owner@${label}.test`, name: label, password_hash: 'x' })
          .execute();
        await w.owner
          .insertInto('memberships')
          .values({ id: newId(), org_id: orgId, user_id: userId, role: 'owner' })
          .execute();
        return { orgId, cookie: (await createSession(w.owner, userId)).token };
      };
      const A = await orgOf('zzalpha');
      const B = await orgOf('zzbeta');
      await w.app.entitlements!.put(A.orgId, { plan: 'pro', source: 'staff' });
      const a = await story(w.owner, A.orgId);
      const b = await story(w.owner, B.orgId);

      const mine = await get(w, a.k8s, A.cookie);
      expect(mine.statusCode, mine.body).toBe(200);
      expect(
        mine
          .json()
          .causes.filter((c: { count: number }) => c.count > 1)
          .map((c: { key: string; count: number; open: boolean }) => [c.key, c.count, c.open]),
      ).toEqual([['oom_limit|zzcheckout|', 3, true]]);
      expect((await get(w, a.fleet, A.cookie)).json().causes[0].count).toBe(2);
      for (const [cookie, cluster] of [
        [A.cookie, b.k8s],
        [B.cookie, a.k8s],
        [B.cookie, a.fleet],
      ] as const) {
        const r = await get(w, cluster, cookie);
        expect(r.statusCode).toBe(404);
        expect(r.body).not.toContain('zzcheckout');
      }
      for (const cluster of [b.k8s, b.fleet]) {
        const r = await get(w, cluster, B.cookie);
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json()).toEqual({ access: 'locked', days: 30, recurring: 1 });
      }
    } finally {
      await w.close();
    }
  });
});
