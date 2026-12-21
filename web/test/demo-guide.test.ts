// SPDX-License-Identifier: AGPL-3.0-only
// The demo's guide (ADR-314): /demo's targets, its pages in demo mode only, the picker's cards,
// each step's page and region (or one line when there is nothing to show), the panel's Back,
// Next and leave, the last page's sign-up link, and the Scenarios button on every page.
import type { Causes, DemoScenarioOccurrence, DemoScenarios } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import DemoBanner from '@/components/layout/DemoBanner.vue';
import DonePage from '@/guide/DonePage.vue';
import GuideHost from '@/guide/GuideHost.vue';
import PickerPage from '@/guide/PickerPage.vue';
import { forgetLoaded, run, setRun } from '@/guide/run';
import {
  causeBodyKey,
  causePod,
  planStep,
  scenarioOf,
  SCENARIOS,
  signupHref,
} from '@/guide/scenarios';
import { guideInQuery, stepAddress } from '@/guide/steps';
import { demoTarget } from '@/lib/demo-entry';
import { installAuthGuard, routes, type AuthState } from '@/router';
import { createPlugins } from './helpers';
import { mockFetch } from './fetch-mock';

const K8S = '01a1b869-739a-7082-aa66-1f7ce7fcbc32';
const FLEET = '01a1d458-8e06-725a-b079-6c6b1fceddc7';
const NOW = Date.parse('2026-12-20T10:00:00.000Z');

const occ = (over: Partial<DemoScenarioOccurrence>): DemoScenarioOccurrence => ({
  alertId: '01a292d3-4c88-752c-8a08-6c01d0bfcc90',
  clusterId: K8S,
  firing: true,
  firedAt: '2026-12-20T09:45:51.000Z',
  resolvedAt: null,
  labels: {},
  ...over,
});
const RABBIT = occ({
  labels: { queue: 'orders.payments', vhost: '/', service_name: 'shop/rabbitmq' },
});
const PG = occ({
  alertId: '01a292d3-0000-7000-8000-00000000aa01',
  firing: false,
  firedAt: '2026-12-20T09:37:21.000Z',
  resolvedAt: '2026-12-20T09:51:00.000Z',
  labels: { service: '01a1c421-f39f-7587-a355-27bcc2dc2dfc', service_name: 'shop/postgres' },
});
const CRASH = occ({
  alertId: '01a29458-8c86-7678-805d-cd29a6255b80',
  firing: false,
  firedAt: '2026-12-20T09:48:00.000Z',
  resolvedAt: '2026-12-20T09:56:00.000Z',
  labels: { namespace: 'shop', pod: 'pricing-685f6cd797-xvx65', workload: 'pricing' },
});
const API = occ({
  alertId: '01a2944e-0000-7000-8000-00000000aa03',
  firing: false,
  firedAt: '2026-12-20T09:31:28.000Z',
  resolvedAt: '2026-12-20T09:37:58.000Z',
  labels: { service: '01a1d459-7a48-70a0-8e07-e3e8da652ba8', service_name: 'traefik/traefik' },
});
const REDIS = occ({
  alertId: '01a2944f-0000-7000-8000-00000000aa04',
  firedAt: '2026-12-20T09:56:28.000Z',
  labels: { service: '01a1c421-f37c-7129-b006-6dc9659b039d', service_name: 'shop/redis' },
});
const SERVER = occ({
  alertId: '01a292c6-0615-7240-821d-d2e98d99f03f',
  clusterId: FLEET,
  firing: false,
  firedAt: '2026-12-20T09:26:21.000Z',
  resolvedAt: '2026-12-20T09:45:21.000Z',
  labels: { node: 'demo-server', unit: 'orders.service' },
});

