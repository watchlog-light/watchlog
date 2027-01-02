// SPDX-License-Identifier: AGPL-3.0-only
// The internal admin API's monitors (ADR-373): every uptime and API monitor of every org for the
// Cloud admin's Monitors page: whose, its name and address, how it is checked and how it is.
// Read-only, staff only. An address's query is shown by its names, never its values: an API key
// is often one. A keyword and what a check answered are not selected here. Measurements' own
// monitors (ADR-296) are left out: they are ours, and have their page.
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
import { ProblemSchema } from '../auth/schemas.js';
import { KINDS, type MonitorKind } from '../uptime/target.js';
import { AgentOrgView, AgentOwnerView, orgFilter } from './admin-agents.js';
import { loadOrgs } from './agents.js';

const DAY = 86_400_000;
const Iso = Type.String({ format: 'date-time' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

const Kind = Type.Union(
  KINDS.map((k) => Type.Literal(k)) as [ReturnType<typeof Type.Literal<MonitorKind>>],
);
const State = Type.Union([
  Type.Literal('up'),
  Type.Literal('slow'),
  Type.Literal('down'),
  /** Made, and not checked yet. */
  Type.Literal('waiting'),
  Type.Literal('paused'),
  /** Nobody checks it: its cluster is gone, or its org is suspended or being deleted. */
  Type.Literal('unchecked'),
]);
type MonitorState = Static<typeof State>;

export const MonitorRow = Type.Object({
  id: Type.String(),
  name: Type.String(),
  /** A URL (its query's values hidden), host:port or a host. */
  address: Type.String(),
  kind: Kind,
  intervalS: Type.Integer(),
  org: AgentOrgView,
  owner: Nullable(AgentOwnerView),
  /** WatchLog Cloud, or an agent of theirs. */
  checker: Type.Union([Type.Literal('cloud'), Type.Literal('agent')]),
  /** That agent's server or cluster. */
  from: Nullable(Type.String()),
  state: State,
  since: Iso,
  /** person, plan or blocked (the address's owner asked us to stop). */
  pauseReason: Nullable(Type.String()),
  /** Down: what kind of error, as a code (timeout, dns, tls, status …). */
  errorKind: Nullable(Type.String()),
  /** Checks of the last 24 whole hours, and how many failed. */
  checks24h: Type.Integer(),
  failures24h: Type.Integer(),
  madeAt: Iso,
});
export type MonitorRow = Static<typeof MonitorRow>;

const MonitorTotals = Type.Object({
  all: Type.Integer(),
  up: Type.Integer(),
  slow: Type.Integer(),
  down: Type.Integer(),
  waiting: Type.Integer(),
  paused: Type.Integer(),
  unchecked: Type.Integer(),
});

const SORTS = ['state', 'name', 'owner', 'kind', 'since', 'madeAt'] as const;
type SortKey = (typeof SORTS)[number];
const STATE_ORDER: MonitorState[] = ['down', 'slow', 'up', 'waiting', 'paused', 'unchecked'];

const ListQuery = Type.Object({
  /** In the monitor's name or address, the Owner's email or the org's name. */
  q: Type.Optional(Type.String({ maxLength: 200 })),
  kind: Type.Optional(Kind),
  state: Type.Optional(State),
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

/** The address with its query's values hidden: https://api.example.com/health?key=… */
export function shownAddress(target: string): string {
  const at = target.indexOf('?');
  if (at < 0) return target;
  const names = target
    .slice(at + 1)
    .split('&')
    .filter(Boolean)
    // A part without "=" can be a key itself.
    .map((part) => (part.includes('=') ? `${part.slice(0, part.indexOf('='))}=…` : '…'));
  return names.length ? `${target.slice(0, at)}?${names.join('&')}` : target.slice(0, at);
}

const ours = sql`SELECT s.system_org_id FROM measurement_system s WHERE s.system_org_id IS NOT NULL`;

/** How many there are, for the menu. */
export async function countMonitors(systemDb: Database): Promise<number> {
  const r = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM uptime_monitors m WHERE m.org_id NOT IN (${ours})`.execute(
    systemDb,
  );
  return r.rows[0]!.n;
}

export async function loadMonitors(
  systemDb: Database,
  at: Date,
  orgIds: string[] | null,
): Promise<MonitorRow[]> {
  const mine = (column: string) =>
    orgIds ? sql`${sql.ref(column)} = ANY(${orgIds}::uuid[])` : sql`true`;
  const [orgs, rows] = await Promise.all([
    loadOrgs(systemDb, orgIds ?? undefined),
    sql<{
      id: string;
      org_id: string;
      name: string;
      target: string;
      kind: MonitorKind;
      interval_s: number;
      checker: 'cloud' | 'agent';
      checker_cluster_id: string | null;
      checker_host: string;
      cluster: string | null;
      paused_at: Date | null;
      pause_reason: string | null;
      state: 'waiting' | 'up' | 'slow' | 'down';
      state_since: Date;
      state_error_kind: string | null;
      created_at: Date;
      checks: number;
      failures: number;
    }>`
      SELECT m.id, m.org_id, m.name, m.target, m.kind, m.interval_s, m.checker,
             m.checker_cluster_id, m.checker_host, c.name AS cluster, m.paused_at,
             m.pause_reason, m.state, m.state_since, m.state_error_kind, m.created_at,
             coalesce(h.checks, 0)::int AS checks, coalesce(h.failures, 0)::int AS failures
        FROM uptime_monitors m
        LEFT JOIN clusters c ON c.id = m.checker_cluster_id AND c.org_id = m.org_id
        LEFT JOIN (SELECT u.monitor_id, sum(u.checks) AS checks, sum(u.failures) AS failures
                     FROM uptime_hours u
                    WHERE u.hour >= ${new Date(at.getTime() - DAY)} AND ${mine('u.org_id')}
                    GROUP BY 1) h ON h.monitor_id = m.id
       WHERE m.org_id NOT IN (${ours}) AND ${mine('m.org_id')}`.execute(systemDb),
  ]);
  return rows.rows.flatMap((m): MonitorRow[] => {
    const org = orgs.get(m.org_id);
    if (!org) return [];
    const state: MonitorState = m.paused_at
      ? 'paused'
      : org.state !== 'active' || (m.checker === 'agent' && !m.checker_cluster_id)
        ? 'unchecked'
        : m.state;
    return [
      {
        id: m.id,
        name: m.name,
        address: shownAddress(m.target),
        kind: m.kind,
        intervalS: m.interval_s,
        org: { id: org.id, name: org.name, plan: org.plan, state: org.state },
        owner: org.owner,
        checker: m.checker,
        from: m.checker === 'agent' ? m.checker_host || m.cluster : null,
        state,
        since: (m.paused_at ?? m.state_since).toISOString(),
        pauseReason: m.paused_at ? m.pause_reason : null,
        errorKind: state === 'down' ? m.state_error_kind : null,
        checks24h: m.checks,
        failures24h: m.failures,
        madeAt: m.created_at.toISOString(),
      },
    ];
  });
}

const matches = (m: MonitorRow, q: string) =>
  [m.name, m.address, m.owner?.email, m.org.name].some((v) => v?.toLowerCase().includes(q));

function ordered(rows: MonitorRow[], sort: SortKey, dir: 'asc' | 'desc'): MonitorRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  const text = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  const by = (a: MonitorRow, b: MonitorRow): number => {
    switch (sort) {
      case 'state':
        return sign * (STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
      case 'owner': {
        const [x, y] = [a.owner?.email ?? null, b.owner?.email ?? null];
        return x === null ? (y === null ? 0 : 1) : y === null ? -1 : sign * text(x, y);
      }
      default:
        return sign * text(a[sort], b[sort]);
    }
  };
  return [...rows].sort(
    (a, b) =>
      by(a, b) ||
      text(a.owner?.email ?? '\uffff', b.owner?.email ?? '\uffff') ||
      text(a.name, b.name) ||
      text(a.id, b.id),
  );
}

export function adminMonitorRoutes(
  app: InternalApp,
  { systemDb, now }: { systemDb: Database; now: () => Date },
): void {
  app.get(
    '/internal/admin/monitors',
    {
      schema: {
        summary: 'Every uptime and API monitor: whose, its name, address, kind and state',
        querystring: ListQuery,
        response: {
          200: Type.Object({
            monitors: Type.Array(MonitorRow),
            total: Type.Integer(),
            /** Of the org's or user's monitors, whatever the other filters. */
            totals: MonitorTotals,
          }),
          400: ProblemSchema,
          401: ProblemSchema,
        },
      },
    },
    async (request) => {
      const f = request.query;
      const all = await loadMonitors(systemDb, now(), await orgFilter(systemDb, f));
      const q = f.q?.trim().toLowerCase();
      const found = all.filter(
        (m) =>
          (!f.state || m.state === f.state) &&
          (!f.kind || m.kind === f.kind) &&
          (!q || matches(m, q)),
      );
      const sort = f.sort ?? 'state';
      const late = sort === 'since' || sort === 'madeAt';
      const offset = f.offset ?? 0;
      const n = (state: MonitorState) => all.filter((m) => m.state === state).length;
      return {
        monitors: ordered(found, sort, f.dir ?? (late ? 'desc' : 'asc')).slice(
          offset,
          offset + (f.limit ?? 50),
        ),
        total: found.length,
        totals: {
          all: all.length,
          up: n('up'),
          slow: n('slow'),
          down: n('down'),
          waiting: n('waiting'),
          paused: n('paused'),
          unchecked: n('unchecked'),
        },
      };
    },
  );
}
