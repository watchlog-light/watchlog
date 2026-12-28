// SPDX-License-Identifier: AGPL-3.0-only
import {
  DB_PART_VARIABLES,
  endpoint,
  resolveDatabase,
  urlConnection,
  type DbConnection,
} from './db/connection.js';
import { OWN_SELF_HOSTED_SERIES } from './modules/entitlements/own-metrics.js';
import { parseSecretKey } from './lib/secrets.js';
import {
  DEFAULT_TRUSTED_PROXIES,
  parseTrustedProxies,
  type CookieSecure,
} from './plugins/client-ip.js';

/** Community (the default, 0.5.0's behaviour) or Cloud (ADR-173). */
export type Edition = 'community' | 'cloud';

export interface Config {
  /**
   * WATCHLOG_EDITION (ADR-173): `cloud` turns on every Cloud-only path; unset or `community`
   * keeps the product exactly as 0.5.0.
   */
  edition: Edition;
  host: string;
  port: number;
  logLevel: string;
  version: string;
  isDevelopment: boolean;
  /**
   * The request path's connection: DATABASE_URL, or its parts in WATCHLOG_DB_HOST, _PORT,
   * _USER, _PASSWORD and _NAME, which win over the URL's (ADR-284; db/connection.ts).
   */
  database: DbConnection;
  /**
   * The owner's connection (ADR-174), for migrations and the allow-listed `systemDb`. Cloud
   * reads it from DATABASE_SYSTEM_URL, and the request path is then `watchlog_app`, which
   * can't bypass Row-Level Security. Community: the same connection as `database`.
   */
  databaseSystem: DbConnection;
  /** Public origin of the web app (e.g. https://watchlog.example.com); optional. */
  publicUrl?: string;
  /** Trust X-Forwarded-* headers from a reverse proxy. */
  trustProxy: boolean;
  /** VictoriaMetrics base URL; ingest answers 503 when unset. */
  victoriaMetricsUrl?: string;
  /** Base URL agents push to; defaults to publicUrl, then the request origin. */
  ingestUrl?: string;
  /** Agent image used in install commands (default: ghcr.io/watchlog-light/agent:<version|latest>). */
  agentImage?: string;
  /** Headless admin bootstrap (ADR-032). */
  adminEmail?: string;
  adminPassword?: string;
  /** Days of Kubernetes events kept (ADR-061; Community 15). */
  eventsRetentionDays: number;
  /**
   * Own-metric series a self-hosted installation keeps active at once (1.0.0, ADR-236;
   * WATCHLOG_OWN_METRIC_SERIES, default 20,000). Cloud's caps come from the plan instead.
   */
  ownMetricSeries: number;
  /**
   * When ingest sheds own-metric pushes and remote write (1.0.3; modules/ingest/pressure.ts),
   * never the agents' and collectors' data. Each is a threshold, 0 turns it off: the event
   * loop's lag in ms (WATCHLOG_SHED_EVENT_LOOP_LAG_MS, default 200), writes to VictoriaMetrics
   * in flight (WATCHLOG_SHED_METRIC_WRITES_IN_FLIGHT, default 100) and queries waiting for a
   * PostgreSQL connection (WATCHLOG_SHED_DB_WAITING, default 50).
   */
  shed: { eventLoopLagMs: number; metricWritesInFlight: number; dbWaiting: number };
  /** Kubernetes cluster created with this token at start (Helm chart, ADR-069). */
  bootstrapCluster?: { name: string; token: string };
  /** Days resolved alerts and sent notifications are kept (ADR-087). */
  alertRetentionDays: number;
  /** Port of the alert-worker's /livez and /readyz (ADR-088). */
  workerPort: number;
  /** AES-256-GCM key for alert channel, SMTP and integration secrets (ADR-079, ADR-133). */
  secretKey: Buffer;
  /** The key before a rotation, still accepted for decrypting (ADR-133). */
  previousSecretKey?: Buffer;
  /** One SMTP server for email channels (ADR-080); email channels fail without it. */
  smtp?: { url: string; from: string };
  /** Telegram Bot API base URL (ADR-080). */
  telegramApiUrl: string;
  /** Outbound proxy for channel deliveries (HTTPS_PROXY / HTTP_PROXY / NO_PROXY). */
  proxy: { http?: string; https?: string; no?: string };
  /** Read-only public demo (ADR-122): passwordless viewer sessions, every change refused. */
  demoMode: boolean;
  /** Uptime monitors (ADR-290): WatchLog Cloud, and the demo with agent checks only. */
  uptime: UptimeConfig;
  /**
   * The Enterprise licence (ADR-232), self-hosted only: WATCHLOG_LICENSE (the key) or
   * WATCHLOG_LICENSE_FILE (a path, read on each check). Either wins over a key pasted in
   * Settings → License. Cloud ignores both: it uses entitlements.
   */
  license: { key?: string; file?: string };
  /**
   * The demo's shared answer cache and load shedding (ADR-206), read only in demo mode:
   * the cache bucket in seconds (5–60), its size in MiB (8–256), and the cache misses to the
   * VictoriaMetrics-backed routes that may run at once (1–256) before the next gets 503.
   */
  demoCache: { seconds: number; maxMb: number; maxUpstream: number };
  /**
   * Right-sizing (ADR-168): the window of use, in hours (7 days), and the history a container
   * needs before it is judged (24 hours). Shorter values are for tests.
   */
  rightSizing: { windowHours: number; minHistoryHours: number };
  /** "New external destination"'s learning period, days (ADR-187; tests and the demo kit shorten it). */
  egressLearningDays: number;
  /** How long Security learns what is normal, days (SPEC §4.20; tests and the demo kit shorten it). */
  securityLearningDays: number;
  /** Timeout of one VictoriaMetrics query from the API, in ms (10 s in demo mode). */
  queryTimeoutMs: number;
  /** A header a trusted proxy sets to the visitor's address, e.g. X-Real-IP (rate limits). */
  clientIpHeader?: string;
  /**
   * A header a trusted proxy sets to the visitor's country (Cloudflare's CF-IPCountry),
   * shown with an API token's last use. Unset: no country. There is no GeoIP lookup.
   */
  clientCountryHeader?: string;
  /** Peers whose client-IP header and X-Forwarded-Proto are believed (CIDRs, ADR-123). */
  trustedProxies: string[];
  /** The session cookie's Secure attribute: per request (auto), always or never. */
  cookieSecure: CookieSecure;
  /** Alert rules applied once at start (WATCHLOG_SEED_FILE, ADR-122). */
  seedFile?: string;
  /** The MCP server at /mcp (ADR-127); on by default, it needs an API token anyway. */
  mcpEnabled: boolean;
  /**
   * OAuth sign-in for the MCP server (ADR-274): Claude and ChatGPT connect by URL. On with
   * MCP unless WATCHLOG_MCP_OAUTH_ENABLED=false; always off in demo mode and without MCP.
   */
  mcpOAuthEnabled: boolean;
  /** Ranges the OAuth endpoints' per-address limits leave alone, besides the assistants'. */
  mcpOAuthExemptRanges: string[];
  /** ChatGPT's domain check (WATCHLOG_OPENAI_APPS_CHALLENGE): served as text when set. */
  openaiAppsChallenge?: string;
  /** Per API token and minute (ADR-125): REST requests, and MCP tool calls (v0.2 slice 4). */
  apiTokenLimits: { restPerMinute: number; mcpCallsPerMinute: number };
  /** Accounts in Cloud (ADR-175); read only with WATCHLOG_EDITION=cloud. */
  accounts: AccountsConfig;
  /**
   * The internal API (ADR-177, ADR-178), Cloud only: its own listener for the billing
   * service and staff, never the public one. Off without WATCHLOG_INTERNAL_TOKEN.
   */
  internalApi?: InternalApiConfig;
  /**
   * Cloud's two retention tiers (ADR-177): VICTORIAMETRICS_URL_3D and _30D. Unset, the one
   * VICTORIAMETRICS_URL holds everything (Community, or Cloud with one tier).
   */
  victoriaMetricsTiers?: { '3d': string; '30d': string };
  /**
   * The billing service (ADR-178), Cloud only: WATCHLOG_BILLING_URL, on the Compose network.
   * The product calls it with WATCHLOG_INTERNAL_TOKEN for Settings › Plan & billing. Unset,
   * the page shows no button and the billing routes answer 503.
   */
  billingUrl?: string;
  /**
   * Lifecycle emails (ADR-179), Cloud only: WATCHLOG_LIFECYCLE_FROM, the founder's address
   * they come from (`Name <address>`), also their Reply-To. Unset: none are sent.
   */
  lifecycleFrom?: string;
  /**
   * Where replies to those emails go (ADR-311: the notes ask people to reply): the sender
   * itself, or WATCHLOG_SUPPORT_EMAIL when the sender is a no-reply address.
   */
  lifecycleReplyTo?: string;
}

