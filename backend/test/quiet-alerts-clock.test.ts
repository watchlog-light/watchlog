// SPDX-License-Identifier: AGPL-3.0-only
// Quiet alerts on a controlled clock (ADR-263, ADR-264), on a Server fleet and on Kubernetes: a
// warning's first message after its 5-minute hold, its one reminder at 24 hours, nothing at 28
// or 48 hours, the weekly summary on Monday 09:00 UTC, one message when it resolves; a critical
// alert reminds every 4 hours.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateOrg, type RuleEvaluator } from '../src/modules/alerts/engine.js';
import {
  reminderDefaults,
  setWarningMessageHold,
  WARNING_MESSAGE_HOLD_MS,
  type Observation,
} from '../src/modules/alerts/state-machine.js';
import { queueWeeklySummaries } from '../src/modules/alerts/summary.js';
import { closeTestContext, createTestContext, type TestContext } from './helpers.js';
import { createOrgCluster, insertChannel, insertRule } from './support/alerts.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Friday 4 December 2026, 08:00 UTC: Monday 09:00 is 73 hours later. */
const T = Date.UTC(2026, 11, 4, 8, 0, 0);

let ctx: TestContext;
let active: Map<string, Observation>;
const fake: RuleEvaluator = {
  kinds: ['kubernetes', 'server'],
  evaluate: async ({ rule }) => [...active.values()].filter((o) => o.details.rule === rule.id),
};

beforeEach(async () => {
  ctx = await createTestContext();
  active = new Map();
  setWarningMessageHold(WARNING_MESSAGE_HOLD_MS);
});
afterEach(async () => {
  setWarningMessageHold(0);
  await closeTestContext(ctx);
});

const words = {
  server: { labels: { node: 'web-01', unit: 'backup.service' } },
  kubernetes: { labels: { namespace: 'shop', workload: 'orders' } },
};

describe.each(['server', 'kubernetes'] as const)(
  'quiet alerts on a controlled clock: %s',
  (kind) => {
    it('warning: first message, one reminder at 24 h, quiet, the Monday summary, one resolve; critical every 4 h', async () => {
      const { orgId } = await createOrgCluster(ctx.db, kind);
      const ch = await insertChannel(ctx.db, orgId, 'email', { to: ['ops@example.test'] });
      // New rules get their severity's defaults, as an upgrade moves rules still at the old one.
      const warn = await insertRule(ctx.db, orgId, {
        severity: 'warning',
        ...reminderDefaults('warning'),
        channel_ids: [ch],
      });
      const crit = await insertRule(ctx.db, orgId, {
        name: 'Critical rule',
        rule_key: 'test.critical',
        severity: 'critical',
        ...reminderDefaults('critical'),
        channel_ids: [ch],
      });
      const obs = (rule: string, fp: string, severity: 'warning' | 'critical'): Observation => ({
        fingerprint: fp,
        severity,
        labels: words[kind].labels,
        details: { rule },
      });
      active.set('w', obs(warn, 'w', 'warning'));
      active.set('c', obs(crit, 'c', 'critical'));

      const run = async (now: number) => {
        await evaluateOrg({ db: ctx.db, evaluators: () => fake }, orgId, now, () => true);
        await queueWeeklySummaries(ctx.db, now);
      };
      // Every minute for the first 10, then every 10 minutes to Monday 10:00 (T + 74 h).
      for (let t = T; t < T + 10 * MIN; t += MIN) await run(t);
      for (let t = T + 10 * MIN; t <= T + 73 * HOUR; t += 10 * MIN) await run(t);
      active.delete('w');
      for (let t = T + 73 * HOUR + 10 * MIN; t <= T + 74 * HOUR; t += MIN) await run(t);

      const rows = await ctx.db
        .selectFrom('notifications')
        .select(['kind', 'rule_id', 'next_attempt_at', 'payload'])
        .where('org_id', '=', orgId)
        .orderBy('next_attempt_at')
        .execute();
      const at = (r: (typeof rows)[number]) => (new Date(r.next_attempt_at).getTime() - T) / MIN;
      const warning = rows
        .filter((r) => r.rule_id === warn || r.kind === 'summary')
        .map((r) => {
          const p = r.payload as { onlyReminder?: boolean };
          return `${r.kind}${p.onlyReminder ? ' (the only reminder)' : ''} at ${at(r)} min`;
        });
      expect(warning).toEqual([
        // Its first message once the 5-minute hold has passed.
        'firing at 5 min',
        // One reminder, 24 hours after that message (the first 10-minute cycle from 24 h 5 min),
        // that says it is the only one.
        `renotify (the only reminder) at ${24 * 60 + 10} min`,
        // Nothing at 28 or 48 hours; the summary on Monday at 09:00 UTC.
        `summary at ${73 * 60} min`,
        // One message when it resolves (two cycles without the condition).
        `resolved at ${73 * 60 + 11} min`,
      ]);
      const quiet = await ctx.db
        .selectFrom('alert_states')
        .select(['quiet_since', 'state'])
        .where('rule_id', '=', warn)
        .executeTakeFirstOrThrow();
      // Quiet from its one reminder until it resolved.
      expect(quiet).toEqual({ quiet_since: new Date(T + 24 * HOUR + 10 * MIN), state: 'resolved' });
      // The summary listed it as open and quiet.
      const summary = rows.find((r) => r.kind === 'summary')!.payload as {
        open: { severity: string }[];
      };
      expect(summary.open.map((o) => o.severity)).toEqual(['warning']);

      // Critical: at once, then every 4 hours, and never quiet.
      const critical = rows.filter((r) => r.rule_id === crit).map((r) => `${r.kind} ${at(r) / 60}`);
      expect(critical).toEqual([
        'firing 0',
        ...Array.from({ length: 18 }, (_, i) => `renotify ${(i + 1) * 4}`),
      ]);
    });
  },
);
