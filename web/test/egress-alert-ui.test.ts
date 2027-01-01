// SPDX-License-Identifier: AGPL-3.0-only
// The egress alerts in the dashboard (ADR-187, v0.7 slice 5): the alert detail's "Where it
// talks" card (the destination as code, first connection, connections, bytes, other sources,
// "Mark expected" for the source or every source, the Egress page filtered to the source and
// destination, why "New" is quiet), something shut that is open again (ADR-370), and the helpers
// that read an egress alert's labels. Kubernetes and Docker.
import type { AlertDetail, Egress, EgressRow } from '@watchlog/api-types';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EgressAlertCard from '@/components/egress/EgressAlertCard.vue';
import {
  alertScope,
  alertTarget,
  alertTargetName,
  alertWhere,
  egressQueryOf,
  egressSourceOf,
  isEgressAlert,
} from '@/lib/alerts';
import { egressPath } from '@/lib/egress';
import { useAuthStore } from '@/stores/auth';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

const NOW = Date.UTC(2026, 10, 15, 11, 15, 0);
const H = 3_600_000;
const D = 24 * H;
const HOUR = 3_600_000;
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const K8S = { id: '01a1de8d-e52d-7188-9878-62ee5fd5309d', name: 'acme-prod', kind: 'kubernetes' };
const FLEET = { id: '01a1de8d-e52d-7188-9878-62ee5fd5309e', name: 'edge-fleet', kind: 'server' };

type Alert = AlertDetail['alert'];
function alert(over: Partial<Alert> & Pick<Alert, 'labels' | 'cluster'>): Alert {
  return {
    id: '01a19300-0000-7000-8000-000000000005',
    title: 'orders started talking to cdn-update-check.xyz:443',
    why: 'first connection at 08:12 UTC · nothing else in the cluster talks to it',
    state: 'firing',
    severity: 'warning',
    rule: { id: 'r-new', key: 'egress.new_destination', name: 'New external destination' },
    summary: null,
    pods: [],
    podCount: 0,
    startedAt: iso(3 * H),
    firedAt: iso(3 * H - 60_000),
    resolvedAt: null,
    silenced: false,
    flapping: false,
    held: false,
    deliveries: [],
    ...over,
  } as Alert;
}
const KUBE_LABELS = {
  namespace: 'shop',
  workload_kind: 'Deployment',
  workload: 'orders',
  destination: 'cdn-update-check.xyz',
  port: '443',
};
const COMPOSE_LABELS = {
  compose_project: 'storefront',
  compose_service: 'api',
  destination: 'example.org',
  port: '443',
};

const k8sSource = (workload: string) => ({
  namespace: 'shop',
  workloadKind: 'Deployment',
  workload,
  firstSeen: iso(3 * H),
  lastSeen: iso(0),
  new: true,
});

function row(destination: string, over: Partial<EgressRow> = {}): EgressRow {
  return {
    destination,
    port: 443,
    kind: 'name',
    class: 'name',
    private: false,
    sources: [k8sSource('orders')],
    firstSeen: iso(3 * H),
    firstSeenBefore: false,
    lastSeen: iso(0),
    sent: 48 * 1024,
    received: 2 * 1024,
    connections: 37,
    failed: 0,
    failedRatio: 0,
    badges: ['new'],
    expected: null,
    alertId: null,
    ...over,
  };
}
function answer(rows: EgressRow[], kind = 'kubernetes'): Egress {
  return {
    cluster: { id: kind === 'server' ? FLEET.id : K8S.id, kind },
    range: { from: iso(30 * D), to: iso(0) },
    learning: {
      since: iso(41 * D),
      until: iso(34 * D),
      learning: false,
      days: 41,
      firstSeenPending: false,
    },
    traffic: true,
    summary: { destinations: rows.length, new: 1, rawIp: 0, failing: 0, sources: 1 },
    rows,
    total: rows.length,
    truncated: false,
  } as unknown as Egress;
}

