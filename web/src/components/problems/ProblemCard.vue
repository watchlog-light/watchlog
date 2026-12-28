<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Causes, ChangeMarkerList } from '@watchlog/api-types';
import { computed, ref, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink, type RouteLocationRaw } from 'vue-router';
import { api } from '@/api/client';
import CauseChecks from '@/components/causes/CauseChecks.vue';
import CodeBlock from '@/components/ui/CodeBlock.vue';
import { useCopy } from '@/composables/useCopy';
import { useLastError } from '@/composables/useLastError';
import { isBreakIn } from '@/lib/alerts';
import { changeTarget } from '@/lib/cause-scene';
import { problemLink } from '@/lib/overview';
import type { Mark, ProblemChart as Chart } from '@/lib/problem-chart';
import {
  needsScene,
  placeOfProblem,
  problemFix,
  sceneFix,
  wroteLines,
  type ProblemFix,
} from '@/lib/problem-fix';
import type { ProblemRowView } from '@/lib/problem-groups';
import { rowItems } from '@/lib/problem-groups';
import { leadRows } from '@/lib/problem-leads';
import { solvedRow, solvedWhen, type HistoryView, type SolvedCause } from '@/lib/problem-history';
import {
  causeStateOf,
  clock,
  mergedWords,
  plainName,
  problemWords,
  whenWords,
  type Speak,
} from '@/lib/problem-words';
import { useAuthStore } from '@/stores/auth';
import LastError from './LastError.vue';
import ProblemChart from './ProblemChart.vue';
import ProblemHistory from './ProblemHistory.vue';
import ProblemLeads from './ProblemLeads.vue';
import ProblemTile from './ProblemTile.vue';
import SnoozeMenu from './SnoozeMenu.vue';

// The picked problem (ADR-334), everything about it in one card: when, one plain sentence that
// names the cause when it is likely, how sure WatchLog is (two tiles, a lead, or what was
// checked), one chart, whether it happened before, and what to do. What only this card needs is
// read when it opens: the last lines a crashed thing wrote (never stored), the changes to it,
// and the full answer for a cause whose command names a session.
const props = defineProps<{
  row: ProblemRowView;
  /** A cause that is over, instead of an open problem. */
  solved?: SolvedCause | null;
  chart?: Chart | null;
  history: HistoryView;
  cause: SolvedCause | null;
  now: number;
  clusterId: string | null;
  clusterName?: string | null;
  typeOf: (applicationId: string) => string | null;
}>();
const emit = defineEmits<{ changed: [] }>();
const { t, te } = useI18n();
const auth = useAuthStore();
const s: Speak = {
  t: (key, values, plural) =>
    plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural),
  has: (key) => te(key),
};
const e = encodeURIComponent;

/** The full answer, once something on the card needs it. */
const answer = shallowRef<Causes | null>(null);
const row = computed(() =>
  props.solved ? solvedRow(props.solved, props.typeOf, answer.value) : props.row,
);
const p = computed(() => row.value.head);
const w = computed(() => problemWords(s, p.value, props.now, !!props.solved));

const when = computed(() =>
  props.solved ? solvedWhen(s, props.solved, props.now) : whenWords(s, row.value, props.now),
);
const tone = computed(() =>
  props.solved
    ? 'done'
    : row.value.group === 'hour'
      ? 'hot'
      : row.value.group === 'slower' || row.value.group === 'soon'
        ? 'warm'
        : 'calm',
);
const TONE = {
  hot: { text: 'text-pb-hot', dot: 'bg-pb-hot-dot' },
  warm: { text: 'text-pb-warm', dot: 'bg-pb-warm-dot' },
  calm: { text: 'text-text-muted', dot: 'bg-pb-calm-dot' },
  done: { text: 'text-pb-done', dot: 'bg-pb-done-dot' },
};
const state = computed(() => causeStateOf(p.value));
const checked = computed(() => p.value.causeChecked ?? 0);

const subject = computed(() => {
  if (p.value.alertId) return `alert:${p.value.alertId}`;
  if (props.solved) return props.solved.subject;
  const a = p.value.causeAbout;
  return a && a.kind !== 'alert' ? `${a.kind}:${a.ref}` : null;
});

