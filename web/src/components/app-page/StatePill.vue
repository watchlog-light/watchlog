<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Sev } from '@/lib/app-page';

// A state pill (1.6): fully round, 12 px / 600, tinted by severity ("31% fail", "fine").
defineProps<{ severity?: Sev | null }>();
</script>

<template>
  <span
    :class="[
      'inline-flex shrink-0 items-center rounded-full px-[9px] py-[2px] text-12 font-semibold whitespace-nowrap',
      severity === 'critical'
        ? 'bg-page-red-soft text-page-red-text'
        : severity === 'warning'
          ? 'bg-page-amber-soft text-page-amber-text'
          : 'bg-page-pill text-page-muted',
    ]"
    ><slot
  /></span>
</template>
