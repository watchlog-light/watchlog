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
import {
  boardRows,
  subjectKey,
  type BoardRow,
  type RowKey,
  type Subject,
} from '@/lib/all-clusters-board';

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

/**
 * A healthy thing drawn as a dot (1.14.1): one the backend names, the same ones every load; or,
 * last, "N more healthy" for the rest of its category.
 */
export interface Dot extends Circle {
  /** The cell's id with the thing's kind, namespace and name: unique on the map. */
  key: string;
  /** Null for "N more healthy". */
  subject: Subject | null;
  /** "N more healthy": how many it stands for; 0 for a thing. */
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
  dots: Dot[];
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
  /** The cells' order, by id (the replay keeps today's); else the worst first. */
  order?: string[];
}

// Sizes, in the map's units (pixels at zoom 1).
export const ROOT_R = 30;
export const NUCLEUS_R = 44;
export const CATEGORY_R = 22;
export const THING_R = 15;
export const HEALTHY_R = 10;
export const DOT_R = 3.5;
export const BADGE_R = 9;
/**
 * The healthy dots a category shows at most (1.14.1): the six the backend names (HEALTHY_SHOWN)
 * and "N more healthy"; its badge has the real count.
 */
export const MAX_DOTS = 7;
/** A dot's hit area round its 7 px: clicks and the pointer land on it from a little away. */
export const DOT_HIT = 8.5;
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

export { subjectKey };