export interface InternalApiConfig {
  /** WATCHLOG_INTERNAL_TOKEN: the bearer the callers send, compared in constant time. */
  token: string;
  /** WATCHLOG_INTERNAL_TOKEN_PREVIOUS: still accepted during a rotation. */
  previousToken?: string;
  /**
   * WATCHLOG_INTERNAL_ADMIN_TOKEN (and _PREVIOUS): the Cloud admin's own token, the only one
   * /internal/admin/* accepts, and accepted nowhere else (SR-5). The billing service keeps
   * WATCHLOG_INTERNAL_TOKEN, which /internal/admin/* refuses. Unset: the admin API is off.
   */
  adminToken?: string;
  previousAdminToken?: string;
  /**
   * WATCHLOG_STAFF_EMAILS: the staff addresses X-WatchLog-Staff may name (comma-separated,
   * lower-cased). Unset: any address.
   */
  staffEmails?: string[];
  /** WATCHLOG_INTERNAL_HOST (default HOST) and WATCHLOG_INTERNAL_PORT (default 4082). */
  host: string;
  port: number;
}

/** The internal token's minimum length (a 32-byte random value, base64 or hex, is longer). */
export const INTERNAL_TOKEN_MIN_LENGTH = 32;

export interface UptimeConfig {
  /**
   * WATCHLOG_UPTIME=on, Cloud only: Uptime is offered (its pages, its onboarding choice, its
   * routes, jobs and rules). Off by default, so Cloud offers none of it until the prober is in
   * place (ADR-290). The demo has it through its demo flag; Community never.
   */
  enabled: boolean;
  /**
   * WATCHLOG_PROBER_TOKEN (and _PREVIOUS during a rotation), Cloud only: the bearer the Cloud
   * prober sends to its two ingest routes, compared as a hash in constant time. Unset: no
   * prober can connect, and Cloud checks wait.
   */
  proberToken?: string;
  previousProberToken?: string;
  /**
   * WATCHLOG_UPTIME_DENY: WatchLog's own addresses and ranges (the Cloud server's, the
   * demo's), comma-separated IPs or CIDRs, refused as monitor targets like private ones.
   */
  deny: string[];
  /**
   * WATCHLOG_STATUS_URL, Cloud only: the status host's origin (e.g. https://status.watchlog.io).
   * The public status pages answer only on this host, recognised by the request's Host header
   * (the proxy passes it on), and this host answers nothing else. Unset: no public pages.
   */
  statusUrl?: string;
  /**
   * WATCHLOG_STATUS_ROOT_ORG, Cloud only: the organisation whose status page is also at the
   * status host's root (WatchLog's own). Only it may use a reserved word as its slug.
   */
  statusRootOrg?: string;
  /**
   * WATCHLOG_PROBER_PLACE, Cloud only: where the Cloud prober checks from, in words (a
   * country, "Germany"), for a measurement's report (ADR-296). Unset: the report says "One
   * place" without naming it.
   */
  proberPlace?: string;
  /**
   * WATCHLOG_MEASUREMENTS_MAX, Cloud only: how many measurements may run at once (measuring
   * or sent); staff are refused above it (ADR-296). 50 when unset.
   */
  measurementsMax?: number;
}

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface AccountsConfig {
  /**
   * Cloudflare Turnstile: TURNSTILE_SITE_KEY for the pages, TURNSTILE_SECRET_KEY for the
   * server-side check. Without the secret the check is off (tests, development).
   */
  turnstile: { siteKey?: string; secretKey?: string };
  /** GitHub sign-in; off unless both the client id and secret are set. */
  github?: OAuthClient;
  /** Google sign-in; off unless both the client id and secret are set. */
  google?: OAuthClient;
  /** More disposable-email domains, one per line (WATCHLOG_DISPOSABLE_DOMAINS_FILE). */
  disposableDomainsFile?: string;
  /** Where "Get help installing" writes to (WATCHLOG_SUPPORT_EMAIL, ADR-176). */
  supportEmail: string;
  /** The read-only live demo the wizard's "Look around a sample organisation" opens. */
  sampleUrl: string;
}

