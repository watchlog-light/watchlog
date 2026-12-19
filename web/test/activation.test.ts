// SPDX-License-Identifier: AGPL-3.0-only
// Cloud's first minutes (ADR-311): the welcome page (three boxes where Uptime runs, two
// elsewhere, and nothing calls Uptime there), the install page (made behind "Show the command",
// its three steps, the amber box two minutes after the copy, moving on by itself), the first
// result, Get started, the landing rule, where a sign-up came from, and Free's Vitals summary
// never asked for.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig, StartState } from '@/api/cloud';
import { defaultName, firstName, mmss } from '@/lib/activation';
import { signupSourceOf } from '@/lib/signup-source';
import type { Monitor, MonitorList } from '@/lib/uptime';
import { installLandingRule } from '@/router';
import { useAllClustersStore } from '@/stores/allClusters';
import { useAuthStore } from '@/stores/auth';
import FirstResultPage from '@/views/FirstResultPage.vue';
import GetStartedPage from '@/views/GetStartedPage.vue';
import InstallPage from '@/views/InstallPage.vue';
import WelcomePage from '@/views/WelcomePage.vue';
import { mockFetch, USER, problem } from './fetch-mock';
import { createPlugins } from './helpers';

const ID = '01a19300-0000-7000-8000-0000000000c1';
const MONITOR_ID = '01a19300-0000-7000-8000-0000000000aa';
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
const CLOUD_USER = {
  ...USER,
  name: 'Mira Lind',
  email: 'mira@shop.example',
  org: { ...USER.org, slug: 'shop', plan: 'free' as const },
};
const ACCOUNT = {
  email: 'mira@shop.example',
  emailVerified: true,
  verifyBy: null,
  restriction: null,
  password: true,
  mfa: { enabled: false, required: false, recoveryCodesLeft: 0 },
  identities: [],
};
const START = (over: Partial<StartState> = {}): StartState => ({
  welcome: true,
  watching: false,
  uptime: true,
  items: {
    website: { done: false },
    agent: { done: false },
    alerts: { done: false, email: false },
  },
  done: 0,
  total: 3,
  email: 'mira@shop.example',
  verified: true,
  pending: [],
  ...over,
});
const CLUSTER = (kind: 'kubernetes' | 'server') => ({
  id: ID,
  name: kind === 'server' ? 'shop-servers' : 'shop-cluster',
  kind,
  status: 'pending',
  nodeCount: 0,
  agentVersion: null,
  firstSeenAt: null,
  lastSeenAt: null,
  createdAt: new Date().toISOString(),
  ingestFailure: null,
});
const INSTALL = {
  script: "curl -fsSL 'https://ingest.watchlog.io/install.sh' | sudo sh -s -- --token wl_ct_secret",
  helm: 'kubectl create namespace watchlog && \\\nhelm install watchlog-agent oci://… --set token=wl_ct_secret',
  kubectl: 'kubectl apply -f …',
  deb: 'deb …',
  rpm: 'rpm …',
  dockerRun: 'docker run …',
  compose: 'services: …',
};
const created = (kind: 'kubernetes' | 'server') => ({
  cluster: CLUSTER(kind),
  token: { id: ID, prefix: 'abcd1234', value: 'wl_ct_secret', createdAt: '' },
  install: INSTALL,
});
const statusOf = (kind: 'kubernetes' | 'server', agent: boolean) => ({
  clusterId: ID,
  kind,
  createdAt: new Date().toISOString(),
  now: new Date().toISOString(),
  steps: [
    { id: 'agent', state: agent ? 'done' : 'waiting', since: null, nodes: agent ? 2 : 0 },
    {
      id: 'metrics',
      state: agent ? 'done' : 'waiting',
      since: null,
      nodes: 2,
      containers: 7,
      units: 12,
      processGroups: 1,
    },
  ],
  ready: agent,
  complete: false,
});

class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners: Record<string, ((e: { data: string }) => void)[]> = {};
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: { data: string }) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners[type] ?? []) fn({ data: JSON.stringify(data) });
  }
  close() {}
}

