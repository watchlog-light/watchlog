// SPDX-License-Identifier: AGPL-3.0-only
// The four default egress rules (ADR-187, ADR-370), for Kubernetes clusters and Server fleets:
//   - egress.new_destination: a source talks to a destination and port that weren't in its
//     inventory, once the cluster and the source have learned for 7 days; quiet for private
//     networks, local names and "Internet" (slice 1), and for anything expected (ADR-186);
//   - egress.raw_ip: connections in 10 minutes to one public raw network and port, one alert per
//     server (or Compose project) or namespace, for RAW_IP_FOR_SECONDS, until RAW_IP_CLEAR;
//   - egress.large_upload_new: more than 100 MiB sent in an hour to a destination first seen in
//     the last 24 hours;
//   - egress.shut_open: a connection got through to something marked "shut on purpose".
// One-off containers, pods and Jobs are one source per image (ADR-368): what the image has
// learned in any run counts for all of them, so a new place raises the alert as for any other.
// The alert's subject is the source, in its platform's labels (a workload; a Compose service or
// a container on its host), so probable cause finds it (change_before_egress). Every time comes
// from the engine's clock (`ctx.now`).
import { sql } from 'kysely';
import { authorisedScope } from '../../lib/victoria.js';
import type { Condition, DefaultRule } from '../alerts/defaults.js';
import type { EvalContext, RuleEvaluator } from '../alerts/engine.js';
import { validCondition } from '../alerts/metric-rules.js';
import type { Observation, Severity } from '../alerts/state-machine.js';
import {
  covers,
  identityKey,
  imageIdentity,
  loadExpectations,
  type ParsedExpectation,
} from './expected.js';
import { edgeOf, SOURCE_LABELS, type ClusterKind, type SourceIdentity } from './inventory.js';
import { egressLearningMs, learningStart } from './learning.js';
import { imageHistory, loadOneOffs, maybeJoined, type OneOff } from './one-offs.js';
import { EGRESS_NEW_CLASSES, EGRESS_NEW_MS } from './read.js';

export const EGRESS_NEW_DESTINATION = 'egress.new_destination';
export const EGRESS_RAW_IP = 'egress.raw_ip';
export const EGRESS_LARGE_UPLOAD = 'egress.large_upload_new';
export const EGRESS_SHUT_OPEN = 'egress.shut_open';
export const isEgressRule = (key: string | null | undefined): boolean =>
  !!key && key.startsWith('egress.');

/** "New external destination" resolves after this long without traffic to it (ADR-187). */
export const EGRESS_QUIET_MS = 24 * 3_600_000;
/** Raw IP counts connections over this window, and resolves after as long below it. */
export const RAW_IP_WINDOW = '10m';
/**
 * Raw IP egress's defaults. Placeholders until production data sets them: a new alert needs
 * more than RAW_IP_VALUE connections for RAW_IP_FOR_SECONDS, and an open one stays open while
 * its count is above RAW_IP_CLEAR (the rule's `condition.clear`).
 */
export const RAW_IP_FOR_SECONDS = 1500;
export const RAW_IP_CLEAR = 1;
export const RAW_IP_VALUE = 4;
/** The most members a merged Raw IP alert lists; `memberCount` says how many. */
export const RAW_IP_MEMBERS_MAX = 100;
/** 100 MiB: alert thresholds are typed and shown in MiB (slice 1). */
export const LARGE_UPLOAD_BYTES = 100 * 2 ** 20;

/** A source's labels on its alert, in the platform's vocabulary (ADR-124). */
export function sourceLabels(s: SourceIdentity): Record<string, string> {
  // One-off containers, pods and Jobs of one image (ADR-368).
  if (s.image !== undefined) {
    return s.namespace === undefined
      ? { image: s.image }
      : { namespace: s.namespace, image: s.image };
  }
  // A server's service or process group (ADR-212): on its server.
  if (s.workload !== undefined && s.host !== undefined) {
    return { node: s.host, workload_kind: s.workload_kind!, workload: s.workload };
  }
  if (s.workload !== undefined) {
    return { namespace: s.namespace!, workload_kind: s.workload_kind!, workload: s.workload };
  }
  if (s.compose_service !== undefined) {
    return { compose_project: s.compose_project!, compose_service: s.compose_service };
  }
  return { node: s.host!, container: s.container! };
}

