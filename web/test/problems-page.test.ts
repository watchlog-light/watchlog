// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page (ADR-334): a list in groups by what to do first, and the picked problem's
// card beside it: when, the cause and how sure it is, one chart, whether it happened before and
// what to do. The picked row is in the address; under 1024 px the card is its own view; what
// was solved is the last group (Pro); an egress question is answered in its card, with an Undo;
// and with nothing broken the page says so. A fixed clock and generated data.
import type { Causes, Cluster, ClusterProblems } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import type { ProblemsItem } from '@/lib/problem-groups';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import ProblemsPage from '@/views/ProblemsPage.vue';
import { USER } from './fetch-mock';
import { createPlugins } from './helpers';
import { problemItem } from './problem-fixture';
import kubeDep from './fixtures/causes/kube-dependency-down.json';

const NOW = Date.UTC(2026, 11, 25, 12);
const MIN = 60_000;
const ago = (minutes: number) => new Date(NOW - minutes * MIN).toISOString();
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
const rule = (key: string) => ({ id: '01a1c74f-028f-74f2-8692-f1b4c3e65d00', key, name: key });
const item = (id: string, over: Partial<ProblemsItem>) =>
  problemItem({ id: `alert:${id}`, alertId: id, row: `alert:${id}`, ...over });

const pod = {
  kind: 'pod',
  ref: 'shop/payments-1',
  name: 'payments-1',
  platform: 'kubernetes',
  workload: 'payments',
  workloadKind: 'Deployment',
};
const oomHeadline = {
  code: 'oom_limit',
  facts: { name: 'payments-1', limitBytes: 268435456, n: 3 },
};
const oom = item('oom', {
  about: { name: 'payments', where: 'shop', id: null, type: null },
  rule: rule('k8s.container.oomkilled'),
  labels: {
    namespace: 'shop',
    workload: 'payments',
    workload_kind: 'Deployment',
    container: 'app',
  },
  since: ago(17),
  causeState: 'likely',
  causeHeadline: oomHeadline,
  likelyCause: {
    rule: 'oom_limit',
    code: 'oom_limit',
    facts: {},
    since: null,
    headline: oomHeadline,
    subject: 'pod:shop/payments-1',
  },
  causeChain: [
    { object: pod, code: 'oom_killed_restarts', facts: { container: 'app' }, at: ago(17) },
  ],
  causeChecked: 4,
} as never);
const oomTwin = { ...oom, id: 'alert:oom2', alertId: 'oom2', title: 'payments restarts' };
const lead = item('lead', {
  about: { name: 'checkout', where: 'shop', id: null, type: null },
  rule: rule('k8s.deployment.unavailable'),
  labels: { namespace: 'shop', workload: 'checkout', workload_kind: 'Deployment' },
  facts: { ready: 0, desired: 2 },
  since: ago(180),
  causeState: 'possible',
  possibleCauses: [
    { rule: 'cpu_throttled', code: 'cpu_throttled', facts: {}, since: null, where: null },
  ],
  causeChecked: 5,
} as never);
const none = item('none', {
  kind: 'service',
  about: { name: 'mail.service', where: 'web-01', id: null, type: null },
  rule: rule('server.unit.failed'),
  labels: { node: 'web-01', unit: 'mail.service' },
  since: ago(60 * 24 * 8),
  causeState: 'none',
  causeHeadline: { code: 'none_found', facts: { name: 'mail.service', n: 6, found: 0 } },
  causeChecked: 6,
} as never);
const question = item('ask', {
  class: 'question',
  kind: 'container',
  about: { name: 'prober', where: 'watchlog', id: null, type: null },
  rule: rule('egress.raw_ip'),
  labels: {
    node: 'web-01',
    compose_project: 'watchlog',
    compose_service: 'prober',
    destination: '8.8.8.0/24',
    port: '443',
  },
  facts: { destination: '8.8.8.0/24', port: 443, connections: 20 },
  since: ago(60 * 24 * 4),
});
const question2 = {
  ...question,
  id: 'alert:ask2',
  alertId: 'ask2',
  labels: { ...question.labels, destination: '9.9.9.0/24' },
  facts: { destination: '9.9.9.0/24', port: 443, connections: 20 },
};

