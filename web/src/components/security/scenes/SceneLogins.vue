<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Check } from '@lucide/vue';
import { computed } from 'vue';
import type { Motion } from '@/composables/useMotion';
import { WALL, type Column, type LoginMark, type Wall } from '@/lib/securityScenes';

// Logins (SPEC §4.20, ADR-359): a wall of the wrong passwords of the last 24 hours, one dot for a
// handful of tries so the wall never grows past the drawing. Above it stand the logins to check (a
// "?") and the ones a team marked as theirs (a tick). A quiet hour is a gap, never an empty
// column; an hour nobody counted says so. Each hour and each mark is a button.
const props = defineProps<{
  wall: Wall;
  marks: LoginMark[];
  /** 'mark:<id>' or 'hour:<i>', whichever side box is open. */
  open: string | null;
  motion: Motion;
}>();
const emit = defineEmits<{ mark: [id: string]; hour: [i: number] }>();

const colW = WALL.width / Math.max(1, props.wall.columns.length);
const stroke = (c: Column) => (props.open === `hour:${c.i}` ? 'var(--sc-try-on)' : 'var(--sc-try)');

/** The hour ticks under the wall: every fourth, and "now". */
const ticks = computed(() =>
  [0, 4, 8, 12, 16, 20]
    .filter((i) => i < props.wall.columns.length)
    .map((i) => ({
      i,
      left: `${(((i + 0.5) / props.wall.columns.length) * 100).toFixed(2)}%`,
      t: tickLabel(i),
    })),
);
function tickLabel(i: number): string {
  // The hour from the column's title ("14:00: 1,204" -> "14:00").
  return props.wall.columns[i]?.title.split(':').slice(0, 2).join(':') ?? '';
}
</script>

<template>
  <div class="scene">
    <div class="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-0.5">
      <h2 class="shead text-[21px] leading-tight font-[720] tracking-[-0.025em] text-page-text">
        <slot name="head" />
      </h2>
      <span class="text-14 text-page-muted">{{
        $t('security.scene.logins.perDot', { n: wall.perDot }, wall.perDot)
      }}</span>
    </div>

    <!-- the marks above the wall -->
    <div class="relative mt-5.5 h-16">
      <template v-for="m in marks" :key="m.id">
        <button
          type="button"
          class="absolute top-0 z-[2] h-16 w-14 -ml-7 border-0 bg-transparent p-0"
          :style="{ left: `${(m.at * 100).toFixed(2)}%` }"
          :aria-pressed="open === `mark:${m.id}` ? 'true' : 'false'"
          :aria-label="m.label"
          :data-mark="m.kind"
          data-testid="scene-mark"
          @click="emit('mark', m.id)"
        >
          <span
            aria-hidden="true"
            class="absolute left-1/2 flex items-center justify-center rounded-full"
            :class="
              m.kind === 'ours'
                ? 'top-[15px] size-[34px] -ml-[17px] bg-sec-green-node text-page-green-text'
                : 'top-[9px] size-[46px] -ml-[23px]'
            "
            :style="
              m.kind === 'ask'
                ? { background: 'var(--page-amber)', color: 'var(--sc-on-amber)' }
                : undefined
            "
          >
            <Check v-if="m.kind === 'ours'" class="size-5" :stroke-width="2.6" />
            <span v-else class="text-[22px] font-bold leading-none">?</span>
          </span>
        </button>
        <span
          v-if="m.kind === 'ask'"
          aria-hidden="true"
          class="absolute top-[60px] -ml-px w-[2.5px] rounded-full"
          :style="{
            left: `${(m.at * 100).toFixed(2)}%`,
            height: '26px',
            background: 'var(--page-amber)',
          }"
        ></span>
        <b
          v-if="m.kind === 'ask'"
          aria-hidden="true"
          class="absolute top-5 z-[1] text-[15px] font-[660] whitespace-nowrap text-page-text"
          :style="{ right: `calc(100% - ${(m.at * 100).toFixed(2)}% + 32px)` }"
          >{{ m.label }}</b
        >
      </template>
    </div>

    <!-- the wall: wide, and the last 12 hours on a phone -->
    <svg
      class="wall-wide block h-auto w-full overflow-visible"
      :viewBox="`0 0 ${WALL.width} ${WALL.height}`"
      aria-hidden="true"
    >
      <g
        v-for="c in wall.columns"
        :key="c.i"
        class="col"
        role="button"
        :data-motion="motion"
        @click="emit('hour', c.i)"
      >
        <title>{{ c.title }}</title>
        <rect :x="c.x" y="0" :width="colW" :height="WALL.height" fill="transparent" />
        <path
          v-if="!c.gap"
          :d="c.d"
          :stroke="stroke(c)"
          stroke-width="6.4"
          stroke-linecap="round"
          fill="none"
        />
        <line
          v-else
          :x1="c.x + 6"
          :x2="c.x + colW - 6"
          :y1="WALL.foot"
          :y2="WALL.foot"
          stroke="var(--page-hairline)"
          stroke-width="2"
          stroke-dasharray="3 3"
        />
      </g>
    </svg>
    <div aria-hidden="true" class="relative mt-1.5 h-6 text-13 text-page-muted tabular-nums">
      <span
        v-for="k in ticks"
        :key="k.i"
        class="absolute -translate-x-1/2"
        :style="{ left: k.left }"
        >{{ k.t }}</span
      >
      <span class="absolute right-0">{{ $t('security.hours.now') }}</span>
    </div>

    <!-- a screen reader reads the hours as a list; the wall itself is hidden. -->
    <ul class="sr-only">
      <li v-for="c in wall.columns" :key="c.i">{{ c.title }}</li>
    </ul>
  </div>
</template>

<style scoped>
.scene {
  flex: 999 1 600px;
  min-width: 0;
  padding: 10px 12px 0;
}
.col {
  cursor: pointer;
}
.col:hover path {
  stroke: var(--sc-try-on);
}
.col[data-motion='off']:hover path {
  stroke: var(--sc-try-on);
}
</style>
