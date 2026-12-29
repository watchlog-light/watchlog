<!-- SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise -->
<script setup lang="ts">
import { computed } from 'vue';
import { partOf, type Span } from '@/lib/attack';
import { clock } from '@/lib/problem-words';

// Dragging the time line (ADR-358): a slider over the whole chart, so that the arrow keys work
// as well as a finger. At its right end the page is live again.
const props = defineProps<{ window: Span }>();
const head = defineModel<number | null>('head', { required: true });
const STEPS = 1000;
const value = computed(() =>
  head.value === null ? STEPS : Math.round((partOf(head.value, props.window) / 100) * STEPS),
);
function go(e: Event) {
  const n = Number((e.target as HTMLInputElement).value);
  const { from, to } = props.window;
  head.value = n >= STEPS ? null : Math.round(from + (n / STEPS) * (to - from));
}
</script>

<template>
  <input
    type="range"
    min="0"
    :max="STEPS"
    step="5"
    :value="value"
    class="scrub absolute inset-0 m-0 size-full cursor-ew-resize touch-pan-y"
    :aria-label="$t('securityPro.scrub')"
    :aria-valuetext="head === null ? $t('securityPro.nowText') : clock(head)"
    data-testid="attack-scrub"
    @input="go"
  />
</template>

<style scoped>
.scrub {
  opacity: 0;
}
.scrub:focus-visible {
  opacity: 0.35;
}
</style>
