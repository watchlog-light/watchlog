// SPDX-License-Identifier: AGPL-3.0-only
// Settings › Plan & billing's actions (ADR-178, Cloud slice 5): the monthly/annual toggle
// and its estimate, "Start Pro, free during beta" while billing is off, Upgrade (Checkout)
// and Manage billing (the portal) once it's live, Owners only, the refusals' words, and
// the beta's Pro on the plan strip.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BillingState, CloudConfig, PlanInfo } from '@/api/cloud';
import { leaveFor } from '@/api/cloud';
import PlanBilling from '@/components/plan/PlanBilling.vue';
import PlanStrip from '@/components/plan/PlanStrip.vue';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

vi.mock('@/api/cloud', async (original) => ({
  ...(await original<typeof import('@/api/cloud')>()),
  leaveFor: vi.fn(),
}));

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

const FREE: PlanInfo = {
  plan: 'free',
  source: 'signup',
  betaUntil: null,
  proFeatures: false,
  limits: { clusters: 1, nodes: 5, users: 1, retentionDays: 3 },
  usage: { clusters: 1, nodes: 3, kubernetesNodes: 3, dockerHosts: 0, users: 1 },
  period: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', p95: 3, peak: 4 },
  refusedNodes: 0,
  downgrade: null,
  // Pro's price as GET /plan gives it (the plans config, ADR-362): the page quotes it.
  price: {
    currency: 'USD',
    perNodeMonth: 5,
    annualPerNode: 50,
    annualMinimumNodes: 1,
    devicesPerNode: 3,
  },
};
const PRO_BETA: PlanInfo = {
  ...FREE,
  plan: 'pro',
  source: 'beta',
  proFeatures: true,
  limits: { clusters: null, nodes: null, users: 10, retentionDays: 30 },
};
const OFF: BillingState = {
  available: true,
  live: false,
  customer: false,
  subscription: null,
  beta: null,
  dunning: null,
};
const LIVE: BillingState = { ...OFF, live: true };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(leaveFor).mockReset();
  document.body.innerHTML = '';
});

type Routes = Parameters<typeof mockFetch>[0];

