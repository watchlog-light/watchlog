// SPDX-License-Identifier: AGPL-3.0-only
// Everything the checks look at for one cluster or fleet (SPEC §4.20), read from what is
// already stored: the agents' reports and heartbeats, the cluster's nodes and pods, the
// Applications, what was deployed in the last minutes and what is known as normal. Runs inside
// the cluster's organisation (withOrg); nothing here asks a server anything.
import { sql, type Selectable } from 'kysely';
import type { Database } from '../../db/index.js';
import type { Clusters } from '../../db/types.js';
import { AGENT_SILENT_MS } from '../alerts/holding.js';
import { watchlogComponents } from '../servicemap/graph.js';
import { versionAtLeast } from '../servers/routes.js';
import { systemNamespaces, type NamespaceSettings } from '../settings/service.js';
import {
  STALE_MS,
  TRIES_STALE_MS,
  type Look,
  type Machine,
  type OpenApplication,
  type OpenFinding,
  type StoredClusterReport,
  type StoredReport,
  type StoredTries,
  type Workload,
} from './judge.js';
import type { PortVisits } from './ingest.js';
import { outwardOf } from './outward.js';
import type { ListsSource } from './lists/current.js';
import type { Lists } from './lists/types.js';

/** The first version whose agents look. */
export const SECURITY_FROM = '1.32.0';
const DAY_MS = 86_400_000;
/** A server whose agent has been silent this long isn't part of the fleet any more. */
export const GONE_MS = 7 * DAY_MS;
/** A deploy explains what is new for this long. */
const DEPLOYED_MS = 10 * 60_000;

export interface GatherDeps {
  db: Database;
  lists: ListsSource;
  /** The system namespaces of Settings. */
  namespaces: () => Promise<NamespaceSettings>;
  learningDays: number;
}

/** What is asked before a cluster's own transaction begins: both have connections of their own. */
export interface Given {
  lists: Lists | null;
  namespaces: NamespaceSettings | null;
  learningDays: number;
}
export const given = async (deps: GatherDeps, cluster: ClusterRow): Promise<Given> => ({
  lists: (await deps.lists.current()) ?? null,
  namespaces: cluster.kind === 'kubernetes' ? await deps.namespaces() : null,
  learningDays: deps.learningDays,
});

export type ClusterRow = Pick<Selectable<Clusters>, 'id' | 'org_id' | 'kind'>;

interface AgentRow {
  node: string;
  mode: string;
  agent_version: string;
  last_seen_at: Date;
  capabilities: unknown;
}
interface ReportRow {
  report: unknown;
  visits: unknown;
  first_at: Date;
  received_at: Date;
  logins_at: Date | null;
  changes_at: Date | null;
  programs_at: Date | null;
}
interface TriesRow {
  report: unknown;
  received_at: Date;
}

/** True for a released agent that is too old to look; a development build is never called old. */
const isOld = (version: string) =>
  /^v?\d+\.\d+\.\d+/.test(version) &&
  !/^v?0\.0\.0/.test(version) &&
  !versionAtLeast(version, SECURITY_FROM);

/** Why there is no look at a machine (or by the cluster agent); null when there is one. */
export function blindOf(
  agent: Pick<AgentRow, 'agent_version' | 'last_seen_at'> | undefined,
  report: Pick<ReportRow, 'received_at'> | undefined,
  now: Date,
  none = 'no-agent',
): string | null {
  if (!agent) return none;
  if (now.getTime() - agent.last_seen_at.getTime() > AGENT_SILENT_MS) return 'silent';
  if (report && now.getTime() - report.received_at.getTime() <= STALE_MS) return null;
  return isOld(agent.agent_version) ? 'old-agent' : 'waiting';
}

const visitedPorts = (visits: unknown): ReadonlySet<number> =>
  new Set(
    Object.entries((visits ?? {}) as Record<string, PortVisits>)
      .filter(([, v]) => v.at !== undefined)
      .map(([port]) => Number(port)),
  );

/** Whether an agent counts connections and bytes: an old kernel has no hook for the bytes. */
function flowsOf(agent: AgentRow | undefined): Machine['flows'] {
  const { ebpf, ebpf_reason: reason } = (agent?.capabilities ?? {}) as Record<string, unknown>;
  if (ebpf !== 'enabled') return 'none';
  return typeof reason === 'string' && reason.includes('no byte counts') ? 'no-bytes' : 'ok';
}

