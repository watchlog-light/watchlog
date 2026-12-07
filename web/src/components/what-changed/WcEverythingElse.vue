<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { WhatChangedLive } from '@watchlog/api-types';
import { Activity, CircleCheck } from '@lucide/vue';
import { computed, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { PILL } from '@/lib/all-clusters-board';
import { kindCounts, things, usualHour, type KindCount } from '@/lib/what-changed-gauge';
import { readyParts } from '@/lib/what-changed-learning';
import WcRightNow, { THING_ICON } from './WcRightNow.vue';

// "Everything else is as usual" (1.10.0), under an episode: one line, "248 of 251 metrics are
// inside their usual range for a Tuesday at 15:00", the metrics still learning and when they
// are ready, and a neutral pill per kind of thing with its count; only the pill's small icon
// has colour (green check, amber when something of that kind is outside, the episode's own
// series in `exclude` aside). "Show them all" lists every thing's gauges below, in place.
const props = defineProps<{
  live: WhatChangedLive | null;
  kind: 'kubernetes' | 'server';
  hideOwn: boolean;
  /** Metrics still learning their week (the page's learning strip), and when they are ready. */
  learningCount: number;
  readyAt: string | null;
  nowMs: number;
  /** Live series ids the episode above already shows: they don't turn a pill amber. */
  exclude?: string[];
}>();
const emit = defineEmits<{ open: [id: string] }>();
const { t, locale } = useI18n();
const tr = (k: string, v?: Record<string, unknown>) => t(k, v ?? {});
const titleId = useId();
const showing = ref(false);

const view = computed(() => things(props.live?.series ?? [], props.kind, props.hideOwn, tr));
const kinds = computed(() =>
  kindCounts(view.value.things, props.kind, new Set(props.exclude ?? [])),
);
const othersOutside = computed(() => kinds.value.some((k) => k.outside > 0));
const hour = computed(() => usualHour(props.nowMs, locale.value));
const line = computed(() =>
  t('whatChanged.now.else.line', {
    inside: view.value.counts.inside.toLocaleString('en'),
    total: view.value.counts.total.toLocaleString('en'),
    ...hour.value,
  }),
);
const learning = computed(() => {
  const n = props.learningCount;
  if (!(n > 0)) return '';
  const ready = props.readyAt ? Date.parse(props.readyAt) : NaN;
  return Number.isFinite(ready)
    ? t(
        'whatChanged.now.else.learning',
        { n: n.toLocaleString('en'), date: readyParts(ready, locale.value).date },
        n,
      )
    : t('whatChanged.now.else.learningSoon', { n: n.toLocaleString('en') }, n);
});
const pillAria = (k: KindCount) =>
  t(k.outside ? 'whatChanged.now.else.pillOut' : 'whatChanged.now.else.pillAll', {
    kind: t(`whatChanged.now.kinds.${k.kind}`),
    n: k.things.toLocaleString('en'),
  });
</script>

<template>
  <section
    class="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-page-hairline bg-page-panel"
    :aria-labelledby="titleId"
    data-testid="wc-else"
  >
    <div class="px-[22px] py-[18px] max-md:px-4">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div class="min-w-0">
          <h2 :id="titleId" class="text-16 font-bold tracking-[-0.01em] text-page-text">
            {{
              $t(othersOutside ? 'whatChanged.now.else.titleSome' : 'whatChanged.now.else.title')
            }}
          </h2>
          <p class="text-13 text-page-muted" data-testid="wc-else-line">
            {{ [line, learning].filter(Boolean).join(' ') }}
          </p>
        </div>
        <button
          type="button"
          class="inline-flex min-h-9 items-center justify-center rounded-[9px] border border-page-neutral px-3.5 text-13 font-medium text-page-text hover:bg-page-raised max-md:min-h-11"
          :aria-expanded="showing"
          data-testid="wc-else-toggle"
          @click="showing = !showing"
        >
          {{ $t(showing ? 'whatChanged.now.else.hide' : 'whatChanged.now.else.showAll') }}
        </button>
      </div>
      <ul v-if="kinds.length" class="mt-3.5 flex flex-wrap gap-2" data-testid="wc-else-pills">
        <li
          v-for="k in kinds"
          :key="k.kind"
          :class="[PILL, 'h-8 font-medium']"
          :aria-label="pillAria(k)"
          :data-kind="k.kind"
          :data-outside="k.outside"
          data-testid="wc-else-pill"
        >
          <component
            :is="THING_ICON[k.kind]"
            class="size-3.5 shrink-0 text-page-muted"
            aria-hidden="true"
          />
          <span aria-hidden="true">{{ $t(`whatChanged.now.kinds.${k.kind}`) }}</span>
          <span class="font-mono text-page-muted" aria-hidden="true">{{
            k.things.toLocaleString('en')
          }}</span>
          <Activity v-if="k.outside" class="size-3.5 shrink-0 text-wc-amber" aria-hidden="true" />
          <CircleCheck v-else class="size-3.5 shrink-0 text-wc-green" aria-hidden="true" />
        </li>
      </ul>
    </div>
    <WcRightNow
      v-if="showing"
      :live="live"
      :kind="kind"
      :hide-own="hideOwn"
      :now-ms="nowMs"
      expanded
      embedded
      @open="emit('open', $event)"
    />
  </section>
</template>
