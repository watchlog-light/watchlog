<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  Box,
  CircleCheck,
  Clock,
  Cog,
  Cpu,
  Ellipsis,
  Expand,
  Hexagon,
  LayoutGrid,
  Layers,
  Lock,
  Maximize,
  Minus,
  OctagonAlert,
  Plus,
  Server,
  Shrink,
  TriangleAlert,
  Wifi,
} from '@lucide/vue';
import type { AllClusters, AllClustersRow } from '@watchlog/api-types';
import { select, type Selection } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type Component,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { CHAIN_ICON } from '@/components/causes/causeIcons';
import { idleThings, subjectLink, type RowKey, type Subject } from '@/lib/all-clusters-board';
import { stepIcon } from '@/lib/cause-chain';
import { isStart, startSubject, type CauseStart } from '@/lib/vitals-cause';
import { cachedFacts, factsSummary, loadFacts } from '@/lib/vitals-facts';
import {
  becauseLine,
  boxesOverlap,
  breathOf,
  breather,
  DOT_HIT,
  fitAvoiding,
  ROOT,
  cutParts,
  fitCell,
  focusTransform,
  freeRects,
  layoutVitals,
  mapHeight,
  MORPH,
  placeStart,
  rootLinkEnd,
  subjectKey,
  type Box as LayoutBox,
  type Category,
  type Cell,
  type Circle,
  type Dot,
  type Thing,
  type VitalsLayout,
} from '@/lib/vitals-layout';
import {
  reachedAt,
  spreadPath,
  storyMarks,
  type StoryMark,
  type VitalsStory,
} from '@/lib/vitals-story';

// Vitals' map (1.14.0, the design cell-map): a root for everything the org runs, one cell per
// cluster or fleet, each thing that has a problem as a named circle and the healthy ones as
// dots. The layout is computed (vitals-layout.ts); this draws it and moves it: wheel and the
// buttons zoom, dragging pans, and so do the keys (+, −, 0, the arrows) on the focused map.
// Every circle is a link or a button with a name and its state. A problem's circle selects it:
// its path from the nucleus is drawn solid, and the page's card shows it.
// It moves (step 2): membranes breathe, healthy dots float, critical circles pulse, light runs
// along the selected path and the dashed "because" line runs from the selected problem to where
// its cause starts. Nothing moves under prefers-reduced-motion or in the example, and it all
// pauses while the tab is hidden or the map is scrolled out of view.
// 1.14.1: the panel is the window's height under the page's header and the card, the zoom
// buttons and the legend are pinned over it; the map opens fitted, or at a readable size on the
// first problem's cell. Every circle and dot has a tooltip, and a click selects anything: a
// healthy thing gets the page's "Healthy" card. Each dot is a healthy thing the backend names;
// the last one, "N more healthy", opens Everything on its category. Each cell breathes, beats
// once when fresh data comes in, and goes still and dim when its agents stop reporting.
// The replay (1.17.0, ADR-310) gives it one problem's story at a step: nothing is laid out or
// moved again. Only colours and opacity change (what the story doesn't reach dims), its numbered
// rings, its label over where it started and its dashed spread curves are drawn over the map, the
// card keeps its place unseen and the step box and "This problem reached" sit over the bottom
// band, which the live map keeps clear on a tall panel (on a short one a part of the map may be
// under them, as under the card: dragging it is the only move, and it is the user's).
// 1.15.3: a problem selected from anywhere but a click on it (Next problem, the card's first
// load, ?problem= in the address, Back) brings the map there in half a second, eased: its node
// in the middle of the largest free part of the panel, the node, its label, its category and its
// cell's nucleus and name in view and readable, then a short pulse on it. Zooming writes one
// transform on one group, at most once a frame: nothing is drawn again and the page never
// scrolls under the map. The fourth button puts the panel in full screen (the page does that).
const props = defineProps<{
  data: AllClusters;
  /** The selected problem's id (the card's). */
  selected: string | null;
  /** Where the selected problem's probable cause starts, as the map draws it. */
  start?: CauseStart | null;
  everything?: boolean;
  /** The example under the upgrade card: drawn, never moved or opened. */
  example?: boolean;
  /** The replay (1.17.0): a problem's story and the step shown. */
  story?: { data: VitalsStory; step: number } | null;
  /** The replay can be shown (Pro): on a tall panel the map keeps its bottom band clear. */
  band?: boolean;
  /** The healthy thing selected (its subjectKey): the page's card shows it. */
  chosen?: string | null;
  /** The panel is in full screen: the map fills it, whatever its height. */
  full?: boolean;
}>();
const emit = defineEmits<{
  select: [problemId: string];
  /** A healthy thing clicked: the page's "Healthy" card. */
  pick: [subject: Subject];
  /** "N more healthy" in Problems only: the page turns Everything on (the map zooms on it). */
  everything: [];
  /** The full screen button: the page puts its panel in full screen, or takes it out. */
  fullscreen: [];
}>();
const { t, locale } = useI18n();

const ROW_ICON: Record<RowKey, Component> = {
  hosts: Cpu,
  applications: Layers,
  workloads: Box,
  jobs: Clock,
  wifi: Wifi,
  certificates: Lock,
};
const categoryIcon = (k: Category, kind: AllClustersRow['kind']) =>
  k.key === 'hosts' && kind === 'server'
    ? Server
    : k.key === 'workloads' && kind === 'server'
      ? Cog
      : ROW_ICON[k.key];

const placesText = computed(() =>
  t('vitals.root.places', { n: props.data.clusters.length }, props.data.clusters.length),
);
/** "3 nodes and servers": the page's header row said it before 1.14.0; the root says it now. */
const hostsText = computed(() => {
  const n = (props.data.hosts?.nodes ?? 0) + (props.data.hosts?.servers ?? 0);
  return t('vitals.counts.hosts', { n }, n);
});
const problemsText = computed(() =>
  t('vitals.root.problems', { n: props.data.totals.problems }, props.data.totals.problems),
);
/** No agent of it reports (or none ever did): its membrane stops breathing and dims. */
const silent = (c: AllClustersRow) =>
  c.status === 'waiting' || (c.reporting.total > 0 && c.reporting.live === 0);
