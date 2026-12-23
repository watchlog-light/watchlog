// SPDX-License-Identifier: AGPL-3.0-only
// The application page's shared components (1.6, ADR-252): the address of a drawer, the
// numbers' words, the chart's views, its legend and the period chosen by dragging or with the
// keyboard, the hero broken and calm, the flow as ribbons or lists, the rows, the causes and
// the cards.
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import CausesList from '@/components/app-page/CausesList.vue';
import DrawerChart from '@/components/app-page/DrawerChart.vue';
import JumpPills from '@/components/app-page/JumpPills.vue';
import FlowDiagram from '@/components/app-page/FlowDiagram.vue';
import StateRows from '@/components/app-page/StateRows.vue';
import StatusHero from '@/components/app-page/StatusHero.vue';
import SummaryCards from '@/components/app-page/SummaryCards.vue';
import ViewsChart from '@/components/app-page/ViewsChart.vue';
import {
  bigNumber,
  cardNumber,
  drawerParam,
  parseDrawer,
  sortKey,
  timeTicks,
} from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';
import { createPlugins } from './helpers';

const NGINX_ITEMS = ['site', 'pattern', 'upstream', 'client'];
const NGINX_COLUMNS = { left: 'appPage.nginx.flowLeft', right: 'appPage.nginx.flowRight' };
const NGINX_SHORT = (id: string) => `integrations.nginx.page.causes.${id}.short`;

const plugins = async () => {
  const { i18n, router, pinia } = await createPlugins('/');
  return { global: { plugins: [i18n, router, pinia] } };
};

describe('a drawer in the address', () => {
  it('reads an item, a view, and the links from before 1.6', () => {
    expect(parseDrawer('upstream:checkout-api', undefined, NGINX_ITEMS)).toEqual({
      kind: 'item',
      tab: 'upstream',
      id: 'checkout-api',
    });
    expect(parseDrawer('pattern:shop GET /a:b', undefined, NGINX_ITEMS)).toEqual({
      kind: 'item',
      tab: 'pattern',
      id: 'shop GET /a:b',
    });
    expect(parseDrawer('urls', undefined)).toEqual({ kind: 'view', tab: 'urls' });
    expect(parseDrawer(undefined, 'errors')).toEqual({ kind: 'view', tab: 'errors' });
    expect(parseDrawer(undefined, 'overview')).toBeNull();
    expect(parseDrawer(undefined, undefined)).toBeNull();
    expect(drawerParam({ kind: 'item', tab: 'site', id: 'shop.example.com' })).toBe(
      'site:shop.example.com',
    );
  });
});

describe('numbers', () => {
  it('in the hero and the cards', () => {
    expect(bigNumber(2840.4, 'per_second')).toEqual({ n: '2,840', u: '' });
    expect(bigNumber(0.062, 'ratio')).toEqual({ n: '6.2%', u: '' });
    expect(bigNumber(0.38, 'ratio')).toEqual({ n: '38%', u: '' });
    expect(bigNumber(0.84, 'seconds')).toEqual({ n: '840', u: ' ms' });
    expect(bigNumber(4.81, 'seconds')).toEqual({ n: '4.8', u: ' s' });
    expect(bigNumber(null, 'count')).toEqual({ n: '–', u: '' });
  });
  it('a card’s noun follows its number, which is drawn apart; without a value the words stand alone', async () => {
    const { i18n } = await createPlugins('/');
    const t = i18n.global.t as unknown as Parameters<typeof cardNumber>[1];
    const pools = (value: number | null, key = 'poolsWords') =>
      cardNumber(
        { value, unit: 'count', words: { key: `integrations.php-fpm.page.cards.${key}` } },
        t,
      );
    expect(pools(1)).toEqual({ n: '1', u: '', words: 'pool' });
    expect(pools(0).words).toBe('pools');
    expect(pools(1200)).toEqual({ n: '1,200', u: '', words: 'pools' });
    expect(pools(null, 'poolsNone')).toEqual({ n: '', u: '', words: 'no pool found' });
    expect(
      cardNumber(
        { value: 0.5, unit: 'ratio', words: { key: 'integrations.mysql.page.cards.ofLimit' } },
        t,
      ),
    ).toEqual({ n: '50%', u: '', words: 'of the limit' });
  });
  it('sorts a list’s cells as numbers', () => {
    const cells = ['4.8 s', '62 ms', '31%', '2,010', null, 'abc'];
    expect(cells.map(sortKey)).toEqual([4.8, 0.062, 31, 2010, -Infinity, 'abc']);
  });
  it('puts about six round ticks on a window', () => {
    const ticks = timeTicks(1_800_000_000, 1_800_010_800);
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks.length).toBeLessThanOrEqual(7);
    expect(new Set(ticks.map((t, i) => (i ? t - ticks[i - 1]! : 0)).slice(1)).size).toBe(1);
  });
});

