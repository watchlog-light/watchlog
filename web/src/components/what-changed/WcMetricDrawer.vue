<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  Activity,
  ArrowUpFromLine,
  CalendarDays,
  CircleCheck,
  Hourglass,
  TriangleAlert,
  X,
} from '@lucide/vue';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, type RouteLocationRaw } from 'vue-router';
import { PILL } from '@/lib/all-clusters-board';
import { hhmm, objectLink } from '@/lib/what-changed';
import {
  changeChip,
  likelyGap,
  nameOf,
  openedChart,
  openedFacts,
  openedHeader,
  openedNotes,
  openedPill,
  openedSentence,
  type OpenedMetric,
} from '@/lib/what-changed-opened';

// One metric, opened from What changed (the design Metric): what it is and where, whether it is
// outside its usual range and since when, the sentence, three facts, the chart (blue while
// inside, amber from the minute it left, its usual band, the change dashed, the minute it left
// dotted), the likely cause, the open alert and how "usual" was learned (ADR-196). A drawer
// from the right on a desktop, a full sheet on a phone; Esc closes, focus moves in and returns
// where it was (reka's dialog, as AcProblemDrawer).
const props = defineProps<{
  /** The metric, resolved by the page; null: closed. */
  metric: OpenedMetric | null;
  /** The cluster or fleet's id for "Go to …"; the route's `?cluster=` when not given. */
  clusterId?: string | null;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);
const route = useRoute();

const open = computed({
  get: () => props.metric !== null,
  set: (v: boolean) => {
    if (!v) emit('close');
  },
});

const m = computed(() => props.metric);
const now = computed(() => (m.value ? Date.now() : 0));
const header = computed(() => (m.value ? openedHeader(m.value, tr) : null));
const pill = computed(() => (m.value ? openedPill(m.value, tr, now.value) : null));
const sentence = computed(() => (m.value ? openedSentence(m.value, tr, now.value) : null));
const facts = computed(() => (m.value ? openedFacts(m.value, tr, now.value) : []));
const chart = computed(() => (m.value ? openedChart(m.value, tr, now.value) : null));
const notes = computed(() => (m.value ? openedNotes(m.value, tr, now.value) : null));
const gap = computed(() => (m.value ? likelyGap(m.value, tr) : null));
const chip = computed(() => (m.value?.change ? changeChip(m.value.change, tr) : null));
/** The blue stretches: before it left, and after it came back. */
const insideLines = computed(() =>
  chart.value ? [chart.value.before, chart.value.after].filter(Boolean) : [],
);

const PILL_ICON = {
  outside: { icon: Activity, class: 'text-wc-amber' },
  back: { icon: CircleCheck, class: 'text-wc-green' },
  inside: { icon: CircleCheck, class: 'text-wc-green' },
  near: { icon: Activity, class: 'text-page-muted' },
  learning: { icon: Hourglass, class: 'text-page-muted' },
} as const;
const pillIcon = computed(() => (pill.value ? PILL_ICON[pill.value.tone] : null));

const cluster = computed(() => {
  if (props.clusterId) return props.clusterId;
  const q = route.query.cluster;
  return typeof q === 'string' ? q : '';
});
const goTo = computed(() => (m.value ? objectLink(m.value.object, cluster.value) : undefined));
const alertLink = computed((): RouteLocationRaw | null =>
  m.value?.alert
    ? {
        name: 'alert',
        params: { id: m.value.alert.id },
        ...(cluster.value ? { query: { cluster: cluster.value } } : {}),
      }
    : null,
);

