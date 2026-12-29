// SPDX-License-Identifier: AGPL-3.0-only
// The drawing of an attack and its time line (SPEC §4.20, ADR-357), from the story the words
// package tells of it: where each circle stands, the lines between them, the markers over the
// CPU's chart. Pure functions; what the attack is and what is done of it is the story's alone.
import type {
  AttackItem,
  Story,
  StoryCircle,
  StoryLine,
  StoryMoment,
} from '@watchlog/security-words';
import type { Speaker } from './security';
import { clock, dayWords } from './problem-words';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ---- the drawing ----

/** The drawing is 800 units wide, whatever the room; its height is in px. */
export const WIDTH = 800;
/** Half a circle and the air beside it, where a line begins and ends. */
const REACH = 40;
const LOW = 552;
/** Above the first circle's middle and below the last one's, whose name may take three lines. */
const ENDS = 190;
/** From one circle to the next below it; closer when a column has more than three. */
const ROW = 166;
const TIGHT = 135;
/** Under the frame's name, when circles stand below it. */
const NAME = 56;

export type Tone = 'red' | 'amber' | 'blue' | 'grey';
export interface Placed {
  id: string;
  /** Percent of the width, and px from the top. */
  x: number;
  y: number;
}
export interface Drawn {
  key: string;
  from: string;
  to: string;
  d: string;
}
export interface Drawing {
  height: number;
  /** The server or cluster they are in, in percent of the width. */
  frame: { left: number; width: number };
  /** From one column to the next, in percent: a name may not be wider. */
  gap: number;
  circles: Map<string, Placed>;
  lines: Drawn[];
}

const byTime = (a: StoryCircle, b: StoryCircle) =>
  (a.at ?? '') < (b.at ?? '') ? -1 : (a.at ?? '') > (b.at ?? '') ? 1 : 0;
const middle = (list: number[]) => (Math.min(...list) + Math.max(...list)) / 2;

/** Where everything of an attack stands: from the stranger on the left to what it talks to. */
export function drawingOf(story: Pick<Story, 'circles' | 'lines'>): Drawing {
  const { circles, lines } = story;
  const left = circles.filter((c) => c.side === 'left').sort(byTime);
  const right = circles.filter((c) => c.side === 'right').sort(byTime);
  const inside = circles.filter((c) => c.side === 'inside');
  const depths = [...new Set(inside.map((c) => c.depth))].sort((a, b) => a - b);
  const columns = depths.map((d) => inside.filter((c) => c.depth === d).sort(byTime));

  // Beside what it came from; what runs stands above what was left behind.
  const parent = new Map(lines.map((l) => [l.to, l.from]));
  const order = new Map<string, number>();
  columns.forEach((column, i) => {
    if (i > 0) {
      const place = (c: StoryCircle) => order.get(parent.get(c.id) ?? '') ?? columns.length * 10;
      const runs = (c: StoryCircle) => (c.kind === 'program' ? 0 : 1);
      column.sort((a, b) => place(a) - place(b) || runs(a) - runs(b) || byTime(a, b));
    }
    column.forEach((c, n) => order.set(c.id, i * 10 + n));
  });

  const most = Math.max(1, left.length, right.length, ...columns.map((c) => c.length));
  const row = most <= 3 ? ROW : TIGHT;
  const top = (columns[0]?.length ?? 0) >= 3 ? NAME : 0;
  const height = Math.max(LOW, (most - 1) * row + ENDS) + top;
  // Its name stands under a circle, so a column sits a little above the middle.
  const centre = top + (height - top) / 2 - 22;
  const spread = (n: number, count: number) => centre + (n - (count - 1) / 2) * row;

  const from = left.length ? 156 : 8;
  const to = right.length ? 636 : 792;
  const place = new Map<string, Placed>();
  const put = (c: StoryCircle, x: number, y: number) =>
    place.set(c.id, { id: c.id, x: (x / WIDTH) * 100, y });
  // Three columns or more use the whole frame, two stand closer together.
  const n = columns.length;
  const margin = n === 2 ? 0.25 : 1 / 6;
  const columnAt = (i: number) =>
    from + (to - from) * (n === 1 ? 0.5 : margin + (i * (1 - 2 * margin)) / (n - 1));
  columns.forEach((column, i) =>
    column.forEach((c, row) => put(c, columnAt(i), spread(row, column.length))),
  );
  // Outside, each stands where what it is tied to does, as long as they don't meet.
  const beside = (its: StoryCircle[], x: number, ends: (id: string) => string[]) => {
    const wish = its
      .map((c) => {
        const ys = ends(c.id).flatMap((id) => place.get(id)?.y ?? []);
        return { c, y: ys.length ? middle(ys) : centre };
      })
      .sort((a, b) => a.y - b.y);
    const apart = wish.every((w, i) => i === 0 || w.y - wish[i - 1]!.y >= TIGHT);
    wish.forEach((w, i) => put(w.c, x, apart ? w.y : spread(i, wish.length)));
  };
  beside(left, 72, (id) => lines.filter((l) => l.from === id).map((l) => l.to));
  beside(right, 728, (id) => lines.filter((l) => l.to === id).map((l) => l.from));

  const xs = [...new Set([...place.values()].map((c) => c.x))].sort((a, b) => a - b);
  const gap = Math.min(100, ...xs.slice(1).map((x, i) => x - xs[i]!));

  return {
    height,
    gap,
    frame: { left: (from / WIDTH) * 100, width: ((to - from) / WIDTH) * 100 },
    circles: place,
    lines: lines.flatMap((l) => {
      const a = place.get(l.from);
      const b = place.get(l.to);
      return a && b
        ? [{ key: `${l.from} > ${l.to}`, from: l.from, to: l.to, d: pathOf(a, b) }]
        : [];
    }),
  };
}