// ---- read when the card opens ----
/** The alert whose failed run wrote something; null for any other problem. */
const wrote = computed(() => (!props.solved && wroteLines(p.value) ? p.value.alertId : null));
const { line: errorLine, done: errorRead } = useLastError(() => wrote.value ?? null);
const changes = shallowRef<Mark[]>([]);
const checksOpen = ref(false);
/** No cause is proven for this alert: the card says where to look instead (ADR-338). */
const unproven = computed(() => !props.solved && state.value === 'none' && !!p.value.alertId);
const leads = computed(() =>
  unproven.value && answer.value && (!wrote.value || errorRead.value)
    ? leadRows(s, answer.value, wrote.value ? errorLine.value : undefined, props.now)
    : [],
);
const checksFailed = ref(false);
const askOpen = ref(false);
const checksId = useId();
const askId = useId();
let seq = 0;

async function readAnswer(): Promise<void> {
  const mine = seq;
  if (!subject.value || !props.clusterId || answer.value) return;
  try {
    const a = await api<Causes>(
      `/causes?cluster=${e(props.clusterId)}&subject=${e(subject.value)}`,
    );
    if (mine === seq) answer.value = a;
  } catch {
    if (mine === seq) checksFailed.value = true;
  }
}
async function readChanges(mine: number) {
  const c = props.chart;
  const target = changeTarget(placeOfProblem(p.value));
  if (!c || (c.kind !== 'line' && c.kind !== 'strip') || !target || !props.clusterId) return;
  const q = new URLSearchParams({ from: `${c.from}`, to: `${c.to}`, target });
  try {
    const res = await api<ChangeMarkerList>(`/clusters/${e(props.clusterId)}/change-markers?${q}`);
    if (mine !== seq) return;
    changes.value = res.markers
      .filter((m) => ['rollout', 'image', 'recreate'].includes(m.kind))
      .map((m) => ({
        ts: Date.parse(m.ts) / 1000,
        label: `${t('problems.chart.marks.release')}, ${clock(m.ts)}`,
      }));
  } catch {
    // Not known: no marks.
  }
}
watch(
  () => row.value.id,
  () => {
    ++seq;
    answer.value = null;
    changes.value = [];
    checksOpen.value = false;
    checksFailed.value = false;
    askOpen.value = false;
    if (props.solved ? props.solved.alertId : needsScene(w.value) || unproven.value)
      void readAnswer();
  },
  { immediate: true },
);
watch(
  () => [row.value.id, props.chart?.kind],
  () => void readChanges(seq),
  { immediate: true },
);
function toggleChecks() {
  checksOpen.value = !checksOpen.value;
  if (checksOpen.value) {
    checksFailed.value = false;
    void readAnswer();
  }
}

const line = computed(() => w.value.line);
const tiles = computed(() => w.value.tiles);

// ---- marks: the kill and the release the cause names, and the changes recorded meanwhile ----
const marks = computed<Mark[]>(() => {
  const out: Mark[] = [];
  const add = (iso: unknown, kind: string) => {
    if (typeof iso === 'string' && Number.isFinite(Date.parse(iso)))
      out.push({
        ts: Date.parse(iso) / 1000,
        label: `${t(`problems.chart.marks.${kind}`)}, ${clock(iso)}`,
      });
  };
  add(p.value.facts.killedAt, 'killed');
  for (const c of p.value.causeChain ?? []) {
    if (/^(oom_killed|consumer_ended|group_member_ended)/.test(c.code)) add(c.at, 'killed');
    else if (/^(changed_image|rolled_out|recreated|executable_changed)$/.test(c.code))
      add(c.at, 'release');
    else if (/^(node|host|docker)_re(booted|started)$/.test(c.code)) add(c.at, 'restarted');
  }
  return [...out, ...changes.value];
});