/** The y labels' column, in characters of the mono font: the x labels start after it. */
const tickWidth = computed(() =>
  Math.max(1, ...(chart.value?.yTicks.map((tick) => tick.label.length) ?? [1])),
);
const ALIGN = { start: '', center: '-translate-x-1/2', end: '-translate-x-full' } as const;
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-page-scrim" />
      <DialogContent
        v-if="m && header && pill && sentence && notes"
        class="fixed inset-0 z-50 flex flex-col gap-4.5 overflow-y-auto bg-page-drawer px-6.5 pt-6 pb-7 text-page-text outline-none max-md:px-4 md:left-auto md:w-[720px] md:border-l md:border-page-hairline md:shadow-page-drawer"
        data-testid="wc-metric-drawer"
        :data-tone="pill.tone"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 flex-col gap-0.5">
            <p class="text-13 text-page-muted" data-testid="wc-metric-context">
              {{ header.context }}
            </p>
            <DialogTitle
              class="text-20 leading-snug font-bold tracking-tight break-words text-page-text"
              data-testid="wc-metric-title"
              >{{ header.title }}</DialogTitle
            >
          </div>
          <DialogClose
            class="grid size-8 flex-none place-items-center rounded-control border border-page-hairline text-page-text hover:bg-page-secondary max-md:size-11"
            :aria-label="$t('common.close')"
            data-testid="wc-metric-close"
          >
            <X class="size-4" aria-hidden="true" />
          </DialogClose>
        </div>

        <div class="flex flex-wrap items-center gap-x-3.5 gap-y-2">
          <span :class="[PILL, 'h-7.5 font-semibold']" data-testid="wc-metric-pill">
            <component
              :is="pillIcon!.icon"
              class="size-4 flex-none"
              :class="pillIcon!.class"
              aria-hidden="true"
            />{{ pill.label }}
          </span>
          <span v-if="pill.sub.length" class="text-13 text-page-muted" data-testid="wc-metric-since"
            ><template v-for="(p, i) in pill.sub" :key="i"
              ><span v-if="p.tone" class="font-mono">{{ p.text }}</span
              ><template v-else>{{ p.text }}</template></template
            ></span
          >
        </div>

        <DialogDescription
          as="p"
          class="max-w-[56ch] text-16 leading-normal text-page-text"
          data-testid="wc-metric-sentence"
          ><template v-for="(p, i) in sentence.parts" :key="i"
            ><b v-if="p.tone === 'strong'" class="font-bold">{{ p.text }}</b
            ><span
              v-else-if="p.tone === 'factor'"
              class="font-mono font-semibold text-wc-amber"
              data-testid="wc-metric-factor"
              >{{ p.text }}</span
            ><template v-else>{{ p.text }}</template></template
          ></DialogDescription
        >

        <dl class="flex flex-wrap gap-2.5" data-testid="wc-metric-facts">
          <div
            v-for="f in facts"
            :key="f.label"
            class="min-w-0 flex-[1_1_150px] rounded-card border border-page-hairline bg-page-panel px-4 py-3.5"
            data-testid="wc-metric-fact"
          >
            <dt class="text-11 font-semibold tracking-wider text-page-muted uppercase">
              {{ f.label }}
            </dt>
            <dd class="mt-1.5 truncate font-mono text-20 font-semibold text-page-text">
              {{ f.value }}
            </dd>
            <dd
              v-if="f.second"
              class="mt-0.5 font-mono text-14 font-medium text-page-muted"
              data-testid="wc-metric-second"
            >
              {{ f.second }}
            </dd>
          </div>
        </dl>

        <section
          class="rounded-card border border-page-hairline bg-page-panel px-4 pt-3.5 pb-2.5"
          data-testid="wc-metric-chart"
        >
          <div class="mb-2 flex flex-wrap items-center justify-between gap-2.5">
            <span class="text-13 text-page-muted" data-testid="wc-metric-chart-title">{{
              chart?.title
            }}</span>
            <span
              v-if="m.change && chip"
              :class="[PILL, 'h-6.5 text-12']"
              data-testid="wc-metric-change"
            >
              <ArrowUpFromLine class="size-3.5 flex-none text-page-body" aria-hidden="true" />{{
                chip
              }}
              · <span class="font-mono">{{ hhmm(m.change.at) }}</span>
            </span>
          </div>
          <template v-if="chart">
            <div class="flex gap-2">
              <div
                class="relative flex-none font-mono text-12 text-page-faint"
                :style="{ width: `${tickWidth}ch` }"
                aria-hidden="true"
              >
                <span
                  v-for="tick in chart.yTicks"
                  :key="tick.label"
                  class="absolute right-0 -translate-y-1/2 whitespace-nowrap"
                  :style="{ top: `${tick.pct}%` }"
                  >{{ tick.label }}</span
                >
              </div>
              <div class="min-w-0 flex-1">
                <svg
                  :viewBox="`0 0 ${chart.width} ${chart.height}`"
                  preserveAspectRatio="none"
                  class="block h-[170px] w-full"
                  role="img"
                  :aria-label="chart.aria"
                  data-testid="wc-metric-svg"
                >
                  <rect
                    v-for="(band, i) in chart.bands"
                    :key="i"
                    x="0"
                    :y="band.y"
                    :width="chart.width"
                    :height="band.h"
                    class="fill-wc-band"
                    data-testid="wc-metric-band"
                  />
                  <line
                    v-if="chart.changeX !== null"
                    :x1="chart.changeX"
                    :x2="chart.changeX"
                    y1="0"
                    :y2="chart.height"
                    class="stroke-page-body"
                    stroke-width="1.5"
                    stroke-dasharray="4 4"
                    vector-effect="non-scaling-stroke"
                    data-testid="wc-metric-change-line"
                  />
                  <line
                    v-if="chart.leftX !== null"
                    :x1="chart.leftX"
                    :x2="chart.leftX"
                    y1="0"
                    :y2="chart.height"
                    class="stroke-wc-amber-half"
                    stroke-width="1"
                    stroke-dasharray="2 3"
                    vector-effect="non-scaling-stroke"
                    data-testid="wc-metric-left-line"
                  />
                  <path
                    v-for="(d, i) in insideLines"
                    :key="i"
                    :d="d"
                    fill="none"
                    class="stroke-wc-blue"
                    stroke-width="2"
                    stroke-linejoin="round"
                    vector-effect="non-scaling-stroke"
                    data-testid="wc-metric-line-inside"
                  />
                  <path
                    v-if="chart.outside"
                    :d="chart.outside"
                    fill="none"
                    class="stroke-wc-amber"
                    stroke-width="2"
                    stroke-linejoin="round"
                    vector-effect="non-scaling-stroke"
                    data-testid="wc-metric-line-outside"
                  />
                </svg>
              </div>
            </div>
            <div
              class="relative mt-1.5 h-4 font-mono text-12 text-page-faint"
              :style="{ marginLeft: `calc(${tickWidth}ch + 0.5rem)` }"
              aria-hidden="true"
              data-testid="wc-metric-x"
            >
              <span
                v-for="l in chart.xLabels"
                :key="`${l.pct}`"
                class="absolute top-0 whitespace-nowrap"
                :class="ALIGN[l.align]"
                :style="{ left: `${l.pct}%` }"
                >{{ l.label }}</span
              >
            </div>
          </template>
          <p v-else class="py-6 text-13 text-page-muted" data-testid="wc-metric-no-chart">
            {{ $t('whatChanged.opened.chart.none') }}
          </p>
        </section>

        <ul
          class="flex flex-col overflow-hidden rounded-card border border-page-hairline"
          data-testid="wc-metric-notes"
        >
          <li
            v-if="m.likely"
            class="flex items-start gap-3 border-t border-page-hairline px-4 py-3 first:border-t-0"
            data-testid="wc-metric-likely"
          >
            <CircleCheck class="mt-0.5 size-4 flex-none text-wc-green" aria-hidden="true" />
            <div class="min-w-0">
              <p class="text-14 font-semibold text-page-text">
                {{ $t('whatChanged.opened.likely.title', { cause: m.likely }) }}
              </p>
              <p v-if="gap" class="text-13 text-page-muted">{{ gap }}</p>
            </div>
          </li>
          <li
            v-if="m.alert"
            class="flex items-start gap-3 border-t border-page-hairline px-4 py-3 first:border-t-0"
            data-testid="wc-metric-alert"
          >
            <TriangleAlert class="mt-0.5 size-4 flex-none text-wc-amber" aria-hidden="true" />
            <div class="min-w-0">
              <p class="text-14 font-semibold text-page-text">
                {{ $t('whatChanged.opened.alert.title') }}
              </p>
              <p class="text-13 text-page-muted">{{ notes.alert }}</p>
            </div>
          </li>
          <li
            class="flex items-start gap-3 border-t border-page-hairline px-4 py-3 first:border-t-0"
            data-testid="wc-metric-learned"
          >
            <CalendarDays class="mt-0.5 size-4 flex-none text-page-muted" aria-hidden="true" />
            <div class="min-w-0">
              <p class="text-14 font-semibold text-page-text">{{ notes.learnedTitle }}</p>
              <p class="text-13 text-page-muted">{{ notes.learned }}</p>
            </div>
          </li>
        </ul>

        <div class="flex flex-wrap gap-2">
          <RouterLink
            v-if="goTo"
            :to="goTo"
            class="inline-flex min-h-11 items-center justify-center rounded-control bg-page-cta px-4.5 text-14 font-semibold text-page-on-cta hover:opacity-90"
            data-testid="wc-metric-goto"
            >{{ $t('whatChanged.opened.goTo', { thing: nameOf(m.object) }) }}</RouterLink
          >
          <RouterLink
            v-if="alertLink"
            :to="alertLink"
            class="inline-flex min-h-11 items-center justify-center rounded-control border border-page-hairline px-4 text-14 font-medium text-page-text hover:bg-page-secondary"
            data-testid="wc-metric-open-alert"
            >{{ $t('whatChanged.opened.openAlert') }}</RouterLink
          >
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