/** "shop/Deployment/orders", "shop/api", "docker-01/redis": the fingerprint's source part. */
function sourceRef(s: SourceIdentity): string {
  if (s.image !== undefined)
    return s.namespace === undefined ? `image/${s.image}` : `${s.namespace}/image/${s.image}`;
  if (s.workload !== undefined && s.host !== undefined)
    return `${s.host}/${s.workload_kind}/${s.workload}`;
  if (s.workload !== undefined) return `${s.namespace}/${s.workload_kind}/${s.workload}`;
  if (s.compose_service !== undefined) return `${s.compose_project}/${s.compose_service}`;
  return `${s.host}/${s.container}`;
}

const fingerprintOf = (s: SourceIdentity, destination: string, port: number) =>
  `egress:${sourceRef(s)}>${destination}:${port}`;

/** A row's source with its keys in sourceRef's order (jsonb reorders them). */
function identity(raw: unknown): SourceIdentity {
  return raw as SourceIdentity;
}

function labelsOf(s: SourceIdentity, destination: string, port: number) {
  return { ...sourceLabels(s), destination, port: String(port) };
}

/** The open (pending or firing) alerts of this rule and cluster, by fingerprint. */
async function openFingerprints(ctx: EvalContext): Promise<Set<string>> {
  const rows = await ctx.db
    .selectFrom('alert_states')
    .select('fingerprint')
    .where('rule_id', '=', ctx.rule.id)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('state', '<>', 'resolved')
    .execute();
  return new Set(rows.map((r) => r.fingerprint));
}

/**
 * The rule's alerts that are firing (not pending): Raw IP egress's resolve level holds only
 * these open. A pending alert still needs more than the threshold for the whole hold.
 */
async function firingFingerprints(ctx: EvalContext): Promise<Set<string>> {
  const rows = await ctx.db
    .selectFrom('alert_states')
    .select('fingerprint')
    .where('rule_id', '=', ctx.rule.id)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('state', '=', 'firing')
    .execute();
  return new Set(rows.map((r) => r.fingerprint));
}

/** "New external destination" keeps one open alert per source (ADR-229): this fingerprint. */
export const groupFingerprint = (s: SourceIdentity) => `egress-new:${sourceRef(s)}`;
/** The most destinations an alert's details list (the newest); the count says how many. */
export const GROUP_LIST_MAX = 100;

/** The rule's open alerts by fingerprint: since when, and when a message last went out. */
async function openGroups(
  ctx: EvalContext,
): Promise<Map<string, { startedAt: number; lastNotifiedAt: number | null }>> {
  const rows = await ctx.db
    .selectFrom('alert_states')
    .select(['fingerprint', 'started_at', 'last_notified_at'])
    .where('rule_id', '=', ctx.rule.id)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('state', '<>', 'resolved')
    .execute();
  return new Map(
    rows.map((r) => [
      r.fingerprint,
      {
        startedAt: new Date(r.started_at).getTime(),
        lastNotifiedAt: r.last_notified_at ? new Date(r.last_notified_at).getTime() : null,
      },
    ]),
  );
}

/** How many sources of the cluster use each destination (any port); an image's one-offs are one. */
async function sourcesUsing(
  ctx: EvalContext,
  destinations: string[],
): Promise<Map<string, number>> {
  if (destinations.length === 0) return new Map();
  const rows = await ctx.db
    .selectFrom('egress_destinations as d')
    .leftJoin('egress_sources as s', (j) =>
      j.onRef('s.cluster_id', '=', 'd.cluster_id').onRef('s.source', '=', 'd.source'),
    )
    .select([
      'd.destination',
      sql<string>`count(DISTINCT CASE WHEN s.one_off THEN to_jsonb(coalesce(s.image, '?')) ELSE d.source END)`.as(
        'n',
      ),
    ])
    .where('d.cluster_id', '=', ctx.cluster.id)
    .where('d.destination', 'in', [...new Set(destinations)])
    .groupBy('d.destination')
    .execute();
  return new Map(rows.map((r) => [r.destination, Number(r.n)]));
}

