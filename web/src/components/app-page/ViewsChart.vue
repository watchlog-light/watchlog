<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Info } from '@lucide/vue';
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { TONE } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';
import ChartPlot from './ChartPlot.vue';

// The application page's large chart (1.6, ADR-252; the designs NginxNew and MongoChartViews):
// a switch between its views (Status, Latency, …), the legend (click one to show it alone),
// and the shared plot (ChartPlot) with the changes as pills, the tooltip and dragging to
// choose a period every section below follows. Shared: another application gives it its own
// views.
type Chart = PanelOf<'chart'>;
type View = Chart['views'][number];

const props = defineProps<{ panel: Chart; view: string; window: [number, number] }>();
const emit = defineEmits<{ 'update:view': [id: string]; zoom: [from: number, to: number] }>();
const { t } = useI18n();

const current = computed<View>(
  () => props.panel.views.find((v) => v.id === props.view) ?? props.panel.views[0]!,
);
// A series is named by WatchLog's words (nameKey) or by the data (a queue, a group: name).
const seriesName = (s: { id: string; nameKey?: string; name?: string }) =>
  s.nameKey ? t(s.nameKey) : (s.name ?? s.id);
// Click a legend item: that series alone; again: all of them. Per view.
const alone = ref<string | null>(null);
watch(
  () => props.view,
  () => (alone.value = null),
);
const series = computed(() =>
  current.value.series
    .filter((s) => (alone.value ? s.id === alone.value : true))
    .map((s) => ({ ...s, name: seriesName(s) })),
);

// "Drag on the chart…" in words the first three times, then behind a small icon (1.6.1).
const HINT = 'watchlog.chartHint';
const hintWords = ref(false);
onMounted(() => {
  const n = Number(localStorage.getItem(HINT) ?? 0);
  hintWords.value = n < 3;
  localStorage.setItem(HINT, String(n + 1));
});
</script>

<template>
  <section
    class="rounded-[18px] bg-page-panel px-6 pt-[22px] pb-3.5 shadow-page-panel max-md:px-4"
    data-testid="views-chart"
    :data-view="current.id"
  >
    <div class="mb-3 flex flex-wrap items-center gap-x-[18px] gap-y-2 text-13">
      <div
        v-if="panel.views.length > 1"
        role="radiogroup"
        :aria-label="$t('appPage.chart.views')"
        class="flex max-w-full gap-0.5 overflow-x-auto rounded-[11px] bg-page-bg p-1 text-[13.5px]"
      >
        <button
          v-for="v in panel.views"
          :key="v.id"
          type="button"
          role="radio"
          :aria-checked="v.id === current.id"
          :class="[
            'rounded-[8px] px-3 py-1.5 whitespace-nowrap max-lg:min-h-11',
            v.id === current.id
              ? 'bg-page-hairline font-semibold text-page-text'
              : 'text-page-muted hover:text-page-text',
          ]"
          :data-testid="`chart-view-${v.id}`"
          @click="emit('update:view', v.id)"
        >
          {{ $t(v.titleKey) }}
        </button>
      </div>
      <span v-else class="text-16 font-semibold text-page-text">{{ $t(current.titleKey) }}</span>
      <div
        class="flex flex-wrap items-center gap-x-[18px] gap-y-1"
        role="group"
        :aria-label="$t('appPage.chart.legend')"
      >
        <button
          v-for="s in current.series"
          :key="s.id"
          type="button"
          :aria-pressed="alone === s.id"
          class="max-lg:min-h-11 max-lg:min-w-11"
          :class="['inline-flex items-center gap-1.5', alone && alone !== s.id ? 'opacity-40' : '']"
          :data-testid="`legend-${s.id}`"
          @click="alone = alone === s.id ? null : s.id"
        >
          <span :style="{ color: TONE[s.tone] }" aria-hidden="true">{{
            s.stacked ? '●' : '━'
          }}</span>
          <span class="text-page-muted">{{ seriesName(s) }}</span>
        </button>
      </div>
      <span
        class="ml-auto inline-flex items-center gap-1.5 text-page-muted max-lg:hidden"
        data-testid="chart-hint"
      >
        <span v-if="hintWords">{{ $t('appPage.chart.hintShort') }}</span>
        <span
          v-else
          class="inline-flex"
          tabindex="0"
          role="img"
          :title="$t('appPage.chart.hintShort')"
          :aria-label="$t('appPage.chart.hintShort')"
          data-testid="chart-hint-icon"
          ><Info class="size-4" aria-hidden="true"
        /></span>
      </span>
    </div>
    <ChartPlot
      :series="series"
      :unit="current.unit"
      :window="window"
      :markers="panel.markers"
      y-axis
      :total-label="current.totalKey ? $t(current.totalKey) : undefined"
      :label="$t('appPage.chart.aria', { view: $t(current.titleKey) })"
      :empty-text="current.emptyKey ? $t(current.emptyKey) : undefined"
      @zoom="(a, b) => emit('zoom', a, b)"
    />
  </section>
</template>
