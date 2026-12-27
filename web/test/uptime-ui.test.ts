// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's pages (ADR-290): the words and shapes in lib/uptime.ts, the sidebar's entry (Cloud
// and the demo, beside Vitals, with the down count), the list (its first sentence, the worst
// first, a down monitor's Why), a monitor (its Why panel on the linked thing, its incidents
// with the Why they were found with, the check), "Served by" (suggested from the host, picked
// until removed) and saving a monitor with it.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import ServedByField from '@/components/uptime/ServedByField.vue';
import {
  canSave,
  chartOf,
  duration,
  headline,
  hostOf,
  percent,
  servedByBody,
  servedByLine,
  type Monitor,
  type MonitorList,
  type ServedBy,
  whyLine,
} from '@/lib/uptime';
import { createAppI18n } from '@/i18n';
import type { Alert } from '@watchlog/api-types';
import { alertTarget, alertTargetName } from '@/lib/alerts';
import { problemLink } from '@/lib/overview';
import { useAuthStore } from '@/stores/auth';
import AlertDetailPage from '@/views/AlertDetailPage.vue';
import AlertsPage from '@/views/AlertsPage.vue';
import { useClustersStore } from '@/stores/clusters';
import { useUptimeStore } from '@/stores/uptime';
import UptimeEditPage from '@/views/UptimeEditPage.vue';
import TimeSeriesChart from '@/components/charts/TimeSeriesChart.vue';
import UptimeMonitorPage from '@/views/UptimeMonitorPage.vue';
import UptimePage from '@/views/UptimePage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

const NOW = Date.UTC(2026, 11, 14, 14, 11);
const K8S = '01a18f0e-a6c2-71ef-a7b4-42d765746d50';
const WHY = {
  state: 'likely' as const,
  // The messages' stored English; the pages word the headline instead.
  text: 'checkout-api was OOM-killed at 14:05 UTC (512 MiB limit).',
  headline: { code: 'oom_limit_last', facts: { name: 'checkout-api', limit: '512 MiB' } },
  subject: 'workload:shop/Deployment/checkout-api',
  clusterId: K8S,
  chain: [],
  at: NOW - 60_000,
};
const SERVED: ServedBy = {
  kind: 'workload',
  clusterId: K8S,
  clusterName: 'prod',
  clusterKind: 'kubernetes',
  namespace: 'shop',
  workloadKind: 'Deployment',
  name: 'shop/checkout-api',
  source: 'ingress',
  gone: false,
};

function monitor(over: Partial<Monitor> = {}): Monitor {
  return {
    id: '01a18f0e-a6c2-71ef-a7b4-42d765746e01',
    name: 'Shop home',
    kind: 'http',
    target: 'https://shop.example.com/',
    host: 'shop.example.com',
    intervalS: 60,
    timeoutS: 10,
    downAfter: 2,
    expectMin: 200,
    expectMax: 399,
    keyword: null,
    checker: { kind: 'cloud' },
    channelIds: [],
    paused: null,
    state: 'up',
    stateSince: NOW - 86_400_000,
    error: null,
    lastCheck: { at: NOW - 30_000, ok: true, ms: 184, status: 200 },
    uptime30d: 1,
    last24h: Array(48).fill('up'),
    usual: { p25: 170, p50: 190, p75: 240 },
    certificate: null,
    createdAt: NOW - 40 * 86_400_000,
    servedBy: null,
    why: null,
    ...over,
  };
}
const CHECKOUT = monitor({
  id: '01a18f0e-a6c2-71ef-a7b4-42d765746e02',
  name: 'Checkout',
  target: 'https://shop.example.com/checkout',
  state: 'down',
  stateSince: NOW - 6 * 60_000,
  error: { kind: 'timeout', text: 'no answer in 10 s' },
  uptime30d: 0.99712,
  last24h: [...Array(44).fill('up'), 'slow', 'down', 'down', 'down'],
  servedBy: SERVED,
  why: WHY,
});
const ADMIN = monitor({
  id: '01a18f0e-a6c2-71ef-a7b4-42d765746e03',
  name: 'Admin panel',
  target: 'http://admin.internal:8080/login',
  checker: {
    kind: 'agent',
    clusterId: K8S,
    clusterName: 'prod',
    clusterKind: 'kubernetes',
    host: 'worker-2',
  },
});
const LIST: MonitorList = {
  monitors: [monitor(), ADMIN, CHECKOUT],
  limits: { monitors: 5, minIntervalS: 300 },
  cloudChecks: { ok: true, since: null, reason: null },
  downgrade: null,
  summary: {
    uptime30d: 0.9994,
    typicalMs: 212,
    incidentsThisMonth: 2,
    downNow: 1,
    downSince: NOW - 6 * 60_000,
  },
};

