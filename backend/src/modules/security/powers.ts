// SPDX-License-Identifier: AGPL-3.0-only
// GET /security/containers?cluster=<id> (SPEC §4.20, ADR-360): what the checks on containers looked
// at, one by one, and what each one may do on its machine. The findings only name the risky ones;
// a picture of all of them needs to know which of the others somebody really looked at, so that it
// never paints one green that nobody could see. Read from what the agents already reported, by the
// rules of evaluate.ts: the cluster's own machinery and WatchLog itself aren't judged.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { watchlogComponents } from '../servicemap/graph.js';
import { systemNamespaces, type NamespaceSettings } from '../settings/service.js';
import { machineryImage, machineryNamespace } from './expected.js';
import { blindOf, GONE_MS, podWorkloads, type ClusterRow } from './gather.js';
import { partOf, usable, type StoredClusterReport, type StoredReport } from './judge.js';

/** What a container has beside its own: `root` is only the user it runs as. */
export type Power = 'privileged' | 'socket' | 'disk' | 'network' | 'root';

export interface LookedAt {
  /** The server it runs on (Servers). */
  node?: string;
  /** The workload its pods belong to (Kubernetes). */
  namespace?: string;
  kind?: string;
  name: string;
  powers: Power[];
  /** Why it isn't judged: part of the cluster, a driver or collector of the machine, or ours. */
  skipped?: 'cluster' | 'machine' | 'watchlog';
}
export interface LookedAtAll {
  machines: { node: string; blind?: string; controls?: boolean }[];
  /** Kubernetes: why the cluster agent didn't say what the pods may do. */
  blind?: string;
  items: LookedAt[];
}

/** More than this aren't drawn anywhere. */
export const MAX_ITEMS = 5000;
/** Roles of a node that holds the cluster's own keys. */
const CONTROLS = new Set(['control-plane', 'master', 'etcd', 'controlplane']);

type Part = Pick<StoredReport, 'off' | 'looked' | 'containers' | 'roots'>;

