<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { CauseHistoryAnswer } from '@watchlog/api-types';
import { ArrowLeft, Check } from '@lucide/vue';
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api, ApiError } from '@/api/client';
import ProblemCard from '@/components/problems/ProblemCard.vue';
import ProblemListRow from '@/components/problems/ProblemListRow.vue';
import QuestionCard, { type AnsweredQuestion } from '@/components/problems/QuestionCard.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { useCompact } from '@/composables/useNarrow';
import { usePolling } from '@/composables/usePolling';
import { useProblemCharts } from '@/composables/useProblemCharts';
import { say } from '@/lib/causes';
import {
  groupRows,
  headerLines,
  isQuiet,
  problemRows,
  type ProblemRowView,
} from '@/lib/problem-groups';
import {
  causeOf,
  solvedCauses,
  solvedRow,
  solvedSub,
  type HistoryView,
} from '@/lib/problem-history';
import { questionOf, questionWords } from '@/lib/problem-question';
import { dayWords, problemWords, subWords, type Speak } from '@/lib/problem-words';
import { useApplicationsStore } from '@/stores/applications';
import { useClustersStore } from '@/stores/clusters';
import { useProblemsStore } from '@/stores/problems';
import { useToastStore } from '@/stores/toast';

// Problems (ADR-334): a list on the left, in groups by what to do first, and the picked
// problem's card on the right. One row per cause; the page's address keeps the picked one. Under
// 1024 px the list is the page and a row opens its card as its own view. The last group is what
// was solved in the last 30 days (Pro). With nothing broken the page says so, in one column with
// the questions under it.
const { t, te } = useI18n();
const s: Speak = {
  t: (key, values, plural) =>
    plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural),
  has: (key) => te(key),
};
const route = useRoute();
const router = useRouter();
const clusters = useClustersStore();
const applications = useApplicationsStore();
const store = useProblemsStore();
const toast = useToastStore();
const compact = useCompact();

const now = ref(Date.now());
type Ref = { id: string; name: string; kind: 'kubernetes' | 'server' };
const page = useLoader(async () => {
  await clusters.ensure();
  if (clusters.everything) {
    const all = await store.loadAll();
    return { problems: all.problems, clusters: all.clusters as Ref[], cluster: null };
  }
  const c = clusters.selected;
  if (!c) return null;
  const one = await store.load(c.id);
  return { problems: one.problems, clusters: [one.cluster] as Ref[], cluster: one.cluster as Ref };
});
const answer = computed(() => page.data.value ?? null);
const clusterId = computed(() => answer.value?.cluster?.id ?? null);
const answered = shallowRef<AnsweredQuestion | null>(null);
/** Answered questions: gone from the list at once, though an alert can take a minute to close. */
const answeredRows = ref(new Set<string>());
const rows = computed(() =>
  problemRows(answer.value?.problems.items ?? [], now.value).filter(
    (r) => !answeredRows.value.has(r.id),
  ),
);
const groups = computed(() => groupRows(rows.value));
const quiet = computed(() => isQuiet(rows.value));
const header = computed(() =>
  headerLines(rows.value)
    .map((l) => say(s.t, l))
    .join(' '),
);

// ---- the charts, and what happened before ----
const { load: loadCharts, chartOf } = useProblemCharts();
const history = ref<HistoryView>({ state: 'loading' });
const HISTORY_MS = 5 * 60_000;
let historyAt = 0;
let historyFor: string | null = null;
async function loadHistory(force = false) {
  const scope = clusterId.value ?? '';
  if (!force && historyFor === scope && Date.now() - historyAt < HISTORY_MS) return;
  if (historyFor !== scope) history.value = { state: 'loading' };
  historyFor = scope;
  historyAt = Date.now();
  let next: HistoryView;
  try {
    const res = await api<CauseHistoryAnswer>(
      `/cause-history${scope ? `?cluster=${encodeURIComponent(scope)}` : ''}`,
    );
    next =
      res.access === 'pro'
        ? { state: 'pro', days: res.days, causes: res.causes ?? [] }
        : { state: 'locked', days: res.days, upgrade: true };
  } catch (err) {
    // Without the module or its licence the route isn't there (404), or it ended (403).
    next =
      err instanceof ApiError && (err.status === 404 || err.status === 403)
        ? { state: 'locked', days: 30, upgrade: false }
        : { state: 'failed' };
  }
  if (historyFor === scope) history.value = next;
}

