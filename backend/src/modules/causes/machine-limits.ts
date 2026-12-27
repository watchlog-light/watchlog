// SPDX-License-Identifier: AGPL-3.0-only
// GET /clusters/:id/machine-limits (ADR-339): what a node or server has run out of, or waits for,
// with what runs there: inodes, a disk that turned read-only or answers slowly, the connection
// table, connections nobody accepts, open files, stalls and a wrong clock. Only what is at or near
// its limit, so a healthy cluster answers an empty list. Probable cause reads it.
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import type { QuerySeries, VictoriaQueryClient } from '../../lib/victoria.js';
import { PUBLIC_TAG } from '../../openapi/public.js';
import { requireUser } from '../../plugins/auth.js';
import { AGENT_SILENT_MS } from '../alerts/holding.js';
import { ProblemSchema } from '../auth/schemas.js';
import { clusterForOrg } from '../clusters/service.js';
import { CLOCK_WRONG_MS } from '../ingest/heartbeat.js';
import { LIMITS, type Limit, type MachineLimit } from './limits.js';

const HOUR_S = 3600;
const STEP_S = 60;
/** The newest point may be this old: the agent's interval and the storage's delay. */
const FRESH_S = 180;
const MAX_LIMITS = 500;

/** The machine's own series, by the names its agent gives it. */
const M = 'host, node';
const rate = (metric: string, by: string) => `sum by (${by}) (rate(${metric}[5m]))`;

/** Each limit's expression: a series only while it is at or near it. */
export const EXPRS: Record<Exclude<Limit, 'clock'>, string> = {
  inodes: `max by (${M}, mount) (watchlog_node_filesystem_inodes_used_ratio) >= 0.9`,
  // 1 when it turned read-only within the hour, 0.5 when it has been for longer (metrics catalog).
  read_only: `max by (${M}, mount) (watchlog_node_filesystem_readonly * (1 - 0.5 * min_over_time(watchlog_node_filesystem_readonly[1h]))) > 0`,
  conntrack: `max by (${M}) (watchlog_node_conntrack_used_ratio) >= 0.95`,
  not_accepted: `sum by (${M}) (increase(watchlog_node_listen_overflows_total[5m])) >= 1`,
  not_accepted_container: `sum by (${M}, namespace, pod, container) (increase(watchlog_container_listen_overflows_total[5m])) >= 1`,
  waiting: `max by (${M}, source, workload, port) (watchlog_listen_queue) >= 3`,
  open_files: `max by (${M}, namespace, pod, container) (watchlog_container_open_files_ratio) >= 0.8`,
  open_files_group: `max by (${M}, group, unit) (watchlog_process_group_open_files_ratio) >= 0.8`,
  // Milliseconds a request, while the disk has some to do.
  disk_wait: `1000 * ${rate('watchlog_node_disk_io_time_seconds_total', `${M}, dev`)} / (${rate('watchlog_node_disk_ios_total', `${M}, dev`)} > 1) >= 50`,
  io_stall: `${rate('watchlog_node_pressure_seconds_total{resource="io",kind="some"}', M)} >= 0.2`,
  memory_stall: `${rate('watchlog_node_pressure_seconds_total{resource="memory",kind="some"}', M)} >= 0.1`,
  // The kubelet stops measuring a volume once its pod has crashed: its last number stands.
  volume_inodes: `max by (namespace, persistentvolumeclaim) (last_over_time(watchlog_pod_volume_inodes_used_ratio[1h])) >= 0.9`,
};

const QUERY = Object.entries(EXPRS)
  .map(([limit, e]) => `label_set(${e}, "limit", "${limit}")`)
  .join(' or ');

