// SPDX-License-Identifier: AGPL-3.0-only
// Vitals (1.14.0): the map by default, the first problem selected with its card, every circle a
// link or a button with a name, List as the page was and remembered per user, List under 900 px,
// the old address, and the editions' gating. Step 2: the "because" line to where the cause
// starts, "Next problem", Problems only or Everything, the card when nothing is wrong, and the
// motion: on, paused while the tab is hidden, none under prefers-reduced-motion. 1.17.0's replay,
// the story of one problem (ADR-310): How it spread on the card, the pill, the step box and This
// problem reached, the map frozen and dimmed with its numbered rings and spread curves, the keys,
// Play, ?replay= from an alert page, reduced motion, a problem gone, Cloud Free. 1.14.1's hover,
// clicks, dots, panel and heartbeat: vitals-select.test.ts.
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { AllClusters, Causes, OverviewProblem, VitalsStory } from '@watchlog/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '@/api/cloud';
import { allClustersPath } from '@/lib/all-clusters';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { useAuthStore } from '@/stores/auth';
import VitalsPage from '@/views/VitalsPage.vue';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';
import kubeDep from './fixtures/causes/kube-dependency-down.json';
import { problemItem } from './problem-fixture';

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
const DETAIL: OverviewProblem = problemItem({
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
});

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

  it("the map's counts are on its root, and Problems only / Everything beside Map and List", async () => {
    const { w } = await open();
    const hosts = DATA.hosts.nodes + DATA.hosts.servers;
    expect(w.get('[data-testid="vitals-root"]').text()).toContain(
      `${DATA.clusters.length} clusters and fleets · ${hosts} nodes and servers · ${DATA.totals.problems} open problems`,
    );
    // No header row over the map: the panel starts with the map.
    expect(w.find('[data-testid="vitals-counts"]').exists()).toBe(false);
    const header = w.get('[data-testid="vitals-view"]').element.parentElement!;
    expect(header.querySelector('[data-testid="vitals-show"]')).not.toBeNull();
    expect(
      w.get('[data-testid="vitals-panel"]').element.firstElementChild?.getAttribute('data-testid'),
    ).toBe('vitals-map');
    // List: Map and List, the range, no Problems only / Everything.
    await w.get('[data-testid="vitals-view-list"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="vitals-show"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-view"]').exists()).toBe(true);
    expect(w.find('[data-testid="ac-range"]').exists()).toBe(true);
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

  it('an organization with nothing connected: no map, and a way to add a cluster', async () => {
    const empty = healthyOrg();
    empty.clusters = [];
    const { w } = await open({ [all]: { status: 200, body: empty } });
    expect(w.find('[data-testid="vitals-map"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-show"]').exists()).toBe(false);
    expect(w.get('[data-testid="vitals-empty"]').text()).toContain('Nothing is connected yet');
    expect(w.get('[data-testid="vitals-empty-add"]').text()).toBe('Add a cluster or servers');
  });

  it("a possible cause: the alert page's headline, then the cause in its own words", async () => {
    // The demo once read "traefik/traefik: has no server up: Traefik answers 1 requests a
    // second itself with 503": a step's fact behind its object's name, and no singular.
    const possible: OverviewProblem = {
      ...DETAIL,
      causeState: 'possible',
      likelyCause: null,
      causeChain: null,
      causeHeadline: { code: 'possible', facts: { name: 'traefik/traefik', n: 1 } },
      possibleCauses: [
        {
          rule: 'application_finding',
          code: 'application_finding',
          facts: {},
          since: null,
          where: {
            code: 'no_server_up',
            facts: { backend: null, service: 'shop-api-80@kubernetes', answered: 1 },
            name: 'traefik/traefik',
            kind: 'application',
          },
        },
      ],
    } as unknown as OverviewProblem;
    const { w } = await open({
      [all]: { status: 200, body: DATA },
      [problemsOf(FIRST.places[0]!.cluster.id)]: {
        status: 200,
        body: { problems: { items: [possible] } },
      },
    });
    const card = w.get('[data-testid="vitals-card"]');
    expect(card.get('[data-testid="vitals-card-sentence"]').text()).toBe(
      'Nothing proves one cause for traefik/traefik. This one could explain it.',
    );
    expect(card.find('[data-testid="vitals-card-key"]').exists()).toBe(false);
    expect(card.get('[data-testid="vitals-card-possible"]').text()).toBe(
      'traefik/traefik · Traefik answers 1 request a second itself with 503: a service it routes to has no server up.',
    );
    expect(card.find('[data-testid="vitals-card-chips"]').exists()).toBe(false);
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
      /^Workloads: \d+, \d+ with a problem\. Open the list$/,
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

  it('moves: membranes breathe, dots float, critical circles pulse, light runs on the path', async () => {
    const { w } = await open();
    const map = w.get('[data-testid="vitals-map"]');
    expect(map.attributes('data-motion')).toBe('on');
    // Each membrane's outline is moved frame by frame (1.14.1), its inner ring drifts.
    expect(w.findAll('[data-testid="vitals-membrane"][data-membrane]')).toHaveLength(
      DATA.clusters.length,
    );
    expect(w.findAll('.vt-drift')).toHaveLength(DATA.clusters.length);
    expect(w.findAll('.vt-float').length).toBe(
      w.findAll('[data-testid="vitals-dot"], [data-testid="vitals-dot-more"]').length,
    );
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

// --- The replay: the story of one problem (1.17.0) ----------------------------------------------
const MIN = 60_000;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const at = (m: number) => new Date(NOW - m * MIN).toISOString();
const CELL = DATA.clusters.find((c) => c.id === FIRST.places[0]!.cluster.id)!;
const ORIGIN = CELL.tiles.workloads.items[0]!.subject;
/** Another thing in the same cell: the story reaches it. */
const OTHER = CELL.tiles.workloads.items.find((i) => i.subject.name !== ORIGIN.name)!.subject;
const STORY_ID = `${FIRST.places[0]!.cluster.id}:alert:${FIRST.alerts[0]!.id}`;
const STORY: VitalsStory = {
  cluster: { id: CELL.id, name: CELL.name, kind: CELL.kind },
  from: at(19),
  to: null,
  now: new Date(NOW).toISOString(),
  things: [
    {
      n: 1,
      subject: ORIGIN,
      alertId: FIRST.alerts[0]!.id,
      title: FIRST.title,
      severity: 'critical',
      since: at(18),
    },
    {
      n: 2,
      subject: OTHER,
      alertId: '00000000-0000-4000-8000-000000000999',
      title: `${OTHER.name} answers 5xx`,
      severity: 'warning',
      since: at(12),
    },
  ],
  steps: [
    {
      kind: 'change',
      at: at(19),
      thing: null,
      change: {
        name: ORIGIN.name,
        kind: 'rollout',
        step: null,
        facts: { from: 4, to: 5 },
        before: 60,
      },
    },
    {
      kind: 'started',
      at: at(18),
      thing: 1,
      cause: { state: 'likely', headline: dep.headline },
    },
    {
      kind: 'reached',
      at: at(12),
      thing: 2,
      link: {
        code: 'calls',
        from: 2,
        to: 1,
        facts: { caller: OTHER.name, callee: ORIGIN.name, perMin: 41, failedPct: 62 },
      },
    },
    {
      kind: 'now',
      at: new Date(NOW).toISOString(),
      thing: null,
      end: { count: 2, seconds: 18 * 60, clears: true },
    },
  ],
};
const storyRoute = (id = STORY_ID) =>
  `GET /api/v1/overview/all/replay?problem=${encodeURIComponent(id)}`;
const withStory = (body: VitalsStory | { status: number; body?: unknown } = STORY): Routes => ({
  [all]: { status: 200, body: DATA },
  [problemsOf(FIRST.places[0]!.cluster.id)]: {
    status: 200,
    body: { problems: { items: [DETAIL] } },
  },
  [storyRoute()]: 'status' in body ? body : { status: 200, body },
});
const key = (k: string) => {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  document.body.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true }));
  return flushPromises();
};
const box = (w: VueWrapper) => w.get('[data-testid="vitals-story-box"]');
const mark = (w: VueWrapper, n: number) =>
  w.get(`[data-testid="vitals-story-mark"][data-n="${n}"]`);
async function spread(w: VueWrapper) {
  await w.get('[data-testid="vitals-card-spread"]').trigger('click');
  await flushPromises();
}

describe('Vitals: How it spread (the replay, 1.17.0)', () => {
  it('on the card between Open the problem and Next problem; nothing asked until it is pressed', async () => {
    const { w, calls } = await open(withStory());
    const buttons = w
      .get('[data-testid="vitals-card"]')
      .findAll('button')
      .map((b) => b.attributes('data-testid'));
    expect(buttons.indexOf('vitals-card-spread')).toBe(buttons.indexOf('vitals-card-open') + 1);
    expect(buttons.indexOf('vitals-card-next')).toBe(buttons.indexOf('vitals-card-spread') + 1);
    expect(w.get('[data-testid="vitals-card-spread"]').text()).toBe('How it spread');
    expect(calls.some((c) => c.path.includes('/replay'))).toBe(false);
    // The old 24-hour bar is gone.
    expect(w.find('[data-testid="vitals-replay-handle"]').exists()).toBe(false);
  });

  it('the story at its first step: the pill, the step box, the map dimmed, the card unseen in its place', async () => {
    const { w, plugins, calls } = await open(withStory());
    await spread(w);
    expect(calls.filter((c) => c.path.includes('/replay')).map((c) => c.path)).toEqual([
      storyRoute().slice(4),
    ]);
    expect(plugins.router.currentRoute.value.query.replay).toBe(STORY_ID);
    const pill = w.get('[data-testid="vitals-replay-pill"]');
    expect(pill.get('[data-testid="vitals-replay-subject"]').text()).toBe(ORIGIN.name);
    expect(pill.get('[data-testid="vitals-replay-span"]').text()).toMatch(
      /^\d\d:\d\d(?: [AP]M)? to now$/,
    );
    // The header's controls keep their place, unseen.
    expect(w.get('[data-testid="vitals-view"]').classes()).toContain('invisible');
    expect(box(w).get('[data-testid="vitals-story-count"]').text()).toMatch(
      /^Step 1 of 4 · \d\d:\d\d(?: [AP]M)?$/,
    );
    expect(box(w).get('[data-testid="vitals-story-kind"]').text()).toBe('Change');
    expect(box(w).get('[data-testid="vitals-story-title"]').text()).toBe(
      `${ORIGIN.name} rolled out a new revision`,
    );
    expect(box(w).get('[data-testid="vitals-story-why"]').text()).toMatch(
      /^The last change to it before the problem started, at \d\d:\d\d(?: [AP]M)?: 1 minute before the first alert\.$/,
    );
    expect(w.findAll('[data-testid="vitals-story-mark-button"]')).toHaveLength(4);
    expect(w.findAll('[data-testid="vitals-story-reached-item"]')).toHaveLength(0);
    // The card keeps its place, unseen and out of reach; the legend too.
    const card = w.get('[data-testid="vitals-card"]').element.parentElement!;
    expect(card.classList.contains('opacity-0')).toBe(true);
    expect(card.hasAttribute('inert')).toBe(true);
    expect(card.getAttribute('aria-hidden')).toBe('true');
    expect(w.get('[data-testid="vitals-legend"]').classes()).toContain('opacity-0');
    expect(w.get('[data-testid="vitals-legend"]').attributes('aria-hidden')).toBe('true');
    // On the map: where it started, as it changed; what it will reach, dim; the rest dimmer.
    expect(mark(w, 1).attributes('data-state')).toBe('changed');
    expect(mark(w, 1).get('[data-testid="vitals-story-tag"]').text()).toBe('Changed');
    expect(mark(w, 2).attributes('data-state')).toBe('next');
    expect(mark(w, 2).attributes('style')).toContain('opacity: 0.35');
    expect(w.get('[data-testid="vitals-spread"]').attributes('data-on')).toBeUndefined();
    const others = w
      .findAll('[data-testid="vitals-cell"]')
      .filter((c) => c.attributes('data-cell') !== CELL.name);
    expect(others.length).toBeGreaterThan(0);
    for (const c of others) expect(c.attributes('style')).toContain('opacity: 0.3');
  });

  it('the keys: → and ← step, the marks jump, Esc goes back to live', async () => {
    const { w, plugins } = await open(withStory());
    await spread(w);
    await key('ArrowRight');
    expect(box(w).attributes('data-kind')).toBe('started');
    expect(box(w).get('[data-testid="vitals-story-kind"]').text()).toBe('Started here');
    expect(box(w).get('[data-testid="vitals-story-title"]').text()).toBe(FIRST.title);
    expect(box(w).get('[data-testid="vitals-story-why"]').text()).toMatch(/^Probable cause: /);
    expect(mark(w, 1).attributes('data-state')).toBe('reached');
    expect(mark(w, 1).get('[data-testid="vitals-story-tag"]').text()).toBe('Started here');
    expect(w.findAll('[data-testid="vitals-story-reached-item"]').map((r) => r.text())).toEqual([
      expect.stringMatching(
        new RegExp(`^1${ORIGIN.name.replace(/[/]/g, '\\/')}\\d\\d:\\d\\d(?: [AP]M)?$`),
      ),
    ]);
    await key('ArrowRight');
    expect(box(w).get('[data-testid="vitals-story-kind"]').text()).toBe('Reached');
    expect(box(w).get('[data-testid="vitals-story-why"]').text()).toBe(
      `Linked because ${OTHER.name} calls ${ORIGIN.name} (service map, 41 calls a minute); 62% of those calls failed.`,
    );
    expect(mark(w, 2).attributes('data-state')).toBe('reached');
    expect(w.get('[data-testid="vitals-spread"]').attributes('data-on')).toBe('true');
    await key('ArrowRight');
    expect(box(w).get('[data-testid="vitals-story-kind"]').text()).toBe('Still open');
    expect(box(w).get('[data-testid="vitals-story-title"]').text()).toBe(
      '2 things affected for 18 minutes, still open',
    );
    expect(box(w).get('[data-testid="vitals-story-why"]').text()).toBe(
      `Fixing ${ORIGIN.name} should clear the others. Open the problem for the evidence.`,
    );
    // The last step stays the last.
    await key('ArrowRight');
    expect(box(w).attributes('data-step')).toBe('4');
    await key('ArrowLeft');
    expect(box(w).attributes('data-step')).toBe('3');
    await w.findAll('[data-testid="vitals-story-mark-button"]')[0]!.trigger('click');
    expect(box(w).attributes('data-step')).toBe('1');
    await key('Escape');
    expect(w.find('[data-testid="vitals-story-box"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-story"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-replay-pill"]').exists()).toBe(false);
    expect(
      w.get('[data-testid="vitals-card"]').element.parentElement!.classList.contains('opacity-0'),
    ).toBe(false);
    expect(plugins.router.currentRoute.value.query.replay).toBeUndefined();
  });

  it('Space plays a step every 2.6 s and stops on the last; Back to live ends it', async () => {
    const { w } = await open(withStory());
    await spread(w);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await key(' ');
      expect(w.get('[data-testid="vitals-story-play"]').attributes('aria-pressed')).toBe('true');
      vi.advanceTimersByTime(2600);
      await flushPromises();
      expect(box(w).attributes('data-step')).toBe('2');
      // Space again pauses.
      await key(' ');
      vi.advanceTimersByTime(2600 * 3);
      await flushPromises();
      expect(box(w).attributes('data-step')).toBe('2');
      await w.get('[data-testid="vitals-story-play"]').trigger('click');
      vi.advanceTimersByTime(2600 * 5);
      await flushPromises();
      expect(box(w).attributes('data-step')).toBe('4');
      expect(w.get('[data-testid="vitals-story-play"]').attributes('aria-pressed')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
    await w.get('[data-testid="vitals-replay-back"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="vitals-story-box"]').exists()).toBe(false);
  });

  it('a link from an alert page, ?replay=<id>: its problem selected, its story shown', async () => {
    const { w } = await open(
      withStory(),
      'pro',
      `/vitals?view=list&replay=${encodeURIComponent(STORY_ID)}`,
    );
    // The view the link asks for wins; ?replay= alone opens the map.
    expect(w.find('[data-testid="vitals-story-box"]').exists()).toBe(false);
    mounted?.unmount();
    const again = await open(withStory(), 'pro', `/vitals?replay=${encodeURIComponent(STORY_ID)}`);
    expect(again.w.find('[data-testid="vitals-map-view"]').exists()).toBe(true);
    expect(again.w.get('[data-testid="vitals-story-box"]').attributes('data-step')).toBe('1');
    expect(again.w.find('[data-testid="vitals-thing"][data-selected]').exists()).toBe(true);
  });

  it('the map is frozen: no refresh while the story is shown', async () => {
    const { w, calls } = await open(withStory());
    await spread(w);
    const before = calls.filter((c) => c.path === all.slice(4)).length;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      vi.advanceTimersByTime(150_000);
      await flushPromises();
    } finally {
      vi.useRealTimers();
    }
    expect(calls.filter((c) => c.path === all.slice(4)).length).toBe(before);
  });

  it('under prefers-reduced-motion: no pulse and no moving dashes; the steps work the same', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { w } = await open(withStory());
    await spread(w);
    await key('ArrowRight');
    await key('ArrowRight');
    expect(box(w).attributes('data-step')).toBe('3');
    expect(w.find('[data-testid="vitals-story-pulse"]').exists()).toBe(false);
    expect(w.get('[data-testid="vitals-spread"]').classes()).not.toContain('vt-spread');
  });

  it('a problem that is no longer stored: the card says so and stays live', async () => {
    const { w } = await open(
      withStory({ status: 404, body: { title: 'Problem not found', status: 404 } }),
    );
    await spread(w);
    expect(w.get('[data-testid="vitals-card-spread-error"]').text()).toBe(
      "This problem's story can't be shown: it is no longer stored.",
    );
    expect(w.find('[data-testid="vitals-story-box"]').exists()).toBe(false);
  });

  it('Cloud Free: the example, no How it spread and no replay asked for', async () => {
    const forbidden = {
      status: 403,
      body: { type: 'urn:watchlog:problem:pro-feature', title: 'Forbidden', status: 403 },
    };
    const { w, calls } = await open({ [all]: forbidden }, 'free');
    expect(w.find('[data-testid="vitals-map"]').exists()).toBe(true);
    expect(w.find('[data-testid="vitals-card-spread"]').exists()).toBe(false);
    expect(calls.some((c) => c.path.includes('/replay'))).toBe(false);
  });
});
