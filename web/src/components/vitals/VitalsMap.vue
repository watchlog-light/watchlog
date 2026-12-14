<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  Box,
  Check,
  Clock,
  Cog,
  Cpu,
  Ellipsis,
  Hexagon,
  LayoutGrid,
  Layers,
  Lock,
  Maximize,
  Minus,
  OctagonAlert,
  Plus,
  Server,
  TriangleAlert,
  Wifi,
} from '@lucide/vue';
import type { AllClusters, AllClustersRow } from '@watchlog/api-types';
import { select, type Selection } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomBehavior } from 'd3-zoom';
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
import { subjectLink, type RowKey } from '@/lib/all-clusters-board';
import { stepIcon } from '@/lib/cause-chain';
import { isStart, startSubject, type CauseStart } from '@/lib/vitals-cause';
import { cellStatusAt, REPLAY_PREFIX, type ReplayFrame } from '@/lib/vitals-replay';
import {
  becauseLine,
  fitAvoiding,
  layoutVitals,
  mapHeight,
  mapHeightBeside,
  membraneShapes,
  placeStart,
  rootLinkEnd,
  type Box as LayoutBox,
  type Category,
  type Cell,
  type Thing,
} from '@/lib/vitals-layout';

// Vitals' map (1.14.0, the design cell-map): a root for everything the org runs, one cell per
// cluster or fleet, each thing that has a problem as a named circle and the healthy ones as
// dots. The layout is computed (vitals-layout.ts); this draws it and moves it: wheel and the
// buttons zoom, dragging pans, and so do the keys (+, −, 0, the arrows) on the focused map.
// Every circle is a link or a button with a name and its state. A problem's circle selects it:
// its path from the nucleus is drawn solid, and the page's card shows it.
// It moves (step 2): membranes morph slowly, healthy dots float, critical circles pulse, light
// runs along the selected path and the dashed "because" line runs from the selected problem to
// where its cause starts. Nothing moves under prefers-reduced-motion or in the example, and it
// all pauses while the tab is hidden or the map is scrolled out of view.
// The replay (step 3) gives it the day's data, laid out once, and a frame: each named thing's
// state at the moment shown (a thing with no alert open then is quiet), each cell's words and
// tone then. The count badges are today's, so they are not drawn then.
const props = defineProps<{
  data: AllClusters;
  /** The selected problem's id (the card's). */
  selected: string | null;
  /** Where the selected problem's probable cause starts, as the map draws it. */
  start?: CauseStart | null;
  everything?: boolean;
  /** The example under the upgrade card: drawn, never moved or opened. */
  example?: boolean;
  /** The replay's moment: what each named thing and cell was then. */
  frame?: ReplayFrame | null;
  /** The cells' order, by id: the replay keeps today's, so they stay where they were. */
  order?: string[];
}>();
const emit = defineEmits<{ select: [problemId: string] }>();
const { t } = useI18n();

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
/** The problems open now, or at the replay's moment (the layout keeps room for the day's). */
const problemsShown = computed(() =>
  props.frame
    ? t('vitals.replay.problems', { n: props.frame.open }, props.frame.open)
    : problemsText.value,
);
function cellSub(c: AllClustersRow): string | null {
  if (c.status === 'waiting') return t('vitals.cell.waiting');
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
    { everything: props.everything, order: props.order },
  ),
);
const clusterOf = (id: string) => props.data.clusters.find((c) => c.id === id)!;

// --- The replay's moment ------------------------------------------------------------------------
type Shown = Thing['status'] | 'quiet';
/** A named thing's state as shown: in the replay, its alerts' at that moment. */
const statusOf = (th: Thing): Shown =>
  !props.frame || !th.problemId?.startsWith(REPLAY_PREFIX)
    ? th.status
    : (props.frame.status[th.problemId] ?? 'quiet');
/** A cell's state as shown. */
const cellStatus = (c: Cell): AllClustersRow['status'] =>
  props.frame ? cellStatusAt(c, props.frame.cells[c.id]) : c.status;
