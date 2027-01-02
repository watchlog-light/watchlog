// SPDX-License-Identifier: AGPL-3.0-only
// The two escape hatches of tenancy stay where ADR-174 allows them (ADR-182):
//   - systemDb, the owner's connection that Row-Level Security doesn't apply to, is used
//     only for what runs before the org is known or across orgs;
//   - authorisedScope makes a VictoriaMetrics scope without clusterForOrg, only where the
//     cluster comes from a cluster token or from the org's own rows.
// A new file using either fails here until it is reviewed and added with its reason.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

const SYSTEM_DB: Record<string, string> = {
  'app.ts': 'wiring: hands systemDb to the modules below only',
  'server.ts': 'wiring: setup, secret key check, demo user, bootstrap cluster, seed',
  'alert-worker.ts':
    'wiring: the worker lists orgs (alerts, the egress inventory) and runs the outbox and token jobs',
  'modules/alerts/worker.ts': 'lists the orgs and prunes history across them',
  'modules/alerts/engine.ts':
    "hands an organisation's own rules (Uptime, ADR-290) the owner's connection for the installation's tables",
  'anomaly-worker.ts':
    'wiring: the anomaly-worker lists the orgs with What changed and their learning rows (ADR-197)',
  'modules/anomaly/gate.ts':
    'the orgs with pro_features (Cloud) or the demo’s org: the list the anomaly-worker scores',
  'modules/anomaly/jobs.ts':
    'housekeeping lists the learning rows across orgs; every write is made withOrg',
  'modules/auth/routes.ts': 'sign-in, before the org is known',
  'modules/certs-jobs/routes.ts': "the user's own dismissed notices (users has no org)",
  'modules/accounts/routes.ts':
    "Cloud accounts: signup, OAuth, 2FA, the user's sessions and orgs, joining from an invite",
  'modules/accounts/service.ts': 'Cloud signup creates the user and their org',
  'modules/cloud/routes.ts': 'wiring: hands systemDb to the Cloud account routes',
  'modules/demo/routes.ts': 'the demo sign-in, before the org is known',
  'modules/entitlements/limit-mail.ts':
    "the worker's plan-limit emails: the day's hits across orgs, each org's Owners",
  'modules/entitlements/node-gate.ts':
    "ingest's node limit: each org's recent agents, read before a request's org is bound to a query",
  'modules/entitlements/service.ts':
    'the entitlements cache, read across orgs by ingest and the metrics tiers; the internal API writes it',
  'modules/license/jobs.ts':
    "a licensed install's hourly units (ADR-232): self-hosted only, where the app's connection is the owner's",
  'modules/entitlements/usage.ts':
    "the usage job lists the orgs with agents in the hour; each org's row is written withOrg",
  'modules/funnel/day7.ts':
    "the worker's day7_active job lists clusters across orgs; each event is written withOrg",
  'modules/internal/admin.ts':
    "the Cloud admin's API (staff): any org's row, members, usage, funnel and support sessions",
  'modules/internal/admin-paths.ts':
    "the Cloud admin's Paths (ADR-311): each new account's events and emails, across orgs",
  'modules/onboarding/activation.ts':
    '"Email the steps" (ADR-311): one email a recipient a day, whatever org asks (an HMAC only)',
  'modules/funnel/retention.ts':
    "the worker deletes the funnel's events and onboarding emails past 180 days, across orgs",
  'modules/internal/admin-users.ts':
    "the Cloud admin's API (staff): every user with their orgs, plans and agents, read-only, no secrets",
  'modules/ingest/agent-days.ts':
    'Cloud: what each agent sent, what was refused and where it connects from, one write a minute for all orgs (ADR-372, ADR-373)',
  'modules/internal/agents.ts':
    "the Cloud admin's agents (staff): every org's servers and clusters with counts, never a name inside",
  'modules/internal/agent-facts.ts':
    "the worker's numbers from the metrics for the Cloud admin's agents, all orgs together",
  'modules/internal/admin-agents.ts': "the Cloud admin's Agents pages (staff), read-only",
  'modules/internal/admin-keys.ts':
    "the Cloud admin's Keys page (staff): first characters only; marks API tokens as seen",
  'modules/internal/admin-monitors.ts':
    "the Cloud admin's Monitors page (staff): every org's monitors, read-only (ADR-373)",
  'modules/internal/admin-overview.ts': "the Cloud admin's first page (staff), read-only",
  'modules/signup-invites/service.ts':
    'invite waves (ADR-173): the signup mode and invites, read by signup before any org exists',
  'modules/signup-invites/admin-routes.ts':
    "the Cloud admin's signup mode and invites (staff, internal API); no org's data",
  'modules/data-rights/retention.ts':
    "the worker deletes each org's history past its plan's days, one org at a time",
  'modules/data-rights/service.ts':
    "the worker's deletions and inactive orgs across orgs, and the Owners' notices",
  'modules/security/lists/daily.ts':
    "the worker's daily build of Security's public lists (ADR-351): one global row, no org's data",
  'modules/lifecycle/job.ts':
    "the worker's lifecycle emails list Owners across orgs; each record is written withOrg",
  'modules/lifecycle/unsubscribe.ts': 'the unsubscribe link names a user (global), signed out',
  'modules/support/routes.ts':
    'entering support mode: the one-time code names the session, before the org',
  'modules/support/service.ts':
    "support sessions: the cookie's lookup before the org, and the records a read-only request can't write itself",
  'plugins/support.ts': "support mode's cookie lookup and the records of what it opened",
  'modules/internal/app.ts':
    "the internal API (billing, staff): any org's entitlements and usage, behind its own token",
  'modules/onboarding/cloud-routes.ts':
    'Cloud /install.yaml: the install code names its cluster, before the org is known',
  'modules/onboarding/install-codes.ts': 'resolves an install code, before the org is known',
  'modules/setup/routes.ts': 'first-run setup, before any org exists',
  'modules/users/routes.ts': 'invite and password-reset links, signed out',
  'modules/oauth/routes.ts':
    "the MCP server's OAuth (ADR-274): registrations, codes and tokens before any org; the consent and Connected apps across the user's orgs",
  'plugins/api-token.ts': 'the API token lookup',
  'plugins/auth.ts': 'the session lookup',
  'plugins/demo.ts': 'the demo session lookup',
  'plugins/service-identity.ts': "the alert worker's in-process reads name their org",
  'ee.ts':
    'Enterprise modules (ADR-233): their ingest and loops across orgs, each query scoped by org',
  'ee-contract.d.ts': 'the type of what ee.ts hands a module (ADR-233)',
  'modules/uptime/engine.ts':
    "Uptime's checkers (ADR-290): the prober's work spans every org, each result is filed under its monitor's org",
  'modules/causes/log-reader.ts':
    'the last log lines of failed runs (ADR-338): finds the firing alerts of every org and marks them read; each org’s rows and setting under withOrg',
  'modules/uptime/routes.ts':
    'Uptime: the per-target limits count monitors of one host across orgs (numbers only), and the prober gaps every Cloud monitor shares',
  'modules/uptime/service.ts':
    'Uptime: the per-target count across orgs and the shared prober gaps, for routes.ts',
  'modules/uptime/jobs.ts':
    "the worker's Uptime summaries, retention and downgrades across orgs; each row names its org",
  'modules/uptime/rewrite-response.ts':
    "the worker's one-time rewrite of the stored response times (ADR-305): every org's monitors, each org's series in its own scope",
  'modules/uptime/alerts.ts':
    "Uptime's alerts: whether the Cloud prober is cut off (its gaps are the installation's, no org's rows)",
  'modules/uptime/status-page.ts':
    "a status page's address and the root page's service ids are one namespace across orgs (ADR-291): slugs and the root org's public ids only",
  'modules/uptime/status-public.ts':
    "the status host: a slug names its page before any org is known; the page's data is then read under that org only (status-snapshot.ts)",
  'modules/uptime/status-snapshot.ts':
    "a status page's snapshot: every org row under withOrg; the owner's connection only for the prober's gaps (the installation's)",
  'modules/internal/admin-status-pages.ts':
    "the Cloud admin's take-down switch (staff): any org's status page, found by its slug",
  'modules/measurements/service.ts':
    "measurements (ADR-296): staff's, across orgs; their monitors are the system org's, no customer's",
  'modules/measurements/report.ts':
    "a measurement's private report: the system org's monitor history, found by the report's token",
  'modules/measurements/public.ts':
    "the private report's route: a token names its measurement before any org is known (report.ts)",
  'modules/measurements/claim.ts':
    "a claim moves the system org's monitor into the claimer's org (their session's), once, with a proof of its domain",
};

