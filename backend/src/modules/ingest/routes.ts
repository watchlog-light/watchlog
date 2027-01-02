// SPDX-License-Identifier: AGPL-3.0-only
// Agent ingest API (SPEC §8.2): token auth, limits, server-side cluster_id (ADR-025/026/027).
import { agentOf, type AgentDays } from './agent-days.js';
import { registerProcessRulesIngest } from '../servers/rules.js';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createGunzip } from 'node:zlib';
import { bindOrg } from '../../db/org-context.js';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import { isMetricToken } from '../own-metrics/tokens.js';
import {
  ownRemoteWrite,
  PUSH_NEEDS_TOKEN,
  PUSH_TOO_LARGE,
  registerOwnMetricsIngest,
  type OwnIngestDeps,
} from '../own-metrics/ingest.js';
import { OWN_PUSH_BYTES } from '../entitlements/own-metrics.js';
import { authorisedScope, VictoriaError, type VictoriaClient } from '../../lib/victoria.js';
import type { TokenOwner } from '../clusters/tokens.js';
import { ProblemSchema } from '../auth/schemas.js';
import { registerIntegrationIngest } from '../integrations/ingest.js';
import { LogBroker } from '../logs/broker.js';
import { registerLogsIngest } from '../logs/ingest.js';
import { ConfigNotifier } from '../integrations/notifier.js';
import { healthSince } from './health.js';
import {
  INGEST_ENDPOINTS,
  IngestErrorRecorder,
  isIngestError,
  type IngestEndpoint,
} from './errors.js';
import { dockerMarkers } from './docker-markers.js';
import { recordHeartbeat } from './heartbeat.js';
import { PrivacySettings } from '../settings/privacy.js';
import { fit, withoutZeros } from './fit.js';
import { EventsBody, storeKubernetesEvents } from './kubernetes-events.js';
import { InventoryBody, storeInventory } from './inventory.js';
import { KubernetesObjectsBody, storeKubernetesObjects } from './kubernetes-objects.js';
import {
  AGENT_BUCKET,
  CLUSTER_AGENT_BUCKET,
  CLUSTER_AGENT_ID,
  CLUSTER_BUCKET,
  METRIC_ORG_PUSH_BUCKET,
  METRIC_ORG_WRITE_BUCKET,
  METRIC_PUSH_BUCKET,
  METRIC_WRITE_BUCKET,
  TokenBuckets,
  type BucketSpec,
} from './rate-limit.js';
import { OwnIngestStats } from './own-stats.js';
import { NO_PRESSURE, type Pressure } from './pressure.js';
import { inspectWriteRequest, RemoteWriteError } from './remote-write.js';
import type { TokenCache } from './token-cache.js';
import type { NodeGate } from '../entitlements/node-gate.js';
import type { NodeSightings } from '../entitlements/node-sightings.js';
import type { SeriesGate } from '../entitlements/series-gate.js';
import { BILLING_PATH, sendPlanLimit } from '../entitlements/limits.js';
import {
  registerSecurityListIngest,
  storeClusterReport,
  storeMachineReport,
  storeTries,
} from '../security/ingest.js';
import type { ListsSource } from '../security/lists/current.js';
import { ClusterReportBody, MachineReportBody, TriesBody } from '../security/report.js';
import type { UptimeEngine } from '../uptime/engine.js';
import { PROBER_URLS, proberTokenMatches, registerUptimeIngest } from '../uptime/ingest.js';

/** Limits from ADR-027. */
export const MAX_COMPRESSED_BYTES = 4 << 20;
export const MAX_DECODED_BYTES = 32 << 20;
export const MAX_SERIES_PER_REQUEST = 20_000;
/** An agent is considered reporting while it sent a heartbeat within this window (SPEC §4.7). */
export const AGENT_STALE_MS = 3 * 60 * 1000;
const UNAVAILABLE_RETRY_AFTER_S = 15;
/** Seconds a shed own-metrics call is asked to wait (1.0.3). */
export const SHED_RETRY_AFTER_S = 15;
/** Decompressed size limit for inventory snapshots (gzip bomb protection). */
export const MAX_OBJECTS_BYTES = 16 << 20;

declare module 'fastify' {
  interface FastifyRequest {
    ingestOwner: TokenOwner | null;
    /** Cloud: the org stores nothing now (suspended, or being deleted). */
    ingestBlocked: boolean;
  }
}

