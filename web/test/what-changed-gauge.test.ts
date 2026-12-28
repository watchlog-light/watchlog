// SPDX-License-Identifier: AGPL-3.0-only
// What changed's gauges (1.10.0): one scale per metric and one function that puts a value and
// its usual range on the track (from 0 for units that are never negative, a quarter of room on
// top, a value past the end clamped there, a stretch for a range of one value, none while still
// learning); and the live series as things in each platform's words, ordered by trouble, with
// the pill's counts, the kinds' counts and WatchLog's own parts left out when hidden.
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  gaugeScale,
  kindCounts,
  MIN_STRETCH,
  pillText,
  place,
  shownThings,
  things,
  THINGS_FIRST,
  THINGS_PAGE,
  usualHour,
  type LiveSeries,
} from '@/lib/what-changed-gauge';

const i18n = createAppI18n();
const tr = (k: string, v?: Record<string, unknown>) => i18n.global.t(k, v ?? {});

let next = 0;
const s = (over: Partial<LiveSeries>): LiveSeries => ({
  id: (++next).toString(16).padStart(16, '0'),
  key: 'workload.cpu.usage',
  unit: 'cores',
  object: { kind: 'workload', name: 'api', namespace: 'shop', workloadKind: 'Deployment' },
  peer: null,
  value: 0.2,
  usualLow: 0.1,
  usualHigh: 0.3,
  score: 0.5,
  state: 'inside',
  shade: 0,
  own: false,
  ...over,
});
const wl = (name: string, namespace = 'shop') =>
  ({ kind: 'workload', name, namespace, workloadKind: 'Deployment' }) as const;

describe('gaugeScale and place', () => {
  it('a range starting at 0: the stretch starts at the track’s start', () => {
    const scale = gaugeScale([{ value: 0.6, low: 0, high: 2 }]);
    expect(scale).toEqual({ min: 0, max: 2.5 });
    expect(place(scale, 0.6, [{ low: 0, high: 2 }])).toEqual({
      stretches: [{ left: 0, width: 80 }],
      dot: 24,
      clamped: null,
    });
  });

  it('a value far outside its range sits at the end, clamped', () => {
    const scale = gaugeScale([{ value: 2.9, low: 0.1, high: 0.3 }]);
    expect(scale.min).toBe(0);
    expect(scale.max).toBeCloseTo(0.375);
    expect(place(scale, 2.9, [{ low: 0.1, high: 0.3 }])).toEqual({
      stretches: [{ left: 26.7, width: 53.3 }],
      dot: 100,
      clamped: 'high',
    });
  });

  it('a missing range (still learning): no stretch, the values set the scale', () => {
    const scale = gaugeScale([
      { value: 5, low: null, high: null },
      { value: 10, low: null, high: null },
    ]);
    expect(scale).toEqual({ min: 0, max: 12.5 });
    expect(place(scale, 10, [])).toEqual({ stretches: [], dot: 80, clamped: null });
    // No value either: nothing on the track.
    expect(place(scale, null, [])).toEqual({ stretches: [], dot: null, clamped: null });
    // Nothing at all: a scale of 0–1 rather than a division by zero.
    expect(gaugeScale([{ value: null, low: null, high: null }])).toEqual({ min: 0, max: 1 });
  });

  it('equal low and high: a thin stretch that stays on the track', () => {
    const scale = { min: 0, max: 10 };
    expect(place(scale, 5, [{ low: 5, high: 5 }]).stretches[0]).toEqual({
      left: 50,
      width: MIN_STRETCH,
    });
    expect(place(scale, 10, [{ low: 10, high: 10 }]).stretches[0]).toEqual({
      left: 100 - MIN_STRETCH,
      width: 2,
    });
    // Everything 0: still a track.
    expect(gaugeScale([{ value: 0, low: 0, high: 0 }])).toEqual({ min: 0, max: 1 });
  });

  it('units that are never negative start at 0; a signed one gets room below', () => {
    expect(gaugeScale([{ value: 180, low: 160, high: 210 }])).toEqual({ min: 0, max: 262.5 });
    const signed = gaugeScale([{ value: -5, low: -10, high: 10 }]);
    expect(signed).toEqual({ min: -15, max: 15 });
    expect(place(signed, -40, [{ low: -10, high: 10 }])).toMatchObject({ dot: 0, clamped: 'low' });
    expect(place(signed, 0, [{ low: -10, high: 10 }])).toMatchObject({ dot: 50, clamped: null });
  });

  it('two usual ranges (ADR-347): a stretch each, the lower first, on one scale', () => {
    const v = things(
      [
        s({
          id: 'q',
          key: 'unit.cpu.usage',
          unit: 'cores',
          object: {
            kind: 'workload',
            name: 'worker.service',
            workloadKind: 'Service',
            host: 'srv-1',
          },
          value: 6,
          usualLow: 1,
          usualHigh: 1.5,
          busyLow: 3,
          busyHigh: 4,
        }),
      ],
      'server',
      false,
      tr,
    );
    const g = v.things[0]!.gauges[0]!;
    expect(g.place.stretches).toEqual([
      { left: 20, width: 10 },
      { left: 60, width: 20 },
    ]);
    expect(g.place.clamped).toBe('high');
    expect(g.usual).toBe('1.00–1.50 cores or 3.00–4.00 cores');
  });

  it('a ratio never passes 1', () => {
    expect(gaugeScale([{ value: 0.76, low: 0.71, high: 0.95 }], 1)).toEqual({ min: 0, max: 1 });
    expect(gaugeScale([{ value: 0.1, low: 0, high: 0.2 }], 1)).toEqual({ min: 0, max: 0.25 });
  });

  it('every gauge of one metric shares its scale', () => {
    const v = things(
      [
        s({
          key: 'host.memory.utilization',
          unit: 'ratio',
          object: { kind: 'host', name: 'a' },
          value: 0.2,
          usualLow: 0.1,
          usualHigh: 0.3,
        }),
        s({
          key: 'host.memory.utilization',
          unit: 'ratio',
          object: { kind: 'host', name: 'b' },
          value: 0.6,
          usualLow: 0.5,
          usualHigh: 0.7,
        }),
      ],
      'server',
      false,
      tr,
    );
    const [a, b] = v.things.map((t) => t.gauges[0]!.place);
    // Both on 0–0.875: b's stretch is to the right of a's.
    expect(a!.stretches[0]).toEqual({ left: 11.4, width: 22.9 });
    expect(b!.stretches[0]).toEqual({ left: 57.1, width: 22.9 });
  });
});

