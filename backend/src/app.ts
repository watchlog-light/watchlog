// SPDX-License-Identifier: AGPL-3.0-only
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import {
  DEMO_MCP_TOTAL_CALLS_PER_MINUTE,
  DEMO_MCP_VISITOR_CALLS_PER_MINUTE,
} from './modules/demo/mcp-token.js';
import { registerMcpRoutes } from './modules/mcp/routes.js';
import { publicSpec } from './openapi/public.js';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Fastify, { type FastifyInstance, type FastifyRequest, type RouteOptions } from 'fastify';
import { uptimeOn, type Config } from './config.js';
import type { Database } from './db/index.js';
import { registerProblemHandlers } from './lib/problem.js';
import { authRoutes } from './modules/auth/routes.js';
import { clusterRoutes } from './modules/clusters/routes.js';
import { ensureBootstrapCluster } from './modules/clusters/bootstrap.js';
import { ensureEventPartitions } from './modules/events/partitions.js';
import { AgentDays } from './modules/ingest/agent-days.js';
import { ingestRoutes } from './modules/ingest/routes.js';
import { TokenCache } from './modules/ingest/token-cache.js';
import type { Pressure } from './modules/ingest/pressure.js';
import { OwnIngestStats } from './modules/ingest/own-stats.js';
import { ConfigNotifier } from './modules/integrations/notifier.js';
import { installTarget } from './modules/clusters/install.js';
import { connectRoutes } from './modules/integrations/connect.js';
import { applicationRoutes } from './modules/integrations/routes.js';
import { logFindingsRoutes } from './modules/causes/log-findings.js';
import { machineLimitsRoutes } from './modules/causes/machine-limits.js';
import { LOG_READER_EVERY_MS, LogReader } from './modules/causes/log-reader.js';
import { causesRoutes } from './modules/causes/routes.js';
import { whatChangedRoutes } from './modules/anomaly/routes.js';
import { allClustersRoutes } from './modules/all-clusters/routes.js';
import { whatChangedExists } from './modules/anomaly/gate.js';
import { anomalyFeedbackRoutes } from './modules/anomaly/feedback.js';
import { CausesService } from './modules/causes/likely.js';
import { dbRecorded } from './modules/causes/recorded.js';
import { kubernetesRoutes } from './modules/kubernetes/routes.js';
import { overviewRoutes } from './modules/overview/routes.js';
import { serviceMapRoutes } from './modules/servicemap/routes.js';
import { onboardingRoutes } from './modules/onboarding/routes.js';
import { installManifestRoutes } from './modules/onboarding/cloud-routes.js';
import { installScriptRoutes } from './modules/onboarding/install-script.js';
import { healthRoutes } from './modules/health/routes.js';
import { licenseRoutes } from './modules/license/routes.js';
import { eeHost, loadEeModules, registerEe, registerEeIngest } from './ee.js';
import type { EeBackendModule } from './ee-contract.js';
import { LicenseService } from './modules/license/service.js';
import { setupRoutes } from './modules/setup/routes.js';
import type { SetupState } from './modules/setup/service.js';
import { registerCsrfProtection } from './plugins/csrf.js';
import { demoCacheEnabled, registerDemoCache } from './plugins/demo-cache.js';
import {
  DEMO_QUERY_ROUTES,
  registerDemoGuard,
  registerDemoHiddenFacts,
  registerDemoQueryLimits,
  registerDemoQueryRateLimit,
  registerDemoSessions,
} from './plugins/demo.js';
import { DemoSessions } from './modules/demo/service.js';
import { parseTrustedProxies, registerClientIp } from './plugins/client-ip.js';
import { demoRoutes } from './modules/demo/routes.js';
import { dockerRoutes } from './modules/docker/routes.js';
import { ownAlertRoutes } from './modules/own-metrics/alert-routes.js';
import { configureOwnAlerts } from './modules/own-metrics/alerts.js';
import { Belonging } from './modules/own-metrics/belonging.js';
import { changeEventRoutes } from './modules/own-metrics/events.js';
import { applySeedOwnMetrics } from './modules/seed/own-metrics.js';
import { OwnUsual } from './modules/own-metrics/usual.js';
import { watchedQueries } from './modules/own-metrics/watched.js';
import { setExtraQueries } from './modules/anomaly/keys.js';
import { ownLimitsProvider } from './modules/own-metrics/limits.js';
import { Probes } from './modules/own-metrics/probes.js';
import { ownDashboardRoutes } from './modules/own-metrics/dashboard-routes.js';
import { ownMetricReadRoutes } from './modules/own-metrics/metric-routes.js';
import { ownMetricsRoutes } from './modules/own-metrics/routes.js';
import { OwnMetrics } from './modules/own-metrics/service.js';
import { SCRAPE_INTERVAL_S, Targets } from './modules/own-metrics/targets.js';
import { dropCollectorSection, registerCollectorSection } from './modules/integrations/sections.js';
import { UPTIME_SWEEP_EVERY_MS, UptimeEngine } from './modules/uptime/engine.js';
import { uptimeRoutes } from './modules/uptime/routes.js';
import { statusPageRoutes } from './modules/uptime/status-page.js';
import {
  registerStatusHostGuard,
  statusHostOf,
  statusPublicRoutes,
} from './modules/uptime/status-public.js';
import { MeasurementsService } from './modules/measurements/service.js';
import { ClaimService, type TxtLookup } from './modules/measurements/claim.js';
import { claimRoutes } from './modules/measurements/routes.js';
import { measurementReportRoutes, registerReportGuard } from './modules/measurements/public.js';
import { baseUrl as publicBaseUrl } from './modules/users/service.js';
import { StatusSnapshots } from './modules/uptime/status-snapshot.js';
import { ownAddresses, type CloudRules } from './modules/uptime/target.js';
import { serverRoutes } from './modules/servers/routes.js';
import { certsJobsRoutes } from './modules/certs-jobs/routes.js';
import { processRuleRoutes } from './modules/servers/rules.js';
import { queryRoutes } from './modules/query/routes.js';
import { alertRoutes } from './modules/alerts/routes.js';
import { HttpClient } from './modules/alerts/channels.js';
import { settingsRoutes } from './modules/settings/routes.js';
import { PrivacySettings } from './modules/settings/privacy.js';
import { LogBroker } from './modules/logs/broker.js';
import { logsRoutes } from './modules/logs/routes.js';
import { rightSizingRoutes } from './modules/rightsizing/routes.js';
import { egressMapRoutes } from './modules/egress/map-routes.js';
import { egressRoutes } from './modules/egress/routes.js';
import { goneRoutes } from './modules/gone/routes.js';
import { setEgressLearningDays } from './modules/egress/learning.js';
import { listsSource } from './modules/security/lists/current.js';
import { securityRoutes } from './modules/security/routes.js';
import { RightSizingService } from './modules/rightsizing/service.js';
import { searchRoutes } from './modules/search/routes.js';
import { userRoutes } from './modules/users/routes.js';
import { SettingsService } from './modules/settings/service.js';
import type { BucketSpec } from './modules/ingest/rate-limit.js';
import { applySeed, type Seed } from './modules/seed/seed.js';
import { applySeedServices } from './modules/seed/services.js';
import { applySeedUptime } from './modules/seed/uptime.js';
import { apiTokenRoutes } from './modules/api-tokens/routes.js';
import { registerApiTokenAuth } from './plugins/api-token.js';
import { registerServiceIdentity } from './plugins/service-identity.js';
import { registerOrgScope } from './plugins/org-scope.js';
import { registerSupportMode } from './plugins/support.js';
import { requestWithoutCodes } from './lib/redact.js';
import { registerCloudOnly, registerCommunityOnlyGuard } from './plugins/edition.js';
import { cloudApiRoutes } from './modules/cloud/routes.js';
import { EntitlementsService } from './modules/entitlements/service.js';
import { SeriesGate } from './modules/entitlements/series-gate.js';
import { OrgLimits } from './plugins/org-limits.js';
import { OrgQueryLimiter } from './lib/org-queries.js';
import { NodeGate } from './modules/entitlements/node-gate.js';
import { NodeSightings } from './modules/entitlements/node-sightings.js';
import { metricsClient } from './modules/entitlements/metrics.js';
import { CloudAccounts } from './modules/accounts/context.js';
import { FunnelRecorder } from './modules/funnel/recorder.js';
import { EgressPolicy, type Resolver } from './lib/egress.js';
import { ANTHROPIC_EGRESS, OPENAI_EGRESS } from './modules/oauth/assistant-ranges.js';
import { CimdFetcher } from './modules/oauth/cimd.js';
import { oauthUrls, type OAuthUrls } from './modules/oauth/model.js';
import {
  oauthApiRoutes,
  publicBase,
  registerAppsChallenge,
  registerOAuthServer,
} from './modules/oauth/routes.js';
import { CLOUD_HELMET } from './lib/csp.js';

