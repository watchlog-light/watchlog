// SPDX-License-Identifier: AGPL-3.0-only
// The quiet-alerts API: the new alert fields, counts.quiet, GET /alerts/summary,
// POST /alerts/:id/opened, the alert's activity, reminders on rules and the weekly summary
// switch on channels. Kubernetes clusters and Server fleets alike.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { ensureDefaultRules } from '../src/modules/alerts/rules.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
let cookie: string;
let orgId: string;

const api = (method: string, url: string, payload?: object, as = cookie) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    cookies: { wl_session: as },
    ...(payload ? { payload } : {}),
  });

beforeEach(async () => {
  ctx = await createTestContext({ publicUrl: 'https://watchlog.example.com' });
  cookie = await setupAdmin(ctx.app);
  orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
  await ensureDefaultRules(ctx.db, orgId);
});
afterEach(async () => {
  await closeTestContext(ctx);
});

async function cluster(kind: 'kubernetes' | 'server') {
  const res = await api('POST', '/clusters', {
    name: kind === 'server' ? 'acme-fleet' : 'prod',
    kind,
  });
  return res.json().cluster.id as string;
}
const ruleId = async (key: string) =>
  (
    await ctx.db
      .selectFrom('alert_rules')
      .select('id')
      .where('org_id', '=', orgId)
      .where('rule_key', '=', key)
      .executeTakeFirstOrThrow()
  ).id;

async function alert(
  clusterId: string,
  key: string,
  over: { labels?: object; details?: object; quiet?: boolean; severity?: string } = {},
) {
  const id = newId();
  await ctx.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: await ruleId(key),
      cluster_id: clusterId,
      fingerprint: `fp-${id}`,
      state: 'firing',
      severity: over.severity ?? 'warning',
      labels: JSON.stringify(over.labels ?? { host: 'web-01' }),
      details: JSON.stringify(over.details ?? {}),
      started_at: new Date(Date.now() - 3 * 86_400_000),
      fired_at: new Date(Date.now() - 3 * 86_400_000),
      notified_firing: true,
      quiet_since: over.quiet ? new Date(Date.now() - 86_400_000) : null,
    })
    .execute();
  return id;
}

async function sentMessage(clusterId: string, alertId: string, type: 'email' | 'slack') {
  const ch = newId();
  await ctx.db
    .insertInto('alert_channels')
    .values({ id: ch, org_id: orgId, type, name: `${type} channel`, config: '{}' })
    .execute();
  const id = newId();
  await ctx.db
    .insertInto('notifications')
    .values({
      id,
      org_id: orgId,
      channel_id: ch,
      cluster_id: clusterId,
      kind: 'firing',
      payload: '{}',
      dedupe_key: `firing:${alertId}`,
      status: 'sent',
    })
    .execute();
  await ctx.db
    .insertInto('notification_alerts')
    .values({ notification_id: id, alert_state_id: alertId })
    .execute();
  return id;
}