export interface IngestOptions {
  db: Database;
  tokens: TokenCache;
  /** Own metrics (1.0.0, ADR-236): the collector's scrapes, remote write and pushes. */
  own?: OwnIngestDeps;
  /** Tests: the own-metrics tokens' buckets. */
  metricWriteBucket?: BucketSpec;
  metricPushBucket?: BucketSpec;
  /** Tests: the ceiling of all of one org's own-metrics tokens together (1.0.3). */
  metricOrgWriteBucket?: BucketSpec;
  metricOrgPushBucket?: BucketSpec;
  /** Under pressure own-metric pushes and remote write are shed first (1.0.3). */
  pressure?: Pressure;
  /** Counts what happened to own-metrics calls; the app's, so others can read it. */
  ownStats?: OwnIngestStats;
  victoria?: VictoriaClient;
  agentBucket?: BucketSpec;
  clusterAgentBucket?: BucketSpec;
  clusterBucket?: BucketSpec;
  /** Days of Kubernetes events kept (ADR-061). */
  eventsRetentionDays?: number;
  /** Wakes integrations collectors waiting on their configuration (ADR-131). */
  notifier?: ConfigNotifier;
  /** Opens integration credentials for their collector (ADR-133). */
  secretKey: Buffer;
  /** Logs on demand (ADR-167): where agents pick up requests and post lines. */
  logs?: LogBroker;
  /** Cloud: the plan's node limit (ADR-177). Null in Community: nothing is checked. */
  nodeGate?: NodeGate | null;
  /** Cloud: each org's active-series cap (SR-3). Null in Community: nothing is counted. */
  seriesGate?: SeriesGate | null;
  /** Cloud: the nodes the written series name, for the bill (SR-8). Null in Community. */
  nodeSightings?: NodeSightings | null;
  /** Cloud: what each agent sent and what was refused, by day (ADR-372). Null in Community. */
  agentDays?: AgentDays | null;
  /** Enterprise modules' ingest routes (ADR-233), with this plugin's token auth. */
  ee?: (ingest: FastifyInstance) => void;
  /** The org's privacy choices (ADR-251), sent back in the heartbeat's answer. */
  privacy?: PrivacySettings;
  /** Security's lists of known holes (ADR-351), for the agents. */
  lists?: ListsSource;
  /**
   * Uptime (ADR-290; Cloud and the demo): its ingest routes, and the Cloud prober's tokens,
   * which are good for those routes only.
   */
  uptime?: { engine: UptimeEngine; proberTokens: readonly string[]; prober: boolean };
}

const Str = (max: number) => Type.String({ maxLength: max });
const DockerObjectsBody = Type.Object({
  // A snapshot lists every container of the host; a delta only those changed by events.
  kind: Type.Union([Type.Literal('snapshot'), Type.Literal('delta')]),
  source: Type.Literal('docker'),
  node: Type.String({ minLength: 1, maxLength: 253 }),
  inventory: Type.Object({
    host: Type.Object({
      docker_version: Str(64),
      api_version: Str(16),
      os: Str(32),
      arch: Str(32),
      kernel_version: Str(128),
    }),
    containers: Type.Array(
      Type.Object({
        id: Type.String({ pattern: '^[a-f0-9]{12,64}$' }),
        name: Type.String({ minLength: 1, maxLength: 253 }),
        image: Str(512),
        state: Str(32),
        status: Str(128),
        health: Type.Optional(Str(32)),
        restart_count: Type.Integer({ minimum: 0 }),
        exit_code: Type.Integer(),
        oom_killed: Type.Boolean(),
        created_at: Type.Integer({ minimum: 0 }),
        started_at: Type.Optional(Str(64)),
        ports: Type.Optional(
          Type.Array(
            Type.Object({
              ip: Type.Optional(Str(64)),
              public_port: Type.Integer({ minimum: 0, maximum: 65535 }),
              private_port: Type.Integer({ minimum: 0, maximum: 65535 }),
              protocol: Str(8),
            }),
            { maxItems: 256 },
          ),
        ),
        compose_project: Type.Optional(Str(253)),
        compose_service: Type.Optional(Str(253)),
        networks: Type.Optional(Type.Array(Str(253), { maxItems: 32 })),
        // Its addresses and listening TCP ports, for the integrations collector and
        // discovery (ADR-131, ADR-132).
        ips: Type.Optional(Type.Array(Str(64), { maxItems: 32 })),
        exposed: Type.Optional(
          Type.Array(Type.Integer({ minimum: 1, maximum: 65535 }), { maxItems: 64 }),
        ),
        size_rw: Type.Optional(Type.Integer({ minimum: 0 })),
        restarting: Type.Optional(Type.Boolean()),
        // Redacted and cut to 512 bytes by the agent (ADR-047); limits leave room for UTF-8.
        error: Type.Optional(Str(1024)),
        finished_at: Type.Optional(Str(64)),
        health_detail: Type.Optional(
          Type.Object({
            status: Str(32),
            failing_streak: Type.Integer({ minimum: 0 }),
            probes: Type.Array(
              Type.Object({
                start: Str(64),
                end: Str(64),
                exit_code: Type.Integer(),
                output: Type.Optional(Str(1024)),
              }),
              { maxItems: 10 },
            ),
            check: Type.Optional(
              Type.Object({
                command: Str(1024),
                shell: Type.Boolean(),
                interval_s: Type.Number({ minimum: 0 }),
                timeout_s: Type.Number({ minimum: 0 }),
                start_period_s: Type.Number({ minimum: 0 }),
                retries: Type.Integer({ minimum: 0 }),
              }),
            ),
          }),
        ),
      }),
      { maxItems: 5000 },
    ),
  }),
});