/** ADR-125's rate limits per API token; fixed by the decision, not by an environment variable. */
export const API_TOKEN_REST_PER_MINUTE = 300;
export const API_TOKEN_MCP_CALLS_PER_MINUTE = 60;

const DEV_DATABASE_URL = 'postgres://watchlog:watchlog@127.0.0.1:54320/watchlog';
const DEV_VICTORIAMETRICS_URL = 'http://127.0.0.1:8428';
/** Published development key ("watchlog-dev-key-not-secret-32b!"); never used outside NODE_ENV=development. */
export const DEV_SECRET_KEY = 'd2F0Y2hsb2ctZGV2LWtleS1ub3Qtc2VjcmV0LTMyYiE=';
const DEV_SMTP_URL = 'smtp://127.0.0.1:1025';

const DATABASE_REQUIRED = `DATABASE_URL is required, or the database's parts: ${DB_PART_VARIABLES.join(', ')}`;

/** The request path's connection (ADR-284), from an environment whose empty values are unset. */
function requestDatabase(env: NodeJS.ProcessEnv): DbConnection {
  const conn = resolveDatabase(env, env.NODE_ENV === 'development' ? DEV_DATABASE_URL : undefined);
  if (!conn) throw new Error(DATABASE_REQUIRED);
  return conn;
}

/** Compose passes unset variables as empty strings; treat them as unset. */
const withoutEmpty = (rawEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(rawEnv).filter(([, v]) => v !== undefined && v !== ''),
  ) as NodeJS.ProcessEnv;

/**
 * The owner's connection alone, for `migrate` and `rotate-secret-key`, which need no other
 * setting: DATABASE_SYSTEM_URL in Cloud (ADR-174), else the request path's (DATABASE_URL or
 * its parts, ADR-284).
 */
export function loadOwnerDatabase(rawEnv: NodeJS.ProcessEnv = process.env): DbConnection {
  const env = withoutEmpty(rawEnv);
  if (env.WATCHLOG_EDITION === 'cloud') {
    if (!env.DATABASE_SYSTEM_URL) {
      throw new Error('DATABASE_SYSTEM_URL is required with WATCHLOG_EDITION=cloud');
    }
    return urlConnection('DATABASE_SYSTEM_URL', env.DATABASE_SYSTEM_URL);
  }
  return requestDatabase(env);
}

/**
 * The request path's connection, or null when it isn't set or can't be read: for the first
 * looks made before the configuration is loaded (the anomaly-worker's licence check) and for
 * messages.
 */
export function tryLoadDatabase(rawEnv: NodeJS.ProcessEnv = process.env): DbConnection | null {
  try {
    return requestDatabase(withoutEmpty(rawEnv));
  } catch {
    return null;
  }
}

/**
 * The role the request path connects as in Cloud, for `migrate`'s grants (ADR-174):
 * WATCHLOG_DB_USER, else DATABASE_URL's user, else watchlog_app. Never fails: a URL that
 * can't be read names no role.
 */
