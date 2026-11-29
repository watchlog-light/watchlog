<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { JobRun } from '@watchlog/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { runBars, type RunBar } from '@/lib/certs-jobs';
import { formatValue } from '@/lib/units';

// A job's last 14 runs as small bars, oldest on the left (the reference's "Last 14 runs"):
// colour and height both tell a failed, slow or running run from a good one; the label says
// it in words for screen readers.
const props = withDefaults(
  defineProps<{ runs: JobRun[]; usual: number | null; label: string; slots?: number }>(),
  { slots: 14 },
);
const bars = computed(() => runBars(props.runs, props.usual, props.slots));
// Hover: the run's start, how long it took and how it ended, as the charts' tooltips (1.4.3).
const { t, te } = useI18n();
const ordered = computed(() => [...props.runs].slice(0, props.slots).reverse());
const hover = ref<number | null>(null);
const tip = computed(() => {
  const r = hover.value === null ? undefined : ordered.value[hover.value];
  if (!r) return null;
  const when = new Date(r.startedAt * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const key = `jobs.runResult.${r.result}`;
  return {
    when,
    took: r.seconds === null ? '–' : formatValue(r.seconds, 'seconds'),
    result: te(key) ? t(key) : r.result,
    right: hover.value! > props.slots / 2,
  };
});
function move(e: PointerEvent) {
  const box = (e.currentTarget as Element).getBoundingClientRect();
  const i = Math.floor(((e.clientX - box.left) / (box.width || 1)) * props.slots);
  hover.value = i >= 0 && i < bars.value.length ? i : null;
}
const width = computed(() => Math.round(props.slots * 10.6));
const FILL: Record<RunBar['tone'], string> = {
  ok: 'fill-ok',
  crit: 'fill-critical',
  warn: 'fill-warning',
  info: 'fill-info',
  muted: 'fill-text-subtle',
};
</script>

<template>
  <span class="relative inline-block" @pointermove="move" @pointerleave="hover = null">
    <svg
      :width="width"
      height="18"
      :viewBox="`0 0 ${width} 18`"
      role="img"
      :aria-label="label"
      data-testid="run-bars"
    >
      <rect
        v-for="(b, i) in bars"
        :key="i"
        :x="b.x"
        :y="b.y"
        width="8"
        :height="b.h"
        rx="2"
        :class="FILL[b.tone]"
      />
      <rect
        v-for="i in Math.max(0, slots - bars.length)"
        :key="`e${i}`"
        :x="(bars.length + i - 1) * 10.6"
        y="12"
        width="8"
        height="6"
        rx="2"
        class="fill-surface-3"
      />
    </svg>
    <span
      v-if="tip"
      role="tooltip"
      class="pointer-events-none absolute bottom-full z-20 mb-1 flex flex-col rounded-control border border-border bg-surface-2 px-2 py-1 text-12 whitespace-nowrap text-text shadow-lg"
      :class="tip.right ? 'right-0' : 'left-0'"
      data-testid="run-tooltip"
    >
      <span class="text-text-muted">{{ tip.when }}</span>
      <span class="font-medium tabular-nums">{{ tip.took }} · {{ tip.result }}</span>
    </span>
  </span>
</template>
