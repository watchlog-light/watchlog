// SPDX-License-Identifier: AGPL-3.0-only
// The 1.8.2 defaults at an upgrade (ADR-270), on Kubernetes and on a Server fleet: rules still
// at the old default move (seven application rules to warning, CPU throttling gets its resolve
// level), a rule a person edited keeps its values, and nothing is sent at the upgrade: an alert
// that becomes a warning after more than a day is quiet at once; a younger one gets its one
// reminder a day after its last message.
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateOrg, type RuleEvaluator } from '../src/modules/alerts/engine.js';
import type { Observation, Severity } from '../src/modules/alerts/state-machine.js';
import { alertDefaultByKey } from '../src/modules/integrations/alert-defaults.js';
import { closeTestContext, createTestContext, type TestContext } from './helpers.js';
import { createOrgCluster, insertChannel, insertRule } from './support/alerts.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const up = readFileSync(
  new URL('../migrations/1798200000000_alert-defaults.sql', import.meta.url),
  'utf8',
).split('-- Down Migration')[0]!;

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  await closeTestContext(ctx);
});

/** A service rule as 1.8.1 created it: the old default (critical, a reminder every 4 hours). */
const OLD = {
  postgres_long_query: {
    name: 'PostgreSQL query running over 5 minutes',
    condition: { op: '>', value: 300 },
    for_seconds: 0,
  },
  mysql_long_query: {
    name: 'MySQL query running over 5 minutes',
    condition: { op: '>', value: 300 },
    for_seconds: 0,
  },
  mysql_blocking: {
    name: 'MySQL session blocked over 1 minute',
    condition: { op: '>', value: 60 },
    for_seconds: 0,
  },
  postgres_blocking: {
    name: 'PostgreSQL session blocked over 1 minute',
    condition: { op: '>', value: 60 },
    for_seconds: 0,
  },
  kafka_group_lost: {
    name: 'Kafka consumer group lost its members',
    condition: { op: '>', value: 0 },
    for_seconds: 300,
  },
  rabbitmq_queue_unconsumed: {
    name: 'RabbitMQ queue growing with no consumers',
    condition: { op: '>', value: 0 },
    for_seconds: 300,
  },
  redis_stream_orphaned: {
    name: 'Redis stream group with lag and no consumer',
    condition: { op: '>', value: 0 },
    for_seconds: 120,
  },
} as const;

