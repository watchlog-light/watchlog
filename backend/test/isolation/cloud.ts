// SPDX-License-Identifier: AGPL-3.0-only
// The cross-org isolation suite's world (ADR-182): the backend in Cloud mode, its request
// path connected as watchlog_app under Row-Level Security, and two orgs, each with a
// Kubernetes cluster and a Docker fleet, objects, events, metrics, alerts, channels,
// services, tokens, invites and users. Everything of org A carries the marker `zzalpha`
// (or is one of A's ids); org B's carries `zzbeta`. No agent is needed: the clusters'
// data arrives through the ingest API with each cluster's token, as agents send it.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { sql } from 'kysely';
import type { FastifyInstance, RouteOptions } from 'fastify';
import pg from 'pg';
import { inject } from 'vitest';
import { buildApp } from '../../src/app.js';
import { OrgLimits } from '../../src/plugins/org-limits.js';
import type { Resolver } from '../../src/lib/egress.js';
import { grantAppRole } from '../../src/db/app-role.js';
import { createDb, type Database } from '../../src/db/index.js';
import { withOrg } from '../../src/db/org-context.js';
import { newId } from '../../src/lib/ids.js';
import { randomToken, sha256 } from '../../src/lib/tokens.js';
import { createSession } from '../../src/modules/auth/sessions.js';
import { ensureDefaultRules } from '../../src/modules/alerts/rules.js';
import { ensureAnomalyRule } from '../../src/modules/anomaly/alerts.js';
import { listsSource } from '../../src/modules/security/lists/current.js';
import { answer } from '../../src/modules/security/ours.js';
import { runSecurity } from '../../src/modules/security/task.js';
import { DEFAULT_SYSTEM_NAMESPACES } from '../../src/modules/settings/service.js';
import { SetupState } from '../../src/modules/setup/service.js';
import { TEST_SETUP_CODE, TEST_VM_URL, testConfig } from '../helpers.js';
import { encode, type TestSeries } from '../support/remote-write.js';

export const APP_ROLE = 'watchlog_app';
const APP_PASSWORD = 'watchlog_app_test';

/** A label on every series the suite writes, to delete them afterwards. */
export const RUN = `isolation-${Date.now()}`;

export interface TableRoute {
  /** `METHOD /url`, as the classification names it. */
  key: string;
  /** The route's options, read after every onRoute hook ran (config.cloudOnly etc.). */
  opts: RouteOptions;
}

export interface CloudWorld {
  app: FastifyInstance;
  /** Fastify's route table, as the app registered it (HEAD left out: GET's twin). */
  routes: TableRoute[];
  /** The owner's connection: seeding and checks only. */
  owner: Database;
  /** watchlog_app with the org per checkout, as the backend's request path. */
  appDb: Database;
  ownerUrl: string;
  appUrl: string;
  close(): Promise<void>;
}

/** The test database's URL as watchlog_app. */
export function appUrlOf(ownerUrl: string): string {
  const u = new URL(ownerUrl);
  u.username = APP_ROLE;
  u.password = APP_PASSWORD;
  return u.toString();
}

/**
 * Creates watchlog_app once (the Cloud kit's documented step; roles are per server) and
 * grants it the tables as `migrate` does in Cloud.
 */
export async function ensureAppRole(ownerUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
  } finally {
    await client.end();
  }
  await grantAppRole({ connectionString: ownerUrl }, APP_ROLE);
}

/**
 * Cloud's egress policy (ADR-181) resolves channel hosts: the suite never asks real DNS.
 * Every name is a public address, except names under `.internal.test` (10.0.0.1).
 */
export const testResolver: Resolver = async (host) =>
  host.endsWith('.internal.test')
    ? [{ address: '10.0.0.1', family: 4 }]
    : [{ address: '93.184.215.14', family: 4 }];

