<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowUpFromLine,
  Box,
  Calendar,
  CalendarClock,
  CircleCheck,
  CircleX,
  FileCog,
  Layers,
  Network,
  Power,
  RefreshCw,
  RotateCcw,
  Server,
} from '@lucide/vue';
import type { WhatChangedChange, WhatChangedStory } from '@watchlog/api-types';
import { computed, ref, type Component } from 'vue';
import { useI18n } from 'vue-i18n';
import { PILL } from '@/lib/all-clusters-board';
import { hhmm } from '@/lib/what-changed';
import { aroundChanges, changeLine, isLinked } from '@/lib/what-changed-verdict';

// "Changed around then": every change from 30 minutes before the first move to 5 minutes after
// (the story brings the whole episode's), newest first, in the platform's words; the change linked to what moved carries "linked".
const props = defineProps<{
  story: WhatChangedStory;
  kind: 'kubernetes' | 'server';
}>();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

const ICONS: Record<WhatChangedChange['kind'], Component> = {
  rollout: ArrowUpFromLine,
  image: ArrowUpFromLine,
  release: ArrowUpFromLine,
  scale: RefreshCw,
  compose: Layers,
  recreate: RotateCcw,
  node: Server,
  service_start: RotateCcw,
  service_restart: RotateCcw,
  service_failed: CircleX,
  unit_changed: FileCog,
  job_run: CalendarClock,
  external: Calendar,
  port_down: Network,
  port_up: Network,
  port_speed: Network,
  port_errors: Network,
  uplink_errors: Network,
  device_reboot: Power,
};

/** Changes shown before "Show all": the linked one is always among them. */
const SHOWN = 6;
const showAll = ref(false);
const changes = computed(() =>
  aroundChanges(props.story.changes, props.story.rows, props.story.change)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((c) => {
      const linked = isLinked(c, props.story.change);
      const where =
        c.kind === 'external'
          ? c.facts.source
            ? t('whatChanged.ep.around.pipeline', { source: String(c.facts.source) })
            : t('whatChanged.ep.around.yourPipeline')
          : (c.namespace ?? c.host ?? '');
      const sub = [where, linked ? '' : t('whatChanged.ep.around.notLinked')]
        .filter(Boolean)
        .join(' · ');
      return { c, linked, title: changeLine(c, tr), sub, icon: ICONS[c.kind] ?? Box };
    }),
);
// The newest first, keeping the linked change in view however far down it is.
const shown = computed(() => {
  if (showAll.value || changes.value.length <= SHOWN) return changes.value;
  const top = changes.value.slice(0, SHOWN);
  const linked = changes.value.find((x) => x.linked);
  return linked && !top.includes(linked) ? [...top.slice(0, SHOWN - 1), linked] : top;
});
</script>

<template>
  <section
    class="min-w-0 overflow-hidden rounded-2xl border border-page-hairline bg-page-panel"
    aria-labelledby="wc-around-title"
    :data-kind="kind"
    data-testid="wc-around"
  >
    <div class="px-5 pt-4.5 pb-3">
      <h2 id="wc-around-title" class="text-16 font-bold tracking-[-0.01em] text-page-text">
        {{ $t('whatChanged.ep.around.title') }}
      </h2>
      <p class="text-[12.5px] text-page-muted" data-testid="wc-around-sub">
        {{ $t(`whatChanged.ep.around.${kind}`) }}
      </p>
    </div>
    <p
      v-if="!changes.length"
      class="border-t border-page-hairline px-5 py-3 text-13 text-page-muted"
      data-testid="wc-around-empty"
    >
      {{ $t('whatChanged.ep.around.empty') }}
    </p>
    <ul v-else data-testid="wc-around-list">
      <li
        v-for="(x, i) in shown"
        :key="i"
        class="flex items-center gap-3 border-t border-page-hairline px-5 py-2.75"
        :data-kind="x.c.kind"
        :data-linked="x.linked"
        data-testid="wc-around-change"
      >
        <span class="w-11 shrink-0 font-mono text-[12.5px] text-page-muted">{{
          hhmm(x.c.at)
        }}</span>
        <component :is="x.icon" class="size-3.75 shrink-0 text-page-body" aria-hidden="true" />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-14 font-medium text-page-text [overflow-wrap:anywhere]">{{
            x.title
          }}</span>
          <span v-if="x.sub" class="text-[12.5px] text-page-muted [overflow-wrap:anywhere]">{{
            x.sub
          }}</span>
        </span>
        <span
          v-if="x.linked"
          :class="[PILL, 'h-6 shrink-0 px-2 text-[11.5px]']"
          data-testid="wc-around-linked"
        >
          <CircleCheck class="size-3.5 shrink-0 text-wc-green" aria-hidden="true" />
          {{ $t('whatChanged.ep.around.linked') }}
        </span>
      </li>
    </ul>
    <button
      v-if="changes.length > SHOWN"
      type="button"
      class="w-full border-t border-page-hairline px-5 py-2.5 text-left max-md:min-h-11 text-13 font-medium text-page-body hover:bg-page-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-page-text"
      :aria-expanded="showAll"
      data-testid="wc-around-more"
      @click="showAll = !showAll"
    >
      {{
        showAll
          ? $t('whatChanged.ep.around.fewer')
          : $t('whatChanged.ep.around.all', { n: changes.length })
      }}
    </button>
  </section>
</template>