/** Text with its runs of white space as one space. */
const words = (s: string) => s.replace(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('lib/uptime', () => {
  it('words percentages, lengths, hosts and links', () => {
    expect(percent(null)).toBe('—');
    expect(percent(1)).toBe('100%');
    // A down period never rounds up to 100%.
    expect(percent(0.99999)).toBe('99.99%');
    expect(percent(0.99712)).toBe('99.71%');
    expect(duration(45_000)).toEqual({ key: 'uptime.duration.s', values: { n: 45 } });
    expect(duration(6 * 60_000)).toEqual({ key: 'uptime.duration.min', values: { n: 6 } });
    expect(duration(125 * 60_000)).toEqual({ key: 'uptime.duration.h', values: { h: 2, m: 5 } });
    expect(duration(3 * 86_400_000)).toEqual({ key: 'uptime.duration.d', values: { n: 3 } });
    expect(hostOf('http', 'Shop.Example.com/checkout')).toBe('shop.example.com');
    expect(hostOf('keyword', 'https://api.example.com:8443/health')).toBe('api.example.com');
    expect(hostOf('tcp', 'db.internal:5432')).toBe('db.internal');
    expect(hostOf('http', '')).toBe('');
    expect(servedByLine(SERVED)).toBe('prod › shop/checkout-api');
    expect(servedByLine({ ...SERVED, kind: 'unit', host: 'web-1', name: 'nginx.service' })).toBe(
      'prod › web-1 › nginx.service',
    );
  });

  it("gives a link back as the API takes it: the thing's own name, never the shown one", () => {
    expect(servedByBody(SERVED)).toEqual({
      kind: 'workload',
      clusterId: K8S,
      namespace: 'shop',
      workloadKind: 'Deployment',
      name: 'checkout-api',
      source: 'ingress',
    });
    const app: ServedBy = {
      kind: 'application',
      clusterId: K8S,
      clusterName: 'prod',
      clusterKind: 'kubernetes',
      id: 'a1',
      name: 'checkout-db',
      gone: false,
    };
    expect(servedByBody(app)).toEqual({ kind: 'application', clusterId: K8S, id: 'a1' });
    const unit: ServedBy = {
      ...app,
      kind: 'unit',
      id: undefined,
      host: 'web-1',
      name: 'nginx.service',
    };
    expect(servedByBody(unit)).toEqual({
      kind: 'unit',
      clusterId: K8S,
      host: 'web-1',
      name: 'nginx.service',
    });
  });

  it('words a Why as Probable cause words it, or its stored sentence for a code it lacks', () => {
    const i18n = createAppI18n().global;
    const t = i18n.t as Parameters<typeof whyLine>[1];
    const has = (k: string) => i18n.te(k);
    expect(whyLine(WHY, t, has)).toBe(
      'checkout-api was OOM-killed when it reached its 512 MiB memory limit.',
    );
    expect(whyLine({ ...WHY, headline: { code: 'from_a_newer_backend', facts: {} } }, t, has)).toBe(
      WHY.text,
    );
  });

  it('says how many are up, the down ones, and whether WatchLog knows why', () => {
    expect(headline([])).toEqual({ count: { key: 'uptime.headline.none' }, down: null, end: null });
    expect(headline([monitor()]).count).toEqual({ key: 'uptime.headline.allUp', values: { n: 1 } });
    const h = headline(LIST.monitors);
    expect(h.count).toEqual({ key: 'uptime.headline.someUp', values: { up: 2, n: 3 } });
    expect(h.down).toEqual({ key: 'uptime.headline.oneDown', values: { name: 'Checkout' } });
    expect(h.end).toEqual({ key: 'uptime.headline.knowsWhy' });
    expect(headline([...LIST.monitors, monitor({ state: 'down', why: null })]).end).toEqual({
      key: 'uptime.headline.end',
    });
  });

  it('turns checks into seconds and marks where no check answered', () => {
    const c = chartOf({
      stepS: 60,
      points: [
        [NOW - 180_000, 200],
        [NOW - 120_000, null],
        [NOW - 60_000, null],
        [NOW, 210],
      ],
    });
    expect(c.points[0]).toEqual([(NOW - 180_000) / 1000, 0.2]);
    expect(c.gaps).toEqual([{ from: (NOW - 180_000) / 1000, to: (NOW - 60_000) / 1000 }]);
  });

  it('starts where a new monitor starts: no line and no red before it existed or its first check', () => {
    // Added 10 minutes ago, checked every 5: the hour's chart has nothing before it, and the
    // minutes before its first check are not "no answer" (1.15.0 drew that hour red).
    const minute = 60_000;
    const points = Array.from({ length: 60 }, (_, i): [number, number | null] => {
      const t = NOW - (59 - i) * minute;
      return [t, t >= NOW - 5 * minute ? 180 : null];
    });
    const c = chartOf(
      { stepS: 60, points },
      { createdAt: NOW - 10 * minute + 30_000, intervalS: 300, pausedAt: null },
    );
    expect(c.points[0]![0]).toBe((NOW - 9 * minute) / 1000);
    expect(c.points).toHaveLength(10);
    expect(c.gaps).toEqual([]);
    // A check that got no answer after its first was due is still marked.
    const later = chartOf(
      {
        stepS: 60,
        points: points.map(([t, v]): [number, number | null] => [
          t,
          t === NOW - 2 * minute ? null : v,
        ]),
      },
      { createdAt: NOW - 10 * minute + 30_000, intervalS: 300, pausedAt: null },
    );
    expect(later.gaps).toEqual([
      { from: (NOW - 3 * minute) / 1000, to: (NOW - 2 * minute) / 1000 },
    ]);
  });

  it('marks nothing as no answer while a monitor is paused', () => {
    const c = chartOf(
      {
        stepS: 60,
        points: [
          [NOW - 180_000, 200],
          [NOW - 120_000, null],
          [NOW - 60_000, null],
          [NOW, null],
        ],
      },
      { createdAt: NOW - 86_400_000, intervalS: 60, pausedAt: NOW - 150_000 },
    );
    expect(c.gaps).toEqual([]);
  });

  it("saves only with an address, a keyword for a keyword check, and an agent's cluster", () => {
    const b = {
      kind: 'http' as const,
      target: 'x.example',
      intervalS: 60,
      checker: { kind: 'cloud' as const },
    };
    expect(canSave(b)).toBe(true);
    expect(canSave({ ...b, target: ' ' })).toBe(false);
    expect(canSave({ ...b, kind: 'keyword' })).toBe(false);
    expect(canSave({ ...b, checker: { kind: 'agent', clusterId: '', host: '' } })).toBe(false);
  });
});

describe('the sidebar', () => {
  it('offers Uptime where it runs: after Vitals in Everything, right after Overview in a cluster, with the down count', async () => {
    const PROD = {
      id: K8S,
      name: 'prod',
      kind: 'kubernetes',
      status: 'active',
      nodeCount: 3,
      agentVersion: 'dev',
      firstSeenAt: null,
      lastSeenAt: null,
      createdAt: '2026-11-01T00:00:00Z',
      ingestFailure: null,
    };
    mockFetch({ 'GET /api/v1/clusters': { status: 200, body: { clusters: [PROD] } } });
    const { router, i18n, pinia } = await createPlugins('/nodes');
    useAuthStore().user = USER;
    const wrapper = mount(AppSidebar, { global: { plugins: [router, i18n, pinia] } });
    await flushPromises();
    // The top's names, without their counts and chips.
    const top = () => wrapper.findAll('nav > ul > li > a').map((a) => a.get('span').text());
    expect(wrapper.find('[data-testid="nav-uptime"]').exists()).toBe(false);
    useAuthStore().uptime = true;
    await flushPromises();
    // Inside the cluster: right after Overview, the monitors linked to it.
    expect(top().slice(0, 5)).toEqual(['Vitals', 'Overview', 'Uptime', 'Problems', 'Alerts']);
    expect(wrapper.get('[data-testid="nav-uptime"]').attributes('href')).toBe(
      `/uptime?cluster=${K8S}`,
    );
    expect(wrapper.find('[data-testid="nav-uptime-down"]').exists()).toBe(false);
    useUptimeStore().set({
      ...LIST,
      // One more down, linked to nothing: Everything counts it, the cluster doesn't.
      monitors: [...LIST.monitors, monitor({ id: 'x', state: 'down' })],
      summary: { ...LIST.summary, downNow: 2 },
    });
    await flushPromises();
    const down = wrapper.get('[data-testid="nav-uptime-down"]');
    expect(down.text()).toBe('1 monitor down1');
    expect(down.attributes('data-tone')).toBe('crit');
    expect(down.classes()).toEqual(
      expect.arrayContaining(['bg-critical/15', 'text-critical-text']),
    );

    // Everything: after Vitals, every monitor down.
    await router.push('/uptime/new?scope=all');
    useClustersStore().selectEverything();
    await flushPromises();
    expect(top().slice(0, 4)).toEqual(['Vitals', 'Uptime', 'Problems', 'Alerts']);
    expect(wrapper.get('[data-testid="nav-uptime"]').attributes('href')).toBe('/uptime?scope=all');
    expect(wrapper.get('[data-testid="nav-uptime-down"]').text()).toBe('2 monitors down2');
    expect(wrapper.get('[data-testid="nav-uptime"]').attributes('aria-current')).toBe('page');
  });
});

describe('the list', () => {
  it('says what is down and why, worst first, with the figures', async () => {
    mockFetch({ 'GET /api/v1/uptime/monitors': { status: 200, body: LIST } });
    const { router, i18n, pinia } = await createPlugins('/uptime');
    useAuthStore().user = USER;
    const wrapper = mount(UptimePage, { global: { plugins: [router, i18n, pinia] } });
    await flushPromises();
    expect(wrapper.get('[data-testid="uptime-headline"]').text()).toBe(
      '2 of 3 are up. Checkout is down, and WatchLog knows why.',
    );
    expect(wrapper.get('[data-testid="uptime-headline"] .text-critical-text').text()).toBe(
      'Checkout is down',
    );
    const rows = wrapper.findAll('[data-testid="uptime-row"]');
    expect(rows.map((r) => r.attributes('data-state'))).toEqual(['down', 'up', 'up']);
    expect(rows[0]!.get('[data-testid="uptime-now"]').text()).toBe('Down 6 min');
    // The Why, in the panel's own words (not the messages' stored sentence).
    expect(rows[0]!.get('[data-testid="uptime-why"]').text()).toContain(
      'checkout-api was OOM-killed when it reached its 512 MiB memory limit.',
    );
    expect(rows[1]!.text()).toContain('agent on worker-2');
    expect(rows[2]!.text()).toContain('WatchLog Cloud');
    expect(wrapper.get('[data-testid="uptime-figures"]').text()).toContain('99.94%');
    expect(wrapper.get('[data-testid="uptime-figures"]').text()).toContain('212 ms');
    expect(useUptimeStore().down).toBe(1);
  });

  it('with no monitor, offers the first', async () => {
    mockFetch({
      'GET /api/v1/uptime/monitors': {
        status: 200,
        body: { ...LIST, monitors: [], summary: { ...LIST.summary, downNow: 0, downSince: null } },
      },
    });
    const { router, i18n, pinia } = await createPlugins('/uptime');
    useAuthStore().user = USER;
    const wrapper = mount(UptimePage, { global: { plugins: [router, i18n, pinia] } });
    await flushPromises();
    expect(wrapper.text()).toContain('Know the moment a site goes down');
    expect(wrapper.find('[data-testid="uptime-list"]').exists()).toBe(false);
  });
});

describe('a monitor', () => {
  it('opens with the cause of its linked thing, and lists incidents with their Why', async () => {
    const { calls } = mockFetch({
      [`GET /api/v1/uptime/monitors/${CHECKOUT.id}`]: { status: 200, body: CHECKOUT },
      [`GET /api/v1/uptime/monitors/${CHECKOUT.id}/incidents`]: {
        status: 200,
        body: {
          incidents: [
            {
              id: 'i1',
              kind: 'down',
              startedAt: NOW - 6 * 60_000,
              endedAt: null,
              error: null,
              why: WHY,
            },
            {
              id: 'i2',
              kind: 'down',
              startedAt: NOW - 20 * 86_400_000,
              endedAt: NOW - 20 * 86_400_000 + 3 * 60_000,
              error: { kind: 'status', text: 'HTTP 503' },
              why: null,
            },
          ],
          last90d: Array(90).fill('up'),
          uptime90d: 0.9971,
        },
      },
      [`GET /api/v1/uptime/monitors/${CHECKOUT.id}/checks?minutes=60`]: {
        status: 200,
        body: { points: [[NOW, 200]], dns: [[NOW, 1_800]], stepS: 60 },
      },
      'GET /api/v1/alert-channels': {
        status: 200,
        body: { channels: [] },
      },
      [`GET /api/v1/causes?cluster=${K8S}&subject=${encodeURIComponent(WHY.subject)}`]: {
        status: 503,
      },
    });
    const { router, i18n, pinia } = await createPlugins(`/uptime/${CHECKOUT.id}`);
    useAuthStore().user = USER;
    const wrapper = mount(UptimeMonitorPage, {
      global: { plugins: [router, i18n, pinia], stubs: { TimeSeriesChart: true } },
    });
    await flushPromises();
    expect(words(wrapper.get('[data-testid="uptime-title"]').text())).toBe(
      'Checkout is down for 6 min',
    );
    // The panel asks Probable cause about the linked workload, in its cluster.
    expect(wrapper.find('[data-testid="uptime-why-panel"]').exists()).toBe(true);
    expect(
      calls.some((c) => c.path.startsWith(`/api/v1/causes?cluster=${K8S}&subject=workload`)),
    ).toBe(true);
    const incidents = wrapper.findAll('[data-testid="uptime-incident"]');
    expect(incidents[0]!.text()).toContain(
      'checkout-api was OOM-killed when it reached its 512 MiB memory limit.',
    );
    expect(incidents[0]!.text()).toContain('6 min');
    expect(incidents[1]!.text()).toContain('3 min');
    expect(incidents[1]!.text()).toContain('HTTP 503');
    expect(wrapper.get('[data-testid="uptime-served-by"]').text()).toBe('prod › shop/checkout-api');
    expect(wrapper.get('[data-testid="uptime-check"]').text()).toContain('status 200–399');
    // The response time without the lookup, and the lookup on its own line (ADR-305).
    const chart = wrapper.findComponent(TimeSeriesChart);
    expect(chart.props('series')).toEqual([
      expect.objectContaining({ name: 'Response', points: [[NOW / 1000, 0.2]] }),
      expect.objectContaining({ name: 'DNS lookup', points: [[NOW / 1000, 1.8]] }),
    ]);
    expect(chart.props('note')).toContain('without the DNS lookup');
  });
});

describe('Served by', () => {
  it('picks what the host is matched to until the person removes it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const { calls } = mockFetch({
      'GET /api/v1/uptime/served-by?host=shop.example.com': {
        status: 200,
        body: { suggestions: [SERVED], things: [] },
      },
      'GET /api/v1/uptime/served-by?host=www.example.com': {
        status: 200,
        body: { suggestions: [SERVED], things: [] },
      },
    });
    const { router, i18n, pinia } = await createPlugins('/uptime/new');
    const wrapper = mount(ServedByField, {
      props: {
        modelValue: null,
        host: 'shop.example.com',
        autoPick: true,
        'onUpdate:modelValue': (v: ServedBy | null) => wrapper.setProps({ modelValue: v }),
      },
      global: { plugins: [router, i18n, pinia] },
    });
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    expect(wrapper.get('[data-testid="served-by-chosen"]').text()).toContain(
      'prod › shop/checkout-api',
    );
    expect(wrapper.get('[data-testid="served-by-chosen"]').text()).toContain(
      'matched from its Ingress',
    );
    await wrapper.get('[data-testid="served-by-remove"]').trigger('click');
    await wrapper.setProps({ host: 'www.example.com' });
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    // Removed: suggested, never picked again.
    expect(wrapper.find('[data-testid="served-by-chosen"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-testid="served-by-suggestion"]')).toHaveLength(1);
    expect(calls.map((c) => c.path)).toEqual([
      '/api/v1/uptime/served-by?host=shop.example.com',
      '/api/v1/uptime/served-by?host=www.example.com',
    ]);
  });

  it("says a Server fleet's suggestion was matched from nginx or Traefik", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const fleet = (
      kind: ServedBy['kind'],
      name: string,
      source: 'nginx' | 'traefik',
    ): ServedBy => ({
      kind,
      clusterId: '01a19300-0000-7000-8000-0000000000f1',
      clusterName: 'servers',
      clusterKind: 'server',
      host: 'web-1',
      name,
      source,
      gone: false,
    });
    mockFetch({
      'GET /api/v1/uptime/served-by?host=shop.example.com': {
        status: 200,
        body: {
          suggestions: [
            fleet('unit', 'shop.service', 'nginx'),
            fleet('container', 'billing-api', 'traefik'),
          ],
          things: [],
        },
      },
    });
    const { router, i18n, pinia } = await createPlugins('/uptime/new');
    const wrapper = mount(ServedByField, {
      props: {
        modelValue: null,
        host: 'shop.example.com',
        autoPick: true,
        'onUpdate:modelValue': (v: ServedBy | null) => wrapper.setProps({ modelValue: v }),
      },
      global: { plugins: [router, i18n, pinia] },
    });
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    const chosen = () => wrapper.get('[data-testid="served-by-chosen"]').text();
    expect(chosen()).toContain('servers › web-1 › shop.service');
    expect(chosen()).toContain('matched from nginx');
    await wrapper.get('[data-testid="served-by-remove"]').trigger('click');
    const offered = wrapper.findAll('[data-testid="served-by-suggestion"]');
    expect(offered.map((b) => b.text())).toEqual([
      'servers › web-1 › shop.service',
      'servers › web-1 › billing-api',
    ]);
    await offered[1]!.trigger('click');
    expect(chosen()).toContain('matched from Traefik');
  });
});