/** Why one part of a machine's report says nothing; null when it does. */
function partBlind(blind: string | null, r: Part | undefined, part: string): string | null {
  if (blind) return blind;
  if (!r) return 'waiting';
  if (r.off) return 'off';
  const why = partOf(r, part);
  return why === 'absent' || usable(why) ? null : why;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export async function lookedAt(
  db: Database,
  cluster: ClusterRow,
  namespaces: () => Promise<NamespaceSettings>,
  now: Date,
): Promise<LookedAtAll> {
  const kubernetes = cluster.kind === 'kubernetes';
  const [agents, { rows: reports }] = await Promise.all([
    db
      .selectFrom('agent_instances')
      .select(['node', 'mode', 'agent_version', 'last_seen_at'])
      .where('cluster_id', '=', cluster.id)
      .execute(),
    // Only the parts this is about: a report also holds ports, logins and programs.
    sql<{ node: string; received_at: Date; its: Part & StoredClusterReport }>`
      SELECT node, received_at,
             jsonb_strip_nulls(jsonb_build_object(
               'off', report->'off', 'looked', report->'looked',
               'containers', report->'containers', 'roots', report->'roots',
               'workloads', report->'workloads')) AS its
        FROM security_reports
       WHERE cluster_id = ${cluster.id}`.execute(db),
  ]);
  const reportOf = new Map(reports.map((r) => [r.node, r]));
  const machine = (node: string, agent: (typeof agents)[number] | undefined, part: string) => {
    const report = reportOf.get(node);
    const blind = partBlind(blindOf(agent, report, now), report?.its, part);
    return { node, ...(blind ? { blind } : {}) };
  };

  if (!kubernetes) {
    const machines = agents
      .filter((a) => a.mode !== 'cluster' && now.getTime() - a.last_seen_at.getTime() < GONE_MS)
      .map((a) => machine(a.node, a, 'containers'))
      .sort((a, b) => a.node.localeCompare(b.node));
    const seen = machines.flatMap((m) =>
      m.blind
        ? []
        : (reportOf.get(m.node)?.its.containers ?? []).map((c) => ({ ...c, node: m.node })),
    );
    const own = watchlogComponents(
      seen.map((c) => ({
        id: `${c.node}/${c.name}`,
        group: c.node,
        name: c.name,
        images: [c.image ?? ''],
      })),
    );
    return {
      machines,
      items: seen.slice(0, MAX_ITEMS).map((c) => {
        const at = { node: c.node, name: c.name };
        if (own.has(`${c.node}/${c.name}`)) return { ...at, powers: [], skipped: 'watchlog' };
        // A driver's powers are its job, but whether it runs as root is asked of it too.
        const driver = machineryImage(c.image);
        return {
          ...at,
          powers: [
            ...(driver
              ? []
              : ([
                  ...(c.privileged ? ['privileged'] : []),
                  ...(c.socket ? ['socket'] : []),
                  ...(c.writes?.length ? ['disk'] : []),
                  ...(c.hostNetwork ? ['network'] : []),
                ] as Power[])),
            ...(c.root ? (['root'] as const) : []),
          ],
          ...(driver ? { skipped: 'machine' as const } : {}),
        };
      }),
    };
  }

  const agentOf = new Map(agents.filter((a) => a.mode === 'node').map((a) => [a.node, a]));
  const [{ rows: nodes }, workloads, settings] = await Promise.all([
    sql<{ name: string; roles: unknown }>`
      SELECT name, spec_summary->'roles' AS roles
        FROM objects
       WHERE cluster_id = ${cluster.id} AND kind = 'Node' AND deleted_at IS NULL
       ORDER BY name`.execute(db),
    podWorkloads(db, cluster.id),
    namespaces(),
  ]);
  const system = systemNamespaces(settings, []);
  const machines = nodes.map((n) => ({
    ...machine(n.name, agentOf.get(n.name), 'roots'),
    ...(Array.isArray(n.roles) && n.roles.some((r) => CONTROLS.has(String(r)))
      ? { controls: true }
      : {}),
  }));
  const idOf = (w: { namespace: string; kind: string; name: string }) =>
    `${w.namespace}/${w.kind}/${w.name}`;
  const own = watchlogComponents(
    workloads.map((w) => ({ id: idOf(w), group: w.namespace, name: w.name, images: w.images })),
  );
  const clusterAgent = agents
    .filter((a) => a.mode === 'cluster')
    .sort((a, b) => b.last_seen_at.getTime() - a.last_seen_at.getTime())[0];
  const report = reportOf.get('');
  const blind = partBlind(
    blindOf(clusterAgent, report, now, 'no-cluster-agent'),
    report?.its,
    'workloads',
  );
  const told = new Map(blind ? [] : (report?.its.workloads ?? []).map((w) => [idOf(w), w]));
  const roots = new Set(
    machines.flatMap((m) =>
      m.blind
        ? []
        : (reportOf.get(m.node)?.its.roots ?? []).map(
            (c) => `${c.namespace}/${c.kind}/${c.workload}`,
          ),
    ),
  );
  return {
    machines,
    ...(blind ? { blind } : {}),
    items: workloads
      .sort((a, b) => a.namespace.localeCompare(b.namespace) || byName(a, b))
      .slice(0, MAX_ITEMS)
      .map(({ namespace, kind, name, images }) => {
        const at = { namespace, kind, name };
        const id = idOf(at);
        if (own.has(id)) return { ...at, powers: [], skipped: 'watchlog' };
        if (system.has(namespace) || machineryNamespace(namespace))
          return { ...at, powers: [], skipped: 'cluster' };
        const w = told.get(id);
        const driver = images.length > 0 && images.every(machineryImage);
        return {
          ...at,
          powers: [
            ...(driver || !w
              ? []
              : ([
                  ...(w.privileged?.length ? ['privileged'] : []),
                  ...(w.socket ? ['socket'] : []),
                  ...(w.writes?.length ? ['disk'] : []),
                  ...(w.hostNetwork ? ['network'] : []),
                ] as Power[])),
            ...(roots.has(id) ? (['root'] as const) : []),
          ],
          ...(driver ? { skipped: 'machine' as const } : {}),
        };
      }),
  };
}
