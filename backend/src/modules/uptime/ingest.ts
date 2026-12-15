// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's ingest (ADR-290), inside the ingest plugin and its token check:
//   GET  /ingest/v1/uptime/work     the Cloud prober's monitors, long-polled with If-None-Match
//   POST /ingest/v1/uptime/results  checks from the prober, or from a collector (cluster token)
// The prober has its own token (WATCHLOG_PROBER_TOKEN), good for these two routes only. A
// collector's work comes in its configuration's `uptime` section instead.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Type, type Static } from 'typebox';
import { sendProblem } from '../../lib/problem.js';
import { ProblemSchema } from '../auth/schemas.js';
import type { CheckResult, UptimeEngine } from './engine.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The request came with the Cloud prober's token (ADR-290). */
    uptimeProber: boolean;
  }
}

export const PROBER_URLS: readonly string[] = [
  '/ingest/v1/uptime/work',
  '/ingest/v1/uptime/results',
];
const MAX_WAIT_S = 60;
const MAX_RESULTS = 1000;
const MAX_BODY_BYTES = 1 << 20;

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Whether `token` is one of the prober's (the current one, or the one being replaced). */
export function proberTokenMatches(token: string, tokens: readonly string[]): boolean {
  if (!tokens.length || !token) return false;
  const d = digest(token);
  let ok = false;
  // Compared in constant time against each, every time: no early exit to time.
  for (const t of tokens) ok = timingSafeEqual(d, digest(t)) || ok;
  return ok;
}

const Str = (max: number) => Type.String({ maxLength: max });
const Ms = Type.Number({ minimum: 0, maximum: 3_600_000 });

const CertS = Type.Object(
  {
    names: Type.Optional(Type.Array(Str(253), { maxItems: 100 })),
    subject: Type.Optional(Str(1000)),
    issuer: Type.Optional(Str(1000)),
    issuerOrg: Type.Optional(Str(300)),
    notBefore: Type.Optional(Type.Integer()),
    notAfter: Type.Optional(Type.Integer()),
    fingerprint: Type.Optional(Str(64)),
    chain: Type.Optional(Str(20)),
    nameMismatch: Type.Optional(Type.Array(Str(253), { maxItems: 100 })),
  },
  { additionalProperties: true },
);

export const ResultS = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    at_ms: Type.Integer({ minimum: 0 }),
    ok: Type.Boolean(),
    error_kind: Type.Optional(Str(40)),
    error: Type.Optional(Str(1000)),
    status: Type.Optional(Type.Integer({ minimum: 0, maximum: 999 })),
    total_ms: Type.Optional(Ms),
    dns_ms: Type.Optional(Ms),
    connect_ms: Type.Optional(Ms),
    tls_ms: Type.Optional(Ms),
    first_byte_ms: Type.Optional(Ms),
    keyword_found: Type.Optional(Type.Boolean()),
    redirects: Type.Optional(Type.Integer({ minimum: 0, maximum: 10 })),
    cert: Type.Optional(CertS),
  },
  { additionalProperties: true },
);

const ResultsBody = Type.Object({
  /** The prober: whether its own reference checks pass (false: nothing it saw counts). */
  network_ok: Type.Optional(Type.Boolean()),
  /** A collector: its server ('' on Kubernetes). */
  host: Type.Optional(Type.String({ maxLength: 253, pattern: '^[A-Za-z0-9._-]*$' })),
  results: Type.Array(ResultS, { maxItems: MAX_RESULTS }),
});

const WorkItemS = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  target: Type.String(),
  timeout_s: Type.Number(),
  expect_min: Type.Number(),
  expect_max: Type.Number(),
  keyword: Type.Optional(Type.String()),
  interval_s: Type.Number(),
  down_after: Type.Number(),
});

export function registerUptimeIngest(
  app: FastifyInstance,
  engine: UptimeEngine,
  /** Cloud: the prober's work route. The demo checks from its agents only. */
  prober: boolean,
): void {
  if (prober) registerWork(app, engine);
  registerResults(app, engine);
}

function registerWork(app: FastifyInstance, engine: UptimeEngine): void {
  app.get(
    '/uptime/work',
    {
      schema: {
        summary: "The Cloud prober's monitors (long-poll with If-None-Match)",
        tags: ['ingest'],
        hide: true,
        querystring: Type.Object({
          wait: Type.Optional(Type.Integer({ minimum: 0, maximum: MAX_WAIT_S })),
        }),
        response: {
          200: Type.Object({
            version: Type.String(),
            monitors: Type.Array(WorkItemS),
            trials: Type.Array(WorkItemS),
          }),
          304: Type.Null(),
          401: ProblemSchema,
          403: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      if (!request.uptimeProber) {
        return sendProblem(reply, 403, 'Only the WatchLog Cloud prober fetches this');
      }
      const { wait = 0 } = request.query as { wait?: number };
      const known = (request.headers['if-none-match'] ?? '').replace(/^W\/|"/g, '');
      let work = await engine.cloudWork();
      if (wait > 0 && known && known === work.version) {
        const aborted = new AbortController();
        request.raw.on('close', () => aborted.abort());
        await engine.waitForWork(wait * 1000, aborted.signal);
        if (aborted.signal.aborted) return reply;
        work = await engine.cloudWork();
      }
      reply.header('etag', `"${work.version}"`).header('cache-control', 'no-store');
      if (known && known === work.version) return reply.code(304).send(null);
      return work;
    },
  );
}

function registerResults(app: FastifyInstance, engine: UptimeEngine): void {
  app.post<{ Body: Static<typeof ResultsBody> }>(
    '/uptime/results',
    {
      bodyLimit: MAX_BODY_BYTES,
      schema: {
        summary: 'Uptime checks, from the Cloud prober or an integrations collector',
        tags: ['ingest'],
        hide: true,
        body: ResultsBody,
        response: {
          200: Type.Object({ taken: Type.Number(), dropped: Type.Number() }),
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
        },
      },
    },
    async (request) => {
      const results = request.body.results as CheckResult[];
      if (request.uptimeProber) {
        return engine.take(
          { kind: 'prober', networkOk: request.body.network_ok !== false },
          results,
        );
      }
      const owner = request.ingestOwner!;
      return engine.take(
        {
          kind: 'collector',
          orgId: owner.orgId,
          clusterId: owner.clusterId,
          host: request.body.host ?? '',
        },
        results,
      );
    },
  );
}
