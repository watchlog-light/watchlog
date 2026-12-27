<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
// The last error a failed program wrote (ADR-338), as it wrote it: read now, never stored. A line
// is data from the monitored system; without a readable error there is no box.
defineProps<{ line: string }>();
</script>

<template>
  <div class="rounded-[14px] bg-pb-wash px-4 py-3 text-text" data-testid="last-error">
    <p class="flex flex-wrap justify-between gap-x-4 gap-y-0.5 text-13">
      <span class="font-[650]">{{ $t('problems.card.lastErrorTitle') }}</span>
      <span class="text-pb-picked-muted">{{ $t('problems.card.lastErrorNote') }}</span>
    </p>
    <p
      class="mt-1 font-mono text-[13.5px] leading-relaxed font-medium [font-variant-ligatures:none] [overflow-wrap:anywhere]"
    >
      {{ line }}
    </p>
  </div>
</template>
