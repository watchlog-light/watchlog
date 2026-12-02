<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowLeft, Database, Network, PauseCircle, Settings2 } from '@lucide/vue';
import type { ApplicationDetail, ApplicationPanels } from '@watchlog/api-types';
import { computed, onMounted, provide, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, api } from '@/api/client';
import ServiceAlerts from '@/components/applications/ServiceAlerts.vue';
import CausePanel from '@/components/causes/CausePanel.vue';
import AppPage from '@/components/app-page/AppPage.vue';
import { appPageOf } from '@/apps';
import SettingsDrawer from '@/components/applications/SettingsDrawer.vue';
import ServicePanel from '@/components/panels/ServicePanel.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import CodeBlock from '@/components/ui/CodeBlock.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonChart from '@/components/ui/SkeletonChart.vue';
import SkeletonDetailHeader from '@/components/ui/SkeletonDetailHeader.vue';
import LockedControl from '@/components/ui/LockedControl.vue';
import { KIND_LOGO } from '@/components/ui/kindLogos';
import { ServiceLogo } from '@/components/ui/serviceLogos';
import { useLoader } from '@/composables/useLoader';
import {
  connectedLink,
  healthKey,
  productText,
  reasonLine,
  serviceMapLink,
  serviceName,
} from '@/lib/applications';
import { formatDateTime } from '@/lib/format';
import { PAGE_RANGES, panelSlots, rangeOf, SEVERITY_DOT, SEVERITY_TOKEN } from '@/lib/panels';
import {
  itemRoute,
  linkRoute,
  queueRoute,
  statementRoute,
  type PanelLink,
} from '@/lib/service-links';
import { SERVICE_PAGE } from '@/lib/service-page';
import { formatDuration } from '@/lib/units';
import { offeredRanges } from '@/lib/ranges';
import { useAuthStore } from '@/stores/auth';
import { useToastStore } from '@/stores/toast';

// A monitored service (SPEC §4.12, ADR-135; the mock-up's detail): the header with its
// own time range, "What WatchLog sees" (ADR-137), the integration's tabs (?tab=) with
// their panels in a two-column grid, then the workloads that connect to it and the MCP
// hint. A service whose integration hasn't landed has the generic Overview.
const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const id = computed(() => String(route.params.id));
// The demo answers at most its limit (ADR-122): longer ranges aren't offered, and a link
// asking for one gets the longest that is.
const ranges = computed(() => offeredRanges(PAGE_RANGES, auth.demoMaxRangeS));
const range = computed(() => {
  const r = rangeOf(route.query.range);
  return ranges.value.some((x) => x.seconds === r)
    ? r
    : ranges.value[ranges.value.length - 1]!.seconds;
});

