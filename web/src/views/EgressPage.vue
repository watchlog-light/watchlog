<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { EgressMap, EgressPlaceDays, EgressQuestion } from '@watchlog/api-types';
import { Globe } from '@lucide/vue';
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import EgressAddresses from '@/components/egress/EgressAddresses.vue';
import EgressScene from '@/components/egress/EgressScene.vue';
import EgressSide from '@/components/egress/EgressSide.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import type { CardSize } from '@/composables/useCardSize';
import { useLoader } from '@/composables/useLoader';
import { useMotion } from '@/composables/useMotion';
import { usePolling } from '@/composables/usePolling';
import { useWidth } from '@/composables/useWidth';
import { sourceLink } from '@/lib/egress';
import {
  appName,
  barsOf,
  firstQuestion,
  headingOf,
  imageShort,
  listed,
  MAP_RANGES,
  nothingOf,
  panelOf,
  placeName,
  samePick,
  sceneOf,
  sentencesOf,
  type Act,
  type MapRange,
  type Pressed,
  type Speaker,
} from '@/lib/egressMap';
import { LINKS } from '@/lib/links';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useEgressStore } from '@/stores/egress';
import { useToastStore } from '@/stores/toast';

// Egress (ADR-367, SPEC §4.14): who of a cluster or a fleet talks to which place outside, as names
// a person knows, and the new places as questions. One card: the heading is the answer, the map, a
// box beside it for the first question or what is pressed, and under it every address, one by one.
// What is pressed, the range and the list's filters stand in the page's address, so that an alert,
// a container or a workload can link to its own part.
const REFRESH_MS = 60_000;
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const clusters = useClustersStore();
const egress = useEgressStore();
const toast = useToastStore();

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
function setQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } });
}

// The demo holds 24 hours, so it has no ranges to choose from.
const range = computed<MapRange>(() => {
  const asked = str(route.query.range) as MapRange | undefined;
  return !auth.demoMode && asked && MAP_RANGES.includes(asked) ? asked : '24h';
});

const now = ref(Date.now());
const page = useLoader(async () => {
  let cluster = await clusters.ensure();
  if (!cluster) return null;
  const { id } = cluster;
  const q = new URLSearchParams({ cluster: id });
  if (range.value !== '24h') q.set('range', range.value);
  const map = await api<EgressMap>(`/egress/map?${q.toString()}`);
  // The list of clusters may be from before its first agent came.
  if (!map.right.length && !cluster.firstSeenAt)
    cluster = (await clusters.load()).find((c) => c.id === id) ?? cluster;
  now.value = Date.now();
  if (map.range === '24h') egress.set(id, map.totals.new);
  return { cluster, map };
});
const cluster = computed(() => page.data.value?.cluster ?? null);
const map = computed(() => page.data.value?.map ?? null);

const s = computed<Speaker>(() => ({
  t: (key, values, n) => (n === undefined ? t(key, values ?? {}) : t(key, values ?? {}, n)),
  now: now.value,
  range: map.value?.range ?? range.value,
  side: cluster.value?.kind === 'server' ? 'servers' : 'kubernetes',
  machines: cluster.value?.nodeCount ?? 0,
}));

// ---- what the page's address says ----

const SOURCE = [
  'namespace',
  'kind',
  'workload',
  'host',
  'project',
  'service',
  'container',
  'image',
];
const FILTERS = [...SOURCE, 'app', 'place', 'state', 'q'];
/** The list's filters as the API takes them; a link of the old page's "New" badge works too. */
const query = computed<Record<string, string>>(() => {
  const its = Object.fromEntries(
    FILTERS.map((k) => [k, str(route.query[k])]).filter(([, v]) => v),
  ) as Record<string, string>;
  if (!its.state && route.query.badge === 'new') its.state = 'new';
  return its;
});
const bySource = computed(() => SOURCE.some((k) => query.value[k]));

