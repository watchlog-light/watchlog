<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import LicenseEnded from '@/components/license/LicenseEnded.vue';
import { Hourglass, Radar } from '@lucide/vue';
import type {
  Cluster,
  WhatChanged,
  WhatChangedLive,
  WhatChangedRecent,
  WhatChangedSeries,
  WhatChangedStory,
} from '@watchlog/api-types';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { usePolling } from '@/composables/usePolling';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import LoadingIndicator from '@/components/ui/LoadingIndicator.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import WcAround from '@/components/what-changed/WcAround.vue';
import WcCalmVerdict from '@/components/what-changed/WcCalmVerdict.vue';
import WcEverythingElse from '@/components/what-changed/WcEverythingElse.vue';
import WcFoot from '@/components/what-changed/WcFoot.vue';
import WcLastTimes from '@/components/what-changed/WcLastTimes.vue';
import WcMetricDrawer from '@/components/what-changed/WcMetricDrawer.vue';
import WcMoved from '@/components/what-changed/WcMoved.vue';
import WcOnCluster from '@/components/what-changed/WcOnCluster.vue';
import WcRightNow from '@/components/what-changed/WcRightNow.vue';
import WcVerdict from '@/components/what-changed/WcVerdict.vue';
import WcWhy from '@/components/what-changed/WcWhy.vue';
import WhatChangedLearning from '@/components/what-changed/WhatChangedLearning.vue';
import WhatChangedUpgrade from '@/components/what-changed/WhatChangedUpgrade.vue';
import { useLoader } from '@/composables/useLoader';
import { useStoredChoice } from '@/composables/useStoredChoice';
import { headlineLine, say } from '@/lib/causes';
import { checkedAgo } from '@/lib/what-changed-live';
import { headerCounts, openedMetric, windowHours } from '@/lib/what-changed-page';
import { changePhrase, whoOf } from '@/lib/what-changed-story';
import {
  clampCustom,
  customBounds,
  hhmm,
  initialAccess,
  isLicenseEnded,
  isProFeature,
  MAX_WINDOW_S,
  whatChangedPath,
  whatChangedWindows,
  type WhatChangedAccess,
  type WhatChangedSort,
  type WhatChangedWindow,
} from '@/lib/what-changed';
import { partlyLearning, readyParts } from '@/lib/what-changed-learning';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { usePlanStore } from '@/stores/plan';
import { useWhatChangedLearningStore } from '@/stores/whatChangedLearning';

// What changed (ADR-199; rebuilt to the approved design in 1.10.0, ADR-273): what left its usual
// range in a cluster or a fleet, in the order it happened, with the probable cause underneath.
// With an episode: the verdict, what moved and when, why WatchLog thinks so, what changed around
// then, everything else. With none: "As usual", every thing against its usual range right now,
// the last times something changed, and what happened on the cluster or the servers. A row or a
// gauge opens one metric (`?metric=`) in a drawer. Windows: around an alert (when
// opened from one), the last hour, the last 6 hours, a custom range of at most 24 hours (in
// the demo, within its last 24 hours). Pro only: Cloud Free and Community see the upgrade
// page (ADR-201) in its place. Everything is in the URL, so the alert card links here.
// For the first 7 days the learning page (ADR-216) stands in the list's place; afterwards a
// strip says how many metrics that joined later still learn. Back from Stripe Checkout
// (`?checkout=done`), the upgrade page asks again every few seconds and turns into the
// learning page the moment Pro is on, without a reload.
const REFRESH_MS = 60_000;
/** After Checkout: how often the page asks whether Pro is on, and for how long. */
const CHECKOUT_POLL_MS = 3_000;
const CHECKOUT_POLL_FOR_MS = 3 * 60_000;
/** While the worker hasn't seen the org yet (the first minute of Pro). */
const STARTING_POLL_MS = 10_000;
const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);
const auth = useAuthStore();
const clusters = useClustersStore();
const plan = usePlanStore();
const sidebar = useWhatChangedLearningStore();