const iso = (d: Date) => d.toISOString();

/**
 * New external destination. A row qualifies when it was first seen after the cluster's and
 * its source's learning ended, is a name or a public network (never a private network, a local
 * name or "Internet"), isn't marked expected (the inventory's copy, kept in sync, ADR-186) and
 * wasn't only "before" the oldest retained sample. For a one-off, the source is its image: both
 * moments are the earliest of all its runs.
 *
 * One alert per source (ADR-229): a destination first seen in the last 24 hours opens it, and
 * while it is open every new destination of that source joins it (first seen since it
 * started). It lists them, newest first, and resolves when none has had traffic for 24 hours.
 * A repeat message goes out only when destinations joined since the last one (`changedAt`),
 * and names those (`added`).
 */
const newDestination: RuleEvaluator = {
  kinds: ['kubernetes', 'server'],
  async evaluate(ctx) {
    const cluster = await ctx.db
      .selectFrom('clusters')
      .select(['egress_learning_since', 'first_seen_at', 'created_at'])
      .where('id', '=', ctx.cluster.id)
      .executeTakeFirst();
    if (!cluster) return [];
    const learnMs = egressLearningMs();
    const learnedAt = learningStart(cluster).getTime() + learnMs;
    // The cluster is still learning: nothing new can qualify yet.
    if (ctx.now < learnedAt) return [];
    const [open, rows] = await Promise.all([
      openGroups(ctx),
      ctx.db
        .selectFrom('egress_destinations as d')
        .leftJoin('egress_sources as s', (j) =>
          j.onRef('s.cluster_id', '=', 'd.cluster_id').onRef('s.source', '=', 'd.source'),
        )
        .select([
          'd.source',
          'd.destination',
          'd.port',
          'd.destination_class',
          'd.first_seen',
          's.first_seen as source_first_seen',
          's.one_off',
          's.image',
        ])
        .where('d.cluster_id', '=', ctx.cluster.id)
        .where('d.destination_class', 'in', [...EGRESS_NEW_CLASSES])
        .where('d.pattern', 'is', null)
        .where('d.first_seen_before', '=', false)
        .where('d.first_seen', '>=', new Date(learnedAt))
        .where('d.last_seen', '>=', new Date(ctx.now - EGRESS_QUIET_MS))
        .execute(),
    ]);
    // One-offs are their image; one whose image isn't known stays a source of its own.
    const history = rows.some((r) => r.one_off && r.image)
      ? await imageHistory(ctx.db, ctx.rule.org_id, ctx.cluster.id)
      : null;
    const joined: typeof rows = [];
    const once = new Set<string>();
    for (const r of rows) {
      if (!r.one_off || !r.image || !history) {
        joined.push(r);
        continue;
      }
      const source = imageIdentity(r.image, identity(r.source).namespace);
      const key = `${identityKey(source)}\u0000${r.destination}\u0000${r.port}`;
      const h = history.get(identityKey(source));
      const d = h?.destinations.get(`${r.destination}\u0000${r.port}`);
      if (once.has(key) || !h || !d || d.before || d.first.getTime() < learnedAt) continue;
      once.add(key);
      joined.push({ ...r, source, first_seen: d.first, source_first_seen: h.first });
    }
    const kept = joined.filter((r) => {
      const first = new Date(r.first_seen).getTime();
      const sourceFirst = r.source_first_seen ? new Date(r.source_first_seen).getTime() : first;
      // The source is learning (a new workload or container): its destinations are learned.
      if (first < sourceFirst + learnMs) return false;
      if (first >= ctx.now - EGRESS_NEW_MS) return true;
      // An older one stays while its source's alert, which it joined, is open.
      const g = open.get(groupFingerprint(identity(r.source)));
      return !!g && first >= g.startedAt;
    });
    const using = await sourcesUsing(
      ctx,
      kept.map((r) => r.destination),
    );
    // Per source, newest first.
    const bySource = new Map<string, { source: SourceIdentity; rows: typeof kept }>();
    for (const r of kept) {
      const s = identity(r.source);
      const fp = groupFingerprint(s);
      const g = bySource.get(fp) ?? { source: s, rows: [] };
      g.rows.push(r);
      bySource.set(fp, g);
    }
    const out: Observation[] = [];
    for (const [fp, g] of bySource) {
      g.rows.sort(
        (a, b) =>
          new Date(b.first_seen).getTime() - new Date(a.first_seen).getTime() ||
          a.destination.localeCompare(b.destination) ||
          a.port - b.port,
      );
      const list = g.rows.map((r) => ({
        destination: r.destination,
        port: r.port,
        class: r.destination_class,
        firstSeen: iso(new Date(r.first_seen)),
        // Other sources of the cluster or fleet that use it ("Nothing else … talks to it").
        others: Math.max(0, (using.get(r.destination) ?? 1) - 1),
      }));
      const newest = list[0]!;
      const oldest = new Date(g.rows[g.rows.length - 1]!.first_seen).getTime();
      // "New since the last message" only when messages go somewhere: a rule with no channel
      // (the read-only demo's) sends none, though the alert still records a notify time.
      const lastNotified = open.get(fp)?.lastNotifiedAt ?? null;
      const messaged = (ctx.rule.channel_ids?.length ?? 0) > 0;
      const added =
        lastNotified === null || !messaged
          ? []
          : list.filter((d) => Date.parse(d.firstSeen) > lastNotified).map(destinationText);
      out.push({
        fingerprint: fp,
        severity: ctx.rule.severity as Severity,
        // The newest destination stays in the labels: the Egress page's link, the rule's
        // chart and probable cause (change_before_egress) read it.
        labels: labelsOf(g.source, newest.destination, newest.port),
        details: {
          ...newest,
          count: list.length,
          destinations: list.slice(0, GROUP_LIST_MAX),
          added: added.slice(0, GROUP_LIST_MAX),
        },
        since: oldest,
        changedAt: Date.parse(newest.firstSeen),
      });
    }
    return out;
  },
};

