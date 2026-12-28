<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
import { ArrowRight, Box, Cog, Cpu, Layers, ListTree, Server } from '@lucide/vue';
import type { Component } from 'vue';
import type { ThingKind } from '@/lib/what-changed-gauge';

/** Each kind of thing's icon, here and on "Everything else"'s pills. */
export const THING_ICON: Record<ThingKind, Component> = {
  server: Server,
  service: Cog,
  process: ListTree,
  container: Box,
  application: Layers,
  node: Cpu,
  workload: Box,
  connection: ArrowRight,
};
</script>

<script setup lang="ts">
import type { WhatChangedLive } from '@watchlog/api-types';
import { Activity, ChevronRight, CircleCheck } from '@lucide/vue';
import { computed, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Skeleton from '@/components/ui/Skeleton.vue';
import { PILL } from '@/lib/all-clusters-board';
import {
  pillText,
  shownThings,
  things,
  THINGS_PAGE,
  usualHour,
  type Gauge,
  type GaugeState,
  type Thing,
} from '@/lib/what-changed-gauge';

// "Right now, against usual" (1.10.0): one row per thing (a server, a service, a workload …),
// each metric of it a gauge: the blue stretch is its usual range for this hour of the week,
// the dot its value now (green inside, half amber near the edge, amber outside, grey while
// still learning). The gauges of one metric share a scale. Things with something outside come
// first; the first 5 show, "Show all" lists the rest in place, 60 a page. A gauge opens its
// metric (`open` with the live series id). `embedded`: inside another card, without its own
// border and title.
const props = withDefaults(
  defineProps<{
    live: WhatChangedLive | null;
    kind: 'kubernetes' | 'server';
    hideOwn: boolean;
    nowMs: number;
    /** Start with every thing listed. */
    expanded?: boolean;
    /** Inside another card: no border, no title of its own. */
    embedded?: boolean;
  }>(),
  { expanded: false, embedded: false },
);
const emit = defineEmits<{ open: [id: string] }>();
const { t, locale } = useI18n();
const tr = (k: string, v?: Record<string, unknown>) => t(k, v ?? {});
const titleId = useId();

const view = computed(() => things(props.live?.series ?? [], props.kind, props.hideOwn, tr));
const open = ref(props.expanded);
const pages = ref(1);
watch(
  () => props.expanded,
  (v) => {
    open.value = v;
    pages.value = 1;
  },
);
const count = computed(() => shownThings(view.value.things.length, open.value, pages.value));
const visible = computed(() => view.value.things.slice(0, count.value));
const rest = computed(() => view.value.things.length - count.value);
const hour = computed(() => usualHour(props.nowMs, locale.value));
const allInside = computed(() => !view.value.counts.near && !view.value.counts.outside);

const DOT: Record<GaugeState, string> = {
  inside: 'bg-wc-green',
  near: 'bg-wc-amber-half',
  outside: 'bg-wc-amber',
  learning: 'bg-page-faint',
};

const context = (th: Thing) =>
  [t(`whatChanged.now.kind.${th.kind}`), th.where].filter(Boolean).join(' · ');
function gaugeAria(th: Thing, g: Gauge): string {
  const value = g.now ?? t('whatChanged.now.noValue');
  const state = [
    t(`whatChanged.now.state.${g.state}`),
    g.place.clamped && t(`whatChanged.now.clamped.${g.place.clamped}`),
  ]
    .filter(Boolean)
    .join(', ');
  return g.usual
    ? t('whatChanged.now.gaugeAria', {
        thing: th.name,
        metric: g.label,
        value,
        range: g.usual,
        state,
      })
    : t('whatChanged.now.gaugeAriaLearning', { thing: th.name, metric: g.label, value, state });
}
</script>

<template>
  <section
    :class="[
      'flex min-w-0 flex-col',
      embedded ? '' : 'overflow-hidden rounded-2xl border border-page-hairline bg-page-panel',
    ]"
    :aria-labelledby="embedded ? undefined : titleId"
    :aria-label="embedded ? $t('whatChanged.now.title') : undefined"
    data-testid="wc-now"
  >
    <div
      :class="[
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-[22px] pt-[18px] pb-3.5 max-md:px-4',
        embedded ? 'border-t border-page-hairline' : '',
      ]"
    >
      <div class="min-w-0">
        <h2
          v-if="!embedded"
          :id="titleId"
          class="text-16 font-bold tracking-[-0.01em] text-page-text"
        >
          {{ $t('whatChanged.now.title') }}
        </h2>
        <p class="text-13 text-page-muted" data-testid="wc-now-sub">
          {{ $t('whatChanged.now.sub', hour) }}
        </p>
      </div>
      <span
        v-if="view.counts.total"
        :class="[PILL, 'h-[30px] font-medium']"
        :data-all-inside="allInside"
        data-testid="wc-now-pill"
      >
        <CircleCheck
          v-if="allInside"
          class="size-[15px] shrink-0 text-wc-green"
          aria-hidden="true"
        />
        <Activity v-else class="size-[15px] shrink-0 text-wc-amber" aria-hidden="true" />
        {{ pillText(view.counts, tr) }}
      </span>
    </div>

    <div v-if="live === null" class="flex flex-col" aria-hidden="true">
      <div
        v-for="i in 3"
        :key="i"
        class="flex items-center gap-5 border-t border-page-hairline px-[22px] py-4 max-md:px-4"
      >
        <Skeleton shape="rect" class="h-9 w-48 max-md:w-full" />
        <Skeleton shape="rect" class="h-9 flex-1 max-md:hidden" />
      </div>
    </div>
    <p
      v-else-if="!view.things.length"
      class="border-t border-page-hairline px-[22px] py-4 text-14 text-page-muted max-md:px-4"
      data-testid="wc-now-none"
    >
      {{ $t('whatChanged.now.none') }}
    </p>
    <ul v-else class="flex flex-col" data-testid="wc-now-things">
      <li
        v-for="th in visible"
        :key="th.key"
        class="grid grid-cols-[250px_minmax(0,1fr)] items-center gap-x-5 gap-y-2.5 border-t border-page-hairline px-[22px] py-3.5 max-lg:grid-cols-1 max-md:px-4"
        :data-kind="th.kind"
        :data-outside="th.outside"
        data-testid="wc-now-thing"
      >
        <div class="flex min-w-0 items-center gap-2.5">
          <component
            :is="THING_ICON[th.kind]"
            class="size-4 shrink-0 text-page-muted"
            aria-hidden="true"
          />
          <span class="min-w-0">
            <span
              class="block truncate text-14 font-semibold text-page-text"
              :title="th.name"
              data-testid="wc-now-name"
              >{{ th.name }}</span
            >
            <span class="block truncate text-13 text-page-muted" data-testid="wc-now-context">{{
              context(th)
            }}</span>
          </span>
        </div>
        <div
          class="grid min-w-0 grid-cols-4 gap-x-[26px] gap-y-3 max-md:grid-cols-2 max-md:gap-x-5"
        >
          <button
            v-for="g in th.gauges"
            :key="g.id"
            type="button"
            class="-m-1.5 flex min-w-0 flex-col rounded-md p-1.5 text-left hover:bg-page-raised"
            :aria-label="gaugeAria(th, g)"
            :data-state="g.state"
            :data-clamped="g.place.clamped ?? undefined"
            data-testid="wc-now-gauge"
            @click="emit('open', g.id)"
          >
            <span class="flex min-w-0 justify-between gap-2 text-13">
              <span class="truncate text-page-muted">{{ g.label }}</span>
              <span class="shrink-0 font-mono text-page-text">{{ g.now ?? '–' }}</span>
            </span>
            <span
              class="relative mt-[7px] block h-1.5 rounded-full bg-page-grid"
              aria-hidden="true"
            >
              <span
                v-for="(stretch, i) in g.place.stretches"
                :key="i"
                class="absolute inset-y-0 rounded-full bg-wc-stretch"
                :style="{ left: `${stretch.left}%`, width: `${stretch.width}%` }"
              />
              <span
                v-if="g.place.dot !== null"
                :class="[
                  'absolute -top-[3px] size-2.5 rounded-full border-2 border-page-panel',
                  DOT[g.state],
                ]"
                :style="{ left: `calc(${g.place.dot}% - 5px)` }"
                data-testid="wc-now-dot"
              />
            </span>
            <span class="mt-1.5 block truncate font-mono text-12 text-page-muted">{{
              g.usual
                ? $t('whatChanged.now.usually', { range: g.usual })
                : $t('whatChanged.now.learning')
            }}</span>
          </button>
        </div>
      </li>
    </ul>

    <button
      v-if="!open && rest > 0"
      type="button"
      class="flex min-h-12 items-center justify-center gap-1.5 border-t border-page-hairline px-4 text-14 text-page-body hover:bg-page-raised hover:text-page-text"
      data-testid="wc-now-more"
      @click="open = true"
    >
      {{
        $t('whatChanged.now.showAll', {
          metrics: view.metrics.toLocaleString('en'),
          things: view.things.length.toLocaleString('en'),
        })
      }}
      <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
    </button>
    <div
      v-else-if="open && rest > 0"
      class="flex min-h-12 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-page-hairline px-4 text-14"
    >
      <span class="text-page-muted" data-testid="wc-now-shown">{{
        $t('whatChanged.now.shown', {
          shown: count.toLocaleString('en'),
          total: view.things.length.toLocaleString('en'),
        })
      }}</span>
      <button
        type="button"
        class="flex min-h-11 items-center gap-1.5 rounded-md px-2 text-page-body hover:bg-page-raised hover:text-page-text"
        data-testid="wc-now-page"
        @click="pages++"
      >
        {{ $t('whatChanged.now.showMore', { n: Math.min(THINGS_PAGE, rest) }) }}
        <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  </section>
</template>