const num = (v: unknown) => {
  const n = Number(v);
  return typeof v === 'string' && v !== '' && Number.isFinite(n) ? Math.floor(n) : undefined;
};
const alertId = computed(() =>
  typeof route.query.alert === 'string' && route.query.alert ? route.query.alert : undefined,
);
const windows = computed(() => whatChangedWindows(!!alertId.value));
const win = computed<WhatChangedWindow>(() => {
  const w = String(route.query.window ?? '');
  if ((windows.value as string[]).includes(w)) return w as WhatChangedWindow;
  return alertId.value ? 'alert' : '1h';
});
const sort = computed<WhatChangedSort>(() =>
  route.query.sort === 'furthest' ? 'furthest' : 'first',
);
/** The custom range, made valid (at most 24 hours; in the demo, within its last 24 hours). */
const custom = computed(() => {
  const now = Date.now();
  const to = num(route.query.to) ?? Math.floor(now / 1000);
  const from = num(route.query.from) ?? to - MAX_WINDOW_S;
  return (
    clampCustom(from, to, auth.demoMode, now) ?? {
      from: Math.floor(now / 1000) - 3600,
      to: Math.floor(now / 1000),
    }
  );
});

// After the learning week (0.14.0, ADR-231): WatchLog's own parts hidden unless turned off
// (remembered in this browser), the episode told (`?episode=`, its start), a focus (`?focus=`).
const hideOwnKey = useStoredChoice('watchlog.whatChanged.hideOwn', ['1', '0'] as const, '1');
const hideOwn = computed(() => hideOwnKey.value === '1');
const episodeParam = computed(() => num(route.query.episode));
const focus = computed(() =>
  typeof route.query.focus === 'string' && route.query.focus ? route.query.focus : null,
);

const access = ref<WhatChangedAccess | null>(initialAccess(auth.proOnServer, auth.demoMode));
const page = useLoader(async () => {
  const cluster: Cluster | null = await clusters.ensure();
  if (!cluster) return { cluster: null, answer: null };
  if (access.value === 'community' || access.value === 'ended') return { cluster, answer: null };
  try {
    const extra = `${hideOwn.value ? '' : '&own=show'}${episodeParam.value !== undefined ? `&episode=${episodeParam.value}` : ''}`;
    let answer = await api<WhatChanged>(
      whatChangedPath(cluster.id, {
        window: win.value,
        ...(alertId.value ? { alert: alertId.value } : {}),
        ...(win.value === 'custom' ? custom.value : {}),
        sort: sort.value,
      }) + extra,
    );
    // Around an alert the answer is the alert card's (no episode told): the page reads the
    // alert's own window again as a range, which tells it, and keeps the alert's window.
    if (win.value === 'alert' && answer.window.alert && !answer.learning.learning) {
      const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
      const told = await api<WhatChanged>(
        whatChangedPath(cluster.id, {
          window: 'custom',
          from: sec(answer.window.from),
          to: sec(answer.window.to),
          sort: sort.value,
        }) + extra,
      );
      answer = { ...told, window: answer.window };
    }
    access.value = 'pro';
    // The sidebar's "day 3/7" follows the page.
    sidebar.set(cluster.id, answer.learning);
    return { cluster, answer };
  } catch (err) {
    if (isProFeature(err)) {
      access.value = 'free';
      return { cluster, answer: null };
    }
    if (isLicenseEnded(err)) {
      access.value = 'ended';
      return { cluster, answer: null };
    }
    throw err;
  }
});
const cluster = computed(() => page.data.value?.cluster ?? null);

// The live read (ADR-231): every metric against its usual range, read every 60 s while visible.
const live = ref<WhatChangedLive | null>(null);
async function loadLive() {
  const c = cluster.value;
  if (!c || access.value !== 'pro' || !answer.value || answer.value.learning.learning) return;
  try {
    live.value = await api<WhatChangedLive>(
      `/what-changed/live?cluster=${encodeURIComponent(c.id)}`,
    );
  } catch {
    // The rest of the page stands without it.
  }
}
const kind = computed<'kubernetes' | 'server'>(() =>
  cluster.value?.kind === 'server' ? 'server' : 'kubernetes',
);
const counts = computed(() => headerCounts(live.value, hideOwn.value));

// The quiet page's last 7 days (GET /what-changed/recent), read when no episode is told.
const recent = ref<WhatChangedRecent | null>(null);
async function loadRecent() {
  const c = cluster.value;
  if (!c || access.value !== 'pro' || !answer.value || answer.value.learning.learning) return;
  if (answer.value.story) return;
  try {
    recent.value = await api<WhatChangedRecent>(
      `/what-changed/recent?cluster=${encodeURIComponent(c.id)}${hideOwn.value ? '' : '&own=show'}`,
    );
  } catch {
    // The quiet page stands without its last 7 days.
  }
}