/** "14:05", or "12 Dec 14:05" before today. */
function clockOf(iso: string): string {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return new Intl.DateTimeFormat(locale.value, {
    ...(today ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}
function cellSub(c: AllClustersRow): string | null {
  if (c.status === 'waiting') return t('vitals.cell.waiting');
  if (silent(c) && c.reporting.lastSeen)
    return t('vitals.cell.silent', { time: clockOf(c.reporting.lastSeen) });
  const parts = [
    ...(c.problems.critical ? [t('vitals.cell.critical', { n: c.problems.critical })] : []),
    ...(c.problems.warning ? [t('vitals.cell.warning', { n: c.problems.warning })] : []),
  ];
  return parts.length ? parts.join(' · ') : t('vitals.cell.healthy');
}

const layout = computed(() =>
  layoutVitals(
    props.data,
    {
      rootTitle: t('vitals.root.title'),
      rootSub: `${placesText.value} · ${hostsText.value} · ${problemsText.value}`,
      cellSub,
      category: (name) => t(`allClusters.board.rows.${name}`),
      more: (n) => t('vitals.thing.more', { n }),
    },
    { everything: props.everything },
  ),
);
const clusterOf = (id: string) => props.data.clusters.find((c) => c.id === id)!;

const statusOf = (th: Thing): Thing['status'] => th.status;
const cellStatus = (c: Cell): AllClustersRow['status'] => c.status;
const subText = (c: Cell): string | null => c.sub?.text ?? null;
const rootSubText = computed(() => layout.value.root.sub.text);

// --- The replay: one problem's story at a step (1.17.0) ----------------------------------------
/** The step box's height: the replay's two boxes take a band of it at the bottom. */
const BAND_H = 176;
/**
 * From this panel height the live map keeps that band clear, so the replay hides nothing of what
 * the map shows and still moves nothing; under it (a laptop's short panel) the map keeps its
 * readable size and the boxes may lie over its bottom, as the card does.
 */
const BAND_MIN_H = 560;
/** Each numbered thing the map draws, where it is. */
const marks = computed<StoryMark[]>(() =>
  props.story ? storyMarks(props.story.data, layout.value, props.data.problems) : [],
);
const markOf = computed(() => new Map(marks.value.map((m) => [m.key, m] as const)));
const storyCell = computed(() => props.story?.data.cluster.id ?? null);
type MarkState = 'changed' | 'reached' | 'next';
/**
 * A numbered thing at the step shown: where it started, as it changed (before its alert); reached
 * (red); or not reached yet (dim, its number grey).
 */
function markState(n: number): MarkState {
  const st = props.story!;
  const at = reachedAt(st.data).get(n) ?? Infinity;
  if (st.step >= at) return 'reached';
  return n === 1 ? 'changed' : 'next';
}
/** How opaque a thing or dot of the map is in the replay: 1 live and for what the story shows. */
function dimOf(cellId: string, key: string | null): number {
  if (!props.story) return 1;
  const m = key ? markOf.value.get(`${cellId}|${key}`) : undefined;
  if (!m) return 0.28;
  return markState(m.n) === 'next' ? 0.35 : 1;
}
const cellDim = (c: Cell) => (props.story && c.id !== storyCell.value ? 0.3 : 1);
const MARK_RING: Record<MarkState, string> = {
  reached: 'stroke-critical',
  changed: 'stroke-text',
  next: 'stroke-border-strong',
};
const MARK_TEXT: Record<MarkState, string> = {
  reached: 'fill-critical-text',
  changed: 'fill-text',
  next: 'fill-text-muted',
};
/** The rings, their numbers and the label over where it started, at the step shown. */
const markViews = computed(() => {
  const st = props.story;
  if (!st) return [];
  const cur = st.data.steps[st.step]!;
  const at = reachedAt(st.data);
  return marks.value.map((m) => {
    const state = markState(m.n);
    const r = Math.max(m.circle.r, 10);
    const tag =
      m.n === 1 && (cur.kind === 'change' || cur.kind === 'started')
        ? t(`vitals.story.tag.${cur.kind}`)
        : null;
    return {
      ...m,
      r,
      state,
      // Where it started pulses on its own step; each thing it reached, from its step on.
      pulse: state === 'reached' && (m.n !== 1 || at.get(1) === st.step),
      opacity: state === 'next' ? 0.35 : 1,
      tag,
      tagW: tag ? tag.length * 7.4 + 12 : 0,
    };
  });
});
/** The dashed spread curves: dim until their step, then red, their dashes moving. */
const spreadEdges = computed(() => {
  const st = props.story;
  if (!st) return [];
  const byN = new Map(marks.value.map((m) => [m.n, m] as const));
  return st.data.steps.flatMap((s, i) => {
    const l = s.link;
    const a = l ? byN.get(l.to) : undefined;
    const b = l ? byN.get(l.from) : undefined;
    if (!l || !a || !b) return [];
    return [{ key: `${l.to}-${l.from}-${i}`, d: spreadPath(a.circle, b.circle), on: st.step >= i }];
  });
});

// --- Size, zoom and pan ---------------------------------------------------------------------
const wrap = ref<HTMLDivElement | null>(null);
const svgEl = ref<SVGSVGElement | null>(null);
const width = ref(1100);
/** Wide enough for the card over the map's bottom-left corner; else it goes under the map. */
const CARD_OVER = 760;
const cardOver = computed(() => width.value >= CARD_OVER);
const cardEl = ref<HTMLDivElement | null>(null);
const zoomEl = ref<HTMLDivElement | null>(null);
const legendEl = ref<HTMLUListElement | null>(null);
/** In full screen, the page's own controls (Problems only / Everything), top left. */
const toolsEl = ref<HTMLDivElement | null>(null);
const fullBtn = ref<HTMLButtonElement | null>(null);
const card = ref({ w: 0, h: 0 });
/** The zoom buttons', the legend's and the tools' sizes: the fit keeps the map clear of them. */
const zoomSize = ref({ w: 0, h: 0 });
const legendSize = ref({ w: 0, h: 0 });
const toolsSize = ref({ w: 0, h: 0 });
/** In full screen: the map's height, as the panel gives it. */
const fullH = ref(0);
/**
 * The room kept for the card: the tallest card shown at this width. The map's fit follows it, not
 * the card of the moment, so moving from one problem to the next never moves the cells.
 */
const room = ref({ w: 0, h: 0 });
/**
 * The least room kept: the card with a three-line sentence and its chips on two rows; on a
 * screen under SHORT px high, where the card has no chips and one possible cause, the card with
 * a two-line sentence and a two-line cause. A taller card makes it grow once.
 */
const CARD_ROOM = 230;
const CARD_ROOM_SHORT = 190;
/** The card drops its chips under this screen height (its chips' class says the same). */
const SHORT = 820;
/** The panel's least height (1.14.1): under it the page scrolls. */
const MIN_H = 420;
/** Under this zoom names are too small to read: the map opens at it on the first problem. */
const READ_K = 0.85;
/** The screen's height below the map's top, measured on load and on a resize. */
const fill = ref(0);
function measureFill() {
  const el = wrap.value;
  if (!el) return;
  fill.value = Math.round(
    window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - 24,
  );
}
/**
 * With the card over it, the panel is the window's height under the page's header (1.14.1), at
 * least MIN_H: the map pans and zooms inside it. Under the card's width, its height follows its
 * shape.
 */
const height = computed(() =>
  props.full
    ? Math.max(200, fullH.value || globalThis.innerHeight || 560)
    : cardOver.value && !props.example
      ? Math.max(MIN_H, fill.value || 560)
      : mapHeight(layout.value.bounds, width.value, Math.min(560, Math.round(width.value * 0.8))) +
        (cardOver.value && room.value.h ? 80 : 0),
);
type Tf = { k: number; x: number; y: number };
/**
 * Where the map is: not reactive (1.15.3). A zoom tick writes it and the world group's transform,
 * and nothing else: no part of the map is drawn again while it moves.
 */
let tf: Tf = { k: 1, x: 0, y: 0 };
const worldEl = ref<SVGGElement | null>(null);
/** The point of the map in the middle of the view, and the view's size, as last written. */
let painted = { cx: 0, cy: 0, w: 0, h: 0 };
function paint() {
  paintRaf = 0;
  // Never a value the browser can't draw.
  if (![tf.k, tf.x, tf.y].every(Number.isFinite) || tf.k <= 0) return;
  worldEl.value?.setAttribute('transform', `translate(${tf.x},${tf.y}) scale(${tf.k})`);
  const w = width.value;
  const h = height.value;
  painted = { cx: (w / 2 - tf.x) / tf.k, cy: (h / 2 - tf.y) / tf.k, w, h };
}
/** A wheel, a drag or a pinch: written once a frame, the frame's last position. */
let paintRaf = 0;
function paintSoon() {
  if (paintRaf) return;
  if (typeof requestAnimationFrame === 'undefined') return paint();
  paintRaf = requestAnimationFrame(paint);
}
const behaviour = shallowRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
/** The zoom's limits: in to 3×, out to a little under the whole map (never past 0.5 alone). */
const K_MAX = 3;
const kMin = () => Math.min(0.5, fitted().k * 0.8);
/**
 * How the map is placed: as it opens and after Next problem (on the selected problem, or fitted
 * with none), fitted by the fit button, or moved by hand. A resize or a refresh places it again
 * only in the first two.
 */
let mode: 'home' | 'fit' | 'free' = 'home';
/**
 * On a selected problem's cluster, the parts round it (the root, other cells) of which something
 * would be cut off or covered: not drawn until the map is moved (ADR-330).
 */
const veiled = ref<Set<string>>(new Set());
/** The user moved the map: it stays where they put it, all of it drawn. */
function free() {
  mode = 'free';
  if (veiled.value.size) veiled.value = new Set();
}
function veil(to: Tf) {
  const parts =
    mode === 'home' && !props.story && focusView()
      ? cutParts(layout.value, to, width.value, height.value, covers())
      : new Set<string>();
  if (pickedCell.value) parts.delete(pickedCell.value);
  if (parts.size || veiled.value.size) veiled.value = parts;
}
// --- Motion ------------------------------------------------------------------------------------
const reducedQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
/** prefers-reduced-motion: nothing moves, zooms included. */
const still = ref(reducedQuery?.matches ?? false);
const motion = computed(() => !still.value && !props.example);
const hidden = ref(globalThis.document?.visibilityState === 'hidden');
const offscreen = ref(false);
/** Hidden tab or scrolled away: every animation holds where it is. */
const paused = computed(() => hidden.value || offscreen.value);
const onStill = (e: MediaQueryListEvent) => (still.value = e.matches);
const onVisibility = () => (hidden.value = document.visibilityState === 'hidden');
watch(paused, (p) => {
  const svg = svgEl.value as
    (SVGSVGElement & Partial<Record<'pauseAnimations' | 'unpauseAnimations', () => void>>) | null;
  if (p) svg?.pauseAnimations?.();
  else svg?.unpauseAnimations?.();
});
/** Each cell's breathing outline, by the time; still when none of its agents reports. */
const breathers = computed(
  () =>
    new Map(layout.value.cells.map((c) => [c.id, breather(c, breathOf(cellStatus(c)))] as const)),
);
const quiet = (c: Cell) => silent(clusterOf(c.id));
/** The outline drawn: the breath at t = 0, the shape it keeps when it is still. */
const outline = (c: Cell) => breathers.value.get(c.id)!(0);
let raf = 0;
let t0 = 0;
/** One frame of breathing: only the membranes' outlines change, nothing is laid out again. */
function breathe(now: number) {
  raf = requestAnimationFrame(breathe);
  const svg = svgEl.value;
  if (!svg) return;
  const t = (now - t0) / 1000;
  for (const el of svg.querySelectorAll<SVGPathElement>('[data-membrane]')) {
    const b = breathers.value.get(el.dataset.membrane ?? '');
    if (b && el.dataset.still !== 'true') el.setAttribute('d', b(t));
  }
}
function stopBreathing() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}
watch(
  () => motion.value && !paused.value,
  (on) => {
    stopBreathing();
    if (!on || typeof requestAnimationFrame === 'undefined') return;
    if (!t0) t0 = performance.now();
    raf = requestAnimationFrame(breathe);
  },
  { immediate: true },
);
/** Fresh data: each cell beats once when its newest agent's report moves on (and on load). */
const beats = ref<Record<string, number>>({});
const lastSeen = new Map<string, string>();
watch(
  () => props.data.clusters.map((c) => `${c.id}@${c.reporting.lastSeen ?? ''}`).join(','),
  () => {
    const next = { ...beats.value };
    for (const c of props.data.clusters) {
      const at = c.reporting.lastSeen;
      if (!at || silent(c) || lastSeen.get(c.id) === at) continue;
      lastSeen.set(c.id, at);
      next[c.id] = (next[c.id] ?? 0) + 1;
    }
    beats.value = next;
  },
  { immediate: true },
);
/** The cells beat out of step: each a little after the one before. */
const beatDelay = (i: number) => `${((i * 0.47) % 1.6).toFixed(2)}s`;
/** Each healthy dot floats out of step with its neighbours. */
const floatDelay = (i: number, j: number) => `-${((i * 0.83 + j * 0.37) % 4).toFixed(2)}s`;

const duration = () => (still.value ? 0 : 250);
/** Next problem's move: half a second, eased (d3's cubic in and out, its default). */
const TRAVEL_MS = 500;
type Svg = Selection<SVGSVGElement, unknown, null, undefined>;
interface Moving {
  duration(ms: number): Moving;
  on(type: string, fn: () => void): Moving;
  call(fn: unknown, ...args: unknown[]): Moving;
}
/**
 * The selection as an animated one. d3-zoom loads d3-transition, which adds `transition()` to
 * every selection; its types are a separate package, so the shape is named here.
 */
const animated = (s: Svg, ms = duration()): Moving =>
  (s as unknown as { transition(): Moving }).transition().duration(ms);
/** A move under way to a selection: a resize or new data re-aims it instead of jumping. */
let travelling = false;

/**
 * The map to `next`: at once, eased (250 ms), or as Next problem's move (500 ms), which ends with
 * `done`. Under prefers-reduced-motion every move is a jump.
 */
function apply(next: Tf, how: boolean | 'travel' = false, done?: () => void) {
  veil(next);
  const z = behaviour.value;
  const t2 = zoomIdentity.translate(next.x, next.y).scale(next.k);
  if (!z || !svgEl.value) {
    tf = next;
    paint();
    done?.();
    return;
  }
  const s = select(svgEl.value);
  if (how && duration()) {
    const moving = animated(s, how === 'travel' ? TRAVEL_MS : duration());
    if (how === 'travel') travelling = true;
    moving
      .on('end', () => {
        travelling = false;
        done?.();
      })
      .on('interrupt', () => (travelling = false))
      .call(z.transform, t2);
  } else {
    s.call(z.transform, t2);
    done?.();
  }
}
/** What is pinned over the map, in the view's pixels: the card, the zoom buttons, the legend. */
function covers(): LayoutBox[] {
  const w = width.value;
  const h = height.value;
  const out: LayoutBox[] = [];
  const c = room.value;
  if (cardOver.value && c.h) out.push({ x: 16, y: h - 16 - c.h, w: c.w, h: c.h });
  if (props.band && cardOver.value && !props.example && h >= BAND_MIN_H)
    out.push({ x: 16, y: h - 16 - BAND_H, w: w - 32, h: BAND_H });
  const z = zoomSize.value;
  if (!props.example && z.w) out.push({ x: w - 12 - z.w, y: 12, w: z.w, h: z.h });
  const g = legendSize.value;
  if (g.w) out.push({ x: w - 16 - g.w, y: h - 12 - g.h, w: g.w, h: g.h });
  const o = toolsSize.value;
  if (props.full && o.w) out.push({ x: 12, y: 12, w: o.w, h: o.h });
  return out;
}
/**
 * The view's free areas, nothing pinned over them (1.15.3: every largest one): above the card
 * and left of the buttons, the band under the buttons above the card, the column right of the
 * card above the legend, and so on.
 */
const freeAreas = (): LayoutBox[] => freeRects(width.value, height.value, covers());
const largest = () =>
  freeAreas().reduce<LayoutBox | null>((a, b) => (!a || b.w * b.h > a.w * a.h ? b : a), null) ?? {
    x: 0,
    y: 0,
    w: width.value,
    h: height.value,
  };
/** The zoom that shows the whole map, nothing under what is pinned over it. */
function fitted(): Tf {
  return fitAvoiding(layout.value, width.value, height.value, covers());
}
/** `p` at zoom k, in the middle of the largest free area. */
function centreOn(p: { x: number; y: number }, k: number): Tf {
  const a = largest();
  return { k, x: a.x + a.w / 2 - p.x * k, y: a.y + a.h / 2 - p.y * k };
}
/** `t` moved as little as it takes for circle `c` to be in a free area, all of it in view. */
function clearOf(t: Tf, c: Circle): Tf {
  const x = c.x * t.k + t.x;
  const y = c.y * t.k + t.y;
  const r = c.r * t.k + 8;
  let best: { d: number; dx: number; dy: number } | null = null;
  for (const a of freeAreas()) {
    if (a.w < 2 * r || a.h < 2 * r) continue;
    const nx = Math.min(Math.max(x, a.x + r), a.x + a.w - r);
    const ny = Math.min(Math.max(y, a.y + r), a.y + a.h - r);
    const d = Math.hypot(nx - x, ny - y);
    if (!best || d < best.d) best = { d, dx: nx - x, dy: ny - y };
  }
  return !best || best.d < 0.5 ? t : { ...t, x: t.x + best.dx, y: t.y + best.dy };
}
/** What a cell draws, its membrane aside: the box its circles and labels take. */
function contentBox(cell: Cell): LayoutBox {
  const boxes: LayoutBox[] = [
    cell.title.box,
    ...(cell.sub ? [cell.sub.box] : []),
    ...cell.categories.flatMap((k) => [k.label.box, ...k.things.map((th) => th.label.box)]),
    ...[
      cell.nucleus,
      ...cell.categories.flatMap((k) => [
        k.circle,
        k.badge,
        ...k.dots,
        ...k.things.map((th) => th.circle),
      ]),
    ].map((c) => ({ x: c.x - c.r, y: c.y - c.r, w: 2 * c.r, h: 2 * c.r })),
  ];
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}
/**
 * A box of the map at zoom k where nothing pinned covers it: centred, or against a side; when it
 * is larger than that, centred in the view.
 */
function placeBox(b: LayoutBox, k: number): Tf {
  const w = width.value;
  const h = height.value;
  const pad = 16;
  const bw = b.w * k;
  const bh = b.h * k;
  const cs = covers();
  for (const x of [(w - bw) / 2, w - pad - bw, pad])
    for (const y of [(h - bh) / 2, pad, h - pad - bh]) {
      const s = { x, y, w: bw, h: bh };
      const inside = x >= 0 && y >= 0 && x + bw <= w && y + bh <= h;
      if (inside && cs.every((c) => !boxesOverlap(s, c, 8)))
        return { k, x: x - b.x * k, y: y - b.y * k };
    }
  return { k, x: (w - bw) / 2 - b.x * k, y: (h - bh) / 2 - b.y * k };
}
/** The most Next problem zooms in: the labels readable, the cell's name still in view. */
const FOCUS_MAX = 1.2;
const circleBox = (c: Circle, pad = 0): LayoutBox => ({
  x: c.x - c.r - pad,
  y: c.y - c.r - pad,
  w: 2 * (c.r + pad),
  h: 2 * (c.r + pad),
});
const union = (boxes: LayoutBox[]): LayoutBox => {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
};
/**
 * What a selected problem's move shows (1.15.3): its node with its label, its category's circle
 * and name, its cell's nucleus and name; when it has no circle of its own, its cell's nucleus.
 */
function focusGroup(): { node: Circle; group: LayoutBox } | null {
  const p = picked.value;
  if (p) {
    const c = p.cell;
    return {
      node: p.thing.circle,
      group: union([
        circleBox(p.thing.circle, 9),
        p.thing.label.box,
        circleBox(p.category.circle),
        p.category.label.box,
        circleBox(c.nucleus),
        c.title.box,
        ...(c.sub ? [c.sub.box] : []),
      ]),
    };
  }
  const cell = layout.value.cells.find((c) => c.id === pickedCell.value);
  if (!cell) return null;
  return {
    node: cell.nucleus,
    group: union([circleBox(cell.nucleus), cell.title.box, ...(cell.sub ? [cell.sub.box] : [])]),
  };
}
/**
 * Its whole cluster is shown down to this zoom; past it, the problem alone, readable. Further down
 * on a phone, where the problem alone would leave names cut off and under the buttons.
 */
const WHOLE_MIN = 0.5;
const WHOLE_MIN_NARROW = 0.28;
const NARROW = 640;
/** At this zoom and over, the cluster is shown with its membrane whole too. */
const WHOLE_READ = 0.75;
/**
 * The selected problem's cluster, whole, in the room the card and the buttons leave (ADR-330);
 * where it is too large for that, the problem in the middle of the largest free part, readable.
 */
function focusView(): Tf | null {
  if (props.example || props.chosen) return null;
  const cell = layout.value.cells.find((c) => c.id === pickedCell.value);
  const whole =
    cell &&
    fitCell(layout.value, cell, width.value, height.value, covers(), {
      max: FOCUS_MAX,
      read: WHOLE_READ,
      min: width.value < NARROW ? WHOLE_MIN_NARROW : WHOLE_MIN,
      // Where its cause starts is part of it.
      extra: cause.value?.mark
        ? [
            circleBox(cause.value.mark.circle, 6),
            cause.value.mark.name.box,
            cause.value.mark.caption.box,
            cause.value.line.label.box,
          ]
        : [],
    });
  if (whole) return whole;
  const f = focusGroup();
  if (!f) return null;
  const rects = freeAreas();
  return focusTransform(
    f.node,
    f.group,
    rects.length ? rects : [{ x: 0, y: 0, w: width.value, h: height.value }],
    { read: READ_K, max: FOCUS_MAX },
  );
}
/**
 * As the map opens and after Next problem: on the selected problem (1.15.3). With none, fitted,
 * unless that makes names unreadable; then at READ_K on the first cell, clear of the card.
 */
function homeView(): Tf {
  const focus = focusView();
  if (focus) return focus;
  const f = fitted();
  const target = targetCircle();
  if (f.k >= READ_K - 1e-9 || props.example) return target ? clearOf(f, target) : f;
  const cell = layout.value.cells[0];
  if (!cell) return f;
  const t = placeBox(contentBox(cell), READ_K);
  return target ? clearOf(t, target) : t;
}
/** The zoom's limits follow the panel's size: out to a little under the whole map. */
function limits() {
  behaviour.value?.scaleExtent([kMin(), K_MAX]);
}
/**
 * Placed again after a resize or a refresh, unless moved by hand. A move to a selection under
 * way is aimed again at where its node now is, so it never jumps.
 */
function settle(animate = false) {
  limits();
  if (mode === 'home' && travelling) travel();
  else if (mode === 'home') apply(homeView(), animate);
  else if (mode === 'fit') apply(fitted(), animate);
}
function zoomBy(f: number) {
  free();
  const z = behaviour.value;
  if (!z || !svgEl.value) return;
  const s = select(svgEl.value);
  if (duration()) animated(s).call(z.scaleBy, f);
  else s.call(z.scaleBy, f);
}
function panBy(dx: number, dy: number) {
  free();
  const z = behaviour.value;
  if (z && svgEl.value) select(svgEl.value).call(z.translateBy, dx / tf.k, dy / tf.k);
}
/** The fit button, the root and 0: the whole map, however small. */
function refit() {
  mode = 'fit';
  apply(fitted(), true);
}
function onKey(e: KeyboardEvent) {
  if (props.example) return;
  const step = 60;
  const keys: Record<string, () => void> = {
    '+': () => zoomBy(1.4),
    '=': () => zoomBy(1.4),
    '-': () => zoomBy(1 / 1.4),
    _: () => zoomBy(1 / 1.4),
    '0': refit,
    ArrowLeft: () => panBy(step, 0),
    ArrowRight: () => panBy(-step, 0),
    ArrowUp: () => panBy(0, step),
    ArrowDown: () => panBy(0, -step),
  };
  const run = keys[e.key];
  if (!run || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  run();
}
/** A circle brought clear of what is pinned over the map, if it isn't. */
function reveal(c: Circle) {
  const next = clearOf(tf, c);
  if (next === tf) return;
  free();
  apply(next, true);
}
/**
 * The selected problem brought into view (1.15.3): from wherever the map is, in TRAVEL_MS, to
 * homeView; then its node pulses once. `pulse` false: a resize re-aiming a move under way.
 */
function travel() {
  mode = 'home';
  apply(homeView(), 'travel', arrive);
}

// --- The pulse when a move ends: a ring out of the node, once ----------------------------------
const arrived = ref<{ n: number; c: Circle; status: string } | null>(null);
let arrivals = 0;
function arrive() {
  if (props.example) return;
  const p = picked.value;
  const cell = layout.value.cells.find((c) => c.id === pickedCell.value);
  const c = p ? p.thing.circle : cell?.nucleus;
  if (!c) return;
  arrived.value = { n: ++arrivals, c, status: p ? statusOf(p.thing) : 'critical' };
}

let observer: ResizeObserver | null = null;
let seen: IntersectionObserver | null = null;
function measurePinned() {
  const z = zoomEl.value;
  const g = legendEl.value;
  const o = toolsEl.value;
  const zs = { w: z?.offsetWidth ?? 0, h: z?.offsetHeight ?? 0 };
  const gs = { w: g?.offsetWidth ?? 0, h: g?.offsetHeight ?? 0 };
  const os = { w: o?.offsetWidth ?? 0, h: o?.offsetHeight ?? 0 };
  const changed =
    zs.w !== zoomSize.value.w ||
    zs.h !== zoomSize.value.h ||
    gs.w !== legendSize.value.w ||
    gs.h !== legendSize.value.h ||
    os.w !== toolsSize.value.w ||
    os.h !== toolsSize.value.h;
  if (changed) {
    zoomSize.value = zs;
    legendSize.value = gs;
    toolsSize.value = os;
  }
  return changed;
}
// --- Wheel and pinch: the map's, never the page's ----------------------------------------------
/** A pinch on a trackpad arrives as a wheel with ctrl (Chrome, Firefox, Edge); its time. */
let ctrlWheelAt = 0;
function onWheelCapture(e: WheelEvent) {
  if (e.ctrlKey) ctrlWheelAt = performance.now();
}
/**
 * Whatever d3-zoom leaves (a wheel that starts at a zoom limit; one over the card or the
 * buttons) would scroll the page, or with ctrl zoom it: neither, while the pointer is over the map.
 */
function onWheel(e: WheelEvent) {
  if (!props.example) e.preventDefault();
}
/** Safari's pinch: its gesture events zoom the map, not the page. */
type Gesture = UIEvent & { scale?: number; clientX?: number; clientY?: number };
let gestureK = 1;
function onGestureStart(e: Event) {
  if (props.example) return;
  e.preventDefault();
  gestureK = tf.k;
}
function onGestureChange(e: Event) {
  if (props.example) return;
  e.preventDefault();
  const z = behaviour.value;
  const svg = svgEl.value;
  // A browser that also sent the pinch as ctrl+wheel has zoomed already.
  if (!z || !svg || performance.now() - ctrlWheelAt < 200) return;
  const g = e as Gesture;
  const r = svg.getBoundingClientRect();
  free();
  hideTip();
  select(svg).call(z.scaleTo, gestureK * (g.scale ?? 1), [
    (g.clientX ?? r.left + r.width / 2) - r.left,
    (g.clientY ?? r.top + r.height / 2) - r.top,
  ]);
}
/** Keeps some of the map in view: never zoomed or dragged off into the empty space around it. */
function keepInView(t: ZoomTransform, extent: [[number, number], [number, number]]): ZoomTransform {
  const b = layout.value.bounds;
  const [[x0, y0], [x1, y1]] = extent;
  const shift = (lo: number, hi: number, v0: number, v1: number) => {
    const keep = Math.min(hi - lo, (v1 - v0) * 0.3);
    if (hi < v0 + keep) return v0 + keep - hi;
    if (lo > v1 - keep) return v1 - keep - lo;
    return 0;
  };
  const dx = shift(b.x * t.k + t.x, (b.x + b.w) * t.k + t.x, x0, x1);
  const dy = shift(b.y * t.k + t.y, (b.y + b.h) * t.k + t.y, y0, y1);
  return dx || dy ? zoomIdentity.translate(t.x + dx, t.y + dy).scale(t.k) : t;
}
onMounted(() => {
  reducedQuery?.addEventListener?.('change', onStill);
  document.addEventListener('visibilitychange', onVisibility);
  if (wrap.value && typeof IntersectionObserver !== 'undefined') {
    seen = new IntersectionObserver(([e]) => (offscreen.value = !e?.isIntersecting));
    seen.observe(wrap.value);
  }
  if (wrap.value) width.value = wrap.value.clientWidth || width.value;
  measureFill();
  measurePinned();
  window.addEventListener('resize', measureFill);
  if (svgEl.value && !props.example) {
    const z = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.15, K_MAX])
      // The view's size as the map knows it, not read from the page on every tick.
      .extent(() => [
        [0, 0],
        [width.value, height.value],
      ])
      .constrain(keepInView)
      .on('zoom', (e: { transform: ZoomTransform; sourceEvent: unknown }) => {
        tf = { k: e.transform.k, x: e.transform.x, y: e.transform.y };
        if (e.sourceEvent) {
          // A wheel, a drag or a pinch: the frame's last position, written once.
          free();
          if (tip.value) hideTip();
          paintSoon();
        } else paint();
      });
    select(svgEl.value).call(z);
    behaviour.value = z;
    svgEl.value.addEventListener('gesturestart', onGestureStart);
    svgEl.value.addEventListener('gesturechange', onGestureChange);
    svgEl.value.addEventListener('gestureend', onGestureStart);
  }
  wrap.value?.addEventListener('wheel', onWheelCapture, { capture: true, passive: true });
  wrap.value?.addEventListener('wheel', onWheel, { passive: false });
  if (props.full && wrap.value) fullH.value = wrap.value.clientHeight;
  // The map opens fitted, then moves to the selected problem as Next problem does.
  if (focusView() && !props.example) {
    mode = 'fit';
    settle();
    travel();
  } else settle();
  observer = new ResizeObserver(measure);
  if (wrap.value) observer.observe(wrap.value);
  observer.observe(document.body);
  watch(
    [cardEl, toolsEl],
    ([el, tools], [old, oldTools]) => {
      if (old) observer?.unobserve(old);
      if (el) observer?.observe(el);
      if (oldTools) observer?.unobserve(oldTools);
      if (tools) observer?.observe(tools);
    },
    { immediate: true },
  );
});
/** What a new size changes: the panel's height, the card's room, what is pinned over the map. */
function measure() {
  // A banner above the page (the demo's) moves the map's top: the panel follows.
  measureFill();
  // In full screen the panel gives the map its height.
  const fh = props.full ? (wrap.value?.clientHeight ?? 0) : 0;
  const tall = props.full && !!fh && Math.abs(fh - fullH.value) > 1;
  if (tall) fullH.value = fh;
  const w = wrap.value?.clientWidth ?? 0;
  const wide = !!w && Math.abs(w - width.value) > 1;
  // In the replay nothing moves: the card's room stays as it was (only a new size counts).
  if (props.story && !wide && !tall) return;
  const cw = cardEl.value?.offsetWidth ?? 0;
  const ch = cardEl.value?.offsetHeight ?? 0;
  if (cw !== card.value.w || ch !== card.value.h) card.value = { w: cw, h: ch };
  // A new width starts over; otherwise the room only grows with a taller card.
  const least = window.innerHeight < SHORT ? CARD_ROOM_SHORT : CARD_ROOM;
  const cardH = ch ? Math.max(ch, least) : 0;
  const keep = wide || cw !== room.value.w ? cardH : Math.max(room.value.h, cardH);
  const grown = keep !== room.value.h || cw !== room.value.w;
  if (grown) room.value = { w: cw, h: keep };
  const pinned = measurePinned();
  if (wide || grown || pinned || tall) {
    if (w) width.value = w;
    void nextTick(() => (resized ? resized() : settle()));
  }
}
// Out of the replay: what changed under it, if anything, is measured once.
watch(
  () => !!props.story,
  (on) => {
    if (!on) void nextTick(measure);
  },
);
onBeforeUnmount(() => {
  reducedQuery?.removeEventListener?.('change', onStill);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('resize', measureFill);
  seen?.disconnect();
  observer?.disconnect();
  stopBreathing();
  if (tipTimer) clearTimeout(tipTimer);
  if (paintRaf) cancelAnimationFrame(paintRaf);
  wrap.value?.removeEventListener('wheel', onWheelCapture, { capture: true });
  wrap.value?.removeEventListener('wheel', onWheel);
  if (svgEl.value) {
    select(svgEl.value).on('.zoom', null);
    svgEl.value.removeEventListener('gesturestart', onGestureStart);
    svgEl.value.removeEventListener('gesturechange', onGestureChange);
    svgEl.value.removeEventListener('gestureend', onGestureStart);
  }
});
// --- Full screen: the same point stays in the middle, the zoom follows the new size ------------
/**
 * Set when the panel goes in or out of full screen: the next new size keeps the point of the map
 * that was in the middle there, zoomed by as much as the panel grew or shrank. Fitted, it fits
 * again; on the selected problem, it is placed on it again.
 */
let resized: (() => void) | null = null;
watch(
  () => !!props.full,
  (on, was) => {
    if (on === was) return;
    const before = painted;
    resized = () => {
      const w = width.value;
      const h = height.value;
      // Not yet the new size: placed as usual, and the new size still waited for.
      if (w === before.w && h === before.h) return settle();
      resized = null;
      limits();
      if (mode !== 'free' || !before.w || !before.h) return settle();
      const ratio = Math.min(w / before.w, h / before.h);
      const k = Math.min(K_MAX, Math.max(kMin(), tf.k * ratio));
      apply({ k, x: w / 2 - before.cx * k, y: h / 2 - before.cy * k });
    };
    if (!on) {
      // Out of full screen: focus goes back to the button, wherever it was.
      void nextTick(() => fullBtn.value?.focus({ preventScroll: true }));
    }
  },
);
/** "N more healthy" asked for Everything on its category: zoomed on it once it is drawn. */
let focusAsked: { cell: string; key: RowKey } | null = null;
let wasEverything = !!props.everything;
// New data (the minute's refresh) keeps a map moved by hand where it is. Problems only and
// Everything lay the map out again: the selected thing stays where it was on the screen, or the
// category of "N more healthy" fills the view.
watch(layout, (l, old) => {
  const toggled = !!props.everything !== wasEverything;
  wasEverything = !!props.everything;
  if (toggled) {
    const f = focusAsked;
    focusAsked = null;
    const box = f && props.everything ? categoryBox(l, f) : null;
    if (box) {
      free();
      apply(focusOn(box), true);
      return;
    }
    const key = targetKey();
    const a = key && old ? circleOf(old, key) : null;
    const b = key ? circleOf(l, key) : null;
    if (mode === 'free' && a && b) {
      const k = tf.k;
      apply(clearOf({ k, x: tf.x + (a.x - b.x) * k, y: tf.y + (a.y - b.y) * k }, b));
      return;
    }
  }
  settle();
});
watch(height, () => void nextTick(() => (resized ? resized() : settle())));

// --- Selection --------------------------------------------------------------------------------
interface Picked {
  cell: Cell;
  category: Category;
  thing: Thing;
}
const picked = computed<Picked | null>(() => {
  if (!props.selected) return null;
  for (const cell of layout.value.cells)
    for (const category of cell.categories)
      for (const thing of category.things)
        if (thing.problemId === props.selected) return { cell, category, thing };
  return null;
});
/** The selected problem's cluster, when none of its circles is drawn: its nucleus is lit. */
const pickedCell = computed(() => {
  if (picked.value) return picked.value.cell.id;
  const p = props.data.problems.find((x) => x.id === props.selected);
  return p?.places[0]?.cluster.id ?? null;
});
/** A named circle's key on the map. */
const keyOf = (th: Thing) => (th.subject ? subjectKey(th.subject) : null);
/** The thing or dot with this key, in a layout. */
function circleOf(l: VitalsLayout, key: string): Circle | null {
  for (const c of l.cells)
    for (const k of c.categories) {
      const th = k.things.find((x) => keyOf(x) === key || x.problemId === key);
      if (th) return th.circle;
      const d = k.dots.find((x) => x.key === key);
      if (d) return d;
    }
  return null;
}
/** What is selected: the healthy thing chosen, else the problem. */
const targetKey = () => props.chosen ?? props.selected ?? null;
const targetCircle = () => {
  const key = targetKey();
  return key ? circleOf(layout.value, key) : null;
};
// A selection is never left under the card or the buttons, nor out of view. A problem selected
// from anywhere but a click on its circle (Next problem, Back, the replay's) brings the map to it
// (1.15.3); a click only moves the map as far as it has to.
/** The problem a click on the map just selected. */
let clicked: string | null = null;
watch(
  () => [targetKey(), props.everything] as const,
  ([key], [was]) =>
    void nextTick(() => {
      const byClick = !!key && key === clicked;
      clicked = null;
      if (key && key !== was && !byClick && !props.story && !props.chosen && focusView()) {
        travel();
        return;
      }
      const c = targetCircle();
      if (c) reveal(c);
    }),
);
/** A category with its named circles, dots and labels: what "N more healthy" zooms on. */
function categoryBox(l: VitalsLayout, f: { cell: string; key: RowKey }): LayoutBox | null {
  const k = l.cells.find((c) => c.id === f.cell)?.categories.find((x) => x.key === f.key);
  if (!k) return null;
  const boxes: LayoutBox[] = [
    k.label.box,
    ...[k.circle, k.badge, ...k.dots, ...k.things.map((th) => th.circle)].map((c) => ({
      x: c.x - c.r,
      y: c.y - c.r,
      w: 2 * c.r,
      h: 2 * c.r,
    })),
    ...k.things.map((th) => th.label.box),
  ];
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}
/** A box of the map filling the largest free area, at no more than full size. */
function focusOn(b: LayoutBox): Tf {
  const a = largest();
  const k = Math.max(0.5, Math.min(1.1, (a.w - 32) / b.w, (a.h - 32) / b.h));
  return centreOn({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, k);
}
/** A circle reached by Tab comes clear of what is pinned over the map; its tooltip shows. */
function onFocusIn(e: FocusEvent) {
  const el = (e.target as Element | null)?.closest?.('[data-x]');
  if (!el) return;
  let keyboard = true;
  try {
    keyboard = el.matches(':focus-visible');
  } catch {
    // An engine without :focus-visible: as for the keyboard.
  }
  if (!keyboard) return;
  reveal({ x: Number(el.getAttribute('data-x')), y: Number(el.getAttribute('data-y')), r: 8 });
  const id = el.getAttribute('data-tip');
  if (id && wrap.value) {
    const r = wrap.value.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    showTip(id, { x: b.left + b.width / 2 - r.left, y: b.bottom - r.top });
  }
}
function onFocusOut(e: FocusEvent) {
  const to = (e.relatedTarget as Element | null)?.closest?.('[data-tip]');
  if (!to) hideTip();
}

// --- Clicks: a problem selects itself, a healthy thing gets the "Healthy" card --------------------
function selectThing(th: Thing) {
  // The replay is a picture of the story: nothing on it selects.
  if (props.example || props.story) return;
  if (th.problemId) {
    clicked = th.problemId;
    emit('select', th.problemId);
  } else if (th.status === 'healthy' && th.subject) emit('pick', th.subject);
}
function pickDot(c: Cell, k: Category, d: Dot) {
  if (props.example || props.story) return;
  if (d.subject) emit('pick', d.subject);
  else if (!props.everything) {
    focusAsked = { cell: c.id, key: k.key };
    emit('everything');
  }
}
const isChosen = (key: string | null) => !!key && key === props.chosen;

// --- The tooltip: what a circle or dot is, its state, one line of data ---------------------------
interface TipView {
  id: string;
  at: { x: number; y: number };
  name: string;
  mono: boolean;
  status: 'critical' | 'warning' | 'healthy' | null;
  what: string;
  line: string | null;
  hint: string;
}
const tip = ref<TipView | null>(null);
const tipEl = ref<HTMLDivElement | null>(null);
const tipSize = ref({ w: 236, h: 92 });
let tipTimer: ReturnType<typeof setTimeout> | null = null;
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const kindTitle = (kind: string) => t(`vitals.thingCard.kindTitle.${kind}`);
const statusWord = (s: string) => t(`allClusters.status.${s}`);
/** The tooltip's words for a data-tip id: what it is, from the layout. */
function tipFor(id: string): Omit<TipView, 'id' | 'at'> | null {
  const [what, a, b, c] = id.split('|');
  const l = layout.value;
  if (what === 'r')
    return {
      name: l.root.title.text,
      mono: false,
      status: null,
      what: rootSubText.value,
      line: null,
      hint: t('vitals.tip.fit'),
    };
  const cell = l.cells[Number(a)];
  if (!cell) return null;
  if (what === 'n')
    return {
      name: cell.name,
      mono: false,
      status: null,
      what: `${t(`vitals.kind.${cell.kind}`)} · ${subText(cell) ?? ''}`,
      line: t(
        'vitals.tip.reporting',
        {
          live: clusterOf(cell.id).reporting.live,
          n: clusterOf(cell.id).reporting.total,
        },
        clusterOf(cell.id).reporting.total,
      ),
      hint: t('vitals.tip.openCluster'),
    };
  const k = cell.categories[Number(b)];
  if (!k) return null;
  const words = t(`allClusters.board.rows.${k.name}`);
  if (what === 'k')
    return {
      name: words,
      mono: false,
      status: null,
      what: cell.name,
      line: categoryLabel(k),
      hint: t('vitals.tip.openList'),
    };
  if (what === 'd') {
    const d = k.dots[Number(c)];
    if (!d) return null;
    if (!d.subject)
      return {
        name: t('vitals.dot.more', { n: d.more }, d.more),
        mono: false,
        status: 'healthy',
        what: `${words} · ${cell.name}`,
        line: null,
        hint: props.everything ? t('vitals.tip.openList') : t('vitals.tip.showAll'),
      };
    return healthyTip(d.subject);
  }
  const th = k.things[Number(c)];
  if (!th) return null;
  if (th.more)
    return {
      name: th.label.text,
      mono: false,
      status: null,
      what: `${words} · ${cell.name}`,
      line: null,
      hint: t('vitals.tip.openList'),
    };
  if (!th.subject) return null;
  if (th.status === 'healthy') return healthyTip(th.subject);
  const shown = statusOf(th);
  return {
    name: th.subject.name,
    mono: true,
    status: shown,
    what: `${kindTitle(th.subject.kind)} · ${statusWord(shown)}`,
    line: th.problem,
    hint: t('vitals.tip.details'),
  };
}
/** What is at 0 or stopped: drawn grey, not green (ADR-330). */
const idle = computed(() => idleThings(props.data.clusters));
function healthyTip(s: Subject): Omit<TipView, 'id' | 'at'> {
  const f = cachedFacts(s);
  return {
    name: s.name,
    mono: true,
    status: idle.value.has(subjectKey(s)) ? null : 'healthy',
    what: `${kindTitle(s.kind)} · ${statusWord(idle.value.get(subjectKey(s)) ?? 'healthy')}`,
    line: f ? factsSummary(f) || null : t('vitals.tip.loading'),
    hint: t('vitals.tip.details'),
  };
}
/** The healthy thing a tooltip is for, whose facts it shows once they come. */
function subjectOfTip(id: string): Subject | null {
  const [what, a, b, c] = id.split('|');
  const k = layout.value.cells[Number(a)]?.categories[Number(b)];
  if (what === 'd') return k?.dots[Number(c)]?.subject ?? null;
  const th = what === 't' ? k?.things[Number(c)] : null;
  return th?.status === 'healthy' ? th.subject : null;
}
function showTip(id: string, at: { x: number; y: number }) {
  if (props.example) return;
  if (tip.value?.id === id) {
    tip.value = { ...tip.value, at };
    return;
  }
  const words = tipFor(id);
  if (!words) return;
  tip.value = { id, at, ...words };
  if (tipTimer) clearTimeout(tipTimer);
  const s = subjectOfTip(id);
  if (!s || cachedFacts(s)) return;
  // A short wait first: a pointer sweeping across the dots asks for nothing.
  tipTimer = setTimeout(() => {
    void loadFacts(s, tr).then((f) => {
      if (tip.value?.id === id) tip.value = { ...tip.value, line: factsSummary(f) || null };
    });
  }, 150);
}
function hideTip() {
  if (tipTimer) clearTimeout(tipTimer);
  tipTimer = null;
  tip.value = null;
}
const pointerAt = (e: PointerEvent) => {
  const r = wrap.value!.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
const tipTarget = (e: Event) =>
  (e.target as Element | null)?.closest?.('[data-tip]') as Element | null;
function onPointerOver(e: PointerEvent) {
  if (e.buttons) return;
  const el = tipTarget(e);
  if (el) showTip(el.getAttribute('data-tip')!, pointerAt(e));
}
function onPointerMove(e: PointerEvent) {
  if (!tip.value) return;
  if (e.buttons) return hideTip();
  tip.value = { ...tip.value, at: pointerAt(e) };
}
function onPointerOut(e: PointerEvent) {
  const from = tipTarget(e);
  const to = (e.relatedTarget as Element | null)?.closest?.('[data-tip]');
  if (from && from !== to) hideTip();
}
watch(
  () => tip.value?.id,
  () =>
    void nextTick(() => {
      const el = tipEl.value;
      if (el && el.offsetWidth) tipSize.value = { w: el.offsetWidth, h: el.offsetHeight };
    }),
);
/** Below and right of the pointer, or on the other side when the panel ends: always inside it. */
const tipStyle = computed(() => {
  const v = tip.value;
  if (!v) return {};
  const { w, h } = tipSize.value;
  let left = v.at.x + 14;
  let top = v.at.y + 18;
  if (left + w > width.value - 8) left = v.at.x - 14 - w;
  if (top + h > height.value - 8) top = v.at.y - 12 - h;
  left = Math.max(8, Math.min(left, width.value - w - 8));
  top = Math.max(8, Math.min(top, height.value - h - 8));
  return { left: `${left}px`, top: `${top}px` };
});

// --- Where the cause starts -------------------------------------------------------------------
/** The card over the map, in the map's units at its fitted zoom: a mark is never put under it. */
const cardInMap = computed<LayoutBox | null>(() => {
  const c = room.value;
  if (!cardOver.value || !c.h) return null;
  const f = fitted();
  return {
    x: (16 - f.x) / f.k,
    y: (height.value - 16 - c.h - f.y) / f.k,
    w: c.w / f.k,
    h: c.h / f.k,
  };
});
/**
 * The "because" line from the selected problem to where its cause starts: a thing the map
 * names, or a mark put in its category's cell. None when the cause starts at the problem
 * itself, or when the map has nothing to point at.
 */
const cause = computed(() => {
  const p = picked.value;
  const st = props.start;
  if (!p || !st || !p.thing.subject || isStart(p.thing.subject, st)) return null;
  const cell = p.cell;
  const because = t('vitals.cause.because');
  const icon = CHAIN_ICON[stepIcon(st.step)];
  const named = cell.categories
    .flatMap((k) => k.things)
    .find((th) => th.subject && isStart(th.subject, st));
  if (named) {
    const line = becauseLine(layout.value, cell, p.thing.circle, named.circle, because);
    return line ? { cell: cell.id, line, named, mark: null, icon, link: null } : null;
  }
  const k = st.markable ? cell.categories.find((x) => x.key === st.row) : null;
  if (!k) return null;
  const avoid = cardInMap.value ? [cardInMap.value] : [];
  const mark = placeStart(layout.value, cell, k, st.name, t('vitals.cause.start'), avoid);
  if (!mark) return null;
  const line = becauseLine(layout.value, cell, p.thing.circle, mark.circle, because, mark, avoid);
  if (!line) return null;
  const cluster = clusterOf(cell.id);
  const link = subjectLink(
    startSubject(st, { id: cluster.id, name: cluster.name, kind: cluster.kind }),
  );
  return { cell: cell.id, line, named: null, mark, icon, link, category: k, name: st.name };
});

// The cause comes after the problem: a map still on the problem makes room for where it starts.
watch(
  () => cause.value?.mark?.circle,
  (now, was) => {
    if (now && !was && mode === 'home' && !props.story) void nextTick(() => settle(true));
  },
);

const stroke = (s: string) => (s === 'critical' ? 'stroke-critical' : 'stroke-warning');
const tone = (s: string) =>
  s === 'critical' ? 'critical' : s === 'warning' || s === 'waiting' ? 'warning' : 'ok';
const NUCLEUS_STROKE: Record<string, string> = {
  critical: 'stroke-critical/60',
  warning: 'stroke-warning/60',
  ok: 'stroke-ok/60',
};
const LINK: Record<string, string> = {
  critical: 'stroke-critical/45',
  warning: 'stroke-warning/45',
  healthy: 'stroke-ok/40',
};
const MORE_STROKE: Record<string, string> = {
  critical: 'stroke-critical/60',
  warning: 'stroke-warning/60',
  healthy: 'stroke-ok/60',
};
// Opaque (vt-cell-*: the tone mixed into the map's surface), so the root's lines to cells
// further away pass under the cells on their way instead of across them.
const MEMBRANE: Record<string, string> = {
  critical: 'vt-cell-critical stroke-critical/25',
  warning: 'vt-cell-warning stroke-warning/25',
  ok: 'vt-cell-ok stroke-ok/20',
};

function cellLabel(c: Cell): string {
  const kind = t(`vitals.kind.${c.kind}`);
  return t('vitals.cell.label', { name: c.name, kind, state: subText(c) ?? '' });
}
function categoryLabel(k: Category): string {
  const words = t(`allClusters.board.rows.${k.name}`);
  const problems = k.problems;
  return problems
    ? t('vitals.category.labelProblems', { name: words, n: k.total, m: problems }, problems)
    : t('vitals.category.label', { name: words, n: k.total });
}
function thingLabel(th: Thing): string {
  if (th.more) return t('vitals.thing.moreLabel', { n: th.more });
  return t('vitals.thing.label', {
    name: th.subject?.name ?? '',
    status: statusWord(idle.value.get(keyOf(th) ?? '') ?? th.status),
    problem: th.problem ?? '',
  });
}
const THING_ICON: Record<string, Component> = {
  critical: OctagonAlert,
  warning: TriangleAlert,
};
const THING_TEXT: Record<string, string> = {
  critical: 'text-critical-text',
  warning: 'text-warning-text',
};
/** A dot's name and state, or "N more healthy" and where a click takes you. */
function dotLabel(k: Category, d: Dot): string {
  if (d.subject) {
    const rest = idle.value.get(d.key);
    return t(rest ? 'vitals.dot.labelIdle' : 'vitals.dot.label', {
      name: d.subject.name,
      kind: t(`vitals.thingCard.kind.${d.subject.kind}`),
      ...(rest ? { state: statusWord(rest) } : {}),
    });
  }
  const words = t(`allClusters.board.rows.${k.name}`);
  return props.everything
    ? t('vitals.dot.moreList', { n: d.more, name: words }, d.more)
    : t('vitals.dot.moreLabel', { n: d.more, name: words }, d.more);
}
const TIP_ICON: Record<string, Component> = {
  critical: OctagonAlert,
  warning: TriangleAlert,
  healthy: CircleCheck,
};
const TIP_TEXT: Record<string, string> = {
  critical: 'text-critical-text',
  warning: 'text-warning-text',
  healthy: 'text-ok-text',
};
const RIPPLE: Record<string, string> = {
  critical: 'stroke-critical/35',
  warning: 'stroke-warning/35',
  ok: 'stroke-ok/35',
};
/** The card lights up briefly when it changes to another thing (not as the page opens). */
const flash = ref(0);
watch(targetKey, (now, was) => {
  if (now !== was && was !== undefined) flash.value++;
});
const badgeText = (n: number) => (n > 999 ? '999+' : String(n));
const badgeSize = (n: number) => (n > 99 ? 8 : 10);

defineExpose({ fit: refit });
</script>

<template>
  <!-- The circles scale with the zoom (pinch on touch screens), so they are exempt from the
       44 px touch-target check, as the service map's; List names them all. The controls and
       the card are not. -->
  <div
    ref="wrap"
    :class="['relative w-full overflow-hidden', full && 'min-h-0 flex-1', paused && 'vt-paused']"
    data-layout-exempt="touch-target"
    :style="full ? undefined : { height: `${height}px` }"
    :data-motion="motion ? (paused ? 'paused' : 'on') : 'off'"
    data-testid="vitals-map"
  >
    <svg
      ref="svgEl"
      :width="width"
      :height="height"
      class="peer block cursor-grab touch-none outline-none select-none active:cursor-grabbing"
      :tabindex="example ? -1 : 0"
      role="group"
      :aria-label="$t('vitals.controls.map')"
      data-testid="vitals-svg"
      @keydown="onKey"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
      @pointerover="onPointerOver"
      @pointermove="onPointerMove"
      @pointerout="onPointerOut"
      @pointerdown="hideTip"
    >
      <g ref="worldEl" data-testid="vitals-world">
        <!-- Lines under everything: the root to each nucleus, each nucleus to its categories, each
             category to its named circles. -->
        <g aria-hidden="true">
          <line
            v-for="c in layout.cells"
            :key="`root-${c.id}`"
            :x1="layout.root.circle.x"
            :y1="layout.root.circle.y"
            :x2="rootLinkEnd(layout, c).x"
            :y2="rootLinkEnd(layout, c).y"
            class="vt-fade stroke-border-strong"
            :style="veiled.has(ROOT) || veiled.has(c.id) ? { opacity: 0 } : undefined"
            stroke-width="1"
          />
        </g>
        <g
          v-for="(c, ci) in layout.cells"
          :key="c.id"
          class="vt-fade"
          :style="story ? { opacity: cellDim(c) } : veiled.has(c.id) ? { opacity: 0 } : undefined"
          :data-veiled="veiled.has(c.id) || undefined"
          :data-cell="c.name"
          data-testid="vitals-cell"
        >
          <!-- The membrane, breathing (its outline is moved frame by frame, not by Vue); still
               and dim when none of its agents reports. -->
          <path
            :d="outline(c)"
            :class="[MEMBRANE[tone(cellStatus(c))], quiet(c) && 'opacity-50']"
            stroke-width="1"
            aria-hidden="true"
            :data-membrane="c.id"
            :data-still="quiet(c) || undefined"
            data-testid="vitals-membrane"
          />
          <!-- Its inner ring, drifting slowly the other way. -->
          <circle
            :cx="c.center.x"
            :cy="c.center.y"
            :r="c.membrane - MORPH - 3"
            fill="none"
            :class="['stroke-border-strong', motion && !quiet(c) && 'vt-drift']"
            stroke-opacity="0.45"
            stroke-width="1"
            stroke-dasharray="2 7"
            aria-hidden="true"
            data-testid="vitals-inner-ring"
          />
          <!-- A heartbeat: fresh data came in; from the nucleus out to the membrane, once. -->
          <circle
            v-if="motion && beats[c.id] && !quiet(c)"
            :key="`beat-${beats[c.id]}`"
            :cx="c.center.x"
            :cy="c.center.y"
            :r="c.membrane - MORPH - 2"
            fill="none"
            :class="['vt-ripple', RIPPLE[tone(cellStatus(c))]]"
            stroke-width="1.5"
            vector-effect="non-scaling-stroke"
            :style="{
              animationDelay: beatDelay(ci),
              '--vt-from': (c.nucleus.r / (c.membrane - MORPH - 2)).toFixed(3),
            }"
            aria-hidden="true"
            data-testid="vitals-ripple"
          />
          <g aria-hidden="true">
            <template v-for="k in c.categories" :key="k.key">
              <line
                :x1="c.nucleus.x"
                :y1="c.nucleus.y"
                :x2="k.circle.x"
                :y2="k.circle.y"
                class="stroke-border-strong"
                stroke-width="1"
              />
              <line
                v-for="th in k.things"
                :key="th.key"
                :x1="k.circle.x"
                :y1="k.circle.y"
                :x2="th.circle.x"
                :y2="th.circle.y"
                :class="LINK[statusOf(th)]"
                stroke-width="1"
              />
            </template>
          </g>
          <!-- The selected problem's path, solid, light running along it to the problem. -->
          <g v-if="picked && picked.cell.id === c.id" aria-hidden="true" data-testid="vitals-path">
            <polyline
              :points="`${c.nucleus.x},${c.nucleus.y} ${picked.category.circle.x},${picked.category.circle.y} ${picked.thing.circle.x},${picked.thing.circle.y}`"
              fill="none"
              :class="stroke(statusOf(picked.thing))"
              stroke-width="2.5"
              stroke-linejoin="round"
            />
            <polyline
              v-if="motion"
              :points="`${c.nucleus.x},${c.nucleus.y} ${picked.category.circle.x},${picked.category.circle.y} ${picked.thing.circle.x},${picked.thing.circle.y}`"
              fill="none"
              class="vt-flow stroke-on-critical"
              stroke-opacity="0.9"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-dasharray="2 16"
              data-testid="vitals-light"
            />
          </g>
          <!-- Because: from the selected problem to where its cause starts, dashed and moving. -->
          <g
            v-if="cause && cause.cell === c.id"
            aria-hidden="true"
            :style="story ? { opacity: 0.3 } : undefined"
            data-testid="vitals-because"
          >
            <line
              v-if="cause.mark"
              :x1="cause.category.circle.x"
              :y1="cause.category.circle.y"
              :x2="cause.mark.circle.x"
              :y2="cause.mark.circle.y"
              class="stroke-cause-root/50"
              stroke-width="1.5"
              stroke-dasharray="3 5"
            />
            <path
              :d="cause.line.d"
              fill="none"
              :class="['stroke-cause-root', motion && 'vt-flow']"
              stroke-width="1.5"
              stroke-dasharray="4 5"
              stroke-linecap="round"
              data-testid="vitals-because-line"
            />
          </g>

          <!-- The nucleus: the cluster or fleet. -->
          <RouterLink
            v-slot="{ href, navigate }"
            custom
            :to="{ name: 'overview', query: { cluster: c.id } }"
          >
            <a
              :href="href"
              class="group outline-none"
              :tabindex="example ? -1 : undefined"
              :aria-label="cellLabel(c)"
              :data-x="c.nucleus.x"
              :data-y="c.nucleus.y"
              :data-tip="`n|${ci}`"
              data-testid="vitals-nucleus"
              @click="example ? $event.preventDefault() : navigate($event)"
            >
              <circle
                :cx="c.nucleus.x"
                :cy="c.nucleus.y"
                :r="c.nucleus.r + 5"
                fill="none"
                stroke-width="2"
                class="stroke-primary opacity-0 group-focus-visible:opacity-100"
              />
              <circle
                :cx="c.nucleus.x"
                :cy="c.nucleus.y"
                :r="c.nucleus.r"
                :class="[
                  'fill-surface-2',
                  pickedCell === c.id && !picked
                    ? 'stroke-critical'
                    : NUCLEUS_STROKE[tone(cellStatus(c))],
                ]"
                stroke-width="1.5"
              />
              <component
                :is="c.kind === 'server' ? Server : Hexagon"
                :x="c.nucleus.x - 14"
                :y="c.nucleus.y - 14"
                :size="28"
                :stroke-width="1.6"
                class="text-text"
                aria-hidden="true"
              />
              <text
                :x="c.title.at.x"
                :y="c.title.at.y"
                text-anchor="middle"
                :font-size="c.title.size"
                class="vt-halo fill-text font-sans font-semibold"
              >
                {{ c.title.text }}
              </text>
              <text
                v-if="c.sub"
                :x="c.sub.at.x"
                :y="c.sub.at.y"
                text-anchor="middle"
                :font-size="c.sub.size"
                :class="[
                  'vt-halo font-sans',
                  cellStatus(c) === 'critical'
                    ? 'fill-critical-text'
                    : cellStatus(c) === 'warning'
                      ? 'fill-warning-text'
                      : 'fill-text-muted',
                ]"
                data-testid="vitals-cell-sub"
              >
                {{ subText(c) }}
              </text>
            </a>
          </RouterLink>

          <!-- The categories, each with its count: a link to its list. -->
          <RouterLink
            v-for="(k, ki) in c.categories"
            :key="k.key"
            v-slot="{ href, navigate }"
            custom
            :to="k.row.list"
          >
            <a
              :href="href"
              class="group outline-none"
              :tabindex="example ? -1 : undefined"
              :aria-label="categoryLabel(k)"
              :data-x="k.circle.x"
              :data-y="k.circle.y"
              :data-category="k.key"
              :data-tip="`k|${ci}|${ki}`"
              data-testid="vitals-category"
              @click="example ? $event.preventDefault() : navigate($event)"
            >
              <circle
                :cx="k.circle.x"
                :cy="k.circle.y"
                :r="k.circle.r + 4"
                fill="none"
                stroke-width="2"
                class="stroke-primary opacity-0 group-focus-visible:opacity-100"
              />
              <circle
                :cx="k.circle.x"
                :cy="k.circle.y"
                :r="k.circle.r"
                class="fill-surface-2 stroke-border-strong group-hover:stroke-text-muted"
                stroke-width="1.25"
              />
              <component
                :is="categoryIcon(k, c.kind)"
                :x="k.circle.x - 9"
                :y="k.circle.y - 9"
                :size="18"
                :stroke-width="1.7"
                class="text-text"
                aria-hidden="true"
              />
              <circle
                :cx="k.badge.x"
                :cy="k.badge.y"
                :r="k.badge.r"
                class="fill-surface-3 stroke-border-strong"
                stroke-width="1"
              />
              <text
                :x="k.badge.x"
                :y="k.badge.y + 3.5"
                text-anchor="middle"
                :font-size="badgeSize(k.total)"
                class="fill-text font-mono font-semibold"
                data-testid="vitals-count"
              >
                {{ badgeText(k.total) }}
              </text>
              <text
                :x="k.label.at.x"
                :y="k.label.at.y"
                :text-anchor="k.label.anchor"
                :font-size="k.label.size"
                class="vt-halo fill-text-muted font-sans"
              >
                {{ k.label.text }}
              </text>
            </a>
          </RouterLink>

          <!-- The healthy dots: each a thing the backend names, which a click selects; the last,
               "N more healthy", turns Everything on (in Everything it opens the list). -->
          <template v-for="(k, ki) in c.categories" :key="`dots-${k.key}`">
            <template v-for="(d, di) in k.dots" :key="d.key">
              <RouterLink
                v-if="!d.subject && everything"
                v-slot="{ href, navigate }"
                custom
                :to="k.row.list"
              >
                <a
                  :href="href"
                  class="group cursor-pointer outline-none"
                  :tabindex="example ? -1 : undefined"
                  :aria-label="dotLabel(k, d)"
                  :data-x="d.x"
                  :data-y="d.y"
                  :data-tip="`d|${ci}|${ki}|${di}`"
                  :style="story ? { opacity: dimOf(c.id, d.key) } : undefined"
                  data-testid="vitals-dot-more"
                  @click="example ? $event.preventDefault() : navigate($event)"
                >
                  <circle :cx="d.x" :cy="d.y" :r="DOT_HIT" class="fill-transparent" />
                  <circle
                    :cx="d.x"
                    :cy="d.y"
                    :r="d.r + 4"
                    fill="none"
                    stroke-width="2"
                    class="stroke-primary opacity-0 group-focus-visible:opacity-100"
                  />
                  <circle
                    :cx="d.x"
                    :cy="d.y"
                    :r="d.r"
                    class="fill-surface-1 stroke-ok"
                    stroke-width="1.25"
                  />
                </a>
              </RouterLink>
              <g
                v-else
                role="button"
                class="group cursor-pointer outline-none"
                :tabindex="example ? -1 : 0"
                :aria-label="dotLabel(k, d)"
                :aria-pressed="d.subject ? isChosen(d.key) : undefined"
                :data-x="d.x"
                :data-y="d.y"
                :data-tip="`d|${ci}|${ki}|${di}`"
                :data-selected="isChosen(d.key) || undefined"
                :class="story && 'vt-fade'"
                :style="story ? { opacity: dimOf(c.id, d.key) } : undefined"
                :data-testid="d.subject ? 'vitals-dot' : 'vitals-dot-more'"
                @click="pickDot(c, k, d)"
                @keydown.enter.prevent="pickDot(c, k, d)"
                @keydown.space.prevent="pickDot(c, k, d)"
              >
                <circle :cx="d.x" :cy="d.y" :r="DOT_HIT" class="fill-transparent" />
                <template v-if="isChosen(d.key)">
                  <circle
                    :cx="d.x"
                    :cy="d.y"
                    :r="d.r + 7"
                    fill="none"
                    class="stroke-text/15"
                    stroke-width="5"
                  />
                  <circle
                    :cx="d.x"
                    :cy="d.y"
                    :r="d.r + 4"
                    fill="none"
                    class="stroke-text"
                    stroke-width="2"
                    data-testid="vitals-ring"
                  />
                </template>
                <circle
                  :cx="d.x"
                  :cy="d.y"
                  :r="d.r + 4"
                  fill="none"
                  stroke-width="2"
                  class="stroke-primary opacity-0 group-focus-visible:opacity-100"
                />
                <circle
                  :cx="d.x"
                  :cy="d.y"
                  :r="d.r"
                  :class="[
                    d.subject
                      ? idle.has(d.key)
                        ? 'fill-text-subtle'
                        : 'fill-ok'
                      : 'fill-surface-1 stroke-ok',
                    motion && !isChosen(d.key) && 'vt-float',
                  ]"
                  :stroke-width="d.subject ? undefined : 1.25"
                  :style="motion ? { animationDelay: floatDelay(ci, di) } : undefined"
                />
              </g>
            </template>
          </template>

          <!-- The named circles: a click selects any of them; "N more" opens the list. -->
          <template v-for="(k, ki) in c.categories" :key="`things-${k.key}`">
            <template v-for="(th, ti) in k.things" :key="th.key">
              <RouterLink v-if="th.more" v-slot="{ href, navigate }" custom :to="k.row.list">
                <a
                  :href="href"
                  class="group outline-none"
                  :tabindex="example ? -1 : undefined"
                  :aria-label="thingLabel(th)"
                  :data-x="th.circle.x"
                  :data-y="th.circle.y"
                  :data-tip="`t|${ci}|${ki}|${ti}`"
                  :style="story ? { opacity: dimOf(c.id, null) } : undefined"
                  data-testid="vitals-more"
                  @click="example ? $event.preventDefault() : navigate($event)"
                >
                  <circle
                    :cx="th.circle.x"
                    :cy="th.circle.y"
                    :r="th.circle.r + 4"
                    fill="none"
                    stroke-width="2"
                    class="stroke-primary opacity-0 group-focus-visible:opacity-100"
                  />
                  <circle
                    :cx="th.circle.x"
                    :cy="th.circle.y"
                    :r="th.circle.r"
                    :class="['fill-surface-2', MORE_STROKE[th.status]]"
                    stroke-width="1.25"
                    stroke-dasharray="3 3"
                  />
                  <Ellipsis
                    :x="th.circle.x - 7"
                    :y="th.circle.y - 7"
                    :size="14"
                    class="text-text-muted"
                    aria-hidden="true"
                  />
                  <text
                    :x="th.label.at.x"
                    :y="th.label.at.y"
                    :text-anchor="th.label.anchor"
                    :font-size="th.label.size"
                    class="vt-halo fill-text-muted font-mono"
                  >
                    {{ th.label.text }}
                  </text>
                </a>
              </RouterLink>
              <g
                v-else-if="th.status === 'healthy' && th.subject"
                role="button"
                class="group cursor-pointer outline-none"
                :tabindex="example ? -1 : 0"
                :aria-label="thingLabel(th)"
                :aria-pressed="isChosen(keyOf(th))"
                :data-x="th.circle.x"
                :data-y="th.circle.y"
                :data-tip="`t|${ci}|${ki}|${ti}`"
                :data-selected="isChosen(keyOf(th)) || undefined"
                :class="story && 'vt-fade'"
                :style="story ? { opacity: dimOf(c.id, th.key) } : undefined"
                data-testid="vitals-healthy"
                @click="selectThing(th)"
                @keydown.enter.prevent="selectThing(th)"
                @keydown.space.prevent="selectThing(th)"
              >
                <template v-if="isChosen(keyOf(th))">
                  <circle
                    :cx="th.circle.x"
                    :cy="th.circle.y"
                    :r="th.circle.r + 7"
                    fill="none"
                    class="stroke-text/15"
                    stroke-width="5"
                  />
                  <circle
                    :cx="th.circle.x"
                    :cy="th.circle.y"
                    :r="th.circle.r + 4"
                    fill="none"
                    class="stroke-text"
                    stroke-width="2"
                    data-testid="vitals-ring"
                  />
                </template>
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r + 4"
                  fill="none"
                  stroke-width="2"
                  class="stroke-primary opacity-0 group-focus-visible:opacity-100"
                />
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r"
                  :class="
                    idle.has(keyOf(th) ?? '')
                      ? 'fill-text-subtle/20 stroke-text-subtle'
                      : 'fill-ok/20 stroke-ok'
                  "
                  stroke-width="1.25"
                />
                <text
                  :x="th.label.at.x"
                  :y="th.label.at.y"
                  :text-anchor="th.label.anchor"
                  :font-size="th.label.size"
                  :class="[
                    'vt-halo font-mono',
                    isChosen(keyOf(th)) ? 'fill-text font-semibold' : 'fill-text-muted',
                  ]"
                >
                  {{ th.label.text }}
                </text>
              </g>
              <g
                v-else
                role="button"
                class="group cursor-pointer outline-none"
                :tabindex="example ? -1 : 0"
                :aria-label="thingLabel(th)"
                :aria-pressed="th.problemId === selected"
                :data-x="th.circle.x"
                :data-y="th.circle.y"
                :data-status="statusOf(th)"
                :data-selected="th.problemId === selected || undefined"
                :data-tip="`t|${ci}|${ki}|${ti}`"
                :class="story && 'vt-fade'"
                :style="story ? { opacity: dimOf(c.id, th.key) } : undefined"
                data-testid="vitals-thing"
                @click="selectThing(th)"
                @keydown.enter.prevent="selectThing(th)"
                @keydown.space.prevent="selectThing(th)"
              >
                <circle
                  v-if="th.problemId === selected"
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r + 9"
                  fill="none"
                  :class="['stroke-text/15', story && 'opacity-0']"
                  stroke-width="5"
                  data-testid="vitals-ring"
                />
                <circle
                  v-if="motion && !story && statusOf(th) === 'critical'"
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r"
                  class="vt-pulse fill-critical/50"
                  data-testid="vitals-pulse"
                />
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r + 6"
                  fill="none"
                  stroke-width="2"
                  class="stroke-primary opacity-0 group-focus-visible:opacity-100"
                />
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r + 3"
                  :class="statusOf(th) === 'critical' ? 'fill-critical/20' : 'fill-warning/15'"
                />
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r"
                  :class="['fill-surface-1', stroke(statusOf(th))]"
                  :stroke-width="th.problemId === selected ? 2.5 : 1.5"
                />
                <component
                  :is="THING_ICON[statusOf(th)]"
                  :x="th.circle.x - 8"
                  :y="th.circle.y - 8"
                  :size="16"
                  :stroke-width="1.8"
                  :class="THING_TEXT[statusOf(th)]"
                  aria-hidden="true"
                />
                <text
                  :x="th.label.at.x"
                  :y="th.label.at.y"
                  :text-anchor="th.label.anchor"
                  :font-size="th.label.size"
                  :class="[
                    'vt-halo fill-text font-mono',
                    th.problemId === selected ? 'font-semibold' : '',
                  ]"
                >
                  {{ th.label.text }}
                </text>
              </g>
            </template>
          </template>

          <!-- Where the cause starts: a ring round the thing the map names, or its own mark. -->
          <template v-if="cause && cause.cell === c.id">
            <circle
              v-if="cause.named"
              :cx="cause.named.circle.x"
              :cy="cause.named.circle.y"
              :r="cause.named.circle.r + 6"
              fill="none"
              class="stroke-cause-root"
              stroke-width="1.5"
              stroke-dasharray="3 3"
              aria-hidden="true"
              :style="story ? { opacity: 0.3 } : undefined"
              data-testid="vitals-start-ring"
            />
            <RouterLink
              v-if="cause.mark && cause.link"
              v-slot="{ href, navigate }"
              custom
              :to="cause.link"
            >
              <a
                :href="href"
                class="group outline-none"
                :aria-label="$t('vitals.cause.startLabel', { name: cause.name })"
                :data-x="cause.mark.circle.x"
                :data-y="cause.mark.circle.y"
                :style="story ? { opacity: 0.3 } : undefined"
                data-testid="vitals-start"
                @click="navigate"
              >
                <circle
                  :cx="cause.mark.circle.x"
                  :cy="cause.mark.circle.y"
                  :r="cause.mark.circle.r + 4"
                  fill="none"
                  stroke-width="2"
                  class="stroke-primary opacity-0 group-focus-visible:opacity-100"
                />
                <circle
                  :cx="cause.mark.circle.x"
                  :cy="cause.mark.circle.y"
                  :r="cause.mark.circle.r"
                  class="fill-cause-root"
                />
                <component
                  :is="cause.icon"
                  :x="cause.mark.circle.x - 8"
                  :y="cause.mark.circle.y - 8"
                  :size="16"
                  :stroke-width="2"
                  class="text-on-cause-root"
                  aria-hidden="true"
                />
                <text
                  :x="cause.mark.name.at.x"
                  :y="cause.mark.name.at.y"
                  :text-anchor="cause.mark.name.anchor"
                  :font-size="cause.mark.name.size"
                  class="vt-halo fill-text font-mono font-semibold"
                >
                  {{ cause.mark.name.text }}
                </text>
                <text
                  :x="cause.mark.caption.at.x"
                  :y="cause.mark.caption.at.y"
                  :text-anchor="cause.mark.caption.anchor"
                  :font-size="cause.mark.caption.size"
                  class="vt-halo fill-text-muted font-sans"
                >
                  {{ cause.mark.caption.text }}
                </text>
              </a>
            </RouterLink>
            <g
              aria-hidden="true"
              :style="story ? { opacity: 0.3 } : undefined"
              data-testid="vitals-because-word"
            >
              <rect
                :x="cause.line.label.box.x"
                :y="cause.line.label.box.y"
                :width="cause.line.label.box.w"
                :height="cause.line.label.box.h"
                rx="4"
                class="fill-surface-1"
              />
              <text
                :x="cause.line.label.at.x"
                :y="cause.line.label.at.y"
                text-anchor="middle"
                :font-size="cause.line.label.size"
                letter-spacing="0.08em"
                class="fill-cause-root font-sans font-semibold"
              >
                {{ cause.line.label.text }}
              </text>
            </g>
          </template>
        </g>

        <!-- The replay's story (1.17.0): its spread curves, then its numbered rings and the label
             over where it started, drawn over the map; nothing under them moves. -->
        <g
          v-if="story"
          class="pointer-events-none"
          aria-hidden="true"
          :data-step="story.step + 1"
          data-testid="vitals-story"
        >
          <path
            v-for="e in spreadEdges"
            :key="e.key"
            :d="e.d"
            fill="none"
            stroke-width="2"
            stroke-dasharray="6 4"
            stroke-linecap="round"
            :class="[
              'vt-stroke',
              e.on ? 'stroke-critical' : 'stroke-border-strong',
              e.on && motion && 'vt-spread',
            ]"
            :data-on="e.on || undefined"
            data-testid="vitals-spread"
          />
          <g
            v-for="m in markViews"
            :key="m.n"
            class="vt-fade"
            :style="{ opacity: m.opacity }"
            :data-n="m.n"
            :data-state="m.state"
            data-testid="vitals-story-mark"
          >
            <circle
              v-if="m.pulse && motion"
              :cx="m.circle.x"
              :cy="m.circle.y"
              :r="m.r"
              class="vt-pulse fill-critical/50"
              data-testid="vitals-story-pulse"
            />
            <circle
              :cx="m.circle.x"
              :cy="m.circle.y"
              :r="m.r"
              :class="['vt-stroke fill-surface-1', MARK_RING[m.state]]"
              stroke-width="2"
            />
            <text
              :x="m.circle.x"
              :y="m.circle.y + 4.5"
              text-anchor="middle"
              font-size="13"
              :class="['font-sans font-bold', MARK_TEXT[m.state]]"
            >
              {{ m.n }}
            </text>
            <g v-if="m.tag" data-testid="vitals-story-tag">
              <rect
                :x="m.circle.x - m.tagW / 2"
                :y="m.circle.y - m.r - 26"
                :width="m.tagW"
                height="17"
                rx="4"
                class="fill-text"
              />
              <text
                :x="m.circle.x"
                :y="m.circle.y - m.r - 13.5"
                text-anchor="middle"
                font-size="11"
                letter-spacing="0.04em"
                class="fill-bg font-sans font-semibold uppercase"
              >
                {{ m.tag }}
              </text>
            </g>
          </g>
        </g>

        <!-- The root: everything you run. It fits the map. -->
        <g
          role="button"
          class="vt-fade group cursor-pointer outline-none"
          :style="veiled.has(ROOT) ? { opacity: 0 } : undefined"
          :data-veiled="veiled.has(ROOT) || undefined"
          :tabindex="example ? -1 : 0"
          :aria-label="$t('vitals.root.label', { places: placesText, problems: problemsText })"
          :data-x="layout.root.circle.x"
          :data-y="layout.root.circle.y"
          data-tip="r"
          data-testid="vitals-root"
          @click="refit"
          @keydown.enter.prevent="refit"
          @keydown.space.prevent="refit"
        >
          <circle
            :cx="layout.root.circle.x"
            :cy="layout.root.circle.y"
            :r="layout.root.circle.r + 5"
            fill="none"
            stroke-width="2"
            class="stroke-primary opacity-0 group-focus-visible:opacity-100"
          />
          <circle
            :cx="layout.root.circle.x"
            :cy="layout.root.circle.y"
            :r="layout.root.circle.r"
            class="fill-primary"
          />
          <LayoutGrid
            :x="layout.root.circle.x - 12"
            :y="layout.root.circle.y - 12"
            :size="24"
            :stroke-width="2"
            class="text-on-primary"
            aria-hidden="true"
          />
          <text
            :x="layout.root.title.at.x"
            :y="layout.root.title.at.y"
            :font-size="layout.root.title.size"
            class="vt-halo fill-text font-sans font-semibold"
          >
            {{ layout.root.title.text }}
          </text>
          <text
            :x="layout.root.sub.at.x"
            :y="layout.root.sub.at.y"
            :font-size="layout.root.sub.size"
            class="vt-halo fill-text-muted font-sans"
          >
            {{ rootSubText }}
          </text>
        </g>

        <!-- Where a move to a selection ended: one ring out of the node, then gone. -->
        <circle
          v-if="arrived"
          :key="`arrive-${arrived.n}`"
          :cx="arrived.c.x"
          :cy="arrived.c.y"
          :r="arrived.c.r + 4"
          fill="none"
          stroke-width="3"
          :class="[
            'pointer-events-none',
            still ? 'vt-arrive-still' : 'vt-arrive',
            arrived.status === 'warning' ? 'stroke-warning' : 'stroke-critical',
          ]"
          aria-hidden="true"
          data-testid="vitals-arrive"
          @animationend="arrived = null"
        />
      </g>
    </svg>
    <!-- The map reached by the keyboard: the design's green ring, inside the panel's corners.
         A click focuses it too, with no ring (the browser's own outline is off). -->
    <div
      aria-hidden="true"
      :class="[
        'pointer-events-none absolute inset-0 z-[5] hidden ring-2 ring-primary ring-inset peer-focus-visible:block',
        full ? 'rounded-none' : 'rounded-[13px]',
      ]"
      data-testid="vitals-focus-ring"
    />

    <!-- In full screen, the page's own controls: top left, kept clear like the buttons. -->
    <div
      v-if="full && $slots.tools"
      ref="toolsEl"
      class="absolute top-3 left-3 z-10"
      data-layout-exempt="none"
      data-testid="vitals-tools"
    >
      <slot name="tools" />
    </div>

    <!-- Zoom: in, out, fit; pinned to the panel, on a solid bar the fit keeps the map clear of. -->
    <div
      v-if="!example"
      ref="zoomEl"
      class="absolute top-3 right-3 z-10 flex gap-1 rounded-[10px] border border-border bg-surface-2 p-1 shadow-md"
      data-layout-exempt="none"
      data-testid="vitals-zoom"
    >
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control bg-surface-1 text-text hover:bg-surface-3 max-lg:size-11"
        :aria-label="$t('vitals.controls.zoomIn')"
        :title="$t('vitals.controls.zoomIn')"
        data-testid="vitals-zoom-in"
        @click="zoomBy(1.4)"
      >
        <Plus class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control bg-surface-1 text-text hover:bg-surface-3 max-lg:size-11"
        :aria-label="$t('vitals.controls.zoomOut')"
        :title="$t('vitals.controls.zoomOut')"
        data-testid="vitals-zoom-out"
        @click="zoomBy(1 / 1.4)"
      >
        <Minus class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control bg-surface-1 text-text hover:bg-surface-3 max-lg:size-11"
        :aria-label="$t('vitals.controls.fit')"
        :title="$t('vitals.controls.fit')"
        data-testid="vitals-fit"
        @click="refit"
      >
        <Maximize class="size-4" aria-hidden="true" />
      </button>
      <button
        ref="fullBtn"
        type="button"
        class="grid size-10 place-items-center rounded-control bg-surface-1 text-text hover:bg-surface-3 max-lg:size-11"
        :aria-label="full ? $t('vitals.controls.exitFull') : $t('vitals.controls.full')"
        :title="full ? $t('vitals.controls.exitFull') : $t('vitals.controls.full')"
        :aria-pressed="!!full"
        data-testid="vitals-full"
        @click="emit('fullscreen')"
      >
        <component :is="full ? Shrink : Expand" class="size-4" aria-hidden="true" />
      </button>
    </div>

    <!-- The legend. In the replay it keeps its place unseen (opacity, not visibility: the
         invisible + absolute guard; it stays inside the panel, where it is when shown). -->
    <ul
      ref="legendEl"
      :class="[
        'absolute right-4 bottom-3 z-10 flex gap-4 rounded-control bg-surface-1 px-2 py-1 text-12 text-text-muted max-md:hidden',
        story && 'pointer-events-none opacity-0',
      ]"
      :aria-hidden="story ? 'true' : undefined"
      data-testid="vitals-legend"
    >
      <li class="flex items-center gap-1.5">
        <OctagonAlert class="size-3.5 text-critical-text" aria-hidden="true" />{{
          $t('vitals.legend.critical')
        }}
      </li>
      <li class="flex items-center gap-1.5">
        <TriangleAlert class="size-3.5 text-warning-text" aria-hidden="true" />{{
          $t('vitals.legend.warning')
        }}
      </li>
      <li class="flex items-center gap-1.5">
        <span class="size-2 rounded-full bg-ok" aria-hidden="true" />{{
          $t('vitals.legend.healthy')
        }}
      </li>
    </ul>

    <!-- The tooltip: at the pointer (or the focused circle), inside the panel, never in the way. -->
    <div
      v-if="tip"
      ref="tipEl"
      role="tooltip"
      class="pointer-events-none absolute z-20 flex w-max max-w-[260px] flex-col gap-1 rounded-[10px] border border-border bg-surface-2 px-3 py-2.5 shadow-lg"
      :style="tipStyle"
      data-testid="vitals-tip"
    >
      <span
        :class="['truncate text-13 font-semibold text-text', tip.mono ? 'font-mono' : 'font-sans']"
        data-testid="vitals-tip-name"
        >{{ tip.name }}</span
      >
      <span class="flex min-w-0 items-center gap-1.5 text-12 text-text-muted">
        <component
          :is="TIP_ICON[tip.status]"
          v-if="tip.status"
          :class="['size-3.5 shrink-0', TIP_TEXT[tip.status]]"
          aria-hidden="true"
        />
        <span class="truncate">{{ tip.what }}</span>
      </span>
      <span v-if="tip.line" class="text-12 text-text" data-testid="vitals-tip-line">{{
        tip.line
      }}</span>
      <span class="mt-0.5 text-12 text-text-muted">{{ tip.hint }}</span>
    </div>

    <!-- The card, the page's: pinned over the bottom-left corner; it lights up briefly when it
         changes to another thing. -->
    <!-- In the replay it keeps its place unseen, so the map's room for it never changes:
         opacity and inert, not visibility (the invisible + absolute guard). -->
    <div
      v-if="cardOver && $slots.card"
      ref="cardEl"
      :key="`card-${flash}`"
      :class="[
        'absolute bottom-4 left-4 z-10 w-[min(460px,calc(100%-2rem))]',
        flash && 'vt-flash',
        story && 'pointer-events-none opacity-0',
      ]"
      :data-flash="flash || undefined"
      :inert="story ? true : undefined"
      :aria-hidden="story ? 'true' : undefined"
      data-layout-exempt="none"
    >
      <slot name="card" />
    </div>
    <!-- The replay's two boxes, over the band the live map keeps clear. -->
    <div
      v-if="cardOver && story && $slots.replay"
      class="absolute inset-x-4 bottom-4 z-10 flex items-stretch gap-3"
      :style="{ height: `${BAND_H}px` }"
      data-layout-exempt="none"
      data-testid="vitals-replay"
    >
      <slot name="replay" :folded="false" />
    </div>
  </div>
  <!-- Narrow: under the map; in the replay the step box and one line in its place. -->
  <div v-if="!cardOver && story && $slots.replay" class="p-4 pt-0" data-testid="vitals-replay">
    <slot name="replay" :folded="true" />
  </div>
  <div v-else-if="!cardOver && $slots.card" class="p-4 pt-0">
    <slot name="card" />
  </div>
