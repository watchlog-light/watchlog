// SPDX-License-Identifier: AGPL-3.0-only
import { demoTarget } from '@/lib/demo-entry';
import { takeCheckoutOrigin } from '@/lib/checkout-return';
import { leadsToProStep, onwardOf } from '@/lib/pro-step';
import type { Component } from 'vue';
import type { Restriction } from '@/api/cloud';
import {
  createRouter,
  createWebHistory,
  type RouteLocationRaw,
  type Router,
  type RouteRecordRaw,
} from 'vue-router';
import { eeNav, eeRoutes } from '@/ee';
import {
  Bell,
  Boxes,
  CalendarClock,
  ChartSpline,
  Database,
  FileBadge,
  Globe,
  LayoutDashboard,
  Network,
  Radar,
  Router as RouterIcon,
  ScrollText,
  Server,
  Settings,
  Shield,
  Route,
} from '@lucide/vue';

declare module 'vue-router' {
  interface RouteMeta {
    /** i18n key of the page title. */
    titleKey?: string;
    /** Reachable without a session (sign-in and first-run setup). */
    public?: boolean;
    /** The page draws time-series charts: the top bar shows the time-range picker. */
    charts?: boolean;
    /** The page exists for this kind of cluster only; the other kind goes to Overview. */
    kind?: ClusterKind;
    /** Cloud only (ADR-175): Community sends it to sign-in, or home when signed in. */
    cloud?: boolean;
    /** Cloud: a public page that a signed-in user may open too (an invite, a verify link). */
    anyone?: boolean;
    /** Cloud: the page that lifts this gate; signed-in users without it go home. */
    gate?: Restriction;
    /** A full page outside the app shell that picks no cluster (the onboarding wizard). */
    bare?: boolean;
    /** The org's page, about every cluster and fleet: no `?cluster=` (ADR-226). Opening it
     *  puts the menu in the Everything scope. */
    org?: boolean;
    /** A page of both scopes (ADR-290, 1.15.0): Everything with `?scope=all`, one cluster or
     *  fleet with `?cluster=`. Without either it keeps the scope the menu is in. */
    shared?: boolean;
    /** Uptime's (ADR-290): only where it runs; elsewhere home, or sign-in. */
    uptime?: boolean;
    /** The read-only demo's guide (ADR-314): only in demo mode; elsewhere home, or sign-in. */
    demo?: boolean;
  }
}

export type ClusterKind = 'kubernetes' | 'server';

export interface NavItem {
  name: string;
  path: string;
  titleKey: string;
  icon: Component;
  /** Shown for this kind of cluster only. */
  kind?: ClusterKind;
  /** A Pro feature: Cloud's sidebar marks it with a "Pro" chip. */
  pro?: boolean;
  /**
   * A Pro and Enterprise feature by its licence name (ADR-233): marked "Pro" in every edition
   * where it isn't on (Cloud Free, Community without a key).
   */
  feature?: string;
  /**
   * The sidebar's group (1.15.0): the top (no label, always shown), then three
   * groups that open and close (Infrastructure, Checks, Investigate), and the end after a
   * divider.
   */
  group: NavGroup;
}

export type NavGroup = 'top' | 'infrastructure' | 'checks' | 'investigate' | 'end';
export const NAV_GROUPS: NavGroup[] = ['top', 'infrastructure', 'checks', 'investigate', 'end'];
/** The groups that open and close (1.15.0). */
export const FOLDING_GROUPS = ['infrastructure', 'checks', 'investigate'] as const;
export type FoldingGroup = (typeof FOLDING_GROUPS)[number];

