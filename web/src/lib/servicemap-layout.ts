// SPDX-License-Identifier: AGPL-3.0-only
// Stable positions for the service map (ADR-109):
// computed once per topology, kept per cluster in this browser, reused on every
// refresh. New nodes are placed without moving existing ones; a dragged node is pinned
// until "Reset layout".

export interface Pos {
  x: number;
  y: number;
  /** Placed by the user (dragged). */
  pinned?: boolean;
}
export type Layout = Record<string, Pos>;

export interface LayoutNode {
  id: string;
  /** Its namespace's box, "external" or "nodes" (node-level destinations). */
  group: string;
}
export interface LayoutEdge {
  source: string;
  target: string;
}

export const COL = 200;
export const ROW = 96;
const BAND_GAP = 70;
const ORIGIN = { x: 100, y: 80 };
/** Closer than this, a new node is moved to the next free spot. */
export const MIN_DIST = 80;

/**
 * Columns by call depth: the longest path from a node that nobody calls, ignoring the
 * edges that close a cycle (found by a depth-first search from those nodes, in id
 * order, so the result is the same for the same topology).
 */
function ranks(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, number> {
  const ids = nodes.map((n) => n.id).sort();
  const out = new Map<string, string[]>();
  for (const id of ids) out.set(id, []);
  for (const e of edges) {
    if (e.source !== e.target && out.has(e.source) && out.has(e.target))
      out.get(e.source)!.push(e.target);
  }
  for (const list of out.values()) list.sort();
  const state = new Map<string, 1 | 2>();
  const order: string[] = [];
  const forward = new Map<string, string[]>();
  const visit = (id: string) => {
    state.set(id, 1);
    const keep: string[] = [];
    for (const t of out.get(id)!) {
      if (state.get(t) === 1) continue; // closes a cycle
      keep.push(t);
      if (!state.has(t)) visit(t);
    }
    forward.set(id, keep);
    state.set(id, 2);
    order.push(id);
  };
  // Start from nodes nobody calls, so a cycle is broken at the edge pointing back up.
  const called = new Set([...out.values()].flat());
  for (const id of [...ids.filter((id) => !called.has(id)), ...ids]) if (!state.has(id)) visit(id);
  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const id of order.reverse()) {
    for (const t of forward.get(id)!) rank.set(t, Math.max(rank.get(t)!, rank.get(id)! + 1));
  }
  return rank;
}

/** The drawing area's size on screen, in px: what the layout is shaped for. */
export interface Frame {
  w: number;
  h: number;
}
/** Names are 12 px at scale 1: from here on they are at least 11 px on screen. */
export const READ_K = 0.92;
/** What a fitted view keeps free round the outermost nodes: their namespace boxes and labels. */
export const PAD = { x: 84, top: 66, bottom: 62 };
/** The frame when nothing was measured (tests, a map mounted hidden). */
export const DEFAULT_FRAME: Frame = { w: 900, h: 600 };
/** Between two boxes, from the outermost node of one to the outermost node of the next. */
const GAP_X = 180;
const GAP_Y = ROW + BAND_GAP - 26;

/** The scale at which nodes spread over `w` × `h` fill the frame. */
const scaleOf = (w: number, h: number, f: Frame) =>
  Math.min(f.w / (w + 2 * PAD.x), f.h / (h + PAD.top + PAD.bottom));

interface Box {
  w: number;
  h: number;
}
/**
 * The boxes in order, in rows no wider than `limit` (or, `down`, in columns no taller than it).
 */
function pack(boxes: Box[], limit: number, down: boolean) {
  const at: { x: number; y: number }[] = [];
  let main = 0;
  let cross = 0;
  let deep = 0;
  const size = { w: 0, h: 0 };
  for (const b of boxes) {
    const [len, wide] = down ? [b.h, b.w] : [b.w, b.h];
    if (main > 0 && main + len > limit) {
      cross += deep + (down ? GAP_X : GAP_Y);
      main = 0;
      deep = 0;
    }
    const p = down ? { x: cross, y: main } : { x: main, y: cross };
    at.push(p);
    size.w = Math.max(size.w, p.x + b.w);
    size.h = Math.max(size.h, p.y + b.h);
    main += len + (down ? GAP_Y : GAP_X);
    deep = Math.max(deep, wide);
  }
  return { at, size };
}

