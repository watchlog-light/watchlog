// SPDX-License-Identifier: AGPL-3.0-only
// Container logs on demand (ADR-167, SPEC §4.3, §8.1): the last lines of one container,
// read by its agent when someone asks, redacted there, relayed here and never stored.
//   GET /clusters/:id/pods/:namespace/:name/logs?container&lines&previous&follow
//   GET /clusters/:id/docker/hosts/:host/containers/:name/logs?lines&follow
//   GET /alerts/:id/last-error (ADR-338): the last error line of what the alert says failed
// JSON by default; with follow=true and `Accept: text/event-stream`, an event stream for at
// most 5 minutes. Who may read is the Settings switch; every read is audited, without lines.
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { lastErrorLine } from '@watchlog/cause-words';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { isInternalCall } from '../../lib/internal-call.js';
import { PROBLEM_CONTENT_TYPE, problem, sendProblem } from '../../lib/problem.js';
import { PUBLIC_TAG } from '../../openapi/public.js';
import { requireUser } from '../../plugins/auth.js';
import { endedRun } from '../causes/log-lines.js';
import { runOf, type Run } from '../causes/log-reader.js';
import { clusterForOrg } from '../clusters/service.js';
import type { SettingsService } from '../settings/service.js';
import { actorOf, audit } from '../users/service.js';
import type { LogBroker, LogChunk, LogLine, LogSpec } from './broker.js';
import { parseWorkloadId } from '../servers/workloads.js';
import { LogLimiter } from './limits.js';

export const DEFAULT_LINES = 200;
export const MAX_LINES = 1000;
/** At most this much text per answer; the oldest lines go first (ADR-167). */
export const MAX_ANSWER_BYTES = 512 * 1024;
/** A follow ends after this long (ADR-167). */
export const FOLLOW_MS = 5 * 60_000;
/** A read the agent picked up but did not finish in this time ends with what came. */
export const READ_TIMEOUT_MS = 30_000;
const PING_MS = 15_000;
/** Alerts about something that crashed, failed or was restarted: it wrote a last line. */
const FAILED_RULE =
  /crashloop$|^server\.unit\.failed$|^docker\.container\.(exited|restart)|^job\.failed$/;

/** WatchLog's own images: never readable in demo mode (ADR-111, ADR-167). */
const OWN_IMAGE = /(^|\/)(watchlog-light\/[a-z-]+|watchlog-(agent|backend|web))(:|@|$)/;

const LogsProblem = Type.Object({
  type: Type.String(),
  title: Type.String(),
  status: Type.Integer(),
  detail: Type.Optional(Type.String()),
  instance: Type.Optional(Type.String()),
  code: Type.Optional(Type.String()),
});

export const LogLineSchema = Type.Object({
  ts: Type.Union([Type.String(), Type.Null()]),
  stream: Type.Optional(Type.Union([Type.Literal('stdout'), Type.Literal('stderr')])),
  text: Type.String(),
});
export const LogsAnswerSchema = Type.Object({
  container: Type.String(),
  previous: Type.Boolean(),
  lines: Type.Array(LogLineSchema),
  redacted: Type.Integer(),
  truncated: Type.Boolean(),
  cut: Type.Integer(),
});

const LinesQuery = Type.Optional(
  Type.Integer({ minimum: 1, maximum: MAX_LINES, default: DEFAULT_LINES }),
);
const Errors = {
  400: LogsProblem,
  401: LogsProblem,
  403: LogsProblem,
  404: LogsProblem,
  409: LogsProblem,
  422: LogsProblem,
  429: LogsProblem,
  504: LogsProblem,
};

/** The answer to an error code from the agent, the broker or the checks. */
const ERRORS: Record<string, { status: number; detail: string }> = {
  logs_off: { status: 403, detail: 'Container logs are turned off in Settings' },
  logs_admins_only: {
    status: 403,
    detail: 'Only Owners and Admins may read container logs here. Ask an Admin.',
  },
  logs_disabled: {
    status: 409,
    detail: 'Container logs are turned off for this cluster or host at install time',
  },
  disabled: {
    status: 409,
    detail: 'Container logs are turned off for this cluster or host at install time',
  },
  container_not_found: { status: 422, detail: 'The agent found no such container' },
  no_previous_run: { status: 422, detail: 'This container has no previous run to read' },
  driver_unsupported: {
    status: 422,
    detail: "This container's log driver keeps no logs Docker can read back",
  },
  read_failed: { status: 422, detail: 'The agent could not read the log' },
  no_log_source: {
    status: 422,
    detail:
      'Started outside systemd, pm2 and supervisord: its output goes nowhere WatchLog can read',
  },
  rate_limited: { status: 429, detail: 'Too many log reads; wait a little' },
  no_agent: {
    status: 504,
    detail:
      'No agent picked the request up in 10 s: check that the agent is 0.5.0 or newer and connected',
  },
};

