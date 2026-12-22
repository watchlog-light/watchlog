// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's page (1.5): an upstream's servers as cards side by side, the log_format to copy with
// the client-address setting beside it, the site chips that filter a whole tab (?site=, kept
// across tabs and sent with every panels request), and item pages whose names hold spaces and
// slashes ("GET /orders/{id}").
import { flushPromises, mount } from '@vue/test-utils';
import type { Application, ApplicationDetail, Panel } from '@watchlog/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { itemRoute } from '@/lib/service-links';
import { SERVICE_PAGE } from '@/lib/service-page';
import { useAuthStore } from '@/stores/auth';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn() })),
}));
const observer = class {
  observe() {}
  disconnect() {}
};
vi.stubGlobal('ResizeObserver', observer);
const { default: ServicePanel } = await import('@/components/panels/ServicePanel.vue');
const { default: ApplicationPage } = await import('@/views/ApplicationPage.vue');
const { default: ApplicationDbItemPage } = await import('@/views/ApplicationDbItemPage.vue');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('ResizeObserver', observer);
  document.body.innerHTML = '';
});

const ID = '01a1c000-0000-7000-8000-0000000000bb';
const CLUSTER = {
  id: '01a1c000-0000-7000-8000-000000000002',
  name: 'web',
  kind: 'server' as const,
};
const base = { span: 2 as const, state: 'ok' as const, title: 'integrations.nginx.panels.busiest' };

async function mountPanel(panel: Panel) {
  const plugins = await createPlugins('/');
  return mount(ServicePanel, {
    props: { panel, window: [0, 3600] as [number, number] },
    global: {
      plugins: [plugins.router, plugins.i18n, plugins.pinia],
      provide: { [SERVICE_PAGE as symbol]: { appId: ID, clusterId: CLUSTER.id } },
    },
    attachTo: document.body,
  });
}

describe('the cards panel', () => {
  it("puts an upstream's servers side by side, the refusing one in red with its words", async () => {
    const w = await mountPanel({
      ...base,
      id: 'servers',
      kind: 'cards',
      items: [
        {
          name: '10.0.3.12:3000',
          sub: { key: 'integrations.page.host', values: { host: 'web-02' } },
          state: { key: 'integrations.severity.ok' },
          severity: 'ok',
          link: { kind: 'item', tab: 'upstream', id: 'checkout-api', name: 'checkout-api' },
          rows: [
            { labelKey: 'integrations.nginx.panels.requests', value: 298, unit: 'per_second' },
            { labelKey: 'integrations.nginx.panels.p95', value: 0.19, unit: 'seconds' },
          ],
        },
        {
          name: '10.0.3.14:3000',
          state: { key: 'integrations.severity.critical' },
          severity: 'critical',
          rows: [
            {
              labelKey: 'integrations.nginx.panels.errors15m',
              value: 1,
              unit: 'ratio',
              severity: 'critical',
            },
            {
              labelKey: 'integrations.nginx.panels.latency',
              value: null,
              text: { key: 'integrations.page.host', values: { host: 'connect() failed (111)' } },
              severity: 'critical',
            },
          ],
        },
      ],
    });
    const cards = w.findAll('[data-testid="card"]');
    expect(cards).toHaveLength(2);
    expect(w.get('ul').classes()).toEqual(
      expect.arrayContaining(['md:grid-cols-2', 'xl:grid-cols-3']),
    );

    const ok = cards[0]!;
    expect(ok.classes()).toContain('border-border');
    expect(ok.get('[data-testid="card-state"]').text()).toBe('Healthy');
    expect(ok.get('[data-testid="card-state"]').classes()).toContain('text-ok-text');
    expect(ok.get('[data-testid="card-sub"]').text()).toBe('on web-02');
    expect(ok.get('a').attributes('href')).toBe(`/applications/${ID}/items/upstream/checkout-api`);
    expect(
      ok
        .findAll('[data-testid="card-row"]')
        .map((r) => `${r.get('dt').text()} ${r.get('dd').text()}`),
    ).toEqual(['Requests/s 298/s', 'p95 190 ms']);

    const bad = cards[1]!;
    expect(bad.attributes('data-severity')).toBe('critical');
    expect(bad.classes()).toContain('border-critical/50');
    expect(bad.find('a').exists()).toBe(false);
    expect(bad.get('[data-testid="card-state"]').classes()).toContain('text-critical-text');
    const rows = bad.findAll('[data-testid="card-row"] dd');
    expect(rows[0]!.text()).toBe('100%');
    expect(rows[1]!.text()).toBe('on connect() failed (111)');
    expect(rows.every((r) => r.classes().includes('text-critical-text'))).toBe(true);
    w.unmount();
  });
});

