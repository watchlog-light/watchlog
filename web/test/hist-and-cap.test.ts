// SPDX-License-Identifier: AGPL-3.0-only
// 1.4.3: a histogram's columns carry their count and share, sit on a y axis, show a tooltip on
// hover and keyboard focus, and keep an empty bucket's label with 0; a top list beside a chart
// shows 8 rows and "Show all N".
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import HistPanel from '@/components/panels/HistPanel.vue';
import BarsPanel from '@/components/panels/BarsPanel.vue';
import TablePanel from '@/components/panels/TablePanel.vue';

const i18n = createAppI18n();
const base = { id: 'latency', title: 't', state: 'ok' as const, span: 1 as const };

describe('the histogram', () => {
  const panel = {
    ...base,
    kind: 'hist' as const,
    buckets: [
      { label: '≤1 ms', share: 0.84, count: 12_400 },
      { label: '≤10 ms', share: 0.1, count: 1_476 },
      { label: '≤100 ms', share: 0.06, count: 886 },
      { label: '≤1 s', share: 0, count: 0 },
    ],
  };
  it('labels each column with its count and share, an empty one with 0', () => {
    const w = mount(HistPanel, { props: { panel }, global: { plugins: [i18n] } });
    const values = w.findAll('[data-testid="hist-value"]').map((v) => v.text());
    expect(values[0]).toContain('12 k');
    expect(values[0]).toContain('84%');
    expect(values[3]).toContain('0');
    expect(w.text()).toContain('≤1 s');
  });
  it('has a y axis with ticks from 0 to a round top above the largest count', () => {
    const w = mount(HistPanel, { props: { panel }, global: { plugins: [i18n] } });
    const ticks = w.findAll('[data-testid="hist-tick"]').map((v) => v.text());
    expect(ticks.at(-1)).toBe('0');
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks[0]).toMatch(/k$/);
  });
  it('shows the tooltip on keyboard focus and on hover', async () => {
    const w = mount(HistPanel, { props: { panel }, global: { plugins: [i18n] } });
    const bars = w.findAll('[data-testid="hist-bar"]');
    expect(bars).toHaveLength(4);
    expect(bars[1]!.element.tagName).toBe('BUTTON');
    await bars[1]!.trigger('focus');
    expect(w.find('[data-testid="hist-tooltip"]').text()).toContain('≤10 ms');
    expect(w.find('[data-testid="hist-tooltip"]').text()).toContain('1,476 (10%)');
    await bars[1]!.trigger('blur');
    expect(w.find('[data-testid="hist-tooltip"]').exists()).toBe(false);
    await bars[2]!.trigger('mouseenter');
    expect(w.find('[data-testid="hist-tooltip"]').text()).toContain('886');
    expect(bars[2]!.attributes('aria-label')).toBe('≤100 ms: 886 (6%)');
  });
  it('falls back to shares when the backend sends no counts', () => {
    const w = mount(HistPanel, {
      props: {
        panel: {
          ...panel,
          buckets: [
            { label: 'a', share: 0.5 },
            { label: 'b', share: 0.5 },
          ],
        },
      },
      global: { plugins: [i18n] },
    });
    expect(w.find('[data-testid="hist-value"]').text()).toBe('50%');
  });
});

describe('a top list beside a chart', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ label: `c${i}`, value: 12 - i }));
  it('shows 8 bars and "Show all 12", which expands in place', async () => {
    const w = mount(BarsPanel, {
      props: { panel: { ...base, kind: 'bars' as const, unit: 'seconds' as const, items } },
      global: { plugins: [i18n] },
    });
    expect(w.findAll('[data-testid="bar"]')).toHaveLength(8);
    const more = w.find('[data-testid="show-all"]');
    expect(more.text()).toBe('Show all 12');
    await more.trigger('click');
    expect(w.findAll('[data-testid="bar"]')).toHaveLength(12);
    expect(w.find('[data-testid="show-all"]').text()).toBe('Show fewer');
  });
  it('caps a half-width table, not a full-width one', () => {
    const rows = items.map((i) => ({ cells: [i.label, i.value] }));
    const half = mount(TablePanel, {
      props: {
        panel: {
          ...base,
          kind: 'table' as const,
          columns: ['integrations.panel.usualRange', 'integrations.panel.showFewer'],
          rows,
        },
      },
      global: { plugins: [i18n] },
    });
    expect(half.findAll('[data-testid="table-row"]')).toHaveLength(8);
    const full = mount(TablePanel, {
      props: {
        panel: {
          ...base,
          span: 2 as const,
          kind: 'table' as const,
          columns: ['integrations.panel.usualRange', 'integrations.panel.showFewer'],
          rows,
        },
      },
      global: { plugins: [i18n] },
    });
    expect(full.findAll('[data-testid="table-row"]')).toHaveLength(12);
    expect(full.find('[data-testid="show-all"]').exists()).toBe(false);
  });
});
