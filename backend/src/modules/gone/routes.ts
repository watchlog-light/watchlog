// SPDX-License-Identifier: AGPL-3.0-only
// GET /clusters/:id/gone (ADR-367): what a container, a pod or a workload was that no longer
// exists, for its own page. Any member, by session. 404 when nothing of it is kept any more, or
// when it is still there.
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import { requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { clusterForOrg } from '../clusters/service.js';
import type { ClusterKind } from '../egress/inventory.js';
import { readGone, type GoneAsk } from './read.js';

const Null = Type.Null();
const Text = Type.Union([Type.String(), Null]);
const At = Type.Union([Type.String({ format: 'date-time' }), Null]);
const Name = Type.Optional(Type.String({ minLength: 1, maxLength: 253 }));

export const GoneSchema = Type.Object({
  name: Type.String(),
  where: Type.String({ description: 'Its server, or its namespace' }),
  workloadKind: Text,
  image: Text,
  compose: Type.Union([Type.Object({ project: Type.String(), service: Text }), Null]),
  owner: Type.Union([Type.Object({ kind: Type.String(), name: Type.String() }), Null], {
    description: 'The workload a pod belonged to',
  }),
  from: At,
  to: At,
  ranMs: Type.Union([Type.Number(), Null]),
  end: Type.Union([
    Type.Object({
      how: Type.Union([
        Type.Literal('exited'),
        Type.Literal('stopped'),
        Type.Literal('killed'),
        Type.Literal('memory'),
        Type.Literal('finished'),
        Type.Literal('failed'),
        Type.Literal('deleted'),
      ]),
      code: Type.Union([Type.Integer(), Null]),
    }),
    Null,
  ]),
  tried: Type.Union([
    Type.Object({
      count: Type.Integer(),
      places: Type.Array(
        Type.Object({
          key: Type.String(),
          name: Type.String(),
          kind: Type.String(),
          port: Type.Integer(),
          through: Type.Union([Type.Boolean(), Null]),
        }),
      ),
    }),
    Null,
  ]),
  alike: Type.Integer({
    description: 'More of the same image that day, on the same server or in the same namespace',
  }),
  onMap: Type.Union([
    Type.Object({
      range: Type.Union([Type.Literal('24h'), Type.Literal('7d'), Type.Literal('30d')]),
      runs: Type.Integer(),
    }),
    Null,
  ]),
});

export const goneRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  victoria: VictoriaQueryClient | null;
  now?: () => number;
}> = async (app, { db, victoria, now = Date.now }) => {
  app.get(
    '/clusters/:id/gone',
    {
      preHandler: requireUser(),
      schema: {
        summary: 'What something was that is gone',
        description:
          'A container (`host`, `name`), a pod (`namespace`, `name`) or a workload (`namespace` or `host`, `workloadKind`, `name`) that no longer exists: when it ran, from what image, how it ended, what it tried to reach, and how many more like it ran that day. Only what is kept is there; 404 when nothing is. By session.',
        tags: ['clusters'],
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        querystring: Type.Object({
          kind: Type.Union([
            Type.Literal('container'),
            Type.Literal('pod'),
            Type.Literal('workload'),
          ]),
          name: Type.String({ minLength: 1, maxLength: 253 }),
          host: Name,
          namespace: Name,
          workloadKind: Type.Optional(
            Type.Union([
              Type.Literal('Deployment'),
              Type.Literal('StatefulSet'),
              Type.Literal('DaemonSet'),
              Type.Literal('Job'),
              Type.Literal('CronJob'),
              Type.Literal('Pod'),
              Type.Literal('Service'),
              Type.Literal('ProcessGroup'),
            ]),
          ),
        }),
        response: {
          200: GoneSchema,
          400: ProblemSchema,
          401: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const row = await clusterForOrg(db, orgId, request.params.id);
      if (!row || (row.kind !== 'kubernetes' && row.kind !== 'server')) {
        return sendProblem(reply, 404, 'Cluster not found');
      }
      const ask = askOf(request.query);
      if (!ask) return sendProblem(reply, 400, 'Say which: its server or its namespace');
      const cluster = { id: row.id, kind: row.kind as ClusterKind, scope: row.scope };
      const gone = await readGone({ db, victoria, orgId, cluster, nowMs: now() }, ask);
      return gone ?? (await sendProblem(reply, 404, 'Nothing is kept of it'));
    },
  );
};

function askOf(q: {
  kind: 'container' | 'pod' | 'workload';
  name: string;
  host?: string;
  namespace?: string;
  workloadKind?: string;
}): GoneAsk | null {
  const { name, host, namespace, workloadKind } = q;
  if (q.kind === 'container') return host ? { kind: 'container', host, name } : null;
  if (q.kind === 'pod' || workloadKind === 'Pod')
    return namespace ? { kind: 'pod', namespace, name } : null;
  if (!workloadKind) return null;
  if (workloadKind === 'Service' || workloadKind === 'ProcessGroup')
    return host ? { kind: 'unit', host, workloadKind, name } : null;
  return namespace ? { kind: 'workload', namespace, workloadKind, name } : null;
}
