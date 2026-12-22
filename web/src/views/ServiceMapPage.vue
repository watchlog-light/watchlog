<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ChevronDown, Filter, Network } from '@lucide/vue';
import type { Cluster, ServiceMap } from '@watchlog/api-types';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { usePolling } from '@/composables/usePolling';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import { useClustersStore } from '@/stores/clusters';
import ConnectionsTable from '@/components/servicemap/ConnectionsTable.vue';
import DnsList from '@/components/servicemap/DnsList.vue';
import EbpfStatus from '@/components/servicemap/EbpfStatus.vue';
import ExternalList from '@/components/servicemap/ExternalList.vue';
import MapFilters from '@/components/servicemap/MapFilters.vue';
import MapPanel from '@/components/servicemap/MapPanel.vue';
import MapSearch from '@/components/servicemap/MapSearch.vue';
import ServiceMapCanvas, {
  type DrawEdge,
  type DrawGroup,
  type DrawNode,
  type Selection,
} from '@/components/servicemap/ServiceMapCanvas.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { useNarrow } from '@/composables/useNarrow';
import { useNamespaceFilter } from '@/composables/useNamespaceFilter';
import { useWidth } from '@/composables/useWidth';
import { troubleText } from '@/lib/servicemap';
import {
  DEFAULT_FRAME,
  layoutStore,
  placeNodes,
  shapeOf,
  type Frame,
  type Layout,
  type Pos,
  type Shape,
} from '@/lib/servicemap-layout';
import {
  DEFAULT_FILTERS,
  DNS_PROBLEM,
  databases,
  edgeMatches,
  groupOf,
  isExternal,
  isInfrastructure,
  isProblem,
  liveliness,
  namespaceCounts,
  scopedEdges,
  search,
  summary,
  visibleEdges,
  visibleNodes,
  type Filters,
} from '@/lib/servicemap-model';
import { RANGE_SECONDS } from '@/lib/time';
import { useUiStore } from '@/stores/ui';

// The service map (SPEC §4.5, ADR-109): filters on the
// left, the live graph in the middle, details on the right, and the same data as
// Connections, External and DNS views. Data refreshes every 15 s without moving
// anything: positions are computed once per topology and kept per cluster (ADR-109).
const clusters = useClustersStore();
const REFRESH_MS = 15_000;
const route = useRoute();
const router = useRouter();
const ui = useUiStore();
const nsFilter = useNamespaceFilter();
const { t } = useI18n();

// ── Data ────────────────────────────────────────────────────────────────────────
const page = useLoader(async () => {
  // The selected cluster or fleet (the switcher's; it never changes by itself).
  const cluster: Cluster | null = await clusters.ensure();
  if (!cluster) return null;
  // Every namespace is fetched: the filters work on the page, so counts stay complete.
  const range = Math.max(300, RANGE_SECONDS[ui.timeRange]);
  const map = await api<ServiceMap>(`/clusters/${cluster.id}/service-map?range=${range}`);
  return { cluster, map, at: Date.now() };
});
const map = computed(() => page.data.value?.map);
// The empty map's words: a Server fleet without eBPF has no Services to draw from, so it
// says what the map needs on servers instead (0.10.1).
const emptyKey = computed(() =>
  map.value?.mode === 'topology' && page.data.value?.cluster.kind === 'server'
    ? 'serviceMap.empty.topology.server'
    : `serviceMap.empty.${map.value?.mode ?? 'flows'}`,
);
const nodes = computed(() => new Map((map.value?.nodes ?? []).map((n) => [n.id, n])));
const name = (id: string) => nodes.value.get(id)?.name ?? id;
const nsOf = (id: string) => nodes.value.get(id)?.namespace ?? null;

