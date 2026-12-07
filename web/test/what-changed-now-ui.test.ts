// SPDX-License-Identifier: AGPL-3.0-only
// What changed's "Right now, against usual" and "Everything else is as usual" (1.10.0) on a
// Kubernetes cluster and a Server fleet, each in its own words: the things and their gauges
// (the blue stretch, the dot, "usually a – b", "still learning"), the pill, a gauge as a button
// that opens its metric, the first 5 things then the rest in place, 60 a page (300 workloads),
// WatchLog's own parts hidden and shown, and the line and pills of "Everything else".
import type { WhatChangedLive } from '@watchlog/api-types';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import WcEverythingElse from '@/components/what-changed/WcEverythingElse.vue';
import WcRightNow from '@/components/what-changed/WcRightNow.vue';
import { createAppI18n } from '@/i18n';

type LiveSeries = WhatChangedLive['series'][number];

// A Tuesday at 15:20, local time: the usual ranges are a Tuesday at 15:00's.
const NOW = new Date(2026, 11, 8, 15, 20).getTime();
const READY = new Date(2026, 11, 10, 10, 0).toISOString();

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
const live = (series: LiveSeries[]): WhatChangedLive => ({
  scoredAt: new Date(NOW - 12_000).toISOString(),
  learning: 0,
  series,
});

const K8S = live([
  s({ object: wl('backend'), state: 'outside', value: 2.9 }),
  s({
    key: 'workload.memory.working_set',
    unit: 'bytes',
    object: wl('backend'),
    value: 4e8,
    usualLow: 3e8,
    usualHigh: 5e8,
  }),
  s({ object: wl('api'), state: 'near', value: 0.33 }),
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
    key: 'redis.ops.rate',
    unit: 'per_second',
    object: { kind: 'service', name: 'Redis', id: 'r1' },
    value: 10,
    usualLow: 5,
    usualHigh: 20,
  }),
  s({ object: wl('watchlog-backend', 'watchlog'), own: true }),
]);

const HOST = 'demo-server';
const unit = (name: string) =>
  ({ kind: 'workload', name, workloadKind: 'Service', host: HOST }) as const;
const FLEET = live([
  s({
    key: 'host.cpu.utilization',
    unit: 'ratio',
    object: { kind: 'host', name: HOST },
    value: 0.11,
    usualLow: 0.06,
    usualHigh: 0.19,
  }),
  s({
    key: 'host.memory.utilization',
    unit: 'ratio',
    object: { kind: 'host', name: HOST },
    value: 0.76,
    usualLow: 0.71,
    usualHigh: 0.79,
  }),
  s({
    key: 'nginx.requests.rate',
    unit: 'per_second',
    object: { kind: 'service', name: 'Nginx', id: 'n1' },
    value: 1.4,
    usualLow: 0,
    usualHigh: 1.98,
  }),
  s({
    key: 'unit.cpu.usage',
    object: unit('nginx.service'),
    value: 0.04,
    usualLow: 0,
    usualHigh: 0.1,
  }),
  s({
    key: 'process.cpu.usage',
    object: { kind: 'workload', name: 'php-fpm', workloadKind: 'ProcessGroup', host: HOST },
  }),
  s({
    key: 'container.cpu.usage',
    object: {
      kind: 'container',
      name: 'storefront-checkout-1',
      host: HOST,
      composeProject: 'storefront',
      composeService: 'checkout',
    },
    value: 0.08,
    usualLow: 0,
    usualHigh: 0.2,
  }),
  // Still learning: no usual range yet.
  s({
    key: 'unit.memory.working_set',
    unit: 'bytes',
    object: unit('new.service'),
    value: 2e8,
    usualLow: null as never,
    usualHigh: null as never,
  }),
  s({ key: 'unit.cpu.usage', object: unit('watchlog-agent.service'), own: true }),
]);