const answer = (c: Cluster | null, items: ProblemsItem[]) => {
  const rows = new Set(items.map((p) => p.row)).size;
  const body = {
    problems: {
      items,
      rows,
      questions: new Set(items.filter((p) => p.class === 'question').map((p) => p.row)).size,
      critical: 0,
      warning: 0,
      types: [],
      silenced: 0,
      oldestSince: null,
    },
  };
  return (c
    ? { cluster: { id: c.id, name: c.name, kind: c.kind }, ...body }
    : { clusters: [KIND, FLEET], ...body }) as unknown as ClusterProblems;
};

const solvedCause = {
  key: 'oom_limit|importer|',
  rule: 'oom_limit',
  code: 'oom_limit',
  facts: {},
  headline: { code: 'oom_limit', facts: { name: 'importer', limitBytes: 268435456, n: 2 } },
  subject: 'workload:shop/Deployment/importer',
  name: 'importer',
  count: 707,
  days: Array.from({ length: 30 }, (_, i) => (i % 3 ? 1 : 0)),
  lastAt: ago(98),
  solvedAt: ago(90),
  open: false,
  clusterId: KIND.id,
  alertId: 'gone',
  openAlertIds: [],
  labels: { namespace: 'shop', workload: 'importer', workload_kind: 'Deployment' },
  ruleKey: 'k8s.container.oomkilled',
};
const openCause = {
  ...solvedCause,
  key: 'oom_limit|payments|',
  name: 'payments',
  count: 1415,
  open: true,
  solvedAt: null,
  lastAt: ago(17),
  alertId: 'oom',
  openAlertIds: ['oom', 'oom2'],
};
const pro = {
  status: 200,
  body: { access: 'pro', days: 30, recurring: 2, causes: [openCause, solvedCause] },
};

type Answer = { status: number; body?: unknown };
type Handler = (call: { method: string; url: URL; body: never }) => Answer | undefined;
let charts: Record<string, unknown> = {};

