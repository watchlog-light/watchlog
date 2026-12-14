<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { RotateCcwClock } from '@lucide/vue';
import type { ReplayEpisode } from '@watchlog/api-types';
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import AcStatusIcon from '@/components/all-clusters/AcStatusIcon.vue';
import type { ReplayThing } from '@/lib/vitals-replay';

// Vitals' card during the replay (1.14.0): the moment shown and the selected thing. Its alert
// open then, once, with when it fired and resolved and "Open the alert"; then the two of its
// other alerts of the day nearest that moment. With nothing selected, how many problems were
// open then. "Back to now" returns to the live map.
const props = defineProps<{
  at: number;
  thing: ReplayThing | null;
  /** Problems open at the moment shown. */
  open: number;
  /** "14:05", "Yesterday 14:05". */
  time: (ms: number) => string;
}>();
const emit = defineEmits<{ now: [] }>();

const isOpen = (e: ReplayEpisode) =>
  Date.parse(e.from) <= props.at && (!e.to || props.at < Date.parse(e.to));
/** Its alert open then: the critical one first, then the newest. */
const head = computed<ReplayEpisode | null>(() => {
  const then = (props.thing?.episodes ?? []).filter(isOpen);
  return then.find((e) => e.severity === 'critical') ?? then[0] ?? null;
});
/** Its other alerts of the day nearest the moment shown, the newest first. */
const rest = computed(() =>
  (props.thing?.episodes ?? [])
    .filter((e) => e.alertId !== head.value?.alertId)
    .map((e) => ({ e, d: Math.abs(Date.parse(e.from) - props.at) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 2)
    .map((x) => x.e)
    .sort((a, b) => Date.parse(b.from) - Date.parse(a.from)),
);
const more = computed(() =>
  Math.max(0, (props.thing?.episodes.length ?? 0) - (head.value ? 1 : 0) - rest.value.length),
);
const BUTTON = 'inline-flex min-h-11 items-center rounded-control px-4 text-14';
</script>

<template>
  <section
    class="flex w-full max-w-[440px] flex-col gap-3 rounded-[12px] border border-border bg-surface-1 p-4.5 shadow-lg max-sm:p-4"
    :aria-label="$t('vitals.replay.card.label')"
    data-testid="vitals-replay-card"
  >
    <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-13">
      <span
        class="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 text-text"
        data-testid="vitals-replay-card-time"
      >
        <RotateCcwClock class="size-3.5 text-text-muted" aria-hidden="true" />
        <span class="font-semibold">{{ time(at) }}</span>
      </span>
      <template v-if="thing">
        <span class="font-mono text-text">{{ thing.subject.name }}</span>
        <span class="text-text-muted">{{ thing.subject.cluster.name }}</span>
      </template>
    </div>
    <div class="flex flex-col gap-1">
      <p
        class="text-16 leading-snug font-semibold break-words text-text"
        data-testid="vitals-replay-card-sentence"
      >
        <template v-if="head">{{ head.title }}</template>
        <template v-else-if="thing">{{ $t('vitals.replay.card.quiet') }}</template>
        <template v-else>{{ $t('vitals.replay.card.none', { n: open }, open) }}</template>
      </p>
      <p v-if="head" class="flex items-center gap-1.5 text-13 text-text-muted">
        <AcStatusIcon :status="head.severity" />
        {{ $t(`allClusters.status.${head.severity}`) }} ·
        {{
          head.to
            ? $t('vitals.replay.card.span', {
                from: time(Date.parse(head.from)),
                to: time(Date.parse(head.to)),
              })
            : $t('vitals.replay.card.still', { from: time(Date.parse(head.from)) })
        }}
      </p>
    </div>
    <div v-if="rest.length" class="flex flex-col gap-1.5" data-testid="vitals-replay-episodes">
      <p class="text-11 font-semibold tracking-wider text-text-muted uppercase">
        {{ $t('vitals.replay.card.more') }}
      </p>
      <ul class="flex flex-col gap-1.5 text-13">
        <li v-for="e in rest" :key="e.alertId" class="flex items-start gap-2">
          <AcStatusIcon :status="e.severity" class="mt-0.5" />
          <span class="min-w-0 flex-1 text-text-muted">
            <span class="text-text">{{ e.title }}</span> ·
            {{
              e.to
                ? $t('vitals.replay.card.span', {
                    from: time(Date.parse(e.from)),
                    to: time(Date.parse(e.to)),
                  })
                : $t('vitals.replay.card.still', { from: time(Date.parse(e.from)) })
            }}
          </span>
          <RouterLink
            :to="{ name: 'alert', params: { id: e.alertId } }"
            class="-my-3 inline-flex min-h-11 min-w-11 flex-none items-center justify-center text-text underline decoration-border-strong underline-offset-4 hover:decoration-text"
            :aria-label="$t('vitals.replay.card.openLabel', { title: e.title })"
            data-testid="vitals-replay-alert"
          >
            {{ $t('vitals.replay.card.openShort') }}
          </RouterLink>
        </li>
      </ul>
      <p v-if="more" class="text-12 text-text-muted">
        {{ $t('vitals.replay.card.andMore', { n: more }, more) }}
      </p>
    </div>
    <div class="flex flex-wrap gap-2.5 pt-1">
      <RouterLink
        v-if="head"
        :to="{ name: 'alert', params: { id: head.alertId } }"
        :class="[BUTTON, 'bg-text font-semibold text-bg hover:opacity-90']"
        data-testid="vitals-replay-card-open"
      >
        {{ $t('vitals.replay.card.alert') }}
      </RouterLink>
      <button
        type="button"
        :class="[
          BUTTON,
          head
            ? 'border border-border text-text hover:bg-surface-2'
            : 'bg-text font-semibold text-bg hover:opacity-90',
        ]"
        data-testid="vitals-replay-card-now"
        @click="emit('now')"
      >
        {{ $t('vitals.replay.now') }}
      </button>
    </div>
  </section>
</template>
