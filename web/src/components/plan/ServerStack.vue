<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';

// The servers as a stack of blocks (ADR-363, Pay.dc.html), drawn as on the website's pricing
// page: ten to a floor, seen from the corner, with the places still empty on the first floor.
// The picture steps back a little with each floor. Sizes are the drawing's.
const props = defineProps<{
  n: number;
  /** "4 servers", for whoever doesn't see the picture. */
  label: string;
}>();

const FLOOR = 10;
/** The most floors drawn: the slider's 60. Above that the picture stays as it is. */
const FLOORS = 6;
const HALF_WIDTH = 46;
const HALF_DEPTH = 26;
const HEIGHT = 21;
const FLOOR_HEIGHT = 25;
const FILL = 0.9;
const SCALE = [1.5, 1.36, 1.24, 1.13, 1.04, 0.96] as const;

// From the back corner to the front one, so that a block covers those behind it.
const CELLS = Array.from({ length: FLOOR }, (_, c) => [Math.floor(c / 2), c % 2] as const).sort(
  (a, b) => a[0] + a[1] - b[0] - b[1] || a[0] - b[0],
);

const f = (v: number) => v.toFixed(1);
function block(i: number, j: number, floor: number, at: number, here: boolean) {
  const x = (i - j) * HALF_WIDTH;
  const y = (i + j) * HALF_DEPTH - floor * FLOOR_HEIGHT;
  const w = HALF_WIDTH * FILL;
  const d = HALF_DEPTH * FILL;
  return {
    at,
    here,
    left: `M${f(x - w)} ${f(y)}L${f(x)} ${f(y + d)}V${f(y + d + HEIGHT)}L${f(x - w)} ${f(y + HEIGHT)}Z`,
    right: `M${f(x + w)} ${f(y)}L${f(x)} ${f(y + d)}V${f(y + d + HEIGHT)}L${f(x + w)} ${f(y + HEIGHT)}Z`,
    top: `M${f(x)} ${f(y - d)}L${f(x + w)} ${f(y)}L${f(x)} ${f(y + d)}L${f(x - w)} ${f(y)}Z`,
    vent: `M${f(x - w * 0.8)} ${f(y + d * 0.2 + HEIGHT * 0.5)}L${f(x - w * 0.42)} ${f(y + d * 0.58 + HEIGHT * 0.5)}`,
    led: { x: f(x - w * 0.2), y: f(y + d * 0.8 + HEIGHT * 0.5) },
    // Each light blinks in its own time.
    wait: `${((at * 0.37) % 2.4).toFixed(2)}s`,
  };
}

const drawn = computed(() => Math.min(props.n, FLOOR * FLOORS));
const floors = computed(() => Math.max(1, Math.ceil(drawn.value / FLOOR)));
const blocks = computed(() =>
  Array.from({ length: floors.value }, (_, floor) =>
    CELLS.map(([i, j], c) => {
      const at = floor * FLOOR + c;
      return block(i - 2, j - 0.5, floor, at, at < drawn.value);
    }),
  )
    .flat()
    .filter((b) => b.here || b.at < FLOOR),
);
const zoom = computed(
  () => `translateY(${10 + (floors.value - 1) * 13}px) scale(${SCALE[floors.value - 1]})`,
);
</script>

<template>
  <svg role="img" :aria-label="label" viewBox="-250 -160 500 320" data-testid="server-stack">
    <g class="stack" :style="{ transform: zoom }">
      <g
        v-for="b in blocks"
        :key="b.at"
        :class="b.here ? 'here' : 'empty'"
        :data-testid="b.here ? 'server-here' : 'server-empty'"
      >
        <path class="edge left" :d="b.left" />
        <path class="edge right" :d="b.right" />
        <path class="edge top" :d="b.top" />
        <template v-if="b.here">
          <path class="vent" :d="b.vent" />
          <circle class="led" :cx="b.led.x" :cy="b.led.y" r="3.2" :style="{ '--wait': b.wait }" />
        </template>
      </g>
    </g>
  </svg>
</template>

<style scoped>
svg {
  overflow: visible;
}
.stack {
  transition: transform 0.45s cubic-bezier(0.3, 1.2, 0.5, 1);
}
.edge {
  fill: none;
  stroke: var(--pay-empty-edge);
  stroke-width: 1.5;
  stroke-linejoin: round;
}
.empty .top {
  fill: var(--pay-empty);
}
.here .edge {
  stroke: var(--pay-edge);
}
.here .top {
  fill: var(--pay-top);
}
.here .left {
  fill: var(--pay-left);
}
.here .right {
  fill: var(--pay-right);
}
.vent {
  fill: none;
  stroke: var(--pay-vent);
  stroke-width: 2.5;
  stroke-linecap: round;
}
.led {
  fill: var(--pay-led);
  animation: led 2.4s ease-in-out var(--wait) infinite;
}
@keyframes led {
  50% {
    opacity: 0.25;
  }
}
@media (prefers-reduced-motion: reduce) {
  .stack {
    transition: none;
  }
  .led {
    animation: none;
  }
}
</style>