/** The page over a server that answers `items` (or what `handle` says), at `path`. */
async function page(
  c: Cluster | null,
  items: ProblemsItem[] | (() => ProblemsItem[]),
  {
    path = '/problems',
    handle,
    history,
    viewer = false,
  }: { path?: string; handle?: Handler; history?: Answer; viewer?: boolean } = {},
) {
  const calls: { method: string; path: string; query: URLSearchParams; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const at = url.pathname.replace('/api/v1', '');
      calls.push({ method, path: at, query: url.searchParams, body });
      const list = () => (typeof items === 'function' ? items() : items);
      const res: Answer =
        handle?.({ method, url, body: body as never }) ??
        (at === '/clusters'
          ? { status: 200, body: { clusters: c ? [c] : [KIND, FLEET] } }
          : at === '/problems' || at === '/problems/all'
            ? { status: 200, body: answer(c, list()) }
            : at === '/problems/charts'
              ? {
                  status: 200,
                  body: {
                    charts: Object.fromEntries(
                      url.searchParams
                        .get('ids')!
                        .split(',')
                        .map((id) => [id, charts[id] ?? null]),
                    ),
                  },
                }
              : at === '/cause-history'
                ? (history ?? { status: 404, body: { title: 'Not Found', status: 404 } })
                : at === '/applications'
                  ? { status: 200, body: { applications: [] } }
                  : { status: 404, body: { title: 'Not Found', status: 404 } });
      return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
        status: res.status,
        headers: {
          'content-type': res.status >= 400 ? 'application/problem+json' : 'application/json',
        },
      });
    }),
  );
  const plugins = await createPlugins(path);
  useAuthStore().user = viewer ? { ...USER, role: 'viewer' } : USER;
  if (!c) useClustersStore().selectEverything();
  const w = mount(ProblemsPage, {
    global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  return { w, calls, router: plugins.router };
}
type Page = Awaited<ReturnType<typeof page>>['w'];
const rowsOf = (w: Page) => w.findAll('[data-testid="problem-row"]');
const card = (w: Page) => w.get('[data-testid="problem-card"]');
const text = (w: { text: () => string }) => w.text().replace(/\s+/g, ' ');
const RAW = /problems\.|causes\.|\{\w+\}|undefined|\bnull\b|\[\[/;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  charts = {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.innerHTML = '';
});

describe('the list', () => {
  it('groups by what to do first, one row per cause, and says it in one line', async () => {
    const { w } = await page(
      KIND,
      [question, none, lead, oom, oomTwin].map((p) => (p === oomTwin ? { ...p, row: oom.row } : p)),
    );
    expect(text(w.get('[data-testid="problems-headline"]'))).toBe(
      '4 open. WatchLog knows why for 1. Start with the one that broke in the last hour.',
    );
    expect(
      w
        .findAll('[data-testid="problems-group"]')
        .map((g) => [
          g.attributes('data-group'),
          g.get('h3').text(),
          g.findAll('[data-testid="problem-row-title"]').map((x) => x.text()),
        ]),
    ).toEqual([
      ['hour', 'Broke in the last hour', [expect.stringContaining('payments')]],
      ['today', 'Broke today', [expect.stringContaining('checkout')]],
      ['days', 'Broken for days', [expect.stringContaining('mail.service')]],
      ['question', 'Is this right?', ['prober talks to Google DNS']],
    ]);
    expect(rowsOf(w)[0]!.text()).toContain('2 alerts, one cause');
    // The kind's name is the icon's accessible name.
    expect(rowsOf(w)[2]!.get('[role="img"]').attributes('aria-label')).toMatch(/service/i);
    expect(w.text()).not.toMatch(RAW);
    w.unmount();
  });

  it('Everything: a row names its cluster or fleet', async () => {
    const { w } = await page(
      null,
      [
        { ...oom, clusterId: KIND.id, row: `${KIND.id}:${oom.id}` },
        { ...none, clusterId: FLEET.id, row: `${FLEET.id}:${none.id}` },
      ],
      { path: '/problems?scope=all' },
    );
    const subs = w.findAll('[data-testid="problem-row-sub"]').map((x) => x.text());
    expect(subs[0]).toContain('kind-demo');
    expect(subs[1]).toContain('web-fleet');
    w.unmount();
  });

  it('an error: one line and a retry', async () => {
    let fail = true;
    const { w } = await page(KIND, [oom], {
      handle: ({ url }) =>
        fail && url.pathname.endsWith('/problems')
          ? { status: 500, body: { title: 'x', status: 500 } }
          : undefined,
    });
    expect(w.text()).toContain("Couldn't load the problems.");
    fail = false;
    await w.get('[data-testid="retry"]').trigger('click');
    await flushPromises();
    expect(rowsOf(w)).toHaveLength(1);
    w.unmount();
  });
});

describe('the card', () => {
  it('a likely cause: when, one cause, two tiles, the chart, the history and a command', async () => {
    charts['alert:oom'] = {
      kind: 'line',
      from: NOW / 1000 - 3600,
      to: NOW / 1000,
      metric: 'x',
      unit: 'bytes',
      points: [
        [NOW / 1000 - 3600, 1e8],
        [NOW / 1000 - 1000, 2.6e8],
        [NOW / 1000, 1e8],
      ],
      bad: { op: '>', value: 2.4e8 },
      limit: 2.4e8,
    };
    const { w, calls } = await page(KIND, [oom, { ...oomTwin, row: oom.row }], { history: pro });
    const c = card(w);
    expect(c.attributes('data-state')).toBe('likely');
    expect(text(c.get('[data-testid="problem-when"]'))).toBe(
      'Killed 17 minutes ago· 2 alerts, one cause',
    );
    expect(c.findAll('[data-testid="problem-tiles"] [data-testid="problem-tile"]')).toHaveLength(2);
    expect(c.get('[data-testid="problem-title"]').text()).toContain('payments');
    // One read for every row's chart, and what began within the hour asked by the hour.
    const reads = calls.filter((x) => x.path === '/problems/charts');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.query.get('recent')).toBe('alert:oom');
    expect(c.get('[data-testid="problem-chart"]').attributes('data-chart')).toBe('line');
    expect(text(c.get('[data-testid="problem-history"]'))).toMatch(
      /1,415 times in the last 30 days/,
    );
    expect(c.findAll('[data-testid="problem-history-days"] > span')).toHaveLength(30);
    expect(c.get('[data-testid="problem-command"]').text()).toContain(
      'kubectl set resources deployment/payments -n shop',
    );
    expect(c.find('[data-testid="problem-copy"]').exists()).toBe(true);
    expect(c.find('[data-testid="problem-snooze"]').exists()).toBe(true);
    expect(c.get('[data-testid="problem-link"]').attributes('href')).toBe('/alerts/oom');
    await c.get('[data-testid="problem-ask"]').trigger('click');
    expect(c.get('[data-testid="problem-ask-panel"]').text()).toContain('explain_alert(id: "oom")');
    expect(c.text()).not.toMatch(RAW);
    w.unmount();
  });

  it('says "first time" only of a cause recorded once, open now (ADR-337)', async () => {
    const own = pro.body.causes[0]!;
    const said = async (causes: object[], over: object = {}) => {
      const { w } = await page(KIND, [{ ...oom, ...over }], {
        history: { ...pro, body: { ...pro.body, causes } } as never,
      });
      const line = w.find('[data-testid="problem-history"]');
      const out = line.exists() ? text(line) : null;
      w.unmount();
      return out;
    };
    expect(await said([{ ...own, count: 1 }])).toBe('First time in the last 30 days');
    // Nothing recorded: nothing is known, whenever it began.
    expect(await said([])).toBeNull();
    // A row without an open alert finds the same cause of the same object, over since.
    const alone = { alertId: null };
    const over = { ...own, open: false, openAlertIds: [], alertId: 'older', solvedAt: ago(40) };
    expect(await said([over], alone)).toMatch(/1,415 times in the last 30 days/);
    expect(await said([{ ...over, key: 'oom_limit|other|' }], alone)).toBeNull();
  });

  it('a lead: said to be one, its first tile dashed', async () => {
    const { w } = await page(KIND, [lead]);
    const c = card(w);
    expect(c.attributes('data-state')).toBe('possible');
    expect(c.get('[data-testid="problem-lead"]').text()).toBe('A lead to check, not confirmed.');
    expect(c.get('[data-testid="problem-tile"]').attributes('data-tone')).toBe('lead');
    w.unmount();
  });

  it('no clear cause: says so, and opens what was checked', async () => {
    const { w } = await page(FLEET, [none], {
      handle: ({ url }) =>
        url.pathname.endsWith('/causes')
          ? { status: 200, body: kubeDep as unknown as Causes }
          : undefined,
    });
    const c = card(w);
    expect(text(c.get('[data-testid="problem-none"]'))).toBe(
      'No proven cause. 6 checks, none explains it. See what was checked',
    );
    expect(c.find('[data-testid="problem-tiles"]').exists()).toBe(false);
    await c.get('[data-testid="problem-checks-toggle"]').trigger('click');
    await flushPromises();
    expect(c.get('[data-testid="problem-checks-toggle"]').attributes('aria-expanded')).toBe('true');
    expect(c.findAll('li').length).toBeGreaterThan(2);
    // No data for a chart: no empty box.
    expect(c.find('[data-testid="problem-chart"]').exists()).toBe(false);
    w.unmount();
  });

  const lastError = (line: string | null) => (url: URL) =>
    url.pathname.endsWith('/last-error')
      ? { status: 200, body: { line, readAt: NOW_ISO } }
      : undefined;
  const NOW_ISO = new Date().toISOString();

  it('a crash with a cause: its last error in a box, read when the card opens', async () => {
    const line = lastError('listen EADDRINUSE: address already in use :::8080');
    const { w, calls } = await page(
      FLEET,
      [
        {
          ...none,
          causeState: 'likely',
          causeHeadline: {
            code: 'port_in_use_by',
            facts: { name: 'mail.service', port: 8080, owner: 'nginx.service' },
          },
        } as typeof none,
      ],
      { handle: ({ url }) => line(url) },
    );
    expect(calls.filter((x) => x.path.endsWith('/last-error')).map((x) => x.path)).toEqual([
      `/alerts/${none.alertId}/last-error`,
    ]);
    const c = card(w);
    expect(c.get('[data-testid="problem-title"]').text()).toBe(
      'nginx.service has the port that mail.service needs',
    );
    expect(text(c.get('[data-testid="last-error"]'))).toBe(
      'The last error it wroteRead from its log just now, not storedlisten EADDRINUSE: address already in use :::8080',
    );
    expect(c.find('[data-testid="problem-leads"]').exists()).toBe(false);
    w.unmount();
  });

  it('no readable error line, or logs refused: no box', async () => {
    for (const answer of [
      { status: 200, body: { line: null, readAt: NOW_ISO } },
      { status: 403, body: { status: 403, code: 'logs_off' } },
    ]) {
      const { w } = await page(FLEET, [none], {
        handle: ({ url }) => (url.pathname.endsWith('/last-error') ? answer : undefined),
      });
      expect(card(w).find('[data-testid="last-error"]').exists()).toBe(false);
      w.unmount();
    }
  });

  it('no proven cause: the three best places to look, none of them called a cause', async () => {
    const began = new Date(Date.now() - 9 * 60_000).toISOString();
    const answer = {
      ...(kubeDep as unknown as Causes),
      state: 'none',
      symptomSince: began,
      around: {
        broke: [
          {
            alertId: 'a2',
            title: 'redis keeps restarting',
            name: 'web-01/redis',
            rule: 'Keeps restarting',
            at: new Date(Date.parse(began) - 60_000).toISOString(),
          },
        ],
        change: null,
        hours: 6,
      },
    };
    const line = lastError('unexpected end of JSON input');
    const { w } = await page(FLEET, [none], {
      handle: ({ url }) =>
        line(url) ?? (url.pathname.endsWith('/causes') ? { status: 200, body: answer } : undefined),
    });
    await flushPromises();
    const c = card(w);
    expect(text(c.get('[data-testid="problem-none"]'))).toBe(
      'No proven cause. These are the 3 best places to look. See what was checked',
    );
    const rows = c.findAll('[data-testid="problem-lead-row"]').map((x) => text(x));
    expect(rows[0]).toBe('The last error it wroteunexpected end of JSON input');
    expect(rows[1]).toMatch(
      /^What broke at the same timeredis keeps restarting, at .*\d\d:\d\d, 1 minute before$/,
    );
    expect(rows[2]).toBe('The last change before itNone seen in the last 6 hours');
    // The line is in its row, not in a box as well.
    expect(c.find('[data-testid="last-error"]').exists()).toBe(false);
    w.unmount();
  });

  it('a viewer sees no Snooze', async () => {
    const { w } = await page(KIND, [oom], { viewer: true });
    expect(card(w).find('[data-testid="problem-snooze"]').exists()).toBe(false);
    w.unmount();
  });
});

describe('picking a row', () => {
  it('opens its card in place and keeps it in the address; a link opens it', async () => {
    const { w, router } = await page(KIND, [oom, none]);
    expect(card(w).attributes('data-row')).toBe('alert:oom');
    await rowsOf(w)[1]!.trigger('click');
    await flushPromises();
    expect(card(w).attributes('data-row')).toBe('alert:none');
    expect(router.currentRoute.value.query.problem).toBe('alert:none');
    expect(rowsOf(w)[1]!.attributes('aria-current')).toBe('true');
    w.unmount();
    const again = await page(KIND, [oom, none], { path: '/problems?problem=alert:none' });
    expect(card(again.w).attributes('data-row')).toBe('alert:none');
    again.w.unmount();
  });

  it('under 1024 px the list is the page, and a card is its own view with a way back', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('1023'),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { w } = await page(KIND, [oom, none]);
    expect(w.find('[data-testid="problem-card"]').exists()).toBe(false);
    await rowsOf(w)[1]!.trigger('click');
    await flushPromises();
    expect(card(w).attributes('data-row')).toBe('alert:none');
    expect(w.find('[data-testid="problems-list"]').exists()).toBe(false);
    await w.get('[data-testid="problems-back"]').trigger('click');
    await flushPromises();
    expect(rowsOf(w)).toHaveLength(2);
    expect(w.find('[data-testid="problem-card"]').exists()).toBe(false);
    w.unmount();
  });
});