export async function cloudWorld(opts: { resolve?: Resolver } = {}): Promise<CloudWorld> {
  const ownerUrl = inject('databaseUrl');
  await ensureAppRole(ownerUrl);
  const appUrl = appUrlOf(ownerUrl);
  const owner = createDb(ownerUrl);
  const appDb = createDb(appUrl, { orgScoped: true });
  await sql`TRUNCATE orgs, users, memberships, sessions, clusters, cluster_tokens, retired_cluster_tokens, agent_instances, objects, alert_worker_heartbeats, alerting_periods, secret_key_check, server_settings CASCADE`.execute(
    owner,
  );
  const setup = new SetupState(() => TEST_SETUP_CODE);
  await setup.initialize(owner, {}, { info: () => {}, warn: () => {} });
  const routes: TableRoute[] = [];
  const app = await buildApp(
    testConfig({
      edition: 'cloud',
      database: { connectionString: appUrl },
      databaseSystem: { connectionString: ownerUrl },
      // As in production: OAuth tokens are bound to this address's /mcp (ADR-274), whatever
      // address the suite's MCP client connects to.
      publicUrl: ISOLATION_PUBLIC_URL,
      // What Cloud's proxy says of who asks (its compose file).
      clientIpHeader: 'X-Real-IP',
      clientCountryHeader: 'CF-IPCountry',
      // The public status pages (ADR-290) on their own host, so their routes are walked too.
      uptime: { enabled: true, deny: [], statusUrl: ISOLATION_STATUS_URL },
    }),
    {
      db: appDb,
      systemDb: owner,
      setup,
      // Turnstile is off (no secret) and the breached-password check is skipped: the suite
      // never reaches an outside service.
      fetch: offlineFetch,
      resolve: opts.resolve ?? testResolver,
      // The sweeps call every route as one org within seconds: far above a person's pace.
      orgLimits: new OrgLimits({ ratePerSec: 100_000, burst: 100_000 }),
      onRoute: (r) => {
        for (const m of [r.method].flat()) {
          if (m !== 'HEAD') routes.push({ key: `${m} ${r.url}`, opts: r });
        }
      },
    },
  );
  await app.ready();
  return {
    app,
    routes,
    owner,
    appDb,
    ownerUrl,
    appUrl,
    async close() {
      await fetch(
        `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
        { method: 'POST' },
      ).catch(() => undefined);
      await app.close();
      await appDb.destroy();
      await owner.destroy();
    },
  };
}

// ------------------------------------------------------------------------------- seeding

const fixtureObjects = readFileSync(
  new URL('../fixtures/kind-objects.json', import.meta.url),
  'utf8',
);
const fixtureEvents = readFileSync(
  new URL('../fixtures/kind-events.json', import.meta.url),
  'utf8',
);

/** The kind fixture with every uid replaced, so each org's objects have their own uids. */
function remapUids(text: string, map: Map<string, string>): string {
  return text.replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
    (uid) => map.get(uid) ?? (map.set(uid, newId()), map.get(uid)!),
  );
}

/** A `fetch` that never reaches the network (Cloud's outbound checks fail closed or skip). */
export const offlineFetch: typeof fetch = async () => {
  throw new Error('offline in tests');
};

export interface SeededOrg {
  label: 'zzalpha' | 'zzbeta';
  orgId: string;
  ownerId: string;
  /** An Admin and a Viewer of the org (the review's SR-24: B is not always the Owner). */
  adminId: string;
  viewerId: string;
  /** A fresh session of the org's Owner (signing out in the sweep ends earlier ones). */
  session(): Promise<string>;
  /** A fresh session of another of the org's users (its Admin or Viewer). */
  sessionOf(userId: string): Promise<string>;
  /** One more session of the Owner, kept: its id (Cloud's session routes) and token. */
  kept: { id: string; token: string };
  k8s: { id: string; token: string; tokenId: string };
  docker: { id: string; token: string };
  node: string;
  pod: { namespace: string; name: string };
  host: string;
  container: string;
  ruleId: string;
  alertId: string;
  /** An "Unusual for this hour" alert on the Kubernetes period (ADR-200). */
  anomalyAlertId: string;
  channelId: string;
  silenceId: string;
  serviceId: string;
  probeId: string;
  ignoreId: string;
  /** The org's expected destinations (ADR-186): Kubernetes, then Docker. */
  expectedIds: [string, string];
  apiToken: { id: string; value: string };
  /** An app connected by its Owner through OAuth (ADR-274): the grant and its access token. */
  oauth: { grantId: string; access: string };
  /** Your metrics (1.0.0): a write-only token and a panel-added endpoint on the Kubernetes cluster. */
  own: {
    tokenId: string;
    token: string;
    sourceId: string;
    metricId: string;
    pinId: string;
    dashboardId: string;
  };
  inviteId: string;
  /** Strings and ids that only this org's data contains. */
  markers: string[];
  /** The org's certificate and scheduled job on its Kubernetes cluster (0.10). */
  certId: string;
  jobId: string;
  /** Uptime (ADR-290): a Cloud monitor with one past incident. */
  monitorId: string;
}

export const ISOLATION_PUBLIC_URL = 'https://cloud.isolation.test';
/** The status host of the suite's Cloud (ADR-290): the public status pages. */
export const ISOLATION_STATUS_URL = 'https://status.isolation.test';

/**
 * An app connected the way Claude connects one (ADR-274): it registers, the Owner allows it
 * for the org, and it trades the code for tokens.
 */
async function connectApp(app: FastifyInstance, cookie: string, orgId: string, label: string) {
  const redirect = `https://${label}.example.org/callback`;
  const reg = await app.inject({
    method: 'POST',
    url: '/oauth/register',
    payload: {
      client_name: `${label} assistant`,
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
    },
  });
  if (reg.statusCode !== 201) throw new Error(`oauth register: ${reg.statusCode} ${reg.body}`);
  const clientId = reg.json().client_id as string;
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: 'read',
    state: label,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${ISOLATION_PUBLIC_URL}/mcp`,
  };
  const allowed = await app.inject({
    method: 'POST',
    url: '/api/v1/oauth/authorize',
    cookies: { wl_session: cookie },
    payload: { params, decision: 'allow', orgId },
  });
  if (allowed.statusCode !== 200)
    throw new Error(`oauth allow: ${allowed.statusCode} ${allowed.body}`);
  const code = new URL(allowed.json().redirectTo).searchParams.get('code')!;
  const tokens = await app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      client_id: clientId,
      code_verifier: verifier,
    }).toString(),
  });
  if (tokens.statusCode !== 200)
    throw new Error(`oauth token: ${tokens.statusCode} ${tokens.body}`);
  const grants = await app.inject({
    method: 'GET',
    url: '/api/v1/oauth/grants',
    cookies: { wl_session: cookie },
  });
  const grant = (grants.json().apps as { id: string; orgId: string }[]).find(
    (g) => g.orgId === orgId,
  );
  if (!grant) throw new Error(`oauth grants: ${grants.body}`);
  return { grantId: grant.id, access: tokens.json().access_token as string };
}

async function ingest(
  app: FastifyInstance,
  token: string,
  path: string,
  body: object,
  agent = 'cluster-agent',
) {
  const r = await app.inject({
    method: 'POST',
    url: `/ingest/v1/${path}`,
    headers: {
      authorization: `Bearer ${token}`,
      'x-watchlog-agent': agent,
      'content-type': 'application/json',
      'content-encoding': 'gzip',
    },
    payload: gzipSync(JSON.stringify(body)),
  });
  if (r.statusCode !== 204) throw new Error(`ingest ${path}: ${r.statusCode} ${r.body}`);
}

/** Samples written through the ingest API with the cluster's token. */
export async function writeSeries(
  app: FastifyInstance,
  token: string,
  series: TestSeries[],
  agent = 'cluster-agent',
) {
  const r = await app.inject({
    method: 'POST',
    url: '/ingest/v1/write',
    headers: {
      authorization: `Bearer ${token}`,
      'x-watchlog-agent': agent,
      'content-type': 'application/x-protobuf',
      'content-encoding': 'snappy',
    },
    payload: encode(series.map((s) => ({ ...s, labels: { ...s.labels, run: RUN } }))),
  });
  return r;
}

/**
 * One org, seeded the way it would be in Cloud: its Owner signs up (rows), and everything
 * else goes through the API and ingest under watchlog_app, except a few rows only the alert
 * worker or a collector writes, inserted as the owner.
 */
export async function seedOrg(w: CloudWorld, label: 'zzalpha' | 'zzbeta'): Promise<SeededOrg> {
  const { app, owner } = w;
  const orgId = newId();
  const ownerId = newId();
  const adminId = newId();
  const viewerId = newId();
  await owner
    .insertInto('orgs')
    .values({ id: orgId, name: `${label} Org`, slug: `${label}-org`, plan: 'free' })
    .execute();
  await owner
    .insertInto('users')
    .values([
      {
        id: ownerId,
        email: `owner@${label}.test`,
        name: `${label} Owner`,
        password_hash: 'x',
        email_verified_at: new Date(),
      },
      {
        id: adminId,
        email: `admin@${label}.test`,
        name: `${label} Admin`,
        password_hash: 'x',
        email_verified_at: new Date(),
      },
      {
        id: viewerId,
        email: `viewer@${label}.test`,
        name: `${label} Viewer`,
        password_hash: 'x',
        email_verified_at: new Date(),
      },
    ])
    .execute();
  await owner
    .insertInto('memberships')
    .values([
      { id: newId(), org_id: orgId, user_id: ownerId, role: 'owner' },
      { id: newId(), org_id: orgId, user_id: adminId, role: 'admin' },
      { id: newId(), org_id: orgId, user_id: viewerId, role: 'viewer' },
    ])
    .execute();
  // Pro, set by staff (ADR-177): each org has a cluster and a fleet, over Free's one, and
  // What changed (`pro_features`, ADR-195).
  await owner
    .insertInto('entitlements')
    .values({
      org_id: orgId,
      plan: 'pro',
      source: 'staff',
      users: 10,
      retention_days: 30,
      pro_features: true,
    })
    .execute();
  const session = async () => (await createSession(owner, ownerId)).token;
  const sessionOf = async (userId: string) => (await createSession(owner, userId)).token;
  const keptToken = (await createSession(owner, ownerId)).token;
  const kept = {
    token: keptToken,
    id: (
      await owner
        .selectFrom('sessions')
        .select('id')
        .where('token_hash', '=', sha256(keptToken))
        .executeTakeFirstOrThrow()
    ).id,
  };
  const cookie = await session();
  const api = async (method: string, url: string, payload?: object) => {
    const r = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
    if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body}`);
    return r.json();
  };

  // A Kubernetes cluster: the kind fixture (B's with its own uids), events and metrics.
  const k8sRes = await api('POST', '/clusters', { name: `${label}-k8s`, kind: 'kubernetes' });
  const k8s = {
    id: k8sRes.cluster.id as string,
    token: k8sRes.token.value as string,
    tokenId: k8sRes.token.id as string,
  };
  const uids = new Map<string, string>();
  const objects = JSON.parse(
    label === 'zzalpha' ? fixtureObjects : remapUids(fixtureObjects, uids),
  ) as { kind: string; uid: string; name: string; namespace: string; node: string }[];
  const events = (
    JSON.parse(label === 'zzalpha' ? fixtureEvents : remapUids(fixtureEvents, uids)) as {
      first_ts: string;
      last_ts: string;
    }[]
  ).map((e) => {
    const shift = Date.now() - Date.parse(e.last_ts) - 60_000;
    return {
      ...e,
      first_ts: new Date(Date.parse(e.first_ts) + shift).toISOString(),
      last_ts: new Date(Date.now() - 60_000).toISOString(),
    };
  });
  await ingest(app, k8s.token, 'objects', {
    source: 'kubernetes',
    kind: 'snapshot',
    snapshot_id: 's1',
    objects,
    final: true,
    kinds: [...new Set(objects.map((o) => o.kind))],
  });
  await ingest(app, k8s.token, 'events', { events });
  // Certificates and scheduled jobs (0.10): one of each, named after the org.
  const certId = label === 'zzalpha' ? 'a1a1a1a1a1a1a1a1' : 'b2b2b2b2b2b2b2b2';
  const jobId = label === 'zzalpha' ? 'a3a3a3a3a3a3a3a3' : 'b4b4b4b4b4b4b4b4';
  const nowS = Math.floor(Date.now() / 1000);
  await ingest(app, k8s.token, 'objects', {
    source: 'inventory',
    node: '',
    certificates: [
      {
        id: certId,
        names: [`${label}.example.test`],
        subject: `${label}.example.test`,
        issuer: 'WL Test CA',
        serial: '10',
        notBefore: nowS - 86_400,
        notAfter: nowS + 20 * 86_400,
        fingerprint: (label === 'zzalpha' ? 'a' : 'b').repeat(64),
        keyType: 'ECDSA',
        keyBits: 256,
        chain: 'private',
        endpoints: [
          {
            kind: 'Ingress',
            workload: `${label}/web`,
            port: 443,
            proto: 'tls',
            sni: `${label}.example.test`,
            fingerprint: (label === 'zzalpha' ? 'a' : 'b').repeat(64),
            notAfter: nowS + 20 * 86_400,
          },
        ],
      },
    ],
    certificateCoverage: { ports: 1, tlsPorts: 1, at: nowS },
    jobs: [
      {
        id: jobId,
        kind: 'cronjob',
        name: `${label}/nightly`,
        schedule: '0 3 * * *',
        source: 'CronJob',
        enabled: true,
        runs: [{ start: nowS - 3600, end: nowS - 3540, code: 1, result: 'failed' }],
        state: 'failed',
        failedStreak: 1,
        missedRuns: 0,
      },
    ],
  });
  const pod = objects.find((o) => o.kind === 'Pod' && o.namespace === 'wl-test')!;
  const node = objects.find((o) => o.kind === 'Node')!.name;
  const now = Date.now();
  const series: TestSeries[] = [];
  for (let i = 10; i >= 0; i--) {
    const t = now - i * 15_000;
    series.push(
      {
        labels: {
          __name__: 'watchlog_container_cpu_seconds_total',
          namespace: 'wl-test',
          pod: `${label}-pod`,
          container: `${label}-app`,
          node,
        },
        value: 100 + i,
        timestampMs: t,
      },
      {
        labels: {
          __name__: 'watchlog_node_cpu_seconds_total',
          node: `${label}-node`,
          mode: 'user',
        },
        value: 50 + i,
        timestampMs: t,
      },
    );
  }
  const wr = await writeSeries(app, k8s.token, series);
  if (wr.statusCode !== 204) throw new Error(`write: ${wr.statusCode} ${wr.body}`);

  // A Docker fleet: one host, one container.
  const dRes = await api('POST', '/clusters', { name: `${label}-fleet`, kind: 'server' });
  const docker = { id: dRes.cluster.id as string, token: dRes.token.value as string };
  const host = `${label}-host`;
  const container = `${label}-web`;
  await app.inject({
    method: 'POST',
    url: '/ingest/v1/heartbeat',
    headers: { authorization: `Bearer ${docker.token}`, 'x-watchlog-agent': host },
    payload: { agent_version: 'dev', mode: 'docker', node: host, capabilities: {}, series: 10 },
  });
  await ingest(
    app,
    docker.token,
    'objects',
    {
      kind: 'snapshot',
      source: 'docker',
      node: host,
      inventory: {
        host: {
          docker_version: '29.9.2',
          api_version: '1.56',
          os: 'linux',
          arch: 'arm64',
          kernel_version: '6.8',
        },
        containers: [
          {
            id: (label === 'zzalpha' ? 'a' : 'b').repeat(64),
            name: container,
            image: `${label}/web:1`,
            state: 'running',
            status: 'Up 5 minutes',
            restart_count: 0,
            exit_code: 0,
            oom_killed: false,
            created_at: 1793400000,
            compose_project: `${label}-shop`,
            compose_service: 'web',
          },
        ],
      },
    },
    host,
  );
  // Uptime's Served by (ADR-290): what the host's Traefik and nginx route its shop to.
  await ingest(
    app,
    docker.token,
    'objects',
    {
      source: 'inventory',
      node: host,
      routes: [
        {
          host: `shop.${label}.example.org`,
          kind: 'container',
          name: container,
          source: 'traefik',
        },
        {
          host: `shop.${label}.example.org`,
          kind: 'unit',
          name: `${label}-orders.service`,
          source: 'nginx',
        },
      ],
    },
    host,
  );
  // The fleet's own events (0.9.2): a process group's failed exit and a service's failure.
  await ingest(
    app,
    docker.token,
    'events',
    {
      events: [
        ['Process', `${label}-worker`, 'FailedExit', `${label} exited with code 1`],
        ['Service', `${label}-orders.service`, 'Failed', `${label} failed (exit-code)`],
      ].map(([kind, name, reason, message]) => ({
        uid: `sv-${label}-${reason}`,
        host,
        involved: { kind, name },
        type: 'Warning',
        reason,
        message,
        count: 2,
        first_ts: new Date(now - 600_000).toISOString(),
        last_ts: new Date(now - 60_000).toISOString(),
        reporting_controller: 'watchlog-agent',
      })),
    },
    host,
  );
  await writeSeries(
    app,
    docker.token,
    [0, 1, 2].map((i) => ({
      labels: {
        __name__: 'watchlog_container_cpu_seconds_total',
        host,
        container,
        compose_project: `${label}-shop`,
      },
      value: 10 + i,
      timestampMs: now - (2 - i) * 15_000,
    })),
    host,
  );
  await fetch(`${TEST_VM_URL}/internal/force_flush`);

  // Alerting: the default rules (as the worker makes them, inside withOrg under RLS), one
  // renamed with the marker, a firing alert, a webhook channel, a notification, a silence.
  await withOrg(orgId, () => ensureDefaultRules(w.appDb, orgId));
  const rule = await owner
    .selectFrom('alert_rules')
    .select('id')
    .where('org_id', '=', orgId)
    .where('rule_key', '=', 'k8s.pod.crashloop')
    .executeTakeFirstOrThrow();
  await owner
    .updateTable('alert_rules')
    .set({ name: `${label} crash rule` })
    .where('id', '=', rule.id)
    .execute();
  const alertId = newId();
  await owner
    .insertInto('alert_states')
    .values({
      id: alertId,
      org_id: orgId,
      rule_id: rule.id,
      cluster_id: k8s.id,
      fingerprint: `${label}-fp`,
      state: 'firing',
      severity: 'critical',
      labels: JSON.stringify({
        namespace: pod.namespace,
        pod: pod.name,
        workload: `${label}-workload`,
      }),
      details: JSON.stringify({ reason: `${label} reason` }),
      started_at: new Date(now - 600_000),
      fired_at: new Date(now - 540_000),
    })
    .execute();
  const channel = await api('POST', '/alert-channels', {
    type: 'webhook',
    name: `${label}-hook`,
    settings: { url: `https://${label}.example.com/hook` },
  });
  const channelId = (channel.channel?.id ?? channel.id) as string;
  await owner
    .insertInto('notifications')
    .values({
      id: newId(),
      org_id: orgId,
      channel_id: channelId,
      cluster_id: k8s.id,
      rule_id: rule.id,
      dedupe_key: `${label}-dedupe`,
      kind: 'firing',
      status: 'sent',
      payload: JSON.stringify({ title: `${label} notification` }),
      sent_at: new Date(),
    })
    .execute();
  const silenceId = newId();
  await owner
    .insertInto('silences')
    .values({
      id: silenceId,
      org_id: orgId,
      matchers: JSON.stringify({ workload: `${label}-workload` }),
      comment: `${label} silence`,
      starts_at: new Date(now - 60_000),
      ends_at: new Date(now + 3_600_000),
      created_by: ownerId,
    })
    .execute();

  // A monitored service, a probe and a discovery ignore (a collector and the wizard write
  // these), an API token and an invite through the API.
  const serviceId = newId();
  await owner
    .insertInto('integrations')
    .values({
      id: serviceId,
      org_id: orgId,
      cluster_id: docker.id,
      type: 'redis',
      name: `${label}-redis`,
      collector_host: host,
      target: JSON.stringify({
        kind: 'compose',
        host,
        compose_project: `${label}-shop`,
        compose_service: 'redis',
        port: 6379,
      }),
    })
    .execute();
  const probeId = newId();
  await owner
    .insertInto('integration_probes')
    .values({
      id: probeId,
      org_id: orgId,
      cluster_id: docker.id,
      integration_id: serviceId,
      method: 'none',
      target: JSON.stringify({
        kind: 'compose',
        host,
        compose_project: `${label}-shop`,
        compose_service: 'redis',
        port: 6379,
      }),
      type: 'redis',
      expires_at: new Date(now + 600_000),
    })
    .execute();
  const ignoreId = newId();
  await owner
    .insertInto('discovery_ignores')
    .values({
      id: ignoreId,
      org_id: orgId,
      cluster_id: k8s.id,
      service_key: `${label}-ignored`,
      label: `${label} ignored`,
    })
    .execute();
  // Egress watch's inventory and an expectation (ADR-192), for both platforms.
  const expectedIds: string[] = [];
  const k8sSource = { namespace: 'shop', workload_kind: 'Deployment', workload: `${label}-orders` };
  const dockerSource = { compose_project: `${label}-shop`, compose_service: 'api' };
  for (const [clusterId, source] of [
    [k8s.id, k8sSource],
    [docker.id, dockerSource],
  ] as const) {
    await owner
      .insertInto('egress_destinations')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        source: JSON.stringify(source),
        destination: `api.${label}.example.org`,
        dst_kind: 'external',
        port: 443,
        destination_class: 'name',
        first_seen: new Date(now - 3_600_000),
        last_seen: new Date(now),
      })
      .execute();
    await owner
      .insertInto('egress_sources')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        source: JSON.stringify(source),
        first_seen: new Date(now - 3_600_000),
        last_seen: new Date(now),
      })
      .execute();
    const expected = await owner
      .insertInto('egress_expected')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        pattern: `*.${label}.example.org`,
        created_by: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    expectedIds.push(expected.id);
  }
  // What changed (ADR-198, v0.8 slice 2): the learning row, a baseline and an unusual period
  // for each platform, so every RLS check reads rows of both orgs.
  await owner
    .insertInto('anomaly_orgs')
    .values({
      org_id: orgId,
      learning_since: new Date(now - 8 * 86_400_000),
      entitled_at: new Date(now),
    })
    .execute();
  const periodIds: string[] = [];
  for (const [clusterId, metric, subject] of [
    [k8s.id, 'workload.cpu.usage', k8sSource],
    [docker.id, 'container.memory.working_set', { host, container: `${label}-api-1` }],
  ] as const) {
    const seriesHash = sha256(`${label}:${metric}`);
    await owner
      .insertInto('anomaly_baselines')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        series_hash: seriesHash,
        metric,
        subject: JSON.stringify(subject),
        medians: Array(168).fill(1),
        mads: Array(168).fill(0.1),
        minutes: Array(168).fill(120),
        first_seen: new Date(now - 8 * 86_400_000),
        last_seen: new Date(now),
      })
      .execute();
    // The learning row the page reads, and the Owner's "email me when it's ready" (ADR-216).
    await owner
      .insertInto('anomaly_learning')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        hours: Array(168).fill(1),
        series: 1,
        first_seen: new Date(now - 8 * 86_400_000),
        breakdown: JSON.stringify({ workloads: 1 }),
        updated_at: new Date(now),
      })
      .execute();
    await owner
      .insertInto('anomaly_ready_emails')
      .values({ org_id: orgId, cluster_id: clusterId, user_id: ownerId })
      .execute();
    await owner
      .insertInto('anomaly_periods')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        series_hash: seriesHash,
        metric,
        subject: JSON.stringify(subject),
        started_at: new Date(now - 1_800_000),
        bucket: 0,
        median: 1,
        usual_low: 0.7,
        usual_high: 1.3,
        peak_score: 9,
        peak_value: 2,
        peak_at: new Date(now - 1_200_000),
        last_value: 1.8,
        last_at: new Date(now - 60_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
      .then((r) => periodIds.push(r.id));
  }
  // The anomaly rule (Pro, ADR-200) and its alert on the Kubernetes period.
  await withOrg(orgId, () => ensureAnomalyRule(w.appDb, orgId, true));
  const anomalyRule = await owner
    .selectFrom('alert_rules')
    .select('id')
    .where('org_id', '=', orgId)
    .where('rule_key', '=', 'anomaly.unusual')
    .executeTakeFirstOrThrow();
  const anomalyAlertId = newId();
  await owner
    .insertInto('alert_states')
    .values({
      id: anomalyAlertId,
      org_id: orgId,
      rule_id: anomalyRule.id,
      cluster_id: k8s.id,
      fingerprint: `anomaly:${label}`,
      state: 'firing',
      severity: 'warning',
      labels: JSON.stringify({ ...k8sSource, metric: 'workload.cpu.usage' }),
      details: JSON.stringify({ period: periodIds[0], key: 'workload.cpu.usage' }),
      started_at: new Date(now - 1_800_000),
      fired_at: new Date(now - 1_800_000),
    })
    .execute();
  // A running pod of the Kubernetes source, so the policy suggestion (ADR-190) has a selector.
  await owner
    .insertInto('objects')
    .values({
      id: newId(),
      org_id: orgId,
      cluster_id: k8s.id,
      source: 'kubernetes',
      kind: 'Pod',
      namespace: 'shop',
      name: `${label}-orders-1`,
      uid: newId(),
      spec_summary: JSON.stringify({
        workload: { kind: 'Deployment', name: `${label}-orders` },
        labels: { app: `${label}-orders` },
      }),
      status_summary: JSON.stringify({ phase: 'Running' }),
    })
    .execute();
  const token = await api('POST', '/api-tokens', { name: `${label}-token` });
  const oauth = await connectApp(app, cookie, orgId, label);
  const ownToken = await api('POST', `/clusters/${k8s.id}/own-metrics/tokens`, {
    name: `${label}-metrics`,
  });
  const ownSource = await api('POST', `/clusters/${k8s.id}/own-metrics/sources`, {
    namespace: pod.namespace,
    workloadKind: 'Deployment',
    workload: `${label}-own`,
    port: 9100,
  });
  // One pushed metric of its own, tied to a Deployment of the fixture and pinned to its page.
  const pushed = await app.inject({
    method: 'POST',
    url: '/ingest/v1/metrics',
    headers: { authorization: `Bearer ${ownToken.value as string}` },
    payload: { name: `${label}_orders_total`, value: 3, workload: 'kube-system/coredns' },
  });
  if (pushed.statusCode !== 200) throw new Error(`own-metrics push: ${pushed.body}`);
  const ownMetric = (await api('GET', `/clusters/${k8s.id}/own-metrics/metrics`)).metrics[0] as {
    id: string;
  };
  const ownPin = await api('POST', `/clusters/${k8s.id}/own-metrics/pins`, {
    metricId: ownMetric.id,
    owner: {
      kind: 'workload',
      namespace: 'kube-system',
      workloadKind: 'Deployment',
      name: 'coredns',
    },
  });
  const ownDashboard = await api('POST', '/own-dashboards', { name: `${label} shop` });
  await api('PUT', `/own-dashboards/${ownDashboard.id as string}`, {
    widgets: [
      {
        id: 'w1',
        clusterId: k8s.id,
        metric: `${label}_orders_total`,
        title: `${label} orders`,
        shape: 'line',
        by: null,
        w: 6,
      },
    ],
  });
  const invite = await api('POST', '/users/invites', {
    email: `invitee@${label}.test`,
    role: 'viewer',
  });
  const inviteId = (invite.invite?.id ?? invite.id) as string;

  // Uptime (ADR-290): a Cloud monitor of the org's shop, down once an hour ago.
  const monitorId = newId();
  await owner
    .insertInto('uptime_monitors')
    .values({
      id: monitorId,
      org_id: orgId,
      name: `${label}-storefront`,
      kind: 'http',
      target: `https://shop.${label}.example.org/`,
      host: `shop.${label}.example.org`,
      interval_s: 300,
      checker: 'cloud',
      state: 'up',
    })
    .execute();
  await owner
    .insertInto('uptime_incidents')
    .values({
      id: newId(),
      org_id: orgId,
      monitor_id: monitorId,
      kind: 'down',
      started_at: new Date(now - 3_600_000),
      ended_at: new Date(now - 3_000_000),
      error_kind: 'status',
      error: `${label}-error 503`,
    })
    .execute();
  // Its public status page, showing that monitor under a public name.
  await owner
    .insertInto('status_pages')
    .values({ org_id: orgId, slug: `${label}-status`, name: `${label} public`, enabled: true })
    .execute();
  await owner
    .insertInto('status_page_monitors')
    .values({ org_id: orgId, monitor_id: monitorId, public_name: `${label}-shop`, position: 0 })
    .execute();

  await seedSecurity(w, { label, orgId, ownerId, k8s, docker, node, host, container });

  const markers = [
    label,
    orgId,
    monitorId,
    k8s.id,
    docker.id,
    ruleId(rule.id),
    alertId,
    channelId,
    serviceId,
    certId,
    jobId,
  ];
  if (label === 'zzalpha')
    markers.push(...objects.filter((o) => o.kind === 'Pod').map((o) => o.uid));
  return {
    label,
    orgId,
    ownerId,
    adminId,
    viewerId,
    session,
    sessionOf,
    kept,
    k8s,
    docker,
    node,
    pod: { namespace: pod.namespace, name: pod.name },
    host,
    container,
    ruleId: rule.id,
    alertId,
    anomalyAlertId,
    channelId,
    silenceId,
    serviceId,
    probeId,
    ignoreId,
    expectedIds: expectedIds as [string, string],
    apiToken: { id: token.token.id as string, value: token.value as string },
    oauth,
    own: {
      tokenId: ownToken.id as string,
      token: ownToken.value as string,
      sourceId: ownSource.id as string,
      metricId: ownMetric.id,
      pinId: ownPin.id as string,
      dashboardId: ownDashboard.id as string,
    },
    inviteId,
    markers,
    certId,
    jobId,
    monitorId,
  };
}

