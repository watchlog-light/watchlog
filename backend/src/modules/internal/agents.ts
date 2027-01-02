// SPDX-License-Identifier: AGPL-3.0-only
// Every agent of Cloud with whose it is, for the Cloud admin's Agents, Keys and Overview pages
// (ADR-372): one row for each server, and one for each Kubernetes cluster. Across orgs, on the
// owner's connection.
//
// How many, never which: the names here are of servers, clusters, orgs and accounts. No
// container, job, service, workload, namespace, certificate or metric is named, no label,
// address or message leaves a query; admin-agents.test.ts fills an org with marked names and
// looks for them in every answer.
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { installMethodOf, olderVersion, type InstallMethod } from '../clusters/agent-update.js';
import { INGEST_ERROR_FRESH_MS } from '../ingest/errors.js';

const DAY = 86_400_000;
/** No word for this long: silent. */
export const SILENT_MS = 15 * 60_000;
/** Silent for this long: gone. Not counted, and listed only when asked for. */
export const GONE_MS = 30 * DAY;
/** An agent that was refused and stopped trying is no longer "refused" after a day. */
const REFUSED_MS = DAY;
/** An error that only lasted a moment (a restart of ours) is nothing to look at. */
const ERROR_LASTS_MS = 5 * 60_000;
/** The Orgs page's "nodes now": seen in the last 3 minutes. */
const NOW_MS = 3 * 60_000;

/** `stopped`: its organization is suspended or being deleted, so nothing of it is stored. */
export type AgentState = 'sending' | 'silent' | 'refused' | 'stopped' | 'gone';
export type OrgState = 'active' | 'suspended' | 'deleting';

export interface AgentOrg {
  id: string;
  name: string;
  plan: string;
  state: OrgState;
  /** The first Owner; null for an organization without one. */
  owner: { id: string; email: string; testAccount: boolean } | null;
}

export interface Refusals {
  today: number;
  status: number | null;
  endpoint: string | null;
  at: Date;
  /** The key itself was refused (401): revoked, or its cluster was deleted. */
  key: boolean;
}

/** One machine's agent (or a cluster's own one). */
export interface Machine {
  id: string;
  clusterId: string | null;
  name: string;
  mode: 'node' | 'cluster' | 'docker';
  version: string | null;
  lastDataAt: Date | null;
  firstSeenAt: Date | null;
  series: number | null;
  clockOffsetMs: number | null;
  capabilities: Record<string, unknown>;
  refusals: Refusals | null;
  /** An endpoint of its cluster fails now, and its own last request there did. */
  error: { status: number; endpoint: string } | null;
  tokenId: string | null;
  /** The refused key's first characters (a deleted cluster's key has nothing else). */
  prefix: string | null;
  state: AgentState;
  /** Counted among the nodes that send now, as on the Orgs page. */
  now: boolean;
  /** Where its last request came from (ADR-373); null before this WatchLog knew. */
  address: Address | null;
}
export interface Address {
  ip: string;
  country: string | null;
}

export interface Agent {
  id: string;
  kind: 'server' | 'cluster';
  name: string;
  /** The fleet it is in, for a server. */
  fleet: string | null;
  clusterId: string | null;
  org: AgentOrg;
  /** The system's own name for itself (a server), or null. */
  system: string | null;
  /** Kubernetes: how many nodes the cluster has. */
  nodes: number | null;
  version: string | null;
  /** Older than the version this WatchLog serves. */
  old: boolean;
  /** Minor versions behind (a major one counts as 100). */
  behind: number;
  state: AgentState;
  lastDataAt: Date | null;
  firstSeenAt: Date | null;
  services: number | null;
  refusals: Refusals | null;
  error: Machine['error'];
  machines: Machine[];
  nodesNow: number;
  installMethod: InstallMethod | null;
  /** A cluster's: its own agent's, or else its latest node's. */
  address: Address | null;
}

export const isRelease = (v: string): boolean => /^v?\d+\.\d+\.\d+$/.test(v);