describe('solved, last 30 days', () => {
  it('Pro: closed, then every cause that is over; its row opens the same card', async () => {
    const { w } = await page(KIND, [oom], { history: pro });
    const group = w.get('[data-testid="problems-solved"]');
    expect(group.get('h3').text()).toBe('Solved, last 30 days');
    const toggle = group.get('[data-testid="problems-solved-toggle"]');
    expect(toggle.text()).toBe('Show 1');
    expect(group.find('[data-testid="problem-row"]').exists()).toBe(false);
    await toggle.trigger('click');
    const row = group.get('[data-testid="problem-row"]');
    expect(text(row.get('[data-testid="problem-row-sub"]'))).toMatch(/^Solved .+ · 707 times$/);
    await row.trigger('click');
    await flushPromises();
    const c = card(w);
    expect(c.attributes('data-state')).toBe('solved');
    expect(text(c.get('[data-testid="problem-when"]'))).toMatch(
      /^Solved at \d\d:\d\d, after 8 minutes$/,
    );
    expect(c.find('[data-testid="problem-snooze"]').exists()).toBe(false);
    expect(c.get('[data-testid="problem-open-alert"]').attributes('href')).toContain(
      '/alerts/gone',
    );
    expect(c.text()).not.toMatch(RAW);
    w.unmount();
  });

  it.each([
    ['Cloud Free', { status: 200, body: { access: 'locked', days: 30, recurring: 3 } }, true],
    ['Community', { status: 404, body: { title: 'x', status: 404 } }, false],
  ])('%s: the gate in one line, in the group and in the card', async (_n, history, upgrade) => {
    const { w } = await page(KIND, [oom], { history });
    expect(w.get('[data-testid="problems-solved-locked"]').text()).toContain(
      'Pro lists what was solved',
    );
    const line = card(w).get('[data-testid="problem-history"]');
    expect(line.attributes('data-state')).toBe('locked');
    expect(line.find('[data-testid="problem-history-upgrade"]').exists()).toBe(upgrade);
    w.unmount();
  });
});

