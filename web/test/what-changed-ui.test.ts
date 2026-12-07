// SPDX-License-Identifier: AGPL-3.0-only
// What changed in the dashboard (ADR-199; v0.8 slice 3; the page rebuilt in 1.10.0, ADR-273): the page and the alert card on a
// Kubernetes cluster and a Server fleet, each in its own words; the windows and the demo's
// 24 hours; the states (learning, nothing, error); and the gate: Pro (and the demo) see the
// data, Cloud Free the upgrade page and a locked line to it, Community the upgrade page and no card,
// without asking the backend.
import type { AlertDetail, WhatChanged, WhatChangedRow } from '@watchlog/api-types';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '@/api/cloud';
import WhatChangedAlertCard from '@/components/what-changed/WhatChangedAlertCard.vue';
import {
  clampCustom,
  customBounds,
  metricText,
  objectContext,
  rangeText,
  whatChangedPath,
  whatChangedWindows,
} from '@/lib/what-changed';
import { useAuthStore } from '@/stores/auth';
import WhatChangedPage from '@/views/WhatChangedPage.vue';
import { FLEET } from './docker-fixtures';
import { LEARNED, learningAt, STARTING } from './learning-fixtures';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';

const NOW = Date.UTC(2026, 10, 17, 14, 10, 0);
const MIN = 60_000;
const nowS = NOW / 1000;
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const K8S = {
  ...FLEET,
  id: '01a1de8d-e52d-7188-9878-62ee5fd5309d',
  name: 'acme-prod',
  kind: 'kubernetes',
};
const ALERT_ID = '01a19300-0000-7000-8000-000000000042';
const CONFIG: CloudConfig = {
  signup: true,
  signupMode: 'public',
  providers: { github: false, google: false },
  turnstileSiteKey: null,
  passwordMinLength: 10,
  verifyGraceDays: 7,
  supportEmail: 'support@watchlog.io',
  sampleUrl: 'https://demo.watchlog.io',
};

const row = (over: Partial<WhatChangedRow>): WhatChangedRow =>
  ({
    id: '01a19300-0000-7000-8000-00000000000' + Math.floor(Math.random() * 10),
    since: iso(12 * MIN),
    until: null,
    key: 'workload.cpu.usage',
    unit: 'cores',
    subject: {},
    object: { kind: 'workload', name: 'api', namespace: 'shop', workloadKind: 'Deployment' },
    peer: null,
    usualLow: 0.3,
    usualHigh: 0.5,
    value: 0.9,
    peakScore: 8,
    peakAt: iso(10 * MIN),
    ...over,
  }) as WhatChangedRow;

const K8S_ROWS: WhatChangedRow[] = [
  row({
    id: 'a1',
    since: iso(12 * MIN),
    key: 'edge.connections.rate',
    unit: 'per_second',
    object: {
      kind: 'workload',
      name: 'reports-worker',
      namespace: 'shop',
      workloadKind: 'Deployment',
    },
    peer: 'postgres',
    usualLow: 0,
    usualHigh: 2,
    value: 85,
    peakScore: 40,
  }),
  row({
    id: 'a2',
    since: iso(10 * MIN),
    key: 'workload.http.latency.p95',
    unit: 'seconds',
    object: { kind: 'workload', name: 'checkout', namespace: 'shop', workloadKind: 'Deployment' },
    usualLow: 0.12,
    usualHigh: 0.18,
    value: 2.4,
    peakScore: 90,
  }),
  row({ id: 'a3', since: iso(9 * MIN), peakScore: 6 }),
  row({
    id: 'a4',
    since: iso(8 * MIN),
    key: 'node.cpu.utilization',
    unit: 'ratio',
    object: { kind: 'node', name: 'kind-worker' },
    usualLow: 0.2,
    usualHigh: 0.4,
    value: 0.71,
    until: iso(2 * MIN),
    peakScore: 5,
  }),
];
const DOCKER_ROWS: WhatChangedRow[] = [
  row({
    id: 'd1',
    key: 'container.memory.working_set',
    unit: 'bytes',
    object: {
      kind: 'container',
      name: 'shop-db-1',
      host: 'docker-01',
      composeProject: 'shop',
      composeService: 'db',
    },
    usualLow: 200 * 2 ** 20,
    usualHigh: 260 * 2 ** 20,
    value: 900 * 2 ** 20,
    peakScore: 12,
  }),
  row({
    id: 'd2',
    since: iso(9 * MIN),
    key: 'host.cpu.utilization',
    unit: 'ratio',
    object: { kind: 'host', name: 'docker-01' },
    peakScore: 5,
  }),
];

