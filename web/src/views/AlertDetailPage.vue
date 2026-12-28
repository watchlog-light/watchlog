<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowLeft,
  ArrowUpRight,
  BellRing,
  CircleCheck,
  CircleDot,
  CirclePause,
  RotateCcw,
  Send,
  UserRound,
} from '@lucide/vue';
import type { AlertChart as AlertChartData, AlertDetail, Causes } from '@watchlog/api-types';
import { computed, onMounted, ref, shallowRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { api, ApiError } from '@/api/client';
import AlertChart from '@/components/alerts/AlertChart.vue';
import AlertTable from '@/components/alerts/AlertTable.vue';
import ExpectedDialog from '@/components/alerts/ExpectedDialog.vue';
import SilenceForm from '@/components/alerts/SilenceForm.vue';
import CausePanel from '@/components/causes/CausePanel.vue';
import EgressAlertCard from '@/components/egress/EgressAlertCard.vue';
import AnomalyAlertView from '@/components/what-changed/AnomalyAlertView.vue';
import WhatChangedAlertCard from '@/components/what-changed/WhatChangedAlertCard.vue';
import TonePill from '@/components/kube/TonePill.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonDetailHeader from '@/components/ui/SkeletonDetailHeader.vue';
import SkeletonTable from '@/components/ui/SkeletonTable.vue';
import { useLoader } from '@/composables/useLoader';
import {
  alertTarget,
  alertTargetName,
  alertWhere,
  duration,
  isBreakIn,
  isEgressAlert,
  severityTone,
  stateTone,
} from '@/lib/alerts';
import { whyLine, type Incidents, type Monitor, type UptimeWhy } from '@/lib/uptime';
import { isAnomalyAlert } from '@/lib/anomaly';
import { stepIcon, stripMarks } from '@/lib/cause-chain';
import { causeMarkers, causeUsage, likelyOf, possibleOf, say, stepLine } from '@/lib/causes';
import { sameCauseAlerts, type ProblemsItem } from '@/lib/problems';
import { CHAIN_ICON } from '@/components/causes/causeIcons';
import { useProblemsStore } from '@/stores/problems';
import { formatDateTime, formatWhen } from '@/lib/format';
import { RANGE_SECONDS, since } from '@/lib/time';
import type { Tone } from '@/lib/kube';
import { type QuietAlert, recordOpened } from '@/lib/quiet-alerts';
import { useAllClustersStore } from '@/stores/allClusters';
import { useAuthStore } from '@/stores/auth';
import { useUiStore } from '@/stores/ui';

// One alert (SPEC §4.7): what is wrong in plain words and a link to the object, a chart
// of the object around the alert (the rule's chart, rule-charts.ts), a timeline of its
// transitions, the messages sent and the times alerting was not running, and earlier
// episodes of the same rule and scope. 1.13 (ADR-286): wider, "Same cause: also firing" under
// the header when other alerts share its cause, and What changed beside the timeline.
const route = useRoute();
const ui = useUiStore();
const canManage = useAuthStore().canManage;
const { t, te } = useI18n();
const id = computed(() => String(route.params.id));
const page = useLoader(() => api<AlertDetail>(`/alerts/${id.value}`));
// The time-range picker only ever widens the alert's own window.
const chart = useLoader(() =>
  api<AlertChartData>(`/alerts/${id.value}/chart?range=${RANGE_SECONDS[ui.timeRange]}`),
);
/**
 * What the cause panel asks about: the alert itself. An Uptime alert has no cluster (ADR-290):
 * it asks about the thing its monitor is linked to (the monitor's Why), and has no panel
 * without one.
 */
const monitorWhy = shallowRef<UptimeWhy | null>(null);
/**
 * A resolved Uptime alert, or a firing one whose monitor no longer has a Why: the Why its
 * incident kept while the monitor was down (ADR-313), never the monitor's Why of now.
 */
const keptWhy = shallowRef<{ why: UptimeWhy; firing: boolean } | null>(null);
watch(
  () => page.data.value?.alert,
  async (a) => {
    monitorWhy.value = null;
    keptWhy.value = null;
    const monitorId = a && !a.cluster.id ? a.labels.monitor_id : undefined;
    if (!a || !monitorId) return;
    try {
      if (!a.resolvedAt)
        monitorWhy.value = (await api<Monitor>(`/uptime/monitors/${monitorId}`)).why;
      if (monitorWhy.value) return;
      const from = Date.parse(a.startedAt);
      const to = a.resolvedAt ? Date.parse(a.resolvedAt) : Date.now();
      const days = Math.min(400, Math.max(1, Math.ceil((Date.now() - from) / 86_400_000) + 1));
      const { incidents } = await api<Incidents>(
        `/uptime/monitors/${monitorId}/incidents?days=${days}&to=${to}`,
      );
      // Newest first, each begun by the alert's end: the first down one still open at its start.
      const hit = incidents.find(
        (i) => i.kind === 'down' && i.why && (i.endedAt ?? Date.now()) >= from - 60_000,
      );
      if (hit?.why) keptWhy.value = { why: hit.why, firing: !a.resolvedAt };
    } catch {
      // No panel: the alert's own sentence says what failed.
    }
  },
);
const keptWhyLine = computed(() =>
  keptWhy.value
    ? whyLine(
        keptWhy.value.why,
        (k, v, n) => (n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n)),
        (k) => te(k),
      )
    : '',
);
const causeTarget = computed(() => {
  const a = page.data.value?.alert;
  if (!a) return null;
  if (a.cluster.id) return { clusterId: a.cluster.id, subject: `alert:${a.id}` };
  const w = monitorWhy.value;
  return w ? { clusterId: w.clusterId, subject: w.subject } : null;
});
/**
 * "How it spread" (1.17.0, ADR-310): Vitals in replay for the problem this alert belongs to, with
 * the same address scheme as ?problem=. Pro (Vitals' own gate); an alert that fired.
 */
