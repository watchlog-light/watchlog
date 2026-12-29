<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import logoUrl from '@watchlog/design-tokens/assets/logo.svg';
import {
  Check,
  ChevronRight,
  Globe,
  ListChecks,
  OctagonAlert,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  TriangleAlert,
  X,
} from '@lucide/vue';
import { storeToRefs } from 'pinia';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import {
  FOLDING_GROUPS,
  navFor,
  SHARED,
  type FoldingGroup,
  type NavGroup,
  type NavItem,
} from '@/router';
import { certBadge, jobBadge, type NavBadge } from '@/lib/certs-jobs';
import { showsProLabel } from '@/lib/all-clusters';
import { networkOn } from '@/lib/network';
import { envRows, groupCount, type NavCount, type RingTone } from '@/lib/sidebar';
import { dayOf } from '@/lib/what-changed-learning';
import { useNavGroups } from '@/composables/useNavGroups';
import { useAllClustersStore } from '@/stores/allClusters';
import { useApplicationsStore } from '@/stores/applications';
import { useAuthStore } from '@/stores/auth';
import { useCertsJobsStore } from '@/stores/certsJobs';
import { useClustersStore } from '@/stores/clusters';
import { useEgressStore } from '@/stores/egress';
import { useAttackStore } from '@/stores/attack';
import { useOpenAlertsStore } from '@/stores/openAlerts';
import { useStartStore } from '@/stores/start';
import { usePlanStore } from '@/stores/plan';
import { ALL, useProblemsStore } from '@/stores/problems';
import { useUiStore } from '@/stores/ui';
import { useUptimeStore } from '@/stores/uptime';
import { useWhatChangedLearningStore } from '@/stores/whatChangedLearning';
import { KIND_LOGO } from '@/components/ui/kindLogos';
import PlanLine from '@/components/plan/PlanLine.vue';
import AccountMenu from './AccountMenu.vue';
import ClusterSwitcher from './ClusterSwitcher.vue';
import SidebarLink from './SidebarLink.vue';
import { VitalsIcon } from './navIcons';

// `drawer`: below 1024 px the shell shows the sidebar as an off-canvas drawer, full width
// with 44 px rows; the cluster switcher is in the top bar there.
const props = defineProps<{ drawer?: boolean }>();
const ui = useUiStore();
const { sidebarCollapsed } = storeToRefs(ui);
const collapsed = computed(() => !props.drawer && sidebarCollapsed.value);
const auth = useAuthStore();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>) => t(k, v ?? {});
const clusters = useClustersStore();
const router = useRouter();
const route = useRoute();

// The scope (1.15.0): Everything (Vitals, Uptime, Problems, Alerts, then the clusters and
// fleets) or one cluster or fleet (its pages, grouped). An organisation with no cluster or fleet
// is always in Everything.
const everything = computed(() => clusters.everything);
const clusterId = computed(() => (everything.value ? null : (clusters.selected?.id ?? null)));
// The pages of the selected cluster's kind (Servers for a Server fleet, Nodes for Kubernetes).
const items = computed(() =>
  navFor(clusters.selected?.kind as 'kubernetes' | 'server' | undefined),
);

// Vitals and Uptime are the organisation's pages, the sidebar's own (no cluster's page).
const VITALS: NavItem = {
  name: 'all-clusters',
  path: '/vitals',
  titleKey: 'nav.allClusters',
  icon: VitalsIcon,
  group: 'top',
};
const UPTIME: NavItem = {
  name: 'uptime',
  path: '/uptime',
  titleKey: 'nav.uptime',
  icon: Globe,
  group: 'top',
};
/**
 * Always on top: Vitals, then in a cluster its Overview, Uptime right after it (where Uptime
 * runs, ADR-290), Problems, the cluster's Security (1.32.0) and Alerts. Everything has the same
 * without Overview and Security.
 */
