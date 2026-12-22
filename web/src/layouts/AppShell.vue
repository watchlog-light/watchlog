<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { storeToRefs } from 'pinia';
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, watch } from 'vue';
import { usePolling } from '@/composables/usePolling';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import AppTopBar from '@/components/layout/AppTopBar.vue';
import AlertingStatusBanner from '@/components/alerts/AlertingStatusBanner.vue';
import LicenseBanner from '@/components/license/LicenseBanner.vue';
import CommandPalette from '@/components/layout/CommandPalette.vue';
import DemoBanner from '@/components/layout/DemoBanner.vue';
import SupportBanner from '@/components/cloud/SupportBanner.vue';
import VerifyBanner from '@/components/cloud/VerifyBanner.vue';
import PlanBanner from '@/components/plan/PlanBanner.vue';
import OrgStatusBanner from '@/components/cloud/OrgStatusBanner.vue';
import { useOrgStatusStore } from '@/stores/orgStatus';
import { PLAN_REFRESH_MS, usePlanStore } from '@/stores/plan';
import { useOrgsStore } from '@/stores/orgs';
import { useCompact } from '@/composables/useNarrow';
import { useAuthStore } from '@/stores/auth';
import { useUiStore } from '@/stores/ui';

// The demo's guide (ADR-314): its own chunk, loaded only where demo mode is on.
const GuideHost = defineAsyncComponent(() => import('@/guide/GuideHost.vue'));
// The strips above and below the top bar: full width on phones, floating boxes from 1024 px.
const STRIP = 'flex-none lg:rounded-inner lg:border';
const route = useRoute();
const { t } = useI18n();
const title = computed(() => (route.meta.titleKey ? t(route.meta.titleKey) : t('app.name')));
// Below 1024 px the sidebar is an off-canvas drawer, closed on every navigation.
const compact = useCompact();
const { navOpen } = storeToRefs(useUiStore());
const auth = useAuthStore();
// Cloud: the org switcher needs the user's orgs (ADR-175); the narrow sheet reads them too.
const orgs = useOrgsStore();
// Cloud: the plan's strip and banners (ADR-177), asked again every minute.
const plan = usePlanStore();
// Cloud: the deletion, suspension and inactivity banner (ADR-181), asked with the plan.
const orgStatus = useOrgStatusStore();
// Paused while the tab is hidden, spread by ±20 % (ADR-206).
const planPoll = usePolling(() => Promise.all([plan.load(), orgStatus.load()]), PLAN_REFRESH_MS);
onMounted(() => {
  if (auth.isCloud && auth.user && !orgs.loaded) void orgs.load();
  if (auth.isCloud && auth.user && !auth.demoMode) {
    void plan.load();
    void orgStatus.load();
    planPoll.start();
  }
});
watch([() => route.fullPath, compact], () => (navOpen.value = false));
// Only the content pane scrolls (main.css): the page is locked while the shell shows.
onMounted(() => document.documentElement.classList.add('app-shell'));
onBeforeUnmount(() => document.documentElement.classList.remove('app-shell'));
</script>

<template>
  <a
    href="#main"
    class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-surface-3 focus:px-3 focus:py-2"
  >
    {{ $t('app.skipToContent') }}
  </a>
  <!-- From 1024 px the menu and the top bar float (ADR-327): 12 px from the window's edges and from
       each other. The content pane runs on to the window's right and bottom edges. -->
  <div class="flex h-dvh overflow-hidden bg-bg lg:gap-3 lg:p-3">
    <AppSidebar v-if="!compact" />
    <DialogRoot v-else v-model:open="navOpen">
      <DialogPortal>
        <DialogOverlay class="fixed inset-0 z-40 bg-bg/60" />
        <DialogContent
          class="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] overflow-clip rounded-r-frame shadow-menu"
          data-testid="nav-drawer"
        >
          <DialogTitle class="sr-only">{{ $t('nav.label') }}</DialogTitle>
          <DialogDescription class="sr-only">{{ $t('nav.label') }}</DialogDescription>
          <AppSidebar drawer />
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
    <div class="flex min-h-0 min-w-0 flex-1 flex-col lg:gap-3">
      <DemoBanner v-if="auth.demoMode" :class="STRIP" />
      <AppTopBar :title="title" class="flex-none" />
      <SupportBanner v-if="auth.isCloud" :class="STRIP" />
      <VerifyBanner v-if="auth.isCloud" :class="STRIP" />
      <OrgStatusBanner v-if="auth.isCloud" :class="STRIP" />
      <PlanBanner v-if="auth.isCloud" :class="STRIP" />
      <LicenseBanner v-if="!auth.isCloud" :class="STRIP" />
      <AlertingStatusBanner :class="STRIP" />
      <main
        id="main"
        class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 md:p-6 lg:-mr-3 lg:-mb-3 lg:-ml-1.5 lg:pt-2 lg:pr-3 lg:pb-7 lg:pl-1.5"
        data-testid="content"
      >
        <RouterView />
      </main>
    </div>
    <GuideHost v-if="auth.demoMode" />
  </div>
  <CommandPalette v-if="auth.user" />
</template>
