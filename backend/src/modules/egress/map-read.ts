// SPDX-License-Identifier: AGPL-3.0-only
// Reads what the Egress page's map is made of (ADR-367): the inventory's rows used in the range
// without private networks and local names, what is known of the one-offs, the marks, the range's
// traffic from the flow series, and for the questions what was updated before and what is usual.
// Every row is read, whatever their number. Time comes from the caller.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import type { QuerySeries, VictoriaQueryClient } from '../../lib/victoria.js';
import { EGRESS_CHANGE_MS } from '../causes/rules/change-before-egress.js';
import { VERSION_KINDS } from '../causes/rules/common.js';
import { escapeLabelValue } from '../query/catalog.js';
import {
  bestExpectation,
  identityKey,
  imageIdentity,
  loadExpectations,
  maybeExact,
  type ParsedExpectation,
} from './expected.js';
import {
  SOURCE_LABELS,
  sourceOf,
  type DestinationClass,
  type SourceIdentity,
} from './inventory.js';
import { egressLearningDays, egressLearningMs, learningStart } from './learning.js';
import {
  buildMap,
  choicesOf,
  listRows,
  type ListChoices,
  newPlaces,
  placeOfRow,
  type EgressMap,
  type ListRow,
  type MapRow,
  type Shown,
  type PlaceState,
} from './map.js';
import { imageHistory, loadOneOffs } from './one-offs.js';
import { learningOf, sourceMatches, type EgressCluster, type EgressFilters } from './read.js';

const DAY_MS = 86_400_000;
const DAY_S = 86_400;
export const MAP_RANGES = { '24h': DAY_S, '7d': 7 * DAY_S, '30d': 30 * DAY_S } as const;
export type MapRange = keyof typeof MAP_RANGES;
/** The day bars of a place. */
export const PLACE_DAYS = 14;
/** The most names one day query asks for. */
const PLACE_NAMES_MAX = 60;
/** The classes on the map: private networks and local names stay in the list. */
const MAP_CLASSES: DestinationClass[] = ['name', 'public_network', 'internet'];

/** Raw networks that are never on the map, left out of the metrics queries already. */
const PRIVATE_DST = [
  String.raw`(0|10|127)\.[0-9.]+/24`,
  String.raw`169\.254\.[0-9.]+/24`,
  String.raw`172\.(1[6-9]|2[0-9]|3[01])\.[0-9.]+/24`,
  String.raw`192\.168\.[0-9.]+/24`,
  String.raw`100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9.]+/24`,
  String.raw`f[cd][0-9a-f:]+/48`,
  String.raw`fe[89ab][0-9a-f:]*/48`,
].join('|');
const EVERY = 'dst_kind=~"external|internet"';
const OUTSIDE = `${EVERY}, dst!~"${escapeLabelValue(PRIVATE_DST)}"`;

interface Traffic {
  sent: number;
  received: number;
  connections: number;
  failed: number;
  through: number | null;
  /** Connections the agent marked as its own server's address, and the others. */
  own: number;
  other: number;
}
interface RangeTraffic {
  byEdge: Map<string, Traffic>;
  /** The servers a source's traffic came from: a Compose service names none itself. */
  hostsOf: Map<string, Set<string>>;
  /** The servers' public networks (`/24`, `/48`). */
  networks: Set<string>;
}

const edgeKey = (s: SourceIdentity, destination: string, port: number) =>
  `${identityKey(s)}\u0000${destination}\u0000${port}`;

/** The metrics of a range, for the map: one client and a short memory of its answers. */
export class EgressTraffic {
  private readonly kept = new Map<string, { until: number; value: Promise<unknown> }>();
  /** The rows each map showed last, so that they stay from one minute to the next. */
  private readonly shown = new Map<string, Shown>();

  constructor(
    readonly victoria: Pick<VictoriaQueryClient, 'query' | 'queryRange'>,
    private readonly now: () => number,
  ) {}

  /** The same answer for a while: a page asks every minute, and 30 days don't change in one. */
  private keep<T>(key: string, forMs: number, make: () => Promise<T>): Promise<T> {
    const now = this.now();
    const have = this.kept.get(key);
    if (have && have.until > now) return have.value as Promise<T>;
    if (this.kept.size > 500)
      for (const [k, v] of this.kept) if (v.until <= now) this.kept.delete(k);
    const value = make();
    this.kept.set(key, { until: now + forMs, value });
    value.catch(() => this.kept.delete(key));
    return value;
  }