/** A series as a limit: its newest value, and since when it has been there without a break. */
export function limitOf(s: QuerySeries, from: number, to: number): MachineLimit | null {
  const l = s.labels;
  const points = s.points.filter((p): p is [number, number] => p[1] !== null);
  const last = points.at(-1);
  if (!last || last[0] < to - FRESH_S) return null;
  let first = last[0];
  for (let i = points.length - 2; i >= 0 && first - points[i]![0] <= 2 * STEP_S; i--)
    first = points[i]![0];
  const object = l.pod
    ? { kind: 'pod' as const, namespace: l.namespace ?? '', name: l.pod }
    : l.container
      ? { kind: 'container' as const, name: l.container }
      : l.group
        ? { kind: 'process' as const, name: l.group }
        : l.workload
          ? {
              kind: l.source === 'process' ? ('process' as const) : ('service' as const),
              name: l.workload,
            }
          : l.persistentvolumeclaim
            ? {
                kind: 'claim' as const,
                namespace: l.namespace ?? '',
                name: l.persistentvolumeclaim,
              }
            : null;
  const at = l.mount ?? l.dev ?? null;
  return {
    limit: l.limit as Limit,
    machine: l.node || l.host || null,
    at,
    object,
    unit: l.unit || null,
    port: l.port ? Number(l.port) : null,
    value: last[1],
    // From the first point on: it may have begun before.
    since: first <= from + STEP_S ? null : new Date(first * 1000).toISOString(),
  };
}

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

const LimitSchema = Type.Object({
  limit: Type.Unsafe<Limit>(Type.Union(LIMITS.map((c) => Type.Literal(c)))),
  machine: Nullable(Type.String({ description: 'The node or server' })),
  at: Nullable(Type.String({ description: 'The mount point or the disk' })),
  object: Nullable(
    Type.Object({
      kind: Type.Union([
        Type.Literal('pod'),
        Type.Literal('container'),
        Type.Literal('service'),
        Type.Literal('process'),
        Type.Literal('claim'),
      ]),
      name: Type.String(),
      namespace: Type.Optional(Type.String()),
    }),
  ),
  unit: Nullable(Type.String({ description: 'The service a process group belongs to' })),
  port: Nullable(Type.Integer()),
  value: Type.Number({
    description:
      'A share (0 to 1) of what there is, or of the time; milliseconds a request (disk_wait); connections (waiting, not_accepted); seconds ahead, negative when behind (clock)',
  }),
  since: Nullable(
    Type.String({ format: 'date-time', description: 'Null when it began over an hour before' }),
  ),
});

export const machineLimitsRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  victoria: VictoriaQueryClient | null;
  now?: () => number;
}> = async (app, { db, victoria, now = Date.now }) => {
  app.get(
    '/clusters/:id/machine-limits',
    {
      preHandler: requireUser(),
      schema: {
        summary: 'What the nodes or servers have run out of, or wait for (ADR-339)',
        description:
          'Only what is at or near its limit: inodes, read-only disks, the connection table, connections nobody accepts, open files, slow disks, stalls and wrong clocks. Empty when nothing is, and for agents before 1.30.',
        tags: ['causes', PUBLIC_TAG],
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        querystring: Type.Object({
          to: Type.Optional(
            Type.Integer({ minimum: 0, description: 'Unix seconds; now by default' }),
          ),
        }),
        response: {
          200: Type.Object({ limits: Type.Array(LimitSchema) }),
          401: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const today = Math.floor(now() / 1000);
      const to = Math.min(request.query.to ?? today, today);
      const from = to - HOUR_S;
      const [series, clocks] = await Promise.all([
        victoria
          ? victoria
              .queryRange(cluster.scope, QUERY, from, to, STEP_S)
              .catch((err: Error): QuerySeries[] => {
                app.log.warn({ err: err.message }, 'machine limits query failed');
                return [];
              })
          : [],
        // The clock as the agent's last heartbeat had it: about now only.
        to > today - FRESH_S
          ? db
              .selectFrom('agent_instances')
              .select(['node', 'clock_offset_ms'])
              .where('cluster_id', '=', cluster.id)
              .where('mode', '<>', 'cluster')
              .where('last_seen_at', '>', new Date(now() - AGENT_SILENT_MS))
              .where('clock_offset_ms', 'is not', null)
              .execute()
          : [],
      ]);
      const limits = series
        .map((s) => limitOf(s, from, to))
        .filter((l): l is MachineLimit => !!l)
        .sort((a, b) => b.value - a.value);
      for (const c of clocks) {
        const off = Number(c.clock_offset_ms);
        if (Math.abs(off) < CLOCK_WRONG_MS) continue;
        limits.unshift({
          limit: 'clock',
          machine: c.node,
          at: null,
          object: null,
          unit: null,
          port: null,
          value: Math.round(off / 1000),
          since: null,
        });
      }
      return { limits: limits.slice(0, MAX_LIMITS) };
    },
  );
};
