// SPDX-License-Identifier: AGPL-3.0-only
// What changed when nothing is outside, on screen: the verdict with the last 7 days, the last
// times something changed (each opening its episode), and what WatchLog saw happen, on a
// Server fleet and a Kubernetes cluster; quiet with past episodes and quiet with none.
import type { WhatChangedChange, WhatChangedRecent } from '@watchlog/api-types';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import WcCalmVerdict from '@/components/what-changed/WcCalmVerdict.vue';
import WcLastTimes from '@/components/what-changed/WcLastTimes.vue';
import WcOnCluster from '@/components/what-changed/WcOnCluster.vue';
import { createPlugins } from './helpers';

const local = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
// Tuesday 8 December 2026, 01:00 local.
const NOW = local(8, 1);

type Episode = WhatChangedRecent['episodes'][number];
const EPISODES: Episode[] = [
  {
    from: iso(local(7, 23, 50)),
    to: iso(local(8, 0, 12)),
    count: 2,
    clauses: [
      {
        code: 'first',
        facts: { who: 'nginx', key: 'host.cpu.utilization', peer: null, x: 13, dir: 'up' },
      },
    ],
    cause: null,
  },
  {
    from: iso(local(6, 16, 4)),
    to: iso(local(6, 16, 31)),
    count: 1,
    clauses: [
      {
        code: 'first',
        facts: {
          who: 'pm2-app.service',
          key: 'unit.memory.working_set',
          peer: null,
          x: 1.8,
          dir: 'up',
        },
      },
    ],
    cause: {
      code: 'change',
      facts: {
        change: 'service_restart',
        target: 'pm2-app.service',
        host: 'demo-server',
        at: iso(local(6, 16, 1)),
        gap: 3,
        who: 'pm2-app.service',
      },
    },
  },
  {
    from: iso(local(4, 9, 20)),
    to: iso(local(4, 9, 44)),
    count: 3,
    clauses: [
      {
        code: 'first',
        facts: { who: 'demo-server', key: 'host.disk.io', peer: null, x: 9, dir: 'up' },
      },
    ],
    cause: {
      code: 'change',
      facts: { change: 'job_run', target: 'apt-daily.timer', host: 'demo-server', gap: 0 },
    },
  },
];
// The marks are the same episodes, oldest first.
const MARKS = EPISODES.map(({ from, to }) => ({ from, to })).reverse();

const change = (over: Partial<WhatChangedChange>): WhatChangedChange => ({
  at: iso(local(7, 22)),
  kind: 'job_run',
  name: 'cron.hourly',
  host: 'demo-server',
  facts: {},
  ...over,
});
const SERVER_CHANGES: WhatChangedChange[] = [
  ...Array.from({ length: 6 }, (_, i) => change({ at: iso(local(7, 19, i * 10)) })),
  change({ name: 'fwupd-refresh.timer' }),
  change({ name: 'fwupd-refresh.timer' }),
  change({ name: 'apt-daily.timer' }),
  change({ kind: 'service_restart', name: 'pm2-app.service', at: iso(local(7, 22, 14)) }),
];

let mounted: VueWrapper | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
});

async function show(component: object, props: object) {
  const plugins = await createPlugins('/');
  const w = mount(component, {
    props,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  return w;
}
const text = (w: VueWrapper, sel: string) => w.get(sel).text().replace(/\s+/g, ' ').trim();
/** An element's text nodes joined by one space: what the eye reads across its pieces. */
function words(el: Element): string {
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) out.push(n.textContent ?? '');
    n.childNodes.forEach(walk);
  };
  walk(el);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}
const wordsOf = (w: VueWrapper, sel: string) => words(w.get(sel).element);

