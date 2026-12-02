<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type {
  AlertRuleList,
  ApplicationDetail,
  ApplicationPanels,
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
import { clock, drawerParam, panelOf, parseDrawer, type DrawerRef } from '@/lib/app-page';
import { healthKey, productText, reasonLine, serviceMapLink } from '@/lib/applications';
import { formatDateTime } from '@/lib/format';
import type { PanelOf } from '@/lib/panels';
import { linkRoute, type PanelLink } from '@/lib/service-links';
import { SERVICE_PAGE } from '@/lib/service-page';
import AppDrawer from './AppDrawer.vue';
import CausesList from './CausesList.vue';
import FlowDiagram from './FlowDiagram.vue';
import ItemDrawerBody from './ItemDrawerBody.vue';
import JumpPills from './JumpPills.vue';
import SectionHeader from './SectionHeader.vue';
import SortableTable from './SortableTable.vue';
import StateRows from './StateRows.vue';
import StatePill from './StatePill.vue';
import StatusHero from './StatusHero.vue';
import SummaryCards from './SummaryCards.vue';
import ViewsChart from './ViewsChart.vue';

// The Nginx page on one scroll (1.6, ADR-252; the designs NginxNew and NginxDrawer): the header
// with the site, the range, Alerts and Setup; the status; the chart and its views (drag to zoom
// every section); the section pills; where requests go; the URLs and why they fail; everything
// else. Every row, ribbon and card opens a drawer whose address can be linked (?open=); the
// earlier tabs open as wide drawers, so nothing they showed is lost.
const props = defineProps<{
  detail: ApplicationDetail;
  range: number;
  ranges: { seconds: number; label: string }[];
}>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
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
const hero = computed(() => panelOf(panels.value, 'hero'));
const chart = computed(() => panelOf(panels.value, 'chart'));
const flow = computed(() => panelOf(panels.value, 'sankey'));
const urls = computed(() => panelOf(panels.value, 'rows'));
const causes = computed(() => panelOf(panels.value, 'causes'));
const cards = computed(() => panelOf(panels.value, 'summaries'));
/** Without the logs (ingress-nginx's metrics, or eBPF): the Overview's panels. */
const onePage = computed(() => !!hero.value);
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
const notes = computed(() =>
  props.detail.reasons
    .filter((r) => (onePage.value ? r.severity === 'info' : true) && r.code !== 'connected')
    .map((r) => ({
      severity: r.severity,
      text: reasonLine(r, app.value.cluster, (iso) => formatDateTime(iso)),
      command: typeof r.facts.command === 'string' && r.facts.command ? r.facts.command : null,
    })),
);

// ---- Drawers -------------------------------------------------------------------------
const drawer = computed<DrawerRef | null>(() => parseDrawer(route.query.open, route.query.tab));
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
const ITEM_KIND: Record<string, string> = {
  site: 'site',
  pattern: 'pattern',
  upstream: 'upstream',
  client: 'client',
};
function openItem(tab: string, item: string) {
  open({ kind: 'item', tab: ITEM_KIND[tab] ?? tab, id: item });
}
const servicePage = reactive({
  appId: '',
  clusterId: '',
  openItem,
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
  if (d.tab === 'pattern') return (urls.value?.rows ?? []).map((r) => `pattern:${r.id}`);
  if (d.tab === 'upstream')
    return (flow.value?.right ?? []).filter((n) => n.link).map((n) => `upstream:${n.id}`);
  if (d.tab === 'site')
    return (flow.value?.left ?? []).filter((n) => n.link).map((n) => `site:${n.id}`);
  return [];
});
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
  if (d.tab === 'pattern') {
    const sp = d.id.indexOf(' ');
    return sp > 0 ? d.id.slice(sp + 1) : d.id;
  }
  // An upstream as the flow names it (a socket by what listens there, 1.6.1).
  if (d.tab === 'upstream') return flow.value?.right.find((n) => n.id === d.id)?.name ?? d.id;
  return d.id;
});
/** A socket's path, said under the drawer's title. */
const drawerPath = computed(() => {
  const d = drawer.value;
  return d?.kind === 'item' && d.tab === 'upstream'
    ? (flow.value?.right.find((n) => n.id === d.id)?.sub ?? null)
    : null;
});
const drawerEyebrow = computed(() => {
  const d = drawer.value;
  if (!d) return '';
  return d.kind === 'item' ? t(`integrations.nginx.item.${d.tab}`) : t('appPage.drawer.view');
});
/** "610 requests a second · 11% 5xx · p95 840 ms · 3 servers", from the item's own tiles. */
const drawerSub = computed(() => {
  const tiles =
    (drawerPanels.value.find((p) => p.kind === 'stat') as PanelOf<'stat'> | undefined)?.tiles ?? [];
  const get = (k: string) => tiles.find((x) => x.id === k)?.value;
  const parts: string[] = [];
  const rps = get('rps');
  if (typeof rps === 'number')
    parts.push(
      t('appPage.drawer.rps', {
        n: rps >= 10 ? Math.round(rps).toLocaleString('en') : Math.round(rps * 10) / 10,
      }),
    );
  const r5 = get('5xx');
  if (typeof r5 === 'number' && r5 > 0)
    parts.push(t('appPage.drawer.r5', { pct: Math.round(r5 * 1000) / 10 }));
  const p95 = get('p95');
  if (typeof p95 === 'number')
    parts.push(
      t('appPage.drawer.p95', {
        v: p95 >= 1 ? `${Math.round(p95 * 10) / 10} s` : `${Math.round(p95 * 1000)} ms`,
      }),
    );
  const servers = (
    drawerPanels.value.find((p) => p.kind === 'cards') as PanelOf<'cards'> | undefined
  )?.items.length;
  if (servers) parts.push(t('appPage.drawer.servers', { n: servers }, servers));
  return parts.join(' · ');
});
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
  // The application listening on a socket (PHP-FPM), when it is monitored (1.6.1).
  const d = drawer.value;
  const node =
    d?.kind === 'item' && d.tab === 'upstream'
      ? flow.value?.right.find((n) => n.id === d.id)
      : null;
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
const SECTION: Record<string, string> = {
  causes: 'sec-causes',
  urls: 'sec-urls',
  flow: 'sec-flow',
  cards: 'sec-cards',
};
function see(target: string) {
  pills.value?.go(SECTION[target] ?? target);
}
const jump = computed(() => [
  { id: 'sec-flow', label: t('appPage.nginx.flow') },
  { id: 'sec-urls', label: t('appPage.nginx.urls') },
  { id: 'sec-causes', label: t('appPage.nginx.causes') },
  { id: 'card-clients', label: t('appPage.nginx.clients') },
  { id: 'card-nginx', label: t('appPage.nginx.itself') },
]);
function openFlow(side: 'left' | 'right', nodeId: string) {
  const list = side === 'left' ? flow.value?.left : flow.value?.right;
  const tab = side === 'left' ? 'site' : 'upstream';
  open(
    { kind: 'item', tab, id: nodeId },
    (list ?? []).filter((n) => n.link).map((n) => `${tab}:${n.id}`),
  );
}
function openCause(causeId: string) {
  const l = causes.value?.items.find((x) => x.id === causeId)?.link;
  if (l && l.kind === 'item') open({ kind: 'item', tab: l.tab, id: l.id });
}
// Keep the page where it was when a drawer closes after a reload with ?open=.
watch(drawer, async (d, before) => {
  if (!d && before) await nextTick();
});
</script>

