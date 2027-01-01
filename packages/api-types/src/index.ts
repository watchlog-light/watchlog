// SPDX-License-Identifier: AGPL-3.0-only
// Types for the public REST API (SPEC §8), generated from the backend's OpenAPI
// document: run `pnpm api-types:generate` after changing a route schema.
import type { paths } from './generated/openapi.js';

export type { paths } from './generated/openapi.js';

type JsonBody<T> = T extends { content: { 'application/json': infer B } } ? B : never;
type Responses<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  responses: infer R;
}
  ? R
  : never;
type RequestBody<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  requestBody?: infer B;
}
  ? JsonBody<NonNullable<B>>
  : never;

export type HealthResponse = JsonBody<Responses<'/api/v1/health', 'get'>[200]>;
export type SetupStatus = JsonBody<Responses<'/api/v1/setup', 'get'>[200]>;
export type SetupRequest = RequestBody<'/api/v1/setup', 'post'>;
export type LoginRequest = RequestBody<'/api/v1/auth/login', 'post'>;
export type DemoSessionResponse = JsonBody<Responses<'/api/v1/demo/session', 'post'>[200]>;
/** The demo's scenarios and where each last happened (ADR-314, demo mode only). */
export type DemoScenarios = JsonBody<Responses<'/api/v1/demo/scenarios', 'get'>[200]>;
export type DemoScenarioOccurrence = NonNullable<DemoScenarios['scenarios'][number]['occurrence']>;
export type UserEnvelope = JsonBody<Responses<'/api/v1/me', 'get'>[200]>;
export type CurrentUser = UserEnvelope['user'];

export type ClusterList = JsonBody<Responses<'/api/v1/clusters', 'get'>[200]>;
export type Cluster = ClusterList['clusters'][number];
/** Ingest failing now (ADR-117). */
export type IngestFailure = NonNullable<Cluster['ingestFailure']>;
export type CreateClusterRequest = RequestBody<'/api/v1/clusters', 'post'>;
export type CreateClusterResponse = JsonBody<Responses<'/api/v1/clusters', 'post'>[201]>;
export type ClusterDetail = JsonBody<Responses<'/api/v1/clusters/{id}', 'get'>[200]>;
export type ClusterToken = ClusterDetail['tokens'][number];
export type IssueTokenResponse = JsonBody<Responses<'/api/v1/clusters/{id}/tokens', 'post'>[201]>;
/** The live connection checklist (ADR-176). */
export type OnboardingStatus = JsonBody<
  Responses<'/api/v1/clusters/{id}/onboarding-status', 'get'>[200]
>;
export type OnboardingStep = OnboardingStatus['steps'][number];

export type DockerHostList = JsonBody<Responses<'/api/v1/clusters/{id}/docker/hosts', 'get'>[200]>;
export type DockerHost = DockerHostList['hosts'][number];
export type DockerContainerList = JsonBody<
  Responses<'/api/v1/clusters/{id}/docker/containers', 'get'>[200]
>;
export type DockerContainer = DockerContainerList['containers'][number];
// Server fleets (ADR-207).
export type ServerList = JsonBody<Responses<'/api/v1/clusters/{id}/servers', 'get'>[200]>;
// Certificates and scheduled jobs (0.10, ADR-224).
export type CertificateList = JsonBody<Responses<'/api/v1/clusters/{id}/certificates', 'get'>[200]>;
export type TlsCertificate = CertificateList['certificates'][number];
export type InventoryCoverage = CertificateList['coverage'][number];
export type CertificateDetail = JsonBody<
  Responses<'/api/v1/clusters/{id}/certificates/{certId}', 'get'>[200]
>;
export type ScheduledJobList = JsonBody<
  Responses<'/api/v1/clusters/{id}/scheduled-jobs', 'get'>[200]
>;
export type ScheduledJob = ScheduledJobList['jobs'][number];
export type JobRun = ScheduledJob['recent'][number];
export type ScheduledJobDetail = JsonBody<
  Responses<'/api/v1/clusters/{id}/scheduled-jobs/{jobId}', 'get'>[200]
>;
// The run timeline and the first-find card (0.13.0, ADR-230).
export type JobTimeline = JsonBody<
  Responses<'/api/v1/clusters/{id}/scheduled-jobs/timeline', 'get'>[200]
