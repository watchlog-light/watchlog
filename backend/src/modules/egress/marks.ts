// SPDX-License-Identifier: AGPL-3.0-only
// Marks as the API takes them (ADR-186, ADR-370): a source in the platform's vocabulary, which
// alerts a mark answers, and the page's answers: "Yes, it's ours" and "It's shut on purpose" for
// exactly the sources, destinations and ports of one place, taken back by their ids. Both run in
// one transaction: the marks, the inventory rows' copy of them, the alerts they answer.
import { sql, type Transaction } from 'kysely';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import type { DB } from '../../db/types.js';
import {
  covers,
  EGRESS_EXPECTED_MAX,
  identityKey,
  imageIdentity,
  loadExpectations,
  parsePattern,
  syncExpected,
  type CoverableRow,
  type MarkKind,
  type ParsedExpectation,
} from './expected.js';
import type { ClusterKind, SourceIdentity } from './inventory.js';
import { loadOneOffs, maybeJoined } from './one-offs.js';

const Ident = (description: string) =>
  Type.Optional(Type.String({ minLength: 1, maxLength: 253, description }));
export const SourceInput = Type.Object(
  {
    namespace: Ident('Kubernetes: the namespace'),
    workloadKind: Ident('Kubernetes: the workload kind'),
    workload: Ident('Kubernetes: the workload'),
    composeProject: Ident('Docker: the Compose project'),
    composeService: Ident('Docker: the Compose service'),
    host: Ident('Docker: the host (a container outside Compose)'),
    container: Ident('Docker: the container (outside Compose)'),
    image: Ident(
      'The one-off containers (Docker) or the one-off pods and Jobs of a namespace (Kubernetes) of this image, without its tag: they come and go under random names',
    ),
  },
  { additionalProperties: false },
);
export type SourceIn = Partial<Record<keyof typeof SourceInput.properties, string>>;

export const SourceOut = Type.Object({
  namespace: Type.Optional(Type.String()),
  workloadKind: Type.Optional(Type.String()),
  workload: Type.Optional(Type.String()),
  composeProject: Type.Optional(Type.String()),
  composeService: Type.Optional(Type.String()),
  host: Type.Optional(Type.String()),
  container: Type.Optional(Type.String()),
  image: Type.Optional(
    Type.String({ description: 'The one-off containers or Jobs of this image' }),
  ),
});

/** The API's source, in the cluster's vocabulary, as the inventory's identity (ADR-185). */
export function identityOf(kind: ClusterKind, s: SourceIn): SourceIdentity | string {
  if (s.image) {
    // One-off containers, pods and Jobs (ADR-368): by image, in their namespace on Kubernetes.
    const { image, namespace, ...rest } = s;
    if (Object.values(rest).some((v) => v !== undefined) || (kind === 'kubernetes') !== !!namespace)
      return kind === 'kubernetes'
        ? 'One-off pods and Jobs are an image and its namespace'
        : 'One-off containers are an image (and nothing else)';
    return imageIdentity(image, namespace);
  }
  if (kind === 'kubernetes') {
    if (s.composeProject || s.composeService || s.host || s.container)
      return 'A Kubernetes source is a namespace, workload kind and workload';
    if (!s.namespace || !s.workloadKind || !s.workload)
      return 'A Kubernetes source needs namespace, workloadKind and workload';
    return { namespace: s.namespace, workload_kind: s.workloadKind, workload: s.workload };
  }
  // A server's service or process group (ADR-212): on its server.
  if (s.workloadKind || s.workload) {
    if (s.namespace || s.composeProject || s.composeService || s.container)
      return 'A server source is a Compose service, a container on its server, or a service or process group on its server';
    if (
      !s.host ||
      !s.workload ||
      (s.workloadKind !== 'Service' && s.workloadKind !== 'ProcessGroup')
    )
      return 'A service or process group source needs host, workloadKind (Service or ProcessGroup) and workload';
    return { host: s.host, workload_kind: s.workloadKind, workload: s.workload };
  }
  if (s.namespace)
    return 'A server source is a Compose service, a container on its server, or a service or process group on its server';
  if (s.composeProject || s.composeService) {
    if (!s.composeProject || !s.composeService || s.host || s.container)
      return 'A Compose source needs composeProject and composeService (and nothing else)';
    return { compose_project: s.composeProject, compose_service: s.composeService };
  }
  if (!s.host || !s.container) return 'A Docker source needs host and container';
  return { host: s.host, container: s.container };
}

