// SPDX-License-Identifier: AGPL-3.0-only
// "Served by" (ADR-290): what a monitor can be linked to, checked when it is saved, named for
// the pages, searched for the add page's picker, and suggested from what the agents already
// know of the address's host:
//   - an Ingress's host: the cluster-agent sends, with each Service, the Ingress hosts that
//     route to it, and the workloads behind it ("matched from its Ingress");
//   - on a Server fleet, nginx's server names and Traefik's router rules: each server's agent
//     sends the hosts they route and the service, process group or container behind each
//     ("matched from nginx", "matched from Traefik").
// The thing must be the organisation's: its cluster under RLS, and the object in it.
import { sql } from 'kysely';
import { Type, type Static } from 'typebox';
import type { Database } from '../../db/index.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { WORKLOAD_KINDS } from '../kubernetes/views.js';
import {
  SERVED_BY_KINDS,
  SERVED_BY_PLATFORM,
  servedByOf,
  type ServedBy,
  type ServedBySource,
} from './why.js';

const lits = <T extends readonly string[]>(values: T) =>
  Type.Union(values.map((v) => Type.Literal(v))) as unknown as ReturnType<
    typeof Type.Unsafe<T[number]>
  >;
const SOURCES = ['ingress', 'traefik', 'nginx'] as const;

// One object, not a union: Fastify's removeAdditional would strip one kind's fields while
// trying another branch.
export const ServedByBodyS = Type.Object(
  {
    kind: lits(SERVED_BY_KINDS),
    clusterId: Type.String({ format: 'uuid' }),
    /** workload, service: the namespace. */
    namespace: Type.Optional(Type.String({ minLength: 1, maxLength: 253 })),
    /** workload: Deployment, StatefulSet, DaemonSet… */
    workloadKind: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
    /** workload, service, unit, process, container: its name. */
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 253 })),
    /** unit, process, container: the server it runs on. */
    host: Type.Optional(Type.String({ minLength: 1, maxLength: 253 })),
    /** application: its id. */
    id: Type.Optional(Type.String({ format: 'uuid' })),
    /** Where a suggestion came from; absent when a person picked it. */
    source: Type.Optional(lits(SOURCES)),
  },
  { additionalProperties: false },
);
export type ServedByBody = Static<typeof ServedByBodyS>;

export const ServedByOutS = Type.Object({
  kind: lits(SERVED_BY_KINDS),
  clusterId: Type.String(),
  clusterName: Type.String(),
  clusterKind: Type.String(),
  namespace: Type.Optional(Type.String()),
  workloadKind: Type.Optional(Type.String()),
  /** What to show: `shop/checkout-api`, `nginx.service`, an application's name. */
  name: Type.String(),
  host: Type.Optional(Type.String()),
  id: Type.Optional(Type.String()),
  source: Type.Optional(lits(SOURCES)),
  /** The thing isn't there any more (deleted or renamed): the link stays until it is changed. */
  gone: Type.Boolean(),
});
export type ServedByOut = Static<typeof ServedByOutS>;

type Cluster = { id: string; name: string; kind: string };

/** The body as a link, checked against the organisation's things; or what is wrong. */
export async function checkServedBy(
  db: Database,
  orgId: string,
  body: ServedByBody,
): Promise<{ value: ServedBy } | { error: string }> {
  const value = servedByOf(body);
  if (!value) return { error: 'Served by needs the thing: its cluster, name and where it runs' };
  const cluster = await db
    .selectFrom('clusters')
    .select(['id', 'name', 'kind'])
    .where('org_id', '=', orgId)
    .where('id', '=', value.clusterId)
    .executeTakeFirst();
  if (!cluster) return { error: 'Served by names a cluster or fleet that is not one of yours' };
  const platform = SERVED_BY_PLATFORM[value.kind];
  if (platform !== 'any' && platform !== cluster.kind) {
    return {
      error:
        platform === 'kubernetes'
          ? `A ${value.kind} is a Kubernetes thing; ${cluster.name} is a server fleet`
          : `A server's ${value.kind} belongs to a server fleet; ${cluster.name} is a Kubernetes cluster`,
    };
  }
  if (
    value.kind === 'workload' &&
    !(WORKLOAD_KINDS as readonly string[]).includes(value.workloadKind)
  ) {
    return { error: `Unknown workload kind ${value.workloadKind}` };
  }
  if (!(await exists(db, value))) {
    return { error: `${nameOf(value, null)} isn't in ${cluster.name}` };
  }
  return { value };
}