describe('quiet alerts API', () => {
  it.each(['kubernetes', 'server'] as const)(
    '%s: alert fields, counts.quiet, the summary, opened from a message, activity',
    async (kind) => {
      const c = await cluster(kind);
      const members = [
        { labels: { host: 'web-01', process_group: 'worker-1' }, connections: 3 },
        { labels: { host: 'web-01', process_group: 'worker-2' }, connections: 4 },
      ];
      const quiet = await alert(c, 'egress.raw_ip', {
        quiet: true,
        details: { members, memberCount: 2, connections: 7 },
      });
      await alert(c, kind === 'server' ? 'server.unit.failed' : 'k8s.pod.crashloop', {
        severity: 'critical',
      });
      const m1 = await sentMessage(c, quiet, 'email');
      await sentMessage(c, quiet, 'slack');

      const list = (await api('GET', `/alerts?clusterId=${c}`)).json();
      expect(list.counts).toMatchObject({ firing: 2, quiet: 1, critical: 1, warning: 1 });
      const a = list.alerts.find((x: { id: string }) => x.id === quiet);
      expect(a).toMatchObject({
        expectable: true,
        members,
        memberCount: 2,
        messagesSent: 1,
        messageChannels: ['email', 'slack'],
        reminder: 'once',
        renotifySeconds: 86_400,
        resolvedBy: null,
        resolvedReason: null,
      });
      expect(a.quietSince).toBeTruthy();
      const crit = list.alerts.find((x: { id: string }) => x.id !== quiet);
      expect(crit).toMatchObject({
        reminder: 'repeat',
        renotifySeconds: 14_400,
        expectable: false,
      });

      // Opened from a message: once per user and message, for any member.
      const member = await createUserSession(ctx.db, { role: 'viewer', orgId });
      expect(
        (await api('POST', `/alerts/${quiet}/opened`, { m: m1 }, member.cookie)).statusCode,
      ).toBe(204);
      expect(
        (await api('POST', `/alerts/${quiet}/opened`, { m: m1 }, member.cookie)).statusCode,
      ).toBe(204);
      expect((await api('POST', `/alerts/${quiet}/opened`, { m: newId() })).statusCode).toBe(404);

      const summary = (await api('GET', `/alerts/summary?clusterId=${c}`)).json();
      expect(summary).toEqual({
        openNow: 2,
        critical: 1,
        warning: 1,
        quiet: 1,
        messagesSent7d: 1,
        channelTypes: ['email', 'slack'],
        openedFromMessage7d: 1,
        channels: 2,
      });

      const detail = (await api('GET', `/alerts/${quiet}`)).json();
      expect(detail.activity).toEqual([
        expect.objectContaining({
          kind: 'opened_from_message',
          user: { name: expect.any(String) },
        }),
      ]);
    },
  );

  it('an opened link from another org is refused', async () => {
    const c = await cluster('kubernetes');
    const id = await alert(c, 'egress.raw_ip');
    const other = await createUserSession(ctx.db, { role: 'owner' });
    expect(
      (await api('POST', `/alerts/${id}/opened`, { m: newId() }, other.cookie)).statusCode,
    ).toBe(404);
  });

  it('rules: reminder in GET and PATCH; PATCH and silences are recorded as activity', async () => {
    const c = await cluster('server');
    const id = await alert(c, 'egress.raw_ip');
    const rid = await ruleId('egress.raw_ip');
    const rules = (await api('GET', '/alert-rules')).json().rules as {
      id: string;
      reminder: string;
    }[];
    expect(rules.find((r) => r.id === rid)!.reminder).toBe('once');
    const res = await api('PATCH', `/alert-rules/${rid}`, {
      reminder: 'never',
      renotifySeconds: 0,
    });
    expect(res.json()).toMatchObject({ reminder: 'never', renotifySeconds: 0 });
    await api('PATCH', `/alert-rules/${rid}`, { enabled: false });
    expect(
      (await api('POST', '/silences', { matchers: { rule: rid }, durationMinutes: 60 })).statusCode,
    ).toBe(201);
    const kinds = (
      await ctx.db.selectFrom('alert_activity').select('kind').orderBy('at').execute()
    ).map((r) => r.kind);
    expect(kinds).toEqual(['rule_changed', 'rule_disabled', 'silence_created']);
    const detail = (await api('GET', `/alerts/${id}`)).json();
    expect(detail.activity.map((a: { kind: string }) => a.kind)).toEqual(kinds);
  });

  it('channels: weeklySummary on people channels, absent on webhooks, PATCH switches it', async () => {
    const slack = await ctx.db
      .insertInto('alert_channels')
      .values({ id: newId(), org_id: orgId, type: 'slack', name: 'team', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await ctx.db
      .insertInto('alert_channels')
      .values({ id: newId(), org_id: orgId, type: 'webhook', name: 'hook', config: '{}' })
      .execute();
    const chans = (await api('GET', '/alert-channels')).json().channels as {
      type: string;
      weeklySummary?: boolean;
    }[];
    expect(chans.find((c) => c.type === 'slack')!.weeklySummary).toBe(true);
    expect(chans.find((c) => c.type === 'webhook')!.weeklySummary).toBeUndefined();
    const res = await api('PATCH', `/alert-channels/${slack.id}`, { weeklySummary: false });
    expect(res.json().weeklySummary).toBe(false);
  });
});
