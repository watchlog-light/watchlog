<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ChevronDown, CircleCheck } from '@lucide/vue';
import { computed, onMounted, reactive, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import CauseHistory from '@/components/problems/CauseHistory.vue';
import ProblemRow from '@/components/problems/ProblemRow.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { usePolling } from '@/composables/usePolling';
import { say } from '@/lib/causes';
import {
  groupProblems,
  mergeProblems,
  PROBLEM_GROUPS,
  problemsHeadline,
  type ProblemGroup,
} from '@/lib/problems';
import { useClustersStore } from '@/stores/clusters';
import { useProblemsStore } from '@/stores/problems';

// Problems (1.12.0, ADR-278): every open problem of the selected cluster or Server fleet with
// its probable cause, from GET /problems (the overview's Needs attention list, the one MCP's
// get_problems reads). The headline counts them and says for how many WatchLog knows why (in
// green, one line, 1.13), a thin three-part bar shows the split, then three groups (knows why,
// leads to check, no clear cause), each its own card and hidden when empty. One row per cause
// (ADR-286): problems with the same cause on the same subject are one row. Leads and no clear
// cause show their first three, then "Show N more". Under them, "Has this happened before?"
// (Pro, ADR-279).
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const clusters = useClustersStore();
const store = useProblemsStore();

// The Everything scope (1.15.0): every cluster's and fleet's problems and every down monitor's
// (GET /problems/all), each row naming its cluster and opening in it.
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
  return { problems: one.problems, clusters: [one.cluster], cluster: one.cluster as Ref | null };
});
onMounted(() => void page.load());
// Again when the user picks another cluster or Everything (not when the first load selects one).
watch(
  () => [clusters.selected?.id, clusters.everything] as const,
  ([id, all], [old, wasAll]) => {
    if ((id && old && id !== old) || all !== wasAll) void page.load();
  },
);
/** The cluster a row is in: its own in Everything; a monitor linked to none is Uptime's. */
const nameOf = (p: { clusterId?: string }) =>
  answer.value?.cluster?.name ??
  answer.value?.clusters.find((c) => c.id === p.clusterId)?.name ??
  t('nav.uptime');
const poll = usePolling(() => page.load(), 30_000);
onMounted(poll.start);

const answer = computed(() => page.data.value ?? null);
const items = computed(() => answer.value?.problems.items ?? []);
const groups = computed(() => groupProblems(items.value));
const counts = computed(
  () =>
    Object.fromEntries(PROBLEM_GROUPS.map((g) => [g, groups.value[g].length])) as Record<
      ProblemGroup,
      number
    >,
);
const headline = computed(() => problemsHeadline(counts.value).map((l) => say(tr, l)));
const shown = computed(() => PROBLEM_GROUPS.filter((g) => counts.value[g] > 0));
/** Each group's rows: one per cause. */
const rows = computed(
  () =>
    Object.fromEntries(PROBLEM_GROUPS.map((g) => [g, mergeProblems(groups.value[g])])) as Record<
      ProblemGroup,
      ReturnType<typeof mergeProblems<(typeof items.value)[number]>>
    >,
);
/** Leads and no clear cause: the first three, the rest a click away. */
const FIRST = 3;
const open = reactive<Record<ProblemGroup, boolean>>({
  likely: true,
  possible: false,
  none: false,
});
const visible = (g: ProblemGroup) => (open[g] ? rows.value[g] : rows.value[g].slice(0, FIRST));