/** The row a link means: the place of the address it names, or the app it comes from. */
const linked = computed<Pressed>(() => {
  const m = map.value;
  if (!m) return null;
  const q = query.value;
  if (q.q) {
    const name = q.q.toLowerCase();
    const place =
      m.right.find((p) => p.addresses.some((a) => a.destination.toLowerCase() === name))?.key ??
      m.questions.find((x) => x.items.some((i) => i.destination.toLowerCase() === name))?.place;
    return place ? { side: 'right', id: place } : null;
  }
  if (q.image)
    return m.left.some((a) => a.id === 'one-off') ? { side: 'left', id: 'one-off' } : null;
  const of = m.left.find((a) => {
    const p = a.page;
    if (!p) return false;
    if (q.project && q.service)
      return p.composeProject === q.project && p.composeService === q.service;
    if (q.container) return p.container === q.container;
    if (q.workload)
      return p.workload === q.workload && (!q.namespace || p.namespace === q.namespace);
    return false;
  });
  return of ? { side: 'left', id: of.id } : null;
});
const NONE = 'none';
const pressed = computed<Pressed>(() => {
  const its = str(route.query.pick);
  if (its === NONE) return null;
  const m = map.value;
  if (!its || !m) return linked.value;
  const side = its.startsWith('app:') ? 'left' : 'right';
  const id = its.slice(its.indexOf(':') + 1);
  // What isn't there any more, as after a change of the range, isn't pressed.
  const there =
    side === 'left'
      ? m.left.some((a) => a.id === id)
      : m.right.some((p) => p.key === id) || m.questions.some((q) => q.place === id);
  return there ? { side, id } : null;
});
const listOpen = computed(() =>
  route.query.list !== undefined
    ? route.query.list === '1'
    : !!(query.value.state || query.value.q || query.value.app || query.value.place) ||
      (!!map.value && bySource.value && !linked.value),
);
function setList(open: boolean) {
  if (open !== listOpen.value) setQuery({ list: open ? '1' : '0' });
}

// ---- the picture and the box ----

const root = ref<HTMLElement | null>(null);
const width = useWidth(root);
const size = computed<CardSize>(() =>
  !width.value || width.value >= 900 ? 'wide' : width.value >= 720 ? 'middle' : 'narrow',
);
const motion = useMotion(root);
const no = ref(false);
const nothing = computed(() => {
  if (page.error.value && !page.loaded.value) return 'error';
  if (!map.value) return null;
  const why = nothingOf(map.value);
  return why === 'none' && !cluster.value?.firstSeenAt ? 'waiting' : why;
});
const heading = computed(() =>
  map.value && !nothing.value ? headingOf(map.value, s.value) : null,
);
const scene = computed(() =>
  map.value && !nothing.value ? sceneOf(map.value, pressed.value, s.value) : null,
);
const panel = computed(() =>
  map.value && !nothing.value ? panelOf(map.value, pressed.value, no.value, s.value) : null,
);
/** What the box asks about right now. */
const asked = computed<EgressQuestion | null>(() => {
  const m = map.value;
  if (!m) return null;
  const p = pressed.value;
  return p
    ? p.side === 'right'
      ? (m.questions.find((q) => q.place === p.id) ?? null)
      : null
    : firstQuestion(m);
});
const place = computed(() =>
  pressed.value?.side === 'right'
    ? (map.value?.right.find((p) => p.key === pressed.value!.id) ?? null)
    : null,
);
const app = computed(() =>
  pressed.value?.side === 'left'
    ? (map.value?.left.find((a) => a.id === pressed.value!.id) ?? null)
    : null,
);
const say = (names: string[]) => listed(names, names.length, s.value.t);