const AUTHORISED_SCOPE: Record<string, string> = {
  'lib/victoria.ts': 'defines it',
  'modules/clusters/service.ts': 'clusterForOrg, the guard itself',
  'modules/ingest/routes.ts': 'the cluster comes from the cluster token (ADR-026)',
  'modules/data-rights/service.ts': "an org's deletion removes its own clusters' series",
  'modules/alerts/metric-rules.ts': "the alert worker's rules, read under withOrg",
  'modules/alerts/routes.ts': "the org's clusters, read with its filter",
  'modules/alerts/rule-charts.ts': "charts of the org's own alerts and rules",
  'modules/overview/charts.ts':
    "a problem's chart: the org's own uptime series, after its monitor is read by org id",
  'modules/egress/rules.ts': "the alert worker's egress rules (ADR-187), read under withOrg",
  'modules/integrations/discovery.ts': "the org's clusters, read with its filter",
  'modules/integrations/routes.ts': "services read with the org's filter (composite key)",
  'modules/own-metrics/service.ts':
    'own metrics are written for the cluster of the token that sent them (ADR-236)',
  'modules/own-metrics/probes.ts': 'the listening ports of a fleet clusterForOrg checked',
  'modules/own-metrics/alerts.ts': "the alert worker's rules on own metrics, read under withOrg",
  'modules/uptime/engine.ts':
    "Uptime's checks are written under their monitor's own org id, from the owner's rows (ADR-290)",
  'modules/uptime/routes.ts': "the org's own uptime series, after its monitors are read under RLS",
  'modules/uptime/jobs.ts': "the worker's hourly summaries, each org's own uptime series",
  'modules/uptime/rewrite-response.ts':
    "the stored checks' response time without DNS (ADR-305): each monitor's series under its own org's id",
  'modules/uptime/served-by.ts':
    "the picker's search in the org's own server fleets, read under RLS",
  'modules/uptime/status-snapshot.ts':
    "a status page's response times: the page's own org's series, its monitors read under withOrg first (ADR-291)",
  'modules/measurements/service.ts':
    "measurements (ADR-296): the system org's own uptime series, its monitors' checks and their deletion",
  'modules/measurements/claim.ts':
    "a claim copies the system org's monitor's checks into the claimer's org (their session's), then deletes ours",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith('.ts')
        ? [join(dir, e.name)]
        : [],
  );
}

