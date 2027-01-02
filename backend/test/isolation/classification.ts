// SPDX-License-Identifier: AGPL-3.0-only
// Every route of the app, classified for the cross-org isolation suite (ADR-182). The suite
// reads Fastify's route table; a route missing here fails it, so each new route is
// classified when it is added. Kinds:
//   - org:          an org's data, behind a session or an API token. Called as org B with
//                   org A's ids it answers 404 (or 403 when the role decides first), and no
//                   answer of B's ever carries A's data.
//   - public:       answers before anyone is signed in (or about the caller only); still
//                   never carries A's data.
//   - installation: Community only (the installation's own settings, an Admin's reset
//                   link); 404 in Cloud (plugins/edition.ts).
//   - stream:       an event stream (logs follow); org B with A's ids gets 404.
//   - ingest:       a cluster token's; the cluster comes from the token (ingest tests).
//   - mcp:          the MCP endpoint; every tool is called as B (MCP tests).
//   - cloud:        registered only in Cloud (registerCloudOnly); Community answers 404.

export type RouteKind = 'org' | 'public' | 'installation' | 'stream' | 'ingest' | 'mcp' | 'cloud';

export interface RouteClass {
  kind: RouteKind;
  /** Query string for the call (the generated one otherwise). */
  query?: Record<string, string>;
  /** Request body (one generated from the route's schema otherwise). */
  body?: Record<string, unknown>;
  /**
   * The control call as org A with the same ids must succeed (proving the ids are A's real
   * ones). False only with a reason: the route needs something the seed doesn't have.
   */
  control?: true | string;
}

const org: RouteClass = { kind: 'org' };
const now = Math.floor(Date.now() / 1000);
/** The last hour, for routes that ask for a range. */
const lastHour = { from: String(now - 3600), to: String(now) };
const pub: RouteClass = { kind: 'public' };
const installation: RouteClass = { kind: 'installation' };
const ingest: RouteClass = { kind: 'ingest' };
const mcp: RouteClass = { kind: 'mcp' };
const cloud: RouteClass = { kind: 'cloud' };

/**
 * Routes of ee/'s modules (ADR-232), classified here but present only with ee/: the suite
 * checks them when they exist and doesn't miss them when ee/ is deleted.
 */
const RABBIT = "the seed's service isn't RabbitMQ: 404 for A too (rabbitmq-page.test.ts reads it)";
const NETWORK = 'the network module is licensed in ee/backend/test/network.test.ts, not here: 404';
const net: RouteClass = { kind: 'org', control: NETWORK };
export const EE_ROUTES: Record<string, RouteClass> = {
  // Network devices (ADR-233): every route behind the `network` feature, its rows by org.
  'GET /api/v1/network/summary': net,
  'GET /api/v1/network/devices': net,
  'GET /api/v1/network/devices/:id': net,
  'GET /api/v1/network/devices/:id/series': net,
  'POST /api/v1/network/devices': net,
  'PATCH /api/v1/network/devices/:id': net,
  'DELETE /api/v1/network/devices/:id': net,
  'POST /api/v1/network/devices/:id/accept-certificate': net,
  'GET /api/v1/network/map': net,
  'PUT /api/v1/network/map/layout': net,
  'GET /api/v1/network/attachments': net,
  'GET /api/v1/network/pollers': net,
  'GET /api/v1/network/credentials': net,
  'POST /api/v1/network/credentials': net,
  'PATCH /api/v1/network/credentials/:id': net,
  'DELETE /api/v1/network/credentials/:id': net,
  // 1.0.2: a profile's devices, moving them, trying a profile, undoing an accepted
  // certificate, moving a poller's devices.
  'GET /api/v1/network/credentials/:id/devices': net,
  'POST /api/v1/network/credentials/:id/move': net,
  'POST /api/v1/network/credential-tests': net,
  'GET /api/v1/network/credential-tests/:id': net,
  'POST /api/v1/network/devices/:id/restore-certificate': net,
  'POST /api/v1/network/pollers/move': net,
  'POST /api/v1/network/discoveries': net,
  'GET /api/v1/network/discoveries/:id': net,
  'GET /api/v1/network/setup-commands': net,
  // 0.17 (ADR-234): Wi-Fi, storage, recording, UPSes.
  'GET /api/v1/network/kinds': net,
  'GET /api/v1/network/wireless': net,
  'GET /api/v1/network/storage': net,
  'GET /api/v1/network/feed-options': net,
  'PUT /api/v1/network/devices/:id/feeds': net,
  'POST /ingest/v1/network/report': ingest,
  // Has this happened before? (Pro): the cluster from the query (another org's is 404), its
  // rows by org; Cloud Free gets only a count (ee/backend/test/cause-history.test.ts).
  'GET /api/v1/cause-history': org,
  // Past attacks (Pro, ADR-357): the same way (cross-org.test.ts, "security", and
  // ee/backend/test/security-past.test.ts).
  'GET /api/v1/security/past': org,
};

