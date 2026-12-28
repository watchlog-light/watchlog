<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { SecurityAnswer, SecurityVisits } from '@watchlog/api-types';
import type { SecurityArea } from '@watchlog/security-words';
import { ChevronDown, Hourglass, Shield } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import AgentUpdateDialog from '@/components/agents/AgentUpdateDialog.vue';
import SecurityHours from '@/components/security/SecurityHours.vue';
import SecurityLanes from '@/components/security/SecurityLanes.vue';
import SecurityRow from '@/components/security/SecurityRow.vue';
import SecurityVisitors from '@/components/security/SecurityVisitors.vue';
import { AREA_ICON } from '@/components/security/securityIcons';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { useMotion, type Motion } from '@/composables/useMotion';
import { usePolling } from '@/composables/usePolling';
import { LINKS } from '@/lib/links';
import {
  couldLook,
  dotsOf,
  headline,
  laneView,
  momentWords,
  restOf,
  rowsFor,
  speaker,
  tilesOf,
  unseenOf,
  visitsOf,
  WINDOW_S,
  type Mood,
  type Visit,
} from '@/lib/security';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';

// Security (SPEC §4.20): what stands open on a cluster or a fleet, who comes by, and how to
// close it. It only says what an agent saw; where one couldn't look, that is a row of its own
// and never "All fine". In 1.32.0 it doesn't look for break-ins, and says so on top.
const { t } = useI18n();
const clusters = useClustersStore();
const root = ref<Element | null>(null);

const page = useLoader(async () => {
  let cluster = await clusters.ensure();
  if (!cluster) return null;
  const { id } = cluster;
  const answer = await api<SecurityAnswer>(`/security?cluster=${id}`);
  // The list may be from before its first agent came.
  if (!answer.machines.length && !cluster.firstSeenAt)
    cluster = (await clusters.load()).find((c) => c.id === id) ?? cluster;
  return { cluster, answer };
});
const cluster = computed(() => page.data.value?.cluster ?? null);
const answer = computed(() => page.data.value?.answer ?? null);

/** No agent ever reported: there is nothing to look at yet, and nothing wrong. */
const waiting = computed(
  () => !!answer.value && !answer.value.machines.length && !cluster.value?.firstSeenAt,
);
const auth = useAuthStore();

const now = ref(Date.now());
const s = computed(() => speaker((key, values, n) => t(key, values, n), now.value));
const rows = computed(() => (answer.value ? rowsFor(answer.value) : []));
const top = computed(() => (answer.value ? headline(s.value, answer.value, rows.value) : null));
const looked = computed(() => !!answer.value && couldLook(answer.value));
const visits = shallowRef<SecurityVisits | null>(null);
const lanes = computed(() => {
  const a = answer.value;
  const came = new Set((visits.value?.lanes ?? []).filter((v) => v.public).map((v) => v.id));
  return a ? a.lanes.map((l) => laneView(s.value, l, a, came)) : [];
});

// ---- who comes: a separate answer, asked as often as its window is long ----

const feed = shallowRef<Visit[]>([]);
const round = ref(0);
const paused = ref(false);
/** The rows beside the lanes: what the last answers saw, the newest on top. */
const MOST_ROWS = 5;

async function loadVisits() {
  const a = answer.value;
  const c = cluster.value;
  if (!a || !c || paused.value) return;
  const v = await api<SecurityVisits>(`/security/visits?cluster=${c.id}`);
  // Another cluster was picked, or the page was paused, while this was on its way.
  if (cluster.value?.id !== c.id || paused.value) return;
  const at = Date.now();
  now.value = at;
  visits.value = v;
  round.value++;
  feed.value = [...visitsOf(s.value, a, v, at), ...feed.value].slice(0, MOST_ROWS);
}
const dots = computed(() =>
  Object.fromEntries((visits.value?.lanes ?? []).map((v) => [v.id, dotsOf(v, round.value)])),
);
const counts = computed(() => !!answer.value?.machines.some((m) => m.counts));
const hours = computed(() => visits.value?.hours ?? []);
const seen = useMotion(root);
const motion = computed<Motion>(() =>
  seen.value === 'off' ? 'off' : paused.value ? 'paused' : seen.value,
);

