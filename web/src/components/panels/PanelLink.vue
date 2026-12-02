<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { linkRoute, type PanelLink } from '@/lib/service-links';
import { useServicePage } from '@/lib/service-page';

// A panel's link (1.1.0): a page of WatchLog's, or the docs in a new tab.
const props = defineProps<{ link: PanelLink }>();
const page = useServicePage();
const to = computed(() => linkRoute(props.link, page.appId, page.clusterId));
// On an application page with a drawer for it, a statement or a table opens there, not on the
// 1.2 pages.
const inDrawer = computed(() => {
  const l = props.link;
  return (l.kind === 'statement' || l.kind === 'table') && page.openItem && page.hasItem?.(l.kind)
    ? { tab: l.kind, id: l.id }
    : null;
});
</script>

<template>
  <button
    v-if="inDrawer"
    type="button"
    class="text-left text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:min-w-11 max-lg:items-center"
    @click="page.openItem!(inDrawer.tab, inDrawer.id)"
  >
    <slot />
  </button>
  <button
    v-else-if="link.kind === 'item' && page.openItem"
    type="button"
    class="text-left text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:min-w-11 max-lg:items-center"
    @click="page.openItem(link.tab, link.id)"
  >
    <slot />
  </button>
  <button
    v-else-if="link.kind === 'tab' && page.openTab"
    type="button"
    class="text-left text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:min-w-11 max-lg:items-center"
    @click="page.openTab(link.tab)"
  >
    <slot />
  </button>
  <RouterLink
    v-else-if="to"
    :to="to"
    class="text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:min-w-11 max-lg:items-center"
    ><slot
  /></RouterLink>
  <a
    v-else-if="link.kind === 'docs'"
    :href="link.href"
    target="_blank"
    rel="noopener"
    class="text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:min-w-11 max-lg:items-center"
    ><slot
  /></a>
  <span v-else><slot /></span>
</template>