describe('things on Kubernetes', () => {
  const series = [
    s({ object: wl('backend'), state: 'outside', value: 2.9, usualLow: 0.1, usualHigh: 0.3 }),
    s({
      key: 'workload.memory.working_set',
      unit: 'bytes',
      object: wl('backend'),
      value: 4e8,
      usualLow: 3e8,
      usualHigh: 5e8,
    }),
    s({ object: wl('api'), state: 'near' }),
    s({ object: wl('web') }),
    s({
      key: 'node.cpu.utilization',
      unit: 'ratio',
      object: { kind: 'node', name: 'node-1' },
      value: 0.3,
      usualLow: 0.2,
      usualHigh: 0.4,
    }),
    s({
      key: 'edge.connections.rate',
      unit: 'per_second',
      object: wl('backend'),
      peer: 'postgres',
      value: 3,
      usualLow: 1,
      usualHigh: 4,
    }),
    s({
      key: 'edge.http.latency.p95',
      unit: 'seconds',
      object: wl('backend'),
      peer: 'postgres',
      value: 0.02,
      usualLow: 0.01,
      usualHigh: 0.03,
    }),
    s({
      key: 'redis.ops.rate',
      unit: 'per_second',
      object: { kind: 'service', name: 'Redis', id: 'r1' },
      value: 10,
      usualLow: 5,
      usualHigh: 20,
    }),
  ];

  it('groups by node, workload, connection and application, in the platform’s words', () => {
    const v = things(series, 'kubernetes', false, tr);
    expect(v.things.map((t) => [t.kind, t.name, t.where, t.gauges.length])).toEqual([
      ['workload', 'backend', 'shop', 2],
      ['workload', 'api', 'shop', 1],
      ['connection', 'backend → postgres', 'shop', 2],
      ['node', 'node-1', null, 1],
      ['application', 'Redis', null, 1],
      ['workload', 'web', 'shop', 1],
    ]);
    // CPU before memory; the connection's metrics in its own words.
    expect(v.things[0]!.gauges.map((g) => g.label)).toEqual(['CPU', 'Memory']);
    expect(v.things[2]!.gauges.map((g) => g.label)).toEqual([
      'p95 of calls to postgres',
      'Connections to postgres',
    ]);
    expect(v.things[0]!.gauges[0]).toMatchObject({
      now: '2.90 cores',
      usual: '0.10–0.30 cores',
      state: 'outside',
    });
    expect(v.byKind.map((k) => [k.kind, k.things, k.outside])).toEqual([
      ['node', 1, 0],
      ['workload', 3, 1],
      ['connection', 1, 0],
      ['application', 1, 0],
    ]);
  });

  it('counts for the pill', () => {
    const v = things(series, 'kubernetes', false, tr);
    expect(v.counts).toEqual({ inside: 6, near: 1, outside: 1, learning: 0, total: 8 });
    expect(pillText(v.counts, tr)).toBe('6 inside · 1 near the edge · 1 outside');
    const calm = things(
      Array.from({ length: 41 }, (_, i) => s({ object: wl(`w${i}`) })),
      'kubernetes',
      false,
      tr,
    );
    expect(pillText(calm.counts, tr)).toBe('41 of 41 inside');
    expect(pillText({ inside: 38, near: 0, outside: 2, learning: 0, total: 40 }, tr)).toBe(
      '38 inside · 2 outside',
    );
  });

  it('the episode’s own series don’t turn their kind amber', () => {
    const v = things(series, 'kubernetes', false, tr);
    const outsideId = series[0]!.id;
    expect(
      kindCounts(v.things, 'kubernetes', new Set([outsideId])).find((k) => k.kind === 'workload'),
    ).toMatchObject({ things: 3, outside: 0 });
  });
});