/** Whether the linked thing is there now. */
async function exists(db: Database, s: ServedBy): Promise<boolean> {
  const object = (kind: string, namespace: string | null, name: string, node?: string) =>
    db
      .selectFrom('objects')
      .select('id')
      .where('cluster_id', '=', s.clusterId)
      .where('kind', '=', kind)
      .$if(namespace !== null, (q) => q.where('namespace', '=', namespace!))
      .$if(node !== undefined, (q) => q.where('node', '=', node!))
      .where('name', '=', name)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
  switch (s.kind) {
    case 'workload':
      return !!(await object(s.workloadKind, s.namespace, s.name));
    case 'service':
      return !!(await object('Service', s.namespace, s.name));
    case 'container':
      return !!(await object('DockerContainer', null, s.name, s.host));
    case 'unit':
    case 'process':
      // Services and process groups are series, not rows: their server must be the fleet's.
      return !!(await db
        .selectFrom('agent_instances')
        .select('id')
        .where('cluster_id', '=', s.clusterId)
        .where('node', '=', s.host)
        .executeTakeFirst());
    case 'application':
      return !!(await db
        .selectFrom('integrations')
        .select('id')
        .where('cluster_id', '=', s.clusterId)
        .where('id', '=', s.id)
        .executeTakeFirst());
  }
}

/** What to show for a linked thing. */
function nameOf(s: ServedBy, appName: string | null): string {
  switch (s.kind) {
    case 'workload':
    case 'service':
      return `${s.namespace}/${s.name}`;
    case 'application':
      return appName ?? 'An application';
    default:
      return s.name;
  }
}

/** A link as the pages show it, with its cluster and whether the thing is still there. */
function out(
  s: ServedBy,
  cluster: Cluster,
  gone: boolean,
  appName: string | null = null,
): ServedByOut {
  return {
    kind: s.kind,
    clusterId: s.clusterId,
    clusterName: cluster.name,
    clusterKind: cluster.kind,
    ...('namespace' in s ? { namespace: s.namespace } : {}),
    ...('workloadKind' in s ? { workloadKind: s.workloadKind } : {}),
    name: nameOf(s, appName),
    ...('host' in s ? { host: s.host } : {}),
    ...('id' in s ? { id: s.id } : {}),
    ...(s.source ? { source: s.source } : {}),
    gone,
  };
}

/** Each stored link, named, by monitor id; a link whose cluster is gone shows nothing. */
export async function describeServedBy(
  db: Database,
  orgId: string,
  rows: { id: string; served_by: unknown }[],
): Promise<Map<string, ServedByOut>> {
  const links = rows
    .map((r) => [r.id, servedByOf(r.served_by)] as const)
    .filter((x): x is readonly [string, ServedBy] => x[1] !== null);
  const outMap = new Map<string, ServedByOut>();
  if (!links.length) return outMap;
  const clusters = new Map(
    (
      await db
        .selectFrom('clusters')
        .select(['id', 'name', 'kind'])
        .where('org_id', '=', orgId)
        .where(
          'id',
          'in',
          links.map(([, s]) => s.clusterId),
        )
        .execute()
    ).map((c) => [c.id, c]),
  );
  const appIds = links.flatMap(([, s]) => (s.kind === 'application' ? [s.id] : []));
  const apps = new Map(
    appIds.length
      ? (
          await db
            .selectFrom('integrations')
            .select(['id', 'name'])
            .where('org_id', '=', orgId)
            .where('id', 'in', appIds)
            .execute()
        ).map((a) => [a.id, a.name])
      : [],
  );
  await Promise.all(
    links.map(async ([id, s]) => {
      const cluster = clusters.get(s.clusterId);
      if (!cluster) return;
      const appName = s.kind === 'application' ? (apps.get(s.id) ?? null) : null;
      outMap.set(id, out(s, cluster, !(await exists(db, s)), appName));
    }),
  );
  return outMap;
}

