<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { WhatChangedChange } from '@watchlog/api-types';
import {
  ArrowUpFromLine,
  Box,
  CircleX,
  Clock,
  FileCode,
  FileCog,
  Layers,
  Network,
  RefreshCw,
  Rocket,
  Scaling,
  Server,
  Ship,
} from '@lucide/vue';
import { computed, reactive, type Component } from 'vue';
import { PILL } from '@/lib/all-clusters-board';
import { hhmm } from '@/lib/what-changed';
import { groupChanges, type GroupId, type Platform } from '@/lib/what-changed-quiet';

// What WatchLog saw happen in the window while nothing left its usual range (the quiet page):
// the changes by kind in the platform's words, each kind with its count and its names as
// chips ("cron.hourly ×6", a lone service start with its time); a kind with none says so.
const props = defineProps<{
  changes: WhatChangedChange[];
  kind: Platform;
  /** The window, in hours: "last 6 hours". */
  hours: number;
}>();

/** Chips shown before "+N more". */
const CHIPS = 8;
const ICONS: Record<GroupId, Component> = {
  rollouts: Rocket,
  images: Layers,
  scaling: Scaling,
  nodes: Server,
  ci: ArrowUpFromLine,
  helm: Ship,
  runs: Clock,
  services: RefreshCw,
  failed: CircleX,
  containers: Box,
  units: FileCog,
  executables: FileCode,
  network: Network,
};
const groups = computed(() => groupChanges(props.changes, props.kind));
const n = computed(() => Math.max(1, Math.round(props.hours)));
const open = reactive(new Set<GroupId>());
const toggle = (id: GroupId) => (open.has(id) ? open.delete(id) : open.add(id));
</script>

<template>
  <section
    class="min-w-0 overflow-hidden rounded-2xl border border-page-hairline bg-page-panel"
    aria-labelledby="wc-on-title"
    data-testid="wc-on-cluster"
  >
    <div class="px-5 pt-4.5 pb-3 max-md:px-4">
      <h2 id="wc-on-title" class="text-16 font-bold tracking-[-0.01em] text-page-text">
        {{ $t(`whatChanged.calm.on.${kind}`, { n }, n) }}
      </h2>
      <p class="text-13 text-page-muted">{{ $t('whatChanged.calm.on.sub') }}</p>
    </div>
    <ul>
      <li
        v-for="g in groups"
        :key="g.id"
        class="border-t border-page-hairline px-5 py-3 max-md:px-4"
        data-testid="wc-on-group"
        :data-group="g.id"
      >
        <div class="flex items-center gap-2.5 text-14 font-medium text-page-text">
          <component
            :is="ICONS[g.id]"
            class="size-[15px] shrink-0 text-page-body"
            aria-hidden="true"
          />
          <span class="min-w-0">{{ $t(`whatChanged.calm.on.group.${g.id}`) }}</span>
          <span class="font-mono text-13 text-page-muted" data-testid="wc-on-count">{{
            g.count.toLocaleString('en')
          }}</span>
        </div>
        <p v-if="!g.chips.length" class="mt-2 ml-[25px] text-13 text-page-muted">
          {{ $t('whatChanged.calm.on.none') }}
        </p>
        <div v-else class="mt-2 ml-[25px] flex flex-wrap gap-1.5 max-md:ml-0">
          <span
            v-for="c in open.has(g.id) ? g.chips : g.chips.slice(0, CHIPS)"
            :key="c.name"
            :class="[PILL, 'h-7 max-w-full min-w-0']"
            data-testid="wc-on-chip"
          >
            <span class="min-w-0 truncate">{{ c.name }}</span>
            <span class="shrink-0 font-mono text-page-muted">{{
              c.at ? hhmm(c.at) : $t('whatChanged.calm.on.times', { n: c.count })
            }}</span>
          </span>
          <button
            v-if="g.chips.length > CHIPS"
            type="button"
            class="inline-flex h-7 items-center rounded-full border border-dashed border-border px-2.5 text-13 text-page-muted hover:text-page-text max-lg:min-h-11"
            :aria-expanded="open.has(g.id)"
            data-testid="wc-on-more"
            @click="toggle(g.id)"
          >
            {{
              open.has(g.id)
                ? $t('whatChanged.calm.on.less')
                : $t('whatChanged.calm.on.more', { n: g.chips.length - CHIPS })
            }}
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>