const answer = (over: Partial<Causes> = {}): Causes =>
  ({
    subject: {
      kind: 'alert',
      ref: RABBIT.alertId,
      name: 'RabbitMQ queue growing with no consumers',
    },
    state: 'likely',
    resolvedAt: null,
    headline: {
      code: 'app_consumer_oom',
      facts: { queue: 'orders.payments', consumer: 'shop/payments-worker', limitBytes: 268435456 },
    },
    causes: [
      {
        rule: 'application_finding',
        strength: 'likely',
        code: 'application_finding',
        facts: {},
        since: null,
        chain: [
          {
            object: {
              kind: 'application',
              ref: 'app-1',
              name: 'shop/rabbitmq',
              platform: 'kubernetes',
            },
            source: 'application',
            code: 'queue_no_consumers',
            facts: {},
            at: null,
            since: null,
          },
          {
            object: {
              kind: 'pod',
              ref: 'shop/payments-worker-5db46d547d-wmdc7',
              name: 'payments-worker-5db46d547d-wmdc7',
              platform: 'kubernetes',
            },
            source: 'kubernetes',
            code: 'oom_killed_restarts',
            facts: {},
            at: null,
            since: null,
          },
        ],
      },
    ],
    checks: [],
    ...over,
  }) as unknown as Causes;

const causesPath = (o: DemoScenarioOccurrence) =>
  `/api/v1/causes?${new URLSearchParams({ cluster: o.clusterId, subject: `alert:${o.alertId}` })}`;

const SCENARIOS_BODY = (over: Partial<Record<string, DemoScenarioOccurrence | null>> = {}) =>
  ({
    scenarios: [
      { id: 'rabbitmq-queue', occurrence: RABBIT },
      { id: 'postgres-lock', occurrence: PG },
      { id: 'crashing-workload', occurrence: CRASH },
      { id: 'server-release', occurrence: SERVER },
      { id: 'api-503', occurrence: API },
      { id: 'redis-memory', occurrence: REDIS },
    ].map((s) => (s.id in over ? { ...s, occurrence: over[s.id] ?? null } : s)),
  }) as DemoScenarios;

beforeEach(() => {
  forgetLoaded();
  setRun(null);
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.documentElement.className = '';
});

describe('/demo leads to the guide (ADR-314)', () => {
  it('a scenario, the old Servers tour, a page of this app, or the picker', () => {
    expect(demoTarget({ scenario: 'postgres-lock' })).toEqual({
      name: 'scenario',
      params: { id: 'postgres-lock' },
    });
    expect(demoTarget({ tour: 'servers' })).toEqual({
      name: 'scenario',
      params: { id: 'server-release' },
    });
    expect(demoTarget({ redirect: '/alerts?cluster=x' })).toBe('/alerts?cluster=x');
    expect(demoTarget({ redirect: '//evil.example' })).toEqual({ name: 'scenarios' });
    expect(demoTarget({ redirect: 'https://evil.example' })).toEqual({ name: 'scenarios' });
    expect(demoTarget({ scenario: '../../x' })).toEqual({ name: 'scenarios' });
    expect(demoTarget({})).toEqual({ name: 'scenarios' });
  });

  function routerWith(state: Partial<AuthState>) {
    const auth: AuthState = {
      user: state.user ?? null,
      setupRequired: false,
      demoMode: state.demoMode ?? false,
      ensureLoaded: () => Promise.resolve(),
    };
    const router = createRouter({ history: createMemoryHistory(), routes });
    installAuthGuard(router, () => auth);
    return router;
  }
  const land = async (router: ReturnType<typeof routerWith>, path: string) => {
    await router.push(path);
    return router.currentRoute.value;
  };

  it('a visitor already in keeps the scenario or the page /demo names, not home', async () => {
    const router = routerWith({ user: { id: 'demo' }, demoMode: true });
    expect((await land(router, '/demo?scenario=rabbitmq-queue')).fullPath).toBe(
      '/scenarios/rabbitmq-queue',
    );
    expect((await land(router, '/demo?redirect=/events')).fullPath).toBe('/events');
    expect((await land(router, '/demo?tour=servers')).fullPath).toBe('/scenarios/server-release');
    expect((await land(router, '/demo')).fullPath).toBe('/scenarios');
  });

  it('a new visitor on a guide page goes in through /demo and comes back to it', async () => {
    const route = await land(routerWith({ demoMode: true }), '/scenarios/postgres-lock');
    expect(route.name).toBe('demo');
    expect(route.query.redirect).toBe('/scenarios/postgres-lock');
  });

  it('a normal install has no guide pages: home, or sign-in', async () => {
    expect((await land(routerWith({ user: { id: 'u1' } }), '/scenarios')).path).toBe('/');
    expect((await land(routerWith({ user: { id: 'u1' } }), '/scenarios/x/done')).path).toBe('/');
    expect((await land(routerWith({}), '/scenarios')).name).toBe('login');
    // /demo itself still sends a signed-in member home, as before.
    expect((await land(routerWith({ user: { id: 'u1' } }), '/demo?scenario=x')).path).toBe('/');
  });
});