/** The words under a nucleus as shown. */
function subText(c: Cell): string | null {
  if (!props.frame) return c.sub?.text ?? null;
  const problems = props.frame.cells[c.id] ?? { critical: 0, warning: 0 };
  return cellSub({ ...clusterOf(c.id), status: cellStatus(c), problems });
}
const rootSubText = computed(() =>
  props.frame
    ? `${placesText.value} · ${hostsText.value} · ${problemsShown.value}`
    : layout.value.root.sub.text,
);

// --- Size, zoom and pan ---------------------------------------------------------------------
const wrap = ref<HTMLDivElement | null>(null);
const svgEl = ref<SVGSVGElement | null>(null);
const width = ref(1100);
/** Wide enough for the card over the map's bottom-left corner; else it goes under the map. */
const CARD_OVER = 760;
const cardOver = computed(() => width.value >= CARD_OVER);
const cardEl = ref<HTMLDivElement | null>(null);
const card = ref({ w: 0, h: 0 });
/**
 * The room kept for the card: the tallest card shown at this width. The map's height and its
 * fit follow it, not the card of the moment, so moving from one problem to the next never
 * moves the cells or the page under them.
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
 * With the card over it, the map fills the first screen, and grows only while the card would
 * cover a cell (mapHeightBeside); under the card's width, its height follows its shape.
 */
const height = computed(() =>
  cardOver.value && room.value.h && fill.value && !props.example
    ? mapHeightBeside(layout.value, width.value, fill.value, room.value)
    : mapHeight(layout.value.bounds, width.value, Math.min(560, Math.round(width.value * 0.8))) +
      (cardOver.value && room.value.h ? 80 : 0),
);
const tf = ref({ k: 1, x: 0, y: 0 });
const transform = computed(() => `translate(${tf.value.x},${tf.value.y}) scale(${tf.value.k})`);
const behaviour = shallowRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
/** Moved by hand: a resize or a refresh no longer refits it. */
let moved = false;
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
/** Each membrane's two shapes, which it morphs between. */
const shapes = computed(
  () => new Map(layout.value.cells.map((c) => [c.id, membraneShapes(c)] as const)),
);
/** The morph's period: a little different from one cell to the next. */
const morphDur = (i: number) => `${26 + (i % 3) * 4}s`;
/** Each healthy dot floats out of step with its neighbours. */
const floatDelay = (i: number, j: number) => `-${((i * 0.83 + j * 0.37) % 4).toFixed(2)}s`;

const duration = () => (still.value ? 0 : 250);
type Svg = Selection<SVGSVGElement, unknown, null, undefined>;
/**
 * The selection as an animated one. d3-zoom loads d3-transition, which adds `transition()` to
 * every selection; its types are a separate package, so the shape is named here.
 */
const animated = (s: Svg): Svg =>
  (s as unknown as { transition(): { duration(ms: number): Svg } })
    .transition()
    .duration(duration());