function machineOf(
  node: string,
  agent: AgentRow | undefined,
  report: ReportRow | undefined,
  tries: TriesRow | undefined,
  now: Date,
): Machine {
  const blind = blindOf(agent, report, now);
  const told = tries && now.getTime() - tries.received_at.getTime() <= TRIES_STALE_MS;
  return {
    node,
    blind,
    report: blind ? null : ((report?.report ?? null) as StoredReport | null),
    visited: visitedPorts(report?.visits),
    firstAt: report?.first_at ?? now,
    loginsAt: report?.logins_at ?? null,
    changesAt: report?.changes_at ?? null,
    programsAt: report?.programs_at ?? null,
    flows: flowsOf(agent),
    tries: !blind && told ? (tries.report as StoredTries) : null,
  };
}

/** Everything `judge` needs for one cluster; null when it never had an agent. */
export async function gather(
  db: Database,
  given: Given,
  cluster: ClusterRow,
  now: Date,
): Promise<Look | null> {
  const kubernetes = cluster.kind === 'kubernetes';
  const [agents, reports, state, seen, places, markers, tries, said, open, born, attacks] =
    await Promise.all([
      db
        .selectFrom('agent_instances')
        .select(['node', 'mode', 'agent_version', 'last_seen_at', 'capabilities'])
        .where('cluster_id', '=', cluster.id)
        .execute(),
      db
        .selectFrom('security_reports')
        .select([
          'node',
          'report',
          'visits',
          'first_at',
          'received_at',
          'logins_at',
          'changes_at',
          'programs_at',
        ])
        .where('cluster_id', '=', cluster.id)
        .execute(),
      db
        .selectFrom('security_state')
        .select(['started_at', 'logins_at', 'changes_at', 'programs_at'])
        .where('cluster_id', '=', cluster.id)
        .executeTakeFirst(),
      db
        .selectFrom('security_seen')
        .select(['kind', 'key', 'first_seen', 'known_at'])
        .where('cluster_id', '=', cluster.id)
        .execute(),
      db
        .selectFrom('security_seen')
        .select('key')
        .distinct()
        .where('org_id', '=', cluster.org_id)
        .where('kind', '=', 'image')
        .where('known_at', 'is not', null)
        .execute(),
      db
        .selectFrom('change_markers')
        .select('target')
        .distinct()
        .where('cluster_id', '=', cluster.id)
        .where('kind', 'in', ['image', 'recreate', 'rollout'])
        .where('ts', '>=', new Date(now.getTime() - DEPLOYED_MS))
        .execute(),
      db
        .selectFrom('security_tries')
        .select(['node', 'report', 'received_at'])
        .where('cluster_id', '=', cluster.id)
        .execute(),
      db
        .selectFrom('security_expected')
        .select(['about', 'created_at'])
        .where('cluster_id', '=', cluster.id)
        .orderBy('created_at')
        .execute(),
      db
        .selectFrom('security_findings')
        .select(['code', 'level', 'key', 'facts', 'about', 'first_seen'])
        .where('cluster_id', '=', cluster.id)
        .where('ended_at', 'is', null)
        .execute(),
      newlyMade(db, cluster, now),
      sql<{ opened_at: Date; ended_at: Date | null; ids: string[] }>`
        SELECT opened_at, ended_at,
               jsonb_path_query_array(items, '$[*] ? (@.link == "sign" || @.link == "linked").id') AS ids
          FROM security_incidents
         WHERE cluster_id = ${cluster.id} AND (how IS NULL OR how <> 'ours')
         ORDER BY ended_at NULLS LAST`.execute(db),
    ]);
  if (agents.length === 0 && reports.length === 0) return null;
  const byNode = new Map(reports.map((r) => [r.node, r]));
  const turnedAway = new Map(tries.map((t) => [t.node, t]));
  const own = new Set<string>();
  let machines: Machine[];
  let workloads: Workload[] = [];
  let applications: OpenApplication[] = [];
  let system: ReadonlySet<string> = new Set();
  const clusterAgent = agents
    .filter((a) => a.mode === 'cluster')
    .sort((a, b) => b.last_seen_at.getTime() - a.last_seen_at.getTime())[0];
  if (kubernetes) {
    const [nodes, pods, apps] = await Promise.all([
      db
        .selectFrom('objects')
        .select('name')
        .where('cluster_id', '=', cluster.id)
        .where('kind', '=', 'Node')
        .where('deleted_at', 'is', null)
        .execute(),
      podWorkloads(db, cluster.id),
      openApplications(db, cluster, now),
    ]);
    const agentOf = new Map(agents.filter((a) => a.mode === 'node').map((a) => [a.node, a]));
    machines = nodes
      .map((n) =>
        machineOf(n.name, agentOf.get(n.name), byNode.get(n.name), turnedAway.get(n.name), now),
      )
      .sort(byName);
    workloads = pods;
    applications = apps;
    system = given.namespaces ? systemNamespaces(given.namespaces, []) : system;
    for (const id of watchlogComponents(
      pods.map((w) => ({
        id: `${w.namespace}/${w.kind}/${w.name}`,
        group: w.namespace,
        name: w.name,
        images: w.images,
      })),
    ))
      own.add(id);
  } else {
    machines = agents
      .filter((a) => a.mode !== 'cluster' && now.getTime() - a.last_seen_at.getTime() < GONE_MS)
      .map((a) => machineOf(a.node, a, byNode.get(a.node), turnedAway.get(a.node), now))
      .sort(byName);
    for (const id of watchlogComponents(
      machines.flatMap((m) =>
        (m.report?.containers ?? []).map((c) => ({
          id: `${m.node}/${c.name}`,
          group: m.node,
          name: c.name,
          images: [c.image ?? ''],
        })),
      ),
    ))
      own.add(id);
  }
  const clusterReport = byNode.get('');
  const clusterBlind = kubernetes
    ? blindOf(clusterAgent, clusterReport, now, 'no-cluster-agent')
    : null;
  // Security began when the first look came in: what was there before it is normal.
  const looks = reports.filter((r) => !(r.report as { off?: boolean }).off);
  const earliest = (of: (r: ReportRow) => Date | null) => {
    const times = looks.flatMap((r) => of(r)?.getTime() ?? []);
    return times.length > 0 ? new Date(Math.min(...times)) : null;
  };
  const images = new Map(workloads.map((w) => [`${w.namespace}/${w.kind}/${w.name}`, w.images]));
  const outward = await outwardOf(db, cluster, now, (who) => {
    if (who.namespace !== undefined) {
      const at = `${who.namespace}/${who.name}`;
      return {
        images: images.get(`${who.namespace}/${who.kind}/${who.name}`) ?? [],
        made: born.get(`${who.kind} ${at}`),
      };
    }
    const its = machines.flatMap((m) =>
      (m.report?.containers ?? [])
        // A Compose service is named without its project and number.
        .filter((c) => (who.project ? c.project === who.project : m.node === who.node))
        .filter((c) => c.name === who.name || (!!who.project && c.name.includes(who.name))),
    );
    // One more replica of an old service doesn't make it new.
    const made = its.map((c) => born.get(`container ${c.name}`));
    return {
      images: its.map((c) => c.image ?? ''),
      ...(made.every((d) => d) ? { made: made[0] } : {}),
    };
  });
  return {
    side: kubernetes ? 'kubernetes' : 'servers',
    now,
    machines,
    cluster:
      kubernetes && !clusterBlind ? ((clusterReport?.report ?? null) as StoredClusterReport) : null,
    clusterBlind,
    workloads,
    applications,
    systemNamespaces: system,
    own,
    lists: given.lists,
    startedAt: state?.started_at ?? earliest((r) => r.first_at),
    loginsAt: state?.logins_at ?? earliest((r) => r.logins_at),
    changesAt: state?.changes_at ?? earliest((r) => r.changes_at),
    programsAt: state?.programs_at ?? earliest((r) => r.programs_at),
    learningDays: given.learningDays,
    seen: new Map(
      seen.map((s) => [
        `${s.kind} ${s.key}`,
        { firstSeen: s.first_seen, known: s.known_at !== null },
      ]),
    ),
    knownPlaces: new Set(places.map((p) => p.key)),
    deployed: new Set(markers.map((m) => m.target)),
    born,
    outward,
    // The newest time of each: a later answer covers what came in between.
    expected: new Map(said.flatMap((e) => e.about.map((a) => [a, e.created_at] as const))),
    inside: attacks.rows.find((a) => !a.ended_at)?.opened_at ?? null,
    over: new Map(
      attacks.rows.flatMap(({ ended_at, ids }) =>
        ended_at ? ids.map((id) => [id, ended_at] as const) : [],
      ),
    ),
    open: new Map(
      open.map((f) => [
        `${f.code} ${f.key}`,
        {
          code: f.code as OpenFinding['code'],
          level: f.level as OpenFinding['level'],
          key: f.key,
          facts: f.facts as Record<string, unknown>,
          about: f.about,
          firstSeen: f.first_seen,
        },
      ]),
    ),
  };
}