describe('the code panel', () => {
  it('shows the line above, the code with its copy button, the line below and the setting', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const code =
      "log_format watchlog '$remote_addr - $remote_user';\naccess_log /var/log/nginx/access.log watchlog;";
    const w = await mountPanel({
      ...base,
      id: 'log-format',
      kind: 'code',
      lead: { key: 'integrations.page.host', values: { host: 'web-01' } },
      code,
      foot: { key: 'integrations.page.namespace', values: { namespace: 'x' } },
      setting: [
        {
          labelKey: 'integrations.nginx.item.client',
          value: { key: 'integrations.severity.ok' },
          link: { href: '/settings/general', key: 'integrations.page.settings' },
        },
        { labelKey: 'integrations.nginx.item.site', value: { key: 'integrations.severity.info' } },
      ],
    });
    expect(w.get('[data-testid="code-lead"]').text()).toBe('on web-01');
    expect(w.get('[data-testid="code-block"] code').text()).toBe(code);
    // 1.7: a long log_format line scrolls sideways, never wraps.
    expect(w.get('[data-testid="code-block"] pre').classes()).toContain('overflow-x-auto');
    expect(w.get('[data-testid="code-block"] pre').classes()).not.toContain('whitespace-pre-wrap');
    expect(w.get('[data-testid="code-foot"]').text()).toBe('namespace x');
    await w.get('[data-testid="copy"]').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(code);

    const side = w.get('[data-testid="code-setting"]');
    const rows = side.findAll('[data-testid="setting-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('Client address');
    expect(rows[0]!.text()).toContain('Healthy');
    expect(rows[0]!.get('[data-testid="setting-link"]').attributes('href')).toBe(
      '/settings/general',
    );
    expect(rows[1]!.find('[data-testid="setting-link"]').exists()).toBe(false);
    w.unmount();
  });

  it('has no side box without a setting', async () => {
    const w = await mountPanel({ ...base, id: 'reload', kind: 'code', code: 'nginx -s reload' });
    expect(w.find('[data-testid="code-setting"]').exists()).toBe(false);
    expect(w.find('[data-testid="code-lead"]').exists()).toBe(false);
    expect(w.get('[data-testid="code-block"] code').text()).toBe('nginx -s reload');
    w.unmount();
  });
});

function detail(over: Partial<Application> = {}): ApplicationDetail {
  return {
    application: {
      id: ID,
      type: 'nginx',
      name: 'edge-nginx',
      version: '1.27',
      product: null,
      cluster: CLUSTER,
      where: { group: null, host: 'web-01', address: null },
      target: { kind: 'process', host: 'web-01', name: 'nginx', port: 80 },
      health: 'ok',
      reason: { code: 'connected', facts: {} },
      members: { up: 1, total: 1 },
      monitoredSince: '2026-11-09T10:00:00.000Z',
      lastReportAt: '2026-11-09T10:01:00.000Z',
      ...over,
    } as Application,
    reasons: [{ severity: 'ok', code: 'connected', facts: {} }],
    connected: { flows: true, items: [] },
    page: {
      id: 'nginx',
      onePage: true,
      tabs: [
        { id: 'overview', title: 'integrations.nginx.tabs.overview' },
        { id: 'sites', title: 'integrations.nginx.item.site' },
        { id: 'urls', title: 'integrations.nginx.item.pattern' },
      ],
    },
    range: 3600,
  };
}