interface Arrangement {
  k: number;
  rows: number;
  boxes: LayoutNode[][][];
  at: { x: number; y: number }[];
}
/** The boxes (each its columns) wrapped at some number of rows and packed, as large as can be. */
function arrange(boxes: LayoutNode[][][], frame: Frame, than?: Arrangement): Arrangement {
  let best: Arrangement = than ?? { k: -1, rows: 1, boxes, at: [] };
  const longest = Math.min(60, Math.max(...boxes.flat().map((c) => c.length)));
  for (let rows = longest; rows >= 1; rows--) {
    const sizes = boxes.map((cols) => ({
      w: (cols.reduce((n, c) => n + Math.ceil(c.length / rows), 0) - 1) * COL,
      h: (Math.min(rows, Math.max(...cols.map((c) => c.length))) - 1) * ROW,
    }));
    for (const down of [false, true]) {
      const len = (b: Box) => (down ? b.h : b.w);
      const most = sizes.reduce((s, b) => s + len(b) + (down ? GAP_Y : GAP_X), 0);
      for (let limit = Math.max(...sizes.map(len)); limit <= most; limit += down ? ROW : COL) {
        const { at, size } = pack(sizes, limit, down);
        const k = scaleOf(size.w, size.h, frame);
        if (k > best.k + 1e-6) best = { k, rows, boxes, at };
      }
    }
  }
  return best;
}

/**
 * The full layout, shaped for the frame it is drawn in (ADR-330): one box per namespace, in the
 * order its services sit in the call chain, then the externals and the node-level destinations.
 * In a box, columns by call depth; a long column wraps into several. The boxes stand side by
 * side or under each other, whichever makes the whole map largest in the frame.
 */
export function computeLayout(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  frame: Frame = DEFAULT_FRAME,
): Layout {
  if (!nodes.length) return {};
  const rank = ranks(nodes, edges);
  const groups = new Map<string, LayoutNode[]>();
  for (const n of nodes) groups.set(n.group, [...(groups.get(n.group) ?? []), n]);
  const last = (g: string) => (g === 'external' ? 1 : g === 'nodes' ? 2 : 0);
  const order = [...groups.entries()]
    .map(([g, list]) => ({ g, list, at: Math.min(...list.map((n) => rank.get(n.id)!)) }))
    .sort(
      (a, b) =>
        last(a.g) - last(b.g) ||
        a.at - b.at ||
        b.list.length - a.list.length ||
        a.g.localeCompare(b.g),
    );

  const preds = new Map<string, string[]>();
  for (const e of edges) preds.set(e.target, [...(preds.get(e.target) ?? []), e.source]);
  // Each box's columns: its nodes by call depth, a node near those that call it.
  const seat = new Map<string, number>();
  const caller = (id: string) => {
    const ys = (preds.get(id) ?? [])
      .map((p) => seat.get(p))
      .filter((y): y is number => y !== undefined);
    return ys.length ? ys.reduce((s, y) => s + y, 0) / ys.length : Number.MAX_SAFE_INTEGER;
  };
  const boxes = order.map(({ g, list }) => {
    const columns = new Map<number, LayoutNode[]>();
    for (const n of list) {
      const r = last(g) ? 0 : rank.get(n.id)!;
      columns.set(r, [...(columns.get(r) ?? []), n]);
    }
    return [...columns.keys()]
      .sort((a, b) => a - b)
      .map((r) => {
        const col = columns
          .get(r)!
          .map((n) => ({ n, y: caller(n.id) }))
          .sort((a, b) => a.y - b.y || a.n.id.localeCompare(b.n.id))
          .map((x) => x.n);
        col.forEach((n, i) => seat.set(n.id, i));
        return col;
      });
  });

  // Every way to wrap the columns and to place the boxes; the one drawn largest wins. Where even
  // that can't be read, each box is packed: its nodes in the same order, column after column.
  const strict = arrange(boxes, frame);
  const best =
    strict.k >= READ_K
      ? strict
      : arrange(
          boxes.map((cols) => [cols.flat()]),
          frame,
          strict,
        );
  const layout: Layout = {};
  best.boxes.forEach((cols, i) => {
    let x = ORIGIN.x + best.at[i]!.x;
    for (const col of cols) {
      col.forEach((n, j) => {
        layout[n.id] = {
          x: x + Math.floor(j / best.rows) * COL,
          y: ORIGIN.y + best.at[i]!.y + (j % best.rows) * ROW,
        };
      });
      x += Math.ceil(col.length / best.rows) * COL;
    }
  });
  return layout;
}

