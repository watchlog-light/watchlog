// SPDX-License-Identifier: AGPL-3.0-only
// The drawing of an attack and its time line (ADR-357): every circle has a place of its own, a
// line or a dot stands only where two things are known to belong together, and the CPU is red
// only while something of theirs used it.
import type { SecurityAnswer } from '@watchlog/api-types';
import { storyOf, type AttackItem, type Story, type StoryCircle } from '@watchlog/security-words';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  busyNode,
  busyOf,
  circleOfMoment,
  drawingOf,
  isBusy,
  lastedWords,
  listOf,
  markersOf,
  momentAt,
  partOf,
  piecesOf,
  ticksOf,
  toneOf,
  valueAt,
  windowOf,
} from '@/lib/attack';
import { speaker } from '@/lib/security';
import attack from './fixtures/security/attack.json';
import attackAfter from './fixtures/security/attack-after.json';
import attackKube from './fixtures/security/attack-kubernetes.json';
import signs from './fixtures/security/signs.json';

const told = (file: unknown): { story: Story; items: AttackItem[]; now: number } => {
  const a = file as SecurityAnswer;
  const items = a.incident!.items as AttackItem[];
  const story = storyOf(items, {
    side: a.side,
    name: 'production',
    marks: a.incident!.marks,
    told: a.incident!.openedAt,
  });
  return { story, items, now: Date.parse(a.lookedAt!) + 20_000 };
};
const SERVER = told(attack);
const AFTER = told(attackAfter);
const KUBE = told(attackKube);
const GUESSED = told(signs);
const nameOf = (story: Story, id: string) => story.circles.find((x) => x.id === id)!.kind;

describe('the drawing', () => {
  it('goes from the stranger over their machine to what they talk to', () => {
    const { story } = SERVER;
    const d = drawingOf(story);
    const at = (kind: string) => d.circles.get(story.circles.find((c) => c.kind === kind)!.id)!;
    const order = ['who', 'door', 'box', 'program', 'pool'].map((k) => at(k).x);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The stranger and the pool are outside of the frame, everything else is in it.
    const { left, width } = d.frame;
    for (const c of story.circles) {
      const { x } = d.circles.get(c.id)!;
      expect(x > left && x < left + width, c.kind).toBe(c.side === 'inside');
    }
    // What talks to the outside stands level with it: that line is straight.
    expect(at('pool').y).toBeCloseTo(at('program').y);
    expect(d.lines.find((l) => l.to === at('pool').id)!.d).toMatch(/^M[\d.]+ [\d.]+H[\d.]+$/);
  });

  it('gives every circle its own place, however many there are, and room for its name', () => {
    const one = SERVER.story.circles.find((c) => c.kind === 'key')!;
    // As many as a story ever draws, all of them left behind by one container.
    const many: StoryCircle[] = [
      ...SERVER.story.circles.filter((c) => c.kind !== 'key'),
      { ...one, id: 'k1' },
      { ...one, id: 'k2' },
    ];
    for (const circles of [
      SERVER.story.circles,
      KUBE.story.circles,
      GUESSED.story.circles,
      many,
      [one],
    ]) {
      const d = drawingOf({ circles, lines: SERVER.story.lines });
      const places = [...d.circles.values()];
      expect(places).toHaveLength(circles.length);
      for (const [i, a] of places.entries()) {
        // A name has two lines under its circle.
        expect(a.y).toBeGreaterThanOrEqual(45);
        expect(a.y).toBeLessThanOrEqual(d.height - 110);
        expect(a.x).toBeGreaterThan(5);
        expect(a.x).toBeLessThan(95);
        for (const b of places.slice(i + 1)) {
          const beside = Math.abs(a.x - b.x) >= d.gap - 0.01;
          expect(beside || Math.abs(a.y - b.y) >= 130, `${a.id} and ${b.id}`).toBe(true);
        }
      }
    }
  });

  it('is the same drawing after the steps: nothing moves when a step is ticked', () => {
    const places = (s: Story) =>
      [...drawingOf(s).circles.values()].map((c) => [nameOf(s, c.id), c.x, c.y]);
    expect(places(AFTER.story)).toEqual(places(SERVER.story));
  });

  it('draws a line only between two circles the story ties together', () => {
    for (const { story } of [SERVER, KUBE, GUESSED]) {
      const d = drawingOf(story);
      expect(d.lines.map((l) => [l.from, l.to])).toEqual(story.lines.map((l) => [l.from, l.to]));
    }
    // The job somebody left after a guessed password isn't tied to the login by anything known.
    const job = GUESSED.story.circles.find((c) => c.kind === 'job')!;
    expect(drawingOf(GUESSED.story).lines.some((l) => l.to === job.id)).toBe(false);
  });

  it('colours a line by what it still is', () => {
    const tones = ({ story }: { story: Story }) => {
      const byId = new Map(story.circles.map((c) => [c.id, c]));
      return Object.fromEntries(
        story.lines.map((l) => [
          `${byId.get(l.from)!.kind} > ${byId.get(l.to)!.kind}`,
          toneOf(l, byId),
        ]),
      );
    };
    expect(tones(SERVER)).toEqual({
      'who > door': 'red',
      'door > box': 'red',
      'box > program': 'red',
      'box > key': 'red',
      'box > job': 'red',
      'program > pool': 'amber',
    });
    // Closed doors and things that are gone are grey, what stands still is blue.
    expect(tones(AFTER)).toEqual({
      'who > door': 'grey',
      'door > box': 'blue',
      'box > program': 'blue',
      'box > key': 'grey',
      'box > job': 'grey',
      'program > pool': 'grey',
    });
  });
});

