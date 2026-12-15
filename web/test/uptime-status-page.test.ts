// SPDX-License-Identifier: AGPL-3.0-only
// The status page's settings (ADR-290, slice 3): the first save (the address follows the
// name until it is typed), the monitors shown under their public names and in order, the
// WatchLog line only Pro may remove, response times on or off (ADR-291), the logo, a page taken
// down, and Viewers' read-only view.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  moved,
  slugFrom,
  statusPageProblem,
  type MonitorList,
  type StatusPageSettings,
} from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import UptimeStatusPage from '@/views/UptimeStatusPage.vue';
import { mockFetch, problem, USER } from './fetch-mock';
import { createPlugins } from './helpers';

const M1 = '01a18f0e-a6c2-71ef-a7b4-42d765746e01';
const M2 = '01a18f0e-a6c2-71ef-a7b4-42d765746e02';
const M3 = '01a18f0e-a6c2-71ef-a7b4-42d765746e03';
const LIST = {
  monitors: [
    { id: M1, name: 'shop-prod-https' },
    { id: M2, name: 'checkout-api internal' },
    { id: M3, name: 'admin panel' },
  ],
} as unknown as MonitorList;
const EMPTY: StatusPageSettings = {
  page: null,
  url: null,
  base: 'https://status.watchlog.io',
  canRemoveWatchlogLine: false,
};
const SAVED: StatusPageSettings = {
  page: {
    slug: 'acme-shop',
    name: 'Acme Shop',
    enabled: true,
    noindex: false,
    watchlogLine: true,
    showResponseTimes: true,
    logo: null,
    monitors: [
      { id: M2, publicName: 'Checkout', publicId: 'k3v9x2qa' },
      { id: M1, publicName: 'Shop', publicId: 'p7m2c8re' },
    ],
    takenDown: false,
  },
  url: 'https://status.watchlog.io/acme-shop',
  base: 'https://status.watchlog.io',
  canRemoveWatchlogLine: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function mountPage(
  settings: StatusPageSettings,
  role: 'owner' | 'viewer' = 'owner',
  more = {},
) {
  const fetch = mockFetch({
    'GET /api/v1/uptime/status-page': { status: 200, body: settings },
    'GET /api/v1/uptime/monitors': { status: 200, body: LIST },
    ...more,
  });
  const { router, i18n, pinia } = await createPlugins('/uptime/status-page');
  useAuthStore().user = { ...USER, role };
  const wrapper = mount(UptimeStatusPage, { global: { plugins: [router, i18n, pinia] } });
  await flushPromises();
  return { wrapper, ...fetch };
}

describe('the status page settings', () => {
  it('sets up a page: the address follows the name, ticked monitors keep their order', async () => {
    const { wrapper, calls } = await mountPage(EMPTY, 'owner', {
      'PUT /api/v1/uptime/status-page': { status: 200, body: SAVED },
    });
    expect(wrapper.text()).toContain('status.watchlog.io/');
    expect(wrapper.text()).toContain('Save the page first, then add its logo.');
    // No page yet: nothing to open.
    expect(wrapper.find('[data-testid="status-page-open"]').exists()).toBe(false);
    await wrapper.get('[data-testid="status-page-name"]').setValue('Acme Shop');
    expect(
      (wrapper.get('[data-testid="status-page-slug"]').element as HTMLInputElement).value,
    ).toBe('acme-shop');
    const rows = () => wrapper.findAll('[data-testid="status-page-monitor"]');
    // Tick the checkout API, then the shop: shown in that order, under names to edit.
    await rows()[1]!.get('input[type="checkbox"]').trigger('change');
    await rows()[1]!.get('input[type="checkbox"]').trigger('change');
    expect(rows().map((r) => r.attributes('data-shown'))).toEqual(['true', 'true', 'false']);
    const names = wrapper.findAll('[data-testid="status-page-public-name"]');
    expect(names.map((n) => (n.element as HTMLInputElement).value)).toEqual([
      'checkout-api internal',
      'shop-prod-https',
    ]);
    await names[0]!.setValue('Checkout');
    await names[1]!.setValue('Shop');
    // The WatchLog line stays on Free.
    const line = wrapper.get('[data-testid="status-page-line"] input');
    expect(line.attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('On Pro you can remove this line.');
    // Response times are on until turned off.
    expect(
      (wrapper.get('[data-testid="status-page-response-times"] input').element as HTMLInputElement)
        .checked,
    ).toBe(true);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/api/v1/uptime/status-page');
    expect(put.body).toEqual({
      slug: 'acme-shop',
      name: 'Acme Shop',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      showResponseTimes: true,
      monitors: [
        { id: M2, publicName: 'Checkout' },
        { id: M1, publicName: 'Shop' },
      ],
    });
    // Saved: the page can be opened, and the logo added.
    expect(wrapper.get('[data-testid="status-page-open"]').attributes('href')).toBe(
      'https://status.watchlog.io/acme-shop',
    );
    expect(wrapper.find('[data-testid="status-page-logo-upload"]').exists()).toBe(true);
  });

  it('reorders the shown monitors and shows the API’s refusal', async () => {
    const { wrapper, calls } = await mountPage(SAVED, 'owner', {
      'PUT /api/v1/uptime/status-page': problem(
        409,
        'The address “acme-shop” is taken: choose another',
      ),
    });
    const publicNames = () =>
      wrapper
        .findAll('[data-testid="status-page-public-name"]')
        .map((n) => (n.element as HTMLInputElement).value);
    expect(publicNames()).toEqual(['Checkout', 'Shop']);
    await wrapper.get('button[aria-label="Move shop-prod-https up"]').trigger('click');
    expect(publicNames()).toEqual(['Shop', 'Checkout']);
    // The first can't go up, the last shown can't go down into the hidden ones.
    expect(
      wrapper.get('button[aria-label="Move shop-prod-https up"]').attributes('disabled'),
    ).toBeDefined();
    expect(
      wrapper.get('button[aria-label="Move checkout-api internal down"]').attributes('disabled'),
    ).toBeDefined();
    await wrapper.get('[data-testid="status-page-noindex"] input').setValue(true);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({
      noindex: true,
      monitors: [
        { id: M1, publicName: 'Shop' },
        { id: M2, publicName: 'Checkout' },
      ],
    });
    expect(wrapper.get('[data-testid="status-page-error"]').text()).toContain('is taken');
  });

  it('turns response times off, and never sends the services’ public ids', async () => {
    const { wrapper, calls } = await mountPage(SAVED, 'owner', {
      'PUT /api/v1/uptime/status-page': { status: 200, body: SAVED },
    });
    expect(wrapper.text()).toContain('Show response times');
    await wrapper.get('[data-testid="status-page-response-times"] input').setValue(false);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    const body = calls.find((c) => c.method === 'PUT')!.body as Record<string, unknown>;
    expect(body.showResponseTimes).toBe(false);
    expect(JSON.stringify(body)).not.toContain('publicId');
  });

  it('reads a page saved before the setting existed as on', async () => {
    const old: Partial<NonNullable<StatusPageSettings['page']>> = { ...SAVED.page! };
    delete old.showResponseTimes;
    const { wrapper } = await mountPage({ ...SAVED, page: old as StatusPageSettings['page'] });
    expect(
      (wrapper.get('[data-testid="status-page-response-times"] input').element as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it('refuses to send a page without a name, a good address or public names', async () => {
    const { wrapper, calls } = await mountPage(SAVED);
    await wrapper.get('[data-testid="status-page-slug"]').setValue('-bad-');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(wrapper.get('[data-testid="status-page-error"]').text()).toMatch(/3 to 40/);
  });

  it('sends a logo as base64 and refuses a file over 256 KB before sending', async () => {
    const withLogo = {
      ...SAVED,
      page: {
        ...SAVED.page!,
        logo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', updatedAt: 1 },
      },
    };
    const { wrapper, calls } = await mountPage(SAVED, 'owner', {
      'PUT /api/v1/uptime/status-page/logo': { status: 200, body: withLogo },
    });
    const file = wrapper.get('[data-testid="status-page-logo-file"]');
    const big = new File([new Uint8Array(300 * 1024)], 'big.png', { type: 'image/png' });
    Object.defineProperty(file.element, 'files', { value: [big], configurable: true });
    await file.trigger('change');
    await flushPromises();
    expect(calls.some((c) => c.path.endsWith('/logo'))).toBe(false);
    expect(wrapper.text()).toContain('The file is over 256 KB.');
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', {
      type: 'image/png',
    });
    Object.defineProperty(file.element, 'files', { value: [png], configurable: true });
    await file.trigger('change');
    await flushPromises();
    const put = calls.find((c) => c.path === '/api/v1/uptime/status-page/logo')!;
    expect(put.body).toEqual({ image: 'iVBORw==' });
    expect(wrapper.get('[data-testid="status-page-logo"] img').attributes('src')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
    expect(wrapper.find('[data-testid="status-page-logo-remove"]').exists()).toBe(true);
  });

  it('says when WatchLog took the page down, and offers no link to it', async () => {
    const { wrapper } = await mountPage({ ...SAVED, page: { ...SAVED.page!, takenDown: true } });
    expect(wrapper.get('[data-testid="status-page-taken-down"]').text()).toContain(
      'abuse@watchlog.io',
    );
    expect(wrapper.find('[data-testid="status-page-open"]').exists()).toBe(false);
  });

  it('is read-only for Viewers', async () => {
    const { wrapper } = await mountPage({ ...SAVED, canRemoveWatchlogLine: true }, 'viewer');
    expect(wrapper.find('[data-testid="status-page-save"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="status-page-logo-upload"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="status-page-name"]').attributes('disabled')).toBeDefined();
    expect(
      wrapper.get('[data-testid="status-page-line"] input').attributes('disabled'),
    ).toBeDefined();
    // The page is still there to open.
    expect(wrapper.find('[data-testid="status-page-open"]').exists()).toBe(true);
  });
});

describe('status page helpers', () => {
  it('suggests an address from a name', () => {
    expect(slugFrom('Acme Shop')).toBe('acme-shop');
    expect(slugFrom('  Café & Co. — Status!  ')).toBe('cafe-co-status');
    expect(slugFrom('x'.repeat(50))).toHaveLength(40);
    expect(slugFrom(`${'a'.repeat(39)}-b`)).toBe('a'.repeat(39));
  });
  it('moves within bounds', () => {
    expect(moved(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moved(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moved(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });
  it('says what is missing', () => {
    const ok = {
      slug: 'acme',
      name: 'Acme',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      showResponseTimes: true,
      monitors: [],
    };
    expect(statusPageProblem(ok)).toBeNull();
    expect(statusPageProblem({ ...ok, name: ' ' })).toBe('uptime.statusPage.problem.name');
    expect(statusPageProblem({ ...ok, slug: 'ab' })).toBe('uptime.statusPage.problem.slug');
    expect(statusPageProblem({ ...ok, monitors: [{ id: M1, publicName: ' ' }] })).toBe(
      'uptime.statusPage.problem.publicName',
    );
  });
});