const DOWN_ALERT: Alert = {
  id: '01a19300-0000-7000-8000-000000000009',
  state: 'firing',
  severity: 'critical',
  rule: {
    id: '01a19300-0000-7000-8000-0000000000cc',
    key: 'uptime.down',
    name: 'Monitor down',
    metric: null,
  },
  // Uptime's alerts have no cluster (ADR-290).
  cluster: { id: '', name: 'Uptime', kind: 'uptime' },
  labels: { monitor_id: CHECKOUT.id, monitor: 'Checkout' },
  summary: 'no answer in 10 s',
  pods: [],
  podCount: 0,
  startedAt: '2026-12-14T14:05:00.000Z',
  firedAt: '2026-12-14T14:05:00.000Z',
  resolvedAt: null,
  silenced: false,
  flapping: false,
  held: false,
  title: 'Checkout is down',
  why: 'no answer in 10 s',
  deliveries: [],
  quietSince: null,
  messagesSent: 0,
  messageChannels: [],
  expectable: false,
  reminder: 'repeat',
  renotifySeconds: 14400,
  resolvedBy: null,
  resolvedReason: null,
} as Alert;

describe('Uptime in alerts and Problems', () => {
  it("links a monitor's alert and its problem to the monitor", () => {
    expect(alertTarget(DOWN_ALERT)).toEqual({
      name: 'uptime-monitor',
      params: { id: CHECKOUT.id },
    });
    expect(alertTargetName(DOWN_ALERT)).toBe('Checkout');
    expect(
      problemLink({ monitorId: CHECKOUT.id, alertId: DOWN_ALERT.id } as Parameters<
        typeof problemLink
      >[0]),
    ).toEqual({ name: 'uptime-monitor', params: { id: CHECKOUT.id } });
  });

  it('lists Uptime alerts in their own group where Uptime runs; Community asks as before', async () => {
    const counts = { firing: 1, critical: 1, warning: 0, pending: 0, silenced: 0, held: 0 };
    const rest = {
      'GET /api/v1/clusters': { status: 200, body: { clusters: [] } },
      'GET /api/v1/silences': { status: 200, body: { silences: [] } },
      'GET /api/v1/alerts/summary': { status: 503 },
    };
    const { calls } = mockFetch({
      ...rest,
      'GET /api/v1/alerts?scope=all': {
        status: 200,
        body: { alerts: [DOWN_ALERT], nextCursor: null, counts },
      },
    });
    const { router, i18n, pinia } = await createPlugins('/alerts');
    const auth = useAuthStore();
    auth.user = USER;
    auth.uptime = true;
    const w = mount(AlertsPage, { global: { plugins: [router, i18n, pinia] } });
    await flushPromises();
    const group = w.get('[data-testid="cluster-group"]');
    expect(group.get('h2').text()).toBe('Uptime');
    expect(words(group.get('header').text())).toContain('Uptime monitors');
    expect(group.get('[data-testid="alert-title"]').text()).toBe('Checkout is down');
    expect(words(group.get('[data-testid="alert-where"]').text())).toBe('Monitor Checkout');
    expect(calls[0]!.path).toBe('/api/v1/alerts?scope=all');
    w.unmount();

    const community = mockFetch({
      ...rest,
      'GET /api/v1/alerts': {
        status: 200,
        body: { alerts: [], nextCursor: null, counts: { ...counts, firing: 0, critical: 0 } },
      },
    });
    auth.uptime = false;
    const c = mount(AlertsPage, { global: { plugins: [router, i18n, pinia] } });
    await flushPromises();
    expect(community.calls[0]!.path).toBe('/api/v1/alerts');
    c.unmount();
  });

  it("opens a monitor's alert with the cause of what serves it, and no chart", async () => {
    const { calls } = mockFetch({
      [`GET /api/v1/alerts/${DOWN_ALERT.id}`]: {
        status: 200,
        body: { alert: DOWN_ALERT, notifications: [], history: [], gaps: [] },
      },
      // It has no cluster, so no chart: the page asks before it knows, and is told so.
      [`GET /api/v1/alerts/${DOWN_ALERT.id}/chart?range=3600`]: { status: 404 },
      [`GET /api/v1/uptime/monitors/${CHECKOUT.id}`]: { status: 200, body: CHECKOUT },
      [`GET /api/v1/causes?cluster=${K8S}&subject=${encodeURIComponent(WHY.subject)}`]: {
        status: 503,
      },
    });
    const { router, i18n, pinia } = await createPlugins(`/alerts/${DOWN_ALERT.id}`);
    useAuthStore().user = USER;
    const w = mount(AlertDetailPage, {
      global: { plugins: [router, i18n, pinia], stubs: { TimeSeriesChart: true } },
    });
    await flushPromises();
    expect(w.get('[data-testid="open-target"]').attributes('href')).toBe(`/uptime/${CHECKOUT.id}`);
    expect(w.get('[data-testid="open-target"]').text()).toContain('Checkout');
    expect(calls.map((c) => c.path)).toContain(
      `/api/v1/causes?cluster=${K8S}&subject=${encodeURIComponent(WHY.subject)}`,
    );
    expect(w.text()).toContain('Monitor down · monitor Checkout · Uptime');
    // Never about the alert itself in no cluster, and nothing to compare there.
    expect(calls.some((c) => c.path.includes('subject=alert'))).toBe(false);
    expect(calls.some((c) => c.path.includes('/what-changed'))).toBe(false);
    w.unmount();
  });
});

