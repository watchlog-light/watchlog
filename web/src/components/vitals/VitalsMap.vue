<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  Box,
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
import { subjectLink, type RowKey } from '@/lib/all-clusters-board';
import {
  fitAvoiding,
  layoutVitals,
  rootLinkEnd,
  mapHeight,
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
const props = defineProps<{
  data: AllClusters;
  /** The selected problem's id (the card's). */
  selected: string | null;
  everything?: boolean;
  /** The example under the upgrade card: drawn, never moved or opened. */
  example?: boolean;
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
const problemsText = computed(() =>
  t('vitals.root.problems', { n: props.data.totals.problems }, props.data.totals.problems),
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
      rootSub: `${placesText.value} · ${problemsText.value}`,
      cellSub,
      category: (name) => t(`allClusters.board.rows.${name}`),
      more: (n) => t('vitals.thing.more', { n }),
    },
    { everything: props.everything },
  ),
);
const clusterOf = (id: string) => props.data.clusters.find((c) => c.id === id)!;

// --- Size, zoom and pan ---------------------------------------------------------------------
const wrap = ref<HTMLDivElement | null>(null);
const svgEl = ref<SVGSVGElement | null>(null);
const width = ref(1100);
/** Wide enough for the card over the map's bottom-left corner; else it goes under the map. */
const CARD_OVER = 760;
const cardOver = computed(() => width.value >= CARD_OVER);
const cardEl = ref<HTMLDivElement | null>(null);
const card = ref({ w: 0, h: 0 });
const height = computed(
  () =>
    mapHeight(layout.value.bounds, width.value, Math.min(560, Math.round(width.value * 0.8))) +
    (cardOver.value && card.value.h ? 80 : 0),
);
const tf = ref({ k: 1, x: 0, y: 0 });
const transform = computed(() => `translate(${tf.value.x},${tf.value.y}) scale(${tf.value.k})`);
const behaviour = shallowRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
/** Moved by hand: a resize or a refresh no longer refits it. */
let moved = false;
const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const duration = () => (reduced() ? 0 : 250);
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
  const c = card.value;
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
/** A circle reached by Tab is brought into view when it is outside it. */
function onFocusIn(e: FocusEvent) {
  const el = (e.target as Element | null)?.closest?.('[data-x]');
  if (!el) return;
  const x = Number(el.getAttribute('data-x')) * tf.value.k + tf.value.x;
  const y = Number(el.getAttribute('data-y')) * tf.value.k + tf.value.y;
  const m = 48;
  if (x >= m && x <= width.value - m && y >= m && y <= height.value - m) return;
  moved = true;
  apply(
    { ...tf.value, x: tf.value.x + width.value / 2 - x, y: tf.value.y + height.value / 2 - y },
    true,
  );
}