describe('each step’s page and region', () => {
  const def = (id: string) => scenarioOf(id)!;

  it('steps 1 and 2 are on the alert page: its header, then its cause', () => {
    const a = answer();
    expect(planStep(def('rabbitmq-queue'), 1, RABBIT, null)).toEqual({
      to: { name: 'alert', params: { id: RABBIT.alertId }, query: { cluster: K8S } },
      selector: '[data-testid="alert-header"]',
      missingKey: null,
    });
    expect(planStep(def('rabbitmq-queue'), 2, RABBIT, a).selector).toBe(
      '[data-testid="cause-panel"]',
    );
    // A cause that names nothing is no place to point at: one line instead.
    const none = answer({ state: 'none', headline: { code: 'none_not_recorded', facts: {} } });
    expect(planStep(def('rabbitmq-queue'), 2, RABBIT, none)).toMatchObject({
      selector: null,
      missingKey: 'guide.panel.noCause',
    });
  });

  it("step 3 is each scenario's evidence", () => {
    expect(causePod(answer())).toEqual({
      namespace: 'shop',
      name: 'payments-worker-5db46d547d-wmdc7',
    });
    expect(planStep(def('rabbitmq-queue'), 3, RABBIT, answer())).toEqual({
      to: {
        name: 'pod',
        params: { namespace: 'shop', name: 'payments-worker-5db46d547d-wmdc7' },
        query: { cluster: K8S },
      },
      selector: '[data-testid="termination"]',
      missingKey: null,
    });
    // pricing's pod is gone once rolled back: the strip under its alert's cause, either way.
    expect(planStep(def('crashing-workload'), 3, CRASH, null)).toEqual({
      to: { name: 'alert', params: { id: CRASH.alertId }, query: { cluster: K8S } },
      selector: '[data-testid="cause-chart"]',
      missingKey: null,
    });
    // Traefik's own 503s show while the alert is open; once resolved, the step says so (ADR-318).
    expect(planStep(def('api-503'), 3, { ...API, firing: true }, null)).toEqual({
      to: { name: 'application', params: { id: API.labels.service } },
      selector: '#sec-causes',
      missingKey: null,
    });
    expect(planStep(def('api-503'), 3, API, null)).toEqual({
      to: null,
      selector: null,
      missingKey: 'guide.s.api-503.s3.missing',
    });
    // Redis's prefixes show only while it is full.
    expect(planStep(def('redis-memory'), 3, REDIS, null)).toMatchObject({
      to: { name: 'application', params: { id: REDIS.labels.service } },
      selector: '#sec-prefixes',
    });
    expect(planStep(def('redis-memory'), 3, { ...REDIS, firing: false }, null)).toMatchObject({
      to: null,
      missingKey: 'guide.s.redis-memory.s3.missing',
    });
    expect(planStep(def('server-release'), 3, SERVER, null)).toEqual({
      to: { name: 'all-clusters', query: { replay: `${FLEET}:alert:${SERVER.alertId}` } },
      selector: '[data-testid="vitals-replay"]',
      missingKey: null,
    });
    // Who holds the lock shows only while it is held.
    expect(planStep(def('postgres-lock'), 3, { ...PG, firing: true }, null)).toMatchObject({
      to: { name: 'application', params: { id: PG.labels.service } },
      selector: '#sec-causes',
    });
    expect(planStep(def('postgres-lock'), 3, PG, null)).toEqual({
      to: null,
      selector: null,
      missingKey: 'guide.s.postgres-lock.s3.missing',
    });
    // A queue whose cause names no consumer pod: nothing to open.
    expect(planStep(def('rabbitmq-queue'), 3, RABBIT, answer({ causes: [] }))).toMatchObject({
      to: null,
      missingKey: 'guide.panel.missing',
    });
  });

  it("step 2's words describe the cause only when it is that cause", () => {
    expect(causeBodyKey(def('rabbitmq-queue'), answer())).toBe('guide.s.rabbitmq-queue.s2.body');
    const other = answer({ headline: { code: 'app_consumer_crash', facts: {} } });
    expect(causeBodyKey(def('rabbitmq-queue'), other)).toBe('guide.panel.causeOther');
    expect(causeBodyKey(def('rabbitmq-queue'), null)).toBe('guide.panel.causeOther');
    // Traefik's 503s ending at the scale to 0 (ADR-316); with no scale step, the plain sentence.
    const scaled = answer({ headline: { code: 'app_no_server_scaled', facts: {} } });
    expect(causeBodyKey(def('api-503'), scaled)).toBe('guide.s.api-503.s2.body');
    const plain = answer({ headline: { code: 'app_no_server', facts: {} } });
    expect(causeBodyKey(def('api-503'), plain)).toBe('guide.panel.causeOther');
  });

  it('the address carries the scenario and the step; step 3 with no page stays on the alert', () => {
    expect(stepAddress({ id: 'rabbitmq-queue', step: 2, o: RABBIT }, null)).toEqual({
      name: 'alert',
      params: { id: RABBIT.alertId },
      query: { cluster: K8S, scenario: 'rabbitmq-queue', step: '2' },
    });
    expect(stepAddress({ id: 'postgres-lock', step: 3, o: PG }, null)).toMatchObject({
      name: 'alert',
      query: { scenario: 'postgres-lock', step: '3' },
    });
    expect(stepAddress({ id: 'postgres-lock', step: 4, o: PG }, null)).toEqual({
      name: 'scenario-done',
      params: { id: 'postgres-lock' },
    });
    expect(guideInQuery({ scenario: 'postgres-lock', step: '3' })).toEqual({
      id: 'postgres-lock',
      step: 3,
    });
    expect(guideInQuery({ scenario: 'nope', step: '2' })).toBeNull();
    expect(guideInQuery({ scenario: 'postgres-lock', step: '9' })).toEqual({
      id: 'postgres-lock',
      step: 1,
    });
  });

  it('the sign-up says it came from the demo and from which scenario (ADR-311)', () => {
    const href = new URL(
      signupHref('https://cloud.watchlog.io/signup', 'https://demo.watchlog.io', 'postgres-lock'),
    );
    expect(href.origin + href.pathname).toBe('https://cloud.watchlog.io/signup');
    expect(href.searchParams.get('utm_source')).toBe('demo');
    expect(href.searchParams.get('page')).toBe('https://demo.watchlog.io/scenarios/postgres-lock');
  });
});

