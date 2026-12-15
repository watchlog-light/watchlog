// SPDX-License-Identifier: AGPL-3.0-only
// Down monitors as problems (ADR-290). A monitor is a problem while its uptime.down alert
// fires (not held: a checker cut off says nothing about the site; not silenced):
//   - in a cluster's or fleet's Problems when it is linked to something there or checked from
//     there, worded as its alert is and explained as that thing would be (the Why);
//   - on "All clusters and fleets" and Vitals (`/overview/all`), every one of them, with the
//     clusters it belongs to;
//   - in the Everything scope's Problems (GET /problems/all), each once: in its first linked
//     cluster's list, or on its own when it is linked to none (`unlinkedUptimeProblems`).
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { alertText } from '../alerts/text.js';
import type { Problem } from '../overview/problems.js';
import { describeServedBy, type ServedByOut } from './served-by.js';
import { servedByOf, shownWhy, storedWhy, whyJob } from './why.js';

/** uptime/alerts.ts's UPTIME_DOWN, named here so the Overview doesn't load the alert engine. */
const UPTIME_DOWN = 'uptime.down';

/** The firing uptime.down alerts with their monitors, the org's (RLS) and these clusters'. */
function firingDown(db: Database, orgId: string, clusterId?: string) {
  return db
    .selectFrom('alert_states as a')
    .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
    .innerJoin('uptime_monitors as m', (j) =>
      j.on(sql<string>`m.id::text`, '=', sql<string>`a.labels->>'monitor_id'`),
    )
    .leftJoin('uptime_incidents as i', (j) =>
      j.onRef('i.monitor_id', '=', 'm.id').on('i.kind', '=', 'down').on('i.ended_at', 'is', null),
    )
    .select([
      'a.id as alert_id',
      'a.labels',
      'a.details',
      'a.started_at',
      'a.fired_at',
      'r.name as rule_name',
      'm.id',
      'm.name',
      'm.target',
      'm.served_by',
      'm.checker_cluster_id',
      'm.state_error',
      'i.why',
    ])
    .where('a.org_id', '=', orgId)
    .where('m.org_id', '=', orgId)
    .where('a.cluster_id', 'is', null)
    .where('r.rule_key', '=', UPTIME_DOWN)
    .where('a.state', '=', 'firing')
    .where('a.held', '=', false)
    .where('a.silenced', '=', false)
    .where('m.paused_at', 'is', null)
    .$if(clusterId !== undefined, (q) =>
      q.where((eb) =>
        eb.or([
          eb('m.checker_cluster_id', '=', clusterId!),
          eb(sql<string>`m.served_by->>'clusterId'`, '=', clusterId!),
        ]),
      ),
    )
    .orderBy('a.fired_at')
    .execute();
}

/**
 * The down monitors that belong in this cluster's Problems: critical, firing alerts that open
 * the monitor. One linked to something here is explained as that thing (`causeSubject`).
 */
export async function uptimeProblems(
  db: Database,
  orgId: string,
  cluster: { id: string; name: string },
  now: number,
): Promise<Problem[]> {
  const rows = await firingDown(db, orgId, cluster.id);
  return Promise.all(
    rows.map(async (r) => {
      const link = servedByOf(r.served_by);
      const job = link && link.clusterId === cluster.id ? await whyJob(db, link) : null;
      return downProblem(r, cluster.name, now, job?.subject ?? null);
    }),
  );
}

/**
 * The down monitors that no cluster's Problems lists (`seen`: the monitors already there), for
 * the Everything scope's Problems. Their alerts have no cluster, so no cause is worked out.
 */
export async function unlinkedUptimeProblems(
  db: Database,
  orgId: string,
  now: number,
  seen: ReadonlySet<string>,
): Promise<Problem[]> {
  const rows = await firingDown(db, orgId);
  return rows.filter((r) => !seen.has(r.id)).map((r) => downProblem(r, 'Uptime', now, null));
}

function downProblem(
  r: Awaited<ReturnType<typeof firingDown>>[number],
  clusterName: string,
  now: number,
  causeSubject: Problem['causeSubject'],
): Problem {
  const text = alertText({
    ruleKey: UPTIME_DOWN,
    ruleName: r.rule_name,
    labels: r.labels as Record<string, string>,
    details: r.details as Record<string, unknown>,
    cluster: { name: clusterName },
    now,
  });
  return {
    id: `alert:${r.alert_id}`,
    source: 'alert',
    severity: 'critical',
    type: 'other',
    title: text.title,
    why: text.why || null,
    since: (r.fired_at ?? r.started_at).toISOString(),
    alertId: r.alert_id,
    object: null,
    related: 0,
    ruleKey: UPTIME_DOWN,
    monitorId: r.id,
    causeSubject,
  };
}

export interface ClusterRef {
  id: string;
  name: string;
  kind: 'kubernetes' | 'server';
}

/** One down monitor on "All clusters and fleets" and Vitals. */
export interface DownMonitor {
  monitorId: string;
  name: string;
  target: string;
  since: string;
  alertId: string;
  /** What the check found. */
  error: string | null;
  /** Its Why, while one is found. */
  why: { state: 'likely' | 'possible'; text: string } | null;
  servedBy: ServedByOut | null;
  /** The agents' cluster or fleet that checks it; null for WatchLog Cloud. */
  checkedFrom: ClusterRef | null;
  /** The clusters whose Problems also list it: linked there, or checked from there. */
  clusters: ClusterRef[];
}

/** Every down monitor of the org, the longest down first. */
export async function downMonitors(
  db: Database,
  orgId: string,
  refs: Map<string, ClusterRef>,
): Promise<DownMonitor[]> {
  const rows = await firingDown(db, orgId);
  if (!rows.length) return [];
  const served = await describeServedBy(db, orgId, rows);
  return rows.map((r) => {
    const s = served.get(r.id) ?? null;
    const w = shownWhy(storedWhy(r.why));
    const checkedFrom = r.checker_cluster_id ? (refs.get(r.checker_cluster_id) ?? null) : null;
    const linked = s ? (refs.get(s.clusterId) ?? null) : null;
    const clusters = [linked, checkedFrom].filter(
      (c, i, all): c is ClusterRef => !!c && all.findIndex((x) => x?.id === c.id) === i,
    );
    return {
      monitorId: r.id,
      name: r.name,
      target: r.target,
      since: (r.fired_at ?? r.started_at).toISOString(),
      alertId: r.alert_id,
      error: r.state_error,
      why: w ? { state: w.state as 'likely' | 'possible', text: w.text } : null,
      servedBy: s,
      checkedFrom,
      clusters,
    };
  });
}
