// SPDX-License-Identifier: AGPL-3.0-only
// The onboarding's website or API (ADR-290, designs 8 and 9): where Uptime runs it is the first
// choice and the chosen one; the address is tried as it is typed; "Start checking" makes the
// first monitor with the plan's defaults and email alerts to the account's address, asking for
// the emailed code in place when the address isn't verified; then "is being watched" with its
// three next steps. Where Uptime doesn't run, the wizard is today's: two choices.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '@/api/cloud';
import type { Monitor, MonitorList } from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useStartStore } from '@/stores/start';
import OnboardingPage from '@/views/OnboardingPage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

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
const CLOUD_USER = { ...USER, org: { ...USER.org, slug: 'acme', plan: 'free' as const } };
const ACCOUNT = {
  email: 'sara@acme.dev',
  emailVerified: true,
  verifyBy: null,
  restriction: null,
  password: true,
  mfa: { enabled: false, required: false, recoveryCodesLeft: 0 },
  identities: [],
};
const MONITOR_ID = '01a19300-0000-7000-8000-0000000000aa';
const CHANNEL_ID = '01a19300-0000-7000-8000-0000000000cc';
const EMPTY: MonitorList = {
  monitors: [],
  limits: { monitors: 5, minIntervalS: 300 },
  cloudChecks: { ok: true, since: null, reason: null },
  downgrade: null,
  summary: { uptime30d: null, typicalMs: null, incidentsThisMonth: 0, downNow: 0, downSince: null },
};
const MONITOR: Monitor = {
  id: MONITOR_ID,
  name: 'shop.example.com',
  kind: 'http',
  target: 'https://shop.example.com',
  host: 'shop.example.com',
  intervalS: 300,
  timeoutS: 10,
  downAfter: 2,
  expectMin: 200,
  expectMax: 399,
  keyword: null,
  checker: { kind: 'cloud' },
  channelIds: [CHANNEL_ID],
  paused: null,
  state: 'up',
  stateSince: Date.now() - 60_000,
  error: null,
  lastCheck: { at: Date.now() - 30_000, ok: true, ms: 212, status: 200 },
  uptime30d: null,
  last24h: [...Array<'none'>(46).fill('none'), 'up', 'up'],
  usual: null,
  certificate: null,
  createdAt: Date.now() - 60_000,
  servedBy: null,
  why: null,
};
const TRIAL = {
  ok: true,
  status: 200,
  total_ms: 212,
  cert: { notAfter: Date.now() + 61.5 * 86_400_000 },
};