export function loadAppRoleName(rawEnv: NodeJS.ProcessEnv = process.env): string {
  const env = withoutEmpty(rawEnv);
  if (env.WATCHLOG_DB_USER) return env.WATCHLOG_DB_USER;
  const url = env.DATABASE_URL ?? '';
  return (URL.canParse(url) && endpoint({ connectionString: url }).user) || 'watchlog_app';
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): Config {
  const env = withoutEmpty(rawEnv);
  const port = Number(env.PORT ?? 4080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }
  const isDevelopment = env.NODE_ENV === 'development';
  const database = requestDatabase(env);
  const edition = env.WATCHLOG_EDITION ?? 'community';
  if (edition !== 'community' && edition !== 'cloud') {
    throw new Error(`Invalid WATCHLOG_EDITION: ${edition} (expected community or cloud)`);
  }
  // Cloud: the request path runs as watchlog_app and only systemDb as the owner (ADR-174).
  // Community never needs a second role: both are the one connection.
  if (edition === 'cloud' && !env.DATABASE_SYSTEM_URL) {
    throw new Error(
      'DATABASE_SYSTEM_URL is required with WATCHLOG_EDITION=cloud (the database owner; DATABASE_URL is watchlog_app)',
    );
  }
  const databaseSystem =
    edition === 'cloud' ? urlConnection('DATABASE_SYSTEM_URL', env.DATABASE_SYSTEM_URL!) : database;
  if (edition === 'cloud' && sameRole(database, databaseSystem)) {
    throw new Error(
      'With WATCHLOG_EDITION=cloud, DATABASE_URL must be the watchlog_app role, not DATABASE_SYSTEM_URL',
    );
  }
  // Cloud mails links (resets, invites, support) to people: without its own address the
  // links would follow the request's Host, which a proxy may pass from the client (SR-13).
  if (edition === 'cloud' && !env.WATCHLOG_PUBLIC_URL) {
    throw new Error(
      'WATCHLOG_PUBLIC_URL is required with WATCHLOG_EDITION=cloud (e.g. https://cloud.watchlog.io)',
    );
  }
  for (const name of [
    'WATCHLOG_PUBLIC_URL',
    'WATCHLOG_INGEST_URL',
    'VICTORIAMETRICS_URL',
    'WATCHLOG_SMTP_URL',
    'WATCHLOG_TELEGRAM_API_URL',
    'WATCHLOG_SAMPLE_URL',
  ] as const) {
    if (env[name] !== undefined && !URL.canParse(env[name])) {
      throw new Error(`Invalid ${name}: ${env[name]}`);
    }
  }
  const eventsRetentionDays = Number(env.WATCHLOG_EVENTS_RETENTION_DAYS ?? 15);
  if (
    !Number.isInteger(eventsRetentionDays) ||
    eventsRetentionDays < 1 ||
    eventsRetentionDays > 400
  ) {
    throw new Error(
      `Invalid WATCHLOG_EVENTS_RETENTION_DAYS: ${env.WATCHLOG_EVENTS_RETENTION_DAYS}`,
    );
  }
  const ownMetricSeries = Number(env.WATCHLOG_OWN_METRIC_SERIES ?? OWN_SELF_HOSTED_SERIES);
  if (!Number.isInteger(ownMetricSeries) || ownMetricSeries < 0 || ownMetricSeries > 5_000_000) {
    throw new Error(`Invalid WATCHLOG_OWN_METRIC_SERIES: ${env.WATCHLOG_OWN_METRIC_SERIES}`);
  }
  const shed = {
    eventLoopLagMs: boundedInt(env, 'WATCHLOG_SHED_EVENT_LOOP_LAG_MS', 200, 0, 60_000),
    metricWritesInFlight: boundedInt(env, 'WATCHLOG_SHED_METRIC_WRITES_IN_FLIGHT', 100, 0, 100_000),
    dbWaiting: boundedInt(env, 'WATCHLOG_SHED_DB_WAITING', 50, 0, 100_000),
  };
  const alertRetentionDays = Number(env.WATCHLOG_ALERT_RETENTION_DAYS ?? 90);
  if (!Number.isInteger(alertRetentionDays) || alertRetentionDays < 1 || alertRetentionDays > 400) {
    throw new Error(`Invalid WATCHLOG_ALERT_RETENTION_DAYS: ${env.WATCHLOG_ALERT_RETENTION_DAYS}`);
  }
  const rsWindow = Number(env.WATCHLOG_RIGHT_SIZING_WINDOW_HOURS ?? 168);
  if (!Number.isInteger(rsWindow) || rsWindow < 1 || rsWindow > 720) {
    throw new Error(
      `Invalid WATCHLOG_RIGHT_SIZING_WINDOW_HOURS: ${env.WATCHLOG_RIGHT_SIZING_WINDOW_HOURS}`,
    );
  }
  const rsMin = Number(env.WATCHLOG_RIGHT_SIZING_MIN_HOURS ?? Math.min(24, rsWindow));
  if (!Number.isFinite(rsMin) || rsMin < 0 || rsMin > rsWindow) {
    throw new Error(
      `Invalid WATCHLOG_RIGHT_SIZING_MIN_HOURS: ${env.WATCHLOG_RIGHT_SIZING_MIN_HOURS}`,
    );
  }
  // Blank means the default: Number(' ') is 0, which would turn learning off.
  const egressLearningDays = Number(env.WATCHLOG_EGRESS_LEARNING_DAYS?.trim() || 7);
  if (!Number.isFinite(egressLearningDays) || egressLearningDays < 0 || egressLearningDays > 90) {
    throw new Error(`Invalid WATCHLOG_EGRESS_LEARNING_DAYS: ${env.WATCHLOG_EGRESS_LEARNING_DAYS}`);
  }
  const securityLearningDays = Number(env.WATCHLOG_SECURITY_LEARNING_DAYS?.trim() || 7);
  if (!(securityLearningDays >= 0 && securityLearningDays <= 90)) {
    throw new Error(
      `Invalid WATCHLOG_SECURITY_LEARNING_DAYS: ${env.WATCHLOG_SECURITY_LEARNING_DAYS}`,
    );
  }
  const workerPort = Number(env.WATCHLOG_WORKER_PORT ?? 4081);
  if (!Number.isInteger(workerPort) || workerPort <= 0 || workerPort > 65535) {
    throw new Error(`Invalid WATCHLOG_WORKER_PORT: ${env.WATCHLOG_WORKER_PORT}`);
  }
  const secretKey = parseSecretKey(
    env.WATCHLOG_SECRET_KEY ?? (isDevelopment ? DEV_SECRET_KEY : undefined),
  );
  const previousSecretKey = env.WATCHLOG_SECRET_KEY_PREVIOUS
    ? parseSecretKey(env.WATCHLOG_SECRET_KEY_PREVIOUS)
    : undefined;
  const smtpUrl = env.WATCHLOG_SMTP_URL ?? (isDevelopment ? DEV_SMTP_URL : undefined);
  const smtpFrom = env.WATCHLOG_SMTP_FROM ?? 'WatchLog <alerts@watchlog.local>';
  const demoMode = env.WATCHLOG_DEMO_MODE;
  if (demoMode !== undefined && demoMode !== 'true' && demoMode !== 'false') {
    throw new Error(`Invalid WATCHLOG_DEMO_MODE: ${demoMode} (expected true or false)`);
  }
  const demoCache = {
    seconds: boundedInt(env, 'WATCHLOG_DEMO_CACHE_SECONDS', 15, 5, 60),
    maxMb: boundedInt(env, 'WATCHLOG_DEMO_CACHE_MB', 64, 8, 256),
    maxUpstream: boundedInt(env, 'WATCHLOG_DEMO_MAX_UPSTREAM', 16, 1, 256),
  };
  const mcpEnabled = env.WATCHLOG_MCP_ENABLED;
  if (mcpEnabled !== undefined && mcpEnabled !== 'true' && mcpEnabled !== 'false') {
    throw new Error(`Invalid WATCHLOG_MCP_ENABLED: ${mcpEnabled} (expected true or false)`);
  }
  const mcpOAuth = env.WATCHLOG_MCP_OAUTH_ENABLED;
  if (mcpOAuth !== undefined && mcpOAuth !== 'true' && mcpOAuth !== 'false') {
    throw new Error(`Invalid WATCHLOG_MCP_OAUTH_ENABLED: ${mcpOAuth} (expected true or false)`);
  }
  const mcpOAuthExemptRanges = (env.WATCHLOG_MCP_OAUTH_EXEMPT_RANGES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    parseTrustedProxies(mcpOAuthExemptRanges);
  } catch (err) {
    throw new Error(`Invalid WATCHLOG_MCP_OAUTH_EXEMPT_RANGES: ${(err as Error).message}`, {
      cause: err,
    });
  }
  const appsChallenge = env.WATCHLOG_OPENAI_APPS_CHALLENGE?.trim() || undefined;
  if (appsChallenge !== undefined && !/^[\x21-\x7e]{1,512}$/.test(appsChallenge)) {
    throw new Error(
      'Invalid WATCHLOG_OPENAI_APPS_CHALLENGE: expected the value the ChatGPT portal shows (printable, no spaces, at most 512 characters)',
    );
  }
  if (
    env.WATCHLOG_CLIENT_IP_HEADER !== undefined &&
    !/^[A-Za-z0-9-]{1,64}$/.test(env.WATCHLOG_CLIENT_IP_HEADER)
  ) {
    throw new Error(`Invalid WATCHLOG_CLIENT_IP_HEADER: ${env.WATCHLOG_CLIENT_IP_HEADER}`);
  }
  if (
    env.WATCHLOG_CLIENT_COUNTRY_HEADER !== undefined &&
    !/^[A-Za-z0-9-]{1,64}$/.test(env.WATCHLOG_CLIENT_COUNTRY_HEADER)
  ) {
    throw new Error(
      `Invalid WATCHLOG_CLIENT_COUNTRY_HEADER: ${env.WATCHLOG_CLIENT_COUNTRY_HEADER}`,
    );
  }
  const trustedProxies = env.WATCHLOG_TRUSTED_PROXIES
    ? env.WATCHLOG_TRUSTED_PROXIES.split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    : DEFAULT_TRUSTED_PROXIES;
  try {
    parseTrustedProxies(trustedProxies);
  } catch (err) {
    throw new Error(`Invalid WATCHLOG_TRUSTED_PROXIES: ${(err as Error).message}`, { cause: err });
  }
  // Cloud: the session cookie is always Secure (ADR-175).
  const cookieSecure = env.WATCHLOG_COOKIE_SECURE ?? (edition === 'cloud' ? 'always' : 'auto');
  if (cookieSecure !== 'auto' && cookieSecure !== 'always' && cookieSecure !== 'never') {
    throw new Error(`Invalid WATCHLOG_COOKIE_SECURE: ${cookieSecure} (auto, always or never)`);
  }
  if (edition === 'cloud' && cookieSecure !== 'always') {
    throw new Error(
      'With WATCHLOG_EDITION=cloud the session cookie is always Secure: unset WATCHLOG_COOKIE_SECURE',
    );
  }
  const oauthClient = (name: 'GITHUB' | 'GOOGLE') => {
    const clientId = env[`WATCHLOG_${name}_CLIENT_ID`];
    const clientSecret = env[`WATCHLOG_${name}_CLIENT_SECRET`];
    if (!clientId !== !clientSecret) {
      throw new Error(
        `WATCHLOG_${name}_CLIENT_ID and WATCHLOG_${name}_CLIENT_SECRET are set together, or neither`,
      );
    }
    return clientId && clientSecret ? { clientId, clientSecret } : undefined;
  };
  // Cloud only (ADR-177, ADR-178): the internal API's token and listener, the two tiers.
  for (const name of [
    'WATCHLOG_INTERNAL_TOKEN',
    'WATCHLOG_INTERNAL_TOKEN_PREVIOUS',
    'WATCHLOG_INTERNAL_ADMIN_TOKEN',
    'WATCHLOG_INTERNAL_ADMIN_TOKEN_PREVIOUS',
    'WATCHLOG_STAFF_EMAILS',
    'VICTORIAMETRICS_URL_3D',
    'VICTORIAMETRICS_URL_30D',
    'WATCHLOG_BILLING_URL',
    'WATCHLOG_LIFECYCLE_FROM',
  ] as const) {
    if (env[name] !== undefined && edition !== 'cloud') {
      throw new Error(`${name} is only read with WATCHLOG_EDITION=cloud`);
    }
  }
  for (const name of [
    'WATCHLOG_INTERNAL_TOKEN',
    'WATCHLOG_INTERNAL_TOKEN_PREVIOUS',
    'WATCHLOG_INTERNAL_ADMIN_TOKEN',
    'WATCHLOG_INTERNAL_ADMIN_TOKEN_PREVIOUS',
  ] as const) {
    const v = env[name];
    if (v !== undefined && (v.length < INTERNAL_TOKEN_MIN_LENGTH || /\s/.test(v))) {
      throw new Error(
        `Invalid ${name}: at least ${INTERNAL_TOKEN_MIN_LENGTH} characters, no spaces (e.g. openssl rand -hex 32)`,
      );
    }
  }
  // Uptime's Cloud prober (ADR-290): Cloud only, a long random value like the internal token.
  for (const name of ['WATCHLOG_PROBER_TOKEN', 'WATCHLOG_PROBER_TOKEN_PREVIOUS'] as const) {
    const v = env[name];
    if (v === undefined) continue;
    if (edition !== 'cloud') throw new Error(`${name} is only read with WATCHLOG_EDITION=cloud`);
    if (v.length < INTERNAL_TOKEN_MIN_LENGTH || /\s/.test(v)) {
      throw new Error(
        `Invalid ${name}: at least ${INTERNAL_TOKEN_MIN_LENGTH} characters, no spaces (e.g. openssl rand -hex 32)`,
      );
    }
  }
  if (env.WATCHLOG_PROBER_TOKEN_PREVIOUS && !env.WATCHLOG_PROBER_TOKEN) {
    throw new Error('WATCHLOG_PROBER_TOKEN_PREVIOUS needs WATCHLOG_PROBER_TOKEN');
  }
  const uptimeDeny = (env.WATCHLOG_UPTIME_DENY ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  try {
    parseTrustedProxies(uptimeDeny);
  } catch (err) {
    throw new Error(`Invalid WATCHLOG_UPTIME_DENY: ${(err as Error).message}`, { cause: err });
  }
  const proberPlace = env.WATCHLOG_PROBER_PLACE?.trim() || undefined;
  if (proberPlace && !/^[\p{L}\p{N} ,.'()-]{1,60}$/u.test(proberPlace)) {
    throw new Error('WATCHLOG_PROBER_PLACE must be a place in words, at most 60 characters');
  }
  const measurementsMax = env.WATCHLOG_MEASUREMENTS_MAX?.trim()
    ? Number(env.WATCHLOG_MEASUREMENTS_MAX.trim())
    : 50;
  if (!Number.isInteger(measurementsMax) || measurementsMax < 0 || measurementsMax > 1000) {
    throw new Error('WATCHLOG_MEASUREMENTS_MAX must be a whole number from 0 to 1000');
  }
  const statusUrl = parseStatusUrl(env.WATCHLOG_STATUS_URL, env.WATCHLOG_PUBLIC_URL);
  const statusRootOrg = env.WATCHLOG_STATUS_ROOT_ORG?.trim() || undefined;
  if (
    statusRootOrg &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(statusRootOrg)
  ) {
    throw new Error('Invalid WATCHLOG_STATUS_ROOT_ORG: an organisation id (a UUID)');
  }
  if ((statusUrl || statusRootOrg) && edition !== 'cloud') {
    throw new Error(
      'WATCHLOG_STATUS_URL and WATCHLOG_STATUS_ROOT_ORG are only read with WATCHLOG_EDITION=cloud',
    );
  }
  if (env.WATCHLOG_INTERNAL_TOKEN_PREVIOUS && !env.WATCHLOG_INTERNAL_TOKEN) {
    throw new Error('WATCHLOG_INTERNAL_TOKEN_PREVIOUS needs WATCHLOG_INTERNAL_TOKEN');
  }
  if (env.WATCHLOG_INTERNAL_ADMIN_TOKEN && !env.WATCHLOG_INTERNAL_TOKEN) {
    throw new Error(
      'WATCHLOG_INTERNAL_ADMIN_TOKEN needs WATCHLOG_INTERNAL_TOKEN (the internal listener)',
    );
  }
  if (env.WATCHLOG_INTERNAL_ADMIN_TOKEN_PREVIOUS && !env.WATCHLOG_INTERNAL_ADMIN_TOKEN) {
    throw new Error('WATCHLOG_INTERNAL_ADMIN_TOKEN_PREVIOUS needs WATCHLOG_INTERNAL_ADMIN_TOKEN');
  }
  const callerTokens = [env.WATCHLOG_INTERNAL_TOKEN, env.WATCHLOG_INTERNAL_TOKEN_PREVIOUS];
  for (const admin of [
    env.WATCHLOG_INTERNAL_ADMIN_TOKEN,
    env.WATCHLOG_INTERNAL_ADMIN_TOKEN_PREVIOUS,
  ]) {
    if (admin && callerTokens.includes(admin)) {
      throw new Error(
        "WATCHLOG_INTERNAL_ADMIN_TOKEN must differ from WATCHLOG_INTERNAL_TOKEN: each caller has its own (the billing service's can't reach the admin API)",
      );
    }
  }
  const staffEmails = env.WATCHLOG_STAFF_EMAILS?.split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const internalPort = Number(env.WATCHLOG_INTERNAL_PORT ?? 4082);
  if (!Number.isInteger(internalPort) || internalPort <= 0 || internalPort > 65535) {
    throw new Error(`Invalid WATCHLOG_INTERNAL_PORT: ${env.WATCHLOG_INTERNAL_PORT}`);
  }
  if (env.WATCHLOG_INTERNAL_TOKEN && internalPort === port) {
    throw new Error(
      'WATCHLOG_INTERNAL_PORT must differ from PORT: the internal API has its own listener',
    );
  }
  const billingUrl = env.WATCHLOG_BILLING_URL?.trim() || undefined;
  if (billingUrl) {
    let u: URL | undefined;
    try {
      u = new URL(billingUrl);
    } catch {
      u = undefined;
    }
    if (!u || !/^https?:$/.test(u.protocol) || u.pathname !== '/' || u.search || u.hash) {
      throw new Error('Invalid WATCHLOG_BILLING_URL: an origin, like http://billing:8090');
    }
    if (!env.WATCHLOG_INTERNAL_TOKEN) {
      throw new Error(
        'WATCHLOG_BILLING_URL needs WATCHLOG_INTERNAL_TOKEN (it authenticates the calls)',
      );
    }
  }
  const tier3 = env.VICTORIAMETRICS_URL_3D;
  const tier30 = env.VICTORIAMETRICS_URL_30D;
  if (!tier3 !== !tier30) {
    throw new Error(
      'VICTORIAMETRICS_URL_3D and VICTORIAMETRICS_URL_30D are set together, or neither',
    );
  }
  for (const [name, v] of [
    ['VICTORIAMETRICS_URL_3D', tier3],
    ['VICTORIAMETRICS_URL_30D', tier30],
  ] as const) {
    if (v !== undefined && !URL.canParse(v)) throw new Error(`Invalid ${name}: ${v}`);
  }
  const licenseKey = env.WATCHLOG_LICENSE?.trim() || undefined;
  const licenseFile = env.WATCHLOG_LICENSE_FILE?.trim() || undefined;
  if (licenseKey && licenseFile) {
    throw new Error('Set WATCHLOG_LICENSE or WATCHLOG_LICENSE_FILE, not both');
  }
  const bootstrapToken = env.WATCHLOG_BOOTSTRAP_CLUSTER_TOKEN;
  if (bootstrapToken !== undefined && !/^wl_ct_[A-Za-z0-9_-]{43}$/.test(bootstrapToken)) {
    throw new Error('Invalid WATCHLOG_BOOTSTRAP_CLUSTER_TOKEN: expected wl_ct_ and 43 characters');
  }
  return {
    edition,
    host: env.HOST ?? '127.0.0.1',
    port,
    logLevel: env.LOG_LEVEL ?? 'info',
    version: env.WATCHLOG_VERSION ?? '0.0.0-dev',
    isDevelopment,
    database,
    databaseSystem,
    publicUrl: env.WATCHLOG_PUBLIC_URL,
    trustProxy: env.WATCHLOG_TRUST_PROXY === 'true',
    ingestUrl: env.WATCHLOG_INGEST_URL,
    victoriaMetricsUrl:
      env.VICTORIAMETRICS_URL ?? (isDevelopment ? DEV_VICTORIAMETRICS_URL : undefined),
    agentImage: env.WATCHLOG_AGENT_IMAGE,
    adminEmail: env.WATCHLOG_ADMIN_EMAIL,
    adminPassword: env.WATCHLOG_ADMIN_PASSWORD,
    eventsRetentionDays,
    ownMetricSeries,
    shed,
    bootstrapCluster: bootstrapToken
      ? { name: env.WATCHLOG_BOOTSTRAP_CLUSTER_NAME ?? 'kubernetes', token: bootstrapToken }
      : undefined,
    alertRetentionDays,
    workerPort,
    secretKey,
    previousSecretKey,
    smtp: smtpUrl ? { url: smtpUrl, from: smtpFrom } : undefined,
    telegramApiUrl: env.WATCHLOG_TELEGRAM_API_URL ?? 'https://api.telegram.org',
    proxy: {
      http: env.HTTP_PROXY ?? env.http_proxy,
      https: env.HTTPS_PROXY ?? env.https_proxy,
      no: env.NO_PROXY ?? env.no_proxy,
    },
    demoMode: demoMode === 'true',
    uptime: {
      enabled: env.WATCHLOG_UPTIME === 'on',
      ...(env.WATCHLOG_PROBER_TOKEN ? { proberToken: env.WATCHLOG_PROBER_TOKEN } : {}),
      ...(env.WATCHLOG_PROBER_TOKEN_PREVIOUS
        ? { previousProberToken: env.WATCHLOG_PROBER_TOKEN_PREVIOUS }
        : {}),
      deny: uptimeDeny,
      ...(statusUrl ? { statusUrl } : {}),
      ...(statusRootOrg ? { statusRootOrg: statusRootOrg.toLowerCase() } : {}),
      ...(proberPlace ? { proberPlace } : {}),
      measurementsMax,
    },
    license:
      edition === 'cloud'
        ? {}
        : {
            ...(licenseKey ? { key: licenseKey } : {}),
            ...(licenseFile ? { file: licenseFile } : {}),
          },
    demoCache,
    clientIpHeader: env.WATCHLOG_CLIENT_IP_HEADER,
    clientCountryHeader: env.WATCHLOG_CLIENT_COUNTRY_HEADER,
    trustedProxies,
    cookieSecure,
    rightSizing: { windowHours: rsWindow, minHistoryHours: rsMin },
    egressLearningDays,
    securityLearningDays,
    queryTimeoutMs: demoMode === 'true' ? 10_000 : 15_000,
    seedFile: env.WATCHLOG_SEED_FILE,
    mcpEnabled: mcpEnabled !== 'false',
    mcpOAuthEnabled: mcpEnabled !== 'false' && mcpOAuth !== 'false' && demoMode !== 'true',
    mcpOAuthExemptRanges,
    ...(appsChallenge && demoMode !== 'true' ? { openaiAppsChallenge: appsChallenge } : {}),
    apiTokenLimits: {
      restPerMinute: API_TOKEN_REST_PER_MINUTE,
      mcpCallsPerMinute: API_TOKEN_MCP_CALLS_PER_MINUTE,
    },
    accounts: {
      turnstile: { siteKey: env.TURNSTILE_SITE_KEY, secretKey: env.TURNSTILE_SECRET_KEY },
      github: oauthClient('GITHUB'),
      google: oauthClient('GOOGLE'),
      disposableDomainsFile: env.WATCHLOG_DISPOSABLE_DOMAINS_FILE,
      supportEmail: env.WATCHLOG_SUPPORT_EMAIL ?? 'support@watchlog.io',
      sampleUrl: env.WATCHLOG_SAMPLE_URL ?? 'https://demo.watchlog.io',
    },
    internalApi: env.WATCHLOG_INTERNAL_TOKEN
      ? {
          token: env.WATCHLOG_INTERNAL_TOKEN,
          previousToken: env.WATCHLOG_INTERNAL_TOKEN_PREVIOUS,
          adminToken: env.WATCHLOG_INTERNAL_ADMIN_TOKEN,
          previousAdminToken: env.WATCHLOG_INTERNAL_ADMIN_TOKEN_PREVIOUS,
          ...(staffEmails?.length ? { staffEmails } : {}),
          host: env.WATCHLOG_INTERNAL_HOST ?? env.HOST ?? '127.0.0.1',
          port: internalPort,
        }
      : undefined,
    victoriaMetricsTiers: tier3 && tier30 ? { '3d': tier3, '30d': tier30 } : undefined,
    billingUrl: billingUrl ? new URL(billingUrl).origin : undefined,
    lifecycleFrom: env.WATCHLOG_LIFECYCLE_FROM?.trim() || undefined,
    lifecycleReplyTo: lifecycleReplyTo(
      env.WATCHLOG_LIFECYCLE_FROM?.trim() || undefined,
      env.WATCHLOG_SUPPORT_EMAIL ?? 'support@watchlog.io',
    ),
  };
}

/** A no-reply sender's replies go to the support address; any other sender keeps its own. */
export function lifecycleReplyTo(from: string | undefined, support: string): string | undefined {
  if (!from) return undefined;
  const address = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().replace(/^"|"$/g, '');
  return /^no-?reply@/i.test(address) ? support : from;
}

/** An integer setting within bounds, its default when unset or empty; anything else stops the start. */
/** Two connections that log in as the same role on the same database (Cloud's check). */
function sameRole(a: DbConnection, b: DbConnection): boolean {
  if (a.connectionString !== undefined && a.connectionString === b.connectionString) return true;
  const [x, y] = [endpoint(a), endpoint(b)];
  return x.host === y.host && x.port === y.port && x.user === y.user && x.database === y.database;
}

function boundedInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}: ${raw} (expected an integer from ${min} to ${max})`);
  }
  return n;
}

/**
 * WATCHLOG_STATUS_URL: an http(s) origin with no path, query or credentials, on a host of its
 * own (never the dashboard's), so the status pages share no cookie or origin with the app.
 */
function parseStatusUrl(
  raw: string | undefined,
  publicUrl: string | undefined,
): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`Invalid WATCHLOG_STATUS_URL: ${v} (e.g. https://status.watchlog.io)`);
  }
  if (
    !['http:', 'https:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    (u.pathname !== '/' && u.pathname !== '') ||
    u.search ||
    u.hash
  ) {
    throw new Error(
      `Invalid WATCHLOG_STATUS_URL: ${v} (an origin only, e.g. https://status.watchlog.io)`,
    );
  }
  if (publicUrl) {
    try {
      if (new URL(publicUrl).host === u.host) {
        throw new Error("WATCHLOG_STATUS_URL needs a host of its own, not the dashboard's");
      }
    } catch (err) {
      if ((err as Error).message.startsWith('WATCHLOG_STATUS_URL')) throw err;
    }
  }
  return u.origin;
}

/**
 * Whether Uptime runs here (ADR-290): the demo, through its demo flag; WatchLog Cloud once
 * WATCHLOG_UPTIME=on; never Community or a licensed self-hosted install.
 */
export const uptimeOn = (c: Pick<Config, 'edition' | 'demoMode' | 'uptime'>): boolean =>
  c.demoMode || (c.edition === 'cloud' && c.uptime.enabled);
