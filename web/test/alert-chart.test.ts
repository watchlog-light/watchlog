// SPDX-License-Identifier: AGPL-3.0-only
// An alert's chart in the web: markers, shaded ranges, thresholds, state timelines and
// dates (never a raw ISO timestamp).
import { mount } from '@vue/test-utils';
import type { AlertChart } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import StateTimeline from '@/components/alerts/StateTimeline.vue';
import { createAppI18n } from '@/i18n';
import {
  chartAreas,
  chartMarkers,
  conditionThresholds,
  markerLegend,
  panelSeries,
} from '@/lib/alert-chart';
import { formatWhen } from '@/lib/format';
import { createPlugins } from './helpers';

const i18n = createAppI18n();
const t = i18n.global.t as (k: string, v?: Record<string, unknown>) => string;
const at = (hhmm: string) => Date.parse(`2026-11-01T${hhmm}:00`) / 1000;

describe('dates on the alert page', () => {
  it('shows the time for today and the date with it for another day', () => {
    const now = Date.parse('2026-11-01T23:00:00');
    expect(formatWhen(new Date('2026-11-01T21:42:00').toISOString(), now)).toBe('21:42');
    expect(formatWhen(new Date('2026-10-31T21:42:00').toISOString(), now)).toBe('Oct 31, 21:42');
  });
});

describe('chart decorations', () => {
  const chart = {
    window: { from: at('20:00'), to: at('23:00') },
    panels: [],
    markers: [
      { ts: at('21:45'), kind: 'started' },
      { ts: at('21:45'), kind: 'fired' },
      {
        ts: at('21:46'),
        kind: 'notification',
        channel: 'ops slack',
        status: 'failed',
        messageKind: 'firing',
      },
      { ts: at('22:10'), kind: 'oom' },
      { ts: at('21:42'), kind: 'lastData' },
    ],
    firing: { from: at('21:45'), to: at('23:00') },
    episodes: [{ from: at('20:10'), to: at('20:20') }],
    gaps: [{ from: at('21:00'), to: at('21:30') }],
    silent: { from: at('21:42'), to: at('23:00') },
    ruleChanged: null,
  } as AlertChart;
  const now = Date.parse('2026-11-01T23:00:00');

  it('names every marker in words, with a colour that agrees', () => {
    const m = chartMarkers(chart, 'warning', t, now);
    expect(m.map((x) => x.label)).toEqual([
      'Condition started 21:45',
      'Fired 21:45',
      'Firing to ops slack · Failed 21:46',
      'OOM kill 22:10',
      'Last data 21:42',
    ]);
    expect(m.map((x) => x.colorToken)).toEqual([
      '--text-subtle',
      '--warning',
      '--critical',
      '--critical',
      '--warning',
    ]);
  });

  it('shades the firing period in its severity, earlier episodes faintly, gaps and silence', () => {
    const a = chartAreas(chart, 'critical', t);
    expect(a.map((x) => [x.label, x.colorToken])).toEqual([
      ['Earlier episode', '--text-subtle'],
      ['Firing', '--critical'],
      ['No data', '--critical'],
      ['Alerting not running', '--text-subtle'],
    ]);
    expect(a[0]!.opacity).toBeLessThan(a[1]!.opacity);
  });

  it('lists repeated OOM kills as one line, the chart still marks each', () => {
    const many = {
      ...chart,
      markers: [
        { ts: at('17:00'), kind: 'started' },
        ...['17:41', '18:00', '18:30', '20:06'].map((hm) => ({ ts: at(hm), kind: 'oom' })),
      ],
    } as AlertChart;
    const markers = chartMarkers(many, 'warning', t, now);
    expect(markers).toHaveLength(5);
    expect(markerLegend(many, markers, t, now)).toEqual([
      'Condition started 17:00',
      '4 OOM kills, 17:41–20:06',
    ]);
  });

  it('labels thresholds in the rule unit, the same in the editor and on alert pages', () => {
    expect(conditionThresholds({ value: 0.85, critical: 0.95 }, 'ratio', t)).toEqual([
      { value: 0.85, label: 'Warning 85%', colorToken: '--warning' },
      { value: 0.95, label: 'Critical 95%', colorToken: '--critical' },
    ]);
    expect(conditionThresholds({ value: 512 * 2 ** 20 }, 'bytes', t)[0]!.label).toBe(
      'Warning 512 MiB',
    );
  });
});

