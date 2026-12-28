// SPDX-License-Identifier: AGPL-3.0-only
// The alert "Sign of a break-in" (ADR-352) wherever alerts are shown: it says what was found in
// the Security page's words, leads there, guesses no cause, draws no chart, and never says that
// it reminds. A name in it is somebody else's text: never markup.
import { flushPromises, mount } from '@vue/test-utils';
import type { Alert, AlertRule } from '@watchlog/api-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AlertItem from '@/components/alerts/AlertItem.vue';
import RuleSentence from '@/components/alerts/RuleSentence.vue';
import ProblemCard from '@/components/problems/ProblemCard.vue';
import { createAppI18n } from '@/i18n';
import { alertTarget, ruleGroup } from '@/lib/alerts';
import { problemLink } from '@/lib/overview';
import { problemFix } from '@/lib/problem-fix';
import { problemRows } from '@/lib/problem-groups';
import { problemWords, type Speak } from '@/lib/problem-words';
import { useAuthStore } from '@/stores/auth';
import AlertDetailPage from '@/views/AlertDetailPage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';
import { problemItem } from './problem-fixture';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const { global: i18n } = createAppI18n();
const s: Speak = {
  t: (key, values, plural) =>
    plural === undefined ? i18n.t(key, values ?? {}) : i18n.t(key, values ?? {}, plural),
  has: (key) => i18n.te(key),
};
const RULE = {
  id: '01a19300-0000-7000-8000-0000000000aa',
  key: 'security.break_in',
  name: 'Sign of a break-in',
};
const CLUSTER = {
  id: '01a191b8-ae9d-7373-a09d-8df29bc1a804',
  name: 'production',
  kind: 'server' as const,
};
const TITLE = 'A login worked after many wrong ones';
const WHY =
  'deploy on web-1. From 203.0.113.41, 28 Dec at 03:12 UTC, after 2,140 wrong passwords. Is it yours?';
const EVIL = '<img src=x onerror=alert(1)>';
const alert = (over: Partial<Alert> = {}): Alert =>
  ({
    id: '01a19300-0000-7000-8000-000000000011',
    state: 'firing',
    severity: 'critical',
    rule: RULE,
    cluster: CLUSTER,
    labels: { node: 'web-1' },
    summary: null,
    pods: [],
    podCount: 0,
    startedAt: '2026-12-28T03:12:00.000Z',
    firedAt: '2026-12-28T03:12:00.000Z',
    resolvedAt: null,
    silenced: false,
    flapping: false,
    held: false,
    title: TITLE,
    why: WHY,
    deliveries: [],
    quietSince: null,
    messagesSent: 1,
    messageChannels: ['email'],
    expectable: false,
    members: [],
    memberCount: 0,
    reminder: 'repeat',
    renotifySeconds: 900,
    ...over,
  }) as unknown as Alert;
const problem = (why = WHY) =>
  problemItem({
    kind: 'node',
    about: { name: 'web-1', where: null, id: null, type: null },
    rule: RULE,
    labels: { node: 'web-1' },
    title: TITLE,
    why,
  });

async function show(component: object, props: Record<string, unknown>, path = '/alerts') {
  const { pinia, router, i18n: words } = await createPlugins(path);
  useAuthStore().user = { ...USER, role: 'owner' };
  const w = mount(component, {
    attachTo: document.body,
    props,
    global: {
      plugins: [router, words, pinia],
      stubs: { TimeSeriesChart: true, AlertChart: true },
    },
  });
  await flushPromises();
  await flushPromises();
  return w;
}

describe('a sign of a break-in', () => {
  it('in Problems: what was found, one step, and the way to the Security page', () => {
    const p = problem();
    const w = problemWords(s, p, Date.UTC(2026, 11, 28, 3, 20), false);
    expect([w.title, w.line]).toEqual([TITLE, WHY]);
    const fix = problemFix(s, p, w)!;
    expect(fix.title).toBe('See every sign, and what helps');
    expect(fix.command ?? null).toBeNull();
    expect(problemLink(p)).toMatchObject({ name: 'security' });
  });

  it('its card says "Open Security", and a name in it stays text', async () => {
    mockFetch({});
    const [row] = problemRows([problem(`${EVIL} on web-1. Is it yours?`)], Date.now());
    const w = await show(ProblemCard, { row, clusterId: CLUSTER.id }, '/problems');
    expect(w.text()).toContain('Open Security');
    expect(w.text()).toContain(EVIL);
    expect(w.find('img').exists()).toBe(false);
  });

  it('in the list of alerts: it tells what is new, and promises no reminder', async () => {
    mockFetch({});
    const w = await show(AlertItem, { alert: alert(), canManage: true, clusters: [] });
    expect(w.text()).toContain(TITLE);
    expect(w.get('[data-testid="critical-repeat"]').text()).toBe(
      'Tells you again only when something new is found',
    );
    expect(alertTarget(alert())).toEqual({ name: 'security', query: { cluster: CLUSTER.id } });
  });

  it('on its own page: every sign on its line, the way to Security, no guess and no chart', async () => {
    const two = `${TITLE}. ${WHY}\nA new job runs what it downloads. ${EVIL} on web-1.`;
    const one = alert({ title: '2 signs of a break-in', why: two } as Partial<Alert>);
    const { calls } = mockFetch({
      [`GET /api/v1/alerts/${one.id}`]: {
        status: 200,
        body: { alert: one, notifications: [], gaps: [], history: [] },
      },
    });
    const w = await show(AlertDetailPage, {}, `/alerts/${one.id}`);
    expect(w.text()).toContain('2 signs of a break-in');
    expect(w.text()).toContain(EVIL);
    expect(w.find('img').exists()).toBe(false);
    expect(w.get('[data-testid="alert-open-security"]').attributes('href')).toBe(
      `/security?cluster=${CLUSTER.id}`,
    );
    expect(calls.filter((c) => c.path.includes('/causes')).map((c) => c.path)).toEqual([]);
    expect(w.findComponent({ name: 'AlertChart' }).exists()).toBe(false);
  });

  it('its rule stands in its own group, with its sentence', async () => {
    const rule = { ruleKey: RULE.key, name: RULE.name, severity: 'critical' } as AlertRule;
    expect(ruleGroup(rule)).toBe('security');
    const w = await show(RuleSentence, { rule });
    expect(w.text()).toContain('A server or node shows a sign of a break-in');
  });
});