const byName = (a: Machine, b: Machine) => a.node.localeCompare(b.node);

/**
 * The workloads and containers that WatchLog has known for less than a day, by the names
 * programs.ts gives them. One that is made anew keeps its name's first time.
 */
async function newlyMade(
  db: Database,
  cluster: ClusterRow,
  now: Date,
): Promise<ReadonlyMap<string, Date>> {
  const { rows } = await sql<{ kind: string; namespace: string; name: string; born: Date }>`
    SELECT kind, namespace, name, min(created_at) AS born
      FROM objects
     WHERE cluster_id = ${cluster.id}
       AND (kind IN ('Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'DockerContainer')
            OR (kind = 'Pod' AND coalesce(spec_summary->'workload'->>'kind', 'Pod') = 'Pod'))
     GROUP BY 1, 2, 3
    HAVING min(created_at) > ${new Date(now.getTime() - DAY_MS)}`.execute(db);
  return new Map(
    rows.map((r) => [
      r.kind === 'DockerContainer' ? `container ${r.name}` : `${r.kind} ${r.namespace}/${r.name}`,
      r.born,
    ]),
  );
}

/** The cluster's running workloads with their images, from its pods. */
export async function podWorkloads(db: Database, clusterId: string): Promise<Workload[]> {
  const { rows } = await sql<{
    namespace: string;
    kind: string | null;
    name: string | null;
    images: (string | null)[];
  }>`
    SELECT o.namespace,
           o.spec_summary->'workload'->>'kind' AS kind,
           o.spec_summary->'workload'->>'name' AS name,
           array_agg(DISTINCT c->>'image') AS images
      FROM objects o
      LEFT JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(o.spec_summary->'containers') = 'array'
                  THEN o.spec_summary->'containers' ELSE '[]'::jsonb END) c ON true
     WHERE o.cluster_id = ${clusterId} AND o.kind = 'Pod' AND o.deleted_at IS NULL
     GROUP BY 1, 2, 3`.execute(db);
  return rows.flatMap((r) =>
    r.kind && r.name
      ? [
          {
            namespace: r.namespace,
            kind: r.kind,
            name: r.name,
            images: r.images.filter((i): i is string => !!i),
          },
        ]
      : [],
  );
}

