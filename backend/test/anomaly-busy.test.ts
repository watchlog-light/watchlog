// SPDX-License-Identifier: AGPL-3.0-only
// The second usual range (ADR-347), on Kubernetes and Servers, by the real jobs on an
// injectable clock: a queue (a service) is busy for 40 minutes at 03:00 every day, with an alert
// each time. Its busy hours get a range of their own, a value in it isn't unusual, one between or
// above the ranges is, and one far above both alerts no later than with one range.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../src/lib/ids.js';
import type { ClusterScope, QuerySeries } from '../src/lib/victoria.js';
import { ANOMALY_RULE, setAnomalyGate, setAnomalyHold } from '../src/modules/anomaly/alerts.js';
import { AlertMinutes, type Firing } from '../src/modules/anomaly/exclusion.js';
import { runAnomalyHour, runAnomalyMinute, type AnomalyDeps } from '../src/modules/anomaly/jobs.js';
import { queriesFor } from '../src/modules/anomaly/keys.js';
import {
  ANOMALY_HOLD_MS,
  farAbove,
  rangesOf,
  widenedSpread,
} from '../src/modules/anomaly/stats.js';
import { changeLine } from '../src/modules/alerts/text.js';
import { closeTestContext, createTestContext, type TestContext } from './helpers.js';
import { createOrgCluster } from './support/alerts.js';

vi.setConfig({ testTimeout: 30_000 });
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Learning starts here: a Monday, 00:00 UTC. The day looked at is 14 days later. */
const START = Date.UTC(2026, 10, 2);
const TODAY = START + 14 * DAY;
const BUSY = { from: 3 * HOUR + 10 * MIN, to: 3 * HOUR + 50 * MIN };

const subjects = {
  kubernetes: {
    key: 'workload.cpu.usage',
    labels: { namespace: 'shop', workload_kind: 'Deployment', workload: 'worker' },
    alert: { namespace: 'shop', workload_kind: 'Deployment', workload: 'worker' },
  },
  server: {
    key: 'unit.cpu.usage',
    labels: { host: 'srv-1', unit: 'worker.service' },
    alert: { node: 'srv-1', unit: 'worker.service' },
  },
} as const;
type Kind = keyof typeof subjects;

let ctx: TestContext;
beforeAll(() => {
  setAnomalyGate(async () => true);
  setAnomalyHold(ANOMALY_HOLD_MS);
});
afterAll(() => {
  setAnomalyGate(async () => false);
  setAnomalyHold(0);
});

/** 1 core, 4 while it is busy, with a little noise; `today` changes the last day. */
const usual = (t: number) => {
  const at = t % DAY;
  const n = ((t / MIN) % 7) / 100;
  return (at >= BUSY.from && at < BUSY.to ? 4 : 1) + n;
};

/** What the series does on the day looked at; null: what it always does. */
let today: (t: number) => number | null = () => null;

async function setup(kind: Kind) {
  const { orgId, clusterId } = await createOrgCluster(ctx.db, kind);
  const s = subjects[kind];
  const expr = queriesFor(kind, []).find((q) => q.key === s.key)!.expr;
  const deps: AnomalyDeps = {
    db: ctx.db,
    systemDb: ctx.db,
    orgs: async () => [orgId],
    log: { warn: (o, m) => expect.unreachable(`${m} ${JSON.stringify(o)}`) },
    victoria: {
      queryRange: async (
        _: ClusterScope,
        asked: string,
        from: number,
        to: number,
        step: number,
      ): Promise<QuerySeries[]> => {
        if (asked !== expr) return [];
        const points: [number, number | null][] = [];
        for (let t = from; t <= to; t += step) {
          points.push([t, (t * 1000 >= TODAY ? today(t * 1000) : null) ?? usual(t * 1000)]);
        }
        return [{ labels: { ...s.labels }, points }];
      },
    },
  };
  const rule = await ctx.db
    .insertInto('alert_rules')
    .values({
      id: newId(),
      org_id: orgId,
      name: 'High CPU',
      type: 'default',
      rule_key: 'high_cpu',
      condition: JSON.stringify({}),
      severity: 'warning',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const alert = (from: number, to: number | null, ruleId = rule.id) =>
    ctx.db
      .insertInto('alert_states')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: clusterId,
        rule_id: ruleId,
        fingerprint: `cpu:${from}`,
        labels: JSON.stringify(s.alert),
        severity: 'warning',
        state: to === null ? 'firing' : 'resolved',
        started_at: new Date(from),
        fired_at: new Date(from),
        resolved_at: to === null ? null : new Date(to),
      })
      .execute();
  /** Every hour of the two weeks, as the worker runs them. */
  const learn = async (hours: number[] = [2, 3, 4]) => {
    await runAnomalyHour(deps, START + HOUR);
    for (let h = START + HOUR; h < TODAY; h += HOUR) {
      const at = new Date(h).getUTCHours();
      // The first week, and the hours the cases look at in the second.
      if (h < START + 8 * DAY || hours.includes(at)) await runAnomalyHour(deps, h + HOUR);
    }
  };
  const cluster = { id: clusterId, kind, name: 'c', scope: {} };
  /** Runs [from, to) minute by minute; the minutes at which the alert would be open. */
  const watch = async (from: number, to: number) => {
    const open: number[] = [];
    for (let t = from; t < to; t += MIN) {
      await runAnomalyMinute(deps, t + MIN);
      const seen = await ANOMALY_RULE.evaluator.evaluate({
        db: ctx.db,
        now: t + MIN,
        cluster,
        rule: { id: rule.id, org_id: orgId, severity: 'warning' },
        memo: (_: string, f: () => unknown) => f(),
      } as never);
      if (seen.length) open.push((t - from) / MIN + 1);
    }
    return open;
  };
  const periods = () =>
    ctx.db.selectFrom('anomaly_periods').selectAll().orderBy('started_at').execute();
  const routine = async (days = Array.from({ length: 14 }, (_, d) => d)) => {
    for (const d of days) {
      await alert(START + d * DAY + BUSY.from, START + d * DAY + BUSY.to);
    }
  };
  return { orgId, clusterId, deps, alert, learn, watch, periods, routine, ruleId: rule.id };
}