// Docker inventory (Phase 1), Kubernetes objects (ADR-055), a server's or cluster's
// certificates and scheduled jobs (0.10, ADR-224) or its Security report (1.32, ADR-349), told
// apart by `source`.
const ObjectsBody = Type.Union([
  DockerObjectsBody,
  KubernetesObjectsBody,
  InventoryBody,
  MachineReportBody,
  TriesBody,
  ClusterReportBody,
]);

/** The bodies with names that somebody on the machine chose, of any length; Kubernetes checks its own. */
const CHOSEN_NAMES: Record<string, Parameters<typeof fit>[0]> = {
  docker: DockerObjectsBody,
  security: MachineReportBody,
};

/** The heartbeat's answer (ADR-251): the org's settings the agents apply on the machine. */
const HeartbeatAnswer = Type.Object({
  settings: Type.Object({
    nginx_client_addresses: Type.Union([
      Type.Literal('on'),
      Type.Literal('shorten'),
      Type.Literal('off'),
    ]),
  }),
});

const HeartbeatBody = Type.Object({
  agent_version: Type.String({ minLength: 1, maxLength: 64 }),
  mode: Type.Union([Type.Literal('node'), Type.Literal('cluster'), Type.Literal('docker')]),
  node: Type.String({ minLength: 1, maxLength: 253 }),
  capabilities: Type.Object(
    {
      ebpf: Type.Optional(Type.String({ maxLength: 32 })),
      /** Why eBPF is unsupported, or what part is missing (ADR-102). */
      ebpf_reason: Type.Optional(Type.String({ maxLength: 300 })),
      /** Why eBPF is not running, as a code the UI turns into a fix (ADR-107). */
      ebpf_cause: Type.Optional(
        Type.Union([
          Type.Literal('config'),
          Type.Literal('kernel'),
          Type.Literal('permission'),
          Type.Literal('load'),
        ]),
      ),
      /** namespace/release and chart, set by the agent chart for the upgrade command. */
      // Checked where used (helmUpgradeCommand): a bad value must not fail the heartbeat.
      helm_release: Type.Optional(Type.String({ maxLength: 128 })),
      /** Logs on demand (ADR-167): "off" when the installation turned them off. */
      logs: Type.Optional(Type.Union([Type.Literal('on'), Type.Literal('off')])),
      helm_chart: Type.Optional(Type.String({ maxLength: 64 })),
      /** Docker agents: their own container, named in the upgrade command. */
      container_id: Type.Optional(Type.String({ maxLength: 64 })),
      /** A server's agent: how it was installed, for the panel's update command (ADR-227). */
      install_method: Type.Optional(
        Type.Union([
          Type.Literal('script'),
          Type.Literal('deb'),
          Type.Literal('rpm'),
          Type.Literal('docker'),
        ]),
      ),
      cgroup: Type.Optional(Type.String({ maxLength: 16 })),
      /** Node agents: how the kubelet connection is secured (ADR-051). */
      kubelet_tls: Type.Optional(
        Type.Union([Type.Literal('verified'), Type.Literal('unverified')]),
      ),
      /** Where node metrics come from (ADR-121): the host's /proc or the node's cgroup. */
      node_scope: Type.Optional(Type.Union([Type.Literal('host'), Type.Literal('cgroup')])),
      /** cgroup scope: the node's capacity measured from its cgroup limits (ADR-121). */
      node_cpu_cores: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000 })),
      node_memory_bytes: Type.Optional(Type.Number({ minimum: 0, maximum: 2 ** 60 })),
      /** The cluster-agent: Cilium found by API discovery (ADR-191); left out while unknown. */
      cilium: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  series: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
  /** The machine's own time in Unix milliseconds (ADR-339): its clock is compared with ours. */
  sent_at: Type.Optional(Type.Integer({ minimum: 0, maximum: 2 ** 52 })),
});

/** The detail of a problem+json answer, for the error's message. */
function problemDetail(payload: unknown): string {
  if (typeof payload !== 'string') return '';
  try {
    const p = JSON.parse(payload) as { detail?: unknown; title?: unknown };
    return String(p.detail ?? p.title ?? '');
  } catch {
    return payload.slice(0, 200);
  }
}

const NODE_OVER_PLAN = `This node is over the plan's node limit; its data is not stored. Nodes already sending keep sending. Upgrade to Pro: ${BILLING_PATH}`;
const nodeOverPlan = (reply: FastifyReply) =>
  sendPlanLimit(reply, 402, 'nodes', null, NODE_OVER_PLAN);

/** The two routes an own-metrics token may call, as the router names them. */
const PUSH_URL = '/ingest/v1/metrics';
const WRITE_URL = '/ingest/v1/write';

const ownerKey = (owner: { orgId: string; clusterId: string }) => ({
  orgId: owner.orgId,
  clusterId: owner.clusterId,
});

/** Where an agent's request came from (ADR-373): only what a trusted proxy or the socket says. */
const from = (r: FastifyRequest) => ({ ip: r.clientIp, country: r.clientCountry });