describe('the list on a narrow page', () => {
  const list = ({ story }: { story: Story }) =>
    listOf(story).map((x) => `${x.tied ? '· ' : ''}${nameOf(story, x.id)}`);
  it('ties a circle only to what it came from, and ends with whom they talk to', () => {
    expect(list(SERVER)).toEqual(['who', 'door', '· box', '· key', '· job', '· program', '· pool']);
    // Two threads: the shell of the shop's app, and a workload that mines. Nothing ties them.
    expect(list(KUBE)).toEqual(['who', 'box', '· program', 'box', '· program', '· pool']);
    const second = listOf(KUBE.story)[3]!.id;
    expect(JSON.stringify(KUBE.story.circles.find((c) => c.id === second)!.title)).toContain(
      'node-helper',
    );
    expect(list(GUESSED)).toEqual(['who', 'login', 'job']);
  });

  it('has every circle once, also where two things point at each other', () => {
    const [a, b] = SERVER.story.circles.filter((c) => c.side === 'inside');
    const loop = {
      circles: [a!, b!],
      lines: [
        { from: a!.id, to: b!.id, live: false },
        { from: b!.id, to: a!.id, live: false },
      ],
    };
    expect(
      listOf(loop)
        .map((x) => x.id)
        .sort(),
    ).toEqual([a!.id, b!.id].sort());
  });
});

