<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Tile } from '@/lib/problem-words';
import ProblemIcon from './ProblemIcon.vue';

// One end of a cause (ADR-334): where it starts (tinted; dashed while it is only a lead) or
// where it shows.
withDefaults(defineProps<{ tile: Tile; tone?: 'cause' | 'lead' | 'plain' }>(), { tone: 'plain' });
const TONE = {
  cause: 'bg-pb-picked text-pb-picked-ink',
  lead: 'border-2 border-dashed border-pb-line text-pb-picked-ink',
  plain: 'bg-bg text-text-muted',
};
</script>

<template>
  <span class="flex min-w-0 items-center gap-3" :data-tone="tone" data-testid="problem-tile">
    <ProblemIcon :icon="tile.icon" :class="['size-10.5 rounded-[13px]', TONE[tone]]" />
    <span class="flex min-w-0 flex-col">
      <span class="text-[15px] leading-snug font-[650] break-words text-text">{{ tile.name }}</span>
      <span class="text-[13.5px] leading-snug break-words text-text-muted">{{ tile.words }}</span>
    </span>
  </span>
</template>