const free = (p: Pos, taken: Pos[]) =>
  taken.every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= MIN_DIST);

/**
 * Positions for this topology: existing ones are kept as they are; new nodes take
 * their spot in a fresh layout, shifted with their namespace's existing nodes, then
 * moved to the nearest free spot if another node is there.
 */
export function placeNodes(
  existing: Layout,
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  frame: Frame = DEFAULT_FRAME,
): { layout: Layout; added: string[] } {
  const missing = nodes.filter((n) => !existing[n.id]);
  if (!missing.length) return { layout: existing, added: [] };
  const fresh = computeLayout(nodes, edges, frame);
  const layout: Layout = { ...existing };
  const taken = nodes.filter((n) => existing[n.id]).map((n) => existing[n.id]!);
  for (const n of missing.sort((a, b) => a.id.localeCompare(b.id))) {
    const peers = nodes.filter((m) => m.group === n.group && existing[m.id]);
    const dx = peers.length
      ? peers.reduce((s, m) => s + existing[m.id]!.x - fresh[m.id]!.x, 0) / peers.length
      : 0;
    const dy = peers.length
      ? peers.reduce((s, m) => s + existing[m.id]!.y - fresh[m.id]!.y, 0) / peers.length
      : 0;
    const want = { x: fresh[n.id]!.x + dx, y: fresh[n.id]!.y + dy };
    let spot = want;
    // Spiral outwards on a grid until nothing is closer than MIN_DIST.
    for (let i = 1; !free(spot, taken) && i < 400; i++) {
      const ring = Math.ceil(Math.sqrt(i));
      const a = i * 2.39996; // golden angle
      spot = {
        x: want.x + Math.cos(a) * ring * MIN_DIST,
        y: want.y + Math.sin(a) * ring * MIN_DIST * 0.8,
      };
    }
    layout[n.id] = { x: Math.round(spot.x), y: Math.round(spot.y) };
    taken.push(layout[n.id]!);
  }
  return { layout, added: missing.map((n) => n.id) };
}

const MAX_SAVED = 3000;

/** The shapes a map keeps its positions for: the frame's width to its height. */
export type Shape = 'wide' | 'square' | 'tall';
export function shapeOf(f: Frame): Shape {
  const r = f.w / f.h;
  return r > 1.35 ? 'wide' : r > 0.8 ? 'square' : 'tall';
}

/**
 * Positions per cluster and frame shape in this browser; reading or writing may fail and never
 * throws. v1 held the one-column layout before ADR-330, which no frame fits: it is dropped.
 */
export function layoutStore(
  clusterId: string,
  shape: Shape,
  storage: Storage | undefined = safeStorage(),
) {
  const key = `watchlog.serviceMap.layout.v2.${clusterId}.${shape}`;
  try {
    storage?.removeItem(`watchlog.serviceMap.layout.v1.${clusterId}`);
  } catch {
    // Private mode: nothing to drop.
  }
  return {
    load(): Layout {
      try {
        const raw = storage?.getItem(key);
        const parsed = raw ? (JSON.parse(raw) as { positions?: Layout }) : null;
        return parsed?.positions && typeof parsed.positions === 'object' ? parsed.positions : {};
      } catch {
        return {};
      }
    },
    save(layout: Layout, keep?: Set<string>) {
      let entries = Object.entries(layout);
      // Too many remembered nodes: forget unpinned ones that are not on the map now.
      if (entries.length > MAX_SAVED && keep)
        entries = entries.filter(([id, p]) => p.pinned || keep.has(id)).slice(0, MAX_SAVED);
      try {
        storage?.setItem(key, JSON.stringify({ positions: Object.fromEntries(entries) }));
      } catch {
        // Private mode or full storage: positions last for this visit only.
      }
    },
    clear() {
      try {
        storage?.removeItem(key);
      } catch {
        // as above
      }
    },
  };
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
