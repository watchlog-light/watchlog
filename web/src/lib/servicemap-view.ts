// SPDX-License-Identifier: AGPL-3.0-only
// What the service map shows when it opens (ADR-330): all of it when its names can be read at
// that size, else as much as fits at a readable size, from the connections that need attention.
import { PAD, READ_K } from '@/lib/servicemap-layout';

/** Something drawn round a point: `half` its width, `up` and `down` its reach over and under it. */
export interface Mark {
  x: number;
  y: number;
  half: number;
  up: number;
  down: number;
}
export interface View {
  k: number;
  tx: number;
  ty: number;
}
interface Bounds {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const MAX_K = 1.4;
/** Between a mark and the frame's edge, in px on screen. */
const EDGE = 8;

const bounds = (ms: Mark[]): Bounds => ({
  x0: Math.min(...ms.map((m) => m.x - m.half)),
  x1: Math.max(...ms.map((m) => m.x + m.half)),
  y0: Math.min(...ms.map((m) => m.y - m.up)),
  y1: Math.max(...ms.map((m) => m.y + m.down)),
});

/** The view with everything in it, however small. */
export function fitView(nodes: Mark[], area: { w: number; h: number }): View {
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const x0 = Math.min(...xs) - PAD.x;
  const x1 = Math.max(...xs) + PAD.x;
  const y0 = Math.min(...ys) - PAD.top;
  const y1 = Math.max(...ys) + PAD.bottom;
  const k = Math.min(MAX_K, area.w / (x1 - x0), area.h / (y1 - y0));
  return { k, tx: area.w / 2 - ((x0 + x1) / 2) * k, ty: area.h / 2 - ((y0 + y1) / 2) * k };
}

/**
 * The view the map opens with. `worst`: what each connection that needs attention draws (its two
 * ends and its badge, the end that doesn't answer first), the most urgent first. `also`: what else
 * the frame's edges had better not cut (the badges).
 */
export function openingView(
  nodes: Mark[],
  worst: Mark[][],
  area: { w: number; h: number },
  also: Mark[] = [],
): View {
  const fit = fitView(nodes, area);
  if (fit.k >= READ_K) return fit;
  /**
   * One axis: `lo` to `hi` stays in the frame; of the places that allow, the one that cuts the
   * fewest marks at the frame's edges, then the one nearest the middle, the map's own edge not
   * dragged in while there is more to show.
   */
  const place = (
    k: number,
    on: [number, number],
    all: [number, number],
    room: number,
    spans: [number, number][],
  ) => {
    const least = EDGE - on[0] * k;
    const most = Math.max(least, room - EDGE - on[1] * k);
    const middle = room / 2 - ((on[0] + on[1]) / 2) * k;
    const want =
      (all[1] - all[0]) * k <= room
        ? room / 2 - ((all[0] + all[1]) / 2) * k
        : Math.min(2 * EDGE - all[0] * k, Math.max(room - 2 * EDGE - all[1] * k, middle));
    let best = { t: least, cut: 0, cost: Infinity };
    for (let t = least; t <= most; t += 2) {
      const cut = spans.filter(([p, q]) => {
        const s0 = p * k + t;
        const s1 = q * k + t;
        return (s0 < 0 && s1 > 0) || (s0 < room && s1 > room);
      }).length;
      const cost = cut * 1e4 + Math.abs(t - want);
      if (cost < best.cost) best = { t, cut, cost };
    }
    return best;
  };
  const all = bounds(nodes);
  const drawn = [...nodes, ...also];
  /** The view at zoom `k`, and how many marks the frame's edges cut there. */
  const at = (k: number): View & { cut: number } => {
    const fits = (b: Bounds) =>
      (b.x1 - b.x0) * k <= area.w - 2 * EDGE && (b.y1 - b.y0) * k <= area.h - 2 * EDGE;
    // As many of the urgent connections as fit together, from the most urgent on; one longer than
    // the frame, by the end that doesn't answer. With none, the start of the call chain.
    let shown: Mark[] = [];
    for (const marks of worst) {
      const more = [...shown, ...marks];
      if (fits(bounds(more))) shown = more;
      else if (!shown.length) shown = [marks[0]!];
    }
    if (!shown.length) shown = [nodes.reduce((a, n) => (n.x + n.y < a.x + a.y ? n : a))];
    const b = bounds(shown);
    const spanX = (n: Mark): [number, number] => [n.x - n.half, n.x + n.half];
    const spanY = (n: Mark): [number, number] => [n.y - n.up, n.y + n.down];
    const x = place(k, [b.x0, b.x1], [all.x0, all.x1], area.w, drawn.map(spanX));
    // Up and down, only what the frame shows from side to side can be cut.
    const seen = drawn.filter((n) => {
      const [p, q] = spanX(n);
      return q * k + x.t > 0 && p * k + x.t < area.w;
    });
    const y = place(k, [b.y0, b.y1], [all.y0, all.y1], area.h, seen.map(spanY));
    return { k, tx: x.t, ty: y.t, cut: x.cut + y.cut };
  };
  // A little larger where that cuts nothing.
  let best = at(READ_K);
  for (let k = READ_K + 0.02; best.cut && k <= READ_K + 0.2; k += 0.02) {
    const v = at(k);
    if (v.cut < best.cut) best = v;
  }
  return { k: best.k, tx: best.tx, ty: best.ty };
}