const destinationText = (d: { destination: string; port: number }) =>
  d.port ? `${d.destination}:${d.port}` : d.destination;

const crosses = (c: Condition, v: number) => (c.op === '>' ? v > c.value : v < c.value);

/** Series values summed per inventory edge (Docker replicas fold into their Compose service). */
function perEdge(
  kind: ClusterKind,
  series: { labels: Record<string, string>; points: [number, number | null][] }[],
) {
  const out = new Map<
    string,
    { source: SourceIdentity; destination: string; port: number; cls: string; value: number }
  >();
  for (const s of series) {
    const v = s.points[0]?.[1];
    if (v === null || v === undefined) continue;
    const e = edgeOf(kind, s.labels);
    if (!e) continue;
    const fp = fingerprintOf(e.source, e.destination, e.port);
    const seen = out.get(fp);
    if (seen) seen.value += v;
    else
      out.set(fp, {
        source: e.source,
        destination: e.destination,
        port: e.port,
        cls: e.destination_class,
        value: v,
      });
  }
  return out;
}

function needVictoria(ctx: EvalContext) {
  if (!ctx.victoria) throw new Error('VictoriaMetrics is not configured');
  const cond = ctx.rule.condition;
  if (!validCondition(cond)) throw new Error('invalid condition');
  return { victoria: ctx.victoria, cond };
}

/**
 * The resolve level's problem, or null. `clear` is optional; when set it is a finite number on
 * the quiet side of the threshold (below it for `>`), so an open alert has room to stay open.
 */
export function clearError(c: { op: string; value: number; clear?: unknown }): string | null {
  if (c.clear === undefined) return null;
  if (typeof c.clear !== 'number' || !Number.isFinite(c.clear)) return 'clear must be a number';
  if (c.op === '>' && c.clear >= c.value) return 'clear must be less than the threshold';
  if (c.op === '<' && c.clear <= c.value) return 'clear must be greater than the threshold';
  return null;
}

