// SPDX-License-Identifier: AGPL-3.0-only
// "Start with Pro" leads to paying (ADR-363): the website's link through sign-up, sign-in and the
// second factor to "How many servers do you have?", Stripe's page with the number and the amount
// the button says, and the way back: "Pro is on", "Nothing was charged.", "Not now". And everyone
// the step isn't for: already on Pro, not an Owner, billing off.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { Account, BillingState, CloudConfig, PlanInfo } from '@/api/cloud';
import { leadsToProStep, onwardOf, proStepOf, readServers, readTerm } from '@/lib/pro-step';
import { installAuthGuard, routes, type AuthState } from '@/router';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';
import LoginPage from '@/views/LoginPage.vue';
import MfaRequiredPage from '@/views/MfaRequiredPage.vue';
import ProStepPage from '@/views/ProStepPage.vue';
import SignupPage from '@/views/SignupPage.vue';
import TwoFactorPage from '@/views/TwoFactorPage.vue';
import VerifyRequiredPage from '@/views/VerifyRequiredPage.vue';
import WelcomePage from '@/views/WelcomePage.vue';
import { mockFetch, problem, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';

const CONFIG: CloudConfig = {
  signup: true,
  signupMode: 'public',
  providers: { github: true, google: true },
  turnstileSiteKey: null,
  passwordMinLength: 10,
  verifyGraceDays: 7,
  supportEmail: 'support@watchlog.io',
  sampleUrl: 'https://demo.watchlog.io',
};
const ACCOUNT: Account = {
  email: 'mira@shop.example',
  emailVerified: true,
  verifyBy: null,
  restriction: null,
  password: true,
  mfa: { enabled: false, required: false, recoveryCodesLeft: 0 },
  identities: [],
};
type Role = 'owner' | 'admin' | 'viewer';
const user = (role: Role = 'owner') => ({
  ...USER,
  email: 'mira@shop.example',
  role,
  org: { ...USER.org, slug: 'shop', plan: 'free' as const },
});
const PLAN = (over: Partial<PlanInfo> = {}, usage: Partial<PlanInfo['usage']> = {}) =>
  ({
    plan: 'free',
    source: 'signup',
    limits: { clusters: 1, nodes: 3, users: 1, retentionDays: 3, applications: 10 },
    usage: {
      clusters: 0,
      nodes: 0,
      kubernetesNodes: 0,
      dockerHosts: 0,
      users: 1,
      billable: 0,
      ...usage,
    },
    period: { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z', p95: 0, peak: 0 },
    refusedNodes: 0,
    price: {
      currency: 'USD',
      perNodeMonth: 5,
      annualPerNode: 50,
      annualMinimumNodes: 1,
      devicesPerNode: 3,
    },
    ...over,
  }) as unknown as PlanInfo;
const BILLING = (over: Partial<BillingState> = {}) =>
  ({
    available: true,
    live: true,
    customer: false,
    subscription: null,
    dunning: null,
    ...over,
  }) as unknown as BillingState;
const ok = (body: unknown) => ({ status: 200, body });
const refused = (status: number, code: string) => ({
  status,
  body: { type: `urn:watchlog:problem:${code}`, title: 'Error', status, code },
});
const STRIPE = 'https://checkout.stripe.com/c/pay/cs_test_1';

const assign = vi.fn();
const mounted: { unmount: () => void }[] = [];
beforeEach(() => {
  assign.mockClear();
  vi.stubGlobal('EventSource', class {});
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: Object.assign(new URL('https://app.watchlog.test/'), { assign }),
  });
});
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function open(
  component: unknown,
  path: string,
  api: Routes = {},
  opts: { role?: Role | null; account?: Partial<Account> } = {},
) {
  const net = mockFetch({
    'POST /api/v1/funnel': { status: 204 },
    'GET /api/v1/plan': ok(PLAN()),
    'GET /api/v1/plan/billing': ok(BILLING()),
    'GET /api/v1/onboarding/start': { status: 500 },
    'POST /api/v1/plan/checkout': ok({ url: STRIPE }),
    ...api,
  });
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.cloud = CONFIG;
  auth.loaded = true;
  if (opts.role !== null) {
    auth.user = user(opts.role);
    auth.account = { ...ACCOUNT, ...opts.account };
  }
  const wrapper = mount(component as never, {
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted.push(wrapper);
  await flushPromises();
  const at = () => plugins.router.currentRoute.value;
  const get = (id: string) => wrapper.get(`[data-testid="${id}"]`);
  const has = (id: string) => wrapper.find(`[data-testid="${id}"]`).exists();
  const text = (id: string) => get(id).text().replace(/\s+/g, ' ').trim();
  const counted = () =>
    net.calls
      .filter((c) => c.path === '/api/v1/funnel')
      .map((c) => (c.body as { name: string }).name);
  const paidFor = () =>
    net.calls.filter((c) => c.path === '/api/v1/plan/checkout').map((c) => c.body);
  return { wrapper, router: plugins.router, auth, ...net, at, get, has, text, counted, paidFor };
}

describe('what the website’s link says (ADR-363)', () => {
  it('reads the plan, the number and the term strictly; anything else is ignored', () => {
    const q = { plan: 'pro', servers: '12', term: 'yearly' };
    expect(proStepOf(q)).toBe('/welcome/pro?servers=12&term=yearly');
    expect(proStepOf({ plan: 'pro' })).toBe('/welcome/pro');
    for (const plan of ['Pro', 'free', 'enterprise', '', undefined, ['pro', 'pro']])
      expect(proStepOf({ ...q, plan } as never), String(plan)).toBeUndefined();
    for (const servers of ['0', '61', '-4', '4.5', '04', '4e1', ' 4', '٤', 'four', '', ['4']])
      expect(proStepOf({ ...q, servers } as never), String(servers)).toBe(
        '/welcome/pro?term=yearly',
      );
    for (const term of ['annual', 'Monthly', 'month', '', ['yearly']])
      expect(proStepOf({ ...q, term } as never), String(term)).toBe('/welcome/pro?servers=12');
    expect([readServers('60', 60), readServers('60'), readServers('9999')]).toEqual([60, 60, 9999]);
    expect([readServers('10000'), readTerm('weekly')]).toEqual([undefined, undefined]);
  });

  it('a page that sent here goes first, and only this app’s own pages', () => {
    expect(onwardOf({ plan: 'pro', redirect: '/claim/abc' })).toBe('/claim/abc');
    for (const redirect of ['https://evil.example', '//evil.example', '/\\evil.example', 'x'])
      expect(onwardOf({ redirect }), redirect).toBeUndefined();
    expect(leadsToProStep('/welcome/pro?servers=4')).toBe(true);
    expect(leadsToProStep('/welcome/problem')).toBe(false);
  });

  function guarded(state: Partial<AuthState>) {
    const router = createRouter({ history: createMemoryHistory(), routes });
    installAuthGuard(router, () => ({
      user: null,
      setupRequired: false,
      isCloud: true,
      restriction: null,
      ensureLoaded: () => Promise.resolve(),
      ...state,
    }));
    return async (path: string) => {
      await router.push(path);
      return router.currentRoute.value.fullPath;
    };
  }
  const LINK = '/signup?plan=pro&servers=7&term=yearly&ref=https%3A%2F%2Fnews.example%2F';

  it('opens the step at once for whoever is signed in; nothing of it exists self-hosted', async () => {
    const land = guarded({ user: {} });
    expect(await land(LINK)).toBe('/welcome/pro?servers=7&term=yearly');
    expect(await land('/login?redirect=%2Fwelcome%2Fpro%3Fservers%3D7')).toBe(
      '/welcome/pro?servers=7',
    );
    // "Start free" and any other page: home, as before.
    expect(await land('/signup')).toBe('/');
    expect(await land('/login?redirect=%2Falerts')).toBe('/');
    const own = guarded({ user: {}, isCloud: false });
    expect(await own('/welcome/pro')).toBe('/');
    expect(await own(LINK)).toBe('/');
    expect(await own('/login?redirect=%2Fwelcome%2Fpro')).toBe('/');
  });

  it('a gate on the way keeps where it was going', async () => {
    const owner = guarded({ user: {}, restriction: 'mfa-setup-required' });
    expect(await owner('/welcome?checkout=done')).toBe(
      '/setup-2fa?redirect=/welcome?checkout=done',
    );
    expect(await owner('/')).toBe('/setup-2fa');
    const late = guarded({ user: {}, restriction: 'email-verification-required' });
    const step = '/welcome/pro?servers=7&term=yearly';
    expect(await late(step)).toBe(`/verify-email?redirect=${step.replace('&', '%26')}`);
    // The gate's page is asked for by the next request: the address it had goes along.
    expect(await late(LINK)).toBe(`/verify-email?redirect=${step.replace('&', '%26')}`);
  });
});

describe('sign-up and sign-in on the way to Pro', () => {
  const NEXT = '/welcome/pro?servers=7&term=yearly';
  const LINK = '/signup?plan=pro&servers=7&term=yearly';
  const oauth = (p: string) =>
    `/api/v1/auth/oauth/${p}/start?${new URLSearchParams({ intent: 'signin', next: NEXT })}`;

  it('says what comes next instead of "Free plan. No card.", and every way leads there', async () => {
    const free = await open(SignupPage, '/signup', {}, { role: null });
    expect(free.text('signup-intro')).toBe('Free plan. No card.');
    expect(free.wrapper.get('aside').text()).not.toContain('Pro');
    const p = await open(SignupPage, LINK, {}, { role: null });
    expect(p.text('signup-intro')).toBe('Next: how many servers, then payment.');
    expect(p.wrapper.text()).not.toContain('Free plan');
    expect(p.wrapper.findAll('aside ol li')).toHaveLength(4);
    expect(p.wrapper.get('aside').text()).toContain("then pay on Stripe's page");
    expect(p.get('provider-github').attributes('href')).toBe(oauth('github'));
    expect(p.get('provider-google').attributes('href')).toBe(oauth('google'));
    await p.get('to-signin').trigger('click');
    await flushPromises();
    expect(p.at().name).toBe('login');
    expect(p.at().query.redirect).toBe(NEXT);
  });

  const fill = async (w: Awaited<ReturnType<typeof open>>) => {
    const inputs = w.wrapper.findAll('form input');
    await inputs[0]!.setValue('mira@shop.example');
    await inputs[1]!.setValue('correct-horse-9');
    await w.wrapper.get('form').trigger('submit');
    await flushPromises();
  };
  const SIGNED: Routes = {
    'POST /api/v1/auth/signup': { status: 201, body: { accepted: true, verificationSent: true } },
    'GET /api/v1/auth/account': ok(ACCOUNT),
  };

  it('email and password go on to the step; so does "check your email"', async () => {
    const p = await open(
      SignupPage,
      LINK,
      { ...SIGNED, 'GET /api/v1/me': ok({ user: user() }) },
      { role: null },
    );
    await fill(p);
    await vi.waitFor(() => expect(p.at().fullPath).toBe(NEXT));
    const taken = await open(
      SignupPage,
      LINK,
      { ...SIGNED, 'GET /api/v1/me': problem(401, 'Sign in') },
      { role: null },
    );
    await fill(taken);
    expect(taken.has('signup-check-email')).toBe(true);
    const signIn = taken.wrapper.findAll('section a').at(-1)!;
    await signIn.trigger('click');
    await flushPromises();
    expect(taken.at().query.redirect).toBe(NEXT);
  });

  it('signing in keeps it, with the providers, a new account and the second factor', async () => {
    const at = `/login?redirect=${encodeURIComponent(NEXT)}`;
    const p = await open(LoginPage, at, {}, { role: null });
    expect(p.get('provider-github').attributes('href')).toBe(oauth('github'));
    await p.get('to-signup').trigger('click');
    await flushPromises();
    expect(p.at().name).toBe('signup');
    expect(p.at().query.redirect).toBe(NEXT);
    // The sign-up page says the same with the step as its redirect.
    const again = await open(SignupPage, p.at().fullPath, {}, { role: null });
    expect(again.text('signup-intro')).toBe('Next: how many servers, then payment.');
    const code = await open(
      TwoFactorPage,
      `/signin/2fa?redirect=${encodeURIComponent(NEXT)}`,
      {
        'POST /api/v1/auth/2fa/verify': ok({ user: user() }),
        'GET /api/v1/auth/account': ok(ACCOUNT),
      },
      { role: null },
    );
    await code.wrapper.get('input').setValue('123456');
    await code.wrapper.get('form').trigger('submit');
    await vi.waitFor(() => expect(code.at().fullPath).toBe(NEXT));
  });
});

describe('"How many servers do you have?"', () => {
  it('starts with 4 and monthly, or with the website’s number and term', async () => {
    const p = await open(ProStepPage, '/welcome/pro');
    expect(p.text('pro-ready')).toBe('Your account is ready');
    expect(p.text('pro-title')).toBe('How many servers do you have?');
    expect(p.text('pro-number')).toBe('4');
    expect(p.text('pro-pay')).toBe('Pay $20 and start');
    expect(p.text('pro-note')).toBe(
      'Not sure? Take a guess. Next month’s bill evens it out, up or down.',
    );
    expect(p.text('pro-not-now')).toBe('Not now, start free with 3 servers →');
    expect(p.has('pro-not-charged')).toBe(false);
    expect(p.has('pro-credit')).toBe(false);
    expect(p.wrapper.findAll('[data-testid="server-here"]')).toHaveLength(4);
    expect(p.wrapper.findAll('[data-testid="server-empty"]')).toHaveLength(6);
    expect(p.counted()).toEqual(['pro_step_seen']);
    const y = await open(ProStepPage, '/welcome/pro?servers=12&term=yearly');
    expect(y.text('pro-number')).toBe('12');
    expect(y.get('pro-yearly').attributes('aria-pressed')).toBe('true');
    expect(y.text('pro-yearly')).toBe('Yearly, 2 months free');
    expect(y.text('pro-pay')).toBe('Pay $600 and start');
    expect(y.text('pro-note')).toBe('For the whole year. Extra servers are $5 a month each.');
    // Nonsense in the address is as if it weren't there.
    const odd = await open(ProStepPage, '/welcome/pro?servers=-2&term=weekly');
    expect([odd.text('pro-number'), odd.text('pro-pay')]).toEqual(['4', 'Pay $20 and start']);
  });

  it('counts with −, + and the slider, from 1 and past 60, and says the number and the price', async () => {
    const p = await open(ProStepPage, '/welcome/pro?servers=2');
    const slider = () => p.get('pro-slider');
    expect(slider().attributes()).toMatchObject({
      min: '1',
      max: '60',
      'aria-label': 'How many servers',
      'aria-valuetext': '2 servers, $10',
    });
    await p.get('pro-less').trigger('click');
    expect(slider().attributes('aria-valuetext')).toBe('1 server, $5');
    expect(p.wrapper.text()).toContain('1server, $5');
    expect((p.get('pro-less').element as HTMLButtonElement).disabled).toBe(true);
    await slider().setValue('60');
    expect(p.text('pro-pay')).toBe('Pay $300 and start');
    expect(p.wrapper.findAll('[data-testid="server-here"]')).toHaveLength(60);
    await p.get('pro-more').trigger('click');
    expect(p.text('pro-number')).toBe('61');
    expect(p.text('pro-pay')).toBe('Pay $305 and start');
    expect(slider().attributes('aria-valuetext')).toBe('61 servers, $305');
    expect((slider().element as HTMLInputElement).value).toBe('60');
    await p.get('pro-yearly').trigger('click');
    expect(p.text('pro-pay')).toBe('Pay $3,050 and start');
  });

  it('opens Stripe with that number, the term and the way back; the address keeps them', async () => {
    const p = await open(ProStepPage, '/welcome/pro?servers=4&term=monthly');
    await p.get('pro-more').trigger('click');
    await p.get('pro-yearly').trigger('click');
    await p.get('pro-pay').trigger('click');
    await flushPromises();
    expect(p.paidFor()).toEqual([{ interval: 'annual', nodes: 5, returnTo: 'welcome' }]);
    expect(assign).toHaveBeenCalledExactlyOnceWith(STRIPE);
    expect(p.at().fullPath).toBe('/welcome/pro?servers=5&term=yearly');
    // The page is leaving: a second press opens nothing.
    expect((p.get('pro-pay').element as HTMLButtonElement).disabled).toBe(true);
    // The browser's Back brings the same page again, and its button works.
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await flushPromises();
    expect((p.get('pro-pay').element as HTMLButtonElement).disabled).toBe(false);
  });

  it('takes an earlier month’s credit off, as Stripe does, and says so', async () => {
    const p = await open(ProStepPage, '/welcome/pro', {
      'GET /api/v1/plan/billing': ok(BILLING({ credit: 15 })),
    });
    expect(p.text('pro-pay')).toBe('Pay $5 and start');
    expect(p.text('pro-credit')).toBe('$20 less your credit of $15.');
    await p.get('pro-slider').setValue('2');
    expect(p.text('pro-pay')).toBe('Pay $0 and start');
    expect(p.text('pro-credit')).toBe('$10 less your credit of $10.');
  });

  it('back without paying: the same number and "Nothing was charged."', async () => {
    const p = await open(ProStepPage, '/welcome/pro?servers=75&term=yearly&checkout=cancelled');
    expect(p.text('pro-not-charged')).toBe('Nothing was charged.');
    expect(p.text('pro-number')).toBe('75');
    expect(p.text('pro-pay')).toBe('Pay $3,750 and start');
  });

  it('"Not now" goes to the welcome page and is counted', async () => {
    const p = await open(ProStepPage, '/welcome/pro');
    await p.get('pro-not-now').trigger('click');
    await flushPromises();
    expect(p.at().fullPath).toBe('/welcome');
    expect(p.counted()).toEqual(['pro_step_seen', 'pro_not_now']);
  });

  it('an old account keeps its 5, and pays for no fewer than run, as in Plan & billing', async () => {
    const old = PLAN(
      { limits: { ...PLAN().limits, nodes: 5 } },
      { nodes: 6, dockerHosts: 6, billable: 5 },
    );
    const p = await open(ProStepPage, '/welcome/pro?servers=2', { 'GET /api/v1/plan': ok(old) });
    expect(p.text('pro-number')).toBe('5');
    expect(p.get('pro-slider').attributes('min')).toBe('5');
    expect((p.get('pro-less').element as HTMLButtonElement).disabled).toBe(true);
    expect(p.text('pro-not-now')).toBe('Not now, start free with 5 servers →');
    // By the year the number is what one commits to: one's own choice.
    await p.get('pro-yearly').trigger('click');
    await p.get('pro-less').trigger('click');
    expect(p.text('pro-number')).toBe('4');
    await p.get('pro-monthly').trigger('click');
    expect(p.text('pro-number')).toBe('5');
  });

  it('says nodes where all that runs is Kubernetes', async () => {
    const k8s = PLAN({}, { nodes: 2, kubernetesNodes: 2, billable: 2 });
    const p = await open(ProStepPage, '/welcome/pro?term=yearly', { 'GET /api/v1/plan': ok(k8s) });
    expect(p.text('pro-title')).toBe('How many nodes do you have?');
    expect(p.text('pro-note')).toBe('For the whole year. Extra nodes are $5 a month each.');
    expect(p.text('pro-not-now')).toBe('Not now, start free with 3 nodes →');
    expect(p.get('pro-slider').attributes('aria-valuetext')).toBe('4 nodes, $200');
  });

  it.each([
    ['paid Pro', { 'GET /api/v1/plan': ok(PLAN({ plan: 'pro', source: 'billing' })) }, 'owner'],
    ['given Pro', { 'GET /api/v1/plan': ok(PLAN({ plan: 'pro', source: 'staff' })) }, 'owner'],
    ['Enterprise', { 'GET /api/v1/plan': ok(PLAN({ plan: 'enterprise' })) }, 'owner'],
    [
      'a subscription whose Pro is on its way',
      {
        'GET /api/v1/plan/billing': ok(
          BILLING({ subscription: { status: 'active' } as BillingState['subscription'] }),
        ),
      },
      'owner',
    ],
    ['an Admin', {}, 'admin'],
    ['a Viewer', {}, 'viewer'],
  ] as [string, Routes, Role][])(
    '%s goes to Plan & billing, never to a second subscription',
    async (_, api, role) => {
      const p = await open(ProStepPage, '/welcome/pro?servers=4', api, { role });
      await vi.waitFor(() => expect(p.at().fullPath).toBe('/settings?tab=billing'));
      expect(p.has('pro-step')).toBe(false);
      expect(p.paidFor()).toEqual([]);
      expect(p.counted()).toEqual([]);
    },
  );

  it('billing off or no price: the welcome page. Billing out of reach: said on the step', async () => {
    const off = await open(ProStepPage, '/welcome/pro', {
      'GET /api/v1/plan/billing': ok(BILLING({ live: false })),
    });
    expect(off.at().fullPath).toBe('/welcome');
    const noPlan = await open(ProStepPage, '/welcome/pro', { 'GET /api/v1/plan': { status: 503 } });
    expect(noPlan.at().fullPath).toBe('/welcome');
    const down = await open(ProStepPage, '/welcome/pro', {
      'GET /api/v1/plan/billing': [
        ok(BILLING({ available: false, live: false })),
        { status: 503 },
        ok(BILLING({ credit: 5 })),
      ],
    });
    expect(down.has('pro-step')).toBe(true);
    await down.get('pro-pay').trigger('click');
    await flushPromises();
    expect(down.text('pro-error')).toBe(
      "Billing can't be reached right now. Try again in a minute.",
    );
    expect(down.paidFor()).toEqual([]);
    // It is back, with a credit: the new amount is read before it is paid.
    await down.get('pro-pay').trigger('click');
    await flushPromises();
    expect(down.has('pro-error')).toBe(false);
    expect(down.text('pro-pay')).toBe('Pay $15 and start');
    expect(down.paidFor()).toEqual([]);
    await down.get('pro-pay').trigger('click');
    await flushPromises();
    expect(assign).toHaveBeenCalledExactlyOnceWith(STRIPE);
  });

  it('Stripe’s refusals: said on the step, or on to where they are answered', async () => {
    const pay = async (answer: Routes[string]) => {
      const p = await open(ProStepPage, '/welcome/pro', { 'POST /api/v1/plan/checkout': answer });
      await p.get('pro-pay').trigger('click');
      await flushPromises();
      return p;
    };
    const p = await pay(refused(503, 'billing-unavailable'));
    expect(p.text('pro-error')).toBe(
      "Billing can't be reached right now. Nothing changed; try again in a minute.",
    );
    expect((p.get('pro-pay').element as HTMLButtonElement).disabled).toBe(false);
    expect(p.has('pro-not-now')).toBe(true);
    const twice = await pay(refused(409, 'already-subscribed'));
    await vi.waitFor(() => expect(twice.at().fullPath).toBe('/settings?tab=billing'));
    const closed = await pay(refused(409, 'billing-not-live'));
    await vi.waitFor(() => expect(closed.at().fullPath).toBe('/welcome'));
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('after paying', () => {
  it('"Pro is on" in place of "Your account is ready"; waits by itself, never says Free', async () => {
    const plain = await open(WelcomePage, '/welcome');
    expect(plain.text('welcome-status')).toBe('Your account is ready');
    vi.useFakeTimers();
    const p = await open(WelcomePage, '/welcome?checkout=done', {
      'GET /api/v1/plan': [
        ok(PLAN()),
        { status: 503 },
        ok(PLAN()),
        ok(PLAN({ plan: 'pro', source: 'billing' })),
      ],
    });
    for (let i = 0; i < 3; i++) {
      expect(p.text('welcome-status')).toBe('Turning Pro on…');
      expect(p.wrapper.text()).not.toMatch(/\bfree\b/i);
      await vi.advanceTimersByTimeAsync(2_000);
      await flushPromises();
    }
    expect(p.text('welcome-status')).toBe('Pro is on');
    expect(p.text('welcome-title')).toContain('What should we watch first?');
    // It stops looking.
    const asked = p.calls.filter((c) => c.path === '/api/v1/plan').length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.calls.filter((c) => c.path === '/api/v1/plan')).toHaveLength(asked);
    expect(usePlanStore().info?.plan).toBe('pro');
  });

  it('after a minute it says what it is waiting for', async () => {
    vi.useFakeTimers();
    const p = await open(WelcomePage, '/welcome?checkout=done');
    await vi.advanceTimersByTimeAsync(62_000);
    await flushPromises();
    expect(p.text('welcome-status')).toBe('Waiting for Stripe to confirm the payment…');
  });

  it('the second factor a paying Owner needs says that Pro is on, then goes on', async () => {
    const p = await open(MfaRequiredPage, '/setup-2fa?redirect=%2Fwelcome%3Fcheckout%3Ddone', {
      'GET /api/v1/auth/account': ok(ACCOUNT),
      'POST /api/v1/auth/2fa/setup': ok({ secret: 'ABCDEFGH', uri: 'otpauth://totp/x' }),
    });
    expect(p.wrapper.text()).toContain('Pro is on. One more step');
    p.wrapper.getComponent({ name: 'TwoFactorSetup' }).vm.$emit('done');
    await vi.waitFor(() => expect(p.at().fullPath).toBe('/welcome?checkout=done'));
    const other = await open(MfaRequiredPage, '/setup-2fa?redirect=%2Falerts', {
      'POST /api/v1/auth/2fa/setup': ok({ secret: 'ABCDEFGH', uri: 'otpauth://totp/x' }),
    });
    expect(other.wrapper.text()).toContain('Set up two-factor authentication');
    expect(other.wrapper.text()).not.toContain('Pro is on');
  });

  it('a late verification goes on to the step too', async () => {
    const p = await open(
      VerifyRequiredPage,
      '/verify-email?redirect=%2Fwelcome%2Fpro%3Fservers%3D7',
      {
        'GET /api/v1/auth/account': ok(ACCOUNT),
      },
    );
    await p.get('gate-recheck').trigger('click');
    await vi.waitFor(() => expect(p.at().fullPath).toBe('/welcome/pro?servers=7'));
  });
});
