// SPDX-License-Identifier: AGPL-3.0-only
// The pages of both scopes (1.15.0, ADR-290): Problems in Everything lists every cluster's and
// every down monitor's, each row naming its cluster and opening in it; Alerts inside a cluster
// asks for that cluster's own and its linked monitors'; Uptime inside a cluster shows the
// addresses served from there, with a switch to all; Overview's "Seen from outside" row.
import type { Cluster, OverviewProblem } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SeenFromOutside from '@/components/overview/SeenFromOutside.vue';
import { problemLink } from '@/lib/overview';
import type { Monitor, MonitorList } from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import AlertsPage from '@/views/AlertsPage.vue';
import ProblemsPage from '@/views/ProblemsPage.vue';
import UptimePage from '@/views/UptimePage.vue';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';

const cluster = (id: string, name: string, kind: Cluster['kind']): Cluster => ({
  id,
  name,
  kind,
  status: 'active',
  nodeCount: 1,
  agentVersion: 'dev',
  firstSeenAt: null,
  lastSeenAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ingestFailure: null,
  updateAvailable: false,
});
const PROD = cluster('01a191fb-b18c-75a0-be51-47fcaa9eadde', 'prod', 'kubernetes');
const FLEET = cluster('01a18f2a-22a8-7457-94af-5a66bca41e97', 'web-fleet', 'server');

const problem = (over: Partial<OverviewProblem>): OverviewProblem => ({
  id: 'p',
  source: 'alert',
  severity: 'critical',
  type: 'other',
  title: 'a problem',
  why: null,
  since: '2026-12-11T09:00:00Z',
  alertId: '01a1c74f-028f-74f2-8692-f1b4c3e65d7e',
  object: null,
  related: 0,
  ...over,
});

const monitor = (id: string, name: string, over: Partial<Monitor> = {}): Monitor => ({
  id,
  name,
  kind: 'http',
  target: `https://${name}.example`,
  host: `${name}.example`,
  intervalS: 300,
  timeoutS: 10,
  downAfter: 2,
  expectMin: 200,
  expectMax: 399,
  keyword: null,
  checker: { kind: 'cloud' },
  channelIds: [],
  paused: null,
  state: 'up',
  stateSince: Date.now() - 3_600_000,
  error: null,
  lastCheck: { at: Date.now(), ok: true, ms: 120, status: 200 },
  uptime30d: 1,
  last24h: Array<'up'>(48).fill('up'),
  usual: null,
  certificate: null,
  createdAt: Date.now() - 86_400_000,
  servedBy: null,
  why: null,
  ...over,
});
const served = (clusterId: string, clusterName: string) => ({
  kind: 'workload' as const,
  clusterId,
  clusterName,
  name: 'shop/checkout-api',
  namespace: 'shop',
  workloadKind: 'Deployment',
  host: '',
  id: null,
  source: null,
  gone: false,
});
const LIST: MonitorList = {
  monitors: [
    monitor('01a19300-0000-7000-8000-000000000001', 'checkout', {
      state: 'down',
      stateSince: Date.now() - 360_000,
      servedBy: served(PROD.id, 'prod') as never,
    }),
    monitor('01a19300-0000-7000-8000-000000000002', 'shop', {
      servedBy: served(PROD.id, 'prod') as never,
    }),
    monitor('01a19300-0000-7000-8000-000000000003', 'landing'),
  ],
  limits: { monitors: 50, minIntervalS: 60 },
  cloudChecks: { ok: true, since: null, reason: null },
  downgrade: null,
  summary: {
    uptime30d: 0.999,
    typicalMs: 120,
    incidentsThisMonth: 1,
    downNow: 1,
    downSince: Date.now() - 360_000,
  },
};