<template>
  <div
    class="app-page -m-4 flex min-h-full flex-col gap-[22px] bg-page-bg px-10 pt-[26px] pb-10 text-page-text max-md:px-4 max-md:pt-5 md:-m-6"
    data-testid="nginx-page"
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
          <span>{{ $t(n.text.key, n.text.values) }}</span>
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

      <section
        id="sec-flow"
        class="flex [scroll-margin-top:calc(var(--app-bar-h,64px)+8px)] flex-col gap-3.5"
        aria-labelledby="h-flow"
      >
        <SectionHeader
          id="h-flow"
          index="01"
          :title="$t('appPage.nginx.flow')"
          :subtitle="$t('appPage.nginx.flowSub')"
          :hint="$t('appPage.nginx.flowHint')"
        />
        <FlowDiagram v-if="flow" :panel="flow" @open="openFlow" />
      </section>

      <div class="grid items-start gap-[22px] lg:grid-cols-2">
        <section
          id="sec-urls"
          class="flex min-w-0 [scroll-margin-top:calc(var(--app-bar-h,64px)+8px)] flex-col gap-3.5"
          aria-labelledby="h-urls"
        >
          <SectionHeader
            id="h-urls"
            index="02"
            :title="$t('appPage.nginx.urls')"
            :subtitle="$t('appPage.nginx.urlsSub')"
          />
          <StateRows
            v-if="urls"
            :panel="urls"
            @open="
              (r) =>
                open(
                  { kind: 'item', tab: 'pattern', id: r },
                  urls!.rows.map((x) => `pattern:${x.id}`),
                )
            "
            @all="open({ kind: 'view', tab: 'urls' })"
          />
        </section>
        <section
          id="sec-causes"
          class="flex min-w-0 [scroll-margin-top:calc(var(--app-bar-h,64px)+8px)] flex-col gap-3.5"
          aria-labelledby="h-causes"
        >
          <SectionHeader
            id="h-causes"
            index="03"
            :title="$t('appPage.nginx.causes')"
            :subtitle="$t('appPage.nginx.causesSub')"
          />
          <CausesList v-if="causes" :panel="causes" :window="window" @open="openCause" />
          <SummaryCards
            v-if="upCards.length"
            :cards="upCards"
            class="!grid-cols-1"
            @open="(v) => open({ kind: 'view', tab: v })"
          />
        </section>
      </div>

      <section
        id="sec-cards"
        class="flex [scroll-margin-top:calc(var(--app-bar-h,64px)+8px)] flex-col gap-3.5"
        aria-labelledby="h-cards"
      >
        <SectionHeader id="h-cards" index="04" :title="$t('appPage.nginx.else')" />
        <SummaryCards :cards="restCards" @open="(v) => open({ kind: 'view', tab: v })" />
      </section>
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
          {{ $t(`appPage.drawer.alertOn.${drawer.tab}`) }}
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
