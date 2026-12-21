// SPDX-License-Identifier: AGPL-3.0-only
// A service that was stopped (ADR-321). systemd reports it inactive, so the agent no longer lists
// it: only running, starting and failed units are workloads. What is left of it is the event the
// agent sends when a unit leaves the list without failing ("Stopped"), so its page can say
// "stopped since <time>" instead of "not found". A unit that failed stays listed as failed.
import type { Database } from '../../db/index.js';
import { isSystemUnit, type Workload } from './workloads.js';

const DAY_MS = 86_400_000;
/** How far back a stopped service's event is looked for. */
export const SERVICE_STOP_LOOKBACK_MS = 7 * DAY_MS;

/**
 * When a service the agent no longer reports was stopped, Unix seconds: its newest event of the
 * last 7 days is "Stopped" (not "Failed" or a restart). null otherwise.
 */
export async function serviceStoppedAt(
  db: Database,
  clusterId: string,
  host: string,
  unit: string,
  nowMs = Date.now(),
): Promise<number | null> {
  const since = new Date(nowMs - SERVICE_STOP_LOOKBACK_MS);
  const row = await db
    .selectFrom('k8s_events')
    .select(['reason', 'last_ts'])
    .where('cluster_id', '=', clusterId)
    .where('host', '=', host)
    .where('involved_kind', '=', 'Service')
    .where('involved_name', '=', unit)
    .where('last_ts', '>=', since)
    .where('day', '>=', new Date(Math.floor(since.getTime() / DAY_MS) * DAY_MS))
    .orderBy('last_ts', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.reason === 'Stopped' ? Math.floor(row.last_ts.getTime() / 1000) : null;
}

/** A stopped service as its page shows it: nothing runs, nothing is wrong. */
export function stoppedService(unit: string, at: number): Workload {
  return {
    id: `service:${unit}`,
    source: 'service',
    name: unit,
    unit: null,
    note: null,
    state: 'inactive · dead',
    problem: null,
    cpuCores: null,
    memoryBytes: null,
    memoryLimitBytes: null,
    instances: 0,
    ports: [],
    restarts24h: null,
    lastExitCode: null,
    system: isSystemUnit(unit),
    runs: null,
    cpuLimitCores: null,
    changedAt: at,
    expected: null,
    parent: null,
    stoppedAt: at,
  };
}