function mountNow(props: Partial<InstanceType<typeof WcRightNow>['$props']>) {
  return mount(WcRightNow, {
    props: { live: K8S, kind: 'kubernetes', hideOwn: true, nowMs: NOW, ...props },
    global: { plugins: [createAppI18n()] },
  });
}
const names = (w: { findAll(s: string): { text(): string }[] }) =>
  w.findAll('[data-testid="wc-now-name"]').map((n) => n.text());

describe('Right now, against usual', () => {
  it('Kubernetes: workloads, connections, nodes and applications, the outside one first', async () => {
    const w = mountNow({});
    expect(w.text()).toContain('Right now, against usual');
    expect(w.get('[data-testid="wc-now-sub"]').text()).toBe(
      'The blue stretch is the usual range for a Tuesday at 15:00; the green dot is now. A dot inside the blue is as usual; outside, it turns amber.',
    );
    expect(w.get('[data-testid="wc-now-pill"]').text()).toBe(
      '4 inside · 1 near the edge · 1 outside',
    );
    expect(w.get('[data-testid="wc-now-pill"]').attributes('data-all-inside')).toBe('false');
    expect(names(w)).toEqual(['backend', 'api', 'backend → postgres', 'node-1', 'Redis']);
    expect(w.findAll('[data-testid="wc-now-context"]').map((c) => c.text())).toEqual([
      'Workload · shop',
      'Workload · shop',
      'Connection · shop',
      'Node',
      'Application',
    ]);
    const gauge = w.get('[data-testid="wc-now-gauge"]');
    expect(gauge.element.tagName).toBe('BUTTON');
    expect(gauge.attributes('data-state')).toBe('outside');
    expect(gauge.attributes('data-clamped')).toBe('high');
    expect(gauge.text()).toContain('CPU');
    expect(gauge.text()).toContain('usually 0.10–0.30 cores');
    expect(gauge.attributes('aria-label')).toContain('backend, CPU: 2.90 cores now');
    await gauge.trigger('click');
    expect(w.emitted('open')).toEqual([[K8S.series[0]!.id]]);
    // Five things or fewer: nothing to show more of.
    expect(w.find('[data-testid="wc-now-more"]').exists()).toBe(false);
  });

  it('a Server fleet: the server, its services, process groups, containers and applications', () => {
    const w = mountNow({ live: FLEET, kind: 'server', expanded: true });
    expect(names(w)).toEqual([
      'demo-server',
      'new.service',
      'Nginx',
      'nginx.service',
      'php-fpm',
      'storefront-checkout-1',
    ]);
    expect(w.findAll('[data-testid="wc-now-context"]').map((c) => c.text())).toEqual([
      'Server',
      'Service · demo-server',
      'Application',
      'Service · demo-server',
      'Process group · demo-server',
      'Container · storefront / checkout',
    ]);
    expect(w.get('[data-testid="wc-now-pill"]').text()).toBe('6 of 6 inside');
    expect(w.get('[data-testid="wc-now-pill"]').attributes('data-all-inside')).toBe('true');
    const memory = w.findAll('[data-testid="wc-now-gauge"]')[1]!;
    expect(memory.text()).toContain('Memory');
    expect(memory.text()).toContain('76%');
  });

  it('a metric still learning: a grey dot, no stretch, "still learning"', () => {
    const w = mountNow({ live: FLEET, kind: 'server', expanded: true });
    const learning = w.get('[data-testid="wc-now-gauge"][data-state="learning"]');
    expect(learning.text()).toContain('still learning');
    expect(learning.text()).not.toContain('usually');
    expect(learning.find('.bg-wc-stretch').exists()).toBe(false);
    expect(learning.get('[data-testid="wc-now-dot"]').classes()).toContain('bg-page-faint');
    expect(learning.attributes('aria-label')).toContain('still learning its usual range');
    // Inside ones: the blue stretch and a green dot.
    const inside = w.get('[data-testid="wc-now-gauge"][data-state="inside"]');
    expect(inside.find('.bg-wc-stretch').exists()).toBe(true);
    expect(inside.get('[data-testid="wc-now-dot"]').classes()).toContain('bg-wc-green');
  });

  it('300 workloads: the first 5, then the rest in place, 60 a page', async () => {
    const many = live(
      Array.from({ length: 300 }, (_, i) => [
        s({
          object: wl(`w${String(i).padStart(3, '0')}`),
          state: i === 250 ? 'outside' : 'inside',
        }),
        s({
          key: 'workload.memory.working_set',
          unit: 'bytes',
          object: wl(`w${String(i).padStart(3, '0')}`),
          value: 2e8,
          usualLow: 1e8,
          usualHigh: 3e8,
        }),
      ]).flat(),
    );
    const started = performance.now();
    const w = mountNow({ live: many });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(w.findAll('[data-testid="wc-now-thing"]')).toHaveLength(5);
    // The one outside comes first.
    expect(names(w)[0]).toBe('w250');
    const more = w.get('[data-testid="wc-now-more"]');
    expect(more.text()).toBe('Show all 600 metrics on 300 things');
    await more.trigger('click');
    expect(w.findAll('[data-testid="wc-now-thing"]')).toHaveLength(60);
    expect(w.get('[data-testid="wc-now-shown"]').text()).toBe('60 of 300 things');
    expect(w.get('[data-testid="wc-now-page"]').text()).toBe('Show 60 more');
    for (let i = 0; i < 4; i++) await w.get('[data-testid="wc-now-page"]').trigger('click');
    expect(w.findAll('[data-testid="wc-now-thing"]')).toHaveLength(300);
    expect(w.find('[data-testid="wc-now-page"]').exists()).toBe(false);
  });

  it('WatchLog’s own parts: left out when hidden, listed when shown', async () => {
    const w = mountNow({});
    expect(names(w)).not.toContain('watchlog-backend');
    await w.setProps({ hideOwn: false, expanded: true });
    expect(names(w)).toContain('watchlog-backend');
    expect(w.get('[data-testid="wc-now-pill"]').text()).toBe(
      '5 inside · 1 near the edge · 1 outside',
    );
    const fleet = mountNow({ live: FLEET, kind: 'server', hideOwn: false, expanded: true });
    expect(names(fleet)).toContain('watchlog-agent.service');
  });

  it('before the first answer, skeletons; with nothing scored, says so', () => {
    expect(mountNow({ live: null }).find('[data-testid="wc-now-things"]').exists()).toBe(false);
    expect(
      mountNow({ live: live([]) })
        .get('[data-testid="wc-now-none"]')
        .text(),
    ).toContain('No metric is scored yet');
  });
});