async function open(
  component: unknown,
  path: string,
  { uptime = true, verified = true, cloud = true } = {},
) {
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.cloud = cloud ? CONFIG : null;
  auth.loaded = true;
  auth.user = CLOUD_USER;
  auth.uptime = uptime;
  auth.account = { ...ACCOUNT, emailVerified: verified };
  const wrapper = mount(component as never, {
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  return { wrapper, router: plugins.router };
}
const words = (s: string) => s.replace(/\s+/g, ' ').trim();
type Calls = ReturnType<typeof mockFetch>['calls'];
const funnelOf = (calls: Calls) =>
  calls.filter((c) => c.path === '/api/v1/funnel').map((c) => c.body);

beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('helpers', () => {
  it('greets only by a name the person gave, and names the install without a form', () => {
    expect(firstName({ name: 'Mira Lind', email: 'mira@shop.example' })).toBe('Mira');
    // The sign-up's fallback name is the address's local part: no greeting by it.
    expect(firstName({ name: 'mira', email: 'mira@shop.example' })).toBe('');
    expect(firstName(null)).toBe('');
    expect(defaultName('shop', 'server')).toBe('shop-servers');
    expect(defaultName('Shop Co.', 'kubernetes', 2)).toBe('shop-co-cluster-2');
    expect(defaultName('', 'kubernetes')).toBe('my-cluster');
    expect(mmss(272_000)).toBe('4:32');
  });

  it('reads where a sign-up came from: hosts, paths and utm_source, never from this app', () => {
    const app = 'https://app.watchlog.io/signup';
    expect(
      signupSourceOf(
        `${app}?ref=https%3A%2F%2Fnews.example%2Fpost%3Fid%3D1&page=https%3A%2F%2Fwatchlog.io%2Fpricing&utm_source=hn`,
        'https://watchlog.io/pricing',
      ),
    ).toEqual({
      ref: 'https://news.example/post?id=1',
      page: 'https://watchlog.io/pricing',
      utm: 'hn',
    });
    expect(signupSourceOf(app, 'https://watchlog.io/')).toEqual({ ref: 'https://watchlog.io/' });
    expect(signupSourceOf(app, 'https://app.watchlog.io/login')).toBeUndefined();
    expect(signupSourceOf(app, '')).toBeUndefined();
  });
});

describe('the welcome page', () => {
  it('offers three boxes where Uptime runs, the website first, and greets by first name', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/onboarding/start': { status: 200, body: START() },
      'POST /api/v1/funnel': { status: 204 },
    });
    const { wrapper } = await open(WelcomePage, '/welcome?from=welcome-email');
    expect(wrapper.get('[data-testid="welcome-title"]').text()).toBe(
      'Welcome, Mira. What should we watch first?',
    );
    expect(
      wrapper.findAll('section[data-testid^="welcome-"]').map((s) => s.attributes('data-testid')),
    ).toEqual(['welcome-website', 'welcome-kubernetes', 'welcome-server']);
    expect(wrapper.get('[data-testid="show-server"]').attributes('href')).toBe(
      '/welcome/install?kind=server',
    );
    expect(wrapper.get('[data-testid="teammate-kubernetes"]').attributes('href')).toBe(
      '/welcome/install?kind=kubernetes&send=teammate',
    );
    expect(wrapper.get('[data-testid="welcome-demo"]').attributes()).toMatchObject({
      href: 'https://demo.watchlog.io',
      target: '_blank',
    });
    expect(funnelOf(calls)).toEqual([
      { name: 'welcome_seen' },
      { name: 'email_link_followed', props: { which: 'welcome-email' } },
    ]);
    await wrapper.get('[data-testid="show-server"]').trigger('click');
    await flushPromises();
    expect(funnelOf(calls).at(-1)).toEqual({
      name: 'start_picked',
      props: { start: 'servers' },
    });
  });

  it('without Uptime: the two agent boxes, neither first, and no Uptime route is called', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/onboarding/start': {
        status: 200,
        body: START({ uptime: false, items: { ...START().items, website: null }, total: 2 }),
      },
      'POST /api/v1/funnel': { status: 204 },
    });
    const { wrapper } = await open(WelcomePage, '/welcome', { uptime: false });
    expect(
      wrapper.findAll('section[data-testid^="welcome-"]').map((s) => s.attributes('data-testid')),
    ).toEqual(['welcome-kubernetes', 'welcome-server']);
    expect(wrapper.find('[data-testid="website-check"]').exists()).toBe(false);
    expect(calls.some((c) => c.path.includes('/uptime'))).toBe(false);
  });

  it('a website: makes the first monitor with email to the account and opens its result', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/onboarding/start': { status: 200, body: START() },
      'POST /api/v1/funnel': { status: 204 },
      'GET /api/v1/alert-channels': { status: 200, body: { channels: [] } },
      'POST /api/v1/alert-channels': { status: 201, body: { id: 'c1' } },
      'GET /api/v1/uptime/monitors': {
        status: 200,
        body: {
          monitors: [],
          limits: { monitors: 5, minIntervalS: 300 },
          cloudChecks: { ok: true, since: null, reason: null },
          downgrade: null,
          summary: {},
        },
      },
      'POST /api/v1/uptime/monitors': { status: 201, body: { id: MONITOR_ID } },
    });
    const { wrapper, router } = await open(WelcomePage, '/welcome');
    await wrapper.get('[data-testid="website-input"]').setValue('shop.example');
    await wrapper.get('[data-testid="website-check"]').trigger('submit');
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/uptime/monitors');
    expect(post?.body).toMatchObject({
      kind: 'http',
      target: 'https://shop.example',
      intervalS: 300,
      checker: { kind: 'cloud' },
    });
    expect(funnelOf(calls)).toContainEqual({ name: 'start_picked', props: { start: 'website' } });
    expect(router.currentRoute.value.fullPath).toBe(`/welcome/result?monitor=${MONITOR_ID}`);
  });

  it('?send=me: "Email the steps" picks the kind, makes it, and emails a link', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/onboarding/start': { status: 200, body: START() },
      'POST /api/v1/funnel': { status: 204 },
      'POST /api/v1/clusters': { status: 201, body: created('kubernetes') },
      'POST /api/v1/onboarding/email-steps': { status: 202, body: { sent: true } },
    });
    const { wrapper } = await open(WelcomePage, '/welcome?send=me');
    const to = wrapper.get('[data-testid="email-steps-to"]');
    expect((to.element as HTMLInputElement).value).toBe('mira@shop.example');
    await wrapper.get('[data-testid="email-steps-kind"] input[value="kubernetes"]').setValue(true);
    await wrapper.get('[data-testid="email-steps"]').trigger('submit');
    await flushPromises();
    expect(calls.find((c) => c.path === '/api/v1/clusters')?.body).toEqual({
      name: 'shop-cluster',
      kind: 'kubernetes',
    });
    expect(calls.find((c) => c.path === '/api/v1/onboarding/email-steps')?.body).toEqual({
      clusterId: ID,
      to: 'mira@shop.example',
    });
    expect(wrapper.get('[data-testid="email-steps-sent"]').text()).toContain(
      'Sent to mira@shop.example',
    );
  });
});

