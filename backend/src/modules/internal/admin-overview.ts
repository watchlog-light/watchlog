// SPDX-License-Identifier: AGPL-3.0-only
// The internal admin API's overview (ADR-372): the Cloud admin's first page. What needs a look,
// worst first and nothing when there is nothing; the four numbers; how far each account of this
// week got. And the menu's numbers. Staff only, read-only, across orgs. Test accounts are left
// out, as on Paths. Structured facts only: the page writes the sentences.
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
import { AgentTotalsView } from './admin-agents.js';
import { countMonitors } from './admin-monitors.js';
import { KeyTotalsView, keyTotals, loadKeys } from './admin-keys.js';
import { pathOf, pathsReader, type PathAccount, type PathEvent } from './admin-paths.js';
import { loadAgents, loadOrgs, totalsOf, type Agent } from './agents.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** An install that sends nothing is looked at after an hour, and for two weeks. */
const INSTALL_AFTER_MS = HOUR;
const INSTALL_FOR_MS = 14 * DAY;
/** Somebody who opened the payment page and didn't pay: from an hour later, for a month. */
const CHECKOUT_AFTER_MS = HOUR;
const CHECKOUT_FOR_MS = 30 * DAY;
/** Items of one kind at most; the rest is a number. */
const MAX_ITEMS = 50;

const Iso = Type.String({ format: 'date-time' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

/** One thing to look at; the fields its kind doesn't have are null. */
const Look = Type.Object({
  kind: Type.Union([
    /** An agent's key is refused, or everything it sends is. */
    Type.Literal('refused'),
    /** It sends, and one endpoint answers with an error. */
    Type.Literal('error'),
    /** It was sending and stopped. */
    Type.Literal('silent'),
    /** The install command was copied, and nothing arrives. */
    Type.Literal('installed'),
    /** The payment page was opened, and nothing paid. */
    Type.Literal('checkout'),
    /** More than one minor version behind. */
    Type.Literal('old'),
  ]),
  /** The Owner. */
  userId: Nullable(Type.String()),
  email: Nullable(Type.String()),
  orgId: Nullable(Type.String()),
  /** When it began: the last data, the copy, the payment page. */
  at: Nullable(Iso),
  /** The agents it is about, the worst first, at most 5; `count` has how many there are. */
  agents: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      kind: Type.Union([Type.Literal('server'), Type.Literal('cluster')]),
      version: Nullable(Type.String()),
    }),
  ),
  count: Type.Integer(),
  /** Of the same org, sending now (silent). */
  othersSending: Type.Integer(),
  /** Refused requests today, and the last one's status and endpoint (refused, error). */
  requests: Type.Integer(),
  status: Nullable(Type.Integer()),
  endpoint: Nullable(Type.String()),
  /** Servers asked for on the payment page, where known. */
  nodes: Nullable(Type.Integer()),
  /** installed: kubernetes or servers. */
  start: Nullable(Type.String()),
});
type Look = Static<typeof Look>;

const NewAccount = Type.Object({
  userId: Type.String(),
  email: Type.String(),
  createdAt: Iso,
  /** The five steps of the way, in order. */
  verified: Type.Boolean(),
  sawInstall: Type.Boolean(),
  copied: Type.Boolean(),
  sends: Type.Boolean(),
  alerts: Type.Boolean(),
  /** How far, in Paths' words, and where it stopped. */
  label: Type.String(),
  stoppedAt: Nullable(Type.String()),
});

const Menu = Type.Object({
  monitors: Type.Integer(),
  users: Type.Integer(),
  agents: Type.Integer(),
  keys: Type.Integer(),
});

type InternalApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;
export interface AdminOverviewDeps {
  systemDb: Database;
  now: () => Date;
  version: string;
  staffEmails?: string[];
}

const none = {
  userId: null,
  email: null,
  orgId: null,
  at: null,
  agents: [],
  count: 0,
  othersSending: 0,
  requests: 0,
  status: null,
  endpoint: null,
  nodes: null,
  start: null,
} satisfies Omit<Look, 'kind'>;

const named = (a: Agent) => ({ id: a.id, name: a.name, kind: a.kind, version: a.version });
const ownerOf = (a: Agent) => ({
  userId: a.org.owner?.id ?? null,
  email: a.org.owner?.email ?? null,
  orgId: a.org.id,
});

