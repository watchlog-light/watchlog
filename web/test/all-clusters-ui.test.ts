// SPDX-License-Identifier: AGPL-3.0-only
// All clusters and fleets (ADR-226): the page's words (the status sentence, the tiles, the kind
// lines, housekeeping), its states (problems, healthy, loading, one cluster), the merged row
// with a chip per place, the filter and range in the URL and the request, the upgrade card for
// Cloud Free and Community, the sidebar's list, the switcher's first item and the landing rule.
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { AllClusters } from '@watchlog/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '@/api/cloud';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import { createAppI18n } from '@/i18n';
import {
  countCell,
  showsProLabel,
  allClustersPath,
  chores,
  countLine,
  hero,
  kindLine,
  sparkPath,
  tiles,
} from '@/lib/all-clusters';
import { arrangeClusters } from '@/lib/all-clusters-board';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { installLandingRule, routes } from '@/router';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';
import AllClustersPage from '@/views/VitalsPage.vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins, listedOptions } from './helpers';
import ClusterSwitcher from '@/components/layout/ClusterSwitcher.vue';

const i18n = createAppI18n();
/** Text with its runs of white space as one space. */
const words = (t: string) => t.replace(/\s+/g, ' ').trim();
const tr = (k: string, v?: Record<string, unknown>) => i18n.global.t(k, v ?? {});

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

/** The design's org with something to do: the example data, as the API answers it. */
const ATTENTION: AllClusters = structuredClone(EXAMPLE);
/** The same org, everything healthy. */
const HEALTHY: AllClusters = {
  ...structuredClone(EXAMPLE),
  clusters: EXAMPLE.clusters.map((c) => ({
    ...c,
    status: 'healthy' as const,
    reporting: { live: c.reporting.total, total: c.reporting.total },
    problems: { critical: 0, warning: 0 },
  })),
  hosts: { ...EXAMPLE.hosts, notReporting: 0 },
  problems: [],
  whatChanged: { rows: [], total: 0, learning: [] },
  lastResolved: {
    title: 'Disk on pg-02',
    cluster: EXAMPLE.clusters[3]!,
    resolvedAt: '2026-11-19T14:20:00Z',
    durationSeconds: 3 * 3600,
  },
};

