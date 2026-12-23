<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  bigNumber,
  clock,
  rowRate,
  rowSeconds,
  textValues,
  timeTicks,
  TONE,
  type Tone,
} from '@/lib/app-page';
import { plotScale } from '@/lib/plot-scale';

// The application page's plot (1.6.1, ADR-252): the page's large chart and every drawer's chart
// draw with it, so they hover, scale and mark changes the same way. Stacked areas (from zero)
// and lines (scaled to the data; latency on a log scale when it spans more than 30×), a line on
// its own right-hand scale, a time axis and, optionally, a value axis in the faint colour; the
// changes as pills; a guide and a tooltip with each series and the total under the pointer or
// the arrow keys; dragging (or Shift and the arrows, then Enter) chooses a period.
export interface PlotSeries {
  id: string;
  name: string;
  tone: Tone;
  points: (number | null)[][];
  stacked?: boolean;
  gradient?: boolean;
  /** On its own right-hand scale, in this unit (the Status view's p95). */
  right?: string;
}
export interface PlotMarker {
  at: number;
  kind: 'rollout' | 'reload' | 'event';
  text: { key: string; values?: Record<string, unknown> };
  severity?: string;
}

const props = withDefaults(
  defineProps<{
    series: PlotSeries[];
    unit: string;
    window: [number, number];
    markers?: PlotMarker[];
    /** The tooltip's total of the stacked series, by this name. */
    totalLabel?: string;
    height?: number;
    /** A value axis on the left (3 ticks with units). */
    yAxis?: boolean;
    label: string;
    /** Said when nothing was read. */
    emptyText?: string;
    /** Said when every value read is zero ("no 5xx in this range"); else a line at zero. */
    zeroText?: string;
  }>(),
  {
    markers: () => [],
    totalLabel: undefined,
    height: 276,
    yAxis: false,
    emptyText: undefined,
    zeroText: undefined,
  },
);
const emit = defineEmits<{ zoom: [from: number, to: number] }>();
const { t } = useI18n();
const uid = useId();

const box = ref<HTMLDivElement | null>(null);
const W = ref(1296);
let ro: ResizeObserver | null = null;
onMounted(() => {
  if (!box.value) return;
  W.value = Math.max(240, Math.round(box.value.clientWidth) || 1296);
  ro = new ResizeObserver(([e]) => {
    if (e && e.contentRect.width > 0) W.value = Math.max(240, Math.round(e.contentRect.width));
  });
  ro.observe(box.value);
});
onBeforeUnmount(() => ro?.disconnect());

const H = computed(() => props.height);
const BOTTOM = computed(() => H.value - 26);
const small = computed(() => H.value < 220);
// Room at the top for the pills (none without markers in a small chart).
const TOP = computed(() => (small.value ? (props.markers.length ? 30 : 8) : 0));
const rights = computed(() => props.series.filter((s) => s.right));
// The value axis is as wide as its longest label ("12.4 KB/s"), so a unit is never cut.
const PADL = computed(() =>
  props.yAxis
    ? Math.max(
        36,
        Math.round(Math.max(0, ...leftScale.value.ticks.map((tk) => tk.label.length)) * 7 + 12),
      )
    : 0,
);
// The right axis the same way ("100 ms", "1.5 s"): 8 px from the plot, then its longest label.
const PADR = computed(() =>
  rights.value.length
    ? Math.max(
        46,
        Math.round(Math.max(0, ...rightScale.value.ticks.map((tk) => tk.label.length)) * 7 + 12),
      )
    : 0,
);
const plotW = computed(() => Math.max(10, W.value - PADL.value - PADR.value));

// Empty means nothing was read. Zero is a reading: an idle database draws a line at zero,
// unless the chart has words for it.
const has = (f: (v: number) => boolean) =>
  props.series.some((s) => s.points.some((p) => p[1] !== null && f(p[1]!)));
const unread = computed(() => !has(() => true));
const allZero = computed(() => !unread.value && !has((v) => v !== 0));
const empty = computed(() => unread.value || (allZero.value && !!props.zeroText));
const span = computed(() => Math.max(1, props.window[1] - props.window[0]));
const xOf = (ts: number) => PADL.value + ((ts - props.window[0]) / span.value) * plotW.value;
const tOf = (x: number) =>
  Math.round(props.window[0] + ((x - PADL.value) / plotW.value) * span.value);