const T0 = 1_800_000_000;
const pts = (f: (i: number) => number) => Array.from({ length: 61 }, (_, i) => [T0 + i * 60, f(i)]);
const chart: PanelOf<'chart'> = {
  id: 'chart',
  title: 't',
  kind: 'chart',
  span: 2,
  state: 'ok',
  markers: [
    {
      at: T0 + 1800,
      kind: 'rollout',
      severity: 'critical',
      text: { key: 'integrations.nginx.page.marker.rollout', values: { name: 'checkout-api' } },
    },
  ],
  views: [
    {
      id: 'status',
      titleKey: 'integrations.nginx.page.chart.status',
      unit: 'per_second',
      totalKey: 'integrations.nginx.page.chart.all',
      series: [
        {
          id: 'ok',
          nameKey: 'integrations.nginx.page.chart.ok',
          tone: 'green',
          points: pts(() => 90),
          stacked: true,
          gradient: true,
        },
        {
          id: '5xx',
          nameKey: 'integrations.nginx.page.chart.c5xx',
          tone: 'red',
          points: pts((i) => (i > 30 ? 10 : 0)),
          stacked: true,
        },
        {
          id: 'p95',
          nameKey: 'integrations.nginx.page.chart.p95',
          tone: 'violet',
          points: pts((i) => (i > 30 ? 0.8 : 0.1)),
          right: 'seconds',
        },
      ],
    },
    {
      id: 'latency',
      titleKey: 'integrations.nginx.page.chart.latency',
      unit: 'seconds',
      series: [
        {
          id: 'p50',
          nameKey: 'integrations.nginx.page.chart.p50',
          tone: 'green',
          points: pts(() => 0.05),
        },
      ],
    },
    {
      id: 'connections',
      titleKey: 'integrations.nginx.page.chart.connections',
      unit: 'count',
      emptyKey: 'integrations.nginx.page.chart.noStub',
      series: [],
    },
  ],
};
const WINDOW: [number, number] = [T0, T0 + 3600];