  shownLast = (which: string) => this.shown.get(which);
  showed(which: string, map: EgressMap) {
    // The oldest goes first: a few hundred names for each of the last thousand maps.
    this.shown.delete(which);
    if (this.shown.size >= 1000) this.shown.delete(this.shown.keys().next().value!);
    this.shown.set(which, {
      left: map.left.map((a) => a.id),
      right: map.right.map((p) => p.key),
    });
  }

  /** `all`: with the private networks, which only the list shows. */
  range(c: EgressCluster, rangeS: number, all = false): Promise<RangeTraffic> {
    const ttl = rangeS <= DAY_S ? 20_000 : rangeS <= 7 * DAY_S ? 60_000 : 300_000;
    return this.keep(`range ${c.id} ${rangeS} ${all}`, ttl, () => this.read(c, rangeS, all));
  }

  private async read(c: EgressCluster, rangeS: number, all: boolean): Promise<RangeTraffic> {
    const at = this.now() / 1000;
    const by = `${SOURCE_LABELS[c.kind]}, dst_kind, dst, dst_port`;
    const w = `[${rangeS}s]`;
    const ask = (expr: string) => this.victoria.query(c.scope, expr, at);
    const total = (metric: string, labels: string) =>
      ask(`sum by (${labels}) (increase(${metric}{${all ? EVERY : OUTSIDE}}${w}))`);
    const [connections, failed, bytes, through, networks] = await Promise.all([
      total('watchlog_flow_connections_total', `${by}, dst_own`),
      total('watchlog_flow_connect_failed_total', by),
      total('watchlog_flow_bytes_total', `${by}, dir`),
      total('watchlog_flow_connect_latency_seconds_count', by),
      c.kind === 'server'
        ? ask(`group by (network) (last_over_time(watchlog_host_public_network${w}))`)
        : Promise.resolve([] as QuerySeries[]),
    ]);
    const byEdge = new Map<string, Traffic>();
    const hostsOf = new Map<string, Set<string>>();
    const add = (series: QuerySeries[], put: (t: Traffic, v: number, s: QuerySeries) => void) => {
      for (const s of series) {
        const v = s.points[0]?.[1];
        const l = s.labels;
        const source = sourceOf(c.kind, l);
        if (v === null || v === undefined || !source || !l.dst) continue;
        if (l.host) {
          const key = identityKey(source);
          hostsOf.set(key, (hostsOf.get(key) ?? new Set()).add(l.host));
        }
        const internet = l.dst_kind === 'internet';
        const k = edgeKey(
          source,
          internet ? 'Internet' : l.dst,
          internet ? 0 : Number(l.dst_port ?? 0),
        );
        const t = byEdge.get(k) ?? {
          sent: 0,
          received: 0,
          connections: 0,
          failed: 0,
          through: null,
          own: 0,
          other: 0,
        };
        put(t, v, s);
        byEdge.set(k, t);
      }
    };
    add(connections, (t, v, s) => {
      t.connections += v;
      if (s.labels.dst_own === 'true') t.own += v;
      else t.other += v;
    });
    add(failed, (t, v) => (t.failed += v));
    add(through, (t, v) => (t.through = (t.through ?? 0) + Math.round(v)));
    add(bytes, (t, v, s) => {
      if (s.labels.dir === 'sent') t.sent += v;
      else if (s.labels.dir === 'received') t.received += v;
    });
    // An agent that learned to tell its own address in the middle of the range: what it can't
    // tell apart is from before that, and nothing else has gone there since.
    const mixed = [...byEdge.values()].some((t) => t.own > 0 && t.other > 0);
    if (mixed) {
      const sel = `watchlog_flow_connections_total{dst_kind="external", dst!~"${escapeLabelValue(PRIVATE_DST)}"`;
      const [own, other] = await Promise.all([
        ask(`min by (${by}) (tfirst_over_time(${sel}, dst_own="true"}${w}))`),
        ask(`max by (${by}) (tlast_change_over_time(${sel}, dst_own=""}${w}))`),
      ]);
      const edge = (s: QuerySeries) => {
        const source = sourceOf(c.kind, s.labels);
        return source && edgeKey(source, s.labels.dst ?? '', Number(s.labels.dst_port ?? 0));
      };
      const since = new Map(own.map((s) => [edge(s), s.points[0]?.[1] ?? Infinity]));
      for (const s of other) {
        const k = edge(s);
        const t = k ? byEdge.get(k) : undefined;
        if (t && t.own > 0 && (s.points[0]?.[1] ?? Infinity) <= (since.get(k) ?? 0)) t.other = 0;
      }
    }
    return {
      byEdge,
      hostsOf,
      networks: new Set(networks.flatMap((s) => (s.labels.network ? [s.labels.network] : []))),
    };
  }