const top = computed<NavItem[]>(() => {
  const own = items.value.filter(
    (i) => i.group === 'top' && (!everything.value || SHARED.has(i.name)),
  );
  return [
    VITALS,
    ...own.filter((i) => i.name === 'overview'),
    ...(auth.uptime ? [UPTIME] : []),
    ...own.filter((i) => i.name !== 'overview'),
  ];
});
const end = computed(() => items.value.filter((i) => i.group === 'end'));
const GROUP_LABEL: Record<FoldingGroup, string> = {
  infrastructure: 'nav.groups.infrastructure',
  checks: 'nav.groups.checks',
  investigate: 'nav.groups.investigate',
};
/** A cluster's groups that open and close: Infrastructure, Checks, Investigate. */
const groups = computed(() =>
  everything.value
    ? []
    : FOLDING_GROUPS.map((g) => ({ group: g, items: items.value.filter((i) => i.group === g) }))
        .filter((g) => g.items.length > 0)
        .map((g) => ({ ...g, count: groupCount(g.items.map(countIn)) })),
);
const isFolding = (g: NavGroup): g is FoldingGroup =>
  (FOLDING_GROUPS as readonly string[]).includes(g);

// Each group is closed at first, then as the user left it (per user, in this browser); the
// current page's group opens, and stays open.
const navGroups = useNavGroups(() => auth.user?.id);
const currentGroup = computed(() => {
  if (everything.value) return null;
  const g = items.value.find(isCurrent)?.group;
  return g && isFolding(g) ? g : null;
});
watch(
  [currentGroup, () => auth.user?.id],
  ([g]) => {
    if (g) navGroups.reveal(g);
  },
  { immediate: true, flush: 'post' },
);

// Applications shows how many monitored services have a problem (SPEC §4.12).
const applications = useApplicationsStore();
// Certificates and Scheduled jobs (0.13.0, ADR-230): a badge only when something needs a look,
// amber or red, from the selected cluster's lists (read again after 30 s by the store).
const certsJobs = useCertsJobsStore();
const listBadge = (item: NavItem): (NavBadge & { sr: string }) | null => {
  const id = clusterId.value;
  if (!id) return null;
  const b =
    item.name === 'certificates'
      ? certsJobs.certsFor === id
        ? certBadge(certsJobs.certs?.certificates ?? [])
        : null
      : item.name === 'scheduled-jobs'
        ? certsJobs.jobsFor === id
          ? jobBadge(certsJobs.jobs?.jobs ?? [])
          : null
        : null;
  return b
    ? { ...b, sr: t(b.words.key, b.words.values ?? {}, Number(b.words.values?.n ?? 1)) }
    : null;
};
// Problems (1.12.0, ADR-278): how many problems are open, a quiet count, read without causes;
// in Everything, every cluster's and fleet's and every down monitor's (1.15.0).
const problems = useProblemsStore();
// Uptime (ADR-290): the monitors down now, in the whole organisation or linked to this cluster.
const uptime = useUptimeStore();
const all = useAllClustersStore();
const uptimeDown = computed(() =>
  clusterId.value
    ? uptime.downIn(clusterId.value)
    : (uptime.down ?? all.summary?.uptime?.down.length ?? 0),
);
// Alerts in Everything (1.15.0): the alerts firing across the organisation.
const openAlerts = useOpenAlertsStore();
const attack = useAttackStore();