>;
export type JobTimelineLane = JobTimeline['jobs'][number];
export type JobTimelineSlot = JobTimelineLane['slots'][number];
export type FirstFind = JsonBody<Responses<'/api/v1/clusters/{id}/first-find', 'get'>[200]>;
export type ServerRow = ServerList['servers'][number];
export type FleetWorkload = NonNullable<ServerList['workloads']>[number];
export type ServerDetail = JsonBody<
  Responses<'/api/v1/clusters/{id}/servers/{server}', 'get'>[200]
>;
export type ServerEdge = ServerDetail['talksTo'][number];
export type ServerWorkloadList = JsonBody<
  Responses<'/api/v1/clusters/{id}/servers/{server}/workloads', 'get'>[200]
>;
export type ServerWorkload = ServerWorkloadList['workloads'][number];
export type ServerWorkloadDetail = JsonBody<
  Responses<'/api/v1/clusters/{id}/servers/{server}/workloads/{workload}', 'get'>[200]
>;
export type ProcessRuleList = JsonBody<
  Responses<'/api/v1/clusters/{id}/process-rules', 'get'>[200]
>;
export type ProcessRule = ProcessRuleList['rules'][number];
export type KubeOverview = JsonBody<Responses<'/api/v1/clusters/{id}/overview', 'get'>[200]>;
export type OverviewProblem = KubeOverview['problems']['items'][number];
export type OverviewEvent = KubeOverview['events'][number];
export type OverviewMarker = KubeOverview['markers'][number];
export type OverviewNode = KubeOverview['nodes'][number];
export type OverviewTop = KubeOverview['top']['cpu'][number];
export type OverviewPod = KubeOverview['pods'][number];
export type KubeNodeList = JsonBody<Responses<'/api/v1/clusters/{id}/nodes', 'get'>[200]>;
export type KubeNode = KubeNodeList['nodes'][number];
export type KubeNodeDetail = JsonBody<Responses<'/api/v1/clusters/{id}/nodes/{name}', 'get'>[200]>;
export type KubeWorkloadList = JsonBody<Responses<'/api/v1/clusters/{id}/workloads', 'get'>[200]>;
export type KubeWorkload = KubeWorkloadList['workloads'][number];
export type KubePodList = JsonBody<Responses<'/api/v1/clusters/{id}/pods', 'get'>[200]>;
export type KubePod = KubePodList['pods'][number];
export type KubePodDetail = JsonBody<
  Responses<'/api/v1/clusters/{id}/pods/{namespace}/{name}', 'get'>[200]
>;
export type KubeContainer = KubePodDetail['containers'][number];
export type KubeEventPage = JsonBody<Responses<'/api/v1/clusters/{id}/events', 'get'>[200]>;
export type KubeEvent = KubeEventPage['events'][number];
export type KubeEventSummary = JsonBody<
  Responses<'/api/v1/clusters/{id}/events/summary', 'get'>[200]
>;
export type ChangeMarkerList = JsonBody<
  Responses<'/api/v1/clusters/{id}/change-markers', 'get'>[200]
>;
export type ChangeMarker = ChangeMarkerList['markers'][number];
export type NamespaceList = JsonBody<Responses<'/api/v1/clusters/{id}/namespaces', 'get'>[200]>;
export type RangeQueryRequest = RequestBody<'/api/v1/query/range', 'post'>;
export type RangeQueryResponse = JsonBody<Responses<'/api/v1/query/range', 'post'>[200]>;
export type MetricKey = RangeQueryRequest['metric'];

/** RFC 9457 problem details returned by every error response. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  /** Read-only demo mode (ADR-122): `demo_read_only`, with `message` for the visitor. */
  code?: string;
  message?: string;
  /** Cloud's `plan-limit` (ADR-177): `clusters`, `users` or `nodes`, and the plan's number. */
  limit?: string;
  max?: number;
}

