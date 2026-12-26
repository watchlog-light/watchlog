<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Alert, AlertDetail, EgressExpectationCreated, Silence } from '@watchlog/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { api } from '@/api/client';
import { silenceMatchersFor } from '@/lib/alerts';
import type { ProblemRowView } from '@/lib/problem-groups';
import {
  cutAlerts,
  destinationLine,
  egressQuery,
  expectedBodies,
  LARGE_QUIET_MINUTES,
  questionOf,
  questionWords,
  resolverName,
  type Destination,
} from '@/lib/problem-question';
import { whenWords, type Speak } from '@/lib/problem-words';
import { useAuthStore } from '@/stores/auth';
import ProblemTile from './ProblemTile.vue';

/** What was answered, and what takes it back: the paths to delete. */
export interface AnsweredQuestion {
  row: string;
  undo: string[];
  name: string;
  count: number;
  /** A silence that ends, not an expectation that stays. */
  forADay: boolean;
}

// "Is this right?" (ADR-334): who talks to which addresses, and two answers. Yes marks them
// expected through the Egress page's own action (ADR-186), and the page then offers an Undo; no
// opens the source in Egress.
const props = defineProps<{ row: ProblemRowView; clusterId: string | null; now: number }>();
const emit = defineEmits<{ answered: [a: AnsweredQuestion] }>();
const { t, te } = useI18n();
const auth = useAuthStore();
const s: Speak = {
  t: (key, values, plural) =>
    plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural),
  has: (key) => te(key),
};
const q = computed(() => questionOf(props.row));
const words = computed(() => questionWords(s, q.value));
const tiles = computed(() => q.value.destinations.slice(0, 6));
const source = computed(() => ({
  name: q.value.source,
  words:
    q.value.members > 1
      ? t('problems.question.members', { n: q.value.members })
      : t(
          props.row.head.labels.compose_service
            ? 'problems.kind.composeService'
            : `problems.kind.${q.value.sourceKind}`,
        ),
  icon: { kind: q.value.sourceKind },
}));
const busy = ref(false);
const failed = ref(false);

async function yes() {
  if (!props.clusterId) return;
  busy.value = true;
  failed.value = false;
  const undo: string[] = [];
  try {
    const forADay = q.value.kind === 'large';
    await (forADay ? quiet(undo) : expect(undo));
    emit('answered', {
      row: props.row.id,
      undo,
      name: q.value.source,
      count: undo.length,
      forADay,
    });
  } catch {
    // Half an answer is none: what was marked is taken back.
    for (const path of undo) await api(path, { method: 'DELETE' }).catch(() => undefined);
    failed.value = true;
  } finally {
    busy.value = false;
  }
}
/** Marks every destination expected for this source (ADR-186). */
async function expect(undo: string[]) {
  // The row lists ten destinations of an alert at most: the rest come from the alert itself.
  const full = new Map<string, Destination[]>();
  for (const id of cutAlerts(q.value)) {
    const a = await api<AlertDetail>(`/alerts/${id}`);
    const list = (a.alert as { destinations?: { destination: string; port: number }[] })
      .destinations;
    if (list?.length)
      full.set(
        id,
        list.map((d) => ({
          destination: d.destination,
          port: d.port || null,
          name: resolverName(d.destination) ?? d.destination,
          alertId: id,
        })),
      );
  }
  for (const body of expectedBodies(q.value, props.clusterId!, full)) {
    const res = await api<EgressExpectationCreated>('/egress/expected', { method: 'POST', body });
    undo.push(`/egress/expected/${res.expectation.id}`);
  }
}
/** Silences the upload's alert for its source (ADR-077). */
async function quiet(undo: string[]) {
  for (const p of q.value.items) {
    if (!p.rule?.id) continue;
    const alert = { rule: { id: p.rule.id }, cluster: { id: props.clusterId }, labels: p.labels };
    const res = await api<Silence>('/silences', {
      method: 'POST',
      body: {
        matchers: silenceMatchersFor(alert as unknown as Alert),
        durationMinutes: LARGE_QUIET_MINUTES,
        comment: '',
      },
    });
    undo.push(`/silences/${res.id}`);
  }
}
const PILL =
  'inline-flex min-h-11 items-center justify-center rounded-full text-14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text';
</script>

<template>
  <article
    class="min-w-0 rounded-[24px] bg-surface-1 px-6.5 pt-6 pb-6.5 max-md:px-4.5"
    :aria-label="$t('problems.cardLabel')"
    :data-row="row.id"
    data-testid="question-card"
  >
    <p class="flex items-center gap-2 text-14 font-semibold text-text-muted">
      <span class="size-[9px] rounded-full bg-pb-calm-dot" aria-hidden="true" />{{
        whenWords(s, row, now)
      }}
    </p>
    <h2
      class="mt-2 text-24 leading-[1.25] font-bold tracking-tight text-balance break-words text-text max-md:text-20"
      data-testid="question-title"
    >
      {{ words.title }}
    </h2>
    <p class="mt-1.5 max-w-[64ch] text-[15px] leading-normal text-pretty text-text-muted">
      {{ words.line }}
    </p>
    <div class="mt-4.5 flex flex-wrap items-center gap-x-4 gap-y-3" data-testid="question-tiles">
      <ProblemTile :tile="source" tone="cause" />
      <svg
        class="h-6 w-8.5 shrink-0 fill-none stroke-pb-calm-dot"
        viewBox="0 0 34 24"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        role="img"
        :aria-label="$t('problems.question.talks')"
      >
        <path d="M2 12h29M24 5l7 7-7 7" />
      </svg>
      <ProblemTile
        v-for="d in tiles"
        :key="`${d.destination}:${d.port}`"
        :tile="{ name: d.name, words: destinationLine(s, d), icon: { kind: 'destination' } }"
      />
    </div>
    <p v-if="failed" class="mt-4 text-14 text-critical-text" role="alert">
      {{ $t('problems.question.failed') }}
    </p>
    <div class="mt-5 flex flex-wrap gap-2.5">
      <button
        v-if="auth.canManage"
        type="button"
        :disabled="busy"
        :class="[
          PILL,
          'min-w-42 bg-cause-root px-5 font-semibold text-on-cause-root hover:opacity-90 disabled:opacity-60',
        ]"
        data-testid="question-yes"
        @click="yes"
      >
        {{ $t('problems.question.yes') }}
      </button>
      <RouterLink
        :to="{
          name: 'egress',
          query: { ...(clusterId ? { cluster: clusterId } : {}), ...egressQuery(q) },
        }"
        :class="[PILL, 'bg-surface-2 px-4.5 font-medium text-text hover:bg-surface-3']"
        data-testid="question-no"
        >{{ $t('problems.question.no') }}</RouterLink
      >
    </div>
    <p
      v-if="!auth.canManage && !auth.demoMode"
      class="mt-3 text-13 text-text-muted"
      data-testid="question-only-managers"
    >
      {{ $t('problems.question.onlyManagers') }}
    </p>
  </article>
</template>
