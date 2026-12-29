<!-- SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise -->
<script setup lang="ts">
import { Play, Square } from '@lucide/vue';
import { onBeforeUnmount, ref, watch } from 'vue';
import type { Motion } from '@/composables/useMotion';
import type { Span } from '@/lib/attack';
import { REPLAY_MS, replayAt, stopsOf } from './replay';

// "Replay the attack" (ADR-358): the page shows the attack from its first minute, in about twelve
// seconds, and is live again at its end. With reduced motion it goes from one moment to the next
// instead of running. Dragging the chart takes over from it.
const props = defineProps<{ window: Span; moments: number[]; motion: Motion }>();
const head = defineModel<number | null>('head', { required: true });
const playing = ref(false);
/** The moment this button set itself: another one means that somebody dragged. */
let mine: number | null = null;
let frame = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function stop() {
  playing.value = false;
  cancelAnimationFrame(frame);
  clearTimeout(timer);
}
const set = (at: number | null) => {
  mine = at;
  head.value = at;
};
function live() {
  stop();
  set(null);
}
/** Not more often than the eye can tell: the whole drawing is told anew each time. */
const EVERY_MS = 50;
const STEP_MS = 2000;
function play() {
  stop();
  playing.value = true;
  const stops = stopsOf(props.window, props.moments);
  if (props.motion === 'off') {
    const step = (i: number) => {
      if (i >= stops.length - 1) return live();
      set(stops[i]!);
      timer = setTimeout(() => step(i + 1), STEP_MS);
    };
    return step(0);
  }
  const start = performance.now();
  let shown = -EVERY_MS;
  const tick = (now: number) => {
    const ran = Math.max(0, now - start);
    if (ran >= REPLAY_MS) return live();
    if (ran - shown >= EVERY_MS) {
      shown = ran;
      set(Math.round(replayAt(stops, ran / REPLAY_MS)));
    }
    frame = requestAnimationFrame(tick);
  };
  set(stops[0]!);
  frame = requestAnimationFrame(tick);
}
watch(head, (at) => {
  if (playing.value && at !== mine) stop();
});
onBeforeUnmount(stop);
</script>

<template>
  <button
    type="button"
    class="flex min-h-12 items-center gap-2.5 rounded-full bg-page-pill px-5.5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
    :data-playing="playing ? 'true' : 'false'"
    data-testid="attack-replay"
    @click="head === null ? play() : live()"
  >
    <component
      :is="head === null ? Play : Square"
      class="size-4 fill-current"
      aria-hidden="true"
    />{{ $t(head === null ? 'securityPro.replay' : 'securityPro.live') }}
  </button>
</template>
