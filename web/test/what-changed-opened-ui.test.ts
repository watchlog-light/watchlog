// SPDX-License-Identifier: AGPL-3.0-only
// One metric, opened from What changed (the design Metric), as a drawer: a Kubernetes workload
// outside its range with its likely cause and open alert (the amber pill and multiple, the
// chart's two lines, band and change, "Go to backend" and "Open the alert"); a Server fleet
// service as usual (the green pill, no alert); a container still learning; Escape closes and
// focus goes into the drawer and back.
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import WcMetricDrawer from '@/components/what-changed/WcMetricDrawer.vue';
import type { OpenedMetric } from '@/lib/what-changed-opened';
import { createPlugins } from './helpers';

const MIN = 60_000;
const NOW = Date.now();
const iso = (agoMin: number) => new Date(NOW - agoMin * MIN).toISOString();
const MiB = 1024 * 1024;
const CLUSTER = '01a1de8d-e52d-7188-9878-62ee5fd5309d';
const ALERT = '01a19300-0000-7000-8000-000000000042';

/** 100 minutes up to now: `inside` for the first 31, then `outside`. */
const minutes = (inside: number, outside: number) =>
  Array.from({ length: 100 }, (_, i) => (i <= 30 ? inside : outside + (i % 2) * 0.1));

const CPU: OpenedMetric = {
  id: 'r1',
  key: 'workload.cpu.usage',
  unit: 'cores',
  peer: null,
  object: { kind: 'workload', name: 'backend', namespace: 'shop', workloadKind: 'Deployment' },
  state: 'outside',
  value: 2.8,
  usualLow: 0.1,
  usualHigh: 0.2,
  since: iso(68),
  until: null,
  ended: false,
  spark: { from: iso(99), step: 60, values: minutes(0.15, 2.6) },
  change: {
    at: iso(70),
    kind: 'rollout',
    name: 'backend',
    namespace: 'shop',
    facts: { from: '2.14.0', to: '2.15.0' },
  },
  likely: 'the rollout of backend, 2.14.0 → 2.15.0',
  alert: { id: ALERT, startedAt: iso(63) },
  kind: 'kubernetes',
  clusterName: 'sample-cluster',
};

const SERVICE: OpenedMetric = {
  ...CPU,
  id: 's1',
  key: 'unit.memory.working_set',
  unit: 'bytes',
  object: { kind: 'workload', name: 'nginx', host: 'demo-server', workloadKind: 'Service' },
  state: 'inside',
  value: 250 * MiB,
  usualLow: 200 * MiB,
  usualHigh: 300 * MiB,
  since: null,
  spark: { from: iso(99), step: 60, values: minutes(240 * MiB, 250 * MiB) },
  change: null,
  likely: null,
  alert: null,
  kind: 'server',
  clusterName: 'demo-docker',
};

const LEARNING: OpenedMetric = {
  ...SERVICE,
  id: 'c1',
  key: 'workload.http.latency.p95',
  unit: 'seconds',
  object: {
    kind: 'container',
    name: 'shop-api-1',
    host: 'demo-server',
    composeProject: 'shop',
    composeService: 'api',
  },
  state: 'learning',
  value: 0.12,
  usualLow: null,
  usualHigh: null,
  spark: null,
};

let wrapper: VueWrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});
const body = () => new DOMWrapper(document.body);
const drawer = () => body().find('[data-testid="wc-metric-drawer"]');

/** The drawer on a page: a button opens it, close sets the metric back to null. */
async function mountDrawer(metric: OpenedMetric, path = `/what-changed?cluster=${CLUSTER}`) {
  const plugins = await createPlugins(path);
  const current = ref<OpenedMetric | null>(null);
  const Host = defineComponent({
    setup: () => () => [
      h('button', { 'data-testid': 'opener', onClick: () => (current.value = metric) }, 'Open'),
      h(WcMetricDrawer, { metric: current.value, onClose: () => (current.value = null) }),
    ],
  });
  wrapper = mount(Host, {
    global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    attachTo: document.body,
  });
  const opener = wrapper.get<HTMLButtonElement>('[data-testid="opener"]');
  opener.element.focus();
  await opener.trigger('click');
  await flushPromises();
  return { current, opener };
}