/**
 * The group a source's raw IP connections merge into: its server (a service, process group or
 * container on a host), its Compose project (a Compose service's replicas span hosts), or its
 * Kubernetes namespace. The fingerprint part, and the alert's labels.
 */
export function rawIpGroup(s: SourceIdentity): { ref: string; labels: Record<string, string> } {
  if (s.namespace !== undefined) return { ref: s.namespace, labels: { namespace: s.namespace } };
  if (s.host !== undefined) return { ref: s.host, labels: { node: s.host } };
  return {
    ref: `compose:${s.compose_project}`,
    labels: { compose_project: s.compose_project! },
  };
}

export const rawIpFingerprint = (ref: string, destination: string, port: number) =>
  `egressip:${ref}>${destination}:${port}`;

/** The group of an older per-source alert, from its labels (sourceLabels' shapes). */
function groupOfLabels(
  l: Record<string, string>,
): { ref: string; labels: Record<string, string> } | null {
  if (l.namespace) return { ref: l.namespace, labels: { namespace: l.namespace } };
  if (l.node) return { ref: l.node, labels: { node: l.node } };
  if (l.compose_project) {
    return { ref: `compose:${l.compose_project}`, labels: { compose_project: l.compose_project } };
  }
  return null;
}

/** A source's own labels from its alert's labels: without the destination and port. */
function memberLabels(l: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(l).filter(([k]) => k !== 'destination' && k !== 'port'));
}

/** A member's name, to sort by: its workload, Compose service or container. */
const memberName = (l: Record<string, string>) =>
  l.workload ?? l.compose_service ?? l.container ?? '';

/**
 * The upgrade to merged Raw IP alerts, the first time the rule runs on a cluster (like
 * ADR-229's fold of "New external destination"): the open per-source alerts
 * ("egress:<source>><network>:<port>") become one per group. The oldest of each group is kept
 * under the new fingerprint (its history and message thread stay); the others resolve with no
 * message, as does any whose group already has a merged alert. Nothing is sent.
 */
export async function foldRawIp(ctx: EvalContext): Promise<number> {
  const rows = await ctx.db
    .selectFrom('alert_states')
    .select(['id', 'fingerprint', 'labels', 'details', 'version'])
    .where('rule_id', '=', ctx.rule.id)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('state', '<>', 'resolved')
    .orderBy('started_at')
    .orderBy('id')
    .execute();
  const old = rows.filter((r) => r.fingerprint.startsWith('egress:'));
  if (old.length === 0) return 0;
  const taken = new Set(rows.map((r) => r.fingerprint).filter((f) => f.startsWith('egressip:')));
  const keep: {
    id: string;
    fingerprint: string;
    labels: Record<string, string>;
    details: unknown;
  }[] = [];
  const drop: string[] = [];
  for (const r of old) {
    const labels = r.labels as Record<string, string>;
    const g = groupOfLabels(labels);
    const port = Number(labels.port);
    if (!g || !labels.destination || !Number.isInteger(port)) continue;
    const fp = rawIpFingerprint(g.ref, labels.destination, port);
    if (taken.has(fp)) {
      drop.push(r.id);
      continue;
    }
    taken.add(fp);
    const details = (r.details ?? {}) as Record<string, unknown>;
    const own = memberLabels(labels);
    keep.push({
      id: r.id,
      fingerprint: fp,
      labels,
      details: {
        ...details,
        members: [{ labels: own, connections: Number(details.connections ?? 0) }],
        memberCount: 1,
      },
    });
  }
  if (drop.length) {
    await ctx.db
      .updateTable('alert_states')
      .set({ state: 'resolved', resolved_at: new Date(ctx.now), version: sql`version + 1` })
      .where('id', 'in', drop)
      .where('state', '<>', 'resolved')
      .execute();
  }
  for (const k of keep) {
    await ctx.db
      .updateTable('alert_states')
      .set({
        fingerprint: k.fingerprint,
        details: JSON.stringify(k.details),
        version: sql`version + 1`,
      })
      .where('id', '=', k.id)
      .execute();
  }
  return keep.length + drop.length;
}

