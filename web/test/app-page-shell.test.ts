// SPDX-License-Identifier: AGPL-3.0-only
// The application page as one definition (1.7, docs/dev/application-page.md): definitions are
// found by file, a section is drawn from its definition, the flow takes three columns, rows take
// their own numbers; and the four fixes found on the Nginx page: a value axis on every chart
// view, a tooltip as wide as its words, a card's number and words on one line, Setup's code
// scrolling sideways.
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { APP_PAGES, appPageOf } from '@/apps';
import type { Panel } from '@watchlog/api-types';
import type { PageData, SectionDef } from '@/apps/types';
import AppSection from '@/components/app-page/AppSection.vue';
import FlowDiagram from '@/components/app-page/FlowDiagram.vue';
import ItemDrawerBody from '@/components/app-page/ItemDrawerBody.vue';
import StateRows from '@/components/app-page/StateRows.vue';
import SummaryCards from '@/components/app-page/SummaryCards.vue';
import ViewsChart from '@/components/app-page/ViewsChart.vue';
import CodePanel from '@/components/panels/CodePanel.vue';
import { bigNumber, panelOf, pluralOf } from '@/lib/app-page';
import { plotScale } from '@/lib/plot-scale';
import type { PanelOf } from '@/lib/panels';
import { createPlugins } from './helpers';

const plugins = async () => {
  const { i18n, router, pinia } = await createPlugins('/');
  return { global: { plugins: [i18n, router, pinia] } };
};
const T0 = 1_764_000_000;
const WINDOW: [number, number] = [T0, T0 + 3600];
const pts = (f: (i: number) => number) =>
  Array.from({ length: 61 }, (_, i) => [T0 + i * 60, f(i)] as [number, number]);

describe('definitions', () => {
  it('are found by their file, Nginx among them, each with its items and sections', () => {
    const nginx = appPageOf('nginx');
    expect(nginx?.type).toBe('nginx');
    expect(Object.keys(nginx!.items)).toEqual(['site', 'pattern', 'upstream', 'client']);
    expect(appPageOf('no-such-type')).toBeUndefined();
    for (const def of Object.values(APP_PAGES)) {
      const ids = def.sections.flatMap((s) => ('pair' in s ? s.pair : [s])).map((s) => s.id);
      // A section's DOM id is sec-<id>: one each.
      expect(new Set(ids).size).toBe(ids.length);
      for (const j of def.jump) expect(j.id).toMatch(/^(sec|card)-/);
    }
  });

  it("Nginx's drawer titles: a URL pattern without its method, an upstream as the flow names it", () => {
    const nginx = appPageOf('nginx')!;
    const flow = {
      kind: 'sankey',
      right: [{ id: 'unix:/run/php.sock', name: 'PHP-FPM', sub: '/run/php.sock' }],
    } as unknown as PanelOf<'sankey'>;
    const page: PageData = {
      panels: [flow],
      panel: (kind) => (kind === 'sankey' ? flow : undefined) as never,
    };
    expect(nginx.items.pattern!.title!('GET /catalog/{id}', page)).toBe('/catalog/{id}');
    expect(nginx.items.upstream!.title!('unix:/run/php.sock', page)).toBe('PHP-FPM');
    expect(nginx.items.upstream!.path!('unix:/run/php.sock', page)).toBe('/run/php.sock');
  });
});