/** The count beside an item, if it has one. */
function countOf(item: NavItem) {
  const scope = clusterId.value ?? ALL;
  if (item === UPTIME) {
    const n = uptimeDown.value;
    return {
      n,
      tone: 'crit' as const,
      sr: t('nav.uptimeDown', { n }, n),
      testid: 'nav-uptime-down',
    };
  }
  if (item.name === 'problems') {
    const n = problems.countFor === scope ? (problems.count ?? 0) : 0;
    return { n, tone: 'muted' as const, sr: t('nav.problemsOpen', { n }, n), testid: 'nav-count' };
  }
  if (item.name === 'security') {
    // Somebody is inside, or can come back: it is gone once they are locked out (ADR-357).
    const n = attack.of(clusterId.value);
    return { n, tone: 'crit' as const, sr: t('nav.attacked'), testid: 'nav-attack' };
  }
  if (item.name === 'alerts' && everything.value) {
    const n = openAlerts.count ?? 0;
    return {
      n,
      tone: 'muted' as const,
      sr: t('nav.alertsFiring', { n }, n),
      testid: 'nav-alerts-count',
    };
  }
  if (item.name === 'applications') {
    // The selected cluster's own, as every other badge: the Problems page lists the same.
    const n = applications.problemsIn(clusterId.value);
    return { n, tone: 'crit' as const, sr: t('nav.problems', { n }), testid: 'nav-badge' };
  }
  return null;
}
// Egress shows how many destinations are new in 24 hours (ADR-188), in the warning tone.
const egress = useEgressStore();
const newCount = (item: NavItem) =>
  item.name === 'egress' && clusterId.value ? (egress.newCount[clusterId.value] ?? 0) : 0;
/** What an item adds to its closed group's count. */
function countIn(item: NavItem): NavCount | null {
  const c = countOf(item);
  if (c && c.n > 0) return { n: c.n, tone: c.tone };
  const b = listBadge(item);
  if (b) return { n: b.count, tone: b.tone };
  const fresh = newCount(item);
  return fresh > 0 ? { n: fresh, tone: 'warn' } : null;
}
// What changed says which day of its learning week it is (ADR-216), for an org with Pro.
const plan = usePlanStore();
const learning = useWhatChangedLearningStore();
const learningDay = (item: NavItem) => {
  if (item.name !== 'what-changed' || !clusterId.value) return 0;
  const l = learning.state[clusterId.value];
  return l?.learning && l.since ? dayOf(l) : 0;
};
// Vitals' "Pro" label only where the page is an upgrade card (ADR-227).
const allPro = computed(() =>
  showsProLabel({
    isCloud: auth.isCloud,
    demo: auth.demoMode,
    proFeatures: plan.info?.proFeatures,
    access: all.access,
    licensedPro: !!auth.license?.pro,
  }),
);
// Cloud marks the Pro sections, so a Free org knows before it opens one (Community has no plans).
const pro = (item: NavItem) =>
  item === VITALS
    ? allPro.value
    : item.feature === 'network'
      ? !networkOn({
          isCloud: auth.isCloud,
          demo: auth.demoMode,
          proFeatures: plan.info?.proFeatures,
          licenseFeatures: auth.license?.features,
        })
      : (auth.isCloud || !!auth.license?.pro) && !!item.pro && !learningDay(item);
const linkTitle = (item: NavItem) =>
  collapsed.value
    ? pro(item)
      ? `${t(item.titleKey)} · ${t('nav.pro')}`
      : t(item.titleKey)
    : undefined;
const TESTID: Record<string, string> = { 'all-clusters': 'nav-all', uptime: 'nav-uptime' };

/** Exact match for Overview; path prefix for sections with nested pages (e.g. Settings). */
function isCurrent(item: NavItem): boolean {
  if (item.path === '/') return route.path === '/';
  return route.path === item.path || route.path.startsWith(`${item.path}/`);
}

// The namespace filter (?ns=) follows the user across the Kubernetes pages.
const KUBE_PATHS = new Set(['/', '/nodes', '/workloads', '/events']);
/** Where an item goes: the pages of both scopes say which one (`?scope=all` or `?cluster=`). */
function linkOf(item: NavItem): RouteLocationRaw {
  if (item === VITALS) return { name: 'all-clusters' };
  if (item === UPTIME || SHARED.has(item.name))
    return {
      path: item.path,
      query: clusterId.value ? { cluster: clusterId.value } : { scope: 'all' },
    };
  return KUBE_PATHS.has(item.path) && typeof route.query.ns === 'string'
    ? { path: item.path, query: { ns: route.query.ns } }
    : item.path;
}

