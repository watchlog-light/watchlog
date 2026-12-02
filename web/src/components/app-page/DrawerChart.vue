<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { TONE, type Tone } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';
import ChartPlot, { type PlotMarker, type PlotSeries } from './ChartPlot.vue';
import { tickLabel } from '@/lib/plot-scale';

// A drawer's chart (1.6.1, ADR-252): any line or stacked panel of an item page, drawn with the
// page's plot (hover, axes, the changes as pills, dragging chooses the page's period) in the
// page's colours (answered fine green, 4xx amber, 5xx red, latency violet; status classes
// stacked), each legend item with its current value. 150 px tall, nothing below it but the next
// block.
type Series = PanelOf<'line'>;
const props = defineProps<{ panel: Series; window: [number, number]; markers?: PlotMarker[] }>();
const emit = defineEmits<{ zoom: [from: number, to: number] }>();
const { t } = useI18n();

const CLASS_TONE: Record<string, Tone> = {
  '1xx': 'green',
  '2xx': 'green',
  '3xx': 'green',
  '4xx': 'amber',
  '499': 'amber',
  '5xx': 'red',
};
const PALETTE: Tone[] = ['violet', 'blue', 'green', 'amber'];
const STACK_ORDER = ['1xx', '2xx', '3xx', '4xx', '499', '5xx'];

const series = computed<PlotSeries[]>(() => {
  const stack = props.panel.kind === 'stack';
  let k = 0;
  const list = props.panel.series.map((s, i) => {
    const name = s.nameKey ? t(s.nameKey) : (s.name ?? '');
    const cls = s.name ?? '';
    const latency = props.panel.unit === 'seconds' && props.panel.series.length === 1;
    const tone: Tone =
      CLASS_TONE[cls] ??
      (s.severity === 'critical' || s.severity === 'warning'
        ? 'red'
        : latency
          ? 'violet'
          : PALETTE[k++ % PALETTE.length]!);
    return {
      id: `${i}-${cls || name}`,
      name,
      tone,
      points: s.points,
      stacked: stack,
      order: STACK_ORDER.indexOf(cls),
    };
  });
  // Status classes stacked bottom up: answered fine, then 4xx, then 5xx.
  if (stack) list.sort((a, b) => (a.order < 0 ? 99 : a.order) - (b.order < 0 ? 99 : b.order));
  return list.map((x, i) => {
    const { order, ...s } = x;
    void order;
    return { ...s, gradient: stack && i === 0 };
  });
});
const last = (pts: (number | null)[][]) => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1] as number;
  return null;
};
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="drawer-chart">
    <div class="flex flex-wrap items-baseline gap-x-3.5 gap-y-1 text-13">
      <span class="text-[15px] font-semibold text-page-text">{{ $t(panel.title) }}</span>
      <span
        v-for="s in series"
        :key="s.id"
        class="inline-flex items-baseline gap-1.5"
        data-testid="drawer-legend"
      >
        <span :style="{ color: TONE[s.tone] }" aria-hidden="true">{{ s.stacked ? '●' : '━' }}</span>
        <span class="text-page-muted">{{ s.name }}</span>
        <span class="font-semibold text-page-text tabular-nums">{{
          last(s.points) === null ? '–' : tickLabel(last(s.points)!, panel.unit)
        }}</span>
      </span>
    </div>
    <ChartPlot
      :series="series"
      :unit="panel.unit"
      :window="window"
      :markers="markers ?? []"
      :height="150"
      y-axis
      :total-label="panel.kind === 'stack' ? $t('integrations.nginx.page.chart.all') : undefined"
      :label="$t(panel.title)"
      :empty-text="panel.zeroKey ? $t(panel.zeroKey) : undefined"
      @zoom="(a, b) => emit('zoom', a, b)"
    />
  </div>
</template>
