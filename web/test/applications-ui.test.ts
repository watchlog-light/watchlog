// SPDX-License-Identifier: AGPL-3.0-only
// Applications (v0.3 slice 2): the list with problems first, filters, discovered services
// and Monitor, for Kubernetes and Docker; viewers see the list without Monitor.
import { flushPromises, mount } from '@vue/test-utils';
import type { Application, DiscoveredService } from '@watchlog/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '@/i18n';
import { reasonText, sortApplications, whereText } from '@/lib/applications';
import { useAuthStore } from '@/stores/auth';
import ApplicationsPage from '@/views/ApplicationsPage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

afterEach(() => vi.unstubAllGlobals());

const K8S = {
  id: '01a1c000-0000-7000-8000-000000000001',
  name: 'prod-eu',
  kind: 'kubernetes' as const,
};
const DOCKER = {
  id: '01a1c000-0000-7000-8000-000000000002',
  name: 'docker-01',
  kind: 'server' as const,
};

function app(over: Partial<Application> & Pick<Application, 'id' | 'type' | 'name'>): Application {
  return {
    version: null,
    product: null,
    cluster: K8S,
    where: { group: 'payments', host: null, address: null },
    target: {
      kind: 'workload',
      namespace: 'payments',
      workload_kind: 'StatefulSet',
      workload: 'postgres',
      port: 5432,
    },
    health: 'ok',
    reason: { code: 'connected', facts: { up: 1, members: 1 } },
    members: { up: 1, total: 1 },
    monitoredSince: '2026-11-09T10:00:00.000Z',
    lastReportAt: '2026-11-09T10:01:00.000Z',
    ...over,
  };
}

const APPS: Application[] = [
  app({
    id: 'a1',
    type: 'redis',
    name: 'shop/redis-cache',
    version: '7.2',
    where: { group: 'shop', host: null, address: null },
  }),
  app({
    id: 'a2',
    type: 'postgres',
    name: 'payments/postgres',
    version: '16.4',
    health: 'critical',
    reason: { code: 'unreachable', facts: { error: 'connection refused', up: 0, members: 1 } },
    members: { up: 0, total: 1 },
  }),
  app({
    id: 'a3',
    type: 'rabbitmq',
    name: 'billing/rabbitmq',
    cluster: DOCKER,
    where: { group: 'billing', host: 'docker-01', address: null },
    health: 'unknown',
    reason: { code: 'collector_missing', facts: { host: 'docker-01' } },
    members: { up: 0, total: 0 },
  }),
];

const DISCOVERED: DiscoveredService[] = [
  {
    key: 'k1',
    cluster: K8S,
    type: 'postgres',
    name: 'staging/postgres',
    image: 'postgres:16.4',
    version: '16.4',
    product: null,
    port: 5432,
    confidence: 'image',
    members: 1,
    host: null,
    group: 'staging',
    target: {
      kind: 'workload',
      namespace: 'staging',
      workload_kind: 'StatefulSet',
      workload: 'postgres',
      port: 5432,
    },
  },
  {
    key: 'k2',
    cluster: DOCKER,
    type: 'redis',
    name: 'analytics/redis',
    image: 'redis:7.2',
    version: '7.2',
    product: null,
    port: 6379,
    confidence: 'image',
    members: 1,
    host: 'docker-01',
    group: 'analytics',
    target: {
      kind: 'compose',
      host: 'docker-01',
      compose_project: 'analytics',
      compose_service: 'redis',
      port: 6379,
    },
  },
];

const PROBE = {
  id: '01a1c000-0000-7000-8000-0000000000p1',
  status: 'ok' as const,
  method: 'none',
  username: null,
  attempts: 1,
  result: { ok: true, error: null, version: '7.2', facts: {}, excess: [] },
  expiresAt: '2026-11-09T10:15:00.000Z',
};

