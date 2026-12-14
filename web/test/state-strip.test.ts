// SPDX-License-Identifier: AGPL-3.0-only
// The state strip of an alert on a state (1.13, ADR-286): a failed service, a crash loop, a gone
// process group shows its running and failed stretches, restarts and the cause's moments on one
// thin track, with a one-line summary, instead of a 0/1 chart.
import { mount } from '@vue/test-utils';
import type { AlertChartPanel, Causes } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import AlertChart from '@/components/alerts/AlertChart.vue';
import StateStrip from '@/components/alerts/StateStrip.vue';
import { createAppI18n } from '@/i18n';
import { stripMarks } from '@/lib/cause-chain';
import { causeUsage, say } from '@/lib/causes';
import {
  placeSegments,
  stripAxis,
  stripSummary,
  stripTitle,
  stripTotals,
  type StripRow,
} from '@/lib/state-strip';

const i18n = createAppI18n();
const t = i18n.global.t as (k: string, v?: Record<string, unknown>, n?: number) => string;
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);
const words = (l: Parameters<typeof say>[1]) =>
  say(tr, {
    ...l,
    values: Object.fromEntries(
      Object.entries(l.values).map(([k, v]) => [
        k,
        v && typeof v === 'object' && 'key' in v ? say(tr, v as Parameters<typeof say>[1]) : v,
      ]),
    ),
  });

const T0 = Date.parse('2026-12-14T10:00:00Z') / 1000;
const w = { from: T0, to: T0 + 3600 };
/** Running 46 minutes, then failed 14 minutes with 5 restarts, like invoices.service. */
const failedUnit: StripRow = {
  name: 'invoices.service',
  segments: [
    { from: T0 - 600, to: T0 + 46 * 60, state: 'running', tone: 'ok' },
    { from: T0 + 46 * 60, to: T0 + 3600, state: 'failed', tone: 'critical' },
  ],
  ticks: [47, 49, 52, 55, 58].map((m) => T0 + m * 60),
};

describe('the strip in words', () => {
  it('totals each state inside the window only, and the restarts in it', () => {
    const tot = stripTotals(failedUnit, w);
    expect(tot.running).toBe(46 * 60);
    expect(tot.failed).toBe(14 * 60);
    expect(tot.restarts).toBe(5);
    // A narrower window cuts the stretches and drops the restarts outside it.
    const half = stripTotals(failedUnit, { from: T0 + 50 * 60, to: T0 + 3600 });
    expect(half.running).toBe(0);
    expect(half.restarts).toBe(3);
  });

  it('says it in one line: "Running 46m · Failed 14m, 5 restarts"', () => {
    const parts = stripSummary(failedUnit, w);
    expect(parts.map((p) => p.state)).toEqual(['running', 'failed']);
    expect(parts.map(words)).toEqual(['Running 46m', 'Failed 14m, 5 restarts']);
  });

  it('a row that restarts but never counts as failed names its restarts on their own', () => {
    const row: StripRow = {
      name: 'api-1',
      segments: [{ from: T0, to: T0 + 3600, state: 'running', tone: 'ok' }],
      ticks: [T0 + 600],
    };
    expect(stripSummary(row, w).map(words)).toEqual(['Running 1h', '1 restart']);
  });

  it('no data says nothing rather than a made-up state', () => {
    expect(stripSummary({ name: 'x', segments: [] }, w)).toEqual([]);
  });

  it('places stretches as percentages of the window, a short one still visible', () => {
    const row: StripRow = {
      name: 'x',
      segments: [
        { from: T0 - 100, to: T0 + 1800, state: 'running', tone: 'ok' },
        { from: T0 + 1800, to: T0 + 1801, state: 'failed', tone: 'critical' },
        { from: T0 + 9000, to: T0 + 9600, state: 'failed', tone: 'critical' },
      ],
    };
    const p = placeSegments(row, w);
    expect(p).toHaveLength(2);
    expect(p[0]).toMatchObject({ left: 0, width: 50, from: T0 });
    expect(p[1]!.left).toBe(50);
    expect(p[1]!.width).toBeGreaterThanOrEqual(0.4);
  });

  it('the axis ends "now" only while the window ends now', () => {
    const a = stripAxis(w, w.to + 30);
    expect(a).toHaveLength(5);
    expect(a.map((x) => x.ts)).toEqual([0, 900, 1800, 2700, 3600].map((s) => T0 + s));
    expect(a.at(-1)!.now).toBe(true);
    expect(stripAxis(w, w.to + 3600).some((x) => x.now)).toBe(false);
  });

  it('titles the last hour, another span, or a past window by its times', () => {
    const fmt = (iso: string) => iso.slice(11, 16);
    expect(words(stripTitle('invoices.service', w, fmt, w.to))).toBe('invoices.service, last hour');
    expect(words(stripTitle('api', { from: T0, to: T0 + 7200 }, fmt, T0 + 7200))).toBe(
      'api, last 2h',
    );
    expect(words(stripTitle('api', { from: T0 - 86400, to: T0 }, fmt, T0))).toBe('api, last 24h');
    expect(words(stripTitle('api', w, fmt, w.to + 86400))).toBe('api, 10:00–11:00');
  });
});