const allClusters = useAllClustersStore();
const spreadLink = computed(() => {
  const a = page.data.value?.alert;
  if (!a?.cluster.id || !a.firedAt || allClusters.access !== 'pro') return null;
  return { name: 'all-clusters', query: { replay: `${a.cluster.id}:alert:${a.id}` } };
});
const notFound = computed(
  () => page.error.value instanceof ApiError && page.error.value.status === 404,
);
const silencing = ref(false);

const NOTE_TONE: Record<string, Tone> = {
  sent: 'ok',
  failed: 'critical',
  dropped: 'neutral',
  pending: 'neutral',
  sending: 'neutral',
};

interface Step {
  at: string;
  icon: Component;
  text: string;
  /** A moment of the probable cause (a release, a kill), in its own words. */
  cause?: string;
  note?: AlertDetail['notifications'][number];
  gap?: AlertDetail['gaps'][number];
  /** Quiet alerts: who did what (opened from a message, marked expected, silenced). */
  activity?: Activity;
}
interface Activity {
  kind: string;
  at: string;
  user: { name: string } | null;
  details?: unknown;
}
const steps = computed<Step[]>(() => {
  const d = page.data.value;
  if (!d) return [];
  const a = d.alert;
  const out: Step[] = [{ at: a.startedAt, icon: CircleDot, text: 'started' }];
  // One that closed and opened again within a day is the same alert (ADR-268): its first time.
  if (a.firstStartedAt) out.push({ at: a.firstStartedAt, icon: CircleDot, text: 'firstStarted' });
  if (a.firedAt) out.push({ at: a.firedAt, icon: BellRing, text: 'fired' });
  for (const n of d.notifications)
    out.push({ at: n.sentAt ?? n.createdAt, icon: Send, text: 'note', note: n });
  if (a.resolvedAt) out.push({ at: a.resolvedAt, icon: CircleCheck, text: 'resolved' });
  // Why it fired late: the worker was not running (e.g. 21:45–02:19 on a 0-minute rule).
  for (const g of d.gaps) out.push({ at: g.from, icon: CirclePause, text: 'gap', gap: g });
  for (const act of (d as { activity?: Activity[] }).activity ?? []) {
    out.push({ at: act.at, icon: UserRound, text: 'activity', activity: act });
  }
  // The cause's moments (a new release, a kill), where they fall among the alert's own.
  const c = cause.value;
  const top = c ? (likelyOf(c) ?? possibleOf(c)[0]) : null;
  for (const s of top?.chain ?? [])
    if (s.at)
      out.push({
        at: s.at,
        icon: CHAIN_ICON[stepIcon(s)],
        text: 'cause',
        cause: say(tr, stepLine(s)),
      });
  return out.sort((x, y) => x.at.localeCompare(y.at));
});
/** "Oct 31, 2026, 21:42 · 18m ago": the full date of a timeline step, in its title. */
const when = (iso: string) =>
  `${formatDateTime(iso)} · ${t('alerts.detail.ago', { d: since(iso) })}`;