describe('questions and the quiet page', () => {
  it('nothing broken: says so, with the question under it; yes marks it expected, and Undo takes it back', async () => {
    let items = [question, { ...question2, row: question.row }];
    let n = 0;
    const { w, calls } = await page(FLEET, () => items, {
      handle: ({ method, url }) => {
        if (method === 'POST' && url.pathname.endsWith('/egress/expected')) {
          items = [];
          return {
            status: 201,
            body: { expectation: { id: `e${++n}` }, updated: false, alertResolved: true },
          };
        }
        if (method === 'DELETE') {
          items = [question];
          return { status: 204 };
        }
        return undefined;
      },
    });
    expect(w.get('[data-testid="problems-quiet"]').text()).toContain('Nothing is broken right now');
    expect(w.get('[data-testid="problems-headline"]').text()).toBe(
      'Nothing open. One question for you.',
    );
    const ask = w.get('[data-testid="question-card"]');
    expect(ask.get('[data-testid="question-title"]').text()).toBe(
      'prober talks to Google DNS and Quad9 directly',
    );
    expect(ask.findAll('[data-testid="question-tiles"] [data-testid="problem-tile"]')).toHaveLength(
      3,
    );
    expect(ask.get('[data-testid="question-no"]').attributes('href')).toContain('service=prober');
    await ask.get('[data-testid="question-yes"]').trigger('click');
    await flushPromises();
    await flushPromises();
    const posts = calls.filter((x) => x.method === 'POST');
    expect(posts.map((x) => x.body)).toEqual([
      expect.objectContaining({
        cluster: FLEET.id,
        pattern: '8.8.8.0/24',
        port: 443,
        alertId: 'ask',
      }),
      expect.objectContaining({
        cluster: FLEET.id,
        pattern: '9.9.9.0/24',
        port: 443,
        alertId: 'ask2',
      }),
    ]);
    const done = w.get('[data-testid="question-answered"]');
    expect(done.text()).toContain("You won't be asked about these 2 again.");
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false);
    await done.get('[data-testid="question-undo"]').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls.filter((x) => x.method === 'DELETE').map((x) => x.path)).toEqual([
      '/egress/expected/e1',
      '/egress/expected/e2',
    ]);
    expect(w.find('[data-testid="question-answered"]').exists()).toBe(false);
    expect(w.find('[data-testid="question-card"]').exists()).toBe(true);
    w.unmount();
  });

  it('a large upload fires for expected destinations too: yes silences it for its source', async () => {
    const large = {
      ...question,
      rule: rule('egress.large_upload_new'),
      facts: { ...question.facts, sentBytes: 3e9 },
    };
    const { w, calls } = await page(FLEET, [large], {
      handle: ({ method, url }) =>
        method === 'POST' && url.pathname.endsWith('/silences')
          ? { status: 201, body: { id: 's1' } }
          : method === 'DELETE'
            ? { status: 204 }
            : undefined,
    });
    expect(w.get('[data-testid="question-title"]').text()).toBe(
      'prober sends a lot of data to Google DNS',
    );
    await w.get('[data-testid="question-yes"]').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls.find((x) => x.method === 'POST')).toMatchObject({
      path: '/silences',
      body: { durationMinutes: 1440, matchers: { compose_service: 'prober', cluster: FLEET.id } },
    });
    expect(w.get('[data-testid="question-answered"]').text()).toContain('about this for a day');
    // Gone at once, though the server still lists it until its alert closes.
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false);
    await w.get('[data-testid="question-undo"]').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls.filter((x) => x.method === 'DELETE').map((x) => x.path)).toEqual(['/silences/s1']);
    expect(w.find('[data-testid="question-card"]').exists()).toBe(true);
    w.unmount();
  });

  it('two alerts about one destination: marked once', async () => {
    const twin = {
      ...question,
      id: 'alert:n',
      alertId: 'n',
      row: question.row,
      rule: rule('egress.new_destination'),
    };
    const { w, calls } = await page(FLEET, [question, twin], {
      handle: ({ method }) =>
        method === 'POST' ? { status: 201, body: { expectation: { id: 'e1' } } } : undefined,
    });
    await w.get('[data-testid="question-yes"]').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls.filter((x) => x.method === 'POST')).toHaveLength(1);
    expect(w.get('[data-testid="question-answered"]').text()).toContain('about this again');
    w.unmount();
  });

  it('nothing at all: only that', async () => {
    const { w } = await page(KIND, []);
    expect(w.get('[data-testid="problems-headline"]').text()).toBe('Nothing open.');
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false);
    expect(w.find('[data-testid="problem-card"]').exists()).toBe(false);
    w.unmount();
  });
});

describe('the sidebar: Problems with its open count', () => {
  it('counts rows, read without causes', async () => {
    const { w, calls } = await page(KIND, [oom, { ...oomTwin, row: oom.row }, question]);
    w.unmount();
    const plugins = await createPlugins();
    useAuthStore().user = USER;
    const side = mount(AppSidebar, {
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    await flushPromises();
    await flushPromises();
    const link = side.findAll('nav a').find((a) => a.text().startsWith('Problems'))!;
    expect(link.get('[data-testid="nav-count"] .sr-only').text()).toBe('2 open problems');
    expect(calls.some((x) => x.path === '/problems' && x.query.get('causes') === '0')).toBe(true);
    side.unmount();
  });
});
