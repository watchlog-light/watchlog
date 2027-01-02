// SPDX-License-Identifier: AGPL-3.0-only
// The internal admin API's agents (ADR-372): what the Cloud admin's Agents pages read. Every
// server and cluster with whose it is, how many things of each kind it sends, its version and
// when data last came; one agent with what is off and why, 14 days of data and what was
// refused. Staff only, read-only, across orgs (agents.ts). An error is told by its status and
// endpoint, never by its message, which can hold a name.
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { sql } from 'kysely';
import { Type, type Static } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import { olderVersion } from '../clusters/agent-update.js';
import { ProblemSchema } from '../auth/schemas.js';
import { AGENT_DAYS_SHOWN } from './agent-facts.js';
import {
  countsOf,
  isRelease,
  loadAgents,
  serversPerFleet,
  totalsOf,
  type Agent,
  type AgentState,
  type Counts,
  type Machine,
  type MoreCounts,
} from './agents.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;
const Iso = Type.String({ format: 'date-time' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);
const Count = Nullable(Type.Integer());

const State = Type.Union([
  Type.Literal('sending'),
  Type.Literal('silent'),
  Type.Literal('refused'),
  /** Its organization is suspended or being deleted: nothing of it is stored. */
  Type.Literal('stopped'),
  /** Nothing for 30 days: not counted. */
  Type.Literal('gone'),
]);

export const AgentOrgView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  plan: Type.String(),
  state: Type.Union([Type.Literal('active'), Type.Literal('suspended'), Type.Literal('deleting')]),
});
export const AgentOwnerView = Type.Object({
  id: Type.String(),
  email: Type.String(),
  testAccount: Type.Boolean(),
});
const RefusalView = Type.Object({
  /** Requests answered with an error since 00:00 UTC. */
  today: Type.Integer(),
  status: Nullable(Type.Integer()),
  /** write, heartbeat, objects or events; null when the key itself was refused. */
  endpoint: Nullable(Type.String()),
  at: Iso,
  /** The key was refused: revoked, or its cluster was deleted. */
  key: Type.Boolean(),
});
/** The address its last request came from, and the country the proxy in front names (ADR-373). */
const AddressView = Type.Object({ ip: Type.String(), country: Nullable(Type.String()) });
const ErrorView = Type.Object({ status: Type.Integer(), endpoint: Type.String() });

export const AgentRow = Type.Object({
  id: Type.String(),
  kind: Type.Union([Type.Literal('server'), Type.Literal('cluster')]),
  name: Type.String(),
  fleet: Nullable(Type.String()),
  /** What a server's system calls itself ("Ubuntu 24.04.1 LTS"). */
  system: Nullable(Type.String()),
  /** Kubernetes: the cluster's nodes. */
  nodes: Count,
  org: AgentOrgView,
  owner: Nullable(AgentOwnerView),
  state: State,
  version: Nullable(Type.String()),
  newest: Type.Boolean(),
  old: Type.Boolean(),
  lastDataAt: Nullable(Iso),
  firstSeenAt: Nullable(Iso),
  /** 0: none. Null: not known (nothing of it was stored, or a cluster's services). */
  containers: Count,
  services: Count,
  jobs: Count,
  apps: Count,
  metrics: Count,
  refusals: Nullable(RefusalView),
  error: Nullable(ErrorView),
  /** Null: nothing came since this WatchLog notes it. */
  address: Nullable(AddressView),
});
export type AgentRow = Static<typeof AgentRow>;

export const AgentTotalsView = Type.Object({
  all: Type.Integer(),
  sending: Type.Integer(),
  silent: Type.Integer(),
  refused: Type.Integer(),
  stopped: Type.Integer(),
  old: Type.Integer(),
  gone: Type.Integer(),
  nodesNow: Type.Integer(),
});

const SORTS = [
  'name',
  'owner',
  'containers',
  'services',
  'jobs',
  'apps',
  'metrics',
  'version',
  'lastDataAt',
] as const;
type SortKey = (typeof SORTS)[number];
const COUNTED: readonly string[] = ['containers', 'services', 'jobs', 'apps', 'metrics'];

