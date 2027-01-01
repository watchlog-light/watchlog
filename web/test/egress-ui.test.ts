// SPDX-License-Identifier: AGPL-3.0-only
// Egress watch in the dashboard (ADR-188): its words and paths, "Talks to the internet" on the
// source pages of a Kubernetes cluster and a Server fleet, and the navigation's "N new". The
// Egress page itself: egress-map.test.ts and egress-page-ui.test.ts.
import type { Egress, EgressRow } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import TalksToInternet from '@/components/egress/TalksToInternet.vue';
import { ago, egressPath, firstSeenText, percent, sourceLink, sourceName } from '@/lib/egress';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { FLEET } from './docker-fixtures';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

const NOW = Date.UTC(2026, 10, 15, 9, 30, 0);
const H = 3_600_000;
const D = 24 * H;
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const CLUSTER = {
  ...FLEET,
  id: '01a1de8d-e52d-7188-9878-62ee5fd5309d',
  name: 'acme-prod',
  kind: 'kubernetes',
};
const t = (key: string, v: Record<string, unknown> = {}) =>
  `${key}${Object.keys(v).length ? JSON.stringify(v) : ''}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function row(destination: string, over: Partial<EgressRow> = {}): EgressRow {
  return {
    destination,
    port: 443,
    kind: 'name',
    class: 'name',
    private: false,
    sources: [
      {
        namespace: 'wl-test',
        workloadKind: 'Deployment',
        workload: 'web',
        firstSeen: iso(41 * D),
        lastSeen: iso(5 * 60_000),
        new: false,
      },
    ],
    firstSeen: iso(41 * D),
    firstSeenBefore: false,
    lastSeen: iso(5 * 60_000),
    sent: 432_000,
    received: 1_728_000,
    connections: 5760,
    failed: 0,
    failedRatio: 0,
    badges: [],
    expected: null,
    alertId: null,
    ...over,
  };
}
const fresh = (s: EgressRow['sources'][number]) => ({ ...s, new: true, firstSeen: iso(3 * H) });
const K8S_ROWS: EgressRow[] = [
  row('telemetry-check.example.net', {
    badges: ['new'],
    firstSeen: iso(3 * H),
    sources: [fresh(row('x').sources[0]!)],
    connections: 960,
  }),
  row('185.220.101.0/24', {
    port: 9001,
    kind: 'network',
    class: 'public_network',
    badges: ['new', 'raw_ip'],
    firstSeen: iso(2 * H),
  }),
  row('api.mailgun.net', {
    badges: ['failing'],
    connections: 2880,
    failed: 960,
    failedRatio: 1 / 3,
    sources: [{ ...row('x').sources[0]!, workloadKind: 'CronJob', workload: 'every-minute' }],
  }),
  row('10.96.0.0/24', { kind: 'network', class: 'private_network', private: true }),
  row('s3.eu-central-1.amazonaws.com', {
    badges: ['expected'],
    expected: {
      pattern: '*.amazonaws.com',
      at: iso(D),
      by: 'Ada Admin',
      ids: ['e1'],
      kind: 'expected',
    },
    sources: [
      row('x').sources[0]!,
      { ...row('x').sources[0]!, workloadKind: 'StatefulSet', workload: 'db' },
    ],
  }),
  row('api', { port: 8080, class: 'local_name' }),
  row('Internet', { port: 0, kind: 'internet', class: 'internet', sent: 0, received: 0 }),
  row('api.stripe.com', { firstSeenBefore: true, firstSeen: iso(15 * D) }),
];
const answer = (rows: EgressRow[], over: Partial<Egress> = {}): Egress => ({
  cluster: { id: CLUSTER.id, kind: 'kubernetes' },
  range: { from: iso(D), to: iso(0) },
  learning: {
    since: iso(41 * D),
    until: iso(34 * D),
    learning: false,
    days: 41,
    firstSeenPending: false,
  },
  traffic: true,
  summary: { destinations: rows.length, sources: 5, new: 2, rawIp: 1, failing: 1 },
  rows,
  total: rows.length,
  truncated: false,
  ...over,
});

const dockerSource = (s: Partial<EgressRow['sources'][number]>) => ({
  firstSeen: iso(9 * D),
  lastSeen: iso(0),
  new: false,
  ...s,
});
const DOCKER_ROWS: EgressRow[] = [
  row('hooks.slack.com', {
    badges: ['new'],
    sources: [dockerSource({ host: 'docker-02', container: 'cron', new: true })],
  }),
  row('api.openai.com', {
    sources: [dockerSource({ composeProject: 'storefront', composeService: 'api' })],
  }),
];

describe('the egress words and paths', () => {
  it('builds the request path for each range (24 h is the default)', () => {
    expect(egressPath('c1', { namespace: 'shop', badge: undefined })).toBe(
      '/egress?cluster=c1&namespace=shop',
    );
    expect(egressPath('c1', {}, '7d', NOW)).toBe(
      `/egress?cluster=c1&from=${NOW / 1000 - 7 * 86_400}`,
    );
  });

  it('names sources in each platform’s words and links to their pages', () => {
    const [k] = K8S_ROWS[0]!.sources;
    expect(sourceName(k!)).toBe('wl-test / web');
    expect(sourceName(DOCKER_ROWS[1]!.sources[0]!)).toBe('storefront · api');
    expect(sourceName(DOCKER_ROWS[0]!.sources[0]!)).toBe('cron (docker-02)');
    expect(sourceLink(k!, 'c1')).toMatchObject({
      name: 'workloads',
      query: { view: 'pods', wkind: 'Deployment', wname: 'web', wns: 'wl-test' },
    });
    expect(sourceLink(DOCKER_ROWS[1]!.sources[0]!, 'c1')).toMatchObject({
      name: 'containers',
      query: { project: 'storefront', service: 'api' },
    });
    expect(sourceLink(DOCKER_ROWS[0]!.sources[0]!, 'c1')).toMatchObject({
      name: 'docker-container',
      params: { host: 'docker-02', name: 'cron' },
    });
    // A server's service or process group (ADR-212).
    const svc = {
      host: 'app-1',
      workloadKind: 'Service',
      workload: 'orders.service',
      firstSeen: '2026-11-01T00:00:00Z',
      lastSeen: '2026-11-17T00:00:00Z',
      new: false,
    };
    expect(sourceName(svc)).toBe('orders.service (app-1)');
    expect(sourceLink(svc, 'c1')).toMatchObject({
      name: 'server-workload',
      params: { server: 'app-1', workload: 'service:orders.service' },
    });
    expect(
      sourceLink({ ...svc, workloadKind: 'ProcessGroup', workload: 'api' }, 'c1'),
    ).toMatchObject({ params: { workload: 'process:api' } });
  });

  it('says how long ago, "before" a date, and the failed share', () => {
    expect(ago(iso(30_000), t, NOW)).toBe('egress.ago.now');
    expect(ago(iso(4 * 60_000), t, NOW)).toBe('egress.ago.minutes{"n":4}');
    expect(ago(iso(3 * H), t, NOW)).toBe('egress.ago.hours{"n":3}');
    expect(ago(iso(41 * D), t, NOW)).toBe('egress.ago.days{"n":41}');
    expect(firstSeenText({ firstSeen: iso(15 * D), firstSeenBefore: true }, t, NOW)).toBe(
      'egress.before{"day":"Oct 31"}',
    );
    expect([0, 0.002, 1 / 3, null].map(percent)).toEqual(['0 %', '0.2 %', '33 %', '–']);
  });
});

async function mountWith(component: object, path: string, props: object = {}) {
  const plugins = await createPlugins(path);
  useAuthStore().user = USER;
  const w = mount(component, {
    props,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  return { w, plugins };
}

const egressUrl = (q = '') => `GET /api/v1/egress?cluster=${CLUSTER.id}${q}`;
const dockerUrl = (q = '') => `GET /api/v1/egress?cluster=${FLEET.id}${q}`;

describe('"Talks to the internet" on a source page', () => {
  const month = (q: string) =>
    `GET /api/v1/egress?cluster=${CLUSTER.id}${q}&from=${NOW / 1000 - 30 * 86_400}`;

  it('Kubernetes workload: 30 days of rows with today’s connections, and the link', async () => {
    const q = '&namespace=wl-test&kind=Deployment&workload=web';
    mockFetch({
      [month(q)]: { status: 200, body: answer([K8S_ROWS[4]!, K8S_ROWS[7]!]) },
      [egressUrl(q)]: {
        status: 200,
        body: answer([{ ...K8S_ROWS[4]!, connections: 212, failedRatio: 0 }]),
      },
    });
    const { w } = await mountWith(TalksToInternet, '/workloads', {
      clusterId: CLUSTER.id,
      kind: 'kubernetes',
      query: { namespace: 'wl-test', kind: 'Deployment', workload: 'web' },
      now: NOW,
    });
    const rows = w.findAll('[data-testid="talks-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('s3.eu-central-1.amazonaws.com:443');
    expect(rows[0]!.text()).toContain(
      'first seen 41 days ago · 212 connections today · 0 % failed',
    );
    expect(rows[0]!.text()).toContain('Expected · *.amazonaws.com');
    // Not used today: 0 connections, no share.
    expect(rows[1]!.text()).toContain('first seen before Oct 31 · 0 connections today · – failed');
    expect(w.get('[data-testid="talks-link"]').text()).toBe("See the whole cluster's egress →");
    expect(w.get('[data-testid="talks-link"]').attributes('href')).toBe(
      `/egress?cluster=${CLUSTER.id}&namespace=wl-test&kind=Deployment&workload=web`,
    );
    expect(w.find('[data-testid="talks-pod-note"]').exists()).toBe(false);
  });

  it('a pod: says the rows are its workload’s', async () => {
    const q = '&namespace=wl-test&kind=Deployment&workload=web';
    mockFetch({
      [month(q)]: { status: 200, body: answer([]) },
      [egressUrl(q)]: { status: 200, body: answer([]) },
    });
    const { w } = await mountWith(TalksToInternet, '/pods/wl-test/web-1', {
      clusterId: CLUSTER.id,
      kind: 'kubernetes',
      query: { namespace: 'wl-test', kind: 'Deployment', workload: 'web' },
      podNote: true,
      now: NOW,
    });
    expect(w.get('[data-testid="talks-pod-note"]').text()).toContain('per workload, not per pod');
    expect(w.get('[data-testid="talks-empty"]').text()).toBe(
      'No external destination in the last 30 days.',
    );
  });

  it('Docker container: its Compose service’s rows, the fleet’s link; error then Retry', async () => {
    const q = '&host=docker-01&container=storefront-api-1&project=storefront&service=api';
    const fleetMonth = `GET /api/v1/egress?cluster=${FLEET.id}${q}&from=${NOW / 1000 - 30 * 86_400}`;
    mockFetch({
      [fleetMonth]: [
        { status: 503, body: { title: 'x', status: 503 } },
        { status: 200, body: answer(DOCKER_ROWS.slice(1)) },
      ],
      [dockerUrl(q)]: [
        { status: 200, body: answer([]) },
        { status: 200, body: answer(DOCKER_ROWS.slice(1)) },
      ],
    });
    const { w } = await mountWith(TalksToInternet, '/containers/docker-01/storefront-api-1', {
      clusterId: FLEET.id,
      kind: 'server',
      query: {
        host: 'docker-01',
        container: 'storefront-api-1',
        project: 'storefront',
        service: 'api',
      },
      now: NOW,
    });
    expect(w.get('[data-testid="talks-error"]').text()).toContain(
      "Couldn't load the external destinations",
    );
    await w.get('[data-testid="talks-error"] button').trigger('click');
    await flushPromises();
    expect(w.findAll('[data-testid="talks-row"]')).toHaveLength(1);
    expect(w.text()).toContain('api.openai.com:443');
    expect(w.get('[data-testid="talks-link"]').text()).toBe("See the whole fleet's egress →");
  });

  it('shows a loading line before the answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const { w } = await mountWith(TalksToInternet, '/workloads', {
      clusterId: CLUSTER.id,
      kind: 'kubernetes',
      query: { namespace: 'wl-test', workload: 'web' },
      now: NOW,
    });
    expect(w.find('[data-testid="talks-loading"]').exists()).toBe(true);
  });
});

describe('the navigation', () => {
  it('shows "N new" beside Egress for a Kubernetes cluster and a Server fleet', async () => {
    for (const c of [CLUSTER, FLEET]) {
      mockFetch({
        [`GET /api/v1/egress/new?cluster=${c.id}`]: { status: 200, body: { new: 2 } },
      });
      const { router, i18n, pinia } = await createPlugins('/');
      const clusters = useClustersStore();
      clusters.list = [c as never];
      clusters.selectedId = c.id;
      const w = mount(AppSidebar, { global: { plugins: [router, i18n, pinia] } });
      await flushPromises();
      const egress = w.findAll('nav a').find((a) => a.text().startsWith('Egress'))!;
      expect(egress.get('[data-testid="nav-new"]').text()).toContain('2 new');
      expect(egress.get('[data-testid="nav-new"]').classes()).toContain('text-warning-text');
      w.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('shows no count while the API says 0 (the first-seen look-back hasn’t run yet)', async () => {
    for (const c of [CLUSTER, FLEET]) {
      mockFetch({
        [`GET /api/v1/egress/new?cluster=${c.id}`]: { status: 200, body: { new: 0 } },
      });
      const { router, i18n, pinia } = await createPlugins('/');
      const clusters = useClustersStore();
      clusters.list = [c as never];
      clusters.selectedId = c.id;
      const w = mount(AppSidebar, { global: { plugins: [router, i18n, pinia] } });
      await flushPromises();
      const egress = w.findAll('nav a').find((a) => a.text().startsWith('Egress'))!;
      expect(egress.find('[data-testid="nav-new"]').exists()).toBe(false);
      w.unmount();
      vi.unstubAllGlobals();
    }
  });
});