describe('the words', () => {
  it('the status sentence names a shared problem and a silent server', () => {
    const h = hero(ATTENTION, 'all', tr);
    expect(h.healthy).toBe(false);
    // Every cluster that isn't healthy (ADR-227): 3 critical and 2 warning.
    expect(h.title).toBe('5 clusters and fleets need attention');
    // One problem per alert item (1.22.0): none is shared, so the silent server is named.
    expect(h.sub).toBe('3 critical · 2 warning · office-tools has a silent server');
    // A problem open in two places (none since 1.9.0) would still be named first.
    const [staging, prod] = ATTENTION.problems;
    const shared = {
      ...ATTENTION,
      problems: [{ ...staging!, places: [...staging!.places, ...prod!.places] }],
    };
    expect(hero(shared, 'all', tr).sub).toBe(
      '3 critical · 2 warning · acme-staging and acme-prod share one problem',
    );
  });

  it('everything healthy: all N, the hosts reporting, nothing unusual', () => {
    const h = hero(HEALTHY, 'all', tr);
    expect(h).toEqual({
      healthy: true,
      title: 'All 6 clusters and fleets are healthy',
      sub: '30 nodes and servers reporting · nothing out of its usual range',
    });
    const one = hero({ ...HEALTHY, clusters: HEALTHY.clusters.slice(0, 1) }, 'kubernetes', tr);
    expect(one.title).toBe('The cluster or fleet is healthy');
    expect(one.sub).toMatch(/^12 nodes reporting/);
  });

  it('the worst problem when nothing is shared and nobody is silent', () => {
    const s = {
      ...ATTENTION,
      problems: ATTENTION.problems.filter((p) => p.places.length === 1),
      clusters: ATTENTION.clusters.map((c) => ({
        ...c,
        reporting: { live: c.reporting.total, total: c.reporting.total },
      })),
    };
    expect(hero(s, 'all', tr).sub).toBe(
      '3 critical · 2 warning · acme-staging: payments-api is crash-looping',
    );
  });

  it('the tiles', () => {
    const t = tiles(ATTENTION, 'all', '24h', tr);
    expect(t.map((x) => [x.label, x.value, x.sub])).toEqual([
      ['Clusters and fleets', '6', '3 critical · 2 warning · 1 healthy'],
      ['Nodes and servers', '30', '1 not reporting'],
      ['Open problems', '6', '3 critical · 3 warning'],
      ['Alerts sent, 24h', '9', 'Telegram 5 · Slack 3 failed · Email 1'],
      ['Certificates expiring, 14 days', '3', 'acme-prod 1 · acme-staging 1 · office-tools 1'],
      ['Scheduled jobs failing', '3', 'report-builder · backup.service'],
    ]);
    expect(tiles(HEALTHY, 'server', '24h', tr)[2]!.sub).toBe('3 resolved this week');
    expect(tiles(HEALTHY, 'server', '24h', tr)[1]!.label).toBe('Servers');
  });

  it('each kind in its own words, and the three server sources', () => {
    const [prod, , office, db] = ATTENTION.clusters;
    expect(kindLine(prod!, tr)).toBe('Kubernetes 1.34 · 12 nodes');
    expect(kindLine(db!, tr)).toBe('Server fleet · 3 servers · PostgreSQL');
    expect(kindLine(office!, tr)).toBe('Server fleet · 2 servers · 4 services, 2 process groups');
    expect(
      kindLine(
        { ...office!, sources: { services: 0, processGroups: 0, containers: 7, applications: [] } },
        tr,
      ),
    ).toBe('Server fleet · 2 servers · 7 containers');
    expect(countLine(office!, tr)).toBe('1 of 2 reporting');
    expect(countLine(prod!, tr)).toBe('12 nodes');
  });

  it('the "Pro" label shows only where the page is an upgrade card', () => {
    const o = { isCloud: true, demo: false, proFeatures: false, access: null };
    expect(showsProLabel(o)).toBe(true);
    expect(showsProLabel({ ...o, proFeatures: true })).toBe(false);
    expect(showsProLabel({ ...o, access: 'pro' as const })).toBe(false);
    expect(showsProLabel({ ...o, isCloud: false, proFeatures: null })).toBe(true);
    expect(showsProLabel({ ...o, isCloud: false, demo: true })).toBe(false);
  });

  it('the sparkline skips gaps and stays in its box', () => {
    expect(
      sparkPath([
        [0, 0],
        [1, 1],
      ]),
    ).toBe('M0.0 26.0 L96.0 2.0');
    expect(
      sparkPath([
        [0, 0.5],
        [1, null],
        [2, 0.5],
      ]),
    ).toBe('M0.0 14.0 M96.0 14.0');
    expect(sparkPath([[0, 2]])).toBe('');
  });

  it('housekeeping, in the order of the design', () => {
    const c = chores(ATTENTION.housekeeping, tr);
    expect(c.map((x) => x.title)).toEqual([
      '4 agents in shop-servers run an older version',
      'Slack is failing',
      'acme-staging sends alerts nowhere',
      'eBPF is off on 2 nodes in eu-edge',
    ]);
    expect(c[1]!.body).toBe('The webhook answers 404. Still delivering: Telegram, Email.');
    expect(c[3]!.body).toBe('kernel 5.4 without BTF; everything but the service map works there.');
  });
});

let mounted: VueWrapper | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

type Edition = 'pro' | 'free' | 'community';
const get = (range = 86_400, kind: 'all' | 'kubernetes' | 'server' = 'all') =>
  `GET /api/v1${allClustersPath(range, kind)}`;