const at3 = TODAY + 3 * HOUR;
const bucket = 24 + 3;

describe.each(['kubernetes', 'server'] as const)('%s', (kind) => {
  let w: Awaited<ReturnType<typeof setup>>;
  // Two weeks are learned once; each case has the day after them to itself.
  beforeAll(async () => {
    ctx = await createTestContext();
    w = await setup(kind);
    await w.routine();
    await w.learn();
  });
  afterAll(() => closeTestContext(ctx));
  beforeEach(async () => {
    today = () => null;
    await ctx.db.deleteFrom('anomaly_periods').execute();
    await ctx.db.deleteFrom('alert_states').where('started_at', '>=', new Date(TODAY)).execute();
    await ctx.db.updateTable('anomaly_baselines').set({ outside_since: null }).execute();
  });

  it('an hour with a routine alert has two ranges, and neither is unusual', async () => {
    const b = await ctx.db.selectFrom('anomaly_baselines').selectAll().executeTakeFirstOrThrow();
    expect(b.medians[bucket]).toBeCloseTo(1.03, 1);
    // The second occurrence of the hour; the first has no 7 days before it.
    expect([b.minutes[bucket], b.busy_minutes[bucket]]).toEqual([40, 40]);
    expect(b.busy_medians[bucket]).toBeCloseTo(4.03, 1);
    expect(b.busy_minutes[bucket + 1]).toBe(0);
    expect(b.minutes[bucket + 1]).toBe(120);
    await w.alert(at3 + 10 * MIN, at3 + 50 * MIN);
    expect(await w.watch(at3, at3 + HOUR)).toEqual([]);
    expect(await w.periods()).toEqual([]);
    const live = await ctx.db.selectFrom('anomaly_live').selectAll().executeTakeFirstOrThrow();
    expect((live.series as unknown[][])[0]).toHaveLength(9);
  });

  it('far above both ranges, it alerts after 10 minutes, past the routine alert', async () => {
    const from = at3 + 12 * MIN;
    today = (t) => (t >= from ? 20 : null);
    await w.alert(at3 + 10 * MIN, null);
    expect((await w.watch(from, from + 20 * MIN))[0]).toBe(10);
    const [p] = await w.periods();
    expect(p!.far).toBe(true);
    expect(p!.usual_high).toBeLessThan(2);
    expect(p!.busy_low).toBeGreaterThan(3);
    expect(p!.busy_high).toBeLessThan(5);
  });

  it('a little above both, it waits 25 minutes, and behind the routine alert', async () => {
    const from = at3 + 12 * MIN;
    today = (t) => (t >= from ? 5.4 : null);
    expect((await w.watch(from, from + 27 * MIN))[0]).toBe(25);
    await ctx.db.deleteFrom('anomaly_periods').execute();
    await w.alert(at3 + 10 * MIN, null);
    expect(await w.watch(from, from + 30 * MIN)).toEqual([]);
  });

  it('far above after 25 minutes outside the ordinary range, it alerts at once', async () => {
    const jump = at3 + 45 * MIN;
    today = (t) => (t >= jump ? 20 : null);
    // Busy since 03:10, as every day; with one range this would have been open since 03:35.
    expect(await w.watch(at3, jump)).toEqual([]);
    expect((await w.watch(jump, jump + 5 * MIN))[0]).toBe(1);
  });
});

