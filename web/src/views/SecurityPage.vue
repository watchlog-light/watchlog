<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type {
  SecurityAnswer,
  SecurityIncident,
  SecurityTries,
  SecurityVisits,
} from '@watchlog/api-types';
import { couldLook, type SecurityArea, type StoryStep } from '@watchlog/security-words';
import { ChevronDown, Hourglass, Shield } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '@/api/client';
import AgentUpdateDialog from '@/components/agents/AgentUpdateDialog.vue';
import SecurityFeed from '@/components/security/SecurityFeed.vue';
import SecurityHours from '@/components/security/SecurityHours.vue';
import SecurityLanes from '@/components/security/SecurityLanes.vue';
import SecurityOurs from '@/components/security/SecurityOurs.vue';
import SecurityPast from '@/components/security/SecurityPast.vue';
import SecurityRow from '@/components/security/SecurityRow.vue';
import SecurityAttack from '@/components/security/attack/SecurityAttack.vue';
import { AREA_ICON } from '@/components/security/securityIcons';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { useMotion, type Motion } from '@/composables/useMotion';
import { usePolling } from '@/composables/usePolling';
import { usePro } from '@/composables/usePro';
import { LINKS } from '@/lib/links';
import {
  answersOf,
  dotsOf,
  headline,
  laneView,
  momentWords,
  restOf,
  rowsFor,
  speaker,
  stillOf,
  tilesOf,
  unbroken,
  tooOld,
  triedOf,
  triedTitle,
  unseenOf,
  visitsOf,
  WINDOW_S,
  type AnswerHow,
  type Mood,
  type Row,
  type Visit,
} from '@/lib/security';
import { useAttackStore } from '@/stores/attack';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useToastStore } from '@/stores/toast';

// Security (SPEC §4.20): whether somebody is inside a cluster or a fleet, what stands open there,
// who came by or was turned away, what changed, and what helps. It only says what an agent saw;
// where one couldn't look, that is a row of its own and never "All fine", and then the page
// doesn't say that nobody got in. While an attack is on, it is the page (ADR-357).
const { t } = useI18n();
const clusters = useClustersStore();
const root = ref<Element | null>(null);

const page = useLoader(async () => {
  let cluster = await clusters.ensure();
  if (!cluster) return null;
  const { id } = cluster;
  const [answer, tried] = await Promise.all([
    api<SecurityAnswer>(`/security?cluster=${id}`),
    // The page stands without them.
    api<SecurityTries>(`/security/tries?cluster=${id}`).catch(() => null),
  ]);
  // The list may be from before its first agent came.
  if (!answer.machines.length && !cluster.firstSeenAt)
    cluster = (await clusters.load()).find((c) => c.id === id) ?? cluster;
  return { cluster, answer, tried };
});
const cluster = computed(() => page.data.value?.cluster ?? null);
const answer = computed(() => page.data.value?.answer ?? null);
/** When what is shown was loaded, while a later try failed: then nothing here is green for sure. */
const loadedAt = ref(0);
watch(page.data, () => (loadedAt.value = Date.now()));
const stale = computed(() => !!page.error.value && page.loaded.value);
const calm = (mood: Mood): Mood => (stale.value && mood === 'ok' ? 'calm' : mood);

/** No agent ever reported: there is nothing to look at yet, and nothing wrong. */
const waiting = computed(
  () => !!answer.value && !answer.value.machines.length && !cluster.value?.firstSeenAt,
);
const auth = useAuthStore();

