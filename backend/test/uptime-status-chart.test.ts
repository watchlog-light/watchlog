// SPDX-License-Identifier: AGPL-3.0-only
// A service's response chart on the status host (ADR-291), drawn on the server: the axes, the
// line that stops where there was no answer, the red band with its times (on two lines where
// one doesn't fit), the four drawings (the narrow one with fewer, readable labels), the words
// for a screen reader; and the
// favicons, a dot in each state's colour from the design tokens (S3-6).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHART_SIZES,
  chartDescription,
  chartSvg,
  tipOf,
  labelLines,
  niceMax,
  SIZES,
  stretchWords,
  timeTicks,
  type ChartInput,
} from '../src/modules/uptime/status-chart.js';
import { favicons } from '../src/modules/uptime/status-public.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T = Date.UTC(2026, 11, 15, 12, 0);

/** A day of 5-minute medians around 200 ms, no answer 02:40 to 02:55. */
function day(): ChartInput {
  const from = T - DAY;
  const outage = { from: Date.UTC(2026, 11, 15, 2, 40), to: Date.UTC(2026, 11, 15, 2, 55) };
  const points: (number | null)[][] = [];
  for (let t = from + 5 * MIN; t <= T; t += 5 * MIN) {
    const inside = t > outage.from && t - 5 * MIN < outage.to;
    points.push([t, inside ? null : 200 + ((t / MIN) % 13)]);
  }
  return {
    range: '24h',
    from,
    to: T,
    points,
    stepMs: 5 * MIN,
    perCheck: false,
    noAnswer: [outage],
    usualMs: 205,
    fastestMs: 150,
    slowestMs: 840,
  };
}

const numbers = (svg: string, attr: string) =>
  [...svg.matchAll(new RegExp(`${attr}="([\\d.]+)"`, 'g'))].map((m) => Number(m[1]));