describe('StateStrip', () => {
  const panel = {
    id: 'state',
    kind: 'state',
    unit: 'none',
    series: [],
    rows: [failedUnit],
  } as unknown as AlertChartPanel;

  const mountStrip = (marks?: { ts: number; label: string }[]) =>
    mount(StateStrip, {
      props: { panel, window: w, now: w.to, marks },
      global: { plugins: [i18n] },
    });

  it('draws the stretches, a tick per restart, the summary and the axis', () => {
    const wrap = mountStrip();
    expect(wrap.get('[data-testid="strip-row"] h3').text()).toBe('invoices.service, last hour');
    expect(wrap.get('[data-testid="strip-summary"]').text()).toMatch(
      /Running 46m\s*·\s*Failed 14m, 5 restarts/,
    );
    const segs = wrap.findAll('[data-testid="strip-segment"]');
    expect(segs.map((s) => s.attributes('data-state'))).toEqual(['running', 'failed']);
    expect(segs[1]!.classes()).toContain('bg-critical/80');
    expect(wrap.findAll('[data-testid="strip-tick"]')).toHaveLength(5);
    expect(wrap.get('[data-testid="strip-axis"]').text()).toMatch(/now$/);
    // Not by colour alone: the track has words, and the stretches are a list.
    expect(wrap.get('[data-testid="strip-track"]').attributes('aria-label')).toBe(
      'invoices.service: Running 46m, Failed 14m, 5 restarts',
    );
    expect(wrap.get('ul.sr-only').text()).toContain('5 restarts');
  });

  it("marks the cause's moment with its words, and leaves out a moment outside the window", () => {
    const wrap = mountStrip([
      { ts: T0 + 45 * 60, label: 'new release · 10:45' },
      { ts: T0 - 7200, label: 'change · 08:00' },
    ]);
    const marks = wrap.findAll('[data-testid="strip-mark"]');
    expect(marks.map((m) => m.text())).toEqual(['new release · 10:45']);
    // Past the middle the words sit to the left of the line, so they never run off the edge.
    expect(marks[0]!.attributes('style')).toContain('right:');
  });

  it('a moment right beside one already shown is left out, so no words overlap', () => {
    const wrap = mountStrip([
      { ts: T0 + 45 * 60, label: 'new release · 10:45' },
      { ts: T0 + 46 * 60, label: 'restart · 10:46' },
      { ts: T0 + 10 * 60, label: 'change · 10:10' },
    ]);
    expect(wrap.findAll('[data-testid="strip-mark"]').map((m) => m.text())).toEqual([
      'new release · 10:45',
      'change · 10:10',
    ]);
  });
});

