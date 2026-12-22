<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Cloud,
  Globe,
  Minus,
  Pause,
  Plus,
  Radio,
  Route,
  Server,
  TriangleAlert,
} from '@lucide/vue';
import { computed, onMounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import UptimeBars from '@/components/uptime/UptimeBars.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonTable from '@/components/ui/SkeletonTable.vue';
import { useLoader } from '@/composables/useLoader';
import { formatDateTime } from '@/lib/format';
import { usePolling } from '@/composables/usePolling';
import {
  checkerWords,
  duration,
  every,
  headline,
  kindWords,
  linkedTo,
  ms,
  percent,
  responseOf,
  STATE_TONE,
  TONE_MARK,
  TONE_TEXT,
  type Monitor,
  type MonitorList,
  whyLine,
  type Words,
} from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useUptimeStore } from '@/stores/uptime';

// Uptime (ADR-290): every monitor of the organisation, the worst first. The first sentence says
// how many are up and, when one is down, why; a down monitor linked to what serves it shows
// its Why under its row. Refreshed every 30 s.
const { t, te } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const auth = useAuthStore();
const store = useUptimeStore();
const say = (w: Words | null) =>
  w ? t(w.key, w.values ?? {}, Number(w.values?.n ?? w.values?.up ?? 1)) : '';

const page = useLoader(() => api<MonitorList>('/uptime/monitors'));
onMounted(() => void page.load());
usePolling(() => page.load(), 30_000);
watch(page.data, (list) => {
  if (list) store.set(list);
});

const ORDER: Record<Monitor['state'], number> = {
  down: 0,
  slow: 1,
  not_checked: 2,
  waiting: 3,
  up: 4,
  paused: 5,
};
const all = computed(() =>
  [...(page.data.value?.monitors ?? [])].sort(
    (a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name),
  ),
);
// Inside a cluster or fleet (1.15.0): the addresses served from there (or checked from there)
// first, with a switch to every monitor (?show=all). The figures are the organisation's, so they
// show with all of them.
const clusters = useClustersStore();
const route = useRoute();
const router = useRouter();
const here = computed(() => (clusters.everything ? null : clusters.selected));
const showAll = computed(() => !here.value || route.query.show === 'all');
const linkedHere = computed(() =>
  here.value ? all.value.filter((m) => linkedTo(m, here.value!.id)) : all.value,
);
const monitors = computed(() => (showAll.value ? all.value : linkedHere.value));
function show(which: 'here' | 'all') {
  void router.replace({ query: { ...route.query, show: which === 'all' ? 'all' : undefined } });
}
const segment = (on: boolean) => [
  'inline-flex min-h-10 items-center gap-2 rounded-control border px-3.5 text-14 transition-colors max-lg:min-h-11',
  on
    ? 'border-text bg-text font-semibold text-bg'
    : 'border-border-strong text-text hover:bg-surface-2',
];
const head = computed(() => headline(monitors.value));
const summary = computed(() => page.data.value?.summary ?? null);
const cut = computed(() => {
  const c = page.data.value?.cloudChecks;
  if (!c || c.ok || !monitors.value.some((m) => m.checker.kind === 'cloud')) return null;
  return c.reason === 'network'
    ? t('uptime.cloudCut.network')
    : t('uptime.cloudCut.silent', { d: say(duration(Date.now() - (c.since ?? Date.now()))) });
});
const downgrade = computed(() => {
  const g = page.data.value?.downgrade;
  if (!g) return null;
  return t(
    'uptime.downgrade',
    { n: g.monitorIds.length, date: formatDateTime(new Date(g.dueAt).toISOString()) },
    g.monitorIds.length,
  );
});