const node = (id: string, value: number, tab: string, severity?: 'critical') => ({
  id,
  name: id,
  value,
  text: { key: 'appPage.rows.fine' },
  ...(severity ? { severity } : {}),
  link: { kind: 'item' as const, tab, id, name: id },
});
const three: PanelOf<'sankey'> = {
  id: 'flow',
  title: 't',
  kind: 'sankey',
  span: 2,
  state: 'ok',
  unit: 'per_second',
  pairs: true,
  left: [node('orders-api', 30, 'client'), node('billing', 10, 'client')],
  middle: [node('q:orders', 30, 'queue', 'critical'), node('q:billing', 10, 'queue')],
  right: [node('c:worker', 10, 'client')],
  links: [
    { from: 'orders-api', to: 'q:orders', value: 30, failed: null, severity: 'critical' },
    { from: 'billing', to: 'q:billing', value: 10, failed: null },
    { from: 'q:billing', to: 'c:worker', value: 10, failed: null },
  ],
};
const COLUMNS = {
  left: 'appPage.flow.aria',
  middle: 'appPage.flow.aria',
  right: 'appPage.flow.aria',
};

describe('who uses what in three columns', () => {
  it('draws the middle column and a ribbon on each side of it, and opens a middle node', async () => {
    // jsdom has no layout: the box counts as the design's 1296 px.
    const wide = mount(FlowDiagram, {
      props: { panel: three, columns: COLUMNS },
      ...(await plugins()),
    });
    expect(wide.get('[data-testid="flow"]').attributes('data-mode')).toBe('diagram');
    expect(wide.findAll('[data-testid="flow-ribbon"]')).toHaveLength(3);
    const middle = wide.findAll('[data-column="middle"]');
    expect(middle).toHaveLength(2);
    await middle[0]!.trigger('click');
    expect(wide.emitted('open')?.[0]).toEqual(['middle', 'q:orders']);
  });

  it('is ranked lists when the data cannot say who goes where', async () => {
    const w = mount(FlowDiagram, {
      props: { panel: { ...three, pairs: false, links: [] }, columns: COLUMNS },
      ...(await plugins()),
    });
    expect(w.get('[data-testid="flow"]').attributes('data-mode')).toBe('lists');
    expect(w.findAll('[data-testid="flow-row"]')).toHaveLength(5);
    expect(w.findAll('.app-eyebrow')).toHaveLength(3);
  });
});

describe('rows with their own numbers', () => {
  it('shows each number in its unit, the last in the row’s colour', async () => {
    const panel: PanelOf<'rows'> = {
      id: 'q',
      title: 't',
      kind: 'rows',
      span: 1,
      state: 'ok',
      total: 1,
      rows: [
        {
          id: 'abc',
          name: 'SELECT … FROM orders WHERE id = ?',
          pill: { text: { key: 'appPage.rows.fine' } },
          severity: 'critical',
          values: [
            { value: 12.4, unit: 'per_second' },
            { value: 0.84, unit: 'seconds' },
          ],
        },
      ],
    };
    const w = mount(StateRows, { props: { panel }, ...(await plugins()) });
    const v = w.findAll('[data-testid="state-row-value"]');
    expect(v.map((x) => x.text())).toEqual(['12/s', '840 ms']);
    expect(v[1]!.attributes('style')).toContain('--page-red-text');
  });
});

describe('rows without rows', () => {
  it('say why and what fills them when the panel says so, else the definition’s words', async () => {
    const empty: PanelOf<'rows'> = {
      id: 'urls',
      title: 't',
      kind: 'rows',
      span: 1,
      state: 'empty',
      total: 0,
      rows: [],
    };
    const plain = mount(StateRows, {
      props: { panel: empty, noneKey: 'appPage.rows.fine' },
      ...(await plugins()),
    });
    const { en } = await import('@/i18n');
    const words = (k: string) =>
      k
        .split('.')
        .reduce<unknown>((o, x) => (o as Record<string, unknown> | undefined)?.[x], en) as string;
    expect(plain.text()).toBe(words('appPage.rows.fine'));
    const noted = mount(StateRows, {
      props: {
        panel: { ...empty, note: { key: 'appPage.chart.all' } },
        noneKey: 'appPage.rows.fine',
      },
      ...(await plugins()),
    });
    expect(noted.text()).toBe(words('appPage.chart.all'));
  });
});