// ── Filters (namespaces in the URL; the toggles remembered in this browser) ─────
const PREFS = 'watchlog.serviceMap.filters.v1';
function loadPrefs(): Partial<Filters> {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(PREFS) ?? '{}') as Partial<Filters>;
  } catch {
    return {};
  }
}
const toggles = ref({ ...DEFAULT_FILTERS, ...loadPrefs(), namespaces: [] as string[] });
const filters = computed<Filters>({
  get: () => ({ ...toggles.value, namespaces: nsFilter.selected.value }),
  set: (f) => {
    toggles.value = { ...f, namespaces: [] };
    nsFilter.set(f.namespaces);
    try {
      globalThis.localStorage?.setItem(PREFS, JSON.stringify({ ...f, namespaces: undefined }));
    } catch {
      // per-browser convenience only
    }
  },
});

const scoped = computed(() => (map.value ? scopedEdges(map.value, filters.value) : []));
const shown = computed(() => (map.value ? visibleEdges(map.value, filters.value) : []));
const shownNodes = computed(() => (map.value ? visibleNodes(map.value, shown.value) : []));
const db = computed(() => (map.value ? databases(map.value) : new Set<string>()));
const nsColor = computed(() => {
  const names = [
    ...new Set((map.value?.nodes ?? []).map((n) => n.namespace).filter((x): x is string => !!x)),
  ].sort();
  // Not the green, yellow, orange or pink chart colours (nor the teal, too near the green): those
  // read as healthy, warning or failing.
  const palette = [2, 4, 8];
  return new Map(names.map((n, i) => [n, `var(--chart-${palette[i % palette.length]})`]));
});
const namespaces = computed(() =>
  namespaceCounts(map.value ?? { nodes: [] }, filters.value).map((n) => ({
    ...n,
    color: nsColor.value.get(n.name) ?? 'var(--text-subtle)',
  })),
);

// ── Views, selection and search (in the URL so they can be shared) ──────────────
type View = 'map' | 'connections' | 'external' | 'dns';
const VIEWS: View[] = ['map', 'connections', 'external', 'dns'];
// Phones open on the Connections list (a map needs room); "Open map" switches.
const narrow = useNarrow();
const defaultView = computed<View>(() => (narrow.value ? 'connections' : 'map'));
// The columns follow the room in the content pane, not the window: the scenario guide takes
// 348 px of it. Three: filters, map, panel. Two: the filters fold into a button above the map.
// One: the panel goes below the map too, and the page scrolls.
const root = ref<HTMLElement>();
const width = useWidth(root);
const columns = computed(() =>
  !width.value ? (narrow.value ? 1 : 3) : width.value >= 1100 ? 3 : width.value >= 900 ? 2 : 1,
);
const foldFilters = computed(() => columns.value < 3);
const view = computed<View>(() =>
  VIEWS.includes(route.query.view as View) ? (route.query.view as View) : defaultView.value,
);
const selection = computed<Selection>(() =>
  typeof route.query.edge === 'string'
    ? { type: 'edge', id: route.query.edge }
    : typeof route.query.node === 'string'
      ? { type: 'node', id: route.query.node }
      : null,
);
function go(next: { view?: View; sel?: Selection }) {
  const q: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(route.query)) if (typeof v === 'string') q[k] = v;
  if (next.view) q.view = next.view === defaultView.value ? undefined : next.view;
  if (next.sel !== undefined) {
    q.edge = next.sel?.type === 'edge' ? next.sel.id : undefined;
    q.node = next.sel?.type === 'node' ? next.sel.id : undefined;
  }
  void router.replace({ query: q });
}
const query = ref('');
const results = computed(() =>
  map.value && query.value.trim() ? search(map.value, query.value) : [],
);

const counts = computed(() => ({
  connections: scoped.value.filter(isProblem).length,
  external: new Set(
    scoped.value
      .filter((e) => isProblem(e) && isExternal(nodes.value.get(e.target)!))
      .map((e) => e.target),
  ).size,
  dns: (map.value?.dns ?? []).filter((d) => d.errorRatio >= DNS_PROBLEM).length,
}));

