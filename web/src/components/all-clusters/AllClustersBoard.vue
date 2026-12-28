<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowRight,
  Box,
  ChevronRight,
  Clock,
  Cog,
  Cpu,
  Hexagon,
  Layers,
  Lock,
  Server,
  Wifi,
} from '@lucide/vue';
import type {
  AlertChart,
  AllClusters,
  AllClustersProblem,
  OverviewProblem,
} from '@watchlog/api-types';
import { computed, ref, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import AcProblemDrawer from '@/components/all-clusters/AcProblemDrawer.vue';
import AcStatusIcon from '@/components/all-clusters/AcStatusIcon.vue';
import { ServiceLogo, SERVICE_LOGO_URL } from '@/components/ui/serviceLogos';
import { changeView, pct } from '@/lib/all-clusters';
import {
  arrangeClusters,
  barFill,
  boardRows,
  changeChart,
  changeFactor,
  clusterLine,
  criticalShare,
  lineChart,
  PILL,
  subjectLink,
  type RowKey,
} from '@/lib/all-clusters-board';
import { problemCause, say } from '@/lib/causes';
import { formatValue, type Unit } from '@/lib/units';
import { valueText, usualText } from '@/lib/what-changed';

// All clusters and fleets, 1.9.0 (the design AllClusters): what needs you first, everything at
// a glance, then the clusters and fleets with one tile per thing. Every badge is a neutral pill
// whose icon alone carries the colour. Drawn from the page's data, or from the example under
// the upgrade card (`example`: nothing is asked of the server and nothing opens).
const props = defineProps<{
  data: AllClusters;
  range: number;
  example?: boolean;
  /** Vitals' map (1.14.0) draws the rest: only "Then these" and "What changed". */
  part?: 'all' | 'follow';
}>();
const whole = computed(() => props.part !== 'follow');
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>) => t(key, values ?? {});

const ROW_ICON: Record<RowKey, Component> = {
  hosts: Cpu,
  applications: Layers,
  workloads: Box,
  jobs: Clock,
  wifi: Wifi,
  certificates: Lock,
};
const rowIcon = (key: RowKey, kind: string) =>
  key === 'hosts' && kind === 'server'
    ? Server
    : key === 'workloads' && kind === 'server'
      ? Cog
      : ROW_ICON[key];
const kindIcon = (kind: string) => (kind === 'server' ? Server : Hexagon);

/** "5 s", "9 min", "3 h", "8 days". */
function age(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return t('allClusters.board.age.s', { n: s });
  if (s < 3600) return t('allClusters.board.age.min', { n: Math.round(s / 60) });
  if (s < 172_800) return t('allClusters.board.age.h', { n: Math.round(s / 3600) });
  return t('allClusters.board.age.d', { n: Math.round(s / 86_400) });
}

/** The problem's likely cause in its own words, the way "Right now" says it; else its title. */
function headline(p: AllClustersProblem): string {
  const c = problemCause(p as unknown as OverviewProblem);
  return c?.state === 'likely' && c.line[0] ? say(tr, c.line[0]) : p.title;
}
const clusterOf = (p: AllClustersProblem) => p.places[0]!.cluster;

const first = computed(() => props.data.problems[0] ?? null);
const next = computed(() => props.data.problems.slice(1, 6));
const arranged = computed(() => arrangeClusters(props.data.clusters));
const changes = computed(() => props.data.whatChanged.rows.slice(0, 3));
const hostsTotal = computed(() => props.data.clusters.reduce((n, c) => n + c.reporting.total, 0));
const hostsLive = computed(() => props.data.clusters.reduce((n, c) => n + c.reporting.live, 0));