export const NAV_ITEMS: NavItem[] = [
  { name: 'overview', path: '/', titleKey: 'nav.overview', icon: LayoutDashboard, group: 'top' },
  // The top (1.15.0): Problems, Security (1.32.0) and Alerts stay in sight; Vitals and Uptime,
  // the organisation's pages, are the sidebar's own (they are no cluster's page).
  {
    name: 'problems',
    path: '/problems',
    titleKey: 'nav.problemsPage',
    icon: Route,
    group: 'top',
  },
  { name: 'security', path: '/security', titleKey: 'nav.security', icon: Shield, group: 'top' },
  { name: 'alerts', path: '/alerts', titleKey: 'nav.alerts', icon: Bell, group: 'top' },
  // Infrastructure: what runs there. Server fleets (ADR-207): Servers and Workloads replace
  // 0.8's Hosts and Containers; services next to the workloads (SPEC §4.12).
  {
    name: 'nodes',
    path: '/nodes',
    titleKey: 'nav.nodes',
    icon: Server,
    kind: 'kubernetes',
    group: 'infrastructure',
  },
  {
    name: 'servers',
    path: '/servers',
    titleKey: 'nav.servers',
    icon: Server,
    kind: 'server',
    group: 'infrastructure',
  },
  {
    name: 'workloads',
    path: '/workloads',
    titleKey: 'nav.workloads',
    icon: Boxes,
    group: 'infrastructure',
  },
  {
    name: 'applications',
    path: '/applications',
    titleKey: 'nav.applications',
    icon: Database,
    group: 'infrastructure',
  },
  // Network devices (ADR-233): the item is the core's, the pages ee/'s (a teaser without it).
  {
    name: 'network',
    path: '/network',
    titleKey: 'nav.network',
    icon: RouterIcon,
    feature: 'network',
    group: 'infrastructure',
  },
  // Checks: the certificates and scheduled jobs found with nothing to set up (ADR-224), and
  // Your metrics (1.0.0, ADR-236): what the user's own apps and exporters report.
  {
    name: 'certificates',
    path: '/certificates',
    titleKey: 'nav.certificates',
    // The shield is Security's (1.32.0).
    icon: FileBadge,
    group: 'checks',
  },
  {
    name: 'scheduled-jobs',
    path: '/scheduled-jobs',
    titleKey: 'nav.scheduledJobs',
    icon: CalendarClock,
    group: 'checks',
  },
  {
    name: 'your-metrics',
    path: '/your-metrics',
    titleKey: 'nav.yourMetrics',
    icon: ChartSpline,
    group: 'checks',
  },
  // Investigate. What changed (ADR-199): Pro; Cloud Free and Community see a placeholder
  // (ADR-195).
  {
    name: 'what-changed',
    path: '/what-changed',
    titleKey: 'nav.whatChanged',
    icon: Radar,
    pro: true,
    group: 'investigate',
  },
  {
    name: 'events',
    path: '/events',
    titleKey: 'nav.events',
    icon: ScrollText,
    group: 'investigate',
  },
  {
    name: 'service-map',
    path: '/service-map',
    titleKey: 'nav.serviceMap',
    icon: Network,
    group: 'investigate',
  },
  // Egress watch (ADR-188): external destinations, for both kinds of cluster.
  { name: 'egress', path: '/egress', titleKey: 'nav.egress', icon: Globe, group: 'investigate' },
  { name: 'settings', path: '/settings', titleKey: 'nav.settings', icon: Settings, group: 'end' },
];

/**
 * Enterprise modules' sidebar items (ee/web, ADR-232), each in its group after the core's;
 * none when ee/ isn't there. Unlicensed, their page is the core's teaser (EeGate).
 */
export const EE_NAV_ITEMS: NavItem[] = eeNav().map((n) => {
  const route = eeRoutes().find((r) => r.name === n.name);
  return {
    name: n.name,
    path: route?.path ?? `/${n.name}`,
    titleKey: n.titleKey,
    icon: n.icon,
    group: n.group,
  };
});

/** The sidebar's pages that are in both scopes: Everything's and each cluster's (1.15.0). */
export const SHARED = new Set(['problems', 'alerts', 'settings']);

/** The navigation for the selected cluster's kind. */
export const navFor = (kind: ClusterKind | null | undefined) =>
  [...NAV_ITEMS, ...EE_NAV_ITEMS].filter((i) => !i.kind || i.kind === (kind ?? 'kubernetes'));

/** Applications' old tabs (0.10–0.12) and where they are now (0.13.0). */
export const OLD_APPLICATION_PATHS: [string, string][] = [
  ['applications/certificates', 'certificates'],
  ['applications/certificates/:certId', 'certificate'],
  ['applications/scheduled-jobs', 'scheduled-jobs'],
  ['applications/scheduled-jobs/:jobId', 'scheduled-job'],
];