describe('things on a Server fleet', () => {
  const host = { kind: 'host', name: 'demo-server' } as const;
  const unit = (name: string) =>
    ({ kind: 'workload', name, workloadKind: 'Service', host: 'demo-server' }) as const;
  const series = [
    s({
      key: 'host.cpu.utilization',
      unit: 'ratio',
      object: host,
      value: 0.11,
      usualLow: 0.06,
      usualHigh: 0.19,
    }),
    s({
      key: 'host.memory.utilization',
      unit: 'ratio',
      object: host,
      value: 0.76,
      usualLow: 0.71,
      usualHigh: 0.79,
    }),
    s({ key: 'unit.cpu.usage', object: unit('nginx.service') }),
    s({
      key: 'unit.memory.working_set',
      unit: 'bytes',
      object: unit('pm2-app.service'),
      state: 'near',
    }),
    s({
      key: 'process.cpu.usage',
      object: {
        kind: 'workload',
        name: 'php-fpm',
        workloadKind: 'ProcessGroup',
        host: 'demo-server',
      },
    }),
    s({
      key: 'container.cpu.usage',
      object: {
        kind: 'container',
        name: 'storefront-checkout-1',
        host: 'demo-server',
        composeProject: 'storefront',
        composeService: 'checkout',
      },
    }),
    s({
      key: 'nginx.requests.rate',
      unit: 'per_second',
      object: { kind: 'service', name: 'Nginx', id: 'n1' },
    }),
    // An edge from a service, its kind unsaid: one more metric of nginx.service.
    s({
      key: 'edge.connections.rate',
      unit: 'per_second',
      object: { kind: 'workload', name: 'nginx.service', host: 'demo-server' },
      peer: 'pm2-app',
    }),
    // An edge from a source with no other metric: a process group of its own.
    s({
      key: 'edge.connections.rate',
      unit: 'per_second',
      object: { kind: 'workload', name: 'cron', host: 'demo-server' },
      peer: 'postgres',
      state: 'outside',
    }),
  ];

  it('groups by server, service, process group, container and application', () => {
    const v = things(series, 'server', false, tr);
    expect(v.things.map((t) => [t.kind, t.name, t.where, t.gauges.length])).toEqual([
      ['process', 'cron', 'demo-server', 1],
      ['service', 'pm2-app.service', 'demo-server', 1],
      ['server', 'demo-server', null, 2],
      ['application', 'Nginx', null, 1],
      ['service', 'nginx.service', 'demo-server', 2],
      ['process', 'php-fpm', 'demo-server', 1],
      ['container', 'storefront-checkout-1', 'storefront / checkout', 1],
    ]);
    expect(v.things[4]!.gauges.map((g) => g.label)).toEqual(['CPU', 'Connections to pm2-app']);
    expect(v.things[2]!.gauges[1]).toMatchObject({ label: 'Memory', now: '76%' });
    expect(v.byKind.map((k) => [k.kind, k.things, k.outside, k.near])).toEqual([
      ['server', 1, 0, 0],
      ['service', 2, 0, 1],
      ['process', 2, 1, 0],
      ['container', 1, 0, 0],
      ['application', 1, 0, 0],
    ]);
    expect(v.metrics).toBe(9);
  });

  it('a container without Compose says its server', () => {
    const v = things(
      [
        s({
          key: 'container.cpu.usage',
          object: { kind: 'container', name: 'redis', host: 'db-1' },
        }),
      ],
      'server',
      false,
      tr,
    );
    expect(v.things[0]).toMatchObject({ kind: 'container', name: 'redis', where: 'db-1' });
  });

  it('a container’s connections (no host on the edge) join that container', () => {
    const sessions = {
      kind: 'container' as const,
      name: 'app-sessions-1',
      composeProject: 'app',
      composeService: 'sessions',
    };
    const v = things(
      [
        s({ id: 'c1', key: 'container.cpu.usage', object: { ...sessions, host: 'demo-server' } }),
        s({ id: 'c2', key: 'edge.connections.rate', peer: 'redis', object: sessions }),
      ],
      'server',
      false,
      tr,
    );
    expect(v.things).toHaveLength(1);
    expect(v.things[0]!.gauges.map((g) => g.id).sort()).toEqual(['c1', 'c2']);
  });

  it('metrics still learning: grey, no range, not in the pill’s count', () => {
    const v = things(
      [
        s({
          key: 'unit.cpu.usage',
          object: unit('new.service'),
          usualLow: null as never,
          usualHigh: null as never,
        }),
        s({ key: 'unit.cpu.usage', object: unit('nginx.service') }),
      ],
      'server',
      false,
      tr,
    );
    const learning = v.things.flatMap((t) => t.gauges).find((g) => g.state === 'learning')!;
    expect(learning).toMatchObject({ usual: null, low: null, high: null });
    expect(learning.place.stretches).toEqual([]);
    expect(learning.place.dot).not.toBeNull();
    expect(v.counts).toMatchObject({ inside: 1, learning: 1, total: 1 });
    expect(pillText(v.counts, tr)).toBe('1 of 1 inside');
  });
});

