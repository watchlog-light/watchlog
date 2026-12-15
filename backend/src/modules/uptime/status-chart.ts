// SPDX-License-Identifier: AGPL-3.0-only
// A service's response-time chart on the public status host (ADR-291), drawn on the server as
// SVG: the page runs no script, and its policy allows no inline style, so colours come from
// the stylesheet's classes (the design tokens) and sizes from presentation attributes. Four
// drawings of one chart, wide to narrow; the stylesheet shows the one that fits, chosen so no
// label is drawn under 11 px at any width from 320 px up (a phone gets a narrower chart with
// fewer labels, not a wide one shrunk). Times are
// UTC (the page says so). The line stops where there was no answer, and that stretch is a red
// band named with its times; nothing is drawn before the monitor existed. Each point has a
// column (ADR-292), invisible until it is pointed at or tapped: then the stylesheet shows its
// line, its dot and a box with the check's time and answer, or the step's times and median.

export type ChartSize = 'wide' | 'medium' | 'small' | 'narrow';
export const CHART_SIZES: readonly ChartSize[] = ['wide', 'medium', 'small', 'narrow'];

export interface ChartInput {
  range: '24h' | '7d' | '30d';
  /** The span drawn (ms): the range's start, or the monitor's when it is newer. */
  from: number;
  to: number;
  /** [ms, the step's median or the check's answer (ms), or null: no answer]. */
  points: (number | null)[][];
  /** A step's length, or the interval when each point is a check (ms). */
  stepMs: number;
  /** Each point is one check (ADR-292); otherwise a step's median. */
  perCheck: boolean;
  /** Outages in the span (ms). */
  noAnswer: { from: number; to: number }[];
  usualMs: number | null;
  fastestMs: number | null;
  slowestMs: number | null;
}

interface Geometry {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  font: number;
  xTicks: number;
  yTicks: number;
}

/**
 * Each drawing's box, in the units it is drawn at its usual width (one per pixel). The
 * stylesheet's breakpoints keep each between about 0.85 and 1.3 of that width, so 13-unit
 * labels stay at 11 px or more (12 for the wide one, which never shrinks below 0.92).
 */