// Get started (ADR-311): first, with "n of 3", until its items are done. Cloud, and only for
// those who can set things up; read again on every page (kept for 30 s).
const start = useStartStore();
const startShown = computed(() => auth.isCloud && auth.canManage && !!auth.user && start.open);
watch(
  [() => route.name, () => auth.user?.id],
  () => {
    // Once all are done the tab is gone for good: nothing more to ask.
    if (start.state && !start.open) return;
    if (auth.isCloud && auth.canManage && auth.user) void start.ensure();
  },
  { immediate: true },
);
const startProgress = computed(() =>
  start.state
    ? {
        text: t('activation.getStarted.short', {
          done: start.state.done,
          total: start.state.total,
        }),
        sr: t('activation.getStarted.count', { done: start.state.done, total: start.state.total }),
      }
    : null,
);

// What the counts need, read on every page: the scope's own (Everything's or the cluster's),
// and Uptime's monitors wherever Uptime runs. The organisation's summary (Pro) gives the
// clusters' and fleets' states in Everything.
watch(
  [everything, clusterId, () => route.name, () => auth.uptime, () => auth.user?.id],
  ([inAll, id, , withUptime, user]) => {
    if (withUptime) void uptime.ensure().catch(() => undefined);
    if (inAll) {
      if (!user) return;
      void problems.loadCount(ALL).catch(() => undefined);
      void openAlerts.ensure().catch(() => undefined);
      if (auth.proOnServer) void all.ensure();
      return;
    }
    if (!id) return;
    void certsJobs.loadCerts(id).catch(() => undefined);
    void certsJobs.loadJobs(id).catch(() => undefined);
    void problems.loadCount(id).catch(() => undefined);
    void attack.load(id).catch(() => undefined);
  },
  { immediate: true },
);
watch(
  clusterId,
  (id) => {
    if (id) void egress.load(id);
  },
  { immediate: true },
);
watch(
  [clusterId, () => plan.info?.proFeatures],
  ([id, hasPro]) => {
    if (id && ((auth.isCloud && hasPro) || auth.license?.pro)) void learning.load(id);
  },
  { immediate: true },
);

// Everything's list of clusters and fleets (design: the kind in a ring that shows the state,
// the name, the nodes or servers, the critical and warning problems, a tick when healthy).
const envs = computed(() => envRows(all.summary?.clusters, clusters.list, tr));
const RING: Record<RingTone, string> = {
  critical: 'border-critical/70',
  warning: 'border-warning/70',
  healthy: 'border-border-strong',
  neutral: 'border-border-strong',
};
const noCluster = computed(() => clusters.loaded && clusters.list.length === 0);
// Cloud adds one in onboarding, which opens on the Kubernetes choice; elsewhere Settings.
const addTarget = computed<RouteLocationRaw>(() =>
  auth.isCloud ? { path: '/onboarding', query: { kind: 'kubernetes' } } : '/settings',
);

async function signOut() {
  await auth.logout();
  clusters.reset();
  applications.reset();
  egress.reset();
  learning.reset();
  all.reset();
  uptime.reset();
  openAlerts.reset();
  await router.replace({ name: 'login' });
}
</script>

