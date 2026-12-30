<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import logoUrl from '@watchlog/design-tokens/assets/logo.svg';
import { useAuthStore } from '@/stores/auth';

// The top of the first pages (ADR-311): the logo and whose account this is, nothing to click
// away to before a start is picked.
const auth = useAuthStore();
/** The same room at the sides on a phone as on a desk (the step to Pro, ADR-363). */
defineProps<{ roomy?: boolean }>();
</script>

<template>
  <header
    :class="['flex items-center justify-between gap-4 py-4', roomy ? 'px-7' : 'px-4 md:px-7']"
  >
    <span
      :class="[
        'flex shrink-0 items-center gap-2.5 text-16 font-semibold',
        roomy ? '' : 'tracking-tight',
      ]"
    >
      <img :src="logoUrl" alt="" class="size-8" />{{ $t('app.name') }}
    </span>
    <span class="truncate text-13 text-text-muted" data-testid="activation-email">{{
      auth.account?.email ?? auth.user?.email
    }}</span>
  </header>
</template>