const ListQuery = Type.Object({
  /** In the server's, cluster's or fleet's name, the version, the address, the Owner's email or the org's name. */
  q: Type.Optional(Type.String({ maxLength: 200 })),
  state: Type.Optional(
    Type.Union([
      Type.Literal('sending'),
      Type.Literal('silent'),
      Type.Literal('refused'),
      Type.Literal('stopped'),
      Type.Literal('old'),
      Type.Literal('gone'),
    ]),
  ),
  /** In one org, or in the orgs of one user. */
  org: Type.Optional(Type.String({ maxLength: 64 })),
  user: Type.Optional(Type.String({ maxLength: 64 })),
  sort: Type.Optional(
    Type.Union(SORTS.map((k) => Type.Literal(k)) as [ReturnType<typeof Type.Literal<SortKey>>]),
  ),
  dir: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
});

const DetailMachine = Type.Object({
  name: Type.String(),
  /** The cluster's own agent, next to the nodes'. */
  clusterAgent: Type.Boolean(),
  version: Nullable(Type.String()),
  newest: Type.Boolean(),
  old: Type.Boolean(),
  state: State,
  lastDataAt: Nullable(Iso),
  address: Nullable(AddressView),
});
const Part = Type.Object({
  state: Type.Union([
    Type.Literal('on'),
    Type.Literal('off'),
    /** Some of the cluster's nodes. */
    Type.Literal('some'),
    /** Nothing arrived yet that would say so. */
    Type.Literal('unknown'),
  ]),
  /** The agent's own reason, as a code: config, kernel, permission, load. */
  cause: Nullable(Type.String()),
});

const AgentDetail = Type.Object({
  agent: AgentRow,
  series: Count,
  appTypes: Type.Array(Type.Object({ type: Type.String(), n: Type.Integer() })),
  certificates: Count,
  workloads: Count,
  metricsOfFleet: Type.Integer(),
  connections: Part,
  cilium: Type.Boolean(),
  logs: Part,
  security: Part,
  /** How many checks Security made in its last look. */
  securityChecks: Count,
  /** Oldest first, today last; null: not counted (before this WatchLog, or no metrics kept). */
  days: Type.Array(Type.Object({ day: Type.String(), samples: Nullable(Type.Integer()) })),
  installMethod: Nullable(Type.String()),
  /** The first characters of the key it used last; null when that isn't known. */
  key: Nullable(
    Type.Object({
      prefix: Type.String(),
      revoked: Type.Boolean(),
      /** From a deleted cluster. */
      retired: Type.Boolean(),
    }),
  ),
  /** How far the machine's clock is ahead (negative: behind), in ms. */
  clockOffsetMs: Count,
  /** A cluster's agents, one per node and its own; empty for a server. */
  machines: Type.Array(DetailMachine),
  /** The version this WatchLog serves. */
  served: Type.String(),
});

type InternalApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;
export interface AdminAgentsDeps {
  systemDb: Database;
  now: () => Date;
  /** The version this WatchLog serves: what "newest" and "old" compare with. */
  version: string;
}

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const refusalView = (r: Agent['refusals']) => r && { ...r, at: r.at.toISOString() };
const isNewest = (v: string | null, served: string) =>
  v !== null && isRelease(served) && !olderVersion(v, served);

export function agentView(a: Agent, counts: Counts | undefined, served: string): AgentRow {
  return {
    id: a.id,
    kind: a.kind,
    name: a.name,
    fleet: a.fleet,
    system: a.system,
    nodes: a.nodes,
    org: { id: a.org.id, name: a.org.name, plan: a.org.plan, state: a.org.state },
    owner: a.org.owner,
    state: a.state,
    version: a.version,
    newest: isNewest(a.version, served),
    old: a.old,
    lastDataAt: iso(a.lastDataAt),
    firstSeenAt: iso(a.firstSeenAt),
    containers: counts?.containers ?? null,
    services: counts?.services ?? null,
    jobs: counts?.jobs ?? null,
    apps: counts?.apps ?? null,
    metrics: counts?.metrics ?? null,
    refusals: refusalView(a.refusals),
    error: a.error,
    address: a.address,
  };
}