describe('the install page', () => {
  it('makes a fleet behind "Show the command", ticks the copy, shows the amber box after two minutes and moves on when it connects', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { calls } = mockFetch({
      'GET /api/v1/onboarding/start': { status: 200, body: START() },
      'POST /api/v1/funnel': { status: 204 },
      'POST /api/v1/clusters': { status: 201, body: created('server') },
      'GET /api/v1/clusters': { status: 200, body: { clusters: [CLUSTER('server')] } },
    });
    const { wrapper, router } = await open(InstallPage, '/welcome/install?kind=server');
    expect(calls.find((c) => c.path === '/api/v1/clusters' && c.method === 'POST')?.body).toEqual({
      name: 'shop-servers',
      kind: 'server',
    });
    expect(router.currentRoute.value.query).toEqual({ id: ID });
    expect(wrapper.get('[data-testid="install-command"]').text()).toContain(
      'sudo sh -s -- --token wl_ct_secret',
    );
    expect(wrapper.get('[data-testid="install-source"]').attributes('href')).toBe(
      'https://ingest.watchlog.io/install.sh',
    );
    expect(words(wrapper.text())).toContain('Paste it in a terminal on your server');
    expect(words(wrapper.text())).toContain('Waiting for your first server...');
    expect(wrapper.get('[data-testid="install-step-1"]').attributes('data-state')).toBe('current');
    expect(funnelOf(calls)).toContainEqual({
      name: 'install_page_seen',
      props: { kind: 'server' },
    });

    await wrapper.get('[data-testid="install-copy"]').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(INSTALL.script);
    expect(wrapper.get('[data-testid="install-step-1"]').attributes('data-state')).toBe('done');
    expect(wrapper.get('[data-testid="install-step-2"]').attributes('data-state')).toBe('current');
    expect(funnelOf(calls)).toContainEqual({
      name: 'install_command_copied',
      props: { method: 'script', kind: 'server' },
    });

    expect(wrapper.find('[data-testid="install-not-connected"]').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000 + 1000);
    await flushPromises();
    const amber = wrapper.get('[data-testid="install-not-connected"]');
    expect(words(amber.text())).toContain("Nothing has connected yet. It's usually one of these.");
    expect(amber.get('[data-testid="install-help"]').attributes('href')).toMatch(
      /^mailto:support@watchlog\.io\?subject=/,
    );
    expect(funnelOf(calls)).toContainEqual({
      name: 'not_connected_shown',
      props: { kind: 'server' },
    });

    FakeEventSource.all.at(-1)!.emit('status', statusOf('server', true));
    await flushPromises();
    expect(wrapper.get('[data-testid="install-step-3"]').attributes('data-state')).toBe('done');
    await vi.advanceTimersByTimeAsync(1600);
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe(`/welcome/result?id=${ID}`);
  });

  it('asks for the emailed code when the address isn’t verified', async () => {
    mockFetch({
      'GET /api/v1/onboarding/start': { status: 200, body: START({ verified: false }) },
      'POST /api/v1/funnel': { status: 204 },
      'POST /api/v1/clusters': {
        status: 403,
        body: {
          ...problem(403, 'Verify your email address first'),
          type: 'urn:watchlog:problem:email-unverified',
        },
      },
    });
    const { wrapper } = await open(InstallPage, '/welcome/install?kind=kubernetes', {
      verified: false,
    });
    expect(wrapper.find('[data-testid="install-verify"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="install-command"]').exists()).toBe(false);
  });

  it('from an email link: a new key for that cluster, Helm, and "Remind me tomorrow"', async () => {
    const { calls } = mockFetch({
      'POST /api/v1/funnel': { status: 204 },
      'GET /api/v1/onboarding/start': { status: 200, body: START() },
      'GET /api/v1/clusters': { status: 200, body: { clusters: [CLUSTER('kubernetes')] } },
      [`POST /api/v1/clusters/${ID}/tokens`]: { status: 201, body: { install: INSTALL } },
      'POST /api/v1/onboarding/remind': {
        status: 200,
        body: { dueAt: new Date(Date.now() + 86_400_000).toISOString() },
      },
    });
    const { wrapper } = await open(InstallPage, `/welcome/install?id=${ID}&from=reminder-email`);
    expect(wrapper.get('[data-testid="install-command"]').text()).toContain('helm install');
    expect(words(wrapper.text())).toContain('Run it where you have kubectl access to the cluster');
    expect(words(wrapper.text())).toContain('Waiting for your cluster...');
    expect(wrapper.get('[data-testid="install-source"]').text()).toContain(
      'Read the chart before you install it',
    );
    expect(funnelOf(calls)).toContainEqual({
      name: 'email_link_followed',
      props: { which: 'reminder-email' },
    });
    await wrapper.get('[data-testid="remind"]').trigger('click');
    await flushPromises();
    expect(calls.find((c) => c.path === '/api/v1/onboarding/remind')?.body).toEqual({
      clusterId: ID,
    });
    expect(wrapper.get('[data-testid="remind-done"]').text()).toMatch(/^We'll email you on /);
  });
});