export const ROUTES: Record<string, RouteClass> = {
  'GET /api/v1/health': pub,
  'GET /api/v1/setup': pub,
  'POST /api/v1/setup': pub,
  'POST /api/v1/auth/login': pub,
  'POST /api/v1/auth/logout': pub,
  'GET /api/v1/me': pub,
  // The caller's own theme (ADR-228): about the caller only, no ids.
  'PATCH /api/v1/me/preferences': { kind: 'public', body: { theme: 'light' } },
  'POST /api/v1/demo/session': pub,
  // The guide's scenarios (ADR-314): demo mode only, 404 elsewhere, for A too; in demo mode it
  // reads the visitor's own org only (demo-scenarios.test.ts).
  'GET /api/v1/demo/scenarios': { kind: 'org', control: 'demo mode only: 404 for A too' },
  // A change event from outside (ADR-238): a write-only own-metrics token says whose cluster
  // it is; a session or an API token gets 401 (own-events tests).
  'POST /api/v1/events': pub,
  'GET /api/v1/openapi.json': pub,
  'POST /api/v1/auth/forgot-password': pub,
  'GET /api/v1/invites/:token': pub,
  'POST /api/v1/invites/:token/accept': pub,
  'GET /api/v1/password-resets/:token': pub,
  'POST /api/v1/password-resets/:token': pub,

  // Cloud accounts (ADR-175). Called as B with A's ids in the sweep; the cross-org cases
  // (switching to A's org, revoking A's session) are asserted in cross-org.test.ts.
  'GET /api/v1/auth/config': cloud,
  // Leaked-password hash endings for 5 hash characters (0.9.9): public data, no org in it.
  'GET /api/v1/auth/password-range/:prefix': cloud,
  'POST /api/v1/auth/signup': cloud,
  // Invite waves (ADR-173): checks a signup invite's code, signed out; no org's data.
  'POST /api/v1/auth/signup-invite': cloud,
  'POST /api/v1/auth/verify-email': cloud,
  'POST /api/v1/auth/verify-email/resend': cloud,
  'POST /api/v1/auth/verify-email/code': cloud,
  'GET /api/v1/auth/account': cloud,
  'POST /api/v1/auth/2fa/setup': cloud,
  'POST /api/v1/auth/2fa/enable': cloud,
  'POST /api/v1/auth/2fa/disable': cloud,
  'POST /api/v1/auth/2fa/recovery-codes': cloud,
  'POST /api/v1/auth/2fa/verify': cloud,
  'GET /api/v1/auth/sessions': cloud,
  'DELETE /api/v1/auth/sessions/:id': cloud,
  'DELETE /api/v1/auth/sessions': cloud,
  'GET /api/v1/orgs': cloud,
  'POST /api/v1/orgs/:id/switch': cloud,
  'POST /api/v1/invites/:token/join': cloud,
  'GET /api/v1/auth/oauth/:provider/start': cloud,
  'GET /api/v1/auth/oauth/:provider/callback': cloud,
  'DELETE /api/v1/auth/identities/:provider': cloud,

  // Cloud onboarding (ADR-176): the first-week card, the page's funnel events, and the
  // kubectl manifest behind an install code (a code of A's never answers for B's cluster:
  // cross-org.test.ts).
  'GET /api/v1/onboarding/first-week': cloud,
  'POST /api/v1/onboarding/first-week/dismiss': cloud,
  'POST /api/v1/funnel': { kind: 'cloud', body: { name: 'install_command_copied' } },
  // Activation (ADR-311): the welcome page's state from the org's own rows, and the two
  // emails asked for on the install page (a cluster of A's is 404 for B: cross-org.test.ts).
  'GET /api/v1/onboarding/start': cloud,
  'POST /api/v1/onboarding/email-steps': cloud,
  'POST /api/v1/onboarding/remind': cloud,
  'GET /install.yaml': cloud,
  // The server install script (ADR-209): public, no token or org data in it.
  'GET /install.sh': pub,

  // Cloud plans (ADR-177): the org's plan, limits and usage, for the strip and the banners.
  'GET /api/v1/plan': cloud,
  // Uptime (ADR-290): Cloud only. Its cross-org checks are their own test in cross-org.test.ts.
  'GET /api/v1/uptime/monitors': cloud,
  'POST /api/v1/uptime/monitors': cloud,
  'GET /api/v1/uptime/monitors/:id': cloud,
  'PATCH /api/v1/uptime/monitors/:id': cloud,
  'DELETE /api/v1/uptime/monitors/:id': cloud,
  'POST /api/v1/uptime/monitors/:id/pause': cloud,
  'POST /api/v1/uptime/monitors/:id/resume': cloud,
  'GET /api/v1/uptime/monitors/:id/checks': cloud,
  'GET /api/v1/uptime/monitors/:id/incidents': cloud,
  'GET /api/v1/uptime/served-by': cloud,
  'POST /api/v1/uptime/trials': cloud,
  'GET /api/v1/uptime/trials/:id': cloud,
  // The status page's settings (slice 3): the org's own page; its cross-org test is in
  // cross-org.test.ts ("status pages").
  'GET /api/v1/uptime/status-page': cloud,
  'PUT /api/v1/uptime/status-page': cloud,
  'PUT /api/v1/uptime/status-page/logo': cloud,
  'DELETE /api/v1/uptime/status-page/logo': cloud,
  // The public status pages (slice 3): only on the status host (a Host constraint), so on
  // the app's host these are 404; their isolation is in cross-org.test.ts ("status pages").
  'GET /': cloud,
  'GET /:slug': cloud,
  'GET /:slug/status.json': cloud,
  'GET /:slug/logo': cloud,
  'GET /status.css': cloud,
  'GET /status.js': cloud,
  // A service's page (ADR-291), the status host only: its cross-org test is in
  // cross-org.test.ts ("A's service id never opens under B's slug"); the icons are files.
  'GET /:slug/:service': cloud,
  'GET /favicon-operational.svg': cloud,
  'GET /favicon-slow.svg': cloud,
  'GET /favicon-down.svg': cloud,
  'GET /favicon-unknown.svg': cloud,
  // Measurements (ADR-296): the claim page's API, by the private report's token (no org of
  // the caller's until "complete", which moves the system org's monitor into the caller's);
  // their isolation and access tests are in measurements-access.test.ts.
  'GET /api/v1/claims/:token': cloud,
  'POST /api/v1/claims/:token/dns': cloud,
  'POST /api/v1/claims/:token/email': cloud,
  'POST /api/v1/claims/:token/email/confirm': cloud,
  'POST /api/v1/claims/:token/stop': cloud,
  'POST /api/v1/claims/:token/complete': cloud,
  // The private report, by its token, and its stylesheet; anything else under it is the
  // same 404 (measurements-access.test.ts).
  'GET /measurement': cloud,
  'GET /measurement/:token': cloud,
  'GET /measurement/report.css': cloud,
  'GET /measurement/*': cloud,
  // Plan & billing's actions (ADR-178), through the billing service; the org is the
  // session's, never a parameter. Owner-only writes: B's Owner reaches B's billing only.
  'GET /api/v1/plan/billing': cloud,
  'POST /api/v1/plan/beta': cloud,
  'POST /api/v1/plan/checkout': { kind: 'cloud', body: { interval: 'monthly' } },
  'POST /api/v1/plan/portal': cloud,

  // Support mode (ADR-179): entering from the Cloud admin's one-time link, the banner,
  // leaving, and the Owners' list of the org's sessions (B's Owner sees B's only). A
  // support session of A's reaching B is asserted in support.test.ts.
  'GET /api/v1/support/enter': { kind: 'cloud', query: { code: 'wl_sc_none' } },
  'GET /api/v1/support/current': cloud,
  'DELETE /api/v1/support/session': cloud,
  'GET /api/v1/support-sessions': cloud,
  // The lifecycle emails' unsubscribe (ADR-179): a signed link naming one user, no session.
  'GET /api/v1/email/unsubscribe': { kind: 'cloud', query: { token: 'none' } },
  'POST /api/v1/email/unsubscribe': { kind: 'cloud', query: { token: 'none' } },
  // Data rights (ADR-181): the banners' state, the exports (B with A's cluster: 404, in
  // cross-org.test.ts), the deletion (its confirmation is the org's name, so the sweep's
  // generated body is refused) and the Owners' reactivation.
  'GET /api/v1/org/status': cloud,
  'GET /api/v1/org/export': cloud,
  'GET /api/v1/clusters/:id/export': { kind: 'cloud', query: lastHour },
  'POST /api/v1/org/deletion': cloud,
  'DELETE /api/v1/org/deletion': cloud,
  'POST /api/v1/org/reactivate': cloud,

  'GET /api/v1/clusters': org,
  'POST /api/v1/clusters': org,
  'GET /api/v1/clusters/:id': org,
  // The agents and their update command (ADR-227): B with A's cluster gets 404.
  'GET /api/v1/clusters/:id/agents': org,
  'PATCH /api/v1/clusters/:id': org,
  'DELETE /api/v1/clusters/:id': org,
  'POST /api/v1/clusters/:id/tokens': org,
  'DELETE /api/v1/clusters/:id/tokens/:tokenId': org,
  'POST /api/v1/query/range': org,
  'GET /api/v1/clusters/:id/docker/hosts': org,
  'GET /api/v1/clusters/:id/docker/containers': org,
  // Server fleets (ADR-207).
  'GET /api/v1/clusters/:id/servers': org,
  'GET /api/v1/clusters/:id/servers/:server': org,
  'GET /api/v1/clusters/:id/servers/:server/workloads': org,
  'GET /api/v1/clusters/:id/servers/:server/workloads/:workload': org,
  'GET /api/v1/clusters/:id/process-rules': org,
  // Certificates and scheduled jobs (0.10, ADR-224).
  'GET /api/v1/clusters/:id/certificates': org,
  'GET /api/v1/clusters/:id/certificates/:certId': org,
  'GET /api/v1/clusters/:id/scheduled-jobs': org,
  'GET /api/v1/clusters/:id/scheduled-jobs/:jobId': org,
  'GET /api/v1/clusters/:id/scheduled-jobs/timeline': org,
  'GET /api/v1/clusters/:id/first-find': org,
  'POST /api/v1/clusters/:id/first-find/dismiss': org,
  'PUT /api/v1/clusters/:id/process-rules': org,
  'GET /api/v1/clusters/:id/nodes': org,
  'GET /api/v1/clusters/:id/nodes/:name': org,
  'GET /api/v1/clusters/:id/workloads': org,
  'GET /api/v1/clusters/:id/pods': org,
  'GET /api/v1/clusters/:id/pods/:namespace/:name': org,
  'GET /api/v1/clusters/:id/events': org,
  'GET /api/v1/clusters/:id/events/summary': org,
  'GET /api/v1/clusters/:id/change-markers': { kind: 'org', query: lastHour },
  'GET /api/v1/clusters/:id/namespaces': org,
  'GET /api/v1/clusters/:id/pods/:namespace/:name/logs': {
    kind: 'org',
    control: 'needs a connected agent to answer; its stream form is classified separately',
  },
  'GET /api/v1/clusters/:id/docker/hosts/:host/containers/:name/logs': {
    kind: 'org',
    control: 'needs a connected agent to answer',
  },
  'GET /api/v1/clusters/:id/servers/:server/workloads/:workload/logs': {
    kind: 'org',
    control: 'needs a connected agent to answer',
  },
  'GET /api/v1/clusters/:id/right-sizing': org,
  // Egress watch (ADR-189, ADR-192): the cluster is a query parameter, so its 404 for B with
  // A's ids and A's control are asserted in cross-org.test.ts ("egress").
  'GET /api/v1/egress': org,
  // The Egress page's own reads and answers (ADR-367, ADR-370): the cluster is a query parameter
  // or in the body; B with A's ids gets 404 and A's rows stay (cross-org.test.ts, "egress page").
  'GET /api/v1/egress/map': org,
  'GET /api/v1/egress/list': org,
  'GET /api/v1/egress/new': org,
  'GET /api/v1/egress/place-days': org,
  'POST /api/v1/egress/answers': org,
  'POST /api/v1/egress/answers/undo': org,
  // What something was that is gone (ADR-367): the same test.
  'GET /api/v1/clusters/:id/gone': {
    kind: 'org',
    query: { kind: 'container', host: 'h', name: 'n' },
    control: 'nothing of that name was there: 404 for A too (cross-org.test.ts, "egress page")',
  },
  // Expectations (ADR-186): B with A's cluster or A's expectation id gets 404 and A's rows
  // stay; B's own create and remove work under RLS (cross-org.test.ts, "expectations").
  'GET /api/v1/egress/expected': org,
  'POST /api/v1/egress/expected': org,
  'DELETE /api/v1/egress/expected/:id': org,
  // Security (ADR-348): the cluster is a query parameter, so its 404 for B with A's ids, B's own
  // page and A's control are asserted in cross-org.test.ts ("security").
  'GET /api/v1/security': org,
  'GET /api/v1/security/count': org,
  'GET /api/v1/security/visits': org,
  'GET /api/v1/security/containers': org,
  'GET /api/v1/security/tries': org,
  'GET /api/v1/security/ours': org,
  // The cluster is in the body: B with A's cluster or A's finding changes nothing of A's.
  'POST /api/v1/security/ours': org,
  'POST /api/v1/security/ours/undo': org,
  // The incident (ADR-357): the same way.
  'POST /api/v1/security/incident/steps': org,
  'POST /api/v1/security/incident/ours': org,
  // The policy suggestion (ADR-190): B with A's clusters and workload gets 404, never the
  // Docker reason; B's own and A's control (cross-org.test.ts, "egress policy").
  'GET /api/v1/egress/policy': org,
  // What changed (ADR-199, ADR-202): Pro only, and public: API tokens read it too. B with A's
  // cluster or A's alert gets 404, a Free org 403 `pro-feature` with nothing of A's, B's own
  // and A's control, by session (cross-org.test.ts, "what changed") and by API token and MCP
  // ("what changed tool"); Community's 404 and absent tool are in community.test.ts.
  'GET /api/v1/what-changed': org,
  // All clusters and fleets (ADR-226): Pro only; no ids, so B's answer is its own org's alone:
  // all-clusters.test.ts asserts another org's clusters and problems never show, Free's 403
  // and Community's 404.
  'GET /api/v1/overview/all': org,
  // Vitals' replay, the story of one problem (ADR-288, amended by ADR-310; sessions only): the
  // same gate; its one id is the `problem` query, so it has no path control here:
  // vitals-story-api.test.ts asserts another org's problem is 404 with nothing of it shown,
  // Free's 403 and Community's 404.
  'GET /api/v1/overview/all/replay': org,
  // The learning week (ADR-216): the learning state alone, and a member's own "email me when
  // it's ready". B with A's clusters gets 404 for both (Free: 403), nothing of A's is added
  // or removed, and each org reads and changes only its own (cross-org.test.ts, "the learning
  // week"); Community's 404s are in community.test.ts.
  'GET /api/v1/what-changed/learning': org,
  'GET /api/v1/what-changed/live': org,
  'GET /api/v1/what-changed/recent': org,
  // One live metric's minutes for the page's drawer (1.10.0, ADR-273): read by the cluster
  // the route resolves under RLS, like /live, so B with A's cluster gets 404 and nothing of A's
  // (what-changed-story-api.test.ts reads its own org's metric).
  'GET /api/v1/what-changed/series': org,
  'PUT /api/v1/what-changed/ready-email': {
    kind: 'org',
    control:
      'needs a cluster still learning: the seed\'s have finished (cross-org.test.ts, "the learning week")',
  },
  // Anomaly alerts' page and feedback (ADR-200): Pro only. B with A's anomaly alert gets 404
  // (Free: 403 `pro-feature`), B's own answer and undo work under RLS, A's are untouched
  // (cross-org.test.ts, "anomaly feedback"); Community's 404 is in community.test.ts.
  'GET /api/v1/alerts/:id/anomaly': {
    kind: 'org',
    control:
      'needs an anomaly alert: the seed\'s alertId is a crash-loop alert (cross-org.test.ts, "anomaly feedback")',
  },
  'POST /api/v1/alerts/:id/anomaly-feedback': {
    kind: 'org',
    body: { answer: 'normal' },
    control: 'needs an anomaly alert (cross-org.test.ts, "anomaly feedback")',
  },
  'DELETE /api/v1/alerts/:id/anomaly-feedback': {
    kind: 'org',
    control: 'needs an anomaly alert (cross-org.test.ts, "anomaly feedback")',
  },
  'GET /api/v1/clusters/:id/search': { kind: 'org', query: { q: 'web' } },
  'GET /api/v1/clusters/:id/overview': org,
  // The overview's problems alone (the Problems page, the sidebar's count): ?cluster=.
  'GET /api/v1/problems': org,
  // The Everything scope's Problems (1.15.0): no ids, every cluster of the caller's own org and
  // its down monitors only; the suite asserts B's answer carries none of A's ids.
  'GET /api/v1/problems/all': org,
  // Each problem's one chart: ?cluster= is checked, and an item id of another org's draws
  // nothing (problem-charts.test.ts).
  'GET /api/v1/problems/charts': org,
  'GET /api/v1/clusters/:id/service-map': org,
  // The live connection checklist (ADR-176), both editions; its stream form is in STREAMS.
  'GET /api/v1/clusters/:id/onboarding-status': org,
  'GET /api/v1/clusters/:id/service-map/edge': {
    kind: 'org',
    control: 'needs an edge between two workloads, which the seed has no flows for',
  },

  'GET /api/v1/alerting/status': org,
  'GET /api/v1/alerts': org,
  'GET /api/v1/alerts/:id': org,
  'GET /api/v1/alerts/:id/chart': org,
  'GET /api/v1/alerts/summary': org,
  'POST /api/v1/alerts/:id/opened': org,
  'GET /api/v1/silences': org,
  'POST /api/v1/silences': org,
  'DELETE /api/v1/silences/:id': org,
  'GET /api/v1/alert-rules': org,
  'PATCH /api/v1/alert-rules/:id': org,
  'POST /api/v1/alert-rules': org,
  'PUT /api/v1/alert-rules/defaults/channels': org,
  'POST /api/v1/alert-rules/:id/reset': org,
  'POST /api/v1/alert-rules/preview': org,
  'DELETE /api/v1/alert-rules/:id': org,
  'GET /api/v1/alert-channels': org,
  'POST /api/v1/alert-channels': org,
  'PATCH /api/v1/alert-channels/:id': org,
  'DELETE /api/v1/alert-channels/:id': org,
  'POST /api/v1/alert-channels/:id/test': org,
  'POST /api/v1/alert-channels/:id/telegram/connect': org,

  // The Enterprise licence (ADR-232): the installation's, Community only.
  'GET /api/v1/license': installation,
  'PUT /api/v1/license': installation,
  'DELETE /api/v1/license': installation,
  'GET /api/v1/license/summary': installation,
  'GET /api/v1/settings/general': installation,
  'PUT /api/v1/settings/general': installation,
  'GET /api/v1/settings/namespaces': pub,
  'PUT /api/v1/settings/namespaces': installation,
  'GET /api/v1/settings/logs': pub,
  'PUT /api/v1/settings/logs': installation,
  // The org's own privacy choices (ADR-251): read and written on the caller's org row only.
  'GET /api/v1/settings/privacy': org,
  'PUT /api/v1/settings/privacy': { kind: 'org', body: { nginxClientAddresses: 'shorten' } },
  'GET /api/v1/settings/smtp': installation,
  'PUT /api/v1/settings/smtp': installation,
  'DELETE /api/v1/settings/smtp': installation,
  'POST /api/v1/settings/smtp/test': installation,
  'GET /api/v1/settings/telegram': installation,
  'PUT /api/v1/settings/telegram': installation,
  'GET /api/v1/settings/telegram/reachability': installation,

  'GET /api/v1/applications': org,
  'GET /api/v1/applications/discovered': org,
  'POST /api/v1/applications/discovered/ignore': org,
  'DELETE /api/v1/applications/discovered/ignore/:id': org,
  'GET /api/v1/applications/collectors': org,
  'GET /api/v1/applications/alert-defaults': org,
  'GET /api/v1/applications/metrics': org,
  'GET /api/v1/applications/right-now': org,
  'GET /api/v1/applications/:id': org,
  'GET /api/v1/applications/:id/panels': org,
  // RabbitMQ's own reads (1.1.0): the seed's service isn't RabbitMQ, so A gets 404 too; the
  // data itself is checked in rabbitmq-page.test.ts.
  'GET /api/v1/applications/:id/rabbitmq/queues': { kind: 'org', control: RABBIT },
  'GET /api/v1/applications/:id/rabbitmq/queues/:queue': { kind: 'org', control: RABBIT },
  'GET /api/v1/applications/:id/rabbitmq/clients': { kind: 'org', control: RABBIT },
  'POST /api/v1/applications': org,
  'DELETE /api/v1/applications/:id': org,
  'POST /api/v1/applications/:id/alert-defaults': org,
  'POST /api/v1/applications/probes': org,
  'GET /api/v1/applications/probes/:id': org,
  'POST /api/v1/applications/probes/:id/check': org,
  'GET /api/v1/applications/:id/access': org,
  'PUT /api/v1/applications/:id/access': org,
  'DELETE /api/v1/applications/:id/access': org,
  'PATCH /api/v1/applications/:id': org,
  'GET /api/v1/causes': org,
  'GET /api/v1/clusters/:id/log-findings': org,
  'GET /api/v1/clusters/:id/machine-limits': org,
  'GET /api/v1/alerts/:id/last-error': org,

  // Your metrics (1.0.0, ADR-236): per cluster or fleet, behind clusterForOrg.
  'GET /api/v1/clusters/:id/own-metrics': org,
  'POST /api/v1/clusters/:id/own-metrics/tokens': org,
  'DELETE /api/v1/clusters/:id/own-metrics/tokens/:tokenId': org,
  'POST /api/v1/clusters/:id/own-metrics/sources': {
    kind: 'org',
    body: { namespace: 'default', workloadKind: 'Deployment', workload: 'probe', port: 9102 },
  },
  'DELETE /api/v1/clusters/:id/own-metrics/sources/:sourceId': org,
  'PUT /api/v1/clusters/:id/own-metrics/settings': org,
  'POST /api/v1/clusters/:id/own-metrics/find': org,
  'GET /api/v1/clusters/:id/own-metrics/find': {
    kind: 'org',
    control: 'no search is running in the seed: 404 for A too, with nothing of A in it',
  },
  // Add a source (1.0.3): an address tested by its collector, what a token has sent, a test value.
  'POST /api/v1/clusters/:id/own-metrics/test': {
    kind: 'org',
    body: { server: 'web-1', address: 'localhost:9400/metrics' },
  },
  'GET /api/v1/clusters/:id/own-metrics/test': {
    kind: 'org',
    control: 'no test is running in the seed: 404 for A too, with nothing of A in it',
  },
  'GET /api/v1/clusters/:id/own-metrics/tokens/:tokenId/received': org,
  'POST /api/v1/clusters/:id/own-metrics/test-value': {
    kind: 'org',
    body: { tokenId: '00000000-0000-4000-8000-000000000000' },
  },
  'DELETE /api/v1/clusters/:id/own-metrics/test-value': org,
  'GET /api/v1/clusters/:id/own-metrics/metrics': org,
  'GET /api/v1/clusters/:id/own-metrics/metrics/:metricId': org,
  'GET /api/v1/clusters/:id/own-metrics/metrics/:metricId/series': { kind: 'org', query: lastHour },
  'PATCH /api/v1/clusters/:id/own-metrics/metrics/:metricId': org,
  'GET /api/v1/clusters/:id/own-metrics/pins': {
    kind: 'org',
    query: {
      ownerKind: 'workload',
      namespace: 'kube-system',
      workloadKind: 'Deployment',
      owner: 'coredns',
    },
  },
  'POST /api/v1/clusters/:id/own-metrics/pins': {
    kind: 'org',
    control: 'the generated owner is not the metric’s: 404 for A too, with nothing of A in it',
  },
  'DELETE /api/v1/clusters/:id/own-metrics/pins/:pinId': org,
  // Alerts on own metrics and "Watch with What changed" (ADR-236, ADR-238). The seeded orgs
  // are on Cloud Free, which has neither: A is refused by its plan (402, 403), B gets 404.
  'GET /api/v1/clusters/:id/own-metrics/alerts': org,
  'POST /api/v1/clusters/:id/own-metrics/alerts': {
    kind: 'org',
    control: 'Cloud Free has no alerts on own metrics: 402 for A, with nothing of A in it',
  },
  'POST /api/v1/clusters/:id/own-metrics/alerts/preview': {
    kind: 'org',
    control: 'Cloud Free has no alerts on own metrics: 402 for A, with nothing of A in it',
  },
  'DELETE /api/v1/clusters/:id/own-metrics/alerts/:ruleId': {
    kind: 'org',
    control: 'no rule is seeded (Free can make none): 404 for A too',
  },
  'PUT /api/v1/clusters/:id/own-metrics/metrics/:metricId/watch': {
    kind: 'org',
    body: { watched: true },
    control: 'watching is Pro: 403 for A on Free, with nothing of A in it',
  },
  // Dashboards of own metrics (1.0.0, ADR-237): the org's rows.
  'GET /api/v1/own-dashboards': org,
  'GET /api/v1/own-dashboards/:id': org,
  'POST /api/v1/own-dashboards': org,
  'PUT /api/v1/own-dashboards/:id': { kind: 'org', body: { name: 'probe renamed' } },
  'DELETE /api/v1/own-dashboards/:id': org,
  'GET /api/v1/api-tokens': org,
  'POST /api/v1/api-tokens': org,
  'GET /api/v1/api-tokens/:id': org,
  'DELETE /api/v1/api-tokens/:id': org,

  'GET /api/v1/users': org,
  'POST /api/v1/users/invites': org,
  'POST /api/v1/users/invites/:id/link': org,
  'POST /api/v1/users/invites/:id/renew': org,
  'DELETE /api/v1/users/invites/:id': org,
  'PATCH /api/v1/users/:id': org,
  // Cloud: 404 (SR-1): an account there spans orgs, so an Admin's reset link is Community's.
  'POST /api/v1/users/:id/reset-link': installation,
  'DELETE /api/v1/users/:id': org,
  'POST /api/v1/users/:id/owner': org,

  'POST /mcp': mcp,
  'GET /mcp': mcp,
  'DELETE /mcp': mcp,

  // The MCP server's OAuth (ADR-274). Its own endpoints answer before anyone signs in: the
  // metadata, a registration and the token exchange name no org. The consent and the
  // Connected apps list are about the signed-in user only (their orgs, their grants), so
  // `public`; disconnecting names a grant, which another org's member gets 404 for.
  'GET /.well-known/oauth-protected-resource': pub,
  'OPTIONS /.well-known/oauth-protected-resource': pub,
  'GET /.well-known/oauth-protected-resource/mcp': pub,
  'OPTIONS /.well-known/oauth-protected-resource/mcp': pub,
  'GET /.well-known/oauth-authorization-server': pub,
  'OPTIONS /.well-known/oauth-authorization-server': pub,
  'POST /oauth/register': pub,
  'OPTIONS /oauth/register': pub,
  'POST /oauth/token': pub,
  'OPTIONS /oauth/token': pub,
  'POST /oauth/revoke': pub,
  'OPTIONS /oauth/revoke': pub,
  'GET /api/v1/oauth/authorize': pub,
  'POST /api/v1/oauth/authorize': pub,
  'GET /api/v1/oauth/grants': pub,
  'DELETE /api/v1/oauth/grants/:id': org,

  'POST /ingest/v1/write': ingest,
  'POST /ingest/v1/objects': ingest,
  // Own metrics (ADR-236): a collector's scrapes with the cluster token; pushes with a
  // write-only `wl_mt_` token, whose cluster is the token's (own-metrics tests).
  'POST /ingest/v1/own-metrics/scrape': ingest,
  'POST /ingest/v1/own-metrics/probe': ingest,
  'POST /ingest/v1/metrics': ingest,
  'POST /ingest/v1/events': ingest,
  'GET /ingest/v1/logs/requests': ingest,
  'POST /ingest/v1/logs/:requestId': ingest,
  'GET /ingest/v1/integrations/config': ingest,
  // Uptime (ADR-290): the prober's work (its own token) and checks from it or a collector.
  'GET /ingest/v1/uptime/work': ingest,
  'POST /ingest/v1/uptime/results': ingest,
  'GET /ingest/v1/process-rules': ingest,
  // Security's list of fixed packages for the agent's own Linux (ADR-351): no org's data.
  'GET /ingest/v1/security-list': ingest,
  'POST /ingest/v1/integrations/status': ingest,
  'POST /ingest/v1/integrations/probes': ingest,
  'POST /ingest/v1/heartbeat': ingest,
};