const now = ref(Date.now());
const s = computed(() => speaker((key, values, n) => t(key, values, n), now.value));
const rows = computed(() => (answer.value ? rowsFor(answer.value) : []));
/** Who was turned away at SSH; it stands still while the page is paused. */
const tries = shallowRef<SecurityTries | null>(null);
/** One sentence on top; while an attack is on, the attack stands there instead. */
const top = computed(() => {
  if (!answer.value || answer.value.incident) return null;
  const its = headline(s.value, answer.value, rows.value, tries.value);
  return { ...its, mood: calm(its.mood) };
});
const headlineAt = ref<HTMLElement | null>(null);
const looked = computed(() => !!answer.value && couldLook(answer.value));
const visits = shallowRef<SecurityVisits | null>(null);
const lanes = computed(() => {
  const a = answer.value;
  const came = new Set((visits.value?.lanes ?? []).filter((v) => v.public).map((v) => v.id));
  return a ? a.lanes.map((l) => laneView(s.value, l, a, came, tries.value)) : [];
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
/** Where somebody was turned away since yesterday, that is what counts; else who came by. */
const guessed = computed(() => (tries.value?.total ? tries.value : null));
const beside = computed(() =>
  guessed.value
    ? {
        title: triedTitle(s.value, guessed.value, now.value),
        rows: triedOf(s.value, guessed.value, MOST_ROWS),
        empty: '',
        foot: t('security.tries.foot'),
        live: true,
      }
    : {
        title: t('security.visitors.title'),
        rows: counts.value ? feed.value : [],
        empty: t(counts.value ? 'security.visitors.quiet' : 'security.visitors.blind'),
        foot: t('security.visitors.foot'),
        live: counts.value,
      },
);
const hours = computed(() =>
  guessed.value
    ? { of: 'tries' as const, hours: guessed.value.hours }
    : { of: 'visits' as const, hours: counts.value ? (visits.value?.hours ?? []) : [] },
);
const seen = useMotion(root);
const motion = computed<Motion>(() =>
  seen.value === 'off' ? 'off' : paused.value ? 'paused' : seen.value,
);

// ---- what we check ----

const area = ref<SecurityArea | null>(null);
const openRow = ref<string | null>(null);
const updating = ref(false);
const tiles = computed(() =>
  answer.value
    ? tilesOf(s.value, answer.value, rows.value).map((x) => ({ ...x, mood: calm(x.mood) }))
    : [],
);
const shown = computed(() => rows.value.filter((r) => !area.value || r.area === area.value));
const unseen = computed(() => (answer.value ? unseenOf(s.value, answer.value, area.value) : []));
const rest = computed(() =>
  answer.value ? restOf(s.value, answer.value, area.value, tries.value) : null,
);
/** The agents are too old to look for a break-in: the button is on top then. */
const allOld = computed(() => !!answer.value && tooOld(answer.value));
function pick(a: SecurityArea) {
  area.value = area.value === a ? null : a;
  openRow.value = null;
}
/** From the sentence on top to its row, opened. */
async function show(id: string) {
  area.value = null;
  openRow.value = id;
  await nextTick();
  const row = [...(root.value?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find(
    (el) => el.dataset.row === id,
  );
  row?.querySelector<HTMLElement>('[data-testid="security-fix"]')?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: 'start', behavior: motion.value === 'off' ? 'auto' : 'smooth' });
}

// ---- an attack (ADR-357) ----

type Attacked = SecurityAnswer & { incident: SecurityIncident };
const attacked = computed(() => (answer.value?.incident ? (answer.value as Attacked) : null));
const attackCard = ref<InstanceType<typeof SecurityAttack> | null>(null);
/** A part of the attack in the picked area that was stopped: it has no row of its own. */
const still = computed(() => {
  const its = answer.value && area.value ? stillOf(answer.value).get(area.value) : undefined;
  return its ?? null;
});
const menu = useAttackStore();
// While an attack is on, its card sets the menu's number.
watch(answer, (a) => {
  if (a && !a.incident && cluster.value) menu.set(cluster.value.id, 0);
});
watch(attacked, (its, before) => {
  if (its && !before) {
    paused.value = false;
    openRow.value = null;
  }
});
const { part, on: pro, known } = usePro();
const past = computed(() => part('security-past'));

async function markStep(step: string, done: boolean) {
  await change('/security/incident/steps', { step, done }, 'attack.toast.step');
}
async function itWasUs() {
  const id = cluster.value?.id;
  const got = await change('/security/incident/ours', {});
  if (!got) return;
  said('attack.toast.ours', got.ids, id);
  // The whole card is gone with its button.
  await nextTick();
  headlineAt.value?.focus({ preventScroll: true });
}
/** "Yes, it's ours" of one step: what it is about leaves the attack. */
async function stepIsOurs(step: StoryStep) {
  const id = cluster.value?.id;
  const its = new Set(step.items);
  const findings = attacked.value?.incident.items.flatMap((i) =>
    i.finding && its.has(i.id) ? [i.finding] : [],
  );
  if (!findings?.length) return;
  const got = await change('/security/ours', { findings, how: 'ours' }, 'attack.toast.step');
  if (got) said('answers.toast.ours', got.ids, id);
}

// ---- "Yes, it's ours" (ADR-352) ----

const toast = useToastStore();
const list = ref<HTMLElement | null>(null);
/** One answer at a time: the list is another one after it. */
const busy = ref(false);

/** `refused`: what a 409 means; without another word there is no room for more answers. */
async function change(
  path: string,
  body: Record<string, unknown>,
  refused = 'answers.full',
  id = cluster.value?.id,
): Promise<{ ids: string[] } | null> {
  if (!id || busy.value) return null;
  busy.value = true;
  try {
    const got = await api<{ ids: string[] } | undefined>(path, {
      method: 'POST',
      body: { cluster: id, ...body },
    });
    await load();
    return got ?? { ids: [] };
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    const gone = status === 404 && path.startsWith('/security/incident');
    const why = status === 409 ? refused : gone ? 'attack.toast.gone' : 'answers.failed';
    toast.show(t(`security.${why}`), 'warning');
    // Somebody else may have answered first, or the finding ended.
    await load();
    return null;
  } finally {
    busy.value = false;
  }
}
async function say(findings: Row['findings'], how: AnswerHow) {
  const kind = how === 'done' ? how : answersOf(findings)?.kind;
  const ids = (findings as SecurityAnswer['findings']).map((f) => f.id);
  const id = cluster.value?.id;
  const got = await change('/security/ours', { findings: ids, how });
  if (!got || !kind) return;
  openRow.value = null;
  // The button that was pressed is gone with its row.
  list.value?.focus({ preventScroll: true });
  said(`answers.toast.${kind}`, got.ids, id);
}
/** The note stays while another cluster is picked: Undo is for the one it was said of. */
const said = (key: string, ids: string[], of: string | undefined) =>
  toast.show(t(`security.${key}`), 'info', {
    label: t('security.answers.undo'),
    run: () => takeBack(ids, of),
  });
async function takeBack(ids: string[], of = cluster.value?.id) {
  if (await change('/security/ours/undo', { ids }, undefined, of))
    toast.show(t('security.answers.undone'));
}

const DOT: Record<Mood, string> = {
  bad: 'bg-page-red text-page-red',
  warn: 'bg-page-amber text-page-amber',
  ok: 'bg-page-green text-page-green',
  calm: 'bg-page-muted text-page-muted',
};
const INK: Record<Mood, string> = {
  bad: 'text-page-red-text',
  warn: 'text-page-amber-text',
  ok: 'text-page-green-text',
  calm: 'text-page-muted',
};
const TILE: Record<Mood, string> = {
  bad: 'bg-sec-red-tile',
  warn: 'bg-sec-amber-tile',
  ok: 'bg-page-panel shadow-page-panel',
  calm: 'bg-page-panel shadow-page-panel',
};

/** The visits' own errors don't matter here: the page stands without its dots. */
const refreshVisits = () => loadVisits().catch(() => undefined);
async function load() {
  await page.load();
  if (paused.value) return;
  tries.value = page.data.value?.tried ?? null;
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
    // What stands here is another cluster's: the skeleton, and an error if this one can't be had.
    page.data.value = undefined;
    page.loaded.value = false;
    page.error.value = undefined;
    paused.value = false;
    updating.value = false;
    visits.value = null;
    tries.value = null;
    feed.value = [];
    area.value = null;
    openRow.value = null;
    await load();
    await refreshVisits();
  },
);
watch(paused, (p) => {
  if (!p) void load().then(refreshVisits);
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
      :message="
        stale
          ? $t('security.stale', { time: momentWords(new Date(loadedAt).toISOString(), now) })
          : $t('security.error')
      "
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

    <template v-else-if="answer && cluster">
      <SecurityAttack
        v-if="attacked"
        ref="attackCard"
        :key="attacked.incident.id"
        :cluster="cluster"
        :answer="attacked"
        :s="s"
        :now="now"
        :motion="motion"
        :can="auth.canManage"
        :busy="busy"
        :stale="stale"
        :refresh="load"
        @mark="markStep"
        @mine="stepIsOurs"
        @ours="itWasUs"
      />
      <section
        v-else-if="top"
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
              ref="headlineAt"
              tabindex="-1"
              class="text-[34px] leading-[1.12] font-[750] tracking-[-0.035em] text-balance outline-none max-md:text-[27px]"
              data-testid="security-headline"
            >
              {{ top.title }}
            </h2>
            <p
              class="mt-1 text-[17px] leading-normal [overflow-wrap:anywhere] text-page-muted"
              data-testid="security-line"
            >
              {{ top.line }}
            </p>
            <p
              v-if="top.note"
              class="mt-0.5 text-[15px] leading-normal [overflow-wrap:anywhere] text-page-muted"
              data-testid="security-note"
            >
              {{ top.note }}
            </p>
          </div>
          <button
            v-if="top.row"
            type="button"
            class="min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
            data-testid="security-go"
            @click="show(top.row)"
          >
            {{ $t('security.top.do') }}
          </button>
          <button
            v-else-if="allOld"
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
            <SecurityFeed
              v-if="lanes.length || guessed"
              v-bind="beside"
              :paused="paused"
              :now="now"
              @toggle="paused = !paused"
            />
          </div>
          <SecurityHours v-if="hours.hours.length" v-bind="hours" :now="now" />
        </template>
      </section>

      <section
        v-if="looked && rest"
        class="@container mt-10"
        :aria-label="$t('security.checks.title')"
      >
        <h2 class="text-26 leading-tight font-[730] tracking-[-0.03em]">
          {{ $t('security.checks.title') }}
        </h2>
        <div
          class="mt-4 grid grid-cols-2 gap-2.5 @min-[620px]:grid-cols-4 @min-[1090px]:grid-cols-7"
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
            <b
              class="mt-auto pt-3 text-16 leading-snug font-[680] tracking-[-0.02em] @min-[320px]:whitespace-nowrap"
              >{{ x.name }}</b
            >
            <span :class="['text-[15px] leading-snug font-[550]', INK[x.mood]]">{{
              unbroken(x.say)
            }}</span>
          </button>
        </div>

        <!-- While an attack is on, the findings of an area come when it is asked for. -->
        <div
          v-if="!attacked || area"
          ref="list"
          tabindex="-1"
          class="mt-3 rounded-[24px] bg-page-panel px-7 py-1.5 shadow-page-panel outline-none max-md:px-4.5"
          data-testid="security-list"
        >
          <ul v-if="shown.length">
            <SecurityRow
              v-for="r in shown"
              :key="r.id"
              :row="r"
              :s="s"
              :open="openRow === r.id"
              :can="auth.canManage"
              :busy="busy"
              @toggle="openRow = openRow === r.id ? null : r.id"
              @answer="say"
              @show="attackCard?.show($event)"
            />
          </ul>
          <div
            v-if="still"
            :class="[
              'flex flex-wrap items-center gap-x-4.5 gap-y-2.5 py-4',
              shown.length ? 'border-t border-page-hairline' : '',
            ]"
            data-testid="security-still"
          >
            <span class="size-3 flex-none rounded-full bg-page-blue" aria-hidden="true" />
            <p class="min-w-0 flex-[1_1_320px] text-[18px] leading-snug font-[680]">
              {{ $t('security.attack.still') }}
            </p>
            <button
              type="button"
              class="min-h-11.5 rounded-full bg-page-pill px-5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
              @click="attackCard?.show(still)"
            >
              {{ $t('security.attack.show') }}
            </button>
          </div>
          <ul
            v-if="unseen.length"
            :class="shown.length || still ? 'border-t border-page-hairline' : ''"
          >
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
            :open="!!area && !shown.length && !unseen.length && !still"
            :class="shown.length || unseen.length || still ? 'border-t border-page-hairline' : ''"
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
                          s.page(
                            shown.length || unseen.length || still ? 'rest.fine' : 'rest.all',
                            {
                              n: rest.fine,
                            },
                          ),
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
          <SecurityOurs
            v-if="answer.ours && (!area || attacked)"
            :class="
              shown.length || unseen.length || rest.list.length
                ? 'border-t border-page-hairline'
                : ''
            "
            :cluster-id="cluster.id"
            :answer="answer"
            :s="s"
            :now="now"
            :can="auth.canManage"
            :busy="busy"
            @undo="takeBack($event)"
          />
        </div>
      </section>

      <template v-if="answer.past">
        <component
          :is="past"
          v-if="past"
          :cluster="cluster"
          :side="answer.side"
          :count="answer.past"
          :s="s"
          :now="now"
        />
        <SecurityPast v-else-if="known && !pro" :count="answer.past" :more="!!attacked" />
      </template>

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