describe('a section from its definition', () => {
  it('numbers it, names it, and draws an application’s own component with the page', async () => {
    const Own = defineComponent({
      props: { page: { type: Object, required: true }, window: { type: Array, required: true } },
      emits: ['open'],
      setup(props, { emit }) {
        return () =>
          h(
            'button',
            {
              'data-testid': 'own',
              onClick: () => emit('open', { kind: 'item', tab: 'group', id: 'audit' }),
            },
            String((props.page as PageData).panels.length),
          );
      },
    });
    const def: SectionDef = {
      kind: 'custom',
      id: 'lag',
      titleKey: 'appPage.chart.all',
      component: Own,
    };
    const page: PageData = { panels: [], panel: (k) => panelOf([], k) as never };
    const w = mount(AppSection, {
      props: { def, index: '02', page, window: WINDOW, type: 'kafka', upCards: [], restCards: [] },
      ...(await plugins()),
    });
    expect(w.get('section').attributes('id')).toBe('sec-lag');
    expect(w.get('[data-testid="section-header"]').text()).toContain('02');
    await w.get('[data-testid="own"]').trigger('click');
    expect(w.emitted('open')?.[0]?.[0]).toEqual({ kind: 'item', tab: 'group', id: 'audit' });
  });
});

describe('a cause that names a workload (1.22.1)', () => {
  it("opens the workload's page; a cause with an item still opens its drawer", async () => {
    const causes: PanelOf<'causes'> = {
      id: 'causes',
      title: 't',
      kind: 'causes',
      span: 1,
      state: 'ok',
      items: [
        {
          id: 'noServer:shop-api-9898@kubernetes',
          share: 0.9,
          title: {
            key: 'integrations.traefik.page.causes.noServer.title',
            values: { name: 'shop/api' },
          },
          text: {
            key: 'integrations.traefik.page.causes.noServer.text',
            values: { name: 'shop/api' },
          },
          phrase: 'traefik_entrypoint_requests_total{code="503"}',
          perMinute: 10,
          since: null,
          severity: 'critical',
          link: { kind: 'workload', id: 'shop/Deployment/api', name: 'api' },
        },
        {
          id: 'backend5xx:shop-cart-80@kubernetes',
          share: 0.1,
          title: {
            key: 'integrations.traefik.page.causes.backend5xx.title',
            values: { name: 'cart' },
          },
          text: {
            key: 'integrations.traefik.page.causes.backend5xx.text',
            values: { name: 'cart' },
          },
          phrase: 'x',
          perMinute: 1,
          since: null,
          severity: 'warning',
          link: { kind: 'item', tab: 'service', id: 'shop-cart-80@kubernetes', name: 'cart' },
        },
      ],
    };
    const def: SectionDef = { kind: 'causes', id: 'causes', titleKey: 'appPage.chart.all' };
    const page: PageData = { panels: [causes], panel: (k) => panelOf([causes], k) as never };
    const w = mount(AppSection, {
      props: {
        def,
        index: '03',
        page,
        window: WINDOW,
        type: 'traefik',
        upCards: [],
        restCards: [],
      },
      ...(await plugins()),
    });
    const [api, cart] = w.findAll('[data-testid="cause"]');
    expect(api!.attributes('disabled')).toBeUndefined();
    await api!.trigger('click');
    expect(w.emitted('go')?.[0]).toEqual([
      { kind: 'workload', id: 'shop/Deployment/api', name: 'api' },
    ]);
    expect(w.emitted('open')).toBeUndefined();
    await cart!.trigger('click');
    expect(w.emitted('open')?.[0]?.[0]).toEqual({
      kind: 'item',
      tab: 'service',
      id: 'shop-cart-80@kubernetes',
    });
  });
});