const ruleId = (id: string) => id;

/**
 * Security (SPEC §4.20): what a server's, a node's and a cluster's agent report, judged by the
 * worker as watchlog_app under Row-Level Security, so every table of it holds rows of the org.
 * The learning is over for both clusters, so a new port is a finding too.
 */
async function seedSecurity(
  w: CloudWorld,
  o: Pick<
    SeededOrg,
    'label' | 'orgId' | 'ownerId' | 'k8s' | 'docker' | 'node' | 'host' | 'container'
  >,
) {
  const parts =
    'ports visits ssh firewall containers os kernel packages kubelet roots logins users admins keys cron units preload modules files sshd sudoers log guards dns programs reads wipes escapes pools tor hidden';
  const looked = Object.fromEntries(parts.split(' ').map((p) => [p, 'ok']));
  const report = (node: string, ports: object[], more: object = {}) => ({
    source: 'security',
    node,
    v: 3,
    looked,
    public: 'card',
    ports,
    logins: [],
    changes: {},
    ...more,
  });
  const unix = Math.floor(Date.now() / 1000);
  /** Somebody of the org got in from a new network, and there is a new account. */
  const people = (node: string) => ({
    logins: [
      { user: `${o.label}-ana`, addr: '203.0.113.9', way: 'password', first: unix, last: unix },
    ],
    changes: {
      users: [
        {
          id: sha256(`${node}-eva`).toString('hex').slice(0, 16),
          name: `${o.label}-eva`,
          since: unix,
        },
      ],
    },
  });
  /** Somebody mines coins there: one incident for the fleet, one for the cluster. */
  const miner = (where: object) => ({
    programs: [
      {
        path: `/tmp/.${o.label}`,
        is: ['temp', 'dot'],
        where,
        since: unix - 900,
        cpu: 97,
        hot: true,
        to: [
          {
            addr: '198.51.100.7',
            port: 3333,
            name: 'pool.example',
            what: 'pool',
            open: true,
            at: unix - 800,
          },
        ],
      },
    ],
  });
  const tries = (node: string) => ({
    source: 'security-tries',
    node,
    v: 1,
    looked: 'ok',
    hour: Math.floor(unix / 3600) * 3600,
    hours: [...Array<number>(23).fill(0), 31],
    who: [{ addr: '203.0.113.77', n: 31, last: unix, names: ['root'] }],
    others: 0,
  });
  const port = (n: number, over: object = {}) => ({
    port: n,
    bound: 'all',
    kind: 'redis',
    login: 'none',
    by: { kind: 'container', name: o.container },
    inside: 6379,
    ...over,
  });
  const containers = [
    { name: o.container, project: `${o.label}-shop`, image: `${o.label}/web:1`, privileged: true },
  ];
  const deps = {
    db: w.appDb,
    lists: listsSource(w.appDb),
    namespaces: async () => ({ system: DEFAULT_SYSTEM_NAMESPACES, watchlog: true }),
    learningDays: 0,
    orgs: async () => [o.orgId],
    log: {
      warn: (e: object, m: string) => {
        throw new Error(`${m} ${JSON.stringify(e)}`);
      },
    },
  };
  await ingest(
    w.app,
    o.docker.token,
    'objects',
    report(o.host, [port(6379)], { containers }),
    o.host,
  );
  for (const [node, mode] of [
    [o.node, 'node'],
    ['cluster-agent', 'cluster'],
  ] as const)
    await w.app.inject({
      method: 'POST',
      url: '/ingest/v1/heartbeat',
      headers: { authorization: `Bearer ${o.k8s.token}`, 'x-watchlog-agent': node },
      payload: { agent_version: 'dev', mode, node, capabilities: {}, series: 1 },
    });
  await ingest(w.app, o.k8s.token, 'objects', report(o.node, []), o.node);
  await ingest(w.app, o.docker.token, 'objects', tries(o.host), o.host);
  await ingest(w.app, o.k8s.token, 'objects', tries(o.node), o.node);
  await ingest(w.app, o.k8s.token, 'objects', {
    source: 'security-cluster',
    v: 2,
    looked: { workloads: 'ok', doors: 'ok', admins: 'ok', cronjobs: 'ok' },
    cronJobs: [],
    workloads: [
      { namespace: `${o.label}-shop`, kind: 'Deployment', name: 'web', privileged: ['web'] },
    ],
    doors: [],
    admins: [],
  });
  await runSecurity(deps, Date.now() + 1000);
  // What is there in the first ten minutes counts as known. That look was 11 minutes ago, and
  // a port opens.
  const before = sql<Date>`now() - interval '11 minutes'`;
  await w.owner
    .updateTable('security_state')
    .set({
      started_at: before,
      looked_at: before,
      logins_at: before,
      changes_at: before,
      programs_at: before,
    })
    .where('org_id', '=', o.orgId)
    .execute();
  await w.owner
    .updateTable('security_reports')
    .set({ first_at: before, logins_at: before, changes_at: before, programs_at: before })
    .where('org_id', '=', o.orgId)
    .execute();
  await ingest(
    w.app,
    o.docker.token,
    'objects',
    report(o.host, [port(6379), port(8443, { kind: undefined, login: undefined, inside: 443 })], {
      containers,
      ...people(o.host),
      ...miner({ kind: 'container', name: o.container }),
    }),
    o.host,
  );
  await ingest(
    w.app,
    o.k8s.token,
    'objects',
    report(o.node, [], {
      ...people(o.node),
      ...miner({
        kind: 'pod',
        namespace: `${o.label}-shop`,
        pod: `${o.label}-web-7d9f`,
        container: 'web',
      }),
    }),
    o.node,
  );
  await runSecurity(deps, Date.now() + 2000);
  // The owner says the new account is theirs, on both.
  await withOrg(o.orgId, async () => {
    for (const [id, kind] of [
      [o.docker.id, 'server'],
      [o.k8s.id, 'kubernetes'],
    ] as const) {
      const { id: finding } = await w.appDb
        .selectFrom('security_findings')
        .select('id')
        .where('cluster_id', '=', id)
        .where('code', '=', 'user_new')
        .executeTakeFirstOrThrow();
      await answer(
        deps,
        { id, org_id: o.orgId, kind },
        { findings: [finding], how: 'ours', by: o.ownerId },
        new Date(Date.now() + 3000),
      );
    }
  });
}

/** A random value shaped like a link token, which matches nothing. */
export const unknownLinkToken = () => randomToken();
export const hashOf = (v: string) => sha256(v);
