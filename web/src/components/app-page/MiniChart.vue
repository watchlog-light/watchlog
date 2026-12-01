<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { clock } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// A drawer's small chart (1.6; the design NginxDrawer's "Where the time goes"): its title and
// legend in one line, lines over the page's window, the first one in trouble filled red.
type Series = PanelOf<'line'>;
const props = defineProps<{ panel: Series; window: [number, number] }>();
const { t } = useI18n();
const uid = useId();
const W = 472;
const H = 120;
const PALETTE = [
  'var(--page-violet)',
  'var(--page-blue)',
  'var(--page-green)',
  'var(--page-amber)',
];
const lines = computed(() => {
  const s = props.panel.series;
  let max = 0;
  for (const x of s)
    for (const p of x.points) if (p[1] !== null && p[1] !== undefined) max = Math.max(max, p[1]);
  const span = Math.max(1, props.window[1] - props.window[0]);
  let k = 0;
  return s.map((x) => {
    const color =
      x.severity === 'critical' || x.severity === 'warning'
        ? 'var(--page-red)'
        : PALETTE[k++ % PALETTE.length]!;
    const pts = x.points
      .filter((p) => p[1] !== null && p[1] !== undefined)
      .map(
        (p) =>
          [
            ((p[0]! - props.window[0]) / span) * W,
            max > 0 ? H - 1.2 - (p[1]! / max) * (H - 18) : H - 1.2,
          ] as const,
      );
    const d = pts
      .map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`)
      .join(' ');
    const fill =
      pts.length && (x.severity === 'critical' || x.severity === 'warning')
        ? `${d} L${pts.at(-1)![0].toFixed(1)} ${H} L${pts[0]![0].toFixed(1)} ${H} Z`
        : '';
    return { name: x.nameKey ? t(x.nameKey) : (x.name ?? ''), color, d, fill };
  });
});
const empty = computed(() => lines.value.every((l) => !l.d));
void clock;
void uid;
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="drawer-chart">
    <div class="flex flex-wrap items-baseline gap-x-3.5 gap-y-1 text-13">
      <span class="text-[15px] font-semibold text-page-text">{{ $t(panel.title) }}</span>
      <span v-for="l in lines" :key="l.name" class="inline-flex items-baseline gap-1.5">
        <span :style="{ color: l.color }" aria-hidden="true">●</span>
        <span class="text-page-muted">{{ l.name }}</span>
      </span>
    </div>
    <p v-if="empty" class="py-6 text-13 text-page-muted">
      {{ $t(panel.zeroKey ?? 'appPage.chart.noData') }}
    </p>
    <svg
      v-else
      :viewBox="`0 0 ${W} ${H}`"
      width="100%"
      :height="H"
      preserveAspectRatio="none"
      role="img"
      :aria-label="$t(panel.title)"
    >
      <path :d="`M0 40H${W} M0 80H${W}`" style="stroke: var(--page-grid)" />
      <template v-for="l in lines" :key="l.name">
        <path v-if="l.fill" :d="l.fill" :style="{ fill: l.color, fillOpacity: 0.16 }" />
        <path
          :d="l.d"
          fill="none"
          :style="{ stroke: l.color }"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
      </template>
    </svg>
  </div>
</template>