export type AlertingStatus = JsonBody<Responses<'/api/v1/alerting/status', 'get'>[200]>;
export type AlertList = JsonBody<Responses<'/api/v1/alerts', 'get'>[200]>;
export type Alert = AlertList['alerts'][number];
export type AlertDetail = JsonBody<Responses<'/api/v1/alerts/{id}', 'get'>[200]>;
export type AlertNotification = AlertDetail['notifications'][number];
export type AlertingGap = AlertDetail['gaps'][number];
export type AlertChart = JsonBody<Responses<'/api/v1/alerts/{id}/chart', 'get'>[200]>;
export type AlertChartPanel = AlertChart['panels'][number];
export type AlertChartMarker = AlertChart['markers'][number];
export type SilenceList = JsonBody<Responses<'/api/v1/silences', 'get'>[200]>;
export type Silence = SilenceList['silences'][number];
export type CreateSilenceRequest = RequestBody<'/api/v1/silences', 'post'>;
export type AlertRuleList = JsonBody<Responses<'/api/v1/alert-rules', 'get'>[200]>;
export type AlertRule = AlertRuleList['rules'][number];
export type PatchAlertRuleRequest = RequestBody<'/api/v1/alert-rules/{id}', 'patch'>;
export type CreateAlertRuleRequest = RequestBody<'/api/v1/alert-rules', 'post'>;
export type AlertChannelList = JsonBody<Responses<'/api/v1/alert-channels', 'get'>[200]>;
export type AlertChannel = AlertChannelList['channels'][number];
export type CreateAlertChannelRequest = RequestBody<'/api/v1/alert-channels', 'post'>;
export type CreatedAlertChannel = JsonBody<Responses<'/api/v1/alert-channels', 'post'>[201]>;
export type PatchAlertChannelRequest = RequestBody<'/api/v1/alert-channels/{id}', 'patch'>;
export type ChannelTestResult = JsonBody<
  Responses<'/api/v1/alert-channels/{id}/test', 'post'>[200]
>;
export type TelegramConnect = JsonBody<
  Responses<'/api/v1/alert-channels/{id}/telegram/connect', 'post'>[200]
>;
export type GeneralSettings = JsonBody<Responses<'/api/v1/settings/general', 'get'>[200]>;
export type NamespaceSettings = JsonBody<Responses<'/api/v1/settings/namespaces', 'get'>[200]>;
export type SmtpSettingsResponse = JsonBody<Responses<'/api/v1/settings/smtp', 'get'>[200]>;
export type SmtpSettings = NonNullable<SmtpSettingsResponse['smtp']>;
export type SmtpSettingsRequest = RequestBody<'/api/v1/settings/smtp', 'put'>;
export type SmtpTestResult = JsonBody<Responses<'/api/v1/settings/smtp/test', 'post'>[200]>;
export type TelegramSettings = JsonBody<Responses<'/api/v1/settings/telegram', 'get'>[200]>;
export type TelegramReachability = JsonBody<
  Responses<'/api/v1/settings/telegram/reachability', 'get'>[200]
>;
export type RulePreview = JsonBody<Responses<'/api/v1/alert-rules/preview', 'post'>[200]>;

export type ServiceMap = JsonBody<Responses<'/api/v1/clusters/{id}/service-map', 'get'>[200]>;
export type ServiceMapNode = ServiceMap['nodes'][number];
export type ServiceMapEdge = ServiceMap['edges'][number];
export type ServiceMapEdgeSeries = JsonBody<
  Responses<'/api/v1/clusters/{id}/service-map/edge', 'get'>[200]
>;

// Personal API tokens (ADR-125): Settings → API tokens.
export type ApiTokenList = JsonBody<Responses<'/api/v1/api-tokens', 'get'>[200]>;
export type ApiToken = ApiTokenList['tokens'][number];
export type ApiTokenStatus = ApiToken['status'];
export type CreateApiTokenRequest = RequestBody<'/api/v1/api-tokens', 'post'>;
export type CreateApiTokenResponse = JsonBody<Responses<'/api/v1/api-tokens', 'post'>[201]>;
export type ApiTokenDetail = JsonBody<Responses<'/api/v1/api-tokens/{id}', 'get'>[200]>;
export type ApiTokenEvent = ApiTokenDetail['history'][number];

// The MCP server's OAuth (ADR-274): the consent page and Settings → Connected apps.
export type OAuthConsent = JsonBody<Responses<'/api/v1/oauth/authorize', 'get'>[200]>;
export type OAuthConsentQuestion = Extract<OAuthConsent, { kind: 'consent' }>;
export type OAuthDecisionRequest = RequestBody<'/api/v1/oauth/authorize', 'post'>;
export type OAuthDecision = JsonBody<Responses<'/api/v1/oauth/authorize', 'post'>[200]>;
export type ConnectedAppList = JsonBody<Responses<'/api/v1/oauth/grants', 'get'>[200]>;
export type ConnectedApp = ConnectedAppList['apps'][number];

