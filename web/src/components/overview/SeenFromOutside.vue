<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowDown, ArrowRight, ArrowUp, Globe, Minus } from '@lucide/vue';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import UptimeBars from '@/components/uptime/UptimeBars.vue';
import { usePolling } from '@/composables/usePolling';
import type { Monitor } from '@/lib/uptime';
import { useUptimeStore } from '@/stores/uptime';

// Overview's "Seen from outside" (1.15.0, design 11): the addresses served from this cluster or
// fleet (or checked from it), each with its last 24 hours, the down ones marked, and the way to
// Uptime. No row when no monitor is linked here. Read from the Uptime store (at most every 30 s).
const props = defineProps<{ clusterId: string; kind: 'kubernetes' | 'server' }>();
const { t } = useI18n();
const uptime = useUptimeStore();
const read = () => uptime.ensure().catch(() => undefined);
onMounted(() => void read());
usePolling(read, 30_000).start();

const ORDER: Record<Monitor['state'], number> = {
  down: 0,
  slow: 1,
  not_checked: 2,
  waiting: 3,
  up: 4,
  paused: 5,
};
const linked = computed(() =>
  [...uptime.linked(props.clusterId)].sort(
    (a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name),
  ),
);
const down = computed(() => linked.value.filter((m) => m.state === 'down').length);
const up = computed(
  () => linked.value.filter((m) => m.state === 'up' || m.state === 'slow').length,
);
/** At most eight tiles; Uptime has the rest. */
const MAX = 8;
const tiles = computed(() => linked.value.slice(0, MAX));
</script>

<template>
  <section
    v-if="linked.length"
    class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-4 md:px-5"
    aria-labelledby="seen-from-outside"
    data-testid="seen-from-outside"
  >
    <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id="seen-from-outside" class="flex items-center gap-2 text-14 font-semibold text-text">
        <Globe class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
        {{ $t('overview.seen.title') }}
      </h2>
      <!-- On phones the sentence takes its own row under the title and the link. -->
      <p
        class="min-w-0 flex-1 text-13 text-text-muted max-md:order-last max-md:basis-full"
        data-testid="seen-line"
      >
        {{ $t(`overview.seen.line.${kind}`, { n: linked.length, up }, linked.length)
        }}<template v-if="down"
          >,
          <span class="font-semibold text-critical-text">{{
            $t('overview.seen.down', { n: down })
          }}</span></template
        >
      </p>
      <RouterLink
        :to="{ name: 'uptime', query: { cluster: clusterId } }"
        class="inline-flex min-h-9 items-center gap-1 text-13 font-medium text-link hover:text-primary-hover max-lg:min-h-11 max-md:ml-auto"
        data-testid="seen-open"
      >
        {{ $t('overview.seen.open') }}<ArrowRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </header>
    <ul class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
      <li v-for="m in tiles" :key="m.id">
        <RouterLink
          :to="{ name: 'uptime-monitor', params: { id: m.id }, query: { cluster: clusterId } }"
          :class="[
            'flex min-h-12 items-center gap-3 rounded-control border bg-surface-2 px-3 py-2 transition-colors hover:bg-surface-3',
            m.state === 'down' ? 'border-critical/60' : 'border-border',
          ]"
          :data-state="m.state"
          data-testid="seen-tile"
        >
          <span
            :class="[
              'flex size-7 shrink-0 items-center justify-center rounded-full',
              m.state === 'down'
                ? 'bg-critical/15 text-critical-text'
                : m.state === 'up' || m.state === 'slow'
                  ? 'bg-ok/15 text-ok-text'
                  : 'bg-surface-3 text-text-muted',
            ]"
          >
            <ArrowDown v-if="m.state === 'down'" class="size-3.5" aria-hidden="true" />
            <ArrowUp
              v-else-if="m.state === 'up' || m.state === 'slow'"
              class="size-3.5"
              aria-hidden="true"
            />
            <Minus v-else class="size-3.5" aria-hidden="true" />
            <span class="sr-only">{{
              m.state === 'down'
                ? t('overview.seen.isDown')
                : t(`uptime.state.${m.state}`, { d: '' })
            }}</span>
          </span>
          <span class="min-w-0 shrink truncate text-14 font-semibold text-text" :title="m.name">{{
            m.name
          }}</span>
          <UptimeBars
            :bars="m.last24h"
            :label="t('overview.seen.bars', { name: m.name })"
            class="ml-auto min-w-16 flex-1"
          />
        </RouterLink>
      </li>
    </ul>
    <RouterLink
      v-if="linked.length > MAX"
      :to="{ name: 'uptime', query: { cluster: clusterId } }"
      class="inline-flex min-h-9 items-center self-start text-13 text-text-muted hover:text-text max-lg:min-h-11"
    >
      {{ $t('overview.seen.more', { n: linked.length - MAX }) }}
    </RouterLink>
  </section>
</template>
