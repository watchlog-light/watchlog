// SPDX-License-Identifier: AGPL-3.0-only
// GET /overview/all/replay (1.14.0, Vitals' replay): the last 24 hours of the org's problems as
// their alerts' episodes, from the history WatchLog already keeps (alert_states: one row per
// episode, when it fired and when it resolved). Each episode names what it was about as the
// live map does (alertSubject, the tiles' own mapping) and its title as the live problem row
// words it. Nothing is made up: a problem with no alert (a pod's state, a disk filling) has no
// past here, an alert silenced or held back is left out as the live map leaves it out, and an
// episode of a cluster that is gone is dropped.
import type { Database } from '../../db/index.js';
import { clustersForOrg } from '../clusters/service.js';
import {
  alertSubject,
  type Alert,
  type ClusterKind,
  type Integration,
  type SubjectContext,
} from './problems.js';
import { resolvedTitle, type ClusterRef, type Kind, type Subject } from './service.js';

/** The replay's window: the last 24 hours. */
export const REPLAY_MS = 86_400_000;
/** At most this many episodes, the newest first; `truncated` says when there were more. */
export const REPLAY_MAX = 1000;

export interface Episode {
  alertId: string;
  cluster: ClusterRef;
  /** What it was about as the map names it; none when its labels name nothing with a page. */
  subjects: Subject[];
  severity: 'critical' | 'warning';
  title: string;
  from: string;
  /** Null while it is still firing. */
  to: string | null;
}

export interface Replay {
  from: string;
  to: string;
  episodes: Episode[];
  truncated: boolean;
}

export async function buildReplay(input: {
  db: Database;
  orgId: string;
  kind: Kind;
  nowMs: number;
}): Promise<Replay> {
  const { db, orgId, kind, nowMs } = input;
  const from = new Date(nowMs - REPLAY_MS);
  const to = new Date(nowMs);
  const { rows } = await clustersForOrg(db, orgId);
  const refs = new Map<string, ClusterRef>(
    rows
      .map((c) => ({
        id: c.id,
        name: c.name,
        kind: (c.kind === 'server' ? 'server' : 'kubernetes') as ClusterKind,
      }))
      .filter((c) => kind === 'all' || c.kind === kind)
      .map((c) => [c.id, c]),
  );
  const ids = [...refs.keys()];
  const empty = { from: from.toISOString(), to: to.toISOString(), episodes: [], truncated: false };
  if (!ids.length) return empty;

  const [found, integrationRows] = await Promise.all([
    db
      .selectFrom('alert_states')
      .innerJoin('alert_rules', 'alert_rules.id', 'alert_states.rule_id')
      .select([
        'alert_states.id',
        'alert_states.cluster_id',
        'alert_states.rule_id',
        'alert_rules.rule_key',
        'alert_rules.default_key',
        'alert_rules.name',
        'alert_states.severity',
        'alert_states.labels',
        'alert_states.details',
        'alert_states.started_at',
        'alert_states.fired_at',
        'alert_states.resolved_at',
      ])
      .where('alert_states.org_id', '=', orgId)
      .where('alert_states.cluster_id', 'in', ids)
      // It fired (pending ones never were problems) before now, and was still open in the window.
      .where('alert_states.fired_at', 'is not', null)
      .where('alert_states.fired_at', '<=', to)
      .where((eb) =>
        eb.or([
          eb.and([
            eb('alert_states.state', '=', 'firing'),
            eb('alert_states.resolved_at', 'is', null),
          ]),
          eb.and([
            eb('alert_states.state', '=', 'resolved'),
            eb('alert_states.resolved_at', '>', from),
          ]),
        ]),
      )
      // As the live map: never a silenced or held-back alert.
      .where('alert_states.silenced', '=', false)
      .where('alert_states.held', '=', false)
      .orderBy('alert_states.fired_at', 'desc')
      .orderBy('alert_states.id', 'desc')
      .limit(REPLAY_MAX + 1)
      .execute(),
    db
      .selectFrom('integrations')
      .select(['id', 'name', 'type', 'cluster_id'])
      .where('org_id', '=', orgId)
      .where('cluster_id', 'in', ids)
      .execute() as Promise<Integration[]>,
  ]);
  const ctx: SubjectContext = { integrations: new Map(integrationRows.map((i) => [i.id, i])) };
  const episodes = found.slice(0, REPLAY_MAX).map((r): Episode => {
    // Read by `cluster_id in ids`: never an organisation's own (cluster-less) alert.
    const clusterId = r.cluster_id!;
    const cluster = refs.get(clusterId)!;
    const a: Alert = {
      id: r.id,
      clusterId,
      ruleId: r.rule_id,
      ruleKey: r.rule_key,
      defaultKey: r.default_key,
      ruleName: r.name,
      severity: r.severity,
      silenced: false,
      labels: r.labels as Record<string, string>,
      details: r.details as Record<string, unknown>,
      startedAt: r.started_at,
      firedAt: r.fired_at,
    };
    const subject = alertSubject(a, cluster, ctx);
    const subjects = subject ? [subject] : [];
    // Two access points that overlap: both are the problem's (as the live tiles).
    if (subject && a.labels.device && a.labels.other)
      subjects.push({ ...subject, name: a.labels.other, id: null });
    return {
      alertId: r.id,
      cluster,
      subjects,
      severity: r.severity === 'critical' ? 'critical' : 'warning',
      title: resolvedTitle(r, cluster, nowMs),
      from: r.fired_at!.toISOString(),
      to: r.resolved_at ? r.resolved_at.toISOString() : null,
    };
  });
  return { ...empty, episodes, truncated: found.length > REPLAY_MAX };
}
