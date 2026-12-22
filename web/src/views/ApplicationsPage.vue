<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import LockedControl from '@/components/ui/LockedControl.vue';
import { ChevronRight, Database } from '@lucide/vue';
import type {
  Application,
  ApplicationMetrics,
  ApplicationsRightNow,
  DiscoveredList,
} from '@watchlog/api-types';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import StatePill from '@/components/app-page/StatePill.vue';
import AddServiceDialog from '@/components/applications/AddServiceDialog.vue';
import DiscoveredServices from '@/components/applications/DiscoveredServices.vue';
import MonitorDrawer from '@/components/applications/MonitorDrawer.vue';
import SparkLine from '@/components/overview/SparkLine.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ComboBox from '@/components/ui/ComboBox.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonTable from '@/components/ui/SkeletonTable.vue';
import { KIND_LOGO } from '@/components/ui/kindLogos';
import { ServiceLogo } from '@/components/ui/serviceLogos';
import { useLoader } from '@/composables/useLoader';
import { useNarrow } from '@/composables/useNarrow';
import {
  familyCounts,
  familyOf,
  type ConnectTarget,
  healthKey,
  productText,
  reasonLine,
  reasonText,
  sortApplications,
  whereText,
  type Family,
  type SortKey,
} from '@/lib/applications';
import { pluralOf, textValues } from '@/lib/app-page';
import { formatDateTime } from '@/lib/format';
import { formatValue } from '@/lib/units';
import { useApplicationsStore } from '@/stores/applications';

// Applications (SPEC §4.12, ADR-135): every monitored service, problems first, filtered by
// type (?type=) and sorted (?sort=), then the services found but not monitored yet
// (DiscoveredServices). Phones get one card per service instead of the table's columns.
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const store = useApplicationsStore();
const narrow = useNarrow();

const page = useLoader(async () => {
  const [, discovered] = await Promise.all([
    store.load(),
    api<DiscoveredList>('/applications/discovered'),
  ]);
  return { discovered: discovered.discovered, ignored: discovered.ignored ?? [] };
});
// Key numbers and sparklines come from the metrics store: loaded beside the list, so a
// slow or missing store never holds the list back.
const metrics = useLoader(() => api<ApplicationMetrics>('/applications/metrics'));
// "Right now" (1.7): each connected service's sentence, the one its page opens with. It needs
// each page's data, so it comes beside the list too, and a row shows its reason until then.
const rightNow = useLoader(() => api<ApplicationsRightNow>('/applications/right-now'));
onMounted(() => {
  void page.load();
  void metrics.load();
  void rightNow.load();
});
const rowMetrics = (id: string) => metrics.data.value?.metrics[id];
const nowOf = (a: Application) =>
  a.health === 'ok' || a.health === 'warning' || a.health === 'critical'
    ? rightNow.data.value?.rightNow[a.id]
    : undefined;
const PILL_SEV = { critical: 'critical', warning: 'warning', ok: null, unknown: null } as const;

const discovered = computed(() => page.data.value?.discovered ?? []);
const ignored = computed(() => page.data.value?.ignored ?? []);
const family = computed<Family | 'all'>(() => {
  const v = route.query.type;
  return typeof v === 'string' && v ? (v as Family) : 'all';
});
const sort = computed<SortKey>(() =>
  route.query.sort === 'name' || route.query.sort === 'cluster' ? route.query.sort : 'problems',
);
const filters = computed(() => [
  { family: 'all' as const, n: store.list.length },
  ...familyCounts(store.list),
]);
const rows = computed(() =>
  sortApplications(
    store.list.filter((a) => family.value === 'all' || familyOf(a.type) === family.value),
    sort.value,
  ),
);
const sortOptions = computed(() =>
  (['problems', 'name', 'cluster'] as const).map((v) => ({
    value: v,
    label: t(`applications.sort.${v}`),
  })),
);
function setQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } });
}

// The finding that decides the health, when one does; else the reachability reason.
const reason = (a: Application) =>
  a.finding
    ? reasonLine(a.finding, a.cluster, (iso) => formatDateTime(iso))
    : reasonText(a, (iso) => formatDateTime(iso));
