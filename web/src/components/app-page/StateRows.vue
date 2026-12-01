<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { rowRate, rowSeconds, sevText } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';
import SparkLine from './SparkLine.vue';
import StatePill from './StatePill.vue';

// Rows with a state, worst first (1.6, ADR-255; the design's URLs): a short word, the name,
// a pill ("31% fail", "fine"), the rate, the p95 and a sparkline; each opens its drawer, and
// "All N …" opens the whole list.
const props = defineProps<{ panel: PanelOf<'rows'> }>();
const emit = defineEmits<{ open: [id: string]; all: [] }>();
const { t } = useI18n();
const spark = (s: string | undefined) =>
  s === 'critical'
    ? 'var(--page-red)'
    : s === 'warning'
      ? 'var(--page-amber)'
      : 'var(--page-neutral)';
void props;
void t;
</script>

<template>
  <div class="rounded-[18px] bg-page-panel px-3 py-2.5 shadow-page-panel" data-testid="state-rows">
    <p v-if="!panel.rows.length" class="px-2.5 py-3 text-14 text-page-muted">
      {{ $t('appPage.rows.none') }}
    </p>
    <button
      v-for="r in panel.rows"
      :key="r.id"
      type="button"
      class="flex w-full items-center gap-3.5 rounded-[12px] px-2.5 py-3 text-left hover:bg-page-raised max-md:gap-2.5"
      data-testid="state-row"
      :data-id="r.id"
      @click="emit('open', r.id)"
    >
      <span
        v-if="r.method !== undefined"
        class="w-[38px] shrink-0 font-mono text-11 font-medium text-page-muted uppercase"
        >{{ r.method }}</span
      >
      <span class="min-w-0 flex-auto truncate font-mono text-14 text-page-text"
        >{{ r.name
        }}<span v-if="r.sub" class="ml-2 font-sans text-12 text-page-muted">{{ r.sub }}</span></span
      >
      <StatePill :severity="r.pill.severity">{{
        $t(r.pill.text.key, r.pill.text.values ?? {})
      }}</StatePill>
      <span class="w-16 shrink-0 text-right text-14 text-page-muted tabular-nums max-md:hidden">{{
        rowRate(r.rate)
      }}</span>
      <span
        class="w-[62px] shrink-0 text-right text-14 tabular-nums"
        :style="{ color: sevText(r.severity) }"
        >{{ rowSeconds(r.p95) }}</span
      >
      <SparkLine :points="r.spark ?? []" :color="spark(r.severity)" class="max-lg:hidden" />
    </button>
    <button
      v-if="panel.more && panel.total"
      type="button"
      class="block px-2.5 pt-3 pb-2 text-14 font-semibold max-lg:min-h-11 text-page-green-text hover:text-page-green-hover"
      data-testid="rows-all"
      @click="emit('all')"
    >
      {{ $t(panel.more.key, { n: panel.total }) }} →
    </button>
  </div>
</template>