export const SIZES: Record<ChartSize, Geometry> = {
  wide: {
    w: 794,
    h: 230,
    left: 46,
    right: 10,
    top: 12,
    bottom: 28,
    font: 12,
    xTicks: 6,
    yTicks: 4,
  },
  medium: {
    w: 630,
    h: 220,
    left: 44,
    right: 10,
    top: 12,
    bottom: 30,
    font: 13,
    xTicks: 5,
    yTicks: 4,
  },
  small: {
    w: 460,
    h: 220,
    left: 44,
    right: 10,
    top: 12,
    bottom: 30,
    font: 13,
    xTicks: 4,
    yTicks: 4,
  },
  narrow: {
    w: 300,
    h: 210,
    left: 40,
    right: 8,
    top: 12,
    bottom: 30,
    font: 13,
    xTicks: 3,
    yTicks: 3,
  },
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Spacings the time axis may use, shortest first. */
const SPACINGS = [
  5 * MIN,
  10 * MIN,
  15 * MIN,
  30 * MIN,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  4 * HOUR,
  6 * HOUR,
  8 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  3 * DAY,
  4 * DAY,
  5 * DAY,
  7 * DAY,
  10 * DAY,
  14 * DAY,
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);
const n = (v: number) => (Math.round(v * 10) / 10).toString();

export const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
export const day = (ms: number) => {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
const sameDay = (a: number, b: number) => Math.floor(a / DAY) === Math.floor(b / DAY);

/** The axis's top: a round number of `ticks` equal steps at or above `max`. */
export function niceMax(max: number, ticks: number): number {
  if (!(max > 0)) return 100 * ticks;
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw)!;
  return step * ticks;
}

/** The time axis's ticks: the shortest spacing with at most `most` ticks inside the span. */
export function timeTicks(
  from: number,
  to: number,
  most: number,
): { at: number; daily: boolean }[] {
  for (const s of SPACINGS) {
    const first = Math.ceil(from / s) * s;
    const ticks: number[] = [];
    for (let t = first; t < to; t += s) if (t > from) ticks.push(t);
    if (ticks.length <= most) return ticks.map((at) => ({ at, daily: s >= DAY }));
  }
  return [];
}

/** A stretch's times as words: "02:40 to 02:55", across days "Dec 9, 23:50 to Dec 10, 00:10". */
export function stretchWords(a: number, b: number, to: number, withDay: boolean): string {
  const ongoing = b >= to;
  if (ongoing) return `since ${withDay || !sameDay(a, to) ? `${day(a)}, ` : ''}${hhmm(a)}`;
  if (!sameDay(a, b)) return `${day(a)}, ${hhmm(a)} to ${day(b)}, ${hhmm(b)}`;
  return `${withDay ? `${day(a)}, ` : ''}${hhmm(a)} to ${hhmm(b)}`;
}

/**
 * A stretch's words on one line, then the ways to put them on two: after the day
 * ("Dec 12" / "13:05 to 13:50"), or before "to" when it runs over a day.
 */
export function labelLines(words: string): string[][] {
  const out = [[words]];
  const to = words.indexOf(' to ');
  const comma = words.indexOf(', ');
  if (comma > 0 && (to < 0 || comma < to) && words.indexOf(', ', comma + 1) < 0) {
    out.push([words.slice(0, comma), words.slice(comma + 2)]);
  }
  if (to > 0) out.push([words.slice(0, to + 3), words.slice(to + 4)]);
  return out;
}

const RANGE_WORDS = {
  '24h': 'the last 24 hours',
  '7d': 'the last 7 days',
  '30d': 'the last 30 days',
} as const;

/** What the chart shows, for a screen reader: the same words on every drawing. */
export function chartDescription(c: ChartInput): string {
  const answered = c.points.some(([, v]) => v !== null);
  const parts = [`Response time over ${RANGE_WORDS[c.range]}, in milliseconds.`];
  if (!answered) parts.push('No answers to show in this range.');
  else {
    const ms = (v: number | null) => (v === null ? 'unknown' : `${v} ms`);
    parts.push(`Usually ${ms(c.usualMs)}, fastest ${ms(c.fastestMs)}, slowest ${ms(c.slowestMs)}.`);
  }
  if (c.noAnswer.length) {
    // Within a day each time is one moment; longer ranges name the day.
    const withDay = c.range !== '24h';
    const shown = c.noAnswer.slice(0, 5).map((s) => stretchWords(s.from, s.to, c.to, withDay));
    const more = c.noAnswer.length - shown.length;
    parts.push(
      `No answer ${shown.map((w) => (w.startsWith('since') ? w : `from ${w}`)).join(', ')}${
        more > 0 ? `, and ${more} more` : ''
      } (UTC).`,
    );
  }
  return parts.join(' ');
}

/** The box's place and words: right of the line, or left of it near the right edge. */
export interface Tip {
  /** The box's left edge and width. */
  bx: number;
  bw: number;
  lines: string[];
  value: string;
}

const PAD = 10;
const GAP = 10;

/** What a column's box says and where it goes, in the drawing's units. */
export function tipOf(
  c: ChartInput,
  size: ChartSize,
  t: number,
  v: number | null,
  px: number,
): Tip {
  const g = SIZES[size];
  const charW = g.font * 0.62;
  const valueW = (g.font + 2) * 0.62;
  const value = v === null ? 'No answer' : `${v} ms${c.perCheck ? '' : ' median'}`;
  const options = c.perCheck
    ? [[hhmm(t)]]
    : labelLines(stretchWords(Math.max(t - c.stepMs, c.from), t, Infinity, c.range !== '24h'));
  const widthOf = (lines: string[]) =>
    Math.ceil(Math.max(...lines.map((l) => l.length * charW), value.length * valueW) + 2 * PAD);
  const min = 2;
  const max = g.w - 2;
  for (const lines of options) {
    const bw = widthOf(lines);
    if (px + GAP + bw <= max) return { bx: px + GAP, bw, lines, value };
    if (px - GAP - bw >= min) return { bx: px - GAP - bw, bw, lines, value };
  }
  // Wider than either side (a step's times on a phone): over the line, inside the drawing.
  const lines = options[options.length - 1]!;
  const bw = widthOf(lines);
  return { bx: Math.min(Math.max(px - bw / 2, min), max - bw), bw, lines, value };
}

/**
 * A column per point, each across the point's share of the time axis (to halfway to its
 * neighbours, at most half a step either side). The stylesheet hides its line, dot and box
 * until the column is pointed at or tapped (a tap focuses it: tabindex -1, out of the tab
 * order); a point without an answer has no dot, and its box says so.
 */
function columns(
  c: ChartInput,
  size: ChartSize,
  x: (t: number) => number,
  y: (v: number) => number,
): string[] {
  const g = SIZES[size];
  const pts = c.points.filter(([t]) => t !== null && t! >= c.from && t! <= c.to) as [
    number,
    number | null,
  ][];
  const half = c.stepMs / 2;
  const top = g.top;
  const bottom = g.h - g.bottom;
  const boxY = g.top + 44;
  const out: string[] = [];
  pts.forEach(([t, v], i) => {
    const prev = pts[i - 1]?.[0];
    const next = pts[i + 1]?.[0];
    const a = x(prev === undefined ? t - half : Math.max(t - half, (prev + t) / 2));
    const b = x(next === undefined ? t + half : Math.min(t + half, (t + next) / 2));
    const px = x(t);
    const tip = tipOf(c, size, t, v, px);
    const tx = tip.bx + PAD;
    const lineY = (k: number) => boxY + 6 + g.font + k * (g.font + 4);
    const valueY = lineY(tip.lines.length - 1) + g.font + 6;
    out.push(
      `<g class="col" tabindex="-1"><rect class="hit" x="${n(a)}" y="${top}" width="${n(Math.max(b - a, 0.5))}" height="${bottom - top}"/><g class="tip"><path class="vl" d="M${n(px)} ${top}V${bottom}"/>${
        v === null ? '' : `<circle class="pt" cx="${n(px)}" cy="${n(y(v))}" r="4"/>`
      }<rect class="box" x="${n(tip.bx)}" y="${boxY}" width="${tip.bw}" height="${valueY - boxY + 9}" rx="7"/>${tip.lines
        .map((l, k) => `<text x="${n(tx)}" y="${lineY(k)}">${esc(l)}</text>`)
        .join(
          '',
        )}<text class="${v === null ? 'val bad' : 'val'}" x="${n(tx)}" y="${valueY}">${esc(tip.value)}</text></g></g>`,
    );
  });
  return out;
}

/** One drawing of the chart. */
export function chartSvg(c: ChartInput, size: ChartSize): string {
  const g = SIZES[size];
  const plotW = g.w - g.left - g.right;
  const plotH = g.h - g.top - g.bottom;
  const span = Math.max(1, c.to - c.from);
  const x = (t: number) => g.left + ((Math.min(Math.max(t, c.from), c.to) - c.from) / span) * plotW;
  const charW = g.font * 0.62;

  // The stretches with no answer, placed first: a band each, and where it fits beside it, its
  // name and times (on two lines where one doesn't fit, a phone's chart).
  const withDay = c.range !== '24h';
  /** The bands as drawn: a short one is widened to 2 units, so the line keeps out of that. */
  const drawn: [number, number][] = [];
  const labels: { tx: number; anchor: 'start' | 'end'; lines: string[]; a: number; b: number }[] =
    [];
  for (const s of c.noAnswer) {
    const x1 = x(s.from);
    const x2 = Math.max(x(s.to), x1 + 2);
    drawn.push([x1, x2]);
    const spot = labelLines(stretchWords(s.from, s.to, c.to, withDay))
      .map((lines) => {
        const width = Math.max(9 * g.font * 0.6, ...lines.map((l) => l.length * charW));
        if (x2 + 6 + width <= g.w - g.right) return { lines, a: x2 + 6, b: x2 + 6 + width };
        if (x1 - 6 - width >= g.left) return { lines, a: x1 - 6 - width, b: x1 - 6 };
        return null;
      })
      .find((p) => p !== null);
    if (!spot || labels.some((l) => spot.a < l.b + 8 && spot.b > l.a - 8)) continue;
    const right = spot.a > x2;
    labels.push({ ...spot, tx: right ? spot.a : spot.b, anchor: right ? 'start' : 'end' });
  }
  const lineY = (i: number) => g.top + (i + 2) * g.font + 6 + i * 4;
  // How far down the labels reach, and the value axis tall enough that the line stays under
  // them where they are (the whole chart, if it must).
  const below = labels.length
    ? Math.max(...labels.map((l) => lineY(l.lines.length - 1))) - g.top + 6
    : 0;
  const values = c.points.map(([, v]) => v).filter((v): v is number => v !== null);
  const under = c.points
    .filter(([t, v]) => {
      if (v === null || t === null) return false;
      const px = x(t!);
      return labels.some((l) => px >= l.a - 4 && px <= l.b + 4);
    })
    .map(([, v]) => v!);
  const room = Math.max(0.2, 1 - below / plotH);
  const top = niceMax(
    Math.max(Math.max(0, ...values) * 1.1, under.length ? Math.max(...under) / room : 0),
    g.yTicks,
  );
  const y = (v: number) => g.top + plotH * (1 - Math.min(v, top) / top);
  const out: string[] = [];

  // The value axis: a line and a label per step.
  for (let i = 0; i <= g.yTicks; i++) {
    const v = (top / g.yTicks) * i;
    const yy = y(v);
    out.push(
      `<line class="grid" x1="${g.left}" x2="${g.w - g.right}" y1="${n(yy)}" y2="${n(yy)}"/>`,
      `<text x="${g.left - 8}" y="${n(yy + g.font * 0.35)}" text-anchor="end" font-size="${g.font}">${Math.round(v)}</text>`,
    );
  }
  // The time axis: labels that fit inside the drawing.
  for (const t of timeTicks(c.from, c.to, g.xTicks)) {
    const label = t.daily ? day(t.at) : hhmm(t.at);
    const xx = x(t.at);
    const half = (label.length * charW) / 2;
    if (xx - half < 2 || xx + half > g.w - 2) continue;
    out.push(
      `<text x="${n(xx)}" y="${g.h - 8}" text-anchor="middle" font-size="${g.font}">${label}</text>`,
    );
  }
  for (const [x1, x2] of drawn) {
    out.push(
      `<rect class="band" x="${n(x1)}" y="${g.top}" width="${n(x2 - x1)}" height="${plotH}"/>`,
      `<line class="edge" x1="${n(x1)}" x2="${n(x1)}" y1="${g.top}" y2="${g.top + plotH}"/>`,
      `<line class="edge" x1="${n(x2)}" x2="${n(x2)}" y1="${g.top}" y2="${g.top + plotH}"/>`,
    );
  }
  for (const l of labels) {
    out.push(
      `<text class="na" x="${n(l.tx)}" y="${g.top + g.font + 2}" text-anchor="${l.anchor}" font-size="${g.font}">No answer</text>`,
      ...l.lines.map(
        (line, i) =>
          `<text x="${n(l.tx)}" y="${lineY(i)}" text-anchor="${l.anchor}" font-size="${g.font}">${esc(line)}</text>`,
      ),
    );
  }
  // The line, in pieces: it never runs across a step without an answer, and never through a
  // band as drawn (on a narrow drawing a short band is wider than the space between points).
  let piece: string[] = [];
  let lastX = -Infinity;
  let lastT = -Infinity;
  const inBand = (px: number) => drawn.some(([a, b]) => px >= a && px <= b);
  const across = (p: number, q: number) => drawn.some(([a, b]) => p < b && q > a);
  const flush = () => {
    if (piece.length === 1) {
      const [px, py] = piece[0]!.split(',');
      out.push(`<circle class="dot" cx="${px}" cy="${py}" r="1.8"/>`);
    } else if (piece.length > 1) {
      out.push(`<path class="line" d="M${piece.join(' L')}"/>`);
    }
    piece = [];
  };
  for (const [t, v] of c.points) {
    const px = t === null ? NaN : x(t!);
    if (v === null || t === null || t! < c.from || inBand(px)) {
      flush();
      continue;
    }
    // Nor across a stretch without a check (a step without one has no point).
    if (piece.length && (across(lastX, px) || t! - lastT > c.stepMs * 1.5)) flush();
    piece.push(`${n(px)},${n(y(v!))}`);
    lastX = px;
    lastT = t!;
  }
  flush();
  out.push(...columns(c, size, x, y));

  return `<svg class="chart chart-${size}" role="img" aria-label="${esc(chartDescription(c))}" viewBox="0 0 ${g.w} ${g.h}" preserveAspectRatio="xMidYMid meet">${out.join('')}</svg>`;
}