describe('the first result', () => {
  const list = (m: Partial<Monitor>): MonitorList =>
    ({
      monitors: [
        {
          id: MONITOR_ID,
          name: 'shop.example',
          kind: 'http',
          target: 'https://shop.example',
          intervalS: 300,
          channelIds: ['c1'],
          state: 'up',
          error: null,
          // The checkers' times have fractions (ADR-305): the page rounds them.
          lastCheck: { at: Date.now() - 2000, ok: true, ms: 212.4167, status: 200 },
          ...m,
        },
      ],
      limits: { monitors: 5, minIntervalS: 300 },
    }) as unknown as MonitorList;

  it('up: the tick, how fast, every 5 minutes from the plan, and Continue to its page', async () => {
    mockFetch({
      'GET /api/v1/uptime/monitors': { status: 200, body: list({}) },
    });
    const { wrapper } = await open(FirstResultPage, `/welcome/result?monitor=${MONITOR_ID}`);
    expect(wrapper.get('[data-testid="result-title"]').text()).toBe('shop.example is up.');
    expect(words(wrapper.text())).toContain(
      "It answered in 212 ms. We'll check it every 5 minutes and email you the moment it stops.",
    );
    expect(wrapper.findAll('[data-testid="result-slots"] li')).toHaveLength(12);
    expect(wrapper.get('[data-testid="result-next"]').text()).toMatch(/^next in 4:5\d$/);
    expect(wrapper.get('[data-testid="result-continue"]').attributes('href')).toBe(
      `/uptime/${MONITOR_ID}`,
    );
    expect(wrapper.get('[data-testid="result-show-server"]').attributes('href')).toBe(
      '/welcome/install?kind=server',
    );
    await wrapper.get('[data-testid="result-unsure"]').trigger('click');
    expect(wrapper.get('[data-testid="result-unsure-text"]').text()).toContain(
      "If you sign in with SSH, it's a server.",
    );
  });

  it('waiting: "Checking", and past 20 s that the first check is on its way', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockFetch({
      'GET /api/v1/uptime/monitors': {
        status: 200,
        body: list({ state: 'waiting', lastCheck: null }),
      },
    });
    const { wrapper } = await open(FirstResultPage, `/welcome/result?monitor=${MONITOR_ID}`);
    expect(wrapper.get('[data-testid="result-waiting"]').text()).toContain(
      'Checking shop.example…',
    );
    expect(wrapper.find('[data-testid="result-long-wait"]').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(21_000);
    await flushPromises();
    expect(words(wrapper.get('[data-testid="result-long-wait"]').text())).toBe(
      'This is taking longer than usual. The first check comes within 5 minutes at most, and this page moves on by itself.',
    );
  });

  it('waiting after a failed first check: checking once more, not "taking longer"', async () => {
    mockFetch({
      'GET /api/v1/uptime/monitors': {
        status: 200,
        body: list({
          state: 'waiting',
          lastCheck: { at: Date.now() - 2000, ok: false, ms: null, status: 404 },
        }),
      },
    });
    const { wrapper } = await open(FirstResultPage, `/welcome/result?monitor=${MONITOR_ID}`);
    expect(wrapper.get('[data-testid="result-recheck"]').text()).toBe(
      'No answer the first time. Checking once more to be sure…',
    );
    expect(wrapper.find('[data-testid="result-title"]').exists()).toBe(false);
  });

  it('down: the cross, and "Check the address" first', async () => {
    mockFetch({
      'GET /api/v1/uptime/monitors': {
        status: 200,
        body: list({
          state: 'down',
          error: { kind: 'dns', text: 'no such host' },
          lastCheck: { at: Date.now() - 2000, ok: false, ms: null, status: null },
        }),
      },
    });
    const { wrapper } = await open(FirstResultPage, `/welcome/result?monitor=${MONITOR_ID}`);
    expect(wrapper.get('[data-testid="result-title"]').text()).toBe(
      "shop.example isn't answering.",
    );
    expect(wrapper.get('[data-testid="result-fix"]').attributes('href')).toBe(
      `/uptime/${MONITOR_ID}/edit`,
    );
    expect(wrapper.get('[data-testid="result-anyway"]').text()).toBe('Continue anyway');
  });

  it('connected: the name, what we see, and the website from outside when none is checked', async () => {
    mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: [CLUSTER('server')] } },
      'GET /api/v1/onboarding/start': {
        status: 200,
        body: START({ welcome: false, watching: true }),
      },
    });
    const { wrapper } = await open(FirstResultPage, `/welcome/result?id=${ID}`);
    FakeEventSource.all.at(-1)!.emit('status', statusOf('server', true));
    await flushPromises();
    expect(wrapper.get('[data-testid="result-title"]').text()).toBe('shop-servers is connected.');
    expect(wrapper.get('[data-testid="result-see"]').text()).toBe(
      'We see 2 servers, 13 services and 7 containers so far.',
    );
    // A server without Docker: no "0 containers".
    const noDocker = statusOf('server', true);
    noDocker.steps[1]!.containers = 0;
    FakeEventSource.all.at(-1)!.emit('status', noDocker);
    await flushPromises();
    expect(wrapper.get('[data-testid="result-see"]').text()).toBe(
      'We see 2 servers and 13 services so far.',
    );
    expect(wrapper.find('[data-testid="website-check"]').exists()).toBe(true);
  });
});