const page = useLoader(() =>
  api<ApplicationDetail>(`/applications/${id.value}?range=${range.value}`),
);
const app = computed(() => page.data.value?.application);
const tabs = computed(() => page.data.value?.page.tabs ?? []);
const tab = computed(() => {
  const asked = typeof route.query.tab === 'string' ? route.query.tab : '';
  return tabs.value.find((x) => x.id === asked)?.id ?? tabs.value[0]?.id ?? 'overview';
});
// The period chosen on a database's Waits chart (1.2): ?from=&to= in unix seconds.
const period = computed(() => {
  const from = Number(route.query.from);
  const to = Number(route.query.to);
  return tab.value === 'waits' && Number.isFinite(from) && Number.isFinite(to) && to > from
    ? { from: Math.floor(from), to: Math.floor(to) }
    : null;
});
// The chips that filter a whole tab (1.5: Nginx's sites, ?site=). The answer names its
// parameter; a link that already carries one is read before the first answer arrives. The
// choice stays in the address, so it survives switching tabs (setQuery keeps the query).
const FILTER_PARAMS = ['site'];
const filterParam = ref<string | null>(null);
const filterQuery = computed(() =>
  [...new Set([...FILTER_PARAMS, ...(filterParam.value ? [filterParam.value] : [])])]
    .map((n) => {
      const v = route.query[n];
      return typeof v === 'string' && v ? `&${encodeURIComponent(n)}=${encodeURIComponent(v)}` : '';
    })
    .join(''),
);
const panels = useLoader(() =>
  api<ApplicationPanels>(
    `/applications/${id.value}/panels?tab=${encodeURIComponent(tab.value)}&range=${range.value}${
      period.value ? `&from=${period.value.from}&to=${period.value.to}` : ''
    }${filterQuery.value}`,
  ),
);
const filter = computed(() => panels.data.value?.filter ?? null);
watch(filter, (f) => {
  if (f) filterParam.value = f.param;
});
// The chosen chip: the address's value (at once on a click), or all.
const chosenFilter = computed(() => {
  const f = filter.value;
  if (!f) return null;
  const v = route.query[f.param];
  return typeof v === 'string' && v ? v : null;
});
function chooseFilter(value: string | null) {
  if (filter.value) setQuery({ [filter.value.param]: value ?? undefined });
}
function choosePeriod(from: number, to: number) {
  setQuery({ from: String(from), to: String(to) });
}
/** The last N minutes, or the whole range (null): the buttons beside the Waits chart. */
function lastMinutes(m: number | null) {
  if (m === null) return setQuery({ from: undefined, to: undefined });
  const to = Math.floor(Date.now() / 1000);
  choosePeriod(to - m * 60, to);
}
const periodText = computed(() =>
  period.value ? `${formatClock(period.value.from)}–${formatClock(period.value.to)}` : '',
);
function formatClock(unix: number) {
  return new Date(unix * 1000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}
// The page's window, for the charts' x axis: the same alignment as the server's.
const window = computed<[number, number]>(() => {
  const end = Math.floor(Date.now() / 1000);
  return [end - range.value, end];
});

const notFound = computed(
  () => page.error.value instanceof ApiError && page.error.value.status === 404,
);

// An application with a page on one scroll draws it with its definition (1.6, ADR-252; 1.7:
// web/src/apps/<type>/page.ts) and loads its own sections; a paused one keeps the tabs' page.
const onePageDef = computed(() => {
  const d = page.data.value;
  if (!d?.page.onePage || d.application.reason.code === 'paused') return null;
  return appPageOf(d.application.type) ?? null;
});
const onePage = computed(() => !!onePageDef.value);
const loadPanels = () => (onePage.value ? Promise.resolve() : panels.load());
onMounted(async () => {
  await page.load();
  if (page.data.value) await loadPanels();
});
watch(range, () => {
  void page.load();
  void loadPanels();
});
// One request when the tab and the filter change together (a link to another tab's site).
watch([tab, period, filterQuery], () => void loadPanels());
watch(id, async () => {
  await page.load();
  void loadPanels();
});

function setQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } });
}

const where = computed(() => {
  const a = app.value;
  if (!a) return '';
  if (a.where.address) return a.where.address;
  if (a.cluster.kind === 'kubernetes')
    return t('integrations.page.namespace', { namespace: a.where.group });
  return a.where.group
    ? t('integrations.page.hostProject', { host: a.where.host, project: a.where.group })
    : t('integrations.page.host', { host: a.where.host });
});

