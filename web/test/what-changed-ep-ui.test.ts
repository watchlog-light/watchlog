// SPDX-License-Identifier: AGPL-3.0-only
// What changed's "changed" state, part by part: the verdict (likely cause, no clear cause, an
// ended episode, the stepper), what moved and when (rows, the shared clock, the linked change,
// "and N more"), why WatchLog thinks so, and what changed around then; Kubernetes and Server
// fleets.
import type {
  WhatChanged,
  WhatChangedChange,
  WhatChangedRow,
  WhatChangedStory,
} from '@watchlog/api-types';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import WcAround from '@/components/what-changed/WcAround.vue';
import WcMoved from '@/components/what-changed/WcMoved.vue';
import WcVerdict from '@/components/what-changed/WcVerdict.vue';
import WcWhy from '@/components/what-changed/WcWhy.vue';
import { createPlugins } from './helpers';

const T0 = Date.parse('2026-12-08T14:31:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const NOW = T0 + 68 * 60_000;

type Story = WhatChangedStory & { calls?: { from: string; to: string }[] };
type Answer = WhatChanged & { story: Story };

const row = (over: Partial<WhatChangedRow>): WhatChangedRow =>
  ({
    id: 'r1',
    since: at(0),
    until: null,
    key: 'workload.cpu.usage',
    unit: 'cores',
    subject: {},
    object: { kind: 'workload', name: 'backend', namespace: 'shop', workloadKind: 'Deployment' },
    peer: null,
    usualLow: 0.1,
    usualHigh: 0.2,
    value: 2.8,
    peakScore: 30,
    peakAt: at(5),
    ...over,
  }) as WhatChangedRow;

const ROLLOUT: WhatChangedChange = {
  at: at(-2),
  kind: 'rollout',
  name: 'backend',
  namespace: 'shop',
  facts: { from: '2.14.0', to: '2.15.0' },
};
const SCALED: WhatChangedChange = {
  at: at(-19),
  kind: 'scale',
  name: 'search-client',
  namespace: 'shop',
  facts: { from: 2, to: 3 },
};
const CI: WhatChangedChange = {
  at: at(-26),
  kind: 'external',
  name: 'storefront',
  facts: { title: 'storefront #418', source: null },
};

const spark = (rowId: string, leftAt: number) => ({
  rowId,
  from: at(-30),
  step: 60,
  values: Array.from({ length: 99 }, (_, i) => (i - 30 < leftAt ? 0.15 : 2.5)),
});

function base(story: Partial<Story>, over: Partial<WhatChanged> = {}): Answer {
  return {
    cluster: { id: 'c1', name: 'sample-cluster', kind: 'kubernetes' },
    window: { from: at(-300), to: at(68), alert: null },
    sort: 'first',
    chart: { from: at(-300), to: at(68), step: 60, counts: [] },
    rows: [],
    total: 0,
    truncated: false,
    learning: {} as WhatChanged['learning'],
    cause: { subject: 'workload:shop/backend', likely: null },
    own: 'hide',
    episodes: [
      { from: at(-200), to: at(-180), count: 1 },
      { from: at(0), to: null, count: 3 },
      { from: at(-100), to: at(-90), count: 1 },
    ],
    episode: 1,
    changes: [],
    story: {
      clauses: [],
      chain: { nodes: [], more: 0, linked: false },
      change: null,
      cause: { state: 'none', change: null },
      checks: [],
      changes: [],
      rows: [],
      spark: [],
      ...story,
    },
    ...over,
  } as Answer;
}

/** Kubernetes: backend rolled out, then postgres and api 8 minutes later along the calls. */
const K8S_ROWS = [
  row({ id: 'b' }),
  row({
    id: 'p',
    since: at(8),
    object: { kind: 'workload', name: 'postgres', namespace: 'shop', workloadKind: 'StatefulSet' },
    usualLow: 0.2,
    usualHigh: 0.4,
    value: 1.1,
  }),
  row({
    id: 'a',
    since: at(8),
    object: { kind: 'workload', name: 'api', namespace: 'shop', workloadKind: 'Deployment' },
    usualLow: 0.1,
    usualHigh: 0.25,
    value: 0.9,
  }),
];
const k8s = (over: Partial<Story> = {}, answer: Partial<WhatChanged> = {}) =>
  base(
    {
      change: ROLLOUT,
      cause: {
        state: 'change',
        change: {
          code: 'change',
          facts: {
            change: 'rollout',
            target: 'backend',
            namespace: 'shop',
            host: null,
            at: ROLLOUT.at,
            gap: 2,
            who: 'shop/backend',
          },
        },
      },
      checks: [
        { topic: 'changes', code: 'changes_none', facts: {}, result: 'explains' },
        { topic: 'node', code: 'node_ok', facts: {}, result: 'ok' },
        { topic: 'self', code: 'self_ok', facts: {}, result: 'not_run' },
      ] as Story['checks'],
      changes: [CI, SCALED, ROLLOUT],
      rows: K8S_ROWS,
      spark: [spark('b', 0), spark('p', 8), spark('a', 8)],
      calls: [
        { from: 'b', to: 'p' },
        { from: 'a', to: 'b' },
      ],
      ...over,
    },
    answer,
  );

/** Server fleets: nginx.service answering slower, nothing changed, six checks found nothing. */
const fleet = (ended = false) =>
  base(
    {
      rows: [
        row({
          id: 'n',
          since: at(0),
          until: ended ? at(9) : null,
          key: 'workload.http.latency.p95',
          unit: 'seconds',
          object: {
            kind: 'workload',
            name: 'nginx.service',
            host: 'web-1',
            workloadKind: 'Service',
          },
          usualLow: 0.05,
          usualHigh: 0.125,
          value: 1.75,
        }),
      ],
      checks: Array.from({ length: 6 }, () => ({
        topic: 'node',
        code: 'node_ok',
        facts: {},
        result: 'ok',
      })) as Story['checks'],
      changes: [
        {
          at: at(-12),
          kind: 'job_run',
          name: 'backup.timer',
          host: 'db-1',
          facts: { jobKind: 'timer', result: 'ok', seconds: 20 },
        },
      ],
    },
    {
      cluster: { id: 'c2', name: 'web-fleet', kind: 'server' },
      episodes: [{ from: at(0), to: ended ? at(9) : null, count: 1 }],
      episode: 0,
      cause: { subject: null, likely: null },
    },
  );

async function mountIt<T>(component: T, props: Record<string, unknown>) {
  const { router, i18n, pinia } = await createPlugins('/');
  return mount(component as never, {
    props: props as never,
    global: { plugins: [router, i18n, pinia] },
  });
}

describe('WcVerdict', () => {
  it('Kubernetes: the count, the time, the headline, who followed, the likely cause', async () => {
    const w = await mountIt(WcVerdict, {
      answer: k8s(),
      kind: 'kubernetes',
      clusterId: 'c1',
      nowMs: NOW,
    });
    expect(w.get('[data-testid="wc-verdict-count"]').text()).toBe(
      '3 things are outside their usual range',
    );
    expect(w.get('[data-testid="wc-verdict-when"]').text()).toMatch(
      /since \d\d:\d\d · 68 min so far$/,
    );
    expect(w.get('[data-testid="wc-verdict-headline"]').text()).toBe(
      'backend started using 14× its usual CPU, right after it was rolled out.',
    );
    const second = w.get('[data-testid="wc-verdict-second"]');
    expect(second.text()).toBe(
      'postgres and api followed 8 minutes later: backend calls postgres, and api calls backend.',
    );
    expect(second.findAll('b').map((b) => b.text())).toEqual(['postgres', 'api']);
    const cause = w.get('[data-testid="wc-verdict-cause"]');
    expect(cause.attributes('data-state')).toBe('likely');
    expect(cause.text()).toContain('Likely cause');
    expect(w.get('[data-testid="wc-verdict-cause-title"]').text()).toBe(
      'The rollout of backend, 2.14.0 → 2.15.0',
    );
    expect(w.get('[data-testid="wc-verdict-cause-why"]').text()).toMatch(
      /^At \d\d:\d\d, 2 minutes before backend’s CPU left its usual range\.$/,
    );
    expect(w.get('[data-testid="wc-verdict-evidence"]').text()).toBe('Open the evidence');
    expect(w.get('[data-testid="wc-verdict-goto"]').text()).toBe('Go to backend');
    expect(w.get('[data-testid="wc-verdict-goto"]').attributes('href')).toContain('wname=backend');
    await w.get('[data-testid="wc-verdict-evidence"]').trigger('click');
    expect(w.emitted('evidence')).toHaveLength(1);
  });

  it('the likely cause from the probable-cause engine', async () => {
    const a = k8s({ change: null, cause: { state: 'likely', change: null } });
    a.cause.likely = {
      rule: 'oom_limit',
      code: 'oom_limit',
      facts: { name: 'backend' },
      since: at(-2),
      headline: { code: 'oom_limit', facts: { name: 'backend' } },
      subject: 'workload:shop/backend',
    } as WhatChanged['cause']['likely'];
    const w = await mountIt(WcVerdict, {
      answer: a,
      kind: 'kubernetes',
      clusterId: 'c1',
      nowMs: NOW,
    });
    expect(w.get('[data-testid="wc-verdict-cause"]').attributes('data-state')).toBe('likely');
    expect(w.get('[data-testid="wc-verdict-cause-title"]').text()).not.toBe('');
    expect(w.get('[data-testid="wc-verdict-cause-title"]').text()).not.toContain('causes.');
  });

  it('the stepper: 2 of 3, each arrow selects its episode', async () => {
    const w = await mountIt(WcVerdict, {
      answer: k8s(),
      kind: 'kubernetes',
      clusterId: 'c1',
      nowMs: NOW,
    });
    expect(w.get('[data-testid="wc-verdict-of"]').text()).toBe('2 of 3');
    await w.get('[data-testid="wc-verdict-prev"]').trigger('click');
    await w.get('[data-testid="wc-verdict-next"]').trigger('click');
    expect(w.emitted('select')).toEqual([[at(-200)], [at(-100)]]);
  });

  it('Server fleets: no clear cause, how many checks ran, its value when alone', async () => {
    const w = await mountIt(WcVerdict, {
      answer: fleet(),
      kind: 'server',
      clusterId: 'c2',
      nowMs: T0 + 9 * 60_000,
    });
    expect(w.get('[data-testid="wc-verdict-count"]').text()).toBe(
      '1 thing is outside its usual range',
    );
    expect(w.find('[data-testid="wc-verdict-stepper"]').exists()).toBe(false);
    expect(w.get('[data-testid="wc-verdict-headline"]').text()).toBe(
      'nginx.service is answering 14× slower than it usually does at this hour.',
    );
    expect(w.get('[data-testid="wc-verdict-second"]').text()).toMatch(
      /^Its p95 response time is 1\.75 s; .+ Nothing else moved with it\.$/,
    );
    expect(w.get('[data-testid="wc-verdict-cause"]').attributes('data-state')).toBe('none');
    expect(w.get('[data-testid="wc-verdict-cause-title"]').text()).toBe(
      'Nothing changed on nginx.service just before.',
    );
    expect(w.get('[data-testid="wc-verdict-cause-why"]').text()).toContain(
      '6 checks ran; none found anything.',
    );
    expect(w.get('[data-testid="wc-verdict-evidence"]').text()).toBe('See the 6 checks');
    expect(w.get('[data-testid="wc-verdict-goto"]').text()).toBe('Go to nginx.service');
  });

  it('no check applies: no "See the 0 checks"; the count is what is still outside', async () => {
    const a = k8s({ change: null, cause: { state: 'none', change: null }, checks: [] });
    a.story!.rows = a.story!.rows.map((r, i) => (i === 0 ? { ...r, until: at(20) } : r));
    const w = await mountIt(WcVerdict, {
      answer: a,
      kind: 'kubernetes',
      clusterId: 'c1',
      nowMs: NOW,
    });
    expect(w.find('[data-testid="wc-verdict-evidence"]').exists()).toBe(false);
    expect(w.text()).not.toContain('0 checks');
    // backend came back; postgres and api are still outside.
    expect(w.get('[data-testid="wc-verdict-count"]').text()).toBe(
      '2 things are outside their usual range',
    );
  });

  it('an ended episode: past tense, the time range', async () => {
    const w = await mountIt(WcVerdict, {
      answer: fleet(true),
      kind: 'server',
      clusterId: 'c2',
      nowMs: NOW,
    });
    expect(w.get('[data-testid="wc-verdict-count"]').text()).toBe(
      '1 thing was outside its usual range',
    );
    expect(w.get('[data-testid="wc-verdict-when"]').text()).toMatch(/\d\d:\d\d – \d\d:\d\d$/);
    expect(w.get('[data-testid="wc-verdict-headline"]').text()).toBe(
      'nginx.service was answering 14× slower than it usually does at that hour.',
    );
  });
});

describe('WcMoved', () => {
  it('a row marks only the changes on its own thing; one that came back says how far it went', async () => {
    const story = k8s().story!;
    const restart: WhatChangedChange = {
      at: at(4),
      kind: 'scale',
      name: 'postgres',
      namespace: 'shop',
      facts: { from: 1, to: 2 },
    };
    const rows = story.rows.map((r, i) =>
      i === 2 ? { ...r, until: at(20), value: 0.01, usualLow: 0.1, usualHigh: 0.3 } : r,
    );
    const w = await mountIt(WcMoved, {
      answer: k8s({ changes: [...story.changes, restart], rows }),
      nowMs: NOW,
    });
    const shown = w.findAll('[data-testid="wc-moved-row"]');
    const marked = shown.map((r) => r.findAll('[data-testid="wc-moved-other-change"]').length);
    expect(marked).toEqual([0, 1, 0]);
    expect(shown[2]!.get('[data-testid="wc-moved-value"]').text()).toMatch(/^as low as /);
    expect(shown[0]!.get('[data-testid="wc-moved-value"]').text()).toMatch(/^now /);
  });

  it('Kubernetes: one row per metric, the shared clock, the linked change, calls, against usual', async () => {
    const w = await mountIt(WcMoved, { answer: k8s(), nowMs: NOW });
    const rows = w.findAll('[data-testid="wc-moved-row"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.text()).toContain('shop/backend');
    expect(rows[0]!.text()).not.toContain('+');
    expect(rows[1]!.text()).toContain('+8 min');
    expect(rows[1]!.get('[data-testid="wc-moved-call"]').text()).toBe('backend calls postgres');
    expect(rows[2]!.get('[data-testid="wc-moved-call"]').text()).toBe('api calls backend');
    expect(rows[0]!.find('[data-testid="wc-moved-call"]').exists()).toBe(false);
    expect(rows[0]!.get('[data-testid="wc-moved-multiple"]').text()).toBe('14×');
    expect(rows[0]!.get('[data-testid="wc-moved-value"]').text()).toBe('now 2.80 cores');
    const chart = rows[0]!.get('svg[role="img"]');
    expect(chart.attributes('aria-label')).toMatch(
      /^shop\/backend CPU: usually .+, 14× usual; outside since/,
    );
    expect(rows[0]!.findAll('[data-testid="wc-moved-inside"]').length).toBeGreaterThan(0);
    expect(rows[0]!.findAll('[data-testid="wc-moved-outside"]').length).toBe(1);
    // The rollout through every row; the two other changes are on things that didn't move, so
    // no row marks them ("Changed around then" lists them).
    expect(w.findAll('[data-testid="wc-moved-linked-line"]')).toHaveLength(3);
    expect(w.findAll('[data-testid="wc-moved-other-change"]')).toHaveLength(0);
    expect(w.get('[data-testid="wc-moved-change"]').text()).toMatch(
      /^Rollout · backend 2\.14\.0 → 2\.15\.0 · \d\d:\d\d$/,
    );
    expect(w.get('[data-testid="wc-moved-ticks"]').text()).toMatch(/now$/);
    expect(w.get('[data-testid="wc-moved-note"]').text()).toContain('The order is not proof.');
    expect(w.text()).not.toMatch(/series/i);
    await rows[1]!.trigger('click');
    expect(w.emitted('open')).toEqual([['p']]);
  });

  it('furthest out, rows without a chart, and N more in place', async () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      row({
        id: `m${i}`,
        since: at(i),
        object: { kind: 'workload', name: `w${i}`, namespace: 'shop' },
        peakScore: i,
      }),
    );
    const w = await mountIt(WcMoved, {
      answer: k8s({ rows: many, spark: [spark('m0', 0)], calls: [] }),
      nowMs: NOW,
    });
    expect(w.findAll('[data-testid="wc-moved-row"]')).toHaveLength(6);
    expect(w.findAll('[data-testid="wc-moved-nochart"]')).toHaveLength(5);
    const more = w.get('[data-testid="wc-moved-more"]');
    expect(more.text()).toBe('and 3 more');
    await more.trigger('click');
    expect(w.findAll('[data-testid="wc-moved-row"]')).toHaveLength(9);
    await w.get('[data-testid="wc-moved-sort-furthest"]').trigger('click');
    expect(w.findAll('[data-testid="wc-moved-row"]')[0]!.text()).toContain('shop/w8');
  });

  it('Server fleets, ended: "at most", the end time instead of now', async () => {
    const w = await mountIt(WcMoved, { answer: fleet(true), nowMs: NOW });
    const r = w.get('[data-testid="wc-moved-row"]');
    expect(r.text()).toContain('nginx.service · web-1');
    expect(r.get('[data-testid="wc-moved-value"]').text()).toBe('at most 1.75 s');
    expect(w.get('[data-testid="wc-moved-ticks"]').text()).not.toMatch(/now$/);
    expect(w.find('[data-testid="wc-moved-change"]').exists()).toBe(false);
  });
});

