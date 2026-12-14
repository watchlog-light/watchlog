// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page (1.12.0, ADR-278; rows since 1.13, ADR-286): every open problem of a
// Kubernetes cluster or a Server fleet with its probable cause, in three groups (knows why,
// leads to check, no clear cause), one row per cause: the sentence, the chain as two chips,
// the alert and the cluster, the whole row a link; lighter rows for leads; the calm empty state; the
// sidebar's quiet count; and "Has this happened before?" (ADR-279) as Pro sees it, as Cloud
// Free sees it (a count, never the rows) and as Community sees it (one quiet line).
import type { Causes, Cluster, ClusterProblems, OverviewProblem } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import CauseHistory from '@/components/problems/CauseHistory.vue';
import { problemChain } from '@/lib/cause-chain';
import { say } from '@/lib/causes';
import { stepIcon } from '@/lib/cause-chain';
import {
  causeChips,
  causeKey,
  groupProblems,
  leadSentence,
  mergeProblems,
  problemsHeadline,
  rowSentence,
  ruleIcon,
  sameCauseAlerts,
  shortName,
  timelineDots,
  withWorkloads,
} from '@/lib/problems';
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
  it('Kubernetes: the headline in one line, the bar, then one row per cause in each group', async () => {
    const { w, calls } = await page(KIND, [likely, possible, none, later]);
    // One read with causes on opening, not two.
    expect(calls.filter((c) => c.path === `/api/v1/problems?cluster=${KIND.id}`)).toHaveLength(1);
    // Four broken, one known: one line, the second part green (1.13, ADR-286).
    const h = w.get('[data-testid="problems-headline"]');
    expect(h.text()).toBe('4 things are broken. WatchLog knows why for 1.');
    expect(h.findAll('span').map((s) => s.classes())).toEqual([['text-text'], ['text-link']]);
    // The bar's parts grow by their counts, likely in green; the legend says them in words.
    const parts = w.findAll('[data-testid="problems-bar"] > span');
    expect(parts.map((p) => [p.attributes('data-group'), p.attributes('style')])).toEqual([
      ['likely', expect.stringContaining('flex-grow: 1')],
      ['possible', expect.stringContaining('flex-grow: 1')],
      ['none', expect.stringContaining('flex-grow: 2')],
    ]);
    expect(parts[0]!.classes()).toContain('bg-primary');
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
    // Knows why: the whole row is the link; the sentence; "X because Y"; the alert and cluster.
    const row = groups[0]!.get('[data-testid="problem-row"]');
    const link = row.get('[data-testid="problem-link"]');
    expect(link.element.tagName).toBe('A');
    expect(link.attributes('href')).toBe(`/alerts/${likely.alertId}`);
    expect(row.findAll('a')).toHaveLength(1);
    expect(row.get('[data-testid="problem-sentence"]').text()).toBe(
      'web fails because api was scaled to 0: nothing answers its calls.',
    );
    expect(row.get('[data-testid="problem-chip-symptom"]').text()).toBe(
      'causes-e2e/web → causes-e2e/api',
    );
    expect(row.get('[data-testid="problem-chips"]').text()).toContain('because');
    expect(row.get('[data-testid="problem-chip-root"]').text()).toBe('api scaled 1 → 0');
    expect(row.find('[data-testid="problem-merged"]').exists()).toBe(false);
    expect(row.text()).toContain('web cannot reach api');
    expect(row.text()).toContain('kind-demo');
    // No circles of a chain in a row any more, and no blue (ADR-286).
    expect(row.find('[data-testid="cause-chain"]').exists()).toBe(false);
    expect(w.html()).not.toMatch(/bg-info|text-info/);
    // Leads: a lighter row, the first lead's own sentence, "possibly" where it would start.
    const lead = groups[1]!.get('[data-testid="problem-row"]');
    expect(lead.attributes('data-group')).toBe('possible');
    expect(lead.get('[data-testid="problem-sentence"]').text()).toBe(
      'checkout is throttled 100% of the time at its 100m CPU limit',
    );
    // The sentence already names checkout: the right says which alert, and the other lead.
    expect(lead.get('[data-testid="problem-meta"]').text()).toMatch(
      /^checkout is slow · 1 more lead\s*·\s*kind-demo$/,
    );
    // No clear cause: the title, how many checks found nothing; the object's page when no alert.
    const quiet = groups[2]!.findAll('[data-testid="problem-row"]');
    expect(quiet[0]!.get('[data-testid="problem-sentence"]').text()).toBe(
      'payments keeps crashing',
    );
    expect(quiet[0]!.text()).toContain('6 checks, none explains it');
    expect(quiet[0]!.get('[data-testid="problem-link"]').attributes('href')).toBe(
      '/pods/shop/payments-1',
    );
    // Not worked out: the title stands in for the sentence.
    expect(quiet[1]!.get('[data-testid="problem-sentence"]').text()).toBe('api is slow');
    expect(w.text()).not.toMatch(/problems\.|causes\.|\{\w+\}|undefined|null/);
    w.unmount();
  });

  it('the same cause on the same workload is one row: "2 alerts, one cause", the newest opens', async () => {
    const pod = (name: string) => ({
      kind: 'pod' as const,
      ref: `shop/${name}`,
      name,
      platform: 'kubernetes' as const,
      workload: 'legacy-importer',
    });
    const crash = (id: string, podName: string, since: string): OverviewProblem => ({
      ...base,
      id,
      type: 'crashloop',
      title: 'legacy-importer is crash-looping',
      alertId: `alert-${id}`,
      since,
      causeState: 'likely',
      likelyCause: {
        rule: 'crash_exit',
        code: 'crash_exit',
        facts: { name: podName, exitCode: 1, n: 11 },
        since,
        headline: { code: 'crash_exit_every', facts: { name: podName, exitCode: 1, everyS: 315 } },
        subject: `alert:alert-${id}`,
      },
      causeHeadline: {
        code: 'crash_exit_every',
        facts: { name: podName, exitCode: 1, everyS: 315 },
      },
      causeChain: [
        {
          object: pod(podName),
          source: 'kubernetes',
          code: 'restarts_backoff',
          facts: { n: 11 },
          at: null,
          since,
          next: 'because',
        },
        {
          object: pod(podName),
          source: 'kubernetes',
          code: 'exit_code_every',
          facts: { container: 'importer', exitCode: 1, reason: 'Error', everyS: 315 },
          at: since,
          since: null,
          next: null,
        },
      ] as unknown as OverviewProblem['causeChain'],
      causeAbout: {
        kind: 'alert',
        ref: `alert-${id}`,
        name: 'Pod CrashLoopBackOff',
        platform: 'kubernetes',
      },
      causeChecked: 5,
    });
    const older = crash('a', 'legacy-importer-76c4c5486b-9xjxq', '2026-12-11T08:00:00Z');
    const newer = crash('b', 'legacy-importer-76c4c5486b-k2p4w', '2026-12-11T09:30:00Z');
    const { w } = await page(KIND, [older, likely, newer]);
    const rows = w.findAll('[data-testid="problem-row"]');
    expect(rows).toHaveLength(2);
    const merged = rows[0]!;
    // The workload, not the pod with its hash, in the sentence and the chip; the full name in the title.
    expect(merged.get('[data-testid="problem-sentence"]').text()).toBe(
      'legacy-importer exits with code 1 about every 5 min.',
    );
    const chip = merged.get('[data-testid="problem-chip-symptom"]');
    expect(chip.text()).toBe('legacy-importer');
    expect(chip.attributes('title')).toBe('Full name: legacy-importer-76c4c5486b-k2p4w');
    expect(merged.get('[data-testid="problem-chip-root"]').text()).toBe('exits with code 1');
    expect(merged.get('[data-testid="problem-merged"]').text()).toBe('2 alerts, one cause');
    // The newest opens.
    expect(merged.get('[data-testid="problem-link"]').attributes('href')).toBe('/alerts/alert-b');
    // The headline still counts problems.
    expect(w.get('[data-testid="problems-headline"]').text()).toContain('3 things are broken.');
    w.unmount();
  });

  it('leads: the first three, then "Show N more", which shows the rest', async () => {
    const leads = Array.from({ length: 5 }, (_, i) => ({
      ...possible,
      id: `p${i}`,
      alertId: `pa${i}`,
      causeAbout: { ...possible.causeAbout!, ref: `shop/Deployment/c${i}`, name: `c${i}` },
    }));
    const { w } = await page(KIND, leads);
    const group = () => w.get('[data-group="possible"][data-testid="problems-group"]');
    expect(group().findAll('[data-testid="problem-row"]')).toHaveLength(3);
    const more = group().get('[data-testid="problems-more"]');
    expect(more.text()).toBe('Show 2 more');
    expect(more.attributes('aria-expanded')).toBe('false');
    await more.trigger('click');
    expect(group().findAll('[data-testid="problem-row"]')).toHaveLength(5);
    expect(group().get('[data-testid="problems-more"]').text()).toBe('Show fewer');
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
    // "invoices.service because its last change".
    expect(rows[0]!.get('[data-testid="problem-chip-symptom"]').text()).toBe('invoices.service');
    expect(rows[0]!.get('[data-testid="problem-chip-root"]').text()).toBe('its last change');
    expect(rows[1]!.text()).toContain('web-fleet');
    expect(rows[1]!.text()).toContain('5 checks, none explains it');
    // The container opens its own page.
    expect(rows[2]!.get('[data-testid="problem-link"]').attributes('href')).toBe(
      '/containers/docker-01/worker-1',
    );
    expect(rows[2]!.get('[data-testid="problem-sentence"]').text()).toBe('worker-1 was OOM-killed');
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
          // A pod's cause: the row is its workload's, the headline still names the pod.
          {
            key: 'oom_limit|payments-worker|',
            rule: 'oom_limit',
            code: 'oom_limit',
            facts: { limitBytes: 268435456 },
            headline: {
              code: 'oom_limit_restarts',
              facts: { n: 2, name: 'payments-worker-5db46d547d-wmdc7', limitBytes: 268435456 },
            },
            subject: 'alert:01a273cc-23e5-775d-af78-a8584c688db9',
            name: 'payments-worker',
            count: 2,
            lastAt: at(2),
            times: [at(5), at(2)],
            open: true,
          },
        ],
      },
    });
    expect(w.get('[data-testid="cause-history"]').attributes('data-state')).toBe('pro');
    const rows = w.findAll('[data-testid="cause-history-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.attributes('data-rule')).toBe('oom_limit');
    // In the Problems rows' words (ADR-287): the cause's sentence, a pod by its workload.
    expect(rows[0]!.get('[data-testid="cause-history-sentence"]').text()).toBe(
      'shop-worker-1 was OOM-killed when it reached its 256 MiB memory limit.',
    );
    expect(rows[1]!.get('[data-testid="cause-history-sentence"]').text()).toBe(
      'payments-worker is OOM-killed when it reaches its 256 MiB memory limit; it restarted 2 times in the last hour.',
    );
    expect(rows[1]!.text()).not.toContain('5db46d547d');
    expect(rows[1]!.get('[data-testid="cause-history-count"]').text()).toContain('open now');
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

describe('the sidebar: Problems with its open count', () => {
  it('on top after Overview (1.15.0), the count read without causes', async () => {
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
    const links = w.findAll('nav a');
    const link = links.find((a) => a.text().startsWith('Problems'))!;
    expect(links.indexOf(link)).toBe(2);
    expect(link.attributes('href')).toBe(`/problems?cluster=${KIND.id}`);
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

  it('one row per cause: the same rule, subject and start merge; a pod counts as its workload', () => {
    const pod = (name: string, workload?: string) => ({
      kind: 'pod' as const,
      ref: `shop/${name}`,
      name,
      platform: 'kubernetes' as const,
      ...(workload ? { workload } : {}),
    });
    const step = (o: ReturnType<typeof pod>, code: string) => ({
      object: o,
      source: 'kubernetes',
      code,
      facts: { container: 'w', limitBytes: 268435456, n: 2 },
      at: null,
      since: null,
      next: null,
    });
    const oom = (id: string, p: ReturnType<typeof pod>, since: string): OverviewProblem => ({
      ...base,
      id,
      alertId: id,
      since,
      causeState: 'likely',
      likelyCause: { ...likely.likelyCause!, rule: 'oom_limit', code: 'oom_limit' },
      causeChain: [step(p, 'oom_killed_restarts')] as unknown as OverviewProblem['causeChain'],
    });
    const a = oom('a', pod('pw-5db46d547d-wmdc7', 'payments-worker'), '2026-12-11T08:00:00Z');
    const b = oom('b', pod('pw-5db46d547d-x9k2p', 'payments-worker'), '2026-12-11T09:00:00Z');
    const other = oom('c', pod('audit-56649c75fc-vb85z', 'audit'), '2026-12-11T09:30:00Z');
    expect(causeKey(a)).toBe(causeKey(b));
    expect(causeKey(a)).not.toBe(causeKey(other));
    // Without its workload a pod is only itself.
    expect(causeKey(oom('d', pod('pw-1'), ''))).not.toBe(causeKey(oom('e', pod('pw-2'), '')));
    // No clear cause never merges: nothing shared to say.
    expect(causeKey(none)).toBeNull();
    const rows = mergeProblems([a, other, b]);
    expect(rows.map((r) => [r.problem.id, r.others.map((o) => o.id)])).toEqual([
      ['b', ['a']],
      ['c', []],
    ]);
    // The alert page's "Same cause: also firing".
    expect(sameCauseAlerts([a, other, b], 'a').map((p) => p.id)).toEqual(['b']);
    expect(sameCauseAlerts([a, other, b], 'c')).toEqual([]);
    // Chips: the workload, and "out of memory at 256 MiB" where the root is the symptom itself.
    const chips = causeChips(a, stepIcon)!;
    expect(chips.symptom).toBe('payments-worker');
    expect(chips.symptomTitle).toBe('pw-5db46d547d-wmdc7');
    expect(chips.root.key).toBe('causes.chip.self.memory');
    expect(chips.root.values.limit).toBe('256 MiB');
    expect(shortName(pod('x-1', 'x'))).toBe('x');
    expect(shortName({ kind: 'workload', name: 'shop/api' })).toBe('shop/api');
  });

  it('sentences name the workload, never the pod with its hash', () => {
    const p = {
      causeChain: [
        {
          object: {
            kind: 'pod',
            ref: 'shop/legacy-importer-76c4c5486b-9xjxq',
            name: 'legacy-importer-76c4c5486b-9xjxq',
            platform: 'kubernetes',
            workload: 'legacy-importer',
          },
        },
      ],
      causeHeadline: {
        code: 'crash_exit_every',
        facts: { name: 'legacy-importer-76c4c5486b-9xjxq', exitCode: 1, everyS: 315 },
      },
    } as unknown as OverviewProblem;
    expect(rowSentence(p)!.values.name).toBe('legacy-importer');
    expect(
      withWorkloads({ key: 'k', values: { name: 'a-1', n: 2 } }, new Map([['a-1', 'a']])).values,
    ).toEqual({ name: 'a', n: 2 });
    // A lead names the workload too, from where it starts.
    const lead = {
      causeState: 'possible',
      possibleCauses: [
        {
          rule: 'job_failed',
          code: 'job_failed',
          facts: {},
          since: null,
          where: {
            code: 'job_pod_failed',
            facts: { exitCode: 137, reason: 'OOMKilled', n: 1 },
            name: 'report-builder-29953870-jp47c',
            kind: 'pod',
            workload: 'report-builder',
          },
        },
      ],
    } as unknown as OverviewProblem;
    expect(leadSentence(lead)!.about).toBe('report-builder');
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