function apply(next: { k: number; x: number; y: number }, animate = false) {
  const z = behaviour.value;
  const t2 = zoomIdentity.translate(next.x, next.y).scale(next.k);
  if (!z || !svgEl.value) {
    tf.value = next;
    return;
  }
  const s = select(svgEl.value);
  if (animate && duration()) animated(s).call(z.transform, t2);
  else s.call(z.transform, t2);
}
/** The zoom that shows the whole map, nothing under the card over its bottom-left corner. */
function fitted() {
  const c = room.value;
  const cover =
    cardOver.value && c.h ? { x: 16, y: height.value - 16 - c.h, w: c.w, h: c.h } : null;
  return fitAvoiding(layout.value, width.value, height.value, cover);
}
function fit(animate = false) {
  apply(fitted(), animate);
}
function zoomBy(f: number) {
  moved = true;
  const z = behaviour.value;
  if (!z || !svgEl.value) return;
  const s = select(svgEl.value);
  if (duration()) animated(s).call(z.scaleBy, f);
  else s.call(z.scaleBy, f);
}
function panBy(dx: number, dy: number) {
  moved = true;
  const z = behaviour.value;
  if (z && svgEl.value) select(svgEl.value).call(z.translateBy, dx / tf.value.k, dy / tf.value.k);
}
function refit() {
  moved = false;
  fit(true);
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
/** A point of the map brought to the middle of the view when it is outside it. */
function reveal(px: number, py: number) {
  const x = px * tf.value.k + tf.value.x;
  const y = py * tf.value.k + tf.value.y;
  const m = 48;
  if (x >= m && x <= width.value - m && y >= m && y <= height.value - m) return;
  moved = true;
  apply(
    { ...tf.value, x: tf.value.x + width.value / 2 - x, y: tf.value.y + height.value / 2 - y },
    true,
  );
}
/** A circle reached by Tab is brought into view when it is outside it. */
function onFocusIn(e: FocusEvent) {
  const el = (e.target as Element | null)?.closest?.('[data-x]');
  if (el) reveal(Number(el.getAttribute('data-x')), Number(el.getAttribute('data-y')));
}

let observer: ResizeObserver | null = null;
let seen: IntersectionObserver | null = null;
onMounted(() => {
  reducedQuery?.addEventListener?.('change', onStill);
  document.addEventListener('visibilitychange', onVisibility);
  if (wrap.value && typeof IntersectionObserver !== 'undefined') {
    seen = new IntersectionObserver(([e]) => (offscreen.value = !e?.isIntersecting));
    seen.observe(wrap.value);
  }
  if (wrap.value) width.value = wrap.value.clientWidth || width.value;
  measureFill();
  window.addEventListener('resize', measureFill);
  if (svgEl.value && !props.example) {
    const z = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.15, 4])
      .on('zoom', (e) => {
        tf.value = { k: e.transform.k, x: e.transform.x, y: e.transform.y };
        if (e.sourceEvent) moved = true;
      });
    select(svgEl.value).call(z);
    behaviour.value = z;
  }
  fit();
  observer = new ResizeObserver(() => {
    const w = wrap.value?.clientWidth ?? 0;
    const cw = cardEl.value?.offsetWidth ?? 0;
    const ch = cardEl.value?.offsetHeight ?? 0;
    const wide = !!w && Math.abs(w - width.value) > 1;
    if (cw !== card.value.w || ch !== card.value.h) card.value = { w: cw, h: ch };
    // A new width starts over; otherwise the room only grows with a taller card.
    const least = window.innerHeight < SHORT ? CARD_ROOM_SHORT : CARD_ROOM;
    const tall = ch ? Math.max(ch, least) : 0;
    const keep = wide || cw !== room.value.w ? tall : Math.max(room.value.h, tall);
    const grown = keep !== room.value.h || cw !== room.value.w;
    if (grown) room.value = { w: cw, h: keep };
    if (wide || grown) {
      if (w) width.value = w;
      if (!moved) void nextTick(() => fit());
    }
  });
  if (wrap.value) observer.observe(wrap.value);
  watch(
    cardEl,
    (el, old) => {
      if (old) observer?.unobserve(old);
      if (el) observer?.observe(el);
    },
    { immediate: true },
  );
});
onBeforeUnmount(() => {
  reducedQuery?.removeEventListener?.('change', onStill);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('resize', measureFill);
  seen?.disconnect();
  observer?.disconnect();
  if (svgEl.value) select(svgEl.value).on('.zoom', null);
});
// New data (the minute's refresh) keeps a map moved by hand where it is; so does a new height.
watch(
  () => layout.value.bounds,
  () => {
    if (!moved) fit();
  },
);
watch(height, () => {
  if (!moved) void nextTick(() => fit());
});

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
// A problem selected by "Next problem" while the map was moved by hand comes into view.
watch(
  () => picked.value?.thing.key,
  () => {
    if (moved && picked.value) reveal(picked.value.thing.circle.x, picked.value.thing.circle.y);
  },
);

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