describe('WcWhy', () => {
  it('the checks that ran, found first; the evidence, the text, the MCP call', async () => {
    const w = await mountIt(WcWhy, { answer: k8s(), clusterName: 'sample-cluster' });
    const checks = w.findAll('[data-testid="wc-why-check"]');
    expect(checks.map((c) => c.attributes('data-result'))).toEqual(['explains', 'ok']);
    await w.get('[data-testid="wc-why-evidence"]').trigger('click');
    expect(w.find('[data-testid="wc-why-evidence-body"]').exists()).toBe(true);
    await w.get('[data-testid="wc-why-ask"]').trigger('click');
    expect(w.text()).toContain(
      'explain_problem(cluster: "sample-cluster", subject: "workload:shop/backend")',
    );
  });

  it('opens the evidence when the verdict asks (v-model:evidence)', async () => {
    const w = await mountIt(WcWhy, { answer: fleet(), clusterName: 'web-fleet', evidence: true });
    expect(w.find('[data-testid="wc-why-evidence-body"]').exists()).toBe(true);
    expect(w.findAll('[data-testid="wc-why-check"]')).toHaveLength(6);
  });
});

describe('WcAround', () => {
  it('Kubernetes: newest first, the linked one marked, the others not linked', async () => {
    const w = await mountIt(WcAround, { story: k8s().story, kind: 'kubernetes' });
    expect(w.get('[data-testid="wc-around-sub"]').text()).toContain(
      'Rollouts, image changes, scaling',
    );
    const items = w.findAll('[data-testid="wc-around-change"]');
    expect(items.map((i) => i.attributes('data-kind'))).toEqual(['rollout', 'scale', 'external']);
    expect(items[0]!.text()).toContain('Rollout · backend 2.14.0 → 2.15.0');
    expect(items[0]!.find('[data-testid="wc-around-linked"]').exists()).toBe(true);
    expect(items[0]!.text()).not.toContain('not linked');
    expect(items[1]!.text()).toContain('Scaled · search-client 2 → 3');
    expect(items[1]!.text()).toContain('shop · not linked to what moved');
    expect(items[2]!.text()).toContain('Deploy reported by CI · storefront #418');
    expect(items[2]!.text()).toContain('from your pipeline · not linked to what moved');
  });

  it('only 30 minutes before the first move to 5 after; six shown, the linked one kept', async () => {
    const story = k8s().story!;
    const busy: WhatChangedChange[] = Array.from({ length: 12 }, (_, i) => ({
      at: at(-29 + i),
      kind: 'job_run',
      name: `job-${i}`,
      namespace: 'shop',
      facts: {},
    }));
    const late: WhatChangedChange = { ...SCALED, at: at(30), name: 'late' };
    const w = await mountIt(WcAround, {
      story: { ...story, changes: [ROLLOUT, ...busy, late] },
      kind: 'kubernetes',
    });
    const names = () =>
      w.findAll('[data-testid="wc-around-change"]').map((i) => i.attributes('data-kind'));
    expect(names()).toHaveLength(6);
    expect(names()).toContain('rollout');
    expect(w.text()).not.toContain('late');
    const more = w.get('[data-testid="wc-around-more"]');
    expect(more.text()).toBe('Show all 13');
    await more.trigger('click');
    expect(names()).toHaveLength(13);
    expect(more.attributes('aria-expanded')).toBe('true');
  });

  it('Server fleets: the fleet words; nothing changed', async () => {
    const w = await mountIt(WcAround, { story: fleet().story, kind: 'server' });
    expect(w.get('[data-testid="wc-around-sub"]').text()).toContain('Scheduled runs');
    expect(w.get('[data-testid="wc-around-change"]').text()).toContain(
      'Scheduled run · backup.timer',
    );
    expect(w.get('[data-testid="wc-around-change"]').text()).toContain('db-1 · not linked');
    const empty = await mountIt(WcAround, {
      story: { ...fleet().story, changes: [] },
      kind: 'server',
    });
    expect(empty.get('[data-testid="wc-around-empty"]').text()).toBe(
      'Nothing changed from 30 minutes before to 5 minutes after.',
    );
  });
});
