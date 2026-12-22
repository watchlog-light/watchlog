<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ChevronDown, Layers, Menu, Search, X } from '@lucide/vue';
import { storeToRefs } from 'pinia';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from 'reka-ui';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import OrgSwitcher from '@/components/cloud/OrgSwitcher.vue';
import DockerScopeFilter from '@/components/docker/DockerScopeFilter.vue';
import NamespaceFilter from '@/components/kube/NamespaceFilter.vue';
import { KIND_LOGO } from '@/components/ui/kindLogos';
import { useCompact, useNarrow } from '@/composables/useNarrow';
import { isApple } from '@/lib/palette';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useOrgsStore } from '@/stores/orgs';
import { useUiStore } from '@/stores/ui';
import BusyNote from '@/components/ui/BusyNote.vue';
import ClusterSwitcher from './ClusterSwitcher.vue';
import { EverythingIcon } from './navIcons';
import TimeRangePicker from './TimeRangePicker.vue';

defineProps<{ title: string }>();

const ui = useUiStore();
const { timeRange, navOpen } = storeToRefs(ui);
const route = useRoute();
const clusters = useClustersStore();
const { t } = useI18n();
// Cloud (ADR-175): the org switcher, when the user belongs to two or more orgs.
const auth = useAuthStore();
const orgs = useOrgsStore();
const multiOrg = computed(() => auth.isCloud && orgs.list.length >= 2);
// Below 1024 px the sidebar is a drawer and the cluster switcher moves up here; below
// 768 px the cluster, the filters and the time range move into one sheet.
const compact = useCompact();
const narrow = useNarrow();
// A Docker fleet has hosts and Compose projects, not namespaces.
const DOCKER_PAGES = new Set([
  'overview',
  'hosts',
  'containers',
  'events',
  'docker-host',
  'docker-container',
]);
// Pages that show Kubernetes data take the namespace filter (SPEC §4.3).
const KUBE_PAGES = new Set(['overview', 'nodes', 'node', 'workloads', 'pod', 'events']);
const page = computed(() => String(route.name ?? ''));
const onDocker = computed(
  () => clusters.selected?.kind === 'server' && DOCKER_PAGES.has(page.value),
);
const onKube = computed(() => clusters.selected?.kind !== 'server' && KUBE_PAGES.has(page.value));

// The ⌘K palette's button (ADR-169): a search field look on desktops, a 44 px icon below.
const apple = isApple();
const shortcut = apple ? '⌘K' : 'Ctrl K';
const shortcutAria = apple ? 'Meta+K' : 'Control+K';

const sheetOpen = ref(false);
// Choosing a cluster or a host navigates; the sheet closes with it.
watch(
  () => route.path,
  () => (sheetOpen.value = false),
);
// In the Everything scope (1.15.0) the button names it, not the last cluster.
const everything = computed(() => clusters.everything);
const clusterIcon = computed(() =>
  everything.value
    ? EverythingIcon
    : clusters.selected
      ? KIND_LOGO[clusters.selected.kind]
      : Layers,
);
const summary = computed(() =>
  [
    everything.value ? t('nav.everything') : (clusters.selected?.name ?? t('clusterSwitcher.none')),
    route.meta.charts ? t(`topBar.ranges.${timeRange.value}`) : null,
  ]
    .filter(Boolean)
    .join(' · '),
);
</script>