// ---- what we check ----

const area = ref<SecurityArea | null>(null);
const openRow = ref<string | null>(null);
const updating = ref(false);
const tiles = computed(() => (answer.value ? tilesOf(s.value, answer.value, rows.value) : []));
const shown = computed(() => rows.value.filter((r) => !area.value || r.area === area.value));
const unseen = computed(() => (answer.value ? unseenOf(s.value, answer.value, area.value) : []));
const rest = computed(() => (answer.value ? restOf(s.value, answer.value, area.value) : null));
/** Every machine's agent is too old: the button is on top then. */
const allOld = computed(
  () => !looked.value && !!answer.value?.machines.some((m) => m.blind === 'old-agent'),
);
function pick(a: SecurityArea) {
  area.value = area.value === a ? null : a;
  openRow.value = null;
}

const DOT: Record<Mood, string> = {
  warn: 'bg-page-amber text-page-amber',
  ok: 'bg-page-green text-page-green',
  calm: 'bg-page-muted text-page-muted',
};
const INK: Record<Mood, string> = {
  warn: 'text-page-amber-text',
  ok: 'text-page-green-text',
  calm: 'text-page-muted',
};
const TILE: Record<Mood, string> = {
  warn: 'bg-sec-amber-tile',
  ok: 'bg-page-panel shadow-page-panel',
  calm: 'bg-page-panel shadow-page-panel',
};

/** The visits' own errors don't matter here: the page stands without its dots. */
const refreshVisits = () => loadVisits().catch(() => undefined);
async function load() {
  await page.load();
  now.value = Date.now();
}
const poll = usePolling(async () => {
  await load();
  await refreshVisits();
}, WINDOW_S * 1000);

watch(
  () => clusters.selectedId,
  async (_, before) => {
    if (!before) return; // the first selection: the page is loading it already
    visits.value = null;
    feed.value = [];
    area.value = null;
    openRow.value = null;
    await load();
    await refreshVisits();
  },
);
watch(paused, (p) => {
  if (!p) void refreshVisits();
});
let ticking: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  poll.start();
  ticking = setInterval(() => {
    if (!paused.value) now.value = Date.now();
  }, 5000);
  await load();
  await refreshVisits();
});
onBeforeUnmount(() => clearInterval(ticking));
</script>