describe('the verdict', () => {
  it('on a Server fleet: as usual, the sentence with the hour, the last 7 days marked', async () => {
    const w = await show(WcCalmVerdict, {
      total: 41,
      thing: 'demo-server',
      marks: MARKS,
      nowMs: NOW,
    });
    expect(text(w, '[data-testid="wc-calm-pill"]')).toBe('As usual');
    expect(w.get('h2').text()).toBe('Everything is behaving the way it usually does.');
    expect(text(w, '[data-testid="wc-calm-sentence"]')).toBe(
      'All 41 metrics on demo-server match what a Tuesday at 01:00 usually looks like. When one leaves its usual range for 10 minutes, it is listed here with what happened just before.',
    );
    expect(text(w, '[data-testid="wc-calm-summary"]')).toBe(
      '3 times something changed · 73 min in all',
    );
    const days = w.findAll('[data-testid="wc-calm-day"]');
    expect(days.map((d) => d.text())).toEqual(['Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Today']);
    // Mon 23:50 – 00:12 crosses midnight: its rest starts today's cell.
    expect(w.findAll('[data-testid="wc-calm-mark"]')).toHaveLength(4);
    expect(days[5]!.findAll('[data-testid="wc-calm-mark"]')).toHaveLength(1);
    expect(text(w, '[data-testid="wc-calm-last"]')).toBe('Last one: Mon 23:50, for 22 minutes.');
    expect(w.find('[data-testid="wc-calm-none"]').exists()).toBe(false);
    expect(w.get('[role="img"]').attributes('aria-label')).toBe(
      'The last 7 days: 3 stretches where something was outside its usual range',
    );
    // Only tokens: the marks amber, the pill's icon green; no amber or green background.
    expect(w.get('[data-testid="wc-calm-mark"]').classes()).toContain('bg-wc-amber');
    expect(w.html()).not.toMatch(/bg-wc-green|bg-page-amber|bg-page-green/);
  });

  it('on a Kubernetes cluster names the cluster', async () => {
    const w = await show(WcCalmVerdict, {
      total: 1280,
      thing: 'sample-cluster',
      marks: MARKS,
      nowMs: NOW,
    });
    expect(text(w, '[data-testid="wc-calm-sentence"]')).toContain(
      'All 1,280 metrics on sample-cluster match what a Tuesday at 01:00',
    );
  });

  it('with nothing in 7 days: empty cells and one line', async () => {
    const w = await show(WcCalmVerdict, {
      total: 41,
      thing: 'demo-server',
      marks: [],
      nowMs: NOW,
    });
    expect(w.findAll('[data-testid="wc-calm-day"]')).toHaveLength(7);
    expect(w.findAll('[data-testid="wc-calm-mark"]')).toHaveLength(0);
    expect(w.find('[data-testid="wc-calm-summary"]').exists()).toBe(false);
    expect(w.find('[data-testid="wc-calm-last"]').exists()).toBe(false);
    expect(text(w, '[data-testid="wc-calm-none"]')).toBe(
      'Nothing left its usual range in the last 7 days.',
    );
  });
});

