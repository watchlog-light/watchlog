<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { AlertChartPanel } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { say } from '@/lib/causes';
import { formatWhen, hourMinute } from '@/lib/format';
import {
  pct,
  placeSegments,
  stripAxis,
  stripSummary,
  stripTitle,
  type StripState,
} from '@/lib/state-strip';
import { clockTime } from '@/lib/time';

// The thin state strip of an alert on a state (1.13, ADR-286), in place of a 0/1 chart: per
// object, the window's running and failed stretches (no data stays the empty track), a tick
// at each restart, a line at each of the cause's moments with its words above it, and the
// window in one line ("Running 46m · Failed 14m, 5 restarts"). The states are also a list for
// screen readers, so nothing is told by colour alone.
const props = defineProps<{
  panel: AlertChartPanel;
  window: { from: number; to: number };
  /** The cause's moments: "new release · 23:15". */
  marks?: { ts: number; label: string }[];
  /** Unix seconds; the window ends "now" when it ends within two minutes of it. */
  now?: number;
}>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const now = computed(() => props.now ?? Math.floor(Date.now() / 1000));
const w = computed(() => props.window);
const words = (l: Parameters<typeof say>[1]) =>
  say(tr, {
    ...l,
    values: Object.fromEntries(
      Object.entries(l.values).map(([k, v]) => [
        k,
        v && typeof v === 'object' && 'key' in v ? say(tr, v as Parameters<typeof say>[1]) : v,
      ]),
    ),
  });

const rows = computed(() =>
  props.panel.rows.map((r, i) => ({
    name: r.name,
    title:
      i === 0 ? words(stripTitle(r.name, w.value, (iso) => formatWhen(iso), now.value)) : r.name,
    summary: stripSummary(r, w.value).map((l) => ({ state: l.state, text: words(l) })),
    segments: placeSegments(r, w.value),
    ticks: (r.ticks ?? []).filter((x) => x >= w.value.from && x <= w.value.to),
  })),
);
// In the window, and never two words on top of each other: a moment within an eighth of the
// strip of one already shown is left out (the first is where the cause starts).
const shownMarks = computed(() => {
  const out: { ts: number; label: string; at: number }[] = [];
  for (const m of props.marks ?? []) {
    if (m.ts < w.value.from || m.ts > w.value.to) continue;
    const at = pct(m.ts, w.value);
    if (out.some((o) => Math.abs(o.at - at) < 12.5)) continue;
    out.push({ ...m, at });
  }
  return out;
});
const axis = computed(() => stripAxis(w.value, now.value));
const time = (ts: number) => clockTime(new Date(ts * 1000).toISOString());

const FILL: Record<string, string> = {
  ok: 'bg-ok/55',
  critical: 'bg-critical/80',
  warning: 'bg-warning/50',
  neutral: 'bg-border-strong',
};
const TEXT: Record<StripState | 'restarts', string> = {
  running: 'text-ok-text',
  failed: 'text-critical-text',
  starting: 'text-warning-text',
  stopped: 'text-text-muted',
  restarts: 'text-text-muted',
};
</script>

<template>
  <section class="flex flex-col gap-3" data-testid="state-strip">
    <div v-for="(r, i) in rows" :key="r.name" class="flex flex-col gap-2" data-testid="strip-row">
      <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-13">
        <h3 :class="['min-w-0 break-words', i === 0 ? 'font-medium text-text' : 'text-text']">
          {{ r.title }}
        </h3>
        <p
          v-if="r.summary.length"
          class="flex flex-wrap gap-x-1.5 text-13"
          data-testid="strip-summary"
        >
          <template v-for="(s, k) in r.summary" :key="k">
            <span v-if="k" class="text-text-subtle" aria-hidden="true">·</span>
            <span :class="TEXT[s.state]" :data-state="s.state">{{ s.text }}</span>
          </template>
        </p>
        <p v-else class="text-13 text-text-muted">{{ $t('causes.panel.strip.noData') }}</p>
      </div>

      <div :class="['relative', i === 0 && shownMarks.length ? 'pt-6' : '']">
        <!-- The cause's moments: the words right-aligned to the line, the line over the strip. -->
        <template v-if="i === 0">
          <span
            v-for="(m, k) in shownMarks"
            :key="`l${k}`"
            class="absolute top-0 font-mono text-12 whitespace-nowrap text-text"
            :style="m.at > 50 ? { right: `${100 - m.at}%` } : { left: `${m.at}%` }"
            :class="m.at > 50 ? 'pr-1.5' : 'pl-1.5'"
            data-testid="strip-mark"
            >{{ m.label }}</span
          >
        </template>
        <div
          class="relative h-5.5 overflow-hidden rounded-md bg-surface-2"
          role="img"
          :aria-label="
            $t('causes.panel.strip.label', {
              name: r.name,
              summary: r.summary.map((s) => s.text).join(', ') || $t('causes.panel.strip.noData'),
            })
          "
          data-testid="strip-track"
        >
          <span
            v-for="(s, k) in r.segments"
            :key="k"
            :class="['absolute inset-y-0', FILL[s.tone]]"
            :style="{ left: `${s.left}%`, width: `${s.width}%` }"
            :title="`${s.state} ${time(s.from)}–${time(s.to)}`"
            :data-state="s.state"
            data-testid="strip-segment"
          />
          <span
            v-for="(x, k) in r.ticks"
            :key="`t${k}`"
            class="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-surface-1"
            :style="{ left: `${pct(x, w)}%` }"
            data-testid="strip-tick"
          />
        </div>
        <template v-if="i === 0">
          <span
            v-for="(m, k) in shownMarks"
            :key="`m${k}`"
            class="absolute bottom-0 w-0.5 -translate-x-1/2 bg-text"
            :class="shownMarks.length ? 'top-4.5' : 'top-0'"
            :style="{ left: `${m.at}%` }"
            aria-hidden="true"
          />
        </template>
        <ul class="sr-only">
          <li v-for="(s, k) in r.segments" :key="k">
            {{ s.state }} {{ time(s.from) }}–{{ time(s.to) }}
          </li>
          <li v-if="r.ticks.length">
            {{ $t('causes.panel.strip.restarts', { n: r.ticks.length }, r.ticks.length) }}
          </li>
        </ul>
      </div>
    </div>

    <div
      v-if="rows.length"
      class="flex justify-between font-mono text-12 text-text-muted tabular"
      aria-hidden="true"
      data-testid="strip-axis"
    >
      <span v-for="(a, k) in axis" :key="k">{{
        a.now ? $t('causes.panel.strip.now') : hourMinute(new Date(a.ts * 1000).toISOString())
      }}</span>
    </div>
    <p v-if="panel.more" class="text-12 text-text-subtle">
      {{ $t('alerts.chart.more', { n: panel.more }, panel.more) }}
    </p>
  </section>
</template>