// ---- what to do ----
const fix = computed<ProblemFix | null>(() => {
  if (props.solved)
    return {
      id: 'solved',
      title: t(
        props.solved.count > 2 ? 'problems.fix.solvedOften.title' : 'problems.fix.solved.title',
      ),
      why: t(props.solved.count > 2 ? 'problems.fix.solvedOften.why' : 'problems.fix.solved.why', {
        n: props.solved.count.toLocaleString('en'),
        days: props.history.state === 'pro' ? props.history.days : 30,
      }),
      command: null,
    };
  return (
    (answer.value && needsScene(w.value) ? sceneFix(s, answer.value) : null) ??
    problemFix(s, p.value, w.value)
  );
});
const { state: copyState, copy } = useCopy();
const askCode = computed(() => {
  if (!subject.value) return null;
  if (subject.value.startsWith('alert:'))
    return `explain_alert(id: "${subject.value.slice('alert:'.length)}")`;
  return `explain_problem(${props.clusterName ? `cluster: "${props.clusterName}", ` : ''}subject: "${subject.value}")`;
});
const canSnooze = computed(
  () =>
    !props.solved &&
    auth.canManage &&
    !!props.clusterId &&
    rowItems(row.value).some((x) => !!x.rule?.id),
);
const link = computed<RouteLocationRaw | null>(() =>
  props.solved && !p.value.alertId ? null : problemLink(p.value),
);
const linkText = computed(() =>
  t(
    `problems.card.open.${
      isBreakIn(p.value)
        ? 'security'
        : p.value.alertId && !p.value.monitorId
          ? 'alert'
          : p.value.kind
    }`,
    { name: plainName(p.value.about.name) },
  ),
);
/** An object without an alert may have nothing to copy, ask or snooze: only its link. */
const hasButtons = computed(
  () =>
    !!(fix.value?.command || askCode.value || canSnooze.value || (props.solved && p.value.alertId)),
);
const PILL =
  'inline-flex min-h-11 items-center justify-center rounded-full text-14 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text';
</script>