/**
 * The same circles below each other, for a narrow page. Each stands under what it came from, and
 * `tied` says that it does; what talks to the outside comes last, right above what it talks to.
 * What isn't known to belong together isn't tied (ADR-357).
 */
export function listOf(story: Pick<Story, 'circles' | 'lines'>): { id: string; tied: boolean }[] {
  const { circles, lines } = story;
  const byId = new Map(circles.map((c) => [c.id, c]));
  const inside = circles.filter((c) => c.side === 'inside').sort(byTime);
  const into = (id: string, side: StoryCircle['side']) =>
    lines.flatMap((l) => (l.from === id && byId.get(l.to)?.side === side ? [byId.get(l.to)!] : []));
  const outside = new Set(lines.flatMap((l) => (byId.get(l.to)?.side === 'right' ? [l.from] : [])));
  const leads = (id: string, seen = new Set<string>()): boolean =>
    outside.has(id) ||
    (!seen.has(id) && into(id, 'inside').some((c) => leads(c.id, new Set(seen).add(id))));
  const last = (a: StoryCircle, b: StoryCircle) =>
    Number(leads(a.id)) - Number(leads(b.id)) || byTime(a, b);

  const children = new Set(inside.flatMap((c) => into(c.id, 'inside').map((x) => x.id)));
  const roots = inside.filter((c) => !children.has(c.id)).sort(last);
  const thread = new Map<string, string>();
  const rows: { id: string; tied: boolean }[] = [];
  const walk = (c: StoryCircle, root: string) => {
    if (thread.has(c.id)) return;
    thread.set(c.id, root);
    rows.push({ id: c.id, tied: c.id !== root });
    into(c.id, 'inside')
      .sort(last)
      .forEach((x) => walk(x, root));
  };
  for (const c of [...roots, ...inside]) walk(c, c.id);

  const end = thread.get(rows.at(-1)?.id ?? '');
  const right = circles.filter((c) => c.side === 'right').sort(byTime);
  return [
    ...circles.flatMap((c) => (c.side === 'left' ? [{ id: c.id, tied: false }] : [])),
    ...rows,
    ...right.map((c) => ({
      id: c.id,
      tied: lines.some((l) => l.to === c.id && thread.get(l.from) === end),
    })),
  ];
}

