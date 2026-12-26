// SPDX-License-Identifier: AGPL-3.0-only
// One drawing for every problem's chart (ADR-334), large in its card and small in its row, in a
// 100 by 100 box that the page stretches. A number is a line: grey while it is fine, orange with
// a wash while it is past `bad`. A thing that runs or stops is a strip: green while it does,
// orange while not, and a crash of a few seconds is still wide enough to see. Pure: paths and
// percentages; the components add the colours and the words.
import type { ProblemCharts } from '@watchlog/api-types';
import { niceStep } from './units';

export type ProblemChart = NonNullable<ProblemCharts['charts'][string]>;
export type LineChart = Extract<ProblemChart, { kind: 'line' }>;
export type StripChart = Extract<ProblemChart, { kind: 'strip' }>;
export type RunsChart = Extract<ProblemChart, { kind: 'runs' }>;
export type ValidityChart = Extract<ProblemChart, { kind: 'validity' }>;

export interface Mark {
  ts: number;
  label: string;
}

/** What a chart is drawn with: each part's path, '' when it has none. */
export interface Drawing {
  /** The line while fine, and past its limit. */
  fine: string;
  bad: string;
  /** Past its limit: the wash under the line. */
  wash: string;
  /** A strip's (or the runs') filled pieces. */
  on: string;
  off: string;
  /** The line's y ticks, as values and percentages from the top. */
  ticks: { value: number; y: number }[];
  x: (ts: number) => number;
  y: (value: number) => number;
}

const f = (n: number) => String(Math.round(n * 100) / 100);

export const isBad = (c: LineChart, v: number | null): boolean =>
  v !== null && !!c.bad && (c.bad.op === '>' ? v > c.bad.value : v < c.bad.value);

type P = [number, number];

/** The line in its unbroken stretches: a gap in the data is a gap in the line. */
function stretches(points: LineChart['points']): P[][] {
  const out: P[][] = [];
  let open = false;
  for (const [t, v] of points as [number, number | null][]) {
    if (v === null) {
      open = false;
      continue;
    }
    if (open) out[out.length - 1]!.push([t, v]);
    else out.push([[t, v]]);
    open = true;
  }
  return out;
}

/** The parts of a stretch past `limit`, cut where the line crosses it. */
function pastLimit(line: P[], c: LineChart): P[][] {
  if (!c.bad) return [];
  const limit = c.bad.value;
  const runs: P[][] = [];
  line.forEach((q, i) => {
    const before = line[i - 1];
    const over = isBad(c, q[1]);
    const was = !!before && isBad(c, before[1]);
    const cross = (): P => [
      before![0] + ((q[0] - before![0]) * (limit - before![1])) / (q[1] - before![1]),
      limit,
    ];
    if (over && !was) runs.push(before ? [cross(), q] : [q]);
    else if (over) runs[runs.length - 1]!.push(q);
    else if (was) runs[runs.length - 1]!.push(cross());
  });
  return runs;
}

/** Durations people count in, in seconds. */
const TIME_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400,
];
/** About two steps up to `max`, in the unit's own round numbers: 10 min, 256 MiB, 50%. */
function axisStep(unit: string | null, max: number): number {
  if (unit === 'ratio' && max > 0.5 && max <= 1) return 0.5;
  if (max > 0 && (unit === 'bytes' || unit === 'bytes_per_second'))
    return 2 ** Math.round(Math.log2(max / 2));
  if (unit === 'seconds' && max >= 2) {
    const step = TIME_STEPS.find((x) => x >= max / 3);
    return step ?? 86_400 * niceStep(max / 86_400, 2);
  }
  return niceStep(max, 2);
}

export function drawLine(c: LineChart, o: { small?: boolean; marks?: boolean } = {}): Drawing {
  const values = c.points.flatMap(([, v]) => (typeof v === 'number' ? [v] : []));
  const max = Math.max(0, c.limit ?? 0, ...values);
  const step = axisStep(c.unit, max);
  // Room above the highest value: more when the marks' labels stand there.
  const top =
    max === 0
      ? 1
      : o.small
        ? max * 1.25
        : Math.max(step * Math.ceil(max / step - 1e-9), max * 1.02) * (o.marks ? 1.17 : 1.04);
  const floor = o.small ? 88 : 99;
  const x = (t: number) => (100 * (t - c.from)) / (c.to - c.from);
  const y = (v: number) => floor - ((floor - 1) * v) / top;
  const path = (r: P[]) => `M${r.map((q) => `${f(x(q[0]))} ${f(y(q[1]))}`).join('L')}`;
  const lines = stretches(c.points);
  const over = lines.flatMap((l) => pastLimit(l, c)).filter((r) => r.length > 1);
  const ticks: Drawing['ticks'] = [];
  if (!o.small && max > 0)
    for (let v = 0; v <= top / 1.02 && ticks.length < 6; v += step)
      ticks.push({ value: v, y: y(v) });
  return {
    fine: lines
      .filter((l) => l.length > 1)
      .map(path)
      .join(''),
    bad: over.map(path).join(''),
    wash: over
      .map((r) => `${path(r)}L${f(x(r.at(-1)![0]))} ${floor}L${f(x(r[0]![0]))} ${floor}Z`)
      .join(''),
    on: '',
    off: '',
    ticks,
    x,
    y,
  };
}

