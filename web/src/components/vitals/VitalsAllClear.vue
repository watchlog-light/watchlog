<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import AcStatusIcon from '@/components/all-clusters/AcStatusIcon.vue';

// Vitals' card when nothing has a problem (1.14.0): where the problem's card would be, so the
// map never looks unfinished. It says how much is watched and that all of it is healthy, and
// offers Everything, which names the healthy things on the map.
defineProps<{
  /** Everything the org's clusters and fleets count: nodes, servers, workloads, services… */
  things: number;
  /** "2 clusters and fleets". */
  places: string;
  everything: boolean;
}>();
const emit = defineEmits<{ everything: [] }>();
</script>

<template>
  <section
    class="flex w-full max-w-[440px] flex-col gap-3 rounded-[12px] border border-border bg-surface-1 p-4.5 shadow-lg max-sm:p-4"
    :aria-label="$t('vitals.healthy.label')"
    data-testid="vitals-all-clear"
  >
    <div class="flex items-center text-13">
      <span
        class="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 text-text"
      >
        <AcStatusIcon status="healthy" />
        <span class="font-semibold">{{ $t('vitals.healthy.chip') }}</span>
      </span>
    </div>
    <p class="text-16 leading-snug font-semibold text-text">{{ $t('vitals.healthy.title') }}</p>
    <p class="text-14 text-text-muted" data-testid="vitals-all-clear-text">
      {{ $t('vitals.healthy.text', { n: things, places }, things) }}
      {{ $t('vitals.healthy.refresh') }}
    </p>
    <div v-if="!everything" class="flex flex-wrap gap-2.5 pt-1">
      <button
        type="button"
        class="inline-flex min-h-11 items-center rounded-control border border-border px-4 text-14 font-semibold text-text hover:bg-surface-2"
        data-testid="vitals-all-clear-everything"
        @click="emit('everything')"
      >
        {{ $t('vitals.healthy.everything') }}
      </button>
    </div>
  </section>
</template>