const side = ref<InstanceType<typeof EgressSide> | null>(null);
/** On a phone the box is above the map: what was pressed has to be seen. */
async function toBox() {
  await nextTick();
  const el = side.value?.root;
  if (!el) return;
  if (size.value === 'narrow')
    el.scrollIntoView?.({ block: 'nearest', behavior: motion.value === 'off' ? 'auto' : 'smooth' });
  // The button that was pressed is gone with what it said.
  if (!document.activeElement || document.activeElement === document.body)
    el.focus({ preventScroll: true });
}
function press(to: Pressed) {
  no.value = false;
  setQuery({
    pick: to ? `${to.side === 'left' ? 'app' : 'place'}:${to.id}` : linked.value ? NONE : undefined,
  });
  void toBox();
}
const pick = (to: Pressed) => press(samePick(to, pressed.value) ? null : to);

// A place's days, read when it is pressed and kept while the page is open.
const days = shallowRef<Record<string, number[]>>({});
const bars = computed(() => {
  const key = panel.value?.days;
  return key ? (days.value[`${cluster.value!.id} ${key}`] ?? null) : null;
});
watch(
  () => [cluster.value?.id, panel.value?.days] as const,
  async ([id, key]) => {
    if (!id || !key) return;
    const which = `${id} ${key}`;
    if (days.value[which]) return;
    const keep = (its: number[]) => (days.value = { ...days.value, [which]: its });
    // The demo holds one day, and one day is no chart.
    if (auth.demoMode) return keep([]);
    try {
      const q = new URLSearchParams({ cluster: id, place: key });
      keep(barsOf((await api<EgressPlaceDays>(`/egress/place-days?${q.toString()}`)).days));
    } catch {
      keep([]);
    }
  },
  { immediate: true },
);

// ---- the answers ----

const busy = ref(false);
async function send(path: string, body: Record<string, unknown>, then: Pressed) {
  busy.value = true;
  try {
    await api(path, { method: 'POST', body: { cluster: cluster.value!.id, ...body } });
    no.value = false;
    await refresh();
    press(then);
  } catch {
    toast.show(t('egress.map.saved.failed'), 'warning');
  } finally {
    busy.value = false;
  }
}
function act(what: Act) {
  const q = asked.value;
  const c = { cluster: cluster.value!.id };
  switch (what) {
    case 'yes':
      if (q) void send('/egress/answers', { answer: 'ours', items: q.items }, null);
      break;
    case 'no':
      no.value = true;
      void toBox();
      break;
    case 'shut':
      if (place.value?.items)
        void send('/egress/answers', { answer: 'shut', items: place.value.items }, pressed.value);
      break;
    case 'undo':
      if (place.value?.answers)
        void send('/egress/answers/undo', { ids: place.value.answers.ids }, pressed.value);
      break;
    case 'works':
      toSource();
      break;
    case 'page':
      if (app.value?.page) void router.push(sourceLink(app.value.page, c.cluster));
      break;
    case 'security':
      void router.push({ name: 'security', query: c });
      break;
    case 'alert':
      void router.push({ name: 'alert', params: { id: place.value!.alertId! } });
      break;
    case 'week':
      setQuery({ range: '7d', pick: undefined });
      break;
    case 'list':
      showList({});
      break;
    case 'seat-list':
      showList(
        pressed.value?.side === 'left' ? { app: pressed.value.id } : { place: pressed.value?.id },
      );
      break;
  }
}
/** "It should work": the page of what tries it, at its logs. */
function toSource() {
  const m = map.value!;
  const from = m.lines.filter((l) => l.to === place.value?.key).map((l) => l.from);
  const its = m.left.find((a) => from.includes(a.id) && (a.page || a.runs));
  const source = its?.page ?? its?.runs?.lastRun;
  if (!source) return showList({ place: place.value!.key });
  void router.push({ ...(sourceLink(source, cluster.value!.id) as object), hash: '#logs' });
}
const list = ref<InstanceType<typeof EgressAddresses> | null>(null);
function showList(filters: Record<string, string | undefined>) {
  setQuery({
    ...Object.fromEntries([...FILTERS, 'badge'].map((k) => [k, undefined])),
    ...(pressed.value
      ? { pick: `${pressed.value.side === 'left' ? 'app' : 'place'}:${pressed.value.id}` }
      : {}),
    ...filters,
    list: '1',
  });
  void nextTick(() =>
    (list.value?.$el as HTMLElement | undefined)?.scrollIntoView?.({
      block: 'start',
      behavior: motion.value === 'off' ? 'auto' : 'smooth',
    }),
  );
}
/** What the list is limited to by a link or a seat, where no filter of its own says it. */
const only = computed(() => {
  const q = query.value;
  const m = map.value;
  if (q.app) {
    const its = m?.left.find((a) => a.id === q.app);
    return its ? appName(its, s.value) : q.app;
  }
  if (q.place) {
    const its = m?.right.find((p) => p.key === q.place);
    return its ? placeName(its, s.value) : q.place;
  }
  if (q.image)
    return t('egress.map.runsFrom', {
      count: t(`egress.map.app.oneOff.${s.value.side}`),
      from: imageShort(q.image),
    });
  return q.service ? `${q.project ?? ''} · ${q.service}` : null;
});
const clearList = () =>
  setQuery({
    ...Object.fromEntries([...FILTERS, 'badge'].map((k) => [k, undefined])),
    list: '1',
  });