  /** Bytes sent by the sources in the last 7 days, per destination and port. */
  week(c: EgressCluster, sources: SourceIdentity[], key: string): Promise<Map<string, number>> {
    return this.keep(`week ${c.id} ${key}`, 600_000, async () => {
      const out = new Map<string, number>();
      for (const m of matchersOf(sources)) {
        const series = await this.victoria.query(
          c.scope,
          `sum by (dst_kind, dst, dst_port) (increase(watchlog_flow_bytes_total{dir="sent", ${OUTSIDE}, ${m}}[7d]))`,
          this.now() / 1000,
        );
        for (const s of series) {
          const k = `${s.labels.dst}\u0000${Number(s.labels.dst_port ?? 0)}`;
          out.set(k, (out.get(k) ?? 0) + (s.points[0]?.[1] ?? 0));
        }
      }
      return out;
    });
  }

  /** Bytes per day to these destinations, the oldest day first; null before the first sample. */
  days(c: EgressCluster, list: { destination: string; port: number }[], key: string) {
    return this.keep(`days ${c.id} ${key}`, 600_000, async () => {
      const end = Math.floor(this.now() / 1000);
      const byPort = new Map<number, string[]>();
      for (const d of list) byPort.set(d.port, [...(byPort.get(d.port) ?? []), d.destination]);
      const totals = new Map<number, number>();
      for (const [port, names] of byPort) {
        const dst = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        const sel = `dst_kind=~"external|internet", dst=~"${escapeLabelValue(dst)}"${port ? `, dst_port="${port}"` : ''}`;
        const series = await this.victoria.queryRange(
          c.scope,
          `sum(increase(watchlog_flow_bytes_total{${sel}}[1d]))`,
          end - (PLACE_DAYS - 1) * DAY_S,
          end,
          DAY_S,
        );
        for (const s of series)
          for (const [ts, v] of s.points) if (v !== null) totals.set(ts, (totals.get(ts) ?? 0) + v);
      }
      return [...totals]
        .sort(([a], [b]) => a - b)
        .map(([ts, bytes]) => ({
          to: new Date(ts * 1000).toISOString(),
          bytes: Math.round(bytes),
        }));
    });
  }
}

/** Label matchers that pick these sources, one selector per kind of source. */
function matchersOf(sources: SourceIdentity[]): string[] {
  const eq = (label: string, v: string | undefined) => `${label}="${escapeLabelValue(v ?? '')}"`;
  const out = new Set<string>();
  for (const s of sources.slice(0, 20)) {
    if (s.compose_service !== undefined)
      out.add(
        `${eq('compose_project', s.compose_project)}, ${eq('compose_service', s.compose_service)}`,
      );
    else if (s.container !== undefined)
      out.add(`${eq('host', s.host)}, ${eq('container', s.container)}`);
    else if (s.workload !== undefined)
      out.add(
        [
          s.namespace !== undefined ? eq('namespace', s.namespace) : eq('host', s.host),
          eq('workload_kind', s.workload_kind),
          eq('workload', s.workload),
        ].join(', '),
      );
  }
  return [...out];
}

// ------------------------------------------------------------------------------ the rows

interface Loaded {
  rows: MapRow[];
  oldest: Date | null;
}

