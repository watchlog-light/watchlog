<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import type { HistoryView, SolvedCause } from '@/lib/problem-history';
import { whenShort } from '@/lib/problem-words';

// "Has this happened before?" (ADR-279) in one line of the card (ADR-334): how often in the last
// 30 days, a block per day, and when it last began. Without Pro, one line with the gate.
const props = defineProps<{
  history: HistoryView;
  cause: SolvedCause | null;
  now: number;
  solved?: boolean;
  /** When the open problem began. */
  since?: string | null;
}>();
const { t } = useI18n();
const planPage = { name: 'settings', query: { tab: 'billing' } };
const days = computed(() =>
  props.history.state === 'pro' || props.history.state === 'locked' ? props.history.days : 30,
);
/** It began before the days counted, so nothing is known about "first": no line. */
const older = computed(
  () =>
    !props.solved &&
    !props.cause &&
    !!props.since &&
    props.now - Date.parse(props.since) > days.value * 86_400_000,
);
const last = computed(() =>
  props.cause
    ? t(props.solved ? 'problems.again.lastTime' : 'problems.again.last', {
        when: whenShort(props.cause.lastAt, props.now),
      })
    : '',
);
</script>

<template>
  <div
    v-if="history.state === 'locked' || (history.state === 'pro' && !older)"
    class="mt-5.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-14 text-text-muted"
    :data-state="history.state"
    data-testid="problem-history"
  >
    <template v-if="history.state === 'locked'">
      <span>{{ $t('problems.again.title') }}</span>
      <span>
        {{ $t('problems.again.locked') }}
        <RouterLink
          v-if="history.upgrade"
          :to="planPage"
          class="font-medium text-text underline underline-offset-3 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
          data-testid="problem-history-upgrade"
          >{{ $t('problems.again.upgrade') }}</RouterLink
        >
      </span>
    </template>
    <span v-else-if="!cause || (cause.count < 2 && !solved)" data-testid="problem-history-first">{{
      $t('problems.again.first', { days })
    }}</span>
    <template v-else>
      <span>
        {{ $t('problems.again.title') }}
        <strong class="font-semibold text-text">{{
          $t('problems.again.times', { n: cause.count.toLocaleString('en') })
        }}</strong>
        {{ $t('problems.again.inDays', { days }) }}
      </span>
      <span
        class="flex max-w-80 min-w-40 flex-[1_1_200px] gap-[3px]"
        role="img"
        :aria-label="
          $t('problems.again.label', { n: cause.days.filter((n) => n > 0).length, days })
        "
        data-testid="problem-history-days"
      >
        <span
          v-for="(n, i) in cause.days"
          :key="i"
          :class="['h-3.5 min-w-0 flex-1 rounded-[3px]', n > 0 ? 'bg-pb-off' : 'bg-border']"
          :data-on="n > 0 ? '' : undefined"
        />
      </span>
      <span class="text-13">{{ last }}</span>
    </template>
  </div>
</template>