const stroke = (s: string) =>
  s === 'critical' ? 'stroke-critical' : s === 'quiet' ? 'stroke-ok' : 'stroke-warning';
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
  quiet: 'stroke-ok/30',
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
  const problems = props.frame
    ? k.things.filter((th) => statusOf(th) === 'critical' || statusOf(th) === 'warning').length
    : k.problems;
  return problems
    ? t('vitals.category.labelProblems', { name: words, n: k.total, m: problems }, problems)
    : t('vitals.category.label', { name: words, n: k.total });
}
function thingLabel(th: Thing): string {
  if (th.more) return t('vitals.thing.moreLabel', { n: th.more });
  if (props.frame && th.problemId?.startsWith(REPLAY_PREFIX)) {
    const shown = statusOf(th);
    return t('vitals.replay.thingLabel', {
      name: th.subject?.name ?? '',
      status: shown === 'quiet' ? t('vitals.replay.quiet') : t(`allClusters.status.${shown}`),
      problem: th.problem ?? '',
    });
  }
  return t('vitals.thing.label', {
    name: th.subject?.name ?? '',
    status: t(`allClusters.status.${th.status}`),
    problem: th.problem ?? '',
  });
}
function selectThing(th: Thing) {
  if (!props.example && th.problemId) emit('select', th.problemId);
}
const THING_ICON: Record<string, Component> = {
  critical: OctagonAlert,
  warning: TriangleAlert,
  quiet: Check,
};
const THING_TEXT: Record<string, string> = {
  critical: 'text-critical-text',
  warning: 'text-warning-text',
  quiet: 'text-ok-text',
};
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
    :class="['relative w-full overflow-hidden', paused && 'vt-paused']"
    data-layout-exempt="touch-target"
    :style="{ height: `${height}px` }"
    :data-motion="motion ? (paused ? 'paused' : 'on') : 'off'"
    data-testid="vitals-map"
  >
    <svg
      ref="svgEl"
      :width="width"
      :height="height"
      class="block cursor-grab touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary active:cursor-grabbing"
      :tabindex="example ? -1 : 0"
      role="group"
      :aria-label="$t('vitals.controls.map')"
      data-testid="vitals-svg"
      @keydown="onKey"
      @focusin="onFocusIn"
    >
      <g :transform="transform" data-testid="vitals-world">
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
            class="stroke-border-strong"
            stroke-width="1"
          />
        </g>
        <g
          v-for="(c, ci) in layout.cells"
          :key="c.id"
          :data-cell="c.name"
          data-testid="vitals-cell"
        >
          <!-- The membrane, morphing slowly between its two shapes. -->
          <path
            :d="shapes.get(c.id)![0]"
            :class="MEMBRANE[tone(cellStatus(c))]"
            stroke-width="1"
            aria-hidden="true"
            data-testid="vitals-membrane"
          >
            <animate
              v-if="motion"
              attributeName="d"
              :values="`${shapes.get(c.id)![0]};${shapes.get(c.id)![1]};${shapes.get(c.id)![0]}`"
              :dur="morphDur(ci)"
              repeatCount="indefinite"
              calcMode="spline"
              keyTimes="0;0.5;1"
              keySplines="0.42 0 0.58 1;0.42 0 0.58 1"
            />
          </path>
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
          <g v-if="cause && cause.cell === c.id" aria-hidden="true" data-testid="vitals-because">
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

          <!-- The categories, each with its count and its healthy dots: a link to its list. -->
          <RouterLink
            v-for="k in c.categories"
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
              data-testid="vitals-category"
              @click="example ? $event.preventDefault() : navigate($event)"
            >
              <circle
                v-for="(d, i) in k.dots"
                :key="i"
                :cx="d.x"
                :cy="d.y"
                :r="d.r"
                :class="['fill-ok', motion && 'vt-float']"
                :style="motion ? { animationDelay: floatDelay(ci, i) } : undefined"
                data-testid="vitals-dot"
              />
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
                v-if="!frame"
                :cx="k.badge.x"
                :cy="k.badge.y"
                :r="k.badge.r"
                class="fill-surface-3 stroke-border-strong"
                stroke-width="1"
              />
              <text
                v-if="!frame"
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

          <!-- The named circles: a problem selects itself; "N more" opens the list. -->
          <template v-for="k in c.categories" :key="`things-${k.key}`">
            <template v-for="th in k.things" :key="th.key">
              <RouterLink v-if="th.more" v-slot="{ href, navigate }" custom :to="k.row.list">
                <a
                  :href="href"
                  class="group outline-none"
                  :tabindex="example ? -1 : undefined"
                  :aria-label="thingLabel(th)"
                  :data-x="th.circle.x"
                  :data-y="th.circle.y"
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
              <RouterLink
                v-else-if="th.status === 'healthy' && th.subject"
                v-slot="{ href, navigate }"
                custom
                :to="subjectLink(th.subject)"
              >
                <a
                  :href="href"
                  class="group outline-none"
                  :tabindex="example ? -1 : undefined"
                  :aria-label="thingLabel(th)"
                  :data-x="th.circle.x"
                  :data-y="th.circle.y"
                  data-testid="vitals-healthy"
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
                    class="fill-ok/20 stroke-ok"
                    stroke-width="1.25"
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
                data-testid="vitals-thing"
                @click="selectThing(th)"
                @keydown.enter.prevent="selectThing(th)"
                @keydown.space.prevent="selectThing(th)"
              >
                <circle
                  v-if="motion && statusOf(th) === 'critical'"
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
                  v-if="statusOf(th) !== 'quiet'"
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r + 3"
                  :class="statusOf(th) === 'critical' ? 'fill-critical/20' : 'fill-warning/15'"
                />
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r"
                  :class="[
                    statusOf(th) === 'quiet' ? 'fill-ok/10' : 'fill-surface-1',
                    stroke(statusOf(th)),
                  ]"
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
            <g aria-hidden="true" data-testid="vitals-because-word">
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

        <!-- The root: everything you run. It fits the map. -->
        <g
          role="button"
          class="group cursor-pointer outline-none"
          :tabindex="example ? -1 : 0"
          :aria-label="$t('vitals.root.label', { places: placesText, problems: problemsShown })"
          :data-x="layout.root.circle.x"
          :data-y="layout.root.circle.y"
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
      </g>
    </svg>

    <!-- Zoom: in, out, fit. -->
    <div
      v-if="!example"
      class="absolute top-3 right-3 flex gap-1.5"
      data-layout-exempt="none"
      data-testid="vitals-zoom"
    >
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control border border-border bg-surface-1 text-text hover:bg-surface-2 max-lg:size-11"
        :aria-label="$t('vitals.controls.zoomIn')"
        :title="$t('vitals.controls.zoomIn')"
        data-testid="vitals-zoom-in"
        @click="zoomBy(1.4)"
      >
        <Plus class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control border border-border bg-surface-1 text-text hover:bg-surface-2 max-lg:size-11"
        :aria-label="$t('vitals.controls.zoomOut')"
        :title="$t('vitals.controls.zoomOut')"
        data-testid="vitals-zoom-out"
        @click="zoomBy(1 / 1.4)"
      >
        <Minus class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control border border-border bg-surface-1 text-text hover:bg-surface-2 max-lg:size-11"
        :aria-label="$t('vitals.controls.fit')"
        :title="$t('vitals.controls.fit')"
        data-testid="vitals-fit"
        @click="refit"
      >
        <Maximize class="size-4" aria-hidden="true" />
      </button>
    </div>

    <!-- The legend. -->
    <ul
      class="absolute right-4 bottom-3 flex gap-4 text-12 text-text-muted max-md:hidden"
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
      <li v-if="frame" class="flex items-center gap-1.5" data-testid="vitals-legend-quiet">
        <Check class="size-3.5 text-ok-text" aria-hidden="true" />{{ $t('vitals.legend.quiet') }}
      </li>
    </ul>

    <!-- The card, the page's: over the bottom-left corner. -->
    <div
      v-if="cardOver && $slots.card"
      ref="cardEl"
      class="absolute bottom-4 left-4 z-10 w-[min(460px,calc(100%-2rem))]"
      data-layout-exempt="none"
    >
      <slot name="card" />
    </div>
  </div>
  <!-- Narrow: under the map. -->
  <div v-if="!cardOver && $slots.card" class="p-4 pt-0">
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
.vt-paused .vt-float,
.vt-paused .vt-pulse,
.vt-paused .vt-flow {
  animation-play-state: paused;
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
@media (prefers-reduced-motion: reduce) {
  .vt-float,
  .vt-pulse,
  .vt-flow {
    animation: none;
  }
}
</style>