function answer(
  cluster: typeof K8S,
  rows: WhatChangedRow[],
  over: Partial<WhatChanged> = {},
): WhatChanged {
  return {
    cluster: { id: cluster.id, name: cluster.name, kind: cluster.kind },
    window: { from: iso(60 * MIN), to: iso(0), alert: null },
    sort: 'first',
    chart: {
      from: iso(60 * MIN),
      to: iso(0),
      step: 60,
      counts: Array(60)
        .fill(0)
        .map((_, i) => (i > 47 ? 3 : 0)),
    },
    rows,
    total: rows.length,
    truncated: false,
    learning: LEARNED,
    cause: {
      subject: rows.length ? 'workload:shop/Deployment/reports-worker' : null,
      likely: null,
    },
    ...over,
  } as WhatChanged;
}

const stillLearning = {
  ...LEARNED,
  series: {
    ...LEARNED.series,
    learning: 26,
    readyAt: new Date(NOW + 3 * 86_400_000).toISOString(),
  },
};

let mounted: VueWrapper | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  // The own-parts toggle is remembered in this browser.
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Edition = 'pro' | 'free' | 'community' | 'demo';
async function open(component: object, path: string, edition: Edition, props: object = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.user = { ...USER, role: 'viewer' };
  auth.cloud = edition === 'pro' || edition === 'free' ? CONFIG : null;
  auth.demoMode = edition === 'demo';
  const w = mount(component, {
    props,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  await flushPromises();
  return { w, plugins };
}

const wc = (cluster: string, q: Parameters<typeof whatChangedPath>[1] = { window: '1h' }) =>
  `GET /api/v1${whatChangedPath(cluster, q, NOW)}`;
const noAlerts = (id: string): Routes => {
  const empty = {
    status: 200,
    body: {
      alerts: [],
      nextCursor: null,
      counts: { firing: 0, critical: 0, warning: 0, pending: 0, silenced: 0, held: 0 },
    },
  };
  return {
    [`GET /api/v1/alerts?view=firing&clusterId=${id}&limit=5`]: empty,
    [`GET /api/v1/alerts?view=history&clusterId=${id}&limit=5`]: empty,
  };
};
const clusters = (c: object): Routes => ({
  'GET /api/v1/clusters': { status: 200, body: { clusters: [c] } },
});

describe('the lib', () => {
  it('offers around the alert only from an alert; every window fits the demo’s 24 hours', () => {
    expect(whatChangedWindows(false)).toEqual(['1h', '6h', 'custom']);
    expect(whatChangedWindows(true)).toEqual(['alert', '1h', '6h', 'custom']);
  });

  it('the custom range: at most 24 hours, not in the future, in the demo within its 24 hours', () => {
    expect(customBounds(false, NOW)).toEqual({ min: null, max: nowS });
    expect(customBounds(true, NOW)).toEqual({ min: nowS - 86_400, max: nowS });
    // Elsewhere: two days back is fine; 30 hours is cut to 24.
    expect(clampCustom(nowS - 49 * 3600, nowS - 48 * 3600, false, NOW)).toEqual({
      from: nowS - 49 * 3600,
      to: nowS - 48 * 3600,
    });
    expect(clampCustom(nowS - 30 * 3600, nowS, false, NOW)).toEqual({
      from: nowS - 86_400,
      to: nowS,
    });
    // The demo: a range two days back is moved into its last 24 hours, never asked for.
    const d = clampCustom(nowS - 49 * 3600, nowS - 48 * 3600, true, NOW)!;
    expect(d.from).toBeGreaterThanOrEqual(nowS - 86_400);
    expect(d.to - d.from).toBeLessThanOrEqual(86_400);
    expect(clampCustom(nowS - 3600, nowS + 3600, true, NOW)).toEqual({
      from: nowS - 3600,
      to: nowS,
    });
  });

  it('the request: the alert, 6 hours, a custom range, the order', () => {
    expect(whatChangedPath('c', { window: '1h' }, NOW)).toBe('/what-changed?cluster=c');
    expect(whatChangedPath('c', { window: '6h' }, NOW)).toBe(
      `/what-changed?cluster=c&from=${nowS - 21_600}`,
    );
    expect(whatChangedPath('c', { window: 'alert', alert: 'a', sort: 'furthest' }, NOW)).toBe(
      '/what-changed?cluster=c&alert=a&sort=furthest',
    );
    expect(whatChangedPath('c', { window: 'custom', from: 1, to: 2 }, NOW)).toBe(
      '/what-changed?cluster=c&from=1&to=2',
    );
  });

  it('words: the usual range with its unit once, the metric, the place in each platform', () => {
    expect(rangeText(0.12, 0.18, 'seconds')).toBe('120–180 ms');
    expect(rangeText(0.3, 0.5, 'cores')).toBe('0.30–0.50 cores');
    expect(rangeText(0, 2, 'per_second')).toBe('0–2/s');
    const tr = (k: string, v?: Record<string, unknown>) => `${k}${v?.peer ? `(${v.peer})` : ''}`;
    expect(metricText({ key: 'edge.connections.rate', peer: 'postgres' }, tr)).toBe(
      'whatChanged.metric.edge_connections_rate(postgres)',
    );
    const named = (k: string) => (k === 'metricNames.redis_ops_rate' ? 'Redis commands/s' : k);
    expect(metricText({ key: 'redis.ops.rate', peer: null }, named)).toBe('Redis commands/s');
    // A key with no name yet reads as the key.
    expect(metricText({ key: 'redis.new.key', peer: null }, named)).toBe('redis.new.key');
    expect(
      objectContext(
        { kind: 'workload', name: 'x', namespace: 'shop', workloadKind: 'Deployment' },
        tr,
      ),
    ).toBe('shop · Deployment');
    expect(objectContext({ kind: 'host', name: 'h' }, tr)).toBe('whatChanged.context.host');
  });
});

/** The live map's answer: the given series, scored 12 s ago. */
const live = (series: object[], learning = 0) => ({
  status: 200,
  body: { scoredAt: iso(12_000), learning, series },
});
const sq = (id: string, object: object, state: 'inside' | 'near' | 'outside', own = false) => ({
  id,
  key: 'workload.cpu.usage',
  unit: 'cores',
  object,
  peer: null,
  value: 0.9,
  usualLow: 0.3,
  usualHigh: 0.5,
  score: state === 'outside' ? 9 : state === 'near' ? 2.5 : 1,
  state,
  shade: state === 'inside' ? 1 : 2,
  own,
});
const liveUrl = (id: string) => `GET /api/v1/what-changed/live?cluster=${id}`;
const recentUrl = (id: string, own = false) =>
  `GET /api/v1/what-changed/recent?cluster=${id}${own ? '&own=show' : ''}`;
const wl = (namespace: string, name: string) => ({
  kind: 'workload',
  name,
  namespace,
  workloadKind: 'Deployment',
});

/** An answer with a story: a rollout, then reports-worker, then checkout along the calls. */
function told(cluster: typeof K8S, over: Partial<WhatChanged> = {}): WhatChanged {
  const rows = K8S_ROWS.slice(0, 2);
  return answer(cluster, K8S_ROWS, {
    episodes: [
      { from: iso(50 * MIN), to: iso(40 * MIN), count: 1 },
      { from: iso(12 * MIN), to: null, count: 2 },
    ],
    episode: 1,
    changes: [
      {
        at: iso(14 * MIN),
        kind: 'rollout',
        name: 'reports-worker',
        namespace: 'shop',
        facts: { from: '7', to: '8' },
      },
    ],
    story: {
      clauses: [
        {
          code: 'after_change',
          facts: {
            who: 'shop/reports-worker',
            key: 'edge.connections.rate',
            peer: 'postgres',
            x: 43,
            dir: 'up',
            gap: 2,
            change: 'rollout',
            target: 'reports-worker',
            host: null,
            namespace: 'shop',
          },
        },
        {
          code: 'then',
          facts: {
            who: 'shop/checkout',
            key: 'workload.http.latency.p95',
            peer: null,
            x: 13,
            dir: 'up',
            and: 0,
          },
        },
      ],
      chain: {
        nodes: [
          {
            kind: 'change',
            rowId: null,
            who: 'reports-worker',
            at: iso(14 * MIN),
            gapMin: null,
            linked: false,
          },
          {
            kind: 'first',
            rowId: 'a1',
            who: 'shop/reports-worker',
            at: iso(12 * MIN),
            gapMin: 2,
            linked: true,
          },
          {
            kind: 'then',
            rowId: 'a2',
            who: 'shop/checkout',
            at: iso(10 * MIN),
            gapMin: 2,
            linked: true,
          },
        ],
        more: 0,
        linked: true,
      },
      change: {
        at: iso(14 * MIN),
        kind: 'rollout',
        name: 'reports-worker',
        namespace: 'shop',
        facts: { from: '7', to: '8' },
      },
      cause: {
        state: 'change',
        change: {
          code: 'change',
          facts: {
            change: 'rollout',
            target: 'reports-worker',
            host: null,
            namespace: 'shop',
            at: iso(14 * MIN),
            gap: 2,
            who: 'shop/reports-worker',
          },
        },
      },
      checks: [
        { topic: 'node', code: 'node_ok', facts: {}, result: 'ok' },
        { topic: 'changes', code: 'changes_none', facts: {}, result: 'possible' },
      ],
      changes: [
        {
          at: iso(14 * MIN),
          kind: 'rollout',
          name: 'reports-worker',
          namespace: 'shop',
          facts: { from: '7', to: '8' },
        },
      ],
      rows,
      spark: [
        {
          rowId: 'a1',
          from: iso(42 * MIN),
          step: 60,
          values: Array.from({ length: 43 }, (_, i) => (i < 30 ? 1 : 85)),
        },
      ],
      calls: [{ from: 'a2', to: 'a1' }],
      alerts: [{ rowId: 'a1', id: ALERT_ID, startedAt: iso(2 * MIN) }],
    },
    ...over,
  } as Partial<WhatChanged>);
}

describe('the page on a Pro org', () => {
  it('Kubernetes: the verdict, what moved and when, why, around then, everything else, one metric', async () => {
    const { calls } = mockFetch({
      ...clusters(K8S),
      [wc(K8S.id)]: { status: 200, body: told(K8S, { learning: stillLearning }) },
      [`${wc(K8S.id)}&own=show`]: { status: 200, body: told(K8S, { learning: stillLearning }) },
      [`${wc(K8S.id)}&episode=${Math.floor((NOW - 50 * MIN) / 1000)}`]: {
        status: 200,
        body: told(K8S, { episode: 0 }),
      },
      [`${wc(K8S.id, { window: '1h', sort: 'furthest' })}`]: { status: 200, body: told(K8S) },
      [liveUrl(K8S.id)]: live(
        [
          sq('1', wl('shop', 'reports-worker'), 'outside'),
          sq('2', wl('shop', 'checkout'), 'near'),
          sq('3', wl('shop', 'api'), 'inside'),
          sq('4', wl('watchlog', 'watchlog-backend'), 'inside', true),
        ],
        26,
      ),
    });
    const { w, plugins } = await open(WhatChangedPage, `/what-changed?cluster=${K8S.id}`, 'pro');
    const text = (id: string) => w.get(`[data-testid="${id}"]`).text();
    expect(text('wc-cluster')).toBe('acme-prod · Kubernetes');
    expect(w.findAll('[data-testid="wc-windows"] button').map((b) => b.text())).toEqual([
      'Last hour',
      'Last 6 hours',
      'Custom',
    ]);
    expect(text('wc-live')).toBe('Comparing 3 metrics with their usual week · checked 12 s ago');
    expect(text('wc-own')).toBe("Hide WatchLog's own parts (1)");
    expect(w.get('[data-testid="wc-own"]').attributes('aria-checked')).toBe('true');
    // The verdict: how many, since when, the first mover in one sentence, the others along calls.
    expect(text('wc-verdict-count')).toBe('2 things are outside their usual range');
    expect(text('wc-verdict-when')).toMatch(/^Today since \d\d:\d\d · 12 min so far$/);
    expect(text('wc-verdict-headline')).toBe(
      'reports-worker is opening 43× its usual connections to postgres, right after it was rolled out.',
    );
    expect(text('wc-verdict-second')).toBe(
      'checkout followed 2 minutes later: checkout calls reports-worker.',
    );
    expect(text('wc-verdict-cause-title')).toBe('The rollout of reports-worker, 7 → 8');
    expect(text('wc-verdict-of')).toBe('2 of 2');
    // What moved, and when: in order, the chart where there are minutes, the call noted.
    const rows = w.findAll('[data-testid="wc-moved-row"]');
    expect(rows.map((r) => r.text().includes('reports-worker · connections'))).toEqual([
      true,
      false,
    ]);
    expect(rows[0]!.find('[data-testid="wc-moved-chart"]').exists()).toBe(true);
    expect(rows[0]!.get('[data-testid="wc-moved-multiple"]').text()).toBe('43×');
    expect(rows[1]!.get('[data-testid="wc-moved-call"]').text()).toContain(
      'checkout calls reports-worker',
    );
    // Why WatchLog thinks so: the check that found something first; around then, the linked one.
    expect(
      w.findAll('[data-testid="wc-why-check"]').map((c) => c.attributes('data-result')),
    ).toEqual(['possible', 'ok']);
    expect(w.findAll('[data-testid="wc-around-change"]')).toHaveLength(1);
    expect(w.findAll('[data-testid="wc-around-linked"]')).toHaveLength(1);
    // Everything else, with how many still learn; the foot.
    expect(text('wc-else-line')).toMatch(
      /^1 of 3 metrics are inside their usual range for a \w+ at \d\d:00\. 26 more are still learning, ready \w+ \d+ \w+\.$/,
    );
    expect(text('wc-foot')).toContain('Statistics only.');
    expect(w.text()).not.toMatch(/\bseries\b/);
    // A row opens its metric, by its own link.
    await rows[0]!.trigger('click');
    await flushPromises();
    expect(plugins.router.currentRoute.value.query.metric).toBe('a1');
    expect(document.body.querySelector('[data-testid="wc-metric-title"]')?.textContent).toContain(
      'reports-worker',
    );
    expect(document.body.querySelector('[data-testid="wc-metric-alert"]')).not.toBeNull();
    await plugins.router.replace({ query: { cluster: K8S.id } });
    await flushPromises();
    // Furthest out is the page's order too (`sort=furthest`).
    await w.get('[data-testid="wc-moved-sort-furthest"]').trigger('click');
    await flushPromises();
    expect(plugins.router.currentRoute.value.query.sort).toBe('furthest');
    await plugins.router.replace({ query: { cluster: K8S.id } });
    await flushPromises();
    // The stepper asks for the older episode by its start.
    await w.get('[data-testid="wc-verdict-prev"]').trigger('click');
    await flushPromises();
    expect(plugins.router.currentRoute.value.query.episode).toBe(
      String(Math.floor((NOW - 50 * MIN) / 1000)),
    );
    // The toggle: shown, remembered, asked with own=show.
    await w.get('[data-testid="wc-own"]').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.path.includes('own=show'))).toBe(true);
  });

  it('a Server fleet in its words; no clear cause says how many checks ran', async () => {
    mockFetch({
      ...clusters(FLEET),
      [wc(FLEET.id)]: {
        status: 200,
        body: told(FLEET, {
          story: {
            ...told(FLEET).story!,
            rows: DOCKER_ROWS,
            spark: [],
            calls: [],
            clauses: [
              {
                code: 'first',
                facts: { who: 'db-1', key: 'host.cpu.utilization', peer: null, x: 9, dir: 'up' },
              },
            ],
            change: null,
            changes: [],
            cause: { state: 'none', change: null },
          },
        }),
      },
      [liveUrl(FLEET.id)]: live([
        sq('1', { kind: 'host', name: 'app-1' }, 'inside'),
        sq(
          '2',
          { kind: 'workload', name: 'postgres', workloadKind: 'Service', host: 'db-1' },
          'outside',
        ),
        sq('3', { kind: 'host', name: 'db-1' }, 'inside'),
      ]),
    });
    const { w } = await open(WhatChangedPage, `/what-changed?cluster=${FLEET.id}`, 'pro');
    const text = (id: string) => w.get(`[data-testid="${id}"]`).text();
    expect(text('wc-cluster')).toBe('acceptance · Servers');
    expect(text('wc-verdict-headline')).toBe('db started using 3.5× its usual memory.');
    expect(text('wc-verdict-second')).toBe('docker-01 followed 3 minutes later.');
    const cause = text('wc-verdict-cause');
    expect(cause).toContain('No clear cause');
    expect(cause).toContain('2 checks ran');
    expect(text('wc-around')).toContain('Scheduled runs, services started, restarted or failed');
    expect(w.findAll('[data-testid="wc-else-pill"]').map((p) => p.text())).toEqual([
      'Servers2',
      'Services1',
    ]);
    expect(w.text()).not.toMatch(/\bseries\b/);
  });

  it('around an alert: the window named by its start; the page reads the alert’s window as a range', async () => {
    const alertAnswer = answer(K8S, K8S_ROWS, {
      window: {
        from: iso(80 * MIN),
        to: iso(5 * MIN),
        alert: { id: ALERT_ID, startedAt: '2026-11-17T14:02:00Z' },
      },
      cause: { subject: `alert:${ALERT_ID}`, likely: null },
    });
    const { calls } = mockFetch({
      ...clusters(K8S),
      [wc(K8S.id, { window: 'alert', alert: ALERT_ID })]: { status: 200, body: alertAnswer },
      [wc(K8S.id, {
        window: 'custom',
        from: Math.floor((NOW - 80 * MIN) / 1000),
        to: Math.floor((NOW - 5 * MIN) / 1000),
      })]: { status: 200, body: told(K8S) },
      [liveUrl(K8S.id)]: live([]),
    });
    const { w } = await open(
      WhatChangedPage,
      `/what-changed?cluster=${K8S.id}&alert=${ALERT_ID}`,
      'pro',
    );
    const buttons = w.findAll('[data-testid="wc-windows"] button');
    expect(buttons[0]!.text()).toMatch(/^Around the \d\d:\d\d alert$/);
    expect(buttons[0]!.attributes('aria-pressed')).toBe('true');
    // Asked by the alert, then its window as a range, which tells the episode.
    expect(
      calls.map((c) => c.path).filter((p) => p.startsWith('/api/v1/what-changed?')),
    ).toHaveLength(2);
    expect(w.find('[data-testid="wc-verdict"]').exists()).toBe(true);
  });

  it('states: learning, as usual with the last 7 days, as usual with none, an error with retry', async () => {
    mockFetch({
      ...clusters(K8S),
      [wc(K8S.id)]: [
        {
          status: 200,
          body: answer(K8S, [], { learning: learningAt('kubernetes', NOW - 86_400_000, NOW) }),
        },
      ],
    });
    let { w } = await open(WhatChangedPage, `/what-changed?cluster=${K8S.id}`, 'pro');
    expect(w.get('[data-testid="wc-learning"]').text()).toContain(
      'Learning what normal looks like for acme-prod.',
    );
    expect(w.find('[data-testid="wc-windows"]').exists()).toBe(false);
    expect(w.find('[data-testid="wc-now"]').exists()).toBe(false);
    mounted!.unmount();

    mockFetch({
      ...clusters(FLEET),
      [wc(FLEET.id)]: { status: 200, body: answer(FLEET, []) },
      [liveUrl(FLEET.id)]: live([sq('1', { kind: 'host', name: 'docker-01' }, 'inside')]),
      [recentUrl(FLEET.id)]: {
        status: 200,
        body: {
          episodes: [
            {
              from: iso(26 * 3_600_000),
              to: iso(26 * 3_600_000 - 20 * MIN),
              count: 2,
              clauses: [
                {
                  code: 'first',
                  facts: { who: 'db-1', key: 'host.cpu.utilization', peer: null, x: 9, dir: 'up' },
                },
              ],
              cause: null,
            },
          ],
          marks: [{ from: iso(26 * 3_600_000), to: iso(26 * 3_600_000 - 20 * MIN) }],
        },
      },
    });
    ({ w } = await open(WhatChangedPage, `/what-changed?cluster=${FLEET.id}`, 'pro'));
    const text = (id: string) => w.get(`[data-testid="${id}"]`).text();
    expect(text('wc-calm-pill')).toBe('As usual');
    expect(text('wc-calm-sentence')).toMatch(
      /^The one metric on acceptance matches what a \w+ at \d\d:00 usually looks like\./,
    );
    expect(text('wc-calm-summary')).toBe('Something changed once · 20 min in all');
    expect(w.findAll('[data-testid="wc-calm-mark"]')).toHaveLength(1);
    expect(text('wc-now-pill')).toBe('1 of 1 inside');
    expect(w.findAll('[data-testid="wc-now-thing"]')).toHaveLength(1);
    expect(w.findAll('[data-testid="wc-last-row"]')).toHaveLength(1);
    expect(text('wc-on-cluster')).toContain('On the servers, last hour');
    // Nothing of WatchLog's own here: no toggle to hide it.
    expect(w.find('[data-testid="wc-own"]').exists()).toBe(false);
    mounted!.unmount();

    mockFetch({
      ...clusters(FLEET),
      [wc(FLEET.id)]: { status: 200, body: answer(FLEET, []) },
      [liveUrl(FLEET.id)]: live([]),
      [recentUrl(FLEET.id)]: { status: 200, body: { episodes: [], marks: [] } },
    });
    ({ w } = await open(WhatChangedPage, `/what-changed?cluster=${FLEET.id}`, 'pro'));
    expect(w.get('[data-testid="wc-calm-none"]').text()).toBe(
      'Nothing left its usual range in the last 7 days.',
    );
    expect(w.get('[data-testid="wc-last-none"]').text()).toBe(
      'Nothing left its usual range in the last 7 days.',
    );
    mounted!.unmount();

    mockFetch({
      ...clusters(K8S),
      [wc(K8S.id)]: [
        { status: 500, body: { type: 'about:blank', title: 'Error', status: 500 } },
        { status: 200, body: told(K8S) },
      ],
      [liveUrl(K8S.id)]: live([]),
    });
    ({ w } = await open(WhatChangedPage, `/what-changed?cluster=${K8S.id}`, 'pro'));
    expect(w.text()).toContain("Couldn't load What changed.");
    await w.get('[data-testid="retry"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="wc-verdict"]').exists()).toBe(true);
  });
});

