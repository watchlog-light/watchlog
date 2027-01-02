// SPDX-License-Identifier: AGPL-3.0-only
// The internal admin API's keys (ADR-372): every key of every org for the Cloud admin's Keys
// page: agent keys, API tokens, AI apps and metrics keys, who made each, when it was last used
// and how. Its first characters only: no hash, no full key and no address is selected here, and
// nothing here makes, changes or revokes a key. An API token's own history says that staff saw
// it, as in a support session (the security page promises it).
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
import { newId } from '../../lib/ids.js';
import { ProblemSchema } from '../auth/schemas.js';
import { STAFF_LABEL } from '../support/service.js';
import { AgentOrgView, AgentOwnerView, orgFilter } from './admin-agents.js';
import { loadAgents, loadOrgs, type Agent, type AgentOrg } from './agents.js';

const DAY = 86_400_000;
/** Not used for this long: quiet. */
const QUIET_MS = 7 * DAY;
/** A refused key is listed as refused while something still tries it. */
const REFUSED_MS = DAY;
/** Names of an agent key's servers shown; the page says how many more. */
const NAMES_SHOWN = 3;
const Iso = Type.String({ format: 'date-time' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

const Kind = Type.Union([
  Type.Literal('agent'),
  Type.Literal('api'),
  Type.Literal('app'),
  Type.Literal('metrics'),
]);
const State = Type.Union([
  Type.Literal('in_use'),
  Type.Literal('quiet'),
  Type.Literal('never'),
  Type.Literal('refused'),
  Type.Literal('expired'),
  Type.Literal('revoked'),
]);
type KeyState = Static<typeof State>;

export const KeyRow = Type.Object({
  id: Type.String(),
  kind: Kind,
  /** The token's or app's name; an agent key's servers or cluster (`names`); null: unnamed. */
  name: Nullable(Type.String()),
  names: Type.Array(Type.String()),
  moreNames: Type.Integer(),
  /** wl_ct_K3xdQ2…: the kind's mark and the first 8 characters. */
  prefix: Type.String(),
  org: AgentOrgView,
  /** Who made it; for an agent key nobody is stored, so the org's Owner (`byOwner`). */
  by: Nullable(AgentOwnerView),
  byOwner: Type.Boolean(),
  madeAt: Iso,
  lastUsedAt: Nullable(Iso),
  expiresAt: Nullable(Iso),
  state: State,
  /** An agent key's agents, and how many of them send now. */
  agents: Nullable(Type.Integer()),
  sending: Nullable(Type.Integer()),
  /** Its agent, when there is just one. */
  agentId: Nullable(Type.String()),
  /** Requests refused since 00:00 UTC. */
  refusedToday: Type.Integer(),
  /** From a cluster that was deleted. */
  retired: Type.Boolean(),
  /** Questions through the MCP server in 7 days (API tokens and AI apps). */
  questions7d: Nullable(Type.Integer()),
  /** An API token that was used over REST. */
  rest: Type.Boolean(),
  /** Metrics that arrive with a metrics key. */
  metrics: Nullable(Type.Integer()),
});
export type KeyRow = Static<typeof KeyRow>;

export const KeyTotalsView = Type.Object({
  /** Keys that could be used, and refused ones that still are. */
  all: Type.Integer(),
  inUse: Type.Integer(),
  quiet: Type.Integer(),
  never: Type.Integer(),
  refused: Type.Integer(),
  /** Revoked and expired ones: not in `all`. */
  ended: Type.Integer(),
  agent: Type.Integer(),
  api: Type.Integer(),
  app: Type.Integer(),
  metrics: Type.Integer(),
});

const SORTS = ['lastUsedAt', 'name', 'owner', 'madeAt', 'state'] as const;
type SortKey = (typeof SORTS)[number];
const STATE_ORDER: KeyState[] = ['refused', 'in_use', 'quiet', 'never', 'expired', 'revoked'];

const ListQuery = Type.Object({
  /** In the key's name, its servers' names, its first characters, an email or the org's name. */
  q: Type.Optional(Type.String({ maxLength: 200 })),
  kind: Type.Optional(Kind),
  /** `unused`: quiet or never used. `ended`: revoked or expired. */
  state: Type.Optional(
    Type.Union([
      Type.Literal('in_use'),
      Type.Literal('unused'),
      Type.Literal('refused'),
      Type.Literal('ended'),
    ]),
  ),
  org: Type.Optional(Type.String({ maxLength: 64 })),
  user: Type.Optional(Type.String({ maxLength: 64 })),
  sort: Type.Optional(
    Type.Union(SORTS.map((k) => Type.Literal(k)) as [ReturnType<typeof Type.Literal<SortKey>>]),
  ),
  dir: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
});

type InternalApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;
export interface AdminKeysDeps {
  systemDb: Database;
  now: () => Date;
  version: string;
}

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const orgView = (o: AgentOrg) => ({ id: o.id, name: o.name, plan: o.plan, state: o.state });

function stateOf(
  k: { revoked: boolean; expiresAt: Date | null; lastUsedAt: Date | null; refusedAt: Date | null },
  now: number,
): KeyState {
  const refusedNow = k.refusedAt !== null && now - k.refusedAt.getTime() < REFUSED_MS;
  if (k.revoked) return refusedNow ? 'refused' : 'revoked';
  if (k.expiresAt && k.expiresAt.getTime() <= now) return 'expired';
  // A key that works, and whose agents get nothing but refusals.
  if (refusedNow && (!k.lastUsedAt || k.refusedAt! > k.lastUsedAt)) return 'refused';
  if (!k.lastUsedAt) return 'never';
  return now - k.lastUsedAt.getTime() < QUIET_MS ? 'in_use' : 'quiet';
}

/** Every key, newest use first. */
export async function loadKeys(
  systemDb: Database,
  at: Date,
  version: string,
  orgIds: string[] | null,
  loaded?: { agents: Agent[]; orgs: Map<string, AgentOrg> },
): Promise<KeyRow[]> {
  const now = at.getTime();
  const of = (column: string) =>
    orgIds ? sql`${sql.ref(column)} = ANY(${orgIds}::uuid[])` : sql`true`;
  const orgs = loaded?.orgs ?? (await loadOrgs(systemDb, orgIds ?? undefined));
  const week = new Date(now - 7 * DAY);
  const today = at.toISOString().slice(0, 10);
  const [agents, clusterKeys, tokens, metricKeys, refused] = await Promise.all([
    loaded?.agents ?? loadAgents(systemDb, at, version, orgIds ? { orgIds } : {}, orgs),
    sql<{
      id: string;
      org_id: string;
      cluster_id: string;
      cluster: string;
      cluster_kind: string;
      prefix: string;
      created_at: Date;
      revoked_at: Date | null;
      last_used_at: Date | null;
      live: number;
    }>`
      SELECT t.id, t.org_id, t.cluster_id, c.name AS cluster, c.kind AS cluster_kind, t.prefix,
             t.created_at, t.revoked_at, t.last_used_at,
             count(*) FILTER (WHERE t.revoked_at IS NULL) OVER (PARTITION BY t.cluster_id)::int
               AS live
        FROM cluster_tokens t JOIN clusters c ON c.id = t.cluster_id
       WHERE ${of('t.org_id')}`.execute(systemDb),
    sql<{
      id: string;
      org_id: string;
      kind: string;
      name: string;
      client: string | null;
      prefix: string;
      created_at: Date;
      expires_at: Date | null;
      revoked_at: Date | null;
      last_used_at: Date | null;
      rest: boolean;
      questions: number;
      user_id: string;
      email: string;
      test_account: boolean;
    }>`
      SELECT t.id, t.org_id, t.kind, t.name, o.client_name AS client, t.prefix, t.created_at,
             t.expires_at, t.revoked_at, t.last_used_at, t.used_rest_at IS NOT NULL AS rest,
             (SELECT count(*)::int FROM mcp_calls m WHERE m.token_id = t.id AND m.at >= ${week})
               AS questions,
             u.id AS user_id, u.email, u.test_account
        FROM api_tokens t
        JOIN users u ON u.id = t.user_id
        LEFT JOIN oauth_clients o ON o.id = t.oauth_client_id
       WHERE ${of('t.org_id')}`.execute(systemDb),
    sql<{
      id: string;
      org_id: string;
      name: string;
      prefix: string;
      created_at: Date;
      revoked_at: Date | null;
      last_used_at: Date | null;
      metrics: number;
      user_id: string | null;
      email: string | null;
      test_account: boolean | null;
    }>`
      SELECT t.id, t.org_id, t.name, t.prefix, t.created_at, t.revoked_at, t.last_used_at,
             (SELECT count(DISTINCT s.metric_id)::int
                FROM own_sources w JOIN own_series s ON s.source_id = w.id
               WHERE w.token_id = t.id) AS metrics,
             u.id AS user_id, u.email, u.test_account
        FROM own_metric_tokens t LEFT JOIN users u ON u.id = t.created_by
       WHERE ${of('t.org_id')}`.execute(systemDb),
    // Refused for the key (401), while it is still tried; a deleted cluster's key too.
    sql<{
      owner_org: string;
      token_id: string | null;
      kind: 'agent' | 'metrics';
      prefix: string | null;
      made_at: Date | null;
      names: string[];
      today: number;
      last_at: Date;
    }>`
      SELECT k.owner_org, k.token_id, k.kind, max(k.prefix) AS prefix, max(r.made_at) AS made_at,
             coalesce(array_agg(DISTINCT k.node) FILTER (WHERE k.node <> ''), '{}') AS names,
             coalesce(sum(k.requests) FILTER (WHERE k.day = ${today}::date), 0)::int AS today,
             max(k.last_at) AS last_at
        FROM key_refusals k LEFT JOIN retired_key_owners r ON r.token_hash = k.token_hash
       WHERE k.owner_org IS NOT NULL AND k.last_at > ${new Date(now - REFUSED_MS)}
         AND ${of('k.owner_org')}
       GROUP BY k.token_hash, k.owner_org, k.token_id, k.kind`.execute(systemDb),
  ]);

  const refusedOf = new Map(refused.rows.filter((r) => r.token_id).map((r) => [r.token_id!, r]));
  const inCluster = new Map<string, Agent[]>();
  for (const a of agents) {
    if (!a.clusterId || a.state === 'gone') continue;
    inCluster.set(a.clusterId, [...(inCluster.get(a.clusterId) ?? []), a]);
  }
  const rows: KeyRow[] = [];
  const names = (all: string[]) => ({
    names: [...all]
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .slice(0, NAMES_SHOWN),
    moreNames: Math.max(0, all.length - NAMES_SHOWN),
  });

  for (const t of clusterKeys.rows) {
    const org = orgs.get(t.org_id);
    if (!org) continue;
    const there = inCluster.get(t.cluster_id) ?? [];
    // Which key an agent used is known since this WatchLog counts; before, a fleet's only
    // working key is the one they all used.
    const alone = t.live === 1 && t.revoked_at === null;
    const uses = (a: Agent) =>
      a.machines.some((m) => m.tokenId === t.id) ||
      (alone && a.machines.every((m) => m.tokenId === null));
    const mine = there.filter(uses);
    const machines = mine.flatMap((a) =>
      a.kind === 'server' ? a.machines : a.machines.filter((m) => m.mode === 'node'),
    );
    const live = machines.filter((m) => m.state !== 'gone');
    const r = refusedOf.get(t.id);
    // Refused otherwise than for the key: over the plan, or an error.
    const other = mine.filter((a) => a.state === 'refused' && !a.refusals?.key);
    const refusedAt =
      r?.last_at ??
      (mine.length && other.length === mine.length
        ? other.map((a) => a.refusals!.at).sort((a, b) => b.getTime() - a.getTime())[0]!
        : null);
    const kubernetes = t.cluster_kind === 'kubernetes';
    const servers = mine.filter((a) => a.kind === 'server').map((a) => a.name);
    const base = {
      revoked: t.revoked_at !== null,
      expiresAt: null,
      // Authenticated but turned away every time: its last use was never one.
      lastUsedAt: !r && refusedAt && mine.every((a) => !a.lastDataAt) ? null : t.last_used_at,
      refusedAt,
    };
    rows.push({
      id: t.id,
      kind: 'agent',
      name: kubernetes || !servers.length ? t.cluster : null,
      ...names(kubernetes ? [] : servers),
      prefix: `wl_ct_${t.prefix}`,
      org: orgView(org),
      by: org.owner,
      byOwner: true,
      madeAt: t.created_at.toISOString(),
      lastUsedAt: iso(base.lastUsedAt),
      expiresAt: null,
      state: stateOf(base, now),
      agents: live.length,
      sending: live.filter((m) => m.state === 'sending').length,
      agentId: mine.length === 1 ? mine[0]!.id : null,
      refusedToday: r?.today ?? other.reduce((n, a) => n + (a.refusals?.today ?? 0), 0),
      retired: false,
      questions7d: null,
      rest: false,
      metrics: null,
    });
  }
  // A deleted cluster's key, listed only while something still tries it.
  for (const r of refused.rows) {
    const org = orgs.get(r.owner_org);
    if (r.token_id || r.kind !== 'agent' || !org || !r.prefix) continue;
    rows.push({
      id: `retired-${r.prefix}`,
      kind: 'agent',
      name: null,
      ...names(r.names),
      prefix: `wl_ct_${r.prefix}`,
      org: orgView(org),
      by: org.owner,
      byOwner: true,
      madeAt: (r.made_at ?? r.last_at).toISOString(),
      lastUsedAt: null,
      expiresAt: null,
      state: 'refused',
      agents: r.names.length,
      sending: 0,
      agentId: null,
      refusedToday: r.today,
      retired: true,
      questions7d: null,
      rest: false,
      metrics: null,
    });
  }
  for (const t of tokens.rows) {
    const org = orgs.get(t.org_id);
    if (!org) continue;
    const app = t.kind === 'oauth';
    rows.push({
      id: t.id,
      kind: app ? 'app' : 'api',
      name: (app ? (t.client ?? t.name) : t.name) || null,
      names: [],
      moreNames: 0,
      prefix: t.prefix.startsWith('wl_') ? t.prefix : `${app ? 'wl_oag_' : 'wl_pat_'}${t.prefix}`,
      org: orgView(org),
      by: { id: t.user_id, email: t.email, testAccount: t.test_account },
      byOwner: false,
      madeAt: t.created_at.toISOString(),
      lastUsedAt: iso(t.last_used_at),
      expiresAt: iso(t.expires_at),
      state: stateOf(
        {
          revoked: t.revoked_at !== null,
          expiresAt: t.expires_at,
          lastUsedAt: t.last_used_at,
          refusedAt: null,
        },
        now,
      ),
      agents: null,
      sending: null,
      agentId: null,
      refusedToday: 0,
      retired: false,
      questions7d: t.questions,
      rest: t.rest,
      metrics: null,
    });
  }
  for (const t of metricKeys.rows) {
    const org = orgs.get(t.org_id);
    if (!org) continue;
    const r = refusedOf.get(t.id);
    rows.push({
      id: t.id,
      kind: 'metrics',
      name: t.name || null,
      names: [],
      moreNames: 0,
      prefix: `wl_mt_${t.prefix}`,
      org: orgView(org),
      by: t.user_id
        ? { id: t.user_id, email: t.email!, testAccount: t.test_account === true }
        : org.owner,
      byOwner: !t.user_id,
      madeAt: t.created_at.toISOString(),
      lastUsedAt: iso(t.last_used_at),
      expiresAt: null,
      state: stateOf(
        {
          revoked: t.revoked_at !== null,
          expiresAt: null,
          lastUsedAt: t.last_used_at,
          refusedAt: r?.last_at ?? null,
        },
        now,
      ),
      agents: null,
      sending: null,
      agentId: null,
      refusedToday: r?.today ?? 0,
      retired: false,
      questions7d: null,
      rest: false,
      metrics: t.metrics,
    });
  }
  return ordered(rows, 'lastUsedAt', 'desc');
}

const ended = (k: KeyRow) => k.state === 'revoked' || k.state === 'expired';

export function keyTotals(keys: KeyRow[]): Static<typeof KeyTotalsView> {
  const live = keys.filter((k) => !ended(k));
  const n = (f: (k: KeyRow) => boolean) => live.filter(f).length;
  return {
    all: live.length,
    inUse: n((k) => k.state === 'in_use'),
    quiet: n((k) => k.state === 'quiet'),
    never: n((k) => k.state === 'never'),
    refused: n((k) => k.state === 'refused'),
    ended: keys.length - live.length,
    agent: n((k) => k.kind === 'agent'),
    api: n((k) => k.kind === 'api'),
    app: n((k) => k.kind === 'app'),
    metrics: n((k) => k.kind === 'metrics'),
  };
}

function ordered(keys: KeyRow[], sort: SortKey, dir: 'asc' | 'desc'): KeyRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  const text = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  const title = (k: KeyRow) => k.name ?? k.names.join(', ');
  const both = (x: string | null, y: string | null, cmp: (a: string, b: string) => number) =>
    x === null ? (y === null ? 0 : 1) : y === null ? -1 : sign * cmp(x, y);
  const by = (a: KeyRow, b: KeyRow): number => {
    switch (sort) {
      case 'name':
        return both(title(a) || null, title(b) || null, text);
      case 'owner':
        return both(a.by?.email ?? null, b.by?.email ?? null, text);
      case 'madeAt':
        return both(a.madeAt, b.madeAt, text);
      case 'state':
        return sign * (STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
      default:
        return both(a.lastUsedAt, b.lastUsedAt, text);
    }
  };
  return [...keys].sort((a, b) => by(a, b) || text(b.madeAt, a.madeAt) || text(a.id, b.id));
}

const matches = (k: KeyRow, q: string) =>
  [k.name, ...k.names, k.prefix, k.by?.email, k.org.name].some((v) => v?.toLowerCase().includes(q));

function inState(k: KeyRow, state: Static<typeof ListQuery>['state']): boolean {
  if (state === 'ended') return ended(k);
  if (ended(k)) return false;
  if (state === 'unused') return k.state === 'quiet' || k.state === 'never';
  return state === undefined || k.state === state;
}

/**
 * "Seen by WatchLog staff" in the history of each API token and AI app that an answer names, at
 * most once a day for each: the page is for looking often, and the history is for its owner.
 */
async function markSeen(systemDb: Database, keys: KeyRow[], at: Date): Promise<void> {
  const ids = keys.filter((k) => k.kind === 'api' || k.kind === 'app').map((k) => k.id);
  if (!ids.length) return;
  const rows = await sql<{ id: string; org_id: string }>`
    SELECT t.id, t.org_id FROM api_tokens t
     WHERE t.id = ANY(${ids}::uuid[])
       AND NOT EXISTS (SELECT 1 FROM api_token_events e
                        WHERE e.token_id = t.id AND e.kind = 'staff_access'
                          AND e.detail->>'page' = 'keys'
                          AND e.at > ${new Date(at.getTime() - DAY)})`.execute(systemDb);
  if (!rows.rows.length) return;
  await systemDb
    .insertInto('api_token_events')
    .values(
      rows.rows.map((t) => ({
        id: newId(),
        token_id: t.id,
        org_id: t.org_id,
        at,
        kind: 'staff_access',
        detail: JSON.stringify({ page: 'keys', by: STAFF_LABEL }),
      })),
    )
    .execute();
}

export function adminKeyRoutes(app: InternalApp, { systemDb, now, version }: AdminKeysDeps): void {
  app.get(
    '/internal/admin/keys',
    {
      schema: {
        summary:
          'Every key with its first characters: whose, made, last used, how and its state; never a hash or an address',
        querystring: ListQuery,
        response: {
          200: Type.Object({
            keys: Type.Array(KeyRow),
            total: Type.Integer(),
            totals: KeyTotalsView,
          }),
          400: ProblemSchema,
          401: ProblemSchema,
        },
      },
    },
    async (request) => {
      const f = request.query;
      const at = now();
      const all = await loadKeys(systemDb, at, version, await orgFilter(systemDb, f));
      const q = f.q?.trim().toLowerCase();
      const found = all.filter(
        (k) => inState(k, f.state) && (!f.kind || k.kind === f.kind) && (!q || matches(k, q)),
      );
      const sort = f.sort ?? 'lastUsedAt';
      const dir = f.dir ?? (f.sort && f.sort !== 'lastUsedAt' ? 'asc' : 'desc');
      const offset = f.offset ?? 0;
      const page = ordered(found, sort, dir).slice(offset, offset + (f.limit ?? 50));
      await markSeen(systemDb, page, at);
      return { keys: page, total: found.length, totals: keyTotals(all) };
    },
  );
}
