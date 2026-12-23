// SPDX-License-Identifier: AGPL-3.0-only
// The application page's value scales (1.6.1, ADR-252). Stacked charts and rates start at zero;
// levels such as latency fit their data, so a line that sits at 49 ms isn't drawn at zero
// beside a 20 s spike: when it spans more than 30× the scale is logarithmic. Three ticks with
// their units.
import { bigNumber, rowRate, rowSeconds } from './app-page';
import { niceStep } from './units';

/** Units whose labels keep decimals; any other is drawn as whole numbers. */
const FRACTIONAL = new Set([
  'seconds',
  'per_second',
  'ratio',
  'bytes',
  'bytes_per_second',
  'cores',
  'load',
]);

export interface Scale {
  y: (v: number) => number;
  ticks: { y: number; v: number; label: string }[];
  log: boolean;
}

export function tickLabel(v: number, unit: string): string {
  // Below a millisecond: "0.2 ms", never "0 ms" on a log scale.
  if (unit === 'seconds')
    return v > 0 && v < 0.001 ? `${Number((v * 1000).toPrecision(1))} ms` : rowSeconds(v);
  if (unit === 'per_second') return rowRate(v);
  if (unit === 'ratio') return `${Math.round(v * 1000) / 10}%`;
  // The axis's floor is "0 B/s", never "0.0 B/s".
  if (v === 0) return `0${bigNumber(1, unit).u}`;
  const b = bigNumber(v, unit);
  // An axis in bytes steps by powers of two: "32 MB", never "32.0 MB".
  return `${b.n.replace(/\.0$/, '')}${b.u}`;
}

export function plotScale(
  values: number[],
  o: { unit: string; fromZero: boolean; bottom: number; top: number },
): Scale {
  const vs = values.filter((v) => Number.isFinite(v));
  const flat: Scale = { y: () => o.bottom, ticks: [], log: false };
  if (!vs.length) return flat;
  const max = Math.max(...vs);
  const positive = vs.filter((v) => v > 0);
  const min = Math.min(...vs);
  const h = o.bottom - o.top;
  // Nothing but zeros: the line lies on the axis's floor, which says "0".
  if (max <= 0) return { ...flat, ticks: [{ v: 0, y: o.bottom, label: tickLabel(0, o.unit) }] };
  const minPos = positive.length ? Math.min(...positive) : 0;
  if (!o.fromZero && o.unit === 'seconds' && minPos > 0 && max / minPos > 30) {
    // Room below the lowest value, so the usual level reads clearly above the floor.
    const lo = minPos / 2;
    const hi = max * 1.3;
    const L = (v: number) => Math.log10(Math.max(v, lo));
    const y = (v: number) => o.bottom - ((L(v) - L(lo)) / (L(hi) - L(lo))) * h;
    const decades: number[] = [];
    for (let e = Math.ceil(Math.log10(lo)); 10 ** e <= hi; e++) decades.push(10 ** e);
    // Three ticks, spread over the decades in range.
    const pick =
      decades.length <= 3
        ? decades
        : [decades[0]!, decades[Math.floor((decades.length - 1) / 2)]!, decades.at(-1)!];
    return { y, ticks: pick.map((v) => ({ v, y: y(v), label: tickLabel(v, o.unit) })), log: true };
  }
  const lo = o.fromZero || min <= max * 0.15 ? 0 : min * 0.9;
  // A unit drawn as whole numbers (a count, sessions) steps by 1 at least: "0, 0" or "1, 1, 0"
  // were 0.25 and 0.5 rounded.
  const whole = !FRACTIONAL.has(o.unit);
  // Bytes step by powers of two in the unit they are read in (16, 32, 64 MB), never
  // 50,000,000 B drawn as "47.7 MB".
  const bytes = o.unit === 'bytes' || o.unit === 'bytes_per_second';
  const k = 1024 ** Math.max(0, Math.floor(Math.log(Math.max(max, 1)) / Math.log(1024)));
  const span = Math.max(max - lo, max * 0.01);
  const step = bytes
    ? 2 ** Math.ceil(Math.log2(span / k / 2)) * k
    : Math.max(niceStep(span, 2), whole ? 1 : 0);
  const first = Math.ceil(lo / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= max * 1.0001 && ticks.length < 4; v += step) ticks.push(v);
  // The top tick below the peak: one tick above it, so the line never stands on a lone "0/s"
  // and keeps room under the pills ("0, 1" for a count that peaks at 0.4; "0, 50/s" for 41/s).
  if ((ticks.at(-1) ?? 0) < max) ticks.push((ticks.at(-1) ?? first - step) + step);
  const hi = Math.max(max, ticks.at(-1) ?? max) * 1.04;
  const y = (v: number) => o.bottom - ((v - lo) / (hi - lo || 1)) * h;
  const shown = ticks.filter((v) => v > lo || o.fromZero).slice(-3);
  // Never the same label twice (a safety net for any unit's rounding).
  const labelled = (shown.length ? shown : [max])
    .map((v) => ({ v, y: y(v), label: tickLabel(v, o.unit) }))
    .filter((t, i, all) => all.findIndex((x) => x.label === t.label) === i);
  return { y, ticks: labelled, log: false };
}