/** The dots round a category: on its side, away from its spokes, 30° apart so their hit areas don't touch. */
const DOT_ANGLES = [45, 75, 105, 135, -135, -105, -75, -45];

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

    // The healthy ones as dots round the category, away from its spokes and its line in: in
    // Problems only each one the backend names (the same ones every load), then "N more healthy"
    // for the rest; in Everything those are named circles, and the rest is "N more healthy".
    const named0 = opts.everything ? [] : items.filter((i) => i.status === 'healthy');
    const shownHealthy = opts.everything
      ? drawn.filter((d) => d.status === 'healthy').length
      : named0.length;
    const rest = Math.max(0, healthy - shownHealthy);
    const wanted: { subject: Subject | null; more: number }[] = [
      ...named0.map((i) => ({ subject: i.subject, more: 0 })),
      ...(rest ? [{ subject: null, more: rest }] : []),
    ].slice(0, MAX_DOTS);
    const dots: Dot[] = [];
    for (const ring of [CATEGORY_R + 12, CATEGORY_R + 30, CATEGORY_R + 48]) {
      for (const rel of DOT_ANGLES) {
        if (dots.length >= wanted.length) break;
        const a = k.a + (rel * Math.PI) / 180;
        const hit: Circle = {
          x: k.circle.x + Math.cos(a) * ring,
          y: k.circle.y + Math.sin(a) * ring,
          r: DOT_HIT,
        };
        if (!space.free({ c: hit }, 0)) continue;
        space.add({ c: hit });
        const w = wanted[dots.length]!;
        dots.push({
          x: hit.x,
          y: hit.y,
          r: DOT_R,
          key: w.subject ? subjectKey(w.subject) : `${c.id}:more:${k.row.key}`,
          subject: w.subject,
          more: w.more,
        });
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

  // The membrane holds every circle by 22 px and, since 1.14.1, every label by its breath and
  // 6 px more: as it breathes it never crosses anything of its cell.
  const circles = space.shapes.filter((s): s is { c: Circle } => 'c' in s).map((s) => s.c);
  const boxes = space.shapes.filter((s): s is { b: Box } => 'b' in s);
  const membrane = Math.max(
    Math.max(...circles.map((c) => Math.hypot(c.x, c.y) + c.r)) + 22,
    ...boxes.map((b) => reach(b) + MORPH + 6),
  );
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
  const at = (id: string) => opts.order?.indexOf(id) ?? -1;
  const clusters = [...data.clusters].sort((a, b) =>
    opts.order ? at(a.id) - at(b.id) || cellOrder(a, b) : cellOrder(a, b),
  );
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
        dots: k.dots.map((p) => ({ ...p, x: p.x + d.x, y: p.y + d.y })),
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
 * The fit when things cover parts of the view (the card over the bottom-left corner, the zoom
 * buttons, the legend): the largest zoom, down to 40 % of the plain fit, at which no cell (its
 * membrane as far as it breathes), no circle and no label is under any of `covers`, centred or
 * moved to a side. Lines may pass under them.
 */
export function fitAvoiding(
  l: VitalsLayout,
  w: number,
  h: number,
  covers: Box | Box[] | null,
  pad = 24,
  maxK = 1.25,
): { k: number; x: number; y: number } {
  const plain = fitTransform(l.bounds, w, h, pad, maxK);
  const list = covers ? (Array.isArray(covers) ? covers : [covers]) : [];
  if (!list.length) return plain;
  const circles = [
    ...l.cells.map((c) => ({ x: c.center.x, y: c.center.y, r: c.membrane + MORPH })),
    ...allCircles(l),
  ];
  const boxes = allLabels(l).map((lb) => lb.box);
  const clear = (t: { k: number; x: number; y: number }) =>
    list.every(
      (cover) =>
        circles.every(
          (c) =>
            !circleBoxOverlap({ x: c.x * t.k + t.x, y: c.y * t.k + t.y, r: c.r * t.k }, cover, 8),
        ) &&
        boxes.every(
          (b) =>
            !boxesOverlap(
              { x: b.x * t.k + t.x, y: b.y * t.k + t.y, w: b.w * t.k, h: b.h * t.k },
              cover,
              8,
            ),
        ),
    );
  for (let f = 1; f >= 0.4; f -= 0.05) {
    const k = plain.k * f;
    const bw = l.bounds.w * k;
    const bh = l.bounds.h * k;
    for (const x of [(w - bw) / 2, w - pad - bw, pad])
      for (const y of [(h - bh) / 2, pad, h - pad - bh]) {
        const t = { k, x: x - l.bounds.x * k, y: y - l.bounds.y * k };
        if (clear(t)) return t;
      }
  }
  const top = Math.min(...list.map((c) => c.y));
  return fitTransform(l.bounds, w, Math.max(120, top - 8), pad, maxK);
}

/**
 * The view's free rectangles (1.15.3): the largest ones that none of `covers` (the card, the
 * buttons, the legend) reaches, `m` px from the view's edges and from each cover. Each is
 * maximal: no other one holds it.
 */
export function freeRects(w: number, h: number, covers: Box[], m = 12, min = 40): Box[] {
  const clamp = (v: number, hi: number) => Math.min(Math.max(v, m), hi - m);
  const edges = (lo: (c: Box) => number, size: (c: Box) => number, hi: number) =>
    [...new Set([m, hi - m, ...covers.flatMap((c) => [lo(c) - m, lo(c) + size(c) + m])])]
      .map((v) => clamp(v, hi))
      .sort((a, b) => a - b);
  const xs = edges(
    (c) => c.x,
    (c) => c.w,
    w,
  );
  const ys = edges(
    (c) => c.y,
    (c) => c.h,
    h,
  );
  const out: Box[] = [];
  for (let i = 0; i < xs.length; i++)
    for (let j = i + 1; j < xs.length; j++)
      for (let p = 0; p < ys.length; p++)
        for (let q = p + 1; q < ys.length; q++) {
          const r = { x: xs[i]!, y: ys[p]!, w: xs[j]! - xs[i]!, h: ys[q]! - ys[p]! };
          if (r.w <= min || r.h <= min) continue;
          // Touching a cover's margin is allowed; reaching into it is not.
          if (covers.some((c) => boxesOverlap(r, c, m - 0.5))) continue;
          out.push(r);
        }
  const holds = (a: Box, b: Box) =>
    a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
  return out.filter((r, i) => !out.some((o, j) => j !== i && holds(o, r) && !holds(r, o)));
}

/**
 * Where "Next problem" takes the map (1.15.3): `node` in the middle of a free rectangle, at the
 * largest zoom up to `max` that keeps all of `group` (the node and its label, its category, its
 * cell's nucleus and name) in that rectangle. Where the group is too large for that at `read`,
 * the zoom is `read` and the node moves off the middle as little as keeping the group inside
 * takes; where even that doesn't fit, the group is fitted. Of the rectangles, a readable one
 * first, then the one that leaves the node nearest its middle, then the largest.
 */
export function focusTransform(
  node: Pt,
  group: Box,
  rects: Box[],
  opts: { read: number; max: number; pad?: number },
): { k: number; x: number; y: number } {
  const pad = opts.pad ?? 16;
  const l = Math.max(1, node.x - group.x);
  const r = Math.max(1, group.x + group.w - node.x);
  const t = Math.max(1, node.y - group.y);
  const b = Math.max(1, group.y + group.h - node.y);
  /** The node in the middle of `a` at zoom k, then moved as little as keeps the group inside. */
  const place = (a: Box, k: number) => {
    const keep = (pos: number, lo: number, size: number, from: number, room: number) => {
      const start = lo * k + pos;
      const end = start + size * k;
      if (size * k > room - 2 * pad) return pos + (from + room / 2 - (start + end) / 2);
      if (start < from + pad) return pos + (from + pad - start);
      if (end > from + room - pad) return pos - (end - (from + room - pad));
      return pos;
    };
    const x = keep(a.x + a.w / 2 - node.x * k, group.x, group.w, a.x, a.w);
    const y = keep(a.y + a.h / 2 - node.y * k, group.y, group.h, a.y, a.h);
    // How far the node ended from the middle, as a share of the rectangle's half-size.
    const off = Math.hypot(
      (node.x * k + x - (a.x + a.w / 2)) / (a.w / 2),
      (node.y * k + y - (a.y + a.h / 2)) / (a.h / 2),
    );
    return { k, x, y, off };
  };
  type Option = ReturnType<typeof place> & { area: number; readable: boolean };
  const options: Option[] = rects.map((a) => {
    const centredK = Math.min(
      opts.max,
      (a.w / 2 - pad) / Math.max(l, r),
      (a.h / 2 - pad) / Math.max(t, b),
    );
    const fitK = Math.min(opts.max, (a.w - 2 * pad) / group.w, (a.h - 2 * pad) / group.h);
    const k = centredK >= opts.read - 1e-9 ? centredK : Math.min(fitK, opts.read);
    return { ...place(a, k), area: a.w * a.h, readable: k >= opts.read - 1e-9 };
  });
  // Readable first; then the node nearest the middle (centred: 0); then the largest rectangle.
  const best = options.reduce<Option | null>((p, o) => {
    if (!p) return o;
    if (o.readable !== p.readable) return o.readable ? o : p;
    if (!o.readable) return o.k > p.k ? o : p;
    if (Math.abs(o.off - p.off) > 0.02) return o.off < p.off ? o : p;
    return o.area > p.area ? o : p;
  }, null);
  if (!best) return { k: opts.read, x: -node.x * opts.read, y: -node.y * opts.read };
  return { k: best.k, x: best.x, y: best.y };
}

/** What a cell draws: its circles and its labels, with its membrane as far as it breathes. */
export function cellShapes(c: Cell): { circles: Circle[]; boxes: Box[]; membrane: Circle } {
  return {
    circles: [
      c.nucleus,
      ...c.categories.flatMap((k) => [
        k.circle,
        k.badge,
        ...k.dots,
        ...k.things.map((t) => t.circle),
      ]),
    ],
    boxes: [
      c.title.box,
      ...(c.sub ? [c.sub.box] : []),
      ...c.categories.flatMap((k) => [k.label.box, ...k.things.map((t) => t.label.box)]),
    ],
    membrane: { ...c.center, r: c.membrane + MORPH },
  };
}

const asBox = (c: Circle): Box => ({ x: c.x - c.r, y: c.y - c.r, w: 2 * c.r, h: 2 * c.r });

const at = (b: Box, k: number, x: number, y: number): Box => ({
  x: b.x * k + x,
  y: b.y * k + y,
  w: b.w * k,
  h: b.h * k,
});
/** Partly out of a w × h view, or under something pinned over it. */
function isCut(b: Box, w: number, h: number, covers: Box[]): boolean {
  if (b.x >= w || b.y >= h || b.x + b.w <= 0 || b.y + b.h <= 0) return false;
  if (b.x < 0 || b.y < 0 || b.x + b.w > w || b.y + b.h > h) return true;
  return covers.some((c) => boxesOverlap(b, c, 0));
}
/** The root's key among the parts of the map. */
export const ROOT = 'root';
/** Every circle and name of the map, by the part it belongs to: the root, or a cell's id. */
function drawnBoxes(l: VitalsLayout): Map<string, Box[]> {
  return new Map([
    [ROOT, [asBox(l.root.circle), l.root.title.box, l.root.sub.box]],
    ...l.cells.map((c): [string, Box[]] => {
      const o = cellShapes(c);
      return [c.id, [...o.circles.map(asBox), ...o.boxes]];
    }),
  ]);
}
/** The parts of the map (the root, cells) of which a circle or a name is cut off or covered. */
export function cutParts(
  l: VitalsLayout,
  t: { k: number; x: number; y: number },
  w: number,
  h: number,
  covers: Box[],
): Set<string> {
  return new Set(
    [...drawnBoxes(l)]
      .filter(([, bs]) => bs.some((b) => isCut(at(b, t.k, t.x, t.y), w, h, covers)))
      .map(([id]) => id),
  );
}

/**
 * Where a selected problem's cluster goes (ADR-330): whole, in the room beside or above what is
 * pinned over the map (`covers`), at the largest zoom up to `max`. With its membrane where that
 * keeps names readable (`read`); else every circle and name of it, down to `min`, and the
 * membrane may pass under the card. Of the places that hold it, one where no other name or circle
 * of the map is cut off or covered, near the middle of the free room. null: too large for `min`.
 */
export function fitCell(
  l: VitalsLayout,
  cell: Cell,
  w: number,
  h: number,
  covers: Box[],
  opts: { max: number; read: number; min: number; pad?: number; extra?: Box[] },
): { k: number; x: number; y: number } | null {
  const pad = opts.pad ?? 12;
  const own = cellShapes(cell);
  own.boxes.push(...(opts.extra ?? []));
  const others = [...drawnBoxes(l)].filter(([id]) => id !== cell.id).flatMap(([, b]) => b);
  const rooms = freeRects(w, h, covers, pad);
  const search = (circles: Circle[], from: number, to: number) => {
    const all = [...circles.map(asBox), ...own.boxes];
    const x0 = Math.min(...all.map((b) => b.x));
    const y0 = Math.min(...all.map((b) => b.y));
    const bw = Math.max(...all.map((b) => b.x + b.w)) - x0;
    const bh = Math.max(...all.map((b) => b.y + b.h)) - y0;
    let best: { k: number; x: number; y: number; score: number } | null = null;
    let first = 0;
    for (let k = from; k >= to - 1e-9; k -= 0.04) {
      // A little smaller is worth it when it cuts nothing else off, much smaller is not.
      if (first && k < first - 0.13) break;
      const sx = w - 2 * pad - bw * k;
      const sy = h - 2 * pad - bh * k;
      if (sx < 0 || sy < 0) continue;
      const nx = Math.max(1, Math.min(16, Math.ceil(sx / 24)));
      const ny = Math.max(1, Math.min(16, Math.ceil(sy / 24)));
      for (let i = 0; i <= nx; i++)
        for (let j = 0; j <= ny; j++) {
          const x = pad + (sx * i) / nx - x0 * k;
          const y = pad + (sy * j) / ny - y0 * k;
          const clear =
            covers.every((c) =>
              circles.every(
                (o) => !circleBoxOverlap({ x: o.x * k + x, y: o.y * k + y, r: o.r * k }, c, 8),
              ),
            ) && covers.every((c) => own.boxes.every((b) => !boxesOverlap(at(b, k, x, y), c, 8)));
          if (!clear) continue;
          first ||= k;
          const cut = others.filter((o) => isCut(at(o, k, x, y), w, h, covers)).length;
          const cx = pad + (sx * i) / nx + (bw * k) / 2;
          const cy = pad + (sy * j) / ny + (bh * k) / 2;
          // From the middle of the nearest free room it is in, as a share of the view.
          const off = Math.min(
            1,
            ...rooms
              .filter((r) => cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h)
              .map(
                (r) => Math.hypot(cx - (r.x + r.w / 2), cy - (r.y + r.h / 2)) / Math.hypot(w, h),
              ),
          );
          const score = k - 0.04 * Math.min(cut, 4) - 0.2 * off;
          if (!best || score > best.score) best = { k, x, y, score };
        }
    }
    return best && { k: best.k, x: best.x, y: best.y };
  };
  return (
    search([own.membrane, ...own.circles], opts.max, opts.read) ??
    search(own.circles, opts.max, opts.min)
  );
}

// --- Step 2: the membrane's motion, where a cause starts and its line ----------------------

/**
 * How far a membrane breathes in or out: less than the 22 px it keeps from its circles, the
 * MORPH + 6 px from its labels and the 12 px to the cell's bound.
 */
export const MORPH = 8;
/** The points the breathing outline passes through (8 to 10 in the design). */
const BREATH_POINTS = 9;

function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 2 ** 32;
}

/** A smooth closed curve through n points round `c`, each `r + off(i)` from it. */
function blob(c: Pt, r: number, off: (i: number) => number, n: number): string {
  // A cubic's handle for a circle through n points: (4/3)·tan(π/2n).
  const kappa = (4 / 3) * Math.tan(Math.PI / (2 * n));
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    const ri = r + off(i);
    return { a, r: ri, x: c.x + Math.cos(a) * ri, y: c.y + Math.sin(a) * ri };
  });
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(pts[0]!.x)} ${f(pts[0]!.y)}`;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % n]!;
    const h1 = kappa * p.r;
    const h2 = kappa * q.r;
    d +=
      `C${f(p.x - Math.sin(p.a) * h1)} ${f(p.y + Math.cos(p.a) * h1)} ` +
      `${f(q.x + Math.sin(q.a) * h2)} ${f(q.y - Math.cos(q.a) * h2)} ${f(q.x)} ${f(q.y)}`;
  }
  return `${d}Z`;
}

/**
 * How a cell breathes: calm when all is healthy, a little faster with a warning, faster and
 * uneven with a critical problem.
 */
export type Breath = 'calm' | 'uneasy' | 'restless';
export const breathOf = (status: AllClustersRow['status']): Breath =>
  status === 'critical' ? 'restless' : status === 'warning' ? 'uneasy' : 'calm';

/**
 * A membrane's outline at `t` seconds (1.14.1): a closed curve through BREATH_POINTS points round
 * the cell, each drifting in and out on its own slow cycle of 8 to 14 s, with its own phase, so
 * no two cells (nor two points) move in step; never more than MORPH from the membrane's circle.
 * The same cell at the same t is always the same shape: at t = 0 it is the still one shown under
 * prefers-reduced-motion.
 */
export function breather(
  cell: Pick<Cell, 'id' | 'center' | 'membrane'>,
  breath: Breath,
): (t: number) => string {
  const speed = breath === 'restless' ? 1.7 : breath === 'uneasy' ? 1.25 : 1;
  const points = Array.from({ length: BREATH_POINTS }, (_, i) => ({
    w: (2 * Math.PI * speed) / (8 + 6 * seedOf(`${cell.id}:period:${i}`)),
    phase: 2 * Math.PI * seedOf(`${cell.id}:phase:${i}`),
    // The uneven part of a restless cell: a quicker wave on top, out of step with the first.
    w2: (2 * Math.PI * speed) / (2.6 + 2 * seedOf(`${cell.id}:jitter:${i}`)),
  }));
  const calm = breath === 'calm' ? 0.75 : 0.9;
  return (t) =>
    blob(
      cell.center,
      cell.membrane,
      (i) => {
        const p = points[i]!;
        const main = Math.sin(p.w * t + p.phase);
        return breath === 'restless'
          ? MORPH * (0.72 * main + 0.28 * Math.sin(p.w2 * t + p.phase * 1.7))
          : MORPH * calm * main;
      },
      BREATH_POINTS,
    );
}

/** Everything drawn in a cell, and the root: what an overlay must keep off. */
function cellSpace(l: VitalsLayout, cell: Cell, avoid: Box[] = []): Space {
  const space = new Space();
  for (const b of avoid) space.add({ b });
  const shapes: Shape[] = [
    { c: l.root.circle },
    { b: l.root.title.box },
    { b: l.root.sub.box },
    { c: cell.nucleus },
    { b: cell.title.box },
    ...(cell.sub ? [{ b: cell.sub.box }] : []),
    ...cell.categories.flatMap((k): Shape[] => [
      { c: k.circle },
      { c: k.badge },
      { b: k.label.box },
      ...k.dots.map((d) => ({ c: d })),
      ...k.things.flatMap((t): Shape[] => [{ c: t.circle }, { b: t.label.box }]),
    ]),
  ];
  for (const s of shapes) space.add(s);
  return space;
}

/** "Where it starts" when the map doesn't draw it by name: its circle, name and caption. */
export interface StartMark {
  circle: Circle;
  name: Label;
  caption: Label;
}

/**
 * A place for the thing where a cause starts, in its category's cell: the free spot nearest
 * its category, inside the membrane, its name and caption beside it inside the cell's bound,
 * nothing covered (nor `avoid`: the card over the map). Null when there is none: the map then
 * draws no line.
 */
export function placeStart(
  l: VitalsLayout,
  cell: Cell,
  k: Category,
  name: string,
  caption: string,
  avoid: Box[] = [],
): StartMark | null {
  const space = cellSpace(l, cell, avoid);
  const c0 = cell.center;
  const inBound = (b: Box) =>
    [
      [b.x, b.y],
      [b.x + b.w, b.y],
      [b.x, b.y + b.h],
      [b.x + b.w, b.y + b.h],
    ].every(([x, y]) => Math.hypot(x! - c0.x, y! - c0.y) <= cell.bound);
  const spots: { circle: Circle; cost: number }[] = [];
  for (let d = CATEGORY_D + 40; d + THING_R <= cell.membrane - 6; d += 12) {
    const n = Math.floor((2 * Math.PI * d) / (2 * THING_R + 8));
    for (let j = 0; j < n; j++) {
      const a = (j / n) * 2 * Math.PI;
      const circle: Circle = { x: c0.x + Math.cos(a) * d, y: c0.y + Math.sin(a) * d, r: THING_R };
      spots.push({ circle, cost: Math.hypot(circle.x - k.circle.x, circle.y - k.circle.y) });
    }
  }
  spots.sort((a, b) => a.cost - b.cost);
  for (const { circle } of spots) {
    if (!space.free({ c: circle })) continue;
    const right = circle.x >= c0.x - 1;
    const x = right ? circle.x + circle.r + LABEL_GAP : circle.x - circle.r - LABEL_GAP;
    const anchor = right ? 'start' : 'end';
    // Two lines that meet without overlapping: the name's box ends where the caption's begins.
    const nameL = makeLabel(name, 'mono', 12, anchor, x, circle.y - 3);
    const captionL = makeLabel(caption, 'sans', 12, anchor, x, circle.y + 15);
    if (!inBound(nameL.box) || !inBound(captionL.box)) continue;
    if (!space.free({ b: nameL.box }) || !space.free({ b: captionL.box })) continue;
    return { circle, name: nameL, caption: captionL };
  }
  return null;
}

/** The dashed "because" line from a problem to where its cause starts, and its word. */
export interface BecauseLine {
  /** An SVG path: a curve bowed away from the nucleus. */
  d: string;
  label: Label;
}

/** A point on the quadratic a → c → b at t. */
const quad = (a: Pt, c: Pt, b: Pt, t: number): Pt => ({
  x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t ** 2 * b.x,
  y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t ** 2 * b.y,
});

/**
 * The line from `from` (the problem) to `to` (where its cause starts) in a cell: a curve from
 * edge to edge, bowed away from the nucleus unless another bow (or almost none) has room for its
 * word or crosses fewer circles and labels; its word (an uppercase micro-label) on it or just
 * beside it where it covers nothing, else at its middle. Null when they are the same circle.
 */
export function becauseLine(
  l: VitalsLayout,
  cell: Cell,
  from: Circle,
  to: Circle,
  word: string,
  mark: StartMark | null = null,
  avoid: Box[] = [],
): BecauseLine | null {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (dist < from.r + to.r) return null;
  const space = cellSpace(l, cell, avoid);
  if (mark) {
    space.add({ c: mark.circle });
    space.add({ b: mark.name.box });
    space.add({ b: mark.caption.box });
  }
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const nx = -(to.y - from.y) / dist;
  const ny = (to.x - from.x) / dist;
  const away = (p: Pt) => Math.hypot(p.x - cell.nucleus.x, p.y - cell.nucleus.y);
  // Bowed away from the nucleus by default; the other side, more or less, or straight when
  // that crosses fewer circles and labels.
  const side =
    away({ x: mid.x + nx, y: mid.y + ny }) >= away({ x: mid.x - nx, y: mid.y - ny }) ? 1 : -1;
  const bows = [0.3, -0.3, 0.18, -0.18, 0.45, -0.45, 0.08, -0.08].map(
    (f) => side * Math.sign(f) * Math.min(160, Math.abs(f) * dist),
  );
  const crossed = (c: Pt) => {
    let n = 0;
    for (let i = 1; i < 48; i++) {
      const p = quad(from, c, to, i / 48);
      if (Math.hypot(p.x - from.x, p.y - from.y) < from.r + 6) continue;
      if (Math.hypot(p.x - to.x, p.y - to.y) < to.r + 6) continue;
      if (!space.free({ c: { ...p, r: 1.5 } }, 1)) n++;
    }
    return n;
  };
  const edge = (p: Circle, toward: Pt): Pt => {
    const dx = toward.x - p.x;
    const dy = toward.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    return { x: p.x + (dx / d) * (p.r + 3), y: p.y + (dy / d) * (p.r + 3) };
  };
  const text = word.toUpperCase();
  // 11 px with 0.08 em between letters, and 4 px of background each side.
  const w = Math.ceil(text.length * 11 * (EM.sans + 0.08)) + 8;
  const labelAt = (p: Pt): Label => ({
    text,
    font: 'sans',
    size: 11,
    anchor: 'middle',
    at: { x: p.x, y: p.y + 4 },
    box: { x: p.x - w / 2, y: p.y - 8, w, h: 16 },
  });
  /** The word on the line, nearest its middle first, else just above, below or beside it. */
  const wordFor = (a: Pt, c: Pt, b: Pt): Label | null => {
    const offs = [
      [0, 0],
      [0, -14],
      [0, 14],
      [0, -26],
      [0, 26],
      [-(w / 2 + 8), 0],
      [w / 2 + 8, 0],
    ] as const;
    for (const [dx, dy] of offs)
      for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82, 0.1, 0.9]) {
        const p = quad(a, c, b, t);
        const lb = labelAt({ x: p.x + dx, y: p.y + dy });
        if (space.free({ b: lb.box })) return lb;
      }
    return null;
  };
  // Each bow, in the order preferred: the first whose word is clear, crossing least.
  let pick: { a: Pt; c: Pt; b: Pt; label: Label | null; score: number } | null = null;
  for (const bow of bows) {
    const c = { x: mid.x + nx * bow, y: mid.y + ny * bow };
    const a = edge(from, c);
    const b = edge(to, c);
    const label = wordFor(a, c, b);
    const score = crossed(c) + (label ? 0 : 1000);
    if (!pick || score < pick.score) pick = { a, c, b, label, score };
    if (!score) break;
  }
  const { a, c, b } = pick!;
  const f = (n: number) => n.toFixed(2);
  const d = `M${f(a.x)} ${f(a.y)}Q${f(c.x)} ${f(c.y)} ${f(b.x)} ${f(b.y)}`;
  const label = pick!.label ?? labelAt(quad(a, c, b, 0.5));
  return { d, label };
}