describe('an Uptime alert keeps the Why it had while the monitor was down (ADR-313)', () => {
  const RESOLVED = {
    ...DOWN_ALERT,
    state: 'resolved',
    resolvedAt: '2026-12-14T14:20:00.000Z',
  } as Alert;
  const now = Date.parse('2026-12-16T12:00:00.000Z');
  const incidents = (why: typeof WHY | null) => ({
    status: 200,
    body: {
      incidents: [
        {
          id: 'i2',
          kind: 'down',
          startedAt: Date.parse('2026-12-14T14:04:00.000Z'),
          endedAt: Date.parse('2026-12-14T14:19:00.000Z'),
          error: { kind: 'timeout', text: null },
          why,
        },
      ],
      last90d: [],
      uptime90d: null,
    },
  });
  const incidentsUrl = (a: Alert) =>
    `GET /api/v1/uptime/monitors/${CHECKOUT.id}/incidents?days=3&to=${a.resolvedAt ? Date.parse(a.resolvedAt) : now}`;
  async function open(a: Alert, routes: Record<string, { status: number; body?: unknown }>) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const { calls } = mockFetch({
      [`GET /api/v1/alerts/${a.id}`]: {
        status: 200,
        body: { alert: a, notifications: [], history: [], gaps: [] },
      },
      [`GET /api/v1/alerts/${a.id}/chart?range=3600`]: { status: 404 },
      ...routes,
    });
    const { router, i18n, pinia } = await createPlugins(`/alerts/${a.id}`);
    useAuthStore().user = USER;
    const w = mount(AlertDetailPage, {
      global: { plugins: [router, i18n, pinia], stubs: { TimeSeriesChart: true } },
    });
    await flushPromises();
    return { w, calls };
  }
  afterEach(() => vi.useRealTimers());

  it('resolved: the Why its incident kept, never the monitor of now', async () => {
    const { w, calls } = await open(RESOLVED, { [incidentsUrl(RESOLVED)]: incidents(WHY) });
    const kept = w.get('[data-testid="alert-kept-why"]');
    expect(kept.get('h2').text()).toBe('Cause when the monitor was down');
    expect(w.get('[data-testid="alert-kept-why-line"]').text()).toBe(
      'checkout-api was OOM-killed when it reached its 512 MiB memory limit.',
    );
    expect(w.get('[data-testid="alert-kept-why-at"]').text()).toContain('recorded');
    // Neither the monitor's Why of now nor a cause worked out from now.
    expect(calls.some((c) => c.path === `/api/v1/uptime/monitors/${CHECKOUT.id}`)).toBe(false);
    expect(calls.some((c) => c.path.startsWith('/api/v1/causes'))).toBe(false);
    w.unmount();
  });

  it('firing with no Why now: the last one its incident kept', async () => {
    const { w } = await open(DOWN_ALERT, {
      [`GET /api/v1/uptime/monitors/${CHECKOUT.id}`]: {
        status: 200,
        body: { ...CHECKOUT, why: null },
      },
      [incidentsUrl(DOWN_ALERT)]: incidents(WHY),
    });
    expect(w.get('[data-testid="alert-kept-why"] h2').text()).toBe('Last recorded cause');
    w.unmount();
  });

  it('nothing kept: no card', async () => {
    const { w } = await open(RESOLVED, { [incidentsUrl(RESOLVED)]: incidents(null) });
    expect(w.find('[data-testid="alert-kept-why"]').exists()).toBe(false);
    w.unmount();
  });
});