async function mountTab(
  routes: Routes,
  role: 'owner' | 'admin' | 'viewer' = 'owner',
  path = '/settings?tab=billing',
) {
  const fetch = mockFetch(routes);
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.cloud = CONFIG;
  auth.loaded = true;
  auth.user = { ...USER, role };
  const wrapper = mount(PlanBilling, {
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  return { wrapper, fetch, plugins };
}

describe('Plan & billing while billing is off (the beta)', () => {
  it('Free: the beta notice, the toggle and its estimate, and "Start Pro, free during beta"', async () => {
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
    });
    expect(wrapper.get('[data-testid="beta-notice"]').text()).toContain(
      'Pro is free until billing starts',
    );
    const estimate = () => wrapper.get('[data-testid="estimate"]').text();
    // 12 nodes at $5: $60 a month.
    expect(estimate()).toContain('$60 / month');
    expect(estimate()).toContain('$5 per node');
    expect(wrapper.get('[data-testid="interval-monthly"]').attributes('aria-pressed')).toBe('true');
    await wrapper.get('[data-testid="interval-annual"]').trigger('click');
    expect(wrapper.get('[data-testid="interval-annual"]').attributes('aria-pressed')).toBe('true');
    // Annual: $50 a node a year, ten months' price, so two months (12 × $10) are saved.
    expect(estimate()).toContain('$600 / year');
    expect(estimate()).toContain('$50 per node a year');
    expect(estimate()).toContain('saves $120 a year');
    // No minimum (ADR-362): one node is one node's price, monthly and yearly, and four are four.
    for (const [nodes, month, year] of [
      ['1', '$5 / month', '$50 / year'],
      ['3', '$15 / month', '$150 / year'],
      ['4', '$20 / month', '$200 / year'],
      ['10', '$50 / month', '$500 / year'],
      ['11', '$55 / month', '$550 / year'],
    ] as const) {
      await wrapper.get('#estimate-nodes').setValue(nodes);
      expect(estimate(), nodes).toContain(year);
      await wrapper.get('[data-testid="interval-monthly"]').trigger('click');
      expect(estimate(), nodes).toContain(month);
      await wrapper.get('[data-testid="interval-annual"]').trigger('click');
    }
    expect(wrapper.text()).not.toMatch(/minimum/i);
    // What Pro gives: the website's six things, and nothing that isn't built yet.
    expect(wrapper.findAll('[data-testid="pro-items"] li').map((li) => li.text())).toEqual([
      'What changed before it broke',
      'Vitals: everything on one map',
      'Replay any attack',
      '3 switches count as 1 server',
      '30 days of history',
      '10 people, email support',
    ]);
    expect(wrapper.text()).not.toMatch(/coming|SLO/i);
    await wrapper.get('[data-testid="interval-monthly"]').trigger('click');
    // Three network devices count as one server, said where the count is explained.
    expect(wrapper.get('[data-testid="how-counted"]').text()).toContain(
      '3 network devices count as one server',
    );

    const start = wrapper.get('[data-testid="start-beta"]');
    expect(start.text()).toBe('Start Pro, free during beta');
    expect(start.attributes('disabled')).toBeUndefined();
    expect(wrapper.get('[data-testid="pro-action"]').text()).toContain('No card needed');
    expect(wrapper.get('[data-testid="invoices-later"]').text()).toBe(
      'Available when billing starts',
    );
    expect(wrapper.find('[data-testid="upgrade"]').exists()).toBe(false);
  });

  it('starting the beta: one call, then Pro (free during beta) on the page and the strip', async () => {
    const { wrapper, fetch, plugins } = await mountTab({
      'GET /api/v1/plan': [
        { status: 200, body: FREE },
        { status: 200, body: PRO_BETA },
      ],
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
      'POST /api/v1/plan/beta': {
        status: 200,
        body: { ...OFF, beta: { startedAt: '2026-11-14T10:00:00Z', betaUntil: null } },
      },
    });
    await wrapper.get('[data-testid="start-beta"]').trigger('click');
    await flushPromises();
    expect(fetch.calls.filter((c) => c.method === 'POST')).toEqual([
      { method: 'POST', path: '/api/v1/plan/beta', body: undefined },
    ]);
    expect(wrapper.find('[data-testid="start-beta"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="on-beta"]').text()).toBe(
      "You're on Pro, free during the beta.",
    );
    expect(wrapper.text()).toContain('Your plan: Pro');
    const strip = mount(PlanStrip, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    });
    expect(strip.get('[data-testid="plan-strip"]').text()).toContain('Pro plan');
    expect(strip.get('[data-testid="plan-beta"]').text()).toBe('free during beta');
    expect(usePlanStore().info?.source).toBe('beta');
  });

  it('a beta with an end date says so', async () => {
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': {
        status: 200,
        body: { ...PRO_BETA, betaUntil: '2027-03-01T00:00:00.000Z' },
      },
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
    });
    expect(wrapper.get('[data-testid="on-beta"]').text()).toContain('until March 1, 2027');
  });

  it('Admins and Viewers see the button locked, with why', async () => {
    const { wrapper, fetch } = await mountTab(
      {
        'GET /api/v1/plan': { status: 200, body: FREE },
        'GET /api/v1/plan/billing': { status: 200, body: OFF },
      },
      'admin',
    );
    expect(wrapper.get('[data-testid="start-beta"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-testid="owner-only"]').text()).toBe(
      'Only an Owner can change the plan.',
    );
    await wrapper.get('[data-testid="start-beta"]').trigger('click');
    expect(fetch.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('a refusal shows its own words', async () => {
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
      'POST /api/v1/plan/beta': {
        status: 503,
        body: {
          type: 'urn:watchlog:problem:billing-unavailable',
          title: 'x',
          status: 503,
          code: 'billing-unavailable',
        },
      },
    });
    await wrapper.get('[data-testid="start-beta"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="billing-error"]').text()).toContain(
      "Billing can't be reached right now",
    );
  });

  it('no billing service: no button, and why', async () => {
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: { ...OFF, available: false } },
    });
    expect(wrapper.find('[data-testid="start-beta"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="billing-unavailable"]').text()).toContain("can't be reached");
  });
});