<template>
  <article
    :key="row.id"
    class="problem-card min-w-0 rounded-[24px] bg-surface-1 px-7.5 pt-6.5 pb-7 max-md:px-4.5 max-md:pt-5 max-md:pb-5.5"
    :aria-label="$t('problems.cardLabel')"
    :data-row="row.id"
    :data-state="solved ? 'solved' : (state ?? 'unknown')"
    data-testid="problem-card"
  >
    <p class="flex flex-wrap items-center gap-x-2 text-14" data-testid="problem-when">
      <span :class="['size-[9px] rounded-full', TONE[tone].dot]" aria-hidden="true" />
      <span :class="['font-semibold', TONE[tone].text]">{{ when }}</span>
      <span
        v-if="row.others.length"
        class="font-medium text-text-muted"
        data-testid="problem-merged"
        >· {{ mergedWords(s, row) }}</span
      >
    </p>
    <h2
      class="mt-2 text-[27px] leading-[1.2] font-bold tracking-tight text-balance break-words text-text max-md:text-[23px]"
      data-testid="problem-title"
    >
      {{ w.title }}
    </h2>
    <p
      v-if="line"
      class="mt-1.5 max-w-[64ch] text-16 leading-normal text-pretty break-words text-text-muted"
      data-testid="problem-line"
    >
      {{ line }}
    </p>

    <!-- How sure WatchLog is: a likely cause plain, a lead said to be one, or what was checked. -->
    <p
      v-if="!solved && state === 'possible'"
      class="mt-4 text-14 font-semibold text-text"
      data-testid="problem-lead"
    >
      {{ $t('problems.card.lead') }}
    </p>
    <div
      v-if="tiles"
      :class="[
        'flex flex-wrap items-center gap-x-4 gap-y-3',
        !solved && state === 'possible' ? 'mt-2.5' : 'mt-4.5',
      ]"
      data-testid="problem-tiles"
    >
      <ProblemTile :tile="tiles.from" :tone="!solved && state === 'possible' ? 'lead' : 'cause'" />
      <svg
        class="h-6 w-8.5 shrink-0 fill-none stroke-pb-calm-dot"
        viewBox="0 0 34 24"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        role="img"
        :aria-label="$t('problems.card.therefore')"
      >
        <path d="M2 12h29M24 5l7 7-7 7" />
      </svg>
      <ProblemTile :tile="tiles.to" />
    </div>
    <LastError v-if="errorLine && !leads.length" :line="errorLine" class="mt-4.5" />
    <template v-if="!solved && state && state !== 'likely' && checked > 0">
      <p
        :class="['text-14 leading-normal text-text-muted', state === 'none' ? 'mt-4' : 'mt-2.5']"
        data-testid="problem-none"
      >
        <template v-if="state === 'none'">
          <strong class="font-semibold text-text">{{ $t('problems.card.none') }}</strong>
          {{
            leads.length
              ? ` ${$t('problems.card.nonePlaces', { n: leads.length }, leads.length)} `
              : ` ${$t('problems.card.noneChecks', { n: checked }, checked)} `
          }}
        </template>
        <button
          type="button"
          class="font-medium text-text underline underline-offset-3 max-lg:min-h-11"
          :aria-expanded="checksOpen ? 'true' : 'false'"
          :aria-controls="checksId"
          data-testid="problem-checks-toggle"
          @click="toggleChecks"
        >
          {{ $t(checksOpen ? 'problems.card.hideChecks' : 'problems.card.checks') }}
        </button>
      </p>
      <div v-show="checksOpen" :id="checksId" class="mt-3 rounded-[14px] bg-bg p-4">
        <CauseChecks v-if="answer" :checks="answer.checks" list-only />
        <p v-else class="text-13 text-text-muted" role="status">
          {{ $t(checksFailed ? 'causes.panel.error' : 'common.loading') }}
        </p>
      </div>
    </template>
    <ProblemLeads v-if="leads.length" :rows="leads" class="mt-3" />

    <ProblemChart
      v-if="chart"
      :chart="chart"
      :marks="marks"
      :now="now"
      :about="plainName(p.about.name)"
    />
    <ProblemHistory
      v-if="solved || state === 'likely'"
      :history="history"
      :cause="cause"
      :now="now"
      :solved="!!solved"
    />

    <section
      class="mt-6 border-t border-border pt-5.5"
      :aria-label="$t('problems.card.fixTitle')"
      data-testid="problem-fix"
    >
      <template v-if="fix">
        <h3
          class="text-[18px] leading-snug font-[680] text-text"
          :data-fix="fix.id"
          data-testid="problem-fix-title"
        >
          {{ fix.title }}
        </h3>
        <p class="mt-1 max-w-[72ch] text-[15px] leading-normal text-pretty text-text-muted">
          {{ fix.why }}
        </p>
        <pre
          v-if="fix.command"
          class="mt-3.5 overflow-x-auto rounded-xl bg-bg px-4 py-3.5 font-mono text-13 leading-relaxed text-text focus-visible:outline-2 focus-visible:outline-text"
          tabindex="0"
          :aria-label="$t('problems.card.command')"
          data-testid="problem-command"
        ><code>{{ fix.command }}</code></pre>
      </template>
      <div v-if="hasButtons" :class="['flex flex-wrap gap-2.5', fix ? 'mt-4' : '']">
        <button
          v-if="fix?.command"
          type="button"
          :class="[
            PILL,
            'min-w-42 bg-cause-root px-5 font-semibold text-on-cause-root hover:opacity-90',
          ]"
          data-testid="problem-copy"
          @click="copy(fix.command)"
        >
          <span aria-live="polite">{{
            $t(
              copyState === 'copied'
                ? 'problems.card.copied'
                : copyState === 'failed'
                  ? 'problems.card.copyFailed'
                  : 'problems.card.copy',
            )
          }}</span>
        </button>
        <button
          v-if="askCode"
          type="button"
          :class="[PILL, 'bg-surface-2 px-4.5 text-text hover:bg-surface-3']"
          :aria-expanded="askOpen ? 'true' : 'false'"
          :aria-controls="askId"
          data-testid="problem-ask"
          @click="askOpen = !askOpen"
        >
          {{ $t('problems.card.ask') }}
        </button>
        <SnoozeMenu
          v-if="canSnooze"
          :items="rowItems(row)"
          :cluster-id="clusterId!"
          @snoozed="emit('changed')"
        />
        <RouterLink
          v-if="solved && p.alertId"
          :to="problemLink(p)"
          :class="[PILL, 'bg-surface-2 px-4.5 text-text hover:bg-surface-3']"
          data-testid="problem-open-alert"
          >{{ $t('problems.card.openAlert') }}</RouterLink
        >
      </div>
      <div
        v-show="askOpen"
        :id="askId"
        class="mt-3.5 flex flex-col gap-2"
        data-testid="problem-ask-panel"
      >
        <p class="text-13 text-text-muted">{{ $t('causes.panel.ask.description') }}</p>
        <CodeBlock v-if="askCode" :label="$t('causes.panel.ask.label')" :code="askCode" wrap />
      </div>
      <p
        v-if="!solved && link"
        :class="['flex flex-wrap gap-x-5 gap-y-1 text-14', (fix || hasButtons) && 'mt-4.5']"
      >
        <RouterLink
          :to="link"
          class="font-medium break-words text-text underline underline-offset-3 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
          data-testid="problem-link"
          >{{ linkText }}</RouterLink
        >
        <RouterLink
          v-for="o in row.others"
          :key="o.id"
          :to="problemLink(o)"
          class="break-words text-text-muted underline underline-offset-3 hover:text-text max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
          data-testid="problem-other"
          >{{ o.title }}</RouterLink
        >
      </p>
    </section>
  </article>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .problem-card {
    animation: problem-card-in 0.3s ease-out;
  }
}
@keyframes problem-card-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
</style>