async function refresh() {
  await page.load();
  void list.value?.load();
}
watch(range, () => {
  no.value = false;
  void page.load();
});
watch(
  () => asked.value?.place,
  (to, was) => {
    if (was !== undefined && to !== was) no.value = false;
  },
);
// Paused while the tab is hidden, spread by ±20 % (ADR-206).
const poll = usePolling(refresh, REFRESH_MS);
onMounted(() => {
  void page.load();
  poll.start();
});

function help() {
  if (nothing.value === 'none') setQuery({ range: '30d' });
  else void page.load();
}
</script>

<template>
  <div
    ref="root"
    class="page text-page-text"
    :data-size="size"
    data-testid="egress-page"
    @keydown.esc="pressed && press(null)"
  >
    <EmptyState
      v-if="page.loaded.value && !cluster"
      :icon="Globe"
      :title="$t('egress.empty.noCluster.title')"
      :description="$t('egress.empty.noCluster.description')"
      :action-label="$t('empty.connectCluster')"
      action-to="/settings"
    />
    <template v-else>
      <section
        class="card"
        :aria-label="heading?.title ?? $t('nav.egress')"
        :aria-busy="page.pending.value || undefined"
        data-testid="egress-card"
      >
        <div class="top">
          <span
            :class="['beat', heading?.mood ?? 'calm']"
            :data-motion="motion"
            aria-hidden="true"
          />
          <div class="its">
            <h2 class="title" aria-live="polite" data-testid="egress-title">
              <template v-if="nothing">{{ $t(`egress.map.title.${nothing}`) }}</template>
              <template v-else-if="heading">{{ heading.title }}</template>
              <span v-else :class="['ghost wide', { on: page.skeleton.value }]">{{
                $t('egress.map.sr.loading')
              }}</span>
            </h2>
            <p class="line" data-testid="egress-line">
              <template v-if="nothing">{{
                $t(`egress.map.nothing.${nothing}.text`, {
                  names: say(map?.blind.machines ?? []),
                })
              }}</template>
              <template v-else-if="heading"
                >{{ heading.line
                }}<template v-if="heading.week">
                  {{ ' '
                  }}<button
                    type="button"
                    class="week"
                    data-testid="egress-week"
                    @click="act('week')"
                  >
                    {{ heading.week }}
                  </button></template
                ></template
              >
              <span v-else :class="['ghost', { on: page.skeleton.value }]" aria-hidden="true">
                {{ $t('egress.map.all.text') }}
              </span>
            </p>
          </div>
          <div
            v-if="!auth.demoMode && !['blind', 'waiting', 'error'].includes(nothing ?? '')"
            class="seg"
            role="group"
            :aria-label="$t('egress.map.range.label')"
            data-testid="egress-range"
          >
            <button
              v-for="r in MAP_RANGES"
              :key="r"
              type="button"
              :aria-pressed="range === r"
              :data-testid="`range-${r}`"
              @click="setQuery({ range: r === '24h' ? undefined : r, pick: undefined })"
            >
              {{ $t(`egress.map.range.${r}`) }}
            </button>
          </div>
        </div>

        <p v-if="page.error.value && page.loaded.value" class="stale" role="status">
          {{ $t('egress.errors.load') }}
          <button type="button" data-testid="egress-retry" @click="page.load">
            {{ $t('common.retry') }}
          </button>
        </p>

        <div v-if="nothing" class="none" :data-testid="`egress-${nothing}`">
          <a
            v-if="nothing === 'blind'"
            class="pill"
            :href="LINKS.egressNeeds"
            target="_blank"
            rel="noopener"
            >{{ $t('egress.map.nothing.blind.act') }}</a
          >
          <RouterLink
            v-else-if="nothing === 'waiting'"
            class="pill"
            :to="
              auth.isCloud ? `/onboarding?id=${cluster!.id}` : `/settings/clusters/${cluster!.id}`
            "
            >{{ $t('egress.map.nothing.waiting.act') }}</RouterLink
          >
          <button v-else type="button" class="pill" data-testid="egress-help" @click="help">
            {{
              $t(
                nothing === 'none' && (range === '30d' || auth.demoMode)
                  ? 'egress.map.nothing.none.again'
                  : `egress.map.nothing.${nothing}.act`,
              )
            }}
          </button>
        </div>
        <div v-else class="stage">
          <template v-if="scene && panel && map">
            <EgressScene
              :seats="scene.seats"
              :wires="scene.wires"
              :height="scene.height"
              :sentences="sentencesOf(map, s)"
              :left-head="$t(`egress.map.head.${s.side}`)"
              :motion="motion"
              :size="size"
              @pick="pick"
            />
            <EgressSide
              ref="side"
              :panel="panel"
              :bars="bars"
              :can="auth.canManage"
              :busy="busy"
              :size="size"
              @act="act"
              @close="no && !pressed ? (no = false) : press(null)"
            />
          </template>
          <div v-else :class="['hold', { on: page.skeleton.value }]" data-testid="egress-skeleton">
            <i /><i />
          </div>
        </div>
        <p
          v-if="map && !nothing && map.blind.machines.length"
          class="blind"
          data-testid="egress-blind-some"
        >
          {{ $t('egress.map.blindSome', { names: say(map.blind.machines) }) }}
          <a :href="LINKS.egressNeeds" target="_blank" rel="noopener">{{
            $t('egress.map.nothing.blind.act')
          }}</a>
        </p>
      </section>

      <EgressAddresses
        v-if="map && cluster && (map.listed || listOpen)"
        ref="list"
        :key="cluster.id"
        :cluster-id="cluster.id"
        :s="s"
        :total="map.listed"
        :open="listOpen"
        :size="size"
        :query="query"
        :only="only"
        @update:open="setList"
        @set="(patch) => setQuery({ ...patch, badge: undefined, list: '1' })"
        @clear="clearList"
        @changed="page.load"
      />
    </template>
  </div>