/** Every timestamp in the window, and each series' value at it. */
const grid = computed(() => {
  const ts = new Set<number>();
  for (const s of props.series) for (const p of s.points) ts.add(p[0]!);
  const times = [...ts]
    .filter((x) => x >= props.window[0] - 1 && x <= props.window[1] + 1)
    .sort((a, b) => a - b);
  const at = new Map<string, Map<number, number | null>>();
  for (const s of props.series) at.set(s.id, new Map(s.points.map((p) => [p[0]!, p[1] ?? null])));
  return { times, at };
});
const val = (s: PlotSeries, ts: number) => grid.value.at.get(s.id)?.get(ts) ?? null;

const stacked = computed(() => props.series.filter((s) => s.stacked && !s.right));
const lines = computed(() => props.series.filter((s) => !s.stacked && !s.right));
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

// The left scale: from zero for stacks and rates; latency and other levels fit their data.
const leftScale = computed(() => {
  const values: number[] = [];
  for (const row of tops.value) values.push(...row);
  for (const s of lines.value)
    for (const ts of grid.value.times) {
      const v = val(s, ts);
      if (v !== null) values.push(v);
    }
  // The large chart keeps the design's headroom above its stack, for the pills.
  const top = small.value ? TOP.value : BOTTOM.value * (stacked.value.length ? 0.28 : 0.18);
  return plotScale(values, {
    unit: props.unit,
    fromZero:
      stacked.value.length > 0 || props.unit === 'per_second' || props.unit === 'bytes_per_second',
    bottom: BOTTOM.value,
    top,
  });
});
const rightScale = computed(() => {
  const values: number[] = [];
  for (const s of rights.value)
    for (const ts of grid.value.times) {
      const v = val(s, ts);
      if (v !== null) values.push(v);
    }
  return plotScale(values, {
    unit: rights.value[0]?.right ?? 'seconds',
    fromZero: false,
    bottom: BOTTOM.value,
    top: small.value ? TOP.value : 30,
  });
});

const pathOf = (pts: [number, number][]) =>
  pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
