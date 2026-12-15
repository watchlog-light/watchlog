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
    const month: ChartInput = { ...day(), range: '30d', from, points, noAnswer: [out] };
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
