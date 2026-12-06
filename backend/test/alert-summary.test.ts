// SPDX-License-Identifier: AGPL-3.0-only
// The weekly summary (quiet alerts): Mondays 09:00–09:59 UTC, people's channels only, once per
// ISO week, only for orgs with a quiet alert open. The clock is the task's argument.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { renderSummary, type SummaryPayload } from '../src/modules/alerts/render.js';
import { isoWeek, queueWeeklySummaries } from '../src/modules/alerts/summary.js';
import { closeTestContext, createTestContext, type TestContext } from './helpers.js';
import { createOrgCluster, insertChannel, insertRule } from './support/alerts.js';

const HOUR = 3_600_000;
/** Monday 30 November 2026, 09:30 UTC. */
const MONDAY = Date.UTC(2026, 10, 30, 9, 30);

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await closeTestContext(ctx);
});

async function alert(
  orgId: string,
  clusterId: string,
  ruleId: string,
  fp: string,
  over: { quiet?: boolean; firedAt: number; state?: 'firing' | 'resolved'; resolvedAt?: number },
) {
  const id = newId();
  await ctx.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: fp,
      state: over.state ?? 'firing',
      severity: 'warning',
      labels: JSON.stringify({ host: 'web-01', unit: `${fp}.service` }),
      started_at: new Date(over.firedAt),
      fired_at: new Date(over.firedAt),
      resolved_at: over.resolvedAt ? new Date(over.resolvedAt) : null,
      notified_firing: true,
      quiet_since: over.quiet ? new Date(over.firedAt + 24 * HOUR) : null,
    })
    .execute();
  return id;
}

const summaries = () =>
  ctx.db
    .selectFrom('notifications')
    .select(['channel_id', 'kind', 'dedupe_key', 'payload', 'rule_id', 'cluster_id'])
    .where('kind', '=', 'summary')
    .execute();

describe('weekly summary', () => {
  it.each(['kubernetes', 'server'] as const)(
    '%s: one row per email, Telegram and Slack channel that wants it, once per week',
    async (kind) => {
      const { orgId, clusterId } = await createOrgCluster(ctx.db, kind, 'acme-fleet');
      const ruleId = await insertRule(ctx.db, orgId);
      const email = await insertChannel(ctx.db, orgId, 'email');
      const slack = await insertChannel(ctx.db, orgId, 'slack');
      await insertChannel(ctx.db, orgId, 'webhook');
      const off = await insertChannel(ctx.db, orgId, 'telegram');
      await ctx.db
        .updateTable('alert_channels')
        .set({ weekly_summary: false })
        .where('id', '=', off)
        .execute();
      const newer = await alert(orgId, clusterId, ruleId, 'b', {
        quiet: true,
        firedAt: MONDAY - 3 * 24 * HOUR,
      });
      const older = await alert(orgId, clusterId, ruleId, 'a', {
        quiet: true,
        firedAt: MONDAY - 9 * 24 * HOUR,
      });
      await alert(orgId, clusterId, ruleId, 'c', { firedAt: MONDAY - HOUR });
      await alert(orgId, clusterId, ruleId, 'd', {
        state: 'resolved',
        firedAt: MONDAY - 2 * 24 * HOUR,
        resolvedAt: MONDAY - 24 * HOUR,
      });

      // Sunday, and Monday outside the hour: nothing.
      expect(await queueWeeklySummaries(ctx.db, MONDAY - 24 * HOUR)).toBe(0);
      expect(await queueWeeklySummaries(ctx.db, MONDAY + HOUR)).toBe(0);
      expect(await queueWeeklySummaries(ctx.db, MONDAY)).toBe(2);
      expect(await queueWeeklySummaries(ctx.db, MONDAY + 20 * 60_000)).toBe(0);
      const rows = await summaries();
      expect(rows.map((r) => r.channel_id).sort()).toEqual([email, slack].sort());
      expect(rows[0]).toMatchObject({
        rule_id: null,
        cluster_id: null,
        dedupe_key: `summary:${orgId}:2026-W49`,
      });
      const p = rows[0]!.payload as unknown as SummaryPayload;
      expect(p).toMatchObject({ version: 1, kind: 'summary', timeZone: 'UTC', org: { id: orgId } });
      // Quiet ones only, oldest first; the alert that still reminds is not in it.
      expect(p.open.map((o) => o.alertId)).toEqual([older, newer]);
      expect(p.open[0]).toMatchObject({ cluster: { kind }, expectable: false });
      expect(p.resolvedThisWeek).toHaveLength(1);
      expect(p.fired).toBe(3);
      expect(p.resolved).toBe(1);
      expect(renderSummary(p, 'https://watchlog.example.com', { m: 'x' }).text).toContain(
        `/alerts/${older}?m=x`,
      );
    },
  );

  it('an org without a quiet alert gets none', async () => {
    const { orgId, clusterId } = await createOrgCluster(ctx.db);
    const ruleId = await insertRule(ctx.db, orgId);
    await insertChannel(ctx.db, orgId, 'email');
    await alert(orgId, clusterId, ruleId, 'a', { firedAt: MONDAY - 9 * 24 * HOUR });
    expect(await queueWeeklySummaries(ctx.db, MONDAY)).toBe(0);
  });

  it('ISO weeks', () => {
    expect(isoWeek(MONDAY)).toBe('2026-W49');
    expect(isoWeek(Date.UTC(2027, 0, 1))).toBe('2026-W53');
    expect(isoWeek(Date.UTC(2025, 11, 29))).toBe('2026-W01');
  });
});