describe('the four fixes found on the Nginx page', () => {
  const chart: PanelOf<'chart'> = {
    id: 'chart',
    title: 't',
    kind: 'chart',
    span: 2,
    state: 'ok',
    markers: [],
    views: [
      {
        id: 'status',
        titleKey: 'appPage.chart.all',
        unit: 'per_second',
        totalKey: 'appPage.chart.all',
        series: [
          {
            id: 'ok',
            nameKey: 'appPage.chart.all',
            tone: 'green',
            stacked: true,
            points: pts(() => 100),
          },
          {
            id: 'bad',
            nameKey: 'appPage.rows.fine',
            tone: 'red',
            stacked: true,
            points: pts(() => 5),
          },
        ],
      },
      {
        id: 'bandwidth',
        titleKey: 'appPage.chart.all',
        unit: 'bytes_per_second',
        series: [
          { id: 'in', nameKey: 'appPage.chart.all', tone: 'blue', points: pts((i) => 12_000 + i) },
        ],
      },
    ],
  };

  it('every chart view has a value axis, wide enough for its unit', async () => {
    for (const view of ['status', 'bandwidth']) {
      const w = mount(ViewsChart, {
        props: { panel: chart, view, window: WINDOW },
        ...(await plugins()),
      });
      const ticks = w.findAll('[data-testid="chart-value-tick"]');
      expect(ticks.length, view).toBeGreaterThan(1);
      if (view === 'bandwidth') {
        expect(ticks.some((t) => /KB\/s/.test(t.text()))).toBe(true);
        expect(ticks.map((t) => t.text())).not.toContain('0.0 B/s');
      }
      w.unmount();
    }
  });

  it('a series named by the data (a consumer group) is drawn by its name, in the legend and the tooltip', async () => {
    const lag: PanelOf<'chart'> = {
      ...chart,
      views: [
        {
          id: 'lag',
          titleKey: 'appPage.chart.all',
          unit: 'count',
          series: [
            { id: 'g:audit', name: 'audit', tone: 'red', points: pts(() => 1200) },
            { id: 'g:billing', name: 'billing', tone: 'blue', points: pts(() => 3) },
          ],
        },
      ],
    };
    const w = mount(ViewsChart, {
      props: { panel: lag, view: 'lag', window: WINDOW },
      ...(await plugins()),
      attachTo: document.body,
    });
    expect(w.get('[data-testid="legend-g:audit"]').text()).toContain('audit');
    const svg = w.get('[data-testid="chart-plot"]');
    await svg.trigger('focus');
    await svg.trigger('keydown', { key: 'ArrowRight' });
    expect(w.get('[data-testid="chart-tooltip"]').text()).toContain('billing');
    w.unmount();
  });

  it('the tooltip is as wide as its words and never cuts a name or wraps a number', async () => {
    const w = mount(ViewsChart, {
      props: { panel: chart, view: 'status', window: WINDOW },
      ...(await plugins()),
      attachTo: document.body,
    });
    const svg = w.get('[data-testid="chart-plot"]');
    await svg.trigger('focus');
    await svg.trigger('keydown', { key: 'ArrowRight' });
    const tip = w.get('[data-testid="chart-tooltip"]');
    expect(tip.classes()).toContain('w-max');
    expect(tip.html()).not.toContain('truncate');
    const values = tip.findAll('.tabular-nums');
    expect(values.length).toBeGreaterThan(1);
    for (const v of values) expect(v.classes()).toContain('whitespace-nowrap');
    w.unmount();
  });

  it("a card's number stays on one line; its words wrap to two lines before they are cut", async () => {
    const cards: PanelOf<'summaries'>['cards'] = [
      {
        id: 'nginx',
        titleKey: 'appPage.chart.all',
        value: 0,
        unit: 'ratio',
        words: { key: 'appPage.rows.fail', values: { pct: 0 } },
        text: { key: 'appPage.rows.fine' },
        bar: [],
        legend: [],
        open: 'connections',
      },
    ];
    const w = mount(SummaryCards, { props: { cards }, ...(await plugins()) });
    const line = w.get('[data-testid="summary-number"]');
    const [number, words] = line.findAll(':scope > span');
    expect(number!.classes()).toEqual(expect.arrayContaining(['shrink-0', 'whitespace-nowrap']));
    expect(words!.classes()).toEqual(expect.arrayContaining(['line-clamp-2', 'min-w-0']));
    expect(words!.attributes('title')).toBe(words!.text());
  });

  it("Setup's code keeps its lines and scrolls sideways", async () => {
    const panel = {
      id: 'format',
      title: 't',
      kind: 'code',
      span: 2,
      state: 'ok',
      code: "log_format watchlog '$remote_addr - $request_time $upstream_response_time';",
    } as PanelOf<'code'>;
    const w = mount(CodePanel, { props: { panel }, ...(await plugins()) });
    const pre = w.get('pre');
    expect(pre.classes()).toContain('overflow-x-auto');
    expect(pre.classes()).not.toContain('whitespace-pre-wrap');
  });
});