/** Every row of the inventory used since `since` that belongs on the map, with its mark. */
async function loadRows(
  db: Database,
  orgId: string,
  cluster: EgressCluster,
  since: Date,
  traffic: RangeTraffic | null,
  all = false,
): Promise<Loaded> {
  const [rows, oldest, marks, oneOffs, open] = await Promise.all([
    db
      .selectFrom('egress_destinations')
      .select([
        'source',
        'destination',
        'port',
        'destination_class',
        'first_seen',
        'first_seen_before',
        'last_seen',
        'pattern',
      ])
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', cluster.id)
      .where('last_seen', '>=', since)
      .$if(!all, (q) => q.where('destination_class', 'in', MAP_CLASSES))
      .execute(),
    db
      .selectFrom('egress_sources')
      .select((eb) => eb.fn.min('first_seen').as('first'))
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', cluster.id)
      .executeTakeFirst(),
    loadExpectations(db, orgId, cluster.id),
    loadOneOffs(db, orgId, cluster.id, since),
    db
      .selectFrom('alert_states as s')
      .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
      .select([
        's.id',
        sql<string>`s.labels->>'destination'`.as('destination'),
        sql<string>`s.labels->>'port'`.as('port'),
      ])
      .where('s.org_id', '=', orgId)
      .where('s.cluster_id', '=', cluster.id)
      .where('s.state', '=', 'firing')
      .where('r.rule_key', '=', 'egress.shut_open')
      .execute(),
  ]);
  const history = [...oneOffs.values()].some((o) => o.oneOff)
    ? await imageHistory(db, orgId, cluster.id)
    : null;
  // The rows' copy says by which pattern they are marked: only its marks are looked at.
  // A run without a counter of its own in the range (gone before a scrape): what the agent said
  // of the same address for the others holds for it too.
  const ownAddresses = new Map<string, boolean>();
  for (const [k, t] of traffic?.byEdge ?? []) {
    const address = k.slice(k.indexOf('\u0000') + 1);
    if (t.own > 0 || t.other > 0)
      ownAddresses.set(address, t.other === 0 && ownAddresses.get(address) !== false);
  }
  const byPattern = new Map<string, ParsedExpectation[]>();
  for (const m of marks) byPattern.set(m.pattern, [...(byPattern.get(m.pattern) ?? []), m]);
  const opened = new Map(open.map((a) => [`${a.destination}\u0000${a.port}`, a.id]));
  return {
    oldest: oldest?.first ? new Date(oldest.first as Date) : null,
    rows: rows.map((r): MapRow => {
      const source = (
        typeof r.source === 'string' ? JSON.parse(r.source) : r.source
      ) as SourceIdentity;
      const oneOff = oneOffs.get(identityKey(source)) ?? null;
      const joined =
        oneOff?.oneOff && oneOff.image ? imageIdentity(oneOff.image, source.namespace) : null;
      const row = { ...r, source, joined };
      const mark = r.pattern ? bestExpectation(byPattern.get(r.pattern) ?? [], row) : null;
      const t = traffic?.byEdge.get(edgeKey(source, r.destination, r.port));
      return {
        source,
        oneOff,
        destination: r.destination,
        port: r.port,
        cls: r.destination_class as DestinationClass,
        firstSeen: r.first_seen,
        before: r.first_seen_before,
        lastSeen: r.last_seen,
        mark: mark
          ? { id: mark.id, kind: mark.kind, exact: maybeExact(mark), pattern: mark.pattern }
          : null,
        openAlert:
          mark?.kind === 'shut' ? (opened.get(`${r.destination}\u0000${r.port}`) ?? null) : null,
        joinedFirst:
          (joined &&
            history
              ?.get(identityKey(joined))
              ?.destinations.get(`${r.destination}\u0000${r.port}`)) ??
          null,
        sent: t?.sent ?? 0,
        received: t?.received ?? 0,
        connections: t?.connections ?? 0,
        failed: t?.failed ?? 0,
        through: t?.through ?? null,
        own:
          t && t.own + t.other > 0
            ? t.own > 0 && t.other === 0
            : ownAddresses.get(`${r.destination}\u0000${r.port}`) === true,
        ownNetwork: traffic?.networks.has(r.destination) ?? false,
      };
    }),
  };
}

export interface MapAnswer extends EgressMap {
  /** "Day 2 of 7": `day` counts from 1 and stays at `of` once it has learned. */
  learning: Omit<ReturnType<typeof learningOf>, 'days'> & { day: number; of: number };
  traffic: boolean;
  /** Rows of the list under the map: every address, private networks too. */
  listed: number;
  /** New places of the last 7 days that wait for an answer, when the last day has none. */
  waiting: number;
  question: {
    /** The newest change to the source in the hour before; null: none. Left out: not known. */
    updated?: { at: string; kind: string; to: string | null } | null;
    /** What the source usually sends most to, a day. */
    usual?: { name: string; perDay: number } | null;
  } | null;
  /** Machines whose connections can't be read, and whether that is all of them. */
  blind: { machines: string[]; all: boolean };
}

