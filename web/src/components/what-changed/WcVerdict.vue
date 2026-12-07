<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Activity, ChevronLeft, ChevronRight, CircleCheck, CircleMinus } from '@lucide/vue';
import type { WhatChanged, WhatChangedStory } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { PILL } from '@/lib/all-clusters-board';
import { causeLine, headlineLine, say } from '@/lib/causes';
import { hhmm, metricText, objectLink } from '@/lib/what-changed';
import { changeCauseText, dayWord, foundChecks, whoOf } from '@/lib/what-changed-story';
import {
  byFirst,
  callsOf,
  changeTitle,
  headline,
  secondSentence,
  thingName,
} from '@/lib/what-changed-verdict';

// The verdict (the "changed" state): how many things are outside their usual range and since
// when, the episodes' stepper, one sentence about the first thing that moved, the others in
// the order they followed, and the cause box: the likely cause with one line of why, or "No
// clear cause" with how many checks ran.
const props = withDefaults(
  defineProps<{
    answer: WhatChanged & { story: WhatChangedStory };
    kind: 'kubernetes' | 'server';
    clusterId: string;
    /** The clock, for "68 min so far" (tests pass their own). */
    nowMs?: number;
  }>(),
  { nowMs: undefined },
);
const emit = defineEmits<{
  /** Another episode: its `from`. */
  select: [fromIso: string];
  /** "Open the evidence" / "See the N checks": the page opens the checks (WcWhy's evidence). */
  evidence: [];
}>();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

const story = computed(() => props.answer.story);
const episodes = computed(() => props.answer.episodes);
const index = computed(() => props.answer.episode);
const ep = computed(() => episodes.value[index.value] ?? null);
const ended = computed(() => !!ep.value?.to);
const now = computed(() => props.nowMs ?? Date.now());
const first = computed(() => byFirst(story.value.rows)[0] ?? null);
// While it lasts, the things still outside (some came back already); once ended, all of them.
const stillOut = computed(() => story.value.rows.filter((r) => !r.until));
const countPast = computed(() => ended.value || stillOut.value.length === 0);
const things = computed(
  () =>
    new Set((countPast.value ? story.value.rows : stillOut.value).map((r) => whoOf(r.object))).size,
);

const when = computed(() => {
  const e = ep.value;
  if (!e) return '';
  const day = dayWord(Date.parse(e.from), now.value, tr);
  if (e.to) return t('whatChanged.ep.verdict.range', { day, from: hhmm(e.from), to: hhmm(e.to) });
  const n = Math.max(0, Math.round((now.value - Date.parse(e.from)) / 60_000));
  return t('whatChanged.ep.verdict.since', { day, from: hhmm(e.from), n }, n);
});

const title = computed(() =>
  first.value ? headline(first.value, story.value.change, ended.value, tr) : '',
);
const second = computed(() =>
  secondSentence(story.value.rows, callsOf(story.value), tr, ended.value),
);

const likely = computed(() => props.answer.cause.likely);
const hasCause = computed(
  () =>
    (story.value.cause.state === 'likely' && !!likely.value) ||
    (story.value.cause.state === 'change' && !!(story.value.change || story.value.cause.change)),
);
const minutes = (n: number) => t('whatChanged.minutes', { n }, n);
/** "At 14:29, 2 minutes before backend's CPU left its usual range." */
const atLine = computed(() => {
  const c = story.value.change;
  const r = first.value;
  if (!c || !r) return '';
  const gap = Math.max(0, Math.round((Date.parse(r.since) - Date.parse(c.at)) / 60_000));
  return t('whatChanged.ep.cause.at', {
    at: hhmm(c.at),
    gap: minutes(gap),
    who: thingName(r.object),
    metric: metricText(r, tr),
  });
});
const causeTitle = computed(() => {
  if (story.value.change) return changeTitle(story.value.change, tr);
  if (story.value.cause.state === 'likely' && likely.value)
    return say(tr, headlineLine(likely.value));
  if (story.value.cause.change) return changeCauseText(story.value.cause.change, tr, hhmm);
  return '';
});
const causeWhy = computed(() => {
  if (story.value.cause.state === 'likely' && likely.value) {
    const why = say(tr, causeLine(likely.value));
    return story.value.change ? `${atLine.value} ${why}`.trim() : why;
  }
  return atLine.value;
});

const ran = computed(() =>
  story.value.checks.filter((c) => c.result !== 'not_run' && c.result !== 'not_applicable'),
);
const found = computed(() => foundChecks(ran.value).length);
const firstName = computed(() => (first.value ? thingName(first.value.object) : ''));
const noneWhy = computed(() => {
  const n = ran.value.length;
  const thing = firstName.value;
  if (!n) return t('whatChanged.ep.cause.noneNoChecks', { thing });
  if (found.value) return t('whatChanged.ep.cause.noneFound', { n, found: found.value }, n);
  return t('whatChanged.ep.cause.noneRan', { n, thing }, n);
});
const link = computed(() =>
  first.value ? objectLink(first.value.object, props.clusterId) : undefined,
);

const goto = (i: number) => {
  const e = episodes.value[i];
  if (e) emit('select', e.from);
};
</script>

