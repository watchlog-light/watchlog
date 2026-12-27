<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowRight,
  Check,
  CircleAlert,
  Copy,
  Route,
  ScrollText,
  Sparkles,
  TriangleAlert,
} from '@lucide/vue';
import type { Alert, Causes, ChangeMarker, ChangeMarkerList } from '@watchlog/api-types';
import { computed, onMounted, ref, shallowRef, useId, watch } from 'vue';
import { usePolling } from '@/composables/usePolling';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { api } from '@/api/client';
import CodeBlock from '@/components/ui/CodeBlock.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useCopy } from '@/composables/useCopy';
import { useLastError } from '@/composables/useLastError';
import LastError from '@/components/problems/LastError.vue';
import ProblemLeads from '@/components/problems/ProblemLeads.vue';
import { leadRows } from '@/lib/problem-leads';
import { useLoader } from '@/composables/useLoader';
import { duration } from '@/lib/alerts';
import { answerChain, stepIcon } from '@/lib/cause-chain';
import { reasonLine } from '@/lib/applications';
import {
  atZeroLines,
  causeLine,
  causesText,
  headlineLine,
  headlineParts,
  likelyOf,
  logsLink,
  mcpTool,
  objectLink,
  panelState,
  panelTitleKey,
  say,
  stepLine,
  stepTime,
} from '@/lib/causes';
import { changeTarget, endingOf, markersRange, sceneOf, sceneView } from '@/lib/cause-scene';
import { formatWhen } from '@/lib/format';
import { since } from '@/lib/time';
import CauseChain from './CauseChain.vue';
import CauseEnding from './CauseEnding.vue';
import CauseRemedy from './CauseRemedy.vue';
import CauseScene from './CauseScene.vue';
import CauseCheckStrip from './CauseCheckStrip.vue';
import { CHAIN_ICON } from './causeIcons';

// The probable-cause panel (ADR-146 to ADR-148; laid out again in 1.12.0, ADR-278, and 1.13,
// ADR-286): GET /causes for one subject. The sentence is the headline, large and bold, the
// cause's own words in it underlined in green; the evidence chain is a compact row of circles
// joined by short lines (symptom first, where it starts last; possible causes side by side;
// with no clear cause, the checks); the `chart` slot (the alert's chart or state strip) sits
// under the chain, past a rule; "What we checked" is one row of status icons, with the full
// list a click away and the MCP tool that gives the same answer at its end. Every sentence is
// a code with facts, worded through en.json (ADR-147). `compact` is the service-map edge
// panel's form: the sentence and a short list of the steps. `quiet` hides the panel on an
// object with nothing to explain (a healthy pod).
const props = defineProps<{
  clusterId: string;
  /** In GET /causes's form: `alert:<id>`, `pod:<ns>/<name>`, `edge:<id>`… */
  subject: string;
  /** What is checked, for the loading line. */
  name?: string;
  compact?: boolean;
  quiet?: boolean;
  /** The symptom's tint: the alert's severity (critical by default). */
  severity?: 'critical' | 'warning';
  /**
   * The alert page's: this alert and its other episodes. A likely cause with a scene is then
   * drawn, with what to do (ADR-328); everywhere else it keeps the chain of circles.
   */
  alert?: Pick<Alert, 'firedAt' | 'resolvedAt'>;
  episodes?: Pick<Alert, 'firedAt' | 'resolvedAt'>[];
}>();
const emit = defineEmits<{ answer: [a: Causes | null] }>();
const { t, te } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);

// The cache behind GET /causes keeps an answer 15 s; the pages refresh every 30 s.
const REFRESH_MS = 30_000;
const page = useLoader(() =>
  api<Causes>(
    `/causes?cluster=${encodeURIComponent(props.clusterId)}&subject=${encodeURIComponent(props.subject)}`,
  ),
);
const a = computed(() => page.data.value ?? null);
const state = computed(() => (a.value ? panelState(a.value) : null));
const top = computed(() => (a.value ? likelyOf(a.value) : null));
const time = (iso: string) => formatWhen(iso);

