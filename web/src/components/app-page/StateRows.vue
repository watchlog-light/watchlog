<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { bigNumber, rowRate, rowSeconds, sevText, pluralOf } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';
import SparkLine from './SparkLine.vue';
import StatePill from './StatePill.vue';

// Rows with a state, worst first (1.6, ADR-252; the design's URLs): a short word, the name,
// a pill ("31% fail", "fine"), the rate and the p95 (or up to three numbers in their own units)
// and a sparkline; each opens its drawer, and "All N …" opens the whole list.
type Row = PanelOf<'rows'>['rows'][number];
const props = defineProps<{ panel: PanelOf<'rows'>; noneKey?: string }>();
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
/** A number in its unit, as a row says it: "12/s", "840 ms", "31%", "1.2 GB". */
function cell(v: { value: number | null; unit: string }): string {
  if (v.value === null) return '–';
  if (v.unit === 'per_second') return rowRate(v.value);
  if (v.unit === 'seconds') return rowSeconds(v.value);
  const b = bigNumber(v.value, v.unit);
  return `${b.n}${b.u}`;
}
const values = (r: Row) =>
  (r.values ?? []).map((v, i, all) => ({
    text: cell(v),
    color: sevText(
      v.severity ?? (i === all.length - 1 ? r.severity : undefined),
      i === all.length - 1 ? 'var(--page-text)' : 'var(--page-muted)',
    ),
    last: i === all.length - 1,
  }));
</script>

<template>
  <div
    class="@container rounded-[18px] bg-page-panel px-3 py-2.5 shadow-page-panel"
    data-testid="state-rows"
  >
    <p v-if="!panel.rows.length" class="px-2.5 py-3 text-14 text-page-muted">
      <!-- Why there are none and what fills it (the panel's missing or note: "the URLs need the
           access log"), else the definition's words. -->
      <template v-if="panel.missing ?? panel.note">{{
        $t(
          (panel.missing ?? panel.note)!.key,
          (panel.missing ?? panel.note)!.values ?? {},
          pluralOf((panel.missing ?? panel.note)!.values),
        )
      }}</template>
      <template v-else>{{ $t(noneKey ?? 'appPage.rows.none') }}</template>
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
      <!-- A name keeps at least min(16ch, 30%) of the row. -->
      <span class="min-w-[min(16ch,30%)] flex-auto truncate font-mono text-14 text-page-text"
        >{{ r.name
        }}<span v-if="r.sub" class="ml-2 font-sans text-12 text-page-muted">{{ r.sub }}</span></span
      >
      <StatePill :severity="r.pill.severity">{{
        $t(r.pill.text.key, r.pill.text.values ?? {}, pluralOf(r.pill.text.values))
      }}</StatePill>
      <template v-if="r.values">
        <span
          v-for="(v, i) in values(r)"
          :key="i"
          :class="[
            'w-16 shrink-0 text-right text-14 whitespace-nowrap tabular-nums',
            v.last ? '' : 'max-md:hidden',
          ]"
          :style="{ color: v.color }"
          data-testid="state-row-value"
          >{{ v.text }}</span
        >
      </template>
      <template v-else>
        <span class="w-16 shrink-0 text-right text-14 text-page-muted tabular-nums max-md:hidden">{{
          rowRate(r.rate ?? null)
        }}</span>
        <span
          class="w-[62px] shrink-0 text-right text-14 tabular-nums"
          :style="{ color: sevText(r.severity) }"
          >{{ rowSeconds(r.p95 ?? null) }}</span
        >
      </template>
      <!-- Rows with their own numbers drop the trend line in a narrow section (a half-width pair),
           so the name keeps its room; it never shrinks to a dash. -->
      <SparkLine
        :points="r.spark ?? []"
        :color="spark(r.severity)"
        :class="['max-lg:hidden', r.values ? '@max-[40rem]:hidden' : '']"
      />
    </button>
    <button
      v-if="panel.more && panel.total"
      type="button"
      class="block px-2.5 pt-3 pb-2 text-14 font-semibold max-lg:min-h-11 text-page-green-text hover:text-page-green-hover"
      data-testid="rows-all"
      @click="emit('all')"
    >
      {{ $t(panel.more.key, { n: panel.total }, panel.total) }} →
    </button>
  </div>
</template>