<template>
  <section
    class="rounded-2xl border border-page-hairline bg-page-panel bg-[radial-gradient(110%_150%_at_100%_0%,var(--color-wc-glow-amber),transparent_55%)] px-7 py-6.5 max-md:px-4.5 max-md:py-5"
    aria-labelledby="wc-verdict-headline"
    :data-kind="kind"
    data-testid="wc-verdict"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-13 text-page-muted">
        <span :class="[PILL, 'h-7.5 max-w-full font-semibold']" data-testid="wc-verdict-count">
          <Activity class="size-3.75 shrink-0 text-wc-amber" aria-hidden="true" />
          <span class="truncate">{{
            $t(`whatChanged.ep.verdict.count.${countPast ? 'past' : 'now'}`, { n: things }, things)
          }}</span>
        </span>
        <span data-testid="wc-verdict-when">{{ when }}</span>
      </div>
      <div
        v-if="episodes.length > 1"
        class="inline-flex items-center gap-2.5 text-[12.5px] text-page-muted"
        role="group"
        :aria-label="$t('whatChanged.ep.verdict.stepper')"
        data-testid="wc-verdict-stepper"
      >
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-[9px] border border-page-hairline text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-40 max-lg:size-11"
          :aria-label="$t('whatChanged.ep.verdict.prev')"
          :disabled="index <= 0"
          data-testid="wc-verdict-prev"
          @click="goto(index - 1)"
        >
          <ChevronLeft class="size-3.5" aria-hidden="true" />
        </button>
        <span data-testid="wc-verdict-of">{{
          $t('whatChanged.ep.verdict.of', { i: index + 1, n: episodes.length })
        }}</span>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-[9px] border border-page-hairline text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-40 max-lg:size-11"
          :aria-label="$t('whatChanged.ep.verdict.next')"
          :disabled="index >= episodes.length - 1"
          data-testid="wc-verdict-next"
          @click="goto(index + 1)"
        >
          <ChevronRight class="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      class="mt-4 grid grid-cols-[minmax(0,1.5fr)_minmax(300px,1fr)] items-start gap-x-7 gap-y-5.5 max-lg:grid-cols-1"
    >
      <div class="min-w-0">
        <h1
          id="wc-verdict-headline"
          class="m-0 max-w-[24ch] text-32 leading-tight font-bold tracking-[-0.025em] text-page-text [overflow-wrap:anywhere] max-md:text-24"
          data-testid="wc-verdict-headline"
        >
          {{ title }}
        </h1>
        <p
          class="mt-3 max-w-[52ch] text-[15px] text-page-body [overflow-wrap:anywhere]"
          data-testid="wc-verdict-second"
        >
          <template v-for="(p, i) in second" :key="i"
            ><b v-if="p.bold" class="font-semibold text-page-text">{{ p.text }}</b
            ><template v-else>{{ p.text }}</template></template
          >
        </p>
      </div>

      <div
        class="min-w-0 rounded-xl border border-page-hairline bg-page-drawer px-4.5 py-4"
        data-testid="wc-verdict-cause"
        :data-state="hasCause ? 'likely' : 'none'"
      >
        <span :class="[PILL, 'h-7.5 font-semibold']">
          <CircleCheck
            v-if="hasCause"
            class="size-3.75 shrink-0 text-wc-green"
            aria-hidden="true"
          />
          <CircleMinus v-else class="size-3.75 shrink-0 text-page-muted" aria-hidden="true" />
          {{ hasCause ? $t('whatChanged.ep.verdict.likely') : $t('whatChanged.ep.verdict.none') }}
        </span>
        <p
          class="mt-3 text-[15px] leading-snug font-semibold text-page-text [overflow-wrap:anywhere]"
          data-testid="wc-verdict-cause-title"
        >
          {{ hasCause ? causeTitle : $t('whatChanged.ep.cause.noneTitle', { thing: firstName }) }}
        </p>
        <p class="mt-1 text-[12.5px] text-page-muted" data-testid="wc-verdict-cause-why">
          {{ hasCause ? causeWhy : noneWhy }}
        </p>
        <div class="mt-3.5 flex flex-wrap gap-2">
          <!-- No check applies (a fleet's edge metrics): nothing to see, the sentence says so. -->
          <button
            v-if="hasCause || ran.length > 0"
            type="button"
            class="app-cta min-h-9.5 px-4 max-md:min-h-11 text-[13.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text"
            data-testid="wc-verdict-evidence"
            @click="emit('evidence')"
          >
            {{
              hasCause
                ? $t('whatChanged.ep.verdict.evidence')
                : $t('whatChanged.ep.verdict.seeChecks', { n: ran.length }, ran.length)
            }}
          </button>
          <RouterLink
            v-if="link"
            :to="link"
            class="inline-flex min-h-9.5 items-center justify-center rounded-[9px] border border-page-hairline px-3.5 text-13 font-medium text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text max-lg:min-h-11"
            data-testid="wc-verdict-goto"
          >
            {{ $t('whatChanged.ep.verdict.goTo', { thing: firstName }) }}
          </RouterLink>
        </div>
      </div>
    </div>
  </section>
</template>
