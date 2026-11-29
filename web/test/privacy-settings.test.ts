// SPDX-License-Identifier: AGPL-3.0-only
// Settings → General → Client addresses (Nginx) (ADR-251): Owners and Admins change it, in
// Cloud too; a viewer sees the current choice.
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import PrivacySettings from '@/components/settings/PrivacySettings.vue';
import { useAuthStore } from '@/stores/auth';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

describe('Settings → Client addresses (Nginx)', () => {
  it('lets an admin in Cloud shorten them', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/settings/privacy': { status: 200, body: { nginxClientAddresses: 'on' } },
      'PUT /api/v1/settings/privacy': { status: 200, body: { nginxClientAddresses: 'shorten' } },
    });
    const { pinia, router, i18n } = await createPlugins('/settings?tab=general#privacy');
    const auth = useAuthStore();
    auth.user = { ...USER, role: 'admin' };
    auth.cloud = { signup: true } as never;
    const w = mount(PrivacySettings, { global: { plugins: [pinia, router, i18n] } });
    await flushPromises();
    expect(w.get('section').attributes('id')).toBe('privacy');
    expect(w.text()).toContain('Client addresses (Nginx)');
    expect(w.text()).toContain('The 50 busiest addresses per site, for 24 hours.');
    expect(w.text()).toContain('Addresses are deleted after 24 hours.');
    expect((w.get('[data-testid="privacy-nginx-on"]').element as HTMLInputElement).checked).toBe(
      true,
    );
    await w.get('[data-testid="privacy-nginx-shorten"]').setValue(true);
    await w.get('form').trigger('submit');
    await flushPromises();
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/api/v1/settings/privacy',
      body: { nginxClientAddresses: 'shorten' },
    });
    expect(w.text()).toContain('Saved');
  });

  it('shows a viewer the choice, read-only', async () => {
    mockFetch({
      'GET /api/v1/settings/privacy': { status: 200, body: { nginxClientAddresses: 'off' } },
    });
    const { pinia, router, i18n } = await createPlugins('/');
    useAuthStore().user = { ...USER, role: 'viewer' };
    const w = mount(PrivacySettings, { global: { plugins: [pinia, router, i18n] } });
    await flushPromises();
    expect(w.find('[data-testid="privacy-nginx-on"]').exists()).toBe(false);
    expect(w.find('[data-testid="save-privacy"]').exists()).toBe(false);
    expect(w.get('[data-testid="privacy-readonly"]').text()).toContain("Don't keep any");
  });
});
