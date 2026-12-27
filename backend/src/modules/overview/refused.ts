// SPDX-License-Identifier: AGPL-3.0-only
// Workloads that want pods the cluster refuses to make (a quota, an admission rule, a missing
// service account; ADR-337). No pod exists to look at, and while the old ones serve no alert
// fires: only the controller's FailedCreate event says it. A row needs both, the event said in
// the last 20 minutes (a controller retries at most that far apart) and the workload short now.
import type { Kysely } from 'kysely';
import type { DB } from '../../db/types.js';
import type { AttentionItem } from '../kubernetes/views.js';

export const REFUSED_RECENT_MS = 20 * 60_000;
/** As the Pending and unavailable alerts wait: a rollout may bump into a quota for a moment. */
export const REFUSED_AFTER_MS = 5 * 60_000;

interface Status {
  replicas?: number;
  ready?: number;
  updated?: number;
  desired?: number;
}

/** Pods a workload has of its newest version, and how many it wants. */
export function shortOf(
  kind: string,
  spec: { replicas?: number },
  st: Status,
): { made: number; desired: number } | null {
  const desired = kind === 'DaemonSet' ? (st.desired ?? 0) : (spec.replicas ?? 0);
  const made =
    kind === 'Deployment' || kind === 'DaemonSet'
      ? (st.updated ?? st.ready ?? 0)
      : (st.replicas ?? 0);
  return desired > 0 && made < desired ? { made, desired } : null;
}

/** Each cluster's workloads whose pods are refused now. */
export async function refusedWorkloads(
  db: Kysely<DB>,
  clusterIds: string[],
  nowMs: number,
  namespaces?: string[],
): Promise<Map<string, AttentionItem[]>> {
  const out = new Map<string, AttentionItem[]>();
  if (!clusterIds.length) return out;
  let q = db
    .selectFrom('k8s_events')
    .select(['cluster_id', 'namespace', 'involved_kind', 'involved_name', 'message'])
    .select((eb) => [eb.fn.min('first_ts').as('first'), eb.fn.max('last_ts').as('last')])
    .where('cluster_id', 'in', clusterIds)
    .where('last_ts', '>', new Date(nowMs - REFUSED_RECENT_MS))
    .where('reason', '=', 'FailedCreate')
    .where('involved_kind', 'in', ['ReplicaSet', 'StatefulSet', 'DaemonSet'])
    .groupBy(['cluster_id', 'namespace', 'involved_kind', 'involved_name', 'message']);
  if (namespaces) q = q.where('namespace', 'in', namespaces);
  const events = await q.execute();
  // One per workload: when its first refusal was, and what the newest says.
  const found = new Map<string, { first: number; last: number; message: string }>();
  const keyOf = (e: { cluster_id: string; namespace: string; kind: string; name: string }) =>
    `${e.cluster_id}\u0000${e.namespace}\u0000${e.kind}\u0000${e.name}`;
  for (const e of events) {
    // A Deployment's ReplicaSet is named after it, with the version's hash.
    const rs = e.involved_kind === 'ReplicaSet';
    const name = rs ? e.involved_name.replace(/-[a-z0-9]+$/, '') : e.involved_name;
    const kind = rs ? 'Deployment' : e.involved_kind;
    const key = keyOf({ cluster_id: e.cluster_id, namespace: e.namespace, kind, name });
    const first = new Date(e.first).getTime();
    const last = new Date(e.last).getTime();
    const had = found.get(key);
    found.set(key, {
      first: Math.min(first, had?.first ?? first),
      last: Math.max(last, had?.last ?? last),
      message: had && had.last > last ? had.message : e.message,
    });
  }
  const names = [...new Set([...found.keys()].map((k) => k.split('\u0000')[3]!))];
  if (!names.length) return out;
  const rows = await db
    .selectFrom('objects')
    .select(['cluster_id', 'kind', 'namespace', 'name', 'spec_summary', 'status_summary'])
    .where('cluster_id', 'in', clusterIds)
    .where('source', '=', 'kubernetes')
    .where('kind', 'in', ['Deployment', 'StatefulSet', 'DaemonSet'])
    .where('name', 'in', names)
    .where('deleted_at', 'is', null)
    .execute();
  for (const o of rows) {
    const e = found.get(
      keyOf({
        cluster_id: o.cluster_id,
        namespace: o.namespace ?? '',
        kind: o.kind,
        name: o.name,
      }),
    );
    if (!e || nowMs - e.first < REFUSED_AFTER_MS) continue;
    const short = shortOf(
      o.kind,
      o.spec_summary as { replicas?: number },
      o.status_summary as Status,
    );
    if (!short) continue;
    out.set(o.cluster_id, [
      ...(out.get(o.cluster_id) ?? []),
      {
        severity: 'warning',
        kind: 'CreateRefused',
        objectKind: 'Workload',
        namespace: o.namespace,
        name: o.name,
        workloadKind: o.kind,
        detail: e.message,
        since: new Date(e.first).toISOString(),
        facts: { made: short.made, desired: short.desired, message: e.message },
      },
    ]);
  }
  return out;
}
