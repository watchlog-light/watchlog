// SPDX-License-Identifier: AGPL-3.0-only
// What changed when nothing is outside: the last 7 days as day cells (each episode in the day
// it started, by its time of day; across midnight; an open one until now; DST days; an empty
// week), the window's changes grouped in each platform's words, and the likely cause worded as
// it happened. Times are built in local time, so the tests hold in any time zone.
import type { WhatChangedChange } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  causeDoneText,
  groupChanges,
  hourOf,
  shortDay,
  weekStrip,
  weekdayLong,
} from '@/lib/what-changed-quiet';

const local = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
// Tuesday 8 December 2026, 01:00 local.
const NOW = local(8, 1);

const DESIGN_WEEK = [
  { from: iso(local(4, 9, 20)), to: iso(local(4, 9, 44)) },
  { from: iso(local(6, 16, 4)), to: iso(local(6, 16, 31)) },
  { from: iso(local(7, 23, 50)), to: iso(local(8, 0, 12)) },
];

describe('weekStrip', () => {
  it('has seven days, the oldest first, the last today, each named by its weekday', () => {
    const w = weekStrip([], NOW);
    expect(w.days.map((d) => d.weekday)).toEqual(['Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue']);
    expect(w.days.map((d) => d.today)).toEqual([false, false, false, false, false, false, true]);
    expect(w.days[0]!.startMs).toBe(local(2, 0));
    expect(w.days[6]!.startMs).toBe(local(8, 0));
  });

  it('places each episode in its day by its time of day, counts it once and adds its minutes', () => {
    const w = weekStrip(DESIGN_WEEK, NOW);
    const fri = w.days[2]!.segments;
    expect(fri).toHaveLength(1);
    expect(fri[0]!.left).toBeCloseTo(((9 * 60 + 20) / 1440) * 100, 1);
    expect(fri[0]!.width).toBeCloseTo((24 / 1440) * 100, 1);
    expect(w.days[4]!.segments[0]!.left).toBeCloseTo((964 / 1440) * 100, 1);
    expect(w.count).toBe(3);
    expect(w.minutes).toBe(73);
    expect(w.last).toEqual({ from: DESIGN_WEEK[2]!.from, day: 5, minutes: 22, open: false });
    for (const i of [0, 1, 3]) expect(w.days[i]!.segments).toEqual([]);
  });

  it('keeps an episode that crosses midnight in the day it started; its rest starts the next day', () => {
    const w = weekStrip(DESIGN_WEEK, NOW);
    const mon = w.days[5]!.segments;
    expect(mon).toHaveLength(1);
    expect(mon[0]!.left).toBeCloseTo((1430 / 1440) * 100, 1);
    expect(mon[0]!.left + mon[0]!.width).toBeCloseTo(100, 1);
    expect(mon[0]!.continued).toBe(false);
    const today = w.days[6]!.segments;
    expect(today).toHaveLength(1);
    expect(today[0]).toMatchObject({ left: 0, continued: true });
    expect(today[0]!.width).toBeCloseTo((12 / 1440) * 100, 1);
    // An episode starting at midnight is that day's, not the day before's.
    const m = weekStrip([{ from: iso(local(5, 0)), to: iso(local(5, 0, 10)) }], NOW);
    expect(m.days[2]!.segments).toEqual([]);
    expect(m.days[3]!.segments[0]).toMatchObject({ left: 0, continued: false });
  });

  it('counts an open episode until now', () => {
    const w = weekStrip([{ from: iso(local(8, 0, 30)), to: null }], NOW);
    expect(w.minutes).toBe(30);
    expect(w.last).toMatchObject({ day: 6, minutes: 30, open: true });
    expect(w.days[6]!.segments[0]!.width).toBeCloseTo((30 / 1440) * 100, 1);
  });

  it('leaves out what started before the seven days, but draws its rest inside them', () => {
    const w = weekStrip(
      [
        { from: iso(local(1, 10)), to: iso(local(1, 11)) },
        { from: iso(local(1, 23)), to: iso(local(2, 0, 30)) },
      ],
      NOW,
    );
    expect(w.count).toBe(0);
    expect(w.minutes).toBe(0);
    expect(w.last).toBeNull();
    expect(w.days[0]!.segments).toHaveLength(1);
    expect(w.days[0]!.segments[0]).toMatchObject({ left: 0, continued: true });
  });

  it('gives an empty week with no episodes', () => {
    const w = weekStrip([], NOW);
    expect(w.days.every((d) => d.segments.length === 0)).toBe(true);
    expect(w).toMatchObject({ count: 0, minutes: 0, last: null });
  });

  it('keeps the day cells on local midnights across a DST change', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Europe/Berlin';
    try {
      // Monday 30 March 2026, 12:00: Sunday the 29th had 23 hours.
      const now = new Date(2026, 2, 30, 12).getTime();
      const w = weekStrip(
        [
          {
            from: new Date(2026, 2, 29, 12).toISOString(),
            to: new Date(2026, 2, 29, 13).toISOString(),
          },
          {
            from: new Date(2026, 2, 30, 6).toISOString(),
            to: new Date(2026, 2, 30, 7).toISOString(),
          },
        ],
        now,
      );
      expect(w.days.map((d) => new Date(d.startMs).getDate())).toEqual([
        24, 25, 26, 27, 28, 29, 30,
      ]);
      expect(w.days.every((d) => new Date(d.startMs).getHours() === 0)).toBe(true);
      const sun = w.days[5]!.segments[0]!;
      expect(sun.left).toBeGreaterThan(45);
      expect(sun.left).toBeLessThan(51);
      expect(sun.width).toBeCloseTo((60 / (23 * 60)) * 100, 1);
      expect(w.days[6]!.segments[0]!.left).toBeCloseTo(25, 1);
      expect(w.count).toBe(2);
      expect(w.minutes).toBe(120);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});

describe('the words around it', () => {
  it('names now as the usual range is learned: the weekday and the hour', () => {
    expect(weekdayLong(NOW)).toBe('Tuesday');
    expect(hourOf(local(8, 1, 37))).toBe('01:00');
    expect(hourOf(local(8, 23, 59))).toBe('23:00');
  });

  it('says a day by its short weekday, or null for today', () => {
    expect(shortDay(local(7, 23, 50), NOW)).toBe('Mon');
    expect(shortDay(local(8, 0, 5), NOW)).toBeNull();
  });
});

const change = (over: Partial<WhatChangedChange>): WhatChangedChange => ({
  at: iso(local(7, 22)),
  kind: 'job_run',
  name: 'cron.hourly',
  host: 'demo-server',
  facts: {},
  ...over,
});

describe('groupChanges', () => {
  it("groups a Server fleet's changes in its words, collapsing repeated names", () => {
    const runs = [
      ...Array.from({ length: 6 }, (_, i) => change({ at: iso(local(7, 19, i * 10)) })),
      change({ name: 'fwupd-refresh.timer' }),
      change({ name: 'fwupd-refresh.timer', at: iso(local(7, 23)) }),
      change({ name: 'apt-daily.timer' }),
    ];
    const restart = change({
      kind: 'service_restart',
      name: 'pm2-app.service',
      at: iso(local(7, 22, 14)),
    });
    const g = groupChanges([...runs, restart], 'server');
    expect(g.map((x) => x.id)).toEqual(['runs', 'services', 'failed', 'containers', 'ci']);
    expect(g[0]).toEqual({
      id: 'runs',
      count: 9,
      chips: [
        { name: 'cron.hourly', count: 6, at: null },
        { name: 'fwupd-refresh.timer', count: 2, at: null },
        { name: 'apt-daily.timer', count: 1, at: null },
      ],
    });
    // A lone service start or restart carries its time.
    expect(g[1]).toEqual({
      id: 'services',
      count: 1,
      chips: [{ name: 'pm2-app.service', count: 1, at: restart.at }],
    });
    for (const x of g.slice(2)) expect(x).toMatchObject({ count: 0, chips: [] });
  });

  it('puts starts and restarts of one service in one chip, and containers with images', () => {
    const g = groupChanges(
      [
        change({ kind: 'service_start', name: 'nginx.service' }),
        change({ kind: 'service_restart', name: 'nginx.service' }),
        change({ kind: 'service_failed', name: 'backup.service' }),
        change({ kind: 'compose', name: 'storefront' }),
        change({ kind: 'recreate', name: 'storefront-checkout-1' }),
        change({ kind: 'image', name: 'storefront-checkout-1' }),
        change({ kind: 'external', name: 'storefront' }),
      ],
      'server',
    );
    const by = Object.fromEntries(g.map((x) => [x.id, x]));
    expect(by.services!.chips).toEqual([{ name: 'nginx.service', count: 2, at: null }]);
    expect(by.failed!.count).toBe(1);
    expect(by.containers!.count).toBe(3);
    expect(by.containers!.chips[0]).toMatchObject({ name: 'storefront-checkout-1', count: 2 });
    expect(by.ci!.count).toBe(1);
  });

  it('adds the kinds without a fixed place only when they happened', () => {
    const g = groupChanges(
      [
        change({ kind: 'unit_changed', name: 'nginx.service' }),
        change({ kind: 'release', name: 'pm2' }),
        change({ kind: 'port_down', name: 'sw-access-2 · Gi1/0/14' }),
      ],
      'server',
    );
    expect(g.map((x) => x.id)).toEqual([
      'runs',
      'services',
      'failed',
      'containers',
      'ci',
      'units',
      'executables',
      'network',
    ]);
    expect(groupChanges([], 'server').map((x) => x.id)).toEqual([
      'runs',
      'services',
      'failed',
      'containers',
      'ci',
    ]);
  });

  it("groups a Kubernetes cluster's changes in its words, a workload with its namespace", () => {
    const g = groupChanges(
      [
        change({ kind: 'rollout', name: 'backend', namespace: 'shop', host: undefined }),
        change({ kind: 'rollout', name: 'backend', namespace: 'shop', host: undefined }),
        change({ kind: 'rollout', name: 'backend', namespace: 'billing', host: undefined }),
        change({ kind: 'scale', name: 'worker', namespace: 'shop', host: undefined }),
        change({ kind: 'external', name: 'backend', namespace: 'shop', host: undefined }),
      ],
      'kubernetes',
    );
    expect(g.map((x) => x.id)).toEqual(['rollouts', 'images', 'scaling', 'nodes', 'ci']);
    expect(g[0]!.chips).toEqual([
      { name: 'shop/backend', count: 2, at: null },
      { name: 'billing/backend', count: 1, at: null },
    ]);
    expect(g[1]).toMatchObject({ count: 0, chips: [] });
    const helm = groupChanges([change({ kind: 'release', name: 'shop' })], 'kubernetes');
    expect(helm.map((x) => x.id)).toEqual(['rollouts', 'images', 'scaling', 'nodes', 'ci', 'helm']);
  });
});

describe('causeDoneText', () => {
  const { t } = createAppI18n().global;
  const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
    n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

  it('words the linked change as it happened', () => {
    const c = (facts: Record<string, string | number | null>) => causeDoneText({ facts }, tr);
    expect(c({ change: 'service_restart', target: 'pm2-app.service', host: 'demo' })).toBe(
      'pm2-app.service restarted',
    );
    expect(c({ change: 'job_run', target: 'apt-daily.timer', host: 'demo' })).toBe(
      'apt-daily.timer ran',
    );
    expect(c({ change: 'scale', target: 'worker', from: 2, to: 5 })).toBe(
      'worker scaled from 2 to 5',
    );
    expect(c({ change: 'rollout', target: 'backend' })).toBe('backend rolled out');
  });
});