// At 0 on purpose (ADR-321): how it went to 0, and the callers whose calls fail since then.
type Caller = NonNullable<Causes['atZero']>['callers'][number];
const zeroLines = computed(() => (a.value?.atZero ? atZeroLines(a.value.atZero, time) : []));
/** What fails for a caller: its application's own sentence, or its share of failed calls. */
function callerLine(c: Caller): string {
  if (c.via === 'finding' && c.finding && a.value) {
    const l = reasonLine(
      { severity: 'critical', code: c.finding.code, facts: c.finding.facts },
      a.value.cluster,
      time,
    );
    return tr(l.key, l.values);
  }
  return c.pct !== null
    ? t('causes.panel.atZero.edge', { pct: c.pct })
    : t('causes.panel.atZero.edgeAny');
}
// A firing alert's last error line, and where to look when no cause is proven (ADR-338).
const { line: errorLine, done: errorRead } = useLastError(() =>
  props.alert && !props.alert.resolvedAt && !props.compact && props.subject.startsWith('alert:')
    ? props.subject.slice('alert:'.length)
    : null,
);
const leads = computed(() =>
  a.value && state.value === 'none' && !props.compact && errorRead.value
    ? leadRows({ t: tr, has: te }, a.value, errorLine.value ?? undefined, Date.now())
    : [],
);
const chain = computed(() => (a.value ? answerChain(a.value, time) : { nodes: [], links: [] }));
/** The alert page's scene, for a likely cause that has one (ADR-328). */
const scene = computed(() =>
  a.value && props.alert && !props.compact ? sceneView(a.value, props.clusterId) : null,
);
/** The answer is of now: the alert fires and its cause still shows. Only then does it move. */
const live = computed(() => !!a.value && !a.value.resolvedAt && !a.value.recorded);
// The recorded changes to where it started, over this alert's episodes; null: not known.
const markers = shallowRef<ChangeMarker[] | null>(null);
const markersFor = computed(() => {
  const target = scene.value && a.value ? changeTarget(sceneOf(a.value)?.root ?? null) : null;
  return target && props.alert ? `${target}\n${props.alert.resolvedAt ?? ''}` : null;
});
watch(markersFor, async (key) => {
  markers.value = null;
  if (!key || !props.alert) return;
  const [from, to] = markersRange(props.alert, props.episodes ?? [], Date.now());
  const q = new URLSearchParams({ from: `${from}`, to: `${to}`, target: key.split('\n')[0]! });
  try {
    const res = await api<ChangeMarkerList>(`/clusters/${props.clusterId}/change-markers?${q}`);
    if (key === markersFor.value && !res.truncated) markers.value = res.markers;
  } catch {
    // Not known: the page then says nothing about changes.
  }
});
const ending = computed(() =>
  scene.value && props.alert ? endingOf(props.alert, props.episodes ?? [], markers.value) : null,
);
/** The headline, and its cause's own words to underline when the sentence has them. */
const headline = computed(() => (a.value ? say(tr, headlineLine(a.value)) : ''));
const parts = computed(() =>
  a.value && (state.value === 'likely' || state.value === 'was')
    ? headlineParts(tr, (k) => te(k), a.value)
    : null,
);
/** The title's icon: green for a likely cause, amber for leads, neutral otherwise. */
const ICON_TONE = {
  likely: 'text-link',
  was: 'text-link',
  possible: 'text-warning-text',
  none: 'text-text-muted',
};
/** Beside a likely cause, the weaker ones: "Also possible", one quiet line each. */
const also = computed(() =>
  top.value && a.value
    ? a.value.causes
        .filter((c) => c !== top.value)
        .map((c) => {
          const where = c.chain[c.chain.length - 1];
          return {
            icon: where ? stepIcon(where) : ('alert' as const),
            name: where?.object.name ?? null,
            line: causeLine(c),
            fact: where ? stepLine(where) : null,
          };
        })
    : [],
);

