// SPDX-License-Identifier: AGPL-3.0-only
// The tables that hold no tenant data, and why (ADR-174). Every other table has org_id and
// Row-Level Security; a new table must have both or be added here with its reason.
export const GLOBAL_TABLES = [
  // A user can belong to several orgs; sessions and reset links are the user's.
  'users',
  'sessions',
  'password_resets',
  // Cloud accounts (ADR-175): a user's sign-in methods, verification links and 2FA codes.
  'user_identities',
  'email_tokens',
  'recovery_codes',
  // The installation's settings (ADR-093); in Cloud the operator's, their routes 404.
  'server_settings',
  // The installation's licence (ADR-232): the one reminder each key gets.
  'license_notices',
  // The secret key's canary (ADR-133).
  'secret_key_check',
  // The alert workers' own state (ADR-088).
  'alert_worker_heartbeats',
  'alerting_periods',
  // Hashes of revoked cluster tokens, read by the ingest token check before any org.
  'retired_cluster_tokens',
  // Cloud (ADR-372): requests refused for their key, by day. Most have no owner. RLS on with no
  // policy: only the owner's connection reads them (the Cloud admin's Agents and Keys).
  'key_refusals',
  // Cloud (ADR-181): the record of each org deletion, kept after the org's rows are gone.
  'org_deletions',
  // Cloud (ADR-173): the signup mode and the signup invites of the waves, before any org.
  'cloud_settings',
  'signup_invites',
  // node-pg-migrate's bookkeeping; watchlog_app has no grant on it. Enterprise modules'
  // migrations (ADR-233) keep their own, present only with ee/.
  'pgmigrations',
  'pgmigrations_ee',
  // The MCP server's OAuth apps (ADR-274): a registration or a fetched client document names
  // no org; what an app may read is its grant, an api_tokens row of one org.
  'oauth_clients',
  // The columns Enterprise modules encrypt, for rotate-secret-key (ADR-233): table names only.
  'module_secret_columns',
  // Uptime (ADR-290): when the Cloud prober couldn't be trusted, every Cloud monitor's gap;
  // and the hosts whose owners asked WatchLog not to check them (staff only). RLS on with no
  // policy: only the owner's connection reads them.
  'uptime_prober_gaps',
  'uptime_blocked_hosts',
  // Security (ADR-351): the public lists of exploited holes and of when a system's updates end,
  // the same for every org. RLS on with a policy that only reads; the worker's daily build writes.
  'security_lists',
  // Measurements (ADR-296): staff's, across orgs (a company measured is no org of ours), the
  // claim's steps and their log, and the system org's id. RLS on with no policy: only the
  // owner's connection reads them; the report and the claim page find a row by its token.
  'measurement_system',
  'measurement_domains',
  'measurements',
  'measurement_claim_steps',
  'measurement_events',
] as const;