describe('the usage chart under a state strip (ADR-287)', () => {
  const line = (id: string) =>
    ({
      id,
      kind: 'line',
      metric: null,
      unit: id === 'cpu' ? 'cores' : 'bytes',
      lines: [{ name: 'invoices.service', points: [[T0, 1]] }],
      thresholds: [{ kind: 'limit', value: 2 }],
      rows: [],
      more: 0,
    }) as unknown as AlertChartPanel;
  const strip = {
    id: 'state',
    kind: 'state',
    rows: [failedUnit],
    more: 0,
  } as unknown as AlertChartPanel;
  const chartOf = (panels: AlertChartPanel[]) => ({
    window: w,
    panels,
    markers: [],
    firing: null,
    episodes: [],
    gaps: [],
    silent: null,
    ruleChanged: null,
  });
  const shown = (panels: AlertChartPanel[], usage?: 'cpu' | 'memory' | null) =>
    mount(AlertChart, {
      props: { chart: chartOf(panels) as never, severity: 'critical', usage },
      global: {
        plugins: [i18n],
        stubs: {
          TimeSeriesChart: {
            props: ['title'],
            template: '<div class="chart-stub">{{ title }}</div>',
          },
        },
      },
    })
      .findAll('.chart-stub, [data-testid="strip-row"]')
      .map((x) => (x.classes('chart-stub') ? x.text() : 'strip'));

  it('shows the strip alone unless the likely cause is about memory or CPU', () => {
    const panels = [strip, line('cpu'), line('memory')];
    expect(shown(panels)).toEqual(['strip']);
    expect(shown(panels, null)).toEqual(['strip']);
    expect(shown(panels, 'memory')).toEqual(['strip', 'Memory']);
    expect(shown(panels, 'cpu')).toEqual(['strip', 'CPU']);
    // A chart on a number keeps all its panels.
    expect(shown([line('cpu'), line('memory')])).toEqual(['CPU', 'Memory']);
  });

  it('memory at its limit and CPU throttling pick their chart; every other cause none', () => {
    for (const c of ['oom_limit', 'oom_limit_restarts', 'oom_limit_last', 'bad_change_oom'])
      expect(causeUsage(c)).toBe('memory');
    for (const c of ['cpu_throttled', 'cpu_throttled_share']) expect(causeUsage(c)).toBe('cpu');
    // The node's or the host's memory, a dependency's, a consumer's: not this object's limit.
    for (const c of [
      'server_oom',
      'node_or_host_oom_no_limit',
      'node_or_host_oom_host_full',
      'dependency_down_oom',
      'cpu_throttled_dependency',
      'app_consumer_oom',
      'bad_change_crash',
      'crash_exit',
      'possible',
      undefined,
    ])
      expect(causeUsage(c)).toBeNull();
  });
});

describe("the cause's moments on the strip", () => {
  const step = (code: string, at: string, facts: Record<string, unknown> = {}) => ({
    object: { kind: 'service', ref: 'demo-server/invoices.service', name: 'invoices.service' },
    source: 'systemd',
    code,
    facts,
    at,
    since: null,
    next: null,
  });
  const causes = (chain: ReturnType<typeof step>[]) =>
    ({
      state: 'likely',
      causes: [{ rule: 'r', code: 'c', facts: {}, strength: 'likely', chain }],
    }) as unknown as Causes;
  const hm = (iso: string) => iso.slice(11, 16);

  it('where it starts first, in a few words with its time', () => {
    const marks = stripMarks(
      causes([
        step('exit_code', '2026-12-14T10:16:02Z', { exitCode: 1 }),
        step('executable_changed', '2026-12-14T10:15:03Z'),
      ]),
      t,
      hm,
    );
    expect(marks[0]).toEqual({
      ts: Date.parse('2026-12-14T10:15:03Z') / 1000,
      label: 'new release · 10:15',
    });
  });

  it('two moments of the same kind are one mark, not two labels on top of each other', () => {
    const marks = stripMarks(
      causes([
        step('restarts_backoff', '2026-12-14T10:23:00Z', { n: 11 }),
        step('exit_code_every', '2026-12-14T10:22:00Z', { exitCode: 1, everyS: 300 }),
      ]),
      t,
      hm,
    );
    expect(marks).toHaveLength(1);
    expect(marks[0]!.label).toMatch(/10:22$/);
  });
});