describe('the chart', () => {
  // A database's "Busy with": every wait class arrives with a point a step, idle or not.
  const busy = (f: ((i: number) => number) | null): PanelOf<'chart'> => ({
    ...chart,
    views: [
      {
        id: 'busy',
        titleKey: 'integrations.mysql.page.chart.busy',
        unit: 'count',
        emptyKey: 'integrations.mysql.page.chart.noWaits',
        series: ['cpu', 'io', 'lock'].map((id) => ({
          id,
          nameKey: `integrations.mysql.page.chart.${id}`,
          tone: 'green' as const,
          points: f ? pts(f) : [],
          stacked: true,
          gradient: id === 'cpu',
        })),
      },
    ],
  });
  it.each([
    ['idle', () => 0],
    ['at work', (i: number) => i % 3],
  ])('sessions read, %s: the chart is drawn, at zero too', async (_name, f) => {
    const w = mount(ViewsChart, {
      props: { panel: busy(f), view: 'busy', window: WINDOW },
      ...(await plugins()),
    });
    expect(w.find('[data-testid="chart-empty"]').exists()).toBe(false);
    expect(w.get('[data-testid="chart-plot"]').html()).not.toContain('NaN');
    // The lowest series' line, from the first reading to the last.
    expect(w.findAll('[data-testid="chart-plot"] path[stroke-width="2"]').length).toBe(1);
  });
  it('nothing read: the page says so in its own words', async () => {
    const w = mount(ViewsChart, {
      props: { panel: busy(null), view: 'busy', window: WINDOW },
      ...(await plugins()),
    });
    expect(w.get('[data-testid="chart-empty"]').text()).toContain('none has been read');
  });
  it('a drawer with words for "never happened" shows them when all is zero, not when nothing was read', async () => {
    const drawer = async (points: [number, number][]) =>
      mount(DrawerChart, {
        props: {
          panel: {
            id: 'errors',
            title: 'integrations.nginx.page.chart.status',
            kind: 'line',
            unit: 'per_second',
            state: 'ok',
            span: 1,
            zeroKey: 'integrations.nginx.logs.zero.no5xx',
            series: [{ name: '5xx', points }],
          } as PanelOf<'line'>,
          window: WINDOW,
        },
        ...(await plugins()),
      })
        .get('[data-testid="chart-empty"]')
        .text();
    const none = await drawer(pts(() => 0) as [number, number][]);
    expect(await drawer([])).toBe('No data in this range.');
    expect(none).toBe('No 5xx in this range.');
  });

  it('switches views, shows one series alone, and says when a view has nothing', async () => {
    const w = mount(ViewsChart, {
      props: { panel: chart, view: 'status', window: WINDOW },
      ...(await plugins()),
    });
    expect(w.findAll('[role="radio"]').map((b) => b.attributes('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    await w.get('[data-testid="chart-view-latency"]').trigger('click');
    expect(w.emitted('update:view')?.[0]).toEqual(['latency']);
    expect(w.get('[data-testid="chart-markers"]').text()).toContain('checkout-api rolled out');
    await w.get('[data-testid="legend-5xx"]').trigger('click');
    expect(w.get('[data-testid="legend-5xx"]').attributes('aria-pressed')).toBe('true');
    expect(w.get('[data-testid="legend-ok"]').classes()).toContain('opacity-40');
    await w.setProps({ view: 'connections' });
    expect(w.get('[data-testid="chart-empty"]').text()).toContain('stub_status');
  });

  it('a drag sets the period every section follows; a click alone does not', async () => {
    const w = mount(ViewsChart, {
      props: { panel: chart, view: 'status', window: WINDOW },
      ...(await plugins()),
      attachTo: document.body,
    });
    const svg = w.get('[data-testid="chart-plot"]');
    (svg.element as SVGSVGElement).getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 1296,
      height: 276,
      right: 1296,
      bottom: 276,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    (svg.element as SVGSVGElement).setPointerCapture = () => {};
    // The plot is 1296 wide less the value axis on the left and the right-hand scale's 46; a
    // grid line runs from one to the other ("M<left> y H<right>").
    const grid = /^M([\d.]+) [\d.]+ H([\d.]+)$/.exec(
      svg.find('path[style*="--page-grid"]').attributes('d')!,
    )!;
    const [L, R] = [Number(grid[1]), Number(grid[2])];
    expect(L).toBeGreaterThan(0);
    const at = (f: number) => L + (R - L) * f;
    await svg.trigger('pointerdown', { button: 0, clientX: at(0.5), pointerId: 1 });
    await svg.trigger('pointermove', { clientX: at(0.75), pointerId: 1 });
    expect(w.find('[data-testid="chart-selection"]').exists()).toBe(true);
    await svg.trigger('pointerup', { pointerId: 1 });
    // Half-way to three quarters of the hour.
    expect(w.emitted('zoom')?.[0]).toEqual([T0 + 1800, T0 + 2700]);
    await svg.trigger('pointerdown', { button: 0, clientX: 100, pointerId: 1 });
    await svg.trigger('pointerup', { pointerId: 1 });
    expect(w.emitted('zoom')).toHaveLength(1);
    w.unmount();
  });

  it('chooses a period with the keyboard, and the tooltip adds up the stack', async () => {
    const w = mount(ViewsChart, {
      props: { panel: chart, view: 'status', window: WINDOW },
      ...(await plugins()),
      attachTo: document.body,
    });
    const svg = w.get('[data-testid="chart-plot"]');
    await svg.trigger('keydown', { key: 'End' });
    const tip = w.get('[data-testid="chart-tooltip"]').text();
    expect(tip).toContain('100/s');
    for (let i = 0; i < 10; i++) await svg.trigger('keydown', { key: 'ArrowLeft', shiftKey: true });
    expect(w.find('[data-testid="chart-selection"]').exists()).toBe(true);
    await svg.trigger('keydown', { key: 'Enter' });
    expect(w.emitted('zoom')?.[0]).toEqual([T0 + 50 * 60, T0 + 60 * 60]);
    w.unmount();
  });
});

describe('the drawer’s chart (1.6.1)', () => {
  const panel = {
    id: 'classes',
    title: 'integrations.nginx.logs.panels.byClass',
    kind: 'stack' as const,
    span: 1 as const,
    unit: 'per_second' as const,
    state: 'ok' as const,
    series: [
      { name: '5xx', points: pts((i) => (i > 30 ? 1 : 0)), severity: 'critical' as const },
      { name: '2xx', points: pts(() => 9) },
    ],
  };
  it('stacks the classes in the page’s colours, says each one’s value, and has both axes', async () => {
    const w = mount(DrawerChart, {
      props: { panel, window: WINDOW, markers: chart.markers },
      ...(await plugins()),
      attachTo: document.body,
    });
    const legend = w
      .findAll('[data-testid="drawer-legend"]')
      .map((l) => l.text().replace(/\s+/g, ' '));
    // Answered fine first (green, at the bottom), then 5xx (red), each with its current value.
    expect(legend).toEqual(['●2xx9/s', '●5xx1/s']);
    expect(w.html()).toContain('--page-green');
    expect(w.html()).toContain('--page-red');
    expect(w.findAll('[data-testid="chart-time-tick"]').length).toBeGreaterThanOrEqual(3);
    expect(w.findAll('[data-testid="chart-value-tick"]').map((t) => t.text())).toContain('10/s');
    expect(w.get('[data-testid="chart-markers"]').text()).toContain('checkout-api rolled out');
    // The arrow keys move the guide; the tooltip has each series and their total.
    await w.get('[data-testid="chart-plot"]').trigger('keydown', { key: 'End' });
    const tip = w.get('[data-testid="chart-tooltip"]').text();
    expect(tip).toContain('9/s');
    expect(tip).toContain('10/s');
    w.unmount();
  });
});

describe('the sticky section bar (1.6.1)', () => {
  it('offers Reset while a period is chosen, and nothing of the design’s notes', async () => {
    const w = mount(JumpPills, {
      props: { items: [{ id: 'a', label: 'A' }], zoomText: '14:00–14:10' },
      ...(await plugins()),
    });
    expect(w.text()).not.toContain('jump down');
    await w.get('[data-testid="zoom-reset"]').trigger('click');
    expect(w.emitted('reset')).toHaveLength(1);
    await w.setProps({ zoomText: null });
    expect(w.find('[data-testid="zoom-reset"]').exists()).toBe(false);
  });
});

const hero = (severity: 'ok' | 'critical'): PanelOf<'hero'> => ({
  id: 'hero',
  title: 't',
  kind: 'hero',
  span: 2,
  state: 'ok',
  severity,
  sentence:
    severity === 'ok'
      ? { key: 'integrations.nginx.page.hero.healthy' }
      : { key: 'integrations.nginx.page.hero.failing', values: { pct: 6.2 } },
  ...(severity === 'ok'
    ? {}
    : {
        cause: [
          {
            key: 'integrations.nginx.page.hero.upstream',
            values: { name: 'checkout-api', share: 91 },
          },
        ],
        target: 'causes',
        open: {
          kind: 'workload' as const,
          id: 'shop/Deployment/checkout-api',
          name: 'checkout-api',
        },
      }),
  numbers: [
    { id: 'rps', labelKey: 'integrations.nginx.page.n.rps', value: 2840, unit: 'per_second' },
    {
      id: '5xx',
      labelKey: 'integrations.nginx.page.n.r5',
      value: 0.062,
      unit: 'ratio',
      severity: 'critical',
    },
    { id: 'p95', labelKey: 'integrations.nginx.page.n.p95', value: 0.84, unit: 'seconds' },
    {
      id: 'upstreams',
      labelKey: 'integrations.nginx.page.n.upstreams',
      value: 8,
      of: 9,
      unit: 'count',
    },
  ],
});

const lockHero = (n: number): PanelOf<'hero'> => ({
  id: 'hero',
  title: 't',
  kind: 'hero',
  span: 2,
  state: 'ok',
  severity: 'critical',
  sentence: { key: 'integrations.postgres.page.hero.lock' },
  since: Math.floor(Date.now() / 1000) - 300,
  cause: [
    {
      key: 'integrations.postgres.page.hero.lockIdle',
      values: { name: 'stock-sync', table: 'stock', held: '5 min', at: 1_700_000_000 },
    },
    { key: 'integrations.postgres.page.hero.lockWaiting', values: { n, longest: '5 min' } },
    {
      key: 'integrations.postgres.page.hero.afterRollout',
      values: { name: 'stock-sync', changeAt: 1_700_000_000 },
    },
  ],
  target: 'causes',
  open: { kind: 'workload' as const, id: 'shop/Deployment/stock-sync', name: 'stock-sync' },
  numbers: [
    {
      id: 'tps',
      labelKey: 'integrations.postgres.page.n.tps',
      value: 6,
      unit: 'per_second',
      sub: { key: 'integrations.postgres.page.n.usually', values: { usual: '6' } },
    },
    {
      id: 'blocked',
      labelKey: 'integrations.postgres.page.n.blocked',
      value: n,
      unit: 'count',
      severity: 'critical',
    },
  ],
});

describe('the hero', () => {
  it('broken: the sentence, a one-part cause at full width with its name bold, the two buttons, four numbers', async () => {
    const w = mount(StatusHero, { props: { panel: hero('critical') }, ...(await plugins()) });
    expect(w.get('[data-testid="hero"]').attributes('data-state')).toBe('broken');
    expect(w.get('[data-testid="hero-sentence"]').text()).toBe('6.2% of requests are failing.');
    expect(w.get('b').text()).toBe('checkout-api');
    expect(w.text()).toContain('sends 91% of the errors');
    expect(w.find('[data-testid="hero-cards"]').exists()).toBe(false);
    expect(w.findAll('dd').map((d) => d.text().replace(/\s+/g, ' '))).toEqual([
      '2,840',
      '6.2%',
      '840 ms',
      '8 / 9',
    ]);
    await w.get('[data-testid="see-what-broke"]').trigger('click');
    expect(w.emitted('see')?.[0]).toEqual(['causes']);
    await w.get('[data-testid="hero-open"]').trigger('click');
    expect(w.emitted('open')).toHaveLength(1);
  });
  it('a lock: since when, then what happens, its effect and when it began as three facts', async () => {
    const w = mount(StatusHero, { props: { panel: lockHero(1) }, ...(await plugins()) });
    expect(w.get('[data-testid="hero-since"]').text()).toMatch(/^since \d\d:\d\d · 5 min$/);
    const what = w.get('[data-testid="hero-card-what"]').text();
    expect(what).toContain('What happens');
    expect(what).toContain('stock-sync holds a row lock on stock');
    expect(what).toContain('Its transaction has been open 5 min, idle since');
    // The name is said once: the detail line has no {name}.
    expect(what.match(/stock-sync/g)).toHaveLength(1);
    // One session: singular.
    expect(w.get('[data-testid="hero-card-effect"]').text()).toContain(
      '1 session waits on it, for 5 min.',
    );
    expect(w.get('[data-testid="hero-card-when"]').text()).toContain(
      'It began after stock-sync rolled out at',
    );
    // The numbers sit in their own strip, each with its usual value.
    expect(w.get('[data-testid="hero-usual-tps"]').text()).toBe('usually 6');
    expect(w.get('[data-testid="hero-numbers"]').text()).not.toContain('session');
  });
  it('more sessions: plural', async () => {
    const w = mount(StatusHero, { props: { panel: lockHero(3) }, ...(await plugins()) });
    expect(w.get('[data-testid="hero-card-effect"]').text()).toContain(
      '3 sessions wait on it, the longest for 5 min.',
    );
  });
  it('healthy: one line, no "See what broke", the same numbers', async () => {
    const w = mount(StatusHero, { props: { panel: hero('ok') }, ...(await plugins()) });
    expect(w.get('[data-testid="hero"]').attributes('data-state')).toBe('healthy');
    expect(w.get('[data-testid="hero-sentence"]').text()).toBe('Everything is answering.');
    expect(w.find('[data-testid="see-what-broke"]').exists()).toBe(false);
    expect(w.find('[data-testid="hero-cards"]').exists()).toBe(false);
    expect(w.findAll('dd')).toHaveLength(4);
    expect(w.find('[data-testid="hero-last"]').exists()).toBe(false);
  });

  const last = (headline: boolean): NonNullable<PanelOf<'hero'>['last']> => ({
    alert: '01a29aa8-7c4c-7041-bb08-e71cbf0bdab4',
    headline: headline
      ? {
          code: 'app_lock_held',
          facts: {
            name: 'shop/postgres',
            table: 'stock',
            holder: 'shop/stock-sync',
            held: '6 min',
          },
        }
      : null,
    name: 'PostgreSQL session blocked over 1 minute',
    endedAt: Math.floor(Date.now() / 1000) - 2 * 3600,
    for: 20 * 60,
  });

  it('healthy, with a problem kept: its headline, how long ago, for how long, to the alert', async () => {
    const w = mount(StatusHero, {
      props: { panel: { ...hero('ok'), last: last(true) } },
      ...(await plugins()),
    });
    expect(w.get('[data-testid="hero-last"]').text()).toBe(
      "Last problem: shop/postgres's writes wait on a row lock in stock: shop/stock-sync holds it, its transaction open for 6 min, 2 h ago, for 20 min",
    );
    expect(w.get('[data-testid="hero-last-link"]').attributes('href')).toBe(
      '/alerts/01a29aa8-7c4c-7041-bb08-e71cbf0bdab4',
    );
  });

  it('healthy, a problem kept without a cause: its rule’s name', async () => {
    const w = mount(StatusHero, {
      props: { panel: { ...hero('ok'), last: last(false) } },
      ...(await plugins()),
    });
    expect(w.get('[data-testid="hero-last-link"]').text()).toBe(
      'PostgreSQL session blocked over 1 minute',
    );
  });

  it('broken: no last problem, even when one is sent', async () => {
    const w = mount(StatusHero, {
      props: { panel: { ...hero('critical'), last: last(true) } },
      ...(await plugins()),
    });
    expect(w.find('[data-testid="hero-last"]').exists()).toBe(false);
  });
});

const flow = (pairs: boolean): PanelOf<'sankey'> => ({
  id: 'flow',
  title: 't',
  kind: 'sankey',
  span: 2,
  state: 'ok',
  unit: 'per_second',
  pairs,
  left: [
    {
      id: 'shop',
      name: 'shop',
      value: 1640,
      text: { key: 'integrations.nginx.page.flow.site', values: { rate: '1,640/s', pct: 9.8 } },
      severity: 'critical',
      link: { kind: 'item', tab: 'site', id: 'shop', name: 'shop' },
    },
  ],
  right: [
    {
      id: 'checkout',
      name: 'checkout',
      value: 610,
      severity: 'critical',
      text: { key: 'integrations.nginx.page.flow.site', values: { rate: '610/s', pct: 11 } },
      link: { kind: 'item', tab: 'upstream', id: 'checkout', name: 'checkout' },
    },
    {
      id: '-',
      name: '',
      nameKey: 'integrations.nginx.page.flow.nginx',
      value: 1030,
      muted: true,
      text: { key: 'integrations.nginx.page.flow.nginxText', values: { rate: '1,030/s' } },
    },
  ],
  links: pairs
    ? [
        { from: 'shop', to: 'checkout', value: 610, failed: 67, severity: 'critical' },
        { from: 'shop', to: '-', value: 1030, failed: 0 },
      ]
    : [],
});

describe('where requests go', () => {
  it('draws a ribbon a pair, the failing one red, and opens what is clicked', async () => {
    const w = mount(FlowDiagram, {
      props: { panel: flow(true), columns: NGINX_COLUMNS },
      ...(await plugins()),
    });
    const ribbons = w.findAll('[data-testid="flow-ribbon"]');
    expect(ribbons).toHaveLength(2);
    expect(ribbons[0]!.attributes('data-severity')).toBe('critical');
    expect(ribbons[0]!.attributes('style')).toContain('--page-ribbon-red');
    expect(ribbons[1]!.attributes('style')).toContain('--page-ribbon-grey');
    await ribbons[0]!.trigger('mouseenter');
    expect(w.get('[data-testid="flow-tooltip"]').text()).toContain('shop → checkout');
    await ribbons[0]!.trigger('click');
    expect(w.emitted('open')?.[0]).toEqual(['right', 'checkout']);
    // Nginx itself has no drawer: only the nodes with one are buttons.
    expect(w.findAll('[data-testid="flow-node"][role="button"]')).toHaveLength(2);
  });
  it('without the pairs, two lists', async () => {
    const w = mount(FlowDiagram, {
      props: { panel: flow(false), columns: NGINX_COLUMNS },
      ...(await plugins()),
    });
    expect(w.get('[data-testid="flow"]').attributes('data-mode')).toBe('lists');
    expect(w.findAll('[data-testid="flow-row"]')).toHaveLength(3);
  });
});

describe('rows, causes and cards', () => {
  it('rows open their drawer, "All N" the whole list', async () => {
    const panel: PanelOf<'rows'> = {
      id: 'urls',
      title: 't',
      kind: 'rows',
      span: 1,
      state: 'ok',
      total: 100,
      more: { key: 'integrations.nginx.page.urls.all', tab: 'urls' },
      rows: [
        {
          id: 'shop POST /checkout/confirm',
          method: 'POST',
          name: '/checkout/confirm',
          pill: {
            text: { key: 'integrations.nginx.page.urls.fail', values: { pct: 31 } },
            severity: 'critical',
          },
          rate: 210,
          p95: 4.8,
          severity: 'critical',
          spark: pts((i) => i),
        },
      ],
    };
    const w = mount(StateRows, { props: { panel }, ...(await plugins()) });
    expect(w.findAll('[data-testid="state-row"] span').map((x) => x.text())).toEqual(
      expect.arrayContaining(['POST', '/checkout/confirm', '31% fail', '210/s', '4.8 s']),
    );
    await w.get('[data-testid="state-row"]').trigger('click');
    expect(w.emitted('open')?.[0]).toEqual(['shop POST /checkout/confirm']);
    expect(w.get('[data-testid="rows-all"]').text()).toContain('All 100 URL patterns');
  });
  it('causes: share, title, sentence, the log’s words; one calm line when nothing fails', async () => {
    const panel: PanelOf<'causes'> = {
      id: 'causes',
      title: 't',
      kind: 'causes',
      span: 1,
      state: 'ok',
      items: [
        {
          id: 'refused',
          share: 0.68,
          title: { key: 'integrations.nginx.page.causes.refused.title' },
          text: {
            key: 'integrations.nginx.page.causes.refused.text',
            values: { server: '10.0.3.14', upstream: 'checkout-api' },
          },
          phrase: 'integrations.nginx.page.causes.phrase.upstream_refused',
          perMinute: 2460,
          since: T0 + 7320,
          severity: 'critical',
        },
      ],
    };
    const w = mount(CausesList, {
      props: { panel, window: WINDOW, shortKey: NGINX_SHORT },
      ...(await plugins()),
    });
    const c = w.get('[data-testid="cause"]').text();
    expect(c).toContain('68%');
    expect(c).toContain('A backend refuses connections');
    expect(c).toContain('connect() failed (111) · 2,460 a minute · since');
    const quiet = mount(CausesList, {
      props: {
        panel: { ...panel, items: [], quiet: { key: 'integrations.nginx.page.causes.quiet' } },
        window: WINDOW,
        shortKey: NGINX_SHORT,
      },
      ...(await plugins()),
    });
    expect(quiet.find('[data-testid="causes-quiet"]').exists()).toBe(true);
  });
  it('cards: one number, its words, a bar; the finding colours the number', async () => {
    const cards: PanelOf<'summaries'>['cards'] = [
      {
        id: 'clients',
        titleKey: 'integrations.nginx.page.card.clients.title',
        value: 0.38,
        unit: 'ratio',
        words: { key: 'integrations.nginx.page.card.clients.words' },
        text: {
          key: 'integrations.nginx.page.card.clients.text',
          values: { address: '203.0.113.40' },
        },
        bar: [
          { share: 0.61, tone: 'blue' },
          { share: 0.39, tone: 'grey' },
        ],
        legend: [],
        severity: 'warning',
        open: 'clients',
      },
      {
        id: 'nginx',
        titleKey: 'integrations.nginx.page.card.nginx.title',
        value: 0.47,
        unit: 'ratio',
        words: { key: 'integrations.nginx.page.card.nginx.words' },
        text: {
          key: 'integrations.nginx.page.card.nginx.text',
          values: { instances: 1, workers: 8, dropped: 0 },
        },
        bar: [],
        legend: [],
        open: 'connections',
      },
    ];
    const w = mount(SummaryCards, { props: { cards }, ...(await plugins()) });
    const [a, b] = w.findAll('[data-testid="summary-card"]');
    expect(a!.get('[data-testid="summary-number"]').text()).toMatch(/^38%\s*from one address$/);
    expect(a!.html()).toContain('--page-amber');
    expect(b!.text()).toContain('1 instance, 8 workers');
    await b!.trigger('click');
    expect(w.emitted('open')?.[0]).toEqual(['connections']);
  });
});

describe('value scales (1.6.1)', () => {
  it('fits latency to its data, on a log scale when it spans more than 30×', async () => {
    const { plotScale, tickLabel } = await import('@/lib/plot-scale');
    const log = plotScale([0.048, 0.05, 20], {
      unit: 'seconds',
      fromZero: false,
      bottom: 250,
      top: 30,
    });
    expect(log.log).toBe(true);
    // 49 ms sits well above the floor, not at zero beside the 20 s spike.
    expect(log.y(0.049)).toBeLessThan(240);
    expect(log.ticks.map((t) => t.label)).toEqual(['100 ms', '1 s', '10 s']);
    const rate = plotScale([0, 5, 9], { unit: 'per_second', fromZero: true, bottom: 150, top: 8 });
    expect(rate.y(0)).toBe(150);
    expect(tickLabel(0.0002, 'seconds')).toBe('0.2 ms');
  });
});

describe('shared requests from the web group', () => {
  const rollout = (at: number, name: string, severity?: 'critical') => ({
    at,
    kind: 'rollout' as const,
    ...(severity ? { severity } : {}),
    text: { key: 'integrations.nginx.page.marker.rollout', values: { name } },
  });

  it('when changes meet, the red one and the latest keep their words', async () => {
    const w = mount(ViewsChart, {
      props: {
        panel: {
          ...chart,
          markers: [
            rollout(T0 + 1800, 'old-api'),
            rollout(T0 + 1860, 'broke-api', 'critical'),
            rollout(T0 + 1920, 'newest-api'),
          ],
        },
        view: 'status',
        window: WINDOW,
      },
      ...(await plugins()),
    });
    const text = w.get('[data-testid="chart-markers"]').text();
    expect(text).toContain('broke-api');
    expect(text).toContain('newest-api');
    expect(text).not.toContain('old-api');
    // Each change keeps its line.
    expect(w.findAll('[data-testid="chart-markers"] path')).toHaveLength(3);
  });

  it('a pill stays inside the chart on both sides, cut with its full words as a title', async () => {
    const long = 'x'.repeat(400);
    const w = mount(ViewsChart, {
      props: {
        panel: { ...chart, markers: [rollout(T0 + 3500, long, 'critical')] },
        view: 'status',
        window: WINDOW,
      },
      ...(await plugins()),
    });
    const rect = w.get('[data-testid="chart-markers"] rect');
    const x = Number(rect.attributes('x'));
    const width = Number(rect.attributes('width'));
    // jsdom has no layout: the plot is the design's width.
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(1296);
    expect(w.get('[data-testid="chart-markers"] text').text().endsWith('…')).toBe(true);
    expect(w.get('[data-testid="chart-markers"] title').text()).toContain(long);
  });

  it("a cause's title keeps its values; a phrase part that isn't a key is shown as is", async () => {
    const panel: PanelOf<'causes'> = {
      id: 'causes',
      title: 't',
      kind: 'causes',
      span: 1,
      state: 'ok',
      items: [
        {
          id: 'refused',
          share: 0.5,
          title: { key: 'appPage.causes.since', values: { at: '17:10' } },
          text: { key: 'integrations.nginx.page.causes.refused.text', values: { upstream: 'x' } },
          phrase: 'integrations.nginx.page.causes.phrase.upstream_refused|3 of 4 replicas',
          perMinute: null,
          since: null,
          severity: 'critical',
        },
      ],
    };
    const w = mount(CausesList, {
      props: { panel, window: WINDOW, shortKey: NGINX_SHORT },
      ...(await plugins()),
    });
    const c = w.get('[data-testid="cause"]').text();
    expect(c).toContain('since 17:10');
    expect(c).toContain('3 of 4 replicas');
  });

  it('a flow note keeps its values, an average reads with one decimal, an address gives way', async () => {
    const node = (id: string, value: number, sub?: string) => ({
      id,
      name: id,
      value,
      text: { key: 'appPage.rows.fine' },
      ...(sub ? { sub } : {}),
    });
    const long = 'a-very-long-database-name-that-takes-the-whole-column-room';
    const w = mount(FlowDiagram, {
      props: {
        panel: {
          id: 'flow',
          title: 't',
          kind: 'sankey',
          span: 2,
          state: 'ok',
          unit: 'count',
          pairs: true,
          note: { key: 'appPage.causes.since', values: { at: '17:10' } },
          left: [node('GET /checkout', 5.061)],
          middle: [node('www', 5.061)],
          right: [node('orders-db', 3, '10.96.148.183:3306'), node(long, 2, '10.0.0.1:5432')],
          links: [
            { from: 'GET /checkout', to: 'www', value: 5.061, failed: null },
            { from: 'www', to: 'orders-db', value: 3, failed: null },
            { from: 'www', to: long, value: 2, failed: null },
          ],
        } as PanelOf<'sankey'>,
        columns: {
          left: 'appPage.flow.aria',
          middle: 'appPage.flow.aria',
          right: 'appPage.flow.aria',
        },
      },
      ...(await plugins()),
    });
    expect(w.text()).toContain('since 17:10');
    expect(w.findAll('[data-testid="flow-ribbon"]')[0]!.attributes('aria-label')).toContain('5.1');
    expect(w.text()).not.toContain('5.061');
    const paths = w.findAll('[data-testid="flow-node-path"]').map((p) => p.text());
    expect(paths).toEqual(['10.96.148.183:3306']);
  });
});