let mounted: VueWrapper | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function mountWith(component: object, props: object, role = USER.role as string) {
  const plugins = await createPlugins('/alerts');
  useAuthStore().user = { ...USER, role: role as typeof USER.role };
  const w = mount(component, {
    props,
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  await flushPromises();
  return w;
}

const get = (cluster: string, q: Record<string, string>) =>
  `GET /api/v1${egressPath(cluster, q, '30d', NOW)}`;

describe('the labels of an egress alert', () => {
  it('Kubernetes: the workload is the subject; its query and source in the Egress words', () => {
    const a = alert({ labels: KUBE_LABELS, cluster: K8S });
    expect(isEgressAlert(a)).toBe(true);
    expect(alertWhere(a)).toBe('shop/orders (Deployment)');
    expect(alertTargetName(a)).toBe('orders');
    expect(egressQueryOf(a)).toEqual({ namespace: 'shop', kind: 'Deployment', workload: 'orders' });
    expect(egressSourceOf(a)).toEqual({
      namespace: 'shop',
      workloadKind: 'Deployment',
      workload: 'orders',
    });
  });

  it('Docker: a Compose service and a plain container', () => {
    const c = alert({ labels: COMPOSE_LABELS, cluster: FLEET });
    expect(alertWhere(c)).toBe('storefront/api (Compose service)');
    expect(alertTargetName(c)).toBe('storefront/api');
    expect(alertTarget(c)).toEqual({
      name: 'containers',
      query: { project: 'storefront', service: 'api' },
    });
    expect(egressQueryOf(c)).toEqual({ project: 'storefront', service: 'api' });
    expect(alertScope(c)).toEqual({ kind: 'compose', name: 'storefront/api', extra: null });
    const p = alert({
      labels: { node: 'docker-01', container: 'redis', destination: '8.8.8.0/24', port: '53' },
      cluster: FLEET,
    });
    expect(egressSourceOf(p)).toEqual({ host: 'docker-01', container: 'redis' });
    expect(alertTarget(p)).toEqual({
      name: 'docker-container',
      params: { host: 'docker-01', name: 'redis' },
    });
    expect(
      isEgressAlert(
        alert({
          labels: {},
          cluster: K8S,
          rule: { id: 'x', key: 'k8s.pod.crashloop', name: 'x', metric: null },
        }),
      ),
    ).toBe(false);
  });
});

describe('Where it talks, on the alert detail', () => {
  it('Kubernetes: the facts, nothing else uses it, Mark expected for orders, the Egress link, the quiet note', async () => {
    const { calls } = mockFetch({
      [get(K8S.id, {
        namespace: 'shop',
        kind: 'Deployment',
        workload: 'orders',
        q: 'cdn-update-check.xyz',
      })]: { status: 200, body: answer([row('cdn-update-check.xyz')]) },
      [get(K8S.id, { q: 'cdn-update-check.xyz' })]: {
        status: 200,
        body: answer([row('cdn-update-check.xyz'), row('cdn-update-check.xyz', { port: 80 })]),
      },
      'POST /api/v1/egress/expected': { status: 201, body: { expectation: {}, updated: 1 } },
    });
    const w = await mountWith(EgressAlertCard, {
      alert: alert({ labels: KUBE_LABELS, cluster: K8S }),
      now: NOW,
    });
    expect(w.get('[data-testid="egress-alert-destination"]').element.tagName).toBe('CODE');
    expect(w.get('[data-testid="egress-alert-destination"]').text()).toBe(
      'cdn-update-check.xyz:443',
    );
    const facts = w.get('[data-testid="egress-alert-facts"]').text();
    expect(facts).toContain('First connection');
    expect(w.get('[data-testid="egress-alert-connections"]').text()).toBe('37');
    expect(w.get('[data-testid="egress-alert-bytes"]').text()).toBe('48 KiB / 2 KiB');
    expect(facts).toContain('Other workloads using it');
    expect(w.get('[data-testid="egress-alert-others"]').text()).toBe('none');
    expect(w.get('[data-testid="egress-alert-open"]').attributes('href')).toBe(
      `/egress?cluster=${K8S.id}&namespace=shop&kind=Deployment&workload=orders&q=cdn-update-check.xyz`,
    );
    expect(w.get('[data-testid="egress-alert-quiet"]').text()).toBe(
      'Why this alert is quiet most of the time: it waited 7 days to learn what acme-prod normally talks to, and stays silent for anything marked expected. One alert per workload: while it is open, each new destination joins it, and it resolves after 24 hours without traffic to any of them.',
    );

    // Mark expected for this workload only (the alert's source is the only one offered).
    await w.get('[data-testid="expected-mark"]').trigger('click');
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]')!;
    const labels = [...dialog.querySelectorAll('label')].map((l) => l.textContent!.trim());
    expect(labels).toEqual(expect.arrayContaining(['Only shop / orders', 'Every workload']));
    (dialog.querySelector('[data-testid="expected-save"]') as HTMLElement).click();
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({
      cluster: K8S.id,
      pattern: 'cdn-update-check.xyz',
      port: 443,
      source: { namespace: 'shop', workloadKind: 'Deployment', workload: 'orders' },
    });
  });

  it('Kubernetes: another workload uses it; an expected row says the alert resolves', async () => {
    const mine = row('cdn-update-check.xyz', {
      expected: { pattern: '*.xyz.example', at: iso(H), by: 'Ada', ids: ['e1'], kind: 'expected' },
      failedRatio: 0.25,
    });
    mockFetch({
      [get(K8S.id, {
        namespace: 'shop',
        kind: 'Deployment',
        workload: 'orders',
        q: 'cdn-update-check.xyz',
      })]: { status: 200, body: answer([mine]) },
      [get(K8S.id, { q: 'cdn-update-check.xyz' })]: {
        status: 200,
        body: answer([
          { ...mine, sources: [k8sSource('orders'), k8sSource('billing'), k8sSource('cart')] },
        ]),
      },
    });
    const w = await mountWith(EgressAlertCard, {
      alert: alert({ labels: KUBE_LABELS, cluster: K8S }),
      now: NOW,
    });
    expect(w.get('[data-testid="egress-alert-others"]').text()).toBe('2');
    expect(w.get('[data-testid="egress-alert-connections"]').text()).toContain('25 % failed');
    expect(w.get('[data-testid="egress-alert-expected"]').text()).toBe(
      'Expected · *.xyz.example. The alert resolves at the next check.',
    );
    expect(w.find('[data-testid="expected-undo"]').exists()).toBe(true);
  });

  it('Docker: a Compose service’s raw IP alert in the fleet’s words; a Viewer sees no button', async () => {
    const labels = { ...COMPOSE_LABELS, destination: '1.1.1.0/24' };
    const r = row('1.1.1.0/24', {
      kind: 'network',
      class: 'public_network',
      badges: ['raw_ip'],
      sources: [
        {
          composeProject: 'storefront',
          composeService: 'api',
          firstSeen: iso(H),
          lastSeen: iso(0),
          new: true,
        },
      ],
    });
    mockFetch({
      [get(FLEET.id, { project: 'storefront', service: 'api', q: '1.1.1.0/24' })]: {
        status: 200,
        body: answer([r], 'docker'),
      },
      [get(FLEET.id, { q: '1.1.1.0/24' })]: { status: 200, body: answer([r], 'docker') },
    });
    const w = await mountWith(
      EgressAlertCard,
      {
        alert: alert({
          labels,
          cluster: FLEET,
          rule: { id: 'r-raw', key: 'egress.raw_ip', name: 'Raw IP egress', metric: null },
        }),
        now: NOW,
      },
      'viewer',
    );
    expect(w.text()).toContain('Other containers and Compose services using it');
    expect(w.get('[data-testid="egress-alert-open"]').attributes('href')).toBe(
      `/egress?cluster=${FLEET.id}&project=storefront&service=api&q=1.1.1.0/24`,
    );
    expect(w.find('[data-testid="expected-mark"]').exists()).toBe(false);
    expect(w.find('[data-testid="egress-alert-quiet"]').exists()).toBe(false);
    expect(w.text()).toContain(
      'Marking a destination expected silences this alert and “New external destination” for it.',
    );
  });

  it('a failed read says so, with Retry', async () => {
    mockFetch({});
    const w = await mountWith(EgressAlertCard, {
      alert: alert({ labels: KUBE_LABELS, cluster: K8S }),
      now: NOW,
    });
    expect(w.get('[data-testid="egress-alert-error"]').text()).toContain(
      "Couldn't load the traffic for this destination.",
    );
  });
});

describe('something shut that is open again (ADR-370)', () => {
  const shutRow = row('203.0.113.0/24', {
    port: 22,
    class: 'public_network',
    badges: ['expected'],
    expected: { pattern: '203.0.113.0/24', at: iso(D), by: 'Ada', ids: ['e7'], kind: 'shut' },
  });
  const shut = (labels: Record<string, string>, cluster: typeof K8S) =>
    alert({
      labels: { ...labels, destination: '203.0.113.0/24', port: '22' },
      cluster,
      rule: {
        id: 'r-shut',
        key: 'egress.shut_open',
        name: 'Something shut is open again',
        metric: null,
      },
    } as never);

  it.each([
    ['Kubernetes: one-off Jobs', K8S, { namespace: 'shop', image: 'bash' }],
    ['Servers: one-off containers', FLEET, { image: 'bash' }],
  ])('%s: what was marked, the way to take it back, and when it ends', async (_, cluster, q) => {
    const labels = q as Record<string, string>;
    const { calls } = mockFetch({
      [get(cluster.id, { ...labels, q: '203.0.113.0/24' })]: {
        status: 200,
        body: answer([shutRow], cluster.kind),
      },
      [get(cluster.id, { q: '203.0.113.0/24' })]: {
        status: 200,
        body: answer([shutRow], cluster.kind),
      },
      'DELETE /api/v1/egress/expected/e7': { status: 204 },
    });
    const w = await mountWith(EgressAlertCard, { alert: shut(labels, cluster), now: NOW });
    expect(w.get('h3').text()).toBe('Shut, and open again');
    expect(w.get('[data-testid="egress-alert-expected"]').text()).toBe(
      'You marked 203.0.113.0/24 shut on purpose, and something got through. Look at the firewall on the way there.',
    );
    expect(w.get('[data-testid="egress-alert-shut"]').text()).toContain('an hour after the last');
    const back = w.get('[data-testid="expected-undo"]');
    expect(back.text()).toBe('It isn’t shut on purpose');
    await back.trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });
});

describe('a source\'s one "New external destination" alert (ADR-229)', () => {
  it('lists every destination, newest first, with its first-seen time', async () => {
    mockFetch({
      [get(K8S.id, {
        namespace: 'shop',
        kind: 'Deployment',
        workload: 'orders',
        q: 'mirror-3.example.net',
      })]: {
        status: 200,
        body: answer([row('mirror-3.example.net')]),
      },
      [get(K8S.id, { q: 'mirror-3.example.net' })]: {
        status: 200,
        body: answer([row('mirror-3.example.net')]),
      },
    });
    const w = await mountWith(EgressAlertCard, {
      alert: alert({
        labels: { ...KUBE_LABELS, destination: 'mirror-3.example.net' },
        cluster: K8S,
        destinationCount: 3,
        destinations: [
          { destination: 'mirror-3.example.net', port: 443, firstSeen: iso(HOUR) },
          { destination: 'mirror-2.example.net', port: 443, firstSeen: iso(2 * HOUR) },
          { destination: 'mirror-1.example.net', port: 443, firstSeen: iso(3 * HOUR) },
        ],
      }),
      now: NOW,
    });
    const list = w.get('[data-testid="egress-alert-list"]');
    expect(list.text()).toContain('New destinations (3)');
    const items = w
      .findAll('[data-testid="egress-alert-list-item"]')
      .map((i) => i.get('code').text());
    expect(items).toEqual([
      'mirror-3.example.net:443',
      'mirror-2.example.net:443',
      'mirror-1.example.net:443',
    ]);
    expect(w.findAll('[data-testid="egress-alert-list-item"]')[0]!.text()).toContain('first seen');
  });

  it('shows no list for a single destination', async () => {
    mockFetch({
      [get(K8S.id, {
        namespace: 'shop',
        kind: 'Deployment',
        workload: 'orders',
        q: 'cdn-update-check.xyz',
      })]: {
        status: 200,
        body: answer([row('cdn-update-check.xyz')]),
      },
      [get(K8S.id, { q: 'cdn-update-check.xyz' })]: {
        status: 200,
        body: answer([row('cdn-update-check.xyz')]),
      },
    });
    const w = await mountWith(EgressAlertCard, {
      alert: alert({ labels: KUBE_LABELS, cluster: K8S }),
      now: NOW,
    });
    expect(w.find('[data-testid="egress-alert-list"]').exists()).toBe(false);
  });
});
