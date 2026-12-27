// SPDX-License-Identifier: AGPL-3.0-only
// The cause an alert had while it fired (ADR-313): the alert-worker keeps GET /causes's whole
// answer while the alert fires (the latest at least as sure as the kept one), a resolved alert
// is answered from it and never worked out again, a firing alert whose cause no longer shows
// keeps the surer answer with when it was recorded, and no org reads another's.
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import {
  KEEP_AFTER_MS,
  RECORD_FRESH_MS,
  RECORD_RECENT_MS,
  RECORD_STALE_MS,
  recordCauses,
  type WorkOut,
} from '../src/modules/alerts/likely-cause.js';
import { explain, type CausesAnswer } from '../src/modules/causes/engine.js';
import { CausesService } from '../src/modules/causes/likely.js';
import {
  keeps,
  sound,
  type AlertRecord,
  type RecordedCauses,
} from '../src/modules/causes/recorded.js';
import { NotFoundError, type ClusterRef } from '../src/modules/causes/resolve.js';
import { parseSubject } from '../src/modules/causes/subject.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { createOrgCluster, insertRule, silentLog } from './support/alerts.js';
import {
  BEFORE_SLICE_4,
  beforeSlice4,
  recording,
  replay,
  type RecordingName,
} from './support/causes.js';
import { kindCluster } from './support/mcp-fixtures.js';

async function answerOf(name: RecordingName): Promise<CausesAnswer> {
  const rec = recording(name);
  const reader = replay(rec, undefined, beforeSlice4(rec) ? BEFORE_SLICE_4 : undefined);
  return explain(reader, rec.cluster, parseSubject(rec.subject), { now: rec.now });
}

const as = (a: CausesAnswer, state: CausesAnswer['state'], code = a.headline.code) =>
  ({ ...a, state, headline: { ...a.headline, code } }) as CausesAnswer;

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

describe('a kept answer from before 1.28 (ADR-337)', () => {
  it('a release after the failure is no longer likely, and a later answer replaces it', async () => {
    const base = await answerOf('docker-rabbit-consumer-change');
    const change = (since: string): CausesAnswer => ({
      ...as(base, 'likely', 'bad_change'),
      symptomSince: '2026-12-08T21:29:29.000Z',
      causes: [{ ...base.causes[0]!, rule: 'bad_change', strength: 'likely', since }],
    });
    // invoices.service on the review servers: failed for 19 days, released today.
    const late = change('2026-12-27T05:15:10.000Z');
    expect(sound(late)).toMatchObject({ state: 'possible', headline: { code: 'possible' } });
    expect(sound(late)!.causes.map((c) => c.strength)).toEqual(['possible']);
    expect(keeps(as(base, 'possible'), late)).toBe(true);
    const before = change('2026-12-08T21:20:00.000Z');
    expect(sound(before)).toBe(before);
    expect(keeps(as(base, 'possible'), before)).toBe(false);
    expect(sound(null)).toBeNull();
  });
});