describe('the time line', () => {
  const MIN = 60_000;
  const { story, items, now } = SERVER;
  const w = windowOf(story.began, now);

  it('shows the attack with a little before it, and never more than a month', () => {
    const began = Date.parse(story.began);
    expect(w.to).toBe(now);
    expect(began - w.from).toBeGreaterThanOrEqual(3 * MIN);
    expect(partOf(began, w)).toBeGreaterThan(10);
    const old = windowOf(new Date(now - 90 * 24 * 60 * MIN).toISOString(), now);
    expect(now - old.from).toBe(30 * 24 * 60 * MIN);
    // A long one doesn't begin with half a day of nothing.
    const long = windowOf(new Date(now - 5 * 24 * 60 * MIN).toISOString(), now);
    expect(now - 5 * 24 * 60 * MIN - long.from).toBe(120 * MIN);
    // A clock that is behind the attack doesn't turn it around.
    const behind = windowOf(story.began, Date.parse(story.began) - 60 * MIN);
    expect(behind.to).toBeGreaterThan(Date.parse(story.began));
    expect(behind.from).toBeLessThan(Date.parse(story.began));
  });

  it('has a few round times under it, and none where "now" stands', () => {
    for (const minutes of [4, 21, 95, 600, 4000, 30_000]) {
      const span = { from: now - minutes * MIN, to: now };
      const ticks = ticksOf(span);
      expect(ticks.length, `${minutes} min`).toBeGreaterThanOrEqual(1);
      expect(ticks.length).toBeLessThanOrEqual(6);
      expect(ticks.every((t) => t.x >= 0 && t.x <= 93)).toBe(true);
    }
    expect(ticksOf({ from: now - 21 * MIN, to: now })[0]!.text).toMatch(/^\d\d:\d[05]$/);
  });

  it('puts a marker for each bad moment, side by side and inside of the chart', () => {
    for (const width of [900, 320]) {
      const markers = markersOf(story.moments, w, width);
      expect(markers.map((m) => m.kind)).toEqual(['box', 'program', 'pool', 'key', 'job']);
      for (const [i, m] of markers.entries()) {
        expect(m.x).toBeLessThanOrEqual(100);
        if (i) expect(((m.x - markers[i - 1]!.x) / 100) * width).toBeGreaterThanOrEqual(28.9);
      }
    }
    // Many at once at the very end push each other back, not out.
    const late = story.moments
      .filter((m) => m.tone === 'bad')
      .map((m) => ({ ...m, at: new Date(now - 1000).toISOString() }));
    const pushed = markersOf(late, w, 900);
    expect(pushed.at(-1)!.x).toBe(100);
    expect(pushed[0]!.x).toBeGreaterThan(80);
  });

  it('is red only while something of theirs used the CPU', () => {
    const busy = busyOf(items, now);
    expect(busy).toHaveLength(1);
    expect(busy[0]!.to).toBe(now);
    const start = busy[0]!.from;
    expect([isBusy(start - 1000, busy), isBusy(start + 1000, busy)]).toEqual([false, true]);
    // Frozen: green again from that moment on.
    const after = busyOf(AFTER.items, AFTER.now);
    expect(after[0]!.to).toBeLessThan(AFTER.now);
    expect(isBusy(AFTER.now, after)).toBe(false);
    // Nobody used it after a guessed password.
    expect(busyOf(GUESSED.items, GUESSED.now)).toEqual([]);
  });

  it('draws the CPU in pieces: a gap where nothing was measured, and the rise is theirs', () => {
    const at = (min: number) => (w.from + min * MIN) / 1000;
    const busy = [{ from: w.from + 5 * MIN, to: w.from + 8 * MIN }];
    const points = [
      [at(1), 0.2],
      [at(2), 0.2],
      [at(3), null],
      [at(4), 0.2],
      [at(4.5), 0.2],
      [at(5.5), 0.9],
      [at(7), 0.9],
      [at(9), 0.2],
      [at(10), 0.2],
    ];
    const pieces = piecesOf(points, w, busy);
    expect(pieces.map((p) => p.busy)).toEqual([false, false, true, false]);
    // The red piece begins at the last calm point, so that the rise is red.
    const xOf = (d: string) => Number(/^M([\d.]+)/.exec(d)![1]);
    expect(xOf(pieces[2]!.line)).toBeCloseTo((partOf(w.from + 4.5 * MIN, w) / 100) * 1000, 0);
    expect(piecesOf([], w, busy)).toEqual([]);
  });

  it('says the value of a moment, and nothing where the last one is long ago', () => {
    const t = Math.floor(now / 1000) - 600;
    const points = [
      [t, 0.2],
      [t + 15, 0.9],
    ];
    expect(valueAt(points, (t + 20) * 1000, 15)).toBe(0.9);
    expect(valueAt(points, (t + 5) * 1000, 15)).toBe(0.2);
    expect(valueAt(points, (t + 400) * 1000, 15)).toBeNull();
    expect(valueAt(points, (t - 5) * 1000, 15)).toBeNull();
  });

  it('shows the machine they use, not the first one they came to', () => {
    expect(busyNode(items, ['web-9'])).toBe('web-2');
    const before = items.map((i) => ({ ...i, over: i.at, facts: { ...i.facts, node: 'web-7' } }));
    expect(busyNode([...before, ...items], [])).toBe('web-2');
    expect(busyNode(before, [])).toBe('web-7');
    expect(busyNode(KUBE.items, [])).toBe('worker-2');
    expect(busyNode(GUESSED.items, GUESSED.story.nodes)).toBe('web-1');
    expect(busyNode([], [])).toBeNull();
  });

  it('knows the moment that is shown, and the circle it is about', () => {
    const at = (kind: string) => story.moments.find((m) => m.kind === kind)!;
    const pool = at('pool');
    expect(momentAt(story.moments, Date.parse(pool.at))!.id).toBe(pool.id);
    expect(momentAt(story.moments, Date.parse(story.began) - 1000)).toBeNull();
    // "WatchLog tells you" is no moment of the attack.
    for (const m of story.moments) {
      const then = momentAt(story.moments, Date.parse(m.at));
      expect(then?.tone).not.toBe('told');
    }
    for (const kind of ['box', 'program', 'pool', 'key', 'job'])
      expect(circleOfMoment(story, at(kind))?.kind).toBe(kind);
    expect(circleOfMoment(story, { id: '', kind: 'told' })).toBeNull();
  });

  it('counts how long: the two largest parts, in plain words', () => {
    const s = speaker(createAppI18n().global.t as never, now);
    const S = 1000;
    expect(
      [0, 9 * S, 17 * 60 * S + 14 * S, 3 * 3600 * S, 3 * 3600 * S + 12 * 60 * S].map((ms) =>
        lastedWords(s, ms),
      ),
    ).toEqual(['0 s', '9 s', '17 min 14 s', '3 h', '3 h 12 min']);
    expect(lastedWords(s, 26 * 3600 * S)).toBe('1 day 2 h');
    expect(lastedWords(s, 50 * 3600 * S)).toBe('2 days 2 h');
    expect(lastedWords(s, -5)).toBe('0 s');
  });
});