const windowOf = (c: EgressCluster, rangeS: number, nowMs: number) => ({
  nowMs,
  fromMs: nowMs - rangeS * 1000,
  learnedMs: learningStart(c).getTime() + egressLearningMs(),
  lookedBack: !!c.egress_backfilled_at,
});

/** The map of one cluster or fleet. */
export async function readMap(
  db: Database,
  traffic: EgressTraffic | null,
  orgId: string,
  cluster: EgressCluster,
  range: MapRange,
  nowMs: number,
): Promise<MapAnswer> {
  const rangeS = MAP_RANGES[range];
  const weekMs = nowMs - 7 * DAY_MS;
  const fromMs = nowMs - rangeS * 1000;
  const [t, blind, listed] = await Promise.all([
    traffic?.range(cluster, rangeS) ?? Promise.resolve(null),
    blindOf(db, cluster.id),
    countListed(db, orgId, cluster.id, new Date(fromMs)),
  ]);
  const { rows, oldest } = await loadRows(
    db,
    orgId,
    cluster,
    new Date(range === '24h' ? weekMs : fromMs),
    t,
  );
  const inRange = range === '24h' ? rows.filter((r) => r.lastSeen.getTime() >= fromMs) : rows;
  const w = windowOf(cluster, rangeS, nowMs);
  const which = `${cluster.id} ${range}`;
  const map = buildMap(inRange, w, traffic?.shownLast(which));
  traffic?.showed(which, map);
  await nameSchedules(db, cluster, map);
  const { since, until, learning, firstSeenPending } = learningOf(cluster, oldest, nowMs);
  const of = egressLearningDays();
  const day = Math.floor((nowMs - learningStart(cluster).getTime()) / DAY_MS) + 1;
  const first = map.questions[0];
  return {
    ...map,
    learning: {
      since,
      until,
      learning,
      day: Math.min(of, Math.max(1, day)),
      of,
      firstSeenPending,
    },
    traffic: !!t,
    listed,
    waiting:
      range === '24h' && map.totals.new === 0
        ? newPlaces(rows, windowOf(cluster, 7 * DAY_S, nowMs))
        : 0,
    question: first ? await aboutQuestion(db, traffic, orgId, cluster, map, rows, nowMs) : null,
    blind,
  };
}

/** How many rows the list has: one per address and port, and one per one-off image on top. */
async function countListed(db: Database, orgId: string, clusterId: string, since: Date) {
  const r = await sql<{ n: string }>`
    SELECT count(*) AS n FROM (
      SELECT DISTINCT d.destination, d.port,
             CASE WHEN s.one_off THEN coalesce(s.image, '?') END AS image
        FROM egress_destinations d
        LEFT JOIN egress_sources s ON s.cluster_id = d.cluster_id AND s.source = d.source
       WHERE d.org_id = ${orgId} AND d.cluster_id = ${clusterId} AND d.last_seen >= ${since}
    ) rows`.execute(db);
  return Number(r.rows[0]?.n ?? 0);
}

/** At most so many rows in one answer; `total` says how many there are. */
export const LIST_MAX = 500;

/** Every address, one by one: today's table, private networks and local names too. */
export async function readList(
  db: Database,
  traffic: EgressTraffic | null,
  orgId: string,
  cluster: EgressCluster,
  f: EgressFilters & { image?: string; state?: PlaceState; app?: string; place?: string },
  range: MapRange,
  nowMs: number,
): Promise<{ rows: ListRow[]; total: number; truncated: boolean; choices: ListChoices }> {
  const rangeS = MAP_RANGES[range];
  const since = new Date(nowMs - rangeS * 1000);
  const t = traffic ? await traffic.range(cluster, rangeS, true) : null;
  const { rows } = await loadRows(db, orgId, cluster, since, t, true);
  // A plain container names its server; a Compose service is where its traffic came from.
  const onHost = (r: MapRow) =>
    !f.host ||
    !!(f.project && f.service) ||
    (r.source.host !== undefined
      ? r.source.host === f.host
      : !!t?.hostsOf.get(identityKey(r.source))?.has(f.host));
  const ofImage = (r: MapRow) => !f.image || r.oneOff?.image === f.image;
  const mine = rows.filter(
    (r) => sourceMatches(cluster.kind, r.source, f) && onHost(r) && ofImage(r),
  );
  const term = f.q?.trim().toLowerCase();
  const shown = listRows(mine, windowOf(cluster, rangeS, nowMs), f).filter(
    ({ row, words }) =>
      (!f.state || row.state === f.state) &&
      (!term || words.some((x) => x.toLowerCase().includes(term))),
  );
  return {
    rows: shown.slice(0, LIST_MAX).map((x) => x.row),
    total: shown.length,
    truncated: shown.length > LIST_MAX,
    choices: choicesOf(rows, nowMs),
  };
}