</template>

<style scoped>
/* Labels stay legible over the lines under them: a halo in the map's own colour. */
.vt-halo {
  paint-order: stroke;
  stroke: var(--color-surface-1);
  stroke-width: 4px;
  stroke-linejoin: round;
}

/* A membrane's fill: its tone over the map's surface, opaque. */
.vt-cell-critical {
  fill: color-mix(in srgb, var(--color-critical) 5%, var(--color-surface-1));
}
.vt-cell-warning {
  fill: color-mix(in srgb, var(--color-warning) 5%, var(--color-surface-1));
}
.vt-cell-ok {
  fill: color-mix(in srgb, var(--color-ok) 4%, var(--color-surface-1));
}

/* The motion (the design cell-map's): only transforms, opacity and dash offsets, so a frame
   repaints the SVG without laying anything out. */
.vt-float {
  animation: vt-float 4s ease-in-out infinite;
}
.vt-pulse {
  transform-box: fill-box;
  transform-origin: center;
  animation: vt-pulse 2.2s ease-out infinite;
}
.vt-flow {
  animation: vt-flow 1.1s linear infinite;
}
/* The inner dashed ring turns slowly, the other way round from the light on the paths. */
.vt-drift {
  transform-box: fill-box;
  transform-origin: center;
  animation: vt-drift 140s linear infinite;
}
/* A heartbeat: from the nucleus out to the membrane, fading, once (--vt-from: the nucleus's
   share of its radius). */
