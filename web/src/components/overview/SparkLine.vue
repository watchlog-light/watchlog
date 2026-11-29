<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatValue, type Unit } from '@/lib/units';

// A KPI's trend over the selected range: line, soft area, last point. The number and its
// comparison carry the meaning; given `points` (with their times) and a `unit`, hovering shows
// the time and the value under the pointer, as the charts do (1.4.3).
// `row` is the small 90 × 24 version for table rows.
const props = withDefaults(
  defineProps<{
    values?: (number | null)[];
    /** [unix seconds, value] pairs: the tooltip's time. */
    points?: (number | null)[][];
    unit?: Unit;
    colorToken?: string;
    size?: 'kpi' | 'row';
  }>(),
  { colorToken: '--info', size: 'kpi', values: () => [], points: undefined, unit: undefined },
);
const W = 160;
const H = 30;
const vals = computed(() =>
  props.points ? props.points.map((p) => (typeof p[1] === 'number' ? p[1] : null)) : props.values,
);
const path = computed(() => {
  const vs = vals.value.map((v) => v ?? null);
  const nums = vs.filter((v): v is number => v !== null);
  if (nums.length < 2) return null;
  const max = Math.max(...nums) * 1.15 || 1;
  const min = Math.min(0, ...nums);
  const pts: [number, number][] = [];
  vs.forEach((v, i) => {
    if (v === null) return;
    pts.push([(i / (vs.length - 1)) * W, H - ((v - min) / (max - min)) * (H - 3) - 1.5]);
  });
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  return { line, area: `${line} L${pts.at(-1)![0]} ${H} L${pts[0]![0]} ${H}Z`, last: pts.at(-1)! };
});

// The point under the pointer: its index, and where it sits as a share of the width.
const hover = ref<{ i: number; x: number } | null>(null);
const tip = computed(() => {
  const h = hover.value;
  const p = h && props.points?.[h.i];
  if (!h || !p || typeof p[1] !== 'number' || !props.unit) return null;
  const when = new Date((p[0] ?? 0) * 1000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return { when, value: formatValue(p[1], props.unit), x: h.x };
});
function move(e: PointerEvent) {
  const n = vals.value.length;
  if (!props.points || !props.unit || n < 2) return;
  const r = (e.currentTarget as Element).getBoundingClientRect();
  const f = Math.min(Math.max((e.clientX - r.left) / (r.width || 1), 0), 1);
  hover.value = { i: Math.round(f * (n - 1)), x: f };
}
</script>

<template>
  <span
    class="relative block"
    :class="size === 'row' ? 'w-[90px]' : 'w-full'"
    data-testid="sparkline"
    @pointermove="move"
    @pointerleave="hover = null"
  >
    <svg
      :viewBox="`0 0 ${W} ${H}`"
      preserveAspectRatio="none"
      :class="size === 'row' ? 'block h-6 w-[90px]' : 'mt-1.5 block h-[30px] w-full'"
      aria-hidden="true"
    >
      <template v-if="path">
        <path :d="path.area" :style="{ fill: `var(${colorToken})` }" fill-opacity="0.12" />
        <path
          :d="path.line"
          fill="none"
          :style="{ stroke: `var(${colorToken})` }"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
        <circle
          :cx="path.last[0]"
          :cy="path.last[1]"
          r="2.2"
          :style="{ fill: `var(${colorToken})` }"
        />
      </template>
      <line
        v-else
        x1="0"
        :y1="H - 2"
        :x2="W"
        :y2="H - 2"
        class="stroke-border"
        stroke-dasharray="3 4"
      />
    </svg>
    <span
      v-if="tip"
      role="tooltip"
      class="pointer-events-none absolute bottom-full z-20 mb-1 flex flex-col rounded-control border border-border bg-surface-2 px-2 py-1 text-12 whitespace-nowrap text-text shadow-lg"
      :class="tip.x > 0.5 ? 'right-0' : 'left-0'"
      data-testid="sparkline-tooltip"
    >
      <span class="text-text-muted">{{ tip.when }}</span>
      <span class="font-medium tabular-nums">{{ tip.value }}</span>
    </span>
  </span>
</template>

<style scoped>
.stroke-border {
  stroke: var(--border-strong);
}
</style>