function sendCode(reply: FastifyReply, code: string, detail?: string, retryAfter?: number) {
  const e = ERRORS[code] ?? ERRORS.read_failed!;
  if (retryAfter) reply.header('retry-after', String(retryAfter));
  return reply
    .code(e.status)
    .type(PROBLEM_CONTENT_TYPE)
    .send({
      ...problem(e.status, detail ?? e.detail, reply.request.url),
      code: ERRORS[code] ? (code === 'disabled' ? 'logs_disabled' : code) : 'read_failed',
    });
}

/** Collects chunks into one answer within MAX_ANSWER_BYTES, dropping the oldest lines. */
export class Collected {
  lines: LogLine[] = [];
  redacted = 0;
  cut = 0;
  truncated = false;
  private bytes = 0;

  add(c: LogChunk): void {
    this.redacted += c.redacted ?? 0;
    this.cut += c.cut ?? 0;
    if (c.truncated) this.truncated = true;
    for (const l of c.lines) {
      this.lines.push(l);
      this.bytes += Buffer.byteLength(l.text, 'utf8');
    }
    let drop = 0;
    while (this.bytes > MAX_ANSWER_BYTES && drop < this.lines.length) {
      this.bytes -= Buffer.byteLength(this.lines[drop]!.text, 'utf8');
      drop++;
    }
    if (drop) {
      this.lines.splice(0, drop);
      this.truncated = true;
    }
  }
}

interface Target {
  clusterId: string;
  orgId: string;
  host: string;
  spec: LogSpec;
  kind: 'pod' | 'container' | 'service' | 'process';
  label: string;
}

