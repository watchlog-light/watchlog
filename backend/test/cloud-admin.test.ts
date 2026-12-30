// SPDX-License-Identifier: AGPL-3.0-only
// The funnel (funnel_events, one-time events unique in the database, day7_active) and the
// internal admin API (orgs, members, usage, entitlements by staff, suspension, the funnel
// by week), ADR-179. The app runs as in Cloud (watchlog_app under Row-Level Security).
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildInternalApp } from '../src/modules/internal/app.js';
import { STAFF_HEADER } from '../src/modules/internal/admin.js';
import { recordDay7Active } from '../src/modules/funnel/day7.js';
import { FunnelRecorder, onceKey } from '../src/modules/funnel/recorder.js';
import { CLIENT_FUNNEL_EVENT_NAMES } from '../src/modules/funnel/events.js';
import { openSupportSession } from '../src/modules/support/service.js';
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { newId } from '../src/lib/ids.js';
import { entitledOrgs } from '../src/modules/anomaly/gate.js';
import { cloudWorld, seedOrg, type CloudWorld, type SeededOrg } from './isolation/cloud.js';

const TOKEN = 'a'.repeat(48);
const BILLING_TOKEN = 'b'.repeat(48);
const STAFF = 'grace@watchlog.test';
const quiet = { warn: () => {} };

let w: CloudWorld;
let A: SeededOrg;
let B: SeededOrg;
let internal: FastifyInstance;