const areas = computed(() =>
  stacked.value.map((s, k) => {
    const y = leftScale.value.y;
    const top = grid.value.times.map(
      (ts, i) => [xOf(ts), y(tops.value[k]![i]!)] as [number, number],
    );
    const bottom = grid.value.times
      .map((ts, i) => [xOf(ts), y(k ? tops.value[k - 1]![i]! : 0)] as [number, number])
      .reverse();
    return {
      s,
      fill: `${pathOf(top)} ${bottom.map(([x, yy]) => `L${x.toFixed(1)} ${yy.toFixed(1)}`).join(' ')} Z`,
      line: pathOf(top),
    };
  }),
);
/** A line, broken where a point is missing (no data is not zero). */
function linePath(s: PlotSeries, y: (v: number) => number) {
  let d = '';
  let pen = false;
  for (const ts of grid.value.times) {
    const v = val(s, ts);
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${xOf(ts).toFixed(1)} ${y(v).toFixed(1)} `;
    pen = true;
  }
  return d.trim();
}

// The changes: a dashed line and a pill beside it, in two rows when they meet.
const pills = computed(() => {
  const placed: { x: number; w: number; row: number }[] = [];
  const rows = small.value ? 1 : 2;
  // Changes at the same moment are one pill, led by the one that matters ("… +1").
  const inWindow = [...props.markers]
    .filter((m) => m.at >= props.window[0] && m.at <= props.window[1])
    .sort((a, b) => a.at - b.at);
  const red = (x: PlotMarker) =>
    x.kind !== 'reload' && (x.severity === 'critical' || x.severity === 'warning');
  const groups: { m: PlotMarker; n: number }[] = [];
  for (const m of inWindow) {
    const g = groups.at(-1);
    if (g && Math.abs(xOf(m.at) - xOf(g.m.at)) < 6) {
      g.n++;
      if (red(m) && !red(g.m)) g.m = m;
    } else groups.push({ m, n: 1 });
  }
  // Placed red first, then newest first: when two meet, the change that explains the line
  // and the latest one keep their words, and the older, calm one is the line alone.
  const order = groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => Number(red(b.g.m)) - Number(red(a.g.m)) || b.g.m.at - a.g.m.at);
  const out: {
    x: number;
    px: number;
    w: number;
    y: number;
    label: string;
    full: string;
    hidden: boolean;
    red: boolean;
  }[] = [];
  for (const { g, i } of order) out[i] = place(g);
  return out;
  function place({ m, n }: { m: PlotMarker; n: number }) {
    const x = xOf(m.at);
    const full = `${clock(m.at)} · ${t(m.text.key, textValues(m.text.values))}${n > 1 ? ` +${n - 1}` : ''}`;
    // A pill never runs past either edge: in a phone's chart or a drawer it is cut with "…",
    // the full words stay in its title.
    const room = W.value - PADR.value - PADL.value;
    const chars = Math.max(8, Math.floor((room - 28) / 6.7));
    const label = full.length > chars ? `${full.slice(0, chars - 1)}…` : full;
    const w = Math.round(label.length * 6.7 + 28);
    let px = x + 10;
    if (px + w > W.value - PADR.value) px = x - 10 - w;
    px = Math.max(PADL.value, Math.min(px, W.value - PADR.value - w));
    let row = 0;
    while (
      row < rows - 1 &&
      placed.some((p) => p.row === row && px < p.x + p.w + 8 && px + w + 8 > p.x)
    )
      row++;
    const hidden = placed.some((p) => p.row === row && px < p.x + p.w + 8 && px + w + 8 > p.x);
    if (!hidden) placed.push({ x: px, w, row });
    return {
      x,
      px,
      w,
      y: (small.value ? 2 : 6) + row * 32,
      label,
      full,
      hidden,
      // A rollout or an event that went wrong is red; a reload never is.
      red: red(m),
    };
  }
});

const ticks = computed(() =>
  timeTicks(props.window[0], props.window[1], plotW.value < 600 ? 4 : 6).map((ts) => {
    const x = xOf(ts);
    return {
      ts,
      x,
      anchor: x < PADL.value + 30 ? 'start' : x > W.value - PADR.value - 30 ? 'end' : 'middle',
      label: clock(ts),
    };
  }),
);

const fmt = (v: number | null, unit: string) => {
  if (v === null) return '–';
  if (unit === 'per_second') return rowRate(v);
  if (unit === 'seconds') return rowSeconds(v);
  if (unit === 'ratio') return `${Math.round(v * 1000) / 10}%`;
  const b = bigNumber(v, unit);
  return `${b.n}${b.u}`;
};

// ---- Hover, keyboard and the chosen period ------------------------------------------
const cursor = ref<number | null>(null);
const anchor = ref<number | null>(null);
const drag = ref<{ a: number; b: number } | null>(null);
const svg = ref<SVGSVGElement | null>(null);
const toX = (e: PointerEvent) => {
  const r = svg.value!.getBoundingClientRect();
  return Math.min(
    W.value - PADR.value,
    Math.max(PADL.value, ((e.clientX - r.left) / r.width) * W.value),
  );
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
  svg.value?.setPointerCapture?.(e.pointerId);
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
const tip = computed(() => {
  if (cursor.value === null || drag.value) return null;
  const ts = grid.value.times[cursor.value];
  if (ts === undefined) return null;
  const rows = props.series.map((s) => ({ s, v: val(s, ts), unit: s.right ?? props.unit }));
  const total =
    props.totalLabel && stacked.value.length > 1
      ? rows.filter((r) => r.s.stacked && !r.s.right).reduce((a, r) => a + (r.v ?? 0), 0)
      : null;
  const x = xOf(ts);
  // Beside the guide, on the side with room; the box is as wide as its words.
  return { ts, x, rows, total, flip: x > W.value * 0.55 };
});
const tipText = computed(() =>
  tip.value
    ? [
        clock(tip.value.ts),
        ...tip.value.rows.map((r) => `${r.s.name} ${fmt(r.v, r.unit)}`),
        ...(tip.value.total !== null
          ? [`${props.totalLabel} ${fmt(tip.value.total, props.unit)}`]
          : []),
      ].join(', ')
    : '',
);
defineExpose({ fmt });
</script>

<template>
  <div ref="box" class="relative" data-testid="chart-box">
    <p
      v-if="empty"
      class="flex items-center justify-center text-14 text-page-muted"
      :style="{ height: `${H}px` }"
      data-testid="chart-empty"
    >
      {{ (unread ? emptyText : zeroText) ?? $t('appPage.chart.noData') }}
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
        :aria-label="label"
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
          v-for="tk in leftScale.ticks"
          :key="`g${tk.y}`"
          :d="`M${PADL} ${tk.y.toFixed(1)} H${W - PADR}`"
          style="stroke: var(--page-grid)"
        />
        <template v-for="(a, k) in areas" :key="a.s.id">
          <path
            :d="a.fill"
            :style="
              a.s.gradient
                ? { fill: `url(#${uid}-${a.s.id})` }
                : { fill: TONE[a.s.tone], fillOpacity: a.s.tone === 'red' ? 0.9 : 0.55 }
            "
          />
          <path
            v-if="a.s.gradient || (allZero && k === 0)"
            :d="a.line"
            fill="none"
            :style="{ stroke: TONE[a.s.tone] }"
            stroke-width="2"
          />
        </template>
        <path
          v-for="s in lines"
          :key="s.id"
          :d="linePath(s, leftScale.y)"
          fill="none"
          :style="{ stroke: TONE[s.tone] }"
          stroke-width="2"
        />
        <path
          v-for="s in rights"
          :key="s.id"
          :d="linePath(s, rightScale.y)"
          fill="none"
          :style="{ stroke: TONE[s.tone] }"
          stroke-width="2"
        />
        <g font-size="12" data-testid="chart-markers">
          <template v-for="(p, i) in pills" :key="i">
            <path
              :d="`M${p.x.toFixed(1)} ${TOP} V${BOTTOM}`"
              stroke-dasharray="4 5"
              :style="{ stroke: p.red ? 'var(--page-red)' : 'var(--page-marker-line)' }"
            />
            <template v-if="!p.hidden">
              <title>{{ p.full }}</title>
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
          </template>
        </g>
        <rect
          v-if="selection"
          :x="selection.x"
          :y="TOP"
          :width="selection.w"
          :height="BOTTOM - TOP"
          style="fill: var(--page-select)"
          data-testid="chart-selection"
        />
        <path
          v-if="tip"
          :d="`M${tip.x.toFixed(1)} ${TOP} V${BOTTOM}`"
          style="stroke: var(--page-crosshair)"
        />
        <g font-size="12" style="fill: var(--page-faint)">
          <text
            v-for="tk in ticks"
            :key="tk.ts"
            :x="tk.x"
            :y="H - 6"
            :text-anchor="tk.anchor"
            data-testid="chart-time-tick"
          >
            {{ tk.label }}
          </text>
          <template v-if="yAxis">
            <text
              v-for="tk in leftScale.ticks"
              :key="`y${tk.y}`"
              :x="PADL - 8"
              :y="tk.y + 4"
              text-anchor="end"
              data-testid="chart-value-tick"
            >
              {{ tk.label }}
            </text>
          </template>
          <template v-if="rights.length">
            <text
              v-for="tk in rightScale.ticks"
              :key="`r${tk.y}`"
              :x="W - PADR + 8"
              :y="tk.y + 4"
              text-anchor="start"
              :style="{ fill: TONE[rights[0]!.tone], opacity: 0.8 }"
            >
              {{ tk.label }}
            </text>
          </template>
        </g>
      </svg>
      <div
        v-if="tip"
        class="pointer-events-none absolute z-10 flex w-max max-w-[min(420px,90%)] min-w-[170px] flex-col gap-[5px] rounded-[12px] bg-page-tooltip px-3.5 py-3 text-13 shadow-page-tooltip"
        :style="{
          left: `${(tip.x / W) * 100}%`,
          top: small ? '4px' : '40px',
          transform: tip.flip ? 'translateX(calc(-100% - 16px))' : 'translateX(16px)',
        }"
        data-testid="chart-tooltip"
      >
        <span class="text-page-muted">{{ clock(tip.ts) }}</span>
        <span v-for="r in tip.rows" :key="r.s.id" class="flex justify-between gap-4 text-page-text">
          <span class="min-w-0 [overflow-wrap:anywhere]"
            ><span :style="{ color: TONE[r.s.tone] }">●</span> {{ r.s.name }}</span
          >
          <span class="shrink-0 whitespace-nowrap tabular-nums">{{ fmt(r.v, r.unit) }}</span>
        </span>
        <span
          v-if="tip.total !== null"
          class="flex justify-between border-t border-page-tooltip-rule pt-1.5 font-semibold text-page-text"
        >
          <span class="whitespace-nowrap">{{ totalLabel }}</span>
          <span class="whitespace-nowrap tabular-nums">{{ fmt(tip.total, unit) }}</span>
        </span>
      </div>
    </template>
    <p :id="`${uid}-help`" class="sr-only">{{ $t('appPage.chart.keys') }}</p>
    <p class="sr-only" aria-live="polite">{{ tipText }}</p>
  </div>
</template>