const DOT: Record<ProblemGroup, string> = {
  likely: 'bg-primary',
  possible: 'bg-warning',
  none: 'bg-text-subtle',
};
const COUNT_TEXT: Record<ProblemGroup, string> = {
  likely: 'text-link',
  possible: 'text-warning-text',
  none: 'text-text',
};
// The bar's parts: solid green for a likely cause, dashed for leads, neutral for no clear cause.
const BAR: Record<ProblemGroup, string> = {
  likely: 'h-1.5 rounded-full bg-primary',
  possible: 'h-0 border-t-[6px] border-dashed border-warning',
  none: 'h-1.5 rounded-full bg-border-strong',
};
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="problems-page">
    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('problems.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />

    <div v-if="page.skeleton.value" class="flex flex-col gap-6" :aria-label="$t('common.loading')">
      <div class="flex max-w-xl flex-col gap-1 text-32">
        <Skeleton />
        <Skeleton class="w-3/4" />
      </div>
      <div class="flex flex-col gap-4 rounded-card border border-border bg-surface-1 p-6">
        <div v-for="i in 3" :key="i" class="flex items-center gap-4">
          <Skeleton shape="circle" class="size-11" />
          <Skeleton shape="circle" class="size-11" />
          <div class="flex-1 text-16"><Skeleton class="w-2/3" /></div>
        </div>
      </div>
    </div>

    <template v-else-if="page.loaded.value && answer">
      <EmptyState
        v-if="items.length === 0"
        :icon="CircleCheck"
        :title="$t('problems.empty.title')"
        :description="
          answer.cluster
            ? $t(
                answer.cluster.kind === 'server'
                  ? 'problems.empty.server'
                  : 'problems.empty.kubernetes',
                { name: answer.cluster.name },
              )
            : $t('problems.empty.everything')
        "
        data-testid="problems-empty"
      />

      <template v-else>
        <div
          class="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between lg:gap-10"
          data-testid="problems-summary"
        >
          <h2
            class="text-20 leading-[1.2] font-bold tracking-tight text-pretty md:text-26"
            data-testid="problems-headline"
          >
            <span class="text-text">{{ `${headline[0]} ` }}</span
            ><span class="text-link">{{ headline[1] }}</span>
          </h2>
          <div class="flex w-full flex-col gap-2 lg:max-w-md lg:pb-1.5">
            <div class="flex items-center gap-1" aria-hidden="true" data-testid="problems-bar">
              <span
                v-for="g in shown"
                :key="g"
                :class="BAR[g]"
                :style="{ flexGrow: counts[g], flexBasis: 0 }"
                :data-group="g"
              />
            </div>
            <ul
              class="flex flex-wrap gap-x-4 gap-y-1 text-13 text-text-muted"
              data-testid="problems-legend"
            >
              <li v-for="g in PROBLEM_GROUPS" :key="g">
                <span :class="['font-semibold tabular-nums', COUNT_TEXT[g]]">{{ counts[g] }}</span>
                {{ $t(`problems.legend.${g}`, { n: counts[g] }, counts[g]) }}
              </li>
            </ul>
          </div>
        </div>

        <div class="flex flex-col gap-4" :aria-label="$t('problems.listLabel')" role="group">
          <section
            v-for="g in shown"
            :key="g"
            class="rounded-card border border-border bg-surface-1 px-2 pb-2 md:px-4"
            :aria-labelledby="`problems-${g}`"
            :data-group="g"
            data-testid="problems-group"
          >
            <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-2 pt-4 pb-3">
              <span
                :class="['size-2 shrink-0 self-center rounded-full', DOT[g]]"
                aria-hidden="true"
              />
              <h3 :id="`problems-${g}`" class="text-14 font-semibold text-text">
                {{ $t(`problems.group.${g}.title`) }}
              </h3>
              <span class="font-mono text-13 text-text-muted tabular-nums">{{ counts[g] }}</span>
              <span class="text-13 text-text-muted">{{
                $t(`problems.group.${g}.description`)
              }}</span>
            </header>
            <ul class="divide-y divide-border border-t border-border">
              <ProblemRow
                v-for="r in visible(g)"
                :key="r.problem.id"
                :problem="r.problem"
                :others="r.others"
                :cluster-name="nameOf(r.problem)"
              />
            </ul>
            <button
              v-if="rows[g].length > FIRST"
              type="button"
              class="mx-2 mb-1 inline-flex min-h-9 items-center gap-1 text-13 text-text-muted hover:text-text max-lg:min-h-11"
              :aria-expanded="open[g] ? 'true' : 'false'"
              data-testid="problems-more"
              @click="open[g] = !open[g]"
            >
              {{
                open[g]
                  ? $t('problems.showFewer')
                  : $t('problems.showMore', { n: rows[g].length - FIRST })
              }}
              <ChevronDown
                :class="['size-3.5 transition-transform', open[g] ? 'rotate-180' : '']"
                aria-hidden="true"
              />
            </button>
          </section>
        </div>
      </template>

      <CauseHistory v-if="answer.cluster" :cluster-id="answer.cluster.id" />
    </template>
  </div>
</template>