<template>
  <aside
    data-testid="sidebar"
    :class="[
      'flex h-full shrink-0 flex-col border-r border-border bg-surface-1 transition-[width] duration-200',
      drawer ? 'w-full' : collapsed ? 'w-16' : 'w-60',
    ]"
  >
    <!-- The header: the logo and, from 1024 px, the collapse button next to it (0.10.1). The
         collapsed rail stacks them: the logo, then the expand button. -->
    <div
      :class="
        collapsed
          ? 'flex flex-col items-center gap-2 pt-3 pb-2'
          : 'flex h-14 items-center gap-2.5 pr-2 pl-4'
      "
    >
      <img :src="logoUrl" alt="" class="size-8 shrink-0" />
      <span v-if="!collapsed" class="text-16 font-semibold tracking-tight text-text">
        {{ $t('app.name') }}
      </span>
      <button
        v-if="drawer"
        type="button"
        data-testid="nav-close"
        :aria-label="$t('nav.close')"
        class="ml-auto flex size-11 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text"
        @click="ui.navOpen = false"
      >
        <X class="size-5" aria-hidden="true" />
      </button>
      <button
        v-else
        type="button"
        data-testid="sidebar-toggle"
        :aria-expanded="!collapsed"
        :aria-label="collapsed ? $t('nav.expand') : $t('nav.collapse')"
        :title="collapsed ? $t('nav.expand') : $t('nav.collapse')"
        :class="[
          'flex items-center justify-center rounded-control text-text-muted transition-colors hover:bg-surface-2 hover:text-text',
          collapsed ? 'size-10' : 'ml-auto size-9',
        ]"
        @click="ui.toggleSidebar()"
      >
        <PanelLeftOpen v-if="collapsed" class="size-4.5" aria-hidden="true" />
        <PanelLeftClose v-else class="size-4.5" aria-hidden="true" />
      </button>
    </div>

    <div v-if="!drawer" class="px-3 pb-3">
      <ClusterSwitcher :collapsed="collapsed" />
    </div>

    <nav
      :aria-label="$t('nav.label')"
      data-testid="nav"
      class="flex-1 overflow-y-auto overscroll-contain px-3"
    >
      <ul class="flex flex-col gap-0.5">
        <li v-if="startShown">
          <SidebarLink
            :to="{ name: 'get-started' }"
            :icon="ListChecks"
            :label="$t('activation.getStarted.title')"
            :current="route.name === 'get-started'"
            :collapsed="collapsed"
            :drawer="drawer"
            :title="collapsed ? $t('activation.getStarted.title') : undefined"
            testid="nav-get-started"
            :progress="startProgress"
          />
        </li>
        <!-- Always on top. -->
        <li v-for="item in top" :key="item.name">
          <SidebarLink
            :to="linkOf(item)"
            :icon="item.icon"
            :label="$t(item.titleKey)"
            :current="isCurrent(item)"
            :collapsed="collapsed"
            :drawer="drawer"
            :title="linkTitle(item)"
            :testid="TESTID[item.name]"
            :count="countOf(item)"
            :pro="pro(item)"
            :pro-testid="item === VITALS ? 'nav-all-pro' : undefined"
          />
        </li>

        <!-- Everything: the clusters and fleets, or the way to the first one. -->
        <template v-if="everything">
          <li
            v-if="!collapsed"
            class="px-2.5 pt-3.5 pb-1.5 font-mono text-11 tracking-[0.1em] text-text-subtle uppercase"
            aria-hidden="true"
          >
            {{ $t('nav.clustersHeading') }}
          </li>
          <li v-else class="mx-2 my-1.5 h-px bg-border" aria-hidden="true" />
          <li v-for="e in envs" :key="e.id">
            <RouterLink
              :to="{ name: 'overview', query: { cluster: e.id } }"
              :title="e.title"
              data-testid="nav-env"
              :data-ring="e.ring"
              :class="[
                'flex items-center rounded-card transition-colors',
                collapsed
                  ? 'h-10 justify-center hover:bg-surface-2'
                  : 'mb-1 gap-2 border border-border bg-surface-1 p-2 hover:bg-surface-2',
              ]"
            >
              <span
                data-testid="nav-env-ring"
                :class="[
                  'flex size-8 shrink-0 items-center justify-center rounded-full border-[1.5px] bg-surface-2 text-text',
                  RING[e.ring],
                ]"
                aria-hidden="true"
              >
                <component :is="KIND_LOGO[e.kind]" class="size-4" />
              </span>
              <span :class="collapsed ? 'sr-only' : 'flex min-w-0 flex-1 flex-col leading-tight'">
                <span
                  data-testid="nav-env-name"
                  class="truncate text-13 font-semibold whitespace-nowrap text-text"
                  >{{ e.name }}</span
                >
                <span class="truncate text-12 whitespace-nowrap text-text-muted">{{ e.sub }}</span>
              </span>
              <span v-if="!collapsed" class="flex shrink-0 items-center gap-1.5">
                <span
                  v-if="e.critical > 0"
                  data-testid="nav-env-critical"
                  class="inline-flex items-center gap-0.5"
                >
                  <OctagonAlert class="size-3.5 text-critical-text" aria-hidden="true" />
                  <span class="font-mono text-12 text-text" aria-hidden="true">{{
                    e.critical
                  }}</span>
                  <span class="sr-only">{{
                    $t('nav.env.critical', { n: e.critical }, e.critical)
                  }}</span>
                </span>
                <span
                  v-if="e.warning > 0"
                  data-testid="nav-env-warning"
                  class="inline-flex items-center gap-0.5"
                >
                  <TriangleAlert class="size-3.5 text-warning-text" aria-hidden="true" />
                  <span class="font-mono text-12 text-text" aria-hidden="true">{{
                    e.warning
                  }}</span>
                  <span class="sr-only">{{
                    $t('nav.env.warning', { n: e.warning }, e.warning)
                  }}</span>
                </span>
                <span
                  v-if="e.ring === 'healthy' && !e.critical && !e.warning"
                  data-testid="nav-env-healthy"
                >
                  <Check class="size-3.5 text-ok-text" aria-hidden="true" />
                  <span class="sr-only">{{ $t('nav.env.healthy') }}</span>
                </span>
              </span>
            </RouterLink>
          </li>
          <!-- No cluster or fleet yet, where Uptime runs: why to add one (design: monitors only). -->
          <li
            v-if="noCluster && auth.uptime && !collapsed"
            data-testid="nav-start"
            class="mt-2 flex flex-col gap-2 rounded-card border border-dashed border-border-strong px-2.5 py-3"
          >
            <span class="text-13 font-semibold text-text">{{ $t('nav.start.title') }}</span>
            <span class="text-12 text-text-muted">{{ $t('nav.start.body') }}</span>
            <RouterLink
              :to="addTarget"
              data-testid="nav-start-add"
              :class="[
                'inline-flex items-center gap-1.5 self-start rounded-control bg-primary px-2.5 text-13 font-semibold whitespace-nowrap text-on-primary transition-colors hover:bg-primary-hover',
                drawer ? 'min-h-11' : 'min-h-8',
              ]"
            >
              <Plus class="size-3.5 shrink-0" aria-hidden="true" />{{ $t('nav.addCluster') }}
            </RouterLink>
          </li>
          <li v-else>
            <RouterLink
              :to="addTarget"
              :title="collapsed ? $t('nav.addCluster') : undefined"
              data-testid="nav-add"
              :class="[
                'flex items-center gap-3 rounded-control px-2.5 text-14 text-text-muted transition-colors hover:bg-surface-2 hover:text-text',
                drawer ? 'h-11' : 'h-9',
              ]"
            >
              <Plus class="size-4.5 shrink-0" aria-hidden="true" />
              <span :class="collapsed ? 'sr-only' : 'truncate'">{{ $t('nav.addCluster') }}</span>
            </RouterLink>
          </li>
        </template>

        <!-- In a cluster: the groups. The icon-only rail has no room for their names, so it
             lists every page, a line between the groups. -->
        <template v-for="g in groups" :key="g.group">
          <template v-if="collapsed">
            <li class="mx-2 my-1.5 h-px bg-border" aria-hidden="true" />
            <li v-for="item in g.items" :key="item.name">
              <SidebarLink
                :to="linkOf(item)"
                :icon="item.icon"
                :label="$t(item.titleKey)"
                :current="isCurrent(item)"
                collapsed
                :drawer="drawer"
                :title="linkTitle(item)"
                :count="countOf(item)"
                :badge="listBadge(item)"
                :fresh="newCount(item)"
                :learning-day="learningDay(item)"
                :pro="pro(item)"
              />
            </li>
          </template>
          <li v-else class="mt-1">
            <button
              :id="`nav-group-${g.group}-button`"
              type="button"
              :data-testid="`nav-group-${g.group}`"
              :aria-expanded="navGroups.open.value[g.group]"
              :aria-controls="`nav-group-${g.group}-items`"
              :class="[
                'flex w-full items-center gap-2.5 rounded-control px-2.5 text-left text-13 font-semibold text-text transition-colors hover:bg-surface-2',
                drawer ? 'h-11' : 'h-9',
              ]"
              @click="navGroups.toggle(g.group)"
            >
              <ChevronRight
                :class="[
                  'size-3.5 shrink-0 text-text-muted transition-transform motion-reduce:transition-none',
                  navGroups.open.value[g.group] ? 'rotate-90' : '',
                ]"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1 truncate">{{ $t(GROUP_LABEL[g.group]) }}</span>
              <span
                v-if="!navGroups.open.value[g.group] && g.count"
                data-testid="nav-group-count"
                :data-tone="g.count.tone"
                :class="[
                  'flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-12 font-normal tabular-nums',
                  g.count.tone === 'crit'
                    ? 'bg-critical/15 text-critical-text'
                    : g.count.tone === 'warn'
                      ? 'bg-warning/15 text-warning-text'
                      : 'text-text-muted',
                ]"
              >
                <span class="sr-only">{{ $t('nav.groupCount', { n: g.count.n }, g.count.n) }}</span>
                <span aria-hidden="true">{{ g.count.n }}</span>
              </span>
            </button>
            <ul
              v-show="navGroups.open.value[g.group]"
              :id="`nav-group-${g.group}-items`"
              :aria-labelledby="`nav-group-${g.group}-button`"
              class="mt-0.5 ml-4 flex flex-col gap-0.5 border-l border-border pl-1"
            >
              <li v-for="item in g.items" :key="item.name">
                <SidebarLink
                  :to="linkOf(item)"
                  :icon="item.icon"
                  :label="$t(item.titleKey)"
                  :current="isCurrent(item)"
                  :collapsed="false"
                  :drawer="drawer"
                  :count="countOf(item)"
                  :badge="listBadge(item)"
                  :fresh="newCount(item)"
                  :learning-day="learningDay(item)"
                  :pro="pro(item)"
                />
              </li>
            </ul>
          </li>
        </template>

        <!-- The end, after a line. -->
        <li class="mx-1.5 my-2 h-px bg-border" aria-hidden="true" />
        <li v-for="item in end" :key="item.name">
          <SidebarLink
            :to="linkOf(item)"
            :icon="item.icon"
            :label="$t(item.titleKey)"
            :current="isCurrent(item)"
            :collapsed="collapsed"
            :drawer="drawer"
            :title="linkTitle(item)"
          />
        </li>
      </ul>
    </nav>

    <!-- The footer (0.10.1, design/cloud Sidebar): Cloud's plan line, then the account button
         with its menu (account, tokens, billing, docs, sign out). Community has no plan row. -->
    <div
      v-if="auth.user"
      :class="['flex flex-col gap-2 py-3', collapsed ? 'items-center px-3' : 'px-2']"
      data-testid="sidebar-footer"
    >
      <PlanLine v-if="auth.isCloud" :collapsed="collapsed" />
      <AccountMenu :collapsed="collapsed" :drawer="drawer" @sign-out="signOut" />
    </div>
  </aside>
</template>