describe('StateTimeline', () => {
  it('places segments on the window with an icon, words and a legend', () => {
    const w = mount(StateTimeline, {
      props: {
        window: { from: 0, to: 1000 },
        rows: [
          {
            name: 'Ready',
            segments: [
              { from: -100, to: 250, state: 'True', tone: 'ok' },
              { from: 250, to: 1000, state: 'False', tone: 'critical' },
            ],
          },
        ],
      },
      global: { plugins: [i18n] },
    });
    const segs = w.findAll('[data-testid="state-segment"]');
    // Clipped to the window: 0–25 % and 25–100 %.
    expect(segs.map((s) => s.attributes('style'))).toEqual([
      'left: 0%; width: 25%;',
      'left: 25%; width: 75%;',
    ]);
    expect(segs[1]!.attributes('title')).toMatch(/^False /);
    expect(segs.every((s) => s.find('svg').exists())).toBe(true);
    expect(w.get('[data-testid="state-legend"]').text()).toBe('True False');
  });
});

describe('an alert older than the metrics store keeps (ADR-313)', () => {
  const day = 86_400;
  const nowS = Math.floor(Date.now() / 1000);
  const memory = (points: [number, number | null][]) => ({
    id: 'memory' as const,
    kind: 'line' as const,
    metric: null,
    unit: 'bytes',
    lines: points.length ? [{ name: 'main', points }] : [],
    thresholds: [],
    rows: [],
    more: 0,
  });
  const chartAt = (toS: number, panel = memory([]), keptDays: number | null = 7) =>
    ({
      window: { from: toS - 3600, to: toS },
      panels: [panel],
      markers: [],
      firing: null,
      episodes: [],
      gaps: [],
      silent: null,
      keptDays,
      ruleChanged: null,
    }) as unknown as AlertChart;
  async function draw(chart: AlertChart) {
    const { default: AlertChartView } = await import('@/components/alerts/AlertChart.vue');
    const plugins = await createPlugins();
    return mount(AlertChartView, {
      props: { chart, severity: 'warning', loading: false, error: false },
      global: {
        plugins: [plugins.pinia, plugins.router, plugins.i18n],
        stubs: { TimeSeriesChart: { template: '<div />' } },
      },
    });
  }

  it('says so in one line instead of empty boxes', async () => {
    const w = await draw(chartAt(nowS - 9 * day));
    expect(w.get('[data-testid="alert-chart-aged"]').text()).toBe(
      'Metrics are kept for 7 days here, and this alert is older, so there is nothing left to draw.',
    );
    expect(w.find('[data-testid="alert-chart-memory"]').exists()).toBe(false);
  });

  it('draws the chart when there is data, when it is recent, or when the store says nothing', async () => {
    const recent = await draw(chartAt(nowS - 2 * day));
    expect(recent.find('[data-testid="alert-chart-aged"]').exists()).toBe(false);
    expect(recent.find('[data-testid="alert-chart-memory"]').exists()).toBe(true);
    const data = await draw(chartAt(nowS - 9 * day, memory([[nowS - 9 * day, 1e6]])));
    expect(data.find('[data-testid="alert-chart-aged"]').exists()).toBe(false);
    const unknown = await draw(chartAt(nowS - 9 * day, memory([]), null));
    expect(unknown.find('[data-testid="alert-chart-aged"]').exists()).toBe(false);
  });
});

// Green means healthy (ADR-327): an alert's line is neutral until its problem starts.
describe('the colour of a problem', () => {
  const line = (name: string) => ({ name, points: [[at('21:00'), 1]] });
  const panel = (...names: string[]) =>
    ({ id: 'metric', kind: 'line', lines: names.map(line), rows: [], thresholds: [] }) as never;
  const chart = (over: boolean) =>
    ({
      markers: [
        { ts: at('21:12'), kind: 'started' },
        { ts: at('21:17'), kind: 'fired' },
        ...(over ? [{ ts: at('21:44'), kind: 'resolved' }] : []),
      ],
      firing: { from: at('21:17'), to: at('21:44') },
    }) as AlertChart;

  it('starts with the condition and goes on while the alert fires', () => {
    const [s] = panelSeries(panel('orders'), t, { chart: chart(false), severity: 'warning' });
    expect(s!.problem).toEqual({ from: at('21:12'), to: null, colorToken: '--warning' });
    expect(s!.colorToken).toBe('--text-subtle');
  });
  it('ends when the alert resolved', () => {
    const [s] = panelSeries(panel('orders'), t, { chart: chart(true), severity: 'critical' });
    expect(s!.problem).toEqual({ from: at('21:12'), to: at('21:44'), colorToken: '--critical' });
  });
  it('never draws several lines in the palette’s green', () => {
    const lines = panelSeries(panel('a', 'b'), t, { chart: chart(false), severity: 'warning' });
    expect(lines.map((s) => s.colorToken)).toEqual(['--chart-2', '--chart-3']);
    expect(lines.every((s) => !s.problem)).toBe(true);
  });
});