describe('the metric drawer', () => {
  it('opens a Kubernetes workload outside its range, with its cause and alert', async () => {
    await mountDrawer(CPU);
    const d = drawer();
    expect(d.exists()).toBe(true);
    expect(d.attributes('role')).toBe('dialog');
    expect(d.get('[data-testid="wc-metric-context"]').text()).toBe(
      'Workload · shop · sample-cluster',
    );
    expect(d.get('[data-testid="wc-metric-title"]').text()).toBe('shop/backend · CPU');
    const pill = d.get('[data-testid="wc-metric-pill"]');
    expect(pill.text()).toBe('Outside its usual range');
    expect(pill.find('svg').classes()).toContain('text-wc-amber');
    expect(d.get('[data-testid="wc-metric-since"]').text()).toMatch(
      /^since \d\d:\d\d · 68 min so far$/,
    );
    const sentence = d.get('[data-testid="wc-metric-sentence"]');
    expect(sentence.text()).toMatch(
      /^On a \w+ at \d\d:\d\d, backend usually uses 0\.1 to 0\.2 cores\. Since \d\d:\d\d it has been using about 2\.8 cores: 14× usual\.$/,
    );
    expect(sentence.findAll('b').map((b) => b.text())).toEqual(['0.1 to 0.2 cores', '2.8 cores']);
    expect(sentence.get('[data-testid="wc-metric-factor"]').classes()).toContain('text-wc-amber');
    expect(d.findAll('[data-testid="wc-metric-fact"]').map((f) => f.text())).toEqual([
      'Now2.8 cores',
      'Usual range0.1 – 0.2',
      'Outside for68 min',
    ]);
    // The chart: a sentence for screen readers, blue then amber, the band, both lines.
    const svg = d.get('[data-testid="wc-metric-svg"]');
    expect(svg.attributes('role')).toBe('img');
    expect(svg.attributes('aria-label')).toMatch(
      /^backend CPU: inside its usual range until \d\d:\d\d, then about 2\.8 cores$/,
    );
    expect(d.get('[data-testid="wc-metric-line-inside"]').classes()).toContain('stroke-wc-blue');
    expect(d.get('[data-testid="wc-metric-line-outside"]').classes()).toContain('stroke-wc-amber');
    expect(d.get('[data-testid="wc-metric-band"]').classes()).toContain('fill-wc-band');
    expect(d.find('[data-testid="wc-metric-change-line"]').exists()).toBe(true);
    expect(d.find('[data-testid="wc-metric-left-line"]').exists()).toBe(true);
    expect(d.get('[data-testid="wc-metric-chart-title"]').text()).toMatch(
      /^CPU, cores · \d\d:\d\d to now$/,
    );
    expect(d.get('[data-testid="wc-metric-change"]').text()).toMatch(
      /^Rollout 2\.14\.0 → 2\.15\.0 · \d\d:\d\d$/,
    );
    expect(d.get('[data-testid="wc-metric-x"]').text()).toMatch(/now$/);
    // The list and the buttons.
    expect(d.get('[data-testid="wc-metric-likely"]').text()).toBe(
      'Likely cause: the rollout of backend, 2.14.0 → 2.15.0' +
        '2 minutes before it left its range.',
    );
    expect(d.get('[data-testid="wc-metric-alert"]').text()).toBe(
      'Alert open: Unusual for this hour' +
        'Warning · one alert for backend’s CPU, however long it lasts.',
    );
    expect(d.get('[data-testid="wc-metric-learned"]').text()).toMatch(
      /^How “usual” was learnedFrom backend’s own CPU on the last two \w+s at this hour\. Minutes when another alert was firing on backend are left out\.$/,
    );
    const go = d.get('[data-testid="wc-metric-goto"]');
    expect(go.text()).toBe('Go to backend');
    expect(go.attributes('href')).toBe(
      `/workloads?cluster=${CLUSTER}&view=pods&wkind=Deployment&wname=backend&wns=shop`,
    );
    const alert = d.get('[data-testid="wc-metric-open-alert"]');
    expect(alert.text()).toBe('Open the alert');
    expect(alert.attributes('href')).toBe(`/alerts/${ALERT}?cluster=${CLUSTER}`);
  });

  it('opens a Server fleet service as usual: green, no alert, no cause', async () => {
    await mountDrawer(SERVICE);
    const d = drawer();
    expect(d.get('[data-testid="wc-metric-context"]').text()).toBe(
      'Service · demo-server · demo-docker',
    );
    expect(d.get('[data-testid="wc-metric-title"]').text()).toBe('nginx · Memory');
    const pill = d.get('[data-testid="wc-metric-pill"]');
    expect(pill.text()).toBe('As usual');
    expect(pill.find('svg').classes()).toContain('text-wc-green');
    expect(d.find('[data-testid="wc-metric-since"]').exists()).toBe(false);
    expect(d.get('[data-testid="wc-metric-sentence"]').text()).toMatch(
      /nginx usually uses 200 to 300 MiB\. It is using 250 MiB now: as usual\.$/,
    );
    expect(d.find('[data-testid="wc-metric-factor"]').exists()).toBe(false);
    expect(d.findAll('[data-testid="wc-metric-fact"]').at(2)!.text()).toBe('StateAs usual');
    expect(d.find('[data-testid="wc-metric-line-outside"]').exists()).toBe(false);
    expect(d.find('[data-testid="wc-metric-change"]').exists()).toBe(false);
    expect(d.find('[data-testid="wc-metric-likely"]').exists()).toBe(false);
    expect(d.find('[data-testid="wc-metric-alert"]').exists()).toBe(false);
    expect(d.find('[data-testid="wc-metric-open-alert"]').exists()).toBe(false);
    expect(d.get('[data-testid="wc-metric-goto"]').attributes('href')).toBe(
      `/servers/demo-server/workloads/service:nginx?cluster=${CLUSTER}`,
    );
  });

  it('opens a container still learning: no range, no chart yet', async () => {
    await mountDrawer(LEARNING);
    const d = drawer();
    expect(d.get('[data-testid="wc-metric-context"]').text()).toBe(
      'Container · demo-server · demo-docker',
    );
    expect(d.get('[data-testid="wc-metric-pill"]').text()).toBe('Still learning');
    expect(d.get('[data-testid="wc-metric-sentence"]').text()).toBe(
      "WatchLog is still learning api's usual week: each hour of the week needs its own data " +
        'before it can say what is usual for its p95 response time. It is at 120 ms now.',
    );
    expect(d.findAll('[data-testid="wc-metric-fact"]').map((f) => f.text())).toEqual([
      'Now120 ms',
      'Usual rangeStill learning',
      'StateLearning',
    ]);
    expect(d.find('[data-testid="wc-metric-svg"]').exists()).toBe(false);
    expect(d.get('[data-testid="wc-metric-no-chart"]').text()).toContain('No minutes to draw');
    expect(d.get('[data-testid="wc-metric-learned"]').text()).toContain('How “usual” is learned');
    expect(d.get('[data-testid="wc-metric-goto"]').attributes('href')).toBe(
      `/containers/demo-server/shop-api-1?cluster=${CLUSTER}`,
    );
  });

  it('moves focus in, closes on Escape and gives focus back', async () => {
    const { current, opener } = await mountDrawer(CPU);
    expect(drawer().element.contains(document.activeElement)).toBe(true);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await flushPromises();
    expect(current.value).toBeNull();
    expect(drawer().exists()).toBe(false);
    expect(document.activeElement).toBe(opener.element);
  });

  it('closes with its × button', async () => {
    const { current } = await mountDrawer(SERVICE);
    await drawer().get('[data-testid="wc-metric-close"]').trigger('click');
    await flushPromises();
    expect(current.value).toBeNull();
  });
});