const RANGED = new Set(['overview', 'nodes', 'workloads', 'events', 'service-map', 'your-metrics']);

const views: Record<string, () => Promise<Component>> = {
  overview: () => import('@/views/OverviewPage.vue'),
  nodes: () => import('@/views/NodesPage.vue'),
  workloads: () => import('@/views/WorkloadsSwitch.vue'),
  events: () => import('@/views/EventsPage.vue'),
  servers: () => import('@/views/ServersPage.vue'),
  applications: () => import('@/views/ApplicationsPage.vue'),
  problems: () => import('@/views/ProblemsPage.vue'),
  security: () => import('@/views/SecurityPage.vue'),
  certificates: () => import('@/views/CertificatesPage.vue'),
  'scheduled-jobs': () => import('@/views/ScheduledJobsPage.vue'),
  'service-map': () => import('@/views/ServiceMapPage.vue'),
  egress: () => import('@/views/EgressPage.vue'),
  'what-changed': () => import('@/views/WhatChangedPage.vue'),
  'your-metrics': () => import('@/views/YourMetricsPage.vue'),
  alerts: () => import('@/views/AlertsPage.vue'),
  settings: () => import('@/views/SettingsPage.vue'),
};

export const routes: RouteRecordRaw[] = [
  {
    name: 'setup',
    path: '/setup',
    component: () => import('@/views/SetupPage.vue'),
    meta: { titleKey: 'auth.setup.title', public: true },
  },
  {
    name: 'login',
    path: '/login',
    component: () => import('@/views/LoginPage.vue'),
    meta: { titleKey: 'auth.login.title', public: true },
  },
  // Cloud (ADR-175): sign-up, the 2FA step, the verify link and the two gates. The backend's
  // OAuth callback names /signin, /signin/2fa and /settings/security.
  {
    name: 'signup',
    path: '/signup',
    component: () => import('@/views/SignupPage.vue'),
    meta: { titleKey: 'cloud.signup.title', public: true, cloud: true },
  },
  { path: '/signin', redirect: (to) => ({ name: 'login', query: to.query }) },
  {
    name: 'signin-2fa',
    path: '/signin/2fa',
    component: () => import('@/views/TwoFactorPage.vue'),
    meta: { titleKey: 'cloud.mfa.title', public: true, cloud: true },
  },
  {
    name: 'verify-email',
    path: '/verify-email/:token',
    component: () => import('@/views/VerifyEmailPage.vue'),
    meta: { titleKey: 'cloud.verify.title', public: true, anyone: true, cloud: true },
  },
  {
    name: 'verify-required',
    path: '/verify-email',
    component: () => import('@/views/VerifyRequiredPage.vue'),
    meta: { titleKey: 'cloud.gate.verifyTitle', cloud: true, gate: 'email-verification-required' },
  },
  {
    name: 'mfa-required',
    path: '/setup-2fa',
    component: () => import('@/views/MfaRequiredPage.vue'),
    meta: { titleKey: 'cloud.gate.mfaTitle', cloud: true, gate: 'mfa-setup-required' },
  },
  // Cloud onboarding (ADR-176): the wizard after sign-up, and for an org with no cluster.
  {
    name: 'onboarding',
    path: '/onboarding',
    component: () => import('@/views/OnboardingPage.vue'),
    meta: { titleKey: 'onboarding.title', cloud: true, bare: true },
  },
  // Cloud's first minutes (ADR-311): the welcome page after sign-up, the install page behind
  // "Show the command" (and our emails' links), and the first result. Full pages, no shell.
  {
    name: 'welcome',
    path: '/welcome',
    component: () => import('@/views/WelcomePage.vue'),
    meta: { titleKey: 'activation.welcome.pageTitle', cloud: true, bare: true },
  },
  // "Start with Pro" on the website (ADR-363): how many servers, then Stripe's page.
  {
    name: 'welcome-pro',
    path: '/welcome/pro',
    component: () => import('@/views/ProStepPage.vue'),
    meta: { titleKey: 'activation.pro.pageTitle', cloud: true, bare: true },
  },
  {
    name: 'welcome-install',
    path: '/welcome/install',
    component: () => import('@/views/InstallPage.vue'),
    meta: { titleKey: 'activation.install.pageTitle', cloud: true, bare: true },
  },
  {
    name: 'welcome-result',
    path: '/welcome/result',
    component: () => import('@/views/FirstResultPage.vue'),
    meta: { titleKey: 'activation.result.pageTitle', cloud: true, bare: true },
  },
  // The links in invites and password resets (ADR-140): open without a session. In Cloud a
  // signed-in user opens the invite too, to join with one click (ADR-175).
  {
    name: 'accept-invite',
    path: '/invite/:token',
    component: () => import('@/views/AcceptInvitePage.vue'),
    meta: { titleKey: 'invite.title', public: true, anyone: true },
  },
  // Claiming a measurement (ADR-296): the private report's "Claim this page" and "Stop
  // measuring this address". Opens signed out, and signed in to finish the claim.
  {
    name: 'claim',
    path: '/claim/:token',
    component: () => import('@/views/ClaimPage.vue'),
    meta: { titleKey: 'claim.title', public: true, anyone: true, cloud: true, uptime: true },
  },
  {
    name: 'reset-password',
    path: '/reset/:token',
    component: () => import('@/views/ResetPasswordPage.vue'),
    meta: { titleKey: 'reset.title', public: true },
  },
  // An MCP app's sign-in (ADR-274): the consent page. It needs a session: a visitor signs in
  // and comes back here with the request whole. `bare`: no cluster is chosen or added to the
  // query, which is the app's request.
  {
    name: 'oauth-authorize',
    path: '/oauth/authorize',
    component: () => import('@/views/OAuthConsentPage.vue'),
    meta: { titleKey: 'oauth.consent.pageTitle', bare: true },
  },
  // Read-only demo (ADR-122): opens a demo session at once (the sign-in page has a button).
  {
    name: 'demo',
    path: '/demo',
    component: () => import('@/views/LoginPage.vue'),
    meta: { titleKey: 'auth.demo.title', public: true },
  },
  // The demo's guide (ADR-314): its picker, a scenario's start and its last page, outside the
  // shell. Its pages come in their own chunk, loaded in demo mode only.
  {
    name: 'scenarios',
    path: '/scenarios',
    component: () => import('@/guide/PickerPage.vue'),
    meta: { titleKey: 'demo.scenarios', bare: true, demo: true },
  },
  {
    name: 'scenario',
    path: '/scenarios/:id',
    component: () => import('@/guide/StartPage.vue'),
    meta: { titleKey: 'demo.scenarios', bare: true, demo: true },
  },
  {
    name: 'scenario-done',
    path: '/scenarios/:id/done',
    component: () => import('@/guide/DonePage.vue'),
    meta: { titleKey: 'demo.scenarios', bare: true, demo: true },
  },
  {
    path: '/',
    component: () => import('@/layouts/AppShell.vue'),
    children: [
      // Enterprise modules' pages (ee/web, ADR-232), behind their licence feature.
      ...eeRoutes(),
      // Without ee/ (or its network pages) /network and below are the core's teaser.
      ...(eeRoutes().some((r) => r.name === 'network')
        ? []
        : [
            {
              name: 'network',
              path: 'network/:rest(.*)*',
              component: () => import('@/views/NetworkTeaserPage.vue'),
              meta: { titleKey: 'nav.network' },
            },
          ]),
      ...NAV_ITEMS.filter((item) => item.name !== 'network').map((item) => ({
        name: item.name,
        path: item.path.slice(1),
        component: views[item.name]!,
        // Pages that draw series over a range show the time-range picker.
        meta: {
          titleKey: item.titleKey,
          ...(RANGED.has(item.name) ? { charts: true } : {}),
          ...(item.kind ? { kind: item.kind } : {}),
          ...(SHARED.has(item.name) ? { shared: true } : {}),
        },
      })),
      // Vitals (1.14.0), all clusters and fleets (ADR-226): Pro; Cloud Free and Community see
      // the upgrade card. Its old address, /all, still leads there.
      // Get started (ADR-311): the sidebar's first item until its items are done.
      {
        name: 'get-started',
        path: 'get-started',
        component: () => import('@/views/GetStartedPage.vue'),
        meta: { titleKey: 'activation.getStarted.title', cloud: true, org: true },
      },
      {
        name: 'all-clusters',
        path: 'vitals',
        component: () => import('@/views/VitalsPage.vue'),
        meta: { titleKey: 'nav.allClusters', org: true },
      },
      { path: 'all', redirect: (to) => ({ name: 'all-clusters', query: to.query, hash: to.hash }) },
      // Uptime (ADR-290): the organisation's monitors, beside Vitals. Cloud and the demo only;
      // the sidebar offers it nowhere else.
      {
        name: 'uptime',
        path: 'uptime',
        component: () => import('@/views/UptimePage.vue'),
        meta: { titleKey: 'nav.uptime', shared: true, uptime: true },
      },
      {
        name: 'uptime-new',
        path: 'uptime/new',
        component: () => import('@/views/UptimeEditPage.vue'),
        meta: { titleKey: 'nav.uptime', shared: true, uptime: true },
      },
      {
        name: 'uptime-status-page',
        path: 'uptime/status-page',
        component: () => import('@/views/UptimeStatusPage.vue'),
        meta: { titleKey: 'uptime.statusPage.title', shared: true, uptime: true },
      },
      {
        name: 'uptime-monitor',
        path: 'uptime/:id',
        component: () => import('@/views/UptimeMonitorPage.vue'),
        meta: { titleKey: 'nav.uptime', shared: true, uptime: true },
      },
      {
        name: 'uptime-edit',
        path: 'uptime/:id/edit',
        component: () => import('@/views/UptimeEditPage.vue'),
        meta: { titleKey: 'nav.uptime', shared: true, uptime: true },
      },
      {
        name: 'node',
        path: 'nodes/:name',
        component: () => import('@/views/NodeDetailPage.vue'),
        meta: { titleKey: 'nav.nodes', charts: true, kind: 'kubernetes' },
      },
      {
        name: 'pod',
        path: 'pods/:namespace/:name',
        component: () => import('@/views/PodDetailPage.vue'),
        meta: { titleKey: 'nav.workloads', charts: true, kind: 'kubernetes' },
      },
      {
        name: 'server',
        path: 'servers/:server',
        component: () => import('@/views/ServerPage.vue'),
        meta: { titleKey: 'nav.servers', charts: true, kind: 'server' },
      },
      {
        name: 'server-workload',
        path: 'servers/:server/workloads/:workload',
        component: () => import('@/views/ServerWorkloadPage.vue'),
        // Its charts follow the top bar's time range (the pod and container pages' picker).
        meta: { titleKey: 'nav.servers', charts: true, kind: 'server' },
      },
      // The containers with their Compose projects (0.8's Containers page), from Workloads.
      {
        name: 'containers',
        path: 'containers',
        component: () => import('@/views/ContainersPage.vue'),
        meta: { titleKey: 'nav.containers', charts: true, kind: 'server' },
      },
      // 0.8's Hosts pages: old links and bookmarks.
      { name: 'hosts', path: 'hosts', redirect: (to) => ({ name: 'servers', query: to.query }) },
      {
        name: 'docker-host',
        path: 'hosts/:host',
        redirect: (to) => ({ name: 'server', params: { server: to.params.host }, query: to.query }),
      },
      {
        name: 'docker-container',
        path: 'containers/:host/:name',
        component: () => import('@/views/DockerContainerPage.vue'),
        meta: { titleKey: 'nav.containers', charts: true, kind: 'server' },
      },
      // The standalone Docker page before the Hosts and Containers pages: old links.
      {
        name: 'docker',
        path: 'docker',
        redirect: (to) => ({ name: 'containers', query: to.query }),
      },
      {
        path: 'docker/hosts/:host',
        redirect: (to) => ({ name: 'docker-host', params: to.params, query: to.query }),
      },
      {
        path: 'docker/hosts/:host/containers/:name',
        redirect: (to) => ({ name: 'docker-container', params: to.params, query: to.query }),
      },
      // Your metrics: adding a source (1.0.0, ADR-236).
      {
        name: 'your-metrics-add',
        path: 'your-metrics/add',
        component: () => import('@/views/YourMetricsAddPage.vue'),
        meta: { titleKey: 'nav.yourMetrics' },
      },
      // A certificate's and a job's page (0.13.0, their own pages since; ADR-230).
      {
        name: 'certificate',
        path: 'certificates/:certId',
        component: () => import('@/views/CertificatePage.vue'),
        meta: { titleKey: 'nav.certificates' },
      },
      {
        name: 'scheduled-job',
        path: 'scheduled-jobs/:jobId',
        component: () => import('@/views/ScheduledJobPage.vue'),
        meta: { titleKey: 'nav.scheduledJobs' },
      },
      // The 0.10–0.12 addresses under Applications: links in emails, alerts and bookmarks keep
      // working, with their query (the cluster, the filter). Static paths, so they win over
      // applications/:id.
      ...OLD_APPLICATION_PATHS.map(([from, name]) => ({
        path: from,
        redirect: (to: {
          params: Record<string, unknown>;
          query: Record<string, unknown>;
          hash: string;
        }) => ({ name, params: to.params, query: to.query, hash: to.hash }) as never,
      })),
      // One RabbitMQ queue (1.1.0, ADR-243): its own address, ?vhost= outside the default.
      {
        name: 'application-queue',
        path: 'applications/:id/queues/:queue',
        component: () => import('@/views/ApplicationQueuePage.vue'),
        meta: { titleKey: 'nav.applications', charts: true },
      },
      // A database's statement and table (1.2, ADR-245), each at its own address.
      {
        name: 'application-statement',
        path: 'applications/:id/statements/:statement',
        component: () => import('@/views/ApplicationDbItemPage.vue'),
        meta: { titleKey: 'nav.applications', charts: true },
      },
      {
        name: 'application-table',
        path: 'applications/:id/tables/:db/:table',
        component: () => import('@/views/ApplicationDbItemPage.vue'),
        meta: { titleKey: 'nav.applications', charts: true },
      },
      // Redis's key prefix, command and stream group (1.4, ADR-247).
      {
        name: 'application-item',
        path: 'applications/:id/items/:tab/:item',
        component: () => import('@/views/ApplicationDbItemPage.vue'),
        meta: { titleKey: 'nav.applications', charts: true },
      },
      // A monitored service (SPEC §4.12); it has its own time range (ADR-135).
      {
        name: 'application',
        path: 'applications/:id',
        component: () => import('@/views/ApplicationPage.vue'),
        meta: { titleKey: 'nav.applications' },
      },
      {
        name: 'alert',
        path: 'alerts/:id',
        component: () => import('@/views/AlertDetailPage.vue'),
        meta: { titleKey: 'nav.alerts', charts: true, shared: true },
      },
      {
        name: 'cluster-settings',
        path: 'settings/clusters/:id',
        component: () => import('@/views/ClusterSettingsPage.vue'),
        meta: { titleKey: 'clusters.detailTitle' },
      },
      // Cloud: the OAuth callback's way back after linking GitHub or Google (ADR-175).
      {
        path: 'settings/security',
        redirect: (to) => ({ name: 'settings', query: { ...to.query, tab: 'security' } }),
      },
      {
        name: 'api-token',
        path: 'settings/api-tokens/:id',
        component: () => import('@/views/ApiTokenPage.vue'),
        meta: { titleKey: 'apiTokens.detailTitle' },
      },
      {
        name: 'not-found',
        path: ':pathMatch(.*)*',
        component: () => import('@/views/NotFoundPage.vue'),
        meta: { titleKey: 'empty.notFound.title' },
      },
    ],
  },
];

