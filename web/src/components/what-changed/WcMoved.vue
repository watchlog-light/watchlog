<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, ArrowUpFromLine } from '@lucide/vue';
import type {
  WhatChanged,
  WhatChangedChange,
  WhatChangedRow,
  WhatChangedStory,
} from '@watchlog/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { PILL } from '@/lib/all-clusters-board';
import { hhmm, metricText, valueText, nearRange, usualText } from '@/lib/what-changed';
import { changeFactsOf, changePhrase, sortedMoved, whoOf } from '@/lib/what-changed-story';
import {
  axisTicks,
  byFirst,
  callsOf,
  changeLine,
  changeOnThing,
  inBand,
  isLinked,
  movedSpan,
  multipleText,
  rowChart,
  spanPct,
  thingName,
} from '@/lib/what-changed-verdict';

// "What moved, and when": one row for each metric on the same clock, from 30 minutes before
// the first move to now (or 5 minutes after the end): the usual band, the line blue while
// inside and amber from the minute it left, the linked change as a dashed line through every
// row, how far out it is against usual. At most six rows, then "and N more" in place.
const props = withDefaults(
  defineProps<{
    answer: WhatChanged & { story: WhatChangedStory };
    /** The clock (tests pass their own). */
    nowMs?: number;
  }>(),
  { nowMs: undefined },
);
const sort = defineModel<'first' | 'furthest'>('sort', { default: 'first' });
const emit = defineEmits<{ open: [rowId: string] }>();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

/** Rows shown before "and N more". */
const SHOWN = 6;
const W = 600;
const H = 84;

const story = computed(() => props.answer.story);
const ep = computed(() => props.answer.episodes[props.answer.episode] ?? null);
const ended = computed(() => !!ep.value?.to);
const now = computed(() => props.nowMs ?? Date.now());
const span = computed(() => movedSpan(story.value.rows, ep.value?.to ?? null, now.value));
const ticks = computed(() => axisTicks(span.value, hhmm));
const endLabel = computed(() =>
  span.value.live ? t('whatChanged.ep.moved.now') : hhmm(new Date(span.value.to).toISOString()),
);

// First to move keeps the story's order on ties, as the verdict reads it.
const all = computed(() =>
  sort.value === 'first' ? byFirst(story.value.rows) : sortedMoved(story.value.rows, 'furthest'),
);
const firstMs = computed(() => Math.min(...story.value.rows.map((r) => Date.parse(r.since))));
const showAll = ref(false);
const rows = computed(() => (showAll.value ? all.value : all.value.slice(0, SHOWN)));
watch(
  () => props.answer.episode,
  () => (showAll.value = false),
);

const rel = (r: WhatChangedRow) =>
  Math.max(0, Math.round((Date.parse(r.since) - firstMs.value) / 60_000));

/** "backend calls postgres" where the service map joins this row to one that moved before it. */
const byId = computed(() => new Map(story.value.rows.map((r) => [r.id, r])));
const order = computed(() => new Map(story.value.rows.map((r, i) => [r.id, i])));
function callNote(r: WhatChangedRow): string {
  const before = (o: WhatChangedRow) =>
    o.since < r.since || (o.since === r.since && order.value.get(o.id)! < order.value.get(r.id)!);
  for (const c of callsOf(story.value)) {
    const other =
      c.from === r.id ? byId.value.get(c.to) : c.to === r.id ? byId.value.get(c.from) : undefined;
    if (!other || !before(other)) continue;
    const caller = byId.value.get(c.from)!;
    const callee = byId.value.get(c.to)!;
    const a = thingName(caller.object);
    const b = thingName(callee.object);
    if (a !== b) return t('whatChanged.ep.calls', { caller: a, callee: b });
  }
  return '';
}

const linked = computed(() => story.value.change);
const changeX = (c: WhatChangedChange) => {
  const p = spanPct(span.value, c.at);
  return p === null ? null : (p / 100) * W;
};
// On each row, the other changes on that thing itself: every change nearby would hatch the
// charts (a busy cluster has dozens in half an hour); "Changed around then" lists them all.
const othersOf = (r: WhatChangedRow) =>
  story.value.changes
    .filter((c) => !isLinked(c, linked.value) && changeOnThing(c, r.object))
    .map((c) => changeX(c))
    .filter((x): x is number => x !== null);