const REASON_STYLE: Record<Application['health'], string> = {
  ok: 'text-page-muted',
  warning: 'text-page-amber-text',
  critical: 'text-page-red-text',
  unknown: 'text-page-muted',
};

// Monitor: the drawer shows what was detected and starts it (slice 4 adds the access step).
const monitoring = ref<ConnectTarget | null>(null);
const adding = ref(false);
function connectManual(service: ConnectTarget) {
  adding.value = false;
  monitoring.value = service;
}
const drawerOpen = computed({
  get: () => monitoring.value !== null,
  set: (v: boolean) => {
    if (!v) monitoring.value = null;
  },
});
async function started() {
  monitoring.value = null;
  await page.load();
  void metrics.load();
  void rightNow.load();
}
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="applications">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <p class="text-14 text-text-muted">{{ $t('applications.subtitle') }}</p>
      <LockedControl>
        <BaseButton variant="secondary" data-testid="add-manually" @click="adding = true">
          {{ $t('applications.addManually') }}
        </BaseButton>
      </LockedControl>
    </div>

    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('applications.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <SkeletonTable
      v-if="page.skeleton.value"
      :columns="5"
      :rows="4"
      :label="$t('common.loading')"
    />

    <template v-else-if="page.loaded.value">
      <EmptyState
        v-if="store.list.length === 0 && discovered.length === 0"
        :icon="Database"
        :title="$t('applications.empty.title')"
        :description="$t('applications.empty.description')"
      />

      <template v-else-if="store.list.length > 0">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            :aria-label="$t('applications.filters.label')"
            class="flex flex-wrap gap-1.5"
          >
            <button
              v-for="f in filters"
              :key="f.family"
              type="button"
              :aria-pressed="family === f.family"
              :class="[
                'inline-flex h-8.5 items-center gap-1.5 rounded-full border px-3 text-13 font-medium max-lg:min-h-11',
                family === f.family
                  ? 'border-border-strong bg-surface-3 text-text'
                  : 'border-border text-text-muted hover:bg-surface-2',
              ]"
              data-testid="family-filter"
              @click="setQuery({ type: f.family === 'all' ? undefined : f.family })"
            >
              {{ $t(`applications.filters.${f.family}`) }}
              <span class="text-text-muted">{{ f.n }}</span>
            </button>
          </div>
          <div class="w-44">
            <ComboBox
              :model-value="sort"
              :options="sortOptions"
              :label="$t('applications.sort.label')"
              testid="applications-sort"
              @update:model-value="
                (v) => setQuery({ sort: v === 'problems' ? undefined : (v ?? undefined) })
              "
            />
          </div>
        </div>

        <!-- The one-page applications' style (1.7): a panel of rows, each opening with the
             sentence its page's hero says. -->
        <section class="rounded-[22px] bg-page-panel px-3 py-2.5 shadow-page-panel">
          <div
            v-if="!narrow"
            class="grid grid-cols-[minmax(0,2.2fr)_minmax(0,1.5fr)_minmax(0,2.6fr)_minmax(0,1.4fr)_5.75rem_1.5rem] gap-4 px-2.5 pt-2 pb-3 text-12 font-semibold tracking-[0.1em] text-page-muted uppercase"
          >
            <span>{{ $t('applications.columns.service') }}</span>
            <span>{{ $t('applications.columns.where') }}</span>
            <span>{{ $t('appPage.hero.now') }}</span>
            <span>{{ $t('applications.columns.metrics') }}</span>
            <span>{{ $t('applications.columns.last6h') }}</span>
            <span />
          </div>
          <ul data-testid="application-list">
            <li v-for="a in rows" :key="a.id" data-testid="application-row">
              <RouterLink
                :to="{ name: 'application', params: { id: a.id } }"
                :aria-label="$t('applications.open', { name: a.name })"
                :class="[
                  'rounded-[12px] hover:bg-page-raised',
                  narrow
                    ? 'flex flex-col gap-2.5 px-2.5 py-3'
                    : 'grid grid-cols-[minmax(0,2.2fr)_minmax(0,1.5fr)_minmax(0,2.6fr)_minmax(0,1.4fr)_5.75rem_1.5rem] items-center gap-4 px-2.5 py-3',
                ]"
                data-testid="application-link"
              >
                <span class="flex min-w-0 items-center gap-3">
                  <ServiceLogo :type="a.type" class="size-8 shrink-0" />
                  <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="truncate font-mono text-14 font-medium text-page-text">{{
                      a.name
                    }}</span>
                    <span class="truncate text-12 text-page-muted">
                      {{ $t(productText(a).key, productText(a).values) }}
                    </span>
                  </span>
                </span>
                <span class="flex min-w-0 items-center gap-1.5 text-13 text-page-muted">
                  <component
                    :is="KIND_LOGO[a.cluster.kind]"
                    class="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span class="truncate">{{ whereText(a) }}</span>
                </span>
                <span class="flex min-w-0 flex-col items-start gap-1">
                  <StatePill :severity="PILL_SEV[a.health]" data-testid="health">{{
                    $t(healthKey(a))
                  }}</StatePill>
                  <!-- The page's own sentence once it is here, else the reason. -->
                  <span
                    v-if="nowOf(a)"
                    :class="[
                      'text-16 leading-snug font-semibold',
                      nowOf(a)!.severity === 'critical'
                        ? 'text-page-red-text'
                        : nowOf(a)!.severity === 'warning'
                          ? 'text-page-amber-text'
                          : 'text-page-text',
                    ]"
                    data-testid="right-now"
                    >{{
                      $t(
                        nowOf(a)!.sentence.key,
                        textValues(nowOf(a)!.sentence.values),
                        pluralOf(nowOf(a)!.sentence.values),
                      )
                    }}</span
                  >
                  <!-- A calm sentence beside a health that isn't (a setting's warning, as Redis
                       without a password) says why under it. -->
                  <span
                    v-if="!nowOf(a) || (nowOf(a)!.severity === 'ok' && a.health !== 'ok')"
                    :class="['text-13 leading-snug', REASON_STYLE[a.health]]"
                    data-testid="reason"
                    >{{ $t(reason(a).key, reason(a).values) }}</span
                  >
                </span>
                <span
                  class="flex min-w-0 flex-col gap-0.5 text-13 text-page-muted"
                  data-testid="key-metrics"
                >
                  <template v-if="rowMetrics(a.id)?.keyMetrics.length">
                    <span
                      v-for="m in rowMetrics(a.id)!.keyMetrics"
                      :key="m.id"
                      class="truncate"
                      :class="
                        m.severity === 'warning'
                          ? 'text-warning-text'
                          : m.severity === 'critical'
                            ? 'text-critical-text'
                            : ''
                      "
                    >
                      {{ $t(m.labelKey) }}
                      <span class="font-medium text-page-text tabular-nums">{{
                        formatValue(m.value, m.unit)
                      }}</span>
                    </span>
                  </template>
                  <template v-else-if="a.members.total > 0">{{
                    $t('applications.members', { up: a.members.up, total: a.members.total })
                  }}</template>
                </span>
                <span v-if="!narrow" class="flex items-center">
                  <SparkLine
                    v-if="rowMetrics(a.id)?.spark.length"
                    :values="rowMetrics(a.id)!.spark.map((p) => p[1] ?? null)"
                    size="row"
                    :color-token="
                      a.health === 'critical'
                        ? '--critical'
                        : a.health === 'warning'
                          ? '--warning'
                          : '--info'
                    "
                  />
                </span>
                <ChevronRight v-if="!narrow" class="size-4 text-page-faint" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </section>
      </template>

      <!-- Found, not monitored yet (ADR-132): below the monitored ones, three at first. -->
      <DiscoveredServices
        v-if="discovered.length > 0 || ignored.length > 0"
        :discovered="discovered"
        :ignored="ignored"
        @monitor="(d) => (monitoring = d)"
        @changed="page.load"
      />
    </template>

    <AddServiceDialog v-if="adding" v-model:open="adding" @connect="connectManual" />
    <MonitorDrawer
      v-if="monitoring"
      v-model:open="drawerOpen"
      :service="monitoring"
      @started="started"
    />
  </div>
</template>
