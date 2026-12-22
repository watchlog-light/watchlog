<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, List, Map as MapIcon, Plus, RotateCcw } from '@lucide/vue';
import type { AllClusters, ClusterProblems, OverviewProblem } from '@watchlog/api-types';
import {
  computed,
  onBeforeUnmount,
  onErrorCaptured,
  onMounted,
  provide,
  ref,
  watch,
  type ComponentPublicInstance,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import AllClustersBoard from '@/components/all-clusters/AllClustersBoard.vue';
import AllClustersUpgrade from '@/components/all-clusters/AllClustersUpgrade.vue';
import LicenseEnded from '@/components/license/LicenseEnded.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import UptimeDownCard from '@/components/uptime/UptimeDownCard.vue';
import VitalsAllClear from '@/components/vitals/VitalsAllClear.vue';
import VitalsCard from '@/components/vitals/VitalsCard.vue';
import VitalsMap from '@/components/vitals/VitalsMap.vue';
import VitalsReplayPill from '@/components/vitals/VitalsReplayPill.vue';
import VitalsStoryBox from '@/components/vitals/VitalsStoryBox.vue';
import VitalsStoryReached from '@/components/vitals/VitalsStoryReached.vue';
import VitalsThingCard from '@/components/vitals/VitalsThingCard.vue';
import { useLoader } from '@/composables/useLoader';
import { usePolling } from '@/composables/usePolling';
import { useStoredChoice } from '@/composables/useStoredChoice';
import { useVitalsStory } from '@/composables/useVitalsStory';
import { DEFAULT_RANGE, RANGES } from '@/lib/all-clusters';
import { idleThings, type Subject } from '@/lib/all-clusters-board';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { PORTAL_TO } from '@/lib/portal';
import { causeStart } from '@/lib/vitals-cause';
import { subjectKey } from '@/lib/vitals-layout';
import { rowOf, storyId, thingName, timeline } from '@/lib/vitals-story';
import { useAllClustersStore } from '@/stores/allClusters';
import { useAuthStore } from '@/stores/auth';

// Vitals (1.14.0; until then "All clusters and fleets", ADR-226): every Kubernetes cluster and
// Server fleet of the org on one page. Map draws them as cells, the first problem selected and
// its card open ("Fix this first", the same ranking as before), then "Then these" and "What
// changed". List is the page as it was, unchanged. The choice is remembered for each user in
// this browser (a link may ask with ?view=map or ?view=list); under 900 px wide the page opens as
// List, and if the map fails it falls back to List. The range (1h, 6h, 24h) is the List's, in the
// URL. The map names problems only, or everything the backend names ("Problems only /
// Everything", remembered like Map or List); "Next problem" walks the ranking. With no problem
// at all, the card says so. Cloud Free and Community see the same page with example data,
// blurred, under the upgrade card (ADR-201's pattern).
// 1.17.0 (ADR-310, amending ADR-288): the replay is the story of one problem. "How it spread" on
// the card, or ?replay=<id> from an alert page, shows it on the map as it is: the page's data and
// the map's layout stay frozen, only colours, the numbered rings and the spread curves change, the
// header's pill says what is replayed, and the step box and "This problem reached" take the card's
// place. Space plays, ← and → step, Esc and "Back to live" end it.
// 1.15.3: a link may name the problem the map opens on (?problem=<id>); the problem selected
// stays in the address, so the page can be shared or reloaded on it. The map's fourth button
// puts its panel in full screen (or, where a page's element can't be, over the whole window).
const REFRESH_MS = 60_000;
/** The ranges the page offers (1.9.0). */
const PAGE_RANGES = RANGES.filter((r) => r.seconds <= DEFAULT_RANGE);
/** Under this width the page opens as List. */
const MAP_MIN_WIDTH = 900;
const route = useRoute();
const router = useRouter();
const store = useAllClustersStore();
const auth = useAuthStore();
const { locale } = useI18n();

const range = computed(() => {
  const n = Number(route.query.range);
  return PAGE_RANGES.some((r) => r.seconds === n) ? n : DEFAULT_RANGE;
});

const page = useLoader(async () => store.fetch(range.value, 'all'));
// Paused while the tab is hidden, spread by ±20 % (ADR-206); only with the page's own data. In
// the replay the page keeps the data it had: the map must not change under the story.
const poll = usePolling(() => {
  if (store.access !== 'pro' || story.story.value) return undefined;
  return page.load();
}, REFRESH_MS);
watch(range, () => void page.load());
onMounted(() => {
  poll.start();
  void page.load();
});

const locked = computed(
  () => store.access === 'free' || store.access === 'community' || store.access === 'ended',
);
const lockedAccess = computed(() => (store.access === 'free' ? 'free' : 'community'));
/** What the page draws: the org's own, or the example under the upgrade card. */
const s = computed<AllClusters | null>(() => (locked.value ? EXAMPLE : (page.data.value ?? null)));
const loading = computed(() => !locked.value && !page.loaded.value && !page.error.value);
const offered = computed(() =>
  PAGE_RANGES.filter((r) => (s.value?.ranges ?? [DEFAULT_RANGE]).includes(r.seconds)),
);
function setRange(seconds: number) {
  void router.replace({ query: { ...route.query, range: String(seconds) } });
}

// --- Map or List --------------------------------------------------------------------------
const VIEWS = ['map', 'list'] as const;
type View = (typeof VIEWS)[number];
const userId = (auth.user as { id?: string } | null)?.id ?? '';
const stored = useStoredChoice<View>(`watchlog.vitals.view.${userId}`, VIEWS, 'map');
const narrow = (globalThis.innerWidth ?? MAP_MIN_WIDTH) < MAP_MIN_WIDTH;
/** A link may ask for one: ?view=map or ?view=list; ?replay= is shown on the map. */
const asked =
  VIEWS.find((v) => v === route.query.view) ??
  (typeof route.query.replay === 'string' ? 'map' : undefined);
const view = ref<View>(asked ?? (narrow ? 'list' : stored.value));
/** The map failed to draw: List for the rest of the visit. */
const failed = ref(false);
const shown = computed<View>(() => (failed.value ? 'list' : view.value));
function choose(v: View) {
  if (v === 'list') endStory();
  view.value = v;
  stored.value = v;
  failed.value = false;
  if (route.query.view) void router.replace({ query: { ...route.query, view: undefined } });
}
/** The error came from the map or something it draws (it may fail before it has an element). */
function fromMap(i: ComponentPublicInstance | null): boolean {
  for (let c = i; c; c = c.$parent) if (c.$.type === VitalsMap) return true;
  return false;
}
onErrorCaptured((err, instance) => {
  if (!fromMap(instance)) return true;
  if (!failed.value) console.error('Vitals: the map failed, showing the list', err);
  failed.value = true;
  return false;
});

// --- Problems only or everything ---------------------------------------------------------------
const SHOWS = ['problems', 'everything'] as const;
type Show = (typeof SHOWS)[number];
const show = useStoredChoice<Show>(`watchlog.vitals.show.${userId}`, SHOWS, 'problems');
const everything = computed(() => show.value === 'everything');

// --- The selected problem and its card --------------------------------------------------------
const selected = ref<string | null>(null);
/** ?problem=<id>: the problem the map opens on, if it is still open. Asked once, as it loads. */
let linked = typeof route.query.problem === 'string' ? route.query.problem : null;
watch(
  () => s.value?.problems.map((p) => p.id).join(','),
  () => {
    const ids = s.value?.problems.map((p) => p.id) ?? [];
    if (!ids.length) return void (selected.value = null);
    if (linked && !selected.value) selected.value = ids.includes(linked) ? linked : null;
    linked = null;
    if (!selected.value || !ids.includes(selected.value)) selected.value = ids[0] ?? null;
  },
  { immediate: true },
);
/** The problem chosen on the page, or replayed, in the address: a link to the page as it is now. */
function remember(id: string | null, key: 'problem' | 'replay' = 'problem') {
  if (route.query[key] === (id ?? undefined)) return;
  void router.replace({ query: { ...route.query, [key]: id ?? undefined } });
}
const problem = computed(() => s.value?.problems.find((p) => p.id === selected.value) ?? null);
/** A healthy thing clicked on the map (1.14.1): its "Healthy" card instead of the problem's. */
const thing = ref<Subject | null>(null);
const chosen = computed(() => (thing.value ? subjectKey(thing.value) : null));
/** At 0 or stopped: its card says so instead of "Healthy" (ADR-330). */
const thingIdle = computed(() =>
  chosen.value ? idleThings(page.data.value?.clusters ?? []).get(chosen.value) : undefined,
);
/** "Back to Fix this first": the first problem's card again. */
function back() {
  thing.value = null;
  selected.value = s.value?.problems[0]?.id ?? null;
  remember(null);
}
const isFirst = computed(() => !!problem.value && s.value?.problems[0]?.id === problem.value.id);

/** Each cluster's GET /problems, for the card's words and chain: asked once a minute at most. */
const details = ref<Record<string, { at: number; items: OverviewProblem[] }>>({});
watch(
  problem,
  async (p) => {
    if (!p || locked.value) return;
    const place = p.places[0]!;
    const id = place.cluster.id;
    const have = details.value[id];
    if (have && Date.now() - have.at < REFRESH_MS) return;
    try {
      const res = await api<ClusterProblems>(`/problems?cluster=${encodeURIComponent(id)}`);
      details.value = { ...details.value, [id]: { at: Date.now(), items: res.problems.items } };
    } catch {
      // The card keeps the likely cause's line, or the title.
    }
  },
  { immediate: true },
);
const detail = computed<OverviewProblem | null>(() => {
  const p = problem.value;
  if (!p) return null;
  const place = p.places[0]!;
  return details.value[place.cluster.id]?.items.find((i) => i.id === place.problemId) ?? null;
});

/** Where its cause starts, for the map's "because" line. */
const start = computed(() => (detail.value ? causeStart(detail.value) : null));
/** "Next problem": the next in the ranking, round to the first after the last. */
function nextProblem() {
  const ids = s.value?.problems.map((p) => p.id) ?? [];
  if (!ids.length) return;
  thing.value = null;
  selected.value = ids[(ids.indexOf(selected.value ?? '') + 1) % ids.length]!;
  remember(selected.value);
}

const board = ref<InstanceType<typeof AllClustersBoard> | null>(null);
const age = computed(() => (problem.value ? (board.value?.age(problem.value.since) ?? '') : ''));
function openSelected() {
  if (problem.value && !locked.value) board.value?.openProblem(problem.value);
}

/** Everything the clusters and fleets count, for the card when nothing has a problem. */
const things = computed(
  () =>
    s.value?.clusters.reduce(
      (n, c) => n + Object.values(c.tiles).reduce((m, tile) => m + (tile?.total ?? 0), 0),
      0,
    ) ?? 0,
);

// --- The replay: the story of one problem (1.17.0) ----------------------------------------------
const story = useVitalsStory();
const replaying = computed(() => !!story.story.value);
/** "How it spread": the selected problem's story. */
async function spread() {
  const id = problem.value ? storyId(problem.value) : null;
  if (!id || locked.value) return;
  thing.value = null;
  if (await story.open(id)) remember(id, 'replay');
}
/** ?replay=<id>: the problem an alert page links to, its row selected, then its story. */
let linkedStory = typeof route.query.replay === 'string' ? route.query.replay : null;
watch(
  () => (s.value && !locked.value && shown.value === 'map' ? s.value.problems.length : null),
  (n) => {
    const id = linkedStory;
    if (n === null || !id) return;
    linkedStory = null;
    const row = rowOf(s.value!.problems, id);
    if (row) selected.value = row.id;
    void story.open(id).then((ok) => {
      if (!ok) remember(null, 'replay');
    });
  },
  { immediate: true },
);
/** Back to live: the map as it was, the card again; the minute's data comes on the next poll. */
function endStory() {
  if (!replaying.value && !story.loading.value) return;
  story.close();
  remember(null, 'replay');
}
watch(
  () => story.story.value,
  (now, was) => {
    if (!now && was) void page.load();
  },
);
function onSelect(id: string) {
  thing.value = null;
  selected.value = id;
  remember(id);
}
function onPick(subject: Subject) {
  thing.value = subject;
}
/** "14:05", or "12 Dec 14:05" before today. */
function clock(ms: number): string {
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return new Intl.DateTimeFormat(locale.value, {
    ...(today ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}
const pill = computed(() => {
  const st = story.story.value;
  if (!st) return null;
  const line = timeline(st);
  return {
    name: thingName(st.things.find((x) => x.n === 1)),
    from: clock(line.start),
    to: st.to ? clock(line.end) : null,
  };
});
function onStoryKey(e: KeyboardEvent) {
  if (story.onKey(e) && e.key === 'Escape') remember(null, 'replay');
}
onMounted(() => {
  document.addEventListener('keydown', onStoryKey, true);
  document.addEventListener('keyup', story.onKeyUp, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onStoryKey, true);
  document.removeEventListener('keyup', story.onKeyUp, true);
});

// --- Full screen (1.15.3) ------------------------------------------------------------------------
const panel = ref<HTMLElement | null>(null);
const full = ref(false);
/** No full screen for a page's elements (iPhone Safari): the panel covers the window instead. */
const overlay = ref(false);
provide(
  PORTAL_TO,
  computed(() => (full.value ? panel.value : null)),
);
async function toggleFull() {
  if (full.value) return leaveFull();
  const el = panel.value;
  if (!el) return;
  if (typeof el.requestFullscreen === 'function' && document.fullscreenEnabled) {
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
      return;
    } catch {
      // Refused: the window instead.
    }
  }
  overlay.value = true;
  full.value = true;
}
function leaveFull() {
  if (overlay.value) {
    overlay.value = false;
    full.value = false;
  } else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
}
function onFullChange() {
  if (!overlay.value) full.value = !!panel.value && document.fullscreenElement === panel.value;
}
/** Esc leaves the window-filling panel; the browser does it for real full screen. */
function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !overlay.value || e.defaultPrevented) return;
  // A drawer open over the map closes first.
  if (panel.value?.querySelector('[role="dialog"]')) return;
  leaveFull();
}
onMounted(() => {
  document.addEventListener('fullscreenchange', onFullChange);
  document.addEventListener('keydown', onEscape);
});
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onFullChange);
  document.removeEventListener('keydown', onEscape);
  if (panel.value && document.fullscreenElement === panel.value)
    void document.exitFullscreen().catch(() => {});
});
watch(shown, (v) => {
  if (v !== 'map' && full.value) leaveFull();
});