/** The ids of a user's orgs, or none for an id that isn't one. */
export async function orgsOfUser(systemDb: Database, userId: string): Promise<string[]> {
  if (!UUID.test(userId)) return [];
  const rows = await systemDb
    .selectFrom('memberships')
    .select('org_id')
    .where('user_id', '=', userId)
    .execute();
  return rows.map((r) => r.org_id);
}

/** The orgs a filter names: null for all of them. */
export async function orgFilter(
  systemDb: Database,
  f: { org?: string; user?: string },
): Promise<string[] | null> {
  if (f.user !== undefined) {
    const orgs = await orgsOfUser(systemDb, f.user);
    return f.org === undefined ? orgs : orgs.filter((o) => o === f.org);
  }
  return f.org === undefined ? null : UUID.test(f.org) ? [f.org] : [];
}

const matches = (a: Agent, q: string) =>
  [a.name, a.fleet, a.version, a.address?.ip, a.org.owner?.email, a.org.name].some((v) =>
    v?.toLowerCase().includes(q),
  );

function inState(a: Agent, state: Static<typeof ListQuery>['state']): boolean {
  if (state === 'gone') return a.state === 'gone';
  if (a.state === 'gone') return false;
  if (state === undefined) return true;
  return state === 'old' ? a.old : a.state === (state satisfies AgentState);
}

/** Ordered as the page asks; rows without the value last, whichever way. */
function ordered(
  agents: Agent[],
  sort: SortKey,
  dir: 'asc' | 'desc',
  counts: Map<string, MoreCounts> | null,
): Agent[] {
  const text = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  const email = (a: Agent) => a.org.owner?.email ?? null;
  const sign = dir === 'asc' ? 1 : -1;
  const by = (a: Agent, b: Agent): number => {
    const both = <T>(x: T | null, y: T | null, cmp: (x: T, y: T) => number) =>
      x === null ? (y === null ? 0 : 1) : y === null ? -1 : sign * cmp(x, y);
    switch (sort) {
      case 'name':
        return sign * text(a.name, b.name);
      case 'owner':
        return both(email(a), email(b), text);
      case 'version':
        return both(a.version, b.version, (x, y) => (x === y ? 0 : olderVersion(x, y) ? -1 : 1));
      case 'lastDataAt':
        return both(a.lastDataAt, b.lastDataAt, (x, y) => x.getTime() - y.getTime());
      default:
        // None reads as "–" on the page, like not known: both go last.
        return both(
          counts?.get(a.id)?.[sort] || null,
          counts?.get(b.id)?.[sort] || null,
          (x, y) => x - y,
        );
    }
  };
  return [...agents].sort(
    (a, b) =>
      by(a, b) || text(email(a) ?? '', email(b) ?? '') || text(a.name, b.name) || text(a.id, b.id),
  );
}