// ── Stable layout ────────────────────────────────────────────────────────────────
// Nodes are placed when they are first shown and keep their position from then on:
// refreshes and filters never move a placed node, and hidden nodes leave no gaps.
// Positions are kept per frame shape (ADR-330): when the pane turns from wide to tall (the guide
// opens, a phone turns), the map takes the other shape's positions.
const positions = shallowRef<Layout>({});
const canvas = ref<InstanceType<typeof ServiceMapCanvas>>();
const mapBox = ref<HTMLElement>();
const frame = ref<Frame>(DEFAULT_FRAME);
let store: ReturnType<typeof layoutStore> | null = null;
let shape: Shape | null = null;
function place() {
  if (!store) return;
  const placed = placeNodes(
    positions.value,
    shownNodes.value.map((n) => ({ id: n.id, group: groupOf(n).key })),
    shown.value,
    frame.value,
  );
  if (!placed.added.length) return;
  positions.value = placed.layout;
  store.save(placed.layout, new Set((map.value?.nodes ?? []).map((n) => n.id)));
}
/** Loads the positions for the cluster and the frame's shape, when either is new. */
function arrange() {
  const clusterId = page.data.value?.cluster.id;
  if (!clusterId || shape === shapeOf(frame.value)) return;
  shape = shapeOf(frame.value);
  store = layoutStore(clusterId, shape);
  positions.value = store.load();
}
watch([() => page.data.value?.cluster.id, shownNodes], ([clusterId]) => {
  if (!clusterId) return;
  arrange();
  place();
});
/** The zoom buttons (beside the drawing, under it on a phone) and the caption's line. */
const TOOLS = 46;
const CAPTION_H = 28;
let boxWatcher: ResizeObserver | undefined;
function measureMap() {
  const r = mapBox.value?.getBoundingClientRect();
  if (!r?.width || !r.height) return; // hidden: another view is open
  const under = r.width < 480;
  frame.value = {
    w: r.width - (under ? 0 : TOOLS),
    h: r.height - CAPTION_H - (under ? TOOLS : 0),
  };
  const before = shape;
  arrange();
  if (shape === before) return;
  place();
  void nextTick(() => canvas.value?.home());
}
watch(
  mapBox,
  (el) => {
    boxWatcher?.disconnect();
    if (!el) return;
    measureMap();
    if (typeof ResizeObserver === 'undefined') return;
    boxWatcher = new ResizeObserver(measureMap);
    boxWatcher.observe(el);
  },
  { flush: 'post' },
);
onBeforeUnmount(() => boxWatcher?.disconnect());
function onMove(id: string, p: Pos, done: boolean) {
  positions.value = { ...positions.value, [id]: p };
  if (done) store?.save(positions.value);
}
function resetLayout() {
  store?.clear();
  positions.value = {};
  place();
  void nextTick(() => canvas.value?.home(true));
}

// ── What the graph draws ─────────────────────────────────────────────────────────
const RANK: Record<string, number> = { critical: 0, warning: 1, ok: 2, unknown: 3, idle: 4 };
const drawNodes = computed<DrawNode[]>(() => {
  const worst = new Map<string, string>();
  for (const e of shown.value)
    for (const id of [e.source, e.target]) {
      const cur = worst.get(id);
      if (!cur || (RANK[e.health] ?? 9) < (RANK[cur] ?? 9)) worst.set(id, e.health);
    }
  return shownNodes.value.map((n) => ({
    id: n.id,
    title: n.namespace ? `${n.name} · ${n.namespace}` : n.name,
    label: n.name,
    health: (worst.get(n.id) ?? 'idle') as DrawNode['health'],
    group: groupOf(n).key,
    shape: isExternal(n)
      ? 'external'
      : n.kind === 'node'
        ? 'node'
        : db.value.has(n.id)
          ? 'database'
          : 'service',
  }));
});
const drawEdges = computed<DrawEdge[]>(() =>
  shown.value.map((e) => {
    const live = liveliness(e);
    const mark = e.health === 'critical' ? '✕' : e.health === 'warning' ? '▲' : null;
    const badge = mark && `${mark} ${troubleText(e, t)}`;
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      health: e.health as DrawEdge['health'],
      label: `${name(e.source)} → ${name(e.target)}${e.port ? `:${e.port}` : ''}, ${t(`serviceMap.health.${e.health}`)}`,
      ...live,
      badge,
    };
  }),
);
const drawGroups = computed<DrawGroup[]>(() => {
  const seen = new Map<string, DrawGroup>();
  for (const n of shownNodes.value) {
    const g = groupOf(n);
    if (seen.has(g.key)) continue;
    seen.set(g.key, {
      key: g.key,
      label:
        g.kind === 'external'
          ? t('serviceMap.groupLabel.external')
          : g.kind === 'nodes'
            ? t('serviceMap.groupLabel.nodes')
            : g.label,
      color:
        g.kind === 'external'
          ? 'var(--warning)'
          : g.kind === 'nodes'
            ? 'var(--text-subtle)'
            : (nsColor.value.get(g.label) ?? 'var(--text-subtle)'),
    });
  }
  return [...seen.values()];
});