<template>
  <header
    class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-bg px-4 py-2 max-md:gap-x-2 md:px-6 lg:flex-nowrap max-md:flex-nowrap"
  >
    <button
      v-if="compact"
      type="button"
      data-testid="nav-open"
      :aria-label="$t('nav.open')"
      :aria-expanded="navOpen"
      class="-ml-2 flex size-11 shrink-0 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text"
      @click="navOpen = true"
    >
      <Menu class="size-5" aria-hidden="true" />
    </button>
    <h1
      :class="[
        'min-w-0 flex-1 truncate text-16 font-semibold text-text',
        // The search gives way first, down to its icon (on a phone the cluster's name); then
        // the title.
        (!compact || narrow) && 'shrink-[1] basis-auto',
      ]"
    >
      {{ title }}
    </h1>
    <BusyNote />

    <button
      type="button"
      data-testid="palette-open"
      aria-haspopup="dialog"
      :aria-expanded="ui.paletteOpen"
      :aria-label="$t('palette.open')"
      :aria-keyshortcuts="shortcutAria"
      :title="compact ? `${$t('palette.open')} (${shortcut})` : undefined"
      :class="
        compact
          ? 'flex size-11 shrink-0 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text'
          : 'palette-button flex h-8 w-56 min-w-8 shrink-[1000] items-center gap-2 overflow-hidden rounded-control border border-border bg-surface-1 px-2.5 text-13 text-text-subtle hover:bg-surface-2 hover:text-text max-xl:w-44'
      "
      @click="ui.paletteOpen = true"
    >
      <Search :class="compact ? 'size-5' : 'size-3.5 shrink-0'" aria-hidden="true" />
      <template v-if="!compact">
        <span class="palette-word min-w-0 flex-1 truncate text-left">{{
          $t('palette.button')
        }}</span>
        <kbd
          class="palette-key shrink-0 rounded-[4px] border border-border px-1 font-mono text-12 text-text-subtle"
          aria-hidden="true"
          >{{ shortcut }}</kbd
        >
      </template>
    </button>

    <template v-if="!narrow">
      <OrgSwitcher v-if="auth.isCloud" class="w-36 min-[1440px]:w-44" />
      <ClusterSwitcher v-if="compact" :collapsed="false" class="w-52" />
      <DockerScopeFilter v-if="onDocker" />
      <NamespaceFilter v-else-if="onKube" />
      <TimeRangePicker v-if="route.meta.charts" />
    </template>

    <!-- Phones: one button with the cluster and the range, opening a sheet. -->
    <DialogRoot v-else v-model:open="sheetOpen">
      <DialogTrigger
        data-testid="filters-open"
        :aria-label="$t('topBar.filtersFor', { summary })"
        class="flex h-11 max-w-[55%] min-w-24 shrink-[1000] items-center gap-1.5 rounded-control border border-border bg-surface-1 px-2.5 text-13 text-text hover:bg-surface-2"
      >
        <component
          :is="clusterIcon"
          class="size-3.5 shrink-0 text-text-subtle"
          aria-hidden="true"
        />
        <span class="truncate">{{ summary }}</span>
        <ChevronDown class="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
      </DialogTrigger>
      <DialogPortal>
        <DialogOverlay class="fixed inset-0 z-40 bg-bg/60" />
        <DialogContent
          class="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-card border-t border-border-strong bg-surface-1 shadow-menu"
          data-testid="filter-sheet"
        >
          <header class="flex items-center gap-2 border-b border-border py-1 pr-1 pl-4">
            <DialogTitle class="flex-1 text-16 font-semibold text-text">
              {{ $t('topBar.filters') }}
            </DialogTitle>
            <DialogClose
              class="flex size-11 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text"
              :aria-label="$t('common.close')"
            >
              <X class="size-5" aria-hidden="true" />
            </DialogClose>
          </header>
          <DialogDescription class="sr-only">{{ summary }}</DialogDescription>
          <div class="flex flex-col gap-4 overflow-y-auto p-4">
            <div v-if="multiOrg" class="flex flex-col gap-1.5">
              <span class="text-13 font-medium text-text">{{ $t('cloud.orgs.label') }}</span>
              <OrgSwitcher variant="field" />
            </div>
            <div class="flex flex-col gap-1.5">
              <span class="text-13 font-medium text-text">{{ $t('clusterSwitcher.label') }}</span>
              <ClusterSwitcher :collapsed="false" />
            </div>
            <div v-if="onDocker || onKube" class="flex flex-col gap-1.5">
              <span class="text-13 font-medium text-text">{{
                onDocker ? $t('docker.scope.host') : $t('topBar.namespace')
              }}</span>
              <DockerScopeFilter v-if="onDocker" />
              <NamespaceFilter v-else />
            </div>
            <div v-if="route.meta.charts" class="flex flex-col gap-1.5">
              <span class="text-13 font-medium text-text">{{ $t('topBar.timeRange') }}</span>
              <TimeRangePicker sheet />
            </div>
          </div>
          <div class="border-t border-border p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <DialogClose
              class="flex h-11 w-full items-center justify-center rounded-control bg-primary text-14 font-semibold text-on-primary hover:bg-primary-hover"
            >
              {{ $t('topBar.done') }}
            </DialogClose>
          </div>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  </header>
</template>

<style scoped>
/* A narrow bar (the scenario guide beside the page) squeezes the search down to its icon. */
.palette-button {
  container-type: inline-size;
}
@container (max-width: 130px) {
  .palette-key {
    display: none;
  }
}
@container (max-width: 60px) {
  .palette-word {
    display: none;
  }
}
</style>
