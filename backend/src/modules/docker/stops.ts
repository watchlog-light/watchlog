// SPDX-License-Identifier: AGPL-3.0-only
// Containers someone stopped (ADR-321): `docker stop`, Compose's stop or the API. 1.23.0 agents
// send Docker's "stop" event as "Stopped" (measured on Docker 27: kill, stop, then die with
// 137 or 143); a container whose process ended by itself sends die alone. Its stored event is
// how a stop on purpose is told from a failure once the agent has moved on.
import type { Database } from '../../db/index.js';

const DAY_MS = 86_400_000;
/** How far back a stop is looked for: the workload page's "stopped since" and its exit. */
export const STOPS_LOOKBACK_MS = 7 * DAY_MS;

/**
 * Each container's latest "Stopped" event of the last 7 days, by cluster and then
 * `host\u0000name`, in Unix seconds. Containers whose agent predates 1.23.0 have none.
 */
export async function containerStops(
  db: Database,
  clusterIds: string[],
  nowMs = Date.now(),
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (!clusterIds.length) return out;
  const since = new Date(nowMs - STOPS_LOOKBACK_MS);
  const rows = await db
    .selectFrom('k8s_events')
    .select(['cluster_id', 'host', 'involved_name'])
    .select((eb) => eb.fn.max('last_ts').as('at'))
    .where('cluster_id', 'in', clusterIds)
    .where('involved_kind', '=', 'Container')
    .where('reason', '=', 'Stopped')
    .where('host', 'is not', null)
    .where('last_ts', '>=', since)
    .where('day', '>=', new Date(Math.floor(since.getTime() / DAY_MS) * DAY_MS))
    .groupBy(['cluster_id', 'host', 'involved_name'])
    .execute();
  for (const r of rows) {
    const one = out.get(r.cluster_id) ?? new Map<string, number>();
    one.set(`${r.host}\u0000${r.involved_name}`, Math.floor(new Date(r.at).getTime() / 1000));
    out.set(r.cluster_id, one);
  }
  return out;
}
