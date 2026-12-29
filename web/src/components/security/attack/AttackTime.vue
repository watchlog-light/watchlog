<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { AttackItem, Story } from '@watchlog/security-words';
import { computed, ref } from 'vue';
import { useCompact } from '@/composables/useNarrow';
import { useWidth } from '@/composables/useWidth';
import {
  busyOf,
  CHART,
  isBusy,
  markersOf,
  partOf,
  piecesOf,
  ticksOf,
  valueAt,
  type Span,
} from '@/lib/attack';
import { clock } from '@/lib/problem-words';
import type { Speaker } from '@/lib/security';
import { markerIcon } from './attackLook';

// The CPU of their server or node as the attack's time line: red while something of theirs used
// it, a marker for each moment that is known. Pro's replay lays its handle over the chart (the
// slot); without CPU data the markers stand alone.
const props = defineProps<{
  story: Story;
  items: AttackItem[];
  s: Speaker;
  window: Span;
  /** Whose CPU it is, and its points (unix seconds, 0–1); null while they load or without any. */
  node: string | null;
  points: (number | null)[][] | null;
  step: number;
  /** The moment that is shown, in ms; null: now. */
  head: number | null;
  /** The chart can be dragged. */
  drags: boolean;
}>();
const emit = defineEmits<{ pick: [id: string] }>();
defineSlots<{ default(): unknown }>();

const chart = ref<HTMLElement | null>(null);
const width = useWidth(chart);
/** The markers are too small and too close for a finger: there they are only drawn, and the
 * circles say the same. */
const touch = useCompact();
const at = computed(() => props.head ?? props.window.to);
const busy = computed(() => busyOf(props.items, props.window.to));
const pieces = computed(() => piecesOf(props.points ?? [], props.window, busy.value));
const markers = computed(() => markersOf(props.story.moments, props.window, width.value));
const ticks = computed(() => ticksOf(props.window));
const value = computed(() => valueAt(props.points ?? [], at.value, props.step));
/** Red while they use it, green while they don't, and neither when it was never theirs. */
const tone = computed(() =>
  !busy.value.length ? 'calm' : isBusy(at.value, busy.value) ? 'bad' : 'ok',
);
const INK = {
  bad: 'text-page-red-text',
  ok: 'text-page-green-text',
  calm: 'text-page-text',
};
const LINE = {
  bad: 'stroke-page-red',
  ok: 'stroke-page-green',
  calm: 'stroke-page-neutral',
};
const FILL = { bad: 'fill-page-red', ok: 'fill-page-green', calm: 'fill-page-neutral' };
const toneFor = (theirs: boolean) => (theirs ? 'bad' : busy.value.length ? 'ok' : 'calm');
const percent = (v: number) => `${Math.round(v * 100)}%`;

// ---- what the chart says under the pointer ----

const hover = ref<{ x: number; at: number; value: number | null } | null>(null);
function over(e: PointerEvent) {
  const box = chart.value?.getBoundingClientRect();
  if (!box?.width || e.pointerType === 'touch') return;
  const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  const when = props.window.from + x * (props.window.to - props.window.from);
  hover.value = { x: x * 100, at: when, value: valueAt(props.points ?? [], when, props.step) };
}
</script>