describe.each(['kubernetes', 'server'] as const)('alert defaults at the upgrade: %s', (kind) => {
  it('the old defaults move; edited rules keep their values; the new defaults are what a new service gets', async () => {
    const { orgId } = await createOrgCluster(ctx.db, kind);
    const ids: Record<string, string> = {};
    for (const [key, old] of Object.entries(OLD)) {
      ids[key] = await insertRule(ctx.db, orgId, {
        ...old,
        condition: JSON.stringify(old.condition),
        type: 'threshold',
        rule_key: null,
        default_key: key,
        metric: 'test.metric',
        scope: JSON.stringify({ service: `svc-${key}` }),
        severity: 'critical',
        reminder: 'repeat',
        renotify_seconds: 14_400,
      });
    }
    // Edited by a person: a longer duration, a renamed rule, reminders every hour.
    const edited = {
      longer: await insertRule(ctx.db, orgId, {
        ...OLD.mysql_long_query,
        condition: JSON.stringify(OLD.mysql_long_query.condition),
        for_seconds: 600,
        type: 'threshold',
        rule_key: null,
        default_key: 'mysql_long_query',
        severity: 'critical',
        reminder: 'repeat',
        renotify_seconds: 14_400,
      }),
      renamed: await insertRule(ctx.db, orgId, {
        ...OLD.kafka_group_lost,
        name: 'Orders consumers gone',
        condition: JSON.stringify(OLD.kafka_group_lost.condition),
        type: 'threshold',
        rule_key: null,
        default_key: 'kafka_group_lost',
        severity: 'critical',
        reminder: 'repeat',
        renotify_seconds: 14_400,
      }),
      hourly: await insertRule(ctx.db, orgId, {
        ...OLD.rabbitmq_queue_unconsumed,
        condition: JSON.stringify(OLD.rabbitmq_queue_unconsumed.condition),
        type: 'threshold',
        rule_key: null,
        default_key: 'rabbitmq_queue_unconsumed',
        severity: 'critical',
        reminder: 'repeat',
        renotify_seconds: 3_600,
      }),
    };
    // CPU throttling in this kind's words: at the old default, and edited (30 %).
    const throttling = kind === 'kubernetes' ? 'k8s.container.throttling' : 'server.unit.throttling';
    const throttlingOld = await insertRule(ctx.db, orgId, {
      rule_key: throttling,
      name: 'Throttling',
      condition: JSON.stringify({ op: '>', value: 0.25 }),
      for_seconds: 900,
    });
    const throttlingEdited =
      kind === 'server'
        ? await insertRule(ctx.db, orgId, {
            rule_key: 'docker.container.throttling',
            name: 'Docker throttling',
            condition: JSON.stringify({ op: '>', value: 0.3 }),
            for_seconds: 900,
          })
        : null;

    await sql.raw(up).execute(ctx.db);
    const rules = new Map(
      (
        await ctx.db
          .selectFrom('alert_rules')
          .select(['id', 'severity', 'reminder', 'renotify_seconds', 'condition', 'for_seconds'])
          .where('org_id', '=', orgId)
          .execute()
      ).map((r) => [r.id, r]),
    );
    for (const key of Object.keys(OLD)) {
      // Moved, and now what a newly monitored service gets.
      const d = alertDefaultByKey(key)!;
      expect(d.severity ?? 'warning').toBe('warning');
      expect(rules.get(ids[key]!)).toMatchObject({
        severity: 'warning',
        reminder: 'once',
        renotify_seconds: 86_400,
        condition: d.condition,
        for_seconds: d.forSeconds,
      });
    }
    for (const id of Object.values(edited)) {
      expect(rules.get(id)!.severity).toBe('critical');
      expect(rules.get(id)!.reminder).toBe('repeat');
    }
    expect(rules.get(edited.hourly)!.renotify_seconds).toBe(3_600);
    expect(rules.get(edited.longer)!.for_seconds).toBe(600);
    expect(rules.get(throttlingOld)!.condition).toEqual({ op: '>', value: 0.25, clear: 0.12 });
    if (throttlingEdited) {
      expect(rules.get(throttlingEdited)!.condition).toEqual({ op: '>', value: 0.3 });
    }
  });

  it('nothing is sent at the upgrade: open for more than a day is quiet at once; a younger alert gets one reminder a day after its last message', async () => {
    const { orgId } = await createOrgCluster(ctx.db, kind);
    const ch = await insertChannel(ctx.db, orgId, 'email', { to: ['ops@example.test'] });
    const rule = (over: Record<string, unknown> = {}) =>
      insertRule(ctx.db, orgId, {
        ...OLD.postgres_long_query,
        condition: JSON.stringify(OLD.postgres_long_query.condition),
        type: 'threshold',
        rule_key: null,
        default_key: 'postgres_long_query',
        metric: 'test.metric',
        severity: 'critical',
        reminder: 'repeat',
        renotify_seconds: 14_400,
        channel_ids: [ch],
        ...over,
      });
    const moved = await rule({ scope: JSON.stringify({ service: 'svc-moved' }) });
    const kept = await rule({ for_seconds: 60, scope: JSON.stringify({ service: 'svc-kept' }) });
    // The observation carries the rule's severity as it is at each cycle, as the threshold
    // evaluator's does.
    const subjects: Record<string, string[]> = { [moved]: ['backup', 'report'], [kept]: ['etl'] };
    const fake: RuleEvaluator = {
      kinds: ['kubernetes', 'server'],
      evaluate: async ({ rule: r, now }) =>
        (subjects[r.id] ?? [])
          .filter((s) => s !== 'report' || now >= upgrade - 2 * HOUR)
          .map(
            (s): Observation => ({
              fingerprint: s,
              severity: r.severity as Severity,
              labels: kind === 'kubernetes' ? { namespace: 'db', workload: s } : { node: 'db-1' },
              details: { value: 900 },
            }),
          ),
    };
    const run = (now: number) =>
      evaluateOrg({ db: ctx.db, evaluators: () => fake }, orgId, now, () => true);
    // The migration's own clock is the database's: the upgrade is now.
    const upgrade = Date.now();
    // "backup" (and "etl" on the edited rule) fired 30 hours before the upgrade, "report" 2
    // hours before: critical, a reminder every 4 hours.
    for (let t = upgrade - 30 * HOUR; t < upgrade; t += 10 * MIN) await run(t);
    const before = await ctx.db
      .selectFrom('notifications')
      .select(({ fn }) => fn.countAll<string>().as('n'))
      .where('org_id', '=', orgId)
      .executeTakeFirstOrThrow();
    expect(Number(before.n)).toBeGreaterThan(0);

    await sql.raw(up).execute(ctx.db);
    const states = await ctx.db
      .selectFrom('alert_states')
      .select(['fingerprint', 'severity', 'quiet_since', 'last_notified_at'])
      .where('org_id', '=', orgId)
      .orderBy('fingerprint')
      .execute();
    expect(states.map((s) => [s.fingerprint, s.severity, s.quiet_since !== null])).toEqual([
      ['backup', 'warning', true],
      ['etl', 'critical', false],
      ['report', 'warning', false],
    ]);

    // The day after the upgrade, every 10 minutes.
    for (let t = upgrade + MIN; t <= upgrade + 25 * HOUR; t += 10 * MIN) await run(t);
    const after = await ctx.db
      .selectFrom('notifications')
      .select(['kind', 'payload', 'next_attempt_at', 'rule_id'])
      .where('org_id', '=', orgId)
      .where('next_attempt_at', '>=', new Date(upgrade))
      .orderBy('next_attempt_at')
      .execute();
    const reportLast = states.find((s) => s.fingerprint === 'report')!.last_notified_at!;
    // The moved rule: one reminder for "report", a day after its last message, then quiet;
    // nothing for "backup". The edited rule keeps reminding every 4 hours.
    const movedMessages = after.filter((n) => n.rule_id === moved);
    expect(movedMessages.map((n) => n.kind)).toEqual(['renotify']);
    const at = new Date(movedMessages[0]!.next_attempt_at).getTime();
    expect(at - new Date(reportLast).getTime()).toBeGreaterThanOrEqual(24 * HOUR);
    expect(at - new Date(reportLast).getTime()).toBeLessThan(24 * HOUR + 10 * MIN);
    expect((movedMessages[0]!.payload as { onlyReminder?: boolean }).onlyReminder).toBe(true);
    const keptKinds = after.filter((n) => n.rule_id === kept).map((n) => n.kind);
    expect(new Set(keptKinds)).toEqual(new Set(['renotify']));
    expect(keptKinds.length).toBeGreaterThanOrEqual(6);
    // Nothing in the first hour after the upgrade from the moved rule.
    expect(movedMessages.filter((n) => +new Date(n.next_attempt_at) < upgrade + HOUR)).toEqual([]);
  });
});