describe('the picker', () => {
  async function openPicker(body: DemoScenarios, path = '/scenarios') {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    mockFetch({ 'GET /api/v1/demo/scenarios': { status: 200, body } });
    const plugins = await createPlugins(path);
    const w = mount(PickerPage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    return w;
  }

  it('one card per scenario that happened in 7 days: now, or how long ago; six go three across', async () => {
    const w = await openPicker(SCENARIOS_BODY());
    expect(w.text()).toContain('What do you want to see WatchLog answer?');
    const cards = w.findAll('[data-testid="guide-card"]');
    expect(cards.map((c) => c.attributes('data-scenario'))).toEqual(SCENARIOS.map((s) => s.id));
    expect(cards).toHaveLength(6);
    expect(w.get('[data-scenario="api-503"]').text()).toContain('The API answers 503.');
    expect(w.get('[data-testid="guide-cards"]').classes()).toContain('lg:grid-cols-3');
    const when = (id: string) =>
      w.get(`[data-scenario="${id}"] [data-testid="guide-card-when"]`).text();
    expect(when('rabbitmq-queue')).toBe('Happening now');
    expect(when('postgres-lock')).toBe('Last time: 9 min ago');
    expect(when('server-release')).toBe('Last time: 15 min ago');
    expect(w.get('[data-scenario="postgres-lock"]').text()).toContain(
      'Postgres writes are stuck. Who holds the lock?',
    );
    for (const c of cards) expect(c.text()).toContain('4 steps · about a minute');
    expect(w.get('[data-scenario="postgres-lock"]').attributes('href')).toBe(
      '/scenarios/postgres-lock',
    );
    expect(w.get('[data-testid="guide-look"]').attributes('href')).toBe('/vitals');
  });

  it('hides a scenario with no occurrence in 7 days; four sit two by two', async () => {
    const w = await openPicker(SCENARIOS_BODY({ 'server-release': null, 'api-503': null }));
    const ids = w.findAll('[data-testid="guide-card"]').map((c) => c.attributes('data-scenario'));
    expect(ids).toEqual(['rabbitmq-queue', 'postgres-lock', 'crashing-workload', 'redis-memory']);
    expect(w.get('[data-testid="guide-cards"]').classes()).toContain('md:grid-cols-2');
    expect(w.get('[data-testid="guide-cards"]').classes()).not.toContain('lg:grid-cols-3');
    expect(w.get('[data-scenario="redis-memory"]').text()).toContain('Cache');
  });

  it('says so when none happened, and when a link named one that did not', async () => {
    const empty = SCENARIOS_BODY({
      'rabbitmq-queue': null,
      'postgres-lock': null,
      'crashing-workload': null,
      'server-release': null,
      'api-503': null,
      'redis-memory': null,
    });
    const w = await openPicker(empty, '/scenarios?gone=server-release');
    expect(w.find('[data-testid="guide-card"]').exists()).toBe(false);
    expect(w.get('[data-testid="guide-none"]').text()).toContain('last 7 days');
    expect(w.get('[data-testid="guide-gone"]').text()).toContain("hasn't happened");
  });

  it('ends whatever was being followed', async () => {
    setRun({ id: 'rabbitmq-queue', step: 2, o: RABBIT });
    await openPicker(SCENARIOS_BODY());
    expect(run.value).toBeNull();
    expect(sessionStorage.getItem('watchlog.guide')).toBeNull();
  });
});

describe('the last step', () => {
  async function openDone(id: string, cause: Causes = answer()) {
    mockFetch({
      'GET /api/v1/demo/scenarios': { status: 200, body: SCENARIOS_BODY() },
      [`GET ${causesPath(RABBIT)}`]: { status: 200, body: cause },
      [`GET ${causesPath(SERVER)}`]: { status: 200, body: cause },
    });
    const plugins = await createPlugins(`/scenarios/${id}/done`);
    const w = mount(DonePage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await flushPromises();
    return { w, router: plugins.router };
  }

  it('the path, the sign-up with the scenario, self-hosting and the three others', async () => {
    setRun({ id: 'rabbitmq-queue', step: 3, o: RABBIT });
    const { w, router } = await openDone('rabbitmq-queue');
    expect(run.value?.step).toBe(4);
    expect(w.text()).toContain('That was the whole path.');
    expect(w.get('[data-testid="guide-done-path"]').text()).toContain('Cause named');
    expect(w.get('[data-testid="guide-done-path"]').text()).toContain(
      'Evidence: the consumer and its memory',
    );
    // The alert's time; with its date on a later day than the fixture's (formatWhen).
    expect(w.get('[data-testid="guide-done-path"]').text()).toMatch(
      /Alert · (?:[A-Z][a-z]{2} \d{1,2}, )?\d\d:\d\d/,
    );
    const signup = w.get('[data-testid="guide-signup"]');
    expect(signup.text()).toContain('Get this on your own cluster');
    const href = new URL(signup.attributes('href')!);
    expect(href.searchParams.get('utm_source')).toBe('demo');
    expect(href.searchParams.get('page')).toBe(
      `${window.location.origin}/scenarios/rabbitmq-queue`,
    );
    expect(w.get('[data-testid="guide-self-host"]').attributes('href')).toBe(
      'https://watchlog.io/docs/install/',
    );
    const others = w
      .findAll('[data-testid="guide-other"]')
      .map((b) => b.attributes('data-scenario'));
    expect(others).toEqual(['postgres-lock', 'crashing-workload', 'server-release']);
    await w.get('[data-scenario="postgres-lock"]').trigger('click');
    await vi.waitFor(
      () => expect(router.currentRoute.value.fullPath).toBe('/scenarios/postgres-lock'),
      { timeout: 5000 },
    );
  });

  it("a server's says servers, and “Keep looking around” ends the scenario", async () => {
    setRun({ id: 'server-release', step: 3, o: SERVER });
    const none = answer({ state: 'none', headline: { code: 'none_not_recorded', facts: {} } });
    const { w, router } = await openDone('server-release', none);
    // No cause was recorded for this one: the path doesn't claim one was named.
    expect(w.find('[data-testid="guide-done-cause"]').exists()).toBe(false);
    expect(w.get('[data-testid="guide-signup"]').text()).toContain('Get this on your own servers');
    expect(w.text()).toContain('on your own servers');
    await w.get('[data-testid="guide-keep"]').trigger('click');
    expect(run.value).toBeNull();
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/vitals'), {
      timeout: 5000,
    });
  });
});