async function open(path: string, everything: boolean, routes: Routes) {
  const { calls } = mockFetch({
    'GET /api/v1/clusters': { status: 200, body: { clusters: [PROD, FLEET] } },
    ...routes,
  });
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.user = USER;
  auth.uptime = true;
  const clusters = useClustersStore();
  await clusters.load();
  if (everything) clusters.selectEverything();
  else clusters.select(PROD.id);
  return { plugins, calls };
}
const words = (s: string) => s.replace(/\s+/g, ' ').trim();

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('Problems in Everything', () => {
  it("lists every cluster's and monitor's, each row naming its cluster and opening in it", async () => {
    const { plugins, calls } = await open('/problems?scope=all', true, {
      'GET /api/v1/problems/all': {
        status: 200,
        body: {
          clusters: [
            { id: PROD.id, name: 'prod', kind: 'kubernetes' },
            { id: FLEET.id, name: 'web-fleet', kind: 'server' },
          ],
          problems: {
            items: [
              problem({ id: 'a', title: 'api is crash-looping', clusterId: PROD.id }),
              problem({
                id: 'b',
                title: 'nginx.service failed',
                clusterId: FLEET.id,
                alertId: '01a1c74f-028f-74f2-8692-f1b4c3e65d7f',
              }),
              problem({
                id: 'c',
                title: 'landing is down',
                alertId: '01a1c74f-028f-74f2-8692-f1b4c3e65d80',
                monitorId: '01a19300-0000-7000-8000-000000000003',
              }),
            ],
            critical: 3,
            warning: 0,
            types: [],
            silenced: 0,
            oldestSince: null,
          },
        },
      },
    });
    const wrapper = mount(ProblemsPage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    expect(calls.some((c) => c.path === '/api/v1/problems/all')).toBe(true);
    expect(calls.some((c) => c.path.startsWith('/api/v1/problems?cluster='))).toBe(false);
    const text = words(wrapper.text());
    expect(text).toContain('api is crash-looping');
    expect(text).toContain('nginx.service failed');
    expect(text).toContain('landing is down');
    expect(text).toContain('web-fleet');
    // A row with nothing to say but its cluster starts with the name, not a separator.
    const metas = wrapper.findAll('[data-testid="problem-meta"]').map((m) => words(m.text()));
    expect(metas).toContain('prod');
    expect(metas.every((m) => !m.startsWith('·'))).toBe(true);
    // No cause history: that is one cluster's.
    expect(calls.some((c) => c.path.includes('/causes/history'))).toBe(false);
  });

  it('opens a row in its own cluster; a monitor in Uptime', () => {
    expect(problemLink(problem({ alertId: 'x', clusterId: FLEET.id }) as OverviewProblem)).toEqual({
      name: 'alert',
      params: { id: 'x' },
      query: { cluster: FLEET.id },
    });
    expect(
      problemLink(
        problem({
          alertId: null,
          object: { kind: 'Pod', namespace: 'shop', name: 'web' },
          clusterId: PROD.id,
        }),
      ),
    ).toEqual({
      name: 'pod',
      params: { namespace: 'shop', name: 'web' },
      query: { cluster: PROD.id },
    });
    expect(problemLink(problem({ monitorId: 'm', clusterId: PROD.id }))).toEqual({
      name: 'uptime-monitor',
      params: { id: 'm' },
    });
    // Inside one cluster, as before: no query.
    expect(problemLink(problem({ alertId: 'x' }))).toEqual({ name: 'alert', params: { id: 'x' } });
  });
});

describe('Alerts in each scope', () => {
  const ALERTS = {
    alerts: [],
    nextCursor: null,
    counts: { firing: 0, pending: 0, silenced: 0, held: 0, critical: 0, warning: 0, quiet: 0 },
  };
  const common = {
    'GET /api/v1/silences': { status: 200, body: { silences: [] } },
    'GET /api/v1/alerts/summary': { status: 200, body: null },
  };

  it("asks inside a cluster for its own and its linked monitors'", async () => {
    const { plugins, calls } = await open(`/alerts?cluster=${PROD.id}`, false, {
      ...common,
      [`GET /api/v1/alerts?clusterId=${PROD.id}&scope=all`]: { status: 200, body: ALERTS },
    });
    mount(AlertsPage, { global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] } });
    await flushPromises();
    expect(calls.some((c) => c.path === `/api/v1/alerts?clusterId=${PROD.id}&scope=all`)).toBe(
      true,
    );
    // The tiles above the list count the same alerts.
    expect(
      calls.some((c) => c.path === `/api/v1/alerts/summary?clusterId=${PROD.id}&scope=all`),
    ).toBe(true);
  });

  it("asks in Everything for every cluster's and monitor's", async () => {
    const { plugins, calls } = await open('/alerts?scope=all', true, {
      ...common,
      'GET /api/v1/alerts?scope=all': { status: 200, body: ALERTS },
    });
    mount(AlertsPage, { global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] } });
    await flushPromises();
    expect(calls.some((c) => c.path === '/api/v1/alerts?scope=all')).toBe(true);
    expect(calls.some((c) => c.path === '/api/v1/alerts/summary?scope=all')).toBe(true);
  });
});