it.each(['kubernetes', 'server'] as const)(
  '%s: an alert on 4 of the 7 days before is an incident: its minutes are left out',
  async (kind) => {
    ctx = await createTestContext();
    try {
      today = () => null;
      const w = await setup(kind);
      await w.routine([0, 3, 5, 6, 7]);
      await w.learn([3]);
      const b = await ctx.db.selectFrom('anomaly_baselines').selectAll().executeTakeFirstOrThrow();
      expect(b.busy_minutes).toEqual([]);
      expect(await w.watch(at3, at3 + 50 * MIN)).not.toEqual([]);
      const [p] = await w.periods();
      expect([p!.busy_low, p!.busy_high, p!.far]).toEqual([null, null, false]);
    } finally {
      await closeTestContext(ctx);
    }
  },
);

describe('which alerts are routine', () => {
  const tokens = new Set(['u:srv/worker.service']);
  const f = (from: number, to: number, rule = 'r'): Firing => ({ from, to, tokens, rule });
  const day = (d: number, minutes = 30) => f(d * DAY + HOUR, d * DAY + HOUR + minutes * MIN);
  const at = (list: Firing[], t: number, now?: number) => {
    const m = new AlertMinutes(list, now);
    return m.under(t, m.on(tokens, t, t + 1));
  };
  const t = 7 * DAY + HOUR + 5 * MIN;

  it('the same rule and subject, at that hour of the day, on 5 of the 7 days before', () => {
    expect(at([], t)).toBe('none');
    expect(
      at(
        [0, 1, 2, 4, 6, 7].map((d) => day(d)),
        t,
      ),
    ).toBe('routine');
    expect(
      at(
        [1, 2, 4, 6, 7].map((d) => day(d)),
        t,
      ),
    ).toBe('incident');
    // Another rule's days, or another hour's, don't count.
    expect(at([...[0, 1, 2, 4, 6].map((d) => ({ ...day(d), rule: 'x' })), day(7)], t)).toBe(
      'incident',
    );
    expect(
      at(
        [...[0, 1, 2, 4, 6].map((d) => day(d)), f(t + 4 * HOUR, t + 5 * HOUR)],
        t + 4 * HOUR + MIN,
      ),
    ).toBe('incident');
  });
  it('over 2 hours it is an incident; one still open counts by its length so far', () => {
    const before = [0, 1, 2, 3, 4, 5, 6].map((d) => day(d));
    expect(at([...before, day(7, 121)], t)).toBe('incident');
    const open = f(7 * DAY + HOUR, Infinity);
    expect(at([...before, open], t)).toBe('incident');
    expect(at([...before, open], t, t + MIN)).toBe('routine');
    expect(at([...before, open], t, t + 2 * HOUR)).toBe('incident');
  });
  it('a second alert that is no routine makes the minute an incident', () => {
    const before = [0, 1, 2, 3, 4, 5, 6, 7].map((d) => day(d));
    expect(at([...before, f(t - MIN, t + MIN, 'other')], t)).toBe('incident');
  });
});

describe('the ranges', () => {
  const r = (median: number, minutes: number, minSpread = 0) => ({
    median,
    mad: 0,
    minutes,
    minSpread,
  });
  it('30 minutes in all, 10 in each', () => {
    expect(rangesOf(undefined)).toEqual([]);
    expect(rangesOf({ usual: r(1, 29), busy: null })).toEqual([]);
    expect(rangesOf({ usual: r(1, 20), busy: r(4, 10) })).toHaveLength(2);
    expect(rangesOf({ usual: r(1, 25), busy: r(4, 5) }).map((x) => x.median)).toEqual([1]);
    expect(rangesOf({ usual: r(1, 5), busy: r(4, 40) }).map((x) => x.median)).toEqual([4]);
  });
  it('far above: past score 8 and 1.5 times the upper end; never with one range, or below', () => {
    const two = [r(10, 30), r(100, 30)];
    // 100 ± 2 × 5 (the floor's 5 %): the upper end is 110.
    expect(farAbove(164, two, 'per_second')).toBe(false);
    expect(farAbove(165, two, 'per_second')).toBe(true);
    expect(farAbove(500, [two[1]!], 'per_second')).toBe(false);
    expect(farAbove(0, two, 'per_second')).toBe(false);
    // "Normal for us" moves the upper end.
    expect(farAbove(200, [two[0]!, r(100, 30, widenedSpread(200, 100))], 'per_second')).toBe(false);
  });
  it('the words name both, the lower first', () => {
    const row = {
      subject: { host: 'srv-1', unit: 'worker.service' },
      key: 'unit.cpu.usage',
      unit: 'cores',
      usualLow: 0.9,
      usualHigh: 1.2,
      value: 20,
      since: '2026-11-16T03:12:00.000Z',
    };
    expect(changeLine({ ...row, busyLow: 3.8, busyHigh: 4.3 })).toContain(
      '20.00 cores, usually 0.90–1.20 cores or 3.80–4.30 cores, since 03:12 UTC',
    );
    expect(changeLine({ ...row, busyLow: 0.1, busyHigh: 0.2 })).toContain(
      'usually 0.10–0.20 cores or 0.90',
    );
    expect(changeLine(row)).toContain('usually 0.90–1.20 cores, since');
  });
});