async function mountPage(role = 'owner', query = '') {
  const plugins = await createPlugins(`/applications${query}`);
  useAuthStore().user = { ...USER, role: role as typeof USER.role };
  const wrapper = mount(ApplicationsPage, {
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router: plugins.router };
}

describe('Applications page', () => {
  it('lists problems first with their reasons, and what was found', async () => {
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: APPS } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: DISCOVERED } },
    });
    const { wrapper } = await mountPage();
    const rows = wrapper.findAll('[data-testid="application-row"]');
    expect(rows.map((r) => r.find('.font-mono').text())).toEqual([
      'payments/postgres',
      'billing/rabbitmq',
      'shop/redis-cache',
    ]);
    expect(rows[0]!.get('[data-testid="health"]').text()).toBe('Critical');
    expect(rows[0]!.get('[data-testid="reason"]').text()).toBe("Can't connect: connection refused");
    expect(rows[1]!.get('[data-testid="reason"]').text()).toBe(
      'No integrations collector runs on docker-01 yet.',
    );
    expect(rows[1]!.find('[data-logo="server"]').exists()).toBe(true);
    expect(rows[2]!.find('img[data-logo="redis"]').exists()).toBe(true);

    const found = wrapper.get('[data-testid="discovered"]');
    expect(found.text()).toContain("Found 2 services that aren't monitored yet");
    const discovered = found.findAll('[data-testid="discovered-row"]');
    expect(discovered[0]!.text()).toContain('PostgreSQL 16.4');
    expect(discovered[0]!.text()).toContain('needs a read-only user');
    expect(discovered[1]!.text()).toContain('Compose project analytics');
    expect(discovered[1]!.text()).toContain('nothing to set up');
  });

  it('filters by type and sorts by name', async () => {
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: APPS } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: [] } },
    });
    const { wrapper, router } = await mountPage('owner', '?type=databases');
    expect(wrapper.findAll('[data-testid="application-row"]')).toHaveLength(1);
    const chips = wrapper
      .findAll('[data-testid="family-filter"]')
      .map((c) => c.text().replace(/\s+/g, ' '));
    expect(chips).toEqual(['All 3', 'Databases 1', 'Caches 1', 'Queues 1']);
    await router.replace('/applications?sort=name');
    await flushPromises();
    expect(
      wrapper.findAll('[data-testid="application-row"] .font-mono').map((r) => r.text()),
    ).toEqual(['billing/rabbitmq', 'payments/postgres', 'shop/redis-cache']);
  });

  it('monitors a discovered service and reloads', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/applications': [
        { status: 200, body: { applications: [] } },
        {
          status: 200,
          body: {
            applications: [
              app({ id: 'n', type: 'redis', name: 'analytics/redis', cluster: DOCKER }),
            ],
          },
        },
      ],
      'GET /api/v1/applications/discovered': [
        { status: 200, body: { discovered: DISCOVERED } },
        { status: 200, body: { discovered: [DISCOVERED[0]] } },
      ],
      'POST /api/v1/applications': {
        status: 201,
        body: { application: app({ id: 'n', type: 'redis', name: 'analytics/redis' }) },
      },
      'POST /api/v1/applications/probes': {
        status: 201,
        body: { probe: PROBE },
      },
      'GET /api/v1/applications/alert-defaults?type=redis': {
        status: 200,
        body: {
          defaults: [
            {
              key: 'unreachable',
              name: 'Service unreachable',
              metric: 'service.reachable.ratio',
              condition: { op: '<', value: 1 },
              forSeconds: 120,
            },
            {
              key: 'slow_connect',
              name: 'Service slow to connect',
              metric: 'service.connect.time',
              condition: { op: '>', value: 0.5 },
              forSeconds: 300,
            },
          ],
        },
      },
    });
    const { wrapper } = await mountPage();
    await wrapper.findAll('[data-testid="monitor"]')[1]!.trigger('click');
    await flushPromises();
    const drawer = document.body.querySelector('[data-testid="monitor-drawer"]')!;
    expect(drawer.textContent).toContain('on docker-01, Compose project analytics');
    // Both default alerts start ticked; untick the slow-connect one.
    const slow = document.body.querySelector(
      '[data-default="slow_connect"] input',
    ) as HTMLInputElement;
    expect(slow.checked).toBe(true);
    slow.click();
    await flushPromises();
    (document.body.querySelector('[data-testid="start-monitoring"]') as HTMLButtonElement).click();
    await flushPromises();
    // Redis needs nothing: the drawer tested the connection when it opened.
    expect(calls.find((c) => c.path === '/api/v1/applications/probes')!.body).toEqual({
      clusterId: DOCKER.id,
      type: 'redis',
      target: DISCOVERED[1]!.target,
      access: { method: 'none' },
    });
    expect(
      calls.find((c) => c.path === '/api/v1/applications' && c.method === 'POST')!.body,
    ).toEqual({
      clusterId: DOCKER.id,
      type: 'redis',
      target: DISCOVERED[1]!.target,
      probeId: PROBE.id,
      defaultAlerts: ['unreachable'],
    });
    expect(wrapper.findAll('[data-testid="application-row"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-testid="discovered-row"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it('Cloud Free at its 10 applications: Monitor says so, and asks for no access (ADR-262)', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: APPS } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: DISCOVERED } },
      'GET /api/v1/applications/alert-defaults?type=redis': { status: 200, body: { defaults: [] } },
      'GET /api/v1/plan': {
        status: 200,
        body: {
          plan: 'free',
          source: 'signup',
          betaUntil: null,
          proFeatures: false,
          limits: { clusters: 1, nodes: 5, users: 1, retentionDays: 3, applications: 10 },
          usage: {
            clusters: 1,
            nodes: 3,
            kubernetesNodes: 3,
            dockerHosts: 0,
            users: 1,
            applications: 10,
          },
          period: {
            from: '2026-12-01T00:00:00.000Z',
            to: '2027-01-01T00:00:00.000Z',
            p95: 3,
            peak: 3,
          },
          refusedNodes: 0,
          downgrade: null,
        },
      },
    });
    const plugins = await createPlugins('/applications');
    const auth = useAuthStore();
    auth.user = USER;
    auth.cloud = { supportEmail: 'support@watchlog.io' } as never;
    const wrapper = mount(ApplicationsPage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
      attachTo: document.body,
    });
    await flushPromises();
    await wrapper.findAll('[data-testid="monitor"]')[1]!.trigger('click');
    await flushPromises();
    const note = document.body.querySelector('[data-testid="monitor-over-plan"]')!;
    expect(note.textContent).toContain('Cloud Free monitors 10 applications');
    expect(note.textContent).toContain('never bills them');
    expect(note.querySelector('a')!.textContent).toBe('Plan & billing →');
    expect(document.body.querySelector('[data-testid="start-monitoring"]')).toBeNull();
    expect(calls.some((c) => c.path === '/api/v1/applications/probes')).toBe(false);
    wrapper.unmount();
  });

  it('puts monitored services first and folds a long found list to three', async () => {
    const many: DiscoveredService[] = Array.from({ length: 19 }, (_, i) => ({
      ...DISCOVERED[i % 2]!,
      key: `k${i}`,
      name: i < 5 ? `pg-e2e/pg${i}` : `box-${i}`,
      group: i < 5 ? 'pg-e2e' : '',
      cluster: i < 5 ? K8S : DOCKER,
      ...(i === 0 ? { type: 'redis', version: '8.0', product: 'valkey' } : {}),
    }));
    const { calls } = mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: APPS } },
      'GET /api/v1/applications/discovered': {
        status: 200,
        body: {
          discovered: many,
          ignored: [
            {
              id: '01a1c000-0000-7000-8000-00000000ig01',
              cluster: K8S,
              scope: 'group',
              label: 'namespace load-test',
              createdAt: '2026-11-09T10:00:00.000Z',
            },
          ],
        },
      },
      'POST /api/v1/applications/discovered/ignore': {
        status: 201,
        body: { ignored: { id: 'x', cluster: K8S, scope: 'service', label: 'l', createdAt: '' } },
      },
      'DELETE /api/v1/applications/discovered/ignore/01a1c000-0000-7000-8000-00000000ig01': {
        status: 204,
      },
    });
    const { wrapper } = await mountPage();
    // The monitored list comes first in the page, the found ones after it.
    const html = wrapper.html();
    expect(html.indexOf('data-testid="application-list"')).toBeLessThan(
      html.indexOf('data-testid="discovered"'),
    );
    const found = wrapper.get('[data-testid="discovered"]');
    expect(found.findAll('[data-testid="discovered-row"]')).toHaveLength(3);
    // Valkey is named as Valkey, read by the Redis integration.
    expect(found.findAll('[data-testid="discovered-row"]')[0]!.text()).toContain(
      'Valkey 8.0 (Redis-compatible)',
    );
    // "needs a read-only user" has a line of its own, never wrapped into the buttons.
    const need = found.findAll('[data-testid="needs-user"]');
    expect(need.every((n) => n.classes().includes('whitespace-nowrap'))).toBe(true);
    expect(found.get('[data-testid="discovered-toggle"]').text()).toBe('Show all 19');

    await found.findAll('[data-testid="ignore"]')[1]!.trigger('click');
    await flushPromises();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      clusterId: K8S.id,
      key: 'k1',
    });

    await found.get('[data-testid="discovered-toggle"]').trigger('click');
    expect(found.findAll('[data-testid="discovered-row"]')).toHaveLength(19);
    const group = found.findAll('[data-testid="ignore-group"]')[0]!;
    expect(group.text()).toBe('Ignore all from this namespace');
    expect(group.attributes('aria-label')).toBe('Ignore all from namespace pg-e2e');
    await group.trigger('click');
    await flushPromises();
    expect(calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({
      clusterId: K8S.id,
      group: 'pg-e2e',
    });

    expect(found.text()).toContain('1 ignored');
    await found.get('[data-testid="ignored-toggle"]').trigger('click');
    expect(found.get('[data-testid="ignored-list"]').text()).toContain('namespace load-test');
    await found.get('[data-testid="restore"]').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('says who paused a service and how to resume it', async () => {
    mockFetch({
      'GET /api/v1/applications': {
        status: 200,
        body: {
          applications: [
            app({
              id: 'p',
              type: 'nginx',
              name: 'wl-test/web',
              reason: { code: 'paused', facts: { by: 'Mohammad', at: '2026-11-09T10:00:00.000Z' } },
            }),
          ],
        },
      },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: [], ignored: [] } },
    });
    const { wrapper } = await mountPage();
    const reason = wrapper.get('[data-testid="reason"]').text();
    expect(reason).toMatch(
      /^Paused by Mohammad on .+: WatchLog isn't reading it\. Open it to resume\.$/,
    );
  });

  it('shows viewers what was found, with Monitor locked', async () => {
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: [] } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: DISCOVERED } },
    });
    const { wrapper } = await mountPage('viewer');
    expect(wrapper.findAll('[data-testid="discovered-row"]')).toHaveLength(2);
    const monitors = wrapper.findAll('[data-testid="monitor"]');
    expect(monitors).toHaveLength(2);
    expect(monitors.every((m) => m.element.closest('fieldset')?.disabled)).toBe(true);
    expect(wrapper.get('[data-testid="locked"]').text()).toContain("Viewers can't change this.");
  });

  it('explains an empty page', async () => {
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: [] } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: [] } },
    });
    const { wrapper } = await mountPage();
    expect(wrapper.text()).toContain('No services found yet');
  });
});