async function refresh() {
  await page.load();
  now.value = Date.now();
  if (!answer.value) return;
  // Once the server drops an answered row it may come back: then it is a new question.
  const listed = new Set(problemRows(answer.value.problems.items, now.value).map((r) => r.id));
  for (const id of answeredRows.value) if (!listed.has(id)) answeredRows.value.delete(id);
  void loadCharts(
    rows.value.map((r) => r.head),
    clusterId.value,
  );
  void loadHistory();
}
const poll = usePolling(refresh, 30_000);
onMounted(() => {
  void refresh();
  poll.start();
  if (!applications.loaded) void applications.load().catch(() => undefined);
});
watch(
  () => [clusters.selected?.id, clusters.everything] as const,
  ([id, all], [old, wasAll]) => {
    if ((id && old && id !== old) || all !== wasAll) {
      answered.value = null;
      void refresh();
    }
  },
);

// ---- the rows' words ----
const everything = computed(() => !!answer.value && !answer.value.cluster);
/** The cluster a row is in; a monitor linked to none is Uptime's. */
const clusterName = (id?: string | null) =>
  answer.value?.cluster?.name ??
  answer.value?.clusters.find((c) => c.id === id)?.name ??
  t('nav.uptime');
const iconOf = (r: ProblemRowView) => ({ kind: r.head.kind, type: r.head.about.type });
const listed = computed(() =>
  groups.value.map((g) => ({
    key: g.key,
    rows: g.rows.map((r) => {
      const cluster = everything.value ? clusterName(r.head.clusterId) : null;
      if (g.key === 'question') {
        const q = questionOf(r);
        return {
          row: r,
          title: questionWords(s, q).short,
          sub: [
            q.since ? t('problems.sub.since', { date: dayWords(q.since, now.value, true) }) : null,
            cluster,
          ]
            .filter(Boolean)
            .join(' · '),
        };
      }
      const w = problemWords(s, r.head, now.value);
      return { row: r, title: w.short, sub: subWords(s, r, w, now.value, cluster) };
    }),
  })),
);

// ---- solved, last 30 days (Pro) ----
const typeOf = (id: string) => applications.list.find((a) => a.id === id)?.type ?? null;
const solved = computed(() => solvedCauses(history.value, rows.value));
const solvedListed = computed(() =>
  solved.value.map((c) => {
    const row = solvedRow(c, typeOf);
    return {
      cause: c,
      row,
      title: problemWords(s, row.head, now.value, true).short,
      sub: solvedSub(s, c, now.value, everything.value ? clusterName(c.clusterId) : null),
    };
  }),
);
const solvedOpen = ref(false);
const historyDays = computed(() =>
  history.value.state === 'pro' || history.value.state === 'locked' ? history.value.days : 30,
);

// ---- the picked problem, in the address ----
const wanted = computed(() =>
  typeof route.query.problem === 'string' && route.query.problem ? route.query.problem : null,
);
const pickedSolved = computed(
  () => solvedListed.value.find((x) => x.row.id === wanted.value) ?? null,
);
const picked = computed<ProblemRowView | null>(() => {
  if (pickedSolved.value) return pickedSolved.value.row;
  // A row is found by any of its items too: a link to one of two alerts of one cause.
  const hit = rows.value.find(
    (r) => r.id === wanted.value || [r.head, ...r.others].some((p) => p.id === wanted.value),
  );
  if (hit) return hit;
  // On a phone the list is the page; a quiet page shows its questions itself.
  return compact.value || quiet.value ? null : (rows.value[0] ?? null);
});
/** On a phone: the card is its own view. */
const alone = computed(() => compact.value && !!picked.value && !quietQuestion.value);
const quietQuestion = computed(() => quiet.value && !!picked.value && !pickedSolved.value);
// A link to a solved one opens its group.
watch(
  pickedSolved,
  (x) => {
    if (x) solvedOpen.value = true;
  },
  { immediate: true },
);
watch([solvedOpen, solvedListed], ([open, list]) => {
  if (open)
    void loadCharts(
      list.filter((x) => x.cause.alertId).map((x) => x.row.head),
      clusterId.value,
    );
});

const back = ref<HTMLElement | null>(null);
async function pick(r: ProblemRowView) {
  answered.value = null;
  const to = { query: { ...route.query, problem: r.id } };
  // On a phone the browser's own Back returns to the list.
  await (compact.value ? router.push(to) : router.replace(to));
  if (!compact.value) return;
  await nextTick();
  document.getElementById('main')?.scrollTo({ top: 0 });
  back.value?.focus();
}
/** The address without the picked problem. */
const unpicked = () => ({
  query: Object.fromEntries(Object.entries(route.query).filter(([k]) => k !== 'problem')),
});
async function toList() {
  const id = picked.value?.id;
  await router.replace(unpicked());
  await nextTick();
  const rowsShown = document.querySelectorAll<HTMLElement>('[data-testid="problem-row"]');
  [...rowsShown].find((x) => x.dataset.row === id)?.focus();
}