const SITES = {
  param: 'site',
  allKey: 'integrations.nginx.item.site',
  options: [
    { value: 'shop.example.com', label: 'shop.example.com', severity: 'critical' as const },
    { value: 'api.example.com', label: 'api.example.com' },
  ],
  value: null,
};
const panelsOf = (tab: string, value: string | null) => ({
  tab,
  range: 3600,
  panels: [{ ...base, id: 'reload', kind: 'code', code: 'nginx -s reload' }],
  filter: { ...SITES, value },
});

async function mountAt(view: unknown, path: string) {
  const plugins = await createPlugins(path);
  useAuthStore().user = USER;
  const wrapper = mount(view as never, {
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router: plugins.router };
}

describe("the tab's filter chips", () => {
  // 1.6 (ADR-252): one page; the site is chosen in its header and goes with the page's request
  // and every drawer's, from the address on the first request on.
  it('sends the site from the address with the page and its drawer, encoded, and drops it', async () => {
    const site = 'a b&c.example.com';
    const q = `range=3600&site=${encodeURIComponent(site)}`;
    const panels = `/api/v1/applications/${ID}/panels`;
    const { calls } = mockFetch({
      [`GET /api/v1/applications/${ID}?range=3600`]: { status: 200, body: detail() },
      [`GET ${panels}?tab=page&${q}`]: { status: 200, body: panelsOf('page', site) },
      [`GET ${panels}?tab=urls&${q}`]: { status: 200, body: panelsOf('urls', site) },
      [`GET ${panels}?tab=page&range=3600`]: { status: 200, body: panelsOf('page', null) },
      [`GET ${panels}?tab=urls&range=3600`]: { status: 200, body: panelsOf('urls', null) },
      'GET /api/v1/alert-rules': { status: 200, body: { rules: [] } },
    });
    const { wrapper, router } = await mountAt(
      ApplicationPage,
      `/applications/${ID}?site=${encodeURIComponent(site)}&open=urls`,
    );
    const paths = calls.map((c) => c.path);
    expect(paths).toContain(`${panels}?tab=page&${q}`);
    expect(paths).toContain(`${panels}?tab=urls&${q}`);
    expect(q).toContain('site=a%20b%26c.example.com');
    // No tab bar and no chips: the site is the header's choice.
    expect(wrapper.find('[role="tablist"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="site-select"]').exists()).toBe(true);
    await router.replace({ query: { open: 'urls' } });
    await flushPromises();
    expect(calls.map((c) => c.path)).toContain(`${panels}?tab=page&range=3600`);
    wrapper.unmount();
  });

  it('shows no chips on a tab without a filter', async () => {
    mockFetch({
      [`GET /api/v1/applications/${ID}?range=3600`]: { status: 200, body: detail() },
      [`GET /api/v1/applications/${ID}/panels?tab=page&range=3600`]: {
        status: 200,
        body: { tab: 'page', range: 3600, panels: [] },
      },
    });
    const { wrapper } = await mountAt(ApplicationPage, `/applications/${ID}`);
    expect(wrapper.find('[data-testid="tab-filter"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="site-select"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("Nginx's item pages", () => {
  it('encodes a URL pattern in the address and in the request, and names it', async () => {
    const pattern = 'GET /orders/{id}';
    const { router: r } = await createPlugins('/');
    const href = r.resolve(itemRoute(ID, 'pattern', pattern)).href;
    expect(href).toBe(`/applications/${ID}/items/pattern/GET%20%2Forders%2F%7Bid%7D`);
    expect(r.resolve(href).params.item).toBe(pattern);

    const asked = `/api/v1/applications/${ID}/panels?tab=pattern&pattern=${encodeURIComponent(pattern)}&range=3600`;
    const { calls } = mockFetch({
      [`GET /api/v1/applications/${ID}?range=3600`]: { status: 200, body: detail() },
      [`GET ${asked}`]: {
        status: 200,
        body: { tab: 'pattern', range: 3600, panels: [] },
      },
    });
    const { wrapper } = await mountAt(ApplicationDbItemPage, href);
    expect(calls.map((c) => c.path)).toContain(asked);
    expect(asked).toContain('pattern=GET%20%2Forders%2F%7Bid%7D');
    expect(wrapper.get('[data-testid="db-item-name"]').text()).toBe(pattern);
    expect(wrapper.text()).toContain('URL pattern');
    const backLink = wrapper.get('[data-testid="db-item-back"]');
    expect(backLink.attributes('href')).toBe(`/applications/${ID}?tab=urls`);
    expect(backLink.text()).toContain('URLs');
    wrapper.unmount();
  });

  it.each([
    ['site', 'shop.example.com', 'Site'],
    ['upstream', 'checkout-api', 'Upstream'],
    ['client', '203.0.113.40', 'Client address'],
  ])('opens a %s page with its own parameter', async (tab, item, kind) => {
    const asked = `/api/v1/applications/${ID}/panels?tab=${tab}&${tab}=${encodeURIComponent(item)}&range=3600`;
    const { calls } = mockFetch({
      [`GET /api/v1/applications/${ID}?range=3600`]: { status: 200, body: detail() },
      [`GET ${asked}`]: { status: 200, body: { tab, range: 3600, panels: [] } },
    });
    const { wrapper } = await mountAt(
      ApplicationDbItemPage,
      `/applications/${ID}/items/${tab}/${item}`,
    );
    expect(calls.map((c) => c.path)).toContain(asked);
    expect(wrapper.get('[data-testid="db-item-name"]').text()).toBe(item);
    expect(wrapper.text()).toContain(kind);
    wrapper.unmount();
  });
});

describe('the notes under a calm hero', () => {
  // 1.7 (ADR-259): a setting's warning the hero leaves out (Redis without a password) is said
  // under it, in amber, as the list counts it; a broken hero keeps only the info notes.
  const hero = (severity: 'ok' | 'critical') => ({
    ...base,
    id: 'hero',
    kind: 'hero',
    severity,
    sentence: { key: 'appPage.hero.now' },
    numbers: [],
  });
  const warn = { severity: 'warning', code: 'no_password', facts: { bind: '*' } };
  async function notesWith(severity: 'ok' | 'critical') {
    const d = detail({ type: 'redis' } as Partial<Application>);
    d.page.id = 'redis';
    d.reasons = [...d.reasons, warn] as ApplicationDetail['reasons'];
    mockFetch({
      [`GET /api/v1/applications/${ID}?range=3600`]: { status: 200, body: d },
      [`GET /api/v1/applications/${ID}/panels?tab=page&range=3600`]: {
        status: 200,
        body: { tab: 'page', range: 3600, panels: [hero(severity)] },
      },
      'GET /api/v1/alert-rules': { status: 200, body: { rules: [] } },
    });
    const { wrapper } = await mountAt(ApplicationPage, `/applications/${ID}`);
    return wrapper;
  }
  it('says a warning under a calm hero, in amber', async () => {
    const w = await notesWith('ok');
    const note = w.get('[data-testid="notes"] span');
    expect(note.text()).toContain('Redis needs no password');
    expect(note.classes()).toContain('text-page-amber-text');
    w.unmount();
  });
  it('leaves it out beside a broken hero', async () => {
    const w = await notesWith('critical');
    expect(w.find('[data-testid="notes"]').exists()).toBe(false);
    w.unmount();
  });
});