/** Search results at most. */
export const THINGS_MAX = 20;

/**
 * Things whose name contains `q`, for the picker: Kubernetes workloads and Services, Docker
 * containers and applications from PostgreSQL; a server's services and process groups from
 * their series (the last hour), one query per fleet.
 */
export async function findThings(
  db: Database,
  victoria: VictoriaQueryClient | null | undefined,
  orgId: string,
  q: string,
): Promise<ServedByOut[]> {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [];
  const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const clusters = await db
    .selectFrom('clusters')
    .select(['id', 'name', 'kind'])
    .where('org_id', '=', orgId)
    .execute();
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const [objects, apps] = await Promise.all([
    db
      .selectFrom('objects')
      .select(['cluster_id', 'kind', 'namespace', 'name', 'node'])
      .where('org_id', '=', orgId)
      .where('kind', 'in', [
        ...WORKLOAD_KINDS.filter((k) => k !== 'Job'),
        'Service',
        'DockerContainer',
      ])
      .where('deleted_at', 'is', null)
      .where(sql<string>`lower(name)`, 'like', like)
      .orderBy('name')
      .limit(THINGS_MAX)
      .execute(),
    db
      .selectFrom('integrations')
      .select(['id', 'cluster_id', 'name'])
      .where('org_id', '=', orgId)
      .where(sql<string>`lower(name)`, 'like', like)
      .orderBy('name')
      .limit(THINGS_MAX)
      .execute(),
  ]);
  const found: ServedByOut[] = [];
  for (const o of objects) {
    const c = byId.get(o.cluster_id);
    if (!c) continue;
    const s: ServedBy =
      o.kind === 'Service'
        ? { kind: 'service', clusterId: c.id, namespace: o.namespace, name: o.name }
        : o.kind === 'DockerContainer'
          ? { kind: 'container', clusterId: c.id, host: o.node, name: o.name }
          : {
              kind: 'workload',
              clusterId: c.id,
              namespace: o.namespace,
              workloadKind: o.kind,
              name: o.name,
            };
    found.push(out(s, c, false));
  }
  for (const a of apps) {
    const c = byId.get(a.cluster_id);
    if (c) found.push(out({ kind: 'application', clusterId: c.id, id: a.id }, c, false, a.name));
  }
  if (victoria) {
    const re = needle.replace(/[.*+?^${}()|[\]\\"]/g, '\\$&');
    await Promise.all(
      clusters
        .filter((c) => c.kind === 'server')
        .map(async (c) => {
          const scope = authorisedScope(c.id);
          const [units, groups] = await Promise.all([
            victoria
              .query(
                scope,
                `group by (host, unit) (last_over_time(watchlog_service_memory_working_set_bytes{unit=~"(?i).*${re}.*"}[1h]))`,
              )
              .catch(() => []),
            victoria
              .query(
                scope,
                `group by (host, group) (last_over_time(watchlog_process_group_memory_rss_bytes{group=~"(?i).*${re}.*"}[1h]))`,
              )
              .catch(() => []),
          ]);
          for (const u of units.slice(0, THINGS_MAX)) {
            const { host, unit } = u.labels;
            if (host && unit) {
              found.push(out({ kind: 'unit', clusterId: c.id, host, name: unit }, c, false));
            }
          }
          for (const g of groups.slice(0, THINGS_MAX)) {
            const { host, group } = g.labels;
            if (host && group) {
              found.push(out({ kind: 'process', clusterId: c.id, host, name: group }, c, false));
            }
          }
        }),
    );
  }
  // Names that start with it first, then the shorter ones.
  const starts = (n: string) => (n.toLowerCase().split('/').pop()!.startsWith(needle) ? 0 : 1);
  return found
    .sort((a, b) => starts(a.name) - starts(b.name) || a.name.length - b.name.length)
    .slice(0, THINGS_MAX);
}

/** Suggestions from each side at most. */
const SUGGESTIONS_MAX = 5;

/**
 * What already serves `host`, as the agents report it: the Services an Ingress routes that
 * host to (the workload behind it when the agent names one), then what a fleet's nginx or
 * Traefik routes it to on a server. Only the organisation's own; empty when nothing matches.
 */
export async function suggestionsFor(
  db: Database,
  orgId: string,
  host: string,
): Promise<ServedByOut[]> {
  const name = host.trim().toLowerCase().replace(/\.$/, '');
  if (!name) return [];
  const rows = await db
    .selectFrom('objects as o')
    .innerJoin('clusters as c', 'c.id', 'o.cluster_id')
    .select([
      'o.cluster_id',
      'o.namespace',
      'o.name',
      'o.status_summary',
      'c.name as cluster_name',
      'c.kind as cluster_kind',
    ])
    .where('o.org_id', '=', orgId)
    .where('o.kind', '=', 'Service')
    .where('o.deleted_at', 'is', null)
    .where(sql<boolean>`o.status_summary->'hosts' ? ${name}`)
    .limit(SUGGESTIONS_MAX)
    .execute();
  const source: ServedBySource = 'ingress';
  const ingress = rows.map((r) => {
    const cluster = { id: r.cluster_id, name: r.cluster_name, kind: r.cluster_kind };
    const workloads = (r.status_summary as { workloads?: { kind?: unknown; name?: unknown }[] })
      .workloads;
    const w = Array.isArray(workloads)
      ? workloads.find((x) => typeof x?.kind === 'string' && typeof x.name === 'string')
      : undefined;
    const s: ServedBy = w
      ? {
          kind: 'workload',
          clusterId: r.cluster_id,
          namespace: r.namespace,
          workloadKind: w.kind as string,
          name: w.name as string,
          source,
        }
      : { kind: 'service', clusterId: r.cluster_id, namespace: r.namespace, name: r.name, source };
    return out(s, cluster, false);
  });
  return [...ingress, ...(await fleetSuggestions(db, orgId, name))];
}

/**
 * The fleets' routes for `host` (ADR-290): what its nginx or Traefik routes it to on a server,
 * from the server agents' inventory. One thing once, by its first source.
 */
async function fleetSuggestions(db: Database, orgId: string, host: string): Promise<ServedByOut[]> {
  const rows = await db
    .selectFrom('served_routes as r')
    .innerJoin('clusters as c', 'c.id', 'r.cluster_id')
    .select([
      'r.cluster_id',
      'r.node',
      'r.kind',
      'r.name',
      'r.source',
      'c.name as cluster_name',
      'c.kind as cluster_kind',
    ])
    .where('r.org_id', '=', orgId)
    .where('c.org_id', '=', orgId)
    .where('c.kind', '=', 'server')
    .where('r.host', '=', host)
    .where('r.kind', 'in', ['unit', 'process', 'container'])
    .where('r.source', 'in', ['nginx', 'traefik'])
    .orderBy('c.name')
    .orderBy('r.node')
    .orderBy('r.kind')
    .orderBy('r.name')
    .orderBy('r.source')
    .limit(4 * SUGGESTIONS_MAX)
    .execute();
  const seen = new Set<string>();
  const found: ServedByOut[] = [];
  for (const r of rows) {
    const key = `${r.cluster_id}\0${r.node}\0${r.kind}\0${r.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cluster = { id: r.cluster_id, name: r.cluster_name, kind: r.cluster_kind };
    const s: ServedBy = {
      kind: r.kind as 'unit' | 'process' | 'container',
      clusterId: r.cluster_id,
      host: r.node,
      name: r.name,
      source: r.source as ServedBySource,
    };
    found.push(out(s, cluster, false));
    if (found.length === SUGGESTIONS_MAX) break;
  }
  return found;
}