async function open(path: string, { uptime = true, verified = true } = {}) {
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.cloud = CONFIG;
  auth.loaded = true;
  auth.user = CLOUD_USER;
  auth.uptime = uptime;
  auth.account = { ...ACCOUNT, emailVerified: verified };
  const wrapper = mount(OnboardingPage, {
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  return { wrapper, router: plugins.router };
}
const words = (s: string) => s.replace(/\s+/g, ' ').trim();

beforeEach(() => vi.stubGlobal('EventSource', class {}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('a website or API, first', () => {
  it('is the first choice and the chosen one where Uptime runs; today’s two elsewhere', async () => {
    mockFetch({ 'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY } });
    const on = await open('/onboarding');
    const cards = on.wrapper.findAll('label[data-testid^="kind-"]');
    expect(cards.map((c) => c.attributes('data-testid'))).toEqual([
      'kind-website',
      'kind-kubernetes',
      'kind-server',
    ]);
    expect((cards[0]!.get('input').element as HTMLInputElement).checked).toBe(true);
    expect(words(cards[0]!.text())).toContain('A website or API');
    expect(words(cards[0]!.text())).toContain('Ready in a minute');
    // The Servers card says what the next step does.
    expect(words(cards[2]!.text())).toContain('One command per server.');
    expect(words(cards[2]!.text())).toContain('one command · deb · rpm · docker');
    // "Set up" for every choice.
    expect(words(on.wrapper.get('ol').text())).toContain('Set up');
    expect(on.wrapper.find('[data-testid="website-input"]').exists()).toBe(true);
    expect(words(on.wrapper.get('[data-testid="website-address"]').text())).toContain(
      'Checked every 5 minutes from WatchLog Cloud.',
    );
    expect(on.wrapper.get('[data-testid="website-start"]').text()).toBe('Start checking');
    // Kubernetes or Servers: today's name and Continue.
    await cards[1]!.get('input').setValue(true);
    expect(on.wrapper.find('[data-testid="website-input"]').exists()).toBe(false);
    expect(on.wrapper.find('[data-testid="wizard-continue"]').exists()).toBe(true);
    on.wrapper.unmount();

    mockFetch({});
    const off = await open('/onboarding', { uptime: false });
    expect(
      off.wrapper.findAll('label[data-testid^="kind-"]').map((c) => c.attributes('data-testid')),
    ).toEqual(['kind-kubernetes', 'kind-server']);
    expect(
      (off.wrapper.get('[data-testid="kind-kubernetes"] input').element as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(off.wrapper.find('[data-testid="website-input"]').exists()).toBe(false);
  });

  it('opens with ?kind= chosen (the agent from Uptime and the sidebar)', async () => {
    mockFetch({ 'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY } });
    const { wrapper } = await open('/onboarding?kind=server');
    expect(
      (wrapper.get('[data-testid="kind-server"] input').element as HTMLInputElement).checked,
    ).toBe(true);
    expect(wrapper.find('[data-testid="website-input"]').exists()).toBe(false);
  });

  it('tries the address as it is typed, then starts checking with email alerts on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = mockFetch({
      'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY },
      'POST /api/v1/uptime/trials': { status: 201, body: { id: 'trial-1' } },
      'GET /api/v1/uptime/trials/trial-1': { status: 200, body: { done: true, result: TRIAL } },
      'GET /api/v1/alert-channels': { status: 200, body: { channels: [] } },
      'POST /api/v1/alert-channels': {
        status: 201,
        body: { channel: { id: CHANNEL_ID, type: 'email', name: 'Email', config: {} } },
      },
      'POST /api/v1/uptime/monitors': { status: 201, body: MONITOR },
    });
    const { wrapper, router } = await open('/onboarding');
    await wrapper.get('[data-testid="website-input"] input').setValue('shop.example.com');
    await vi.advanceTimersByTimeAsync(2500);
    await flushPromises();
    const trial = wrapper.get('[data-testid="website-trial"]');
    expect(trial.attributes('data-state')).toBe('done');
    expect(words(trial.text())).toContain('Tried it just now');
    expect(words(trial.text())).toContain('200 in 212 ms');
    expect(words(wrapper.get('[data-testid="website-cert"]').text())).toContain(
      'valid, 61 days left',
    );
    expect(calls.find((c) => c.path === '/api/v1/uptime/trials')?.body).toEqual({
      kind: 'http',
      target: 'https://shop.example.com',
      intervalS: 300,
      checker: { kind: 'cloud' },
    });

    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(
      calls.find((c) => c.method === 'POST' && c.path === '/api/v1/alert-channels')?.body,
    ).toEqual({
      type: 'email',
      name: 'Email',
      settings: { recipients: ['sara@acme.dev'] },
      useForAllRules: true,
    });
    expect(
      calls.find((c) => c.method === 'POST' && c.path === '/api/v1/uptime/monitors')?.body,
    ).toEqual({
      kind: 'http',
      target: 'https://shop.example.com',
      intervalS: 300,
      downAfter: 2,
      checker: { kind: 'cloud' },
      channelIds: [CHANNEL_ID],
    });
    expect(router.currentRoute.value.query).toEqual({ monitor: MONITOR_ID });
  });

  it('reuses an email channel already to the account’s address', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY },
      'GET /api/v1/alert-channels': {
        status: 200,
        body: {
          channels: [
            {
              id: CHANNEL_ID,
              type: 'email',
              name: 'Me',
              config: { recipients: ['Sara@acme.dev'] },
            },
          ],
        },
      },
      'POST /api/v1/uptime/monitors': { status: 201, body: MONITOR },
    });
    const { wrapper } = await open('/onboarding');
    await wrapper.get('[data-testid="website-input"] input').setValue('https://shop.example.com');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v1/alert-channels')).toBe(
      false,
    );
    const made = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/uptime/monitors');
    expect((made?.body as { channelIds: string[] }).channelIds).toEqual([CHANNEL_ID]);
  });

  it('asks for the emailed code in place, keeping the address, then starts', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY },
      'POST /api/v1/auth/verify-email/code': { status: 200, body: { verified: true } },
      'GET /api/v1/auth/account': { status: 200, body: ACCOUNT },
      'GET /api/v1/alert-channels': { status: 200, body: { channels: [] } },
      'POST /api/v1/alert-channels': {
        status: 201,
        body: { channel: { id: CHANNEL_ID, type: 'email', name: 'Email', config: {} } },
      },
      'POST /api/v1/uptime/monitors': { status: 201, body: MONITOR },
    });
    const { wrapper, router } = await open('/onboarding', { verified: false });
    await wrapper.get('[data-testid="website-input"] input').setValue('https://shop.example.com');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const verify = wrapper.get('[data-testid="website-verify"]');
    expect(words(verify.text())).toContain('We sent a six-digit code to sara@acme.dev.');
    expect(
      (wrapper.get('[data-testid="website-input"] input').element as HTMLInputElement).value,
    ).toBe('https://shop.example.com');
    await verify.get('[data-testid="verify-code-input"] input').setValue('123 456');
    await verify.get('[data-testid="verify-code"]').trigger('submit');
    await flushPromises();
    expect(calls.find((c) => c.path === '/api/v1/auth/verify-email/code')?.body).toEqual({
      code: '123456',
    });
    expect(router.currentRoute.value.query).toEqual({ monitor: MONITOR_ID });
  });

  it('says what the server refuses, under the address', async () => {
    mockFetch({
      'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY },
      'GET /api/v1/alert-channels': { status: 200, body: { channels: [] } },
      'POST /api/v1/alert-channels': {
        status: 201,
        body: { channel: { id: CHANNEL_ID, type: 'email', name: 'Email', config: {} } },
      },
      'POST /api/v1/uptime/monitors': {
        status: 400,
        body: {
          title: 'Bad Request',
          status: 400,
          detail: 'That address is on a private network.',
        },
      },
    });
    const { wrapper, router } = await open('/onboarding');
    await wrapper.get('[data-testid="website-input"] input').setValue('http://10.0.0.5');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[data-testid="website-address"]').text()).toContain(
      'That address is on a private network.',
    );
    expect(router.currentRoute.value.query).toEqual({});
  });
});