describe('adding a monitor', () => {
  it('sends the check, its checker and what serves it', async () => {
    const created = monitor({ id: '01a18f0e-a6c2-71ef-a7b4-42d765746e09', servedBy: SERVED });
    const { calls } = mockFetch({
      'GET /api/v1/uptime/monitors': { status: 200, body: { ...LIST, monitors: [] } },
      'GET /api/v1/alert-channels': {
        status: 200,
        body: { channels: [{ id: 'ch1', name: 'Telegram', type: 'telegram' }] },
      },
      'GET /api/v1/clusters': { status: 200, body: { clusters: [] } },
      'POST /api/v1/uptime/monitors': { status: 201, body: created },
      [`GET /api/v1/uptime/monitors/${created.id}`]: { status: 200, body: created },
    });
    const { router, i18n, pinia } = await createPlugins('/uptime/new');
    useAuthStore().user = USER;
    const wrapper = mount(UptimeEditPage, {
      global: { plugins: [router, i18n, pinia], stubs: { ServedByField: true } },
    });
    await flushPromises();
    // Free's 5 minutes: the 1-minute choice is off, and 5 minutes is chosen.
    expect(wrapper.text()).toContain('0 of 5 monitors used');
    const every = wrapper.findAll('button[role="radio"]').filter((b) => /^\d+ min$/.test(b.text()));
    expect(every.map((b) => [b.text(), b.attributes('disabled') !== undefined])).toEqual([
      ['1 min', true],
      ['5 min', false],
      ['15 min', false],
    ]);
    expect(every[1]!.attributes('aria-checked')).toBe('true');
    await wrapper
      .get('[data-testid="uptime-target"]')
      .setValue('https://shop.example.com/checkout');
    await wrapper.findAll('button[role="checkbox"]')[0]!.trigger('click');
    wrapper.findComponent(ServedByField).vm.$emit('update:modelValue', SERVED);
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/uptime/monitors')!;
    expect(post.body).toEqual({
      kind: 'http',
      target: 'https://shop.example.com/checkout',
      intervalS: 300,
      downAfter: 2,
      checker: { kind: 'cloud' },
      channelIds: ['ch1'],
      servedBy: servedByBody(SERVED),
    });
    expect(router.currentRoute.value.name).toBe('uptime-monitor');
    // Unmounting drops the try of the typed address that was waiting.
    wrapper.unmount();
  });
});