async function open(
  path: string,
  edition: Edition,
  routes: Routes,
  role: 'owner' | 'admin' | 'viewer' = 'owner',
  view: 'map' | 'list' = 'list',
) {
  const { calls } = mockFetch(routes);
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.user = { ...USER, role };
  // Vitals (1.14.0): these tests are of the List, the page as it was; the map has its own.
  localStorage.setItem(`watchlog.vitals.view.${USER.id}`, view);
  auth.cloud = edition === 'community' ? null : CONFIG;
  // The plan isn't known here (null): the server's answer decides, as these tests check.
  usePlanStore().loaded = true;
  const w = mount(AllClustersPage, {
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  await flushPromises();
  return { w, plugins, calls };
}

/** A Kubernetes cluster whose rows show the tile order, an empty row and the ends. */
function boardData(): AllClusters {
  const s = structuredClone(ATTENTION);
  const c = s.clusters[0]!;
  const ref = { id: c.id, name: c.name, kind: c.kind };
  const tile = (name: string, status: 'critical' | 'warning' | 'healthy') => ({
    subject: {
      kind: 'workload' as const,
      name,
      namespace: 'shop',
      id: null,
      type: 'Deployment',
      cluster: ref,
    },
    status,
    problem: status === 'healthy' ? null : `${name} is crash-looping`,
    problemId: null,
  });
  c.tiles.workloads = {
    total: 20,
    items: [
      tile('api', 'critical'),
      tile('audit', 'warning'),
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((n) => tile(n, 'healthy')),
    ],
    healthyMore: 12,
  };
  c.tiles.jobs = { total: 0, items: [], healthyMore: 0 };
  return s;
}
const chartPath = (p: AllClusters) =>
  `GET /api/v1/alerts/${p.problems[0]!.alerts[0]!.id}/chart?range=86400`;
const CHART = {
  window: { from: 0, to: 3600 },
  panels: [
    {
      id: 'metric',
      kind: 'line',
      metric: null,
      unit: 'count',
      lines: [
        {
          name: 'x',
          points: [
            [0, 0],
            [1800, 0],
            [3600, 2],
          ],
        },
      ],
      thresholds: [],
      rows: [],
      more: 0,
    },
  ],
  markers: [],
  firing: null,
  episodes: [],
  gaps: [],
  silent: null,
  ruleChanged: null,
};

describe('the page', () => {
  it('fix this first, across everything, the panels, then these, What changed', async () => {
    const s = boardData();
    const { w } = await open('/vitals', 'pro', {
      [get()]: { status: 200, body: s },
      [chartPath(s)]: { status: 200, body: CHART },
    });
    expect(w.get('[data-testid="ac-title"]').text()).toBe('Vitals');
    const fix = w.get('[data-testid="fix-first"]');
    expect(fix.text()).toContain('Fix this first');
    expect(fix.text()).toContain('payments-api is crash-looping');
    expect(fix.text()).toContain('Critical · acme-staging · started');
    expect(fix.get('[data-testid="ac-fix-chart"]').text()).toContain('2 now');
    const across = w.get('[data-testid="across"]').text();
    expect(across).toContain('6 clusters and fleets, right now');
    expect(across).toContain('1 down, 2 degraded');
    expect(across).toContain('6 alerts, one problem for each rule on each thing');
    expect(across).not.toContain('Also counted');
    // Problems first: the critical clusters, then the warning ones; at most 4 → all panels.
    const panels = w.findAll('[data-testid="ac-cluster"]');
    expect(panels).toHaveLength(5);
    expect(w.findAll('[data-testid="ac-folded-row"]').map((r) => r.text())).toEqual([
      expect.stringContaining('eu-edge'),
    ]);
    expect(w.findAll('[data-testid="ac-next"]')).toHaveLength(5);
    expect(w.get('[data-testid="ac-next"]').text()).toContain('2');
    expect(w.findAll('[data-testid="ac-change"]')).toHaveLength(2);
    expect(w.get('[data-testid="ac-change"]').text()).toContain('3.4×');
    expect(w.find('[data-testid="ac-upgrade"]').exists()).toBe(false);
  });

  it('a row: problems, the healthy ones, then "All workloads"; a row with nothing is left out', async () => {
    const s = boardData();
    const { w } = await open('/vitals', 'pro', {
      [get()]: { status: 200, body: s },
      [chartPath(s)]: { status: 200, body: CHART },
    });
    const panel = w
      .findAll('[data-testid="ac-cluster"]')
      .find((p) => p.attributes('data-cluster') === 'acme-prod')!;
    const row = panel.get('[data-testid="ac-row-workloads"]');
    const tiles = row.findAll('[data-testid="ac-tile"]');
    expect(tiles.map((t) => t.attributes('data-status'))).toEqual([
      'critical',
      'warning',
      ...Array(6).fill('healthy'),
    ]);
    expect(tiles[0]!.attributes('href')).toContain('wname=api');
    expect(row.get('[data-testid="ac-all"]').text()).toBe('All workloads');
    expect(row.find('[data-testid="ac-more"]').exists()).toBe(false);
    expect(row.get('[data-testid="ac-tip"]').text()).toBe('api is crash-looping');
    expect(panel.find('[data-testid="ac-row-jobs"]').exists()).toBe(false);
    expect(panel.get('[data-testid="ac-row-certificates"] [data-testid="ac-more"]').text()).toBe(
      '1 more, healthy',
    );
  });

  it('every badge is a neutral pill: no coloured background, only the icon has colour', async () => {
    const s = boardData();
    const { w } = await open('/vitals', 'pro', {
      [get()]: { status: 200, body: s },
      [chartPath(s)]: { status: 200, body: CHART },
    });
    const badges = [
      ...w.findAll('[data-testid="ac-tile"]'),
      ...w.findAll('[data-testid="ac-pill"]'),
      w.get('[data-testid="ac-fix-chip"]'),
    ];
    expect(badges.length).toBeGreaterThan(10);
    for (const b of badges) {
      const cls = b.classes().join(' ');
      expect(cls).toContain('bg-surface-1');
      expect(cls).not.toMatch(/\b(bg|text|border)-(critical|warning|ok)/);
    }
  });

  it('more than four with problems: every one a panel; healthy ones fold into a line each', () => {
    const many = [
      { status: 'healthy' as const, n: 'a' },
      { status: 'critical' as const, n: 'b' },
      { status: 'warning' as const, n: 'c' },
      { status: 'healthy' as const, n: 'd' },
      { status: 'critical' as const, n: 'e' },
    ];
    const { panels, folded } = arrangeClusters(many);
    expect(panels.map((c) => c.n)).toEqual(['b', 'e', 'c']);
    expect(folded.map((c) => c.n)).toEqual(['a', 'd']);
    expect(arrangeClusters(many.slice(0, 4)).folded).toEqual([]);
  });

  it('no problem: "Everything is running", the counts and a card per cluster', async () => {
    const s = { ...HEALTHY, totals: { alerts: 0, problems: 0, critical: 0, warning: 0 } };
    const { w } = await open('/vitals', 'pro', { [get()]: { status: 200, body: s } });
    expect(w.find('[data-testid="fix-first"]').exists()).toBe(false);
    const card = w.get('[data-testid="ac-healthy"]');
    expect(card.text()).toContain('Everything is running. Nothing needs you.');
    expect(w.get('[data-testid="ac-healthy-line"]').text()).toMatch(
      /^6 clusters and fleets · 30 nodes and servers · 12 applications · the last problem resolved .+ ago$/,
    );
    expect(w.findAll('[data-testid="ac-cluster"]')).toHaveLength(6);
    expect(w.find('[data-testid="ac-next"]').exists()).toBe(false);
  });

  it('loading: skeletons', async () => {
    mockFetch({ [get()]: { status: 200, body: HEALTHY } });
    const plugins = await createPlugins('/vitals');
    useAuthStore().user = USER;
    useAuthStore().cloud = CONFIG;
    localStorage.setItem(`watchlog.vitals.view.${USER.id}`, 'list');
    const w = mount(AllClustersPage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    mounted = w;
    expect(w.find('[data-testid="ac-skeleton"]').exists()).toBe(true);
    await flushPromises();
    expect(w.find('[data-testid="ac-skeleton"]').exists()).toBe(false);
  });

  it('the range is in the URL and the request: 1h, 6h, 24h', async () => {
    const { w, plugins, calls } = await open('/vitals', 'pro', {
      [get()]: { status: 200, body: HEALTHY },
      [get(3600)]: { status: 200, body: HEALTHY },
    });
    const range = w.get('[data-testid="ac-range"]').findAll('button');
    expect(range.map((b) => b.text())).toEqual(['1h', '6h', '24h']);
    await range[0]!.trigger('click');
    await flushPromises();
    expect(plugins.router.currentRoute.value.query.range).toBe('3600');
    expect(calls.map((c) => c.path)).toEqual([
      `/api/v1${allClustersPath(86_400, 'all')}`,
      `/api/v1${allClustersPath(3600, 'all')}`,
    ]);
  });

  it('Cloud Free: the example, blurred and hidden, under the card with the price', async () => {
    const { w } = await open('/vitals', 'free', {
      [get()]: {
        status: 403,
        body: { type: 'urn:watchlog:problem:pro-feature', title: 'Forbidden', status: 403 },
      },
      'GET /api/v1/plan': { status: 404 },
      'GET /api/v1/cloud/billing': { status: 404 },
    });
    const content = w.get('[data-testid="ac-content"]');
    expect(content.attributes('aria-hidden')).toBe('true');
    expect(content.classes()).toContain('blur-[5px]');
    const card = w.get('[data-testid="ac-upgrade"]');
    expect(card.text()).toContain('Every cluster and server fleet on one page');
    expect(card.text()).toContain('Behind this card: example data, not yours.');
    expect(card.find('[data-testid="ac-up-plan"]').exists()).toBe(true);
  });

  it('Cloud Free, a Viewer: "Ask an Owner"', async () => {
    const { w } = await open(
      '/all',
      'free',
      {
        [get()]: {
          status: 403,
          body: { type: 'urn:watchlog:problem:pro-feature', title: 'Forbidden', status: 403 },
        },
        'GET /api/v1/plan': { status: 404 },
        'GET /api/v1/users': { status: 200, body: { users: [] } },
      },
      'viewer',
    );
    expect(w.find('[data-testid="ac-up-ask"]').exists()).toBe(true);
  });

  it('Community: the card without asking anything, "Try WatchLog Cloud" and the demo', async () => {
    const { w, calls } = await open('/vitals', 'community', {});
    expect(calls).toEqual([]);
    const card = w.get('[data-testid="ac-upgrade"]');
    expect(card.get('[data-testid="ac-up-cloud"]').text()).toBe('Try WatchLog Cloud');
    expect(card.get('[data-testid="ac-up-demo"]').attributes('href')).toBe(
      'https://demo.watchlog.io/all',
    );
    expect(card.text()).toContain('keeps everything it has today');
  });
});

describe('getting there', () => {
  it('the sidebar: the first item, and in Everything the clusters and fleets with their state', async () => {
    mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: [] } },
      [get()]: { status: 200, body: ATTENTION },
    });
    const plugins = await createPlugins('/vitals');
    useAuthStore().user = USER;
    useAuthStore().cloud = CONFIG;
    localStorage.setItem(`watchlog.vitals.view.${USER.id}`, 'list');
    const w = mount(AppSidebar, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    mounted = w;
    await flushPromises();
    const first = w.get('[data-testid="nav-all"]');
    // A Pro org sees the plain name (ADR-227).
    expect(first.text()).toBe('Vitals');
    expect(first.attributes('aria-current')).toBe('page');
    // 1.15.0 (design: the four cases): the kind in a ring that shows the state, the name, the
    // nodes or servers, the critical and warning problems, or a tick when healthy.
    const envs = w.findAll('[data-testid="nav-env"]');
    const inRow = (sel: string) =>
      envs.map((e) => (e.find(sel).exists() ? words(e.get(sel).text()) : null));
    expect(inRow('[data-testid="nav-env-name"]')).toEqual([
      'acme-prod',
      'acme-staging',
      'office-tools',
      'db-servers',
      'shop-servers',
      'eu-edge',
    ]);
    expect(
      envs.map(
        (e) => e.get('[data-testid="nav-env-name"]').element.nextElementSibling?.textContent,
      ),
    ).toEqual([
      'Kubernetes, 12 nodes',
      'Kubernetes, 4 nodes',
      '1 of 2 reporting',
      '3 servers',
      '6 servers',
      'Kubernetes, 3 nodes',
    ]);
    expect(envs.map((e) => e.attributes('data-ring'))).toEqual([
      'critical',
      'critical',
      'critical',
      'warning',
      'warning',
      'healthy',
    ]);
    expect(envs[0]!.get('[data-testid="nav-env-ring"]').classes()).toContain('border-critical/70');
    expect(envs[3]!.get('[data-testid="nav-env-ring"]').classes()).toContain('border-warning/70');
    expect(envs[5]!.get('[data-testid="nav-env-ring"]').classes()).toContain(
      'border-border-strong',
    );
    // The numbers, and what a screen reader hears.
    expect(inRow('[data-testid="nav-env-critical"] .font-mono')).toEqual([
      '1',
      '1',
      '1',
      null,
      null,
      null,
    ]);
    expect(inRow('[data-testid="nav-env-warning"] .font-mono')).toEqual([
      null,
      null,
      null,
      '1',
      '2',
      null,
    ]);
    expect(inRow('[data-testid="nav-env-critical"] .sr-only')[0]).toBe('1 critical problem');
    expect(inRow('[data-testid="nav-env-warning"] .sr-only')[4]).toBe('2 warnings');
    expect(inRow('[data-testid="nav-env-healthy"]')).toEqual([
      null,
      null,
      null,
      null,
      null,
      'Healthy',
    ]);
    expect(envs[2]!.attributes('title')).toBe('office-tools · 1 of 2 reporting');
    expect(w.find('[data-testid="nav-add"]').exists()).toBe(true);
  });

  it('the switcher: "Everything" first with its summary, then the two groups', async () => {
    const clusters = ATTENTION.clusters.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      status: 'active',
      nodeCount: c.hosts,
      agentVersion: null,
      firstSeenAt: null,
      lastSeenAt: null,
      createdAt: '2026-11-01T00:00:00Z',
      ingestFailure: null,
    }));
    mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters } },
      [get()]: { status: 200, body: ATTENTION },
    });
    const plugins = await createPlugins('/vitals');
    useAuthStore().user = USER;
    useAuthStore().cloud = CONFIG;
    localStorage.setItem(`watchlog.vitals.view.${USER.id}`, 'list');
    const w = mount(ClusterSwitcher, {
      props: { collapsed: false },
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
      attachTo: document.body,
    });
    mounted = w;
    await flushPromises();
    const input = w.get('[data-testid="cluster-switcher"] [role="combobox"]');
    await input.trigger('focus');
    await input.trigger('keydown', { key: 'ArrowDown' });
    await flushPromises();
    const options = listedOptions();
    expect(options[0]).toContain('Everything');
    expect(options[0]).not.toContain('Pro');
    expect(options[0]).toContain('5 need attention · 30 nodes and servers');
    expect(options[1]).toContain('acme-prod');
    expect(options.some((o) => o.includes('office-tools') && o.includes('1 of 2 reporting'))).toBe(
      true,
    );
    expect(document.body.textContent).toContain('Server fleets');
  });

  describe('the landing rule', () => {
    async function arrive(from: string | null, count: number | null, offered = true, to = '/') {
      const router = createRouter({ history: createMemoryHistory(), routes });
      installLandingRule(router, () => ({
        offered,
        summary: async () => (count === null ? null : { counts: { all: count } }),
      }));
      if (from) await router.push(from);
      await router.push(to);
      return router.currentRoute.value;
    }
    const land = async (from: string | null, count: number | null, offered = true) =>
      (await arrive(from, count, offered)).name;
    it('Pro with two or more lands on All clusters and fleets after sign-in', async () => {
      expect(await land('/login', 2)).toBe('all-clusters');
      expect(await land(null, 3)).toBe('all-clusters');
      // A link's query comes along.
      expect((await arrive('/demo', 3, true, '/?range=3600')).fullPath).toBe('/vitals?range=3600');
    });
    it('one cluster, Free, Community, or a click inside the app: Overview as today', async () => {
      expect(await land('/login', 1)).toBe('overview');
      expect(await land('/login', null)).toBe('overview');
      expect(await land('/login', 5, false)).toBe('overview');
      expect(await land('/alerts', 5)).toBe('overview');
    });
  });
});

describe('certificates and jobs per cluster (0.13.0)', () => {
  it('a row says the count and how many need attention', () => {
    const t = (k: string, v?: Record<string, unknown>) => `${v?.n} ${k.split('.').pop()}`;
    expect(countCell(12, 1, 'allClusters.table.expiring', t)).toEqual({
      text: '12 · 1 expiring',
      bad: true,
    });
    expect(countCell(9, 0, 'allClusters.table.failing', t)).toEqual({ text: '9', bad: false });
    expect(countCell(0, 0, 'allClusters.table.failing', t).text).toBe('–');
  });
});