const tableEdges = computed(() =>
  shown.value.filter((e) => edgeMatches(e, nodes.value, query.value)),
);
const totals = computed(() => summary(shown.value, nodes.value));
const scope = computed(
  () =>
    `${filters.value.namespaces.length ? filters.value.namespaces.join(', ') : t('serviceMap.panel.allNamespaces')} · ${t('serviceMap.panel.window')}`,
);

// ── Actions ──────────────────────────────────────────────────────────────────────
async function focusNode(id: string) {
  const n = nodes.value.get(id);
  if (!n) return;
  // Make sure the filters show it.
  const f = { ...filters.value };
  if (f.namespaces.length && n.namespace && !f.namespaces.includes(n.namespace))
    f.namespaces = [...f.namespaces, n.namespace];
  if (isInfrastructure(n)) f.watchlog = true;
  if (isExternal(n)) f.externals = true;
  const visible = (ff: Filters) =>
    map.value && visibleNodes(map.value, visibleEdges(map.value, ff)).some((x) => x.id === id);
  if (!visible(f)) {
    f.onlyProblems = false;
    f.hideIdle = false;
  }
  filters.value = f;
  go({ view: 'map', sel: { type: 'node', id } });
  await nextTick();
  canvas.value?.focusNode(id);
}
async function openEdge(id: string) {
  go({ view: 'map', sel: { type: 'edge', id } });
  await nextTick();
  canvas.value?.focusEdge(id);
}

// ── Live: refresh every 15 s, "updated Ns ago" ───────────────────────────────────
const now = ref(Date.now());
const ago = computed(() => {
  const at = page.data.value?.at;
  if (!at) return null;
  return Math.max(0, Math.round((now.value - at) / 1000));
});
// Paused while the tab is hidden, spread by ±20 % (ADR-206).
const poll = usePolling(() => page.load(), REFRESH_MS);
let clock: ReturnType<typeof setInterval> | undefined;
watch(
  () => ui.timeRange,
  () => void page.load(),
);
watch(
  () => clusters.selectedId,
  (id, old) => {
    if (old && id !== old) void page.load();
  },
);
onMounted(() => {
  void page.load();
  poll.start();
  clock = setInterval(() => (now.value = Date.now()), 1000);
});
onBeforeUnmount(() => clearInterval(clock));
</script>