describe('Get started', () => {
  it('"0 of 3" and the three items; a done one ticks and folds', async () => {
    mockFetch({
      'GET /api/v1/onboarding/start': {
        status: 200,
        body: START({
          items: {
            website: { done: true },
            agent: { done: false },
            alerts: { done: false, email: true },
          },
          done: 1,
        }),
      },
      'POST /api/v1/funnel': { status: 204 },
      'GET /api/v1/uptime/monitors': { status: 200, body: { monitors: [], limits: null } },
    });
    const { wrapper } = await open(GetStartedPage, '/get-started');
    expect(wrapper.get('[data-testid="get-started-count"]').text()).toBe('1 of 3 done');
    expect(wrapper.get('[data-testid="get-started-website"]').attributes('data-done')).toBe('true');
    expect(wrapper.find('[data-testid="get-started-website"] form').exists()).toBe(false);
    expect(words(wrapper.get('[data-testid="get-started-alerts"]').text())).toContain(
      'Email to mira@shop.example is already on.',
    );
    expect(wrapper.get('[data-testid="get-started-server"]').attributes('href')).toBe(
      '/welcome/install?kind=server',
    );
  });

  it('without Uptime: two items, "0 of 2"', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/onboarding/start': {
        status: 200,
        body: START({ uptime: false, items: { ...START().items, website: null }, total: 2 }),
      },
      'POST /api/v1/funnel': { status: 204 },
    });
    const { wrapper } = await open(GetStartedPage, '/get-started', { uptime: false });
    expect(wrapper.get('[data-testid="get-started-count"]').text()).toBe('0 of 2 done');
    expect(wrapper.find('[data-testid="get-started-website"]').exists()).toBe(false);
    expect(calls.some((c) => c.path.includes('/uptime'))).toBe(false);
  });
});

