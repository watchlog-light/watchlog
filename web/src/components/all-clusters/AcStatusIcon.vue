<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { CircleCheck, CircleMinus, OctagonAlert, TriangleAlert } from '@lucide/vue';

// The one coloured thing on a badge (1.9.0, the badge rule): a small stroke icon per status.
// `idle`: at 0 or stopped, neither healthy nor a problem (ADR-330).
defineProps<{ status: 'critical' | 'warning' | 'healthy'; idle?: boolean }>();
</script>

<template>
  <OctagonAlert
    v-if="status === 'critical'"
    class="size-3.5 flex-none text-critical-text"
    aria-hidden="true"
    data-status="critical"
  />
  <TriangleAlert
    v-else-if="status === 'warning'"
    class="size-3.5 flex-none text-warning-text"
    aria-hidden="true"
    data-status="warning"
  />
  <CircleMinus
    v-else-if="idle"
    class="size-3.5 flex-none text-text-subtle"
    aria-hidden="true"
    data-status="idle"
  />
  <CircleCheck
    v-else
    class="size-3.5 flex-none text-ok-text"
    aria-hidden="true"
    data-status="healthy"
  />
</template>
