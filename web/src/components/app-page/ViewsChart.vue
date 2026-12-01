<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { bigNumber, clock, rowRate, rowSeconds, textValues, timeTicks, TONE } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// The application page's large chart (1.6, ADR-255; the designs NginxNew and MongoChartViews):
// a switch between its views (Status, Latency, …), stacked areas and lines, the changes as
// pills on it, a tooltip with each series and the total, click a legend item to show that
// series alone, and dragging (or Shift and the arrow keys) to choose a period that every
// section below follows. Shared: another application gives it its own views.
type Chart = PanelOf<'chart'>;
type View = Chart['views'][number];
type Series = View['series'][number];

const props = defineProps<{
  panel: Chart;
  view: string;
  window: [number, number];
  /** The chosen period's words ("14:02–14:20"), when one is chosen. */
  zoomText?: string | null;
}>();
const emit = defineEmits<{
  'update:view': [id: string];
  zoom: [from: number, to: number];
  reset: [];
}>();
const { t } = useI18n();
const uid = useId();

const H = 276;
const BOTTOM = 250;
const box = ref<HTMLDivElement | null>(null);
const W = ref(1296);
let ro: ResizeObserver | null = null;
onMounted(() => {
  if (!box.value) return;
  W.value = Math.max(320, Math.round(box.value.clientWidth));
  ro = new ResizeObserver(([e]) => {
    if (e) W.value = Math.max(240, Math.round(e.contentRect.width));
  });
  ro.observe(box.value);
});
onBeforeUnmount(() => ro?.disconnect());

const current = computed<View>(
  () => props.panel.views.find((v) => v.id === props.view) ?? props.panel.views[0]!,
);
// Click a legend item: that series alone; again: all of them. Per view.
const alone = ref<string | null>(null);
watch(
  () => props.view,
  () => (alone.value = null),
);
const shown = computed(() =>
  current.value.series.filter((s) => (alone.value ? s.id === alone.value : true)),
);
const empty = computed(
  () =>
    !!current.value.emptyKey ||
    current.value.series.every((s) => !s.points.some((p) => p[1] !== null && p[1] !== 0)),
);

const span = computed(() => Math.max(1, props.window[1] - props.window[0]));
const xOf = (ts: number) => ((ts - props.window[0]) / span.value) * W.value;
const tOf = (x: number) => Math.round(props.window[0] + (x / W.value) * span.value);

/** Every timestamp of the view, and each series' value at it. */
const grid = computed(() => {
  const ts = new Set<number>();
  for (const s of current.value.series) for (const p of s.points) ts.add(p[0]!);
  const times = [...ts]
    .filter((x) => x >= props.window[0] - 1 && x <= props.window[1] + 1)
    .sort((a, b) => a - b);
  const at = new Map<string, Map<number, number | null>>();
  for (const s of current.value.series)
    at.set(s.id, new Map(s.points.map((p) => [p[0]!, p[1] ?? null])));
  return { times, at };
});
const val = (s: Series, ts: number) => grid.value.at.get(s.id)?.get(ts) ?? null;

const stacked = computed(() => shown.value.filter((s) => s.stacked && !s.right));
const lines = computed(() => shown.value.filter((s) => !s.stacked && !s.right));
const rights = computed(() => shown.value.filter((s) => s.right));

/** The stack's tops at each time, bottom up. */
const tops = computed(() => {
  const out: number[][] = [];
  let below = grid.value.times.map(() => 0);
  for (const s of stacked.value) {
    const row = grid.value.times.map((ts, i) => below[i]! + (val(s, ts) ?? 0));
    out.push(row);
    below = row;
  }
  return out;
});
const leftMax = computed(() => {
  let m = 0;
  for (const row of tops.value) for (const v of row) m = Math.max(m, v);
  for (const s of lines.value) for (const ts of grid.value.times) m = Math.max(m, val(s, ts) ?? 0);
  return m;
});
// Stacked areas fill the lower 72 % (room for the pills and the right-hand line above them).
const yLeft = (v: number) =>
  leftMax.value > 0
    ? BOTTOM - (v / leftMax.value) * BOTTOM * (stacked.value.length ? 0.72 : 0.82)
    : BOTTOM;