/** Nothing to explain: no symptom, no cause and nothing abnormal among the checks. */
const nothing = computed(
  () =>
    !!a.value &&
    a.value.state === 'none' &&
    !a.value.symptomSince &&
    !a.value.resolvedAt &&
    !a.value.checks.some((c) => c.result === 'explains' || c.result === 'possible'),
);
const hidden = computed(() => props.quiet && (nothing.value || (!a.value && !!page.error.value)));

const checks = computed(() => a.value?.checks ?? []);
const flowsNodes = computed(() => (a.value?.flowsOff ?? []).map((f) => f.node).join(', '));
/** Kept while the alert fired (ADR-313): the title says so, the meta says when. */
const title = computed(() => t(a.value ? panelTitleKey(a.value) : 'causes.panel.title.likely'));
const recordedAt = computed(() => a.value?.recorded?.at ?? null);
const meta = computed(() => {
  const x = a.value;
  if (!x) return '';
  if (recordedAt.value) return t('causes.panel.recordedMeta', { at: time(recordedAt.value) });
  if (x.resolvedAt) return t('causes.panel.resolvedMeta', { at: time(x.resolvedAt) });
  const ago = since(x.checkedAt);
  return ago === '0s' ? t('causes.panel.checkedNow') : t('causes.panel.checked', { ago });
});
/** "Resolved at 10:09, 7 min after it began." */
const resolvedLine = computed(() => {
  const x = a.value;
  if (!x?.resolvedAt) return '';
  const from = x.symptomSince ? Date.parse(x.symptomSince) : NaN;
  const to = Date.parse(x.resolvedAt);
  if (Number.isFinite(from) && to > from) {
    return t('causes.panel.resolvedAfter', {
      time: time(x.resolvedAt),
      d: duration(x.symptomSince!, x.resolvedAt),
    });
  }
  return t('causes.panel.resolved', { time: time(x.resolvedAt) });
});
/** With no clear cause on a pod or a container: its logs are the next place to look. */
const logs = computed(() =>
  state.value === 'none' && a.value?.object ? logsLink(a.value.object, props.clusterId) : undefined,
);

const { state: copyState, copy } = useCopy();
function copyText() {
  if (a.value)
    void copy(causesText(a.value, tr, time, { lastError: errorLine.value, leads: leads.value }));
}

// "Ask your AI": what the alert page's section shows, the MCP call for this answer.
const askOpen = ref(false);
const askId = useId();
const askCode = computed(() => {
  if (props.subject.startsWith('alert:'))
    return `explain_alert(id: "${props.subject.slice('alert:'.length)}")`;
  const cluster = a.value?.cluster.name;
  return `explain_problem(${cluster ? `cluster: "${cluster}", ` : ''}subject: "${props.subject}")`;
});

// Paused while the tab is hidden, spread by ±20 % (ADR-206).
const poll = usePolling(() => page.load(), REFRESH_MS);
watch(
  () => [props.clusterId, props.subject],
  () => void page.load(),
);
watch(a, (v) => emit('answer', v));
onMounted(() => {
  void page.load();
  poll.start();
});

const BUTTON =
  'inline-flex h-8 items-center gap-1.5 rounded-control border border-border-strong bg-surface-2 px-2.5 text-12 font-medium text-text hover:bg-surface-3 max-lg:min-h-11';
</script>