const linkedX = computed(() => (linked.value ? changeX(linked.value) : null));
const linkedPct = computed(() => (linked.value ? spanPct(span.value, linked.value.at) : null));
const changeLabel = computed(() =>
  linked.value
    ? t('whatChanged.ep.moved.changeLabel', {
        change: changeLine(linked.value, tr),
        at: hhmm(linked.value.at),
      })
    : '',
);
const phoneSub = computed(() => {
  const c = linked.value;
  if (!c || linkedPct.value === null) return t('whatChanged.ep.moved.subPhone');
  const change =
    c.kind === 'external' ? String(c.facts.title ?? c.name) : changePhrase(changeFactsOf(c), tr);
  return t('whatChanged.ep.moved.subPhoneChange', { change, at: hhmm(c.at) });
});

const sparkOfRow = (id: string) => story.value.spark.find((s) => s.rowId === id);
const charts = computed(
  () =>
    new Map(
      rows.value.map((r) => {
        const s = sparkOfRow(r.id);
        return [r.id, s ? rowChart(s, r, span.value, W, H) : null];
      }),
    ),
);
const chartOf = (r: WhatChangedRow) => charts.value.get(r.id) ?? null;
const notes = computed(() => new Map(rows.value.map((r) => [r.id, callNote(r)])));
const aria = (r: WhatChangedRow) =>
  t('whatChanged.ep.moved.aria', {
    who: whoOf(r.object),
    metric: metricText(r, tr),
    range: usualText(r, r.unit, tr),
    multiple: multipleText(r, tr),
    since: hhmm(r.since),
  });
const tickStyle = (left: number) => ({
  left: `${left}%`,
  transform: left < 3 ? 'none' : 'translateX(-50%)',
});
const pillStyle = computed(() => {
  const p = linkedPct.value ?? 0;
  return p > 55 ? { right: `${100 - p}%` } : { left: `${p}%` };
});
// "now 2.9 cores" while it lasts; once it came back, its furthest: "at most" above its band,
// "as low as" below it.
const valueKey = (r: WhatChangedRow) =>
  !(ended.value || r.until)
    ? 'whatChanged.ep.moved.nowValue'
    : r.value < nearRange(r).usualLow
      ? 'whatChanged.ep.moved.asLow'
      : 'whatChanged.ep.moved.atMost';
</script>