describe('units', () => {
  it('bytes in B, KB, MB, GB and TB, on the axis and in the tooltip, like a rate without its /s', async () => {
    expect(bigNumber(2_000_000_000, 'bytes')).toEqual({ n: '1.9', u: ' GB' });
    expect(bigNumber(512, 'bytes')).toEqual({ n: '512', u: ' B' });
    expect(bigNumber(3 * 1024 ** 4, 'bytes')).toEqual({ n: '3.0', u: ' TB' });
    expect(bigNumber(12_288, 'bytes_per_second')).toEqual({ n: '12.0', u: ' KB/s' });
    const memory: PanelOf<'chart'> = {
      id: 'chart',
      title: 't',
      kind: 'chart',
      span: 2,
      state: 'ok',
      markers: [],
      views: [
        {
          id: 'memory',
          titleKey: 'appPage.chart.all',
          unit: 'bytes',
          series: [{ id: 'used', name: 'used', tone: 'blue', points: pts(() => 2_000_000_000) }],
        },
      ],
    };
    const w = mount(ViewsChart, {
      props: { panel: memory, view: 'memory', window: WINDOW },
      ...(await plugins()),
      attachTo: document.body,
    });
    const ticks = w.findAll('[data-testid="chart-value-tick"]').map((t) => t.text());
    expect(ticks.some((t) => /GB$/.test(t))).toBe(true);
    expect(ticks.join(' ')).not.toMatch(/\d{4,}/);
    const svg = w.get('[data-testid="chart-plot"]');
    await svg.trigger('focus');
    await svg.trigger('keydown', { key: 'ArrowRight' });
    expect(w.get('[data-testid="chart-tooltip"]').text()).toContain('1.9 GB');
    w.unmount();
  });
});

describe("a drawer's cards", () => {
  it('say a byte rate, bytes and a count in their units, three parts at most', async () => {
    const cards = {
      id: 'clients',
      title: 't',
      kind: 'cards',
      span: 2,
      state: 'ok',
      items: [
        {
          name: 'orders-api',
          state: { key: 'appPage.rows.fine' },
          rows: [
            { labelKey: 'appPage.chart.all', value: 15_639, unit: 'bytes_per_second' },
            { labelKey: 'appPage.chart.all', value: 1_204, unit: 'count' },
            { labelKey: 'appPage.chart.all', value: 3 * 1024 ** 3, unit: 'bytes' },
            { labelKey: 'appPage.chart.all', value: 77_777, unit: 'count' },
          ],
        },
      ],
    } as unknown as Panel;
    const w = mount(ItemDrawerBody, {
      props: { panels: [cards], window: WINDOW, alerting: false },
      ...(await plugins()),
    });
    const text = w.get('[data-testid="drawer-card"]').text();
    expect(text).toMatch(/15\.3 KB\/s · \S+ 1,204/);
    expect(text).toContain('3.0 GB');
    expect(text).not.toContain('77,777'); // a fourth part waits for the drawer's own rows
    expect(text).not.toMatch(/15639|3221225472/);
  });
});