/**
 * Raw IP egress: connections to one public raw network and port (the `/24` or `/48` the series
 * carry, ADR-104) over 10 minutes, one alert per server (or Compose project) or Kubernetes
 * namespace × network × port, listing its sources as members. The largest 10-minute count of
 * the last 10 minutes is taken per source, and each source is judged on its own count (ADR-266):
 * a source is a member while its count is above the threshold, or above `condition.clear`
 * (RAW_IP_CLEAR) once the alert fires, so a count that wavers around the threshold is one
 * alert. A new alert is held for the rule's for (RAW_IP_FOR_SECONDS by default); the alert's
 * count is its largest member's. Sources an expectation covers (ADR-186: one source, some
 * sources, a server's or namespace's, or every source) are left out; a group with none left
 * has no alert. A member joining or leaving changes the details only, which sends nothing.
 * Private networks never fire it (ADR-185).
 */
const rawIp: RuleEvaluator = {
  kinds: ['kubernetes', 'server'],
  async evaluate(ctx) {
    const { victoria, cond } = needVictoria(ctx);
    const bad = clearError(cond);
    if (bad) throw new Error(`invalid condition: ${bad}`);
    const level = (cond as Condition & { clear?: number }).clear ?? cond.value;
    const kind = ctx.cluster.kind;
    await foldRawIp(ctx);
    const expr =
      `max_over_time((sum by (${SOURCE_LABELS[kind]}, dst_kind, dst, dst_port) ` +
      `(increase(watchlog_flow_connections_total{dst_kind="external"}[${RAW_IP_WINDOW}])))` +
      `[${RAW_IP_WINDOW}:1m])`;
    // The org's own cluster, read under withOrg by the engine (ADR-174).
    const [series, open, expected, oneOffs] = await Promise.all([
      victoria.query(authorisedScope(ctx.cluster.id), expr, ctx.now / 1000),
      firingFingerprints(ctx),
      loadExpectations(ctx.db, ctx.rule.org_id, ctx.cluster.id),
      recentOneOffs(ctx),
    ]);
    const groups = new Map<
      string,
      {
        labels: Record<string, string>;
        destination: string;
        port: number;
        cls: string;
        members: { source: SourceIdentity; connections: number }[];
      }
    >();
    for (const e of perEdge(kind, series).values()) {
      if (e.cls !== 'public_network' || !(e.value > 0)) continue;
      const row = {
        source: e.source,
        joined: maybeJoined(e.source, oneOffs.get(identityKey(e.source))),
        destination: e.destination,
        port: e.port,
        destination_class: e.cls,
      };
      if (expected.some((x) => covers(x, row))) continue;
      const g = rawIpGroup(e.source);
      const fp = rawIpFingerprint(g.ref, e.destination, e.port);
      const group = groups.get(fp) ?? {
        labels: g.labels,
        destination: e.destination,
        port: e.port,
        cls: e.cls,
        members: [],
      };
      group.members.push({ source: e.source, connections: e.value });
      groups.set(fp, group);
    }
    const out: Observation[] = [];
    for (const [fp, g] of groups) {
      // The rule is per source (ADR-266): a member is in the alert while its own count is past
      // the threshold (past the resolve level once the alert fires; while it is pending, every
      // cycle of the hold needs more than the threshold). Summing the members
      // would keep a network that many sources touch now and then open for ever.
      const bar = { op: cond.op, value: open.has(fp) ? level : cond.value };
      const crossing = g.members.filter((m) => crosses(bar, m.connections));
      if (crossing.length === 0) continue;
      const total = Math.max(...crossing.map((m) => m.connections));
      const members = crossing
        .map((m) => ({ labels: sourceLabels(m.source), connections: Math.round(m.connections) }))
        .sort(
          (a, b) =>
            memberName(a.labels).localeCompare(memberName(b.labels)) ||
            JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels)),
        );
      const one = members.length === 1 ? members[0]!.labels : g.labels;
      out.push({
        fingerprint: fp,
        severity: ctx.rule.severity as Severity,
        // One member keeps its own labels (and today's title); more name the group.
        labels: { ...one, destination: g.destination, port: String(g.port) },
        details: {
          destination: g.destination,
          port: g.port,
          class: g.cls,
          connections: Math.round(total),
          threshold: cond.value,
          members: members.slice(0, RAW_IP_MEMBERS_MAX),
          memberCount: members.length,
        },
      });
    }
    return out;
  },
};