/** What the agents themselves give to look at, worst first. */
export function agentLooks(agents: Agent[], now: number): Look[] {
  const live = agents.filter((a) => a.org.state === 'active' && a.state !== 'gone');
  const out: Look[] = [];
  const refusedFirst = live
    .filter((a) => a.state === 'refused' || a.error)
    .sort(
      (a, b) =>
        Number(a.state !== 'refused') - Number(b.state !== 'refused') ||
        (b.refusals?.at.getTime() ?? 0) - (a.refusals?.at.getTime() ?? 0),
    );
  for (const a of refusedFirst) {
    out.push({
      ...none,
      ...ownerOf(a),
      kind: a.state === 'refused' ? 'refused' : 'error',
      at: (a.firstSeenAt ?? a.refusals?.at ?? null)?.toISOString() ?? null,
      agents: [named(a)],
      count: 1,
      requests: a.refusals?.today ?? 0,
      status: a.state === 'refused' ? (a.refusals?.status ?? null) : a.error!.status,
      endpoint: a.state === 'refused' ? (a.refusals?.endpoint ?? null) : a.error!.endpoint,
    });
  }
  // One line per org: a customer's network going down is one thing to look at, not ten.
  const silent = new Map<string, Agent[]>();
  for (const a of live) {
    if (a.state !== 'silent' || !a.lastDataAt) continue;
    silent.set(a.org.id, [...(silent.get(a.org.id) ?? []), a]);
  }
  const groups = [...silent.values()].map((g) =>
    g.sort((a, b) => b.lastDataAt!.getTime() - a.lastDataAt!.getTime()),
  );
  groups.sort((a, b) => b[0]!.lastDataAt!.getTime() - a[0]!.lastDataAt!.getTime());
  for (const g of groups) {
    const first = g[0]!;
    out.push({
      ...none,
      ...ownerOf(first),
      kind: 'silent',
      at: first.lastDataAt!.toISOString(),
      agents: g.slice(0, 5).map(named),
      count: g.length,
      othersSending: live.filter((a) => a.org.id === first.org.id && a.state === 'sending').length,
    });
  }
  const old = live
    .filter((a) => a.behind > 1 && a.state === 'sending')
    .sort(
      (a, b) =>
        b.behind - a.behind || a.version!.localeCompare(b.version!, 'en', { numeric: true }),
    );
  if (old.length) {
    out.push({
      ...none,
      kind: 'old',
      at: new Date(now).toISOString(),
      agents: old.slice(0, 5).map(named),
      count: old.length,
    });
  }
  return out;
}

const has = (events: PathEvent[], name: string) => events.some((e) => e.name === name);
const lastOf = (events: PathEvent[], name: string) =>
  [...events].reverse().find((e) => e.name === name);

/** What an account's own way gives to look at: an install that sends nothing, an open payment. */
export function accountLooks(
  accounts: { account: PathAccount; events: PathEvent[]; sends: boolean; paid: boolean }[],
  now: number,
): Look[] {
  const installed: Look[] = [];
  const checkout: Look[] = [];
  for (const { account: a, events, sends, paid } of accounts) {
    const who = { userId: a.userId, email: a.email, orgId: a.orgId };
    const copied = lastOf(events, 'install_command_copied');
    const since = copied && now - copied.ts.getTime();
    if (since && since >= INSTALL_AFTER_MS && since < INSTALL_FOR_MS && !sends) {
      if (!has(events, 'agent_first_heartbeat')) {
        const start = lastOf(events, 'install_page_seen')?.props.kind;
        installed.push({
          ...none,
          ...who,
          kind: 'installed',
          at: copied.ts.toISOString(),
          count: 1,
          start: start === 'kubernetes' ? 'kubernetes' : 'servers',
        });
      }
    }
    const opened = lastOf(events, 'checkout_opened');
    const open = opened && now - opened.ts.getTime();
    if (open && open >= CHECKOUT_AFTER_MS && open < CHECKOUT_FOR_MS && !paid) {
      const nodes = Number(opened.props.nodes);
      checkout.push({
        ...none,
        ...who,
        kind: 'checkout',
        at: opened.ts.toISOString(),
        count: 1,
        nodes: Number.isInteger(nodes) && nodes > 0 ? nodes : null,
      });
    }
  }
  const newest = (x: Look, y: Look) => (y.at ?? '').localeCompare(x.at ?? '');
  return [...installed.sort(newest), ...checkout.sort(newest)];
}

const ORDER: Look['kind'][] = ['refused', 'error', 'silent', 'installed', 'checkout', 'old'];