/** The sidebar's number: the new places of the last day, from the same rows and rules. */
export async function countNew(
  db: Database,
  traffic: EgressTraffic | null,
  orgId: string,
  cluster: EgressCluster,
  nowMs: number,
): Promise<number> {
  const w = windowOf(cluster, DAY_S, nowMs);
  if (!w.lookedBack || nowMs < w.learnedMs) return 0;
  // Only a raw network's place depends on the metrics (his own server or not).
  const bare = await loadRows(db, orgId, cluster, new Date(w.fromMs), null);
  const n = newPlaces(bare.rows, w);
  const raw = bare.rows.some((r) => r.cls === 'public_network' && !r.mark);
  if (n < 2 || !raw || !traffic) return n;
  const t = await traffic.range(cluster, DAY_S);
  return newPlaces((await loadRows(db, orgId, cluster, new Date(w.fromMs), t)).rows, w);
}

/** What the question's side says beyond its numbers: an update just before, and what is usual. */
async function aboutQuestion(
  db: Database,
  traffic: EgressTraffic | null,
  orgId: string,
  cluster: EgressCluster,
  map: EgressMap,
  rows: MapRow[],
  nowMs: number,
): Promise<MapAnswer['question']> {
  const q = map.questions[0]!;
  const out: NonNullable<MapAnswer['question']> = {};
  const updated = await updatedBefore(db, orgId, cluster, q.source, new Date(q.first));
  if (updated !== undefined) out.updated = updated;
  if (traffic) {
    // A copy: the answer is kept for the next ten minutes, and names are taken out of it below.
    const sent = new Map(
      await traffic.week(cluster, [q.source], identityKey(q.source)).catch(() => []),
    );
    const byPlace = new Map<string, { name: string; perDay: number }>();
    for (const r of rows) {
      const v = sent.get(`${r.destination}\u0000${r.port}`);
      const p = placeOfRow(r);
      if (!v || p.key === q.place || !p.name) continue;
      // One destination once, whoever else talks to it.
      sent.delete(`${r.destination}\u0000${r.port}`);
      const have = byPlace.get(p.key);
      // A day on average, since it is used: what began on Monday isn't spread over a week.
      const days = Math.min(7, Math.max(1, (nowMs - r.firstSeen.getTime()) / DAY_MS));
      byPlace.set(p.key, { name: p.name, perDay: (have?.perDay ?? 0) + v / days });
    }
    const most = [...byPlace.values()].sort((a, b) => b.perDay - a.perDay)[0];
    if (most && most.perDay >= 1) out.usual = { name: most.name, perDay: Math.round(most.perDay) };
  }
  return out;
}

/**
 * The last change of the source's version in the hour before its first connection, as probable
 * cause looks for it (`change_before_egress`). Undefined where WatchLog doesn't see changes: a
 * service, a process group, a one-off.
 */
export async function updatedBefore(
  db: Database,
  orgId: string,
  cluster: { id: string },
  s: SourceIdentity,
  first: Date,
): Promise<{ at: string; kind: string; to: string | null } | null | undefined> {
  let targets: string[];
  if (s.namespace !== undefined) targets = [`${s.workload_kind}/${s.namespace}/${s.workload}`];
  else if (s.container !== undefined) targets = [`Container/${s.host}/${s.container}`];
  else if (s.compose_service !== undefined) {
    const own = await db
      .selectFrom('objects')
      .select(['node', 'name'])
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', cluster.id)
      .where('kind', '=', 'DockerContainer')
      .where('namespace', '=', s.compose_project!)
      .where(sql<boolean>`spec_summary->>'compose_service' = ${s.compose_service}`)
      .execute();
    targets = own.flatMap((o) => [
      `Container/${o.node}/${o.name}`,
      `Compose/${o.node}/${s.compose_project}`,
    ]);
  } else return undefined;
  if (!targets.length) return undefined;
  const m = await db
    .selectFrom('change_markers')
    .select(['ts', 'kind', 'details'])
    .where('org_id', '=', orgId)
    .where('cluster_id', '=', cluster.id)
    .where('target', 'in', [...new Set(targets)])
    .where('kind', 'in', [...VERSION_KINDS])
    .where('ts', '<=', first)
    .where('ts', '>=', new Date(first.getTime() - EGRESS_CHANGE_MS))
    .orderBy('ts', 'desc')
    .executeTakeFirst();
  if (!m) return null;
  const d = (typeof m.details === 'string' ? JSON.parse(m.details) : (m.details ?? {})) as {
    to?: unknown;
    image?: unknown;
    action?: unknown;
  };
  if (d.action === 'down') return null;
  const to = Array.isArray(d.to) ? d.to[0] : d.to;
  return {
    at: new Date(m.ts).toISOString(),
    kind: m.kind,
    to: typeof to === 'string' ? versionOf(to) : null,
  };
}