describe('the gate', () => {
  it('Cloud Free: the upgrade page, both kinds, after the 403', async () => {
    for (const c of [K8S, FLEET]) {
      mockFetch({
        ...clusters(c),
        [wc(c.id)]: {
          status: 403,
          body: {
            type: 'urn:watchlog:problem:pro-feature',
            title: 'Forbidden',
            status: 403,
            detail: 'What changed is part of Pro',
          },
        },
        ...noAlerts(c.id),
        'GET /api/v1/plan': { status: 404 },
        'GET /api/v1/users': {
          status: 200,
          body: { users: [], invites: [], smtp: false, audit: [] },
        },
      });
      const { w } = await open(WhatChangedPage, `/what-changed?cluster=${c.id}`, 'free');
      expect(w.get('[data-testid="wc-upgrade"]').attributes('data-access')).toBe('free');
      expect(w.find('[data-testid="wc-hero"]').exists()).toBe(false);
      mounted!.unmount();
      mounted = null;
    }
  });

  it('Community: the upgrade page, both kinds, and What changed is never asked', async () => {
    for (const c of [K8S, FLEET]) {
      const { calls } = mockFetch({ ...clusters(c), ...noAlerts(c.id) });
      const { w } = await open(WhatChangedPage, `/what-changed?cluster=${c.id}`, 'community');
      expect(w.get('[data-testid="wc-upgrade"]').attributes('data-access')).toBe('community');
      expect(w.text()).toContain('WatchLog Cloud Pro');
      expect(calls.some((x) => x.path.includes('what-changed'))).toBe(false);
      mounted!.unmount();
      mounted = null;
    }
  });
});