// One metric, opened (`?metric=`): a row of the episode or a live gauge. A gauge's minutes are
// read when it opens (GET /what-changed/series).
const metricParam = computed(() =>
  typeof route.query.metric === 'string' && /^[\w-]{1,64}$/.test(route.query.metric)
    ? route.query.metric
    : null,
);
const series = ref<WhatChangedSeries | null>(null);
async function loadSeries() {
  const c = cluster.value;
  const id = metricParam.value;
  if (!c || !id || answer.value?.story?.rows.some((r) => r.id === id)) return;
  if (!/^[0-9a-f]{16}$/.test(id) || series.value?.id === id) return;
  try {
    series.value = await api<WhatChangedSeries>(
      `/what-changed/series?cluster=${encodeURIComponent(c.id)}&id=${id}`,
    );
  } catch {
    // The drawer says what it knows without its chart.
  }
}
/** The drawer's likely cause, as a bare phrase ("the rollout of backend, 2.14.0 → 2.15.0"). */
const likelyText = computed(() => {
  const story = answer.value?.story;
  const likely = answer.value?.cause.likely;
  if (!story) return null;
  if (story.cause.state === 'likely' && likely) return say(tr, headlineLine(likely));
  if (story.cause.state === 'change' && story.cause.change)
    return changePhrase(story.cause.change.facts, tr);
  return null;
});
// "Open the evidence" on the verdict opens it under "Why WatchLog thinks so".
const evidence = ref(false);
function openEvidence() {
  evidence.value = true;
  document.getElementById('wc-why')?.scrollIntoView({
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start',
  });
}
watch(episodeParam, () => (evidence.value = false));
const opened = computed(() =>
  openedMetric(metricParam.value, {
    answer: answer.value,
    live: live.value,
    series: series.value,
    likely: likelyText.value,
    kind: kind.value,
    clusterName: cluster.value?.name ?? '',
  }),
);
function openMetric(id: string) {
  setQuery({ metric: id });
}
const tick = ref(Date.now());
let tickTimer: ReturnType<typeof setInterval> | undefined;
const ago = computed(() => checkedAgo(live.value?.scoredAt ?? null, tick.value));
const withStory = computed(() =>
  answer.value?.story ? (answer.value as WhatChanged & { story: WhatChangedStory }) : null,
);
function pickEpisode(fromIso: string) {
  setQuery({ episode: String(Math.floor(Date.parse(fromIso) / 1000)) });
}
/** A past episode from the quiet page: a custom window around it, and it selected. */
function openEpisode(e: { from: string; to: string | null }) {
  const from = Math.floor(Date.parse(e.from) / 1000);
  const nowS = Math.floor(Date.now() / 1000);
  const end = e.to ? Math.floor(Date.parse(e.to) / 1000) : nowS;
  const c = clampCustom(from - 1800, Math.min(nowS, end + 1800), auth.demoMode) ?? {
    from,
    to: Math.min(nowS, from + 3600),
  };
  setQuery({ window: 'custom', from: String(c.from), to: String(c.to), episode: String(from) });
}
function toggleOwn() {
  hideOwnKey.value = hideOwn.value ? '0' : '1';
}
const answer = computed(() => page.data.value?.answer ?? null);
const docker = computed(() => cluster.value?.kind === 'server');
const platform = computed(() => (docker.value ? 'docker' : 'kubernetes'));
const hours = computed(() => (answer.value ? windowHours(answer.value.window) : 1));
/** The episode's metrics, narrowed to one thing by `?focus=` (the old map's links). */
const focusedStory = computed(() => {
  const s = withStory.value;
  if (!s || !focus.value) return s;
  const rows = s.story.rows.filter(
    (r) => whoOf(r.object) === focus.value || r.object.name === focus.value,
  );
  return rows.length ? { ...s, story: { ...s.story, rows } } : s;
});

function setQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } });
}
function pickWindow(w: WhatChangedWindow) {
  if (w === 'custom') {
    const c = custom.value;
    setQuery({ window: w, from: String(c.from), to: String(c.to) });
  } else {
    setQuery({
      window: w === (alertId.value ? 'alert' : '1h') ? undefined : w,
      from: undefined,
      to: undefined,
    });
  }
}
function windowLabel(w: WhatChangedWindow) {
  if (w !== 'alert') return t(`whatChanged.windows.${w}`);
  const at = answer.value?.window.alert?.startedAt;
  return at ? t('whatChanged.windows.alertAt', { time: hhmm(at) }) : t('whatChanged.windows.alert');
}