describe('applications lib', () => {
  it("says where a service runs in its cluster's words", () => {
    expect(whereText(APPS[0]!)).toBe('prod-eu · shop');
    expect(whereText(APPS[2]!)).toBe('docker-01 · docker-01 · billing');
    expect(
      whereText(
        app({
          id: 'x',
          type: 'postgres',
          name: 'db',
          where: { group: null, host: null, address: 'db.internal:5432' },
        }),
      ),
    ).toBe('prod-eu · db.internal:5432');
  });

  it('puts problems first, then waiting, then healthy', () => {
    expect(sortApplications(APPS, 'problems').map((a) => a.health)).toEqual([
      'critical',
      'unknown',
      'ok',
    ]);
  });

  it('turns a reason code into a sentence key', () => {
    const fmt = () => '14:02';
    expect(
      reasonText(
        app({
          id: 'x',
          type: 'redis',
          name: 'r',
          reason: { code: 'collector_silent', facts: { since: 'x' } },
        }),
        fmt,
      ),
    ).toEqual({
      key: 'applications.reason.collectorSilent',
      values: { since: '14:02' },
    });
    expect(
      reasonText(
        app({
          id: 'x',
          type: 'redis',
          name: 'r',
          reason: { code: 'connected', facts: { up: 1, members: 2 } },
        }),
        fmt,
      ).key,
    ).toBe('applications.reason.someDown');
    // A refused password reads "can't log in", not "can't connect".
    expect(
      reasonText(
        app({
          id: 'x',
          type: 'postgres',
          name: 'p',
          reason: { code: 'login_failed', facts: { error: 'password authentication failed' } },
        }),
        fmt,
      ),
    ).toEqual({
      key: 'applications.reason.loginFailed',
      values: { error: 'password authentication failed' },
    });
  });

  it('No metrics (0.10.1): its own chip, never Healthy, with the step on the row, for servers and Kubernetes', async () => {
    const nginx = app({
      id: 'n1',
      type: 'nginx',
      name: 'web-1/nginx.service',
      cluster: DOCKER,
      where: { group: null, host: 'web-1', address: '127.0.0.1:80' },
      health: 'unknown',
      reason: {
        code: 'no_metrics',
        facts: {
          hint: 'stub_status_missing',
          command: 'location = /nginx_status { stub_status; }',
          kind: 'server',
          host: 'web-1',
        },
      },
    });
    const redis = app({
      id: 'r1',
      type: 'redis',
      name: 'shop/redis',
      health: 'unknown',
      reason: {
        code: 'no_metrics',
        facts: {
          hint: null,
          command: 'kubectl -n watchlog logs -l app.kubernetes.io/component=integrations --tail 50',
          kind: 'kubernetes',
          host: null,
        },
      },
    });
    const php = app({
      id: 'p1',
      type: 'php-fpm',
      name: 'web-1/pool www',
      cluster: DOCKER,
      health: 'unknown',
      reason: {
        code: 'no_metrics',
        facts: {
          hint: null,
          command: 'journalctl -u watchlog-integrations -n 50',
          kind: 'server',
          host: 'web-1',
        },
      },
    });
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: [nginx, php, redis] } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: [] } },
      'GET /api/v1/applications/metrics': {
        status: 200,
        body: {
          metrics: {
            n1: {
              keyMetrics: [
                {
                  id: 'rps',
                  labelKey: 'integrations.nginx.panels.requests',
                  value: null,
                  unit: 'per_second',
                },
              ],
              spark: [],
            },
          },
        },
      },
    });
    const { wrapper } = await mountPage();
    const row = (name: string) =>
      wrapper
        .findAll('[data-testid="application-row"]')
        .find((r) => r.find('.font-mono').text() === name)!;
    for (const name of ['web-1/nginx.service', 'web-1/pool www', 'shop/redis']) {
      expect(row(name).get('[data-testid="health"]').text()).toBe('No metrics');
    }
    expect(wrapper.text()).not.toContain('Healthy');
    expect(row('web-1/nginx.service').get('[data-testid="reason"]').text()).toBe(
      'No plain-HTTP requests seen and no stub_status. Add stub_status to its configuration; the snippet is on its page.',
    );
    expect(row('web-1/pool www').get('[data-testid="reason"]').text()).toBe(
      "Connected, but none of its numbers has data. Check the collector's log on web-1: journalctl -u watchlog-integrations -n 50",
    );
    expect(row('shop/redis').get('[data-testid="reason"]').text()).toContain(
      'kubectl -n watchlog logs -l app.kubernetes.io/component=integrations --tail 50',
    );
  });

  it('has the words for every PostgreSQL reason and tab', () => {
    const reasons = (en as { integrations: { reasons: Record<string, string> } }).integrations
      .reasons;
    for (const code of [
      'connections_near_max',
      'long_query',
      'idle_in_transaction',
      'lock_waits',
      'deadlocks',
      'replica_lag',
      'slot_retains_wal',
      'wraparound_risk',
      'cache_hit_low',
      'autovacuum_not_finishing',
      'statements_unavailable',
    ]) {
      expect(reasons[code], code).toBeTruthy();
    }
    const pg = (en as unknown as { integrations: { postgres: { tabs: Record<string, string> } } })
      .integrations.postgres;
    expect(Object.keys(pg.tabs)).toEqual([
      'overview',
      'connections',
      'queries',
      'locks',
      'replication',
      'tables',
      'vacuum',
      // The one page (1.7) and its drawers: a service, the blocking tree.
      'page',
      'client',
      'blocking',
    ]);
  });
});