export function adminOverviewRoutes(app: InternalApp, deps: AdminOverviewDeps): void {
  const { systemDb, now, version } = deps;
  const { accounts, eventsOf, hiddenOf, recordedSince } = pathsReader(deps);

  app.get(
    '/internal/admin/overview',
    {
      schema: {
        summary:
          "The Cloud admin's first page: what needs a look, the totals, and how far this week's accounts got",
        response: {
          200: Type.Object({
            looks: Type.Array(Look),
            agents: AgentTotalsView,
            keys: KeyTotalsView,
            users: Type.Integer(),
            /** Accounts of the last 7 days, test accounts left out. */
            newThisWeek: Type.Integer(),
            /** Orgs on Pro, and how many of them pay. */
            pro: Type.Integer(),
            paying: Type.Integer(),
            /** Requests since 00:00 UTC with a key nobody has (never with an address). */
            unknownKeyRequests: Type.Integer(),
            /** Requests since 00:00 UTC with a key of an organization that is gone. */
            goneKeyRequests: Type.Integer(),
            new: Type.Array(NewAccount),
            served: Type.String(),
          }),
          401: ProblemSchema,
        },
      },
    },
    async () => {
      const at = now();
      const ms = at.getTime();
      const today = at.toISOString().slice(0, 10);
      const orgs = await loadOrgs(systemDb);
      const agents = await loadAgents(systemDb, at, version, {}, orgs);
      const [keys, list, recorded, totals, unknown] = await Promise.all([
        loadKeys(systemDb, at, version, null, { agents, orgs }),
        accounts(null),
        recordedSince(),
        sql<{ users: number; pro: number; paying: number }>`
          SELECT (SELECT count(*)::int FROM users) AS users,
                 (SELECT count(*)::int FROM entitlements WHERE plan = 'pro') AS pro,
                 (SELECT count(*)::int FROM entitlements WHERE plan = 'pro' AND source = 'billing')
                   AS paying`.execute(systemDb),
        // A deleted organization's keys are still known as deleted; the rest are nobody's.
        sql<{ unknown: number; gone: number }>`
          SELECT coalesce(sum(requests) FILTER (WHERE token_hash = ${Buffer.alloc(32)}), 0)::int
                   AS unknown,
                 coalesce(sum(requests) FILTER (WHERE token_hash <> ${Buffer.alloc(32)}), 0)::int
                   AS gone
            FROM key_refusals WHERE day = ${today}::date AND owner_org IS NULL`.execute(systemDb),
      ]);
      const shown = list.filter((a) => !hiddenOf(a));
      const events = await eventsOf([...new Set(shown.map((a) => a.orgId))]);
      const orgSends = new Set(agents.map((a) => a.org.id));
      const paidOrgs = await systemDb
        .selectFrom('entitlements')
        .select('org_id')
        .where('source', '=', 'billing')
        .execute();
      const paid = new Set(paidOrgs.map((r) => r.org_id));
      const hiddenOrgs = new Set(list.filter((a) => hiddenOf(a)).map((a) => a.orgId));
      const looks = [
        ...agentLooks(
          agents.filter((a) => !a.org.owner?.testAccount && !hiddenOrgs.has(a.org.id)),
          ms,
        ),
        ...accountLooks(
          shown
            .filter((a) => orgs.get(a.orgId)?.state === 'active')
            .map((account) => {
              const ev = events.get(account.orgId) ?? [];
              return {
                account,
                events: ev,
                sends: orgSends.has(account.orgId),
                paid: paid.has(account.orgId) || has(ev, 'pro_paid'),
              };
            }),
          ms,
        ),
      ].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
      const week = shown.filter((a) => ms - a.createdAt.getTime() < 7 * DAY);
      const perKind = new Map<string, number>();
      return {
        looks: looks.filter((l) => {
          const n = (perKind.get(l.kind) ?? 0) + 1;
          perKind.set(l.kind, n);
          return n <= MAX_ITEMS;
        }),
        agents: totalsOf(agents),
        keys: keyTotals(keys),
        users: totals.rows[0]!.users,
        newThisWeek: week.length,
        pro: totals.rows[0]!.pro,
        paying: totals.rows[0]!.paying,
        unknownKeyRequests: unknown.rows[0]!.unknown,
        goneKeyRequests: unknown.rows[0]!.gone,
        new: week.slice(0, MAX_ITEMS).map((a) => {
          const ev = events.get(a.orgId) ?? [];
          const p = pathOf(a, ev, recorded);
          return {
            userId: a.userId,
            email: a.email,
            createdAt: a.createdAt.toISOString(),
            verified: !!a.emailVerifiedAt || has(ev, 'email_verified'),
            sawInstall: has(ev, 'install_page_seen') || has(ev, 'cluster_created'),
            copied: has(ev, 'install_command_copied'),
            sends: p.firstResult,
            alerts: has(ev, 'alert_channel_connected') || has(ev, 'first_alert_sent'),
            label: p.label,
            stoppedAt: p.stoppedAt,
          };
        }),
        served: version,
      };
    },
  );

  app.get(
    '/internal/admin/counts',
    {
      schema: {
        summary: "The menu's numbers: users, agents, keys and monitors",
        response: { 200: Menu, 401: ProblemSchema },
      },
    },
    async () => {
      const at = now();
      const orgs = await loadOrgs(systemDb);
      const agents = await loadAgents(systemDb, at, version, {}, orgs);
      const [keys, users, monitors] = await Promise.all([
        loadKeys(systemDb, at, version, null, { agents, orgs }),
        sql<{ n: number }>`SELECT count(*)::int AS n FROM users`.execute(systemDb),
        countMonitors(systemDb),
      ]);
      return {
        monitors,
        users: users.rows[0]!.n,
        agents: totalsOf(agents).all,
        keys: keyTotals(keys).all,
      };
    },
  );
}