/** Kinds the collector reads without a login only when none is asked for. */
const ASKS_FOR_LOGIN = ['redis', 'mongodb', 'kafka', 'elasticsearch'];

/**
 * The Applications of a cluster whose login is known: the collector works, and either it has a
 * login or it needed none. (On servers the agent asks the port itself.)
 */
async function openApplications(
  db: Database,
  cluster: ClusterRow,
  now: Date,
): Promise<OpenApplication[]> {
  const rows = await db
    .selectFrom('integrations')
    .leftJoin(
      'integration_credentials',
      'integration_credentials.integration_id',
      'integrations.id',
    )
    .select(['integrations.type', 'integrations.target', 'integration_credentials.method'])
    .where('integrations.org_id', '=', cluster.org_id)
    .where('integrations.cluster_id', '=', cluster.id)
    .where('integrations.type', 'in', ASKS_FOR_LOGIN)
    .where('integrations.status', '=', 'ok')
    .where('integrations.last_report_at', '>=', new Date(now.getTime() - DEPLOYED_MS))
    .execute();
  return rows.flatMap((r) => {
    const t = r.target as { kind?: string; namespace?: string; workload?: string };
    return t.kind === 'workload' && t.namespace && t.workload
      ? [
          {
            namespace: t.namespace,
            workload: t.workload,
            type: r.type,
            noLogin: r.method === null || r.method === 'none',
          },
        ]
      : [];
  });
}