describe('Right now on the list', () => {
  it('shows the sentence its page opens with once it is here, else the reason', async () => {
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: APPS } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: [] } },
      'GET /api/v1/applications/right-now': {
        status: 200,
        body: {
          rightNow: {
            a1: { severity: 'ok', sentence: { key: 'integrations.redis.page.hero.healthy' } },
          },
        },
      },
    });
    const { wrapper } = await mountPage();
    const row = (name: string) =>
      wrapper
        .findAll('[data-testid="application-row"]')
        .find((r) => r.find('.font-mono').text() === name)!;
    expect(row('shop/redis-cache').get('[data-testid="right-now"]').text()).toBe(
      'Everything is answering.',
    );
    expect(row('shop/redis-cache').find('[data-testid="reason"]').exists()).toBe(false);
    // Not connected: no hero, its reason as before.
    expect(row('payments/postgres').find('[data-testid="right-now"]').exists()).toBe(false);
    expect(row('payments/postgres').get('[data-testid="reason"]').text()).toBe(
      "Can't connect: connection refused",
    );
    expect(wrapper.text()).toContain('Right now');
  });
});

describe('a calm sentence beside a health that is not', () => {
  it('says why under it (a setting the hero leaves out)', async () => {
    const warned = app({
      id: 'w1',
      type: 'redis',
      name: 'shop/redis',
      version: '7.4',
      where: { group: 'shop', host: null, address: null },
      health: 'warning',
      finding: { severity: 'warning', code: 'no_password', facts: { bind: '*' } },
    } as Parameters<typeof app>[0]);
    mockFetch({
      'GET /api/v1/applications': { status: 200, body: { applications: [warned] } },
      'GET /api/v1/applications/discovered': { status: 200, body: { discovered: [] } },
      'GET /api/v1/applications/right-now': {
        status: 200,
        body: {
          rightNow: {
            w1: { severity: 'ok', sentence: { key: 'integrations.redis.page.hero.healthy' } },
          },
        },
      },
    });
    const { wrapper } = await mountPage();
    const row = wrapper.get('[data-testid="application-row"]');
    expect(row.get('[data-testid="health"]').text()).toBe('Warning');
    expect(row.get('[data-testid="right-now"]').text()).toBe('Everything is answering.');
    expect(row.get('[data-testid="reason"]').text()).toContain('Redis needs no password');
  });
});