/** Signed-in state the guard needs; implemented by the auth store. */
export interface AuthState {
  readonly user: unknown;
  readonly setupRequired: boolean;
  /** Cloud (ADR-175); absent or false in Community. */
  readonly isCloud?: boolean;
  /** Uptime runs here (ADR-290): Cloud once switched on, and the demo. */
  readonly uptime?: boolean;
  /** The read-only demo (ADR-122): its guide's pages exist here only (ADR-314). */
  readonly demoMode?: boolean;
  /** Cloud: the gate the account must pass first. */
  readonly restriction?: Restriction | null;
  ensureLoaded(): Promise<void>;
}

/** The page that lifts each Cloud gate. */
export const GATE_ROUTE: Record<Restriction, string> = {
  'mfa-setup-required': 'mfa-required',
  'email-verification-required': 'verify-required',
};

/** The gate's page, which goes on to the page that was asked for once it is lifted. */
export function gateFor(restriction: Restriction, wanted: string): RouteLocationRaw {
  return { name: GATE_ROUTE[restriction], query: wanted === '/' ? {} : { redirect: wanted } };
}

/**
 * Sends visitors to first-run setup while it is required, to sign-in when they
 * have no session, and away from sign-in/setup once they are signed in. Cloud: its pages
 * exist only there, and a gated account sees only the page that lifts the gate.
 */
