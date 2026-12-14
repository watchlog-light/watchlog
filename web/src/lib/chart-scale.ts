// SPDX-License-Identifier: AGPL-3.0-only
// The y axis of every time chart, in one place (1.4.3). A level (memory, connections, latency,
// sizes, lag) scales to its data, so 212 MiB that moves by 10 MiB is a line that moves, not a
// flat line at the top of a 0–250 MiB axis. Zero stays the floor where the shape needs it:
// stacked areas, bars, ratios, a limit or threshold line (which must stay in view), data
// already near zero, and a rate that touches zero.
import { byteAxisStep, type Unit } from './units';

export interface ScaleInput {
  unit: Unit;
  /** The visible series' values (nulls left out); a hidden legend entry isn't here. */
  values: number[];
  /** Limit and threshold lines (dashed or dotted series, thresholds): always in view. */
  limits?: number[];
  /** Stacked areas: parts of a whole, from 0. */
  stacked?: boolean;
  /**
   * Limits widen the range instead of forcing 0 (an alert's chart, 1.13, ADR-286): a line near
   * its threshold stays a line that moves, with the threshold in view. Data that reaches down
   * near 0 still starts at 0.
   */
  fitLimits?: boolean;
}

export interface Scale {
  min: number;
  max: number;
  interval: number;
}

/** Padding above and below the data, as a share of its span. */
const PAD = 0.15;
/** The narrowest span, as a share of the mean: a flat series stays flat, noise isn't magnified. */
const MIN_SPAN = 0.1;
/** Data whose minimum is under this share of its maximum is drawn from 0, as before. */
const NEAR_ZERO = 0.3;

/** The smallest step a value of this unit is shown in; the span is never under a few of them. */
function precision(unit: Unit): number {
  switch (unit) {
    case 'count':
    case 'bytes':
    case 'bytes_per_second':
      return 1;
    case 'seconds':
      return 0.001;
    default:
      return 0.01;
  }
}

/** A step of 1, 2, 2.5 or 5 × a power of ten, about `ticks` of them across `span`. */
function decimalStep(span: number, ticks: number): number {
  if (!(span > 0)) return 1;
  const raw = span / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
}

function stepFor(unit: Unit, span: number, ticks = 4): number {
  if (unit === 'bytes' || unit === 'bytes_per_second') return byteAxisStep(span, ticks);
  if (unit === 'count') {
    // Whole steps only: 2.5 becomes 2, anything under 1 becomes 1.
    const d = decimalStep(span, ticks);
    return d < 1 ? 1 : d === 2.5 ? 2 : d;
  }
  return decimalStep(span, ticks);
}

/** From 0 to a round value above the data and the limits (with room for a limit's label). */
function fromZero(unit: Unit, top: number): Scale {
  const max = Math.max(0, top);
  const interval = stepFor(unit, max);
  return { min: 0, max: Math.max(interval, Math.ceil(max / interval) * interval), interval };
}

export function yScale(i: ScaleInput): Scale {
  const values = i.values.filter((v) => Number.isFinite(v));
  const limits = (i.limits ?? []).filter((v) => Number.isFinite(v));
  const fit = !!i.fitLimits && limits.length > 0;
  const lo = values.length ? Math.min(...values, ...(fit ? limits : [])) : 0;
  const hi = values.length ? Math.max(...values, ...(fit ? limits : [])) : 0;
  const top = Math.max(hi, ...limits.map((v) => v * 1.05));
  if (
    !values.length ||
    i.stacked ||
    (i.unit === 'ratio' && !fit) ||
    (limits.length > 0 && !fit) ||
    lo <= 0 ||
    lo < NEAR_ZERO * hi
  )
    return fromZero(i.unit, top);

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  // The data with its padding, but never narrower than a tenth of the mean: a 5% change takes
  // about half the height, a flat series sits in the middle.
  const span = Math.max((hi - lo) * (1 + 2 * PAD), MIN_SPAN * mean, 4 * precision(i.unit));
  const mid = (lo + hi) / 2;
  const low = mid - span / 2;
  const high = mid + span / 2;
  // Padding below zero: the data is near enough to it that 0 is the honest floor.
  if (low <= 0) return fromZero(i.unit, top);
  // About six steps: rounding the ends out to a tick costs at most a step on each side. Bytes
  // step in the unit their labels use (18.5 MiB, not 500 KiB steps printed as 18.07 MiB).
  const bytes = i.unit === 'bytes' || i.unit === 'bytes_per_second';
  const base = bytes ? 1024 ** Math.max(0, Math.floor(Math.log(hi) / Math.log(1024))) : 1;
  const interval = bytes
    ? Math.max(1, decimalStep((high - low) / base, 6) * base)
    : stepFor(i.unit, high - low, 6);
  // Rounded off the float noise of a decimal step (0.47, not 0.47000000000000003).
  const round = (v: number) => Number(v.toPrecision(12));
  const min = round(Math.floor(low / interval) * interval);
  const max = round(Math.ceil(high / interval) * interval);
  return { min: Math.max(0, min), max: max > min ? max : min + interval, interval };
}