const rightMax = computed(() => {
  let m = 0;
  for (const s of rights.value) for (const ts of grid.value.times) m = Math.max(m, val(s, ts) ?? 0);
  return m;
});
const yRight = (v: number) =>
  rightMax.value > 0 ? BOTTOM - (v / rightMax.value) * (BOTTOM - 30) : BOTTOM;

const pathOf = (pts: [number, number][]) =>
  pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

const areas = computed(() =>
  stacked.value.map((s, k) => {
    const top = grid.value.times.map(
      (ts, i) => [xOf(ts), yLeft(tops.value[k]![i]!)] as [number, number],
    );
    const bottom = grid.value.times
      .map((ts, i) => [xOf(ts), yLeft(k ? tops.value[k - 1]![i]! : 0)] as [number, number])
      .reverse();
    return {
      s,
      fill: `${pathOf(top)} ${bottom.map(([x, y]) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')} Z`,
      line: pathOf(top),
    };
  }),
);
/** A line, broken where a point is missing. */
function linePath(s: Series, y: (v: number) => number) {
  let d = '';
  let pen = false;
  for (const ts of grid.value.times) {
    const v = val(s, ts);
    if (v === null) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${xOf(ts).toFixed(1)} ${y(v).toFixed(1)} `;
    pen = true;
  }
  return d.trim();
}

// The changes on the chart: a dashed line and a pill beside it, in two rows when they meet.
const pills = computed(() => {
  const placed: { x: number; w: number; row: number }[] = [];
  return [...props.panel.markers]
    .filter((m) => m.at >= props.window[0] && m.at <= props.window[1])
    .map((m) => {
      const x = xOf(m.at);
      const label = `${clock(m.at)} · ${t(m.text.key, textValues(m.text.values))}`;
      const w = Math.round(label.length * 6.7 + 28);
      let px = x + 10;
      if (px + w > W.value) px = x - 10 - w;
      px = Math.max(0, px);
      const row = placed.some((p) => p.row === 0 && px < p.x + p.w + 8 && px + w + 8 > p.x) ? 1 : 0;
      placed.push({ x: px, w, row });
      return {
        m,
        x,
        px,
        w,
        y: 6 + row * 32,
        label,
        red: m.kind === 'rollout' && (m.severity === 'critical' || m.severity === 'warning'),
      };
    });
});

const ticks = computed(() =>
  timeTicks(props.window[0], props.window[1], W.value < 600 ? 4 : 6).map((ts) => {
    const x = xOf(ts);
    return {
      ts,
      x,
      anchor: x < 30 ? 'start' : x > W.value - 30 ? 'end' : 'middle',
      label: clock(ts),
    };
  }),
);

// ---- Hover, keyboard and the chosen period ------------------------------------------
const cursor = ref<number | null>(null);
const anchor = ref<number | null>(null);
const drag = ref<{ a: number; b: number } | null>(null);
const svg = ref<SVGSVGElement | null>(null);

const toX = (e: PointerEvent) => {
  const r = svg.value!.getBoundingClientRect();
  return Math.min(W.value, Math.max(0, ((e.clientX - r.left) / r.width) * W.value));
};
const nearest = (x: number) => {
  const ts = grid.value.times;
  if (!ts.length) return null;
  let best = 0;
  for (let i = 1; i < ts.length; i++)
    if (Math.abs(xOf(ts[i]!) - x) < Math.abs(xOf(ts[best]!) - x)) best = i;
  return best;
};
function down(e: PointerEvent) {
  if (e.button !== 0 || empty.value) return;
  const x = toX(e);
  drag.value = { a: x, b: x };
  svg.value?.setPointerCapture(e.pointerId);
}
function move(e: PointerEvent) {
  const x = toX(e);
  if (drag.value) drag.value = { ...drag.value, b: x };
  cursor.value = nearest(x);
}
function up() {
  const d = drag.value;
  drag.value = null;
  if (!d || Math.abs(d.b - d.a) < 8) return;
  emit('zoom', tOf(Math.min(d.a, d.b)), tOf(Math.max(d.a, d.b)));
}
function leave() {
  if (!drag.value) cursor.value = null;
}
function key(e: KeyboardEvent) {
  const n = grid.value.times.length;
  if (!n) return;
  const step = (d: number) => {
    const c = cursor.value ?? (d > 0 ? -1 : n);
    if (e.shiftKey && anchor.value === null)
      anchor.value = cursor.value ?? Math.max(0, Math.min(n - 1, c + d));
    if (!e.shiftKey) anchor.value = null;
    cursor.value = Math.max(0, Math.min(n - 1, c + d));
  };
  switch (e.key) {
    case 'ArrowLeft':
      step(e.altKey ? -10 : -1);
      break;
    case 'ArrowRight':
      step(e.altKey ? 10 : 1);
      break;
    case 'Home':
      anchor.value = e.shiftKey ? (anchor.value ?? cursor.value) : null;
      cursor.value = 0;
      break;
    case 'End':
      anchor.value = e.shiftKey ? (anchor.value ?? cursor.value) : null;
      cursor.value = n - 1;
      break;
    case 'Enter':
      if (anchor.value !== null && cursor.value !== null && anchor.value !== cursor.value) {
        const [a, b] = [anchor.value, cursor.value].sort((x, y) => x - y);
        emit('zoom', grid.value.times[a!]!, grid.value.times[b!]!);
        anchor.value = null;
      }
      break;
    case 'Escape':
      if (cursor.value === null && anchor.value === null) return;
      anchor.value = null;
      cursor.value = null;
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}
const selection = computed(() => {
  if (drag.value)
    return { x: Math.min(drag.value.a, drag.value.b), w: Math.abs(drag.value.b - drag.value.a) };
  if (anchor.value !== null && cursor.value !== null && anchor.value !== cursor.value) {
    const [a, b] = [anchor.value, cursor.value]
      .sort((x, y) => x - y)
      .map((i) => xOf(grid.value.times[i!]!));
    return { x: a!, w: b! - a! };
  }
  return null;
});

const fmt = (v: number | null, unit: string) => {
  if (v === null) return '–';
  if (unit === 'per_second') return rowRate(v);
  if (unit === 'seconds') return rowSeconds(v);
  const b = bigNumber(v, unit);
  return `${b.n}${b.u}`;
};
const tip = computed(() => {
  if (cursor.value === null || drag.value) return null;
  const ts = grid.value.times[cursor.value];
  if (ts === undefined) return null;
  const rows = shown.value.map((s) => ({ s, v: val(s, ts), unit: s.right ?? current.value.unit }));
  const total = current.value.totalKey
    ? rows.filter((r) => r.s.stacked && !r.s.right).reduce((a, r) => a + (r.v ?? 0), 0)
    : null;
  const x = xOf(ts);
  return { ts, x, rows, total, left: x > W.value - 240 ? x - 214 : x + 16 };
});
const tipText = computed(() =>
  tip.value
    ? [
        clock(tip.value.ts),
        ...tip.value.rows.map((r) => `${t(r.s.nameKey)} ${fmt(r.v, r.unit)}`),
        ...(tip.value.total !== null
          ? [`${t(current.value.totalKey!)} ${fmt(tip.value.total, current.value.unit)}`]
          : []),
      ].join(', ')
    : '',
);
</script>

<template>
  <section
    class="rounded-[18px] bg-page-panel px-6 pt-[22px] pb-3.5 shadow-page-panel max-md:px-4"
    data-testid="views-chart"
    :data-view="current.id"
  >
    <div class="mb-3 flex flex-wrap items-center gap-x-[18px] gap-y-2 text-13">
      <div
        v-if="panel.views.length > 1"
        role="radiogroup"
        :aria-label="$t('appPage.chart.views')"
        class="flex max-w-full gap-0.5 overflow-x-auto rounded-[11px] bg-page-bg p-1 text-[13.5px]"
      >
        <button
          v-for="v in panel.views"
          :key="v.id"
          type="button"
          role="radio"
          :aria-checked="v.id === current.id"
          :class="[
            'rounded-[8px] px-3 py-1.5 whitespace-nowrap max-lg:min-h-11',
            v.id === current.id
              ? 'bg-page-hairline font-semibold text-page-text'
              : 'text-page-muted hover:text-page-text',
          ]"
          :data-testid="`chart-view-${v.id}`"
          @click="emit('update:view', v.id)"
        >
          {{ $t(v.titleKey) }}
        </button>
      </div>
      <span v-else class="text-16 font-semibold text-page-text">{{ $t(current.titleKey) }}</span>
      <div
        class="flex flex-wrap items-center gap-x-[18px] gap-y-1"
        role="group"
        :aria-label="$t('appPage.chart.legend')"
      >
        <button
          v-for="s in current.series"
          :key="s.id"
          type="button"
          :aria-pressed="alone === s.id"
          class="max-lg:min-h-11 max-lg:min-w-11"
          :class="['inline-flex items-center gap-1.5', alone && alone !== s.id ? 'opacity-40' : '']"
          :data-testid="`legend-${s.id}`"
          @click="alone = alone === s.id ? null : s.id"
        >
          <span :style="{ color: TONE[s.tone] }" aria-hidden="true">{{
            s.stacked ? '●' : '━'
          }}</span>
          <span class="text-page-muted">{{ $t(s.nameKey) }}</span>
        </button>
      </div>
      <span v-if="zoomText" class="ml-auto flex items-center gap-2.5">
        <span class="text-page-muted tabular-nums">{{ zoomText }}</span>
        <button
          type="button"
          class="rounded-full bg-page-secondary px-3 py-1 text-12 font-semibold text-page-text hover:bg-page-secondary-hover max-lg:min-h-11"
          data-testid="zoom-reset"
          @click="emit('reset')"
        >
          {{ $t('appPage.chart.reset') }}
        </button>
      </span>
      <span v-else class="ml-auto text-page-muted max-lg:hidden">{{
        $t('appPage.chart.hint')
      }}</span>
    </div>
    <div ref="box" class="relative">
      <p
        v-if="empty"
        class="flex items-center justify-center text-14 text-page-muted"
        :style="{ height: `${H}px` }"
        data-testid="chart-empty"
      >
        {{ $t(current.emptyKey ?? 'appPage.chart.noData') }}
      </p>
      <template v-else>
        <svg
          ref="svg"
          :viewBox="`0 0 ${W} ${H}`"
          width="100%"
          :height="H"
          class="block cursor-crosshair touch-pan-y select-none"
          tabindex="0"
          role="img"
          :aria-label="$t('appPage.chart.aria', { view: $t(current.titleKey) })"
          :aria-describedby="`${uid}-help`"
          data-testid="chart-plot"
          @pointerdown="down"
          @pointermove="move"
          @pointerup="up"
          @pointercancel="drag = null"
          @pointerleave="leave"
          @keydown="key"
        >
          <defs>
            <linearGradient
              v-for="a in areas"
              :id="`${uid}-${a.s.id}`"
              :key="a.s.id"
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0" :style="{ stopColor: TONE[a.s.tone], stopOpacity: 0.26 }" />
              <stop offset="1" :style="{ stopColor: TONE[a.s.tone], stopOpacity: 0.03 }" />
            </linearGradient>
          </defs>
          <path
            v-for="y in [62, 125, 187]"
            :key="y"
            :d="`M0 ${y} H${W}`"
            style="stroke: var(--page-grid)"
          />
          <template v-for="a in areas" :key="a.s.id">
            <path
              :d="a.fill"
              :style="
                a.s.gradient
                  ? { fill: `url(#${uid}-${a.s.id})` }
                  : { fill: TONE[a.s.tone], fillOpacity: a.s.tone === 'red' ? 0.9 : 0.55 }
              "
            />
            <path
              v-if="a.s.gradient"
              :d="a.line"
              fill="none"
              :style="{ stroke: TONE[a.s.tone] }"
              stroke-width="2"
            />
          </template>
          <path
            v-for="s in lines"
            :key="s.id"
            :d="linePath(s, yLeft)"
            fill="none"
            :style="{ stroke: TONE[s.tone] }"
            stroke-width="2"
          />
          <path
            v-for="s in rights"
            :key="s.id"
            :d="linePath(s, yRight)"
            fill="none"
            :style="{ stroke: TONE[s.tone] }"
            stroke-width="2"
          />
          <g font-size="12" data-testid="chart-markers">
            <template v-for="(p, i) in pills" :key="i">
              <path
                :d="`M${p.x.toFixed(1)} 0 V${BOTTOM}`"
                stroke-dasharray="4 5"
                :style="{ stroke: p.red ? 'var(--page-red)' : 'var(--page-marker-line)' }"
              />
              <rect
                :x="p.px"
                :y="p.y"
                :width="p.w"
                height="26"
                rx="13"
                :style="{
                  fill: p.red ? 'var(--page-marker-red)' : 'var(--page-marker)',
                  stroke: p.red ? 'var(--page-marker-red-ring)' : 'var(--page-marker-ring)',
                }"
              />
              <text
                :x="p.px + 14"
                :y="p.y + 17"
                :font-weight="p.red ? 600 : 400"
                :style="{ fill: p.red ? 'var(--page-red-text)' : 'var(--page-muted)' }"
              >
                {{ p.label }}
              </text>
            </template>
          </g>
          <rect
            v-if="selection"
            :x="selection.x"
            y="0"
            :width="selection.w"
            :height="BOTTOM"
            style="fill: var(--page-select)"
            data-testid="chart-selection"
          />
          <path
            v-if="tip"
            :d="`M${tip.x.toFixed(1)} 0 V${BOTTOM}`"
            style="stroke: var(--page-crosshair)"
          />
          <g font-size="12">
            <text
              v-for="tk in ticks"
              :key="tk.ts"
              :x="tk.x"
              y="270"
              :text-anchor="tk.anchor"
              style="fill: var(--page-faint)"
            >
              {{ tk.label }}
            </text>
          </g>
        </svg>
        <div
          v-if="tip"
          class="pointer-events-none absolute top-10 z-10 flex w-[198px] flex-col gap-[5px] rounded-[12px] bg-page-tooltip px-3.5 py-3 text-13 shadow-page-tooltip"
          :style="{ left: `${(tip.left / W) * 100}%` }"
          data-testid="chart-tooltip"
        >
          <span class="text-page-muted">{{ clock(tip.ts) }}</span>
          <span
            v-for="r in tip.rows"
            :key="r.s.id"
            class="flex justify-between gap-3 text-page-text"
          >
            <span><span :style="{ color: TONE[r.s.tone] }">●</span> {{ $t(r.s.nameKey) }}</span>
            <span class="tabular-nums">{{ fmt(r.v, r.unit) }}</span>
          </span>
          <span
            v-if="tip.total !== null"
            class="flex justify-between border-t border-page-tooltip-rule pt-1.5 font-semibold text-page-text"
          >
            <span>{{ $t(current.totalKey!) }}</span>
            <span class="tabular-nums">{{ fmt(tip.total, current.unit) }}</span>
          </span>
        </div>
      </template>
      <p :id="`${uid}-help`" class="sr-only">{{ $t('appPage.chart.keys') }}</p>
      <p class="sr-only" aria-live="polite">{{ tipText }}</p>
    </div>
  </section>
</template>