/** A source's identity from its alert's labels (the inverse of rules.ts sourceLabels). */
export function identityOfLabels(l: Record<string, string>): SourceIdentity | null {
  if (l.image) return imageIdentity(l.image, l.namespace);
  if (l.workload && l.workload_kind && l.namespace)
    return { namespace: l.namespace, workload_kind: l.workload_kind, workload: l.workload };
  if (l.workload && l.workload_kind && l.node)
    return { host: l.node, workload_kind: l.workload_kind, workload: l.workload };
  if (l.compose_project && l.compose_service)
    return { compose_project: l.compose_project, compose_service: l.compose_service };
  if (l.node && l.container) return { host: l.node, container: l.container };
  return null;
}

/**
 * Do these marks cover all of an egress alert: every member of a merged Raw IP alert (all
 * listed), or the source's every destination of a "New external destination" alert, or its one
 * destination? Only then does marking it from the alert resolve the alert: a part left uncovered
 * would open it again with a new message.
 */
export function coversAlert(
  marks: ParsedExpectation[],
  alert: { labels: unknown; details: unknown },
  joined: (s: SourceIdentity) => SourceIdentity | null = () => null,
): boolean {
  const labels = (alert.labels ?? {}) as Record<string, string>;
  const d = (alert.details ?? {}) as {
    destination?: string;
    port?: number;
    class?: string;
    members?: { labels: Record<string, string> }[];
    memberCount?: number;
    destinations?: { destination: string; port: number; class: string }[];
    count?: number;
  };
  const covered = (r: CoverableRow) =>
    marks.some((e) => covers(e, { ...r, joined: joined(r.source) }));
  if (Array.isArray(d.members)) {
    if (d.memberCount !== undefined && d.memberCount > d.members.length) return false;
    return d.members.every((m) => {
      const source = identityOfLabels(m.labels);
      return (
        !!source &&
        covered({
          source,
          destination: d.destination ?? '',
          port: Number(d.port),
          destination_class: d.class ?? '',
        })
      );
    });
  }
  const source = identityOfLabels(labels);
  if (!source) return false;
  if (Array.isArray(d.destinations) && (d.count ?? 0) > d.destinations.length) return false;
  const list = Array.isArray(d.destinations)
    ? d.destinations
    : [{ destination: d.destination ?? '', port: Number(d.port), class: d.class ?? '' }];
  return list.every((x) =>
    covered({ source, destination: x.destination, port: x.port, destination_class: x.class }),
  );
}

/** A raw IP alert's members are runs of the last hours. */
const RECENT_MS = 2 * 86_400_000;
/** The rules whose alerts a mark answers. */
const ANSWERED_RULES = ['egress.new_destination', 'egress.raw_ip'];

/**
 * Resolves an alert that somebody answered, at once and with no message: they marked it, there
 * is nothing to tell them. Returns whether it was open.
 */
export async function resolveAnswered(
  db: Database | Transaction<DB>,
  id: string,
  userId: string,
  nowMs: number,
): Promise<boolean> {
  const done = await db
    .updateTable('alert_states')
    .set({
      state: 'resolved',
      resolved_at: new Date(nowMs),
      resolved_reason: 'expected',
      resolved_by: userId,
      version: sql`version + 1`,
    })
    .where('id', '=', id)
    .where('state', '<>', 'resolved')
    .executeTakeFirst();
  return done.numUpdatedRows === 1n;
}

export interface AnswerItem {
  /** A name or a raw network, exactly as the inventory has it: never a pattern. */
  destination: string;
  port: number;
  sources: SourceIdentity[];
}

export type Answered =
  | { ok: true; ids: string[]; rows: number; alertsResolved: number }
  | { ok: false; status: 400 | 409; reason: string };

/**
 * Marks exactly these sources, destinations and ports. What is marked already with the other
 * kind changes its kind, so a second answer never leaves two marks that contradict each other.
 */
