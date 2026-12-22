<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Info } from '@lucide/vue';
import type { AlertChart, AlertChartPanel } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import StateStrip from '@/components/alerts/StateStrip.vue';
import StateTimeline from '@/components/alerts/StateTimeline.vue';
import TimeSeriesChart, { type ChartMarker } from '@/components/charts/TimeSeriesChart.vue';
import SkeletonChart from '@/components/ui/SkeletonChart.vue';
import {
  chartAreas,
  chartMarkers,
  markerLegend,
  panelSeries,
  panelThresholds,
} from '@/lib/alert-chart';
import { formatValue, type Unit } from '@/lib/units';

// The chart of an alert (alert detail page) or of a rule's latest alert (rule editor
// preview): one panel per series group the rule defines (rule-charts.ts), with the
// thresholds the alert had, its markers, the firing period and earlier episodes. An alert on a
// state starts with its state strip (1.13, ADR-286); its line charts are shorter and their y
// axis fits the data and the thresholds rather than starting at 0.
const props = defineProps<{
  chart: AlertChart | null;
  severity: string;
  loading?: boolean;
  error?: boolean;
  /** More lines: the probable cause's moments (the alert detail page). */
  extraMarkers?: ChartMarker[];
  /** Inside the cause panel's card (1.12.0): no border or background of its own. */
  plain?: boolean;
  /** The cause's moments in a few words, on a state strip ("new release · 23:15"). */
  stripMarks?: { ts: number; label: string }[];
  /**
   * Under a state strip, the one usage chart the likely cause is about (ADR-287): `memory` or
   * `cpu`, with its limit line; none, the strip alone.
   */
  usage?: 'cpu' | 'memory' | null;
}>();
/**
 * Every panel empty and the whole window older than the metrics store keeps (ADR-313): one
 * line says why, in place of empty boxes.
 */
const aged = computed(() => {
  const c = props.chart;
  if (!c?.keptDays || !c.panels.length) return false;
  const empty = c.panels.every((p) =>
    p.kind === 'line'
      ? p.lines.every((l) => l.points.every(([, v]) => v === null))
      : p.rows.every((r) => !r.segments.length),
  );
  return empty && c.window.to < Date.now() / 1000 - c.keptDays * 86_400;
});

/** The panels drawn: a state strip keeps only the usage chart its cause is about. */
const panels = computed(() => {
  if (aged.value) return [];
  const all = props.chart?.panels ?? [];
  if (!all.some((p) => p.kind === 'state')) return all;
  return all.filter((p) => p.kind === 'state' || (!!props.usage && p.id === props.usage));
});
const frame = computed(() => (props.plain ? '' : 'rounded-card border border-border bg-surface-1'));
defineEmits<{ retry: [] }>();
const { t, te } = useI18n();

const span = computed<[number, number]>(() =>
  props.chart ? [props.chart.window.from, props.chart.window.to] : [0, 0],
);
const own = computed(() => (props.chart ? chartMarkers(props.chart, props.severity, t) : []));
const markers = computed(() => [...own.value, ...(props.extraMarkers ?? [])]);
// The markers' words, for the charts that draw them: a state strip alone shows the cause's
// moments on itself (ADR-286), and the alert's own markers are lines on a chart.
const drawsMarkers = computed(() => panels.value.some((p) => p.kind !== 'state'));
const legend = computed(() =>
  props.chart && drawsMarkers.value
    ? [
        ...markerLegend(props.chart, own.value, t),
        ...(props.extraMarkers ?? [])
          .filter((m) => m.ts >= props.chart!.window.from && m.ts <= props.chart!.window.to)
          .map((m) => m.label),
      ]
    : [],
);
const areas = computed(() => (props.chart ? chartAreas(props.chart, props.severity, t) : []));

function title(p: AlertChartPanel): string {
  const key = `metricNames.${(p.metric ?? '').replaceAll('.', '_')}`;
  if (p.id === 'metric' && p.metric && te(key)) return t(key);
  return t(`alerts.chart.panels.${p.id}`);
}

