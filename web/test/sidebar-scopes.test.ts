// SPDX-License-Identifier: AGPL-3.0-only
// The sidebar in its two scopes (1.15.0). Everything: Vitals, Uptime, Problems and Alerts with
// their counts, then the clusters and fleets (a ring that shows the state, the name cut with a
// tooltip, the counts or a tick), or for monitors without a cluster the card that says why to add
// one. A cluster: Vitals, Overview, Uptime, Problems, Alerts on top, then Infrastructure, Checks
// and Investigate, which open and close (closed at first, the current page's open, remembered
// per user), a closed one summing its items' counts. The icon-only rail and the phone drawer
// still reach every page; the switcher's Everything opens Vitals, or Uptime without a cluster.
import type { Cluster } from '@watchlog/api-types';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import ClusterSwitcher from '@/components/layout/ClusterSwitcher.vue';
import { envRows, groupCount } from '@/lib/sidebar';
import { installClusterGuard, navFor, routes } from '@/router';
import { useApplicationsStore } from '@/stores/applications';
import { useAttackStore } from '@/stores/attack';
import { useAuthStore } from '@/stores/auth';
import { useCertsJobsStore } from '@/stores/certsJobs';
import { useClustersStore } from '@/stores/clusters';
import { useEgressStore } from '@/stores/egress';
import { useUiStore } from '@/stores/ui';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { chooseOption, createPlugins, optionsOf } from './helpers';

const cluster = (id: string, name: string, kind: Cluster['kind'], nodeCount = 2): Cluster => ({
  id,
  name,
  kind,
  status: 'active',
  nodeCount,
  agentVersion: 'dev',
  firstSeenAt: null,
  lastSeenAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ingestFailure: null,
  updateAvailable: false,
});
const KIND = cluster('01a191fb-b18c-75a0-be51-47fcaa9eadde', 'kind-demo', 'kubernetes');
const LONG = cluster(
  '01a18f2a-22a8-7457-94af-5a66bca41e97',
  'office-servers-in-the-basement-behind-the-printer',
  'server',
  4,
);
const CLOUD = {
  signup: true,
  signupMode: 'public',
  providers: { github: false, google: false },
  turnstileSiteKey: null,
  passwordMinLength: 10,
  verifyGraceDays: 7,
  supportEmail: 'support@example.com',
  sampleUrl: null,
};
const MONITORS = {
  monitors: [],
  limits: { monitors: 5, minIntervalS: 300 },
  cloudChecks: { ok: true, since: null, reason: null },
  downgrade: null,
  summary: { uptime30d: 1, typicalMs: 200, incidentsThisMonth: 0, downNow: 1, downSince: null },
};

let mounted: VueWrapper | null = null;
beforeEach(() => localStorage.clear());
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

