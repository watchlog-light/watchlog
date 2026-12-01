<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
// A section's header on the application page (1.6, ADR-252): a mono green index ("01"), the
// title, a muted subtitle, and an optional hint on the right.
defineProps<{ index: string; title: string; subtitle?: string; hint?: string; id?: string }>();
</script>

<template>
  <div
    class="mx-1 mt-1.5 flex flex-wrap items-baseline gap-x-3.5 gap-y-1"
    data-testid="section-header"
  >
    <span class="font-mono text-13 text-page-green-text" aria-hidden="true">{{ index }}</span>
    <h2 :id="id" class="text-[22px] leading-tight font-bold tracking-[-0.01em] text-page-text">
      {{ title }}
    </h2>
    <span v-if="subtitle" class="text-14 text-page-muted">{{ subtitle }}</span>
    <span v-if="hint" class="ml-auto text-13 text-page-muted max-md:hidden">{{ hint }}</span>
  </div>
</template>
