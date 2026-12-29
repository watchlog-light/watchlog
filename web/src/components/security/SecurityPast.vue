<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import SeePro from './attack/SeePro.vue';

// Attacks that are over, without Pro: only how many there were (ADR-358). The backend sends no
// more than the number, so the lines beside it are drawn, not hidden.
defineProps<{ count: number; /** One is open now. */ more: boolean }>();
</script>

<template>
  <section class="mt-10" :aria-label="$t('security.past.title')" data-testid="security-past-locked">
    <h2 class="flex items-center gap-3 text-26 leading-tight font-[730] tracking-[-0.03em]">
      {{ $t('security.past.title') }}
      <span
        class="rounded-[6px] border border-page-green/50 px-2 py-0.5 text-13 leading-tight font-bold tracking-normal text-page-green-text"
        >{{ $t('nav.pro') }}</span
      >
    </h2>
    <div
      class="mt-3.5 flex flex-wrap items-center gap-x-7 gap-y-3.5 rounded-[24px] bg-page-panel px-7 py-6 shadow-page-panel max-md:px-4.5"
    >
      <div class="min-w-0 flex-[1_1_340px]">
        <b
          class="block text-[18px] leading-snug font-[680] tracking-[-0.015em] text-page-text"
          data-testid="security-past-count"
          >{{ $t(`security.past.${more ? 'more' : 'count'}`, { n: count }, count) }}</b
        >
        <span class="text-16 leading-normal text-page-muted">{{
          $t('security.past.locked', count)
        }}</span>
      </div>
      <span
        class="flex flex-[1_1_260px] flex-col gap-2.5 blur-[3px] max-md:hidden"
        aria-hidden="true"
      >
        <i class="h-3.5 w-[82%] rounded-full bg-page-hairline" />
        <i class="h-3.5 w-[60%] rounded-full bg-page-hairline" />
      </span>
      <SeePro />
    </div>
  </section>
</template>