const HEALTH_STYLE = {
  ok: 'bg-ok/15 text-ok-text',
  warning: 'bg-warning/15 text-warning-text',
  critical: 'bg-critical/15 text-critical-text',
  unknown: 'bg-surface-3 text-text-muted',
} as const;
// A missing grant or setting (ADR-134): one panel's says what it shows and how to fix it, as
// the panel itself does; a whole tab's is named by the tab's title, never its id.
function permissionLine(r: { code: string; facts: Record<string, unknown> }) {
  if (r.code !== 'needs_permission' || typeof r.facts.tab !== 'string') return null;
  const tab = r.facts.tab;
  const own = `integrations.${app.value!.type}.missing.${tab.replace('/', '.')}`;
  if (tab.includes('/') && te(own)) return { key: own, values: { missing: r.facts.missing } };
  const title = tabs.value.find((x) => x.id === tab.split('/')[0])?.title;
  return title
    ? {
        key: 'applications.reason.needsPermission',
        values: { tab: t(title), missing: r.facts.missing },
      }
    : null;
}
const reasons = computed(() =>
  (page.data.value?.reasons ?? []).map((r) => {
    const f = r.facts;
    const links: { to: ReturnType<typeof linkRoute>; key: string; name: string }[] = [];
    // A queue's finding (1.1.0): its page, then the workload or container it points to.
    if (typeof f.queueRaw === 'string' && f.queueRaw)
      links.push({
        to: queueRoute(id.value, typeof f.vhost === 'string' ? f.vhost : '/', f.queueRaw),
        key: 'integrations.rabbitmq.panels.openQueue',
        name: String(f.queue ?? f.queueRaw),
      });
    // 1.4: the operation shape, the key prefix or the stream group a finding names, first.
    if (typeof f.shape === 'string' && f.shape)
      links.push({
        to: statementRoute(id.value, f.shape),
        key: 'integrations.mongodb.panels.openShape',
        name: '',
      });
    if (typeof f.prefix === 'string' && f.prefix && app.value?.type === 'redis')
      links.push({
        to: itemRoute(id.value, 'prefix', f.prefix.replace(/\*$/, '')),
        key: 'integrations.redis.panels.openPrefix',
        name: f.prefix,
      });
    if (typeof f.stream === 'string' && typeof f.group === 'string')
      links.push({
        to: itemRoute(id.value, 'group', `${f.stream}\u0000${f.group}`),
        key: 'integrations.redis.panels.openGroup',
        name: f.group,
      });
    for (const l of r.links ?? []) {
      if (l.kind !== 'workload' && l.kind !== 'container') continue;
      const to = linkRoute(l as PanelLink, id.value, app.value!.cluster.id);
      if (to) links.push({ to, key: 'integrations.rabbitmq.panels.openName', name: l.name });
      if (links.length >= 3) break;
    }
    return {
      code: r.code,
      severity: r.severity,
      text: permissionLine(r) ?? reasonLine(r, app.value!.cluster, (iso) => formatDateTime(iso)),
      // When a growing queue takes memory to the high watermark at this rate.
      watermark:
        typeof f.watermarkIn === 'number' && f.watermarkIn > 0
          ? formatDuration(f.watermarkIn)
          : null,
      links,
      // A command or configuration to apply (stub_status, ingress-nginx's metrics).
      command: typeof f.command === 'string' && f.command ? f.command : null,
    };
  }),
);
// What the panels need to link (1.1.0): this service and its cluster.
const servicePage = reactive({ appId: '', clusterId: '' });
provide(SERVICE_PAGE, servicePage);
watch(
  () => [id.value, app.value?.cluster.id] as const,
  ([a, c]) => {
    servicePage.appId = a;
    servicePage.clusterId = c ?? '';
  },
  { immediate: true },
);
// Everything connected and nothing else to say (1.1.1): one muted line under the header.
const allWell = computed(
  () =>
    reasons.value.length === 1 &&
    reasons.value[0]!.code === 'connected' &&
    reasons.value[0]!.severity === 'ok',
);
// A page with a Clients tab shows who connects there, not under the panels (1.1.1).
const hasClientsTab = computed(() => tabs.value.some((x) => x.id === 'clients'));
const slots = computed(() => panelSlots(panels.data.value?.panels ?? []));
// The service's alerts are a tab of their own where the page has one (RabbitMQ, 1.1.0).
const alertsTab = computed(() => tabs.value.some((x) => x.view === 'alerts'));
const inAlertsTab = computed(() => tabs.value.find((x) => x.id === tab.value)?.view === 'alerts');
const connected = computed(() => page.data.value?.connected ?? null);
const settingsOpen = ref(false);