describe('the demo', () => {
  it('Kubernetes and Docker: the windows it allows; a custom range two days back is asked within 24 hours', async () => {
    for (const c of [K8S, FLEET]) {
      const from = nowS - 49 * 3600;
      const to = nowS - 48 * 3600;
      const clamped = clampCustom(from, to, true, NOW)!;
      const { calls } = mockFetch({
        ...clusters(c),
        [wc(c.id, { window: 'custom', ...clamped })]: { status: 200, body: answer(c, []) },
      });
      const { w } = await open(
        WhatChangedPage,
        `/what-changed?cluster=${c.id}&window=custom&from=${from}&to=${to}`,
        'demo',
      );
      expect(w.findAll('[data-testid="wc-windows"] button')).toHaveLength(3);
      const asked = calls.find((x) => x.path.includes('what-changed'))!;
      const f = Number(new URL(asked.path, 'http://x').searchParams.get('from'));
      expect(f).toBeGreaterThanOrEqual(nowS - 86_400);
      expect(w.get('[data-testid="wc-custom"]').text()).toContain(
        "Within the demo's last 24 hours.",
      );
      expect(w.get('[data-testid="wc-custom-from"]').attributes('min')).toBeTruthy();
      mounted!.unmount();
      mounted = null;
    }
  });
});