// The custom range's inputs: local date and time, as <input type="datetime-local"> reads it.
const pad = (n: number) => String(n).padStart(2, '0');
function localInput(s: number) {
  const d = new Date(s * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const bounds = computed(() => customBounds(auth.demoMode));
function onCustom(which: 'from' | 'to', e: Event) {
  const v = (e.target as HTMLInputElement).value;
  const s = Math.floor(new Date(v).getTime() / 1000);
  if (!Number.isFinite(s)) return;
  const next = { ...custom.value, [which]: s };
  // Moving one end past 24 hours from the other moves the other with it.
  if (which === 'from' && next.to - next.from > MAX_WINDOW_S) next.to = next.from + MAX_WINDOW_S;
  if (which === 'to' && next.to - next.from > MAX_WINDOW_S) next.from = next.to - MAX_WINDOW_S;
  const c = clampCustom(next.from, next.to, auth.demoMode);
  if (c) setQuery({ window: 'custom', from: String(c.from), to: String(c.to) });
}

const learning = computed(() => !!answer.value?.learning.learning);
/** The list is on, and some series that joined later still learn: the strip's line. */
const partly = computed(() => {
  const l = answer.value?.learning;
  if (!l || !partlyLearning(l)) return '';
  const at = readyParts(Date.parse(l.series.readyAt!));
  return t(
    'whatChanged.learn.strip',
    {
      // "more": the header counts the metrics compared; these join them once learned.
      n: l.series.learning.toLocaleString('en'),
      ...at,
    },
    l.series.learning,
  );
});

// Back from Stripe Checkout (the router brings the browser here, ADR-216).
const checkoutReturn = computed(() => {
  const c = route.query.checkout;
  return c === 'done' || c === 'cancelled' ? c : null;
});
let fast: ReturnType<typeof setTimeout> | undefined;
let fastUntil = 0;
/** Asks again soon while something is about to change: Pro after Checkout, or the first minute. */
function planFast() {
  clearTimeout(fast);
  const waitingForPro = checkoutReturn.value === 'done' && access.value === 'free';
  const starting = access.value === 'pro' && !!answer.value && !answer.value.learning.since;
  if (!waitingForPro && !starting) return;
  if (!fastUntil) fastUntil = Date.now() + CHECKOUT_POLL_FOR_MS;
  if (Date.now() > fastUntil) return;
  fast = setTimeout(
    async () => {
      if (document.visibilityState !== 'hidden') await page.load();
      planFast();
    },
    waitingForPro ? CHECKOUT_POLL_MS : STARTING_POLL_MS,
  );
}
watch([access, () => answer.value?.learning.since, checkoutReturn], planFast);
// Pro is on: the query has done its work, and the shell's plan strip should say Pro too.
watch(access, (a, was) => {
  if (a === 'pro' && was === 'free' && checkoutReturn.value) {
    void plan.load();
    setQuery({ checkout: undefined });
  }
});
onBeforeUnmount(() => clearTimeout(fast));

watch([win, sort, custom, alertId, hideOwn, episodeParam], () => void page.load());
watch(
  () => [cluster.value?.id, answer.value?.learning.learning, access.value],
  () => void loadLive(),
);
watch(
  () => [cluster.value?.id, !!answer.value?.story, hideOwn.value, access.value],
  () => void loadRecent(),
);
watch([metricParam, () => cluster.value?.id], () => void loadSeries());
// Paused while the tab is hidden, spread by ±20 % (ADR-206).
const poll = usePolling(async () => {
  await page.load();
  await Promise.all([loadLive(), loadRecent()]);
}, REFRESH_MS);
onMounted(async () => {
  poll.start();
  tickTimer = setInterval(() => (tick.value = Date.now()), 1000);
  await page.load();
  planFast();
});
onBeforeUnmount(() => clearInterval(tickTimer));
</script>

<template>
  <div class="mx-auto flex w-full max-w-[1160px] min-w-0 flex-col">
    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('whatChanged.errors.load')"
      :retrying="page.loading.value"
      class="mb-4"
      @retry="page.load"
    />
    <div v-if="page.skeleton.value" class="flex flex-col gap-4" data-testid="wc-skeleton">
      <Skeleton shape="rect" class="h-10 w-full sm:max-w-xl" />
      <Skeleton shape="rect" class="h-96 w-full" />
    </div>

    <template v-else-if="page.loaded.value">
      <EmptyState
        v-if="!cluster"
        :icon="Radar"
        :title="$t('whatChanged.empty.noCluster.title')"
        :description="$t('whatChanged.empty.noCluster.description')"
        :action-label="$t('empty.connectCluster')"
        action-to="/settings"
      />

      <!-- A licensed install whose licence ended (ADR-232): when, and how to renew. -->
      <LicenseEnded v-else-if="access === 'ended'" :feature="$t('nav.whatChanged')" class="mt-6" />

      <!-- Cloud Free and Community: the upgrade page (ADR-201). -->
      <WhatChangedUpgrade
        v-else-if="access === 'free' || access === 'community'"
        :access="access"
        :cluster="cluster"
        :checkout-return="checkoutReturn"
      />

      <template v-else-if="answer">
        <header
          class="mb-5 flex flex-wrap items-end justify-between gap-x-5 gap-y-3 max-md:mb-4"
          data-testid="wc-header"
        >
          <div class="min-w-0">
            <h2
              class="text-24 font-bold tracking-[-0.02em] text-page-text max-md:text-20"
              data-testid="wc-title"
            >
              {{ $t('whatChanged.title') }}
            </h2>
            <div class="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-13 text-page-muted">
              <span data-testid="wc-cluster"
                >{{ cluster.name }} · {{ $t(`whatChanged.platform.${platform}`) }}</span
              >
              <span
                v-if="!learning"
                class="inline-flex items-center gap-1.5"
                role="status"
                data-testid="wc-live"
              >
                <span class="size-1.75 flex-none rounded-full bg-wc-blue" aria-hidden="true" />
                {{
                  ago === null
                    ? $t('whatChanged.live.waiting')
                    : ago >= 120
                      ? $t(
                          'whatChanged.live.watchingMin',
                          { n: counts.total.toLocaleString('en'), m: Math.floor(ago / 60) },
                          counts.total,
                        )
                      : $t(
                          'whatChanged.live.watching',
                          { n: counts.total.toLocaleString('en'), s: ago },
                          counts.total,
                        )
                }}
              </span>
            </div>
          </div>
          <div v-if="!learning" class="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
            <button
              v-if="counts.own > 0"
              type="button"
              role="switch"
              class="inline-flex items-center gap-2 rounded-control px-1 py-1 text-13 text-page-body focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-lg:min-h-11"
              :aria-checked="hideOwn"
              :title="$t('whatChanged.own.hint')"
              data-testid="wc-own"
              @click="toggleOwn"
            >
              <span
                :class="[
                  'relative inline-block h-4.5 w-7.5 flex-none rounded-full transition-colors motion-reduce:transition-none',
                  hideOwn ? 'bg-page-text' : 'bg-page-neutral',
                ]"
                aria-hidden="true"
              >
                <span
                  :class="[
                    'absolute top-0.5 size-3.5 rounded-full bg-page-bg transition-[left] motion-reduce:transition-none',
                    hideOwn ? 'left-3.5' : 'left-0.5',
                  ]"
                />
              </span>
              {{ $t('whatChanged.own.hide', { n: counts.own }) }}
            </button>
            <div
              class="flex flex-wrap overflow-hidden rounded-[9px] border border-page-hairline text-13"
              role="group"
              :aria-label="$t('whatChanged.windows.label')"
              data-testid="wc-windows"
            >
              <button
                v-for="w in windows"
                :key="w"
                type="button"
                :class="[
                  'px-3 py-1.75 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary max-lg:min-h-11',
                  win === w
                    ? 'bg-page-raised font-medium text-page-text'
                    : 'text-page-muted hover:text-page-text',
                ]"
                :aria-pressed="win === w"
                :data-testid="`wc-window-${w}`"
                @click="pickWindow(w)"
              >
                {{ windowLabel(w) }}
              </button>
            </div>
          </div>
        </header>

        <div
          v-if="win === 'custom' && !learning"
          class="mb-5 flex flex-wrap items-end gap-3 text-13 text-text-muted"
          data-testid="wc-custom"
        >
          <label class="flex flex-col gap-1">
            {{ $t('whatChanged.custom.from') }}
            <input
              type="datetime-local"
              class="wc-input"
              :value="localInput(custom.from)"
              :min="bounds.min !== null ? localInput(bounds.min) : undefined"
              :max="localInput(bounds.max)"
              data-testid="wc-custom-from"
              @change="onCustom('from', $event)"
            />
          </label>
          <label class="flex flex-col gap-1">
            {{ $t('whatChanged.custom.to') }}
            <input
              type="datetime-local"
              class="wc-input"
              :value="localInput(custom.to)"
              :min="bounds.min !== null ? localInput(bounds.min) : undefined"
              :max="localInput(bounds.max)"
              data-testid="wc-custom-to"
              @change="onCustom('to', $event)"
            />
          </label>
          <span class="pb-2.5">{{
            $t(auth.demoMode ? 'whatChanged.custom.demo' : 'whatChanged.custom.max')
          }}</span>
        </div>

        <!-- The first 7 days (ADR-204, ADR-216): the learning page in the list's place. -->
        <WhatChangedLearning
          v-if="learning"
          :cluster="cluster"
          :learning="answer.learning"
          @changed="page.load"
        />

        <div v-else class="flex min-w-0 flex-col gap-5 max-md:gap-4" data-testid="wc-after">
          <p
            v-if="focus"
            class="flex flex-wrap items-center gap-2 text-13 text-text-muted"
            data-testid="wc-focus"
          >
            {{ $t('whatChanged.map.focus', { name: focus }) }}
            <button
              type="button"
              class="rounded-control px-2 py-1 font-medium text-link hover:bg-surface-2 max-lg:min-h-11"
              @click="setQuery({ focus: undefined })"
            >
              {{ $t('whatChanged.map.showAll') }}
            </button>
          </p>

          <!-- Something changed: the selected episode. -->
          <template v-if="focusedStory">
            <WcVerdict
              :answer="focusedStory"
              :kind="kind"
              :cluster-id="cluster.id"
              :now-ms="tick"
              @select="pickEpisode"
              @evidence="openEvidence"
            />
            <WcMoved
              :answer="focusedStory"
              :now-ms="tick"
              :sort="sort"
              @update:sort="(s) => setQuery({ sort: s === 'furthest' ? s : undefined })"
              @open="openMetric"
            />
            <div class="grid min-w-0 items-start gap-5 max-md:gap-4 lg:grid-cols-2">
              <WcWhy
                id="wc-why"
                v-model:evidence="evidence"
                :answer="focusedStory"
                :cluster-name="cluster.name"
              />
              <WcAround :story="focusedStory.story" :kind="kind" />
            </div>
            <WcEverythingElse
              :live="live"
              :kind="kind"
              :hide-own="hideOwn"
              :learning-count="answer.learning.series.learning"
              :ready-at="answer.learning.series.readyAt"
              :now-ms="tick"
              :exclude="focusedStory.story.rows.map((r) => r.id)"
              @open="openMetric"
            />
          </template>

          <!-- Nothing is outside: as usual. -->
          <template v-else>
            <p
              v-if="partly"
              class="flex items-start gap-3 rounded-card border border-page-hairline bg-page-panel px-4.5 py-3 text-14 text-page-muted max-md:px-4"
              data-testid="wc-partly"
            >
              <Hourglass class="mt-0.5 size-4 shrink-0 text-wc-blue" aria-hidden="true" />
              <span>{{ partly }}</span>
            </p>
            <WcCalmVerdict
              :total="counts.total"
              :thing="cluster.name"
              :marks="recent?.marks ?? []"
              :now-ms="tick"
            />
            <WcRightNow
              :live="live"
              :kind="kind"
              :hide-own="hideOwn"
              :now-ms="tick"
              @open="openMetric"
            />
            <div class="grid min-w-0 items-start gap-5 max-md:gap-4 lg:grid-cols-2">
              <WcLastTimes
                :episodes="recent?.episodes ?? []"
                :now-ms="tick"
                @select="openEpisode"
              />
              <WcOnCluster :changes="answer.changes ?? []" :kind="kind" :hours="hours" />
            </div>
          </template>
        </div>

        <WcFoot v-if="!learning" class="mt-6" />
        <p
          v-else
          class="mt-5 flex flex-wrap items-center gap-x-1.5 px-1 text-13 leading-relaxed text-text-subtle"
          data-testid="wc-footnote"
        >
          {{ $t('whatChanged.learn.footnote') }}
        </p>
        <LoadingIndicator :active="page.refreshing.value" class="mt-2 ml-1" />

        <WcMetricDrawer
          :metric="opened"
          :cluster-id="cluster.id"
          @close="setQuery({ metric: undefined })"
        />
      </template>
    </template>
  </div>
</template>

<style scoped>
.wc-input {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-1);
  color: var(--text);
  font-size: 13px;
  padding: 7px 10px;
  color-scheme: dark;
}
.wc-input:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
@media (max-width: 1023px) {
  .wc-input {
    min-height: 44px;
  }
}
</style>