<template>
  <section
    v-if="!hidden"
    :aria-labelledby="`cause-title-${subject}`"
    class="@container overflow-hidden rounded-card border border-border bg-surface-1"
    :data-state="state ?? (page.error.value ? 'error' : 'loading')"
    :data-compact="compact ? 'true' : undefined"
    data-testid="cause-panel"
  >
    <header
      :class="[
        'flex flex-wrap items-center gap-x-2.5 gap-y-2',
        compact ? 'px-3.5 pt-3.5' : 'px-4 pt-4 @xl:px-8 @xl:pt-7',
      ]"
    >
      <Route
        :class="['size-4.5 shrink-0', ICON_TONE[state ?? 'likely']]"
        aria-hidden="true"
        data-testid="cause-icon"
      />
      <h2 :id="`cause-title-${subject}`" class="text-14 font-semibold text-text">
        {{ title }}
      </h2>
      <span v-if="meta" class="text-12 text-text-muted" data-testid="cause-meta">{{ meta }}</span>
      <span v-if="a && !compact" class="flex flex-wrap gap-2 @max-xl:w-full @xl:ml-auto">
        <button
          type="button"
          :class="BUTTON"
          :aria-label="$t('causes.panel.copyLabel')"
          data-testid="cause-copy"
          @click="copyText"
        >
          <Check v-if="copyState === 'copied'" class="size-3.5 text-ok-text" aria-hidden="true" />
          <Copy v-else class="size-3.5" aria-hidden="true" />
          {{
            copyState === 'copied'
              ? $t('common.copied')
              : copyState === 'failed'
                ? $t('common.copyFailed')
                : $t('causes.panel.copy')
          }}
        </button>
        <button
          type="button"
          :class="BUTTON"
          :aria-expanded="askOpen ? 'true' : 'false'"
          :aria-controls="askId"
          data-testid="cause-ask"
          @click="askOpen = !askOpen"
        >
          <Sparkles class="size-3.5" aria-hidden="true" />{{ $t('causes.panel.ask.title') }}
        </button>
      </span>
      <span class="sr-only" aria-live="polite">{{
        copyState === 'copied' ? $t('common.copied') : ''
      }}</span>
    </header>

    <!-- Ask your AI: the same evidence over MCP, as the call to make. -->
    <div
      v-if="a && !compact"
      v-show="askOpen"
      :id="askId"
      class="mx-4 mt-4 flex flex-col gap-2 border-t border-border pt-4 @xl:mx-8"
      data-testid="cause-ask-panel"
    >
      <p class="text-13 text-text-muted">{{ $t('causes.panel.ask.description') }}</p>
      <CodeBlock :label="$t('causes.panel.ask.label')" :code="askCode" />
    </div>

    <!-- The first 1–2 s: a skeleton of the sentence and the circles. -->
    <div
      v-if="!a && !page.error.value"
      :class="['flex flex-col gap-4', compact ? 'p-3.5' : 'px-4 pt-5 pb-4 @xl:px-8 @xl:pb-7']"
      aria-busy="true"
      data-testid="cause-loading"
    >
      <span class="text-13 text-text-muted">{{
        name ? $t('causes.panel.loading', { name }) : $t('causes.panel.loadingAny')
      }}</span>
      <div v-if="page.skeleton.value" class="flex flex-col gap-3">
        <Skeleton class="w-4/5 text-20" />
        <Skeleton class="w-3/5 text-20" />
        <div v-if="!compact" class="flex flex-col gap-3 pt-4 @2xl:flex-row @2xl:gap-6">
          <Skeleton v-for="n in 3" :key="n" shape="circle" class="size-14 @2xl:size-28" />
        </div>
      </div>
      <slot v-if="!compact" name="chart" />
    </div>

    <!-- Never breaks the page: one line and a retry; the chart stays. -->
    <div
      v-else-if="!a"
      class="flex flex-wrap items-center gap-3 px-4 pt-4 pb-4 text-13 text-text-muted @xl:px-8 @xl:pb-7"
      role="status"
      data-testid="cause-error"
    >
      <CircleAlert class="size-4 shrink-0 text-text-subtle" aria-hidden="true" />
      <span class="min-w-0 flex-1">{{ $t('causes.panel.error') }}</span>
      <button
        type="button"
        class="inline-flex h-8 items-center rounded-control border border-border-strong px-3 text-13 font-medium text-text hover:bg-surface-2 max-lg:min-h-11"
        data-testid="cause-retry"
        @click="page.load"
      >
        {{ $t('common.retry') }}
      </button>
      <div v-if="!compact && $slots.chart" class="basis-full pt-3"><slot name="chart" /></div>
    </div>

    <template v-else>
      <div
        :class="[
          'flex flex-col',
          compact ? 'gap-3 p-3.5' : 'gap-5 px-4 pt-4 pb-5 @xl:gap-7 @xl:px-8 @xl:pt-6 @xl:pb-7',
        ]"
      >
        <div
          v-if="a.flowsOff?.length"
          class="flex items-start gap-2.5 rounded-card border border-warning/40 bg-warning/5 px-3.5 py-3 text-13 text-text"
          role="note"
          data-testid="cause-flows-off"
        >
          <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning-text" aria-hidden="true" />
          <span>
            {{ $t('causes.panel.flowsOff', { nodes: flowsNodes, name: a.subject.name }) }}
            <RouterLink
              :to="{ name: 'service-map', query: { cluster: clusterId } }"
              class="text-text underline hover:text-warning-text"
              >{{ $t('causes.panel.flowsOffLink') }}</RouterLink
            >
          </span>
        </div>

        <!-- The sentence is the headline. -->
        <p
          :class="[
            'font-bold text-pretty',
            compact
              ? 'text-16 leading-snug font-semibold'
              : 'max-w-[55rem] text-20 leading-[1.18] tracking-tight @xl:text-24 @3xl:text-32',
            state === 'was' ? 'text-text-muted' : 'text-text',
          ]"
          data-testid="cause-headline"
        >
          <template v-if="parts"
            >{{ parts[0]
            }}<span
              class="underline decoration-primary decoration-[3px] underline-offset-[7px]"
              data-testid="cause-key"
              >{{ parts[1] }}</span
            >{{ parts[2] }}</template
          >
          <template v-else>{{ headline }}</template>
        </p>

        <!-- At 0 on purpose (ADR-321): how, and whose calls fail since then, linked. -->
        <div v-if="a.atZero" class="flex flex-col gap-2.5" data-testid="cause-at-zero">
          <p v-for="(l, i) in zeroLines" :key="i" class="text-13 text-text-muted">
            {{ $t(l.key, l.values) }}
          </p>
          <div v-if="a.atZero.callers.length" class="flex flex-col gap-1.5">
            <p class="text-12 font-medium text-text-muted">
              {{ $t('causes.panel.atZero.callers') }}
            </p>
            <ul class="flex flex-col gap-1.5">
              <li
                v-for="c in a.atZero.callers"
                :key="c.object.ref"
                class="text-13 leading-snug text-text"
                data-testid="cause-caller"
              >
                <RouterLink
                  v-if="objectLink(c.object, clusterId)"
                  :to="objectLink(c.object, clusterId)!"
                  class="font-medium underline hover:text-primary"
                  >{{ c.object.name }}</RouterLink
                ><span v-else class="font-medium">{{ c.object.name }}</span
                ><span class="text-text-muted"> · {{ callerLine(c) }}</span
                ><span v-if="c.since" class="font-mono text-12 text-text-muted tabular">
                  · {{ $t('causes.panel.atZero.since', { time: time(c.since) }) }}</span
                >
              </li>
            </ul>
          </div>
        </div>

        <!-- Compact: the likely cause's steps as a short list. -->
        <ol
          v-if="compact && top?.chain.length"
          class="flex flex-col gap-1.5"
          :aria-label="$t('causes.panel.chain')"
          data-testid="cause-chain"
        >
          <li
            v-for="(s, i) in top.chain"
            :key="i"
            :class="[
              'grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2 text-13 leading-snug',
              i === top.chain.length - 1 ? 'font-medium text-text' : 'text-text',
            ]"
            data-testid="cause-step"
          >
            <span class="font-mono text-12 text-text-muted tabular" aria-hidden="true">{{
              i + 1
            }}</span>
            <span class="min-w-0">
              <span class="sr-only"
                >{{ $t('causes.panel.step', { n: i + 1 }) }} · {{ s.object.name }}: </span
              ><span data-testid="cause-fact">{{ say(tr, stepLine(s)) }}</span
              ><span v-if="i === top.chain.length - 1" class="sr-only" data-testid="cause-root">
                · {{ $t('causes.panel.root') }}</span
              >
            </span>
            <span v-if="stepTime(s, time)" class="font-mono text-12 text-text-muted tabular">{{
              s.at ? time(s.at) : time(s.since!)
            }}</span>
          </li>
        </ol>

        <CauseScene v-else-if="scene" :view="scene" :live="live" />

        <CauseChain
          v-else-if="!compact && chain.nodes.length"
          :chain="chain"
          :cluster-id="clusterId"
          :severity="severity ?? 'critical'"
          :muted="state === 'was'"
        />

        <div v-if="leads.length" class="flex flex-col gap-2.5" data-testid="cause-leads">
          <h3 class="text-13 font-semibold text-text-muted">
            {{ $t('causes.panel.leads', { n: leads.length }, leads.length) }}
          </h3>
          <ProblemLeads :rows="leads" />
        </div>
        <LastError v-else-if="!compact && errorLine" :line="errorLine" />

        <!-- Beside the likely cause, the weaker ones, quietly. -->
        <div v-if="!compact && also.length" class="flex flex-col gap-2.5" data-testid="cause-also">
          <h3 class="text-13 font-semibold text-text-muted">{{ $t('causes.panel.also') }}</h3>
          <ul class="flex flex-col gap-2.5">
            <li
              v-for="(c, i) in also"
              :key="i"
              class="flex items-start gap-3"
              data-testid="cause-possible"
            >
              <span
                class="flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-warning/70"
                aria-hidden="true"
              >
                <component
                  :is="CHAIN_ICON[c.icon]"
                  class="size-4 text-warning-text"
                  :stroke-width="1.8"
                />
              </span>
              <span class="flex min-w-0 flex-col gap-0.5 pt-1 text-13 leading-snug">
                <span class="text-text">
                  <span v-if="c.name" class="font-mono font-semibold break-words"
                    >{{ c.name }} · </span
                  >{{ say(tr, c.line) }}
                </span>
                <span v-if="c.fact" class="text-text-muted" data-testid="cause-possible-fact">{{
                  say(tr, c.fact)
                }}</span>
              </span>
            </li>
          </ul>
        </div>

        <CauseRemedy v-if="scene && !a.resolvedAt" :answer="a" :live="live" :ending="ending" />
        <CauseEnding v-else-if="scene && ending" :answer="a" :ending="ending" />

        <div
          v-if="!compact && $slots.chart"
          class="border-t border-border pt-5"
          data-testid="cause-chart"
        >
          <slot name="chart" />
        </div>

        <p
          v-if="a.recorded?.firing && recordedAt"
          class="text-13 text-text-muted"
          data-testid="cause-recorded-firing"
        >
          {{ $t('causes.panel.recordedFiring', { time: time(recordedAt) }) }}
        </p>

        <p
          v-if="a.resolvedAt"
          class="flex items-center gap-2.5 text-13 text-text"
          data-testid="cause-resolved"
        >
          <Check class="size-4 shrink-0 text-ok-text" aria-hidden="true" />
          {{ resolvedLine }}
        </p>

        <RouterLink
          v-if="!compact && logs"
          :to="logs"
          :class="[BUTTON, 'w-fit']"
          data-testid="cause-logs"
        >
          <ScrollText class="size-3.5" aria-hidden="true" />{{ $t('causes.panel.openLogs') }}
          <ArrowRight class="size-3.5" aria-hidden="true" />
        </RouterLink>

        <CauseCheckStrip
          v-if="!compact && checks.length"
          :checks="checks"
          :open="state === 'none'"
          :resolved="state === 'was'"
          :tool="mcpTool(subject)"
        />
      </div>

      <footer
        v-if="!compact"
        class="flex flex-wrap gap-x-4.5 gap-y-1.5 border-t border-border px-4 py-3 text-12 text-text-muted @xl:px-8"
        data-testid="cause-footer"
      >
        <span>{{ $t('causes.panel.footer') }}</span>
        <span v-if="!checks.length" class="ml-auto"
          >{{ $t('causes.panel.tool') }}
          <code class="font-mono text-text">{{ mcpTool(subject) }}</code></span
        >
      </footer>
    </template>
  </section>
</template>