// The first problem's chart: the metric behind its alerts, the alert page's own data. The
// first of its alerts (at most 3) whose chart has a line; none, and the card has no chart
// rather than an empty box.
const chart = ref<AlertChart | null>(null);
const chartAlert = ref<string | null>(null);
watch(
  [() => first.value?.alerts.map((a) => a.id).join(','), () => props.range],
  async ([ids, range]) => {
    chart.value = null;
    chartAlert.value = null;
    if (!ids || props.example || !whole.value) return;
    for (const a of first.value!.alerts.slice(0, 3)) {
      try {
        const c = await api<AlertChart>(`/alerts/${a.id}/chart?range=${range}`);
        if (c.panels.some((p) => p.kind === 'line' && p.lines.length)) {
          chart.value = c;
          chartAlert.value = a.title;
          return;
        }
      } catch {
        /* the next alert's, or no chart */
      }
    }
  },
  { immediate: true },
);
const panel = computed(
  () => chart.value?.panels.find((p) => p.kind === 'line' && p.lines.length) ?? null,
);
const drawn = computed(() =>
  panel.value ? lineChart(panel.value.lines[0]!.points as (number | null)[][]) : null,
);
const nowText = computed(() =>
  drawn.value?.last === null || drawn.value?.last === undefined
    ? null
    : formatValue(drawn.value.last, (panel.value?.unit ?? 'count') as Unit),
);
const rangeWords = computed(() =>
  t(
    `allClusters.board.range.${props.range === 3600 ? '1h' : props.range === 21_600 ? '6h' : '24h'}`,
  ),
);

const open = ref<AllClustersProblem | null>(null);
const drawerOpen = computed({
  get: () => open.value !== null,
  set: (v: boolean) => {
    if (!v) open.value = null;
  },
});
function openProblem(p: AllClustersProblem) {
  if (!props.example) open.value = p;
}
defineExpose({ openProblem, headline, age });

function change(r: AllClusters['whatChanged']['rows'][number]) {
  const v = changeView(r, tr);
  return {
    factor: changeFactor(r) ?? v.factor,
    title: v.title,
    sub: t('allClusters.board.changes.sub', {
      usual: usualText(r, r.unit, tr),
      value: valueText(r.value, r.unit),
      cluster: r.cluster.name,
    }),
    chart: changeChart(r),
  };
}
const notReporting = computed(() => props.data.hosts.notReporting);
const share = computed(() => criticalShare(props.data.totals));
// Counted with the problems (1.22.0, as the sidebar counts them) but no row here: findings with
// no alert and down monitors.
const others = computed(() => Math.max(0, props.data.totals.problems - props.data.problems.length));

// A problem tile's tooltip, as TooltipHint's: display:none until hover or focus (an invisible
// one still took layout space, and a tile at the right edge of the right-hand panel gave the
// page a horizontal scrollbar), and opened toward the side with room: right-aligned when the
// tile's left edge plus the tooltip's widest would pass the panel's right edge.
const TIP_MAX = 360; // max-w-[min(360px,80vw)] below
const tipEnd = ref<Record<string, boolean>>({});
const tipId = (clusterId: string, row: string, name: string) =>
  `ac-tip-${clusterId}-${row}-${name}`;