describe('"What changed around it" on an alert', () => {
  const alert = (cluster: typeof K8S) =>
    ({
      id: ALERT_ID,
      title: 'x',
      state: 'firing',
      severity: 'warning',
      startedAt: iso(20 * MIN),
      cluster: { id: cluster.id, name: cluster.name, kind: cluster.kind },
    }) as unknown as AlertDetail['alert'];
  const path = (c: typeof K8S) => wc(c.id, { window: 'alert', alert: ALERT_ID });

  it('Kubernetes and Docker on Pro: the first three rows and a link to the page around it', async () => {
    for (const [c, rows] of [
      [K8S, K8S_ROWS],
      [FLEET, DOCKER_ROWS],
    ] as const) {
      mockFetch({ [path(c)]: { status: 200, body: answer(c, [...rows]) } });
      const { w } = await open(WhatChangedAlertCard, '/alerts', 'pro', { alert: alert(c) });
      expect(w.get('[data-testid="wc-card"]').text()).toContain('What changed around it');
      expect(w.findAll('[data-testid="wc-row"]')).toHaveLength(Math.min(3, rows.length));
      const link = w.get('[data-testid="wc-card-link"]');
      expect(link.attributes('href')).toBe(`/what-changed?cluster=${c.id}&alert=${ALERT_ID}`);
      expect(link.text()).toContain(`${rows.length} thing`);
      if (rows.length > 3) expect(w.get('[data-testid="wc-card-more"]').text()).toBe('and 1 more');
      mounted!.unmount();
      mounted = null;
    }
  });

  it('nothing around it, and learning', async () => {
    mockFetch({ [path(FLEET)]: { status: 200, body: answer(FLEET, []) } });
    let { w } = await open(WhatChangedAlertCard, '/alerts', 'demo', { alert: alert(FLEET) });
    expect(w.get('[data-testid="wc-card-empty"]').text()).toContain('in this fleet');
    mounted!.unmount();
    mockFetch({
      [path(K8S)]: {
        status: 200,
        body: answer(K8S, [], { learning: STARTING }),
      },
    });
    ({ w } = await open(WhatChangedAlertCard, '/alerts', 'pro', { alert: alert(K8S) }));
    expect(w.get('[data-testid="wc-card-learning"]').text()).toContain('starts within a minute');
    expect(w.find('[data-testid="wc-card-link"]').exists()).toBe(false);
  });

  it('Cloud Free: one locked line to the page; Community: no card and no request', async () => {
    mockFetch({
      [path(K8S)]: {
        status: 403,
        body: { type: 'urn:watchlog:problem:pro-feature', title: 'Forbidden', status: 403 },
      },
    });
    let { w } = await open(WhatChangedAlertCard, '/alerts', 'free', { alert: alert(K8S) });
    expect(w.get('[data-testid="wc-card-locked"]').attributes('href')).toBe(
      `/what-changed?cluster=${K8S.id}`,
    );
    expect(w.find('[data-testid="wc-card"]').exists()).toBe(false);
    mounted!.unmount();
    const { calls } = mockFetch({});
    ({ w } = await open(WhatChangedAlertCard, '/alerts', 'community', { alert: alert(FLEET) }));
    expect(w.html()).not.toContain('wc-card');
    expect(calls).toHaveLength(0);
  });
});