/** "Rule changed since: threshold now 90%". */
const changed = computed(() => {
  const c = props.chart?.ruleChanged;
  if (!c) return null;
  const unit = (c.unit ?? 'count') as Unit;
  if (c.condition) {
    return t('alerts.chart.ruleChanged', {
      now: [
        formatValue(c.condition.value, unit),
        c.condition.critical !== undefined ? formatValue(c.condition.critical, unit) : null,
      ]
        .filter(Boolean)
        .join(' / '),
    });
  }
  return t('alerts.chart.ruleChangedOther');
});
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="alert-chart">
    <p
      v-if="changed"
      class="flex items-center gap-1.5 text-12 text-text-muted"
      data-testid="rule-changed"
    >
      <Info class="size-3.5 shrink-0" aria-hidden="true" />{{ changed }}
    </p>

    <section
      v-if="!chart && loading"
      :class="[frame, plain ? '' : 'p-4']"
      role="status"
      :aria-label="$t('common.loading')"
      data-testid="alert-chart-skeleton"
    >
      <SkeletonChart />
    </section>
    <section
      v-else-if="!chart && error"
      :class="['flex flex-col items-center gap-3 p-6 text-13 text-text-subtle', frame]"
      role="alert"
    >
      {{ $t('alerts.chart.error') }}
      <button
        type="button"
        class="text-13 text-text hover:underline"
        data-testid="alert-chart-retry"
        @click="$emit('retry')"
      >
        {{ $t('common.retry') }}
      </button>
    </section>
    <p
      v-else-if="chart && chart.panels.length === 0"
      :class="['p-6 text-center text-13 text-text-subtle', frame]"
      data-testid="alert-chart-none"
    >
      {{ $t('alerts.chart.none') }}
    </p>
    <p
      v-else-if="aged && chart"
      :class="['p-6 text-center text-13 text-text-subtle', frame]"
      data-testid="alert-chart-aged"
    >
      {{ $t('alerts.chart.aged', { n: chart.keptDays }, chart.keptDays ?? 0) }}
    </p>

    <template v-for="p in panels" :key="p.id">
      <TimeSeriesChart
        v-if="p.kind === 'line'"
        :title="title(p)"
        :unit="(p.unit ?? 'count') as Unit"
        :series="panelSeries(p, t, { chart: chart!, severity })"
        :window="span"
        :thresholds="panelThresholds(p, t)"
        :plain="plain"
        :short="plain"
        fit-limits
        :areas="areas"
        :markers="markers"
        :loading="loading"
        :error="error"
        :note="p.more ? $t('alerts.chart.more', { n: p.more }, p.more) : undefined"
        :empty-text="$t('alerts.chart.empty')"
        :error-text="$t('alerts.chart.error')"
        :data-testid="`alert-chart-${p.id}`"
        @retry="$emit('retry')"
      />
      <section
        v-else-if="p.kind === 'state'"
        :class="[frame, plain ? '' : 'p-4']"
        :data-testid="`alert-chart-${p.id}`"
      >
        <StateStrip v-if="p.rows.length" :panel="p" :window="chart!.window" :marks="stripMarks" />
        <p v-else class="py-6 text-center text-13 text-text-subtle">
          {{ $t('alerts.chart.empty') }}
        </p>
      </section>
      <section
        v-else
        :class="['flex flex-col gap-3', frame, plain ? '' : 'p-4']"
        :data-testid="`alert-chart-${p.id}`"
      >
        <h3 class="text-13 font-medium text-text-muted">
          {{ title(p) }}
          <span v-if="p.more" class="ml-1.5 text-12 font-normal text-text-subtle"
            >· {{ $t('alerts.chart.more', { n: p.more }, p.more) }}</span
          >
        </h3>
        <StateTimeline
          v-if="p.rows.some((r) => r.segments.length)"
          :rows="p.rows"
          :window="chart!.window"
          :strip="p.id === 'health'"
        />
        <p v-else class="py-6 text-center text-13 text-text-subtle">
          {{ $t('alerts.chart.empty') }}
        </p>
      </section>
    </template>

    <ul
      v-if="legend.length"
      class="flex flex-wrap gap-x-4 gap-y-1 text-12 text-text-muted"
      data-testid="alert-chart-markers"
    >
      <li v-for="(m, i) in legend" :key="i">{{ m }}</li>
    </ul>
  </div>
</template>