describe('the response chart (ADR-291)', () => {
  it('rounds the value axis up to even steps', () => {
    expect(niceMax(840, 4)).toBe(1000);
    expect(niceMax(212, 4)).toBe(400);
    expect(niceMax(95, 3)).toBe(150);
    expect(niceMax(0, 4)).toBe(400);
  });

  it('puts time labels on round hours or days, never more than asked', () => {
    const hours = timeTicks(T - DAY, T, 8);
    expect(hours).toHaveLength(7);
    expect(hours.every((t) => t.at % (3 * HOUR) === 0 && !t.daily)).toBe(true);
    expect(timeTicks(T - DAY, T, 3).every((t) => t.at % (6 * HOUR) === 0)).toBe(true);
    const days = timeTicks(T - 30 * DAY, T, 6);
    expect(days.every((t) => t.daily)).toBe(true);
    expect(days.length).toBeLessThanOrEqual(6);
    // A monitor added 40 minutes ago: minutes.
    expect(
      timeTicks(T - 40 * MIN, T, 4).map((t) => new Date(t.at).toISOString().slice(11, 16)),
    ).toEqual(['11:30', '11:40', '11:50']);
  });

  it('says a stretch in words: the day only where it is needed', () => {
    const a = Date.UTC(2026, 11, 9, 2, 40);
    expect(stretchWords(a, a + 15 * MIN, T, false)).toBe('02:40 to 02:55');
    expect(stretchWords(a, a + 15 * MIN, T, true)).toBe('Dec 9, 02:40 to 02:55');
    expect(
      stretchWords(Date.UTC(2026, 11, 9, 23, 50), Date.UTC(2026, 11, 10, 0, 10), T, false),
    ).toBe('Dec 9, 23:50 to Dec 10, 00:10');
    expect(stretchWords(T - 20 * MIN, T, T, false)).toBe('since 11:40');
  });

  it('stops the line at the outage and draws it as a red band named with its times', () => {
    const c = day();
    const svg = chartSvg(c, 'wide');
    expect(svg).toMatch(
      /^<svg class="chart chart-wide" role="img" aria-label="[^"]+" viewBox="0 0 794 230"/,
    );
    expect(svg).toContain('No answer</text>');
    expect(svg).toContain('>02:40 to 02:55</text>');
    const [x] = numbers(svg.match(/<rect class="band"[^>]+>/)![0], 'x');
    const [w] = numbers(svg.match(/<rect class="band"[^>]+>/)![0], 'width');
    const lines = [...svg.matchAll(/<path class="line" d="M([^"]+)"/g)].map((m) =>
      m[1]!.split(' L').map((p) => Number(p.split(',')[0])),
    );
    expect(lines).toHaveLength(2);
    expect(Math.max(...lines[0]!)).toBeLessThanOrEqual(x! + 0.1);
    expect(Math.min(...lines[1]!)).toBeGreaterThanOrEqual(x! + w! - 0.1);
    // No colour in the drawing itself: the stylesheet's classes give them (the tokens).
    expect(svg).not.toMatch(/#[0-9a-f]{3,6}\b|fill="(?!none)|stroke="|style=/i);
  });

  it('describes the chart for a screen reader, the same on every drawing', () => {
    const c = day();
    expect(chartDescription(c)).toBe(
      'Response time over the last 24 hours, in milliseconds. Usually 205 ms, fastest 150 ms, slowest 840 ms. No answer from 02:40 to 02:55 (UTC).',
    );
    const label = (s: string) => s.match(/aria-label="([^"]+)"/)![1];
    expect(label(chartSvg(c, 'narrow'))).toBe(label(chartSvg(c, 'wide')));
    expect(chartDescription({ ...c, points: [], noAnswer: [] })).toBe(
      'Response time over the last 24 hours, in milliseconds. No answers to show in this range.',
    );
  });

  it('draws the narrow chart narrower, with fewer labels that keep their size', () => {
    const c = day();
    const wide = chartSvg(c, 'wide');
    const narrow = chartSvg(c, 'narrow');
    expect(narrow).toContain(`viewBox="0 0 ${SIZES.narrow.w} ${SIZES.narrow.h}"`);
    const timeLabels = (s: string) => s.match(/text-anchor="middle"/g)?.length ?? 0;
    expect(timeLabels(narrow)).toBeLessThan(timeLabels(wide));
    expect(timeLabels(narrow)).toBeGreaterThanOrEqual(2);
    // At 390 px its 300 units fill a 328 px box: 13 units are a 14 px label there, and still
    // 11 px at 320 (the browser test measures every width).
    expect(Math.min(...numbers(narrow, 'font-size'))).toBeGreaterThanOrEqual(12);
    // Every time label stays inside the drawing.
    for (const m of narrow.matchAll(
      /<text x="([\d.]+)" y="[\d.]+" text-anchor="middle" font-size="(\d+)">([^<]+)</g,
    )) {
      const half = (m[3]!.length * Number(m[2]) * 0.62) / 2;
      expect(Number(m[1]) - half).toBeGreaterThanOrEqual(0);
      expect(Number(m[1]) + half).toBeLessThanOrEqual(SIZES.narrow.w);
    }
  });

  it('puts a band’s times on two lines where one line does not fit beside it', () => {
    expect(labelLines('Dec 12, 13:05 to 13:50')).toEqual([
      ['Dec 12, 13:05 to 13:50'],
      ['Dec 12', '13:05 to 13:50'],
      ['Dec 12, 13:05 to', '13:50'],
    ]);
    expect(labelLines('Dec 12, 23:50 to Dec 13, 00:20')).toEqual([
      ['Dec 12, 23:50 to Dec 13, 00:20'],
      ['Dec 12, 23:50 to', 'Dec 13, 00:20'],
    ]);
    expect(labelLines('since Dec 12, 13:05')).toEqual([
      ['since Dec 12, 13:05'],
      ['since Dec 12', '13:05'],
    ]);
    // A week with 45 minutes without an answer two thirds of the way along: the phone's chart
    // names it on two lines, the wide one on one.
    const from = T - 7 * DAY;
    const out = { from: Date.UTC(2026, 11, 12, 13, 5), to: Date.UTC(2026, 11, 12, 13, 50) };
    const points: (number | null)[][] = [];
    for (let t = from + HOUR; t <= T; t += HOUR) {
      // Slow in the 12 hours before it, where the label goes on a phone.
      const before = t > out.from - 12 * HOUR && t <= out.from;
      points.push([t, t > out.from && t - HOUR < out.to ? null : before ? 420 : 180]);
    }
    const week: ChartInput = { ...day(), range: '7d', from, points, noAnswer: [out] };
    const texts = (svg: string) => [...svg.matchAll(/>([^<>]+)<\/text>/g)].map((m) => m[1]);
    expect(texts(chartSvg(week, 'wide'))).toEqual(
      expect.arrayContaining(['No answer', 'Dec 12, 13:05 to 13:50']),
    );
    const narrow = chartSvg(week, 'narrow');
    expect(texts(narrow)).toEqual(
      expect.arrayContaining(['No answer', 'Dec 12', '13:05 to 13:50']),
    );
    // Inside the plot (the value axis's labels, left of it, aside).
    const band = [
      ...narrow.matchAll(
        /<text (?:class="na" )?x="([\d.]+)" y="[\d.]+" text-anchor="(start|end)" font-size="(\d+)">([^<]+)</g,
      ),
    ].filter((m) => Number(m[1]) > SIZES.narrow.left);
    expect(band.map((m) => m[4])).toEqual(
      expect.arrayContaining(['No answer', 'Dec 12', '13:05 to 13:50']),
    );
    // The line stays below the label where the label is: the value axis makes room.
    const lowest = Math.max(...band.map((m) => Number(m[0].match(/ y="([\d.]+)"/)![1])));
    const spans = band.map((m) => {
      const w = m[4]!.length * Number(m[3]) * 0.62;
      return m[2] === 'end' ? [Number(m[1]) - w, Number(m[1])] : [Number(m[1]), Number(m[1]) + w];
    });
    for (const [px, py] of [...narrow.matchAll(/(?:M| L)([\d.]+),([\d.]+)/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
    ])) {
      if (spans.some(([a, b]) => px! >= a! && px! <= b!)) expect(py).toBeGreaterThan(lowest + 2);
    }
    for (const m of band) {
      const w = m[4]!.length * Number(m[3]) * 0.62;
      const [l, r] =
        m[2] === 'end' ? [Number(m[1]) - w, Number(m[1])] : [Number(m[1]), Number(m[1]) + w];
      expect(l).toBeGreaterThanOrEqual(SIZES.narrow.left - 1);
      expect(r).toBeLessThanOrEqual(SIZES.narrow.w);
    }
  });

  it('keeps the line out of a short band widened to be seen, at every size', () => {
    // 30 days in 3-hour steps with 15 minutes without an answer: on a phone the band is
    // drawn wider than the space between two points.
    const from = T - 30 * DAY;
    const out = { from: Date.UTC(2026, 11, 3, 2, 40), to: Date.UTC(2026, 11, 3, 2, 55) };
    const points: (number | null)[][] = [];
    for (let t = from + 3 * HOUR; t <= T; t += 3 * HOUR) {
      points.push([t, t > out.from && t - 3 * HOUR < out.to ? null : 180 + ((t / HOUR) % 7)]);
    }
    const month: ChartInput = {
      ...day(),
      range: '30d',
      from,
      points,
      stepMs: 3 * HOUR,
      noAnswer: [out],
    };
    for (const size of CHART_SIZES) {
      const svg = chartSvg(month, size);
      const bands = [
        ...svg.matchAll(/<rect class="band" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g),
      ].map((m) => [Number(m[1]), Number(m[1]) + Number(m[2])] as const);
      expect(bands, size).toHaveLength(1);
      const xs = [...svg.matchAll(/<path class="line" d="M([^"]+)"/g)].map((m) =>
        m[1]!.split(' L').map((p) => Number(p.split(',')[0])),
      );
      expect(xs.length, size).toBeGreaterThanOrEqual(2);
      for (const line of xs) {
        for (const px of line) expect(px < bands[0]![0] || px > bands[0]![1], size).toBe(true);
        for (let i = 1; i < line.length; i++) {
          expect(line[i - 1]! < bands[0]![1] && line[i]! > bands[0]![0], size).toBe(false);
        }
      }
    }
  });

  it('starts at a new monitor: nothing before it, and a lone answer is a dot', () => {
    const from = T - 30 * MIN;
    const svg = chartSvg(
      {
        range: '24h',
        from,
        to: T,
        points: [
          [from + 10 * MIN, 120],
          [from + 15 * MIN, null],
          [from + 20 * MIN, 130],
          [from + 25 * MIN, 125],
        ],
        stepMs: 5 * MIN,
        perCheck: true,
        noAnswer: [],
        usualMs: 125,
        fastestMs: 120,
        slowestMs: 130,
      },
      'wide',
    );
    expect(svg).not.toContain('class="band"');
    expect(svg).toContain('<circle class="dot"');
    expect(svg.match(/<path class="line"/g)).toHaveLength(1);
  });

  it('gives every point a column: a line, a dot and a box with its time and answer (ADR-292)', () => {
    const c = { ...day(), perCheck: true };
    for (const size of CHART_SIZES) {
      const g = SIZES[size];
      const svg = chartSvg(c, size);
      const cols = [...svg.matchAll(/<g class="col" tabindex="-1">([\s\S]*?)<\/g><\/g>/g)].map(
        (m) => m[1]!,
      );
      expect(cols, size).toHaveLength(c.points.length);
      expect(c.points.length).toBeLessThanOrEqual(300);
      // The columns cover the plot side by side, without gaps or overlaps.
      const hits = cols.map((col) => {
        const [x] = numbers(col.match(/<rect class="hit"[^>]+>/)![0], 'x');
        const [w] = numbers(col.match(/<rect class="hit"[^>]+>/)![0], 'width');
        return [x!, x! + w!] as const;
      });
      // The first point is 5 minutes in: its column starts half a step before it.
      expect(hits[0]![0], size).toBeGreaterThanOrEqual(g.left);
      expect(hits[0]![0], size).toBeLessThan(g.left + 2);
      expect(hits.at(-1)![1], size).toBeCloseTo(g.w - g.right, 0);
      for (let i = 1; i < hits.length; i++) expect(hits[i]![0]).toBeCloseTo(hits[i - 1]![1], 0);
      // Each box stays inside the drawing.
      for (const col of cols) {
        const box = col.match(/<rect class="box"[^>]+>/)![0];
        const [bx] = numbers(box, 'x');
        const [bw] = numbers(box, 'width');
        expect(bx!, size).toBeGreaterThanOrEqual(0);
        expect(bx! + bw!, size).toBeLessThanOrEqual(g.w);
      }
    }
    const svg = chartSvg(c, 'wide');
    // A check: its time and its milliseconds, and a dot on the line.
    const at = c.points.findIndex(([t]) => t === Date.UTC(2026, 11, 15, 14 - 12, 30));
    const col = [...svg.matchAll(/<g class="col" tabindex="-1">([\s\S]*?)<\/g><\/g>/g)][at]![1]!;
    expect(col).toContain('>02:30</text>');
    expect(col).toMatch(/<text class="val" [^>]+>\d+ ms<\/text>/);
    expect(col).toContain('<circle class="pt"');
    // Inside the outage: "No answer", no dot.
    const out = [...svg.matchAll(/<g class="col" tabindex="-1">([\s\S]*?)<\/g><\/g>/g)][
      at + 3
    ]![1]!;
    expect(out).toContain('>02:45</text>');
    expect(out).toContain('<text class="val bad"');
    expect(out).toContain('>No answer</text>');
    expect(out).not.toContain('<circle');
    // Hidden until pointed at: the stylesheet does it, nothing inline.
    expect(svg).not.toMatch(/style=|visibility=|onmouse|<script/i);
  });

  it('puts the box left of the line near the right edge', () => {
    const c = { ...day(), perCheck: true };
    for (const size of CHART_SIZES) {
      const g = SIZES[size];
      const right = tipOf(c, size, T, 200, g.w - g.right);
      expect(right.bx + right.bw, size).toBeLessThan(g.w - g.right);
      const left = tipOf(c, size, T - DAY + 5 * MIN, 200, g.left + 1);
      expect(left.bx, size).toBeGreaterThan(g.left + 1);
      expect(left.lines).toEqual(['12:05']);
      expect(left.value).toBe('200 ms');
    }
  });

  it("shows a step's times and median where a point is a step, inside the drawing", () => {
    const from = T - 7 * DAY;
    const step = 43 * MIN;
    const points: (number | null)[][] = [];
    for (let t = from + step; t <= T; t += step) points.push([t, 210]);
    const week: ChartInput = {
      ...day(),
      range: '7d',
      from,
      points,
      stepMs: step,
      noAnswer: [],
    };
    const tip = tipOf(week, 'wide', Date.UTC(2026, 11, 14, 10, 34), 210, 400);
    expect(tip.lines).toEqual(['Dec 14, 09:51 to 10:34']);
    expect(tip.value).toBe('210 ms median');
    const night = tipOf(week, 'wide', Date.UTC(2026, 11, 15, 0, 20), 210, 400);
    expect(night.lines).toEqual(['Dec 14, 23:37 to Dec 15, 00:20']);
    // On a phone a step's times take two lines, and the box stays inside the drawing.
    for (const px of [SIZES.narrow.left, 170, SIZES.narrow.w - SIZES.narrow.right]) {
      const narrow = tipOf(week, 'narrow', Date.UTC(2026, 11, 14, 10, 34), 210, px);
      expect(narrow.bx).toBeGreaterThanOrEqual(0);
      expect(narrow.bx + narrow.bw).toBeLessThanOrEqual(SIZES.narrow.w);
    }
    expect(chartSvg(week, 'narrow').match(/<g class="col" tabindex="-1">/g)).toHaveLength(
      points.length,
    );
  });

  it('breaks the line where no check ran, and gives that stretch no column', () => {
    const from = T - 2 * HOUR;
    const points: (number | null)[][] = [];
    for (let t = from + 5 * MIN; t <= T; t += 5 * MIN) {
      // The checker stopped for 40 minutes: no check, so no point (not "no answer").
      if (t > T - 80 * MIN && t < T - 40 * MIN) continue;
      points.push([t, 200]);
    }
    const c: ChartInput = { ...day(), from, points, perCheck: true, noAnswer: [] };
    const svg = chartSvg(c, 'wide');
    expect(svg.match(/<path class="line"/g)).toHaveLength(2);
    expect(svg.match(/<g class="col" tabindex="-1">/g)).toHaveLength(points.length);
    expect(svg).not.toContain('No answer');
  });

  it('gives the favicons the state colours of the tokens', () => {
    const tokens = readFileSync(
      new URL('../../packages/design-tokens/tokens.css', import.meta.url),
      'utf8',
    );
    const f = favicons(tokens);
    const fill = (svg: string) => svg.match(/fill="(#[0-9a-fA-F]+)"/)![1];
    const token = (name: string) => tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]+);`))![1];
    expect(fill(f.operational)).toBe(token('ok'));
    expect(fill(f.slow)).toBe(token('warning'));
    expect(fill(f.down)).toBe(token('critical'));
    expect(fill(f.unknown)).toBe(token('text-muted'));
  });
});
