<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PanelOf } from '@/lib/panels';
import { niceStep } from '@/lib/units';

// A distribution (query or command durations), 1.4.3: one column per bucket on a y axis with
// ticks, each with its count above it and its share in muted text; an empty bucket keeps its
// label and shows 0. Each column is a button: hover or keyboard focus shows the same tooltip
// as the line charts (the bucket, its count and its share). A card stretched by its row
// neighbour grows the plot, not empty space.
const props = defineProps<{ panel: PanelOf<'hist'> }>();
const { t } = useI18n();

/** Counts when the backend sends them, else shares (an older backend). */
const counted = computed(() => props.panel.buckets.every((b) => typeof b.count === 'number'));
const valueOf = (b: { share: number; count?: number }) =>
  counted.value ? (b.count ?? 0) : b.share;
const scale = computed(() => {
  const max = Math.max(0, ...props.panel.buckets.map(valueOf));
  const step = counted.value
    ? Math.max(1, Math.round(niceStep(max || 1, 4)))
    : niceStep(max || 0.01, 4);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks: number[] = [];
  // Whole multiples of the step, so float drift never prints "0.0%" or loses the 0 tick.
  const n = Math.round(top / step);
  for (let k = n; k >= 0; k--) ticks.push(+(k * step).toPrecision(12));
  return { top, ticks };
});
// A share too small to print says so, rather than "0.0%" over a column that is there.
const pct = (v: number) =>
  v > 0 && v < 0.001 ? '<0.1%' : `${(v * 100).toFixed(v < 0.01 && v > 0 ? 1 : 0)}%`;
/** "1.2 k", "3.4 M": short enough to sit above a narrow column. */
function short(n: number): string {
  const a = Math.abs(n);
  if (a < 1000) return String(Math.round(n));
  if (a < 1e6) return `${+(n / 1e3).toFixed(a < 1e4 ? 1 : 0)} k`;
  return `${+(n / 1e6).toFixed(a < 1e7 ? 1 : 0)} M`;
}
const tick = (v: number) => (counted.value ? short(v) : pct(v));
const full = (b: { share: number; count?: number }) =>
  counted.value
    ? t('integrations.panel.histValue', {
        count: Math.round(b.count ?? 0).toLocaleString('en'),
        share: pct(b.share),
      })
    : pct(b.share);
/** Many buckets (Redis's dozen): the share leaves the label on a phone. */
const many = computed(() => props.panel.buckets.length > 7);
const active = ref<number | null>(null);
</script>

<template>
  <div class="flex min-h-48 flex-1 flex-col" data-testid="hist">
    <!-- Room for the values above the tallest column. -->
    <div class="h-9 shrink-0" />
    <div class="relative ml-11 min-h-24 flex-1">
      <!-- The y axis: its ticks and grid lines, top to bottom. -->
      <template v-for="(v, i) in scale.ticks" :key="v">
        <span
          class="absolute right-full mr-2 -translate-y-1/2 text-12 leading-4 text-text-subtle tabular-nums"
          :style="{ top: `${(i / (scale.ticks.length - 1)) * 100}%` }"
          aria-hidden="true"
          data-testid="hist-tick"
          >{{ tick(v) }}</span
        >
        <span
          v-if="i < scale.ticks.length - 1"
          class="pointer-events-none absolute inset-x-0 border-t border-border/60"
          :style="{ top: `${(i / (scale.ticks.length - 1)) * 100}%` }"
          aria-hidden="true"
        />
      </template>
      <!-- Columns, not controls: on a phone a dozen of them are narrower than a fingertip, and the
           table below says the same for a screen reader. -->
      <div
        class="absolute inset-0 flex items-end gap-0.5 border-b border-border"
        data-layout-exempt="touch-target"
      >
        <button
          v-for="(b, i) in panel.buckets"
          :key="b.label"
          type="button"
          class="relative h-full min-w-0 flex-1 cursor-default rounded-t-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          :aria-label="`${b.label}: ${full(b)}`"
          data-testid="hist-bar"
          @mouseenter="active = i"
          @mouseleave="active = null"
          @focus="active = i"
          @blur="active = null"
        >
          <span
            class="absolute inset-x-0 bottom-0 block rounded-t-[4px]"
            :class="active === i ? 'opacity-80' : ''"
            :style="{
              height: `${valueOf(b) > 0 ? Math.max(1.5, (valueOf(b) / scale.top) * 100) : 0}%`,
              background: 'var(--chart-2)',
            }"
          />
          <!-- Its value above it: the count, and its share muted. -->
          <span
            class="pointer-events-none absolute inset-x-0 flex flex-col items-center pb-1 text-12 leading-4 whitespace-nowrap tabular-nums"
            :style="{ bottom: `${(valueOf(b) / scale.top) * 100}%` }"
            aria-hidden="true"
            data-testid="hist-value"
          >
            <span class="text-text">{{ counted ? short(b.count ?? 0) : pct(b.share) }}</span>
            <span v-if="counted" class="text-text-subtle" :class="many ? 'max-sm:hidden' : ''">{{
              pct(b.share)
            }}</span>
          </span>
          <!-- The tooltip, as the line charts': the bucket, then its value. -->
          <span
            v-if="active === i"
            role="tooltip"
            class="pointer-events-none absolute top-0 z-10 flex -translate-y-full flex-col rounded-control border border-border bg-surface-2 px-2.5 py-1.5 text-left text-12 whitespace-nowrap text-text shadow-lg"
            :class="
              i === 0
                ? 'left-0'
                : i === panel.buckets.length - 1
                  ? 'right-0'
                  : 'left-1/2 -translate-x-1/2'
            "
            data-testid="hist-tooltip"
          >
            <span class="text-text-muted">{{ b.label }}</span>
            <span class="font-medium tabular-nums">{{ full(b) }}</span>
          </span>
        </button>
      </div>
    </div>
    <!-- With a dozen columns a label such as ≤100 ms wraps onto two lines rather than being cut. -->
    <div class="mt-1.5 ml-11 flex gap-0.5 text-12 text-text-muted" aria-hidden="true">
      <span
        v-for="b in panel.buckets"
        :key="b.label"
        :class="['min-w-0 flex-1 text-center', many ? 'leading-4 break-words' : 'truncate']"
        >{{ b.label }}</span
      >
    </div>
    <!-- sr-only on a clipping box: a table is never narrower than its cells. -->
    <div class="sr-only">
      <table>
        <tr v-for="b in panel.buckets" :key="b.label">
          <th>{{ b.label }}</th>
          <td>{{ full(b) }}</td>
        </tr>
      </table>
    </div>
  </div>
</template>
