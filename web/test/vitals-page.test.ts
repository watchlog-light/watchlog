// SPDX-License-Identifier: AGPL-3.0-only
// Vitals (1.14.0): the map by default, the first problem selected with its card, every circle a
// link or a button with a name, List as the page was and remembered per user, List under 900 px,
// the old address, and the editions' gating. Step 2: the "because" line to where the cause
// starts, "Next problem", Problems only or Everything, the card when nothing is wrong, and the
// motion: on, paused while the tab is hidden, none under prefers-reduced-motion. Step 3, built
// but off unless the build turns it on (ADR-288): off, no bar and no replay asked for; on, the
// replay bar, the map and its card at a moment of the last 24 hours, Play, back to now, and the
// bar when the day can't be loaded or holds nothing. 1.14.1's hover, clicks, dots, panel and
// heartbeat: vitals-select.test.ts.
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type {
  AllClusters,
  AllClustersReplay,
  Causes,
  OverviewProblem,
  ReplayEpisode,
} from '@watchlog/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

// --- The replay (step 3) ------------------------------------------------------------------------
const H = 3_600_000;
const REPLAY_TO = Math.floor(Date.now() / 60_000) * 60_000;
const REPLAY_FROM = REPLAY_TO - 24 * H;
const PROD = DATA.clusters[0]!;
const prodRef = { id: PROD.id, name: PROD.name, kind: PROD.kind };
const subj = (name: string): ReplayEpisode['subjects'][number] => ({
  kind: 'workload',
  name,
  namespace: 'shop',
  id: null,
  type: 'Deployment',
  cluster: prodRef,
});
const episode = (
  id: string,
  name: string,
  fromH: number,
  toH: number | null,
  severity: 'critical' | 'warning',
): ReplayEpisode => ({
  alertId: id,
  cluster: prodRef,
  subjects: [subj(name)],
  severity,
  title: `${name} restarts again and again`,
  from: new Date(REPLAY_FROM + fromH * H).toISOString(),
  to: toH === null ? null : new Date(REPLAY_FROM + toH * H).toISOString(),
});
const DAY: AllClustersReplay = {
  from: new Date(REPLAY_FROM).toISOString(),
  to: new Date(REPLAY_TO).toISOString(),
  episodes: [
    episode('a3', 'billing', 20, null, 'warning'),
    episode('a2', 'payments', 4, 6, 'critical'),
    episode('a1', 'payments', 1, 2, 'warning'),
  ],
  truncated: false,
};
const replayRoute = 'GET /api/v1/overview/all/replay';
const withDay = (day: AllClustersReplay | { status: number; body?: unknown }): Routes => ({
  [all]: { status: 200, body: DATA },
  [problemsOf(FIRST.places[0]!.cluster.id)]: {
    status: 200,
    body: { problems: { items: [DETAIL] } },
  },
  [replayRoute]: 'status' in day ? day : { status: 200, body: day },
});
const thing = (w: VueWrapper, name: string) =>
  w
    .findAll('[data-testid="vitals-thing"]')
    .find((x) => x.text().trim() === name || x.attributes('aria-label')?.startsWith(`${name},`));

describe('Vitals: the replay, off', () => {
  it('by default: no bar, no Play, and the replay is never asked for', async () => {
    const { w, calls } = await open(withDay(DAY));
    expect(w.find('[data-testid="vitals-card"]').exists()).toBe(true);
    expect(w.find('[data-testid="vitals-replay"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-replay-play"]').exists()).toBe(false);
    expect(calls.some((c) => c.path.includes('/replay'))).toBe(false);
  });
});