/** What is known of the sources used in the last day that are, or may be, one-offs. */
const recentOneOffs = (ctx: EvalContext): Promise<Map<string, OneOff>> =>
  loadOneOffs(ctx.db, ctx.rule.org_id, ctx.cluster.id, new Date(ctx.now - EGRESS_QUIET_MS));

/** "Something shut is open again" looks back this long, and resolves this long after the last. */
export const SHUT_OPEN_MS = 3_600_000;
const MINUTE_MS = 60_000;
export const shutFingerprint = (s: SourceIdentity, destination: string, port: number) =>
  `egress-shut:${sourceRef(s)}>${destination}:${port}`;

/**
 * Something shut is open again (ADR-370): a connection to a destination somebody marked "shut on
 * purpose" got through, which is a completed handshake, not a try. One alert per source (an
 * image for one-offs), destination and port; it stays while one got through in the last hour.
 * What got through before the mark was made doesn't count: a younger mark looks back to it.
 */
const shutOpen: RuleEvaluator = {
  kinds: ['kubernetes', 'server'],
  async evaluate(ctx) {
    const marks = (await loadExpectations(ctx.db, ctx.rule.org_id, ctx.cluster.id)).filter(
      (m) => m.kind === 'shut',
    );
    if (marks.length === 0) return [];
    if (!ctx.victoria) throw new Error('VictoriaMetrics is not configured');
    const kind = ctx.cluster.kind;
    const victoria = ctx.victoria;
    // Whole minutes since a young mark, so that few different windows are asked for.
    const windows = new Map<number, ParsedExpectation[]>();
    for (const m of marks) {
      const age = Math.floor((ctx.now - m.created_at.getTime()) / MINUTE_MS);
      if (age < 1) continue;
      const w = Math.min(SHUT_OPEN_MS / MINUTE_MS, age);
      windows.set(w, [...(windows.get(w) ?? []), m]);
    }
    if (windows.size === 0) return [];
    const oneOffs = await recentOneOffs(ctx);
    const out = new Map<string, Observation>();
    for (const [minutes, list] of windows) {
      const series = await victoria.query(
        authorisedScope(ctx.cluster.id),
        `sum by (${SOURCE_LABELS[kind]}, dst_kind, dst, dst_port) ` +
          `(increase(watchlog_flow_connect_latency_seconds_count{dst_kind="external"}[${minutes}m])) > 0`,
        ctx.now / 1000,
      );
      for (const e of perEdge(kind, series).values()) {
        const joined = maybeJoined(e.source, oneOffs.get(identityKey(e.source)));
        const row = {
          source: e.source,
          joined,
          destination: e.destination,
          port: e.port,
          destination_class: e.cls,
        };
        const mark = list.find((m) => covers(m, row));
        if (!mark) continue;
        const source = joined ?? e.source;
        const fp = shutFingerprint(source, e.destination, e.port);
        const count = Math.max(1, Math.round(e.value));
        const seen = out.get(fp);
        if (seen) {
          (seen.details as { connections: number }).connections += count;
          continue;
        }
        out.set(fp, {
          fingerprint: fp,
          severity: ctx.rule.severity as Severity,
          labels: labelsOf(source, e.destination, e.port),
          details: {
            destination: e.destination,
            port: e.port,
            class: e.cls,
            connections: count,
            markedAt: iso(mark.created_at),
          },
        });
      }
    }
    return [...out.values()];
  },
};