export const API_PREFIX = '/api/v1';

export interface AppDeps {
  /**
   * The request path's database. Cloud: `watchlog_app` with the org set on every checkout
   * (ADR-174); Community: the owner, as in 0.5.0.
   */
  db: Database;
  /**
   * The owner's connection, for the allow-listed work that runs before the org is known or
   * across orgs (ADR-174; test/isolation/system-db.test.ts). Community: the same as `db`.
   */
  systemDb?: Database;
  setup: SetupState;
  /** Cloud: the per-org request and stream limits (SR-9); tests may pass their own. */
  orgLimits?: OrgLimits;
  /** Cloud: each org's concurrent VictoriaMetrics queries (SR-9); tests pass their own. */
  orgQueries?: OrgQueryLimiter;
  /** Test overrides for the ingest rate limits (ADR-027). */
  ingestBuckets?: {
    agent?: BucketSpec;
    clusterAgent?: BucketSpec;
    cluster?: BucketSpec;
    metricWrite?: BucketSpec;
    metricPush?: BucketSpec;
    metricOrgWrite?: BucketSpec;
    metricOrgPush?: BucketSpec;
    changeEvents?: BucketSpec;
  };
  /**
   * Whether the backend is under pressure (1.0.3): while it is, ingest sheds own-metric pushes
   * and remote write. The server passes the one that measures; without one nothing is shed.
   */
  pressure?: Pressure;
  /** Alert rules from WATCHLOG_SEED_FILE, applied again once first-run setup made an org. */
  seed?: Seed;
  /** Test hook: sees every route as it is registered (the demo guard's route test). */
  onRoute?: (route: RouteOptions) => void;
  /** Test hook: the probable-cause service (its cache, its explain) the routes share. */
  causes?: CausesService;
  /** Test hook: where the log goes (the API token test reads it for token values). */
  logStream?: { write(line: string): void };
  /**
   * The alert worker's in-process app (ADR-157): it answers the worker's service reads
   * (plugins/service-identity.ts), logs no request lines and runs no maintenance. Never set by
   * the backend that serves the API.
   */
  serviceReads?: boolean;
  /** Reads the last log lines of what a firing alert says failed (ADR-338): the server only. */
  readsLogs?: boolean;
  /** Test hook: the `fetch` for Turnstile, Have I Been Pwned and OAuth (Cloud, ADR-175). */
  fetch?: typeof fetch;
  /** Test hook: the resolver Cloud's egress policy checks users' URLs with (ADR-181). */
  resolve?: Resolver;
  /** Test hook: Cloud's entitlements (ADR-177), shared with the internal API's app. */
  entitlements?: EntitlementsService;
  /** Test hook: the clock of the egress read's "New" badge and default range (ADR-188). */
  now?: () => number;
  /** Test hook: when Uptime tries a new monitor's failed first check again (ADR-311). */
  uptimeAfter?: (ms: number, fn: () => Promise<void>) => void;
  /** Test hook: the licence's trust list and clock (ADR-232); never set in production. */
  licenseTest?: { trusted: readonly string[]; now?: () => number };
  /** Test hook: Enterprise modules instead of those found in ee/backend (ADR-232). */
  eeModules?: EeBackendModule[];
  /** Test hook: how client ID metadata documents are fetched (ADR-274). */
  cimd?: CimdFetcher;
  /** Test hook: the public resolvers a measurement's claim asks for its TXT record (ADR-296). */
  txtLookup?: TxtLookup;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Cloud's entitlements and limits (ADR-177); null in Community (no row, no checks). */
    entitlements: EntitlementsService | null;
    /** The installation's Enterprise licence (ADR-232); Cloud's never has one. */
    license: LicenseService;
    /** Cloud: the nodes ingest saw, for the bill (SR-8); null in Community. */
    nodeSightings: NodeSightings | null;
    /** Cloud: what each agent sent and what was refused, by day (ADR-372). */
    agentDays: AgentDays | null;
    /** Cloud with Uptime: measurements (ADR-296), shared with the internal API's app. */
    measurements: MeasurementsService | null;
  }
}