<template>
  <section
    class="overflow-hidden rounded-2xl border border-page-hairline bg-page-panel"
    aria-labelledby="wc-moved-title"
    data-testid="wc-moved"
  >
    <div
      class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5.5 pt-4.5 pb-3.5 max-md:px-4"
    >
      <div class="min-w-0">
        <h2 id="wc-moved-title" class="text-16 font-bold tracking-[-0.01em] text-page-text">
          {{ $t('whatChanged.ep.moved.title') }}
        </h2>
        <p class="text-[12.5px] text-page-muted max-md:hidden">
          {{ $t('whatChanged.ep.moved.sub') }}
        </p>
        <p class="text-[12.5px] text-page-muted md:hidden" data-testid="wc-moved-sub-phone">
          {{ phoneSub }}
        </p>
      </div>
      <div
        class="inline-flex overflow-hidden rounded-[9px] border border-page-hairline text-13"
        role="group"
        :aria-label="$t('whatChanged.sort.label')"
        data-testid="wc-moved-sort"
      >
        <button
          v-for="s in ['first', 'furthest'] as const"
          :key="s"
          type="button"
          :class="[
            'px-3 py-1.75 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-page-text max-lg:min-h-11',
            sort === s
              ? 'bg-page-secondary text-page-text'
              : 'text-page-muted hover:text-page-text',
          ]"
          :aria-pressed="sort === s"
          :data-testid="`wc-moved-sort-${s}`"
          @click="sort = s"
        >
          {{ $t(`whatChanged.sort.${s}`) }}
        </button>
      </div>
    </div>

    <!-- The shared clock (wide screens): the linked change's label above the axis. -->
    <div
      class="grid grid-cols-[290px_minmax(0,1fr)_200px] items-end border-t border-page-hairline max-lg:grid-cols-[220px_minmax(0,1fr)_170px] max-md:hidden"
      data-testid="wc-moved-axis"
    >
      <span
        class="px-5.5 py-2.5 text-11 font-semibold tracking-[0.08em] text-page-muted uppercase"
        >{{
          sort === 'first'
            ? $t('whatChanged.ep.moved.order')
            : $t('whatChanged.ep.moved.orderFurthest')
        }}</span
      >
      <div class="min-w-0 border-x border-page-hairline pt-3">
        <div v-if="linked && linkedPct !== null" class="relative h-7" data-testid="wc-moved-change">
          <span :class="[PILL, 'absolute top-0 h-7 max-w-full text-[12.5px]']" :style="pillStyle">
            <ArrowUpFromLine class="size-3.5 shrink-0 text-page-body" aria-hidden="true" />
            <span class="truncate">{{ changeLabel }}</span>
          </span>
        </div>
        <div
          class="relative mt-2 h-5 font-mono text-12 text-page-faint"
          aria-hidden="true"
          data-testid="wc-moved-ticks"
        >
          <span
            v-for="tk in ticks"
            :key="tk.left"
            class="absolute top-0 whitespace-nowrap"
            :style="tickStyle(tk.left)"
            >{{ tk.label }}</span
          >
          <span class="absolute top-0 right-0 whitespace-nowrap">{{ endLabel }}</span>
        </div>
      </div>
      <span
        class="px-4.5 py-2.5 text-11 font-semibold tracking-[0.08em] text-page-muted uppercase"
        >{{ $t('whatChanged.ep.moved.against') }}</span
      >
    </div>

    <ul class="flex flex-col" data-testid="wc-moved-rows">
      <li v-for="(r, i) in rows" :key="r.id" class="border-t border-page-hairline">
        <button
          type="button"
          class="grid w-full grid-cols-[290px_minmax(0,1fr)_200px] items-stretch text-left text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-page-text max-lg:grid-cols-[220px_minmax(0,1fr)_170px] max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:px-4 max-md:py-3.5"
          :data-row="r.id"
          data-testid="wc-moved-row"
          @click="emit('open', r.id)"
        >
          <span class="flex min-w-0 items-start gap-3 px-5.5 py-3.5 max-md:gap-2.5 max-md:p-0">
            <span
              class="inline-flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-page-secondary font-mono text-12 text-page-body"
              >{{ i + 1 }}</span
            >
            <span class="flex min-w-0 flex-col">
              <span class="text-[14.5px] font-semibold [overflow-wrap:anywhere]"
                >{{ whoOf(r.object)
                }}<span class="md:hidden"> · {{ metricText(r, tr) }}</span></span
              >
              <span class="text-[12.5px] text-page-muted">
                <span class="max-md:hidden">{{ metricText(r, tr) }} · </span
                ><span class="font-mono">{{ hhmm(r.since) }}</span
                ><span v-if="rel(r) > 0" class="font-mono whitespace-nowrap">
                  · {{ $t('whatChanged.ep.moved.rel', { n: rel(r) }) }}</span
                >
              </span>
              <span
                v-if="notes.get(r.id)"
                class="mt-1.5 flex items-center gap-1.5 text-[12.5px] text-page-muted max-md:mt-1"
                data-testid="wc-moved-call"
              >
                <ArrowRight class="size-3.25 shrink-0" aria-hidden="true" />
                <span class="min-w-0 [overflow-wrap:anywhere]">{{ notes.get(r.id) }}</span>
              </span>
            </span>
          </span>

          <span
            class="flex min-w-0 items-center border-x border-page-hairline max-md:col-span-2 max-md:row-start-2 max-md:mt-2.5 max-md:overflow-hidden max-md:rounded-lg max-md:border max-md:bg-page-drawer"
          >
            <svg
              v-if="chartOf(r)"
              :viewBox="`0 0 ${W} ${H}`"
              preserveAspectRatio="none"
              class="block h-21 w-full max-md:h-16"
              role="img"
              :aria-label="aria(r)"
              data-testid="wc-moved-chart"
            >
              <rect
                v-for="band in chartOf(r)!.bands"
                :key="band.y"
                x="0"
                :y="band.y"
                :width="W"
                :height="band.h"
                class="fill-wc-band"
              />
              <line
                v-for="x in othersOf(r)"
                :key="`c${x}`"
                :x1="x"
                :x2="x"
                y1="0"
                :y2="H"
                class="stroke-page-faint"
                stroke-width="1"
                stroke-dasharray="4 4"
                vector-effect="non-scaling-stroke"
                data-testid="wc-moved-other-change"
              />
              <line
                v-if="linkedX !== null"
                :x1="linkedX"
                :x2="linkedX"
                y1="0"
                :y2="H"
                class="stroke-page-body"
                stroke-width="1.5"
                stroke-dasharray="4 4"
                vector-effect="non-scaling-stroke"
                data-testid="wc-moved-linked-line"
              />
              <line
                v-if="chartOf(r)!.exitX !== null"
                :x1="chartOf(r)!.exitX!"
                :x2="chartOf(r)!.exitX!"
                y1="0"
                :y2="H"
                class="stroke-wc-amber-half"
                stroke-width="1"
                stroke-dasharray="2 3"
                vector-effect="non-scaling-stroke"
              />
              <path
                v-for="(d, k) in chartOf(r)!.inside"
                :key="`i${k}`"
                :d="d"
                fill="none"
                class="stroke-wc-blue"
                stroke-width="2"
                stroke-linejoin="round"
                vector-effect="non-scaling-stroke"
                data-testid="wc-moved-inside"
              />
              <path
                v-for="(d, k) in chartOf(r)!.outside"
                :key="`o${k}`"
                :d="d"
                fill="none"
                class="stroke-wc-amber"
                stroke-width="2"
                stroke-linejoin="round"
                vector-effect="non-scaling-stroke"
                data-testid="wc-moved-outside"
              />
            </svg>
            <span
              v-else
              class="flex h-21 w-full items-center justify-center text-12 text-page-faint max-md:h-10"
              data-testid="wc-moved-nochart"
              >{{ $t('whatChanged.ep.moved.noChart') }}</span
            >
          </span>

          <span class="flex flex-col justify-center px-4.5 py-3.5 max-md:contents">
            <span
              class="font-mono font-semibold tracking-[-0.02em] whitespace-nowrap max-md:col-start-2 max-md:row-start-1"
              :class="
                !r.until && inBand(r)
                  ? 'text-[15px] text-page-muted'
                  : 'text-[22px] text-wc-amber max-md:text-[19px]'
              "
              data-testid="wc-moved-multiple"
              >{{ multipleText(r, tr) }}</span
            >
            <span
              class="mt-0.5 flex flex-col text-[12.5px] text-page-muted max-md:col-span-2 max-md:row-start-3 max-md:mt-1.5 max-md:flex-row max-md:flex-wrap max-md:gap-x-1"
            >
              <i18n-t :keypath="valueKey(r)" tag="span" scope="global" data-testid="wc-moved-value">
                <template #value
                  ><span class="font-mono text-page-text">{{
                    valueText(r.value, r.unit)
                  }}</span></template
                >
              </i18n-t>
              <span class="md:hidden" aria-hidden="true">·</span>
              <i18n-t keypath="whatChanged.ep.moved.usually" tag="span" scope="global">
                <template #range
                  ><span class="font-mono">{{ usualText(r, r.unit, tr) }}</span></template
                >
              </i18n-t>
            </span>
          </span>
        </button>
      </li>
    </ul>

    <div v-if="all.length > SHOWN" class="border-t border-page-hairline px-5.5 py-2.5 max-md:px-4">
      <button
        type="button"
        class="rounded-control px-1 py-1 text-13 font-medium text-page-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text max-lg:min-h-11"
        :aria-expanded="showAll"
        data-testid="wc-moved-more"
        @click="showAll = !showAll"
      >
        {{
          showAll
            ? $t('whatChanged.ep.moved.less')
            : $t('whatChanged.ep.moved.more', { n: all.length - SHOWN }, all.length - SHOWN)
        }}
      </button>
    </div>

    <div
      class="flex flex-wrap items-center gap-x-5.5 gap-y-2 border-t border-page-hairline px-5.5 py-3 text-[12.5px] text-page-muted max-md:px-4"
      data-testid="wc-moved-legend"
    >
      <span class="inline-flex items-center gap-1.75"
        ><span class="inline-block h-2.5 w-4.5 rounded-[2px] bg-wc-band" aria-hidden="true" />{{
          $t('whatChanged.ep.moved.legend.band')
        }}</span
      >
      <span class="inline-flex items-center gap-1.75"
        ><span class="inline-block h-0.5 w-4.5 bg-wc-blue" aria-hidden="true" />{{
          $t('whatChanged.ep.moved.legend.inside')
        }}</span
      >
      <span class="inline-flex items-center gap-1.75"
        ><span class="inline-block h-0.5 w-4.5 bg-wc-amber" aria-hidden="true" />{{
          $t('whatChanged.ep.moved.legend.outside')
        }}</span
      >
      <span class="inline-flex items-center gap-1.75"
        ><span
          class="inline-block h-3 w-0 border-l-2 border-dashed border-page-body"
          aria-hidden="true"
        />{{ $t('whatChanged.ep.moved.legend.change') }}</span
      >
      <span class="ml-auto max-md:ml-0" data-testid="wc-moved-note">{{
        $t('whatChanged.ep.moved.note')
      }}</span>
    </div>
  </section>
</template>