describe('Vitals: the replay, on (VITE_VITALS_REPLAY=1)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_VITALS_REPLAY', '1');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('a bar under the map: the day with its marks, a slider at now, the live map', async () => {
    const { w, calls } = await open(withDay(DAY));
    expect(calls.some((c) => c.path === '/api/v1/overview/all/replay')).toBe(true);
    const bar = w.get('[data-testid="vitals-replay"]');
    expect(bar.get('[data-testid="vitals-replay-state"]').text()).toBe(
      '3 alerts in the last 24 hours: drag the handle or play it to see the map as it was.',
    );
    // The pulse: a bar for each 10 minutes with a problem, its critical ones and warning ones.
    const pulse = bar.findAll('[data-testid="vitals-replay-pulse"]');
    expect(pulse).toHaveLength(6 + 12 + 24);
    expect(pulse.filter((b) => b.attributes('data-critical') === '1')).toHaveLength(12);
    expect(pulse.filter((b) => b.attributes('data-warning') === '1')).toHaveLength(6 + 24);
    const handle = bar.get('[data-testid="vitals-replay-handle"]');
    expect(handle.attributes('role')).toBe('slider');
    expect(handle.attributes('aria-valuenow')).toBe('1440');
    expect(handle.attributes('aria-valuetext')).toBe('Now: the live map');
    expect(bar.get('[data-testid="vitals-replay-play"]').attributes('disabled')).toBeUndefined();
    // Live: today's card, today's badges.
    expect(w.find('[data-testid="vitals-card"]').exists()).toBe(true);
    expect(w.findAll('[data-testid="vitals-count"]').length).toBeGreaterThan(0);
  });

  it('a moment: the day named on the map, each at its state then, its own card, back to now', async () => {
    const { w } = await open(withDay(DAY));
    const handle = w.get('[data-testid="vitals-replay-handle"]');
    // Home: 24 hours ago; then on to 04:30 into the day, with the keys.
    await handle.trigger('keydown', { key: 'Home' });
    for (let i = 0; i < 4; i++) await handle.trigger('keydown', { key: 'PageUp' });
    for (let i = 0; i < 6; i++) await handle.trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(handle.attributes('aria-valuenow')).toBe(String(4 * 60 + 30));
    expect(w.get('[data-testid="vitals-replay"]').attributes('data-replaying')).toBe('true');
    // Both things of the day are named; payments was critical then, billing quiet.
    expect(thing(w, 'payments')!.attributes('data-status')).toBe('critical');
    expect(thing(w, 'billing')!.attributes('data-status')).toBe('quiet');
    expect(thing(w, 'billing')!.attributes('aria-label')).toBe(
      'billing, no alert open then: billing restarts again and again. Show its alerts',
    );
    // Today's problems with no alert of the day are not drawn, nor today's counts.
    expect(w.findAll('[data-testid="vitals-thing"]')).toHaveLength(2);
    expect(w.findAll('[data-testid="vitals-count"]')).toHaveLength(0);
    expect(w.find('[data-testid="vitals-legend-quiet"]').exists()).toBe(true);
    // The root's line counts the problems open then.
    expect(w.get('[data-testid="vitals-root"]').text()).toContain(
      '6 clusters and fleets · 30 nodes and servers · 1 problem then',
    );
    // The card: the newest problem open then, its alert once, then its other alert of the day.
    expect(w.find('[data-testid="vitals-card"]').exists()).toBe(false);
    const card = w.get('[data-testid="vitals-replay-card"]');
    expect(card.text()).toContain('payments');
    expect(card.get('[data-testid="vitals-replay-card-sentence"]').text()).toBe(
      'payments restarts again and again',
    );
    expect(card.get('[data-testid="vitals-replay-card-open"]').attributes('href')).toBe(
      '/alerts/a2',
    );
    expect(
      card.findAll('[data-testid="vitals-replay-alert"]').map((a) => a.attributes('href')),
    ).toEqual(['/alerts/a1']);
    expect(w.get('[data-testid="vitals-replay-note"]').text()).toContain('has no past here');
    // Another thing: its alerts.
    await thing(w, 'billing')!.trigger('click');
    await flushPromises();
    expect(w.get('[data-testid="vitals-replay-card-sentence"]').text()).toBe(
      'No alert was open then.',
    );
    // Back to now: the live map and its card.
    await w.get('[data-testid="vitals-replay-card-now"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="vitals-replay-card"]').exists()).toBe(false);
    expect(w.find('[data-testid="vitals-card"]').exists()).toBe(true);
    expect(handle.attributes('aria-valuetext')).toBe('Now: the live map');
  });

  it('Play runs the day to now and the live map; under reduced motion, an hour at a time', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { w } = await open(withDay(DAY));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await w.get('[data-testid="vitals-replay-play"]').trigger('click');
      const handle = w.get('[data-testid="vitals-replay-handle"]');
      expect(handle.attributes('aria-valuenow')).toBe('0');
      expect(w.get('[data-testid="vitals-replay-play"]').text()).toBe('Pause');
      vi.advanceTimersByTime(700 * 5);
      await flushPromises();
      expect(handle.attributes('aria-valuenow')).toBe(String(5 * 60));
      expect(thing(w, 'payments')!.attributes('data-status')).toBe('critical');
      // Pause holds it there.
      await w.get('[data-testid="vitals-replay-play"]').trigger('click');
      vi.advanceTimersByTime(700 * 5);
      await flushPromises();
      expect(handle.attributes('aria-valuenow')).toBe(String(5 * 60));
      // On to the end: now, live.
      await w.get('[data-testid="vitals-replay-play"]').trigger('click');
      vi.advanceTimersByTime(700 * 24);
      await flushPromises();
      expect(handle.attributes('aria-valuetext')).toBe('Now: the live map');
      expect(w.get('[data-testid="vitals-replay-play"]').text()).toBe('Play the last 24 hours');
      expect(w.find('[data-testid="vitals-card"]').exists()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the day can't be loaded: the bar says so with Retry, the map stays live", async () => {
    const routes = withDay({ status: 500, body: { type: 'about:blank', title: 'x', status: 500 } });
    routes[replayRoute] = [
      { status: 500, body: { type: 'about:blank', title: 'x', status: 500 } },
      { status: 200, body: DAY },
    ];
    const { w } = await open(routes);
    expect(w.get('[data-testid="vitals-replay-state"]').text()).toBe(
      'The last 24 hours could not be loaded.',
    );
    expect(w.get('[data-testid="vitals-replay-play"]').attributes('disabled')).toBeDefined();
    expect(w.find('[data-testid="vitals-card"]').exists()).toBe(true);
    await w.get('[data-testid="vitals-replay-retry"]').trigger('click');
    await flushPromises();
    expect(w.findAll('[data-testid="vitals-replay-pulse"]').length).toBeGreaterThan(0);
  });

  it('a quiet day: the bar says there is nothing to replay', async () => {
    const { w } = await open(withDay({ ...DAY, episodes: [] }));
    expect(w.get('[data-testid="vitals-replay-state"]').text()).toBe(
      'No alert fired in the last 24 hours: there is nothing to replay.',
    );
    expect(w.get('[data-testid="vitals-replay-play"]').attributes('disabled')).toBeDefined();
    expect(w.get('[data-testid="vitals-replay-handle"]').attributes('aria-disabled')).toBe('true');
  });

  it('Cloud Free: the example, no replay bar and no replay asked for', async () => {
    const forbidden = {
      status: 403,
      body: { type: 'urn:watchlog:problem:pro-feature', title: 'Forbidden', status: 403 },
    };
    const { w, calls } = await open({ [all]: forbidden }, 'free');
    expect(w.find('[data-testid="vitals-map"]').exists()).toBe(true);
    expect(w.find('[data-testid="vitals-replay"]').exists()).toBe(false);
    expect(calls.some((c) => c.path.includes('/replay'))).toBe(false);
  });
});