/** The strip's pieces, with each restart as a short stop. */
export function stripPieces(c: StripChart): { from: number; to: number; on: boolean }[] {
  return [
    ...c.segments,
    ...c.crashes
      .filter((t) => c.segments.some((s) => s.on && t >= s.from && t <= s.to))
      .map((t) => ({ from: t, to: t, on: false })),
  ];
}

export function drawStrip(c: StripChart, o: { small?: boolean } = {}): Drawing {
  const x = (t: number) => (100 * (t - c.from)) / (c.to - c.from);
  const [t0, t1] = o.small ? [24, 76] : [0, 100];
  const pieces = stripPieces(c);
  // A crash is two pixels wide in the row's 60, as in the card; with many of them, thinner, so
  // that together they don't paint over the time it ran.
  const stops = pieces.filter((g) => !g.on).length;
  const min = o.small ? Math.min(3.4, Math.max(0.8, 40 / Math.max(1, stops))) : 0.5;
  const box = (g: { from: number; to: number }) => {
    // Never off the right edge: a crash in the last second is seen too.
    const a = Math.min(100 - min, Math.max(0, x(g.from)));
    const b = Math.min(100, Math.max(x(g.to), a + min));
    return `M${f(a)} ${t0}H${f(b)}V${t1}H${f(a)}Z`;
  };
  return {
    fine: '',
    bad: '',
    wash: '',
    // The short stops are drawn over the green, so that a crash still shows.
    on: pieces
      .filter((g) => g.on)
      .map(box)
      .join(''),
    off: pieces
      .filter((g) => !g.on)
      .map(box)
      .join(''),
    ticks: [],
    x,
    y: () => 50,
  };
}

/** A job's runs, small: a block each; one that did not run is an outline. */
export function drawRuns(c: RunsChart): Drawing {
  const w = 100 / c.runs.length;
  const pick = (...results: string[]) =>
    c.runs
      .map((r, i) =>
        results.includes(r.result)
          ? `M${f(i * w + 1)} 24H${f((i + 1) * w - 1)}V76H${f(i * w + 1)}Z`
          : '',
      )
      .join('');
  return {
    fine: '',
    bad: pick('missed'),
    wash: '',
    on: pick('worked', 'running'),
    off: pick('failed'),
    ticks: [],
    x: () => 0,
    y: () => 50,
  };
}

/** How much of a certificate's life has passed, 0 to 1. */
export const lifeUsed = (c: ValidityChart) =>
  Math.min(1, Math.max(0, (c.now - c.from) / Math.max(1, c.to - c.from)));

/** A certificate, small: its life as one line, what is left in orange. */
export function drawValidity(c: ValidityChart): Drawing {
  const u = f(4 + 92 * Math.min(0.97, lifeUsed(c)));
  return {
    fine: `M4 50H${u}`,
    bad: `M${u} 50H96`,
    wash: '',
    on: '',
    off: '',
    ticks: [],
    x: () => 0,
    y: () => 50,
  };
}

export function drawSmall(c: ProblemChart): Drawing {
  switch (c.kind) {
    case 'line':
      return drawLine(c, { small: true });
    case 'strip':
      return drawStrip(c, { small: true });
    case 'runs':
      return drawRuns(c);
    case 'validity':
      return drawValidity(c);
  }
}

/** A line's value at a time: the nearest point that has one. */
export function valueAt(c: LineChart, ts: number): { ts: number; value: number } | null {
  let best: { ts: number; value: number } | null = null;
  for (const [t, v] of c.points as [number, number | null][])
    if (v !== null && (!best || Math.abs(t - ts) < Math.abs(best.ts - ts)))
      best = { ts: t, value: v };
  return best;
}

/** Whether a strip is on at a time; null where nothing was recorded. */
export function onAt(c: StripChart, ts: number): boolean | null {
  const hit = c.segments.find((s) => ts >= s.from && ts <= s.to);
  return hit ? hit.on : null;
}

/** When a strip's data ends. */
export const stripEnd = (c: StripChart): number =>
  c.segments.length ? Math.max(...c.segments.map((s) => s.to)) : c.to;

/** A strip's state now: its last piece, however long ago the data ended. */
export const lastOn = (c: StripChart): boolean =>
  [...c.segments].sort((a, b) => a.to - b.to).at(-1)?.on ?? false;

/**
 * The marks that fit: inside the window, newest first when two would overlap (a label is about
 * a fifth of the chart wide), at most three.
 */
export function fitMarks(marks: Mark[], from: number, to: number, share = 0.2): Mark[] {
  const out: Mark[] = [];
  for (const m of [...marks].sort((a, b) => b.ts - a.ts))
    if (m.ts >= from && m.ts <= to && out.every((o) => Math.abs(o.ts - m.ts) > share * (to - from)))
      if (out.length < 3) out.push(m);
  return out.reverse();
}

/** How far a mark's label is pulled left, so that it stays inside the chart. */
export const markPull = (x: number) => (x > 78 ? '-100%' : x < 12 ? '0%' : '-50%');

/** Five times under the chart, evenly apart. */
export const timeTicks = (c: { from: number; to: number }, n = 5) =>
  Array.from({ length: n }, (_, i) => c.from + ((c.to - c.from) * i) / (n - 1));
