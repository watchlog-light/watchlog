// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page (1.12.0, ADR-278): every open problem of a Kubernetes cluster or a Server
// fleet with its probable cause, in three groups (knows why, leads to check, no clear cause),
// each row a small chain of circles and the cause's sentence; the calm empty state; the
// sidebar's quiet count; and "Has this happened before?" (ADR-279) as Pro sees it, as Cloud
// Free sees it (a count, never the rows) and as Community sees it (one quiet line).
import type { Causes, Cluster, ClusterProblems, OverviewProblem } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import CauseHistory from '@/components/problems/CauseHistory.vue';
import ProblemRow from '@/components/problems/ProblemRow.vue';
import { problemChain } from '@/lib/cause-chain';
import { say } from '@/lib/causes';
import { groupProblems, problemsHeadline, ruleIcon, timelineDots } from '@/lib/problems';
import { useAuthStore } from '@/stores/auth';
import ProblemsPage from '@/views/ProblemsPage.vue';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';
import kubeDep from './fixtures/causes/kube-dependency-down.json';

const dep = kubeDep as unknown as Causes;

const cluster = (id: string, name: string, kind: Cluster['kind']): Cluster => ({
  id,
  name,
  kind,
  status: 'active',
  nodeCount: 1,
  agentVersion: 'dev',
  firstSeenAt: null,
  lastSeenAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ingestFailure: null,
  updateAvailable: false,
});
const KIND = cluster('01a191fb-b18c-75a0-be51-47fcaa9eadde', 'kind-demo', 'kubernetes');
const FLEET = cluster('01a18f2a-22a8-7457-94af-5a66bca41e97', 'web-fleet', 'server');

const base: OverviewProblem = {
  id: 'p',
  source: 'alert',
  severity: 'critical',
  type: 'connections',
  title: 'web cannot reach api',
  why: null,
  since: '2026-12-11T09:00:00Z',
  alertId: '01a1c74f-028f-74f2-8692-f1b4c3e65d7e',
  object: { kind: 'Pod', namespace: 'causes-e2e', name: 'web-6f7d' },
  related: 0,
};

const likely: OverviewProblem = {
  ...base,
  id: 'likely',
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
const possible: OverviewProblem = {
  ...base,
  id: 'possible',
  severity: 'warning',
  type: 'other',
  title: 'checkout is slow',
  alertId: '01a1c74f-028f-74f2-8692-f1b4c3e65d7f',
  causeState: 'possible',
  causeHeadline: { code: 'possible', facts: { name: 'checkout', n: 2 } },
  causeAbout: {
    kind: 'workload',
    ref: 'shop/Deployment/checkout',
    name: 'checkout',
    platform: 'kubernetes',
  },
  causeChecked: 6,
  possibleCauses: [
    {
      rule: 'cpu_throttled',
      code: 'cpu_throttled',
      facts: { pct: 35 },
      since: null,
      where: {
        code: 'cpu_throttled',
        facts: { container: 'checkout', pct: 100, limitCores: 0.1 },
        name: 'checkout',
        kind: 'container',
      },
    },
    {
      rule: 'node_or_host',
      code: 'node_or_host',
      facts: {},
      since: null,
      where: { code: 'node_cordoned', facts: { node: 'worker-3' }, name: 'worker-3', kind: 'node' },
    },
  ],
};
const none: OverviewProblem = {
  ...base,
  id: 'none',
  type: 'crashloop',
  title: 'payments keeps crashing',
  alertId: null,
  source: 'object',
  object: { kind: 'Pod', namespace: 'shop', name: 'payments-1' },
  causeState: 'none',
  causeHeadline: { code: 'none_no_changes', facts: { name: 'payments', n: 6, minutes: 60 } },
  causeAbout: {
    kind: 'pod',
    ref: 'shop/payments-1',
    name: 'shop/payments-1',
    platform: 'kubernetes',
  },
  causeChecked: 6,
};
const later: OverviewProblem = { ...base, id: 'later', title: 'api is slow', alertId: 'a9' };

const answer = (c: Cluster, items: OverviewProblem[]): ClusterProblems => ({
  cluster: { id: c.id, name: c.name, kind: c.kind === 'server' ? 'server' : 'kubernetes' },
  problems: {
    items,
    critical: items.filter((p) => p.severity === 'critical').length,
    warning: items.filter((p) => p.severity === 'warning').length,
    types: [],
    silenced: 0,
    oldestSince: items[0]?.since ?? null,
  },
});

const NOT_FOUND = { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404 } };