describe('CausesService.answer for an alert (ADR-313)', () => {
  const cluster: ClusterRef = { id: 'c1', name: 'prod', kind: 'kubernetes' };
  const subject = { kind: 'alert', id: 'a1' } as const;
  const nobody = { get: async () => ({}) } as never;
  const record = (over: Partial<AlertRecord>): AlertRecord => ({
    id: 'a1',
    clusterId: 'c1',
    state: 'firing',
    ruleName: 'Container OOMKilled',
    startedAt: '2026-12-20T07:00:00.000Z',
    firedAt: '2026-12-20T07:01:00.000Z',
    resolvedAt: null,
    answer: null,
    at: null,
    ...over,
  });
  const service = (rec: AlertRecord | null, live: () => Promise<CausesAnswer>) => {
    const asked: string[] = [];
    const recorded: RecordedCauses = { alert: async () => rec };
    const s = new CausesService({
      recorded,
      now: () => Date.parse('2026-12-20T08:00:00.000Z'),
      explainFn: (async () => {
        asked.push('live');
        return live();
      }) as unknown as typeof explain,
    });
    return { s, asked };
  };

  it('a resolved alert: the answer kept while it fired, never worked out again', async () => {
    const kept = await answerOf('kube-dependency-down');
    const { s, asked } = service(
      record({
        state: 'resolved',
        resolvedAt: '2026-12-20T07:20:00.000Z',
        answer: kept,
        at: '2026-12-20T07:12:00.000Z',
      }),
      async () => as(kept, 'none', 'none_found'),
    );
    const a = await s.answer(nobody, 'o1', cluster, subject);
    expect(asked).toEqual([]);
    expect(a.state).toBe(kept.state);
    expect(a.headline).toEqual(kept.headline);
    expect(a.resolvedAt).toBe('2026-12-20T07:20:00.000Z');
    expect(a.recorded).toEqual({ at: '2026-12-20T07:12:00.000Z', firing: false });
  });

  it('a resolved alert with nothing kept: one line that says so, nothing worked out', async () => {
    const { s, asked } = service(
      record({ state: 'resolved', resolvedAt: '2026-12-20T07:20:00.000Z' }),
      async () => {
        throw new Error('asked');
      },
    );
    const a = await s.answer(nobody, 'o1', cluster, subject);
    expect(asked).toEqual([]);
    expect(a).toMatchObject({
      state: 'none',
      headline: { code: 'none_not_recorded', facts: {} },
      causes: [],
      checks: [],
      resolvedAt: '2026-12-20T07:20:00.000Z',
      window: { to: '2026-12-20T07:20:00.000Z' },
      subject: { kind: 'alert', ref: 'a1', name: 'Container OOMKilled' },
      recorded: { at: null, firing: false },
    });
  });

  it('a firing alert whose cause no longer shows: the surer answer, with when it was kept', async () => {
    const kept = await answerOf('kube-dependency-down');
    expect(kept.state).toBe('likely');
    const rec = record({ answer: kept, at: '2026-12-20T07:30:00.000Z' });
    const weaker = service(rec, async () => as(kept, 'none', 'none_found'));
    const a = await weaker.s.answer(nobody, 'o1', cluster, subject);
    expect(weaker.asked).toEqual(['live']);
    expect(a.headline).toEqual(kept.headline);
    expect(a.resolvedAt).toBeNull();
    expect(a.recorded).toEqual({ at: '2026-12-20T07:30:00.000Z', firing: true });
    // As sure now as kept: the answer of now, with nothing marked.
    const same = service(rec, async () => as(kept, 'likely', 'oom_limit'));
    const b = await same.s.answer(nobody, 'o1', cluster, subject);
    expect(b.headline.code).toBe('oom_limit');
    expect(b.recorded).toBeUndefined();
    // Its object is gone (a pod replaced): the kept answer still says what it was.
    const gone = service(rec, async () => {
      throw new NotFoundError('Pod not found');
    });
    expect((await gone.s.answer(nobody, 'o1', cluster, subject)).recorded?.firing).toBe(true);
  });

  it('a firing alert with nothing kept yet, another cluster, or no record: worked out now', async () => {
    const kept = await answerOf('kube-dependency-down');
    for (const rec of [
      record({}),
      record({ clusterId: 'c2', state: 'resolved', answer: kept }),
      null,
    ]) {
      const { s, asked } = service(rec, async () => as(kept, 'possible', 'possible'));
      const a = await s.answer(nobody, 'o1', cluster, subject);
      expect(asked).toEqual(['live']);
      expect(a.headline.code).toBe('possible');
      expect(a.recorded).toBeUndefined();
    }
  });

  it("a list asked with `kept` (Vitals' replay, the alert detail) answers as GET /causes", async () => {
    const kept = await answerOf('kube-dependency-down');
    const job = { cluster, subject };
    const resolved = record({
      state: 'resolved',
      resolvedAt: '2026-12-20T07:20:00.000Z',
      answer: kept,
      at: '2026-12-20T07:12:00.000Z',
    });
    // Resolved: the kept answer, nothing worked out from today's data.
    const r = service(resolved, async () => as(kept, 'none', 'none_found'));
    const [a] = await r.s.answers(nobody, 'o1', [job], { kept: true });
    expect(r.asked).toEqual([]);
    expect(a?.headline).toEqual(kept.headline);
    expect(a?.resolvedAt).toBe('2026-12-20T07:20:00.000Z');
    // The summaries the alert detail's likelyCause comes from say the same.
    const [l] = await r.s.likely(nobody, 'o1', [job], { kept: true });
    expect(l?.headline).toEqual(kept.headline);
    // Resolved with nothing kept: the line that says so.
    const none = service(record({ state: 'resolved', resolvedAt: resolved.resolvedAt }), () => {
      throw new Error('asked');
    });
    const [n] = await none.s.answers(nobody, 'o1', [job], { kept: true });
    expect(none.asked).toEqual([]);
    expect(n?.headline.code).toBe('none_not_recorded');
    // Firing, its cause no longer showing: the surer kept answer, as the alert's page.
    const firing = service(record({ answer: kept, at: '2026-12-20T07:30:00.000Z' }), async () =>
      as(kept, 'none', 'none_found'),
    );
    const [f] = await firing.s.answers(nobody, 'o1', [job], { kept: true });
    expect(firing.asked).toEqual(['live']);
    expect(f?.headline).toEqual(kept.headline);
    // Without `kept` (the notifications, the alert-worker keeping it): always worked out now.
    const plain = service(resolved, async () => as(kept, 'none', 'none_found'));
    const [p] = await plain.s.answers(nobody, 'o1', [job]);
    expect(plain.asked).toEqual(['live']);
    expect(p?.headline.code).toBe('none_found');
  });
});

