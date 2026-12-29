<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Motion } from '@/composables/useMotion';
import type { Speaker } from '@/lib/security';
import { reachSay, type Cell, type ReachScene } from '@/lib/securityScenes';

// The Containers scene (SPEC §4.20, ADR-359): the machines or workloads that something inside
// could step out of, as hexagons, worst first. The colour spreads from the one pressed. Pods we
// looked at and found ordinary aren't drawn as risky — they are the "nothing risky" count — so a
// green hexagon never claims a power we didn't check. No lines: this answer carries no checked
// "talks to", and a drawn line would say more than we know.
const props = defineProps<{
  scene: ReachScene;
  s: Speaker;
  /** The hexagon whose side box is open. */
  open: string | null;
  motion: Motion;
}>();
const emit = defineEmits<{ pick: [id: string] }>();

/** The "+N" chip reveals the rest of the risky ones in place. */
const more = ref(false);
watch(
  () => props.scene.side,
  () => (more.value = false),
);
const shown = computed<Cell[]>(() =>
  more.value ? [...props.scene.cells, ...props.scene.overflow] : props.scene.cells,
);
const word = (cell: Cell) => reachSay(props.s, cell);
// A pointy-top hexagon in a 100×94 box.
const HEX = '50,1 95,25 95,69 50,93 5,69 5,25';
const FILL: Record<Cell['ink'], string> = {
  bad: 'var(--sec-red-tile)',
  amber: 'var(--sec-amber-tile)',
};
const EDGE: Record<Cell['ink'], string> = {
  bad: 'var(--sec-red-solid)',
  amber: 'var(--page-amber)',
};
</script>

<template>
  <div class="reach rounded-[24px] bg-page-panel px-6 py-5 shadow-page-panel max-md:px-4">
    <div class="mb-1 flex items-baseline justify-between gap-3">
      <h3 class="text-[19px] leading-tight font-[700] tracking-[-0.02em]">
        <slot name="head">{{ s.page('scene.containers.head') }}</slot>
      </h3>
    </div>
    <p class="mb-4 text-[15px] text-page-muted">{{ s.page('scene.containers.press') }}</p>

    <ul
      v-if="shown.length"
      class="grid grid-cols-4 gap-x-3 gap-y-5 max-md:grid-cols-3"
      :data-motion="motion"
    >
      <li v-for="cell in shown" :key="cell.id" class="flex flex-col items-center">
        <button
          type="button"
          class="hex group relative block w-full max-w-[128px] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
          :class="open === cell.id ? 'is-open' : ''"
          :aria-pressed="open === cell.id ? 'true' : 'false'"
          :aria-label="`${cell.name}: ${word(cell)}`"
          :data-reach="cell.reach"
          data-testid="scene-cell"
          @click="emit('pick', cell.id)"
        >
          <svg viewBox="0 0 100 94" class="block w-full" aria-hidden="true">
            <polygon
              :points="HEX"
              :style="{ fill: FILL[cell.ink], stroke: EDGE[cell.ink] }"
              stroke-width="2"
            />
            <polygon class="spread" :points="HEX" :style="{ fill: EDGE[cell.ink] }" />
            <polygon
              v-if="open === cell.id"
              :points="HEX"
              fill="none"
              stroke="var(--page-text)"
              stroke-width="3"
            />
          </svg>
          <span
            class="pointer-events-none absolute inset-0 flex items-center justify-center px-2 text-center text-[13px] leading-tight font-[640] [overflow-wrap:anywhere] text-page-text"
            >{{ cell.name }}</span
          >
        </button>
      </li>
    </ul>

    <!-- Only what we looked at and could prove. -->
    <p v-if="scene.overflow.length && !more" class="mt-3 text-[15px] font-semibold text-page-body">
      <button
        type="button"
        class="min-h-11 rounded-full bg-page-pill px-4 text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
        data-testid="scene-cells-more"
        @click="more = true"
      >
        {{ s.page('scene.containers.andMore', { n: scene.overflow.length }) }}
      </button>
    </p>
    <p
      v-if="scene.clear"
      class="mt-4 flex items-center gap-3 text-[15px] text-page-muted"
      data-testid="scene-clear"
    >
      <span class="size-3 flex-none rounded-full bg-page-green" aria-hidden="true" />
      {{ s.page('scene.containers.clear', { n: scene.clear }, scene.clear) }}
    </p>
    <p v-if="!shown.length && !scene.blind" class="py-6 text-center text-16 text-page-muted">
      {{ s.page('scene.containers.none') }}
    </p>
    <p v-if="scene.blind" class="mt-3 text-[15px] text-page-muted" data-testid="scene-reach-blind">
      {{ s.page('scene.containers.blind') }}
    </p>
    <p class="mt-4 border-t border-page-hairline pt-3 text-13 text-page-muted">
      {{ s.page('scene.containers.noMap') }}
    </p>
  </div>
</template>

<style scoped>
.spread {
  opacity: 0;
  transform-origin: center;
  transform: scale(0.2);
}
.hex.is-open .spread {
  opacity: 0.28;
  transform: scale(1);
  transition:
    transform 0.4s ease-out,
    opacity 0.4s ease-out;
}
[data-motion='off'] .hex.is-open .spread,
[data-motion='paused'] .hex.is-open .spread {
  transition: none;
  transform: scale(1);
}
@media (prefers-reduced-motion: reduce) {
  .hex.is-open .spread {
    transition: none;
  }
}
</style>
