<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { ProblemChart } from '@/lib/problem-chart';
import type { Tile } from '@/lib/problem-words';
import ProblemIcon from './ProblemIcon.vue';
import ProblemMini from './ProblemMini.vue';

// One problem in the list (ADR-334): what it is about, a short title, one muted line, and its
// chart small. Picking it opens its card in place.
defineProps<{
  id: string;
  icon: Tile['icon'];
  title: string;
  sub: string;
  chart?: ProblemChart | null;
  picked: boolean;
}>();
defineEmits<{ pick: [] }>();
</script>

<template>
  <button
    type="button"
    :class="[
      'flex min-h-18 w-full items-center gap-3 rounded-[18px] px-3 py-2.5 text-left transition-[transform,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text motion-safe:hover:-translate-y-0.5 hover:shadow-segment',
      picked ? 'bg-pb-picked' : 'bg-surface-1',
    ]"
    :aria-current="picked ? 'true' : undefined"
    :data-row="id"
    data-testid="problem-row"
    @click="$emit('pick')"
  >
    <ProblemIcon
      :icon="icon"
      :class="[
        'size-10 rounded-xl',
        picked ? 'bg-surface-1 text-pb-picked-ink' : 'bg-bg text-text-muted',
      ]"
    />
    <span class="flex min-w-0 flex-1 flex-col gap-0.5">
      <span
        class="text-[15px] leading-[1.3] font-[650] text-pretty break-words text-text"
        data-testid="problem-row-title"
        >{{ title }}</span
      >
      <span
        :class="[
          'text-13 leading-snug break-words',
          picked ? 'text-pb-picked-muted' : 'text-text-muted',
        ]"
        data-testid="problem-row-sub"
        >{{ sub }}</span
      >
    </span>
    <span v-if="chart" :class="['shrink-0 rounded-[10px]', picked ? 'bg-surface-1' : 'bg-bg']">
      <ProblemMini :chart="chart" />
    </span>
  </button>
</template>
