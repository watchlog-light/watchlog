<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { LINKS } from '@/lib/links';
import { useAuthStore } from '@/stores/auth';

// "See Pro": Cloud has its own page for it, an installation of one's own the site's prices.
const auth = useAuthStore();
const LOOK =
  'inline-flex min-h-11.5 items-center rounded-full bg-page-cta px-5.5 text-[15px] font-[650] text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text';
</script>

<template>
  <RouterLink
    v-if="auth.isCloud"
    :to="{ name: 'settings', query: { tab: 'billing' } }"
    :class="LOOK"
    data-testid="see-pro"
    >{{ $t('security.pro.see') }}</RouterLink
  >
  <a
    v-else
    :href="LINKS.pricing"
    target="_blank"
    rel="noopener"
    :class="LOOK"
    data-testid="see-pro"
    >{{ $t('security.pro.see') }}</a
  >
</template>
