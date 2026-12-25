// SPDX-License-Identifier: AGPL-3.0-only
// Down monitors as problems (ADR-290). A monitor is a problem while its uptime.down alert
// fires (not held: a checker cut off says nothing about the site; not silenced), or while it is
// down with no such alert at all: the rule is off, and the sidebar counts it (ADR-334):
//   - in a cluster's or fleet's Problems when it is linked to something there or checked from
//     there, worded as its alert is and explained as that thing would be (the Why);
//   - on "All clusters and fleets" and Vitals (`/overview/all`), every one of them, with the
//     clusters it belongs to;
//   - in the Everything scope's Problems (GET /problems/all), each once: in its first linked
//     cluster's list, or on its own when it is linked to none (`unlinkedUptimeProblems`).
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { alertText } from '../alerts/text.js';
import { finishProblem, type Problem, type RawProblem } from '../overview/problems.js';
import { formatSubject } from '../causes/subject.js';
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
      'r.id as rule_id',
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

type Down = Omit<Awaited<ReturnType<typeof firingDown>>[number], 'alert_id' | 'rule_id'> & {
  alert_id: string | null;
  rule_id: string | null;
};

/** Monitors that are down with no uptime.down alert open, in the firing ones' shape. */
async function quietDown(db: Database, orgId: string, clusterId?: string): Promise<Down[]> {
  const rows = await db
    .selectFrom('uptime_monitors as m')
    .leftJoin('uptime_incidents as i', (j) =>
      j.onRef('i.monitor_id', '=', 'm.id').on('i.kind', '=', 'down').on('i.ended_at', 'is', null),
    )
    .select([
      'm.id',
      'm.name',
      'm.target',
      'm.served_by',
      'm.checker_cluster_id',
      'm.state_error',
      'm.state_since',
      'i.why',
    ])
    .where('m.org_id', '=', orgId)
    .where('m.state', '=', 'down')
    .where('m.paused_at', 'is', null)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('alert_states as a')
            .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
            .select('a.id')
            .where('a.org_id', '=', orgId)
            .where('r.rule_key', '=', UPTIME_DOWN)
            .where('a.state', '=', 'firing')
            .where(sql<boolean>`a.labels->>'monitor_id' = m.id::text`),
        ),
      ),
    )
    .$if(clusterId !== undefined, (q) =>
      q.where((eb) =>
        eb.or([
          eb('m.checker_cluster_id', '=', clusterId!),
          eb(sql<string>`m.served_by->>'clusterId'`, '=', clusterId!),
        ]),
      ),
    )
    .orderBy('m.state_since')
    .execute();
  return rows.map(({ state_since, ...m }) => ({
    ...m,
    alert_id: null,
    rule_id: null,
    rule_name: 'Uptime monitor down',
    labels: { monitor_id: m.id, monitor: m.name },
    details: { target: m.target, error: m.state_error },
    started_at: state_since,
    fired_at: null,
  }));
}

/** Every down monitor, or one cluster's: with its alert, then without one. */
const allDown = async (db: Database, orgId: string, clusterId?: string): Promise<Down[]> => {
  const [firing, quiet] = await Promise.all([
    firingDown(db, orgId, clusterId),
    quietDown(db, orgId, clusterId),
  ]);
  return [...firing, ...quiet];
};

/**
 * The down monitors that belong in this cluster's Problems: critical, firing alerts that open
 * the monitor. One linked to something here is explained as that thing (`causeSubject`).
 */
export async function uptimeProblems(
  db: Database,
  orgId: string,
  cluster: { id: string; name: string },
  now: number,
): Promise<RawProblem[]> {
  const rows = await allDown(db, orgId, cluster.id);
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
  const rows = await allDown(db, orgId);
  return rows
    .filter((r) => !seen.has(r.id))
    .map((r) =>
      finishProblem(downProblem(r, 'Uptime', now, null), {
        platform: 'server',
        clusterName: 'Uptime',
      }),
    );
}

function downProblem(
  r: Down,
  clusterName: string,
  now: number,
  causeSubject: Problem['causeSubject'],
): RawProblem {
  const why = storedWhy(r.why);
  const text = alertText({
    ruleKey: UPTIME_DOWN,
    ruleName: r.rule_name,
    labels: r.labels as Record<string, string>,
    details: r.details as Record<string, unknown>,
    cluster: { name: clusterName },
    now,
  });
  return {
    id: r.alert_id ? `alert:${r.alert_id}` : `object:Monitor:${r.id}`,
    source: r.alert_id ? 'alert' : 'object',
    severity: 'critical',
    type: 'other',
    title: text.title,
    why: text.why || null,
    since: (r.fired_at ?? r.started_at).toISOString(),
    alertId: r.alert_id,
    object: null,
    related: 0,
    ruleKey: UPTIME_DOWN,
    rule: { id: r.rule_id, key: UPTIME_DOWN, name: r.rule_name },
    labels: r.labels as Record<string, string>,
    facts: {
      ...(r.details as Record<string, unknown>),
      target: r.target,
      ...(r.state_error ? { error: r.state_error } : {}),
    },
    monitorId: r.id,
    causeSubject,
    // What serves it and explains it is the same row (rows.ts).
    ...(causeSubject || shownWhy(why)
      ? { joins: { subject: causeSubject ? formatSubject(causeSubject) : why!.subject } }
      : {}),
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
  /** Null when the rule is off: the monitor is down and no alert says so. */
  alertId: string | null;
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
  const rows = await allDown(db, orgId);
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