<template>
  <div
    class="flex flex-wrap items-end gap-x-7 gap-y-1.5 px-8 pt-2.5 pb-5.5 max-md:px-4.5 max-md:pt-3 max-md:pb-5"
    data-testid="attack-time"
  >
    <div class="min-w-0 flex-[0_0_132px] max-md:flex-[1_1_100%] md:pb-6.5">
      <template v-if="node && points?.length">
        <span class="block truncate text-[15px] text-page-muted" :title="node">{{
          $t('security.attack.time.cpu', { name: node })
        }}</span>
        <b
          :class="[
            'block font-[740] tabular-nums transition-colors duration-300 motion-reduce:transition-none',
            value === null
              ? 'text-20 text-page-muted'
              : ['text-[42px] leading-[1.1] tracking-[-0.04em]', INK[tone]],
          ]"
          :data-tone="tone"
          data-testid="attack-cpu"
          >{{ value === null ? $t('security.attack.time.none') : percent(value) }}</b
        >
      </template>
      <span v-else class="block text-[15px] text-page-muted">{{
        $t('security.attack.time.title')
      }}</span>
    </div>
    <div class="relative min-w-0 flex-[1_1_560px] max-md:flex-[1_1_100%]">
      <div class="relative h-8.5 max-md:hidden">
        <span
          v-if="drags"
          class="absolute top-0.5 right-0 text-14 text-page-muted"
          aria-hidden="true"
          >{{ $t('security.attack.time.drag') }}</span
        >
        <component
          :is="touch ? 'span' : 'button'"
          v-for="m in markers"
          :key="m.id"
          :type="touch ? undefined : 'button'"
          :class="[
            'marker absolute bottom-1.5 -ml-3.5 flex size-7 items-center justify-center rounded-full focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text',
            m.at <= at ? 'bg-page-red text-sec-on-red' : 'bg-page-pill text-page-muted',
          ]"
          :style="{ left: `${m.x}%` }"
          :title="`${clock(m.at)} ${s.say(m.text)}`"
          :aria-label="touch ? undefined : `${clock(m.at)} ${s.say(m.text)}`"
          :aria-hidden="touch ? 'true' : undefined"
          :data-kind="m.kind"
          data-testid="attack-marker"
          @click="!touch && emit('pick', m.id)"
        >
          <component :is="markerIcon(m.kind)" class="size-4" :stroke-width="2" aria-hidden="true" />
        </component>
      </div>
      <div
        ref="chart"
        class="relative"
        @pointermove="over"
        @pointerleave="hover = null"
        @pointerdown="hover = null"
      >
        <svg
          role="img"
          :aria-label="
            node && value !== null
              ? $t('security.attack.time.chart', { name: node, now: percent(value) })
              : $t('security.attack.time.title')
          "
          :viewBox="`0 0 ${CHART.width} ${CHART.height}`"
          preserveAspectRatio="none"
          :class="['block w-full overflow-visible', points?.length ? 'h-24' : 'h-4']"
        >
          <path
            :d="points?.length ? 'M0 95H1000M0 48H1000' : 'M0 48H1000'"
            class="stroke-page-hairline"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <g v-for="(p, i) in pieces" :key="i" :data-theirs="p.busy ? 'true' : 'false'">
            <path :d="p.area" :class="FILL[toneFor(p.busy)]" fill-opacity="0.16" />
            <path
              :d="p.line"
              fill="none"
              :class="LINE[toneFor(p.busy)]"
              stroke-width="2.5"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
          </g>
          <path
            v-if="head !== null"
            :d="`M${(partOf(head, window) / 100) * CHART.width} 0V96`"
            class="stroke-page-text"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
            data-testid="attack-head"
          />
        </svg>
        <template v-if="hover && head === null && hover.value !== null">
          <span
            class="pointer-events-none absolute inset-y-0 w-px bg-page-neutral"
            :style="{ left: `${hover.x}%` }"
            aria-hidden="true"
          />
          <span
            :class="[
              'pointer-events-none absolute bottom-full z-10 mb-1 rounded-[10px] bg-page-text px-2.5 py-1 text-13 font-semibold whitespace-nowrap text-page-panel tabular-nums',
              hover.x > 88 ? '-translate-x-full' : hover.x < 12 ? '' : '-translate-x-1/2',
            ]"
            :style="{ left: `${hover.x}%` }"
            aria-hidden="true"
            data-testid="attack-hover"
            >{{ clock(hover.at) }} · {{ percent(hover.value) }}</span
          >
        </template>
        <slot />
      </div>
      <div
        class="relative mt-1.5 h-5 text-13 text-page-muted tabular-nums"
        aria-hidden="true"
        data-testid="attack-ticks"
      >
        <span
          v-for="k in ticks"
          :key="k.at"
          :class="[
            'absolute whitespace-nowrap',
            k.x < 4 ? '' : '-translate-x-1/2',
            k.x > 84 && 'max-md:hidden',
          ]"
          :style="{ left: `${k.x}%` }"
          >{{ k.text }}</span
        >
        <span class="absolute right-0 whitespace-nowrap">{{
          head === null ? $t('security.attack.time.now') : clock(window.to)
        }}</span>
      </div>
    </div>
    <!-- The same moments for a reader who can't see the markers. -->
    <ol class="sr-only" :aria-label="$t('security.attack.time.moments')">
      <li v-for="(m, i) in story.moments" :key="i">{{ clock(m.at) }} {{ s.say(m.text) }}</li>
    </ol>
  </div>
</template>

<style scoped>
.marker {
  transition:
    background-color 0.3s,
    color 0.3s;
}
@media (prefers-reduced-motion: reduce) {
  .marker {
    transition: none;
  }
}
</style>