// Applications (v0.3, SPEC §4.12).
export type ApplicationList = JsonBody<Responses<'/api/v1/applications', 'get'>[200]>;
export type Application = ApplicationList['applications'][number];
export type ApplicationHealth = Application['health'];
export type DiscoveredList = JsonBody<Responses<'/api/v1/applications/discovered', 'get'>[200]>;
export type DiscoveredService = DiscoveredList['discovered'][number];
export type IntegrationTarget = DiscoveredService['target'];
export type CollectorList = JsonBody<Responses<'/api/v1/applications/collectors', 'get'>[200]>;
export type IntegrationCollector = CollectorList['collectors'][number];
export type CreateApplicationRequest = RequestBody<'/api/v1/applications', 'post'>;
// The service page (ADR-135, ADR-137).
export type ApplicationDetail = JsonBody<Responses<'/api/v1/applications/{id}', 'get'>[200]>;
export type ApplicationReason = ApplicationDetail['reasons'][number];
export type ApplicationConnected = NonNullable<ApplicationDetail['connected']>;
export type ApplicationPanels = JsonBody<Responses<'/api/v1/applications/{id}/panels', 'get'>[200]>;
export type Panel = ApplicationPanels['panels'][number];
export type PanelKind = Panel['kind'];
export type ApplicationMetrics = JsonBody<Responses<'/api/v1/applications/metrics', 'get'>[200]>;
export type RowMetrics = ApplicationMetrics['metrics'][string];
export type ApplicationsRightNow = JsonBody<
  Responses<'/api/v1/applications/right-now', 'get'>[200]