export const logsRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  settings: SettingsService;
  broker: LogBroker;
  limiter?: LogLimiter;
}> = async (app, { db, settings, broker, limiter = new LogLimiter() }) => {
  const signedIn = requireUser();
  const demoMode = settings.config.demoMode;

  /** The Settings switch for the caller's role, or the error code. */
  async function allowed(request: FastifyRequest): Promise<string | null> {
    const access = await settings.logsAccess();
    if (access === 'off') return 'logs_off';
    if (access === 'admins' && request.user!.role === 'viewer') return 'logs_admins_only';
    return null;
  }

  /** Whether the agent that would read said logs are off at install (its heartbeat). */
  async function turnedOff(clusterId: string, node: string): Promise<boolean> {
    const row = await db
      .selectFrom('agent_instances')
      .select('capabilities')
      .where('cluster_id', '=', clusterId)
      .where('node', '=', node)
      .executeTakeFirst();
    return (row?.capabilities as { logs?: string } | undefined)?.logs === 'off';
  }

  async function serve(
    request: FastifyRequest,
    reply: FastifyReply,
    t: Target,
    agentNode: string,
    body?: (got: Collected) => object,
  ): Promise<FastifyReply> {
    const wantsStream =
      t.spec.follow && (request.headers.accept ?? '').includes('text/event-stream');
    t.spec.follow = wantsStream;
    if (await turnedOff(t.clusterId, agentNode)) return sendCode(reply, 'logs_disabled');
    const userId = request.user!.id;
    const limit = limiter.start(userId, wantsStream);
    if (!limit.ok) return sendCode(reply, 'rate_limited', limit.detail, limit.retryAfter);

    await audit(db, {
      orgId: t.orgId,
      action: 'logs_read',
      actor: actorOf(request),
      details: {
        cluster: t.clusterId,
        kind: t.kind,
        target: t.label,
        lines: t.spec.lines,
        follow: t.spec.follow,
        previous: t.spec.previous,
        via: isInternalCall(request) ? 'mcp' : 'api',
      },
    });

    if (!wantsStream) {
      try {
        return await answerJson(reply, t, body);
      } finally {
        limit.done();
      }
    }
    return stream(request, reply, t, limit.done);
  }

  function answerJson(
    reply: FastifyReply,
    t: Target,
    /** The answer from what was read; the lines themselves by default. */
    body: (got: Collected) => object = (got) => ({
      container: t.spec.container,
      previous: t.spec.previous,
      lines: got.lines,
      redacted: got.redacted,
      truncated: got.truncated,
      cut: got.cut,
    }),
  ): Promise<FastifyReply> {
    return new Promise((resolve) => {
      const got = new Collected();
      let finished = false;
      let leave = () => {};
      const finish = (error?: { code: string; detail?: string }) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        leave();
        if (error) {
          resolve(sendCode(reply, error.code, error.detail));
          return;
        }
        resolve(reply.header('cache-control', 'no-store').send(body(got)));
      };
      // Covers the pick-up wait (10 s, answered by the broker) and the read itself.
      const timer = setTimeout(
        () =>
          finish(
            got.lines.length
              ? undefined
              : { code: 'read_failed', detail: 'The agent did not finish reading in time' },
          ),
        READ_TIMEOUT_MS,
      );
      leave = broker.submit(t.clusterId, t.host, t.spec, {
        chunk: (c) => got.add(c),
        end: (error) => finish(error),
      });
    });
  }

  function stream(
    request: FastifyRequest,
    reply: FastifyReply,
    t: Target,
    release: () => void,
  ): FastifyReply {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    let ended = false;
    const send = (event: string, data: unknown) => {
      if (!ended) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const end = (reason: 'limit' | 'done' | 'error', error?: { code: string; detail?: string }) => {
      if (ended) return;
      send('end', {
        reason,
        ...(error
          ? {
              code: ERRORS[error.code]
                ? error.code === 'disabled'
                  ? 'logs_disabled'
                  : error.code
                : 'read_failed',
              detail: error.detail ?? (ERRORS[error.code] ?? ERRORS.read_failed!).detail,
            }
          : {}),
      });
      ended = true;
      clearTimeout(limitTimer);
      clearInterval(ping);
      leave();
      release();
      res.end();
    };
    const limitTimer = setTimeout(() => end('limit'), FOLLOW_MS);
    const ping = setInterval(() => {
      if (!ended) res.write(': ping\n\n');
    }, PING_MS);
    request.raw.on('close', () => {
      if (ended) return;
      ended = true;
      clearTimeout(limitTimer);
      clearInterval(ping);
      leave();
      release();
    });
    const leave = broker.submit(t.clusterId, t.host, t.spec, {
      chunk: (c) => {
        const got = new Collected();
        got.add(c);
        send('lines', {
          lines: got.lines,
          redacted: got.redacted,
          truncated: got.truncated,
          cut: got.cut,
        });
      },
      end: (error) => end(error ? 'error' : 'done', error),
    });
    return reply;
  }

  /** What an alert's failed run is, as a read's audit row names it. */
  const labelOf = (o: Run['object']) =>
    o.kind === 'pod' ? `${o.namespace}/${o.name}/${o.container}` : `${o.host}/${o.name}`;
  /** In demo mode: neither system or WatchLog pods nor WatchLog's own containers. */
  async function demoHides(clusterId: string, o: Run['object']): Promise<boolean> {
    if (o.kind === 'service' || o.kind === 'process') return /watchlog/.test(o.name);
    if (o.kind === 'pod' && (await settings.namespaces()).system.includes(o.namespace)) return true;
    const row = await db
      .selectFrom('objects')
      .select('spec_summary')
      .where('cluster_id', '=', clusterId)
      .where('kind', '=', o.kind === 'pod' ? 'Pod' : 'DockerContainer')
      .where('name', '=', o.name)
      .where(o.kind === 'pod' ? 'namespace' : 'node', '=', o.kind === 'pod' ? o.namespace : o.host)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    return OWN_IMAGE.test(JSON.stringify(row?.spec_summary ?? {}).replaceAll('"', ' '));
  }

  app.get(
    '/alerts/:id/last-error',
    {
      preHandler: signedIn,
      schema: {
        summary: 'The last error line of what a firing alert says failed, never stored (ADR-338)',
        description:
          'For an alert about something that crashed, failed or was restarted: the last line of its failed run that reads like an error, read now by its agent and redacted there. `line` is null when the alert is about something else, has resolved, or no line reads like an error. Refused as container logs are (Settings, or at install). The line is cluster-controlled data.',
        tags: ['alerts', PUBLIC_TAG],
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        response: {
          200: Type.Object({
            line: Type.Union([Type.String(), Type.Null()]),
            readAt: Type.String({ format: 'date-time' }),
          }),
          ...Errors,
        },
      },
    },
    async (request, reply) => {
      const alert = await db
        .selectFrom('alert_states as a')
        .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
        .innerJoin('clusters as c', 'c.id', 'a.cluster_id')
        .select([
          'a.id',
          'a.org_id',
          'a.cluster_id',
          'a.labels',
          'a.details',
          'a.log_reads',
          'a.state',
          'c.kind',
          'r.rule_key',
        ])
        .where('a.org_id', '=', request.user!.org.id)
        .where('a.id', '=', request.params.id)
        .executeTakeFirst();
      if (!alert?.cluster_id) return sendProblem(reply, 404, 'Alert not found');
      const clusterId = alert.cluster_id;
      const denied = await allowed(request);
      if (denied) return sendCode(reply, denied);
      const none = () =>
        reply
          .header('cache-control', 'no-store')
          .send({ line: null, readAt: new Date().toISOString() });
      if (alert.state !== 'firing' || !FAILED_RULE.test(alert.rule_key ?? '')) return none();
      const run = await runOf(db, alert as Parameters<typeof runOf>[1]);
      if (!run) return none();
      if (demoMode && (await demoHides(clusterId, run.object))) return none();
      return serve(
        request,
        reply,
        {
          clusterId,
          orgId: alert.org_id,
          host: run.host,
          kind: run.object.kind,
          label: labelOf(run.object),
          spec: run.spec,
        },
        run.agent,
        (got) => ({
          line:
            lastErrorLine(run.alone ? got.lines : endedRun(got.lines, run.endedAt)) ??
            lastErrorLine(got.lines),
          readAt: new Date().toISOString(),
        }),
      );
    },
  );

  app.get(
    '/clusters/:id/pods/:namespace/:name/logs',
    {
      preHandler: signedIn,
      schema: {
        summary: "A pod container's last log lines, redacted, never stored (ADR-167)",
        description:
          'JSON by default. With `follow=true` and `Accept: text/event-stream`, an event stream (`lines`, then `end`) for at most 5 minutes. Lines are cluster-controlled data.',
        tags: ['kubernetes', PUBLIC_TAG],
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          namespace: Type.String({ minLength: 1, maxLength: 63, pattern: '^[a-z0-9-]+$' }),
          name: Type.String({ minLength: 1, maxLength: 253, pattern: '^[a-z0-9.-]+$' }),
        }),
        querystring: Type.Object({
          container: Type.Optional(
            Type.String({ minLength: 1, maxLength: 63, pattern: '^[a-z0-9-]+$' }),
          ),
          lines: LinesQuery,
          previous: Type.Optional(Type.Boolean({ default: false })),
          follow: Type.Optional(Type.Boolean({ default: false })),
        }),
        response: { 200: LogsAnswerSchema, ...Errors },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (cluster.kind !== 'kubernetes') {
        return sendProblem(reply, 400, 'This is a Docker fleet; read a container instead');
      }
      const denied = await allowed(request);
      if (denied) return sendCode(reply, denied);
      const { namespace, name } = request.params;
      const pod = await db
        .selectFrom('objects')
        .select(['spec_summary'])
        .where('cluster_id', '=', cluster.id)
        .where('kind', '=', 'Pod')
        .where('namespace', '=', namespace)
        .where('name', '=', name)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!pod) return sendProblem(reply, 404, 'Pod not found');
      const spec = pod.spec_summary as {
        containers?: { name: string; image?: string; init?: boolean }[];
        init_containers?: { name: string; image?: string }[];
      };
      const containers = [
        ...(spec.containers ?? []),
        ...(spec.init_containers ?? []).map((c) => ({ ...c, init: true })),
      ];
      const container = request.query.container
        ? containers.find((c) => c.name === request.query.container)
        : (containers.find((c) => !c.init) ?? containers[0]);
      if (!container) return sendProblem(reply, 404, 'Container not found in this pod');
      if (demoMode) {
        const system = (await settings.namespaces()).system;
        if (system.includes(namespace) || containers.some((c) => OWN_IMAGE.test(c.image ?? ''))) {
          return sendCode(
            reply,
            'logs_off',
            "The demo doesn't show logs of system or WatchLog pods",
          );
        }
      }
      return serve(
        request,
        reply,
        {
          clusterId: cluster.id,
          orgId: cluster.org_id,
          host: '',
          kind: 'pod',
          label: `${namespace}/${name}/${container.name}`,
          spec: {
            namespace,
            pod: name,
            container: container.name,
            previous: request.query.previous ?? false,
            lines: request.query.lines ?? DEFAULT_LINES,
            follow: request.query.follow ?? false,
          },
        },
        'cluster-agent',
      );
    },
  );

  app.get(
    '/clusters/:id/docker/hosts/:host/containers/:name/logs',
    {
      preHandler: signedIn,
      schema: {
        summary: "A Docker container's last log lines, redacted, never stored (ADR-167)",
        description:
          'JSON by default; each line carries its stream (stdout, stderr). With `follow=true` and `Accept: text/event-stream`, an event stream for at most 5 minutes. Lines are cluster-controlled data.',
        tags: ['docker', PUBLIC_TAG],
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          host: Type.String({ minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9._-]+$' }),
          name: Type.String({
            minLength: 1,
            maxLength: 253,
            pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$',
          }),
        }),
        querystring: Type.Object({
          lines: LinesQuery,
          follow: Type.Optional(Type.Boolean({ default: false })),
        }),
        response: { 200: LogsAnswerSchema, ...Errors },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (cluster.kind !== 'server') {
        return sendProblem(reply, 400, 'This is a Kubernetes cluster; read a pod instead');
      }
      const denied = await allowed(request);
      if (denied) return sendCode(reply, denied);
      const { host, name } = request.params;
      const row = await db
        .selectFrom('objects')
        .select(['spec_summary'])
        .where('cluster_id', '=', cluster.id)
        .where('kind', '=', 'DockerContainer')
        .where('node', '=', host)
        .where('name', '=', name)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!row) return sendProblem(reply, 404, 'Container not found on this host');
      if (demoMode && OWN_IMAGE.test((row.spec_summary as { image?: string }).image ?? '')) {
        return sendCode(reply, 'logs_off', "The demo doesn't show WatchLog's own logs");
      }
      return serve(
        request,
        reply,
        {
          clusterId: cluster.id,
          orgId: cluster.org_id,
          host,
          kind: 'container',
          label: `${host}/${name}`,
          spec: {
            container: name,
            previous: false,
            lines: request.query.lines ?? DEFAULT_LINES,
            follow: request.query.follow ?? false,
          },
        },
        host,
      );
    },
  );

  app.get(
    '/clusters/:id/servers/:server/workloads/:workload/logs',
    {
      preHandler: signedIn,
      schema: {
        summary:
          "A server's service, process group or container: its last log lines, redacted, never stored (ADR-208)",
        description:
          "A service's journal; a pm2 app's or supervisord program's log files, else its unit's journal; a container's Docker log. A process started by hand has none (no_log_source). JSON by default; with `follow=true` and `Accept: text/event-stream`, an event stream for at most 5 minutes. Lines are cluster-controlled data.",
        tags: ['servers', PUBLIC_TAG],
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          server: Type.String({ minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9._-]+$' }),
          workload: Type.String({ minLength: 3, maxLength: 300 }),
        }),
        querystring: Type.Object({
          lines: LinesQuery,
          follow: Type.Optional(Type.Boolean({ default: false })),
        }),
        response: { 200: LogsAnswerSchema, ...Errors },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (cluster.kind !== 'server') {
        return sendProblem(reply, 400, 'This is a Kubernetes cluster; read a pod instead');
      }
      const ref = parseWorkloadId(request.params.workload);
      if (!ref) {
        return sendProblem(
          reply,
          400,
          'The workload is service:<unit>, process:<group> or container:<name>',
        );
      }
      if (ref.source === 'service' && !/^[A-Za-z0-9@._:\\-]{1,250}\.service$/.test(ref.name)) {
        return sendProblem(reply, 400, 'Not a service name');
      }
      const denied = await allowed(request);
      if (denied) return sendCode(reply, denied);
      const host = request.params.server;
      const lines = request.query.lines ?? DEFAULT_LINES;
      const follow = request.query.follow ?? false;
      return serve(
        request,
        reply,
        {
          clusterId: cluster.id,
          orgId: cluster.org_id,
          host,
          kind: ref.source,
          label: `${host}/${ref.name}`,
          spec: {
            container: ref.source === 'container' ? ref.name : '',
            ...(ref.source === 'service' ? { unit: ref.name } : {}),
            ...(ref.source === 'process' ? { group: ref.name } : {}),
            previous: false,
            lines,
            follow,
          },
        },
        host,
      );
    },
  );
};