export async function answerPlace(
  db: Database,
  at: { orgId: string; clusterId: string; userId: string; nowMs: number },
  kind: MarkKind,
  items: AnswerItem[],
): Promise<Answered> {
  const marks: { pattern: string; port: number; sources: SourceIdentity[] }[] = [];
  for (const i of items) {
    const p = parsePattern(i.destination);
    if (!p.ok) return { ok: false, status: 400, reason: p.reason };
    if (p.pattern.kind === 'suffix')
      return { ok: false, status: 400, reason: 'An answer is for exact names and networks' };
    const byKey = new Map(i.sources.map((s) => [identityKey(s), s]));
    marks.push({
      pattern: p.pattern.text,
      port: i.port,
      // Sorted, so the same sources in another order are the same mark.
      sources: [...byKey].sort(([a], [b]) => a.localeCompare(b)).map(([, s]) => s),
    });
  }
  const { orgId, clusterId, userId, nowMs } = at;
  return db.transaction().execute(async (trx) => {
    const held = await trx
      .selectFrom('egress_expected')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', clusterId)
      .executeTakeFirstOrThrow();
    if (Number(held.n) + marks.length > EGRESS_EXPECTED_MAX) {
      return {
        ok: false as const,
        status: 409 as const,
        reason: `A cluster has at most ${EGRESS_EXPECTED_MAX} marks: remove some, or use a pattern`,
      };
    }
    const ids: string[] = [];
    for (const m of marks) {
      const one = m.sources.length === 1;
      const row = await trx
        .insertInto('egress_expected')
        .values({
          org_id: orgId,
          cluster_id: clusterId,
          kind,
          pattern: m.pattern,
          port: m.port,
          source: one ? JSON.stringify(m.sources[0]) : null,
          sources: one ? null : JSON.stringify(m.sources),
          created_by: userId,
          created_at: new Date(nowMs),
        })
        // The same mark again: this answer is the one that holds.
        .onConflict((oc) =>
          oc
            .expression(
              sql`cluster_id, pattern, coalesce(port, 0), coalesce(source, 'null'::jsonb), coalesce(sources, 'null'::jsonb), coalesce(scope, 'null'::jsonb)`,
            )
            .doUpdateSet({ kind, created_by: userId, created_at: new Date(nowMs) }),
        )
        .returning('id')
        .executeTakeFirstOrThrow();
      ids.push(row.id);
    }
    const tx = trx as unknown as Database;
    const rows = await syncExpected(tx, orgId, clusterId);
    const all = await loadExpectations(tx, orgId, clusterId);
    const open = await trx
      .selectFrom('alert_states as s')
      .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
      .select(['s.id', 's.rule_id', 's.labels', 's.details'])
      .where('s.org_id', '=', orgId)
      .where('s.cluster_id', '=', clusterId)
      .where('s.state', '<>', 'resolved')
      .where('r.rule_key', 'in', ANSWERED_RULES)
      .execute();
    const mine = all.filter((m) => ids.includes(m.id));
    const oneOffs = await loadOneOffs(tx, orgId, clusterId, new Date(nowMs - RECENT_MS));
    const joined = (s: SourceIdentity) => maybeJoined(s, oneOffs.get(identityKey(s)));
    let alertsResolved = 0;
    for (const a of open) {
      if (!coversAlert(all, a, joined) || !touches(mine, a, joined)) continue;
      const resolved = await resolveAnswered(tx, a.id, userId, nowMs);
      if (resolved) alertsResolved++;
      await trx
        .insertInto('alert_activity')
        .values({
          org_id: orgId,
          alert_state_id: a.id,
          rule_id: a.rule_id,
          kind: 'marked_expected',
          user_id: userId,
          at: new Date(nowMs),
          details: JSON.stringify({ expectationId: ids[0], resolved }),
        })
        .execute();
    }
    return { ok: true as const, ids, rows, alertsResolved };
  });
}

/** Is any part of the alert covered by these marks (the ones just made)? */
function touches(
  marks: ParsedExpectation[],
  alert: { labels: unknown; details: unknown },
  joined: (s: SourceIdentity) => SourceIdentity | null,
) {
  const d = (alert.details ?? {}) as Record<string, unknown>;
  const list = (Array.isArray(d.destinations) ? d.destinations : [d]) as Record<string, unknown>[];
  const sources = Array.isArray(d.members)
    ? (d.members as { labels: Record<string, string> }[]).map((m) => m.labels)
    : [(alert.labels ?? {}) as Record<string, string>];
  return list.some((x) => sources.some((l) => partOf(marks, l, x, joined)));
}

const partOf = (
  marks: ParsedExpectation[],
  labels: Record<string, string>,
  x: Record<string, unknown>,
  joined: (s: SourceIdentity) => SourceIdentity | null,
) => {
  const source = identityOfLabels(labels);
  return (
    !!source &&
    marks.some((m) =>
      covers(m, {
        source,
        joined: joined(source),
        destination: String(x.destination ?? ''),
        port: Number(x.port),
        destination_class: String(x.class ?? ''),
      }),
    )
  );
};

/** Takes answers back by their ids; returns what was removed. */
export async function takeBack(
  db: Database,
  orgId: string,
  clusterId: string,
  ids: string[],
): Promise<{ pattern: string; port: number | null; kind: string }[]> {
  return db.transaction().execute(async (trx) => {
    const gone = await trx
      .deleteFrom('egress_expected')
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', clusterId)
      .where('id', 'in', ids)
      .returning(['pattern', 'port', 'kind'])
      .execute();
    if (gone.length) await syncExpected(trx as unknown as Database, orgId, clusterId);
    return gone;
  });
}