/**
 * Every MCP tool (ADR-182, ADR-192): how it reaches an org's data. The sweep in
 * cross-org.test.ts ("every MCP tool") calls each one as B with A's Kubernetes and Docker
 * ids and as A; a tool missing here fails it, so each new tool is classified when it is added.
 *   - cluster: takes a cluster (name or id) and reads it through the public API as the token;
 *   - id:      takes one of an org's object ids (an alert's);
 *   - org:     lists the token's own org (no id to pass).
 */
export const MCP_TOOLS: Record<string, 'cluster' | 'id' | 'org'> = {
  list_clusters: 'org',
  // All clusters and fleets (ADR-226): the token's own org only; Cloud and the demo only
  // (mcp-all-clusters.test.ts: Free's refusal, absent in Community).
  get_all_clusters: 'org',
  get_problems: 'cluster',
  list_alerts: 'cluster',
  explain_alert: 'id',
  explain_problem: 'cluster',
  get_workload: 'cluster',
  get_pod: 'cluster',
  get_container_logs: 'cluster',
  get_right_sizing: 'cluster',
  get_node: 'cluster',
  get_server: 'cluster',
  list_workloads: 'cluster',
  list_scheduled_jobs: 'cluster',
  list_certificates: 'cluster',
  list_applications: 'cluster',
  get_application: 'cluster',
  get_service_map: 'cluster',
  // Egress watch (ADR-189): also asserted one by one in cross-org.test.ts ("egress tools").
  get_egress: 'cluster',
  get_new_destinations: 'cluster',
  get_expected_destinations: 'cluster',
  get_events: 'cluster',
  get_recent_changes: 'cluster',
  // What changed (ADR-202): Cloud and the demo only; also asserted one by one in
  // cross-org.test.ts ("what changed tool"), and absent in community.test.ts.
  get_what_changed: 'cluster',
  // Security (ADR-357): also asserted one by one in cross-org.test.ts ("security tool").
  get_security: 'cluster',
  query_metric: 'cluster',
};