async function page(c: Cluster, items: OverviewProblem[], extra: Routes = {}) {
  const { calls } = mockFetch({
    'GET /api/v1/clusters': { status: 200, body: { clusters: [c] } },
    [`GET /api/v1/problems?cluster=${c.id}`]: { status: 200, body: answer(c, items) },
    [`GET /api/v1/cause-history?cluster=${c.id}`]: NOT_FOUND,
    ...extra,
  });
  const plugins = await createPlugins('/problems');
  const w = mount(ProblemsPage, {
    global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    attachTo: document.body,
  });
  await flushPromises();
  return { w, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('the Problems page', () => {
  it('Kubernetes: the headline, the three-part bar, then the groups in order, each row a chain and a sentence', async () => {
    const { w, calls } = await page(KIND, [likely, possible, none, later]);
    // One read with causes on opening, not two.
    expect(calls.filter((c) => c.path === `/api/v1/problems?cluster=${KIND.id}`)).toHaveLength(1);
    // Four broken, one known: the second line says for how many WatchLog knows why.
    const h = w.get('[data-testid="problems-headline"]');
    expect(h.findAll('span').map((s) => s.text())).toEqual([
      '4 things are broken.',
      'WatchLog knows why for 1.',
    ]);
    // The bar's parts grow by their counts; the legend says them in words.
    const parts = w.findAll('[data-testid="problems-bar"] > span');
    expect(parts.map((p) => [p.attributes('data-group'), p.attributes('style')])).toEqual([
      ['likely', expect.stringContaining('flex-grow: 1')],
      ['possible', expect.stringContaining('flex-grow: 1')],
      ['none', expect.stringContaining('flex-grow: 2')],
    ]);
    expect(w.findAll('[data-testid="problems-legend"] li').map((l) => l.text())).toEqual([
      '1 likely cause',
      '1 leads to check',
      '2 no clear cause',
    ]);
    // A problem whose cause wasn't worked out in time goes with no clear cause.
    const groups = w.findAll('[data-testid="problems-group"]');
    expect(groups.map((g) => [g.attributes('data-group'), g.get('h3').text()])).toEqual([
      ['likely', 'Knows why'],
      ['possible', 'Leads to check'],
      ['none', 'No clear cause'],
    ]);
    expect(groups.map((g) => g.findAll('[data-testid="problem-row"]').length)).toEqual([1, 1, 2]);
    // Knows why: the chain's circles, the sentence as the row's link to the alert.
    const row = groups[0]!.get('[data-testid="problem-row"]');
    expect(
      row.findAll('[data-testid="cause-chain"] > li').map((l) => l.attributes('data-tone')),
    ).toEqual(['symptom', 'middle', 'root']);
    const link = row.get('[data-testid="problem-sentence"]');
    expect(link.text()).toBe('web fails because api was scaled to 0: nothing answers its calls.');
    expect(link.attributes('href')).toBe(`/alerts/${likely.alertId}`);
    expect(row.text()).toContain('web cannot reach api');
    expect(row.text()).toContain('kind-demo');
    // Leads: the symptom and both possible causes, side by side.
    const lead = groups[1]!.get('[data-testid="problem-row"]');
    expect(
      lead.findAll('[data-testid="cause-chain"] > li').map((l) => l.attributes('data-tone')),
    ).toEqual(['symptom', 'possible', 'possible']);
    expect(
      lead.findAll('[data-testid="cause-circle"]').map((c) => c.attributes('data-icon')),
    ).toEqual(['workload', 'cpu', 'node']);
    expect(lead.get('[data-testid="problem-sentence"]').text()).toBe(
      'Nothing proves one cause for checkout. These 2 could explain it.',
    );
    // No clear cause: the symptom and the checks circle; the object's page when no alert.
    const quiet = groups[2]!.findAll('[data-testid="problem-row"]');
    expect(quiet[0]!.get('[data-tone="checks"]').text()).toContain('6 checks');
    expect(quiet[0]!.get('[data-testid="problem-sentence"]').attributes('href')).toBe(
      '/pods/shop/payments-1',
    );
    // Not worked out: the title stands in for the sentence, and the chain is the symptom alone.
    expect(quiet[1]!.get('[data-testid="problem-sentence"]').text()).toBe('api is slow');
    expect(quiet[1]!.findAll('[data-testid="cause-circle"]')).toHaveLength(1);
    expect(w.text()).not.toMatch(/problems\.|causes\.|\{\w+\}|undefined|null/);
    w.unmount();
  });

  it('a group with nothing in it is hidden, and so is its part of the bar', async () => {
    const { w } = await page(KIND, [likely, { ...likely, id: 'l2' }]);
    expect(
      w.findAll('[data-testid="problems-group"]').map((g) => g.attributes('data-group')),
    ).toEqual(['likely']);
    expect(w.findAll('[data-testid="problems-bar"] > span')).toHaveLength(1);
    expect(w.get('[data-testid="problems-headline"]').text()).toContain(
      'WatchLog knows why for all 2.',
    );
    w.unmount();
  });

  it('nothing broken: a calm empty state, no headline, no groups', async () => {
    const { w } = await page(KIND, []);
    const empty = w.get('[data-testid="problems-empty"]');
    expect(empty.text()).toContain('Nothing is broken.');
    expect(empty.text()).toContain('When something breaks in kind-demo, it shows here with why.');
    expect(w.find('[data-testid="problems-headline"]').exists()).toBe(false);
    expect(w.find('[data-testid="problems-group"]').exists()).toBe(false);
    w.unmount();
  });

  it('a Server fleet: a systemd service, a process group and a container, each with its cause', async () => {
    const svc: OverviewProblem = {
      ...base,
      id: 'svc',
      type: 'other',
      title: 'invoices.service failed',
      alertId: 'b1',
      object: { kind: 'Service', namespace: 'web-01', name: 'invoices.service' },
      causeState: 'likely',
      likelyCause: { ...likely.likelyCause!, rule: 'bad_change', code: 'bad_change' },
      causeHeadline: { code: 'bad_change_crash', facts: { name: 'invoices.service', exitCode: 1 } },
      causeChain: [
        {
          object: {
            kind: 'compose_service',
            ref: 'web-01/invoices.service',
            name: 'invoices.service',
            platform: 'server',
          },
          source: 'docker',
          code: 'exit_code_docker',
          facts: { name: 'invoices.service', code: 1 },
          at: null,
          since: '2026-12-11T09:01:00Z',
          next: 'because',
        },
        {
          object: { kind: 'change', ref: 'c1', name: 'invoices.service', platform: 'server' },
          source: 'change',
          code: 'executable_changed',
          facts: { name: 'invoices.service' },
          at: '2026-12-11T09:00:00Z',
          since: null,
          next: null,
        },
      ] as unknown as OverviewProblem['causeChain'],
      causeAbout: {
        kind: 'compose_service',
        ref: 'web-01/invoices.service',
        name: 'invoices.service',
        platform: 'server',
      },
      causeChecked: 5,
    };
    const group: OverviewProblem = {
      ...none,
      id: 'pm2',
      type: 'other',
      title: 'pm2 api is restarting',
      alertId: 'b2',
      object: { kind: 'ProcessGroup', namespace: 'web-02', name: 'pm2:api' },
      causeHeadline: { code: 'none_no_changes', facts: { name: 'pm2:api', n: 5, minutes: 60 } },
      causeAbout: { kind: 'workload', ref: 'web-02/pm2:api', name: 'pm2:api', platform: 'server' },
      causeChecked: 5,
    };
    const container: OverviewProblem = {
      ...none,
      id: 'ctr',
      type: 'oom',
      title: 'worker-1 was OOM-killed',
      alertId: null,
      object: { kind: 'Container', namespace: 'docker-01', name: 'worker-1' },
      causeState: undefined,
      causeHeadline: undefined,
      causeAbout: undefined,
      causeChecked: undefined,
    };
    const { w } = await page(FLEET, [svc, group, container]);
    expect(w.get('[data-testid="problems-headline"]').text()).toContain('3 things are broken.');
    const rows = w.findAll('[data-testid="problem-row"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.get('[data-testid="problem-sentence"]').text()).toBe(
      'invoices.service fails since its last change: the new version exits with code 1.',
    );
    expect(
      rows[0]!.findAll('[data-testid="cause-circle"]').map((c) => c.attributes('data-icon')),
    ).toEqual(['restart', 'release']);
    expect(rows[1]!.text()).toContain('web-fleet');
    // The container opens its own page.
    expect(rows[2]!.get('[data-testid="problem-sentence"]').attributes('href')).toBe(
      '/containers/docker-01/worker-1',
    );
    expect(rows[2]!.get('[data-testid="cause-circle"]').attributes('data-icon')).toBe('memory');
    w.unmount();
  });

  it('a Server fleet with nothing broken says "on" the fleet', async () => {
    const { w } = await page(FLEET, []);
    expect(w.get('[data-testid="problems-empty"]').text()).toContain(
      'When something breaks on web-fleet, it shows here with why.',
    );
    w.unmount();
  });

  it('an error: one line and a retry, never a blank page', async () => {
    const { w } = await page(KIND, [], {
      [`GET /api/v1/problems?cluster=${KIND.id}`]: [
        { status: 500, body: { type: 'about:blank', title: 'Error', status: 500 } },
        { status: 200, body: answer(KIND, [likely]) },
      ],
    });
    expect(w.text()).toContain("Couldn't load the problems.");
    await w.get('[data-testid="retry"]').trigger('click');
    await flushPromises();
    expect(w.findAll('[data-testid="problem-row"]')).toHaveLength(1);
    w.unmount();
  });
});

describe('Has this happened before? (Pro, ADR-279)', () => {
  const HISTORY = `GET /api/v1/cause-history?cluster=${KIND.id}`;
  async function history(route: { status: number; body?: unknown }) {
    mockFetch({ [HISTORY]: route });
    const plugins = await createPlugins();
    const w = mount(CauseHistory, {
      props: { clusterId: KIND.id },
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    await flushPromises();
    return w;
  }
  const day = 86_400_000;
  const at = (d: number) => new Date(Date.now() - d * day).toISOString();

  it('Pro: one row per cause that came back, how often, when last, a dot per time on 30 days', async () => {
    const w = await history({
      status: 200,
      body: {
        access: 'pro',
        days: 30,
        recurring: 1,
        causes: [
          {
            key: 'oom_limit|shop-worker-1|',
            rule: 'oom_limit',
            code: 'oom_limit',
            facts: { limit: '256 MiB' },
            headline: {
              code: 'oom_limit_last',
              facts: { name: 'shop-worker-1', limit: '256 MiB' },
            },
            subject: 'container:docker-01/shop-worker-1',
            name: 'shop-worker-1',
            count: 3,
            lastAt: at(1),
            times: [at(20), at(9), at(1)],
            open: false,
          },
        ],
      },
    });
    expect(w.get('[data-testid="cause-history"]').attributes('data-state')).toBe('pro');
    const rows = w.findAll('[data-testid="cause-history-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.attributes('data-rule')).toBe('oom_limit');
    expect(rows[0]!.text()).toContain('shop-worker-1 · OOM-killed at its 256 MiB memory limit');
    expect(rows[0]!.get('[data-testid="cause-history-count"]').text()).toMatch(
      /^3 times in the last 30 days · last at .+$/,
    );
    const line = rows[0]!.get('[data-testid="cause-history-line"]');
    expect(line.attributes('aria-label')).toBe('Came back 3 times in 30 days');
    expect(line.findAll('span[style]')).toHaveLength(3);
    expect(w.find('[data-testid="cause-history-locked"]').exists()).toBe(false);
  });

  it('Pro with nothing recurring: says so, quietly', async () => {
    const w = await history({
      status: 200,
      body: { access: 'pro', days: 30, recurring: 0, causes: [] },
    });
    expect(w.get('[data-testid="cause-history-none"]').text()).toBe(
      'No cause came back in the last 30 days.',
    );
  });

  it('Cloud Free: the count only, placeholder rows under the blur, Upgrade to Pro and Compare plans', async () => {
    const w = await history({ status: 200, body: { access: 'locked', days: 30, recurring: 3 } });
    expect(w.get('[data-testid="cause-history"]').attributes('data-state')).toBe('locked');
    expect(w.find('[data-testid="cause-history-row"]').exists()).toBe(false);
    const locked = w.get('[data-testid="cause-history-locked"]');
    // The placeholder rows are hidden from screen readers and carry no words.
    const ghost = locked.get('ul');
    expect(ghost.attributes('aria-hidden')).toBe('true');
    expect(ghost.text()).toBe('');
    expect(locked.text()).toContain('See which causes keep coming back');
    expect(w.get('[data-testid="cause-history-teaser-count"]').text()).toBe(
      '3 causes came back in the last 30 days.',
    );
    expect(w.get('[data-testid="cause-history-upgrade"]').attributes('href')).toBe(
      '/settings?tab=billing',
    );
    expect(w.get('[data-testid="cause-history-compare"]').attributes('href')).toBe(
      'https://watchlog.io/pricing/',
    );
    expect(w.text()).toContain('Pro');
  });

  it('Cloud Free with nothing recurring: the teaser stays quiet about it', async () => {
    const w = await history({ status: 200, body: { access: 'locked', days: 30, recurring: 0 } });
    expect(w.get('[data-testid="cause-history-teaser-count"]').text()).toBe(
      'No cause came back in the last 30 days.',
    );
  });

  it.each([404, 403])('Community (%s): one quiet line, no blur and no buttons', async (status) => {
    const w = await history({ status, body: { type: 'about:blank', title: 'x', status } });
    expect(w.get('[data-testid="cause-history"]').attributes('data-state')).toBe('community');
    expect(w.text()).toContain('Which causes keep coming back is part of Pro.');
    expect(w.find('[data-testid="cause-history-locked"]').exists()).toBe(false);
    expect(w.find('[data-testid="cause-history-upgrade"]').exists()).toBe(false);
  });
});

describe('a problem row', () => {
  it('compact (Needs attention width): no cluster name, the sentence still the link', async () => {
    const plugins = await createPlugins();
    const w = mount(ProblemRow, {
      props: { problem: likely, clusterId: KIND.id, clusterName: 'kind-demo', compact: true },
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    expect(w.text()).not.toContain('kind-demo');
    expect(w.get('[data-testid="problem-sentence"]').attributes('href')).toBe(
      `/alerts/${likely.alertId}`,
    );
    // The only link is the sentence: the small chain has no "Open" links of its own.
    expect(w.findAll('a')).toHaveLength(1);
  });
});

describe('the sidebar: Problems with its open count', () => {
  it('first in Investigate, the count read without causes', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: [KIND] } },
      [`GET /api/v1/problems?cluster=${KIND.id}&causes=0`]: {
        status: 200,
        body: answer(KIND, [later, { ...later, id: 'x' }, { ...later, id: 'y' }]),
      },
    });
    const plugins = await createPlugins();
    useAuthStore().user = USER;
    const w = mount(AppSidebar, {
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    await flushPromises();
    const link = w.findAll('nav a').find((a) => a.text().startsWith('Problems'))!;
    expect(link.attributes('href')).toContain('/problems');
    const count = link.get('[data-testid="nav-count"]');
    expect(count.text()).toContain('3');
    expect(count.get('.sr-only').text()).toBe('3 open problems');
    expect(calls.some((c) => c.path === `/api/v1/problems?cluster=${KIND.id}&causes=0`)).toBe(true);
    w.unmount();
  });
});

describe('the lib', () => {
  const t = (k: string, v?: Record<string, unknown>) => `${k}${v ? JSON.stringify(v) : ''}`;

  it('groups and the headline', () => {
    const g = groupProblems([likely, possible, none, later]);
    expect([g.likely.length, g.possible.length, g.none.length]).toEqual([1, 1, 2]);
    expect(problemsHeadline({ likely: 0, possible: 1, none: 1 }).map((l) => l.key)).toEqual([
      'problems.headline.broken',
      'problems.headline.knowsNone',
    ]);
    expect(problemsHeadline({ likely: 2, possible: 0, none: 0 })[1]!.key).toBe(
      'problems.headline.knowsAll',
    );
  });

  it('problemChain: likely from its steps, possible side by side, none with its checks, else the symptom', () => {
    const f = (iso: string) => iso;
    expect(problemChain(likely, f).nodes.map((n) => n.tone)).toEqual(['symptom', 'middle', 'root']);
    expect(problemChain(possible, f).links.map((l) => l.kind)).toEqual(['possible', 'none']);
    const n = problemChain(none, f);
    expect(n.nodes.map((x) => x.icon)).toEqual(['restart', 'checks']);
    expect(say(t, n.nodes[1]!.name as never)).toBe('causes.chain.checks{"n":6}');
    expect(problemChain(later, f).nodes).toHaveLength(1);
  });

  it('ruleIcon and the 30-day line', () => {
    expect(ruleIcon('oom_limit')).toBe('memory');
    expect(ruleIcon('dependency_down')).toBe('connection');
    expect(ruleIcon('something_new')).toBe('alert');
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(
      timelineDots(['2026-11-11T12:00:00Z', '2026-11-26T12:00:00Z', '2026-12-11T12:00:00Z'], now),
    ).toEqual([0, 0.5, 1]);
    // Out of range clamps to the ends; a bad time is left out.
    expect(timelineDots(['2026-10-01T00:00:00Z', 'nope'], now)).toEqual([0]);
  });
});