function placeTip(e: Event, id: string) {
  const tile = e.currentTarget as HTMLElement;
  const panel = tile.closest('[data-testid="ac-cluster"]') ?? document.documentElement;
  const widest = Math.min(TIP_MAX, window.innerWidth * 0.8);
  const end = tile.getBoundingClientRect().left + widest > panel.getBoundingClientRect().right;
  if (tipEnd.value[id] !== end) tipEnd.value[id] = end;
}
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="ac-board">
    <!-- 1. What needs you first, and everything at a glance. -->
    <div v-if="whole" class="grid gap-5 min-[1100px]:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
      <section
        v-if="first"
        class="flex min-w-0 flex-col gap-5 rounded-[14px] border border-border bg-surface-1 p-7 max-sm:p-4"
        data-testid="fix-first"
      >
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span :class="[PILL, 'h-8']" data-testid="ac-fix-chip">
            <AcStatusIcon :status="first.severity" />
            <span class="font-semibold">{{ $t('allClusters.board.fix.chip') }}</span>
          </span>
          <span class="text-13 text-text-muted">
            {{
              [
                $t(`allClusters.status.${first.severity}`),
                clusterOf(first).name,
                $t('allClusters.board.fix.started', { age: age(first.since) }),
              ].join(' · ')
            }}
          </span>
        </div>
        <h2
          class="text-32 leading-tight font-semibold text-balance text-text max-sm:text-24"
          data-testid="ac-fix-title"
        >
          {{ headline(first) }}
        </h2>
        <div
          v-if="drawn && drawn.line"
          class="flex flex-col gap-3 rounded-[10px] border border-border bg-bg p-4"
          data-testid="ac-fix-chart"
        >
          <div class="flex items-start justify-between gap-3">
            <span class="text-13 text-text-muted">{{
              $t('allClusters.board.fix.chartLabel', {
                title: chartAlert ?? first.title,
                range: rangeWords,
              })
            }}</span>
            <span v-if="nowText" class="flex-none text-13 text-text-muted"
              ><span class="font-mono text-20 font-semibold text-text">{{ nowText }}</span>
              {{ $t('allClusters.board.fix.now') }}</span
            >
          </div>
          <svg
            viewBox="0 0 600 120"
            preserveAspectRatio="none"
            class="h-28 w-full"
            aria-hidden="true"
          >
            <line x1="0" y1="40" x2="600" y2="40" class="stroke-border" stroke-width="1" />
            <line x1="0" y1="80" x2="600" y2="80" class="stroke-border" stroke-width="1" />
            <path
              :d="drawn.area"
              :class="first.severity === 'critical' ? 'fill-critical/10' : 'fill-warning/10'"
            />
            <path
              :d="drawn.line"
              fill="none"
              stroke-width="2"
              vector-effect="non-scaling-stroke"
              :class="first.severity === 'critical' ? 'stroke-critical' : 'stroke-warning'"
            />
          </svg>
        </div>
        <div class="flex flex-wrap gap-3">
          <button
            type="button"
            class="inline-flex min-h-11 items-center rounded-control bg-text px-4 text-14 font-semibold text-bg hover:opacity-90"
            data-testid="ac-fix-open"
            @click="openProblem(first)"
          >
            {{ $t('allClusters.board.fix.open') }}
          </button>
          <RouterLink
            v-if="first.subject"
            :to="subjectLink(first.subject)"
            class="inline-flex min-h-11 items-center rounded-control border border-border px-4 text-14 font-semibold text-text hover:bg-surface-2"
            data-testid="ac-fix-go"
            >{{ $t('allClusters.board.fix.go', { name: first.subject.name }) }}</RouterLink
          >
        </div>
      </section>

      <!-- No problem: everything is running. -->
      <section
        v-else
        class="flex min-w-0 flex-col gap-3 rounded-[14px] border border-border bg-surface-1 p-7 max-sm:p-4"
        data-testid="ac-healthy"
      >
        <span :class="[PILL, 'h-8 w-fit']">
          <AcStatusIcon status="healthy" />
          <span class="font-semibold">{{ $t('allClusters.board.healthy.label') }}</span>
        </span>
        <h2 class="text-32 leading-tight font-semibold text-text max-sm:text-24">
          {{ $t('allClusters.board.healthy.title') }}
        </h2>
        <p class="text-14 text-text-muted" data-testid="ac-healthy-line">
          {{
            [
              $t('allClusters.board.healthy.clusters', { n: data.clusters.length }),
              $t('allClusters.hosts.both', { n: hostsTotal }),
              $t('allClusters.board.healthy.apps', { n: data.applications.total }),
              data.lastResolved
                ? $t('allClusters.board.healthy.resolved', {
                    age: age(data.lastResolved.resolvedAt),
                  })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')
          }}
        </p>
      </section>

      <!-- Across everything. -->
      <section
        class="flex min-w-0 flex-col gap-5 rounded-[14px] border border-border bg-surface-1 p-5"
        data-testid="across"
      >
        <div>
          <h2 class="text-16 font-semibold text-text">
            {{ $t('allClusters.board.across.title') }}
          </h2>
          <p class="text-13 text-text-muted">
            {{ $t('allClusters.board.across.sub', { n: data.clusters.length }) }}
          </p>
        </div>
        <div class="grid grid-cols-2 gap-4">
          <div class="flex flex-col gap-1" data-testid="ac-across-hosts">
            <span class="text-11 font-semibold tracking-wide text-text-muted uppercase">{{
              $t('allClusters.board.across.hosts')
            }}</span>
            <span class="font-mono text-32 font-semibold tracking-tight text-text"
              >{{ hostsLive }}<span class="text-16 text-text-muted">/{{ hostsTotal }}</span></span
            >
            <span class="text-13 text-text-muted">{{
              notReporting
                ? $t('allClusters.tiles.notReporting', { n: notReporting })
                : $t('allClusters.board.across.allReporting')
            }}</span>
          </div>
          <div class="flex flex-col gap-1" data-testid="ac-across-apps">
            <span class="text-11 font-semibold tracking-wide text-text-muted uppercase">{{
              $t('allClusters.board.across.apps')
            }}</span>
            <span class="font-mono text-32 font-semibold tracking-tight text-text">{{
              data.applications.total
            }}</span>
            <span class="text-13 text-text-muted">{{
              [
                data.applications.down
                  ? $t('allClusters.board.across.down', { n: data.applications.down })
                  : null,
                data.applications.degraded
                  ? $t('allClusters.board.across.degraded', { n: data.applications.degraded })
                  : null,
              ]
                .filter(Boolean)
                .join(', ') || $t('allClusters.board.across.allHealthy')
            }}</span>
          </div>
        </div>
        <div class="mt-auto flex flex-col gap-2" data-testid="ac-across-problems">
          <div class="flex items-end justify-between">
            <span class="text-11 font-semibold tracking-wide text-text-muted uppercase">{{
              $t('allClusters.board.across.problems')
            }}</span>
            <span class="font-mono text-32 font-semibold tracking-tight text-text">{{
              data.totals.problems
            }}</span>
          </div>
          <div
            v-if="data.totals.critical + data.totals.warning"
            class="flex h-1.5 gap-0.5 overflow-hidden rounded-full"
            aria-hidden="true"
          >
            <span class="bg-critical/60" :style="{ width: `${share * 100}%` }" />
            <span class="flex-1 bg-warning/40" />
          </div>
          <div class="flex justify-between text-13 text-text-muted">
            <span class="inline-flex items-center gap-1.5"
              ><AcStatusIcon status="critical" />{{
                $t('allClusters.board.across.critical', { n: data.totals.critical })
              }}</span
            >
            <span class="inline-flex items-center gap-1.5"
              ><AcStatusIcon status="warning" />{{
                $t('allClusters.board.across.warning', { n: data.totals.warning })
              }}</span
            >
          </div>
          <p class="border-t border-border pt-3 text-13 text-text-muted">
            {{
              $t('allClusters.board.across.grouped', {
                alerts: $t('allClusters.board.across.alerts', { n: data.totals.alerts }),
              })
            }}
            <template v-if="others > 0">
              {{ $t('allClusters.board.across.plus', { n: others }, others) }}</template
            >
          </p>
        </div>
      </section>
    </div>

    <!-- All healthy: a compact card per cluster or fleet. -->
    <div v-if="whole && !first" class="grid gap-4 min-[1100px]:grid-cols-2">
      <section
        v-for="c in data.clusters"
        :key="c.id"
        class="flex min-w-0 flex-col gap-3 rounded-[12px] border border-border bg-surface-1 p-4"
        data-testid="ac-cluster"
      >
        <div class="flex items-center gap-2">
          <component :is="kindIcon(c.kind)" class="size-4 text-text-muted" aria-hidden="true" />
          <span class="font-semibold text-text">{{ c.name }}</span>
          <span :class="[PILL, 'ml-auto h-7']"
            ><AcStatusIcon status="healthy" />{{ $t('allClusters.board.healthyPill') }}</span
          >
        </div>
        <div
          v-for="m in [
            { k: 'cpu', v: c.cpu.now },
            { k: 'memory', v: c.memory },
          ]"
          :key="m.k"
          class="grid grid-cols-[64px_1fr_40px] items-center gap-3 text-13"
        >
          <span class="text-text-muted">{{ $t(`allClusters.board.${m.k}`) }}</span>
          <span class="h-1.5 overflow-hidden rounded-full bg-surface-3"
            ><span
              :class="['block h-full rounded-full', barFill(m.v)]"
              :style="{ width: pct(m.v) === '—' ? '0' : pct(m.v) }"
          /></span>
          <span class="text-right font-mono text-text">{{ pct(m.v) }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-13 text-text-muted">
          <!-- Both sides: the types of its application tiles, once each. -->
          <template
            v-for="a in [...new Set(c.tiles.applications.items.map((x) => x.subject.type ?? ''))]"
            :key="a"
          >
            <span v-if="SERVICE_LOGO_URL[a]" :class="[PILL, 'h-7 px-1.5']"
              ><ServiceLogo :type="a" class="size-4"
            /></span>
          </template>
          <span>{{
            $t('allClusters.board.healthy.appsAll', { n: c.tiles.applications.total })
          }}</span>
        </div>
      </section>
    </div>

    <!-- 2. Your clusters and fleets. -->
    <section v-if="whole && first" class="flex flex-col gap-4" data-testid="ac-clusters">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 class="text-20 font-semibold text-text">
          {{ $t('allClusters.board.clusters.title') }}
        </h2>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-13 text-text-muted">
          <span class="inline-flex items-center gap-1.5"
            ><AcStatusIcon status="critical" />{{ $t('allClusters.board.legend.critical') }}</span
          >
          <span class="inline-flex items-center gap-1.5"
            ><AcStatusIcon status="warning" />{{ $t('allClusters.board.legend.warning') }}</span
          >
          <span class="inline-flex items-center gap-1.5"
            ><AcStatusIcon status="healthy" />{{ $t('allClusters.board.legend.healthy') }}</span
          >
          <span>{{ $t('allClusters.board.legend.hint') }}</span>
        </div>
      </div>
      <div class="grid gap-5 min-[1100px]:grid-cols-2">
        <section
          v-for="c in arranged.panels"
          :key="c.id"
          class="flex min-w-0 flex-col rounded-[14px] border border-border bg-surface-1 p-5 max-sm:p-4"
          data-testid="ac-cluster"
          :data-cluster="c.name"
        >
          <div class="flex flex-wrap items-start gap-3">
            <span
              class="grid size-9 flex-none place-items-center rounded-full border border-border bg-surface-2"
              ><component :is="kindIcon(c.kind)" class="size-4 text-text-muted" aria-hidden="true"
            /></span>
            <!-- At least 12rem for the name and its line: on a phone the pills wrap below. -->
            <div class="min-w-0 flex-1 basis-48">
              <RouterLink
                :to="{ name: 'overview', query: { cluster: c.id } }"
                class="text-16 font-semibold text-text hover:underline"
                >{{ c.name }}</RouterLink
              >
              <p class="text-13 text-text-muted">{{ clusterLine(c, tr) }}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <span v-if="c.problems.critical" :class="[PILL, 'h-8']" data-testid="ac-pill"
                ><AcStatusIcon status="critical" />{{
                  $t('allClusters.board.across.critical', { n: c.problems.critical })
                }}</span
              >
              <span v-if="c.problems.warning" :class="[PILL, 'h-8']" data-testid="ac-pill"
                ><AcStatusIcon status="warning" />{{
                  $t('allClusters.board.across.warning', { n: c.problems.warning })
                }}</span
              >
              <span
                v-if="!c.problems.critical && !c.problems.warning"
                :class="[PILL, 'h-8']"
                data-testid="ac-pill"
                ><AcStatusIcon status="healthy" />{{ $t('allClusters.board.healthyPill') }}</span
              >
            </div>
          </div>
          <div class="mt-4 grid grid-cols-2 gap-5 border-b border-border pb-4">
            <div
              v-for="m in [
                { k: 'cpu', v: c.cpu.now },
                { k: 'memory', v: c.memory },
              ]"
              :key="m.k"
              class="flex flex-col gap-2 text-13"
            >
              <div class="flex justify-between">
                <span class="text-text-muted">{{ $t(`allClusters.board.${m.k}`) }}</span>
                <span class="font-mono text-text">{{ pct(m.v) }}</span>
              </div>
              <span class="h-1.5 overflow-hidden rounded-full bg-surface-3"
                ><span
                  :class="['block h-full rounded-full', barFill(m.v)]"
                  :style="{ width: pct(m.v) === '—' ? '0' : pct(m.v) }"
              /></span>
            </div>
          </div>
          <div
            v-for="r in boardRows(c)"
            :key="r.key"
            class="grid grid-cols-[130px_minmax(0,1fr)] gap-3 border-b border-border py-3 last:border-b-0 max-sm:grid-cols-1"
            :data-testid="`ac-row-${r.name}`"
          >
            <span
              class="inline-flex h-8 items-center gap-2 text-11 font-semibold tracking-wide text-text-muted uppercase"
            >
              <component :is="rowIcon(r.key, c.kind)" class="size-3.5" aria-hidden="true" />
              {{ $t(`allClusters.board.rows.${r.name}`) }}
            </span>
            <div class="flex min-w-0 flex-wrap gap-2">
              <template
                v-for="item in r.row.items"
                :key="`${item.subject.kind}:${item.subject.namespace ?? ''}/${item.subject.name}`"
              >
                <span
                  class="group relative inline-flex max-w-full"
                  @pointerenter="
                    item.problem && placeTip($event, tipId(c.id, r.key, item.subject.name))
                  "
                  @focusin="item.problem && placeTip($event, tipId(c.id, r.key, item.subject.name))"
                >
                  <RouterLink
                    :to="subjectLink(item.subject)"
                    :class="[PILL, 'h-8 max-w-full hover:bg-surface-2 focus-visible:bg-surface-2']"
                    :aria-describedby="
                      item.problem ? tipId(c.id, r.key, item.subject.name) : undefined
                    "
                    data-testid="ac-tile"
                    :data-status="item.status"
                  >
                    <ServiceLogo
                      v-if="
                        r.key === 'applications' &&
                        item.subject.type &&
                        SERVICE_LOGO_URL[item.subject.type]
                      "
                      :type="item.subject.type"
                      class="size-3.5"
                    />
                    <AcStatusIcon :status="item.status" :idle="!!item.idle" />
                    <span class="truncate">{{ item.subject.name }}</span>
                    <span v-if="item.idle" class="flex-none text-text-muted">{{
                      $t(`allClusters.status.${item.idle}`)
                    }}</span>
                  </RouterLink>
                  <span
                    v-if="item.problem"
                    :id="tipId(c.id, r.key, item.subject.name)"
                    role="tooltip"
                    :class="[
                      'pointer-events-none absolute bottom-full z-20 mb-1.5 hidden w-max max-w-[min(360px,80vw)] truncate rounded-[6px] border border-border bg-surface-3 px-2.5 py-1.5 text-13 text-text shadow-lg group-focus-within:block group-hover:block',
                      tipEnd[tipId(c.id, r.key, item.subject.name)] ? 'right-0' : 'left-0',
                    ]"
                    data-testid="ac-tip"
                    >{{ item.problem }}</span
                  >
                </span>
              </template>
              <RouterLink
                v-if="r.allLink"
                :to="r.allLink"
                class="inline-flex h-8 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-13 text-text-muted hover:text-text"
                data-testid="ac-all"
                >{{ $t(`allClusters.board.all.${r.name}`) }}
                <ArrowRight class="size-3.5" aria-hidden="true"
              /></RouterLink>
              <RouterLink
                v-else-if="r.row.healthyMore > 0"
                :to="r.list"
                class="inline-flex h-8 items-center gap-1.5 rounded-full border border-dashed border-border px-2.5 text-13 text-text-muted hover:text-text"
                data-testid="ac-more"
                ><AcStatusIcon status="healthy" />{{
                  $t('allClusters.board.more', { n: r.row.healthyMore })
                }}</RouterLink
              >
            </div>
          </div>
        </section>
      </div>
      <!-- More than four: the healthy ones, one line each. -->
      <ul
        v-if="arranged.folded.length"
        class="flex flex-col rounded-[14px] border border-border bg-surface-1"
        data-testid="ac-folded"
      >
        <li
          v-for="c in arranged.folded"
          :key="c.id"
          class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-5 py-3 text-13 last:border-b-0"
          data-testid="ac-folded-row"
        >
          <component :is="kindIcon(c.kind)" class="size-4 text-text-muted" aria-hidden="true" />
          <RouterLink
            :to="{ name: 'overview', query: { cluster: c.id } }"
            class="font-semibold text-text hover:underline"
            >{{ c.name }}</RouterLink
          >
          <span class="text-text-muted">{{
            $t(c.kind === 'server' ? 'allClusters.kind.server' : 'allClusters.kind.kubernetes')
          }}</span>
          <span :class="[PILL, 'h-7']"
            ><AcStatusIcon status="healthy" />{{ $t('allClusters.board.healthyPill') }}</span
          >
          <span class="ml-auto font-mono text-text-muted">{{
            $t('allClusters.board.short', { cpu: pct(c.cpu.now), memory: pct(c.memory) })
          }}</span>
        </li>
      </ul>
    </section>

    <!-- 3. Then these, and What changed. -->
    <div class="grid items-start gap-5 min-[1100px]:grid-cols-2">
      <section
        v-if="next.length"
        class="flex min-w-0 flex-col rounded-[14px] border border-border bg-surface-1"
        data-testid="ac-then"
      >
        <div class="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2 class="text-16 font-semibold text-text">{{ $t('allClusters.board.then.title') }}</h2>
          <span class="text-13 text-text-muted">{{ $t('allClusters.board.then.order') }}</span>
        </div>
        <button
          v-for="(p, i) in next"
          :key="p.id"
          type="button"
          class="flex min-w-0 items-center gap-3 border-b border-border px-5 py-4 text-left hover:bg-surface-2"
          data-testid="ac-next"
          @click="openProblem(p)"
        >
          <span
            class="grid size-6 flex-none place-items-center rounded-[5px] bg-surface-2 font-mono text-12 text-text-muted"
            >{{ i + 2 }}</span
          >
          <AcStatusIcon :status="p.severity" />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="text-14 text-text">{{ headline(p) }}</span>
            <span class="text-13 text-text-muted"
              >{{ clusterOf(p).name }} · {{ age(p.since) }}</span
            >
          </span>
          <ChevronRight class="size-4 flex-none text-text-subtle" aria-hidden="true" />
        </button>
        <RouterLink
          :to="{ name: 'alerts' }"
          class="inline-flex min-h-11 items-center justify-center gap-1 py-3 text-14 text-text hover:bg-surface-2"
          data-testid="ac-all-problems"
          >{{ $t('allClusters.board.then.all', { n: data.totals.problems }) }}
          <ChevronRight class="size-4" aria-hidden="true"
        /></RouterLink>
      </section>

      <section
        v-if="changes.length"
        class="flex min-w-0 flex-col rounded-[14px] border border-border bg-surface-1"
        data-testid="ac-changes"
      >
        <div class="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2 class="text-16 font-semibold text-text">
            {{ $t('allClusters.board.changes.title') }}
          </h2>
          <RouterLink
            :to="{ name: 'what-changed' }"
            class="inline-flex items-center gap-1 text-13 text-info-text hover:underline max-lg:min-h-11"
            data-testid="ac-changes-link"
            >{{ $t('allClusters.board.changes.link', { n: data.whatChanged.total }) }}
            <ArrowRight class="size-3.5" aria-hidden="true"
          /></RouterLink>
        </div>
        <div
          v-for="r in changes"
          :key="r.id"
          class="grid grid-cols-[72px_minmax(0,1fr)_120px] items-center gap-4 border-b border-border px-5 py-4 max-sm:grid-cols-[64px_minmax(0,1fr)_88px]"
          data-testid="ac-change"
        >
          <span class="font-mono text-20 font-semibold text-info-text">{{ change(r).factor }}</span>
          <span class="flex min-w-0 flex-col">
            <span class="text-14 text-text">{{ change(r).title }}</span>
            <span class="text-13 text-text-muted">{{ change(r).sub }}</span>
          </span>
          <svg viewBox="0 0 120 36" class="h-9 w-full" aria-hidden="true">
            <rect
              v-for="(band, i) in change(r).chart.bands"
              :key="i"
              x="0"
              :y="band.y"
              width="120"
              :height="band.height"
              class="fill-info/15"
            />
            <path
              v-if="change(r).chart.line"
              :d="change(r).chart.line"
              fill="none"
              stroke-width="1.5"
              class="stroke-info"
            />
            <circle
              v-else
              :cx="change(r).chart.now.x"
              :cy="change(r).chart.now.y"
              r="2.5"
              class="fill-info"
            />
          </svg>
        </div>
        <p class="px-5 py-3 text-13 text-text-muted">{{ $t('allClusters.board.changes.foot') }}</p>
      </section>
    </div>

    <AcProblemDrawer
      v-if="open"
      v-model:open="drawerOpen"
      :problem="open"
      :headline="headline(open)"
      :age="age"
    />
  </div>
</template>