/** Files whose code (not comments) names the identifier. */
function users(identifier: string): string[] {
  const re = new RegExp(`\\b${identifier}\\b`);
  return sources(SRC)
    .filter((f) => {
      const code = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      return re.test(code);
    })
    .map((f) => relative(SRC, f))
    .sort();
}

describe('tenancy escape hatches (ADR-174)', () => {
  it('systemDb is used only by the allow-listed files', () => {
    expect(users('systemDb')).toEqual(Object.keys(SYSTEM_DB).sort());
  });

  it('the wiring never hands systemDb to a module as its `db`', () => {
    for (const f of ['app.ts', 'server.ts']) {
      const code = readFileSync(join(SRC, f), 'utf8');
      expect(code, f).not.toMatch(/\bdb:\s*(deps\.)?systemDb\b/);
    }
  });

  it('authorisedScope is used only by the allow-listed files', () => {
    expect(users('authorisedScope')).toEqual(Object.keys(AUTHORISED_SCOPE).sort());
  });

  it('a question over every cluster is asked only by the Cloud worker (ADR-372)', () => {
    expect(users('queryEverywhere')).toEqual(
      ['lib/victoria.ts', 'modules/internal/agent-facts.ts'].sort(),
    );
  });

  it('authorisedClustersScope is made only by clustersForOrg (ADR-226)', () => {
    expect(users('authorisedClustersScope')).toEqual(
      ['lib/victoria.ts', 'modules/clusters/service.ts'].sort(),
    );
  });
});