describe('WatchLog’s own parts', () => {
  const series = [
    s({ object: wl('watchlog-backend', 'watchlog'), own: true, state: 'outside' }),
    s({ object: wl('api') }),
  ];
  it('hidden: left out of the things and the counts, still counted for the toggle', () => {
    const v = things(series, 'kubernetes', true, tr);
    expect(v.things.map((t) => t.name)).toEqual(['api']);
    expect(v.counts.total).toBe(1);
    expect(v.own).toBe(1);
  });
  it('shown: listed like any other thing', () => {
    const v = things(series, 'kubernetes', false, tr);
    expect(v.things.map((t) => t.name)).toEqual(['watchlog-backend', 'api']);
    expect(v.counts).toMatchObject({ outside: 1, total: 2 });
  });
});

describe('folding and the hour', () => {
  it('shows the first 5, then 60 a page', () => {
    expect(shownThings(300, false)).toBe(THINGS_FIRST);
    expect(shownThings(3, false)).toBe(3);
    expect(shownThings(300, true)).toBe(THINGS_PAGE);
    expect(shownThings(300, true, 2)).toBe(120);
    expect(shownThings(300, true, 9)).toBe(300);
  });
  it('names the hour of the week the usual range is for', () => {
    expect(usualHour(Date.UTC(2026, 11, 8, 1, 30), 'en', 'UTC')).toEqual({
      weekday: 'Tuesday',
      hour: '01:00',
    });
    expect(usualHour(Date.UTC(2026, 11, 8, 15, 0), 'en', 'UTC').hour).toBe('15:00');
  });
});
