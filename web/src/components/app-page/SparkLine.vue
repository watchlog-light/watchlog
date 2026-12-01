<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';

// A row's sparkline (1.6): 90 × 24, the row's colour; flat when there is nothing to draw.
const props = withDefaults(
  defineProps<{ points: (number | null)[][]; color: string; width?: number; height?: number }>(),
  { width: 90, height: 24 },
);
const d = computed(() => {
  const pts = props.points.filter(
    (p): p is [number, number] => p[1] !== null && p[1] !== undefined,
  );
  if (pts.length < 2) return `M0 ${props.height / 2} H${props.width}`;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const pad = 2.5;
  const h = props.height - pad * 2;
  return pts
    .map(([x, y], i) => {
      const px = x1 === x0 ? 0 : ((x - x0) / (x1 - x0)) * props.width;
      const py = y1 === y0 ? props.height / 2 : pad + h - ((y - y0) / (y1 - y0)) * h;
      return `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`;
    })
    .join(' ');
});
</script>

<template>
  <svg
    :width="width"
    :height="height"
    :viewBox="`0 0 ${width} ${height}`"
    aria-hidden="true"
    class="shrink-0"
  >
    <path :d="d" fill="none" :stroke="color" stroke-width="1.6" />
  </svg>
</template>
