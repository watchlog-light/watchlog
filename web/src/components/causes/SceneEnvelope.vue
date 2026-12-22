<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
// One envelope of the queue's drawing, 26 by 18, at x and y (ADR-328).
defineProps<{ x: number; y: number }>();
</script>

<template>
  <g :transform="`translate(${x} ${y})`">
    <rect width="26" height="18" rx="3.5" class="fill-warning" />
    <path
      d="M3 4l10 7 10-7"
      fill="none"
      class="stroke-bg"
      stroke-opacity=".55"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </g>
</template>