/** Event streams: a route and how it is asked for one (ADR-167's logs follow, ADR-176). */
export const STREAMS: { route: string; query: Record<string, string> }[] = [
  { route: 'GET /api/v1/clusters/:id/onboarding-status', query: {} },
  {
    route: 'GET /api/v1/clusters/:id/pods/:namespace/:name/logs',
    query: { follow: 'true' },
  },
  {
    route: 'GET /api/v1/clusters/:id/docker/hosts/:host/containers/:name/logs',
    query: { follow: 'true' },
  },
  {
    route: 'GET /api/v1/clusters/:id/servers/:server/workloads/:workload/logs',
    query: { follow: 'true' },
  },
];

/**
 * The internal API (ADR-177, ADR-178): its own app and listener, never the public one.
 * Each route answers 404 on the public listener and in Community, and 401 without the
 * internal token (internal.test.ts). A route added there without a line here fails.
 */
export const INTERNAL_ROUTES = [
  'GET /internal/orgs/:id/entitlements',
  'PUT /internal/orgs/:id/entitlements',
  'GET /internal/orgs/:id/usage',
  'GET /internal/orgs/:id/owners',
  // The beta-to-billing notice, asked for by billing (ADR-179).
  'POST /internal/orgs/:id/beta-notice',
  // The Cloud admin's API (ADR-179): also needs X-WatchLog-Staff (internal.test.ts).
  // Own-metric calls since the process started (1.0.3): counts, nothing of any org.
  'GET /internal/admin/own-metric-calls',
  'GET /internal/admin/orgs',
  // The Cloud admin's Users page (0.9.9): read-only, never a secret.
  'GET /internal/admin/users',
  'GET /internal/admin/users/:id',
  // Agents, keys and the overview (ADR-372): how many of each kind and whose, never which.
  'GET /internal/admin/overview',
  'GET /internal/admin/counts',
  'GET /internal/admin/agents',
  'GET /internal/admin/agents/:id',
  'GET /internal/admin/keys',
  // Monitors (ADR-373): with their names and addresses, a query's values hidden.
  'GET /internal/admin/monitors',
  // Paths (ADR-311): each new account's path and timeline; marking a test account.
  'GET /internal/admin/paths',
  'GET /internal/admin/paths/:id',
  'POST /internal/admin/paths/:id/test-account',
  'GET /internal/admin/orgs/:id',
  'GET /internal/admin/orgs/:id/members',
  'GET /internal/admin/orgs/:id/usage',
  'GET /internal/admin/orgs/:id/entitlements',
  'PUT /internal/admin/orgs/:id/entitlements',
  'POST /internal/admin/orgs/:id/suspend',
  'POST /internal/admin/orgs/:id/unsuspend',
  'GET /internal/admin/funnel',
  'POST /internal/admin/orgs/:id/support-sessions',
  'GET /internal/admin/orgs/:id/support-sessions',
  'DELETE /internal/admin/support-sessions/:id',
  // Slice 6c: across orgs for the Cloud admin's lists, and invite waves (ADR-173).
  'GET /internal/admin/support-sessions',
  'GET /internal/admin/deletions',
  'GET /internal/admin/signup-mode',
  'PUT /internal/admin/signup-mode',
  'POST /internal/admin/signup-invites',
  'GET /internal/admin/signup-invites',
  // Public status pages (ADR-290, slice 3): find one by its slug, take it down, restore it.
  'GET /internal/admin/status-pages/:slug',
  'POST /internal/admin/status-pages/:slug/take-down',
  'POST /internal/admin/status-pages/:slug/restore',
  // Measurements (ADR-296): staff start, list, mark as sent, stop and link one; change its
  // address once before it is sent (ADR-303).
  'GET /internal/admin/measurements',
  'POST /internal/admin/measurements',
  'GET /internal/admin/measurements/:id',
  'POST /internal/admin/measurements/:id/address',
  'POST /internal/admin/measurements/:id/sent',
  'POST /internal/admin/measurements/:id/stop',
  'POST /internal/admin/measurements/:id/link',
] as const;