export async function buildApp(config: Config, deps: AppDeps): Promise<FastifyInstance> {
  setEgressLearningDays(config.egressLearningDays);
  const app = Fastify({
    trustProxy: config.trustProxy,
    logger: {
      // The worker's in-process reads log only what goes wrong, not each request.
      level: deps.serviceReads ? 'warn' : config.logLevel,
      // Credentials never reach the log, whatever a serializer adds later (ADR-125).
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
      // Codes in URLs are credentials (an install code, ADR-176; OAuth's code): never logged.
      serializers: { req: requestWithoutCodes },
      ...(deps.logStream
        ? { stream: deps.logStream }
        : config.isDevelopment
          ? { transport: { target: 'pino-pretty' } }
          : {}),
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  if (deps.onRoute) app.addHook('onRoute', deps.onRoute);
  // First: each request's org scope, which authentication binds (ADR-174).
  registerOrgScope(app);
  // The public status pages' host (ADR-290): only its own routes, and never a credential read
  // there. Before authentication, so a cookie or token sent to it is dropped first.
  const statusHost =
    config.edition === 'cloud' && uptimeOn(config) && config.uptime.statusUrl
      ? statusHostOf(config.uptime.statusUrl)
      : null;
  if (statusHost) registerStatusHostGuard(app, statusHost);
  // A measurement's private report (ADR-296) never reads or sets a cookie: dropped first.
  if (config.edition === 'cloud' && uptimeOn(config)) registerReportGuard(app);
  registerCommunityOnlyGuard(app, config.edition);
  const systemDb = deps.systemDb ?? deps.db;
  app.decorate('systemDb', systemDb);
  app.decorate('edition', config.edition);
  // Cloud's account checks and limits (ADR-175); `fetch` is replaced in tests.
  const accounts =
    config.edition === 'cloud'
      ? new CloudAccounts(config.accounts, deps.fetch ?? globalThis.fetch)
      : null;
  app.decorate('accounts', accounts);
  // Cloud: each org's share of reads and streams (SR-9).
  app.decorate(
    'orgLimits',
    config.edition === 'cloud' ? (deps.orgLimits ?? new OrgLimits()) : null,
  );
  // Cloud's plans (ADR-177): read across orgs (ingest, the tiers), so on the owner's connection.
  const entitlements =
    config.edition === 'cloud' ? (deps.entitlements ?? new EntitlementsService(systemDb)) : null;
  app.decorate('entitlements', entitlements);
  // Self-hosted Enterprise (ADR-232): the licence every Pro gate reads (proFeatures).
  const license = new LicenseService({ config, db: deps.db, ...(deps.licenseTest ?? {}) });
  app.decorate('license', license);
  // Cloud's funnel (ADR-179): written under each event's org, on the request path's pool.
  app.decorate(
    'funnel',
    config.edition === 'cloud' && !deps.serviceReads ? new FunnelRecorder(deps.db, app.log) : null,
  );
  registerProblemHandlers(app);
  // JSON only: text/plain is a CORS "simple" content type usable for CSRF (ADR-034).
  app.removeContentTypeParser('text/plain');
  app.decorateRequest('user', null);
  registerClientIp(app, {
    clientIpHeader: config.clientIpHeader,
    clientCountryHeader: config.clientCountryHeader,
    trustedProxies: parseTrustedProxies(config.trustedProxies),
    // Cloud: Secure cookies always (ADR-181), whatever built the configuration.
    cookieSecure: config.edition === 'cloud' ? 'always' : config.cookieSecure,
  });
  registerCsrfProtection(app, config.publicUrl);
  // Read-only demo (ADR-122): every change is refused here, before any route runs.
  registerDemoGuard(app, config.demoMode);

  // Cloud: the strict policy and headers (ADR-181); Community: helmet's defaults, as 0.5.0.
  await app.register(helmet, config.edition === 'cloud' ? CLOUD_HELMET : {});
  await app.register(cookie);
  // Per visitor, also behind a proxy (WATCHLOG_CLIENT_IP_HEADER), or per API token when a
  // request has one; routes may key otherwise.
  await app.register(rateLimit, {
    global: false,
    keyGenerator: (request) =>
      request.apiToken ? `api-token:${request.apiToken.id}` : request.clientIp,
  });
  // OAuth for the MCP server (ADR-274): never in demo mode or without MCP (config.ts). The
  // addresses come from the public URL (the setting is read when a request needs it).
  const oauthOn = config.mcpEnabled && config.mcpOAuthEnabled && !config.demoMode;
  const oauth = oauthOn
    ? {
        urls: async (request: FastifyRequest): Promise<OAuthUrls> =>
          oauthUrls(await publicBase(request, settings)),
      }
    : undefined;
  // Personal API tokens (ADR-125) and OAuth access tokens: before the session cookie and the
  // demo's sessions.
  registerApiTokenAuth(app, {
    db: deps.db,
    systemDb,
    restPerMinute: config.apiTokenLimits.restPerMinute,
    demoMode: config.demoMode,
    ...(oauth ? { oauth } : {}),
  });
  // Cloud's support mode (ADR-179): a staff member's read-only session for one org, checked
  // before the session cookie.
  if (config.edition === 'cloud' && !deps.serviceReads) registerSupportMode(app, { systemDb });
  // The alert worker's reads for the notifications' likely cause (ADR-157): its app only.
  if (deps.serviceReads) registerServiceIdentity(app, systemDb);
  // Read-only demo (ADR-122): signed sessions without database rows, and small queries.
  const demoSessions = new DemoSessions(config.secretKey);
  if (config.demoMode) {
    registerDemoSessions(app, { systemDb, sessions: demoSessions });
    const limit = registerDemoQueryLimits(app);
    registerDemoHiddenFacts(app);
    // The shared answer cache and load shedding (ADR-206): after the hidden facts, so a
    // stored answer is the filtered one. Never in Cloud.
    if (demoCacheEnabled(config))
      registerDemoCache(app, {
        bucketS: config.demoCache.seconds,
        maxBytes: config.demoCache.maxMb * 1024 * 1024,
        maxUpstream: config.demoCache.maxUpstream,
        upstreamRoutes: DEMO_QUERY_ROUTES,
        limit,
        ...(deps.now ? { now: deps.now } : {}),
      });
    else registerDemoQueryRateLimit(app, limit);
  }
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'WatchLog API', version: config.version },
    },
  });

  // The cluster-token check runs before the org is known (ADR-174).
  const tokens = new TokenCache(systemDb);
  // Wakes integrations collectors waiting on their configuration (ADR-131).
  const collectors = new ConfigNotifier();
  // Logs on demand (ADR-167): readers and agents meet here, in this process only.
  const logBroker = new LogBroker();
  app.decorate('collectorNotifier', collectors);
  // Cloud with VICTORIAMETRICS_URL_3D and _30D: the org's tier (ADR-177); else the one URL.
  const victoria = metricsClient(config, entitlements, app.log, 10_000, config.queryTimeoutMs);
  if (!victoria) app.log.warn('VICTORIAMETRICS_URL is not set; ingest will answer 503');
  // Cloud: each org's concurrent metric queries are capped (SR-9, lib/org-queries.ts).
  if (victoria && config.edition === 'cloud')
    victoria.limitPerOrg(deps.orgQueries ?? new OrgQueryLimiter());
  // Cloud: a new node over the plan gets 402 at ingest (ADR-177); Community has no gate.
  const nodeGate = entitlements ? new NodeGate(systemDb, entitlements, app.log) : null;
  // Cloud: the nodes the written series name, counted for the bill next to heartbeats (SR-8).
  const nodeSightings = entitlements ? new NodeSightings(deps.db, app.log) : null;
  app.decorate('nodeSightings', nodeSightings);
  // Cloud: what each agent sent and what was refused, for the Cloud admin (ADR-372).
  const agentDays = entitlements ? new AgentDays(systemDb, app.log, deps.now) : null;
  app.decorate('agentDays', agentDays);
  if (agentDays) {
    app.addHook('onReady', async () => agentDays.start());
    app.addHook('onClose', () => agentDays.stop());
  }
  // Cloud: each org's active series, capped at ingest (SR-3).
  const seriesGate = entitlements ? new SeriesGate(entitlements, app.log) : null;
  // Send test and Telegram's getMe go out through the outbound proxy (ADR-080).
  // Cloud: users' Slack and webhook URLs go through the egress policy (ADR-181).
  const alertHttp = new HttpClient(
    config.proxy,
    config.edition === 'cloud' ? new EgressPolicy(deps.resolve) : null,
  );
  app.addHook('onClose', () => alertHttp.close());
  const settings = new SettingsService(deps.db, config);
  // The lists of known holes and of versions that ended: what the ingest judges Security with.
  const lists = listsSource(deps.db);
  // Client ID metadata documents (ADR-274) are fetched through the egress policy in every
  // edition: an address someone else chose, fetched by this server (ADR-181).
  const cimd = oauthOn ? (deps.cimd ?? new CimdFetcher(new EgressPolicy(deps.resolve))) : null;
  if (cimd) app.addHook('onClose', () => cimd.close());
  // The org's privacy choices (ADR-251): one cache for the settings page and the heartbeat.
  const privacy = new PrivacySettings(deps.db);
  // Enterprise modules (ee/backend, ADR-232, ADR-233), if ee/ is there: found once, given one
  // host for their API and ingest routes. Without ee/ nothing is imported or logged.
  const eeModules = deps.eeModules ?? (await loadEeModules());
  const ee = eeHost(config, license, entitlements, app.log, {
    db: deps.db,
    systemDb,
    secretKey: config.secretKey,
    victoria,
    notifier: collectors,
    eventsRetentionDays: config.eventsRetentionDays,
    ...(deps.now ? { now: deps.now } : {}),
  });
  // Your metrics (1.0.0, ADR-236): what the collectors scrape, what each series belongs to,
  // and the one pipeline scrapes, remote write and pushes go through. Every edition.
  const ownTargets = new Targets(deps.db, deps.now);
  const ownProbes = new Probes(deps.db, victoria ?? null, ownTargets, deps.now);
  const own = new OwnMetrics({
    db: deps.db,
    victoria: victoria ?? null,
    limits: ownLimitsProvider({
      config,
      db: deps.db,
      entitlements,
      license,
      ...(deps.now ? { now: deps.now } : {}),
    }),
    log: app.log,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const ownIngest = {
    own,
    targets: ownTargets,
    belonging: new Belonging(deps.db, deps.now),
    probes: ownProbes,
    ...(deps.now ? { now: deps.now } : {}),
  };
  app.decorate('ownMetrics', own);
  // What ingest did with own-metrics calls (1.0.3): taken, limited, shed.
  const ownIngestStats = new OwnIngestStats(app.log);
  app.decorate('ownIngestStats', ownIngestStats);
  // Alerts on own metrics read the org's limits and a watched metric's usual range.
  const ownUsual = new OwnUsual(victoria);
  configureOwnAlerts({ limits: async (orgId) => (await own.usage(orgId)).limits, usual: ownUsual });
  // What changed reads the watched own metrics with its own keys (ADR-238).
  setExtraQueries(watchedQueries);
  // The collector's section: the endpoints this collector scrapes, and a search when one runs.
  registerCollectorSection('own_metrics', async ({ clusterId, host }) => {
    const targets = await ownTargets.forCollector(clusterId, host);
    const probe = ownProbes.current(clusterId);
    const candidates =
      probe && !probe.answered.has(host) ? probe.candidates.filter((c) => c.host === host) : [];
    // An address a user is testing on the Add a source page (1.0.3).
    const test = ownProbes.pendingTest(clusterId, host);
    if (!targets.length && !candidates.length && !test) return undefined;
    return {
      interval_s: SCRAPE_INTERVAL_S,
      targets: targets.map((t) => ({ id: t.id, url: t.url })),
      ...(test ? { test: { id: test.id, candidates: [{ id: 'test', url: test.url }] } } : {}),
      ...(candidates.length
        ? {
            probe: { id: probe!.id, candidates: candidates.map((c) => ({ id: c.id, url: c.url })) },
          }
        : {}),
    };
  });
  if (!deps.serviceReads) {
    app.addHook('onReady', async () => own.start());
    app.addHook('onClose', () => own.stop());
  }
  // Uptime (ADR-290): WatchLog Cloud once switched on, and the demo with checks from its own
  // agents only. Elsewhere none: no routes (404), no collector section, no prober token.
  const uptime = uptimeOn(config)
    ? new UptimeEngine({
        systemDb,
        victoria: victoria ?? undefined,
        log: app.log,
        notifyCollectors: (clusterId) => collectors.notify(clusterId),
        onFirstResult: (m, to) =>
          app.funnel?.emit({
            name: 'first_check_result',
            orgId: m.org_id,
            props: { kind: m.kind, result: to },
          }),
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.uptimeAfter ? { after: deps.uptimeAfter } : {}),
      })
    : null;
  if (uptime) {
    registerCollectorSection('uptime', async ({ clusterId, host }) =>
      uptime.agentWork(clusterId, host),
    );
    if (!deps.serviceReads) {
      let sweeping: ReturnType<typeof setInterval> | undefined;
      app.addHook('onReady', async () => {
        sweeping = setInterval(() => {
          uptime
            .sweep()
            .catch((err: Error) => app.log.warn({ err: err.message }, 'uptime: sweep failed'));
        }, UPTIME_SWEEP_EVERY_MS);
        sweeping.unref();
      });
      app.addHook('onClose', async () => clearInterval(sweeping));
    }
  } else {
    dropCollectorSection('uptime');
  }
  // Cloud checks: the addresses users type are checked again here, at save (the prober
  // checks before every request too). The demo checks from its agents only.
  const uptimeRules: CloudRules | null =
    config.edition === 'cloud'
      ? {
          egress: new EgressPolicy(deps.resolve),
          own: ownAddresses(config.uptime.deny),
          blocked: async (host) =>
            !!(await systemDb
              .selectFrom('uptime_blocked_hosts')
              .select('host')
              .where('host', '=', host.toLowerCase())
              .executeTakeFirst()),
        }
      : null;
  // Measurements (ADR-296): Cloud with Uptime; their monitors are the system org's, checked
  // by this process's engine under the same Cloud rules.
  const measurements =
    config.edition === 'cloud' && uptime && entitlements
      ? new MeasurementsService({
          systemDb,
          victoria,
          entitlements,
          engine: uptime,
          rules: uptimeRules,
          secretKey: config.secretKey,
          ...(config.uptime.measurementsMax !== undefined
            ? { max: config.uptime.measurementsMax }
            : {}),
          publicUrl: () => publicBaseUrl(settings),
          log: app.log,
          ...(deps.now ? { now: deps.now } : {}),
        })
      : null;
  app.decorate('measurements', measurements);
  // One answer cache for GET /causes and the likelyCause fields (ADR-155).
  // A resolved alert answers from the cause kept while it fired (ADR-313).
  const causes = deps.causes ?? new CausesService({ recorded: dbRecorded(deps.db) });
  // Right-sizing (ADR-168): the use over the window, kept an hour per cluster.
  const rightSizing = new RightSizingService(
    deps.db,
    victoria,
    settings,
    config.rightSizing,
    app.log,
  );

  await app.register(
    async (api) => {
      await api.register(healthRoutes, {
        version: config.version,
        edition: config.edition,
        license,
      });
      await api.register(licenseRoutes, {
        db: deps.db,
        license,
        config,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(setupRoutes, {
        setup: deps.setup,
        systemDb,
        demoMode: config.demoMode,
        uptime: uptimeOn(config),
        cloud: config.edition === 'cloud',
        demoMcpToken: config.demoMode ? deps.seed?.demoMcp?.token : undefined,
        smtpConfigured: async () => !!(await settings.alerting()).smtp,
        // Across orgs, right after the first one is made: the owner's connection.
        afterSetup: async () => {
          await bootstrapCluster(app, config, systemDb);
          if (deps.seed) await applySeed(systemDb, deps.seed, app.log);
        },
      });
      await api.register(authRoutes, { systemDb });
      await api.register(demoRoutes, {
        systemDb,
        db: deps.db,
        demoMode: config.demoMode,
        sessions: demoSessions,
      });
      await api.register(clusterRoutes, { db: deps.db, config, tokens, settings, victoria });
      await api.register(queryRoutes, { db: deps.db, victoria });
      await api.register(dockerRoutes, { db: deps.db, victoria });
      await api.register(serverRoutes, { db: deps.db, victoria, version: config.version });
      await api.register(certsJobsRoutes, { db: deps.db, systemDb, demoMode: config.demoMode });
      await api.register(processRuleRoutes, { db: deps.db, victoria });
      await api.register(kubernetesRoutes, {
        db: deps.db,
        victoria,
        settings,
        version: config.version,
      });
      await api.register(logsRoutes, { db: deps.db, settings, broker: logBroker });
      await api.register(rightSizingRoutes, { db: deps.db, rightSizing });
      await api.register(egressRoutes, {
        db: deps.db,
        victoria: victoria ?? null,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(egressMapRoutes, {
        db: deps.db,
        victoria: victoria ?? null,
        demoMode: config.demoMode,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(goneRoutes, {
        db: deps.db,
        victoria: victoria ?? null,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(securityRoutes, {
        db: deps.db,
        victoria: victoria ?? null,
        look: {
          lists,
          namespaces: () => settings.namespaces(),
          learningDays: config.securityLearningDays,
        },
        demoMode: config.demoMode,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(searchRoutes, { db: deps.db });
      await api.register(overviewRoutes, { db: deps.db, victoria, settings, causes });
      await api.register(serviceMapRoutes, { db: deps.db, victoria, config, settings });
      await api.register(onboardingRoutes, {
        db: deps.db,
        victoria: victoria ?? null,
        config,
        settings,
      });
      await api.register(alertRoutes, {
        db: deps.db,
        config,
        http: alertHttp,
        settings,
        victoria,
        causes,
      });
      await api.register(settingsRoutes, { db: deps.db, settings, http: alertHttp, privacy });
      await api.register(applicationRoutes, {
        db: deps.db,
        notifier: collectors,
        secretKey: config.secretKey,
        victoria,
        install: installTarget(config, settings),
        causes,
        config,
      });
      await api.register(connectRoutes, {
        db: deps.db,
        notifier: collectors,
        secretKey: config.secretKey,
      });
      await api.register(causesRoutes, { db: deps.db, causes });
      await api.register(logFindingsRoutes, { db: deps.db, settings });
      await api.register(machineLimitsRoutes, {
        db: deps.db,
        victoria: victoria ?? null,
        now: deps.now,
      });
      // What changed (ADR-199, ADR-202): Pro only; Community answers 404.
      await api.register(whatChangedRoutes, {
        db: deps.db,
        config,
        causes,
        victoria,
        ...(deps.now ? { now: deps.now } : {}),
      });
      // All clusters and fleets (ADR-226): Pro only, as What changed.
      await api.register(allClustersRoutes, {
        db: deps.db,
        victoria,
        config,
        causes,
        ...(deps.now ? { now: deps.now } : {}),
      });
      // Anomaly alerts' page and "Was this worth an alert?" (ADR-200): Pro only, as above.
      await api.register(anomalyFeedbackRoutes, {
        db: deps.db,
        config,
        victoria,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(apiTokenRoutes, { db: deps.db });
      // The consent page and Settings → Connected apps (ADR-274).
      if (oauthOn) {
        await api.register(oauthApiRoutes, {
          systemDb,
          settings,
          cimd: cimd!,
          edition: config.edition,
        });
      }
      await api.register(ownMetricsRoutes, {
        db: deps.db,
        own,
        targets: ownTargets,
        probes: ownProbes,
        tokens,
        notifier: collectors,
        endpointFor: installTarget(config, settings).endpointFor,
        belonging: ownIngest.belonging,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(ownMetricReadRoutes, { db: deps.db, own, usual: ownUsual, victoria });
      await api.register(changeEventRoutes, {
        db: deps.db,
        tokens,
        belonging: ownIngest.belonging,
        eventsRetentionDays: config.eventsRetentionDays,
        bucket: deps.ingestBuckets?.changeEvents,
        ...(deps.now ? { now: deps.now } : {}),
      });
      await api.register(ownAlertRoutes, { db: deps.db, own, usual: ownUsual, victoria });
      await api.register(ownDashboardRoutes, { db: deps.db, own, usual: ownUsual, victoria });
      if (uptime) {
        const uptimeOpts = {
          db: deps.db,
          systemDb,
          engine: uptime,
          victoria,
          entitlements,
          cloudRules: uptimeRules,
          edition: config.edition,
          ...(deps.now ? { now: deps.now } : {}),
        };
        // The status page's settings (ADR-290, slice 3), beside the monitors.
        const statusOpts = {
          db: deps.db,
          systemDb,
          planOf: async (orgId: string) =>
            entitlements ? (await entitlements.get(orgId)).plan : null,
          ...(config.uptime.statusUrl ? { statusUrl: config.uptime.statusUrl } : {}),
          ...(config.uptime.statusRootOrg ? { rootOrg: config.uptime.statusRootOrg } : {}),
        };
        // Cloud only (marked for the isolation suite), and the demo's read-only Uptime.
        if (config.edition === 'cloud') {
          await registerCloudOnly(api, config.edition, uptimeRoutes, uptimeOpts);
          await registerCloudOnly(api, config.edition, statusPageRoutes, statusOpts);
          // A measurement's claim (ADR-296): proving the domain, stopping, making it yours.
          if (measurements) {
            await registerCloudOnly(api, config.edition, claimRoutes, {
              claims: new ClaimService({
                systemDb,
                measurements,
                victoria,
                entitlements,
                settings,
                edition: config.edition,
                ...(deps.txtLookup ? { lookup: deps.txtLookup } : {}),
                ...(deps.now ? { now: deps.now } : {}),
              }),
              measurements,
              settings,
            });
          }
        } else {
          await api.register(uptimeRoutes, uptimeOpts);
          await api.register(statusPageRoutes, statusOpts);
        }
      }
      // Cloud only (ADR-173): Community never registers these, so they answer 404.
      if (accounts && entitlements) {
        await registerCloudOnly(api, config.edition, cloudApiRoutes, {
          db: deps.db,
          systemDb,
          config,
          settings,
          accounts,
          entitlements,
          victoria,
        });
      }
      await api.register(userRoutes, {
        db: deps.db,
        systemDb,
        settings,
        secretKey: config.secretKey,
      });
      // Enterprise modules (ee/backend, ADR-232), if ee/ is there: each route behind its
      // licence feature, read per request. Without ee/ nothing is imported or logged.
      await registerEe(api, ee, eeModules);
      // The public API only (ADR-126): routes tagged `public`, with the bearer scheme.
      let spec: Record<string, unknown> | undefined;
      api.get(
        '/openapi.json',
        { schema: { hide: true } },
        async () => (spec ??= publicSpec(app.swagger() as unknown as Record<string, unknown>)),
      );
    },
    { prefix: API_PREFIX },
  );
  // OAuth's metadata, registration, token and revocation endpoints (ADR-274), at the root.
  if (oauthOn) {
    await registerOAuthServer(app, {
      systemDb,
      settings,
      cimd: cimd!,
      exempt: parseTrustedProxies([
        ...ANTHROPIC_EGRESS,
        ...OPENAI_EGRESS,
        ...config.mcpOAuthExemptRanges,
      ]),
    });
  }
  // ChatGPT's domain check (WATCHLOG_OPENAI_APPS_CHALLENGE), never in demo mode (config.ts).
  if (config.openaiAppsChallenge && !config.demoMode) {
    registerAppsChallenge(app, config.openaiAppsChallenge);
  }
  // The MCP server (ADR-127): API tokens and OAuth access tokens, on by default
  // (WATCHLOG_MCP_ENABLED).
  if (config.mcpEnabled) {
    await registerMcpRoutes(app, {
      ...(oauth ? { oauth } : {}),
      db: deps.db,
      version: config.version,
      callsPerMinute: config.apiTokenLimits.mcpCallsPerMinute,
      whatChanged: () => whatChangedExists(config, license),
      ...(config.demoMode
        ? {
            demo: {
              visitorCallsPerMinute:
                deps.seed?.demoMcp?.visitorCallsPerMinute ?? DEMO_MCP_VISITOR_CALLS_PER_MINUTE,
              totalCallsPerMinute:
                deps.seed?.demoMcp?.totalCallsPerMinute ?? DEMO_MCP_TOTAL_CALLS_PER_MINUTE,
            },
          }
        : {}),
    });
  }
  // The public status pages (ADR-290, slice 3): Cloud with Uptime and a status host only, and
  // only on that host (status-public.ts).
  if (statusHost && uptime) {
    const snapshots = new StatusSnapshots({
      db: deps.db,
      systemDb,
      engine: uptime,
      victoria: victoria ?? null,
      planOf: async (orgId) => (entitlements ? (await entitlements.get(orgId)).plan : null),
      ...(deps.now ? { now: deps.now } : {}),
    });
    await registerCloudOnly(app, config.edition, statusPublicRoutes, {
      systemDb,
      snapshots,
      host: statusHost,
      ...(config.uptime.statusRootOrg ? { rootOrg: config.uptime.statusRootOrg } : {}),
      signupUrl: config.publicUrl
        ? `${config.publicUrl.replace(/\/+$/, '')}/signup`
        : 'https://watchlog.io/',
    });
  }
  // A measurement's private report (ADR-296): on the dashboard's host, `/measurement/<token>`.
  if (measurements) {
    await registerCloudOnly(app, config.edition, measurementReportRoutes, {
      systemDb,
      victoria,
      measurements,
      place: config.uptime.proberPlace ?? null,
      supportEmail: config.accounts.supportEmail,
      ...(deps.now ? { now: deps.now } : {}),
    });
  }
  // Every edition: the server install script with this install's address (ADR-209).
  await app.register(installScriptRoutes, { config, settings });
  // Cloud: the kubectl manifest behind an install code, at the ingest address's root.
  await registerCloudOnly(app, config.edition, installManifestRoutes, {
    systemDb,
    config,
    settings,
  });
  // The internal API (ADR-177, ADR-178) is not here: it has its own listener
  // (modules/internal/app.ts), so the public one answers 404 for /internal/*.
  await app.register(ingestRoutes, {
    prefix: '/ingest/v1',
    db: deps.db,
    tokens,
    victoria,
    agentBucket: deps.ingestBuckets?.agent,
    clusterAgentBucket: deps.ingestBuckets?.clusterAgent,
    clusterBucket: deps.ingestBuckets?.cluster,
    eventsRetentionDays: config.eventsRetentionDays,
    notifier: collectors,
    secretKey: config.secretKey,
    logs: logBroker,
    nodeGate,
    seriesGate,
    nodeSightings,
    agentDays,
    own: ownIngest,
    metricWriteBucket: deps.ingestBuckets?.metricWrite,
    metricPushBucket: deps.ingestBuckets?.metricPush,
    metricOrgWriteBucket: deps.ingestBuckets?.metricOrgWrite,
    metricOrgPushBucket: deps.ingestBuckets?.metricOrgPush,
    pressure: deps.pressure,
    ownStats: ownIngestStats,
    ee: (ingest) => registerEeIngest(ingest, ee, eeModules),
    privacy,
    lists,
    ...(uptime
      ? {
          uptime: {
            engine: uptime,
            prober: config.edition === 'cloud',
            proberTokens: [config.uptime.proberToken, config.uptime.previousProberToken].filter(
              (t): t is string => !!t,
            ),
          },
        }
      : {}),
  });

  // Seeded services (ADR-142): monitored as soon as the agents report them, so tried on
  // start and every minute while any is still missing.
  const seededServices = deps.seed?.services ?? [];
  let seeding: ReturnType<typeof setInterval> | undefined;
  if (seededServices.length) {
    const seedServices = () =>
      applySeedServices(systemDb, seededServices, collectors, app.log, victoria).catch(
        (err: Error) => app.log.error({ err: err.message }, 'seed: services not applied'),
      );
    app.addHook('onReady', async () => {
      await seedServices();
      seeding = setInterval(() => void seedServices(), 60_000);
      seeding.unref();
    });
    app.addHook('onClose', async () => clearInterval(seeding));
  }

  // The seed's Uptime monitors (ADR-290, the demo's): where Uptime runs, tried on start and
  // every minute until each one's collector has reported.
  const seededUptime = deps.seed?.uptime;
  if (uptime && seededUptime?.monitors.length) {
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = async () => {
      try {
        const r = await applySeedUptime(
          systemDb,
          seededUptime,
          (id) => collectors.notify(id),
          app.log,
        );
        if (!r.pending.length) clearInterval(timer);
      } catch (err) {
        app.log.error({ err: (err as Error).message }, 'seed: uptime monitors not applied');
      }
    };
    app.addHook('onReady', async () => {
      timer = setInterval(() => void run(), 60_000);
      timer.unref();
      await run();
    });
    app.addHook('onClose', async () => clearInterval(timer));
  }

  // The seed's own-metrics section (ADR-236): tried on start and every minute until its
  // clusters exist and its metrics have reported (a pin needs the metric's series).
  const seededOwn = deps.seed?.ownMetrics;
  if (seededOwn) {
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = async () => {
      try {
        const r = await applySeedOwnMetrics(systemDb, seededOwn, app.log);
        if (!r.pending) clearInterval(timer);
      } catch (err) {
        app.log.error({ err: (err as Error).message }, 'seed: own metrics not applied');
      }
    };
    app.addHook('onReady', async () => {
      timer = setInterval(() => void run(), 60_000);
      timer.unref();
      await run();
    });
    app.addHook('onClose', async () => clearInterval(timer));
  }

  // The last log lines of what just failed (ADR-338): here, where the agents fetch log requests.
  if (deps.readsLogs) {
    const reader = new LogReader({
      systemDb,
      db: deps.db,
      broker: logBroker,
      access: () => settings.logsAccess(),
      log: app.log,
    });
    let timer: ReturnType<typeof setInterval> | undefined;
    app.addHook('onReady', async () => {
      timer = setInterval(() => void reader.tick(), LOG_READER_EVERY_MS);
      timer.unref();
    });
    app.addHook('onClose', async () => clearInterval(timer));
  }

  // Enterprise modules' seed sections (ADR-233, the demo's network devices): tried on start
  // and every minute until each says nothing is pending.
  const moduleSeeds = eeModules.filter((m) => m.seed && deps.seed?.modules?.[m.name] !== undefined);
  if (moduleSeeds.length) {
    const pending = new Set(moduleSeeds.map((m) => m.name));
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = async () => {
      const org = await systemDb
        .selectFrom('orgs')
        .select('id')
        .orderBy('created_at')
        .limit(1)
        .executeTakeFirst();
      if (!org) return;
      for (const m of moduleSeeds) {
        if (!pending.has(m.name)) continue;
        try {
          const r = await m.seed!(ee, org.id, deps.seed!.modules![m.name]);
          if (!r.pending) pending.delete(m.name);
        } catch (err) {
          app.log.error(
            { err: (err as Error).message, module: m.name },
            'seed: module not applied',
          );
        }
      }
      if (!pending.size) clearInterval(timer);
    };
    app.addHook('onReady', async () => {
      await run();
      if (pending.size) {
        timer = setInterval(() => void run(), 60_000);
        timer.unref();
      }
    });
    app.addHook('onClose', async () => clearInterval(timer));
  }

  // The worker's in-process app serves reads only; the backend maintains the partitions.
  if (deps.serviceReads) return app;
  // Event partitions (ADR-061): on start, then every 6 hours.
  const maintain = () =>
    ensureEventPartitions(systemDb, config.eventsRetentionDays).catch((err: Error) =>
      app.log.error({ err: err.message }, 'event partition maintenance failed'),
    );
  let maintenance: ReturnType<typeof setInterval> | undefined;
  app.addHook('onReady', async () => {
    await maintain();
    maintenance = setInterval(() => void maintain(), 6 * 3_600_000);
    maintenance.unref();
  });
  app.addHook('onClose', async () => clearInterval(maintenance));

  return app;
}

/** Creates the Helm-configured Kubernetes cluster once an org exists (ADR-069). */
export async function bootstrapCluster(app: FastifyInstance, config: Config, db: AppDeps['db']) {
  if (!config.bootstrapCluster) return;
  const { name, token } = config.bootstrapCluster;
  const result = await ensureBootstrapCluster(db, name, token);
  if (result === 'created')
    app.log.info({ cluster: name }, 'Kubernetes cluster created from the Helm chart token');
  if (result === 'no-org') app.log.info('cluster bootstrap waits for first-run setup');
  if (result === 'revoked' || result === 'deleted') {
    app.log.info(
      { cluster: name, reason: result },
      `Helm chart token ${result === 'revoked' ? 'was revoked' : 'belongs to a deleted cluster'}; not recreating it`,
    );
  }
}