describe('durations and long names (shared requests from the queues group)', () => {
  it('a duration reads in minutes and hours from 90 s, in a card with its unit and in a row', async () => {
    expect(bigNumber(4985, 'seconds')).toEqual({ n: '1 h 23 min', u: '' });
    expect(bigNumber(480, 'seconds')).toEqual({ n: '8 min', u: '' });
    expect(bigNumber(0.84, 'seconds')).toEqual({ n: '840', u: ' ms' });
    expect(bigNumber(0, 'seconds')).toEqual({ n: '0', u: ' s' });
    const card = mount(SummaryCards, {
      props: {
        cards: [
          {
            id: 'persistence',
            titleKey: 'appPage.chart.all',
            value: 2.5 * 1024 ** 3,
            unit: 'bytes',
            words: { key: 'appPage.chart.all' },
            text: { key: 'appPage.rows.fine' },
            bar: [],
            legend: [],
            open: 'persistence',
          },
        ],
      },
      ...(await plugins()),
    });
    expect(card.get('[data-testid="summary-number"]').text()).toContain('2.5 GB');
    const rows: PanelOf<'rows'> = {
      id: 'groups',
      title: 't',
      kind: 'rows',
      span: 1,
      state: 'ok',
      total: 1,
      rows: [
        {
          id: 'audit',
          name: 'audit',
          pill: { text: { key: 'appPage.rows.fine' } },
          values: [{ value: 480, unit: 'seconds' }],
        },
      ],
    };
    const w = mount(StateRows, { props: { panel: rows }, ...(await plugins()) });
    expect(w.get('[data-testid="state-row-value"]').text()).toBe('8 min');
  });

  it('a row’s name keeps its room; the sparkline gives way in a narrow section', async () => {
    const rows: PanelOf<'rows'> = {
      id: 'prefixes',
      title: 't',
      kind: 'rows',
      span: 1,
      state: 'ok',
      total: 1,
      rows: [
        {
          id: 'cart',
          name: 'cart:{id}:items',
          pill: { text: { key: 'appPage.rows.fine' } },
          values: [{ value: 1, unit: 'bytes' }],
          spark: [[T0, 1]],
        },
      ],
    };
    const w = mount(StateRows, { props: { panel: rows }, ...(await plugins()) });
    const name = w
      .findAll('[data-testid="state-row"] > span')
      .find((s) => s.text().startsWith('cart'))!;
    expect(name.classes()).toContain('min-w-[min(16ch,30%)]');
    // A row with its own numbers drops the trend line in a narrow section, never a dash.
    const spark = w.get('[data-testid="state-row"] svg');
    expect(spark.classes()).toContain('@max-[40rem]:hidden');
    expect(w.get('[data-testid="state-rows"]').classes()).toContain('@container');
  });
});

describe('ticks, flow labels and shares (shared requests from the databases group)', () => {
  it('a count draws whole-number ticks, each label once', () => {
    const at = (values: number[], unit: string) =>
      plotScale(values, { unit, fromZero: true, bottom: 200, top: 0 }).ticks.map((t) => t.label);
    expect(at([0, 0.2, 0.4], 'count')).toEqual(['0', '1']);
    const sessions = at([0, 1, 2, 3], 'count');
    expect(new Set(sessions).size).toBe(sessions.length);
    expect(sessions.every((l) => /^\d+$/.test(l))).toBe(true);
    // Fractional units keep their decimals.
    expect(at([0, 0.2, 0.4], 'ratio')).toContain('20%');
  });

  it('a long name is cut to its column with the full text as a title; a share reads as %', async () => {
    const long = 'SELECT * FROM events WHERE tenant_id = $1 AND created_at > $2 ORDER BY id';
    const w = mount(FlowDiagram, {
      props: {
        panel: {
          ...three,
          unit: 'ratio',
          left: [node(long, 0.61, 'client'), node('billing', 0.1, 'client')],
          links: [
            { from: long, to: 'q:orders', value: 0.61, failed: null },
            { from: 'billing', to: 'q:billing', value: 0.1, failed: null },
            { from: 'q:billing', to: 'c:worker', value: 0.1, failed: null },
          ],
        },
        columns: COLUMNS,
      },
      ...(await plugins()),
    });
    const first = w.findAll('[data-testid="flow-node"]')[0]!;
    const label = first.findAll('text')[0]!.text();
    expect(label.endsWith('…')).toBe(true);
    expect(label.length).toBeLessThan(long.length);
    expect(first.get('title').text()).toContain(long);
    expect(first.attributes('aria-label')).toContain(long);
    expect(w.findAll('[data-testid="flow-ribbon"]')[0]!.attributes('aria-label')).toContain('61%');
  });
});