<template>
  <div
    ref="root"
    class="mx-auto flex w-full max-w-[1192px] flex-col text-page-text"
    data-testid="security-page"
  >
    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :class="page.loaded.value ? 'mb-4' : ''"
      :message="$t('security.error')"
      :retrying="page.loading.value"
      @retry="load"
    />
    <div
      v-if="page.skeleton.value"
      class="flex flex-col gap-10"
      role="status"
      :aria-label="$t('common.loading')"
      data-testid="security-skeleton"
    >
      <Skeleton shape="rect" class="h-[640px] w-full rounded-[28px]" />
      <div class="grid grid-cols-[repeat(auto-fit,minmax(148px,1fr))] gap-2.5">
        <Skeleton v-for="i in 3" :key="i" shape="rect" class="h-[126px] rounded-[22px]" />
      </div>
    </div>
    <EmptyState
      v-else-if="page.loaded.value && !cluster"
      :icon="Shield"
      :title="$t('security.empty.title')"
      :description="$t('security.empty.description')"
      :action-label="$t('empty.connectCluster')"
      action-to="/settings"
    />

    <EmptyState
      v-else-if="waiting && cluster"
      :icon="Hourglass"
      :title="$t(cluster.kind === 'server' ? 'kube.waiting.server.title' : 'kube.waiting.title')"
      :description="
        $t(
          cluster.kind === 'server'
            ? 'kube.waiting.server.description'
            : 'kube.waiting.description',
        )
      "
      :action-label="$t('kube.waiting.action')"
      :action-to="
        auth.isCloud ? `/onboarding?id=${cluster.id}` : `/settings/clusters/${cluster.id}`
      "
      data-testid="security-waiting"
    />

    <template v-else-if="answer && top && cluster">
      <section
        class="overflow-hidden rounded-[28px] bg-page-panel shadow-page-panel"
        :aria-label="top.title"
      >
        <div
          class="flex flex-wrap items-center gap-x-6 gap-y-3.5 px-8 pt-7 pb-4.5 max-md:gap-x-4 max-md:px-4.5 max-md:pt-5.5"
          data-testid="security-top"
          :data-mood="top.mood"
        >
          <span
            :class="['beat size-4 flex-none rounded-full', DOT[top.mood]]"
            :data-motion="motion"
            aria-hidden="true"
          />
          <div class="min-w-0 flex-[1_1_300px]">
            <h2
              class="text-[34px] leading-[1.12] font-[750] tracking-[-0.035em] max-md:text-[27px]"
              data-testid="security-headline"
            >
              {{ top.title }}
            </h2>
            <p class="mt-1 text-[17px] leading-normal text-page-muted">{{ top.line }}</p>
          </div>
          <button
            v-if="allOld"
            type="button"
            class="min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
            data-testid="security-update-top"
            @click="updating = true"
          >
            {{ $t('security.update') }}
          </button>
        </div>
        <template v-if="looked">
          <div class="flex flex-wrap items-stretch gap-5 px-5 pb-2 max-md:px-2.5">
            <SecurityLanes
              class="flex-[1_1_600px] max-md:flex-[1_1_100%] max-md:px-2"
              :lanes="lanes"
              :dots="dots"
              :motion="motion"
            />
            <SecurityVisitors
              v-if="lanes.length"
              :visits="feed"
              :counts="counts"
              :paused="paused"
              :now="now"
              @toggle="paused = !paused"
            />
          </div>
          <SecurityHours v-if="counts && hours.length" :hours="hours" :now="now" />
        </template>
      </section>

      <section v-if="looked && rest" class="mt-10" :aria-label="$t('security.checks.title')">
        <h2 class="text-26 leading-tight font-[730] tracking-[-0.03em]">
          {{ $t('security.checks.title') }}
        </h2>
        <div
          class="mt-4 grid grid-cols-[repeat(auto-fit,minmax(148px,1fr))] gap-2.5 max-md:grid-cols-2"
          role="group"
          :aria-label="$t('security.checks.title')"
        >
          <button
            v-for="x in tiles"
            :key="x.area"
            type="button"
            :class="[
              'tile flex min-h-[126px] flex-col items-start rounded-[22px] p-4.5 text-left focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text',
              TILE[x.mood],
              area === x.area && 'outline-2 outline-page-text',
            ]"
            :aria-pressed="area === x.area ? 'true' : 'false'"
            :data-area="x.area"
            :data-mood="x.mood"
            data-testid="security-tile"
            @click="pick(x.area)"
          >
            <component
              :is="AREA_ICON[x.area]"
              :class="['size-7.5', INK[x.mood]]"
              :stroke-width="1.8"
              aria-hidden="true"
            />
            <b class="mt-auto pt-3 text-16 leading-snug font-[680]">{{ x.name }}</b>
            <span :class="['text-[15px] leading-snug font-[550]', INK[x.mood]]">{{ x.say }}</span>
          </button>
        </div>

        <div
          class="mt-3 rounded-[24px] bg-page-panel px-7 py-1.5 shadow-page-panel max-md:px-4.5"
          data-testid="security-list"
        >
          <ul v-if="shown.length">
            <SecurityRow
              v-for="r in shown"
              :key="r.id"
              :row="r"
              :s="s"
              :open="openRow === r.id"
              @toggle="openRow = openRow === r.id ? null : r.id"
            />
          </ul>
          <ul v-if="unseen.length" :class="shown.length ? 'border-t border-page-hairline' : ''">
            <li
              v-for="u in unseen"
              :key="u.id"
              class="flex flex-wrap items-center gap-x-4.5 gap-y-2.5 border-t border-page-hairline py-4 first:border-t-0"
              data-testid="security-unseen"
            >
              <span
                class="size-3 flex-none rounded-full border-2 border-page-muted"
                aria-hidden="true"
              />
              <div class="min-w-0 flex-[1_1_320px]">
                <h3 class="text-[18px] leading-snug font-[680] tracking-[-0.015em]">
                  {{ u.title }}
                </h3>
                <p class="text-16 leading-normal [overflow-wrap:anywhere] text-page-muted">
                  {{ u.line }}
                </p>
                <details v-if="u.checks.length > 3 && !u.whole" class="group">
                  <summary
                    class="inline-flex min-h-11 cursor-pointer items-center text-[15px] font-semibold text-page-body hover:underline"
                  >
                    {{ $t('security.unseen.which') }}
                  </summary>
                  <ul class="list-disc pb-1 pl-5 text-[15px] leading-relaxed text-page-muted">
                    <li v-for="c in u.checks" :key="c">{{ c }}</li>
                  </ul>
                </details>
              </div>
              <button
                v-if="u.why === 'old-agent'"
                type="button"
                class="min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
                data-testid="security-update"
                @click="updating = true"
              >
                {{ $t('security.update') }}
              </button>
            </li>
          </ul>
          <details
            v-if="rest.list.length"
            :open="!shown.length && !unseen.length"
            :class="shown.length || unseen.length ? 'border-t border-page-hairline' : ''"
            class="group"
            data-testid="security-rest"
          >
            <summary
              class="flex min-h-14 cursor-pointer items-center gap-4.5 text-16 font-semibold text-page-green-text"
            >
              <span class="size-3 flex-none rounded-full bg-page-green" aria-hidden="true" />
              <span>
                {{
                  [
                    ...(rest.fine
                      ? [
                          s.page(shown.length || unseen.length ? 'rest.fine' : 'rest.all', {
                            n: rest.fine,
                          }),
                        ]
                      : []),
                    ...(rest.learning ? [s.page('rest.learning', { n: rest.learning })] : []),
                  ].join(', ')
                }}
              </span>
              <ChevronDown
                class="ml-auto size-5 flex-none text-page-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
                aria-hidden="true"
              />
            </summary>
            <ul class="pb-4 pl-7.5 max-md:pl-0">
              <li
                v-for="c in rest.list"
                :key="c.code"
                class="flex flex-wrap justify-between gap-x-4 border-t border-page-hairline py-2 text-[15px]"
              >
                <span class="text-page-text">{{ c.name }}</span>
                <span class="text-page-muted">{{ c.state }}</span>
              </li>
            </ul>
          </details>
        </div>
      </section>

      <p class="mt-4 flex flex-wrap items-center gap-x-4 px-1 text-14 text-page-muted">
        <span v-if="answer.lookedAt">{{
          $t('security.looked', { time: momentWords(answer.lookedAt, now) })
        }}</span>
        <a
          :href="LINKS.securityChecks"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-11 items-center font-semibold text-page-body hover:underline"
          >{{ $t('security.docs') }} →</a
        >
      </p>
      <AgentUpdateDialog v-if="updating" v-model:open="updating" :cluster-id="cluster.id" />
    </template>
  </div>
</template>

<style scoped>
.beat {
  animation: beat 1.8s infinite;
}
.beat[data-motion='paused'] {
  animation-play-state: paused;
}
.beat[data-motion='off'] {
  animation: none;
}
@keyframes beat {
  0% {
    box-shadow: 0 0 0 0 color-mix(in srgb, currentColor 45%, transparent);
  }
  100% {
    box-shadow: 0 0 0 14px transparent;
  }
}
.tile {
  transition: transform 0.18s ease;
}
.tile:hover {
  transform: translateY(-3px);
}
@media (prefers-reduced-motion: reduce) {
  .tile {
    transition: none;
  }
  .tile:hover {
    transform: none;
  }
}
</style>
