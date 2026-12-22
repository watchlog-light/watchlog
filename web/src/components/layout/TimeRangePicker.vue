<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Clock } from '@lucide/vue';
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { offeredRanges } from '@/lib/ranges';
import { RANGE_SECONDS } from '@/lib/time';
import { TIME_RANGES, useUiStore } from '@/stores/ui';

// The time range of the charts: a compact segmented control in the top bar, or a
// full-width one with 44 px buttons in the filter sheet (phones).
defineProps<{ sheet?: boolean }>();
const { timeRange } = storeToRefs(useUiStore());
const auth = useAuthStore();
// The read-only demo answers at most its limit (ADR-122): longer ranges aren't offered there.
const ranges = computed(() =>
  offeredRanges(
    TIME_RANGES.map((r) => ({ r, seconds: RANGE_SECONDS[r] })),
    auth.demoMaxRangeS,
  ).map((x) => x.r),
);
</script>

<template>
  <div
    role="group"
    :aria-label="$t('topBar.timeRange')"
    :class="[
      'flex items-center rounded-full bg-surface-3',
      // Touch: 48 px with no inner padding, so each button is 46 px.
      sheet ? 'h-12 w-full' : 'h-9 p-1 max-lg:h-11 max-lg:p-0',
    ]"
  >
    <Clock v-if="!sheet" class="mr-1.5 ml-2.5 size-3.5 text-text-muted" aria-hidden="true" />
    <button
      v-for="range in ranges"
      :key="range"
      type="button"
      :aria-pressed="timeRange === range"
      :class="[
        'h-full rounded-full text-13 tabular transition-colors',
        sheet ? 'flex-1 text-14' : 'px-2.5 max-lg:min-w-11',
        timeRange === range
          ? 'bg-surface-1 font-medium text-text'
          : 'text-text-muted hover:text-text',
      ]"
      @click="timeRange = range"
    >
      {{ $t(`topBar.ranges.${range}`) }}
    </button>
  </div>
</template>