describe('a byte axis', () => {
  it('steps in the unit it is read in', () => {
    const MB = 1024 ** 2;
    const labels = plotScale([0, 10 * MB, 64 * MB], {
      unit: 'bytes',
      fromZero: false,
      bottom: 200,
      top: 0,
    }).ticks.map((t) => t.label);
    expect(labels.every((l) => /^\d+ MB$/.test(l))).toBe(true);
    expect(labels).toContain('64 MB');
  });
});

describe('a rate that peaks between ticks', () => {
  it('gets a tick above its peak, never a lone "0/s"', () => {
    const labels = plotScale([18, 20, 22, 40, 41], {
      unit: 'per_second',
      fromZero: true,
      bottom: 240,
      top: 43,
    }).ticks.map((t) => t.label);
    expect(labels).toEqual(['0/s', '50/s']);
  });
});

describe('one of a thing', () => {
  it('reads in the singular: the list link, a card word, a count in a text', async () => {
    expect(pluralOf({ n: 1 })).toBe(1);
    expect(pluralOf({ of: 1 })).toBe(1);
    expect(pluralOf({}, 3)).toBe(3);
    expect(pluralOf(undefined)).toBe(2);
    const rows: PanelOf<'rows'> = {
      id: 'queues',
      title: 't',
      kind: 'rows',
      span: 1,
      state: 'ok',
      total: 1,
      more: { key: 'integrations.rabbitmq.page.rows.all', tab: 'queues' },
      rows: [{ id: 'orders', name: 'orders', pill: { text: { key: 'appPage.rows.fine' } } }],
    };
    const w = mount(StateRows, { props: { panel: rows }, ...(await plugins()) });
    expect(w.get('[data-testid="rows-all"]').text()).toBe('1 queue →');
  });
});

describe('a node whose own value is unknown', () => {
  it('is drawn as tall as its ribbons, so they stay inside the card', async () => {
    const w = mount(FlowDiagram, {
      props: {
        panel: {
          ...three,
          left: [],
          // A topic with no "in" rate (– in) that two groups still read.
          middle: [node('t:orders', 0, 'topic')],
          right: [node('g:billing', 100, 'group'), node('g:audit', 43, 'group')],
          links: [
            { from: 't:orders', to: 'g:billing', value: 100, failed: null },
            { from: 't:orders', to: 'g:audit', value: 43, failed: null },
          ],
        },
        columns: COLUMNS,
      },
      ...(await plugins()),
    });
    const H = Number(w.get('svg').attributes('viewBox')!.split(' ')[3]);
    const ribbons = w.findAll('[data-testid="flow-ribbon"]');
    expect(ribbons).toHaveLength(2);
    for (const r of ribbons) {
      const n = (r.find('path').exists() ? r.get('path') : r)
        .attributes('d')!
        .match(/-?[\d.]+/g)!
        .map(Number);
      expect(Math.max(...n.filter((_, i) => i % 2 === 1))).toBeLessThanOrEqual(H);
    }
  });
});