<template>
  <!-- With room for two columns the page fills the content pane and never scrolls: the map takes
       the height left, and the filters and the panel scroll on their own. In one, it scrolls. -->
  <div
    ref="root"
    class="flex flex-col gap-3.5"
    :class="columns > 1 && 'lg:h-full lg:min-h-0'"
    data-testid="service-map-page"
  >
    <div class="flex flex-none flex-wrap items-center gap-3">
      <h2 class="text-20 font-semibold text-text">{{ $t('serviceMap.title') }}</h2>
      <span
        v-if="map"
        class="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-1 px-2.5 py-0.5 text-12 text-text-muted"
        role="status"
        data-testid="live"
      >
        <i v-if="map.mode === 'flows'" class="live-dot" aria-hidden="true" />
        {{
          map.mode === 'topology'
            ? $t('serviceMap.live.topology')
            : ago === null || ago < 2
              ? $t('serviceMap.live.now')
              : $t('serviceMap.live.ago', { s: ago })
        }}
      </span>
      <span class="flex-1" />
      <MapSearch v-model="query" :results="results" @pick="focusNode" />
      <div
        class="inline-flex flex-wrap gap-0.5 rounded-control border border-border bg-surface-1 p-0.5"
        role="group"
        :aria-label="$t('serviceMap.views.label')"
      >
        <button
          v-for="v in VIEWS"
          :key="v"
          type="button"
          class="rounded-[6px] px-3 py-1 text-13 max-lg:min-h-11"
          :class="view === v ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text'"
          :aria-pressed="view === v"
          :data-testid="`view-${v}`"
          @click="go({ view: v })"
        >
          {{ $t(`serviceMap.views.${v}`) }}
          <span v-if="v !== 'map' && counts[v]" class="ml-1 text-12 text-critical-text">
            {{ counts[v] }}<span class="sr-only"> {{ $t('serviceMap.views.problems') }}</span>
          </span>
        </button>
      </div>
    </div>

    <EbpfStatus
      v-if="map"
      class="flex-none"
      :agents="map.agents"
      :mode="map.mode"
      :docker="page.data.value?.cluster.kind === 'server'"
    />
    <ErrorState
      v-if="page.error.value"
      class="flex-none"
      :inline="page.loaded.value"
      :message="$t('serviceMap.errors.load')"
      :retrying="page.loading.value"
      @retry="page.load"
    />

    <div
      v-if="page.skeleton.value"
      :class="['work', `work-${columns}`]"
      role="status"
      :aria-label="$t('common.loading')"
    >
      <Skeleton v-if="!foldFilters" class="h-[420px] rounded-card" />
      <Skeleton class="h-[640px] rounded-card" />
      <Skeleton class="h-[420px] rounded-card" />
    </div>
    <EmptyState
      v-else-if="page.loaded.value && !page.data.value"
      :icon="Network"
      :title="$t('empty.serviceMap.title')"
      :description="$t('empty.serviceMap.description')"
      :action-label="$t('empty.connectCluster')"
      action-to="/settings"
    />

    <div v-else-if="map && page.data.value" :class="['work', `work-${columns}`]">
      <MapFilters
        v-if="!foldFilters"
        v-model="filters"
        :namespaces="namespaces"
        :docker="page.data.value?.cluster.kind === 'server'"
        class="work-side"
      />

      <div class="work-middle min-w-0">
        <!-- Too narrow for three columns: the filters fold into a button, so the map or the
             list comes first. -->
        <details v-if="foldFilters" class="group flex-none" data-testid="map-filters-disclosure">
          <summary
            class="inline-flex h-8 cursor-pointer list-none items-center gap-2 rounded-control border border-border bg-surface-1 px-3 text-13 font-medium text-text hover:bg-surface-2 max-lg:h-11"
          >
            <Filter class="size-3.5 text-text-subtle" aria-hidden="true" />
            {{ $t('serviceMap.filters.label') }}
            <ChevronDown
              class="size-3.5 text-text-subtle transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <MapFilters
            v-model="filters"
            :namespaces="namespaces"
            :docker="page.data.value?.cluster.kind === 'server'"
            class="mt-2 lg:max-h-[40vh] lg:overflow-y-auto lg:overscroll-contain"
          />
        </details>
        <section
          v-show="view === 'map'"
          ref="mapBox"
          class="work-map relative flex h-[clamp(420px,calc(100dvh-280px),640px)] flex-col overflow-hidden rounded-card border border-border bg-surface-1 max-md:h-[70dvh]"
          data-testid="view-map-panel"
        >
          <ServiceMapCanvas
            v-if="drawNodes.length"
            ref="canvas"
            :nodes="drawNodes"
            :edges="drawEdges"
            :groups="drawGroups"
            :positions="positions"
            :selected="selection"
            @select="(s) => go({ sel: s })"
            @move="onMove"
            @reset-layout="resetLayout"
          />
          <!-- Under the drawing, never over a node. -->
          <p
            v-if="drawNodes.length"
            class="h-7 flex-none truncate px-2.5 font-mono text-12 leading-7 text-text-subtle"
            data-testid="map-caption"
          >
            {{ $t('serviceMap.footer', { nodes: drawNodes.length, edges: drawEdges.length }) }}
          </p>
          <div v-else class="flex h-full items-center justify-center p-6">
            <EmptyState
              v-if="map.edges.length"
              :icon="Filter"
              :title="$t('serviceMap.empty.filtered.title')"
              :description="$t('serviceMap.empty.filtered.description')"
            >
              <template #action>
                <BaseButton
                  variant="secondary"
                  data-testid="reset-filters"
                  @click="filters = { ...DEFAULT_FILTERS }"
                >
                  {{ $t('serviceMap.empty.filtered.reset') }}
                </BaseButton>
              </template>
            </EmptyState>
            <EmptyState
              v-else
              :icon="Network"
              :title="$t(`${emptyKey}.title`)"
              :description="$t(`${emptyKey}.description`)"
              data-testid="map-empty"
            />
          </div>
        </section>
        <BaseButton
          v-if="narrow && view === 'connections' && drawNodes.length"
          variant="secondary"
          block
          data-testid="open-map"
          @click="go({ view: 'map' })"
        >
          <Network class="size-4" aria-hidden="true" />
          {{ $t('serviceMap.openMap') }}
        </BaseButton>
        <ConnectionsTable
          v-if="view === 'connections'"
          :edges="tableEdges"
          :name="name"
          :ns="nsOf"
          @open="openEdge"
        />
        <ExternalList
          v-else-if="view === 'external'"
          :nodes="map.nodes"
          :edges="scoped"
          :name="name"
          @open="focusNode"
        />
        <DnsList v-else-if="view === 'dns'" :rows="map.dns" />
      </div>

      <MapPanel
        :cluster-id="page.data.value.cluster.id"
        :selection="selection"
        :nodes="nodes"
        :edges="scoped"
        :summary="totals"
        :scope="scope"
        :proxies="map?.proxies ?? []"
        @select="(s) => go({ sel: s })"
      />
    </div>
  </div>