beforeAll(async () => {
  w = await cloudWorld();
  A = await seedOrg(w, 'zzalpha');
  B = await seedOrg(w, 'zzbeta');
  internal = await buildInternalApp(
    // The Cloud admin's own token (SR-5); billing's is another.
    { token: BILLING_TOKEN, adminToken: TOKEN, host: '127.0.0.1', port: 0 },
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

const staff = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  internal.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}`, [STAFF_HEADER]: STAFF },
    ...(payload ? { payload } : {}),
  });

const events = (orgId: string, name?: string) => {
  let q = w.owner.selectFrom('funnel_events').selectAll().where('org_id', '=', orgId);
  if (name) q = q.where('name', '=', name);
  return q.execute();
};

describe('the funnel (funnel_events)', () => {
  it('one-time events are unique in the database: per org, user or cluster', async () => {
    // Two recorders: two processes (or replicas) that each think the event is new.
    const one = new FunnelRecorder(w.appDb, quiet);
    const two = new FunnelRecorder(w.appDb, quiet);
    for (const r of [one, two, one]) {
      await r.record({ name: 'teammate_invited', orgId: A.orgId, userId: A.ownerId });
      await r.record({ name: 'sample_opened', orgId: A.orgId, userId: A.ownerId });
      await r.record({ name: 'sample_opened', orgId: A.orgId, userId: A.viewerId });
      await r.record({ name: 'day7_active', orgId: A.orgId, clusterId: A.k8s.id });
      await r.record({ name: 'install_command_copied', orgId: A.orgId, userId: A.ownerId });
    }
    expect(await events(A.orgId, 'teammate_invited')).toHaveLength(1);
    expect(await events(A.orgId, 'sample_opened')).toHaveLength(2);
    expect(await events(A.orgId, 'day7_active')).toHaveLength(1);
    expect(await events(A.orgId, 'install_command_copied')).toHaveLength(3);
    expect(onceKey({ name: 'pro_started', orgId: A.orgId })).toBe('');
    expect(onceKey({ name: 'cluster_created', orgId: A.orgId })).toBeNull();
    await w.owner.deleteFrom('funnel_events').where('name', '=', 'day7_active').execute();
  });

  it("writes under the event's org only (Row-Level Security)", async () => {
    const r = new FunnelRecorder(w.appDb, quiet);
    // An event naming B's org from A's request scope still lands in B's rows, never A's.
    expect(await r.record({ name: 'pro_started', orgId: B.orgId })).toBe(true);
    expect(await events(B.orgId, 'pro_started')).toHaveLength(1);
    expect(await events(A.orgId, 'pro_started')).toHaveLength(0);
  });

  it('the first heartbeat of each cluster comes from ingest, once', async () => {
    for (const [token, node, mode] of [
      [A.k8s.token, A.node, 'node'],
      [A.docker.token, A.host, 'docker'],
      [A.docker.token, A.host, 'docker'],
    ] as const) {
      const r = await w.app.inject({
        method: 'POST',
        url: '/ingest/v1/heartbeat',
        headers: { authorization: `Bearer ${token}`, 'x-watchlog-agent': node },
        payload: { node, mode, agent_version: '0.6.0', capabilities: {}, series: 1 },
      });
      expect(r.statusCode).toBe(200);
    }
    // Recorded after the answer (off the ingest path).
    await new Promise((r) => setTimeout(r, 200));
    const hb = await events(A.orgId, 'agent_first_heartbeat');
    expect(hb.map((e) => e.once_key).sort()).toEqual(
      [`cluster:${A.docker.id}`, `cluster:${A.k8s.id}`].sort(),
    );
  });

  it('POST /funnel takes only the allow-list', async () => {
    expect(CLIENT_FUNNEL_EVENT_NAMES).toEqual(
      expect.arrayContaining(['install_command_copied', 'sample_opened', 'dashboard_first_view']),
    );
    const cookie = await A.session();
    const send = (name: string) =>
      w.app.inject({
        method: 'POST',
        url: '/api/v1/funnel',
        cookies: { wl_session: cookie },
        payload: { name },
      });
    expect((await send('pro_started')).statusCode).toBe(400);
    expect((await send('signup_completed')).statusCode).toBe(400);
    expect((await send('dashboard_first_view')).statusCode).toBe(204);
    expect((await send('dashboard_first_view')).statusCode).toBe(204);
    expect(await events(A.orgId, 'dashboard_first_view')).toHaveLength(1);
  });

  it('day7_active: a cluster still sending 7 days after its first heartbeat, once', async () => {
    const now = Date.now();
    await w.owner
      .updateTable('clusters')
      .set({ first_seen_at: new Date(now - 8 * 86_400_000), last_seen_at: new Date(now - 60_000) })
      .where('id', '=', A.k8s.id)
      .execute();
    await w.owner
      .updateTable('clusters')
      .set({
        first_seen_at: new Date(now - 8 * 86_400_000),
        last_seen_at: new Date(now - 3 * 86_400_000),
      })
      .where('id', '=', A.docker.id)
      .execute();
    const funnel = new FunnelRecorder(w.appDb, quiet);
    expect(await recordDay7Active({ systemDb: w.owner, funnel }, now)).toBe(1);
    expect(
      await recordDay7Active(
        { systemDb: w.owner, funnel: new FunnelRecorder(w.appDb, quiet) },
        now,
      ),
    ).toBe(0);
    const rows = await events(A.orgId, 'day7_active');
    expect(rows.map((r) => r.once_key)).toEqual([`cluster:${A.k8s.id}`]);
    expect(rows[0]!.props).toMatchObject({ kind: 'kubernetes', days: '8' });
  });
});

describe('the internal admin API', () => {
  it('needs the staff member in X-WatchLog-Staff, besides the token', async () => {
    for (const headers of [
      { authorization: `Bearer ${TOKEN}` },
      { authorization: `Bearer ${TOKEN}`, [STAFF_HEADER]: 'not an email' },
    ]) {
      const r = await internal.inject({ method: 'GET', url: '/internal/admin/orgs', headers });
      expect(r.statusCode).toBe(400);
    }
    const r = await internal.inject({
      method: 'GET',
      url: '/internal/admin/orgs',
      headers: { [STAFF_HEADER]: STAFF },
    });
    expect(r.statusCode).toBe(401);
  });

  it('lists and searches orgs with plan, status, nodes now and last data', async () => {
    const all = await staff('GET', '/internal/admin/orgs');
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBeGreaterThanOrEqual(2);
    const found = await staff('GET', '/internal/admin/orgs?q=owner@zzbeta.test');
    expect(found.json().orgs.map((o: { id: string }) => o.id)).toEqual([B.orgId]);
    const row = found.json().orgs[0];
    expect(row).toMatchObject({
      plan: 'free',
      source: 'staff',
      status: 'active',
      clusters: 2,
      members: 3,
    });
    expect(row.nodesNow).toBeGreaterThanOrEqual(1);
    expect(row.lastDataAt).not.toBeNull();
    const byId = await staff('GET', `/internal/admin/orgs?q=${A.orgId}`);
    expect(byId.json().orgs.map((o: { id: string }) => o.id)).toEqual([A.orgId]);
  });

  it('one org: entitlements, members with their emails, clusters, usage', async () => {
    const r = await staff('GET', `/internal/admin/orgs/${A.orgId}`);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.members.map((m: { email: string }) => m.email).sort()).toEqual([
      'admin@zzalpha.test',
      'owner@zzalpha.test',
      'viewer@zzalpha.test',
    ]);
    expect(body.clusters).toHaveLength(2);
    expect(body.entitlements.orgId).toBe(A.orgId);
    expect(body).not.toHaveProperty('password_hash');
    expect(r.body).not.toContain('zzbeta');
    const members = await staff('GET', `/internal/admin/orgs/${A.orgId}/members`);
    expect(members.json().members).toHaveLength(3);
    const usage = await staff('GET', `/internal/admin/orgs/${A.orgId}/usage`);
    expect(usage.statusCode).toBe(200);
    expect(usage.json()).toMatchObject({ orgId: A.orgId, p95: 0 });
    expect(
      (await staff('GET', '/internal/admin/orgs/00000000-0000-4000-8000-000000000000')).statusCode,
    ).toBe(404);
  });

  it('staff set entitlements as `staff`, recorded in the org audit events, and Pro reaches the funnel', async () => {
    await w.owner.deleteFrom('funnel_events').where('name', '=', 'pro_started').execute();
    await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, { plan: 'free' });
    const r = await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
      plan: 'pro',
      nodes: 40,
      note: 'design partner',
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ plan: 'pro', source: 'staff', nodes: 40 });
    // Staff can't write another source: anything else in the body is dropped.
    const extra = await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
      plan: 'pro',
      nodes: 40,
      source: 'billing',
    });
    expect(extra.json().source).toBe('staff');
    const audit = await w.owner
      .selectFrom('audit_events')
      .select(['actor_name', 'details', 'actor_id'])
      .where('org_id', '=', A.orgId)
      .where('action', '=', 'staff_entitlements_set')
      .orderBy('at', 'desc')
      .execute();
    expect(audit).toHaveLength(3);
    const partner = audit.find((a) => (a.details as { note?: string }).note === 'design partner');
    expect(partner).toMatchObject({ actor_name: `WatchLog staff (${STAFF})`, actor_id: null });
    expect(partner!.details).toMatchObject({ plan: 'pro', planBefore: 'free' });
    expect(await events(A.orgId, 'pro_started')).toHaveLength(1);
    // Given, not paid for (ADR-363).
    expect(await events(A.orgId, 'pro_paid')).toHaveLength(0);
  });

  it('suspends an org: its ingest answers 402; unsuspending lets it send again', async () => {
    const hb = () =>
      w.app.inject({
        method: 'POST',
        url: '/ingest/v1/heartbeat',
        headers: { authorization: `Bearer ${B.docker.token}`, 'x-watchlog-agent': B.host },
        payload: {
          node: B.host,
          mode: 'docker',
          agent_version: '0.6.0',
          capabilities: {},
          series: 1,
        },
      });
    expect((await hb()).statusCode).toBe(200);
    const s = await staff('POST', `/internal/admin/orgs/${B.orgId}/suspend`, {
      reason: 'abuse report',
    });
    expect(s.json()).toMatchObject({ status: 'suspended' });
    const detail = (await staff('GET', `/internal/admin/orgs/${B.orgId}`)).json().org;
    expect(detail).toMatchObject({
      status: 'suspended',
      suspendedReason: 'abuse report',
      suspensionKind: 'staff',
      inactiveWarnedAt: null,
      deletionRequestedAt: null,
      deletionDueAt: null,
    });
    const refused = await hb();
    expect(refused.statusCode).toBe(402);
    expect(refused.json().type).toBe('urn:watchlog:problem:org-suspended');
    // Its Owner can still sign in and read.
    const me = await w.app.inject({
      method: 'GET',
      url: '/api/v1/clusters',
      cookies: { wl_session: await B.session() },
    });
    expect(me.statusCode).toBe(200);
    const list = await staff('GET', '/internal/admin/orgs?status=suspended');
    expect(list.json().orgs.map((o: { id: string }) => o.id)).toEqual([B.orgId]);
    await staff('POST', `/internal/admin/orgs/${B.orgId}/unsuspend`, { reason: 'resolved' });
    expect((await hb()).statusCode).toBe(200);
    const audit = await w.owner
      .selectFrom('audit_events')
      .select('action')
      .where('org_id', '=', B.orgId)
      .where('action', 'in', ['staff_org_suspended', 'staff_org_unsuspended'])
      .execute();
    expect(audit.map((a) => a.action).sort()).toEqual([
      'staff_org_suspended',
      'staff_org_unsuspended',
    ]);
  });

  it('the funnel by signup week, with the conversion between steps', async () => {
    const r1 = new FunnelRecorder(w.appDb, quiet);
    const now = Date.now();
    await r1.record({
      name: 'signup_completed',
      orgId: A.orgId,
      userId: A.ownerId,
      at: new Date(now),
    });
    await r1.record({
      name: 'signup_completed',
      orgId: B.orgId,
      userId: B.ownerId,
      at: new Date(now),
    });
    await r1.record({ name: 'cluster_created', orgId: A.orgId, at: new Date(now) });
    await r1.record({ name: 'cluster_created', orgId: B.orgId, at: new Date(now) });
    const r = await staff('GET', '/internal/admin/funnel?weeks=4');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.steps[0]).toBe('signup_completed');
    const week = body.weeks[0];
    const step = (n: string) => week.steps.find((s: { name: string }) => s.name === n);
    expect(step('signup_completed')).toEqual({
      name: 'signup_completed',
      orgs: 2,
      conversion: null,
    });
    expect(step('cluster_created')).toEqual({ name: 'cluster_created', orgs: 2, conversion: 1 });
    expect(step('agent_first_heartbeat')).toMatchObject({ orgs: 2, conversion: 1 });
    expect(step('pro_started').orgs).toBeGreaterThanOrEqual(1);
  });

  it('records a beta-to-billing notice request from billing (no staff header needed)', async () => {
    const r = await internal.inject({
      method: 'POST',
      url: `/internal/orgs/${A.orgId}/beta-notice`,
      headers: { authorization: `Bearer ${BILLING_TOKEN}` },
      payload: { billingStartsAt: '2027-02-01T00:00:00Z' },
    });
    expect(r.statusCode).toBe(202);
    const row = await w.owner
      .selectFrom('beta_notices')
      .selectAll()
      .where('org_id', '=', A.orgId)
      .executeTakeFirst();
    expect(row?.billing_starts_at.toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });

  it('gives billing an org’s Owners and its name, for the emails’ header (ADR-220)', async () => {
    const r = await internal.inject({
      method: 'GET',
      url: `/internal/orgs/${A.orgId}/owners`,
      headers: { authorization: `Bearer ${BILLING_TOKEN}` },
    });
    expect(r.statusCode).toBe(200);
    const org = await w.owner
      .selectFrom('orgs')
      .select('name')
      .where('id', '=', A.orgId)
      .executeTakeFirstOrThrow();
    expect(r.json().orgName).toBe(org.name);
    expect(r.json().owners.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(r.json().owners[0]).sort()).toEqual(['email', 'name']);
  });
});

describe('the Cloud admin, slice 6c: invite waves, support sessions and deletions across orgs', () => {
  it('reads and switches the signup mode (invite by default), naming the staff member', async () => {
    const before = (await staff('GET', '/internal/admin/signup-mode')).json();
    expect(['invite', 'public']).toContain(before.mode);
    const set = await staff('PUT', '/internal/admin/signup-mode', { mode: 'invite' });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ mode: 'invite', changedBy: STAFF });
    expect((await staff('PUT', '/internal/admin/signup-mode', { mode: 'open' })).statusCode).toBe(
      400,
    );
    // Back to how the test database started (global-setup.ts).
    await staff('PUT', '/internal/admin/signup-mode', { mode: before.mode });
  });

  it('issues a signup invite for one address and lists it with its state', async () => {
    const r = await staff('POST', '/internal/admin/signup-invites', { email: 'Wave1@Example.com' });
    expect(r.statusCode, r.body).toBe(201);
    const body = r.json();
    expect(body.code).toMatch(/^wl_si_[A-Za-z0-9_-]{43}$/);
    expect(body.invite).toMatchObject({
      email: 'wave1@example.com',
      createdBy: STAFF,
      status: 'pending',
    });
    // No WATCHLOG_PUBLIC_URL in this app: no link, the Cloud admin builds its own.
    expect(body.url).toBeNull();
    const again = await staff('POST', '/internal/admin/signup-invites', {
      email: 'wave1@example.com',
    });
    const listed = (
      await staff('GET', '/internal/admin/signup-invites?email=wave1@example.com')
    ).json();
    expect(listed.invites.map((i: { id: string; status: string }) => [i.id, i.status])).toEqual([
      [again.json().invite.id, 'pending'],
      [body.invite.id, 'revoked'],
    ]);
    expect(JSON.stringify(listed)).not.toContain(body.code);
    expect(
      (await staff('POST', '/internal/admin/signup-invites', { email: 'nope' })).statusCode,
    ).toBe(400);
  });

  it('lists support sessions across orgs with the org, newest first', async () => {
    await openSupportSession(w.owner, {
      orgId: A.orgId,
      staffEmail: STAFF,
      reason: 'install help',
      minutes: 15,
      now: new Date(Date.now() - 60_000),
    });
    await openSupportSession(w.owner, {
      orgId: B.orgId,
      staffEmail: STAFF,
      reason: 'chart question',
      minutes: 30,
      now: new Date(),
    });
    const r = await staff('GET', '/internal/admin/support-sessions?limit=2');
    expect(r.statusCode).toBe(200);
    expect(
      r.json().sessions.map((s: { orgId: string; reason: string }) => [s.orgId, s.reason]),
    ).toEqual([
      [B.orgId, 'chart question'],
      [A.orgId, 'install help'],
    ]);
    expect(r.json().sessions[0].orgName).toBeTruthy();
  });

  it('lists the deletion records', async () => {
    const id = '00000000-0000-4000-8000-00000000dead';
    await w.owner
      .insertInto('org_deletions')
      .values({
        deleted_org_id: id,
        org_name: 'gone-inc',
        requested_at: new Date(Date.now() - 8 * 86_400_000),
        cluster_ids: ['00000000-0000-4000-8000-0000000000c1'],
        users_deleted: 1,
        series: JSON.stringify({ '3d': 10, '30d': 12 }),
      })
      .execute();
    const r = await staff('GET', '/internal/admin/deletions');
    expect(r.statusCode).toBe(200);
    expect(r.json().deletions.find((d: { orgId: string }) => d.orgId === id)).toMatchObject({
      orgName: 'gone-inc',
      clusters: 1,
      usersDeleted: 1,
      series: { '3d': 10, '30d': 12 },
    });
  });
});

describe('Pro features follow the plan (ADR-205)', () => {
  const ent = () =>
    w.owner
      .selectFrom('entitlements')
      .select(['plan', 'pro_features'])
      .where('org_id', '=', A.orgId)
      .executeTakeFirstOrThrow();
  const audits = async () =>
    (
      await w.owner
        .selectFrom('audit_events')
        .select('id')
        .where('org_id', '=', A.orgId)
        .where('action', '=', 'staff_entitlements_set')
        .execute()
    ).length;
  const whatChanged = async () =>
    w.app.inject({
      method: 'GET',
      url: `/api/v1/what-changed?cluster=${A.docker.id}`,
      cookies: { wl_session: await A.session() },
    });
  const CLOUD = { edition: 'cloud' as const, demoMode: false };

  it('refuses Free with Pro features (staff and billing), writing nothing', async () => {
    await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, { plan: 'pro', note: 'x' });
    const before = await ent();
    const audited = await audits();
    const r = await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
      plan: 'free',
      proFeatures: true,
      note: 'the checkbox left ticked',
    });
    expect(r.statusCode, r.body).toBe(400);
    expect(r.json().detail).toContain('Pro features follow the plan');
    const billing = await internal.inject({
      method: 'PUT',
      url: `/internal/orgs/${A.orgId}/entitlements`,
      headers: { authorization: `Bearer ${BILLING_TOKEN}` },
      payload: { plan: 'pro', source: 'billing', proFeatures: false },
    });
    expect(billing.statusCode, billing.body).toBe(400);
    expect(await ent()).toEqual(before);
    expect(await audits()).toBe(audited);
  });

  it('staff moving an org from Pro to Free takes What changed away everywhere', async () => {
    const pro = await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
      plan: 'pro',
      proFeatures: true,
      note: 'design partner',
    });
    expect(pro.json()).toMatchObject({ plan: 'pro', proFeatures: true });
    expect((await whatChanged()).statusCode).not.toBe(403);
    expect(await entitledOrgs(CLOUD, w.owner)).toContain(A.orgId);
    try {
      // What the admin panel sends now: the plan alone.
      const free = await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
        plan: 'free',
        note: 'back to Free',
      });
      expect(free.statusCode, free.body).toBe(200);
      expect(free.json()).toMatchObject({ plan: 'free', proFeatures: false });
      expect(await ent()).toEqual({ plan: 'free', pro_features: false });
      // The sidebar's plan (GET /plan) and every What changed gate agree.
      const plan = await w.app.inject({
        method: 'GET',
        url: '/api/v1/plan',
        cookies: { wl_session: await A.session() },
      });
      expect(plan.json()).toMatchObject({ plan: 'free', proFeatures: false });
      const r = await whatChanged();
      expect(r.statusCode).toBe(403);
      expect(r.json().type).toBe('urn:watchlog:problem:pro-feature');
      expect(await entitledOrgs(CLOUD, w.owner)).not.toContain(A.orgId);
    } finally {
      await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
        plan: 'pro',
        note: 'restore the seed',
      });
    }
  });

  it('the database refuses a row that disagrees, and the migration fixes one already there', async () => {
    await expect(
      w.owner
        .updateTable('entitlements')
        .set({ plan: 'free', pro_features: true })
        .where('org_id', '=', A.orgId)
        .execute(),
    ).rejects.toThrow(/entitlements_pro_features_follow_plan/);
    // A row from before 0.8.1 (as on Cloud: Free with Pro features), then the migration.
    const migration = readFileSync(
      new URL('../migrations/1796000000000_pro-features-follow-plan.sql', import.meta.url),
      'utf8',
    );
    await sql`ALTER TABLE entitlements DROP CONSTRAINT entitlements_pro_features_follow_plan`.execute(
      w.owner,
    );
    try {
      await w.owner
        .updateTable('entitlements')
        .set({ plan: 'free', pro_features: true })
        .where('org_id', '=', A.orgId)
        .execute();
      await sql.raw(migration).execute(w.owner);
      expect(await ent()).toEqual({ plan: 'free', pro_features: false });
    } finally {
      await sql`ALTER TABLE entitlements DROP CONSTRAINT IF EXISTS entitlements_pro_features_follow_plan`.execute(
        w.owner,
      );
      await w.owner
        .updateTable('entitlements')
        .set({ plan: 'pro', pro_features: true })
        .where('org_id', '=', A.orgId)
        .execute();
      await sql`ALTER TABLE entitlements ADD CONSTRAINT entitlements_pro_features_follow_plan CHECK (pro_features = (plan <> 'free'))`.execute(
        w.owner,
      );
      w.app.entitlements!.invalidate(A.orgId);
    }
  });
});

describe('a plan change takes the new plan’s limits (0.9.6): an org set to Pro is not left with Free’s', () => {
  const PRO = { clusters: null, nodes: null, users: 10, retentionDays: 30 };
  const FREE = { clusters: 1, nodes: 3, users: 1, retentionDays: 3 };
  const NONE = { clusters: false, nodes: false, users: false, retentionDays: false };
  const put = (payload: object) =>
    staff('PUT', `/internal/admin/orgs/${B.orgId}/entitlements`, { note: 'test', ...payload });
  const billing = (payload: object) =>
    internal.inject({
      method: 'PUT',
      url: `/internal/orgs/${B.orgId}/entitlements`,
      headers: { authorization: `Bearer ${BILLING_TOKEN}` },
      payload,
    });
  /**
   * What the org itself reads: the plan strip's and the plan page's numbers. As its Viewer:
   * the Owner of a billed org must set up 2FA before anything else (ADR-175).
   */
  const plan = async () => {
    const r = await w.app.inject({
      method: 'GET',
      url: '/api/v1/plan',
      cookies: { wl_session: await B.sessionOf(B.viewerId) },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  const retention = async () =>
    (
      await w.owner
        .selectFrom('entitlements')
        .select(['retention_days', 'previous_retention_days'])
        .where('org_id', '=', B.orgId)
        .executeTakeFirstOrThrow()
    ).retention_days;

  it('staff: Free, then Pro with the form’s old limits filled in, is Pro with Pro’s limits', async () => {
    let r = await put({ plan: 'free' });
    expect(r.json()).toMatchObject({ plan: 'free', source: 'staff', ...FREE, custom: NONE });
    // The admin form showed the org's limits (Free's) and sent them with the new plan.
    r = await put({ plan: 'pro', ...FREE });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({
      plan: 'pro',
      source: 'staff',
      ...PRO,
      proFeatures: true,
      custom: NONE,
    });
    // The org reads Pro's numbers: 30 days of data, up to 10 users, no node limit.
    const seen = await plan();
    expect(seen.plan).toBe('pro');
    expect(seen.limits).toEqual({ ...PRO, applications: null, monitors: 50, monitorIntervalS: 60 });
    expect(await retention()).toBe(30);
    // And back: Free with the form's Pro limits filled in is Free with Free's limits.
    r = await put({ plan: 'free', ...PRO });
    expect(r.json()).toMatchObject({ plan: 'free', ...FREE, custom: NONE });
    expect((await plan()).limits).toEqual({
      ...FREE,
      applications: 10,
      monitors: 5,
      monitorIntervalS: 300,
    });
  });

  it('a number of the org’s own is kept across a plan change, and any number without one', async () => {
    await put({ plan: 'free' });
    // Pro with a contract of 50 nodes (not Free's default): kept, the rest are Pro's.
    let r = await put({ plan: 'pro', ...FREE, nodes: 50 });
    expect(r.json()).toMatchObject({ plan: 'pro', ...PRO, nodes: 50 });
    expect(r.json().custom).toEqual({ ...NONE, nodes: true });
    // No plan change: every limit sent is taken as it is, even Free's.
    r = await put({ plan: 'pro', users: 1, retentionDays: 3 });
    expect(r.json()).toMatchObject({
      plan: 'pro',
      clusters: null,
      nodes: null,
      users: 1,
      retentionDays: 3,
    });
    expect(r.json().custom).toEqual({ ...NONE, users: true, retentionDays: true });
    // A limit left out is the plan's default again.
    r = await put({ plan: 'pro' });
    expect(r.json()).toMatchObject({ plan: 'pro', ...PRO, custom: NONE });
    // "Unlimited" is null and stays null: validation used to turn it into 0 nodes.
    r = await put({ plan: 'enterprise', clusters: null, nodes: null, users: null });
    expect(r.json()).toMatchObject({
      plan: 'enterprise',
      clusters: null,
      nodes: null,
      users: null,
    });
    r = await put({ plan: 'enterprise', nodes: 0, users: 25 });
    expect(r.json()).toMatchObject({ plan: 'enterprise', clusters: null, nodes: 0, users: 25 });
    r = await billing({ plan: 'pro', source: 'billing', nodes: null, users: null });
    expect(r.json()).toMatchObject({ plan: 'pro', nodes: null, users: null });
    await put({ plan: 'pro' });
  });

  it('a paid org (billing): Pro’s limits on the subscription, Free’s when it ends', async () => {
    await put({ plan: 'free' });
    let r = await billing({ plan: 'pro', source: 'billing' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ plan: 'pro', source: 'billing', ...PRO, proFeatures: true });
    // Billing writes Pro once the first payment has succeeded: counted as paid, once (ADR-363).
    await billing({ plan: 'pro', source: 'billing' });
    expect(await events(B.orgId, 'pro_paid')).toHaveLength(1);
    const seen = await plan();
    expect(seen).toMatchObject({ plan: 'pro', source: 'billing' });
    expect(seen.limits).toEqual({ ...PRO, applications: null, monitors: 50, monitorIntervalS: 60 });
    r = await billing({ plan: 'free', source: 'billing' });
    expect(r.json()).toMatchObject({ plan: 'free', ...FREE, proFeatures: false });
    expect((await plan()).limits).toEqual({
      ...FREE,
      applications: 10,
      monitors: 5,
      monitorIntervalS: 300,
    });
  });

  it('the migration repairs a staff Pro row left with Free’s limits, and nothing else', async () => {
    const migration = readFileSync(
      new URL('../migrations/1796500000000_staff-plan-limits.sql', import.meta.url),
      'utf8',
    );
    const row = (orgId: string) =>
      w.owner
        .selectFrom('entitlements')
        .select([
          'plan',
          'source',
          'clusters',
          'nodes',
          'users',
          'retention_days',
          'previous_retention_days',
        ])
        .where('org_id', '=', orgId)
        .executeTakeFirstOrThrow();
    const write = (orgId: string, v: object) =>
      w.owner.updateTable('entitlements').set(v).where('org_id', '=', orgId).execute();
    try {
      // As on Cloud before 0.9.6: Pro by staff, with every limit Free's.
      await write(B.orgId, {
        plan: 'pro',
        source: 'staff',
        pro_features: true,
        clusters: 1,
        nodes: 5,
        users: 1,
        retention_days: 3,
        previous_retention_days: null,
        retention_changed_at: null,
      });
      // A Pro contract with one number of its own that happens to be small: left alone.
      await write(A.orgId, {
        plan: 'pro',
        source: 'staff',
        pro_features: true,
        clusters: null,
        nodes: 5,
        users: 10,
        retention_days: 30,
      });
      await sql.raw(migration).execute(w.owner);
      expect(await row(B.orgId)).toEqual({
        plan: 'pro',
        source: 'staff',
        clusters: null,
        nodes: null,
        users: 10,
        retention_days: 30,
        // The tier change is on record: reads merge the 3-day tier until it has run out.
        previous_retention_days: 3,
      });
      expect(await row(A.orgId)).toMatchObject({ clusters: null, nodes: 5, users: 10 });
      // A Free org is never touched, whoever set it.
      await write(B.orgId, {
        plan: 'free',
        source: 'staff',
        pro_features: false,
        clusters: 1,
        nodes: 5,
        users: 1,
        retention_days: 3,
        previous_retention_days: null,
      });
      await sql.raw(migration).execute(w.owner);
      expect(await row(B.orgId)).toMatchObject({
        plan: 'free',
        nodes: 5,
        users: 1,
        retention_days: 3,
      });
    } finally {
      w.app.entitlements!.invalidate(A.orgId);
      w.app.entitlements!.invalidate(B.orgId);
      await staff('PUT', `/internal/admin/orgs/${A.orgId}/entitlements`, {
        plan: 'pro',
        note: 'x',
      });
      await put({ plan: 'pro' });
    }
  });
});

describe('an org from before 1.37.0 keeps its 5 nodes on Free (ADR-362)', () => {
  const PRO = { clusters: null, nodes: null, users: 10, retentionDays: 30 };
  const KEPT = { clusters: 1, nodes: 5, users: 1, retentionDays: 3 };
  const NONE = { clusters: false, nodes: false, users: false, retentionDays: false };
  const put = (payload: object) =>
    staff('PUT', `/internal/admin/orgs/${B.orgId}/entitlements`, { note: 'test', ...payload });
  /** Exactly what the billing service sends (its EntitlementBody): the plan, never a limit. */
  const billing = (plan: 'pro' | 'free') =>
    internal.inject({
      method: 'PUT',
      url: `/internal/orgs/${B.orgId}/entitlements`,
      headers: { authorization: `Bearer ${BILLING_TOKEN}` },
      payload: { plan, source: 'billing' },
    });
  const limits = async () => {
    const r = await w.app.inject({
      method: 'GET',
      url: '/api/v1/plan',
      cookies: { wl_session: await B.sessionOf(B.viewerId) },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().limits.nodes;
  };
  const keep = (n: number | null) =>
    w.owner
      .updateTable('entitlements')
      .set({ free_nodes: n })
      .where('org_id', '=', B.orgId)
      .execute()
      .then(() => w.app.entitlements!.invalidate(B.orgId));
  beforeAll(() => keep(5));
  afterAll(async () => {
    await keep(null);
    await put({ plan: 'pro' });
  });

  it('through billing: 5 on Free, no limit on Pro, 5 again after the subscription', async () => {
    let r = await put({ plan: 'free' });
    expect(r.json()).toMatchObject({ plan: 'free', ...KEPT, freeNodes: 5, custom: NONE });
    expect(await limits()).toBe(5);
    r = await billing('pro');
    expect(r.json()).toMatchObject({ plan: 'pro', source: 'billing', ...PRO, custom: NONE });
    expect(await limits()).toBeNull();
    r = await billing('free');
    expect(r.json()).toMatchObject({ plan: 'free', source: 'billing', ...KEPT, custom: NONE });
    expect(await limits()).toBe(5);
  });

  it('through staff, with the form’s old limits filled in: the same three ways', async () => {
    await put({ plan: 'free' });
    let r = await put({ plan: 'pro', ...KEPT });
    expect(r.json()).toMatchObject({ plan: 'pro', ...PRO, custom: NONE });
    expect(await limits()).toBeNull();
    r = await put({ plan: 'free', ...PRO });
    expect(r.json()).toMatchObject({ plan: 'free', ...KEPT, custom: NONE });
    expect(await limits()).toBe(5);
    // Saved again without a plan change and without a number: still 5.
    r = await put({ plan: 'free' });
    expect(r.json()).toMatchObject({ plan: 'free', ...KEPT, custom: NONE });
    // Staff's own number wins while it is set, and says it is one.
    r = await put({ plan: 'free', nodes: 8 });
    expect(r.json()).toMatchObject({ nodes: 8, custom: { ...NONE, nodes: true } });
  });

  it('a new org doesn’t have it: 3 on Free, and 3 again after Pro', async () => {
    await keep(null);
    expect((await put({ plan: 'free' })).json()).toMatchObject({ nodes: 3, freeNodes: null });
    expect((await billing('pro')).json()).toMatchObject({ nodes: null });
    expect((await billing('free')).json()).toMatchObject({ nodes: 3 });
    expect(await limits()).toBe(3);
    await keep(5);
  });

  it('the migration: every org keeps 5, no limit in force moves, an org without a row gets its 5', async () => {
    const migration = readFileSync(
      new URL('../migrations/1800100000000_free-three-nodes.sql', import.meta.url),
      'utf8',
    );
    const rollback = new Error('rolled back');
    await put({ plan: 'free', nodes: 5 });
    const run = w.owner.transaction().execute(async (trx) => {
      const rows = () =>
        trx
          .selectFrom('entitlements')
          .select(['org_id', 'plan', 'nodes'])
          .orderBy('org_id')
          .execute();
      // As before the release: no column, and one org that was made by hand, without a row.
      await sql`ALTER TABLE entitlements DROP COLUMN free_nodes`.execute(trx);
      const bare = newId();
      await trx
        .insertInto('orgs')
        .values({ id: bare, name: 'Bare', slug: `bare-${bare.slice(-8)}`, plan: 'free' })
        .execute();
      const before = await rows();
      await sql.raw(migration).execute(trx);
      const after = await rows();
      expect(after.filter((r) => r.org_id !== bare)).toEqual(before);
      expect(after.find((r) => r.org_id === bare)).toMatchObject({ plan: 'free', nodes: 5 });
      const kept = await trx.selectFrom('entitlements').select('free_nodes').execute();
      expect(new Set(kept.map((r) => r.free_nodes))).toEqual(new Set([5]));
      // Self-hosted: no plans, so no rows are made.
      await sql`ALTER TABLE entitlements DROP COLUMN free_nodes`.execute(trx);
      await trx.deleteFrom('entitlements').execute();
      await sql.raw(migration).execute(trx);
      expect(await trx.selectFrom('entitlements').selectAll().execute()).toEqual([]);
      throw rollback;
    });
    await expect(run).rejects.toBe(rollback);
  });
});