export function installAuthGuard(router: Router, auth: () => AuthState): void {
  router.beforeEach(async (to) => {
    const state = auth();
    try {
      await state.ensureLoaded();
    } catch {
      // Backend unreachable: let the sign-in page show the error.
      return to.name === 'login' ? true : { name: 'login', query: { redirect: to.fullPath } };
    }
    if (state.setupRequired) return to.name === 'setup' ? true : { name: 'setup' };
    if (to.meta.cloud && !state.isCloud) return state.user ? { path: '/' } : { name: 'login' };
    if (to.meta.uptime && !state.uptime) return state.user ? { path: '/' } : { name: 'login' };
    if (to.name === 'setup') return state.user ? { path: '/' } : { name: 'login' };
    // The demo (ADR-314): a visitor already in who opens /demo?scenario= (or ?redirect=) gets
    // there, not home; the guide's pages exist in demo mode only, and come in through /demo.
    if (state.demoMode && to.name === 'demo' && state.user) return demoTarget(to.query);
    if (to.meta.demo && !state.demoMode) return state.user ? { path: '/' } : { name: 'login' };
    if (to.meta.demo && !state.user) return { name: 'demo', query: { redirect: to.fullPath } };
    if (to.meta.public) {
      if (!state.user || (to.meta.anyone && state.isCloud)) return true;
      // Already signed in and "Start with Pro" pressed on the website: straight to the step.
      const onward = state.isCloud ? onwardOf(to.query) : undefined;
      return onward && leadsToProStep(onward) ? onward : { path: '/' };
    }
    if (!state.user) {
      return { name: 'login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } };
    }
    if (state.restriction) {
      const gate = GATE_ROUTE[state.restriction];
      return to.name === gate ? true : gateFor(state.restriction, to.fullPath);
    }
    if (to.meta.gate) return { path: '/' };
    return true;
  });
}

/** The selected cluster as the cluster guard needs it; implemented by the clusters store. */
export interface ClusterState {
  readonly selectedId: string | null;
  readonly selected: { kind: string } | null;
  /** The menu is in the Everything scope (1.15.0): every cluster, fleet and monitor. */
  readonly everything?: boolean;
  ensure(): Promise<unknown>;
  /** Selects a cluster or fleet, which leaves the Everything scope. */
  select(id: string): boolean;
  /** Enters the Everything scope; the selected cluster stays for when the user goes back. */
  selectEverything?(): void;
}

/**
 * Keeps one selected cluster across every page (it never changes by itself): a link's
 * `?cluster=` selects that cluster; a URL without it gets the current one; a page of
 * the other kind (Nodes for a Docker fleet, Hosts for a Kubernetes cluster) goes to
 * Overview.
 *
 * The scope (1.15.0): Vitals puts the menu in Everything; a cluster's own page puts it in that
 * cluster. A shared page (Uptime, Problems, Alerts) is in the scope its URL names, `?scope=all`
 * or `?cluster=`, and without either in the scope the menu is in, which goes into the URL. An
 * organisation with no cluster or fleet is always in Everything.
 */
export function installClusterGuard(router: Router, clusters: () => ClusterState): void {
  router.beforeEach(async (to) => {
    if (to.meta.public || to.meta.gate || to.meta.bare || to.name === 'not-found') return true;
    const c = clusters();
    try {
      await c.ensure();
    } catch {
      return true; // The pages show their own load errors.
    }
    const asked = typeof to.query.cluster === 'string' ? to.query.cluster : null;
    if (to.meta.org) {
      c.selectEverything?.();
      return true;
    }
    if (to.meta.shared) {
      if (asked && c.select(asked)) return true;
      if (!asked && to.query.scope === 'all') {
        c.selectEverything?.();
        return true;
      }
      // Neither, or a cluster that isn't there: the menu's scope, written into the URL.
      const rest = { ...to.query };
      delete rest.cluster;
      delete rest.scope;
      if (c.everything || !c.selectedId) {
        c.selectEverything?.();
        return { ...to, query: { ...rest, scope: 'all' }, replace: true };
      }
      return { ...to, query: { ...rest, cluster: c.selectedId }, replace: true };
    }
    if (asked && asked !== c.selectedId) c.select(asked);
    const id = c.selectedId;
    if (!id) return true;
    // A cluster's own page: the menu leaves Everything for the selected cluster.
    if (c.everything) c.select(id);
    if (to.meta.kind && c.selected && to.meta.kind !== c.selected.kind)
      return { name: 'overview', query: { cluster: id }, replace: true };
    if (to.query.cluster !== id)
      return { ...to, query: { ...to.query, cluster: id }, replace: true };
    return true;
  });
}

/**
 * Stripe Checkout returns to Settings › Plan & billing. When it was started on What changed's
 * upgrade page, the browser goes back there, where the page turns into the learning page as
 * soon as Pro is on (ADR-216). A Checkout started on Plan & billing stays there.
 */
export function installCheckoutReturn(router: Router): void {
  router.beforeEach((to) => {
    const c = to.query.checkout;
    if (to.name !== 'settings' || (c !== 'done' && c !== 'cancelled')) return true;
    const from = takeCheckoutOrigin();
    if (!from) return true;
    return {
      name: 'what-changed',
      query: { cluster: from.cluster, checkout: c },
      replace: true,
    };
  });
}

/** What the landing rule needs to know (ADR-226); implemented with the clusters' store. */
export interface LandingState {
  /** Whether "All clusters and fleets" exists here at all: Cloud or the demo. */
  readonly offered: boolean;
  /** The org's summary, or null without the page (Free) or on an error. */
  summary(): Promise<{ counts: { all: number } } | null>;
  /**
   * Cloud's first minutes (ADR-311): the welcome page not seen yet with nothing watched, or
   * neither a website checked nor an agent connected. Null where it doesn't apply.
   */
  start?(): Promise<{ welcome: boolean; unstarted: boolean } | null>;
}

/** Public pages a sign-in comes from: arriving from one of them is landing. */
const SIGN_IN_PAGES = new Set(['login', 'signup', 'demo', 'signin-2fa', 'setup', 'verify-email']);

/**
 * Pro orgs with two or more clusters and fleets land on All clusters and fleets (ADR-226):
 * after signing in, or opening the app at its root, never when a link or the sidebar opens
 * Overview inside the app. Before that, Cloud's first minutes (ADR-311): the welcome page
 * once, then Get started until a website is checked or an agent has connected.
 */
export function installLandingRule(router: Router, landing: () => LandingState): void {
  router.beforeEach(async (to, from) => {
    if (to.name !== 'overview' || to.query.cluster) return true;
    const arriving = !from.name || SIGN_IN_PAGES.has(String(from.name));
    if (!arriving) return true;
    const l = landing();
    const first = l.start ? await l.start().catch(() => null) : null;
    if (first?.welcome) return { name: 'welcome', replace: true };
    if (first?.unstarted) return { name: 'get-started', replace: true };
    if (!l.offered) return true;
    const s = await l.summary().catch(() => null);
    return s && s.counts.all >= 2 ? { name: 'all-clusters', query: to.query, replace: true } : true;
  });
}

export function createAppRouter(
  auth: () => AuthState,
  clusters: () => ClusterState,
  landing?: () => LandingState,
): Router {
  const router = createRouter({ history: createWebHistory(), routes });
  installAuthGuard(router, auth);
  installCheckoutReturn(router);
  if (landing) installLandingRule(router, landing);
  installClusterGuard(router, clusters);
  return router;
}
