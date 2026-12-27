// SPDX-License-Identifier: AGPL-3.0-only
// GET /clusters/:id/log-findings (ADR-338): what the last log lines of the runs that failed said,
// for this cluster's or fleet's firing alerts: a pattern's code and its few allowed facts, never a
// line. Probable cause reads it; the lines themselves are read on demand (modules/logs).
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import { PUBLIC_TAG } from '../../openapi/public.js';
import { requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { clusterForOrg } from '../clusters/service.js';
import type { SettingsService } from '../settings/service.js';
import { LOG_CODES, type LogCode } from './log-lines.js';
import type { LogSeen } from './log-reader.js';

/** The newest first; a cluster with more failing at once has bigger news than its log lines. */
const MAX_FINDINGS = 500;

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

const FindingSchema = Type.Object({
  alertId: Type.String({ format: 'uuid' }),
  object: Type.Object({
    kind: Type.Union([
      Type.Literal('pod'),
      Type.Literal('container'),
      Type.Literal('service'),
      Type.Literal('process'),
    ]),
    name: Type.String(),
    namespace: Type.Optional(Type.String({ description: "A pod's namespace" })),
    container: Type.Optional(Type.String({ description: "A pod's container" })),
    host: Type.Optional(Type.String({ description: 'The server' })),
  }),
  workload: Nullable(Type.Object({ kind: Type.String(), name: Type.String() })),
  unit: Nullable(Type.String({ description: "The service a process group's log is from" })),
  code: Type.Unsafe<LogCode>(Type.Union(LOG_CODES.map((c) => Type.Literal(c)))),
  facts: Type.Object({
    port: Type.Optional(Type.Integer()),
    path: Type.Optional(Type.String()),
    line: Type.Optional(Type.Integer()),
    name: Type.Optional(Type.String({ description: "A variable's name, never its value" })),
    host: Type.Optional(Type.String()),
    table: Type.Optional(Type.String()),
    column: Type.Optional(Type.String()),
    database: Type.Optional(Type.String()),
    module: Type.Optional(Type.String()),
    app: Type.Optional(Type.String()),
    why: Type.Optional(Type.String()),
    heap: Type.Optional(Type.String()),
    limitBytes: Type.Optional(Type.Integer()),
    readOnly: Type.Optional(Type.Integer()),
  }),
  last: Type.Boolean({
    description: "It was the run's last error, and the process ended right after it",
  }),
  endedAt: Nullable(Type.String({ format: 'date-time' })),
  exitCode: Nullable(Type.Integer()),
  readAt: Nullable(Type.String({ format: 'date-time' })),
});

export const logFindingsRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  settings: SettingsService;
}> = async (app, { db, settings }) => {
  app.get(
    '/clusters/:id/log-findings',
    {
      preHandler: requireUser(),
      schema: {
        summary: 'What the last log lines of failed runs said, as codes (ADR-338)',
        description:
          "For the firing alerts about something that crashed: the pattern its last log lines matched and a few facts (a port, a path, a variable's name, a host, a table). Never a line, a value or a password. Empty when container logs are off, or for Admins only, in Settings.",
        tags: ['causes', PUBLIC_TAG],
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        response: {
          200: Type.Object({ findings: Type.Array(FindingSchema) }),
          401: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if ((await settings.logsAccess()) !== 'all') return { findings: [] };
      const rows = await db
        .selectFrom('alert_states')
        .select(['id', 'labels', 'log_seen', 'log_read_at'])
        .where('org_id', '=', cluster.org_id)
        .where('cluster_id', '=', cluster.id)
        .where('state', '=', 'firing')
        .where('log_seen', 'is not', null)
        .orderBy('log_read_at', 'desc')
        .limit(MAX_FINDINGS)
        .execute();
      return {
        findings: rows.map((r) => {
          const s = r.log_seen as unknown as LogSeen;
          const l = r.labels as Record<string, string>;
          return {
            alertId: r.id,
            object: s.object,
            workload:
              l.workload && l.workload_kind ? { kind: l.workload_kind, name: l.workload } : null,
            unit: s.object.kind === 'process' ? (l.unit ?? null) : null,
            code: s.code,
            facts: s.facts,
            last: s.last,
            endedAt: s.endedAt,
            exitCode: s.exitCode,
            readAt: r.log_read_at ? new Date(r.log_read_at).toISOString() : null,
          };
        }),
      };
    },
  );
};