describe('is being watched', () => {
  it('shows the monitor and three next steps; the agent leads into the install flow', async () => {
    mockFetch({
      'GET /api/v1/uptime/monitors': {
        status: 200,
        body: { ...EMPTY, monitors: [MONITOR] },
      },
    });
    const { wrapper } = await open(`/onboarding?monitor=${MONITOR_ID}`);
    expect(wrapper.get('[data-testid="watched-title"]').text()).toBe(
      'shop.example.com is being watched',
    );
    expect(words(wrapper.text())).toContain("You'll get an email the moment it stops answering.");
    const row = wrapper.get('[data-testid="watched-row"]');
    expect(words(row.text())).toContain(
      'https://shop.example.com · every 5 min · from WatchLog Cloud',
    );
    expect(row.get('[data-testid="watched-state"]').text()).toBe('Up');
    expect(words(wrapper.get('[data-testid="watched-more"]').text())).toContain(
      '4 more on your plan.',
    );
    expect(words(wrapper.get('[data-testid="watched-alerts"]').text())).toContain('Email is on.');
    expect(wrapper.get('[data-testid="watched-install"]').attributes('href')).toBe(
      '/onboarding?kind=kubernetes',
    );
    expect(wrapper.get('[data-testid="watched-add"]').attributes('href')).toBe(
      '/uptime/new?scope=all',
    );
    expect(wrapper.get('[data-testid="watched-channels"]').attributes('href')).toBe(
      '/settings?tab=channels',
    );
    // The stepper: What and Set up done, Alerts current.
    expect(wrapper.get('ol [aria-current="step"]').text()).toContain('Alerts');
  });
});

describe('an organisation that watches addresses and has no cluster', () => {
  it('is complete: it lands on Uptime, not in the wizard or on an empty Overview', async () => {
    const { default: OverviewPage } = await import('@/views/OverviewPage.vue');
    const { calls } = mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: [] } },
      'GET /api/v1/uptime/monitors': { status: 200, body: { ...EMPTY, monitors: [MONITOR] } },
      'GET /api/v1/alerts/summary': { status: 200, body: { firing: 0, channels: 0 } },
    });
    const plugins = await createPlugins('/');
    const auth = useAuthStore();
    auth.cloud = CONFIG;
    auth.loaded = true;
    auth.user = CLOUD_USER;
    auth.uptime = true;
    auth.account = ACCOUNT;
    const wrapper = mount(OverviewPage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    // The Uptime page is loaded lazily: the navigation ends a little later.
    await vi.waitFor(() => expect(plugins.router.currentRoute.value.name).toBe('uptime'));
    expect(calls.some((c) => c.path.startsWith('/api/v1/clusters/'))).toBe(false);
    expect(wrapper.text()).not.toContain('No cluster connected yet');
  });

  it('without a monitor, starts on the welcome page once, then Get started (ADR-311)', async () => {
    const { default: OverviewPage } = await import('@/views/OverviewPage.vue');
    mockFetch({
      'GET /api/v1/onboarding/start': [
        { status: 200, body: { welcome: true } },
        { status: 200, body: { welcome: false } },
      ],
      'GET /api/v1/clusters': { status: 200, body: { clusters: [] } },
      'GET /api/v1/uptime/monitors': { status: 200, body: EMPTY },
      'GET /api/v1/alerts/summary': { status: 200, body: { firing: 0, channels: 0 } },
    });
    const plugins = await createPlugins('/');
    const auth = useAuthStore();
    auth.cloud = CONFIG;
    auth.loaded = true;
    auth.user = CLOUD_USER;
    auth.uptime = true;
    auth.account = ACCOUNT;
    mount(OverviewPage, { global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] } });
    await vi.waitFor(() => expect(plugins.router.currentRoute.value.name).toBe('welcome'));
    useStartStore().stale();
    await plugins.router.push('/');
    mount(OverviewPage, { global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] } });
    await vi.waitFor(() => expect(plugins.router.currentRoute.value.name).toBe('get-started'));
  });
});
