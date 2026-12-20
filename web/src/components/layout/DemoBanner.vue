<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, ListChecks } from '@lucide/vue';
import { LINKS } from '@/lib/links';

// Read-only demo (ADR-122): on every page, says what the visitor is looking at and where to get
// their own (1.9.0: one line, no tour, ADR-271). A phone gets the short words. "Scenarios" opens
// the guide's picker (ADR-314).
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-center gap-x-3 border-b border-border bg-surface-1 px-4 py-1.5 text-13 text-text max-lg:py-0"
    data-testid="demo-banner"
  >
    <span class="inline-flex items-center gap-2 font-semibold">
      <span class="size-2 rounded-full bg-primary" aria-hidden="true" />
      {{ $t('demo.label') }}
    </span>
    <span class="text-text-muted max-sm:hidden" data-testid="demo-sentence">{{
      $t('demo.sentence')
    }}</span>
    <span class="text-text-muted sm:hidden"
      ><span aria-hidden="true">· </span>{{ $t('demo.short') }}</span
    >
    <RouterLink
      :to="{ name: 'scenarios' }"
      class="inline-flex items-center gap-1 font-semibold text-link hover:text-primary-hover hover:underline max-lg:min-h-11"
      data-testid="demo-scenarios"
    >
      <ListChecks class="size-4" aria-hidden="true" />{{ $t('demo.scenarios') }}
    </RouterLink>
    <a
      :href="LINKS.install"
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex items-center gap-1 font-semibold text-link hover:text-primary-hover hover:underline max-lg:min-h-11"
      data-testid="demo-install"
    >
      <span class="max-sm:hidden">{{ $t('demo.install') }}</span>
      <span class="sm:hidden"><span aria-hidden="true">· </span>{{ $t('demo.installShort') }}</span>
      <ArrowRight class="size-4" aria-hidden="true" />
    </a>
  </div>
</template>