const round = (n: number) => Math.round(n * 10) / 10;
/** From one circle's edge to another's: straight on one height, else a bow. */
function pathOf(a: Placed, b: Placed): string {
  const [ax, bx] = [(a.x / 100) * WIDTH, (b.x / 100) * WIDTH];
  if (Math.abs(ax - bx) < REACH) {
    // One above the other: around on the right.
    const [x, out] = [ax + REACH, ax + REACH * 2.2];
    return `M${round(x)} ${round(a.y)}C${round(out)} ${round(a.y)} ${round(out)} ${round(b.y)} ${round(x)} ${round(b.y)}`;
  }
  const way = bx > ax ? 1 : -1;
  const [x1, x2] = [ax + way * REACH, bx - way * REACH];
  if (Math.abs(a.y - b.y) < 1) return `M${round(x1)} ${round(a.y)}H${round(x2)}`;
  const down = b.y > a.y ? 1 : -1;
  const y1 = a.y + down * 15;
  const w = x2 - x1;
  return `M${round(x1)} ${round(y1)}C${round(x1 + w * 0.575)} ${round(y1 + down * 20)} ${round(x1 + w * 0.45)} ${round(b.y)} ${round(x2)} ${round(b.y)}`;
}

/** A line's colour: red while they hold both ends, amber where it leads outside. */
export function toneOf(line: StoryLine, circles: Map<string, StoryCircle>): Tone {
  const from = circles.get(line.from);
  const to = circles.get(line.to);
  if (to?.state === 'frozen') return 'blue';
  const calm = (c: StoryCircle | undefined) => c?.state === 'gone' || c?.state === 'fixed';
  if (calm(from) || calm(to) || from?.state === 'frozen') return 'grey';
  return to?.side === 'right' ? 'amber' : 'red';
}

// ---- the time line ----

export interface Span {
  from: number;
  to: number;
}

/** What the time line shows: the attack, and a little before it. */
export function windowOf(beganAt: string, now: number): Span {
  const began = Date.parse(beganAt);
  // A browser's clock may be behind.
  const to = Math.max(now, began + MIN);
  const before = Math.min(2 * HOUR, Math.max(3 * MIN, (to - began) * 0.18));
  // The metrics' range has an end: a month.
  return { from: Math.max(began - before, to - 30 * DAY), to };
}

/** Where a moment stands on it, in percent. */
export const partOf = (at: number, { from, to }: Span) =>
  Math.min(100, Math.max(0, ((at - from) / Math.max(1, to - from)) * 100));

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080].map((m) => m * MIN);
/** A few round times under it; none where "now" stands. */
export function ticksOf(w: Span): { at: number; x: number; text: string }[] {
  const step = STEPS.find((s) => (w.to - w.from) / s <= 5) ?? STEPS.at(-1)!;
  const zone = new Date(w.to).getTimezoneOffset() * MIN;
  const first = Math.ceil((w.from - zone) / step) * step + zone;
  const out = [];
  for (let at = first; at < w.to; at += step) {
    const x = partOf(at, w);
    const iso = new Date(at).toISOString();
    if (x <= 93) out.push({ at, x, text: step >= DAY ? dayWords(iso, w.to) : clock(iso) });
  }
  return out;
}

export interface Marker {
  id: string;
  kind: string;
  at: number;
  /** In percent of the chart. */
  x: number;
  text: StoryMoment['text'];
}
/** The attack's moments over the chart, side by side where they would cover each other. */
export function markersOf(moments: StoryMoment[], w: Span, width: number): Marker[] {
  const its = moments
    .filter((m) => m.tone === 'bad')
    .map((m) => ({ id: m.id, kind: m.kind, at: Date.parse(m.at), text: m.text }))
    .filter((m) => m.at >= w.from && m.at <= w.to);
  // 29 px from one to the next, as wide as they are.
  const gap = width > 0 ? (29 / width) * 100 : 0;
  const out: Marker[] = [];
  for (const m of its) {
    const x = Math.max(partOf(m.at, w), out.length ? out.at(-1)!.x + gap : 0);
    out.push({ ...m, x });
  }
  // The last ones may not leave the chart: they push the ones before them back.
  for (let i = out.length - 1, most = 100; i >= 0; i--, most -= gap)
    if (out[i]!.x > most) out[i]!.x = Math.max(0, most);
    else break;
  return out;
}