// The probable cause (ADR-148): its moments (a change, a kill) as lines on the chart, and in a
// few words on a state strip ("new release · 23:15").
const cause = shallowRef<Causes | null>(null);
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const causeMarks = computed(() =>
  cause.value ? causeMarkers(cause.value, tr, (iso) => formatWhen(iso)) : [],
);
const causeStripMarks = computed(() =>
  cause.value ? stripMarks(cause.value, tr, (iso) => formatWhen(iso)) : [],
);

// "Same cause: also firing …": the cluster's problems, merged as the Problems page merges them.
const problems = useProblemsStore();
const sameCause = shallowRef<ProblemsItem[]>([]);
async function loadSameCause(clusterId: string) {
  try {
    const res = await problems.load(clusterId);
    sameCause.value = sameCauseAlerts(res.problems.items, id.value);
  } catch {
    sameCause.value = [];
  }
}
watch(
  () => page.data.value?.alert.cluster.id,
  (c) => {
    if (c) void loadSameCause(c);
  },
  { immediate: true },
);

function silenced() {
  silencing.value = false;
  void page.load();
}

// Quiet alerts: a message's link (m=) is counted once, ?expected=1 opens the dialog and
// ?silence=1 the silence form. The GET itself changes nothing: each takes its own button.
const quiet = computed(() => page.data.value?.alert as QuietAlert | undefined);
const expectOpen = ref(false);
const resolvedBy = computed(() =>
  quiet.value?.resolvedReason === 'expected'
    ? t('alerts.quiet.resolvedExpected', {
        who: quiet.value.resolvedBy?.name ?? t('alerts.quiet.activity.someone'),
      })
    : null,
);
/** The link's dialog or form opens once, not again after a reload. */
let linkHandled = '';
watch(
  () => page.data.value,
  (d) => {
    if (!d || linkHandled === id.value) return;
    linkHandled = id.value;
    if (route.query.m) void recordOpened(id.value, route.query.m);
    const a = d.alert as QuietAlert;
    if (route.query.expected === '1' && canManage && a.expectable && a.state !== 'resolved') {
      expectOpen.value = true;
    }
    // The weekly summary's "Silence" link: the new-silence form for this alert, nothing more.
    if (route.query.silence === '1' && canManage && a.state !== 'resolved' && !a.silenced) {
      silencing.value = true;
    }
  },
);

watch(id, () => {
  void page.load();
  void chart.load();
});
watch(() => ui.timeRange, chart.load);
onMounted(() => {
  void page.load();
  void chart.load();
});
</script>

