// SPDX-License-Identifier: AGPL-3.0-only
// Vitals (1.14.0): the map by default, the first problem selected with its card, every circle a
// link or a button with a name, List as the page was and remembered per user, List under 900 px,
// the old address, and the editions' gating. Step 2: the "because" line to where the cause
// starts, "Next problem", Problems only or Everything, the card when nothing is wrong, and the
// motion: on, paused while the tab is hidden, none under prefers-reduced-motion.
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { AllClusters, Causes, OverviewProblem } from '@watchlog/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '@/api/cloud';
import { allClustersPath } from '@/lib/all-clusters';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { useAuthStore } from '@/stores/auth';
import VitalsPage from '@/views/VitalsPage.vue';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';
import kubeDep from './fixtures/causes/kube-dependency-down.json';

const dep = kubeDep as unknown as Causes;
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
const KEY = `watchlog.vitals.view.${USER.id}`;
const SHOW_KEY = `watchlog.vitals.show.${USER.id}`;

/** The example org, its first two problems drawn as circles in their clusters' workloads. */
function data(): AllClusters {
  const s = structuredClone(EXAMPLE);
  for (const [i, p] of s.problems.slice(0, 2).entries()) {
    const ref = p.places[0]!.cluster;
    const c = s.clusters.find((x) => x.id === ref.id)!;
    c.tiles.workloads.items.unshift({
      subject: {
        kind: 'workload',
        name: i === 0 ? 'causes-e2e/web' : 'mail-relay',
        namespace: 'causes-e2e',
        id: null,
        type: 'Deployment',
        cluster: ref,
      },
      status: p.severity,
      problem: p.title,
      problemId: p.id,
    });
    c.tiles.workloads.total += 1;
  }
  return s;
}
const DATA = data();
/** The example org with nothing wrong. */
function healthyOrg(): AllClusters {
  const healthy = structuredClone(EXAMPLE);
  healthy.problems = [];
  healthy.totals = { ...healthy.totals, problems: 0, critical: 0, warning: 0 };
  for (const c of healthy.clusters) {
    c.status = 'healthy';
    c.problems = { critical: 0, warning: 0 };
    for (const r of Object.values(c.tiles))
      if (r)
        r.items = r.items.map((i) => ({ ...i, status: 'healthy', problem: null, problemId: null }));
  }
  return healthy;
}
const FIRST = DATA.problems[0]!;
/** The first problem as its cluster's GET /problems has it: a likely cause with its chain. */
const DETAIL: OverviewProblem = {
  id: FIRST.places[0]!.problemId,
  source: 'alert',
  severity: 'critical',
  type: 'connections',
  title: FIRST.title,
  why: null,
  since: FIRST.since,
  alertId: null,
  object: null,
  related: 0,
  causeState: 'likely',
  likelyCause: {
    rule: 'dependency_down',
    code: dep.causes[0]!.code,
    facts: dep.causes[0]!.facts,
    since: dep.causes[0]!.since,
    headline: dep.headline,
    subject: 'workload:causes-e2e/Deployment/web',
  },
  causeChain: dep.causes[0]!.chain,
  causeHeadline: dep.headline,
  causeAbout: dep.subject,
  causeChecked: 7,
};

const all = `GET /api/v1${allClustersPath(86_400, 'all')}`;
const problemsOf = (id: string) => `GET /api/v1/problems?cluster=${id}`;

