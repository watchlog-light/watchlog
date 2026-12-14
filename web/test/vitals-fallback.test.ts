// SPDX-License-Identifier: AGPL-3.0-only
// Vitals (1.14.0): a map that fails to draw falls back to List, the page as it was.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { allClustersPath } from '@/lib/all-clusters';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { useAuthStore } from '@/stores/auth';
import VitalsPage from '@/views/VitalsPage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

vi.mock('@/lib/vitals-layout', async (actual) => ({
  ...(await actual<typeof import('@/lib/vitals-layout')>()),
  layoutVitals: () => {
    throw new Error('no room for a label');
  },
}));

afterEach(() => {
  localStorage.clear();
});

it('the map fails: List, with nothing lost', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockFetch({ [`GET /api/v1${allClustersPath(86_400, 'all')}`]: { status: 200, body: EXAMPLE } });
  const plugins = await createPlugins('/vitals');
  useAuthStore().user = USER;
  const w = mount(VitalsPage, {
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  expect(w.find('[data-testid="vitals-map"]').exists()).toBe(false);
  expect(w.find('[data-testid="ac-board"]').exists()).toBe(true);
  expect(w.get('[data-testid="vitals-view-list"]').attributes('aria-pressed')).toBe('true');
  // The user's choice is not changed by it.
  expect(localStorage.getItem(`watchlog.vitals.view.${USER.id}`)).toBeNull();
  w.unmount();
});