function nowWords(m: Monitor): string {
  if (m.state === 'down')
    return t('uptime.state.down', { d: say(duration(Date.now() - m.stateSince)) });
  if (m.state === 'paused' && m.paused) return t(`uptime.paused.${m.paused.reason}`);
  return t(`uptime.state.${m.state}`);
}
const ICON = { ok: ArrowUp, warn: ArrowUp, crit: ArrowDown, muted: Minus } as const;
const markIcon = (m: Monitor) => (m.state === 'paused' ? Pause : ICON[STATE_TONE[m.state]]);
/** The Why's headline in the reader's words (the stored text is the messages' English). */
const whyText = (m: Monitor) => (m.why ? whyLine(m.why, tr, (k) => te(k)) : '');
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="uptime">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <h1
        class="max-w-3xl text-24 leading-tight font-semibold tracking-tight text-text sm:text-32"
        data-testid="uptime-headline"
      >
        <template v-if="page.loaded.value">
          {{ say(head.count) }}
          <span v-if="head.down" class="text-critical-text">{{ say(head.down) }}</span
          >{{ say(head.end) }}
        </template>
        <template v-else>{{ $t('uptime.title') }}</template>
      </h1>
      <div class="flex flex-wrap gap-2">
        <RouterLink
          :to="{ name: 'uptime-status-page' }"
          class="inline-flex h-9 items-center gap-2 rounded-control border border-border-strong px-4 text-14 font-semibold text-text hover:bg-surface-2 max-lg:h-11"
          data-testid="uptime-status-page-link"
        >
          <Radio class="size-4" aria-hidden="true" />{{ $t('uptime.statusPageLink') }}
        </RouterLink>
        <BaseButton
          v-if="auth.canManage && all.length"
          variant="secondary"
          data-testid="uptime-add"
          @click="$router.push({ name: 'uptime-new' })"
        >
          <Plus class="size-4" aria-hidden="true" />{{ $t('uptime.add') }}
        </BaseButton>
      </div>
    </header>

    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('uptime.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <SkeletonTable v-if="page.skeleton.value" :rows="5" :label="$t('common.loading')" />

    <p
      v-for="note in [cut, downgrade].filter(Boolean)"
      :key="note!"
      class="flex items-start gap-2 rounded-card border border-warning/40 bg-warning/10 px-4 py-2.5 text-14 text-text"
      data-testid="uptime-note"
    >
      <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning-text" aria-hidden="true" />{{
        note
      }}
    </p>

    <div
      v-if="here && all.length"
      role="group"
      :aria-label="$t('uptime.scope.label')"
      class="flex flex-wrap gap-2"
      data-testid="uptime-scope"
    >
      <button
        type="button"
        :aria-pressed="!showAll"
        :class="segment(!showAll)"
        data-testid="uptime-scope-here"
        @click="show('here')"
      >
        <span class="max-w-60 truncate">{{ $t('uptime.scope.here', { name: here.name }) }}</span
        >{{ ' ' }}<span class="font-mono text-13 tabular-nums">{{ linkedHere.length }}</span>
      </button>
      <button
        type="button"
        :aria-pressed="showAll"
        :class="segment(showAll)"
        data-testid="uptime-scope-all"
        @click="show('all')"
      >
        {{ $t('uptime.scope.all') }}
        <span class="font-mono text-13 tabular-nums">{{ all.length }}</span>
      </button>
    </div>

    <EmptyState
      v-if="page.loaded.value && !all.length"
      :icon="Globe"
      :title="$t('uptime.empty.title')"
      :description="$t('uptime.empty.description')"
      :action-label="auth.canManage ? $t('uptime.add') : undefined"
      :action-to="auth.canManage ? { name: 'uptime-new' } : undefined"
    />

    <p
      v-else-if="page.loaded.value && !monitors.length && here"
      class="rounded-card border border-border bg-surface-1 px-5 py-4 text-14 text-text-muted"
      data-testid="uptime-none-here"
    >
      {{ $t('uptime.scope.none', { name: here.name }) }}
    </p>

    <template v-else-if="monitors.length && summary">
      <dl
        v-if="showAll"
        class="grid grid-cols-2 gap-x-6 gap-y-4 rounded-card border border-border bg-surface-1 px-5 py-4 md:grid-cols-4"
        data-testid="uptime-figures"
      >
        <div class="flex flex-col-reverse gap-1">
          <dt class="text-13 text-text-muted">{{ $t('uptime.figures.uptime30d') }}</dt>
          <dd class="font-mono text-24 font-semibold text-text">
            {{ percent(summary.uptime30d) }}
          </dd>
        </div>
        <div class="flex flex-col-reverse gap-1">
          <dt class="text-13 text-text-muted">{{ $t('uptime.figures.typical') }}</dt>
          <dd class="font-mono text-24 font-semibold text-text">{{ ms(summary.typicalMs) }}</dd>
        </div>
        <div class="flex flex-col-reverse gap-1">
          <dt class="text-13 text-text-muted">{{ $t('uptime.figures.incidents') }}</dt>
          <dd class="font-mono text-24 font-semibold text-text">
            {{ summary.incidentsThisMonth }}
          </dd>
        </div>
        <div class="flex flex-col-reverse gap-1">
          <dt class="text-13 text-text-muted">
            {{ summary.downNow ? $t('uptime.figures.downNow') : $t('uptime.figures.noneDown') }}
          </dt>
          <dd
            :class="[
              'font-mono text-24 font-semibold',
              summary.downNow ? 'text-critical-text' : 'text-text',
            ]"
          >
            {{ summary.downSince ? say(duration(Date.now() - summary.downSince)) : '0' }}
          </dd>
        </div>
      </dl>

      <section class="rounded-card border border-border bg-surface-1" data-testid="uptime-list">
        <div
          class="hidden grid-cols-[2.5rem_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.6fr)_4.5rem_5rem_6.5rem] items-center gap-4 border-b border-border px-5 py-3 text-12 text-text-subtle lg:grid"
          aria-hidden="true"
        >
          <span />
          <span>{{ $t('uptime.columns.monitor') }}</span>
          <span>{{ $t('uptime.columns.check') }}</span>
          <span class="flex justify-between"
            ><span>{{ $t('uptime.columns.ago') }}</span
            ><span>{{ $t('uptime.columns.now') }}</span></span
          >
          <span class="text-right">{{ $t('uptime.columns.days30') }}</span>
          <span class="text-right">{{ $t('uptime.columns.response') }}</span>
          <span class="text-right">{{ $t('uptime.columns.state') }}</span>
        </div>
        <ul>
          <li
            v-for="m in monitors"
            :key="m.id"
            class="border-b border-border last:border-b-0"
            data-testid="uptime-row"
            :data-state="m.state"
          >
            <RouterLink
              :to="{ name: 'uptime-monitor', params: { id: m.id } }"
              class="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-3.5 hover:bg-surface-2 lg:grid-cols-[2.5rem_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.6fr)_4.5rem_5rem_6.5rem]"
            >
              <span
                :class="[
                  'flex size-9 items-center justify-center rounded-full',
                  TONE_MARK[STATE_TONE[m.state]],
                ]"
                aria-hidden="true"
              >
                <component :is="markIcon(m)" class="size-4" />
              </span>
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-16 font-semibold text-text">{{ m.name }}</span>
                <span class="truncate font-mono text-12 text-text-muted">{{ m.target }}</span>
              </span>
              <span
                :class="[
                  'text-right text-14 font-medium lg:order-last',
                  TONE_TEXT[STATE_TONE[m.state]],
                ]"
                data-testid="uptime-now"
                >{{ nowWords(m) }}</span
              >
              <span
                class="col-start-2 flex min-w-0 flex-col text-13 text-text-muted lg:col-start-auto"
              >
                <span class="truncate"
                  >{{ say(kindWords(m)) }} ·
                  {{ m.kind === 'keyword' ? `“${m.keyword}”` : say(every(m.intervalS)) }}</span
                >
                <span class="flex min-w-0 items-center gap-1.5">
                  <component
                    :is="m.checker.kind === 'cloud' ? Cloud : Server"
                    class="size-3.5 shrink-0"
                    aria-hidden="true"
                  /><span class="truncate">{{ say(checkerWords(m)) }}</span>
                </span>
              </span>
              <span class="col-span-2 col-start-2 lg:col-span-1 lg:col-start-auto">
                <UptimeBars :bars="m.last24h" :label="$t('uptime.columns.ago')" />
              </span>
              <span class="hidden text-right font-mono text-14 text-text lg:block">{{
                percent(m.uptime30d)
              }}</span>
              <span class="hidden text-right font-mono text-14 text-text-muted lg:block">{{
                responseOf(m)
              }}</span>
            </RouterLink>
            <RouterLink
              v-if="m.state === 'down' && m.why"
              :to="{ name: 'uptime-monitor', params: { id: m.id } }"
              class="mx-5 mb-3.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control border border-critical/40 bg-critical/10 px-3 py-2 text-14 text-text hover:bg-critical/15 lg:ml-[4.5rem]"
              data-testid="uptime-why"
            >
              <Route class="size-4 shrink-0 text-link" aria-hidden="true" />
              <span class="font-semibold">{{ $t('uptime.why.label') }}</span>
              <span class="min-w-0 flex-1 basis-60">{{ whyText(m) }}</span>
              <span class="inline-flex items-center gap-1 text-13 text-link"
                >{{ $t('uptime.why.open') }}<ArrowRight class="size-3.5" aria-hidden="true"
              /></span>
            </RouterLink>
          </li>
        </ul>
      </section>

      <p class="flex items-start gap-2 text-13 text-text-muted">
        <Server class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{{ $t('uptime.footer') }}
      </p>
    </template>
  </div>
</template>
