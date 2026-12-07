<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { WhatChangedRecent } from '@watchlog/api-types';
import { Activity, ChevronRight, CircleCheck, CircleMinus } from '@lucide/vue';
import { useI18n } from 'vue-i18n';
import { hhmm } from '@/lib/what-changed';
import { causeDoneText, shortDay } from '@/lib/what-changed-quiet';
import { storyText } from '@/lib/what-changed-story';

// The last times something changed (the quiet page): the last 7 days' episodes, newest first,
// at most 5, each a row: when and how many things moved, the sentence, the likely cause or
// "No clear cause". A row opens its episode (the page selects it).
type Episode = WhatChangedRecent['episodes'][number];
const props = defineProps<{ episodes: Episode[]; nowMs: number }>();
const emit = defineEmits<{ select: [episode: { from: string; to: string | null }] }>();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

function when(e: Episode): string {
  const day = shortDay(Date.parse(e.from), props.nowMs) ?? t('whatChanged.day.today');
  return e.to
    ? t('whatChanged.calm.last.range', { day, from: hhmm(e.from), to: hhmm(e.to) })
    : t('whatChanged.calm.last.since', { day, from: hhmm(e.from) });
}
</script>

<template>
  <section
    class="min-w-0 overflow-hidden rounded-2xl border border-page-hairline bg-page-panel"
    aria-labelledby="wc-last-title"
    data-testid="wc-last-times"
  >
    <div class="px-5 pt-4.5 pb-3 max-md:px-4">
      <h2 id="wc-last-title" class="text-16 font-bold tracking-[-0.01em] text-page-text">
        {{ $t('whatChanged.calm.last.title') }}
      </h2>
      <p class="text-13 text-page-muted">{{ $t('whatChanged.calm.last.sub') }}</p>
    </div>
    <p
      v-if="!episodes.length"
      class="border-t border-page-hairline px-5 py-4 text-14 text-page-muted max-md:px-4"
      data-testid="wc-last-none"
    >
      {{ $t('whatChanged.calm.last.none') }}
    </p>
    <ul v-else>
      <li v-for="e in episodes" :key="e.from" class="border-t border-page-hairline">
        <button
          type="button"
          class="flex w-full items-start gap-3.5 px-5 py-3.5 text-left hover:bg-page-raised focus-visible:-outline-offset-2 max-md:px-4"
          data-testid="wc-last-row"
          @click="emit('select', { from: e.from, to: e.to })"
        >
          <Activity class="mt-0.5 size-4 shrink-0 text-wc-amber" aria-hidden="true" />
          <span class="flex min-w-0 flex-auto flex-col">
            <span class="text-13 text-page-muted"
              ><span class="font-mono" data-testid="wc-last-when">{{ when(e) }}</span> ·
              {{ $t('whatChanged.calm.last.moved', { n: e.count }, e.count) }}</span
            >
            <span
              class="mt-0.5 text-14 leading-[1.45] font-medium break-words text-page-text"
              data-testid="wc-last-story"
              >{{ storyText(e.clauses, tr) }}</span
            >
            <span
              v-if="e.cause"
              class="mt-1 flex items-center gap-1.5 text-13 text-page-muted"
              data-testid="wc-last-cause"
            >
              <CircleCheck class="size-[13px] shrink-0 text-wc-green" aria-hidden="true" />
              {{ $t('whatChanged.calm.last.cause', { change: causeDoneText(e.cause, tr) }) }}
            </span>
            <span
              v-else
              class="mt-1 flex items-center gap-1.5 text-13 text-page-muted"
              data-testid="wc-last-nocause"
            >
              <CircleMinus class="size-[13px] shrink-0 text-page-faint" aria-hidden="true" />
              {{ $t('whatChanged.calm.last.noCause') }}
            </span>
          </span>
          <ChevronRight class="mt-0.5 size-4 shrink-0 text-page-faint" aria-hidden="true" />
        </button>
      </li>
    </ul>
  </section>
</template>
