<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { drawSmall, type ProblemChart } from '@/lib/problem-chart';

// The row's small picture: the card's own drawing, 60 by 44 (ADR-334). Decorative: the row's
// words and the card say what it shows.
const props = defineProps<{ chart: ProblemChart }>();
const d = computed(() => drawSmall(props.chart));
const runs = computed(() => props.chart.kind === 'runs');
</script>

<template>
  <svg
    class="block h-11 w-15"
    viewBox="0 0 100 100"
    preserveAspectRatio="none"
    aria-hidden="true"
    :data-chart="chart.kind"
    data-testid="problem-mini"
  >
    <path v-if="d.on" :d="d.on" class="fill-pb-on" />
    <path v-if="d.off" :d="d.off" class="fill-pb-off" />
    <path v-if="d.wash" :d="d.wash" class="fill-pb-wash" />
    <path
      v-if="d.fine"
      :d="d.fine"
      class="fill-none stroke-pb-fine"
      stroke-width="2"
      stroke-linejoin="round"
      stroke-linecap="round"
      vector-effect="non-scaling-stroke"
    />
    <path
      v-if="d.bad"
      :d="d.bad"
      class="fill-none stroke-pb-line"
      :stroke-width="runs ? 1.5 : 2.6"
      :stroke-dasharray="runs ? '2 2' : undefined"
      stroke-linejoin="round"
      stroke-linecap="round"
      vector-effect="non-scaling-stroke"
    />
  </svg>
</template>
