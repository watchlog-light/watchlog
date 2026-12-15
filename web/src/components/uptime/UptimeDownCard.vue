<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowDown, ArrowRight, Route } from '@lucide/vue';
import type { AllClusters } from '@watchlog/api-types';
import { useI18n } from 'vue-i18n';
import { duration } from '@/lib/uptime';

// Vitals and All clusters (ADR-290): the down Uptime monitors, the longest down first, each with
// its Why when it is linked to what serves it, and where it belongs. Their alerts have no
// cluster, so they are not among the problem rows.
defineProps<{ down: AllClusters['uptime']['down'] }>();
const { t } = useI18n();
const since = (iso: string) => {
  const w = duration(Date.now() - Date.parse(iso));
  return t(w.key, w.values ?? {});
};
</script>

<template>
  <section
    class="flex flex-col rounded-card border border-critical/40 bg-surface-1"
    data-testid="vitals-uptime"
  >
    <h2
      class="flex items-center gap-2 border-b border-border px-5 py-3 text-14 font-semibold text-text"
    >
      <ArrowDown class="size-4 text-critical-text" aria-hidden="true" />{{
        $t('nav.uptimeDown', { n: down.length }, down.length)
      }}
    </h2>
    <ul>
      <li v-for="m in down" :key="m.monitorId" class="border-b border-border last:border-b-0">
        <RouterLink
          :to="{ name: 'uptime-monitor', params: { id: m.monitorId } }"
          class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-3 hover:bg-surface-2"
          data-testid="vitals-uptime-row"
        >
          <span class="text-14 font-semibold text-text">{{
            $t('uptime.detail.title.down', { name: m.name })
          }}</span>
          <span class="font-mono text-12 text-critical-text">{{ since(m.since) }}</span>
          <span class="min-w-0 flex-1 truncate font-mono text-12 text-text-muted">{{
            m.target
          }}</span>
          <span v-if="m.clusters.length" class="text-12 text-text-muted">{{
            m.clusters.map((c) => c.name).join(', ')
          }}</span>
          <ArrowRight class="size-4 self-center text-text-subtle" aria-hidden="true" />
          <span v-if="m.why" class="flex w-full items-start gap-1.5 text-13 text-text">
            <Route class="mt-0.5 size-3.5 shrink-0 text-link" aria-hidden="true" />{{ m.why.text }}
          </span>
          <span v-else-if="m.error" class="w-full font-mono text-12 text-text-muted">{{
            m.error
          }}</span>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
