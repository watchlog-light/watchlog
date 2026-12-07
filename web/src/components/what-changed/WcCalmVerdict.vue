<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { CircleCheck } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { PILL } from '@/lib/all-clusters-board';
import { hhmm } from '@/lib/what-changed';
import { hourOf, weekStrip, weekdayLong, type EpisodeMark } from '@/lib/what-changed-quiet';

// The quiet page's verdict: "As usual", one headline, one sentence that names the metrics, the
// server or cluster and the hour of the week they are compared with; on the right the last 7
// days, each day a cell with its episodes marked amber by time of day, and the last one.
const props = defineProps<{
  /** The metrics compared now. */
  total: number;
  /** The server or cluster, as the sentence names it. */
  thing: string;
  /** Every episode of the last 7 days, oldest first. */
  marks: EpisodeMark[];
  nowMs: number;
}>();
const { t } = useI18n();

const strip = computed(() => weekStrip(props.marks, props.nowMs));
const dayLabel = (i: number) => {
  const d = strip.value.days[i];
  return !d || d.today ? t('whatChanged.day.today') : d.weekday;
};
const sentence = computed(() =>
  t(
    'whatChanged.calm.verdict',
    {
      n: props.total.toLocaleString('en'),
      thing: props.thing,
      weekday: weekdayLong(props.nowMs),
      hour: hourOf(props.nowMs),
    },
    props.total,
  ),
);
const last = computed(() => {
  const l = strip.value.last;
  if (!l) return null;
  return {
    key: l.open ? 'whatChanged.calm.week.lastOpen' : 'whatChanged.calm.week.last',
    when: t('whatChanged.calm.week.when', { day: dayLabel(l.day), at: hhmm(l.from) }),
    minutes: t('whatChanged.minutes', { n: l.minutes }, l.minutes),
  };
});
</script>

<template>
  <section
    class="calm-glow rounded-2xl border border-page-hairline px-7 py-6.5 max-md:px-4 max-md:py-5"
    aria-labelledby="wc-calm-title"
    data-testid="wc-calm-verdict"
  >
    <div
      class="grid grid-cols-[minmax(0,1.5fr)_minmax(300px,1fr)] items-center gap-x-9 gap-y-5.5 max-md:grid-cols-1"
    >
      <div class="min-w-0">
        <span :class="[PILL, 'h-[30px] font-semibold']" data-testid="wc-calm-pill">
          <CircleCheck class="size-[15px] shrink-0 text-wc-green" aria-hidden="true" />
          {{ $t('whatChanged.calm.pill') }}
        </span>
        <h2
          id="wc-calm-title"
          class="mt-3.5 text-32 leading-[1.2] font-bold tracking-[-0.025em] text-page-text max-md:text-24"
        >
          {{ $t('whatChanged.calm.headline') }}
        </h2>
        <p
          class="mt-3 max-w-[54ch] text-[15px] leading-normal text-page-body"
          data-testid="wc-calm-sentence"
        >
          {{ sentence }}
        </p>
      </div>

      <div class="min-w-0" data-testid="wc-calm-week">
        <div class="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span class="text-11 font-semibold tracking-[0.08em] text-page-muted uppercase">{{
            $t('whatChanged.calm.week.title')
          }}</span>
          <span v-if="strip.count" class="text-13 text-page-muted" data-testid="wc-calm-summary">{{
            $t(
              'whatChanged.calm.week.summary',
              { n: strip.count, min: strip.minutes.toLocaleString('en') },
              strip.count,
            )
          }}</span>
        </div>
        <div
          role="img"
          class="flex gap-1"
          :aria-label="$t('whatChanged.calm.week.aria', { n: strip.count }, strip.count)"
        >
          <div
            v-for="(d, i) in strip.days"
            :key="d.startMs"
            class="min-w-0 flex-1"
            data-testid="wc-calm-day"
          >
            <div class="relative h-[22px] overflow-hidden rounded-[4px] bg-page-raised">
              <span
                v-for="(s, j) in d.segments"
                :key="j"
                class="absolute inset-y-0 min-w-[3px] rounded-[2px] bg-wc-amber"
                :style="{ left: `min(${s.left}%, calc(100% - 3px))`, width: `${s.width}%` }"
                data-testid="wc-calm-mark"
              />
            </div>
            <div class="mt-1.5 truncate font-mono text-12 text-page-faint">{{ dayLabel(i) }}</div>
          </div>
        </div>
        <p v-if="last" class="mt-3 text-13 text-page-muted" data-testid="wc-calm-last">
          <i18n-t :keypath="last.key" scope="global">
            <template #when
              ><span class="text-page-text">{{ last.when }}</span></template
            >
            <template #minutes>{{ last.minutes }}</template>
          </i18n-t>
        </p>
        <p v-else class="mt-3 text-13 text-page-muted" data-testid="wc-calm-none">
          {{ $t('whatChanged.calm.week.none') }}
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* The faint green glow in the card's corner: everything as usual. */
.calm-glow {
  background:
    radial-gradient(110% 150% at 100% 0%, var(--wc-glow-green), transparent 55%), var(--page-panel);
}
</style>