describe('the last times something changed', () => {
  it('lists each episode with when, the sentence and the cause; a row opens it', async () => {
    const w = await show(WcLastTimes, { episodes: EPISODES, nowMs: NOW });
    expect(w.get('h2').text()).toBe('The last times something changed');
    const rows = w.findAll('[data-testid="wc-last-row"]');
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.element.tagName === 'BUTTON')).toBe(true);
    expect(rows[0]!.get('[data-testid="wc-last-when"]').text()).toBe('Mon 23:50 – 00:12');
    expect(rows[0]!.text()).toContain('2 things moved');
    expect(rows[0]!.get('[data-testid="wc-last-story"]').text()).toBe(
      "nginx's CPU moved first, to 13× usual.",
    );
    expect(rows[0]!.get('[data-testid="wc-last-nocause"]').text()).toBe('No clear cause');
    expect(rows[1]!.text()).toContain('1 thing moved');
    expect(rows[1]!.get('[data-testid="wc-last-cause"]').text()).toBe(
      'Likely cause: pm2-app.service restarted',
    );
    expect(rows[2]!.get('[data-testid="wc-last-cause"]').text()).toBe(
      'Likely cause: apt-daily.timer ran',
    );
    await rows[1]!.trigger('click');
    expect(w.emitted('select')).toEqual([[{ from: EPISODES[1]!.from, to: EPISODES[1]!.to }]]);
  });

  it('says an open episode is still going, today', async () => {
    const w = await show(WcLastTimes, {
      episodes: [{ ...EPISODES[0]!, from: iso(local(8, 0, 30)), to: null }],
      nowMs: NOW,
    });
    expect(w.get('[data-testid="wc-last-when"]').text()).toBe('Today since 00:30');
  });

  it('with none: one line', async () => {
    const w = await show(WcLastTimes, { episodes: [], nowMs: NOW });
    expect(w.findAll('[data-testid="wc-last-row"]')).toHaveLength(0);
    expect(text(w, '[data-testid="wc-last-none"]')).toBe(
      'Nothing left its usual range in the last 7 days.',
    );
  });
});

describe('what WatchLog saw happen', () => {
  it("on a Server fleet, in its words: counts, chips, a lone restart's time, none", async () => {
    const w = await show(WcOnCluster, { changes: SERVER_CHANGES, kind: 'server', hours: 6 });
    expect(w.get('h2').text()).toBe('On the servers, last 6 hours');
    const groups = w.findAll('[data-testid="wc-on-group"]');
    expect(groups.map((g) => g.attributes('data-group'))).toEqual([
      'runs',
      'services',
      'failed',
      'containers',
      'ci',
    ]);
    expect(wordsOf(w, '[data-group="runs"]')).toContain('Scheduled runs 9');
    expect(groups[0]!.findAll('[data-testid="wc-on-chip"]').map((c) => words(c.element))).toEqual([
      'cron.hourly ×6',
      'fwupd-refresh.timer ×2',
      'apt-daily.timer ×1',
    ]);
    expect(wordsOf(w, '[data-group="services"] [data-testid="wc-on-chip"]')).toBe(
      'pm2-app.service 22:14',
    );
    expect(wordsOf(w, '[data-group="containers"]')).toBe('Containers and images 0 none');
    expect(wordsOf(w, '[data-group="ci"]')).toBe('Deploys reported by CI 0 none');
  });

  it('on a Kubernetes cluster, in its words', async () => {
    const w = await show(WcOnCluster, {
      changes: [
        change({ kind: 'rollout', name: 'backend', namespace: 'shop', host: undefined }),
        change({ kind: 'scale', name: 'worker', namespace: 'shop', host: undefined }),
      ],
      kind: 'kubernetes',
      hours: 1,
    });
    expect(w.get('h2').text()).toBe('On the cluster, last hour');
    expect(w.findAll('[data-testid="wc-on-group"]').map((g) => words(g.element))).toEqual([
      'Rollouts 1 shop/backend ×1',
      'Image changes 0 none',
      'Scaling 1 shop/worker ×1',
      'Node changes 0 none',
      'Deploys reported by CI 0 none',
    ]);
  });

  it('shows eight names, then the rest on request', async () => {
    const many = Array.from({ length: 11 }, (_, i) => change({ name: `job-${i}.timer` }));
    const w = await show(WcOnCluster, { changes: many, kind: 'server', hours: 6 });
    expect(w.findAll('[data-group="runs"] [data-testid="wc-on-chip"]')).toHaveLength(8);
    const more = w.get('[data-testid="wc-on-more"]');
    expect(more.text()).toBe('+3 more');
    expect(more.attributes('aria-expanded')).toBe('false');
    await more.trigger('click');
    expect(w.findAll('[data-group="runs"] [data-testid="wc-on-chip"]')).toHaveLength(11);
    expect(w.get('[data-testid="wc-on-more"]').text()).toBe('Show fewer');
  });
});