</template>

<style scoped>
/* One column: the filters' button, the map or a list, then the panel; the page scrolls. */
.work {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}
.work-middle {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.work-2 {
  grid-template-columns: minmax(0, 1fr) 300px;
}
.work-3 {
  grid-template-columns: 230px minmax(0, 1fr) 340px;
}
/* Desktops with two or three columns: the page never scrolls. The grid takes the height left
   under the header, the map fills its column, and the filters, the panel and the lists scroll
   inside. */
@media (min-width: 1024px) {
  .work-2,
  .work-3 {
    flex: 1 1 0;
    min-height: 0;
    grid-template-rows: minmax(0, 1fr);
  }
  /* Positioned, so what is absolutely placed inside (screen-reader text, chart layers)
     scrolls with its column instead of making the content pane scroll. */
  .work-2 > *,
  .work-3 > * {
    position: relative;
    max-height: 100%;
    min-height: 0;
  }
  .work-side {
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .work-2 > .work-middle,
  .work-3 > .work-middle {
    height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .work-2 .work-map,
  .work-3 .work-map {
    flex: 1 1 0;
    height: auto;
    min-height: 280px;
  }
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ok);
  animation: pulse 2s infinite;
}
@keyframes pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--ok) 55%, transparent);
  }
  70% {
    box-shadow: 0 0 0 7px color-mix(in srgb, var(--ok) 0%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--ok) 0%, transparent);
  }
}
@media (prefers-reduced-motion: reduce) {
  .live-dot {
    animation: none;
  }
}
</style>