const toast = useToastStore();
const resuming = ref(false);
async function resume() {
  resuming.value = true;
  try {
    await api(`/applications/${id.value}`, { method: 'PATCH', body: { paused: false } });
    toast.show(t('integrations.page.paused.resumed', { name: app.value!.name }));
    await page.load();
    void panels.load();
  } catch (err) {
    toast.show(err instanceof ApiError ? err.message : String(err), 'warning');
  } finally {
    resuming.value = false;
  }
}
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="application">
    <RouterLink
      v-if="!onePage"
      :to="{ name: 'applications' }"
      class="inline-flex items-center gap-1.5 self-start text-13 text-text-muted hover:text-text max-lg:min-h-11"
    >
      <ArrowLeft class="size-4" aria-hidden="true" />{{ $t('nav.applications') }}
    </RouterLink>

    <EmptyState
      v-if="notFound"
      :icon="Database"
      :title="$t('integrations.page.notFound.title')"
      :description="$t('integrations.page.notFound.description')"
      :action-label="$t('nav.applications')"
      :action-to="{ name: 'applications' }"
    />
    <ErrorState
      v-else-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('integrations.page.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <SkeletonDetailHeader v-if="page.skeleton.value" :label="$t('common.loading')" />

    <template v-else-if="app && onePage">
      <AppPage
        :detail="page.data.value!"
        :def="onePageDef!"
        :range="range"
        :ranges="ranges"
        @changed="page.load"
      />
    </template>
    <template v-else-if="app">
      <header class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex min-w-0 items-center gap-3.5">
          <span
            class="flex size-14 shrink-0 items-center justify-center rounded-[14px] border border-border bg-surface-1"
          >
            <ServiceLogo :type="app.type" class="size-8.5" />
          </span>
          <div class="flex min-w-0 flex-col gap-1.5">
            <div class="flex flex-wrap items-center gap-2.5">
              <h2
                class="font-mono text-20 font-semibold break-all text-text"
                data-testid="application-name"
              >
                {{ app.name }}
              </h2>
              <span
                :class="[
                  'inline-flex h-5.5 items-center rounded-full px-2.5 text-12 font-semibold',
                  HEALTH_STYLE[app.health],
                ]"
                data-testid="health"
                >{{ $t(healthKey(app)) }}</span
              >
            </div>
            <span class="flex flex-wrap items-center gap-1.5 text-13 text-text-muted">
              {{ $t(productText(app).key, productText(app).values) }} ·
              <component :is="KIND_LOGO[app.cluster.kind]" class="size-3.5" aria-hidden="true" />
              {{ app.cluster.name }} · {{ where }} ·
              {{ $t('integrations.page.since', { at: formatDateTime(app.monitoredSince) }) }}
            </span>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div
            role="group"
            :aria-label="$t('integrations.page.range')"
            class="flex gap-0.5 rounded-control border border-border bg-surface-1 p-0.5"
          >
            <button
              v-for="r in ranges"
              :key="r.seconds"
              type="button"
              :aria-pressed="range === r.seconds"
              :class="[
                'h-8 rounded-[6px] border px-2.5 text-12 font-medium max-lg:min-h-11 max-lg:min-w-11',
                range === r.seconds
                  ? 'border-border-strong bg-surface-3 text-text'
                  : 'border-transparent text-text-muted hover:text-text',
              ]"
              data-testid="range"
              @click="setQuery({ range: r.seconds === 3600 ? undefined : String(r.seconds) })"
            >
              {{ r.label }}
            </button>
          </div>
          <RouterLink
            :to="serviceMapLink(app)"
            class="inline-flex h-10 items-center gap-2 rounded-control border border-border-strong bg-surface-1 px-3.5 text-13 font-medium text-text hover:bg-surface-2 max-lg:h-11"
            data-testid="open-service-map"
          >
            <Network class="size-4" aria-hidden="true" />{{ $t('integrations.page.openMap') }}
          </RouterLink>
          <button
            type="button"
            class="inline-flex h-10 items-center gap-2 rounded-control border border-border-strong bg-surface-1 px-3.5 text-13 font-medium text-text hover:bg-surface-2 max-lg:h-11"
            data-testid="open-settings"
            @click="settingsOpen = true"
          >
            <Settings2 class="size-4" aria-hidden="true" />{{ $t('integrations.page.settings') }}
          </button>
        </div>
      </header>

      <!-- Paused: why nothing new arrives, and the way back (on the list too). -->
      <section
        v-if="app.reason.code === 'paused'"
        class="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-warning/40 bg-warning/5 px-4 py-3.5 sm:px-5"
        data-testid="paused"
      >
        <PauseCircle class="size-5 shrink-0 text-warning-text" aria-hidden="true" />
        <div class="flex min-w-0 flex-[1_1_18rem] flex-col gap-0.5">
          <span class="text-14 font-semibold text-text">{{
            $t('integrations.page.paused.title')
          }}</span>
          <span class="text-13 text-text-muted">{{
            app.reason.facts.by && app.reason.facts.at
              ? $t('integrations.page.paused.by', {
                  by: app.reason.facts.by,
                  at: formatDateTime(String(app.reason.facts.at)),
                })
              : $t('integrations.page.paused.unknown')
          }}</span>
          <span v-if="!auth.canManage" class="text-13 text-text-muted">{{
            $t('integrations.page.paused.howTo')
          }}</span>
        </div>
        <LockedControl>
          <BaseButton :loading="resuming" data-testid="resume" @click="resume">
            {{ $t('integrations.page.paused.resume') }}
          </BaseButton>
        </LockedControl>
      </section>

      <p
        v-if="allWell"
        class="-mt-2 flex items-center gap-2 text-13 text-text-muted"
        data-testid="reasons-ok"
      >
        <span class="size-2 rounded-full bg-ok" aria-hidden="true" />{{
          $t(reasons[0]!.text.key, reasons[0]!.text.values)
        }}
      </p>
      <section
        v-else
        :aria-label="$t('integrations.page.sees')"
        class="flex flex-col gap-2.5 rounded-card border border-border bg-surface-1 px-4 py-3.5 sm:px-5"
        data-testid="reasons"
      >
        <span class="text-12 font-semibold tracking-wider text-text-muted uppercase">{{
          $t('integrations.page.sees')
        }}</span>
        <ul class="flex flex-col gap-2">
          <li
            v-for="(r, i) in reasons"
            :key="i"
            class="grid grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-2.5"
            data-testid="reason"
          >
            <span
              class="mt-1.5 size-2.5 rounded-full"
              :style="{
                background: `var(${SEVERITY_TOKEN[r.severity]})`,
                boxShadow: `0 0 0 4px color-mix(in srgb, var(${SEVERITY_TOKEN[r.severity]}) 18%, transparent)`,
              }"
              aria-hidden="true"
            />
            <span class="flex min-w-0 flex-col gap-2 text-14 leading-relaxed text-text">
              <span class="[overflow-wrap:anywhere]">
                <span class="sr-only">{{ $t(`integrations.severity.${r.severity}`) }}: </span>
                {{ $t(r.text.key, r.text.values) }}
                <template v-if="r.watermark">
                  {{ $t('integrations.rabbitmq.panels.watermarkIn', { d: r.watermark }) }}</template
                >
              </span>
              <span v-if="r.links.length" class="flex flex-wrap gap-x-4 gap-y-1 text-13">
                <RouterLink
                  v-for="(l, j) in r.links"
                  :key="j"
                  :to="l.to!"
                  class="text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
                  data-testid="reason-link"
                  >{{ $t(l.key, { name: l.name }) }}</RouterLink
                >
              </span>
              <CodeBlock
                v-if="r.command"
                wrap
                :code="r.command"
                :label="$t('applications.access.commandLabel')"
                data-testid="reason-command"
              />
            </span>
          </li>
        </ul>
      </section>

      <!-- Beside the finding: what caused it (ADR-148), e.g. a queue's consumer OOM-killed. -->
      <CausePanel
        v-if="app.finding"
        :key="app.id"
        :cluster-id="app.cluster.id"
        :subject="`application:${app.id}`"
        :name="app.name"
      />

      <section
        v-if="page.data.value?.collectorCommand && auth.canManage"
        class="flex flex-col gap-2 rounded-card border border-border bg-surface-1 px-4 py-3.5 sm:px-5"
        data-testid="collector-command"
      >
        <h3 class="text-14 font-semibold text-text">
          {{ $t('integrations.page.startCollector', { host: app.where.host }) }}
        </h3>
        <p class="text-13 text-text-muted">{{ $t('integrations.page.startCollectorHint') }}</p>
        <CodeBlock
          wrap
          :code="page.data.value.collectorCommand"
          :label="$t('applications.access.commandLabel')"
        />
      </section>

      <div
        v-if="tabs.length > 1"
        role="tablist"
        :aria-label="$t('integrations.page.sections')"
        class="flex gap-0.5 overflow-x-auto border-b border-border"
      >
        <button
          v-for="tb in tabs"
          :key="tb.id"
          type="button"
          role="tab"
          :aria-selected="tab === tb.id"
          :class="[
            '-mb-px border-b-2 px-3.5 py-2.5 text-13 font-medium whitespace-nowrap max-lg:min-h-11',
            tab === tb.id
              ? 'border-primary text-text'
              : 'border-transparent text-text-muted hover:text-text',
          ]"
          data-testid="tab"
          @click="setQuery({ tab: tb.id === tabs[0]?.id ? undefined : tb.id })"
        >
          {{ $t(tb.title)
          }}<span v-if="tb.count !== undefined && tb.count !== null" class="text-text-subtle">
            · {{ tb.count }}</span
          >
        </button>
      </div>
      <p
        v-if="page.data.value?.page.id === 'generic'"
        class="text-13 text-text-muted"
        data-testid="generic-note"
      >
        {{
          $te(`integrations.page.genericWhat.${app.type}`)
            ? $t(`integrations.page.genericWhat.${app.type}`)
            : $t('integrations.page.generic', { service: serviceName(app.type) })
        }}
      </p>

      <div v-if="inAlertsTab" role="tabpanel" class="flex" data-testid="alerts-tab">
        <ServiceAlerts :app="app" />
      </div>
      <ErrorState
        v-else-if="panels.error.value && !panels.data.value"
        inline
        :message="$t('integrations.panel.error')"
        :retrying="panels.loading.value"
        @retry="panels.load"
      />
      <div
        v-else-if="!panels.data.value"
        class="grid gap-3.5 md:grid-cols-2"
        role="status"
        :aria-label="$t('common.loading')"
      >
        <div
          v-for="i in 2"
          :key="i"
          class="relative h-60 rounded-card border border-border bg-surface-1 p-4"
        >
          <SkeletonChart />
        </div>
      </div>
      <div
        v-else
        role="tabpanel"
        class="grid gap-3.5 md:grid-cols-2 md:items-start"
        :aria-busy="panels.loading.value ? 'true' : undefined"
        data-testid="panels"
      >
        <div
          v-if="filter && filter.options.length"
          role="group"
          :aria-label="$t('integrations.page.showing')"
          class="flex min-w-0 items-center gap-2 overflow-x-auto pb-0.5 text-13 md:col-span-2"
          data-testid="tab-filter"
        >
          <span class="shrink-0 text-text-muted">{{ $t('integrations.page.showing') }}</span>
          <button
            v-for="o in [
              { value: null, label: $t(filter.allKey), severity: undefined },
              ...filter.options,
            ]"
            :key="o.value ?? ''"
            type="button"
            :aria-pressed="chosenFilter === o.value"
            :class="[
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-12 whitespace-nowrap max-lg:min-h-11',
              chosenFilter === o.value
                ? 'border-primary bg-primary/10 font-semibold text-primary'
                : 'border-border-strong text-text-muted hover:text-text',
            ]"
            data-testid="filter-chip"
            :data-value="o.value ?? ''"
            @click="chooseFilter(o.value)"
          >
            <span
              v-if="o.severity"
              :class="['size-1.5 shrink-0 rounded-full', SEVERITY_DOT[o.severity]]"
              aria-hidden="true"
            />
            <span v-if="o.severity === 'warning' || o.severity === 'critical'" class="sr-only"
              >{{ $t(`integrations.severity.${o.severity}`) }}:
            </span>
            {{ o.label }}
          </button>
        </div>
        <div
          v-if="tab === 'waits'"
          class="flex flex-wrap items-center gap-2 text-13 md:col-span-2"
          data-testid="waits-period"
        >
          <span class="text-text-muted">{{
            period
              ? $t('integrations.db.panels.period.chosen', { period: periodText })
              : $t('integrations.db.panels.period.hint')
          }}</span>
          <div
            role="group"
            :aria-label="$t('integrations.db.panels.period.label')"
            class="flex gap-1"
          >
            <BaseButton variant="secondary" data-testid="period-15" @click="lastMinutes(15)">{{
              $t('integrations.db.panels.period.last15')
            }}</BaseButton>
            <BaseButton variant="secondary" data-testid="period-60" @click="lastMinutes(60)">{{
              $t('integrations.db.panels.period.lastHour')
            }}</BaseButton>
            <BaseButton
              v-if="period"
              variant="ghost"
              data-testid="period-clear"
              @click="lastMinutes(null)"
              >{{ $t('integrations.db.panels.period.whole') }}</BaseButton
            >
          </div>
        </div>
        <template
          v-for="sl in slots"
          :key="`${panels.data.value.tab}-${sl.kind === 'one' ? sl.panel.id : sl.side.id}`"
        >
          <ServicePanel
            v-if="sl.kind === 'one'"
            :panel="sl.panel"
            :window="window"
            :loading="panels.loading.value"
            :error="!!panels.error.value"
            :class="['min-w-0', sl.panel.span === 2 ? 'md:col-span-2' : '']"
            @retry="panels.load"
            @changed="panels.load"
            @select="choosePeriod"
          />
          <!-- A 380 px column beside the rest, one row (the design's checks and queues). -->
          <div
            v-else
            class="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3.5 md:col-span-2 lg:grid-cols-[380px_minmax(0,1fr)]"
            data-testid="panel-pair"
          >
            <ServicePanel
              v-for="p in [sl.side, sl.main]"
              :key="p.id"
              :panel="p"
              :window="window"
              :loading="panels.loading.value"
              :error="!!panels.error.value"
              class="min-w-0"
              @retry="panels.load"
              @changed="panels.load"
            />
          </div>
        </template>
      </div>

      <div class="flex flex-wrap items-start gap-3.5">
        <ServiceAlerts v-if="!alertsTab" :app="app" />
        <section
          v-if="!hasClientsTab"
          class="flex min-w-0 flex-[1_1_18rem] flex-col gap-3 rounded-card border border-border bg-surface-1 px-4 py-4 sm:px-5"
          data-testid="connected"
        >
          <h3 class="text-14 font-semibold text-text">
            {{ $t(`integrations.page.connected.${app.cluster.kind}`) }}
          </h3>
          <span class="text-12 text-text-muted">{{ $t('integrations.page.connected.from') }}</span>
          <p v-if="connected === null" class="text-13 text-text-subtle">
            {{ $t('integrations.page.connected.unavailable') }}
          </p>
          <p v-else-if="!connected.flows" class="text-13 text-text-subtle">
            {{ $t('integrations.page.connected.noFlows') }}
          </p>
          <p v-else-if="connected.items.length === 0" class="text-13 text-text-subtle">
            {{ $t('integrations.page.connected.none') }}
          </p>
          <ul v-else class="flex flex-col gap-2">
            <li v-for="c in connected.items" :key="`${c.namespace}/${c.name}`">
              <component
                :is="connectedLink(c, app.cluster.id) ? 'RouterLink' : 'div'"
                :to="connectedLink(c, app.cluster.id)"
                class="flex items-center justify-between gap-3 rounded-control border border-border bg-bg px-3 py-2.5 hover:bg-surface-2 max-lg:min-h-11"
                data-testid="connected-item"
              >
                <span class="truncate font-mono text-13 text-text">{{
                  c.namespace ? `${c.namespace}/${c.name}` : c.name
                }}</span>
                <span
                  :class="[
                    'shrink-0 text-12',
                    c.failed > 0 ? 'text-warning-text' : 'text-text-muted',
                  ]"
                >
                  {{
                    $t(
                      'integrations.page.connected.connections',
                      { n: c.connections },
                      c.connections,
                    )
                  }}<template v-if="c.failed > 0">
                    ·
                    {{
                      $t('integrations.page.connected.failed', { n: c.failed }, c.failed)
                    }}</template
                  >
                </span>
              </component>
            </li>
          </ul>
          <div class="mt-1 flex flex-col gap-1 border-t border-border pt-3">
            <span class="text-12 font-semibold text-text">{{
              $t('integrations.page.mcp.title')
            }}</span>
            <span class="text-12 text-text-muted">
              {{ $t('integrations.page.mcp.body') }}
              <code class="font-mono text-text">get_application</code>
            </span>
          </div>
        </section>
      </div>
      <SettingsDrawer
        v-if="settingsOpen"
        v-model:open="settingsOpen"
        :app="app"
        @changed="page.load"
      />
    </template>
  </div>
</template>