</template>

<style scoped>
.page {
  --l: 33%;
  --r: 34%;
  --wl: 33%;
  --ww: 33%;
  width: 100%;
  max-width: 1192px;
  margin: 0 auto;
  font-size: 14px;
  line-height: 1.5;
}
.page[data-size='middle'] {
  --l: 32%;
  --r: 44%;
  --wl: 32%;
  --ww: 24%;
}
.page[data-size='narrow'] {
  --l: 39%;
  --r: 46%;
  --wl: 39%;
  --ww: 15%;
}
/* A phone's card is a little wider than the app's other pages, as drawn. */
@media (max-width: 767px) {
  .page {
    width: calc(100% + 12px);
    margin-inline: -6px;
  }
}
.card {
  overflow: hidden;
  border-radius: 28px;
  background: var(--page-panel);
  box-shadow: var(--page-panel-shadow);
}
.top {
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 28px 28px 16px 32px;
}
.beat {
  flex: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: currentColor;
  animation: beat 1.8s ease-out infinite;
}
.beat[data-motion='paused'] {
  animation-play-state: paused;
}
.beat[data-motion='off'],
.beat.calm {
  animation: none;
}
@keyframes beat {
  0% {
    box-shadow: 0 0 0 0 currentColor;
  }
  70%,
  100% {
    box-shadow: 0 0 0 14px transparent;
  }
}
.ok {
  color: var(--page-green);
}
.ask {
  color: var(--page-amber);
}
.bad {
  color: var(--page-red);
}
.calm {
  color: var(--page-neutral);
}
.its {
  flex: 1 1 220px;
  min-width: 0;
}
.title {
  font-size: 34px;
  line-height: 1.12;
  font-weight: 750;
  letter-spacing: -0.035em;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.line {
  margin-top: 6px;
  font-size: 17px;
  color: var(--page-muted);
  overflow-wrap: anywhere;
}
.week {
  color: var(--page-amber-text);
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.seg {
  display: flex;
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: var(--page-pill);
}
.seg button {
  min-height: 38px;
  padding: 0 14px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 600;
  color: var(--page-muted);
}
.seg button[aria-pressed='true'] {
  background: var(--page-bg);
  color: var(--page-text);
}
.stage {
  display: flex;
  gap: 18px;
  padding: 10px 16px 18px;
}
.none {
  display: flex;
  padding: 10px 32px 32px 70px;
}
.pill {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  padding: 0 20px;
  border-radius: 999px;
  background: var(--page-cta);
  font-size: 15px;
  font-weight: 650;
  color: var(--page-on-cta);
}
.pill:hover {
  opacity: 0.9;
}
.stale,
.blind {
  padding: 0 32px 16px;
  color: var(--page-muted);
}
.stale button,
.blind a {
  padding: 4px;
  font-weight: 600;
  color: var(--page-text);
  text-decoration: underline;
}
/* Loading: the frame stands, and after a moment the rows' places show. */
.ghost {
  border-radius: 10px;
  color: transparent;
}
.ghost.on,
.hold.on i {
  background: var(--page-raised);
}
.hold {
  display: flex;
  flex: 1;
  gap: 18px;
}
.hold i {
  flex: 1;
  min-height: 440px;
  border-radius: 22px;
}
.hold i + i {
  flex: 0 0 288px;
}
button:focus-visible,
a:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
/* Touch screens: 44 px targets. */
@media (max-width: 1023px) {
  .seg button {
    min-height: 44px;
  }
  .stale button,
  .blind a,
  .week {
    min-height: 44px;
  }
}
[data-size='narrow'] .top {
  flex-wrap: wrap;
  gap: 14px;
  padding: 20px 18px 14px;
}
[data-size='narrow'] .title {
  font-size: 27px;
}
[data-size='narrow'] .seg {
  width: 100%;
}
[data-size='narrow'] .seg button {
  flex: 1;
  min-height: 44px;
}
[data-size='narrow'] .stage {
  flex-direction: column;
  padding: 6px 8px 14px;
}
[data-size='narrow'] .none {
  padding: 6px 18px 22px;
}
[data-size='narrow'] .stale,
[data-size='narrow'] .blind {
  padding: 0 18px 16px;
}
[data-size='narrow'] .hold {
  flex-direction: column;
}
[data-size='narrow'] .hold i {
  flex: none;
  min-height: 300px;
}
</style>
