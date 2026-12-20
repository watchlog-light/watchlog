<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import logoUrl from '@watchlog/design-tokens/assets/logo.svg';
import { computed } from 'vue';
import { LINKS } from '@/lib/links';
import { signupHref } from './scenarios';

// The guide's own pages (ADR-314) sit outside the app's shell: the logo, what this is, and the
// way to a Cloud account, which records that it came from the demo (ADR-311).
const props = defineProps<{ scenario?: string }>();
const start = computed(() =>
  signupHref(LINKS.cloudSignup, window.location.origin, props.scenario ?? ''),
);
</script>

<template>
  <header
    class="flex items-center gap-3 border-b border-border px-4 py-3 sm:gap-3.5 sm:px-7 sm:py-4"
    data-testid="guide-bar"
  >
    <RouterLink :to="{ name: 'scenarios' }" class="flex items-center gap-2.5 max-lg:min-h-11">
      <img :src="logoUrl" alt="" class="size-7 shrink-0" />
      <span class="text-16 font-bold tracking-tight text-text">{{ $t('app.name') }}</span>
    </RouterLink>
    <span
      class="rounded-full border border-primary-border px-2.5 py-0.5 font-mono text-11 tracking-widest text-primary uppercase max-sm:hidden"
      >{{ $t('guide.bar.live') }}</span
    >
    <a
      :href="start"
      target="_blank"
      rel="noopener"
      class="ml-auto inline-flex min-h-10 items-center rounded-control max-lg:min-h-11 bg-primary px-4 text-14 font-semibold text-on-primary hover:bg-primary-hover"
      data-testid="guide-start"
      >{{ $t('guide.bar.start') }}</a
    >
  </header>
</template>