function mountElse(props: Partial<InstanceType<typeof WcEverythingElse>['$props']>) {
  return mount(WcEverythingElse, {
    props: {
      live: K8S,
      kind: 'kubernetes',
      hideOwn: true,
      learningCount: 0,
      readyAt: null,
      nowMs: NOW,
      ...props,
    },
    global: { plugins: [createAppI18n()] },
  });
}
/** A pill's words, as they read: "Workloads 171". */
const pillWords = (p: { findAll(s: string): { text(): string }[] }) =>
  p
    .findAll('span')
    .map((x) => x.text())
    .join(' ');

describe('Everything else is as usual', () => {
  // 251 metrics: 248 inside, the episode's 3 outside.
  const outside = [
    s({ object: wl('backend'), state: 'outside' }),
    s({ object: wl('postgres'), state: 'outside' }),
    s({ object: wl('api'), state: 'outside' }),
  ];
  const big = live([
    ...outside,
    ...Array.from({ length: 8 }, (_, i) =>
      s({
        key: 'node.cpu.utilization',
        unit: 'ratio',
        object: { kind: 'node', name: `node-${i}` },
        value: 0.3,
        usualLow: 0.2,
        usualHigh: 0.4,
      }),
    ),
    ...Array.from({ length: 168 }, (_, i) => s({ object: wl(`svc-${i}`) })),
    ...Array.from({ length: 42 }, (_, i) =>
      s({
        key: 'edge.connections.rate',
        unit: 'per_second',
        object: wl(`svc-${i}`),
        peer: 'postgres',
        value: 3,
        usualLow: 1,
        usualHigh: 4,
      }),
    ),
    ...Array.from({ length: 30 }, (_, i) =>
      s({
        key: 'redis.ops.rate',
        unit: 'per_second',
        object: { kind: 'service', name: `Redis ${i}`, id: `r${i}` },
        value: 10,
        usualLow: 5,
        usualHigh: 20,
      }),
    ),
  ]);

  it('Kubernetes: the line, the learning, a neutral pill per kind of thing', () => {
    const w = mountElse({
      live: big,
      learningCount: 4,
      readyAt: READY,
      exclude: outside.map((o) => o.id),
    });
    expect(w.get('h2').text()).toBe('Everything else is as usual');
    expect(w.get('[data-testid="wc-else-line"]').text()).toBe(
      '248 of 251 metrics are inside their usual range for a Tuesday at 15:00. 4 more are still learning, ready Thu 10 Dec.',
    );
    const pills = w.findAll('[data-testid="wc-else-pill"]');
    expect(pills.map(pillWords)).toEqual([
      'Nodes 8',
      'Workloads 171',
      'Connections 42',
      'Applications 30',
    ]);
    // The episode's own series don't turn Workloads amber.
    expect(pills.map((p) => p.attributes('data-outside'))).toEqual(['0', '0', '0', '0']);
    expect(pills[1]!.attributes('aria-label')).toBe('Workloads: 171, as usual');
  });

  it('without the episode set aside, the kind with something outside says so', () => {
    const w = mountElse({ live: big });
    expect(w.get('h2').text()).toBe('Everything else');
    const workloads = w.get('[data-testid="wc-else-pill"][data-kind="workload"]');
    expect(workloads.attributes('data-outside')).toBe('3');
    expect(workloads.find('.text-wc-amber').exists()).toBe(true);
    // No learning: the line alone.
    expect(w.get('[data-testid="wc-else-line"]').text()).toBe(
      '248 of 251 metrics are inside their usual range for a Tuesday at 15:00.',
    );
  });

  it('a Server fleet: servers, services, process groups, containers and applications', () => {
    const w = mountElse({ live: FLEET, kind: 'server', learningCount: 1, readyAt: null });
    expect(w.findAll('[data-testid="wc-else-pill"]').map(pillWords)).toEqual([
      'Servers 1',
      'Services 2',
      'Process groups 1',
      'Containers 1',
      'Applications 1',
    ]);
    expect(w.get('[data-testid="wc-else-line"]').text()).toBe(
      '6 of 6 metrics are inside their usual range for a Tuesday at 15:00. 1 more is still learning.',
    );
  });

  it('"Show them all" lists every thing below, in place; a gauge opens its metric', async () => {
    const w = mountElse({ live: big, exclude: outside.map((o) => o.id) });
    expect(w.find('[data-testid="wc-now"]').exists()).toBe(false);
    const toggle = w.get('[data-testid="wc-else-toggle"]');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(toggle.text()).toBe('Hide them');
    // Expanded from the start, without a title of its own: 60 things, then pages.
    expect(w.findAll('[data-testid="wc-now-thing"]')).toHaveLength(60);
    expect(w.get('[data-testid="wc-now"]').find('h2').exists()).toBe(false);
    await w.get('[data-testid="wc-now-gauge"]').trigger('click');
    expect(w.emitted('open')?.[0]?.[0]).toMatch(/^[0-9a-f]{16}$/);
    await toggle.trigger('click');
    expect(w.find('[data-testid="wc-now"]').exists()).toBe(false);
  });

  it('WatchLog’s own parts: counted only when shown', () => {
    expect(mountElse({}).get('[data-testid="wc-else-line"]').text()).toMatch(/^4 of 6 metrics/);
    expect(mountElse({ hideOwn: false }).get('[data-testid="wc-else-line"]').text()).toMatch(
      /^5 of 7 metrics/,
    );
  });
});