>;
export type RightNow = ApplicationsRightNow['rightNow'][string];
export type KeyMetric = RowMetrics['keyMetrics'][number];
// The connect flow (ADR-133, ADR-134).
export type CreateProbeRequest = RequestBody<'/api/v1/applications/probes', 'post'>;
export type AccessRequest = CreateProbeRequest['access'];
export type CreateProbeResponse = JsonBody<Responses<'/api/v1/applications/probes', 'post'>[201]>;
export type Probe = CreateProbeResponse['probe'];
export type ApplicationAccess = JsonBody<Responses<'/api/v1/applications/{id}/access', 'get'>[200]>;
export type ApplicationEvent = ApplicationAccess['events'][number];
// Multi-user (ADR-140).
export type UserList = JsonBody<Responses<'/api/v1/users', 'get'>[200]>;
export type UserRow = UserList['users'][number];
export type InviteRow = UserList['invites'][number];
export type AuditRow = UserList['audit'][number];
export type CreateInviteRequest = RequestBody<'/api/v1/users/invites', 'post'>;
export type CreatedInvite = JsonBody<Responses<'/api/v1/users/invites', 'post'>[201]>;
export type IssuedLink = JsonBody<Responses<'/api/v1/users/{id}/reset-link', 'post'>[200]>;
export type InviteInfo = JsonBody<Responses<'/api/v1/invites/{token}', 'get'>[200]>;
export type ResetInfo = JsonBody<Responses<'/api/v1/password-resets/{token}', 'get'>[200]>;
// Probable cause (ADR-146 to ADR-148).
export type Causes = JsonBody<Responses<'/api/v1/causes', 'get'>[200]>;
export type Cause = Causes['causes'][number];
export type CauseStep = Cause['chain'][number];
export type CauseCheck = Causes['checks'][number];
export type CauseObject = Causes['subject'];
/** What the alert page draws a cause from (ADR-328). */
export type CauseScene = NonNullable<Cause['scene']>;
export type ScenePlace = NonNullable<CauseScene['app']>;
/** The short likely cause on the alert detail, a problem and an application (ADR-148). */
export type LikelyCause = NonNullable<AlertDetail['likelyCause']>;
/** A possible cause on a Needs-attention problem with no likely one (ADR-156). */
export type PossibleCause = NonNullable<OverviewProblem['possibleCauses']>[number];
/** One cluster's or fleet's open problems with their causes, for the Problems page (ADR-278). */
export type ClusterProblems = JsonBody<Responses<'/api/v1/problems', 'get'>[200]>;
/** The Everything scope's Problems (1.15.0): every cluster's and every down monitor's. */
export type OrgProblems = JsonBody<Responses<'/api/v1/problems/all', 'get'>[200]>;
/** Each problem's one chart by its id (ADR-334): a line, a strip, a job's runs or a validity. */
export type ProblemCharts = JsonBody<Responses<'/api/v1/problems/charts', 'get'>[200]>;
/** Which likely causes came back in the last 30 days (Pro, ADR-279); Cloud Free gets only a count. */
export type CauseHistoryAnswer = JsonBody<Responses<'/api/v1/cause-history', 'get'>[200]>;
// Right-sizing hints (ADR-168).
export type RightSizing = JsonBody<Responses<'/api/v1/clusters/{id}/right-sizing', 'get'>[200]>;
export type RightSizingHint = RightSizing['hints'][number];
export type RightSizingShort = RightSizing['notEnoughHistory'][number];
/** Security (SPEC §4.20): what the checks found and couldn't look at, and the ports. */
export type SecurityAnswer = JsonBody<Responses<'/api/v1/security', 'get'>[200]>;
export type SecurityCheckState = SecurityAnswer['checks'][number];
export type SecurityLane = SecurityAnswer['lanes'][number];
/** Someone who is inside, or was until just now (ADR-357): the findings it is made of. */
export type SecurityIncident = NonNullable<SecurityAnswer['incident']>;
/** Pro (ADR-358): the attacks that were over in the last 30 days. */
export type SecurityPast = JsonBody<Responses<'/api/v1/security/past', 'get'>[200]>;
/** Whether an attack is on, for the menu. */
export type SecurityCount = JsonBody<Responses<'/api/v1/security/count', 'get'>[200]>;
export type SecurityVisits = JsonBody<Responses<'/api/v1/security/visits', 'get'>[200]>;
export type SecurityContainers = JsonBody<Responses<'/api/v1/security/containers', 'get'>[200]>;
export type SecurityTries = JsonBody<Responses<'/api/v1/security/tries', 'get'>[200]>;
/** What somebody said is theirs, or on purpose (ADR-352). */
export type SecurityOurs = JsonBody<Responses<'/api/v1/security/ours', 'get'>[200]>;
/** Egress watch (ADR-188, ADR-189): a cluster's or fleet's external destinations. */
export type Egress = JsonBody<Responses<'/api/v1/egress', 'get'>[200]>;
export type EgressRow = Egress['rows'][number];
export type EgressSource = EgressRow['sources'][number];
/** Expected destinations (ADR-186): a name, `*.` pattern or CIDR, for one source or all. */
export type EgressExpectations = JsonBody<Responses<'/api/v1/egress/expected', 'get'>[200]>;
export type EgressExpectation = EgressExpectations['items'][number];
export type EgressExpectationCreated = JsonBody<Responses<'/api/v1/egress/expected', 'post'>[201]>;
/** The Egress page's map (ADR-367): who talks, to which places, and what to ask about. */
export type EgressMap = JsonBody<Responses<'/api/v1/egress/map', 'get'>[200]>;
export type EgressApp = EgressMap['left'][number];
export type EgressPlace = EgressMap['right'][number];
export type EgressLine = EgressMap['lines'][number];
export type EgressQuestion = EgressMap['questions'][number];
/** Every address, one by one: the list under the map. */
export type EgressList = JsonBody<Responses<'/api/v1/egress/list', 'get'>[200]>;
export type EgressListRow = EgressList['rows'][number];
export type EgressNew = JsonBody<Responses<'/api/v1/egress/new', 'get'>[200]>;
export type EgressPlaceDays = JsonBody<Responses<'/api/v1/egress/place-days', 'get'>[200]>;
export type EgressAnswered = JsonBody<Responses<'/api/v1/egress/answers', 'post'>[201]>;
/** What a container, a pod or a workload was that no longer exists (ADR-367). */
export type Gone = JsonBody<Responses<'/api/v1/clusters/{id}/gone', 'get'>[200]>;
/** The suggested egress policy for a Kubernetes workload (ADR-190): YAML text, never applied. */
export type EgressPolicy = JsonBody<Responses<'/api/v1/egress/policy', 'get'>[200]>;
export type EgressPolicyFlavour = EgressPolicy['policies'][number];
/** What changed (ADR-199, ADR-202): a cluster's or fleet's unusual periods in a window. Pro. */
export type WhatChanged = JsonBody<Responses<'/api/v1/what-changed', 'get'>[200]>;
export type WhatChangedRow = WhatChanged['rows'][number];
export type WhatChangedObject = WhatChangedRow['object'];
/** What changed after the learning week (0.14.0, ADR-231): the story, the live map, the last days. */
export type WhatChangedStory = NonNullable<WhatChanged['story']>;
export type WhatChangedEpisode = WhatChanged['episodes'][number];
export type WhatChangedChange = WhatChangedStory['changes'][number];
export type WhatChangedClause = WhatChangedStory['clauses'][number];
export type WhatChangedLive = JsonBody<Responses<'/api/v1/what-changed/live', 'get'>[200]>;
export type WhatChangedRecent = JsonBody<Responses<'/api/v1/what-changed/recent', 'get'>[200]>;
export type WhatChangedSeries = JsonBody<Responses<'/api/v1/what-changed/series', 'get'>[200]>;
/** The learning week as data (ADR-216): the day, the hours of the week learned, the series. */
export type WhatChangedLearning = WhatChanged['learning'];
// The agents and their update command (ADR-227).
export type ClusterAgents = JsonBody<Responses<'/api/v1/clusters/{id}/agents', 'get'>[200]>;
// All clusters and fleets (ADR-226).
export type AllClusters = JsonBody<Responses<'/api/v1/overview/all', 'get'>[200]>;
export type AllClustersRow = AllClusters['clusters'][number];
export type AllClustersProblem = AllClusters['problems'][number];
export type AllClustersChange = AllClusters['whatChanged']['rows'][number];
/** Vitals' replay (1.17.0, ADR-310): the story of one problem, step by step. */
export type VitalsStory = JsonBody<Responses<'/api/v1/overview/all/replay', 'get'>[200]>;
export type VitalsStoryStep = VitalsStory['steps'][number];
export type VitalsStoryThing = VitalsStory['things'][number];
/** An anomaly alert's page (ADR-200): now, the usual range, the usual band, the answer given. */
export type AnomalyAlert = JsonBody<Responses<'/api/v1/alerts/{id}/anomaly', 'get'>[200]>;
export type AnomalyFeedback = NonNullable<AnomalyAlert['feedback']>;
// The ⌘K palette's search (ADR-169).
export type SearchResponse = JsonBody<Responses<'/api/v1/clusters/{id}/search', 'get'>[200]>;
export type SearchResult = SearchResponse['results'][number];