/** "2.4.0" of `ghcr.io/shop/checkout:2.4.0@sha256:…`; null for `latest` and for none. */
function versionOf(image: string): string | null {
  const name = image.replace(/^[^=/]+=/, '').replace(/@sha256:[0-9a-f]+$/, '');
  const colon = name.indexOf(':', name.lastIndexOf('/') + 1);
  const tag = colon < 0 ? '' : name.slice(colon + 1);
  return /^[\w][\w.-]{0,40}$/.test(tag) && tag !== 'latest' ? tag : null;
}

/** When the map's apps run, where a timer or a CronJob starts them: "every night". */
async function nameSchedules(db: Database, cluster: EgressCluster, map: EgressMap) {
  const mine = map.left.filter((s) => s.kind === 'app' && s.page?.workload);
  if (!mine.length) return;
  const jobs = await db
    .selectFrom('scheduled_jobs')
    .select(['kind', 'name', 'unit', 'node', 'schedule'])
    .where('cluster_id', '=', cluster.id)
    .where('gone_at', 'is', null)
    .where('enabled', '=', true)
    .where('schedule', '<>', '')
    .execute();
  for (const s of mine) {
    const p = s.page!;
    const j = jobs.find((x) =>
      p.namespace !== undefined
        ? x.kind === 'cronjob' &&
          p.workloadKind === 'CronJob' &&
          x.name === `${p.namespace}/${p.workload}`
        : x.kind === 'timer' && x.node === p.host && x.unit === p.workload,
    );
    if (j) s.schedule = j.schedule;
  }
}

/** Machines that report in but whose connections nobody can read. */
async function blindOf(db: Database, clusterId: string): Promise<MapAnswer['blind']> {
  const agents = await db
    .selectFrom('agent_instances')
    .select(['node', 'capabilities'])
    .where('cluster_id', '=', clusterId)
    .where('mode', 'in', ['node', 'docker'])
    .orderBy('node')
    .execute();
  const dark = agents.filter((a) => {
    return ((a.capabilities ?? {}) as { ebpf?: string }).ebpf !== 'enabled';
  });
  return {
    machines: dark.map((a) => a.node),
    all: agents.length > 0 && dark.length === agents.length,
  };
}

// ------------------------------------------------------------------------------ one place

/** The days of one place, oldest first. Null: no such place among what was used in 30 days. */
export async function readPlaceDays(
  db: Database,
  traffic: EgressTraffic | null,
  orgId: string,
  cluster: EgressCluster,
  key: string,
  nowMs: number,
): Promise<{ to: string; bytes: number }[] | null> {
  if (!traffic) return [];
  const t = await traffic.range(cluster, DAY_S);
  const { rows } = await loadRows(db, orgId, cluster, new Date(nowMs - 30 * DAY_MS), t);
  const mine = new Map<string, { destination: string; port: number; last: number }>();
  for (const r of rows) {
    if (placeOfRow(r).key !== key) continue;
    const k = `${r.destination}\u0000${r.port}`;
    const last = r.lastSeen.getTime();
    if (last > (mine.get(k)?.last ?? 0))
      mine.set(k, { destination: r.destination, port: r.port, last });
  }
  if (!mine.size) return null;
  const list = [...mine.values()]
    .sort((a, b) => b.last - a.last || a.destination.localeCompare(b.destination))
    .slice(0, PLACE_NAMES_MAX);
  return traffic.days(cluster, list, key);
}
