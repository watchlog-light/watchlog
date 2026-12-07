<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { AllClusters } from '@watchlog/api-types';
import { computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AllClustersBoard from '@/components/all-clusters/AllClustersBoard.vue';
import AllClustersUpgrade from '@/components/all-clusters/AllClustersUpgrade.vue';
import LicenseEnded from '@/components/license/LicenseEnded.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { usePolling } from '@/composables/usePolling';
import { DEFAULT_RANGE, RANGES } from '@/lib/all-clusters';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { useAllClustersStore } from '@/stores/allClusters';

// All clusters and fleets (ADR-226; 1.9.0, the design AllClusters): every Kubernetes cluster
// and Server fleet of the org on one page, and what needs you first. The range (1h, 6h, 24h)
// is in the URL. Cloud Free and Community see the same board with example data, blurred,
// under the upgrade card (ADR-201's pattern).
const REFRESH_MS = 60_000;
/** The ranges the page offers (1.9.0). */
const PAGE_RANGES = RANGES.filter((r) => r.seconds <= DEFAULT_RANGE);
const route = useRoute();
const router = useRouter();
const store = useAllClustersStore();

const range = computed(() => {
  const n = Number(route.query.range);
  return PAGE_RANGES.some((r) => r.seconds === n) ? n : DEFAULT_RANGE;
});

const page = useLoader(async () => store.fetch(range.value, 'all'));
// Paused while the tab is hidden, spread by ±20 % (ADR-206); only with the page's own data.
const poll = usePolling(() => (store.access === 'pro' ? page.load() : undefined), REFRESH_MS);
watch(range, () => void page.load());
onMounted(() => {
  poll.start();
  void page.load();
});

const locked = computed(
  () => store.access === 'free' || store.access === 'community' || store.access === 'ended',
);
const lockedAccess = computed(() => (store.access === 'free' ? 'free' : 'community'));
/** What the page draws: the org's own, or the example under the upgrade card. */
const s = computed<AllClusters | null>(() => (locked.value ? EXAMPLE : (page.data.value ?? null)));
const loading = computed(() => !locked.value && !page.loaded.value && !page.error.value);
const offered = computed(() =>
  PAGE_RANGES.filter((r) => (s.value?.ranges ?? [DEFAULT_RANGE]).includes(r.seconds)),
);
function setRange(seconds: number) {
  void router.replace({ query: { ...route.query, range: String(seconds) } });
}
</script>

<template>
  <div class="relative flex flex-col gap-6" data-testid="all-clusters">
    <div class="flex flex-wrap items-start justify-between gap-3" data-testid="ac-header">
      <div class="flex min-w-0 flex-col gap-1">
        <!-- The shell's top bar holds the page's h1 with the same words. -->
        <h2 class="text-24 font-semibold text-text max-sm:text-20" data-testid="ac-title">
          {{ $t('allClusters.title') }}
        </h2>
        <p class="text-14 text-text-muted">{{ $t('allClusters.subtitle') }}</p>
      </div>
      <div
        role="group"
        :aria-label="$t('allClusters.timeRange')"
        class="flex gap-0.5 rounded-[8px] border border-border bg-surface-1 p-0.5 text-13"
        data-testid="ac-range"
      >
        <button
          v-for="r in offered"
          :key="r.seconds"
          type="button"
          :aria-pressed="range === r.seconds"
          :disabled="locked"
          :class="[
            'min-h-9 min-w-11 rounded-[6px] px-3',
            range === r.seconds ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
          ]"
          @click="setRange(r.seconds)"
        >
          {{ r.label }}
        </button>
      </div>
    </div>

    <ErrorState
      v-if="page.error.value && !locked"
      :inline="page.loaded.value"
      :message="$t('kube.errors.load')"
      :retrying="page.loading.value"
      @retry="page.load"
    />

    <div
      v-if="loading"
      class="flex flex-col gap-5"
      role="status"
      :aria-label="$t('common.loading')"
      data-testid="ac-skeleton"
    >
      <div class="grid gap-5 min-[1100px]:grid-cols-[1.65fr_1fr]">
        <Skeleton class="h-80 w-full rounded-[14px]" />
        <Skeleton class="h-80 w-full rounded-[14px]" />
      </div>
      <Skeleton class="h-96 w-full rounded-[14px]" />
    </div>

    <div
      v-else-if="s"
      :aria-hidden="locked ? 'true' : undefined"
      :inert="locked || undefined"
      :class="locked ? 'pointer-events-none blur-[5px] select-none opacity-55' : ''"
      data-testid="ac-content"
    >
      <AllClustersBoard :data="s" :range="range" :example="locked" />
    </div>

    <!-- Cloud Free and Community: the card over the example. -->
    <div
      v-if="locked"
      class="absolute inset-x-0 top-[140px] flex justify-center px-5 max-sm:top-24 max-sm:px-0"
    >
      <LicenseEnded
        v-if="store.access === 'ended'"
        :feature="$t('nav.allClusters')"
        class="w-full"
      />
      <AllClustersUpgrade v-else :access="lockedAccess" />
    </div>
  </div>
</template>
