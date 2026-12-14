// SPDX-License-Identifier: AGPL-3.0-only
// The y axis of the time charts (1.4.3, lib/chart-scale.ts): a level scales to its data, zero
// stays the floor for stacks, ratios, limits, data near zero and rates that touch zero.
import { describe, expect, it } from 'vitest';
import { yScale } from '@/lib/chart-scale';

const MiB = 1024 * 1024;
/** The share of the axis's height a series' change takes. */
const share = (values: number[], s: { min: number; max: number }) =>
  (Math.max(...values) - Math.min(...values)) / (s.max - s.min);
const ticksOnStep = (s: { min: number; max: number; interval: number }) => {
  expect(Math.abs(s.min / s.interval - Math.round(s.min / s.interval))).toBeLessThan(1e-9);
  expect(Math.abs(s.max / s.interval - Math.round(s.max / s.interval))).toBeLessThan(1e-9);
};

describe('the y axis', () => {
  it('a high flat series stays a flat line in the middle, not at the top of a 0-based axis', () => {
    const v = Array(60).fill(212 * MiB);
    const s = yScale({ unit: 'bytes', values: v });
    expect(s.min).toBeGreaterThan(0);
    expect(s.min).toBeLessThan(212 * MiB);
    expect(s.max).toBeGreaterThan(212 * MiB);
    // Never amplified: the axis spans at least a tenth of the value.
    expect(s.max - s.min).toBeGreaterThanOrEqual(0.1 * 212 * MiB);
    const at = (212 * MiB - s.min) / (s.max - s.min);
    expect(at).toBeGreaterThan(0.25);
    expect(at).toBeLessThan(0.75);
    ticksOnStep(s);
  });

  it('a 5% change of a high series takes at least a third of the height', () => {
    for (const [unit, v] of [
      ['count', [1400, 1420, 1470, 1450]],
      ['count', [1000, 1010, 1050, 1020]],
      ['bytes', [212 * MiB, 218 * MiB, 222.6 * MiB]],
      ['seconds', [0.212, 0.2226]],
      ['per_second', [37.3, 39.17]],
      ['cores', [3.2, 3.36]],
    ] as const) {
      const s = yScale({ unit, values: [...v] });
      expect(s.min, `${unit} ${v}`).toBeGreaterThan(0);
      expect(share([...v], s), `${unit} ${v}`).toBeGreaterThanOrEqual(1 / 3);
      expect(s.min).toBeLessThanOrEqual(Math.min(...v));
      expect(s.max).toBeGreaterThanOrEqual(Math.max(...v));
      ticksOnStep(s);
    }
  });

  it('a series near 0 starts at 0, as before', () => {
    expect(yScale({ unit: 'count', values: [2, 6, 10] }).min).toBe(0);
    // Its minimum under 30% of its maximum.
    expect(yScale({ unit: 'seconds', values: [0.02, 0.5] }).min).toBe(0);
    // A rate that touches 0 in the range.
    expect(yScale({ unit: 'per_second', values: [0, 40, 41, 42] }).min).toBe(0);
    // A ratio is drawn against its whole scale.
    expect(yScale({ unit: 'ratio', values: [0.91, 0.93] }).min).toBe(0);
  });

  it('a chart with a limit line starts at 0 and keeps the limit in view', () => {
    const s = yScale({ unit: 'bytes', values: [40 * MiB, 46 * MiB], limits: [48 * MiB] });
    expect(s.min).toBe(0);
    expect(s.max).toBeGreaterThan(48 * MiB);
    const t = yScale({ unit: 'count', values: [1400, 1450], limits: [2000] });
    expect(t.min).toBe(0);
    expect(t.max).toBeGreaterThanOrEqual(2000);
  });

  it('an alert chart fits a limit near the data instead of flattening it at 0 (ADR-286)', () => {
    // A threshold at 1500 over 1400–1450: from 0 the line would be a flat strip at the top.
    const s = yScale({
      unit: 'count',
      values: [1400, 1420, 1450],
      limits: [1500],
      fitLimits: true,
    });
    expect(s.min).toBeGreaterThan(0);
    expect(s.min).toBeLessThanOrEqual(1400);
    expect(s.max).toBeGreaterThanOrEqual(1500);
    expect(share([1400, 1450], s)).toBeGreaterThan(0.2);
    ticksOnStep(s);
    // A ratio with its threshold too.
    const r = yScale({ unit: 'ratio', values: [0.82, 0.86], limits: [0.9], fitLimits: true });
    expect(r.min).toBeGreaterThan(0);
    expect(r.max).toBeGreaterThanOrEqual(0.9);
  });

  it('fitting the limits still starts at 0 when the data or the limit is near it', () => {
    expect(yScale({ unit: 'count', values: [2, 40], limits: [50], fitLimits: true }).min).toBe(0);
    expect(yScale({ unit: 'count', values: [1400, 1450], limits: [10], fitLimits: true }).min).toBe(
      0,
    );
  });

  it('a stacked chart starts at 0', () => {
    const s = yScale({ unit: 'count', values: [900, 950, 1000], stacked: true });
    expect(s.min).toBe(0);
    expect(s.max).toBeGreaterThanOrEqual(1000);
  });

  it('no data: 0 to one step', () => {
    expect(yScale({ unit: 'bytes', values: [] })).toMatchObject({ min: 0 });
  });
});