/** The Enterprise licence (ADR-232): Settings → License, for Owners. */
export type LicenseView = JsonBody<Responses<'/api/v1/license', 'get'>[200]>;
export type LicenseBanner = LicenseView['banners'][number];
/** What every member's dashboard knows of the licence: the edition, Pro on, when it ended. */
export type LicenseSummary = JsonBody<Responses<'/api/v1/license/summary', 'get'>[200]>;

/** Your metrics (1.0.0, ADR-236): what is used, the sources, the tokens. */
export type OwnMetricsSummary = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics', 'get'>[200]
>;
export type OwnSource = OwnMetricsSummary['sources'][number];
export type OwnOwner = OwnSource['owner'];
export type OwnMetricToken = OwnMetricsSummary['tokens'][number];
export type OwnMetricLimits = OwnMetricsSummary['limits'];
export type OwnNewToken = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/tokens', 'post'>[201]
>;
export type OwnFound = JsonBody<Responses<'/api/v1/clusters/{id}/own-metrics/find', 'get'>[200]>;
/** "Test" on Add a source (1.0.3): what one address answered, in the collector's word. */
export type OwnAddressTest = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/test', 'get'>[200]
>;
/** What a token has sent since a moment: the page waits on it for the first value. */
export type OwnReceived = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/tokens/{tokenId}/received', 'get'>[200]
>;
export type OwnTestValue = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/test-value', 'post'>[200]
>;
export type OwnMetricList = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/metrics', 'get'>[200]
>;
export type OwnMetric = OwnMetricList['metrics'][number];
export type OwnMetricDetail = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/metrics/{metricId}', 'get'>[200]
>;
export type OwnMetricSeries = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/metrics/{metricId}/series', 'get'>[200]
>;
export type OwnPins = JsonBody<Responses<'/api/v1/clusters/{id}/own-metrics/pins', 'get'>[200]>;
export type OwnPin = OwnPins['pins'][number];

/** Dashboards of own metrics (1.0.0, ADR-237). */
export type OwnDashboardList = JsonBody<Responses<'/api/v1/own-dashboards', 'get'>[200]>;
export type OwnDashboard = JsonBody<Responses<'/api/v1/own-dashboards/{id}', 'get'>[200]>;
export type OwnWidget = OwnDashboard['widgets'][number];
export type OwnWidgetInput = NonNullable<
  RequestBody<'/api/v1/own-dashboards/{id}', 'put'>['widgets']
>[number];

/** Alerts on own metrics (1.0.0, ADR-236). */
export type OwnAlertList = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/alerts', 'get'>[200]
>;
export type OwnAlertRule = OwnAlertList['rules'][number];
export type OwnAlertInput = RequestBody<'/api/v1/clusters/{id}/own-metrics/alerts', 'post'>;
export type OwnAlertPreview = JsonBody<
  Responses<'/api/v1/clusters/{id}/own-metrics/alerts/preview', 'post'>[200]
>;