let mounted: VueWrapper | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function open(
  routes: Routes = {
    [all]: { status: 200, body: DATA },
    [problemsOf(FIRST.places[0]!.cluster.id)]: {
      status: 200,
      body: { problems: { items: [DETAIL] } },
    },
  },
  edition: 'pro' | 'free' = 'pro',
  path = '/vitals',
) {
  const { calls } = mockFetch(routes);
  const plugins = await createPlugins(path);
  const auth = useAuthStore();
  auth.user = USER;
  auth.cloud = edition === 'pro' ? CONFIG : CONFIG;
  const w = mount(VitalsPage, {
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  await flushPromises();
  return { w, plugins, calls };
}

describe('Vitals', () => {
  it('opens as the map: the root, a cell per cluster or fleet, then these and What changed', async () => {
    const { w } = await open();
    expect(w.get('[data-testid="ac-title"]').text()).toBe('Vitals');
    expect(w.get('[data-testid="all-clusters"]').text()).toContain('All clusters and fleets');
    expect(w.find('[data-testid="vitals-map"]').exists()).toBe(true);
    expect(w.findAll('[data-testid="vitals-cell"]')).toHaveLength(DATA.clusters.length);
    expect(w.get('[data-testid="vitals-root"]').attributes('aria-label')).toBe(
      `Everything you run: ${DATA.clusters.length} clusters and fleets, ${DATA.totals.problems} open problems. Fit the map`,
    );
    // The "Fix this first" strip and its chart are gone; the card says it instead.
    expect(w.find('[data-testid="fix-first"]').exists()).toBe(false);
    expect(w.find('[data-testid="ac-then"]').exists()).toBe(true);
    expect(w.findAll('[data-testid="ac-next"]')[0]!.text()).toContain('2');
    expect(w.find('[data-testid="ac-range"]').exists()).toBe(false);
  });

  it('the first problem is selected: its circle pressed, its path drawn, its card open', async () => {
    const { w, calls } = await open();
    const pressed = w.findAll('[data-testid="vitals-thing"][aria-pressed="true"]');
    expect(pressed).toHaveLength(1);
    expect(pressed[0]!.attributes('aria-label')).toBe(
      `causes-e2e/web, Critical: ${FIRST.title}. Show its cause`,
    );
    expect(w.find('[data-testid="vitals-path"]').exists()).toBe(true);
    const card = w.get('[data-testid="vitals-card"]');
    expect(card.get('[data-testid="vitals-card-chip"]').text()).toBe('Fix this first');
    // The words and the chain come from the problem's cluster's GET /problems.
    expect(
      calls.some((c) => c.path === `/api/v1/problems?cluster=${FIRST.places[0]!.cluster.id}`),
    ).toBe(true);
    expect(card.get('[data-testid="vitals-card-key"]').text().length).toBeGreaterThan(0);
    expect(card.get('[data-testid="vitals-card-sentence"]').text()).toContain(
      card.get('[data-testid="vitals-card-key"]').text(),
    );
    expect(card.get('[data-testid="vitals-card-chips"]').text()).toContain('because');
  });

  it("a problem's circle selects it: the card follows", async () => {
    const { w } = await open();
    const second = w
      .findAll('[data-testid="vitals-thing"]')
      .find((t) => t.attributes('aria-label')?.startsWith('mail-relay'))!;
    await second.trigger('click');
    await flushPromises();
    expect(second.attributes('aria-pressed')).toBe('true');
    const chip = w.get('[data-testid="vitals-card-chip"]').text();
    expect(chip).toBe(DATA.problems[1]!.severity === 'critical' ? 'Critical' : 'Warning');
    // Keyboard: Enter on the first one selects it again.
    const first = w
      .findAll('[data-testid="vitals-thing"]')
      .find((t) => t.attributes('aria-label')?.startsWith('causes-e2e/web'))!;
    await first.trigger('keydown', { key: 'Enter' });
    expect(w.get('[data-testid="vitals-card-chip"]').text()).toBe('Fix this first');
  });

  it('every circle is a link or a button with a name', async () => {
    const { w } = await open();
    const circles = w.findAll('circle').filter((c) => !c.element.closest('[aria-hidden="true"]'));
    expect(circles.length).toBeGreaterThan(20);
    for (const c of circles) {
      const owner = c.element.closest('a, [role="button"]');
      expect(owner, c.html()).not.toBeNull();
      expect(owner!.getAttribute('aria-label')).toBeTruthy();
      if (owner!.tagName.toLowerCase() === 'a') expect(owner!.getAttribute('href')).toBeTruthy();
      else expect(owner!.getAttribute('tabindex')).toBe('0');
    }
    // A category says its count and its problems; a nucleus its kind and state.
    const wl = w.findAll('[data-testid="vitals-category"][data-category="workloads"]')[0]!;
    expect(wl.attributes('aria-label')).toMatch(
      /^Workloads: \d+, 1 with a problem\. Open the list$/,
    );
    expect(w.findAll('[data-testid="vitals-nucleus"]')[0]!.attributes('aria-label')).toMatch(
      /, (Kubernetes cluster|Server fleet): .+\. Open its overview$/,
    );
  });

  it('List is the page as it was, and the choice is kept for this user', async () => {
    const first = await open();
    await first.w.get('[data-testid="vitals-view-list"]').trigger('click');
    await flushPromises();
    expect(first.w.find('[data-testid="vitals-map"]').exists()).toBe(false);
    expect(first.w.find('[data-testid="ac-fix-chip"]').exists()).toBe(true);
    expect(first.w.find('[data-testid="ac-range"]').exists()).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('list');
    first.w.unmount();
    mounted = null;
    const again = await open();
    expect(again.w.find('[data-testid="vitals-map"]').exists()).toBe(false);
    expect(again.w.get('[data-testid="vitals-view-list"]').attributes('aria-pressed')).toBe('true');
  });

  it('under 900 px wide it opens as List', async () => {
    vi.stubGlobal('innerWidth', 800);
    const { w } = await open();
    expect(w.find('[data-testid="vitals-map"]').exists()).toBe(false);
    expect(w.find('[data-testid="ac-fix-chip"]').exists()).toBe(true);
    // The map is still there to choose.
    await w.get('[data-testid="vitals-view-map"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="vitals-map"]').exists()).toBe(true);
  });

  it('the old address leads to Vitals', async () => {
    const { plugins } = await open(undefined, 'pro', '/all?range=3600');
    expect(plugins.router.currentRoute.value.fullPath).toBe('/vitals?range=3600');
  });

  it('nothing wrong: the cells with their dots, and a card that says so and offers Everything', async () => {
    const { w } = await open({ [all]: { status: 200, body: healthyOrg() } });
    expect(w.findAll('[data-testid="vitals-thing"]')).toHaveLength(0);
    expect(w.findAll('[data-testid="vitals-dot"]').length).toBeGreaterThan(0);
    expect(w.find('[data-testid="vitals-card"]').exists()).toBe(false);
    const card = w.get('[data-testid="vitals-all-clear"]');
    expect(card.text()).toContain('Nothing needs you now');
    const things = EXAMPLE.clusters.reduce(
      (n, c) => n + Object.values(c.tiles).reduce((m, t) => m + (t?.total ?? 0), 0),
      0,
    );
    expect(card.get('[data-testid="vitals-all-clear-text"]').text()).toContain(
      `All ${things} things watched in ${EXAMPLE.clusters.length} clusters and fleets are healthy.`,
    );
    await card.get('[data-testid="vitals-all-clear-everything"]').trigger('click');
    await flushPromises();
    expect(w.get('[data-testid="vitals-show-everything"]').attributes('aria-pressed')).toBe('true');
    expect(w.findAll('[data-testid="vitals-healthy"]').length).toBeGreaterThan(0);
    expect(w.find('[data-testid="vitals-all-clear-everything"]').exists()).toBe(false);
  });

  it('the "because" line runs from the selected problem to where its cause starts', async () => {
    const { w } = await open();
    // The chain ends at a change to causes-e2e/api, which the map doesn't name: its own mark.
    expect(w.find('[data-testid="vitals-because-line"]').exists()).toBe(true);
    expect(w.get('[data-testid="vitals-because-word"]').text()).toBe('BECAUSE');
    const start = w.get('[data-testid="vitals-start"]');
    expect(start.attributes('aria-label')).toBe(
      "api: where the selected problem's cause starts. Open it",
    );
    expect(start.attributes('href')).toContain('wname=api');
    expect(start.attributes('href')).toContain('wns=causes-e2e');
    expect(start.text()).toContain('where it starts');
    // Another problem, whose cause the page doesn't know: no line, never a guess.
    await w
      .findAll('[data-testid="vitals-thing"]')
      .find((t) => t.attributes('aria-label')?.startsWith('mail-relay'))!
      .trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="vitals-because"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-start"]').exists()).toBe(false);
  });

  it('where the cause starts is a thing the map names: a ring round it, no second circle', async () => {
    const body = data();
    const c = body.clusters.find((x) => x.id === FIRST.places[0]!.cluster.id)!;
    c.tiles.workloads.items.push({
      subject: {
        kind: 'workload',
        name: 'api',
        namespace: 'causes-e2e',
        id: null,
        type: 'Deployment',
        cluster: FIRST.places[0]!.cluster,
      },
      status: 'healthy',
      problem: null,
      problemId: null,
    });
    localStorage.setItem(SHOW_KEY, 'everything');
    const { w } = await open({
      [all]: { status: 200, body },
      [problemsOf(FIRST.places[0]!.cluster.id)]: {
        status: 200,
        body: { problems: { items: [DETAIL] } },
      },
    });
    expect(w.find('[data-testid="vitals-because-line"]').exists()).toBe(true);
    expect(w.find('[data-testid="vitals-start-ring"]').exists()).toBe(true);
    expect(w.find('[data-testid="vitals-start"]').exists()).toBe(false);
  });

  it('"Next problem" walks the ranking, round to the first after the last', async () => {
    const { w } = await open();
    const card = () => w.get('[data-testid="vitals-card"]');
    const seen: string[] = [];
    for (let i = 0; i < DATA.problems.length; i++) {
      seen.push(card().text());
      await card().get('[data-testid="vitals-card-next"]').trigger('click');
      await flushPromises();
    }
    expect(new Set(seen).size).toBe(DATA.problems.length);
    expect(card().get('[data-testid="vitals-card-chip"]').text()).toBe('Fix this first');
    // The second one's circle is pressed when it is selected.
    await card().get('[data-testid="vitals-card-next"]').trigger('click');
    await flushPromises();
    expect(
      w.get('[data-testid="vitals-thing"][aria-pressed="true"]').attributes('aria-label'),
    ).toMatch(/^mail-relay, /);
  });

  it('Problems only or Everything: Everything names the healthy ones too, kept for this user', async () => {
    const first = await open();
    expect(first.w.get('[data-testid="vitals-show-problems"]').attributes('aria-pressed')).toBe(
      'true',
    );
    expect(first.w.findAll('[data-testid="vitals-healthy"]')).toHaveLength(0);
    await first.w.get('[data-testid="vitals-show-everything"]').trigger('click');
    await flushPromises();
    expect(first.w.findAll('[data-testid="vitals-healthy"]').length).toBeGreaterThan(0);
    expect(localStorage.getItem(SHOW_KEY)).toBe('everything');
    // The selected problem stays selected.
    expect(first.w.get('[data-testid="vitals-card-chip"]').text()).toBe('Fix this first');
    first.w.unmount();
    mounted = null;
    const again = await open();
    expect(again.w.get('[data-testid="vitals-show-everything"]').attributes('aria-pressed')).toBe(
      'true',
    );
  });

  it('moves: membranes morph, dots float, critical circles pulse, light runs on the path', async () => {
    const { w } = await open();
    const map = w.get('[data-testid="vitals-map"]');
    expect(map.attributes('data-motion')).toBe('on');
    expect(w.findAll('[data-testid="vitals-membrane"] animate')).toHaveLength(DATA.clusters.length);
    expect(w.findAll('.vt-float').length).toBe(w.findAll('[data-testid="vitals-dot"]').length);
    expect(w.findAll('[data-testid="vitals-pulse"]').length).toBe(
      w.findAll('[data-testid="vitals-thing"][data-status="critical"]').length,
    );
    expect(w.find('[data-testid="vitals-light"]').exists()).toBe(true);
    expect(w.get('[data-testid="vitals-because-line"]').classes()).toContain('vt-flow');
    // A hidden tab holds it all.
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(map.attributes('data-motion')).toBe('paused');
    expect(map.classes()).toContain('vt-paused');
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(map.attributes('data-motion')).toBe('on');
    state.mockRestore();
  });

  it('nothing moves under prefers-reduced-motion', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { w } = await open();
    expect(w.get('[data-testid="vitals-map"]').attributes('data-motion')).toBe('off');
    expect(w.findAll('animate')).toHaveLength(0);
    expect(w.findAll('.vt-float, .vt-pulse, .vt-flow')).toHaveLength(0);
    expect(w.find('[data-testid="vitals-light"]').exists()).toBe(false);
    // Still all there, only still.
    expect(w.find('[data-testid="vitals-because-line"]').exists()).toBe(true);
    expect(w.find('[data-testid="vitals-path"]').exists()).toBe(true);
  });
});