/**
 * Large upload to a new destination: bytes sent over the last hour to one destination and port,
 * past the threshold, when that destination was first seen by the source in the last 24 hours
 * (and isn't a private network, a local name or "Internet", as for "New"). An open alert stays
 * while the hour's total is past the threshold. A cluster whose first-seen look-back hasn't run
 * yet is skipped: until then an upgrade's destinations in use look new.
 */
const largeUpload: RuleEvaluator = {
  kinds: ['kubernetes', 'server'],
  async evaluate(ctx) {
    const { victoria, cond } = needVictoria(ctx);
    const kind = ctx.cluster.kind;
    const cluster = await ctx.db
      .selectFrom('clusters')
      .select('egress_backfilled_at')
      .where('id', '=', ctx.cluster.id)
      .executeTakeFirst();
    if (!cluster?.egress_backfilled_at) return [];
    const expr =
      `sum by (${SOURCE_LABELS[kind]}, dst_kind, dst, dst_port) ` +
      `(increase(watchlog_flow_bytes_total{dst_kind="external", dir="sent"}[1h]))`;
    const series = await victoria.query(authorisedScope(ctx.cluster.id), expr, ctx.now / 1000);
    const hits = [...perEdge(kind, series)].filter(
      ([, e]) => EGRESS_NEW_CLASSES.has(e.cls) && crosses(cond, e.value),
    );
    if (hits.length === 0) return [];
    const [open, rows] = await Promise.all([
      openFingerprints(ctx),
      ctx.db
        .selectFrom('egress_destinations')
        .select(['source', 'destination', 'port', 'first_seen', 'first_seen_before'])
        .where('cluster_id', '=', ctx.cluster.id)
        .where('destination', 'in', [...new Set(hits.map(([, e]) => e.destination))])
        .execute(),
    ]);
    const firstSeen = new Map(
      rows.map((r) => [fingerprintOf(identity(r.source), r.destination, r.port), r]),
    );
    const out: Observation[] = [];
    for (const [fp, e] of hits) {
      const row = firstSeen.get(fp);
      if (!row) continue;
      const first = new Date(row.first_seen);
      const isNew = !row.first_seen_before && first.getTime() >= ctx.now - EGRESS_NEW_MS;
      if (!isNew && !open.has(fp)) continue;
      out.push({
        fingerprint: fp,
        severity: ctx.rule.severity as Severity,
        labels: labelsOf(e.source, e.destination, e.port),
        details: {
          destination: e.destination,
          port: e.port,
          class: e.cls,
          sentBytes: Math.round(e.value),
          threshold: cond.value,
          firstSeen: iso(first),
        },
      });
    }
    return out;
  },
};

const RAW_IP_CONDITION = { op: '>' as const, value: RAW_IP_VALUE, clear: RAW_IP_CLEAR };

/** The four default rules (ADR-187, ADR-370), warning, on by default, editable like every default. */
export const EGRESS_RULES: DefaultRule[] = [
  {
    key: EGRESS_NEW_DESTINATION,
    name: 'New external destination',
    severity: 'warning',
    forSeconds: 0,
    evaluator: newDestination,
  },
  {
    key: EGRESS_RAW_IP,
    name: 'Raw IP egress',
    severity: 'warning',
    forSeconds: RAW_IP_FOR_SECONDS,
    unit: 'count',
    // More than RAW_IP_VALUE connections in 10 minutes (thresholds compare strictly), open
    // until RAW_IP_CLEAR or fewer.
    condition: RAW_IP_CONDITION,
    evaluator: rawIp,
  },
  {
    key: EGRESS_LARGE_UPLOAD,
    name: 'Large upload to a new destination',
    severity: 'warning',
    forSeconds: 0,
    unit: 'bytes',
    condition: { op: '>', value: LARGE_UPLOAD_BYTES },
    evaluator: largeUpload,
  },
  {
    key: EGRESS_SHUT_OPEN,
    name: 'Something shut is open again',
    severity: 'warning',
    forSeconds: 0,
    evaluator: shutOpen,
  },
];