const SEG = 'inline-flex min-h-9 items-center gap-1.5 rounded-[6px] px-3 max-lg:min-h-11';
</script>

<template>
  <div class="relative flex flex-col gap-6" data-testid="all-clusters">
    <div class="flex flex-wrap items-start justify-between gap-3" data-testid="ac-header">
      <div class="flex min-w-0 flex-col gap-1">
        <!-- The shell's top bar holds the page's h1 with the same words. -->
        <h2 class="text-24 font-semibold text-text max-sm:text-20" data-testid="ac-title">
          {{ $t('allClusters.title') }}
        </h2>
        <p class="text-14 text-text-muted">{{ $t('allClusters.subtitle') }}</p>
      </div>
      <!-- In the replay its pill lies over the controls, which keep their place unseen. -->
      <div class="relative flex flex-wrap items-center gap-2">
        <VitalsReplayPill
          v-if="pill && !full"
          class="absolute top-1/2 right-0 z-10 w-max max-w-[min(36rem,calc(100vw-2rem))] -translate-y-1/2 lg:max-w-[min(36rem,calc(100vw-32rem))]"
          :name="pill.name"
          :from="pill.from"
          :to="pill.to"
          @back="endStory"
        />
        <div
          v-if="shown === 'list'"
          role="group"
          :aria-label="$t('allClusters.timeRange')"
          class="flex gap-0.5 rounded-[8px] border border-border bg-surface-1 p-0.5 text-13"
          data-testid="ac-range"
        >
          <button
            v-for="r in offered"
            :key="r.seconds"
            type="button"
            :aria-pressed="range === r.seconds"
            :disabled="locked"
            :class="[
              'min-h-9 min-w-11 rounded-[6px] px-3 max-lg:min-h-11',
              range === r.seconds ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
            ]"
            @click="setRange(r.seconds)"
          >
            {{ r.label }}
          </button>
        </div>
        <div
          v-if="shown === 'map' && s?.clusters.length"
          role="group"
          :aria-label="$t('vitals.show.label')"
          :class="[
            'flex gap-0.5 rounded-[8px] border border-border bg-surface-1 p-0.5 text-13',
            pill && !full && 'invisible',
          ]"
          :inert="(pill && !full) || undefined"
          data-testid="vitals-show"
        >
          <button
            v-for="v in SHOWS"
            :key="v"
            type="button"
            :aria-pressed="show === v"
            :disabled="locked"
            :class="[
              SEG,
              show === v ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
            ]"
            :data-testid="`vitals-show-${v}`"
            @click="show = v"
          >
            {{ $t(`vitals.show.${v}`) }}
          </button>
        </div>
        <div
          role="group"
          :aria-label="$t('vitals.view.label')"
          :class="[
            'flex gap-0.5 rounded-[8px] border border-border bg-surface-1 p-0.5 text-13',
            pill && !full && 'invisible',
          ]"
          :inert="(pill && !full) || undefined"
          data-testid="vitals-view"
        >
          <button
            v-for="v in VIEWS"
            :key="v"
            type="button"
            :aria-pressed="shown === v"
            :class="[
              SEG,
              shown === v ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
            ]"
            :data-testid="`vitals-view-${v}`"
            @click="choose(v)"
          >
            <component :is="v === 'map' ? MapIcon : List" class="size-3.5" aria-hidden="true" />
            {{ $t(`vitals.view.${v}`) }}
          </button>
        </div>
      </div>
    </div>

    <ErrorState
      v-if="page.error.value && !locked"
      :inline="page.loaded.value"
      :message="$t('kube.errors.load')"
      :retrying="page.loading.value"
      @retry="page.load"
    />

    <div
      v-if="loading"
      class="flex flex-col gap-5"
      role="status"
      :aria-label="$t('common.loading')"
      data-testid="ac-skeleton"
    >
      <div class="grid gap-5 min-[1100px]:grid-cols-[1.65fr_1fr]">
        <Skeleton class="h-80 w-full rounded-[14px]" />
        <Skeleton class="h-80 w-full rounded-[14px]" />
      </div>
      <Skeleton class="h-96 w-full rounded-[14px]" />
    </div>

    <div
      v-else-if="s"
      :aria-hidden="locked ? 'true' : undefined"
      :inert="locked || undefined"
      :class="locked ? 'pointer-events-none blur-[5px] select-none opacity-55' : ''"
      data-testid="ac-content"
    >
      <!-- Down Uptime monitors (ADR-290), above either view. -->
      <UptimeDownCard v-if="!locked && s.uptime?.down.length" :down="s.uptime.down" class="mb-6" />
      <!-- Map: the cells, the card, then "Then these" and "What changed". -->
      <div v-if="shown === 'map'" class="flex flex-col gap-6" data-testid="vitals-map-view">
        <section
          ref="panel"
          :class="[
            'flex min-w-0 flex-col bg-surface-1',
            full ? 'rounded-none border-0' : 'rounded-[14px] border border-border',
            overlay && 'fixed inset-0 z-[60] overscroll-contain',
          ]"
          data-vitals-map
          :data-full="full || undefined"
          data-testid="vitals-panel"
        >
          <VitalsMap
            v-if="s.clusters.length"
            :data="s"
            :selected="thing ? null : selected"
            :chosen="chosen"
            :start="thing ? null : start"
            :everything="everything"
            :example="locked"
            :story="story.story.value ? { data: story.story.value, step: story.step.value } : null"
            :band="!locked"
            :full="full"
            @select="onSelect"
            @pick="onPick"
            @everything="show = 'everything'"
            @fullscreen="toggleFull"
          >
            <!-- In full screen the page's header is hidden: its switch is on the map. -->
            <template v-if="full" #tools>
              <VitalsReplayPill
                v-if="pill"
                class="absolute top-0 left-0 z-10 w-max max-w-[min(36rem,calc(100vw-2rem))] shadow-md"
                :name="pill.name"
                :from="pill.from"
                :to="pill.to"
                @back="endStory"
              />
              <div
                role="group"
                :aria-label="$t('vitals.show.label')"
                :class="[
                  'flex gap-0.5 rounded-[10px] border border-border bg-surface-2 p-1 text-13 shadow-md',
                  pill && 'invisible',
                ]"
                :inert="pill ? true : undefined"
              >
                <button
                  v-for="v in SHOWS"
                  :key="v"
                  type="button"
                  :aria-pressed="show === v"
                  :class="[
                    SEG,
                    show === v ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
                  ]"
                  :data-testid="`vitals-full-show-${v}`"
                  @click="show = v"
                >
                  {{ $t(`vitals.show.${v}`) }}
                </button>
              </div>
            </template>
            <template v-if="story.story.value" #replay="{ folded }">
              <VitalsStoryBox
                :class="folded ? 'w-full' : 'flex-[1_1_560px]'"
                :story="story.story.value"
                :step="story.step.value"
                :playing="story.playing.value"
                :clock="clock"
                @toggle="story.toggle"
                @prev="story.prev"
                @next="story.next"
                @go="story.go"
              />
              <VitalsStoryReached
                :story="story.story.value"
                :step="story.step.value"
                :clock="clock"
                :folded="folded"
              />
            </template>
            <template v-if="thing" #card>
              <VitalsThingCard :subject="thing" :idle="thingIdle" @back="back" />
            </template>
            <template v-else-if="problem" #card>
              <VitalsCard
                :problem="problem"
                :first="isFirst"
                :detail="detail"
                :age="age"
                @open="openSelected"
              >
                <template v-if="(!locked && storyId(problem)) || s.problems.length > 1" #actions>
                  <button
                    v-if="!locked && storyId(problem)"
                    type="button"
                    class="inline-flex min-h-9 items-center gap-2 rounded-control border border-border-strong bg-surface-2 px-3.5 text-14 font-medium text-text hover:border-text-subtle max-lg:min-h-11"
                    :aria-busy="!!story.loading.value || undefined"
                    :disabled="!!story.loading.value"
                    data-testid="vitals-card-spread"
                    @click="spread"
                  >
                    <RotateCcw class="size-4" aria-hidden="true" />{{ $t('vitals.story.spread') }}
                  </button>
                  <button
                    v-if="s.problems.length > 1"
                    type="button"
                    class="inline-flex min-h-9 items-center gap-2 rounded-control border border-border px-4 text-14 text-text hover:bg-surface-2 max-lg:min-h-11"
                    data-testid="vitals-card-next"
                    @click="nextProblem"
                  >
                    <ArrowRight class="size-4" aria-hidden="true" />{{ $t('vitals.card.next') }}
                  </button>
                  <p
                    v-if="story.error.value"
                    role="alert"
                    class="basis-full text-13 text-critical-text"
                    data-testid="vitals-card-spread-error"
                  >
                    {{ $t(`vitals.story.${story.error.value}`) }}
                  </p>
                </template>
              </VitalsCard>
            </template>
            <template v-else-if="!s.problems.length" #card>
              <VitalsAllClear
                :things="things"
                :places="$t('vitals.root.places', { n: s.clusters.length }, s.clusters.length)"
                :everything="everything"
                @everything="show = 'everything'"
              />
            </template>
          </VitalsMap>
          <!-- Nothing connected yet (a new organization): nothing to draw, a way to add one.
               An organization that watches addresses only (ADR-290) is told why to add one. -->
          <div v-else class="flex flex-col items-start gap-3 px-5 py-10" data-testid="vitals-empty">
            <h4 class="text-16 font-semibold text-text">
              {{ s.uptime?.monitors ? $t('vitals.empty.watchingTitle') : $t('vitals.empty.title') }}
            </h4>
            <p class="max-w-[560px] text-14 text-text-muted">
              {{ s.uptime?.monitors ? $t('vitals.empty.watchingBody') : $t('vitals.empty.body') }}
            </p>
            <RouterLink
              :to="
                auth.isCloud ? { path: '/onboarding', query: { kind: 'kubernetes' } } : '/settings'
              "
              class="inline-flex min-h-11 items-center gap-2 rounded-control bg-text px-4 text-14 font-semibold text-bg hover:opacity-90"
              data-testid="vitals-empty-add"
            >
              <Plus class="size-4" aria-hidden="true" />{{ $t('nav.addCluster') }}
            </RouterLink>
          </div>
        </section>
        <AllClustersBoard ref="board" :data="s" :range="range" :example="locked" part="follow" />
      </div>

      <!-- List: the page as it was. -->
      <AllClustersBoard v-else :data="s" :range="range" :example="locked" />
    </div>

    <!-- Cloud Free and Community: the card over the example. -->
    <div
      v-if="locked"
      class="absolute inset-x-0 top-[140px] flex justify-center px-5 max-sm:top-24 max-sm:px-0"
    >
      <LicenseEnded
        v-if="store.access === 'ended'"
        :feature="$t('nav.allClusters')"
        class="w-full"
      />
      <AllClustersUpgrade v-else :access="lockedAccess" />
    </div>
  </div>
</template>
