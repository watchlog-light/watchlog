<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type {
  AlertRuleList,
  ApplicationDetail,
  ApplicationPanels,
  ApplicationReason,
  Panel,
} from '@watchlog/api-types';
import { computed, nextTick, onMounted, provide, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import ServiceAlerts from '@/components/applications/ServiceAlerts.vue';
import SettingsDrawer from '@/components/applications/SettingsDrawer.vue';
import ServicePanel from '@/components/panels/ServicePanel.vue';
import CodeBlock from '@/components/ui/CodeBlock.vue';
import ComboBox from '@/components/ui/ComboBox.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import { ServiceLogo } from '@/components/ui/serviceLogos';
import { useLoader } from '@/composables/useLoader';
import type { AppPageDef, ItemDef, PageData, SectionDef } from '@/apps/types';
import { clock, drawerParam, panelOf, parseDrawer, type DrawerRef } from '@/lib/app-page';
import { healthKey, productText, reasonLine, serviceMapLink } from '@/lib/applications';
import { formatDateTime } from '@/lib/format';
import type { PanelOf } from '@/lib/panels';
import { linkRoute, type PanelLink } from '@/lib/service-links';
import { SERVICE_PAGE } from '@/lib/service-page';
import AppDrawer from './AppDrawer.vue';
import AppSection from './AppSection.vue';
import ItemDrawerBody from './ItemDrawerBody.vue';
import JumpPills from './JumpPills.vue';
import SortableTable from './SortableTable.vue';
import StatePill from './StatePill.vue';
import StatusHero from './StatusHero.vue';
import ViewsChart from './ViewsChart.vue';

// An application's page on one scroll (1.6, ADR-252; the designs NginxNew and NginxDrawer; one
// definition per application since 1.7, docs/dev/application-page.md): the header with the
// filter, the range, Alerts and Setup; the status; the chart and its views (drag to zoom every
// section); the section pills; the numbered sections the definition names. Every row, ribbon
// and card opens a drawer whose address can be linked (?open=); the earlier tabs open as wide
// drawers, so nothing they showed is lost. Nothing here is about one application: what is,
// is in web/src/apps/<type>/.
const props = defineProps<{
  detail: ApplicationDetail;
  def: AppPageDef;
  range: number;
  ranges: { seconds: number; label: string }[];
}>();
const emit = defineEmits<{ changed: [] }>();
const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();

const app = computed(() => props.detail.application);
const id = computed(() => app.value.id);
const q = (n: string) =>
  typeof route.query[n] === 'string' && route.query[n] ? String(route.query[n]) : null;
const site = computed(() => q('site'));
const zoom = computed(() => {
  const from = Number(q('from'));
  const to = Number(q('to'));
  return Number.isFinite(from) && Number.isFinite(to) && to > from && q('from')
    ? { from, to }
    : null;
});
const view = computed(() => q('view') ?? 'status');
function setQuery(patch: Record<string, string | undefined>, push = false) {
  const query = { ...route.query, ...patch };
  for (const k of Object.keys(query)) if (query[k] === undefined) delete query[k];
  void (push ? router.push({ query }) : router.replace({ query }));
}
const common = computed(
  () =>
    `range=${props.range}${site.value ? `&site=${encodeURIComponent(site.value)}` : ''}${
      zoom.value ? `&from=${zoom.value.from}&to=${zoom.value.to}` : ''
    }`,
);

const page = useLoader(() =>
  api<ApplicationPanels>(`/applications/${id.value}/panels?tab=page&${common.value}`),
);
onMounted(page.load);
watch([() => props.range, site, zoom, id], () => void page.load());
const panels = computed(() => page.data.value?.panels ?? []);
/** What the definition's functions and the sections read. */
const pageData = computed<PageData>(() => {
  const list = panels.value;
  return {
    panels: list,
    panel: (kind, pid) =>
      (pid ? list.find((p) => p.kind === kind && p.id === pid) : panelOf(list, kind)) as never,
  };
});
const hero = computed(() => panelOf(panels.value, 'hero'));
const chart = computed(() => panelOf(panels.value, 'chart'));
const cards = computed(() => panelOf(panels.value, 'summaries'));
/** No sections from this source (Nginx without its logs): the Overview's panels. */
const onePage = computed(() => !!hero.value);

// The sections in order, numbered 01, 02, …; a pair sits side by side on wide screens.
type Row =
  | { pair: false; s: SectionDef; n: string }
  | { pair: true; s: [SectionDef, SectionDef]; n: [string, string] };
const sectionRows = computed<Row[]>(() => {
  let i = 0;
  const num = () => String(++i).padStart(2, '0');
  return props.def.sections.map((x) =>
    'pair' in x
      ? { pair: true, s: x.pair, n: [num(), num()] as [string, string] }
      : { pair: false, s: x, n: num() },
  );
});
const allSections = computed(() => props.def.sections.flatMap((x) => ('pair' in x ? x.pair : [x])));
const itemTabs = computed(() => Object.keys(props.def.items));
// A card with a critical finding moves up beside the cause; amber ones stay, amber.
const upCards = computed(() => (cards.value?.cards ?? []).filter((c) => c.severity === 'critical'));
const restCards = computed(() =>
  (cards.value?.cards ?? []).filter((c) => c.severity !== 'critical'),
);

const window = computed<[number, number]>(() => {
  if (zoom.value) return [zoom.value.from, Math.min(zoom.value.to, Math.floor(Date.now() / 1000))];
  const end = Math.floor(Date.now() / 1000);
  return [end - props.range, end];
});
const zoomText = computed(() =>
  zoom.value ? `${clock(zoom.value.from)}–${clock(zoom.value.to)}` : null,
);
function onZoom(from: number, to: number) {
  setQuery({ from: String(from), to: String(to) }, true);
}

// ---- Header ------------------------------------------------------------------------
const filter = computed(() => page.data.value?.filter ?? null);
/** "All sites" as an option of its own, so the menu says it as a choice. */
const ALL = '\u0000all';
const siteOptions = computed(() =>
  filter.value
    ? [
        { value: ALL, label: t(filter.value.allKey) },
        ...filter.value.options.map((o) => ({
          value: o.value,
          label: o.label,
          ...(o.severity === 'critical'
            ? { dot: 'bg-critical' }
            : o.severity === 'warning'
              ? { dot: 'bg-warning' }
              : {}),
        })),
      ]
    : [],
);
const where = computed(() => {
  const a = app.value;
  if (a.where.address) return a.where.address;
  if (a.cluster.kind === 'kubernetes')
    return t('integrations.page.namespace', { namespace: a.where.group });
  return a.where.group
    ? t('integrations.page.hostProject', { host: a.where.host, project: a.where.group })
    : t('integrations.page.host', { host: a.where.host });
});
const rules = useLoader(() => api<AlertRuleList>('/alert-rules'));
onMounted(rules.load);
const firing = computed(() =>
  (rules.data.value?.rules ?? [])
    .filter((r) => r.service?.id === id.value)
    .reduce((s, r) => s + (r.firing ?? 0), 0),
);
const ruleCount = computed(
  () => (rules.data.value?.rules ?? []).filter((r) => r.service?.id === id.value).length,
);
const settingsOpen = ref(false);
/** The tabs of 1.5, each a drawer now; Alerts and Setup are in the header. */
const views = computed(() =>
  props.detail.page.tabs.filter((x) => x.view !== 'alerts' && x.id !== 'connection'),
);

// Notes the hero doesn't say (a setup hint, a missing grant): small, under it.
// A missing grant (ADR-134) in the application's own words when it has them
// (integrations.<type>.missing.<tab>.<panel>); a one-page view has no tabs to name.
function permissionLine(r: ApplicationReason) {
  if (r.code !== 'needs_permission' || typeof r.facts.tab !== 'string') return null;
  const own = `integrations.${app.value.type}.missing.${r.facts.tab.replace('/', '.')}`;
  return {
    key: te(own) ? own : 'appPage.needsPermission',
    values: { missing: r.facts.missing },
  };
}
// Under the hero: what it doesn't say. A calm hero also leaves out a setting's warning (Redis
// without a password): the list counts it, so the page says it here, in amber.
const notes = computed(() =>
  props.detail.reasons
    .filter(
      (r) =>
        (onePage.value
          ? r.severity === 'info' || (r.severity === 'warning' && hero.value?.severity === 'ok')
          : true) && r.code !== 'connected',
    )
    .map((r) => ({
      severity: r.severity,
      text: permissionLine(r) ?? reasonLine(r, app.value.cluster, (iso) => formatDateTime(iso)),
      command: typeof r.facts.command === 'string' && r.facts.command ? r.facts.command : null,
    })),
);

// ---- Drawers -------------------------------------------------------------------------
const drawer = computed<DrawerRef | null>(() =>
  parseDrawer(route.query.open, route.query.tab, itemTabs.value),
);
const itemDef = computed<ItemDef | null>(() =>
  drawer.value?.kind === 'item' ? (props.def.items[drawer.value.tab] ?? null) : null,
);
const navList = ref<string[]>([]);
function open(d: DrawerRef, siblings?: string[]) {
  if (siblings) navList.value = siblings;
  setQuery({ open: drawerParam(d), tab: undefined }, !drawer.value);
}
function close() {
  setQuery({ open: undefined, tab: undefined });
}
const drawerOpen = computed({
  get: () => !!drawer.value,
  set: (v: boolean) => {
    if (!v) close();
  },
});
function openItem(tab: string, item: string) {
  open({ kind: 'item', tab, id: item });
}
const servicePage = reactive({
  appId: '',
  clusterId: '',
  openItem,
  hasItem: (tab: string) => tab in props.def.items,
  openTab: (tab: string) => open({ kind: 'view', tab }),
});
provide(SERVICE_PAGE, servicePage);
watch(
  () => [id.value, app.value.cluster.id] as const,
  ([a, c]) => {
    servicePage.appId = a;
    servicePage.clusterId = c;
  },
  { immediate: true },
);

// The rows ↑ and ↓ move through: where the drawer was opened from, or its list on the page.
const siblings = computed<string[]>(() => {
  const d = drawer.value;
  if (!d) return [];
  if (navList.value.length) return navList.value;
  if (d.kind === 'view') return CARD_VIEWS.value;
  // The section the item is listed in: a rows section's rows, a flow column's nodes.
  for (const s of allSections.value) {
    if (s.kind === 'rows' && s.item === d.tab)
      return (pageData.value.panel('rows', s.panel)?.rows ?? []).map((r) => `${d.tab}:${r.id}`);
    if (s.kind === 'flow')
      for (const side of ['left', 'middle', 'right'] as const)
        if (s.open[side] === d.tab)
          return (pageData.value.panel('sankey', s.panel)?.[side] ?? [])
            .filter((n) => n.link)
            .map((n) => `${d.tab}:${n.id}`);
  }
  return [];
});
/** The flow node an item is, when a flow column opens its tab. */
function flowNode(tab: string, nodeId: string) {
  for (const s of allSections.value)
    if (s.kind === 'flow')
      for (const side of ['left', 'middle', 'right'] as const)
        if (s.open[side] === tab) {
          const n = pageData.value.panel('sankey', s.panel)?.[side]?.find((x) => x.id === nodeId);
          if (n) return n;
        }
  return null;
}
/** The row an item is, when a rows section opens its tab. */
function rowOf(tab: string, rowId: string) {
  for (const s of allSections.value)
    if (s.kind === 'rows' && s.item === tab) {
      const r = pageData.value.panel('rows', s.panel)?.rows.find((x) => x.id === rowId);
      if (r) return r;
    }
  return null;
}
const CARD_VIEWS = computed(() => (cards.value?.cards ?? []).map((c) => c.open));
function step(d: number) {
  const cur = drawer.value;
  if (!cur) return;
  const list = siblings.value;
  const i = list.indexOf(drawerParam(cur));
  if (i < 0 || !list.length) return;
  const next = list[(i + d + list.length) % list.length]!;
  setQuery({ open: next });
}

const itemPanels = useLoader(() => {
  const d = drawer.value!;
  if (d.kind === 'item')
    return api<ApplicationPanels>(
      `/applications/${id.value}/panels?tab=${encodeURIComponent(d.tab)}&${encodeURIComponent(d.tab)}=${encodeURIComponent(d.id)}&${common.value}`,
    );
  return api<ApplicationPanels>(
    `/applications/${id.value}/panels?tab=${encodeURIComponent(d.tab)}&${common.value}`,
  );
});
const alerting = ref(false);
watch(
  [drawer, () => props.range, site, zoom],
  ([d], [before]) => {
    if (!d) {
      navList.value = [];
      return;
    }
    if (!before || drawerParam(d) !== drawerParam(before as DrawerRef)) alerting.value = false;
    if (d.kind === 'view' && d.tab === 'alerts') return;
    void itemPanels.load();
  },
  { immediate: true },
);
/** The answer for this drawer only: another drawer's never shows while this one loads. */
const fresh = computed(
  () =>
    !!drawer.value && itemPanels.data.value?.tab === drawer.value.tab && !itemPanels.loading.value,
);
const drawerPanels = computed<Panel[]>(() =>
  fresh.value ? (itemPanels.data.value?.panels ?? []) : [],
);
const drawerTitle = computed(() => {
  const d = drawer.value;
  if (!d) return '';
  if (d.kind === 'view') {
    const tab = props.detail.page.tabs.find((x) => x.id === d.tab);
    return tab ? t(tab.title) : d.tab === 'connection' ? t('appPage.header.setup') : d.tab;
  }
  if (itemDef.value?.title) return itemDef.value.title(d.id, pageData.value);
  const node = flowNode(d.tab, d.id);
  if (node) return node.nameKey ? t(node.nameKey) : node.name;
  return rowOf(d.tab, d.id)?.name ?? d.id;
});
/** Faint mono words before the subtitle (a socket's path). */
const drawerPath = computed(() => {
  const d = drawer.value;
  return d?.kind === 'item' && itemDef.value?.path
    ? itemDef.value.path(d.id, pageData.value)
    : null;
});
const drawerEyebrow = computed(() => {
  const d = drawer.value;
  if (!d) return '';
  return d.kind === 'item' && itemDef.value
    ? t(itemDef.value.eyebrowKey)
    : t('appPage.drawer.view');
});
/** The line under an item's title, in the definition's words. */
const drawerSub = computed(() =>
  drawer.value?.kind === 'item' && props.def.drawerSub
    ? props.def.drawerSub(drawerPanels.value, t as never)
    : '',
);
/** The workload behind the item, for the green button. */
const workload = computed<PanelLink | null>(() => {
  for (const p of drawerPanels.value) {
    if (p.kind === 'cause') {
      const l = p.links.find((x) => x.kind === 'workload' || x.kind === 'container');
      if (l) return l as PanelLink;
    }
    if (p.kind === 'cards') {
      const c =
        p.items.find((x) => x.link && (x.severity === 'critical' || x.severity === 'warning'))
          ?.link ?? p.items.find((x) => x.link)?.link;
      if (c && (c.kind === 'workload' || c.kind === 'container')) return c as PanelLink;
    }
  }
  // The application behind a flow node (PHP-FPM behind a socket), when it is monitored (1.6.1).
  const d = drawer.value;
  const node = d?.kind === 'item' ? flowNode(d.tab, d.id) : null;
  if (node?.app) return node.app as PanelLink;
  return null;
});
const hasAlerts = computed(() => drawerPanels.value.some((p) => p.kind === 'scoped_alerts'));
function go(l: PanelLink) {
  const to = linkRoute(l, id.value, app.value.cluster.id);
  if (to) void router.push(to);
}
const heroOpen = () => hero.value?.open && go(hero.value.open as PanelLink);

const pills = ref<InstanceType<typeof JumpPills> | null>(null);
/** "See what broke": the hero's target is a section's id, or an element's. */
function see(target: string) {
  const ids = new Set(allSections.value.map((x) => x.id));
  pills.value?.go(ids.has(target) ? `sec-${target}` : target);
}
const jump = computed(() => props.def.jump.map((j) => ({ id: j.id, label: t(j.labelKey) })));
// Keep the page where it was when a drawer closes after a reload with ?open=.
watch(drawer, async (d, before) => {
  if (!d && before) await nextTick();
});
</script>

<template>
  <div
    class="app-page -m-4 flex min-h-full flex-col gap-[22px] bg-page-bg px-10 pt-[26px] pb-10 text-page-text max-md:px-4 max-md:pt-5 md:-m-6"
    data-testid="app-page"
    :data-app="def.type"
    data-app-page
  >
    <header class="flex flex-wrap items-center gap-3.5">
      <span
        class="flex size-[46px] shrink-0 items-center justify-center rounded-[13px] bg-page-panel shadow-page-panel"
      >
        <ServiceLogo :type="app.type" class="size-7" />
      </span>
      <div class="flex min-w-0 flex-col gap-px">
        <div class="flex min-w-0 items-center gap-2.5">
          <h1
            class="truncate text-[22px] font-bold tracking-[-0.01em]"
            data-testid="application-name"
          >
            {{ app.name }}
          </h1>
          <StatePill v-if="app.health === 'unknown'" data-testid="health">{{
            $t(healthKey(app))
          }}</StatePill>
        </div>
        <span class="truncate text-13 text-page-muted">
          {{ $t(productText(app).key, productText(app).values) }} · {{ app.cluster.name }} ·
          {{ where }}
        </span>
      </div>
      <div class="ml-auto flex flex-wrap items-center gap-2.5 text-14 max-md:ml-0 max-md:w-full">
        <ComboBox
          v-if="filter && filter.options.length"
          :model-value="site ?? ALL"
          :options="siteOptions"
          :label="$t('integrations.page.showing')"
          :placeholder="filter ? $t(filter.allKey) : undefined"
          variant="page"
          class="w-[150px]"
          testid="site-select"
          @update:model-value="(v) => setQuery({ site: v && v !== ALL ? v : undefined })"
        />
        <div
          role="group"
          :aria-label="$t('integrations.page.range')"
          class="flex gap-0.5 rounded-[11px] bg-page-panel p-1 shadow-page-panel"
        >
          <button
            v-for="r in ranges"
            :key="r.seconds"
            type="button"
            :aria-pressed="range === r.seconds && !zoom"
            :class="[
              'rounded-[8px] px-[11px] py-[5px] max-lg:min-h-11 max-lg:min-w-11',
              range === r.seconds && !zoom
                ? 'bg-page-hairline font-semibold text-page-text'
                : 'text-page-muted hover:text-page-text',
            ]"
            data-testid="range"
            @click="
              setQuery({
                range: r.seconds === 3600 ? undefined : String(r.seconds),
                from: undefined,
                to: undefined,
              })
            "
          >
            {{ r.label }}
          </button>
        </div>
        <button
          type="button"
          class="rounded-[11px] bg-page-panel px-3.5 py-[9px] text-page-text shadow-page-panel hover:bg-page-raised max-lg:min-h-11"
          data-testid="open-alerts"
          @click="open({ kind: 'view', tab: 'alerts' })"
        >
          {{ $t('appPage.header.alerts') }}
          <span :class="firing ? 'font-semibold text-page-red-text' : 'text-page-muted'">{{
            firing || ruleCount
          }}</span>
        </button>
        <button
          type="button"
          class="rounded-[11px] bg-page-panel px-3.5 py-[9px] text-page-muted shadow-page-panel hover:bg-page-raised hover:text-page-text max-lg:min-h-11"
          data-testid="open-setup"
          @click="open({ kind: 'view', tab: 'connection' })"
        >
          {{ $t('appPage.header.setup') }}
        </button>
      </div>
    </header>

    <ErrorState
      v-if="page.error.value && !page.data.value"
      inline
      :message="$t('integrations.panel.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <div
      v-else-if="!page.data.value"
      class="flex flex-col gap-[22px]"
      role="status"
      :aria-label="$t('common.loading')"
    >
      <div class="h-[180px] animate-pulse rounded-[22px] bg-page-panel" />
      <div class="h-[330px] animate-pulse rounded-[18px] bg-page-panel" />
    </div>

    <template v-else-if="onePage">
      <StatusHero v-if="hero" :panel="hero" @see="see" @open="heroOpen" />
      <ul
        v-if="notes.length"
        class="-mt-2 flex flex-col gap-2 px-1 text-13 text-page-muted"
        data-testid="notes"
      >
        <li v-for="(n, i) in notes" :key="i" class="flex flex-col gap-2">
          <span :class="n.severity === 'warning' ? 'text-page-amber' : ''">{{
            $t(n.text.key, n.text.values)
          }}</span>
          <CodeBlock
            v-if="n.command"
            wrap
            :code="n.command"
            :label="$t('applications.access.commandLabel')"
          />
        </li>
      </ul>
      <ViewsChart
        v-if="chart"
        :panel="chart"
        :view="view"
        :window="window"
        @update:view="(v) => setQuery({ view: v === 'status' ? undefined : v })"
        @zoom="onZoom"
      />
      <JumpPills
        ref="pills"
        :items="jump"
        :zoom-text="zoomText"
        @reset="setQuery({ from: undefined, to: undefined })"
      />

      <template v-for="(r, i) in sectionRows" :key="i">
        <div v-if="r.pair" class="grid items-start gap-[22px] lg:grid-cols-2">
          <AppSection
            v-for="(s, k) in r.s"
            :key="s.id"
            :def="s"
            :index="r.n[k]!"
            :page="pageData"
            :window="window"
            :type="app.type"
            :up-cards="upCards"
            :rest-cards="restCards"
            @open="open"
            @go="go"
          />
        </div>
        <AppSection
          v-else
          :def="r.s"
          :index="r.n"
          :page="pageData"
          :window="window"
          :type="app.type"
          :up-cards="upCards"
          :rest-cards="restCards"
          @open="open"
          @go="go"
        />
      </template>
    </template>

    <!-- Every view the tabs had (1.5), one click away: nothing they showed is lost. -->
    <nav
      v-if="page.data.value && views.length"
      class="flex flex-wrap items-center gap-x-1 gap-y-1 px-1 text-13 text-page-muted"
      :aria-label="$t('appPage.views.label')"
      data-testid="all-views"
    >
      <span class="mr-2">{{ $t('appPage.views.label') }}</span>
      <template v-for="(v, i) in views" :key="v.id">
        <span v-if="i" aria-hidden="true">·</span>
        <button
          type="button"
          class="rounded-[8px] px-1.5 py-1 hover:bg-page-raised hover:text-page-text max-lg:min-h-11 max-lg:min-w-11"
          data-testid="all-views-item"
          :data-view="v.id"
          @click="open({ kind: 'view', tab: v.id })"
        >
          {{ $t(v.title) }}
        </button>
      </template>
    </nav>

    <ul
      v-if="page.data.value && !onePage && notes.length"
      class="flex flex-col gap-2.5 rounded-[18px] bg-page-panel px-6 py-5 shadow-page-panel"
      data-testid="reasons"
    >
      <li v-for="(n, i) in notes" :key="i" class="flex flex-col gap-2 text-14" data-testid="reason">
        <span
          :style="{
            color:
              n.severity === 'critical'
                ? 'var(--page-red-text)'
                : n.severity === 'warning'
                  ? 'var(--page-amber)'
                  : 'var(--page-text)',
          }"
          >{{ $t(n.text.key, n.text.values) }}</span
        >
        <CodeBlock
          v-if="n.command"
          wrap
          :code="n.command"
          :label="$t('applications.access.commandLabel')"
          data-testid="reason-command"
        />
      </li>
    </ul>
    <div
      v-if="page.data.value && !onePage"
      class="grid gap-3.5 md:grid-cols-2 md:items-start"
      data-testid="panels"
    >
      <ServicePanel
        v-for="p in panels"
        :key="p.id"
        :panel="p"
        :window="window"
        :class="['min-w-0', p.span === 2 ? 'md:col-span-2' : '']"
        @changed="page.load"
      />
    </div>

    <AppDrawer
      v-if="drawer"
      v-model:open="drawerOpen"
      :eyebrow="drawerEyebrow"
      :title="drawerTitle"
      :wide="drawer.kind === 'view'"
      :nav="siblings.length > 1"
      @prev="step(-1)"
      @next="step(1)"
    >
      <template v-if="drawer.kind === 'item' && (drawerSub || drawerPath)" #sub
        ><span v-if="drawerPath" class="font-mono text-page-faint" data-testid="drawer-path">{{
          drawerPath
        }}</span
        ><template v-if="drawerPath && drawerSub"> · </template>{{ drawerSub }}</template
      >
      <div
        v-if="drawer.kind === 'view' && drawer.tab === 'alerts'"
        class="flex"
        data-testid="alerts-tab"
      >
        <ServiceAlerts :app="app" />
      </div>
      <ErrorState
        v-else-if="itemPanels.error.value && !itemPanels.data.value"
        inline
        :message="$t('integrations.panel.error')"
        :retrying="itemPanels.loading.value"
        @retry="itemPanels.load"
      />
      <div
        v-else-if="!fresh"
        class="h-40 animate-pulse rounded-[16px] bg-page-panel"
        role="status"
        :aria-label="$t('common.loading')"
      />
      <component
        :is="itemDef.body"
        v-else-if="drawer.kind === 'item' && itemDef?.body"
        :panels="drawerPanels"
        :window="window"
        :alerting="alerting"
        :markers="chart?.markers ?? []"
        :self="`${drawer.tab}:${drawer.id}`"
        @open="openItem"
        @zoom="onZoom"
      />
      <ItemDrawerBody
        v-else-if="drawer.kind === 'item'"
        :panels="drawerPanels"
        :window="window"
        :alerting="alerting"
        :markers="chart?.markers ?? []"
        :self="`${drawer.tab}:${drawer.id}`"
        @open="openItem"
        @zoom="onZoom"
      />
      <template v-else>
        <div
          v-if="drawer.tab === 'connection'"
          class="flex flex-wrap gap-2.5"
          data-testid="setup-actions"
        >
          <RouterLink :to="serviceMapLink(app)" class="app-secondary">{{
            $t('integrations.page.openMap')
          }}</RouterLink>
          <button
            type="button"
            class="app-secondary"
            data-testid="open-settings"
            @click="settingsOpen = true"
          >
            {{ $t('integrations.page.settings') }}
          </button>
          <span class="self-center text-13 text-page-muted">{{
            $t('integrations.page.since', { at: formatDateTime(app.monitoredSince) })
          }}</span>
        </div>
        <section
          v-if="drawer.tab === 'connection' && detail.collectorCommand"
          class="flex flex-col gap-2"
          data-testid="collector-command"
        >
          <h3 class="text-[15px] font-semibold">
            {{ $t('integrations.page.startCollector', { host: app.where.host }) }}
          </h3>
          <CodeBlock
            wrap
            :code="detail.collectorCommand"
            :label="$t('applications.access.commandLabel')"
          />
        </section>
        <div class="grid gap-3.5 lg:grid-cols-2 lg:items-start" data-testid="drawer-list">
          <template v-for="p in drawerPanels" :key="p.id">
            <SortableTable
              v-if="p.kind === 'table'"
              :panel="p as PanelOf<'table'>"
              class="lg:col-span-2"
              @open="(r) => r.link && r.link.kind === 'item' && openItem(r.link.tab, r.link.id)"
            />
            <ServicePanel
              v-else
              :panel="p"
              :window="window"
              :class="['min-w-0', p.span === 2 ? 'lg:col-span-2' : '']"
              @changed="itemPanels.load"
            />
          </template>
        </div>
        <p v-if="drawer.tab === 'connection'" class="text-12 text-page-muted">
          {{ $t('integrations.page.mcp.body') }}
          <code class="font-mono text-page-text">get_application</code>
        </p>
      </template>
      <template v-if="drawer.kind === 'item' && (workload || hasAlerts)" #footer>
        <button
          v-if="workload"
          type="button"
          class="app-cta app-go flex-1 py-3"
          data-testid="drawer-open-workload"
          @click="go(workload)"
        >
          {{ $t('appPage.hero.open', { name: workload.name }) }}
        </button>
        <button
          v-if="hasAlerts"
          type="button"
          class="app-secondary flex-1 bg-page-raised py-3"
          :aria-expanded="alerting"
          data-testid="drawer-alert"
          @click="alerting = !alerting"
        >
          {{ $t(itemDef?.alertKey ?? 'appPage.drawer.alert') }}
        </button>
      </template>
    </AppDrawer>
    <SettingsDrawer
      v-if="settingsOpen"
      v-model:open="settingsOpen"
      :app="app"
      @changed="emit('changed')"
    />
  </div>
</template>