export function adminAgentRoutes(
  app: InternalApp,
  { systemDb, now, version }: AdminAgentsDeps,
): void {
  app.get(
    '/internal/admin/agents',
    {
      schema: {
        summary:
          'Cloud agents: servers and Kubernetes clusters, whose they are and how much of each kind they send',
        querystring: ListQuery,
        response: {
          200: Type.Object({
            agents: Type.Array(AgentRow),
            /** How many match the filters (for paging). */
            total: Type.Integer(),
            /** Of the org's or user's agents, whatever the search and the state. */
            totals: AgentTotalsView,
            served: Type.String(),
          }),
          400: ProblemSchema,
          401: ProblemSchema,
        },
      },
    },
    async (request) => {
      const f = request.query;
      const at = now();
      const orgIds = await orgFilter(systemDb, f);
      const all = await loadAgents(systemDb, at, version, orgIds ? { orgIds } : {});
      const q = f.q?.trim().toLowerCase();
      const found = all.filter((a) => inState(a, f.state) && (!q || matches(a, q)));
      const sort = f.sort ?? 'owner';
      const fleets = serversPerFleet(all);
      // A count is only known after counting: then for every match, otherwise for the page.
      const counted = COUNTED.includes(sort) ? await countsOf(systemDb, found, fleets) : null;
      const offset = f.offset ?? 0;
      const page = ordered(found, sort, f.dir ?? 'asc', counted).slice(
        offset,
        offset + (f.limit ?? 50),
      );
      const counts = counted ?? (await countsOf(systemDb, page, fleets));
      return {
        agents: page.map((a) => agentView(a, counts.get(a.id), version)),
        total: found.length,
        totals: totalsOf(all),
        served: version,
      };
    },
  );

  app.get(
    '/internal/admin/agents/:id',
    {
      schema: {
        summary:
          'One server or Kubernetes cluster: how much it sends, what is off and why, its days, key and clock',
        params: Type.Object({ id: Type.String({ maxLength: 64 }) }),
        response: { 200: AgentDetail, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!UUID.test(id)) return sendProblem(reply, 404, 'No such agent');
      const at = now();
      // The id is an agent's, a cluster's or one made of a refused name: its org narrows the rest.
      const org = await sql<{ org_id: string }>`
        SELECT org_id FROM agent_instances WHERE id = ${id}
        UNION ALL SELECT org_id FROM clusters WHERE id = ${id} LIMIT 1`.execute(systemDb);
      const orgId = org.rows[0]?.org_id;
      const all = await loadAgents(systemDb, at, version, orgId ? { orgIds: [orgId] } : {});
      // A cluster's node opens its cluster.
      const agent =
        all.find((a) => a.id === id) ??
        all.find((a) => a.kind === 'cluster' && a.machines.some((m) => m.id === id));
      if (!agent) return sendProblem(reply, 404, 'No such agent');
      const counts = (await countsOf(systemDb, [agent], serversPerFleet(all))).get(agent.id)!;
      const [days, key, security] = await Promise.all([
        daysOf(systemDb, agent, at),
        keyOf(systemDb, agent),
        securityOf(systemDb, agent),
      ]);
      const node = agent.kind === 'server' ? agent.machines[0]! : null;
      const nodes = agent.machines.filter((m) => m.mode !== 'cluster' && m.state === 'sending');
      const asked = node ? [node] : nodes.length ? nodes : agent.machines;
      return {
        agent: agentView(agent, counts, version),
        series: agent.machines.some((m) => m.series !== null)
          ? agent.machines
              .filter((m) => m.state !== 'gone' || agent.state === 'gone')
              .reduce((n, m) => n + (m.series ?? 0), 0)
          : null,
        appTypes: counts.appTypes,
        certificates: counts.certificates,
        workloads: counts.workloads,
        metricsOfFleet: counts.metricsOfFleet,
        connections: partOf(asked, 'ebpf', 'enabled', 'ebpf_cause'),
        cilium: agent.machines.some((m) => m.capabilities.cilium === true),
        logs: partOf(
          asked.filter((m) => m.mode !== 'cluster'),
          'logs',
          'on',
          null,
        ),
        security: security.part,
        securityChecks: security.checks,
        days,
        installMethod: agent.installMethod,
        key,
        clockOffsetMs: node ? node.clockOffsetMs : worstClock(nodes),
        machines:
          agent.kind === 'server'
            ? []
            : agent.machines
                .filter((m) => m.state !== 'gone')
                .map((m) => ({
                  name: m.name,
                  clusterAgent: m.mode === 'cluster',
                  version: m.version,
                  newest: isNewest(m.version, version),
                  old: !!m.version && isRelease(version) && olderVersion(m.version, version),
                  state: agent.state === 'stopped' ? 'stopped' : m.state,
                  lastDataAt: iso(m.lastDataAt),
                  address: m.address,
                })),
        served: version,
      };
    },
  );
}

/** What the agents say of one part of themselves: on, off with their reason, or nothing yet. */
function partOf(
  machines: Machine[],
  key: string,
  on: string,
  causeKey: string | null,
): Static<typeof Part> {
  const said = machines.filter((m) => typeof m.capabilities[key] === 'string');
  if (!said.length) return { state: 'unknown', cause: null };
  const off = said.filter((m) => m.capabilities[key] !== on);
  const cause = causeKey ? off.map((m) => m.capabilities[causeKey]).find((c) => !!c) : null;
  return {
    state: !off.length ? 'on' : off.length < said.length ? 'some' : 'off',
    cause: typeof cause === 'string' ? cause : null,
  };
}

const worstClock = (machines: Machine[]): number | null =>
  machines.reduce<number | null>(
    (w, m) =>
      m.clockOffsetMs !== null && (w === null || Math.abs(m.clockOffsetMs) > Math.abs(w))
        ? m.clockOffsetMs
        : w,
    null,
  );

async function daysOf(systemDb: Database, agent: Agent, at: Date) {
  const day = (back: number) => new Date(at.getTime() - back * DAY).toISOString().slice(0, 10);
  const list = Array.from({ length: AGENT_DAYS_SHOWN }, (_, i) => day(AGENT_DAYS_SHOWN - 1 - i));
  const node = agent.kind === 'server' ? sql`d.node = ${agent.name}` : sql`true`;
  const r = await sql<{ day: string; samples: string; since: string | null }>`
    SELECT x.day, x.samples, s.since FROM
      -- Counting began with the first stored answer; earlier days are only what metrics kept.
      (SELECT min(day)::text AS since FROM agent_days WHERE last_ok_at IS NOT NULL) s
      LEFT JOIN (SELECT d.day::text AS day, sum(d.samples)::text AS samples FROM agent_days d
                  WHERE d.cluster_id = ${agent.clusterId}::uuid AND ${node}
                    AND d.day >= ${list[0]!}::date GROUP BY 1) x ON true`.execute(systemDb);
  const since = r.rows[0]?.since ?? null;
  const byDay = new Map(r.rows.filter((x) => x.day).map((x) => [x.day, Number(x.samples)]));
  const born = agent.firstSeenAt?.toISOString().slice(0, 10) ?? null;
  return list.map((d) => ({
    day: d,
    // Before it was installed: nothing, and that is known.
    samples:
      byDay.get(d) ?? ((since !== null && d >= since) || (born !== null && d < born) ? 0 : null),
  }));
}

async function keyOf(systemDb: Database, agent: Agent) {
  const m = agent.machines.find((x) => x.tokenId || x.prefix);
  if (m?.prefix && !m.clusterId) return { prefix: m.prefix, revoked: false, retired: true };
  if (!agent.clusterId) return null;
  const keys = await systemDb
    .selectFrom('cluster_tokens')
    .select(['id', 'prefix', 'revoked_at'])
    .where('cluster_id', '=', agent.clusterId)
    .execute();
  // Which one it used is known since this WatchLog counts; before, only when there is just one.
  const key = keys.find((k) => k.id === m?.tokenId) ?? (keys.length === 1 ? keys[0] : undefined);
  return key ? { prefix: key.prefix, revoked: key.revoked_at !== null, retired: false } : null;
}

async function securityOf(
  systemDb: Database,
  agent: Agent,
): Promise<{ part: Static<typeof Part>; checks: number | null }> {
  if (!agent.clusterId) return { part: { state: 'unknown', cause: null }, checks: null };
  const node = agent.kind === 'server' ? sql`r.node = ${agent.name}` : sql`true`;
  // Whether a report came, and how many checks the last look made: never what one found.
  const r = await sql<{ reports: number; checks: number | null }>`
    SELECT (SELECT count(*)::int FROM security_reports r
             WHERE r.cluster_id = ${agent.clusterId}::uuid AND ${node}) AS reports,
           (SELECT count(*)::int FROM security_state s, jsonb_object_keys(
                     CASE jsonb_typeof(s.checks) WHEN 'object' THEN s.checks ELSE '{}' END) k
             WHERE s.cluster_id = ${agent.clusterId}::uuid) AS checks`.execute(systemDb);
  const { reports, checks } = r.rows[0]!;
  return {
    part: { state: reports > 0 ? 'on' : agent.lastDataAt ? 'off' : 'unknown', cause: null },
    checks: reports > 0 && checks ? checks : null,
  };
}