/** How many minor versions `v` is behind `served`; 0 for a development build of ours. */
export function minorsBehind(v: string | null, served: string): number {
  if (!v || !isRelease(served) || !olderVersion(v, served)) return 0;
  const [a = 0, b = 0] = v
    .replace(/^v/, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const [x = 0, y = 0] = served.replace(/^v/, '').split('.').map(Number);
  return a < x ? 100 : Math.max(0, y - b);
}

/** A stable id for an agent that never had a heartbeat stored: a name and a key's or cluster's. */
export function unseenId(of: string, name: string): string {
  const h = createHash('sha256').update(`${of}\u0000${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface ClusterRow {
  id: string;
  name: string;
  kind: string;
  org_id: string;
  node_count: number;
  nodes: number | null;
  first_seen_at: Date | null;
  failing_since: Date | null;
}
interface OrgRow {
  id: string;
  name: string;
  plan: string;
  suspended: boolean;
  deleting: boolean;
  owner_id: string | null;
  owner_email: string | null;
  owner_test: boolean | null;
}

export interface AgentsFilter {
  orgIds?: string[];
}

/** Whose an org is, with its plan and state: for agents and for keys. */
export async function loadOrgs(
  systemDb: Database,
  orgIds?: string[],
): Promise<Map<string, AgentOrg>> {
  const r = await sql<OrgRow>`
    SELECT o.id, o.name, coalesce(e.plan, o.plan) AS plan, o.suspended_at IS NOT NULL AS suspended,
           o.deletion_requested_at IS NOT NULL AS deleting,
           w.id AS owner_id, w.email AS owner_email, w.test_account AS owner_test
      FROM orgs o
      LEFT JOIN entitlements e ON e.org_id = o.id
      LEFT JOIN LATERAL (
        SELECT u.id, u.email, u.test_account
          FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = o.id AND m.role = 'owner'
         ORDER BY m.created_at, u.id LIMIT 1) w ON true
     WHERE ${orgIds ? sql`o.id = ANY(${orgIds}::uuid[])` : sql`true`}`.execute(systemDb);
  return new Map(
    r.rows.map((o) => [
      o.id,
      {
        id: o.id,
        name: o.name,
        plan: o.plan,
        state: o.deleting ? 'deleting' : o.suspended ? 'suspended' : 'active',
        owner: o.owner_id
          ? { id: o.owner_id, email: o.owner_email!, testAccount: o.owner_test === true }
          : null,
      },
    ]),
  );
}

/** Every agent, whatever its state, in no particular order. */
export async function loadAgents(
  systemDb: Database,
  at: Date,
  served: string,
  filter: AgentsFilter = {},
  orgs?: Map<string, AgentOrg>,
): Promise<Agent[]> {
  const now = at.getTime();
  const today = at.toISOString().slice(0, 10);
  const since = new Date(now - GONE_MS).toISOString().slice(0, 10);
  const mine = filter.orgIds;
  const of = (column: string) =>
    mine ? sql`${sql.ref(column)} = ANY(${mine}::uuid[])` : sql`true`;

  const [owners, clusters, instances, days, refusedKeys, facts, addresses] = await Promise.all([
    orgs ?? loadOrgs(systemDb, mine),
    sql<ClusterRow>`
      SELECT c.id, c.name, c.kind, c.org_id, c.node_count, c.first_seen_at,
             (SELECT count(*)::int FROM objects o
               WHERE c.kind = 'kubernetes' AND o.cluster_id = c.id AND o.kind = 'Node'
                 AND o.deleted_at IS NULL) AS nodes,
             (SELECT min(e.failing_since) FROM ingest_errors e
               WHERE e.cluster_id = c.id AND e.failing_since IS NOT NULL
                 AND e.last_error_at > ${new Date(now - INGEST_ERROR_FRESH_MS)}) AS failing_since
        FROM clusters c WHERE ${of('c.org_id')}`.execute(systemDb),
    sql<{
      id: string;
      cluster_id: string;
      node: string;
      mode: Machine['mode'];
      agent_version: string;
      last_seen_at: Date;
      created_at: Date;
      series: number;
      clock_offset_ms: string | null;
      capabilities: Record<string, unknown>;
    }>`
      SELECT a.id, a.cluster_id, a.node, a.mode, a.agent_version, a.last_seen_at, a.created_at,
             a.series, a.clock_offset_ms,
             jsonb_strip_nulls(jsonb_build_object(
               'ebpf', a.capabilities->'ebpf', 'ebpf_cause', a.capabilities->'ebpf_cause',
               'logs', a.capabilities->'logs', 'cilium', a.capabilities->'cilium',
               'install_method', a.capabilities->'install_method')) AS capabilities
        FROM agent_instances a WHERE ${of('a.org_id')}`.execute(systemDb),
    sql<{
      cluster_id: string;
      node: string;
      last_ok_at: Date | null;
      last_refused_at: Date | null;
      refused_today: number;
      last_status: number | null;
      last_endpoint: string | null;
      version: string | null;
      token_id: string | null;
      first_day: string;
    }>`
      SELECT d.cluster_id, d.node, max(d.last_ok_at) AS last_ok_at,
             max(d.last_refused_at) AS last_refused_at,
             coalesce(sum(d.refused) FILTER (WHERE d.day = ${today}::date), 0)::int AS refused_today,
             (array_agg(d.last_status ORDER BY d.last_refused_at DESC NULLS LAST))[1] AS last_status,
             (array_agg(d.last_endpoint ORDER BY d.last_refused_at DESC NULLS LAST))[1]
               AS last_endpoint,
             (array_agg(d.version ORDER BY d.day DESC) FILTER (WHERE d.version IS NOT NULL))[1]
               AS version,
             (array_agg(d.token_id ORDER BY d.day DESC) FILTER (WHERE d.token_id IS NOT NULL))[1]
               AS token_id,
             min(d.day)::text AS first_day
        FROM agent_days d
       WHERE d.day >= ${since}::date AND ${of('d.org_id')}
       GROUP BY 1, 2`.execute(systemDb),
    sql<{
      owner_org: string;
      cluster_id: string | null;
      key: string;
      node: string;
      prefix: string | null;
      version: string | null;
      token_id: string | null;
      today: number;
      last_at: Date;
      first_day: string;
    }>`
      SELECT k.owner_org, k.cluster_id, encode(k.token_hash, 'hex') AS key, k.node,
             max(k.prefix) AS prefix, max(k.version) AS version, k.token_id,
             coalesce(sum(k.requests) FILTER (WHERE k.day = ${today}::date), 0)::int AS today,
             max(k.last_at) AS last_at, min(k.day)::text AS first_day
        FROM key_refusals k
       WHERE k.owner_org IS NOT NULL AND k.kind = 'agent' AND k.node <> ''
         AND k.day >= ${since}::date AND ${of('k.owner_org')}
       GROUP BY 1, 2, 3, 4, k.token_id`.execute(systemDb),
    sql<{ cluster_id: string; node: string; services: number | null; os: string | null }>`
      SELECT f.cluster_id, f.node, f.services, f.os FROM agent_facts f
       WHERE ${of('f.org_id')}`.execute(systemDb),
    sql<{ cluster_id: string; node: string; ip: string; country: string | null }>`
      SELECT d.cluster_id, d.node, host(d.ip) AS ip, d.country FROM agent_addresses d
       WHERE ${of('d.org_id')}`.execute(systemDb),
  ]);

  const clusterOf = new Map(clusters.rows.map((c) => [c.id, c]));
  const factsOf = new Map(facts.rows.map((f) => [`${f.cluster_id}|${f.node}`, f]));
  const machines = new Map<string, Machine & { orgId: string }>();

  for (const a of instances.rows) {
    const c = clusterOf.get(a.cluster_id);
    if (!c) continue;
    machines.set(`${a.cluster_id}|${a.node}`, {
      id: a.id,
      orgId: c.org_id,
      clusterId: c.id,
      name: a.node,
      mode: a.mode,
      version: a.agent_version,
      lastDataAt: a.last_seen_at,
      firstSeenAt: a.created_at,
      series: a.series,
      clockOffsetMs: a.clock_offset_ms === null ? null : Number(a.clock_offset_ms),
      capabilities: a.capabilities ?? {},
      refusals: null,
      error: null,
      tokenId: null,
      prefix: null,
      state: 'silent',
      address: null,
      now: a.mode !== 'cluster' && now - a.last_seen_at.getTime() < NOW_MS,
    });
  }
  // A name only known because it was refused (its heartbeat never arrived).
  const unseen = (of: string, name: string, orgId: string, c: ClusterRow | undefined) => ({
    id: unseenId(of, name),
    orgId,
    clusterId: c?.id ?? null,
    name,
    mode:
      c?.kind !== 'kubernetes'
        ? ('docker' as const)
        : name === 'cluster-agent'
          ? ('cluster' as const)
          : ('node' as const),
    version: null,
    lastDataAt: null,
    firstSeenAt: null,
    series: null,
    clockOffsetMs: null,
    capabilities: {},
    refusals: null,
    error: null,
    tokenId: null,
    prefix: null,
    state: 'silent' as AgentState,
    address: null,
    now: false,
  });
  for (const d of days.rows) {
    const c = clusterOf.get(d.cluster_id);
    if (!c) continue;
    const key = `${d.cluster_id}|${d.node}`;
    let m = machines.get(key);
    if (!m) {
      // Earlier days filled from the metrics name machines that are long gone: nothing to list.
      if (!d.last_ok_at && !d.last_refused_at) continue;
      m = { ...unseen(d.cluster_id, d.node, c.org_id, c), firstSeenAt: new Date(d.first_day) };
      machines.set(key, m);
    }
    m.version ??= d.version;
    m.tokenId = d.token_id;
    if (d.last_ok_at && (!m.lastDataAt || d.last_ok_at > m.lastDataAt)) m.lastDataAt = d.last_ok_at;
    if (d.last_refused_at) {
      m.refusals = {
        today: d.refused_today,
        status: d.last_status,
        endpoint: d.last_endpoint,
        at: d.last_refused_at,
        key: false,
      };
      const failing = c.failing_since;
      if (
        failing &&
        d.last_status !== null &&
        d.last_endpoint !== null &&
        now - failing.getTime() >= ERROR_LASTS_MS &&
        now - d.last_refused_at.getTime() < INGEST_ERROR_FRESH_MS
      ) {
        m.error = { status: d.last_status, endpoint: d.last_endpoint };
      }
    }
  }
  for (const k of refusedKeys.rows) {
    const c = k.cluster_id ? clusterOf.get(k.cluster_id) : undefined;
    const key = c ? `${c.id}|${k.node}` : `key:${k.key}|${k.node}`;
    let m = machines.get(key);
    if (!m) {
      m = { ...unseen(c?.id ?? k.key, k.node, k.owner_org, c), firstSeenAt: new Date(k.first_day) };
      machines.set(key, m);
    }
    m.version ??= k.version;
    if (!m.refusals || k.last_at > m.refusals.at) {
      m.refusals = {
        today: k.today + (m.refusals?.today ?? 0),
        status: 401,
        endpoint: null,
        at: k.last_at,
        key: true,
      };
      m.prefix = k.prefix;
      m.tokenId = k.token_id;
      if (!m.lastDataAt || k.last_at > m.lastDataAt) m.version = k.version ?? m.version;
    } else m.refusals.today += k.today;
  }

  for (const { cluster_id, node, ip, country } of addresses.rows) {
    const m = machines.get(`${cluster_id}|${node}`);
    if (m) m.address = { ip, country };
  }

  const agents: Agent[] = [];
  const perCluster = new Map<string, (Machine & { orgId: string })[]>();
  for (const m of machines.values()) {
    m.state = stateOf(m, now);
    const c = m.clusterId ? clusterOf.get(m.clusterId) : undefined;
    if (c?.kind === 'kubernetes') {
      const list = perCluster.get(c.id) ?? [];
      list.push(m);
      perCluster.set(c.id, list);
      continue;
    }
    const org = owners.get(m.orgId);
    if (!org) continue;
    const f = m.clusterId ? factsOf.get(`${m.clusterId}|${m.name}`) : undefined;
    agents.push({
      id: m.id,
      kind: 'server',
      name: m.name,
      fleet: c?.name ?? null,
      clusterId: m.clusterId,
      org,
      system: f?.os ?? null,
      nodes: null,
      version: m.version,
      ...age(m.version, served),
      state: inOrg(org, m.state),
      lastDataAt: m.lastDataAt,
      firstSeenAt: m.firstSeenAt,
      services: f?.services ?? null,
      refusals: m.refusals,
      error: m.error,
      machines: [m],
      nodesNow: m.now ? 1 : 0,
      installMethod: installMethodOf(m.capabilities),
      address: m.address,
    });
  }
  for (const [clusterId, list] of perCluster) {
    const c = clusterOf.get(clusterId)!;
    const org = owners.get(c.org_id);
    if (!org) continue;
    list.sort((a, b) => a.name.localeCompare(b.name));
    // A node that left the cluster isn't an old agent: only those heard from lately say which
    // version runs.
    const live = list.filter((m) => m.state !== 'gone');
    const recent = live.filter((m) => m.state === 'sending');
    const versions = (recent.length ? recent : live.length ? live : list)
      .map((m) => m.version)
      .filter((v): v is string => v !== null);
    const version = versions.reduce<string | null>(
      (o, v) => (o === null || olderVersion(v, o) ? v : o),
      null,
    );
    const last = latest(list.map((m) => m.lastDataAt));
    const state: AgentState = live.some((m) => m.state === 'sending')
      ? 'sending'
      : live.some((m) => m.state === 'refused')
        ? 'refused'
        : live.length
          ? 'silent'
          : 'gone';
    const refusals = list
      .map((m) => m.refusals)
      .filter((r): r is Refusals => r !== null)
      .sort((a, b) => b.at.getTime() - a.at.getTime());
    agents.push({
      id: c.id,
      kind: 'cluster',
      name: c.name,
      fleet: null,
      clusterId: c.id,
      org,
      system: null,
      nodes: c.nodes || c.node_count || list.filter((m) => m.mode === 'node' && m.now).length,
      version,
      ...age(version, served),
      state: inOrg(org, state),
      lastDataAt: last,
      firstSeenAt: c.first_seen_at ?? earliest(list.map((m) => m.firstSeenAt)),
      services: null,
      refusals: refusals[0]
        ? { ...refusals[0], today: refusals.reduce((n, r) => n + r.today, 0) }
        : null,
      error: list.find((m) => m.error)?.error ?? null,
      machines: list,
      nodesNow: list.filter((m) => m.now).length,
      installMethod: null,
      address:
        [...list]
          .filter((m) => m.address)
          .sort(
            (a, b) =>
              Number(b.mode === 'cluster') - Number(a.mode === 'cluster') ||
              (b.lastDataAt?.getTime() ?? 0) - (a.lastDataAt?.getTime() ?? 0),
          )[0]?.address ?? null,
    });
  }
  return agents;
}

const age = (version: string | null, served: string) => {
  const old = !!version && isRelease(served) && olderVersion(version, served);
  return { old, behind: minorsBehind(version, served) };
};
const inOrg = (org: AgentOrg, state: AgentState): AgentState =>
  org.state !== 'active' && state !== 'gone' ? 'stopped' : state;
const latest = (dates: (Date | null)[]) =>
  dates.reduce<Date | null>((a, b) => (b && (!a || b > a) ? b : a), null);
const earliest = (dates: (Date | null)[]) =>
  dates.reduce<Date | null>((a, b) => (b && (!a || b < a) ? b : a), null);

/** Refused when its last word was a refusal; otherwise by how long ago it last sent. */
function stateOf(m: Machine, now: number): AgentState {
  const ok = m.lastDataAt?.getTime() ?? 0;
  const refused = m.refusals?.at.getTime() ?? 0;
  // A server over its plan answers 402 while it was accepted never or earlier; an error of one
  // endpoint (objects) next to data that arrives is `error`, not refused.
  if (refused > ok && now - refused < REFUSED_MS && now - ok >= NOW_MS) return 'refused';
  const last = Math.max(ok, refused);
  if (now - last >= GONE_MS) return 'gone';
  return now - ok < SILENT_MS ? 'sending' : 'silent';
}

export interface AgentTotals {
  all: number;
  sending: number;
  silent: number;
  refused: number;
  stopped: number;
  old: number;
  gone: number;
  /** Nodes and servers heard from in the last 3 minutes: the Orgs page's "nodes now". */
  nodesNow: number;
}

/** What the pills and the heading count: gone agents only under `gone`. */
export function totalsOf(agents: Agent[]): AgentTotals {
  const t: AgentTotals = {
    all: 0,
    sending: 0,
    silent: 0,
    refused: 0,
    stopped: 0,
    old: 0,
    gone: 0,
    nodesNow: 0,
  };
  for (const a of agents) {
    t.nodesNow += a.nodesNow;
    if (a.state === 'gone') {
      t.gone++;
      continue;
    }
    t.all++;
    t[a.state]++;
    if (a.old) t.old++;
  }
  return t;
}

// ------------------------------------------------------------------------------- the counts

export interface Counts {
  containers: number | null;
  services: number | null;
  jobs: number | null;
  apps: number | null;
  metrics: number | null;
}
export interface MoreCounts extends Counts {
  /** The applications' types with how many of each (never a name). */
  appTypes: { type: string; n: number }[];
  certificates: number | null;
  /** Kubernetes: Deployments, StatefulSets and DaemonSets. */
  workloads: number | null;
  /** Own metrics of the fleet that can't be given to one of its servers. */
  metricsOfFleet: number;
}

type Per = Map<string, number>;
const per = (rows: { cluster_id: string; node: string; n: number }[]): Per =>
  new Map(rows.map((r) => [`${r.cluster_id}|${r.node}`, r.n]));

/** How many of each kind the given agents send; null where that isn't known. */
export async function countsOf(
  systemDb: Database,
  agents: Agent[],
  serversIn: Map<string, number>,
): Promise<Map<string, MoreCounts>> {
  const ids = [...new Set(agents.flatMap((a) => (a.clusterId ? [a.clusterId] : [])))];
  const out = new Map<string, MoreCounts>();
  if (!ids.length) {
    for (const a of agents) out.set(a.id, nothingKnown());
    return out;
  }
  const [objects, jobs, apps, metrics, owned, certificates] = await Promise.all([
    // A server's own rows are by its name; a cluster's are all of it.
    sql<{ cluster_id: string; node: string; what: string; n: number }>`
      SELECT cluster_id, CASE WHEN kind = 'DockerContainer' THEN node ELSE '' END AS node,
             CASE WHEN kind IN ('Deployment', 'StatefulSet', 'DaemonSet') THEN 'workload'
                  ELSE 'container' END AS what, count(*)::int AS n
        FROM objects
       WHERE deleted_at IS NULL AND cluster_id = ANY(${ids}::uuid[])
         AND kind IN ('DockerContainer', 'Pod', 'Deployment', 'StatefulSet', 'DaemonSet')
       GROUP BY 1, 2, 3`.execute(systemDb),
    sql<{ cluster_id: string; node: string; n: number }>`
      SELECT j.cluster_id, CASE WHEN c.kind = 'kubernetes' THEN '' ELSE j.node END AS node,
             count(*)::int AS n
        FROM scheduled_jobs j JOIN clusters c ON c.id = j.cluster_id
       WHERE j.gone_at IS NULL AND j.cluster_id = ANY(${ids}::uuid[])
       GROUP BY 1, 2`.execute(systemDb),
    sql<{ cluster_id: string; node: string; type: string; n: number }>`
      SELECT i.cluster_id, CASE WHEN c.kind = 'kubernetes' THEN '' ELSE i.collector_host END AS node,
             i.type, count(*)::int AS n
        FROM integrations i JOIN clusters c ON c.id = i.cluster_id
       WHERE i.cluster_id = ANY(${ids}::uuid[])
       GROUP BY 1, 2, 3 ORDER BY 4 DESC, 3`.execute(systemDb),
    sql<{ cluster_id: string; node: string; n: number }>`
      SELECT cluster_id, '' AS node, count(*)::int AS n FROM own_metrics
       WHERE NOT hidden AND cluster_id = ANY(${ids}::uuid[]) GROUP BY 1`.execute(systemDb),
    sql<{ cluster_id: string; node: string; n: number }>`
      SELECT s.cluster_id, s.owner_name AS node, count(DISTINCT s.metric_id)::int AS n
        FROM own_series s JOIN own_metrics m ON m.id = s.metric_id AND NOT m.hidden
       WHERE s.owner_kind = 'server' AND s.cluster_id = ANY(${ids}::uuid[])
       GROUP BY 1, 2`.execute(systemDb),
    sql<{ cluster_id: string; node: string; n: number }>`
      SELECT t.cluster_id, CASE WHEN c.kind = 'kubernetes' THEN '' ELSE t.node END AS node,
             count(*)::int AS n
        FROM certificates t JOIN clusters c ON c.id = t.cluster_id
       WHERE t.current AND t.cluster_id = ANY(${ids}::uuid[]) GROUP BY 1, 2`.execute(systemDb),
  ]);
  const containersOf = per(objects.rows.filter((r) => r.what === 'container'));
  const workloadsOf = per(objects.rows.filter((r) => r.what === 'workload'));
  const jobsOf = per(jobs.rows);
  const metricsOf = per(metrics.rows);
  const ownedOf = per(owned.rows);
  const certificatesOf = per(certificates.rows);
  const typesOf = new Map<string, { type: string; n: number }[]>();
  for (const r of apps.rows) {
    const k = `${r.cluster_id}|${r.node}`;
    typesOf.set(k, [...(typesOf.get(k) ?? []), { type: r.type, n: r.n }]);
  }
  for (const a of agents) {
    // Nothing of it was ever stored: not "none", not known.
    if (!a.clusterId || !a.lastDataAt) {
      out.set(a.id, nothingKnown());
      continue;
    }
    const cluster = a.kind === 'cluster';
    const k = `${a.clusterId}|${cluster ? '' : a.name}`;
    // A fleet's own metrics belong to one server when they name it, or when there is only one.
    const ofFleet = metricsOf.get(`${a.clusterId}|`) ?? 0;
    const only = cluster || (serversIn.get(a.clusterId) ?? 0) <= 1;
    const own = only ? ofFleet : (ownedOf.get(k) ?? 0);
    const named = only
      ? ofFleet
      : Math.min(
          ofFleet,
          owned.rows.filter((r) => r.cluster_id === a.clusterId).reduce((n, r) => n + r.n, 0),
        );
    const types = typesOf.get(k) ?? [];
    out.set(a.id, {
      containers: containersOf.get(k) ?? 0,
      services: cluster ? null : a.services,
      jobs: jobsOf.get(k) ?? 0,
      apps: types.reduce((n, t) => n + t.n, 0),
      metrics: own,
      appTypes: types,
      certificates: certificatesOf.get(k) ?? 0,
      workloads: cluster ? (workloadsOf.get(k) ?? 0) : null,
      metricsOfFleet: ofFleet - named,
    });
  }
  return out;
}

const nothingKnown = (): MoreCounts => ({
  containers: null,
  services: null,
  jobs: null,
  apps: null,
  metrics: null,
  appTypes: [],
  certificates: null,
  workloads: null,
  metricsOfFleet: 0,
});

/** How many servers each fleet has (gone ones left out). */
export function serversPerFleet(agents: Agent[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of agents) {
    if (a.kind !== 'server' || !a.clusterId || a.state === 'gone') continue;
    out.set(a.clusterId, (out.get(a.clusterId) ?? 0) + 1);
  }
  return out;
}