export const ingestRoutes: FastifyPluginAsyncTypebox<IngestOptions> = async (app, opts) => {
  const { db, tokens, victoria } = opts;
  const nodeGate = opts.nodeGate ?? null;
  const seriesGate = opts.seriesGate ?? null;
  const sightings = opts.nodeSightings ?? null;
  const agentDays = opts.agentDays ?? null;
  const privacy = opts.privacy ?? new PrivacySettings(db);
  const agentBuckets = new TokenBuckets(opts.agentBucket ?? AGENT_BUCKET);
  const clusterAgentBuckets = new TokenBuckets(opts.clusterAgentBucket ?? CLUSTER_AGENT_BUCKET);
  const clusterBuckets = new TokenBuckets(opts.clusterBucket ?? CLUSTER_BUCKET);
  const pruner = setInterval(() => {
    agentBuckets.prune();
    clusterAgentBuckets.prune();
    clusterBuckets.prune();
  }, 60_000);
  pruner.unref();
  app.addHook('onClose', async () => clearInterval(pruner));

  app.decorateRequest('ingestOwner', null);
  app.decorateRequest('metricOwner', null);
  app.decorateRequest('ingestBlocked', false);
  app.decorateRequest('uptimeProber', false);
  // An own-metrics token (`wl_mt_`, ADR-236) has its own budget, per token: remote write in
  // batches, pushes one value at a time.
  const metricWriteBuckets = new TokenBuckets(opts.metricWriteBucket ?? METRIC_WRITE_BUCKET);
  const metricPushBuckets = new TokenBuckets(opts.metricPushBucket ?? METRIC_PUSH_BUCKET);
  // And all of one org's tokens together have a ceiling, a few times one token's (1.0.3).
  const metricOrgWriteBuckets = new TokenBuckets(
    opts.metricOrgWriteBucket ?? METRIC_ORG_WRITE_BUCKET,
  );
  const metricOrgPushBuckets = new TokenBuckets(opts.metricOrgPushBucket ?? METRIC_ORG_PUSH_BUCKET);
  const pressure = opts.pressure ?? NO_PRESSURE;
  const ownStats = opts.ownStats ?? new OwnIngestStats(app.log);
  const metricPruner = setInterval(() => {
    metricWriteBuckets.prune();
    metricPushBuckets.prune();
    metricOrgWriteBuckets.prune();
    metricOrgPushBuckets.prune();
    ownStats.report();
  }, 60_000);
  metricPruner.unref();
  app.addHook('onClose', async () => clearInterval(metricPruner));
  const tokenUsed = new Map<string, number>();

  // Every answer to an authenticated agent: errors are recorded per cluster and
  // endpoint, a success ends the failure (ADR-117). Recording never fails the request.
  const errors = new IngestErrorRecorder(db);
  app.addHook('onSend', async (request: FastifyRequest, reply: FastifyReply, payload) => {
    const owner = request.ingestOwner;
    // The route's own path, without the plugin's prefix: /ingest/v1/write → write.
    const endpoint = (request.routeOptions.url ?? '').split('/').pop() as IngestEndpoint;
    if (!owner || !INGEST_ENDPOINTS.includes(endpoint)) return payload;
    const status = reply.statusCode;
    // Cloud (ADR-372): what was refused, per agent and day: also a server over the plan (402),
    // never an org that stores nothing (suspended, being deleted) or one asked to wait (429).
    if (agentDays && status >= 400 && status !== 429 && !request.ingestBlocked) {
      agentDays.refused(
        { ...owner, ...agentOf(request.headers), ...from(request) },
        status,
        endpoint,
      );
    }
    try {
      if (isIngestError(status)) {
        await errors.failure(owner.clusterId, endpoint, status, problemDetail(payload));
      } else if (status >= 200 && status < 300) {
        await errors.success(owner.clusterId, endpoint);
      }
    } catch (err) {
      request.log.warn({ err }, 'recording an ingest error failed');
    }
    return payload;
  });
  // A name on the monitored side may hold a zero character, which PostgreSQL refuses.
  const json = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    void json(request, withoutZeros(body as string), done);
  });
  // Raw protobuf bodies only on the ingest routes (encapsulated to this plugin).
  app.addContentTypeParser(
    'application/x-protobuf',
    { parseAs: 'buffer', bodyLimit: MAX_COMPRESSED_BYTES },
    (_req, body, done) => done(null, body),
  );

  // Authenticate and rate-limit before the body is read.
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const url = request.routeOptions.url ?? '';
    const push = url === PUSH_URL;
    // The Cloud prober (ADR-290): its token fetches its work and sends its checks, nothing
    // else. It belongs to no org: what it sends is filed under each monitor's own org.
    if (opts.uptime && proberTokenMatches(token, opts.uptime.proberTokens)) {
      if (!PROBER_URLS.includes(url)) {
        return sendProblem(
          reply,
          403,
          'The prober token only fetches uptime work and sends checks',
        );
      }
      request.uptimeProber = true;
      return;
    }
    // An own-metrics token writes own metrics and nothing else: remote write and pushes.
    if (isMetricToken(token)) {
      const kind = push ? 'push' : 'remote_write';
      const ownRoute = push || url === WRITE_URL;
      // Under pressure a user's own metrics give way first, so the agents' and collectors'
      // data keeps being taken (1.0.3): refused here, before the token is even looked up.
      const reason = ownRoute ? pressure.shedding() : null;
      if (reason) {
        ownStats.count(kind, 'shed', reason);
        reply.header('retry-after', String(SHED_RETRY_AFTER_S));
        return sendProblem(
          reply,
          503,
          'WatchLog is under heavy load and is not taking own metrics right now; retry later',
        );
      }
      const metricOwner = await tokens.verifyMetric(token);
      if (!metricOwner) {
        agentDays?.refusedKey(token, { node: null, version: null });
        return sendProblem(reply, 401, 'Missing, invalid or revoked own-metrics token');
      }
      if (!ownRoute) {
        return sendProblem(
          reply,
          403,
          'An own-metrics token can only send own metrics (remote write to /ingest/v1/write, pushes to /ingest/v1/metrics) and change events',
        );
      }
      request.metricOwner = metricOwner;
      bindOrg(metricOwner.orgId);
      const ent = request.server.entitlements;
      const block = ent ? await ent.ingestBlock(metricOwner.orgId) : null;
      if (block) {
        return sendProblem(
          reply,
          402,
          block === 'deleting'
            ? 'This organization is scheduled for deletion; its data is not stored.'
            : 'This organization is suspended; its data is not stored.',
          block === 'deleting' ? ProblemType.orgDeleting : ProblemType.orgSuspended,
        );
      }
      const wait = (push ? metricPushBuckets : metricWriteBuckets).take(metricOwner.tokenId);
      if (wait > 0) {
        ownStats.count(kind, 'limited_token');
        reply.header('retry-after', String(wait));
        return sendProblem(
          reply,
          429,
          'Own-metrics rate limit reached for this token; retry later',
        );
      }
      // The org's ceiling comes second, so a token over its own limit takes nothing from
      // what the org's other tokens may send.
      const orgWait = (push ? metricOrgPushBuckets : metricOrgWriteBuckets).take(metricOwner.orgId);
      if (orgWait > 0) {
        ownStats.count(kind, 'limited_org');
        reply.header('retry-after', String(orgWait));
        return sendProblem(
          reply,
          429,
          'Own-metrics rate limit reached for this organization (all its tokens together); retry later',
        );
      }
      // A push is small: one over the limit is refused by its Content-Length, unread.
      if (push && Number(request.headers['content-length'] ?? 0) > OWN_PUSH_BYTES) {
        return sendProblem(reply, 413, PUSH_TOO_LARGE);
      }
      ownStats.count(kind, 'accepted');
      // When it was last used, written at most once a minute per token.
      const nowMs = Date.now();
      if (nowMs - (tokenUsed.get(metricOwner.tokenId) ?? 0) > 60_000) {
        tokenUsed.set(metricOwner.tokenId, nowMs);
        void db
          .updateTable('own_metric_tokens')
          .set({ last_used_at: new Date(nowMs) })
          .where('id', '=', metricOwner.tokenId)
          .execute()
          .catch((err: unknown) => request.log.warn({ err }, 'recording a token use failed'));
      }
      return;
    }
    const owner = token ? await tokens.verify(token) : null;
    if (!owner) {
      agentDays?.refusedKey(token, agentOf(request.headers));
      return sendProblem(reply, 401, 'Missing, invalid or revoked cluster token');
    }
    // A push needs an own-metrics token: said here, before the body is read.
    if (push) return sendProblem(reply, 403, PUSH_NEEDS_TOKEN);
    request.ingestOwner = owner;
    agentDays?.keyUsed(owner.tokenId);
    // The cluster's org, never one the agent names (ADR-174).
    bindOrg(owner.orgId);
    // Cloud: a suspended org (ADR-179, ADR-181) or one scheduled for deletion (ADR-181)
    // stores nothing; its agents drop a 402 batch.
    const entitlements = request.server.entitlements;
    const blocked = entitlements ? await entitlements.ingestBlock(owner.orgId) : null;
    request.ingestBlocked = blocked !== null;
    if (blocked === 'deleting') {
      return sendProblem(
        reply,
        402,
        'This organization is scheduled for deletion; its data is not stored. Its Owners can undo the deletion.',
        ProblemType.orgDeleting,
      );
    }
    if (blocked === 'suspended') {
      return sendProblem(
        reply,
        402,
        'This organization is suspended; its data is not stored. Its Owners can still sign in.',
        ProblemType.orgSuspended,
      );
    }

    const agentHeader = request.headers['x-watchlog-agent'];
    const agentId = (Array.isArray(agentHeader) ? agentHeader[0] : agentHeader) || request.ip;
    // The cluster-agent's start-up burst gets its own bucket; the cluster ceiling
    // still bounds anyone claiming its name (ADR-067).
    const instance = agentId === CLUSTER_AGENT_ID ? clusterAgentBuckets : agentBuckets;
    // Logs on demand (ADR-167) answer a person waiting for them: the poll and the lines
    // count against the cluster's ceiling only, not the agent's own budget.
    const logs = (request.routeOptions.url ?? '').startsWith('/ingest/v1/logs/');
    const wait = Math.max(
      logs ? 0 : instance.take(`${owner.tokenId}:${agentId}`),
      clusterBuckets.take(owner.clusterId),
    );
    if (wait > 0) {
      reply.header('retry-after', String(wait));
      return sendProblem(reply, 429, 'Ingest rate limit reached; retry later');
    }
    // Cloud's node limit (ADR-177) isn't decided by this header (SR-8, ADR-194): each route
    // that carries a node's data checks the node it names (the series' `node` or `host`
    // label, the heartbeat's or Docker inventory's `node`, the Docker events' `host`).
  });

  app.post(
    '/write',
    {
      bodyLimit: MAX_COMPRESSED_BYTES,
      schema: {
        summary: 'Prometheus remote_write (protobuf + snappy) from an agent',
        tags: ['ingest'],
        hide: true,
        response: {
          204: Type.Null(),
          400: ProblemSchema,
          401: ProblemSchema,
          413: ProblemSchema,
          429: ProblemSchema,
          503: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      // An own-metrics token: Prometheus remote write of the user's own metrics (ADR-236).
      if (request.metricOwner) {
        if (!opts.own) return sendProblem(reply, 503, 'Own metrics are not available');
        return ownRemoteWrite(opts.own, request, reply, request.metricOwner);
      }
      const owner = request.ingestOwner!;
      const body = request.body;
      if (!(body instanceof Buffer)) {
        return sendProblem(reply, 415, 'Expected Content-Type: application/x-protobuf');
      }
      if (request.headers['content-encoding'] !== 'snappy') {
        return sendProblem(reply, 400, 'Expected Content-Encoding: snappy');
      }
      let summary;
      try {
        summary = inspectWriteRequest(body, {
          maxDecodedBytes: MAX_DECODED_BYTES,
          maxSeries: MAX_SERIES_PER_REQUEST,
          hashSeries: seriesGate !== null,
          collectNodes: nodeGate !== null || sightings !== null,
        });
      } catch (err) {
        if (err instanceof RemoteWriteError) return sendProblem(reply, err.status, err.message);
        throw err;
      }
      // Cloud's node limit by the nodes the series come from, whatever the header says
      // (SR-8, ADR-194): a node agent names itself in `node` or `host` on every series.
      if (
        nodeGate &&
        summary.senders &&
        !(await nodeGate.admitAll(owner.orgId, owner.clusterId, summary.senders))
      ) {
        return nodeOverPlan(reply);
      }
      // Cloud: the org's active-series cap (SR-3). At the cap only series already counted
      // are stored; a write with new ones gets 402, which the agent drops (ADR-022).
      if (seriesGate && summary.hashes) {
        const agentHeader = request.headers['x-watchlog-agent'];
        const agentId = (Array.isArray(agentHeader) ? agentHeader[0] : agentHeader) || request.ip;
        const verdict = await seriesGate.admit(
          owner.orgId,
          owner.clusterId,
          agentId,
          summary.hashes,
        );
        if (!verdict.ok) {
          return sendPlanLimit(
            reply,
            402,
            'series',
            verdict.cap,
            `This organization sends more distinct series than its plan allows (${verdict.cap} in the last hour or two); new series are not stored, series already sending keep sending. Contact support if your nodes need more.`,
          );
        }
      }
      if (!victoria) {
        reply.header('retry-after', String(UNAVAILABLE_RETRY_AFTER_S));
        return sendProblem(reply, 503, 'Metrics storage is not configured');
      }
      try {
        // The cluster comes from the token, never from the agent (ADR-026).
        await victoria.write(authorisedScope(owner.clusterId), body);
      } catch (err) {
        if (err instanceof VictoriaError && err.status >= 400 && err.status < 500) {
          request.log.warn(
            { err: err.message, clusterId: owner.clusterId },
            'metrics storage rejected a batch',
          );
          return sendProblem(reply, 400, 'Metrics storage rejected the batch');
        }
        request.log.error({ err: (err as Error).message }, 'metrics storage unavailable');
        reply.header('retry-after', String(UNAVAILABLE_RETRY_AFTER_S));
        return sendProblem(reply, 503, 'Metrics storage temporarily unavailable');
      }
      // Cloud's bill (SR-8): the nodes and Docker hosts the stored series name.
      if (sightings && summary.nodes && summary.nodes.size > 0) {
        sightings.see(owner.orgId, owner.clusterId, summary.nodes);
      }
      agentDays?.accepted(
        { ...owner, ...agentOf(request.headers), ...from(request) },
        summary.samples,
      );
      // Cloud's funnel (ADR-179): the cluster's first stored batch, once.
      const funnel = request.server.funnel;
      const first = { name: 'first_metrics_received', ...ownerKey(owner) } as const;
      if (funnel && !funnel.seen(first)) funnel.emit(first);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/objects',
    {
      bodyLimit: MAX_OBJECTS_BYTES,
      // Inventory snapshots are gzipped JSON; the limit applies to the decompressed body.
      preParsing: async (request, _reply, payload) => {
        if (request.headers['content-encoding'] !== 'gzip') return payload;
        delete request.headers['content-encoding'];
        delete request.headers['content-length'];
        return payload.pipe(createGunzip());
      },
      preValidation: async (request) => {
        const schema = CHOSEN_NAMES[(request.body as { source?: string } | null)?.source ?? ''];
        if (schema) fit(schema, request.body);
      },
      schema: {
        summary:
          'Docker inventory, Kubernetes objects, certificates and scheduled jobs, or a Security report (gzipped JSON)',
        tags: ['ingest'],
        hide: true,
        body: ObjectsBody,
        response: {
          204: Type.Null(),
          400: ProblemSchema,
          401: ProblemSchema,
          413: ProblemSchema,
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const owner = request.ingestOwner!;
      if (request.body.source === 'kubernetes') {
        await storeKubernetesObjects(db, owner.clusterId, owner.orgId, request.body);
        return reply.code(204).send(null);
      }
      if (request.body.source === 'inventory') {
        await storeInventory(
          db,
          owner.clusterId,
          owner.orgId,
          request.body,
          new Date(),
          opts.eventsRetentionDays ?? 15,
        );
        return reply.code(204).send(null);
      }
      if (request.body.source === 'security-cluster') {
        await storeClusterReport(db, owner.clusterId, owner.orgId, request.body);
        return reply.code(204).send(null);
      }
      if (request.body.source === 'security') {
        if (nodeGate && !(await nodeGate.admit(owner.orgId, owner.clusterId, request.body.node)))
          return nodeOverPlan(reply);
        await storeMachineReport(db, owner.clusterId, owner.orgId, request.body);
        return reply.code(204).send(null);
      }
      if (request.body.source === 'security-tries') {
        if (nodeGate && !(await nodeGate.admit(owner.orgId, owner.clusterId, request.body.node)))
          return nodeOverPlan(reply);
        await storeTries(db, owner.clusterId, owner.orgId, request.body);
        return reply.code(204).send(null);
      }
      const { kind, node, inventory } = request.body;
      // A Docker host's inventory is checked against the node limit by the host it names.
      if (nodeGate && !(await nodeGate.admit(owner.orgId, owner.clusterId, node))) {
        return nodeOverPlan(reply);
      }
      const now = new Date();
      const containers = inventory.containers;
      await db.transaction().execute(async (trx) => {
        // What the host ran before a complete snapshot, for its change markers.
        const before =
          kind === 'delta'
            ? []
            : (
                await trx
                  .selectFrom('objects')
                  .select(['uid', 'name', 'namespace', 'spec_summary'])
                  .where('cluster_id', '=', owner.clusterId)
                  .where('kind', '=', 'DockerContainer')
                  .where('node', '=', node)
                  .where('deleted_at', 'is', null)
                  .execute()
              ).map((r) => ({
                uid: r.uid,
                name: r.name,
                image: (r.spec_summary as { image?: string }).image ?? '',
                project: r.namespace,
              }));
        const previous = new Map(
          containers.length === 0
            ? []
            : (
                await trx
                  .selectFrom('objects')
                  .select(['uid', 'status_summary'])
                  .where('cluster_id', '=', owner.clusterId)
                  .where(
                    'uid',
                    'in',
                    containers.map((c) => c.id),
                  )
                  .execute()
              ).map((r) => [r.uid, r.status_summary as Parameters<typeof healthSince>[0]]),
        );
        const upsert = (row: {
          kind: string;
          uid: string;
          name: string;
          namespace: string;
          spec: object;
          status: object;
        }) =>
          trx
            .insertInto('objects')
            .values({
              id: newId(),
              cluster_id: owner.clusterId,
              org_id: owner.orgId,
              source: 'docker',
              kind: row.kind,
              namespace: row.namespace,
              name: row.name,
              uid: row.uid,
              node,
              spec_summary: JSON.stringify(row.spec),
              status_summary: JSON.stringify(row.status),
              deleted_at: null,
            })
            .onConflict((oc) =>
              oc.columns(['cluster_id', 'uid']).doUpdateSet({
                kind: row.kind,
                namespace: row.namespace,
                name: row.name,
                node,
                spec_summary: JSON.stringify(row.spec),
                status_summary: JSON.stringify(row.status),
                deleted_at: null,
              }),
            )
            .execute();

        await upsert({
          kind: 'DockerHost',
          uid: `host:${node}`,
          name: node,
          namespace: '',
          spec: inventory.host,
          status: {},
        });
        for (const c of containers) {
          const since = healthSince(previous.get(c.id), c.health, c.health_detail, now);
          await upsert({
            kind: 'DockerContainer',
            uid: c.id,
            name: c.name,
            namespace: c.compose_project ?? '',
            spec: {
              image: c.image,
              created_at: c.created_at,
              ports: c.ports ?? [],
              compose_service: c.compose_service,
              networks: c.networks ?? [],
              ips: c.ips ?? [],
              exposed: c.exposed ?? [],
            },
            status: {
              state: c.state,
              status: c.status,
              health: c.health,
              restart_count: c.restart_count,
              exit_code: c.exit_code,
              oom_killed: c.oom_killed,
              started_at: c.started_at,
              size_rw: c.size_rw,
              restarting: c.restarting,
              error: c.error,
              finished_at: c.finished_at,
              health_detail: c.health_detail,
              health_since: since?.since,
              health_since_estimated: since?.estimated,
            },
          });
        }
        if (kind === 'delta') return;
        // A snapshot is complete for its host: compare with what the host ran before.
        const markers = dockerMarkers(
          node,
          before,
          containers.map((c) => ({
            uid: c.id,
            name: c.name,
            image: c.image,
            project: c.compose_project ?? '',
          })),
        );
        if (markers.length > 0)
          await trx
            .insertInto('change_markers')
            .values(
              markers.map((m) => ({
                id: newId(),
                cluster_id: owner.clusterId,
                org_id: owner.orgId,
                kind: m.kind,
                target: m.target,
                namespace: m.namespace,
                details: JSON.stringify(m.details),
                ts: now,
              })),
            )
            .execute();
        // Containers it no longer lists are gone.
        let gone = trx
          .updateTable('objects')
          .set({ deleted_at: now })
          .where('cluster_id', '=', owner.clusterId)
          .where('kind', '=', 'DockerContainer')
          .where('node', '=', node)
          .where('deleted_at', 'is', null);
        if (containers.length > 0)
          gone = gone.where(
            'uid',
            'not in',
            containers.map((c) => c.id),
          );
        await gone.execute();
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/events',
    {
      bodyLimit: MAX_OBJECTS_BYTES,
      // Gzipped JSON like /objects; the limit applies to the decompressed body.
      preParsing: async (request, _reply, payload) => {
        if (request.headers['content-encoding'] !== 'gzip') return payload;
        delete request.headers['content-encoding'];
        delete request.headers['content-length'];
        return payload.pipe(createGunzip());
      },
      preValidation: async (request) => {
        fit(EventsBody, request.body);
      },
      schema: {
        summary:
          'Kubernetes events from the cluster-agent, Docker events from Docker agents (gzipped JSON)',
        tags: ['ingest'],
        hide: true,
        body: EventsBody,
        response: {
          204: Type.Null(),
          400: ProblemSchema,
          401: ProblemSchema,
          413: ProblemSchema,
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      // Docker events name their host: checked against the node limit like its other data.
      const hosts = new Set(request.body.events.flatMap((e) => (e.host ? [e.host] : [])));
      const owner = request.ingestOwner!;
      if (nodeGate && !(await nodeGate.admitAll(owner.orgId, owner.clusterId, hosts))) {
        return nodeOverPlan(reply);
      }
      await storeKubernetesEvents(
        db,
        request.ingestOwner!.clusterId,
        request.ingestOwner!.orgId,
        request.body,
        opts.eventsRetentionDays ?? 15,
      );
      return reply.code(204).send(null);
    },
  );

  registerLogsIngest(app, { broker: opts.logs ?? new LogBroker() });

  registerProcessRulesIngest(app, db);
  if (opts.lists) registerSecurityListIngest(app, opts.lists);

  registerIntegrationIngest(app, {
    db,
    notifier: opts.notifier ?? new ConfigNotifier(),
    secretKey: opts.secretKey,
  });
  opts.ee?.(app);
  if (opts.own) registerOwnMetricsIngest(app, opts.own);
  if (opts.uptime) registerUptimeIngest(app, opts.uptime.engine, opts.uptime.prober);

  app.post(
    '/heartbeat',
    {
      schema: {
        summary: 'Agent heartbeat (version, mode, node, capabilities)',
        tags: ['ingest'],
        hide: true,
        body: HeartbeatBody,
        response: {
          // The settings the agent applies (ADR-251). Agents that don't know them read only the
          // status; 204 was the answer before 1.1 and stays allowed.
          200: HeartbeatAnswer,
          204: Type.Null(),
          400: ProblemSchema,
          401: ProblemSchema,
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const owner = request.ingestOwner!;
      const hb = request.body;
      // The node limit by the node the heartbeat names, whatever the header says (SR-8).
      if (
        nodeGate &&
        hb.mode !== 'cluster' &&
        !(await nodeGate.admit(owner.orgId, owner.clusterId, hb.node))
      ) {
        return nodeOverPlan(reply);
      }
      // At most one write a minute per agent and cluster; changes at once (heartbeat.ts).
      await recordHeartbeat(db, owner, hb);
      // Cloud's funnel (ADR-179): the cluster's first heartbeat, once (the database decides;
      // the recorder's memory keeps it off the hot path after that).
      const funnel = request.server.funnel;
      const first = { name: 'agent_first_heartbeat', ...ownerKey(owner) } as const;
      if (funnel && !funnel.seen(first)) funnel.emit({ ...first, props: { mode: hb.mode } });
      const nginx = await privacy.cachedNginxClientAddresses(owner.orgId);
      return reply.code(200).send({ settings: { nginx_client_addresses: nginx } });
    },
  );
};