describe('landing', () => {
  it('the welcome page once, then Get started until something is watched', async () => {
    const plugins = await createPlugins('/settings');
    let state: { welcome: boolean; unstarted: boolean } | null = {
      welcome: true,
      unstarted: true,
    };
    installLandingRule(plugins.router, () => ({
      offered: true,
      summary: async () => null,
      start: async () => state,
    }));
    await plugins.router.push('/login');
    await plugins.router.push('/');
    expect(plugins.router.currentRoute.value.name).toBe('welcome');
    state = { welcome: false, unstarted: true };
    await plugins.router.push('/login');
    await plugins.router.push('/');
    expect(plugins.router.currentRoute.value.name).toBe('get-started');
    state = { welcome: false, unstarted: false };
    await plugins.router.push('/login');
    await plugins.router.push('/');
    expect(plugins.router.currentRoute.value.name).toBe('overview');
  });
});

describe("Free's Vitals summary", () => {
  it('is never asked for when the plan has no Pro features (no 403 in the console)', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/plan': {
        status: 200,
        body: { plan: 'free', proFeatures: false, limits: {}, usage: {} },
      },
      'GET /api/v1/plan/billing': { status: 200, body: { available: false, live: false } },
    });
    await createPlugins('/');
    const auth = useAuthStore();
    auth.cloud = CONFIG;
    auth.user = CLOUD_USER;
    const store = useAllClustersStore();
    expect(await store.fetch()).toBeNull();
    expect(store.access).toBe('free');
    expect(calls.some((c) => c.path.startsWith('/api/v1/overview/all'))).toBe(false);
  });
});