.vt-ripple {
  transform-box: fill-box;
  transform-origin: center;
  opacity: 0;
  animation: vt-ripple 0.9s ease-out both;
}
.vt-paused .vt-float,
.vt-paused .vt-pulse,
.vt-paused .vt-flow,
.vt-paused .vt-drift,
.vt-paused .vt-ripple {
  animation-play-state: paused;
}
@keyframes vt-drift {
  to {
    transform: rotate(-360deg);
  }
}
@keyframes vt-ripple {
  from {
    transform: scale(var(--vt-from, 0.15));
    opacity: 0;
  }
  15% {
    opacity: 1;
  }
  to {
    transform: scale(1);
    opacity: 0;
  }
}
/* Where a move to a selection ended: a ring out of the node, once (1.15.3). Under
   prefers-reduced-motion it only fades where it is. */
.vt-arrive {
  transform-box: fill-box;
  transform-origin: center;
  animation: vt-arrive 0.8s ease-out both;
}
.vt-arrive-still {
  animation: vt-arrive-still 0.9s ease-out both;
}
@keyframes vt-arrive {
  from {
    transform: scale(1);
    opacity: 0.95;
  }
  to {
    transform: scale(2.4);
    opacity: 0;
  }
}
@keyframes vt-arrive-still {
  from {
    opacity: 0.95;
  }
  to {
    opacity: 0;
  }
}
/* The card lights up as it changes to another thing. */
.vt-flash::after {
  content: '';
  position: absolute;
  inset: -3px;
  border: 2px solid var(--color-text-muted);
  border-radius: 14px;
  pointer-events: none;
  opacity: 0;
  animation: vt-flash 0.9s ease-out;
}
@keyframes vt-flash {
  from {
    opacity: 0.9;
  }
  to {
    opacity: 0;
  }
}
@keyframes vt-float {
  50% {
    transform: translate(2px, -4px);
  }
}
/* From the circle out by 18 px (15 × 2.2 = 33), fading. */
@keyframes vt-pulse {
  from {
    transform: scale(1);
    opacity: 1;
  }
  to {
    transform: scale(2.2);
    opacity: 0;
  }
}
@keyframes vt-flow {
  to {
    stroke-dashoffset: -18;
  }
}
/* The replay: colours and opacity ease between steps; the spread's dashes move (1.17.0). */
.vt-fade {
  transition: opacity 0.5s ease;
}
.vt-stroke {
  transition: stroke 0.5s ease;
}
.vt-spread {
  animation: vt-spread 1s linear infinite;
}
.vt-paused .vt-spread {
  animation-play-state: paused;
}
@keyframes vt-spread {
  to {
    stroke-dashoffset: -20;
  }
}
@media (prefers-reduced-motion: reduce) {
  .vt-float,
  .vt-pulse,
  .vt-flow,
  .vt-drift,
  .vt-ripple,
  .vt-spread {
    animation: none;
  }
  .vt-fade,
  .vt-stroke {
    transition: none;
  }
}
</style>