<template>
  <div class="mx-auto flex max-w-[70rem] flex-col gap-6">
    <RouterLink
      :to="{ name: 'alerts' }"
      class="inline-flex items-center gap-1.5 text-13 text-text-muted hover:text-text max-lg:min-h-11"
    >
      <ArrowLeft class="size-4" aria-hidden="true" />{{ $t('alerts.detail.back') }}
    </RouterLink>

    <EmptyState
      v-if="notFound"
      :icon="BellRing"
      :title="$t('alerts.detail.notFound.title')"
      :description="$t('alerts.detail.notFound.description')"
      :action-label="$t('alerts.detail.back')"
      :action-to="{ name: 'alerts' }"
    />
    <ErrorState
      v-else-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('alerts.errors.load')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <template v-if="page.skeleton.value">
      <SkeletonDetailHeader :label="$t('common.loading')" />
      <SkeletonTable :columns="3" :label="$t('common.loading')" />
    </template>

    <template v-else-if="page.data.value">
      <!-- Phones: the pills and Silence first, then the title at full width. -->
      <header
        class="flex flex-wrap items-start gap-4 max-md:flex-col max-md:gap-3"
        data-testid="alert-header"
      >
        <div class="min-w-0 flex-1 max-md:w-full">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 class="text-20 font-semibold break-words text-text" data-testid="alert-title">
              {{ page.data.value.alert.title }}
            </h2>
            <RouterLink
              v-if="alertTarget(page.data.value.alert)"
              :to="alertTarget(page.data.value.alert)!"
              class="inline-flex items-center gap-1 text-13 text-text-muted hover:text-text hover:underline max-lg:min-h-11"
              data-testid="open-target"
            >
              {{
                isBreakIn(page.data.value.alert)
                  ? $t('alerts.detail.breakIn.open')
                  : $t('alerts.detail.openObject', {
                      name: alertTargetName(page.data.value.alert),
                    })
              }}
              <ArrowUpRight class="size-3.5" aria-hidden="true" />
            </RouterLink>
            <RouterLink
              v-if="spreadLink"
              :to="spreadLink"
              class="inline-flex items-center gap-1 text-13 text-text-muted hover:text-text hover:underline max-lg:min-h-11"
              data-testid="alert-spread"
            >
              <RotateCcw class="size-3.5" aria-hidden="true" />{{ $t('alerts.detail.spread') }}
            </RouterLink>
          </div>
          <p
            v-if="page.data.value.alert.why"
            class="mt-1 text-14 whitespace-pre-line text-text"
            data-testid="alert-why"
          >
            {{ page.data.value.alert.why }}
          </p>
          <p class="mt-1 text-13 break-words text-text-muted">
            {{ page.data.value.alert.rule.name }} · {{ alertWhere(page.data.value.alert) }} ·
            {{ page.data.value.alert.cluster.name }}
          </p>
          <p v-if="page.data.value.alert.podCount > 1" class="mt-1 text-13 text-text-muted">
            {{
              $t(
                'alerts.detail.pods',
                { pods: page.data.value.alert.pods.join(', '), n: page.data.value.alert.podCount },
                page.data.value.alert.podCount,
              )
            }}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2 max-md:order-first max-md:w-full">
          <TonePill
            :tone="severityTone(page.data.value.alert.severity)"
            :label="$t(`alerts.severity.${page.data.value.alert.severity}`)"
          />
          <TonePill
            :tone="stateTone(page.data.value.alert)"
            :label="$t(`alerts.state.${page.data.value.alert.state}`)"
          />
          <TonePill
            v-if="page.data.value.alert.silenced"
            tone="neutral"
            :label="$t('alerts.silenced')"
          />
          <BaseButton
            v-if="canManage && page.data.value.alert.state !== 'resolved' && quiet?.expectable"
            variant="secondary"
            data-testid="mark-expected"
            @click="expectOpen = true"
          >
            {{ $t('alerts.quiet.expected') }}
          </BaseButton>
          <BaseButton
            v-if="canManage && page.data.value.alert.state !== 'resolved' && !silencing"
            variant="secondary"
            class="max-md:ml-auto"
            data-testid="silence-alert"
            @click="silencing = true"
          >
            {{ $t('alerts.silence.action') }}
          </BaseButton>
        </div>
      </header>

      <ExpectedDialog v-if="quiet" v-model:open="expectOpen" :alert="quiet" @done="page.load" />
      <SilenceForm
        v-if="silencing"
        :alert="page.data.value.alert"
        @done="silenced"
        @cancel="silencing = false"
      />

      <!-- Other alerts firing with the same cause on the same subject (ADR-286). -->
      <p
        v-if="sameCause.length && page.data.value.alert.state !== 'resolved'"
        class="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-13 text-text-muted"
        data-testid="alert-same-cause"
      >
        <span>{{ $t('alerts.detail.sameCause') }}</span>
        <template v-for="(o, i) in sameCause.slice(0, 3)" :key="o.id">
          <RouterLink
            :to="{ name: 'alert', params: { id: o.alertId! } }"
            class="text-link hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
            >{{ o.title }}</RouterLink
          ><span v-if="i < Math.min(3, sameCause.length) - 1" aria-hidden="true">,</span>
        </template>
        <span v-if="sameCause.length > 3">{{
          $t('alerts.detail.sameCauseMore', { n: sameCause.length - 3 })
        }}</span>
      </p>

      <!-- Held back under the alert that tells the same story (ADR-229). -->
      <p
        v-if="page.data.value.alert.heldBy && page.data.value.alert.state !== 'resolved'"
        class="rounded-card border border-border bg-surface-1 px-4 py-3 text-13 text-text-muted"
        data-testid="alert-held-by"
      >
        {{ $t('alerts.detail.heldBy') }}
        <RouterLink
          :to="{ name: 'alert', params: { id: page.data.value.alert.heldBy } }"
          class="text-link hover:underline"
          >{{ $t('alerts.detail.heldByLink') }}</RouterLink
        >
      </p>

      <!-- An anomaly alert (ADR-200): its series against the usual band, What changed around
           it, the probable cause and "Was this worth an alert?", in place of the rule's chart. -->
      <AnomalyAlertView
        v-if="isAnomalyAlert(page.data.value.alert)"
        :key="`an-${page.data.value.alert.id}`"
        :alert="page.data.value.alert"
      />

      <!-- A sign of a break-in (ADR-352): no guess and no chart beside it, but where to go. -->
      <section
        v-if="isBreakIn(page.data.value.alert)"
        class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-card border border-border bg-surface-1 px-4 py-4 md:px-6"
        aria-labelledby="alert-break-in-title"
        data-testid="alert-break-in"
      >
        <div class="min-w-0 flex-1 basis-72">
          <h3 id="alert-break-in-title" class="text-16 font-semibold text-text">
            {{ $t('alerts.detail.breakIn.title') }}
          </h3>
          <p class="mt-1 max-w-[70ch] text-14 text-text-muted">
            {{ $t('alerts.detail.breakIn.text') }}
          </p>
        </div>
        <RouterLink
          :to="alertTarget(page.data.value.alert)!"
          class="inline-flex min-h-11 items-center rounded-control bg-primary px-4 text-14 font-semibold text-on-primary hover:bg-primary-hover"
          data-testid="alert-open-security"
          >{{ $t('alerts.detail.breakIn.open') }}</RouterLink
        >
      </section>

      <!-- The cause panel, with the alert's chart in the same card, under the chain, the
           chain's moments marked on it (1.12.0, ADR-278). -->
      <CausePanel
        v-if="
          !isAnomalyAlert(page.data.value.alert) && !isBreakIn(page.data.value.alert) && causeTarget
        "
        :cluster-id="causeTarget.clusterId"
        :subject="causeTarget.subject"
        :name="alertTargetName(page.data.value.alert) || undefined"
        :severity="page.data.value.alert.severity === 'warning' ? 'warning' : 'critical'"
        :alert="page.data.value.alert"
        :episodes="page.data.value.history"
        @answer="(a) => (cause = a)"
      >
        <template v-if="page.data.value.alert.cluster.id" #chart>
          <AlertChart
            plain
            :chart="chart.data.value ?? null"
            :extra-markers="causeMarks"
            :strip-marks="causeStripMarks"
            :usage="causeUsage(cause?.headline.code)"
            :severity="page.data.value.alert.severity"
            :loading="chart.loading.value"
            :error="!!chart.error.value"
            @retry="chart.load"
          />
        </template>
      </CausePanel>

      <!-- An Uptime alert's Why, as its incident kept it while the monitor was down (ADR-313). -->
      <section
        v-if="keptWhy && !causeTarget"
        class="rounded-card border border-border bg-surface-1 px-4 py-4 md:px-8 md:py-6"
        aria-labelledby="alert-kept-why-title"
        data-testid="alert-kept-why"
      >
        <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h2 id="alert-kept-why-title" class="text-14 font-semibold text-text">
            {{
              $t(keptWhy.firing ? 'causes.panel.lastRecordedTitle' : 'alerts.detail.keptWhyTitle')
            }}
          </h2>
          <span class="text-12 text-text-muted" data-testid="alert-kept-why-at">{{
            $t('causes.panel.recordedMeta', {
              at: formatWhen(new Date(keptWhy.why.at).toISOString()),
            })
          }}</span>
        </div>
        <p class="mt-2 text-15 text-text" data-testid="alert-kept-why-line">{{ keptWhyLine }}</p>
      </section>

      <EgressAlertCard
        v-if="isEgressAlert(page.data.value.alert)"
        :key="page.data.value.alert.id"
        :alert="page.data.value.alert"
      />

      <!-- What changed around it and the timeline side by side (1.13); the timeline quieter
           (1.12.0, ADR-278): no card, one short line each step, the full date in its title. -->
      <div class="flex flex-wrap items-start gap-x-6 gap-y-5" data-testid="alert-under-panel">
        <!-- An Uptime alert has no cluster to compare (ADR-290). -->
        <WhatChangedAlertCard
          v-if="!isAnomalyAlert(page.data.value.alert) && page.data.value.alert.cluster.id"
          :key="`wc-${page.data.value.alert.id}`"
          class="min-w-0 flex-[1.3_1_26rem]"
          :alert="page.data.value.alert"
        />
        <section
          class="flex min-w-0 flex-[1_1_21rem] flex-col gap-2.5 px-2 pt-1 max-md:px-0"
          data-testid="alert-timeline-section"
        >
          <div class="flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <h3 class="text-14 font-semibold text-text">{{ $t('alerts.detail.timeline') }}</h3>
            <p
              v-if="isAnomalyAlert(page.data.value.alert)"
              class="ml-auto min-w-0 text-13 break-words text-text-muted max-md:ml-0"
              data-testid="ask-ai"
            >
              {{ $t('causes.panel.tool') }}
              <code class="font-mono break-all text-text"
                >explain_alert(id: "{{ page.data.value.alert.id }}")</code
              >
            </p>
          </div>
          <ol class="flex flex-col gap-1.5" data-testid="alert-timeline">
            <!-- Phones: the time next to the icon, what happened below it. -->
            <li
              v-for="(s, i) in steps"
              :key="i"
              class="flex items-start gap-3 text-13 text-text-muted"
              :data-step="s.text"
            >
              <component
                :is="s.icon"
                :class="['mt-0.5 size-3.5 shrink-0', s.cause ? 'text-text' : 'text-text-subtle']"
                aria-hidden="true"
              />
              <span
                :class="[
                  'shrink-0 font-mono text-12 tabular',
                  s.cause ? 'text-text' : 'text-text-muted',
                ]"
                :title="when(s.at)"
              >
                <time :datetime="s.at">{{ formatWhen(s.at) }}</time>
              </span>
              <span
                v-if="s.cause"
                class="min-w-0 break-words text-text"
                data-testid="timeline-cause"
              >
                {{ s.cause }}
              </span>
              <span v-else-if="s.gap" class="min-w-0 text-text" data-testid="timeline-gap">
                {{
                  s.gap.to
                    ? $t('alerts.detail.gap', {
                        from: formatWhen(s.gap.from),
                        to: formatWhen(s.gap.to),
                      })
                    : $t('alerts.detail.gapOpen', { from: formatWhen(s.gap.from) })
                }}
              </span>
              <span
                v-else-if="s.activity"
                class="min-w-0 text-text"
                data-testid="timeline-activity"
              >
                {{
                  $t(`alerts.quiet.activity.${s.activity.kind}`, {
                    who: s.activity.user?.name ?? $t('alerts.quiet.activity.someone'),
                  })
                }}
              </span>
              <span v-else-if="!s.note" class="min-w-0 text-text">
                {{ $t(`alerts.detail.steps.${s.text}`) }}
                <template v-if="s.text === 'resolved' && resolvedBy">
                  · <span data-testid="resolved-by">{{ resolvedBy }}</span></template
                >
                <template v-if="s.text === 'resolved' && page.data.value.alert.resolvedAt">
                  ·
                  {{
                    $t('alerts.detail.after', {
                      d: duration(
                        page.data.value.alert.firedAt ?? page.data.value.alert.startedAt,
                        page.data.value.alert.resolvedAt,
                      ),
                    })
                  }}
                </template>
              </span>
              <span v-else class="flex min-w-0 flex-wrap items-center gap-2 text-text">
                {{
                  $t('alerts.detail.message', {
                    kind: $t(`alerts.kinds.${s.note.kind}`),
                    channel: s.note.channel?.name ?? $t('alerts.detail.deletedChannel'),
                  })
                }}
                <span
                  v-if="s.note.withCause"
                  class="text-12 text-text-muted"
                  data-testid="note-cause"
                  >{{
                    $t(
                      s.note.kind === 'resolved'
                        ? 'alerts.detail.withWasCause'
                        : 'alerts.detail.withCause',
                    )
                  }}</span
                >
                <TonePill
                  :tone="NOTE_TONE[s.note.status] ?? 'neutral'"
                  :label="$t(`alerts.delivery.${s.note.status}`)"
                />
                <span v-if="s.note.error" class="text-12 text-text-muted">{{ s.note.error }}</span>
              </span>
            </li>
          </ol>
          <p
            v-if="page.data.value.notifications.length === 0"
            class="mt-3 text-13 text-text-muted"
            data-testid="no-messages"
          >
            {{ $t('alerts.detail.noMessages') }}
          </p>
        </section>
      </div>

      <section
        v-if="page.data.value.related?.length"
        class="flex flex-col gap-3"
        data-testid="alert-related"
      >
        <h3 class="text-14 font-semibold text-text">{{ $t('alerts.detail.related') }}</h3>
        <p class="text-13 text-text-muted">{{ $t('alerts.detail.relatedHint') }}</p>
        <AlertTable :alerts="page.data.value.related" history />
      </section>

      <section v-if="page.data.value.history.length" class="flex flex-col gap-3">
        <h3 class="text-14 font-semibold text-text">{{ $t('alerts.detail.history') }}</h3>
        <AlertTable :alerts="page.data.value.history" history />
      </section>
    </template>
  </div>
</template>