describe('Uptime inside a cluster', () => {
  it('shows the addresses served from there, with a clear switch to all', async () => {
    const { plugins } = await open(`/uptime?cluster=${PROD.id}`, false, {
      'GET /api/v1/uptime/monitors': { status: 200, body: LIST },
    });
    const wrapper = mount(UptimePage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    const names = () =>
      wrapper
        .findAll('[data-testid="uptime-row"] a')
        .map((a) => LIST.monitors.find((m) => a.attributes('href')?.includes(m.id))?.name);
    expect(names()).toEqual(['checkout', 'shop']);
    expect(wrapper.get('[data-testid="uptime-scope-here"]').attributes('aria-pressed')).toBe(
      'true',
    );
    expect(words(wrapper.get('[data-testid="uptime-scope-here"]').text())).toBe(
      'Served from prod 2',
    );
    // The organisation's figures go with all of them.
    expect(wrapper.find('[data-testid="uptime-figures"]').exists()).toBe(false);
    await wrapper.get('[data-testid="uptime-scope-all"]').trigger('click');
    await flushPromises();
    expect(plugins.router.currentRoute.value.query.show).toBe('all');
    expect(names()).toEqual(['checkout', 'landing', 'shop']);
    expect(wrapper.find('[data-testid="uptime-figures"]').exists()).toBe(true);
  });

  it('in Everything: every monitor, no switch', async () => {
    const { plugins } = await open('/uptime?scope=all', true, {
      'GET /api/v1/uptime/monitors': { status: 200, body: LIST },
    });
    const wrapper = mount(UptimePage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    expect(wrapper.findAll('[data-testid="uptime-row"]')).toHaveLength(3);
    expect(wrapper.find('[data-testid="uptime-scope"]').exists()).toBe(false);
  });
});

describe('Seen from outside', () => {
  it("shows the cluster's addresses with their strips, the down one marked", async () => {
    const { plugins } = await open(`/?cluster=${PROD.id}`, false, {
      'GET /api/v1/uptime/monitors': { status: 200, body: LIST },
    });
    const wrapper = mount(SeenFromOutside, {
      props: { clusterId: PROD.id, kind: 'kubernetes' },
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    expect(words(wrapper.get('[data-testid="seen-line"]').text())).toBe(
      '2 addresses served from this cluster: 1 up, 1 down',
    );
    const tiles = wrapper.findAll('[data-testid="seen-tile"]');
    expect(tiles.map((t) => t.attributes('data-state'))).toEqual(['down', 'up']);
    expect(tiles[0]!.classes()).toContain('border-critical/60');
    expect(tiles[0]!.findAll('[data-bar]')).toHaveLength(48);
    expect(wrapper.get('[data-testid="seen-open"]').attributes('href')).toBe(
      `/uptime?cluster=${PROD.id}`,
    );
  });

  it('is not there when no monitor is linked to the cluster', async () => {
    const { plugins } = await open(`/?cluster=${FLEET.id}`, false, {
      'GET /api/v1/uptime/monitors': { status: 200, body: LIST },
    });
    const wrapper = mount(SeenFromOutside, {
      props: { clusterId: FLEET.id, kind: 'server' },
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    expect(wrapper.find('[data-testid="seen-from-outside"]').exists()).toBe(false);
  });
});