describe('Plan & billing once billing is live', () => {
  it('Upgrade says what is paid today and opens Checkout for the same number', async () => {
    const { wrapper, fetch } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: LIVE },
      'POST /api/v1/plan/checkout': [
        { status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1' } },
        { status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_test_2' } },
      ],
    });
    expect(wrapper.find('[data-testid="beta-notice"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="start-beta"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="invoices-later"]').text()).toBe(
      'Available after you upgrade',
    );
    const upgrade = wrapper.get('[data-testid="upgrade"]');
    expect(upgrade.text()).toBe('Upgrade to Pro');
    expect(wrapper.get('[data-testid="pro-action"]').text()).toContain('Opens Stripe Checkout');
    // Three nodes run: three are paid for today, never less, and more if the Owner wants.
    const today = () => wrapper.get('[data-testid="today"]').text();
    const slider = wrapper.get('#estimate-nodes');
    expect(today()).toBe('3 nodes. You pay $15 today.');
    expect(slider.attributes('min')).toBe('3');
    expect(wrapper.get('[data-testid="pro-action"]').text()).toContain(
      'Each month is paid in advance.',
    );
    await slider.setValue('4');
    expect(today()).toBe('4 nodes. You pay $20 today.');
    await upgrade.trigger('click');
    await flushPromises();
    expect(leaveFor).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1');

    // By the year the full amount is paid today, for any number.
    await wrapper.get('[data-testid="interval-annual"]').trigger('click');
    expect(slider.attributes('min')).toBe('1');
    await slider.setValue('2');
    expect(today()).toBe('2 nodes. You pay $100 today.');
    // Back to the month: never below what runs.
    await wrapper.get('[data-testid="interval-monthly"]').trigger('click');
    expect(today()).toBe('3 nodes. You pay $15 today.');
    await wrapper.get('[data-testid="interval-annual"]').trigger('click');
    await slider.setValue('10');
    expect(today()).toBe('10 nodes. You pay $500 today.');
    expect(wrapper.get('[data-testid="pro-action"]').text()).toContain(
      'Annual commits to 10 nodes',
    );
    await wrapper.get('[data-testid="upgrade"]').trigger('click');
    await flushPromises();
    expect(fetch.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { interval: 'monthly', nodes: 4 },
      { interval: 'annual', nodes: 10 },
    ]);
  });

  it('today counts what the bill counts: devices three to one, one at least, a big fleet whole', async () => {
    for (const [usage, text, max] of [
      // Three servers and three switches: four, as the bill will count them.
      [{ kubernetesNodes: 0, dockerHosts: 3, billable: 4 }, '4 servers. You pay $20 today.', '100'],
      [{ kubernetesNodes: 0, dockerHosts: 0, billable: 0 }, '1 server. You pay $5 today.', '100'],
      [{ kubernetesNodes: 2, dockerHosts: 1, billable: 3 }, '3 servers. You pay $15 today.', '100'],
      [
        { kubernetesNodes: 0, dockerHosts: 140, billable: 140 },
        '140 servers. You pay $700 today.',
        '280',
      ],
    ] as const) {
      const { wrapper } = await mountTab({
        'GET /api/v1/plan': { status: 200, body: { ...FREE, usage: { ...FREE.usage, ...usage } } },
        'GET /api/v1/plan/billing': { status: 200, body: LIVE },
      });
      expect(wrapper.get('[data-testid="today"]').text()).toBe(text);
      // One word on the whole card: "4 servers" on the slider, "$5 per server" beside the sum.
      expect(wrapper.get('label[for="estimate-nodes"]').text()).toBe(
        `Pay for${text.slice(0, text.indexOf('.'))}`,
      );
      expect(wrapper.get('[data-testid="estimate"]').text()).toContain('$5 per server');
      expect(wrapper.get('#estimate-nodes').attributes('max')).toBe(max);
      wrapper.unmount();
    }
  });

  it('credit from earlier months comes off: the panel says what Checkout will charge', async () => {
    const plan = {
      ...FREE,
      usage: { ...FREE.usage, kubernetesNodes: 0, dockerHosts: 4, billable: 4 },
    };
    for (const [credit, text] of [
      [10, '4 servers. You pay $10 today: $20 less your credit of $10.'],
      [35, '4 servers. You pay $0 today: $20 less your credit of $20.'],
    ] as const) {
      const { wrapper } = await mountTab({
        'GET /api/v1/plan': { status: 200, body: plan },
        'GET /api/v1/plan/billing': { status: 200, body: { ...LIVE, customer: true, credit } },
      });
      expect(wrapper.get('[data-testid="today"]').text()).toBe(text);
      wrapper.unmount();
    }
  });

  it('no "today" while nothing can be paid (the beta)', async () => {
    const beta = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
    });
    expect(beta.wrapper.find('[data-testid="today"]').exists()).toBe(false);
    beta.wrapper.unmount();
  });

  it('subscribed by the month: what is paid, until when, and how the next invoice settles', async () => {
    const monthly = {
      interval: 'monthly',
      status: 'active',
      committedNodes: null,
      paidNodes: 4,
      currentPeriodEnd: '2027-01-30T00:00:00Z',
      cancelAtPeriodEnd: false,
    };
    const open = (over: object) =>
      mountTab({
        'GET /api/v1/plan': { status: 200, body: { ...PRO_BETA, source: 'billing' } },
        'GET /api/v1/plan/billing': {
          status: 200,
          body: { ...LIVE, customer: true, subscription: { ...monthly, ...over } },
        },
      });
    const { wrapper } = await open({});
    expect(wrapper.get('[data-testid="paid-for"]').text()).toBe(
      'Paid for 4 nodes until January 30, 2027. Each month is paid in advance. The next invoice settles what this one counted: $5 for each one more than you paid for, $5 back for each one fewer. Adding more costs nothing until then.',
    );
    wrapper.unmount();
    const ending = await open({ cancelAtPeriodEnd: true });
    expect(ending.wrapper.get('[data-testid="paid-for"]').text()).toBe(
      'Paid for 4 nodes until January 30, 2027. Pro stays until then. If the month counted more than you paid for, a last invoice bills them at $5 each.',
    );
    ending.wrapper.unmount();
    // A billing service from before 1.37.0 doesn't say what is paid: nothing is claimed.
    const older = await open({ paidNodes: undefined });
    expect(older.wrapper.find('[data-testid="paid-for"]').exists()).toBe(false);
  });

  it('subscribed: the plan and Manage billing (the portal); a failed payment warns', async () => {
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: { ...PRO_BETA, source: 'billing' } },
      'GET /api/v1/plan/billing': {
        status: 200,
        body: {
          ...LIVE,
          customer: true,
          subscription: {
            interval: 'annual',
            status: 'past_due',
            committedNodes: 20,
            currentPeriodEnd: '2027-11-01T00:00:00Z',
            cancelAtPeriodEnd: false,
          },
          dunning: {
            since: '2026-11-10T00:00:00Z',
            downgradeAt: '2026-11-24T00:00:00Z',
            downgraded: false,
          },
        },
      },
      'POST /api/v1/plan/portal': {
        status: 200,
        body: { url: 'https://billing.stripe.com/p/session/test_1' },
      },
    });
    expect(wrapper.get('[data-testid="subscribed"]').text()).toBe("You're on Pro, billed yearly.");
    expect(wrapper.text()).toContain('Committed: 20 nodes a year');
    expect(wrapper.get('[data-testid="payment-failed"]').text()).toContain(
      'before November 24, 2026',
    );
    expect(wrapper.find('[data-testid="upgrade"]').exists()).toBe(false);
    await wrapper.get('[data-testid="manage-billing"]').trigger('click');
    await flushPromises();
    expect(leaveFor).toHaveBeenCalledWith('https://billing.stripe.com/p/session/test_1');
  });

  it('back from Checkout: a word about it', async () => {
    const { wrapper } = await mountTab(
      {
        'GET /api/v1/plan': { status: 200, body: FREE },
        'GET /api/v1/plan/billing': { status: 200, body: LIVE },
      },
      'owner',
      '/settings?tab=billing&checkout=cancelled',
    );
    expect(wrapper.get('[data-testid="checkout-return"]').text()).toContain('nothing was charged');
  });
});

describe('Your metrics on the plan page (1.0.0, ADR-236)', () => {
  it('shows the series used of those the plan allows, and says nothing is billed for them', async () => {
    const cluster = {
      id: '01a18f42-06e7-7078-a01a-ea39c791d700',
      name: 'prod',
      kind: 'kubernetes',
    };
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
      'GET /api/v1/clusters': { status: 200, body: { clusters: [cluster] } },
      [`GET /api/v1/clusters/${cluster.id}/own-metrics`]: {
        status: 200,
        body: { usage: { series: 150, sources: 2 }, limits: { series: 200 } },
      },
    });
    const text = wrapper.text();
    expect(text).toContain('Your metrics: series');
    expect(text).toContain('150 / 200');
    expect(text).toContain('Free: 200 series, 3 sources, one dashboard.');
  });

  it('is left out when the organisation has no cluster yet', async () => {
    const { wrapper } = await mountTab({
      'GET /api/v1/plan': { status: 200, body: FREE },
      'GET /api/v1/plan/billing': { status: 200, body: OFF },
      'GET /api/v1/clusters': { status: 200, body: { clusters: [] } },
    });
    expect(wrapper.text()).not.toContain('Your metrics: series');
  });
});