/** The checks of programs that take the machine's CPU, or send so much that it does. */
const BUSY = new Set(['mining', 'mining_pool', 'attacking_others']);
/** When something of theirs used the CPU: from its start until it stood still or was gone. */
export function busyOf(items: AttackItem[], now: number): Span[] {
  const spans = items
    .filter((i) => i.link !== 'time' && (BUSY.has(i.code) || i.facts.hot === true))
    .map((i) => ({
      from: Date.parse(typeof i.facts.since === 'string' ? i.facts.since : i.at),
      to: Math.min(...[i.over, i.frozen].map((x) => (x ? Date.parse(x) : now)), now),
    }))
    .filter((s) => s.to > s.from)
    .sort((a, b) => a.from - b.from);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

/** Whether they used the CPU at a moment. */
export const isBusy = (at: number, spans: Span[]) => spans.some((s) => at >= s.from && at <= s.to);

/** The chart is 1000 wide and 96 high; 100 % is at the top. */
export const CHART = { width: 1000, height: 96 };
const yOf = (value: number) => round(95 - Math.min(1, Math.max(0, value)) * 90);
export interface Piece {
  line: string;
  area: string;
  busy: boolean;
}
/** The CPU as pieces of a line, red where they used it; without data there is a gap. */
export function piecesOf(points: (number | null)[][], w: Span, busy: Span[]): Piece[] {
  const out: Piece[] = [];
  let part: { x: number; y: number }[] = [];
  let mood = false;
  const close = () => {
    if (part.length > 1) {
      const line = part.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('');
      out.push({ line, area: `${line}L${part.at(-1)!.x} 95L${part[0]!.x} 95Z`, busy: mood });
    }
    part = [];
  };
  for (const [t, v] of points) {
    if (t === null || t === undefined || v === null || v === undefined) {
      close();
      continue;
    }
    const at = t * 1000;
    if (at < w.from || at > w.to) continue;
    const p = { x: round((partOf(at, w) / 100) * CHART.width), y: yOf(v) };
    const now = isBusy(at, busy);
    if (part.length && now !== mood) {
      // The rise belongs to them, and so does the fall.
      const last = part.at(-1)!;
      if (now) {
        close();
        part = [last];
      } else {
        part.push(p);
        close();
      }
    }
    mood = now;
    part.push(p);
  }
  close();
  return out;
}

/** The CPU at a moment: the last value before it, if it isn't older than two steps. */
export function valueAt(points: (number | null)[][], at: number, step: number): number | null {
  let found: number | null = null;
  for (const [t, v] of points) {
    if (typeof t !== 'number' || t * 1000 > at) break;
    if (typeof v === 'number' && at - t * 1000 <= Math.max(2 * step, 120) * 1000) found = v;
  }
  return found;
}

/** The server or node whose CPU is shown: where they use it or did, else the first of the attack. */
export function busyNode(items: AttackItem[], nodes: string[]): string | null {
  const busy = items.filter((i) => BUSY.has(i.code) && typeof i.facts.node === 'string');
  const its = busy.find((i) => !i.over) ?? busy[0];
  return (its?.facts.node as string | undefined) ?? nodes[0] ?? null;
}

// ---- words ----

/** "17 min 14 s", "3 h 12 min", "2 days 4 h": how long somebody is inside. */
export function lastedWords(s: Speaker, ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const parts: [number, string][] = [
    [Math.floor(sec / 86_400), 'days'],
    [Math.floor((sec % 86_400) / 3600), 'hours'],
    [Math.floor((sec % 3600) / 60), 'minutes'],
    [sec % 60, 'seconds'],
  ];
  const first = parts.findIndex(([n]) => n > 0);
  if (first < 0) return s.page('attack.span.seconds', { n: 0 });
  return parts
    .slice(first, first + 2)
    .filter(([n], i) => i === 0 || n > 0)
    .map(([n, unit]) => s.page(`attack.span.${unit}`, { n }))
    .join(' ');
}

/** The circle a moment is about: the one of its kind, where its finding stands for more than one. */
export function circleOfMoment(
  story: Pick<Story, 'circles' | 'more'>,
  m: Pick<StoryMoment, 'id' | 'kind'>,
): StoryCircle | null {
  const all = [...story.circles, ...story.more];
  const its = all.filter((c) => c.items.includes(m.id));
  return all.find((c) => c.id === m.id) ?? its.find((c) => c.kind === m.kind) ?? its[0] ?? null;
}

/** The moment that is told at `head`, the last before it; null before the first. */
export const momentAt = (moments: StoryMoment[], head: number): StoryMoment | null =>
  moments.findLast((m) => m.tone !== 'told' && Date.parse(m.at) <= head) ?? null;