let observer: ResizeObserver | null = null;
onMounted(() => {
  if (wrap.value) width.value = wrap.value.clientWidth || width.value;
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
    const sized = cw !== card.value.w || ch !== card.value.h;
    if (sized) card.value = { w: cw, h: ch };
    if ((w && Math.abs(w - width.value) > 1) || sized) {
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
  observer?.disconnect();
  if (svgEl.value) select(svgEl.value).on('.zoom', null);
});
// New data (the minute's refresh) keeps a map moved by hand where it is.
watch(
  () => layout.value.bounds,
  () => {
    if (!moved) fit();
  },
);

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
const MEMBRANE: Record<string, string> = {
  critical: 'fill-critical/[0.05] stroke-critical/25',
  warning: 'fill-warning/[0.05] stroke-warning/25',
  ok: 'fill-ok/[0.04] stroke-ok/20',
};

function cellLabel(c: Cell): string {
  const kind = t(`vitals.kind.${c.kind}`);
  return t('vitals.cell.label', { name: c.name, kind, state: cellSub(clusterOf(c.id)) ?? '' });
}
function categoryLabel(k: Category): string {
  const words = t(`allClusters.board.rows.${k.name}`);
  return k.problems
    ? t('vitals.category.labelProblems', { name: words, n: k.total, m: k.problems }, k.problems)
    : t('vitals.category.label', { name: words, n: k.total });
}
function thingLabel(th: Thing): string {
  if (th.more) return t('vitals.thing.moreLabel', { n: th.more });
  return t('vitals.thing.label', {
    name: th.subject?.name ?? '',
    status: t(`allClusters.status.${th.status}`),
    problem: th.problem ?? '',
  });
}
function selectThing(th: Thing) {
  if (!props.example && th.problemId) emit('select', th.problemId);
}
const badgeText = (n: number) => (n > 999 ? '999+' : String(n));
const badgeSize = (n: number) => (n > 99 ? 8 : 10);

defineExpose({ fit: refit });
</script>

<template>
  <div
    ref="wrap"
    class="relative w-full overflow-hidden"
    :style="{ height: `${height}px` }"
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
        <g v-for="c in layout.cells" :key="c.id" :data-cell="c.name" data-testid="vitals-cell">
          <circle
            :cx="c.center.x"
            :cy="c.center.y"
            :r="c.membrane"
            :class="MEMBRANE[tone(c.status)]"
            stroke-width="1"
            aria-hidden="true"
            data-testid="vitals-membrane"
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
                :class="LINK[th.status]"
                stroke-width="1"
              />
            </template>
          </g>
          <!-- The selected problem's path, solid. -->
          <g v-if="picked && picked.cell.id === c.id" aria-hidden="true" data-testid="vitals-path">
            <polyline
              :points="`${c.nucleus.x},${c.nucleus.y} ${picked.category.circle.x},${picked.category.circle.y} ${picked.thing.circle.x},${picked.thing.circle.y}`"
              fill="none"
              :class="stroke(picked.thing.status)"
              stroke-width="2.5"
              stroke-linejoin="round"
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
                    : NUCLEUS_STROKE[tone(c.status)],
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
                  c.status === 'critical'
                    ? 'fill-critical-text'
                    : c.status === 'warning'
                      ? 'fill-warning-text'
                      : 'fill-text-muted',
                ]"
              >
                {{ c.sub.text }}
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
                class="fill-ok"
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
                :data-status="th.status"
                :data-selected="th.problemId === selected || undefined"
                data-testid="vitals-thing"
                @click="selectThing(th)"
                @keydown.enter.prevent="selectThing(th)"
                @keydown.space.prevent="selectThing(th)"
              >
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
                  :class="th.status === 'critical' ? 'fill-critical/20' : 'fill-warning/15'"
                />
                <circle
                  :cx="th.circle.x"
                  :cy="th.circle.y"
                  :r="th.circle.r"
                  :class="['fill-surface-1', stroke(th.status)]"
                  :stroke-width="th.problemId === selected ? 2.5 : 1.5"
                />
                <component
                  :is="th.status === 'critical' ? OctagonAlert : TriangleAlert"
                  :x="th.circle.x - 8"
                  :y="th.circle.y - 8"
                  :size="16"
                  :stroke-width="1.8"
                  :class="th.status === 'critical' ? 'text-critical-text' : 'text-warning-text'"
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
        </g>

        <!-- The root: everything you run. It fits the map. -->
        <g
          role="button"
          class="group cursor-pointer outline-none"
          :tabindex="example ? -1 : 0"
          :aria-label="$t('vitals.root.label', { places: placesText, problems: problemsText })"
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
            {{ layout.root.sub.text }}
          </text>
        </g>
      </g>
    </svg>

    <!-- Zoom: in, out, fit. -->
    <div v-if="!example" class="absolute top-3 right-3 flex gap-1.5" data-testid="vitals-zoom">
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control border border-border bg-surface-1 text-text hover:bg-surface-2"
        :aria-label="$t('vitals.controls.zoomIn')"
        :title="$t('vitals.controls.zoomIn')"
        data-testid="vitals-zoom-in"
        @click="zoomBy(1.4)"
      >
        <Plus class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control border border-border bg-surface-1 text-text hover:bg-surface-2"
        :aria-label="$t('vitals.controls.zoomOut')"
        :title="$t('vitals.controls.zoomOut')"
        data-testid="vitals-zoom-out"
        @click="zoomBy(1 / 1.4)"
      >
        <Minus class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-control border border-border bg-surface-1 text-text hover:bg-surface-2"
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
    </ul>

    <!-- The card, the page's: over the bottom-left corner. -->
    <div
      v-if="cardOver && $slots.card"
      ref="cardEl"
      class="absolute bottom-4 left-4 z-10 w-[min(460px,calc(100%-2rem))]"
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
</style>