// ---- an answered question ----
const undoing = ref(false);
function onAnswered(a: AnsweredQuestion) {
  answered.value = a;
  answeredRows.value.add(a.row);
  void router.replace(unpicked());
  void refresh();
}
async function undo() {
  const a = answered.value;
  if (!a) return;
  undoing.value = true;
  try {
    for (const path of a.undo) await api(path, { method: 'DELETE' });
    answered.value = null;
    answeredRows.value.delete(a.row);
    toast.show(t('egress.expected.undone'));
    await refresh();
  } catch {
    toast.show(t('problems.question.failed'), 'warning');
  } finally {
    undoing.value = false;
  }
}
const clusterOf = (r: ProblemRowView) => r.head.clusterId ?? clusterId.value;
const PILL =
  'inline-flex min-h-11 items-center rounded-full bg-surface-1 px-4 text-14 font-[550] text-text hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text';
</script>

<template>
  <div class="mx-auto flex w-full max-w-[1240px] flex-col md:pt-1.5" data-testid="problems-page">
    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('problems.error')"
      :retrying="page.loading.value"
      @retry="refresh"
    />

    <div
      v-if="page.skeleton.value"
      class="flex flex-wrap gap-6"
      :aria-label="$t('common.loading')"
      data-testid="problems-skeleton"
    >
      <div class="flex flex-[1_1_340px] flex-col gap-2">
        <Skeleton v-for="i in 5" :key="i" shape="rect" class="h-18 rounded-[18px]" />
      </div>
      <Skeleton shape="rect" class="h-120 flex-[999_1_520px] rounded-[24px]" />
    </div>

    <template v-else-if="page.loaded.value && answer">
      <header v-if="!alone" class="flex flex-wrap items-baseline gap-x-3.5 gap-y-0.5">
        <h2 class="text-26 leading-tight font-bold tracking-[-0.025em] text-text">
          {{ $t('nav.problemsPage') }}
        </h2>
        <p class="text-[15px] text-text-muted" data-testid="problems-headline">{{ header }}</p>
      </header>
      <button
        v-else
        ref="back"
        type="button"
        class="inline-flex min-h-11 w-fit items-center gap-1.5 text-14 font-medium text-text"
        data-testid="problems-back"
        @click="toList"
      >
        <ArrowLeft class="size-4.5" aria-hidden="true" />{{ $t('problems.card.back') }}
      </button>

      <!-- Nothing is broken: said once, with the questions under it. -->
      <div v-if="quiet && !alone" class="mt-4.5 flex max-w-[860px] flex-col gap-4">
        <section
          class="flex items-center gap-4 rounded-[24px] bg-surface-1 px-6.5 py-5.5 max-md:px-4.5"
          data-testid="problems-quiet"
        >
          <span
            class="flex size-11.5 shrink-0 items-center justify-center rounded-[14px] bg-pb-done-soft text-pb-done"
            aria-hidden="true"
          >
            <Check class="size-6" :stroke-width="2.2" />
          </span>
          <div class="min-w-0">
            <h2 class="text-[22px] leading-tight font-bold tracking-tight text-text max-md:text-20">
              {{ $t('problems.quiet.title') }}
            </h2>
            <p class="mt-1 text-[15px] leading-normal text-text-muted">
              {{ $t('problems.quiet.lead') }}
            </p>
          </div>
        </section>
        <QuestionCard
          v-for="r in rows"
          :key="r.id"
          :row="r"
          :cluster-id="clusterOf(r)"
          :now="now"
          @answered="onAnswered"
        />
      </div>

      <div
        v-if="answered && !alone"
        :class="[
          'mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-[24px] bg-surface-1 px-6.5 py-5.5 max-md:px-4.5',
          quiet && 'max-w-[860px]',
        ]"
        role="status"
        data-testid="question-answered"
      >
        <div class="min-w-0 flex-1">
          <p class="text-16 font-semibold text-text">
            {{
              answered.forADay
                ? $t('problems.question.answeredDay')
                : $t('problems.question.answered', { n: answered.count }, answered.count)
            }}
          </p>
          <p class="mt-0.5 text-14 text-text-muted">
            {{ $t('problems.question.still', { name: answered.name }) }}
          </p>
        </div>
        <button
          type="button"
          :disabled="undoing"
          class="inline-flex min-h-11 items-center rounded-full bg-surface-2 px-4.5 text-14 font-medium text-text hover:bg-surface-3 disabled:opacity-60"
          data-testid="question-undo"
          @click="undo"
        >
          {{ $t('problems.question.undo') }}
        </button>
      </div>

      <div :class="['flex flex-wrap items-start gap-6', alone ? 'mt-1' : 'mt-4.5']">
        <nav
          v-if="!alone"
          :class="[
            'flex min-w-0 flex-[1_1_340px] flex-col gap-5',
            quiet && !pickedSolved && 'max-w-[860px]',
          ]"
          :aria-label="$t('problems.listLabel')"
          data-testid="problems-list"
        >
          <template v-if="!quiet">
            <section
              v-for="g in listed"
              :key="g.key"
              :aria-labelledby="`problems-${g.key}`"
              :data-group="g.key"
              data-testid="problems-group"
            >
              <h3 :id="`problems-${g.key}`" class="mb-2 ml-1 text-14 font-[650] text-text">
                {{ $t(`problems.groups.${g.key}`) }}
              </h3>
              <ul class="flex flex-col gap-2">
                <li v-for="x in g.rows" :key="x.row.id">
                  <ProblemListRow
                    :id="x.row.id"
                    :icon="iconOf(x.row)"
                    :title="x.title"
                    :sub="x.sub"
                    :chart="chartOf(x.row.head, clusterId)"
                    :picked="!compact && picked?.id === x.row.id"
                    @pick="pick(x.row)"
                  />
                </li>
              </ul>
            </section>
          </template>
          <!-- What was solved, and what keeps coming back (Pro). -->
          <section
            v-if="history.state === 'locked' || solvedListed.length"
            aria-labelledby="problems-solved"
            data-group="solved"
            data-testid="problems-solved"
          >
            <h3 id="problems-solved" class="mb-2 ml-1 text-14 font-[650] text-text">
              {{ $t('problems.groups.solved', { days: historyDays }) }}
            </h3>
            <p
              v-if="history.state === 'locked'"
              class="ml-1 text-13 leading-normal text-text-muted"
              data-testid="problems-solved-locked"
            >
              {{ $t('problems.solved.locked') }}
              <RouterLink
                v-if="history.upgrade"
                :to="{ name: 'settings', query: { tab: 'billing' } }"
                class="font-medium text-text underline underline-offset-3 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
                >{{ $t('problems.again.upgrade') }}</RouterLink
              >
            </p>
            <template v-else>
              <ul v-if="solvedOpen" id="problems-solved-list" class="flex flex-col gap-2">
                <li v-for="x in solvedListed" :key="x.row.id">
                  <ProblemListRow
                    :id="x.row.id"
                    :icon="iconOf(x.row)"
                    :title="x.title"
                    :sub="x.sub"
                    :chart="x.cause.alertId ? chartOf(x.row.head, clusterId) : null"
                    :picked="!compact && picked?.id === x.row.id"
                    @pick="pick(x.row)"
                  />
                </li>
              </ul>
              <button
                type="button"
                :class="[PILL, solvedOpen ? 'mt-3' : 'mt-1']"
                :aria-expanded="solvedOpen ? 'true' : 'false'"
                aria-controls="problems-solved-list"
                data-testid="problems-solved-toggle"
                @click="solvedOpen = !solvedOpen"
              >
                {{
                  solvedOpen
                    ? $t('problems.solved.hide')
                    : $t('problems.solved.show', { n: solvedListed.length })
                }}
              </button>
            </template>
          </section>
        </nav>

        <div
          v-if="picked && !quietQuestion"
          class="min-w-0 flex-[999_1_520px] lg:sticky lg:top-0"
          data-testid="problems-card-slot"
        >
          <QuestionCard
            v-if="!pickedSolved && picked.head.class === 'question'"
            :key="picked.id"
            :row="picked"
            :cluster-id="clusterOf(picked)"
            :now="now"
            @answered="onAnswered"
          />
          <ProblemCard
            v-else
            :key="picked.id"
            :row="picked"
            :solved="pickedSolved?.cause ?? null"
            :chart="chartOf(picked.head, clusterId)"
            :history="history"
            :cause="pickedSolved?.cause ?? causeOf(history, picked)"
            :now="now"
            :cluster-id="clusterOf(picked)"
            :cluster-name="clusterName(picked.head.clusterId)"
            :type-of="typeOf"
            @changed="refresh"
          />
        </div>
      </div>
    </template>
  </div>
</template>