describe('recordCauses: the alert-worker keeps the cause while the alert fires (ADR-313)', () => {
  async function firingAlert(orgId: string, clusterId: string, firedAt: number, state = 'firing') {
    const id = newId();
    const ruleId = await insertRule(ctx!.db, orgId, { rule_key: `test.${id}` });
    await ctx!.db
      .insertInto('alert_states')
      .values({
        id,
        org_id: orgId,
        rule_id: ruleId,
        cluster_id: clusterId,
        fingerprint: `f-${id}`,
        state,
        severity: 'warning',
        labels: JSON.stringify({ namespace: 'shop', pod: 'worker-1' }),
        started_at: new Date(firedAt - 60_000),
        fired_at: new Date(firedAt),
        resolved_at: state === 'resolved' ? new Date(firedAt + 60_000) : null,
      })
      .execute();
    return id;
  }
  const row = (id: string) =>
    ctx!.db
      .selectFrom('alert_states')
      .select(['cause_seen', 'cause_seen_at', 'cause_asked_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  it('keeps the latest answer at least as sure, asks on its pace, leaves resolved alerts alone', async () => {
    ctx = await createTestContext();
    const likely = await answerOf('kube-dependency-down');
    const { orgId, clusterId } = await createOrgCluster(ctx.db);
    const fired = Date.parse('2026-12-20T07:00:00.000Z');
    const id = await firingAlert(orgId, clusterId, fired);
    const done = await firingAlert(orgId, clusterId, fired, 'resolved');
    let next: CausesAnswer | undefined = likely;
    const asked: string[] = [];
    const workOut: WorkOut = async (o, jobs) => {
      asked.push(...jobs.map((j) => `${o}:${(j.subject as { id: string }).id}`));
      return jobs.map(() => next);
    };

    // Too soon after it fired: its first message works the cause out.
    expect(await recordCauses(ctx.db, workOut, silentLog, fired + KEEP_AFTER_MS - 1_000)).toBe(0);
    let t = fired + KEEP_AFTER_MS;
    expect(await recordCauses(ctx.db, workOut, silentLog, t)).toBe(1);
    expect(asked).toEqual([`${orgId}:${id}`]);
    let r = await row(id);
    expect((r.cause_seen as unknown as CausesAnswer).headline).toEqual(likely.headline);
    expect(new Date(r.cause_seen_at!).getTime()).toBe(t);
    expect((await row(done)).cause_seen).toBeNull();

    // Asked again only after RECORD_FRESH_MS; a weaker answer leaves the kept one.
    expect(await recordCauses(ctx.db, workOut, silentLog, t + RECORD_FRESH_MS - 1_000)).toBe(0);
    next = as(likely, 'none', 'none_found');
    const later = t + RECORD_FRESH_MS;
    expect(await recordCauses(ctx.db, workOut, silentLog, later)).toBe(1);
    r = await row(id);
    expect((r.cause_seen as unknown as CausesAnswer).state).toBe('likely');
    expect(new Date(r.cause_seen_at!).getTime()).toBe(t);
    expect(new Date(r.cause_asked_at!).getTime()).toBe(later);

    // An answer as sure replaces it; no answer in time changes nothing but when it was asked.
    next = as(likely, 'likely', 'oom_limit');
    t = later + RECORD_FRESH_MS;
    await recordCauses(ctx.db, workOut, silentLog, t);
    r = await row(id);
    expect((r.cause_seen as unknown as CausesAnswer).headline.code).toBe('oom_limit');
    next = undefined;
    await recordCauses(ctx.db, workOut, silentLog, t + RECORD_FRESH_MS);
    expect((await row(id)).cause_seen).toEqual(r.cause_seen);

    // Firing longer than RECORD_RECENT_MS: hourly.
    const old = fired + RECORD_RECENT_MS + 60_000;
    asked.length = 0;
    await recordCauses(ctx.db, workOut, silentLog, old);
    const askedAt = new Date((await row(id)).cause_asked_at!).getTime();
    expect(await recordCauses(ctx.db, workOut, silentLog, askedAt + RECORD_FRESH_MS)).toBe(0);
    expect(await recordCauses(ctx.db, workOut, silentLog, askedAt + RECORD_STALE_MS)).toBe(1);
  });

  it('a failing ask never throws and keeps nothing', async () => {
    ctx = await createTestContext();
    const { orgId, clusterId } = await createOrgCluster(ctx.db);
    const fired = Date.parse('2026-12-20T07:00:00.000Z');
    const id = await firingAlert(orgId, clusterId, fired);
    const failing: WorkOut = async () => {
      throw new Error('down');
    };
    expect(await recordCauses(ctx.db, failing, silentLog, fired + KEEP_AFTER_MS)).toBe(1);
    const r = await row(id);
    expect(r.cause_seen).toBeNull();
    expect(r.cause_asked_at).not.toBeNull();
  });
});