type Setup = {
  clusters?: Cluster[];
  path?: string;
  cloud?: boolean;
  uptime?: boolean;
  routes?: Routes;
  drawer?: boolean;
  collapsed?: boolean;
  user?: typeof USER;
};
async function setup(s: Setup = {}) {
  const { calls } = mockFetch({
    'GET /api/v1/clusters': { status: 200, body: { clusters: s.clusters ?? [KIND] } },
    ...s.routes,
  });
  const plugins = await createPlugins();
  const auth = useAuthStore();
  auth.user = s.user ?? USER;
  if (s.cloud) auth.cloud = CLOUD as never;
  auth.uptime = !!s.uptime;
  if (s.collapsed) useUiStore().sidebarCollapsed = true;
  const router = createRouter({ history: createMemoryHistory(), routes });
  const store = useClustersStore();
  installClusterGuard(router, () => store);
  await router.push(s.path ?? '/');
  const w = mount(AppSidebar, {
    props: { drawer: s.drawer },
    attachTo: document.body,
    global: { plugins: [router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  await flushPromises();
  return { w, router, store, calls };
}
/** The names of the links directly in the menu (not in a group), without counts or chips. */
const topNames = (w: VueWrapper) =>
  w
    .findAll(
      'nav > ul > li > a:not([data-testid^="nav-env"]):not([data-testid="nav-add"]):not([data-testid="nav-start-add"])',
    )
    .map((a) => a.get('span').text());
const groupButton = (w: VueWrapper, g: string) => w.get(`[data-testid="nav-group-${g}"]`);

describe('Everything', () => {
  it('Vitals, Uptime, Problems, Alerts with their counts, then the clusters and fleets, then Settings', async () => {
    const { w, calls } = await setup({
      clusters: [KIND, LONG],
      path: '/vitals',
      uptime: true,
      routes: {
        'GET /api/v1/uptime/monitors': { status: 200, body: MONITORS },
        'GET /api/v1/problems/all?causes=0': {
          status: 200,
          body: { problems: { items: [{}, {}, {}, {}], rows: 3 } },
        },
        'GET /api/v1/alerts/summary': { status: 200, body: { openNow: 4 } },
      },
    });
    expect(topNames(w)).toEqual(['Vitals', 'Uptime', 'Problems', 'Alerts', 'Settings']);
    const href = (id: string) => w.get(`[data-testid="${id}"]`).attributes('href');
    expect(href('nav-all')).toBe('/vitals');
    expect(href('nav-uptime')).toBe('/uptime?scope=all');
    const link = (name: string) => w.findAll('nav a').find((a) => a.text().startsWith(name))!;
    expect(link('Problems').attributes('href')).toBe('/problems?scope=all');
    expect(link('Alerts').attributes('href')).toBe('/alerts?scope=all');
    expect(w.get('[data-testid="nav-all"]').attributes('aria-current')).toBe('page');
    // Uptime's down monitors in red; Problems and Alerts quiet.
    expect(w.get('[data-testid="nav-uptime-down"] [aria-hidden="true"]').text()).toBe('1');
    expect(w.get('[data-testid="nav-uptime-down"]').attributes('data-tone')).toBe('crit');
    expect(link('Problems').get('[data-testid="nav-count"]').attributes('data-tone')).toBe('muted');
    expect(link('Problems').get('[data-testid="nav-count"] [aria-hidden="true"]').text()).toBe('3');
    const alerts = link('Alerts').get('[data-testid="nav-alerts-count"]');
    expect(alerts.get('[aria-hidden="true"]').text()).toBe('4');
    expect(alerts.get('.sr-only').text()).toBe('4 alerts firing');
    expect(alerts.classes()).toContain('text-text-muted');
    // No cluster page and no group here.
    expect(w.find('a[href="/"]').exists()).toBe(false);
    expect(w.find('[data-testid^="nav-group-"]').exists()).toBe(false);
    expect(w.text()).toContain('Clusters and fleets');
    expect(w.findAll('[data-testid="nav-env"]')).toHaveLength(2);
    // Community: "Add a cluster or servers" opens Settings.
    expect(w.get('[data-testid="nav-add"]').attributes('href')).toBe('/settings');
    // The counts are read once each, the org-wide ones.
    const paths = calls.map((c) => c.path);
    expect(paths).toContain('/api/v1/problems/all?causes=0');
    expect(paths).toContain('/api/v1/alerts/summary');
    expect(paths.some((p) => p.includes('/certificates'))).toBe(false);
  });

  it('without the summary (Free, Community): every cluster and fleet in a neutral ring, its kind and size, no counts; a long name is cut, with a tooltip', async () => {
    const { w } = await setup({ clusters: [KIND, LONG], path: '/vitals' });
    const rows = w.findAll('[data-testid="nav-env"]');
    expect(rows.map((r) => r.attributes('data-ring'))).toEqual(['neutral', 'neutral']);
    expect(rows[0]!.get('[data-testid="nav-env-ring"]').classes()).toContain(
      'border-border-strong',
    );
    // The ring holds the kind's logo.
    expect(rows[0]!.find('[data-logo="kubernetes"]').exists()).toBe(true);
    expect(rows[1]!.find('[data-logo="server"]').exists()).toBe(true);
    expect(
      rows.map(
        (r) => r.get('[data-testid="nav-env-name"]').element.nextElementSibling?.textContent,
      ),
    ).toEqual(['Kubernetes, 2 nodes', '4 servers']);
    expect(w.find('[data-testid="nav-env-critical"]').exists()).toBe(false);
    expect(w.find('[data-testid="nav-env-warning"]').exists()).toBe(false);
    expect(w.find('[data-testid="nav-env-healthy"]').exists()).toBe(false);
    // Names never wrap: one line, cut with an ellipsis, the whole name in the tooltip.
    const name = rows[1]!.get('[data-testid="nav-env-name"]');
    expect(name.classes()).toEqual(expect.arrayContaining(['truncate', 'whitespace-nowrap']));
    expect(name.text()).toBe(LONG.name);
    expect(rows[1]!.attributes('title')).toBe(`${LONG.name} · 4 servers`);
    // Each opens its Overview.
    expect(rows[1]!.attributes('href')).toBe(`/?cluster=${LONG.id}`);
  });

  it('monitors and no cluster: only Everything, and the card that says why to add one', async () => {
    const { w } = await setup({
      clusters: [],
      path: '/uptime',
      uptime: true,
      cloud: true,
      routes: { 'GET /api/v1/uptime/monitors': { status: 200, body: MONITORS } },
    });
    expect(topNames(w)).toEqual(['Vitals', 'Uptime', 'Problems', 'Alerts', 'Settings']);
    expect(w.get('[data-testid="nav-uptime"]').attributes('aria-current')).toBe('page');
    const card = w.get('[data-testid="nav-start"]');
    expect(card.text()).toContain('See why, not only when');
    expect(card.text()).toContain(
      'Install the agent on the server or cluster behind your addresses.',
    );
    const add = card.get('[data-testid="nav-start-add"]');
    expect(add.text()).toBe('Add a cluster or servers');
    // Cloud: onboarding, on its Kubernetes choice.
    expect(add.attributes('href')).toBe('/onboarding?kind=kubernetes');
    expect(add.classes()).toEqual(expect.arrayContaining(['bg-primary', 'text-on-primary']));
    expect(w.find('[data-testid="nav-env"]').exists()).toBe(false);
    expect(w.find('[data-testid="nav-add"]').exists()).toBe(false);
    // The switcher says Everything.
    expect(
      w.get('[data-testid="cluster-switcher"] [role="combobox"]').attributes('placeholder'),
    ).toBe('Everything');
  });
});

describe('inside a cluster', () => {
  const COUNTS: Routes = {
    [`GET /api/v1/problems?cluster=${KIND.id}&causes=0`]: {
      status: 200,
      body: { problems: { items: [{}, {}], rows: 2 } },
    },
  };
  function counts() {
    // Applications: 2 with a problem (red); Certificates: 1 expiring (amber); Scheduled jobs:
    // 1 failing (red); Egress: 3 new (amber).
    useApplicationsStore().list = [
      { health: 'critical', cluster: { id: KIND.id } },
      { health: 'warning', cluster: { id: KIND.id } },
      { health: 'healthy', cluster: { id: KIND.id } },
    ] as never;
    const cj = useCertsJobsStore();
    cj.certs = { certificates: [{ status: 'expiring' }, { status: 'ok' }] } as never;
    cj.certsFor = KIND.id;
    cj.jobs = { jobs: [{ state: 'failed' }] } as never;
    cj.jobsFor = KIND.id;
    useEgressStore().newCount = { [KIND.id]: 3 };
  }

  it('Vitals, Overview, Uptime, Problems, Security, Alerts on top; the groups closed, each a disclosure with its count', async () => {
    const { w } = await setup({ uptime: true, routes: COUNTS });
    counts();
    await flushPromises();
    // Security (1.32.0) is a cluster's page: Everything, above, doesn't have it.
    expect(topNames(w)).toEqual([
      'Vitals',
      'Overview',
      'Uptime',
      'Problems',
      'Security',
      'Alerts',
      'Settings',
    ]);
    expect(w.get('[data-testid="nav-uptime"]').attributes('href')).toBe(
      `/uptime?cluster=${KIND.id}`,
    );
    const groups = w.findAll('button[data-testid^="nav-group-"]');
    expect(groups.map((g) => g.text().replace(/\d.*$/, ''))).toEqual([
      'Infrastructure',
      'Checks',
      'Investigate',
    ]);
    for (const g of groups) {
      expect(g.attributes('aria-expanded')).toBe('false');
      const list = document.getElementById(g.attributes('aria-controls')!)!;
      expect(list).not.toBeNull();
      expect(list.style.display).toBe('none');
    }
    // A closed group sums its items' counts: red when one is critical, amber when only warnings.
    const count = (g: string) => groupButton(w, g).find('[data-testid="nav-group-count"]');
    expect(count('infrastructure').get('[aria-hidden="true"]').text()).toBe('2');
    expect(count('infrastructure').attributes('data-tone')).toBe('crit');
    expect(count('infrastructure').classes()).toEqual(
      expect.arrayContaining(['bg-critical/15', 'text-critical-text']),
    );
    expect(count('checks').get('[aria-hidden="true"]').text()).toBe('2');
    expect(count('checks').attributes('data-tone')).toBe('crit');
    expect(count('checks').get('.sr-only').text()).toBe('2 need a look');
    expect(count('investigate').get('[aria-hidden="true"]').text()).toBe('3');
    expect(count('investigate').attributes('data-tone')).toBe('warn');
    expect(count('investigate').classes()).toContain('text-warning-text');

    // Open: the items with their own badges; the sum goes.
    await groupButton(w, 'checks').trigger('click');
    expect(groupButton(w, 'checks').attributes('aria-expanded')).toBe('true');
    expect(count('checks').exists()).toBe(false);
    const list = w.get('#nav-group-checks-items');
    expect(list.isVisible()).toBe(true);
    expect(list.findAll('a').map((a) => a.get('span').text())).toEqual([
      'Certificates',
      'Scheduled jobs',
      'Your metrics',
    ]);
    expect(list.findAll('[data-testid="nav-badge"]').map((b) => b.attributes('data-tone'))).toEqual(
      ['warn', 'crit'],
    );
  });

  it('Security is red with a number while somebody is inside, and says so to a reader', async () => {
    const path = `GET /api/v1/security/count?cluster=${KIND.id}`;
    const { w } = await setup({ routes: { [path]: { status: 200, body: { attacks: 1 } } } });
    const count = w.get('[data-testid="nav-attack"]');
    expect(count.text()).toContain('1');
    expect(count.text()).toContain('a break-in, look now');
    expect(count.element.closest('a')!.getAttribute('href')).toContain('/security');
    // Locked out: the page tells the menu, and the number is gone at once.
    useAttackStore().set(KIND.id, 0);
    await flushPromises();
    expect(w.find('[data-testid="nav-attack"]').exists()).toBe(false);
  });

  it('an answer that comes late changes nothing: another cluster, or the page, was first', async () => {
    setActivePinia(createPinia());
    const menu = useAttackStore();
    const late: ((attacks: number) => void)[] = [];
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((done) =>
          late.push((attacks) =>
            done(
              new Response(JSON.stringify({ attacks }), {
                headers: { 'content-type': 'application/json' },
              }),
            ),
          ),
        ),
    );
    const [first, second] = [menu.load('one'), menu.load('two')];
    late[1]!(0);
    late[0]!(1);
    await Promise.all([first, second]);
    expect([menu.of('one'), menu.of('two')]).toEqual([0, 0]);
    // The page has just seen that they are locked out.
    const third = menu.load('three');
    menu.set('three', 0);
    late[2]!(1);
    await third;
    expect(menu.of('three')).toBe(0);
  });

  it('no attack, or no answer: Security has no number', async () => {
    const path = `GET /api/v1/security/count?cluster=${KIND.id}`;
    for (const route of [{ status: 200, body: { attacks: 0 } }, { status: 500 }]) {
      const { w, calls } = await setup({ routes: { [path]: route } });
      expect(calls.some((c) => c.path.startsWith('/api/v1/security/count'))).toBe(true);
      expect(w.find('[data-testid="nav-attack"]').exists()).toBe(false);
      w.unmount();
    }
  });

  it("opens the current page's group, which stays open; the rest stay as the user left them, per user", async () => {
    const first = await setup({ path: '/what-changed' });
    expect(groupButton(first.w, 'investigate').attributes('aria-expanded')).toBe('true');
    expect(groupButton(first.w, 'infrastructure').attributes('aria-expanded')).toBe('false');
    const current = first.w.get('#nav-group-investigate-items a[aria-current="page"]');
    expect(current.text()).toContain('What changed');
    // The user opens Checks, then leaves for Overview: Investigate and Checks stay open.
    await groupButton(first.w, 'checks').trigger('click');
    await first.router.push('/');
    await flushPromises();
    expect(groupButton(first.w, 'investigate').attributes('aria-expanded')).toBe('true');
    expect(groupButton(first.w, 'checks').attributes('aria-expanded')).toBe('true');
    // The user closes Investigate; it stays closed.
    await groupButton(first.w, 'investigate').trigger('click');
    expect(groupButton(first.w, 'investigate').attributes('aria-expanded')).toBe('false');
    expect(JSON.parse(localStorage.getItem(`watchlog.navGroups.${USER.id}`)!)).toEqual({
      infrastructure: false,
      checks: true,
      investigate: false,
    });
    first.w.unmount();
    mounted = null;

    // The same user, another visit: as they left it.
    const again = await setup({ path: '/' });
    expect(groupButton(again.w, 'checks').attributes('aria-expanded')).toBe('true');
    expect(groupButton(again.w, 'investigate').attributes('aria-expanded')).toBe('false');
    again.w.unmount();
    mounted = null;

    // Another user in this browser: their own, closed at first.
    const other = await setup({ path: '/', user: { ...USER, id: 'someone-else' } });
    expect(groupButton(other.w, 'checks').attributes('aria-expanded')).toBe('false');
  });

  it('the icon-only rail lists every page with its name in the tooltip; no group to open', async () => {
    const { w } = await setup({ path: '/nodes', collapsed: true, uptime: true });
    expect(w.get('[data-testid="sidebar"]').classes()).toContain('w-16');
    expect(w.find('[data-testid^="nav-group-"]').exists()).toBe(false);
    const links = w.findAll('nav a');
    expect(links.every((a) => a.isVisible())).toBe(true);
    // Community: Vitals and Network say "Pro" in their tooltips.
    expect(links.map((a) => a.attributes('title'))).toEqual([
      'Vitals · Pro',
      'Overview',
      'Uptime',
      'Problems',
      'Security',
      'Alerts',
      ...['infrastructure', 'checks', 'investigate'].flatMap((g) =>
        navFor('kubernetes')
          .filter((i) => i.group === g)
          .map((i) => (i.feature === 'network' ? 'Network · Pro' : w.vm.$t(i.titleKey))),
      ),
      'Settings',
    ]);
    expect(w.get('nav a[aria-current="page"]').attributes('title')).toBe('Nodes');
    // In Everything the rail shows each cluster's ring, named in its tooltip.
    useClustersStore().selectEverything();
    await flushPromises();
    const env = w.get('[data-testid="nav-env"]');
    expect(env.attributes('title')).toBe('kind-demo · 2 nodes');
    expect(env.get('[data-testid="nav-env-name"]').element.parentElement!.className).toBe(
      'sr-only',
    );
  });

  it('the phone drawer: 44 px rows and disclosures, and every page a tap or two away', async () => {
    const { w } = await setup({ drawer: true, path: '/', uptime: true });
    expect(w.findAll('nav a').every((a) => a.classes().includes('h-11'))).toBe(true);
    const buttons = w.findAll('button[data-testid^="nav-group-"]');
    expect(buttons.every((b) => b.classes().includes('h-11'))).toBe(true);
    for (const b of buttons) await b.trigger('click');
    const visible = w.findAll('nav a').filter((a) => a.isVisible());
    expect(visible.map((a) => a.get('span').text())).toEqual([
      'Vitals',
      'Overview',
      'Uptime',
      'Problems',
      'Security',
      'Alerts',
      ...['infrastructure', 'checks', 'investigate'].flatMap((g) =>
        navFor('kubernetes')
          .filter((i) => i.group === g)
          .map((i) => w.vm.$t(i.titleKey)),
      ),
      'Settings',
    ]);
  });
});

describe('the switcher', () => {
  async function mountSwitcher(clusters: Cluster[], path: string, uptime = false) {
    mockFetch({ 'GET /api/v1/clusters': { status: 200, body: { clusters } } });
    const plugins = await createPlugins();
    useAuthStore().user = USER;
    useAuthStore().uptime = uptime;
    const router = createRouter({ history: createMemoryHistory(), routes });
    const store = useClustersStore();
    installClusterGuard(router, () => store);
    await router.push(path);
    const w = mount(ClusterSwitcher, {
      props: { collapsed: false },
      attachTo: document.body,
      global: { plugins: [router, plugins.i18n, plugins.pinia] },
    });
    mounted = w;
    await flushPromises();
    return { w, router, store };
  }

  it('Everything opens Vitals; a cluster opens its Overview and leaves Everything', async () => {
    const { w, router, store } = await mountSwitcher([KIND, LONG], '/');
    expect(store.everything).toBe(false);
    await chooseOption(w, 'cluster-switcher', 'Everything');
    expect(store.everything).toBe(true);
    expect(router.currentRoute.value.name).toBe('all-clusters');
    expect(w.get('[role="combobox"]').attributes('placeholder')).toBe('Everything');
    await chooseOption(w, 'cluster-switcher', LONG.name);
    expect(store.everything).toBe(false);
    expect(router.currentRoute.value).toMatchObject({
      name: 'overview',
      query: { cluster: LONG.id },
    });
  });

  it('from a shared page in Everything, a cluster opens its Overview; without a cluster only Everything is offered', async () => {
    const first = await mountSwitcher([KIND, LONG], '/problems?scope=all');
    expect(first.store.everything).toBe(true);
    await chooseOption(first.w, 'cluster-switcher', KIND.name);
    expect(first.router.currentRoute.value).toMatchObject({
      name: 'overview',
      query: { cluster: KIND.id },
    });
    first.w.unmount();
    mounted = null;
    document.body.innerHTML = '';

    const none = await mountSwitcher([], '/uptime', true);
    expect(none.store.everything).toBe(true);
    // Only Everything, with its second line (two lines keep it 44 px tall on a tablet).
    expect(await optionsOf(none.w, 'cluster-switcher')).toEqual([
      'EverythingAll your clusters and fleets',
    ]);
  });
});

describe('the words', () => {
  it("a closed group's count: the sum, red when one is critical, amber for warnings, else quiet", () => {
    expect(groupCount([null, { n: 0, tone: 'crit' }])).toBeNull();
    expect(
      groupCount([
        { n: 2, tone: 'muted' },
        { n: 1, tone: 'warn' },
      ]),
    ).toEqual({
      n: 3,
      tone: 'warn',
    });
    expect(groupCount([{ n: 1, tone: 'warn' }, null, { n: 4, tone: 'crit' }])).toEqual({
      n: 5,
      tone: 'crit',
    });
    expect(groupCount([{ n: 2, tone: 'muted' }])).toEqual({ n: 2, tone: 'muted' });
  });

  it('the rows: a waiting cluster is neutral, a silent server says how many report', () => {
    const tr = (k: string, v?: Record<string, unknown>) => `${k}${v ? JSON.stringify(v) : ''}`;
    const row = {
      id: 'a',
      name: 'a',
      kind: 'server',
      status: 'waiting',
      hosts: 2,
      reporting: { live: 1, total: 2 },
      problems: { critical: 0, warning: 0 },
    } as never;
    const [r] = envRows([row], [], tr);
    expect(r).toMatchObject({
      ring: 'neutral',
      sub: 'allClusters.reportingOf{"live":1,"total":2}',
    });
  });
});
