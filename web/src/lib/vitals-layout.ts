// SPDX-License-Identifier: AGPL-3.0-only
// Vitals (1.14.0, the design cell-map): everything the org runs as a map, computed here and only
// drawn by the page. One cell per cluster or fleet: its nucleus, a circle per category (nodes or
// servers, applications, workloads or services, jobs, Wi-Fi, certificates) with its count, its
// healthy things as small dots (at most MAX_DOTS; the badge has the real count) and its problems
// as named circles. The rules the tests hold it to: cells never overlap, and no label covers a
// circle, another label, or leaves the map's bounds. Text widths are estimated from the number of
// characters at a width per em a little wider than the fonts', so a drawn label never passes the
// box it was placed in. Pure: GET /overview/all in, shapes out.
import { packSiblings } from 'd3-hierarchy';
import type { AllClusters, AllClustersRow } from '@watchlog/api-types';
import { boardRows, type BoardRow, type RowKey, type Subject } from '@/lib/all-clusters-board';

export type Status = 'critical' | 'warning' | 'healthy';
export interface Pt {
  x: number;
  y: number;
}
export interface Circle extends Pt {
  r: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A line of text: the box it takes and where it is drawn (`at` is the baseline's anchor). */
export interface Label {
  text: string;
  box: Box;
  at: Pt;
  anchor: 'start' | 'middle' | 'end';
  font: 'mono' | 'sans';
  size: number;
}

/** Something drawn by name: a problem (or in Everything, a healthy one), or "N more". */
export interface Thing {
  key: string;
  status: Status;
  /** Null for "N more". */
  subject: Subject | null;
  problemId: string | null;
  /** Its worst open problem in one line. */
  problem: string | null;
  circle: Circle;
  label: Label;
  /** "N more": how many are not drawn; 0 for a thing. */
  more: number;
}

export interface Category {
  key: RowKey;
  /** The board's row name: nodes, servers, applications, workloads, services, jobs, wifi, certificates. */
  name: string;
  total: number;
  problems: number;
  healthy: number;
  circle: Circle;
  /** The count's badge. */
  badge: Circle;
  label: Label;
  dots: Circle[];
  things: Thing[];
  row: BoardRow;
}

export interface Cell {
  id: string;
  name: string;
  kind: AllClustersRow['kind'];
  status: AllClustersRow['status'];
  critical: number;
  warning: number;
  center: Pt;
  /** The membrane's radius around the nucleus. */
  membrane: number;
  /** The radius that holds all of the cell, labels included. */
  bound: number;
  nucleus: Circle;
  title: Label;
  sub: Label | null;
  categories: Category[];
}

export interface VitalsLayout {
  root: { circle: Circle; title: Label; sub: Label };
  cells: Cell[];
  /** Everything drawn, labels included. */
  bounds: Box;
}

/** The words the layout measures; the page passes its translations. */
export interface LayoutText {
  rootTitle: string;
  rootSub: string;
  /** Under a nucleus: "2 critical · 6 warning", "Healthy"; null for nothing. */
  cellSub: (c: AllClustersRow) => string | null;
  /** The category circle's label: "Workloads". */
  category: (name: string) => string;
  /** "N more". */
  more: (n: number) => string;
}

export interface LayoutOptions {
  /** Everything: healthy things the backend names are drawn by name too (else as dots). */
  everything?: boolean;
}

// Sizes, in the map's units (pixels at zoom 1).
export const ROOT_R = 30;
export const NUCLEUS_R = 44;
export const CATEGORY_R = 22;
export const THING_R = 15;
export const HEALTHY_R = 10;
export const DOT_R = 3.5;
export const BADGE_R = 9;
/** The healthy dots a category shows at most; its badge has the real count. */
export const MAX_DOTS = 12;
/** The circles a category names at most, "N more" included. */
export const MAX_NAMED = 12;
const CATEGORY_D = 118;
const THING_D = 196;
const RING_STEP = 40;
const MAX_RINGS = 24;
/** The space kept between any two shapes of a cell. */
export const PAD = 4;
const CELL_GAP = 40;
const LABEL_H = 16;
const LABEL_GAP = 6;
/** Width per character, in em: a little over JetBrains Mono's 0.6 and Inter's average. */
const EM = { mono: 0.62, sans: 0.62 } as const;

export const textWidth = (text: string, font: 'mono' | 'sans', size: number) =>
  Math.ceil(text.length * size * EM[font]);

/** A one-line label anchored at (x, baseline). */
export function makeLabel(
  text: string,
  font: 'mono' | 'sans',
  size: number,
  anchor: Label['anchor'],
  x: number,
  baseline: number,
): Label {
  const w = textWidth(text, font, size);
  const h = Math.max(LABEL_H, Math.round(size * 1.35));
  const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
  // The box from a little above the cap height to below the descenders.
  return {
    text,
    font,
    size,
    anchor,
    at: { x, y: baseline },
    box: { x: left, y: baseline - size - (h - size) / 2 + 2, w, h },
  };
}

// --- Geometry ---------------------------------------------------------------------------

export const circlesOverlap = (a: Circle, b: Circle, pad = 0) =>
  Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + pad;

export const boxesOverlap = (a: Box, b: Box, pad = 0) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

export function circleBoxOverlap(c: Circle, b: Box, pad = 0): boolean {
  const nx = Math.max(b.x, Math.min(c.x, b.x + b.w));
  const ny = Math.max(b.y, Math.min(c.y, b.y + b.h));
  return Math.hypot(c.x - nx, c.y - ny) < c.r + pad;
}

type Shape = { c: Circle } | { b: Box };

/** The shapes placed so far in a cell; a new one goes where it touches none of them. */
class Space {
  readonly shapes: Shape[] = [];
  add(s: Shape) {
    this.shapes.push(s);
  }
  free(s: Shape, pad = PAD): boolean {
    return this.shapes.every((o) => {
      if ('c' in s)
        return 'c' in o ? !circlesOverlap(s.c, o.c, pad) : !circleBoxOverlap(s.c, o.b, pad);
      return 'c' in o ? !circleBoxOverlap(o.c, s.b, pad) : !boxesOverlap(s.b, o.b, pad);
    });
  }
}

const shiftPt = (p: Pt, d: Pt): Pt => ({ x: p.x + d.x, y: p.y + d.y });
const shiftCircle = (c: Circle, d: Pt): Circle => ({ ...c, x: c.x + d.x, y: c.y + d.y });
const shiftBox = (b: Box, d: Pt): Box => ({ ...b, x: b.x + d.x, y: b.y + d.y });
const shiftLabel = (l: Label, d: Pt): Label => ({
  ...l,
  at: shiftPt(l.at, d),
  box: shiftBox(l.box, d),
});

/** The distance from the origin to a shape's farthest point. */
function reach(s: Shape): number {
  if ('c' in s) return Math.hypot(s.c.x, s.c.y) + s.c.r;
  const { x, y, w, h } = s.b;
  return Math.max(
    Math.hypot(x, y),
    Math.hypot(x + w, y),
    Math.hypot(x, y + h),
    Math.hypot(x + w, y + h),
  );
}

// --- One cell -----------------------------------------------------------------------------

/** The categories go round the nucleus over 270°, leaving the bottom to its name. */
function categoryAngle(k: number, n: number): number {
  const deg = 135 + ((k + 0.5) * 270) / n;
  return (deg * Math.PI) / 180;
}

/** A label beside a circle: to its right on the right half of the cell, else to its left. */
function besideLabel(text: string, c: Circle, right: boolean): Label {
  const x = right ? c.x + c.r + LABEL_GAP : c.x - c.r - LABEL_GAP;
  return makeLabel(text, 'mono', 12, right ? 'start' : 'end', x, c.y + 4);
}

const statusRank: Record<Status, number> = { critical: 0, warning: 1, healthy: 2 };

function layoutCell(c: AllClustersRow, text: LayoutText, opts: LayoutOptions) {
  const space = new Space();
  const nucleus: Circle = { x: 0, y: 0, r: NUCLEUS_R };
  space.add({ c: nucleus });
  const rows = boardRows(c);
  const n = rows.length;

  // The category circles and their badges, on a ring.
  const cats = rows.map((row, k) => {
    const a = categoryAngle(k, n);
    const circle: Circle = {
      x: Math.cos(a) * CATEGORY_D,
      y: Math.sin(a) * CATEGORY_D,
      r: CATEGORY_R,
    };
    const badge: Circle = {
      x: circle.x + CATEGORY_R * Math.SQRT1_2,
      y: circle.y - CATEGORY_R * Math.SQRT1_2,
      r: BADGE_R,
    };
    space.add({ c: circle });
    space.add({ c: badge });
    return { row, a, circle, badge };
  });

  // The cluster's name and counts under the nucleus, lower when a category is in the way.
  const subText = text.cellSub(c);
  let titleY = NUCLEUS_R + 22;
  let title = makeLabel(c.name, 'sans', 15, 'middle', 0, titleY);
  let sub = subText ? makeLabel(subText, 'sans', 12, 'middle', 0, titleY + 17) : null;
  while (!(space.free({ b: title.box }) && (!sub || space.free({ b: sub.box })))) {
    titleY += 4;
    title = makeLabel(c.name, 'sans', 15, 'middle', 0, titleY);
    sub = subText ? makeLabel(subText, 'sans', 12, 'middle', 0, titleY + 17) : null;
  }
  space.add({ b: title.box });
  if (sub) space.add({ b: sub.box });

  // Each category's name: under its circle, else above it, else beside it.
  const labelled = cats.map((k) => {
    const words = text.category(k.row.name);
    const { x, y } = k.circle;
    const tries = [
      makeLabel(words, 'sans', 12, 'middle', x, y + CATEGORY_R + 16),
      makeLabel(words, 'sans', 12, 'middle', x, y - CATEGORY_R - BADGE_R - 6),
      makeLabel(
        words,
        'sans',
        12,
        x >= 0 ? 'start' : 'end',
        x + (x >= 0 ? 1 : -1) * (CATEGORY_R + BADGE_R + 6),
        y + 4,
      ),
      makeLabel(
        words,
        'sans',
        12,
        x >= 0 ? 'end' : 'start',
        x - (x >= 0 ? 1 : -1) * (CATEGORY_R + 8),
        y + CATEGORY_R + 30,
      ),
    ];
    let label = tries.find((l) => space.free({ b: l.box }));
    // Lower and lower under the circle: there is always room further out.
    for (let dy = 34; !label; dy += 8) {
      const l = makeLabel(words, 'sans', 12, 'middle', x, y + CATEGORY_R + dy);
      if (space.free({ b: l.box })) label = l;
    }
    space.add({ b: label.box });
    return { ...k, label };
  });

  // The named circles of each category, outward from it: problems, critical first; in
  // Everything, the healthy ones the backend names too. Over MAX_NAMED, the last is "N more".
  const half = Math.max(Math.PI / 6, (Math.PI * 1.5) / Math.max(n, 1) / 2);
  const categories: Category[] = labelled.map((k) => {
    const items = k.row.row.items;
    const problems = items.filter((i) => i.status !== 'healthy');
    const named = [
      ...problems,
      ...(opts.everything ? items.filter((i) => i.status === 'healthy') : []),
    ].sort((a, b) => statusRank[a.status] - statusRank[b.status]);
    const healthy = Math.max(0, k.row.row.total - problems.length);
    const overflow = named.length > MAX_NAMED;
    const drawn = overflow ? named.slice(0, MAX_NAMED - 1) : named;
    const more = k.row.row.total - drawn.length - (opts.everything ? 0 : healthy);
    const things: Thing[] = [];
    const place = (r: number, text: string, make: (c: Circle, l: Label) => Thing) => {
      for (let ring = 0; ring < MAX_RINGS; ring++) {
        const d = THING_D + ring * RING_STEP;
        const step = (2 * THING_R + 12) / d;
        for (let j = 0; ; j++) {
          const off = j === 0 ? 0 : (j % 2 ? 1 : -1) * Math.ceil(j / 2) * step;
          if (Math.abs(off) > half) break;
          const a = k.a + off;
          const circle: Circle = { x: Math.cos(a) * d, y: Math.sin(a) * d, r };
          if (!space.free({ c: circle })) continue;
          const label = besideLabel(text, circle, circle.x >= -1);
          if (!space.free({ b: label.box })) continue;
          space.add({ c: circle });
          space.add({ b: label.box });
          things.push(make(circle, label));
          return;
        }
      }
      throw new Error(`no room for ${text}`);
    };
    for (const item of drawn) {
      place(
        item.status === 'healthy' ? HEALTHY_R : THING_R,
        item.subject.name,
        (circle, label) => ({
          key: `${item.subject.kind}:${item.subject.namespace ?? ''}/${item.subject.name}`,
          status: item.status,
          subject: item.subject,
          problemId: item.problemId,
          problem: item.problem,
          circle,
          label,
          more: 0,
        }),
      );
    }
    if (overflow) {
      const rest = named.length - drawn.length;
      const worst = named[drawn.length]!.status;
      place(THING_R, text.more(rest), (circle, label) => ({
        key: `more:${k.row.key}`,
        status: worst,
        subject: null,
        problemId: null,
        problem: null,
        circle,
        label,
        more: rest,
      }));
    }
    void more;

    // The healthy ones as dots round the category, away from its spokes and its line in.
    const dots: Circle[] = [];
    const want = Math.min(
      MAX_DOTS,
      opts.everything
        ? Math.max(0, healthy - drawn.filter((d) => d.status === 'healthy').length)
        : healthy,
    );
    for (const ring of [CATEGORY_R + 12, CATEGORY_R + 22, CATEGORY_R + 32]) {
      for (let deg = 0; deg < 360 && dots.length < want; deg += 22.5) {
        const rel = ((deg + 180) % 360) - 180; // −180…180 from outward
        if (Math.abs(rel) < 38 || Math.abs(rel) > 150) continue;
        const a = k.a + (rel * Math.PI) / 180;
        const dot: Circle = {
          x: k.circle.x + Math.cos(a) * ring,
          y: k.circle.y + Math.sin(a) * ring,
          r: DOT_R,
        };
        if (!space.free({ c: dot }, 2)) continue;
        space.add({ c: dot });
        dots.push(dot);
      }
    }

    return {
      key: k.row.key,
      name: k.row.name,
      total: k.row.row.total,
      problems: problems.length,
      healthy,
      circle: k.circle,
      badge: k.badge,
      label: k.label,
      dots,
      things,
      row: k.row,
    };
  });

  const circles = space.shapes.filter((s): s is { c: Circle } => 'c' in s).map((s) => s.c);
  const membrane = Math.max(...circles.map((c) => Math.hypot(c.x, c.y) + c.r)) + 22;
  const bound = Math.max(membrane, ...space.shapes.map(reach)) + 12;
  return { nucleus, title, sub, categories, membrane, bound };
}

// --- The map ------------------------------------------------------------------------------

const RANK: Record<AllClustersRow['status'], number> = {
  critical: 0,
  warning: 1,
  waiting: 2,
  healthy: 3,
};

/** The cells in the order they are packed: the worst first, nearest the middle. */
export function cellOrder(a: AllClustersRow, b: AllClustersRow): number {
  return (
    RANK[a.status] - RANK[b.status] ||
    b.problems.critical - a.problems.critical ||
    b.problems.warning - a.problems.warning ||
    a.name.localeCompare(b.name)
  );
}

export function layoutVitals(
  data: Pick<AllClusters, 'clusters'>,
  text: LayoutText,
  opts: LayoutOptions = {},
): VitalsLayout {
  const clusters = [...data.clusters].sort(cellOrder);
  const local = clusters.map((c) => ({ c, l: layoutCell(c, text, opts) }));
  // Pack the cells as circles that hold all of each one, with a gap between them.
  const discs = local.map(({ l }) => ({ r: l.bound + CELL_GAP / 2, x: 0, y: 0 }));
  packSiblings(discs);

  const cells: Cell[] = local.map(({ c, l }, i) => {
    const d = { x: discs[i]!.x, y: discs[i]!.y };
    return {
      id: c.id,
      name: c.name,
      kind: c.kind,
      status: c.status,
      critical: c.problems.critical,
      warning: c.problems.warning,
      center: d,
      membrane: l.membrane,
      bound: l.bound,
      nucleus: shiftCircle(l.nucleus, d),
      title: shiftLabel(l.title, d),
      sub: l.sub ? shiftLabel(l.sub, d) : null,
      categories: l.categories.map((k) => ({
        ...k,
        circle: shiftCircle(k.circle, d),
        badge: shiftCircle(k.badge, d),
        label: shiftLabel(k.label, d),
        dots: k.dots.map((p) => shiftCircle(p, d)),
        things: k.things.map((t) => ({
          ...t,
          circle: shiftCircle(t.circle, d),
          label: shiftLabel(t.label, d),
        })),
      })),
    };
  });

  // The root above them all, just over the highest thing drawn, its words to its right.
  const drawn = cells.flatMap((c) => [
    c.nucleus.y - c.nucleus.r,
    c.title.box.y,
    ...c.categories.flatMap((k) => [
      k.badge.y - k.badge.r,
      k.label.box.y,
      ...k.dots.map((d) => d.y - d.r),
      ...k.things.flatMap((t) => [t.circle.y - t.circle.r, t.label.box.y]),
    ]),
  ]);
  const top = Math.min(...drawn) - 36;
  const left = Math.min(0, ...cells.map((c) => c.center.x - c.bound));
  const right = Math.max(0, ...cells.map((c) => c.center.x + c.bound));
  const root: Circle = { x: (left + right) / 2, y: top - ROOT_R, r: ROOT_R };
  const tx = root.x + ROOT_R + 12;
  const rootTitle = makeLabel(text.rootTitle, 'sans', 15, 'start', tx, root.y - 2);
  const rootSub = makeLabel(text.rootSub, 'sans', 12, 'start', tx, root.y + 16);

  const boxes: Box[] = [
    { x: root.x - root.r, y: root.y - root.r, w: 2 * root.r, h: 2 * root.r },
    rootTitle.box,
    rootSub.box,
    ...cells.map((c) => ({
      x: c.center.x - c.bound,
      y: c.center.y - c.bound,
      w: 2 * c.bound,
      h: 2 * c.bound,
    })),
  ];
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return {
    root: { circle: root, title: rootTitle, sub: rootSub },
    cells,
    bounds: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
  };
}

/** Where the root's line to a cell ends: its membrane, on the side facing the root. */
export function rootLinkEnd(l: VitalsLayout, c: Cell): Pt {
  const dx = l.root.circle.x - c.center.x;
  const dy = l.root.circle.y - c.center.y;
  const d = Math.hypot(dx, dy) || 1;
  const r = Math.min(c.membrane, d);
  return { x: c.center.x + (dx / d) * r, y: c.center.y + (dy / d) * r };
}

/** Every circle of the map, for the tests and for finding one by subject. */
export function allCircles(l: VitalsLayout): Circle[] {
  return [
    l.root.circle,
    ...l.cells.flatMap((c) => [
      c.nucleus,
      ...c.categories.flatMap((k) => [
        k.circle,
        k.badge,
        ...k.dots,
        ...k.things.map((t) => t.circle),
      ]),
    ]),
  ];
}

/** Every label of the map. */
export function allLabels(l: VitalsLayout): Label[] {
  return [
    l.root.title,
    l.root.sub,
    ...l.cells.flatMap((c) => [
      c.title,
      ...(c.sub ? [c.sub] : []),
      ...c.categories.flatMap((k) => [k.label, ...k.things.map((t) => t.label)]),
    ]),
  ];
}

/** The zoom that shows all of `bounds` in a w × h view, centred, never above `maxK`. */
export function fitTransform(
  bounds: Box,
  w: number,
  h: number,
  pad = 24,
  maxK = 1.25,
): { k: number; x: number; y: number } {
  const k = Math.min((w - 2 * pad) / bounds.w, (h - 2 * pad) / bounds.h, maxK);
  return {
    k,
    x: (w - bounds.w * k) / 2 - bounds.x * k,
    y: (h - bounds.h * k) / 2 - bounds.y * k,
  };
}

/** The map's height for a width: tall enough that a wide map isn't drawn tiny. */
export function mapHeight(bounds: Box, width: number, min = 560, max = 900): number {
  return Math.round(Math.max(min, Math.min(max, (width * bounds.h) / bounds.w)));
}

/**
 * The fit when something covers part of the view (the card, over the bottom-left corner):
 * the largest zoom, down to 40 % of the plain fit, at which no circle and no label is under
 * `cover`, centred or moved right or up. Membranes and lines may pass under it.
 */
export function fitAvoiding(
  l: VitalsLayout,
  w: number,
  h: number,
  cover: Box | null,
  pad = 24,
  maxK = 1.25,
): { k: number; x: number; y: number } {
  const plain = fitTransform(l.bounds, w, h, pad, maxK);
  if (!cover) return plain;
  const circles = allCircles(l);
  const boxes = allLabels(l).map((lb) => lb.box);
  const clear = (t: { k: number; x: number; y: number }) =>
    circles.every(
      (c) => !circleBoxOverlap({ x: c.x * t.k + t.x, y: c.y * t.k + t.y, r: c.r * t.k }, cover, 8),
    ) &&
    boxes.every(
      (b) =>
        !boxesOverlap(
          { x: b.x * t.k + t.x, y: b.y * t.k + t.y, w: b.w * t.k, h: b.h * t.k },
          cover,
          8,
        ),
    );
  for (let f = 1; f >= 0.4; f -= 0.05) {
    const k = plain.k * f;
    const bw = l.bounds.w * k;
    const bh = l.bounds.h * k;
    for (const x of [(w - bw) / 2, w - pad - bw])
      for (const y of [(h - bh) / 2, pad]) {
        const t = { k, x: x - l.bounds.x * k, y: y - l.bounds.y * k };
        if (clear(t)) return t;
      }
  }
  return fitTransform(l.bounds, w, Math.max(120, cover.y - 8), pad, maxK);
}