describe('GET /causes for a resolved alert (ADR-313)', () => {
  async function seeded() {
    ctx = await createTestContext();
    const cookie = await setupAdmin(ctx.app);
    const kube = await kindCluster(ctx, cookie);
    const org = await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow();
    return { cookie, kube, orgId: org.id };
  }
  async function resolvedAlert(
    orgId: string,
    clusterId: string,
    seen: CausesAnswer | null,
  ): Promise<string> {
    const id = newId();
    const ruleId = await insertRule(ctx!.db, orgId, {
      rule_key: `test.${id}`,
      name: 'Container OOMKilled',
    });
    const at = new Date(Date.now() - 30 * 60_000);
    await ctx!.db
      .insertInto('alert_states')
      .values({
        id,
        org_id: orgId,
        rule_id: ruleId,
        cluster_id: clusterId,
        fingerprint: `f-${id}`,
        state: 'resolved',
        severity: 'warning',
        labels: JSON.stringify({ namespace: 'wl-test', pod: 'oom' }),
        started_at: at,
        fired_at: at,
        resolved_at: new Date(Date.now() - 60_000),
        cause_seen: seen ? JSON.stringify(seen) : null,
        cause_seen_at: seen ? new Date(Date.now() - 20 * 60_000) : null,
      })
      .execute();
    return id;
  }
  const get = (cookie: string, query: Record<string, string>) =>
    ctx!.app.inject({
      method: 'GET',
      url: `/api/v1/causes?${new URLSearchParams(query)}`,
      cookies: { wl_session: cookie },
    });

  it('answers with the cause kept while it fired, marked as recorded', async () => {
    const { cookie, kube, orgId } = await seeded();
    const kept = await answerOf('kube-dependency-down');
    const id = await resolvedAlert(orgId, kube.id, kept);
    const res = await get(cookie, { cluster: kube.id, subject: `alert:${id}` });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.headline).toEqual(kept.headline);
    expect(body.state).toBe(kept.state);
    expect(body.resolvedAt).toEqual(expect.any(String));
    expect(body.recorded).toEqual({ at: expect.any(String), firing: false });
  });

  it('nothing kept: one line, no answer from today’s data', async () => {
    const { cookie, kube, orgId } = await seeded();
    const id = await resolvedAlert(orgId, kube.id, null);
    const res = await get(cookie, { cluster: kube.id, subject: `alert:${id}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      state: 'none',
      headline: { code: 'none_not_recorded' },
      causes: [],
      recorded: { at: null, firing: false },
    });
  });

  it("another org's alert can't be read, through its cluster or the caller's", async () => {
    const { cookie, kube, orgId } = await seeded();
    const kept = await answerOf('kube-dependency-down');
    const { orgId: otherOrg, clusterId: otherCluster } = await createOrgCluster(ctx!.db);
    const theirs = await resolvedAlert(otherOrg, otherCluster, kept);
    // Through the caller's own cluster: not the caller's alert, so not found.
    const own = await get(cookie, { cluster: kube.id, subject: `alert:${theirs}` });
    expect(own.statusCode).toBe(404);
    expect(own.body).not.toContain(kept.headline.code);
    // Through the other org's cluster: that cluster isn't the caller's.
    const other = await get(cookie, { cluster: otherCluster, subject: `alert:${theirs}` });
    expect(other.statusCode).toBe(404);
    // And the other org's member reads it.
    const member = await createUserSession(ctx!.db, { role: 'viewer', orgId: otherOrg });
    const mine = await resolvedAlert(orgId, kube.id, kept);
    const cross = await get(member.cookie, { cluster: kube.id, subject: `alert:${mine}` });
    expect(cross.statusCode).toBe(404);
  });
});