describe('the panel and the frame', () => {
  function wideScreen() {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('min-width: 1280px'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }
  /** The content pane with what a step page would show, and the guide beside it. */
  const Shell = (regions: string[]) =>
    defineComponent({
      setup: () => () =>
        h('div', [
          h(
            'main',
            { id: 'main' },
            regions.map((r) =>
              r.startsWith('#')
                ? h('section', { id: r.slice(1) }, r)
                : h('div', { 'data-testid': r }, r),
            ),
          ),
          h(GuideHost),
        ]),
    });

  async function openAt(path: string, regions: string[], routes: Record<string, unknown> = {}) {
    mockFetch({
      'GET /api/v1/demo/scenarios': { status: 200, body: SCENARIOS_BODY() },
      [`GET ${causesPath(RABBIT)}`]: { status: 200, body: answer() },
      ...(routes as Record<string, { status: number; body: unknown }>),
    });
    const plugins = await createPlugins(path);
    const w = mount(Shell(regions), {
      attachTo: document.body,
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    await vi.waitFor(() => expect(w.find('[data-testid="guide-panel"]').exists()).toBe(true));
    await flushPromises();
    return { w, router: plugins.router };
  }
  const alertPath = (o: DemoScenarioOccurrence, id: string, step: number) =>
    `/alerts/${o.alertId}?cluster=${o.clusterId}&scenario=${id}&step=${step}`;

  it('takes the scenario from the address, frames step 1, and Next frames the cause', async () => {
    wideScreen();
    const { w, router } = await openAt(alertPath(RABBIT, 'rabbitmq-queue', 1), [
      'alert-header',
      'cause-panel',
    ]);
    expect(run.value).toMatchObject({ id: 'rabbitmq-queue', step: 1 });
    expect(w.get('[data-testid="guide-title"]').text()).toBe(
      'A RabbitMQ queue is backing up. Why?',
    );
    const steps = w.get('[data-testid="guide-steps"]').text();
    for (const s of ['The alert arrives', 'WatchLog names the cause', 'The evidence behind it'])
      expect(steps).toContain(s);
    expect(steps).toContain('The same on your own cluster');
    expect(w.find('[data-testid="guide-back"]').exists()).toBe(false);
    await vi.waitFor(() => expect(w.find('[data-testid="guide-frame-label"]').exists()).toBe(true));
    expect(w.get('[data-testid="guide-frame-label"]').text()).toBe('Step 1 · Look here');
    expect(w.get('[data-testid="guide-next"]').text()).toBe('Next: the cause');

    await w.get('[data-testid="guide-next"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({
      scenario: 'rabbitmq-queue',
      step: '2',
    });
    expect(router.currentRoute.value.path).toBe(`/alerts/${RABBIT.alertId}`);
    await vi.waitFor(() =>
      expect(w.get('[data-testid="guide-frame-label"]').text()).toBe('Step 2 · Look here'),
    );
    expect(w.get('[data-testid="guide-step-title"]').text()).toBe('Look at “Likely cause”.');
    expect(w.get('[data-testid="guide-step-body"]').text()).toContain(
      'WatchLog followed the queue to its consumer',
    );
    expect(w.get('[data-testid="guide-try"]').text()).toBe(
      'Try it: open payments-worker from the cause.',
    );
    expect(w.get('[data-testid="guide-next"]').text()).toBe('Next: the evidence');

    // Next goes to the consumer's pod; Back comes back to the cause.
    await w.get('[data-testid="guide-next"]').trigger('click');
    await vi.waitFor(
      () =>
        expect(router.currentRoute.value.path).toBe('/pods/shop/payments-worker-5db46d547d-wmdc7'),
      { timeout: 5000 },
    );
    expect(router.currentRoute.value.query.step).toBe('3');
    await w.get('[data-testid="guide-back"]').trigger('click');
    await vi.waitFor(() =>
      expect(router.currentRoute.value.path).toBe(`/alerts/${RABBIT.alertId}`),
    );
    expect(run.value?.step).toBe(2);
    w.unmount();
  });

  it('a step whose page has nothing now says so in one line, with Next, and no frame', async () => {
    wideScreen();
    const { w } = await openAt(alertPath(PG, 'postgres-lock', 3), ['alert-header', 'cause-panel'], {
      [`GET ${causesPath(PG)}`]: {
        status: 200,
        body: answer({ headline: { code: 'app_lock_held', facts: {} } }),
      },
    });
    await vi.waitFor(() => expect(w.find('[data-testid="guide-missing"]').exists()).toBe(true), {
      timeout: 4000,
    });
    expect(w.get('[data-testid="guide-missing"]').text()).toBe(
      'Nobody waits on a lock right now, so this page has no blocked session to show.',
    );
    expect(w.find('[data-testid="guide-frame"]').exists()).toBe(false);
    expect(w.get('[data-testid="guide-next"]').text()).toBe('Next: the last step');
    w.unmount();
  });

  it('asks again on step 3: a lock released meanwhile gets the one line, not a frame', async () => {
    wideScreen();
    const held = { ...PG, firing: true, resolvedAt: null };
    const { w, router } = await openAt(
      alertPath(held, 'postgres-lock', 2),
      ['alert-header', 'cause-panel', '#sec-causes'],
      {
        'GET /api/v1/demo/scenarios': [
          { status: 200, body: SCENARIOS_BODY({ 'postgres-lock': held }) },
          { status: 200, body: SCENARIOS_BODY({ 'postgres-lock': PG }) },
        ],
        [`GET ${causesPath(PG)}`]: {
          status: 200,
          body: answer({ headline: { code: 'app_lock_held', facts: {} } }),
        },
      },
    );
    expect(run.value?.o.firing).toBe(true);
    await w.get('[data-testid="guide-next"]').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.query.step).toBe('3'));
    expect(run.value?.o.firing).toBe(false);
    // No evidence page while nothing waits: it stays on the alert and says so.
    expect(router.currentRoute.value.path).toBe(`/alerts/${PG.alertId}`);
    await vi.waitFor(() => expect(w.find('[data-testid="guide-missing"]').exists()).toBe(true));
    expect(w.find('[data-testid="guide-frame"]').exists()).toBe(false);
    w.unmount();
  });

  it('a recorded cause that names nothing is not pointed at', async () => {
    wideScreen();
    const none = answer({
      state: 'none',
      resolvedAt: SERVER.resolvedAt,
      headline: { code: 'none_not_recorded', facts: {} },
      causes: [],
      recorded: { at: null, firing: false },
    } as Partial<Causes>);
    const { w } = await openAt(
      alertPath(SERVER, 'server-release', 2),
      ['alert-header', 'cause-panel'],
      {
        [`GET ${causesPath(SERVER)}`]: { status: 200, body: none },
      },
    );
    await vi.waitFor(() => expect(w.find('[data-testid="guide-missing"]').exists()).toBe(true));
    expect(w.get('[data-testid="guide-missing"]').text()).toContain('recorded no cause');
    expect(w.get('[data-testid="guide-step-title"]').text()).toBe('Look at “No cause recorded”.');
    expect(w.find('[data-testid="guide-frame"]').exists()).toBe(false);
    // A server's last step speaks of servers.
    expect(w.get('[data-testid="guide-steps"]').text()).toContain('The same on your own servers');
    w.unmount();
  });

  it('waits while the page loads, says nothing is there once loaded, and frames a late region', async () => {
    wideScreen();
    const regions = ref<string[]>(['skeleton']);
    mockFetch({
      'GET /api/v1/demo/scenarios': { status: 200, body: SCENARIOS_BODY() },
      [`GET ${causesPath(RABBIT)}`]: { status: 200, body: answer() },
    });
    const plugins = await createPlugins(alertPath(RABBIT, 'rabbitmq-queue', 1));
    const Live = defineComponent({
      setup: () => () =>
        h('div', [
          h(
            'main',
            { id: 'main' },
            regions.value.map((r) =>
              h('div', r === 'skeleton' ? { class: 'skeleton' } : { 'data-testid': r }, r),
            ),
          ),
          h(GuideHost),
        ]),
    });
    const w = mount(Live, {
      attachTo: document.body,
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    // Loading for longer than the settle time: still looking, never "nothing".
    await new Promise((r) => setTimeout(r, 2_600));
    expect(w.find('[data-testid="guide-missing"]').exists()).toBe(false);
    expect(w.find('[data-testid="guide-finding"]').exists()).toBe(true);
    // Loaded without the region: one line.
    regions.value = ['something-else'];
    await vi.waitFor(() => expect(w.find('[data-testid="guide-missing"]').exists()).toBe(true), {
      timeout: 4_000,
    });
    // The region comes after all: framed.
    regions.value = ['alert-header'];
    await vi.waitFor(() => expect(w.find('[data-testid="guide-frame"]').exists()).toBe(true), {
      timeout: 3_000,
    });
    expect(w.find('[data-testid="guide-missing"]').exists()).toBe(false);
    w.unmount();
  }, 15_000);

  it('elsewhere in the app, offers the way back; leaving keeps the page and ends the guide', async () => {
    wideScreen();
    setRun({ id: 'rabbitmq-queue', step: 1, o: RABBIT });
    const { w, router } = await openAt('/events?cluster=x', ['alert-header']);
    expect(w.get('[data-testid="guide-away"]').text()).toContain('This step is on another page.');
    expect(w.find('[data-testid="guide-frame"]').exists()).toBe(false);
    await w.get('[data-testid="guide-take-me"]').trigger('click');
    await vi.waitFor(
      () => expect(router.currentRoute.value.path).toBe(`/alerts/${RABBIT.alertId}`),
      {
        timeout: 5000,
      },
    );
    await w.get('[data-testid="guide-leave"]').trigger('click');
    expect(run.value).toBeNull();
    await vi.waitFor(() => expect(router.currentRoute.value.query.scenario).toBeUndefined());
    expect(router.currentRoute.value.path).toBe(`/alerts/${RABBIT.alertId}`);
    expect(router.currentRoute.value.query.scenario).toBeUndefined();
    expect(router.currentRoute.value.query.cluster).toBe(K8S);
    expect(w.find('[data-testid="guide-panel"]').exists()).toBe(false);
    w.unmount();
  });

  it('a phone gets a bottom sheet that folds to one line, and the content makes room for it', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { w } = await openAt(alertPath(RABBIT, 'rabbitmq-queue', 1), ['alert-header']);
    const panel = w.get('[data-testid="guide-panel"]');
    expect(panel.classes()).toContain('fixed');
    expect(panel.classes()).toContain('bottom-0');
    expect(document.documentElement.classList.contains('guide-sheet')).toBe(true);
    expect(w.find('[data-testid="guide-steps"]').exists()).toBe(false);
    expect(panel.text()).toContain('Step 1 of 4');
    expect(w.find('[data-testid="guide-step"]').exists()).toBe(true);
    await w.get('[data-testid="guide-fold"]').trigger('click');
    expect(w.find('[data-testid="guide-step"]').exists()).toBe(false);
    expect(w.find('[data-testid="guide-next"]').exists()).toBe(true);
    w.unmount();
    expect(document.documentElement.classList.contains('guide-sheet')).toBe(false);
  });
});

describe('the Scenarios button', () => {
  it('sits in the demo banner and opens the picker', async () => {
    const plugins = await createPlugins('/setup');
    const w = mount(DemoBanner, { global: { plugins: [plugins.router, plugins.i18n] } });
    const link = w.get('[data-testid="demo-scenarios"]');
    expect(link.text()).toBe('Scenarios');
    expect(link.attributes('href')).toBe('/scenarios');
  });
});
