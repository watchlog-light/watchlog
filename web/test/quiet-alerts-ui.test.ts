// SPDX-License-Identifier: AGPL-3.0-only
// Quiet alerts in the web: the four tiles, quiet rows, the Expected dialog on servers and
// Kubernetes, ?expected=1 and m= on the alert's page, and the no-channel banner's Not now.
import { flushPromises, mount } from '@vue/test-utils';
import type { Alert, AlertList, Cluster } from '@watchlog/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExpectedDialog from '@/components/alerts/ExpectedDialog.vue';
import FiringView from '@/components/alerts/FiringView.vue';
import NoChannelBanner from '@/components/alerts/NoChannelBanner.vue';
import { type AlertsSummary, type QuietAlert, resetOpened } from '@/lib/quiet-alerts';
import { useAuthStore } from '@/stores/auth';
import AlertDetailPage from '@/views/AlertDetailPage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

beforeEach(() => {
  localStorage.clear();
  resetOpened();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const FLEET = { id: '01a191b8-ae9d-7373-a09d-8df29bc1a804', name: 'acme-fleet', kind: 'server' };
const KUBE = { id: '01a191b8-ae9d-7373-a09d-8df29bc1a805', name: 'acme-prod', kind: 'kubernetes' };
const ID = '01a19300-0000-7000-8000-000000000011';
const M = '01a19300-0000-7000-8000-0000000000ff';

const members = (n: number, l: (i: number) => Record<string, string>) =>
  Array.from({ length: n }, (_, i) => ({ labels: l(i + 1), connections: 74 }));

const SERVER_ALERT: QuietAlert = {
  id: ID,
  state: 'firing',
  severity: 'warning',
  rule: { id: '01a19300-0000-7000-8000-0000000000aa', key: 'egress.raw_ip', name: 'Raw IP egress' },
  cluster: FLEET,
  labels: { node: 'web-01', destination: '203.0.113.0/24', port: '80' },
  summary: null,
  pods: [],
  podCount: 0,
  startedAt: '2026-11-19T14:02:00.000Z',
  firedAt: '2026-11-19T14:02:00.000Z',
  resolvedAt: null,
  silenced: false,
  flapping: false,
  held: false,
  title: '11 process groups on web-01 connect to 203.0.113.0/24:80 by IP address',
  why: 'about 74 connections in 10 min from each · no DNS name behind it',
  deliveries: [],
  quietSince: '2026-12-03T10:00:00.000Z',
  messagesSent: 2,
  messageChannels: ['email', 'telegram'],
  expectable: true,
  members: members(11, (i) => ({ node: 'web-01', group: `worker-${i}` })),
  memberCount: 11,
  reminder: 'once',
  renotifySeconds: 86_400,
} as unknown as QuietAlert;

const KUBE_ALERT: QuietAlert = {
  ...SERVER_ALERT,
  cluster: KUBE,
  labels: { namespace: 'shop', destination: '203.0.113.0/24', port: '80' },
  title: '4 workloads in namespace shop connect to 203.0.113.0/24:80 by IP address',
  members: members(4, (i) => ({
    namespace: 'shop',
    workload: `api-${i}`,
    workload_kind: 'Deployment',
  })),
  memberCount: 4,
};

const SUMMARY: AlertsSummary = {
  openNow: 3,
  critical: 1,
  warning: 2,
  quiet: 2,
  messagesSent7d: 5,
  channelTypes: ['email', 'telegram'],
  openedFromMessage7d: 2,
  channels: 2,
};

async function mountIt(component: object, path: string, props: Record<string, unknown> = {}) {
  const plugins = await createPlugins(path);
  useAuthStore().user = { ...USER, role: 'owner' };
  const wrapper = mount(component, {
    attachTo: document.body,
    props,
    global: {
      plugins: [plugins.router, plugins.i18n, plugins.pinia],
      stubs: { TimeSeriesChart: true, AlertChart: true },
    },
  });
  await flushPromises();
  return wrapper;
}

describe('Firing: the four tiles and a quiet row', () => {
  it('Server fleet: tiles from /alerts/summary, merged members, Quiet since, messages sent', async () => {
    mockFetch({});
    const list = {
      alerts: [SERVER_ALERT],
      counts: { firing: 3, pending: 0, silenced: 0, critical: 1, warning: 2, held: 0, quiet: 2 },
      nextCursor: null,
    } as unknown as AlertList;
    const w = await mountIt(FiringView, '/alerts', {
      list,
      clusters: [FLEET] as unknown as Cluster[],
      canManage: true,
      summary: SUMMARY,
    });
    expect(w.get('[data-testid="tile-open"]').text()).toBe('3');
    expect(w.get('[data-testid="alert-summary"]').text()).toContain('1 critical · 2 warnings');
    expect(w.get('[data-testid="tile-quiet"]').text()).toBe('2');
    expect(w.get('[data-testid="tile-sent"]').text()).toBe('5');
    expect(w.get('[data-testid="alert-summary"]').text()).toContain('to Email and Telegram');
    expect(w.get('[data-testid="tile-opened"]').text()).toBe('2 of 5');
    expect(w.get('[data-testid="alert-where"]').text()).toBe(
      'Server web-01 · worker-1, worker-2 and 9 more',
    );
    expect(w.get('[data-testid="quiet-mark"]').text()).toBe(
      'Quiet since 3 Dec: in the weekly summary',
    );
    expect(w.get('[data-testid="messages-sent"]').text()).toBe('2 messages sent · Email, Telegram');
    expect(w.get('[data-testid="quiet-footer"]').text()).toMatch(/^A warning sends its first/);
    expect(w.find('[data-testid="mark-expected"]').exists()).toBe(true);
  });

  it('a critical row says it reminds every 4 hours', async () => {
    mockFetch({});
    const crit = {
      ...SERVER_ALERT,
      severity: 'critical',
      quietSince: null,
      expectable: false,
      reminder: 'repeat',
      renotifySeconds: 14_400,
    } as unknown as Alert;
    const w = await mountIt(FiringView, '/alerts', {
      list: {
        alerts: [crit],
        counts: { firing: 1, pending: 0, silenced: 0, critical: 1, warning: 0, held: 0 },
        nextCursor: null,
      },
      clusters: [FLEET],
      canManage: true,
      summary: SUMMARY,
    });
    expect(w.get('[data-testid="critical-repeat"]').text()).toBe(
      'Critical: reminds every 4 hours until it resolves',
    );
    expect(w.find('[data-testid="mark-expected"]').exists()).toBe(false);
  });
});

describe('the Expected dialog', () => {
  async function open(alert: QuietAlert) {
    const { calls } = mockFetch({
      'POST /api/v1/egress/expected': { status: 201, body: { id: 'e1' } },
    });
    const w = await mountIt(ExpectedDialog, '/alerts', { alert, open: true });
    return { w, calls };
  }
  const text = () => document.body.textContent ?? '';
  const click = (sel: string) => (document.querySelector(sel) as HTMLElement).click();

  it('Server: these process groups, everything on the server, the whole fleet', async () => {
    const { calls } = await open(SERVER_ALERT);
    expect(text()).toContain('These 11 process groups');
    expect(text()).toContain('worker-1 to worker-11 on this server');
    expect(text()).toContain('Everything on web-01');
    expect(text()).toContain('The whole fleet');
    expect(text()).toContain('every server in acme-fleet');
    (document.querySelector('[data-testid="expected-why"]') as HTMLInputElement).value =
      'Our clients connect by address';
    document
      .querySelector('[data-testid="expected-why"]')!
      .dispatchEvent(new Event('input', { bubbles: true }));
    click('[data-testid="expected-scope-node"] input');
    await flushPromises();
    click('[data-testid="expected-submit"]');
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({
      cluster: FLEET.id,
      pattern: '203.0.113.0/24',
      port: 80,
      scope: { node: 'web-01' },
      comment: 'Our clients connect by address',
      alertId: ID,
    });
  });

  it('Kubernetes: these workloads, the namespace, the whole cluster; sources on "these"', async () => {
    const { calls } = await open(KUBE_ALERT);
    expect(text()).toContain('These workloads');
    expect(text()).toContain('The namespace');
    expect(text()).toContain('The whole cluster');
    click('[data-testid="expected-submit"]');
    await flushPromises();
    const body = calls.find((c) => c.method === 'POST')!.body as Record<string, unknown>;
    expect(body.alertId).toBe(ID);
    expect((body.sources as unknown[]).length).toBe(4);
    expect((body.sources as Record<string, string>[])[0]).toEqual({
      namespace: 'shop',
      workload: 'api-1',
      workloadKind: 'Deployment',
    });
  });
});

describe("the alert's page with ?expected=1&m=", () => {
  it('records the open once and opens the dialog; the GET changes nothing', async () => {
    const detail = {
      alert: SERVER_ALERT,
      notifications: [],
      gaps: [],
      history: [],
      activity: [
        { kind: 'opened_from_message', at: '2026-11-19T15:00:00.000Z', user: { name: 'Ada' } },
      ],
    };
    const { calls } = mockFetch({
      [`GET /api/v1/alerts/${ID}`]: { status: 200, body: detail },
      [`GET /api/v1/alerts/${ID}/chart?range=3600`]: { status: 200, body: { series: [] } },
      [`POST /api/v1/alerts/${ID}/opened`]: { status: 204 },
    });
    await mountIt(AlertDetailPage, `/alerts/${ID}?expected=1&m=${M}`);
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toEqual([
      { method: 'POST', path: `/api/v1/alerts/${ID}/opened`, body: { m: M } },
    ]);
    expect(document.querySelector('[data-testid="expected-dialog"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Opened from a message by Ada');
  });
});

describe('the no-channel banner', () => {
  const none = { ...SUMMARY, channels: 0, openNow: 12 };
  it('shows with open alerts and no channel; Not now hides it for 7 days', async () => {
    mockFetch({});
    let now = Date.parse('2026-12-01T00:00:00Z');
    const clock = () => now;
    let w = await mountIt(NoChannelBanner, '/alerts', { summary: none, now: clock });
    expect(w.text()).toContain('12 alerts are open and nobody is told.');
    expect(w.get('[data-testid="no-channel-add"]').attributes('href')).toBe(
      '/settings?tab=channels',
    );
    await w.get('[data-testid="no-channel-not-now"]').trigger('click');
    expect(w.find('[data-testid="no-channel-banner"]').exists()).toBe(false);
    now += 6 * 24 * 3600 * 1000;
    w = await mountIt(NoChannelBanner, '/alerts', { summary: none, now: clock });
    expect(w.find('[data-testid="no-channel-banner"]').exists()).toBe(false);
    now += 2 * 24 * 3600 * 1000;
    w = await mountIt(NoChannelBanner, '/alerts', { summary: none, now: clock });
    expect(w.find('[data-testid="no-channel-banner"]').exists()).toBe(true);
  });
  it('hides with a channel or nothing open', async () => {
    mockFetch({});
    const w = await mountIt(NoChannelBanner, '/alerts', { summary: { ...none, channels: 1 } });
    expect(w.find('[data-testid="no-channel-banner"]').exists()).toBe(false);
  });
});

describe('the rule editor, the channel row and ?silence=1', () => {
  const RULE = {
    id: '01a19300-0000-7000-8000-0000000000bb',
    type: 'default',
    ruleKey: 'egress.raw_ip',
    name: 'Raw IP egress',
    source: 'state',
    unit: null,
    metric: null,
    clusterId: null,
    appliesTo: ['kubernetes', 'docker'],
    scope: {},
    condition: null,
    forSeconds: 0,
    renotifySeconds: 7200,
    reminder: 'repeat',
    severity: 'warning',
    enabled: true,
    channelIds: [],
    firing: 0,
    evalError: null,
    defaultKey: null,
  };

  it('Reminders: a repeat with its own seconds shows "Every N hours"; Never sends never', async () => {
    const { calls } = mockFetch({
      [`PATCH /api/v1/alert-rules/${RULE.id}`]: { status: 200, body: RULE },
    });
    const { default: RuleDrawer } = await import('@/components/alerts/RuleDrawer.vue');
    const w = await mountIt(RuleDrawer, '/alerts?view=rules', {
      open: true,
      rule: RULE,
      channels: [],
      clusters: [FLEET],
    });
    const remind = document.querySelector('[data-testid="drawer-remind"]') as HTMLElement;
    expect(remind.querySelector('input')!.getAttribute('placeholder')).toBe('Every 2 hours');
    const { chooseOption } = await import('./helpers');
    const { DOMWrapper } = await import('@vue/test-utils');
    const drawer = new DOMWrapper(document.querySelector('[data-testid="rule-drawer"]')!);
    await chooseOption(drawer, 'drawer-remind', 'Never');
    await drawer.get('form').trigger('submit');
    await flushPromises();
    expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({
      reminder: 'never',
      renotifySeconds: 0,
    });
    // Unmounted, so its preview timer can't fire into a later test's fetch.
    w.unmount();
  });

  it("editing a threshold keeps the rule's resolve level (ADR-270); one past it is dropped", async () => {
    const THROTTLING = {
      ...RULE,
      ruleKey: 'k8s.container.throttling',
      name: 'Container CPU throttling',
      source: 'metric',
      unit: 'ratio',
      condition: { op: '>', value: 0.25, clear: 0.12 },
      forSeconds: 900,
      reminder: 'once',
      renotifySeconds: 86400,
    };
    for (const [typed, clear] of [
      ['30', 0.12],
      ['10', undefined],
    ] as const) {
      const { calls } = mockFetch({
        [`PATCH /api/v1/alert-rules/${RULE.id}`]: { status: 200, body: THROTTLING },
        'POST /api/v1/alert-rules/preview': { status: 200, body: { fired: 0, series: [] } },
      });
      const { default: RuleDrawer } = await import('@/components/alerts/RuleDrawer.vue');
      const w = await mountIt(RuleDrawer, '/alerts?view=rules', {
        open: true,
        rule: THROTTLING,
        channels: [],
        clusters: [FLEET],
      });
      const { DOMWrapper } = await import('@vue/test-utils');
      const drawer = new DOMWrapper(document.querySelector('[data-testid="rule-drawer"]')!);
      await drawer.get('[data-testid="drawer-threshold"]').setValue(typed);
      await drawer.get('form').trigger('submit');
      await flushPromises();
      const body = calls.find((c) => c.method === 'PATCH')!.body as {
        condition: { value: number; clear?: number };
      };
      expect(body.condition.value).toBeCloseTo(Number(typed) / 100);
      expect(body.condition.clear).toBe(clear);
      w.unmount();
    }
  });

  it('the weekly summary switch: email, Telegram and Slack; not webhooks', async () => {
    const { calls } = mockFetch({
      'PATCH /api/v1/alert-channels/ch1': { status: 200, body: {} },
    });
    const { default: ChannelRow } = await import('@/components/channels/ChannelRow.vue');
    const channel = {
      id: 'ch1',
      type: 'telegram',
      name: 'Ops',
      config: {},
      secrets: {},
      verifiedAt: null,
      lastSentAt: null,
      lastError: null,
      lastErrorAt: null,
      createdAt: '2026-11-01T12:00:00.000Z',
      ruleCount: 1,
      weeklySummary: true,
    };
    const w = await mountIt(ChannelRow, '/settings', { channel, detail: '', canManage: true });
    await w.get('[data-testid="weekly-summary-switch"] input').setValue(false);
    await flushPromises();
    expect(calls).toEqual([
      { method: 'PATCH', path: '/api/v1/alert-channels/ch1', body: { weeklySummary: false } },
    ]);
    const hook = await mountIt(ChannelRow, '/settings', {
      channel: { ...channel, type: 'webhook' },
      detail: '',
      canManage: true,
    });
    expect(hook.find('[data-testid="weekly-summary"]').exists()).toBe(false);
  });

  it('?silence=1 opens the silence form for the alert, and posts nothing', async () => {
    const detail = { alert: SERVER_ALERT, notifications: [], gaps: [], history: [] };
    const { calls } = mockFetch({
      [`GET /api/v1/alerts/${ID}`]: { status: 200, body: detail },
      [`GET /api/v1/alerts/${ID}/chart?range=3600`]: { status: 200, body: { series: [] } },
    });
    await mountIt(AlertDetailPage, `/alerts/${ID}?silence=1`);
    expect(document.querySelector('[data-testid="silence-form"]')).not.toBeNull();
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });
});
