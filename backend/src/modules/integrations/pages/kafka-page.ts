// SPDX-License-Identifier: AGPL-3.0-only
// Kafka's page on one scroll (1.7, docs/dev/application-page.md): "Right now", the chart
// (Messages in and out, Lag, Bytes, Partition health), 01 the flow producers → topics →
// consumer groups (topics to groups from the groups' committed offsets; producers as a ranked
// list: Kafka's admin API doesn't say which client writes which topic), 02 the consumer groups
// worst first, 03 why it lags, and the cards (Brokers, Partitions, Disk, Controller). Every
// earlier tab stays a view in a drawer; a group, a topic, a broker and a client open drawers of
// their own.
//
// One source per number: the hero's in and out are the Messages view's lines at their end, its
// lag is the worst group's line in the Lag view at its end, its partitions in trouble the
// Partition health view's stack at its end. A group's time behind is read from the topic's end
// offsets the collector kept: when the topic's end was where the group's committed offset is
// now (no message is read).
import { destination } from './connected.js';
import { formerMembers, hostName } from './kafka.js';
import { chartMarkers, lastBefore, redChanges } from './changes.js';
import { readPage, showsNow, zoomed } from './one-page.js';
import { ago, bytes, ipOwners, type Owner } from './owners.js';
import { instant, one, peaks, peakStack, pointsOf, range, windowOf } from './query.js';
import { clientRows } from './rabbitmq-clients.js';
import { aligned } from './rabbitmq-tabs.js';
import type { Ended } from './rabbitmq.js';
import {
  changeMarkers,
  clientDrawer,
  clientId,
  firstOf,
  lostLine,
  lostMarker,
  ONE_MOMENT,
  shortName,
  stateValues,
  type ClientRow,
} from './queue-clients.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type {
  CausesPanel,
  ChartPanel,
  HeroPanel,
  Link,
  PageContext,
  Panel,
  Point,
  Reason,
  RowsPanel,
  SankeyNode,
  SankeyPanel,
  Severity,
  SummariesPanel,
  Text,
  Tone,
} from './types.js';
import { NOT_KNOWN } from './types.js';

const P = 'integrations.kafka.page';
/** A group this many messages behind with members, growing, is worth a look. */
export const LAG_HIGH = 1000;
/** How far back a group's time behind is looked for. */
export const BEHIND_LOOKBACK = 6 * 3600;
/** Rebalances in 15 minutes that make a group "keeps rebalancing". */
export const REBALANCING = 3;

export const lastOf = (pts: Point[]): number | null => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1];
  return null;
};
const rateWin = (ctx: PageContext) =>
  `${Math.max(120, 2 * windowOf(ctx.range, ctx.now, ctx.step).step)}s`;
const perMin = (perSecond: number) => Math.round(Math.abs(perSecond) * 60);
const rate = (v: number | null) =>
  v === null ? '–' : `${v >= 10 ? Math.round(v).toLocaleString('en') : +v.toFixed(1)}/s`;
const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const reEsc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\\\$&').replace(/"/g, '\\"');
const num = (s: QuerySeries | undefined) => s?.points[0]?.[1] ?? null;
const by = (rows: QuerySeries[], label: string) =>
  new Map(rows.map((r) => [r.labels[label] ?? '', num(r) ?? 0]));

/** "22 min", "3 h 10 min", "40 s": how far behind, as the page writes it. */
export function behindText(seconds: number, more = false): string {
  const s = Math.max(0, Math.round(seconds));
  // The end offsets are kept every 30 s: closer than that is "< 30 s".
  if (s < 30 && !more) return '< 30 s';
  const t =
    s < 90
      ? `${s} s`
      : s < 5400
        ? `${Math.round(s / 60)} min`
        : `${Math.floor(s / 3600)} h${Math.round((s % 3600) / 60) ? ` ${Math.round((s % 3600) / 60)} min` : ''}`;
  return more ? `> ${t}` : t;
}

/**
 * How far behind a group is on a topic, in time: when the topic's end offset (the sum over its
 * partitions, as the collector keeps it) was where the group's committed offset is now. `history`
 * ascends in time. More than the history when the end had passed it already at its start.
 */
export function behindOf(
  committed: number,
  history: Point[],
  now: number,
): { seconds: number; more: boolean } | null {
  const pts = history.filter((p): p is [number, number] => p[1] !== null);
  if (!pts.length) return null;
  const end = pts[pts.length - 1]![1];
  if (committed >= end) return { seconds: 0, more: false };
  if (pts[0]![1] >= committed) return { seconds: now - pts[0]![0], more: true };
  for (const [t, v] of pts)
    if (v >= committed) return { seconds: Math.max(0, now - t), more: false };
  return { seconds: 0, more: false };
}

export interface KafkaEvent {
  at: number;
  kind:
    | 'member_joined'
    | 'member_left'
    | 'leader_moved'
    | 'isr_shrunk'
    | 'isr_expanded'
    | 'controller_moved';
  group?: string;
  client_id?: string;
  client_host?: string;
  topic?: string;
  partition?: number;
  from?: number;
  to?: number;
  count?: number;
}
interface Extra {
  brokers?: { id: number; host: string; port: number; controller: boolean; up: boolean }[];
  partitions?: {
    topic: string;
    partition: number;
    leader: number;
    replicas: string;
    isr: string;
    state: string;
  }[];
  groups?: { group: string; state: string; members: number; topics: string; lag: number }[];
  members?: { group: string; client_id: string; client_host: string; assigned: number }[];
  partition_lag?: {
    group: string;
    topic: string;
    partition: number;
    lag: number;
    client_id?: string;
    client_host?: string;
  }[];
  events?: KafkaEvent[];
  quorum?: { leader: number; voters: number; observers: number }[];
}
const extra = (ctx: PageContext): Extra =>
  (ctx.row.status_details as { extra?: Extra } | null)?.extra ?? {};

export interface GroupNow {
  group: string;
  state: string;
  members: number;
  lag: number;
  topics: string[];
  behind: { seconds: number; more: boolean } | null;
  /** Lag growth a second (10 min). */
  growth: number;
  /** Offsets committed a second: what it reads. */
  consumed: number | null;
  rebalances: number;
  /** Topics it reads that have partitions without a leader. */
  leaderless: string[];
  severity?: Severity;
}
export interface TopicNow {
  topic: string;
  in: number | null;
  size: number | null;
  retention: number | null;
  partitions: number;
  offline: number;
  under: number;
  underMin: number;
  growth: number | null;
}
export interface BrokerNow {
  id: string;
  host: string;
  up: boolean;
  controller: boolean;
  log: number | null;
  usable: number | null;
  total: number | null;
  /** Log bytes a second over the last hour. */
  growth: number | null;
  /** Days until the disk under its logs is full at that growth; null when it doesn't grow. */
  daysLeft: number | null;
}

/** Every number the page shows, each read once. */
export interface KafkaData {
  msgIn: Point[];
  msgOut: Point[];
  lag: { group: string; points: Point[] }[];
  bytesIn: Point[];
  bytesOut: Point[];
  bytesFrom: 'jmx' | 'flows' | null;
  offline: Point[];
  under: Point[];
  underMin: Point[];
  groups: GroupNow[];
  topics: TopicNow[];
  brokers: BrokerNow[];
  pairs: { group: string; topic: string; lag: number; consumed: number }[];
  clients: ClientRow[];
  reasons: Reason[];
  lost: { group: string; ended: Ended[]; last: string | null; since: number | null } | null;
  events: KafkaEvent[];
  moves: { leader: number; isr: number; controller: number };
  controller: string | null;
  quorum: { leader: number; voters: number; observers: number } | null;
  latency: { produce: number | null; fetch: number | null };
  owners: Map<string, Owner>;
  /** The brokers' version as the collector guessed it ("4.1"); null when unknown. */
  version: string | null;
  now: number;
}

/** Whether a version string ("4.1", "3.9.1") is at least major.minor; false when unknown. */
export function atLeast(v: string | null, major: number, minor: number): boolean {
  const m = /^(\d+)\.(\d+)/.exec(v ?? '');
  if (!m) return false;
  return +m[1]! > major || (+m[1]! === major && +m[2]! >= minor);
}

const groupSeverity = (g: Omit<GroupNow, 'severity'>): Severity | undefined =>
  g.lag > 0 && (g.members === 0 || g.leaderless.length)
    ? 'critical'
    : (g.lag > LAG_HIGH && g.growth > 0) || g.rebalances >= REBALANCING
      ? 'warning'
      : undefined;

/** The chart's lines. */
type KafkaLines = Pick<KafkaData, 'msgIn' | 'msgOut' | 'lag' | 'offline' | 'under' | 'underMin'> &
  Pick<KafkaData, 'bytesIn' | 'bytesOut'>;

/**
 * The lines of a long range: each group's lag and the partitions in trouble keep each step's
 * peak (a group that fell behind and caught up between two points of a 6-hour chart was not on
 * it); the health stack is one real moment per step, its worst, so its parts add up.
 */
export async function kafkaLines(ctx: PageContext, d: KafkaData): Promise<KafkaLines> {
  const s = one(ctx.row.id);
  const w = rateWin(ctx);
  const dst = await destination(ctx).catch(() => null);
  const port = 'port' in ctx.row.target ? ctx.row.target.port : null;
  const flowSel = dst ? `${dst}${port ? `,dst_port="${port}"` : ''}` : null;
  const jmx = d.bytesFrom === 'jmx';
  const part = (e: string, name: string) => `label_replace(${e}, "part", "${name}", "", "")`;
  const [msgIn, msgOut, lagBy, bytesIn, bytesOut, health] = await Promise.all([
    range(ctx, `sum(rate(watchlog_kafka_topic_end_offset{${s}}[${w}]))`),
    range(ctx, `sum(rate(watchlog_kafka_group_committed_offset{${s}}[${w}]))`),
    peaks(ctx, `sum by (group) (watchlog_kafka_group_lag{${s}})`),
    jmx
      ? range(ctx, `sum(rate(watchlog_kafka_internal_bytes_in_total{${s}}[${w}]))`)
      : flowSel
        ? range(ctx, `sum(rate(watchlog_flow_bytes_total{${flowSel},dir="sent"}[${w}]))`)
        : Promise.resolve([] as QuerySeries[]),
    jmx
      ? range(ctx, `sum(rate(watchlog_kafka_internal_bytes_out_total{${s}}[${w}]))`)
      : flowSel
        ? range(ctx, `sum(rate(watchlog_flow_bytes_total{${flowSel},dir="received"}[${w}]))`)
        : Promise.resolve([] as QuerySeries[]),
    peakStack(
      ctx,
      [
        part(`max(watchlog_kafka_partitions_offline{${s}})`, 'offline'),
        part(
          `max(watchlog_kafka_partitions_under_replicated{${s}}) - (max(watchlog_kafka_partitions_under_min_isr{${s}}) or vector(0))`,
          'under',
        ),
        part(`max(watchlog_kafka_partitions_under_min_isr{${s}})`, 'underMin'),
      ],
      (at) => at({ part: 'offline' }) * 1e6 + at({ part: 'underMin' }),
    ),
  ]);
  const of = (name: string) => pointsOf(health.find((r) => r.labels.part === name));
  const lagOf = new Map(lagBy.map((r) => [r.labels.group ?? '', pointsOf(r)]));
  // The groups by their worst now, as the rows; then those that lagged most in the range.
  const most = (g: string) => Math.max(0, ...(lagOf.get(g) ?? []).map((p) => p[1] ?? 0));
  const order = [...new Set([...d.lag.map((l) => l.group), ...lagOf.keys()])];
  const sick = order.filter((g) => d.groups.find((x) => x.group === g)?.severity);
  const rest = order.filter((g) => !sick.includes(g)).sort((a, b) => most(b) - most(a));
  return {
    msgIn: pointsOf(msgIn[0]),
    msgOut: pointsOf(msgOut[0]),
    lag: [...sick, ...rest]
      .slice(0, 5)
      .filter((g) => lagOf.has(g))
      .map((group) => ({ group, points: lagOf.get(group)! })),
    bytesIn: pointsOf(bytesIn[0]),
    bytesOut: pointsOf(bytesOut[0]),
    offline: of('offline'),
    under: of('under'),
    underMin: of('underMin'),
  };
}

export async function kafkaData(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
  /** The chart's range, for what is counted or listed over it (moves, events). */
  span = ctx.range,
): Promise<KafkaData> {
  const s = one(ctx.row.id);
  const w = rateWin(ctx);
  const win = `${span}s`;
  const dst = await destination(ctx).catch(() => null);
  const port = 'port' in ctx.row.target ? ctx.row.target.port : null;
  const flowSel = dst ? `${dst}${port ? `,dst_port="${port}"` : ''}` : null;
  const [
    msgIn,
    msgOut,
    lagBy,
    jmxIn,
    jmxOut,
    flowBytes,
    offline,
    under,
    underMin,
    states,
    members,
    lagGT,
    committedGT,
    growth,
    consumed,
    rebal,
    topicIn,
    sizes,
    retention,
    parts,
    offT,
    underT,
    underMinT,
    sizeGrowth,
    logs,
    usable,
    total,
    logGrowth,
    latency,
    moves,
    clients,
    reasons,
    owners,
  ] = await Promise.all([
    range(ctx, `sum(rate(watchlog_kafka_topic_end_offset{${s}}[${w}]))`),
    range(ctx, `sum(rate(watchlog_kafka_group_committed_offset{${s}}[${w}]))`),
    range(ctx, `sum by (group) (watchlog_kafka_group_lag{${s}})`),
    range(ctx, `sum(rate(watchlog_kafka_internal_bytes_in_total{${s}}[${w}]))`),
    range(ctx, `sum(rate(watchlog_kafka_internal_bytes_out_total{${s}}[${w}]))`),
    flowSel
      ? range(ctx, `sum by (dir) (rate(watchlog_flow_bytes_total{${flowSel}}[${w}]))`)
      : Promise.resolve([] as QuerySeries[]),
    range(ctx, `max(watchlog_kafka_partitions_offline{${s}})`),
    range(
      ctx,
      `max(watchlog_kafka_partitions_under_replicated{${s}}) - (max(watchlog_kafka_partitions_under_min_isr{${s}}) or vector(0))`,
    ),
    range(ctx, `max(watchlog_kafka_partitions_under_min_isr{${s}})`),
    instant(ctx, `max by (group, state) (watchlog_kafka_group_state{${s}})`),
    instant(ctx, `max by (group) (watchlog_kafka_group_members{${s}})`),
    instant(ctx, `sum by (group, topic) (watchlog_kafka_group_lag{${s}})`),
    instant(ctx, `sum by (group, topic) (watchlog_kafka_group_committed_offset{${s}})`),
    instant(ctx, `sum by (group) (deriv(watchlog_kafka_group_lag{${s}}[10m]))`),
    instant(ctx, `sum by (group, topic) (rate(watchlog_kafka_group_committed_offset{${s}}[${w}]))`),
    instant(ctx, `sum by (group) (increase(watchlog_kafka_group_rebalances_total{${s}}[15m]))`),
    instant(ctx, `sum by (topic) (rate(watchlog_kafka_topic_end_offset{${s}}[${w}]))`),
    instant(ctx, `max by (topic) (watchlog_kafka_topic_size_bytes{${s}})`),
    instant(ctx, `max by (topic) (watchlog_kafka_topic_retention_seconds{${s}})`),
    instant(ctx, `max by (topic) (watchlog_kafka_topic_partitions{${s}})`),
    instant(ctx, `max by (topic) (watchlog_kafka_topic_offline_partitions{${s}})`),
    instant(ctx, `max by (topic) (watchlog_kafka_topic_under_replicated_partitions{${s}})`),
    instant(ctx, `max by (topic) (watchlog_kafka_topic_under_min_isr_partitions{${s}})`),
    instant(ctx, `max by (topic) (deriv(watchlog_kafka_topic_size_bytes{${s}}[1h]))`),
    instant(ctx, `max by (broker) (watchlog_kafka_broker_log_bytes{${s}})`),
    instant(ctx, `max by (broker) (watchlog_kafka_broker_disk_usable_bytes{${s}})`),
    instant(ctx, `max by (broker) (watchlog_kafka_broker_disk_total_bytes{${s}})`),
    instant(ctx, `max by (broker) (deriv(watchlog_kafka_broker_log_bytes{${s}}[1h]))`),
    instant(ctx, `max by (request) (watchlog_kafka_internal_request_ms{${s},quantile="p99"})`),
    instant(
      ctx,
      `label_replace(sum(increase(watchlog_kafka_leader_moves_total{${s}}[${win}])), "c", "leader", "", "") or label_replace(sum(increase(watchlog_kafka_isr_shrinks_total{${s}}[${win}])), "c", "isr", "", "") or label_replace(sum(increase(watchlog_kafka_controller_moves_total{${s}}[${win}])), "c", "controller", "", "")`,
    ),
    clientRows(ctx).catch(() => [] as ClientRow[]),
    reasonsOf(ctx),
    ipOwners(ctx.db, ctx.row.cluster_id),
  ]);
  const ex = extra(ctx);
  const now = ctx.now / 1000;

  // Topics.
  const sizeOf = by(sizes, 'topic');
  const inOf = by(topicIn, 'topic');
  const retOf = by(retention, 'topic');
  const offOf = by(offT, 'topic');
  const underOf = by(underT, 'topic');
  const underMinOf = by(underMinT, 'topic');
  const growthOf = by(sizeGrowth, 'topic');
  const topics: TopicNow[] = parts.map((p) => {
    const t = p.labels.topic ?? '';
    return {
      topic: t,
      in: inOf.has(t) ? inOf.get(t)! : null,
      size: sizeOf.has(t) ? sizeOf.get(t)! : null,
      retention: retOf.has(t) ? retOf.get(t)! : null,
      partitions: num(p) ?? 0,
      offline: offOf.get(t) ?? 0,
      under: underOf.get(t) ?? 0,
      underMin: underMinOf.get(t) ?? 0,
      growth: growthOf.has(t) ? growthOf.get(t)! : null,
    };
  });
  const offlineTopics = new Set(topics.filter((t) => t.offline > 0).map((t) => t.topic));

  // Each group's time behind, from the end offsets of the topics it lags on.
  const lagging = lagGT.filter((r) => (num(r) ?? 0) > 0);
  const lagTopics = [...new Set(lagging.map((r) => r.labels.topic ?? ''))].slice(0, 20);
  const history = new Map<string, Point[]>();
  if (lagTopics.length && ctx.vm) {
    const end = Math.floor(ctx.now / 1000);
    const from = end - Math.max(BEHIND_LOOKBACK, ctx.range);
    const rows = await ctx.vm.queryRange(
      ctx.scope,
      `max by (topic) (watchlog_kafka_topic_end_offset{${s},topic=~"${lagTopics.map(reEsc).join('|')}"})`,
      from,
      end,
      Math.max(30, Math.ceil((end - from) / 1000 / 30) * 30),
    );
    for (const r of rows) history.set(r.labels.topic ?? '', r.points);
  }
  // Each group's lag line: the hero's lag is the worst one's end.
  const lagLines = new Map(lagBy.map((r) => [r.labels.group ?? '', pointsOf(r)]));
  const committedOf = new Map(
    committedGT.map((r) => [`${r.labels.group}\u0000${r.labels.topic}`, num(r) ?? 0]),
  );
  const stateOf = new Map(states.map((r) => [r.labels.group ?? '', r.labels.state ?? '']));
  const membersOf = by(members, 'group');
  const growthBy = by(growth, 'group');
  const rebalOf = by(rebal, 'group');
  const consumedBy = new Map<string, number>();
  for (const r of consumed)
    consumedBy.set(
      r.labels.group ?? '',
      (consumedBy.get(r.labels.group ?? '') ?? 0) + (num(r) ?? 0),
    );
  const names = new Set([
    ...membersOf.keys(),
    ...lagGT.map((r) => r.labels.group ?? ''),
    ...(ex.groups ?? []).map((g) => g.group),
  ]);
  names.delete('');
  const groups: GroupNow[] = [...names].map((group) => {
    const mine = lagGT.filter((r) => r.labels.group === group);
    let behind: GroupNow['behind'] = null;
    for (const r of mine) {
      const t = r.labels.topic ?? '';
      if ((num(r) ?? 0) <= 0) continue;
      const b = behindOf(committedOf.get(`${group}\u0000${t}`) ?? 0, history.get(t) ?? [], now);
      if (b && (!behind || b.seconds > behind.seconds)) behind = b;
    }
    const topicsOf = mine.map((r) => r.labels.topic ?? '').filter(Boolean);
    const g = {
      group,
      state: stateOf.get(group) ?? ex.groups?.find((x) => x.group === group)?.state ?? '',
      members: membersOf.get(group) ?? 0,
      // The Lag view's line at its end, so the rows and the hero say the same number.
      lag: Math.round(
        lagLines.has(group)
          ? (lastOf(lagLines.get(group)!) ?? 0)
          : mine.reduce((a, r) => a + (num(r) ?? 0), 0),
      ),
      topics: topicsOf,
      behind,
      growth: growthBy.get(group) ?? 0,
      consumed: consumedBy.has(group) ? consumedBy.get(group)! : null,
      rebalances: Math.round(rebalOf.get(group) ?? 0),
      leaderless: topicsOf.filter((t) => offlineTopics.has(t)),
    };
    const severity = groupSeverity(g);
    return { ...g, ...(severity ? { severity } : {}) };
  });
  const rank = (g: GroupNow) => (g.severity === 'critical' ? 2 : g.severity === 'warning' ? 1 : 0);
  groups.sort(
    (a, b) =>
      rank(b) - rank(a) ||
      (b.behind?.seconds ?? 0) - (a.behind?.seconds ?? 0) ||
      b.lag - a.lag ||
      a.group.localeCompare(b.group),
  );

  const lag = groups
    .filter((g) => lagLines.has(g.group))
    .slice(0, 5)
    .map((g) => ({ group: g.group, points: lagLines.get(g.group)! }));

  // Brokers.
  const logOf = by(logs, 'broker');
  const usableOf = by(usable, 'broker');
  const totalOf = by(total, 'broker');
  const logGrowthOf = by(logGrowth, 'broker');
  const brokers: BrokerNow[] = (ex.brokers ?? []).map((b) => {
    const id = String(b.id);
    const g = logGrowthOf.has(id) ? logGrowthOf.get(id)! : null;
    const u = usableOf.has(id) ? usableOf.get(id)! : null;
    return {
      id,
      host: b.host,
      up: b.up,
      controller: b.controller,
      log: logOf.has(id) ? logOf.get(id)! : null,
      usable: u,
      total: totalOf.has(id) ? totalOf.get(id)! : null,
      growth: g,
      daysLeft: u !== null && g !== null && g > 0 ? u / g / 86_400 : null,
    };
  });

  // The group that lost its members: who they were and how they ended.
  const gone = reasons.find((r) => r.code === 'group_no_members');
  let lost: KafkaData['lost'] = null;
  if (gone) {
    const group = String(gone.facts.group ?? '');
    const seen = typeof gone.facts.sinceAt === 'number' ? gone.facts.sinceAt : null;
    // The collector's member_left, when it is that moment: to the second, and the chart and
    // the group's drawer show it at that time.
    const left = (ex.events ?? []).filter(
      (e) =>
        e.kind === 'member_left' &&
        e.group === group &&
        seen !== null &&
        Math.abs(e.at - seen) <= ONE_MOMENT,
    );
    const since = left.length ? left[left.length - 1]!.at : seen;
    const { ended, last } = await formerMembers(ctx, group, since, owners).catch(() => ({
      ended: [] as Ended[],
      last: null,
    }));
    lost = { group, ended, last, since };
  }

  const flowBy = (dir: string) => pointsOf(flowBytes.find((r) => r.labels.dir === dir));
  const jmx = jmxIn.length > 0 || jmxOut.length > 0;
  const moveOf = (c: string) => Math.round(num(moves.find((m) => m.labels.c === c)) ?? 0);
  const lat = (r: string) => num(latency.find((x) => x.labels.request === r));
  return {
    version: ctx.row.version ?? null,
    msgIn: pointsOf(msgIn[0]),
    msgOut: pointsOf(msgOut[0]),
    lag,
    bytesIn: jmx ? pointsOf(jmxIn[0]) : flowBy('sent'),
    bytesOut: jmx ? pointsOf(jmxOut[0]) : flowBy('received'),
    bytesFrom: jmx ? 'jmx' : flowBytes.length ? 'flows' : null,
    offline: pointsOf(offline[0]),
    under: pointsOf(under[0]),
    underMin: pointsOf(underMin[0]),
    groups,
    topics,
    brokers,
    pairs: lagGT.map((r) => ({
      group: r.labels.group ?? '',
      topic: r.labels.topic ?? '',
      lag: num(r) ?? 0,
      consumed:
        num(
          consumed.find(
            (c) => c.labels.group === r.labels.group && c.labels.topic === r.labels.topic,
          ),
        ) ?? 0,
    })),
    clients,
    reasons,
    lost,
    events: (ex.events ?? []).filter((e) => e.at >= now - span && e.at <= now + 60),
    moves: { leader: moveOf('leader'), isr: moveOf('isr'), controller: moveOf('controller') },
    controller: (ex.brokers ?? []).find((b) => b.controller)?.id.toString() ?? null,
    quorum: ex.quorum?.[0] ?? null,
    latency: { produce: lat('Produce'), fetch: lat('FetchConsumer') },
    owners,
    now: ctx.now,
  };
}

// ---- Why it lags ------------------------------------------------------------------------

type Cause = CausesPanel['items'][number];
const groupLink = (g: string): Link => ({ kind: 'item', tab: 'group', id: g, name: g });
const topicLink = (t: string): Link => ({ kind: 'item', tab: 'topic', id: t, name: t });
const brokerLink = (b: string): Link => ({ kind: 'item', tab: 'broker', id: b, name: b });

/** The lost group's member as the page names it, and how it ended. */
function lostMember(d: KafkaData, group: string) {
  if (d.lost?.group !== group) return null;
  const e = d.lost.ended[0];
  return e
    ? { name: shortName({ name: e.name }), how: e.how, at: e.at, link: e as Ended }
    : d.lost.last
      ? { name: d.lost.last, how: null, at: null, link: null }
      : null;
}

/** The causes, worst first: brokers missing, each group with a finding (its share of the lag). */
export function causesOf(d: KafkaData): Cause[] {
  const out: Cause[] = [];
  const total = d.groups.reduce((a, g) => a + g.lag, 0);
  for (const b of d.brokers.filter((x) => !x.up).slice(0, 2))
    out.push({
      id: `broker:${b.id}`,
      share: 1,
      title: { key: `${P}.causes.broker.title` },
      text: { key: `${P}.causes.broker.text`, values: { name: b.id, host: b.host } },
      phrase: `${P}.ev.broker`,
      perMinute: null,
      since: null,
      severity: 'critical',
      link: brokerLink(b.id),
    });
  for (const g of d.groups.filter((x) => x.severity).slice(0, 4)) {
    const kind =
      g.members === 0
        ? 'nobody'
        : g.leaderless.length
          ? 'leaderless'
          : g.rebalances >= REBALANCING
            ? 'rebalancing'
            : 'slow';
    const m = kind === 'nobody' ? lostMember(d, g.group) : null;
    const topicIn = g.topics.reduce(
      (a, t) => a + (d.topics.find((x) => x.topic === t)?.in ?? 0),
      0,
    );
    out.push({
      id: `group:${g.group}`,
      share: total > 0 ? g.lag / total : 0,
      title: { key: `${P}.causes.${kind}.title` },
      text: {
        key: m?.how
          ? `${P}.causes.nobody.lost`
          : m
            ? `${P}.causes.nobody.last`
            : `${P}.causes.${kind}.text`,
        values: {
          name: g.group,
          lag: g.lag.toLocaleString('en'),
          behind: g.behind ? behindText(g.behind.seconds, g.behind.more) : '–',
          perMin: perMin(g.growth).toLocaleString('en'),
          member: m?.name ?? '',
          how: m?.how ?? '',
          members: g.members,
          read: rate(g.consumed),
          in: rate(topicIn),
          n: g.rebalances,
          topic: g.leaderless[0] ?? '',
        },
      },
      phrase: `${P}.ev.${kind}`,
      perMinute: g.growth > 0 ? perMin(g.growth) : null,
      since: kind === 'nobody' ? (d.lost?.group === g.group ? d.lost.since : null) : null,
      severity: g.severity === 'critical' ? 'critical' : 'warning',
      link: groupLink(g.group),
    });
  }
  for (const t of d.topics.filter((x) => x.underMin > 0).slice(0, 2))
    out.push({
      id: `topic:${t.topic}`,
      share: 0,
      title: { key: `${P}.causes.underMin.title` },
      text: { key: `${P}.causes.underMin.text`, values: { name: t.topic, n: t.underMin } },
      phrase: `${P}.ev.underMin`,
      perMinute: null,
      since: null,
      severity: 'warning',
      link: topicLink(t.topic),
    });
  return out;
}

export function causesPanel(items: Cause[]): CausesPanel {
  return {
    id: 'causes',
    title: `${P}.causes.title`,
    kind: 'causes',
    span: 1,
    state: 'ok',
    items,
    quiet: { key: `${P}.causes.quiet` },
  };
}

// ---- The hero ---------------------------------------------------------------------------

/** Partitions without a leader, under-replicated and under min ISR: the health view's stack. */
const troubleOf = (d: KafkaData) => {
  const v = [lastOf(d.offline), lastOf(d.under), lastOf(d.underMin)];
  return v.every((x) => x === null) ? null : v.reduce<number>((a, x) => a + (x ?? 0), 0);
};

export function nowOf(d: KafkaData) {
  return {
    in: lastOf(d.msgIn),
    out: lastOf(d.msgOut),
    lag: d.lag[0] ? lastOf(d.lag[0].points) : d.groups.length ? 0 : null,
    trouble: troubleOf(d),
  };
}

export function heroOf(d: KafkaData, causes: Cause[]): HeroPanel {
  const n = nowOf(d);
  const worst = d.groups[0];
  const offline = lastOf(d.offline) ?? 0;
  const numbers: HeroPanel['numbers'] = [
    { id: 'in', labelKey: `${P}.n.in`, value: n.in, unit: 'per_second' },
    {
      id: 'out',
      labelKey: `${P}.n.out`,
      value: n.out,
      unit: 'per_second',
      ...(n.in !== null && n.out !== null && n.out < n.in * 0.9 && (worst?.growth ?? 0) > 0
        ? { severity: 'warning' as Severity }
        : {}),
    },
    {
      id: 'lag',
      labelKey: `${P}.n.lag`,
      value: n.lag,
      unit: 'count',
      ...(worst?.behind && worst.lag > 0
        ? { sub: { key: `${P}.n.lagOf`, values: { group: worst.group } } }
        : {}),
      ...(worst?.severity ? { severity: worst.severity } : {}),
    },
    {
      id: 'partitions',
      labelKey: `${P}.n.partitions`,
      value: n.trouble,
      unit: 'count',
      ...(offline > 0
        ? { severity: 'critical' as Severity }
        : (n.trouble ?? 0) > 0
          ? { severity: 'warning' as Severity }
          : {}),
    },
  ];
  const base = { id: 'hero', title: `${P}.hero.title`, span: 2 as const, state: 'ok' as const };
  const first = causes[0];
  if (!first) {
    const bad = d.reasons.filter((r) => r.severity === 'critical' || r.severity === 'warning');
    if (bad.length) {
      const r = bad[0]!;
      return {
        ...base,
        kind: 'hero',
        severity: r.severity,
        sentence: { key: `integrations.reasons.${r.code}`, values: r.facts },
        target: 'cards',
        numbers,
      };
    }
    const furthest = d.groups.find((g) => g.lag > 0);
    return {
      ...base,
      kind: 'hero',
      severity: 'ok',
      sentence: { key: `${P}.hero.healthy` },
      cause: [
        furthest
          ? {
              key: `${P}.hero.${d.groups.length === 1 ? 'healthyLineOne' : 'healthyLine'}`,
              values: {
                groups: d.groups.length,
                out: rate(n.out),
                in: rate(n.in),
                name: furthest.group,
                behind: furthest.behind ? behindText(furthest.behind.seconds) : '–',
              },
            }
          : {
              key: `${P}.hero.healthyNone`,
              values: { groups: d.groups.length, out: rate(n.out), in: rate(n.in) },
            },
      ],
      numbers,
    };
  }
  const cause: Text[] = [{ key: first.text.key, values: first.text.values }];
  let open: Link | undefined;
  let sentence: Text;
  if (first.id.startsWith('broker:')) {
    sentence = { key: `${P}.hero.broker`, values: { name: first.text.values?.name ?? '' } };
  } else if (first.id.startsWith('topic:')) {
    sentence = { key: `${P}.hero.underMin`, values: { name: first.text.values?.name ?? '' } };
  } else {
    const g = d.groups.find((x) => `group:${x.group}` === first.id)!;
    const behind = g.behind ? behindText(g.behind.seconds, g.behind.more) : null;
    const kind =
      g.members === 0
        ? 'nobody'
        : g.leaderless.length
          ? 'leaderless'
          : g.rebalances >= REBALANCING
            ? 'rebalancing'
            : 'slow';
    sentence = {
      key: `${P}.hero.${kind}${behind ? '' : 'NoTime'}`,
      values: { name: g.group, behind, topic: g.leaderless[0] ?? '' },
    };
    const m = kind === 'nobody' ? lostMember(d, g.group) : null;
    if (m) {
      const since = d.lost?.since ?? null;
      cause.splice(
        0,
        1,
        // Each time is its own event's: the chart marks both.
        m.how && m.at
          ? since !== null
            ? lostLine(P, since, { name: m.name, how: m.how, at: m.at })
            : { key: `${P}.hero.lost`, values: { name: m.name, how: m.how, at: m.at } }
          : {
              key: m.how ? `${P}.hero.lostNoTime` : `${P}.hero.lastMember`,
              values: { name: m.name, how: m.how ?? '', since },
            },
      );
      if (m.link) open = { kind: m.link.kind, id: m.link.id, name: m.name };
    }
    if (kind === 'nobody' && g.growth > 0)
      cause.push({
        key: `${P}.hero.waiting`,
        values: { lag: g.lag.toLocaleString('en'), perMin: perMin(g.growth).toLocaleString('en') },
      });
  }
  return {
    ...base,
    kind: 'hero',
    severity: first.severity,
    sentence,
    cause,
    target: 'causes',
    ...(open ? { open } : {}),
    numbers,
  };
}

// ---- The chart --------------------------------------------------------------------------

const TONES: Tone[] = ['red', 'amber', 'blue', 'violet', 'green'];

export function chartOf(d: KafkaData, markers: ChartPanel['markers']): ChartPanel {
  const trouble = [d.offline, d.under, d.underMin].flat().filter((x) => x[1] !== null);
  const calm = trouble.length > 0 && !trouble.some((x) => x[1]! > 0);
  return {
    id: 'chart',
    title: `${P}.chart.title`,
    kind: 'chart',
    span: 2,
    state: d.msgIn.length || d.lag.length ? 'ok' : 'empty',
    views: [
      {
        id: 'messages',
        titleKey: `${P}.chart.messages`,
        unit: 'per_second',
        series: [
          { id: 'in', nameKey: `${P}.chart.in`, tone: 'blue', points: d.msgIn },
          { id: 'out', nameKey: `${P}.chart.out`, tone: 'green', points: d.msgOut, gradient: true },
        ],
      },
      {
        id: 'lag',
        titleKey: `${P}.chart.lag`,
        unit: 'count',
        emptyKey: `${P}.chart.noGroups`,
        series: d.lag.map((l, i) => ({
          id: `group:${l.group}`,
          name: l.group,
          tone:
            d.groups.find((g) => g.group === l.group)?.severity === 'critical'
              ? 'red'
              : TONES[Math.min(i + 1, TONES.length - 1)]!,
          points: l.points,
        })),
      },
      {
        id: 'bytes',
        titleKey: `${P}.chart.bytes`,
        unit: 'bytes_per_second',
        emptyKey: `${P}.chart.noBytes`,
        series:
          d.bytesFrom === null
            ? []
            : [
                {
                  id: 'in',
                  nameKey: `${P}.chart.bytesIn.${d.bytesFrom}`,
                  tone: 'blue',
                  points: d.bytesIn,
                  gradient: true,
                },
                {
                  id: 'out',
                  nameKey: `${P}.chart.bytesOut.${d.bytesFrom}`,
                  tone: 'violet',
                  points: d.bytesOut,
                },
              ],
      },
      {
        id: 'health',
        titleKey: `${P}.chart.health`,
        unit: 'count',
        totalKey: `${P}.chart.inTrouble`,
        // No partition in trouble the whole range says so, in place of three lines at zero.
        ...(calm ? { emptyKey: `${P}.chart.healthNone` } : {}),
        series: [
          {
            id: 'offline',
            nameKey: `${P}.chart.offline`,
            tone: 'red',
            points: calm ? [] : d.offline,
            stacked: true,
          },
          ...(d.underMin.length
            ? [
                {
                  id: 'underMin',
                  nameKey: `${P}.chart.underMin`,
                  tone: 'amber' as Tone,
                  points: calm ? [] : d.underMin,
                  stacked: true,
                },
              ]
            : []),
          {
            id: 'under',
            nameKey: `${P}.chart.under`,
            tone: 'violet',
            points: calm ? [] : d.under,
            stacked: true,
          },
        ],
      },
    ],
    markers,
  };
}

/** The collector's changes in the window as chart markers: members lost, leaders moved. */
export function eventMarkers(d: KafkaData): ChartPanel['markers'] {
  const sick = new Set(d.groups.filter((g) => g.severity === 'critical').map((g) => g.group));
  const out: ChartPanel['markers'] = [];
  for (const e of d.events) {
    if (e.kind === 'member_joined' || e.kind === 'isr_expanded') continue;
    const who = e.client_host ? hostName(d.owners, e.client_host) : (e.client_id ?? '');
    out.push({
      at: e.at,
      kind: 'event',
      text: {
        key: `${P}.marker.${e.kind}`,
        values: {
          group: e.group ?? '',
          name: who.split('/').pop() ?? who,
          topic: e.topic ?? '',
          n: e.count ?? 1,
          from: e.from ?? '',
          to: e.to ?? '',
        },
      },
      severity:
        e.kind === 'member_left' && e.group && sick.has(e.group)
          ? 'critical'
          : e.kind === 'controller_moved' || e.kind === 'isr_shrunk'
            ? 'warning'
            : 'info',
    });
  }
  // When the group lost it, unless a member_left or its end already marks that moment.
  const since = d.lost?.since ?? null;
  const left = out.some(
    (m) =>
      since !== null &&
      m.text.key === `${P}.marker.member_left` &&
      Math.abs(m.at - since) <= ONE_MOMENT,
  );
  if (d.lost && !left)
    out.push(
      ...lostMarker(P, since, d.lost.ended[0]?.at ?? null, d.msgIn[0]?.[0] ?? 0, {
        name: d.lost.group,
      }),
    );
  // The lost member's end, when WatchLog saw it.
  for (const e of d.lost?.ended.slice(0, 1) ?? [])
    if (e.at)
      out.push({
        at: e.at,
        kind: 'event',
        text: {
          key: `${P}.marker.ended`,
          values: { name: shortName({ name: e.name }), how: e.how },
        },
        severity: 'critical',
      });
  return out;
}

// ---- 01 Producers → topics → consumer groups --------------------------------------------

export function flowOf(d: KafkaData): SankeyPanel {
  // Kafka doesn't say which client writes which topic. When exactly one topic is written to,
  // every producer writes it: each producer's messages are the topic's, shared by the bytes it
  // sends, so all three columns are in messages a second. Otherwise the columns are lists.
  const written = d.topics.filter((t) => (t.in ?? 0) > 0);
  const one = written.length === 1 ? written[0]! : null;
  const publishing = d.clients.filter((c) => c.mostly === 'publishes');
  const sent = publishing.reduce((a, c) => a + (c.sends ?? 0), 0);
  const share = (c: ClientRow) => (one && sent > 0 ? ((one.in ?? 0) * (c.sends ?? 0)) / sent : 0);
  const node = (c: ClientRow): SankeyNode => ({
    id: clientId(c),
    name: shortName(c),
    value: one ? share(c) : (c.sends ?? 0),
    text:
      c.severity && c.state.key === 'ended'
        ? { key: `${P}.flow.ended`, values: stateValues(c, d.now) }
        : { key: `${P}.flow.sends`, values: { v: `${bytes(c.sends ?? 0)}/s` } },
    ...(c.severity ? { severity: c.severity } : {}),
    link: { kind: 'item', tab: 'client', id: clientId(c), name: c.name },
  });
  const producers = publishing.slice(0, 6);
  const shown = d.groups.slice(0, 6);
  const read = new Set(shown.flatMap((g) => g.topics));
  const topics = [...d.topics]
    .sort(
      (a, b) =>
        Number(read.has(b.topic)) - Number(read.has(a.topic)) ||
        Number(b.offline > 0) - Number(a.offline > 0) ||
        (b.in ?? 0) - (a.in ?? 0),
    )
    .slice(0, 6);
  const middle = topics.map((t): SankeyNode => ({
    id: t.topic,
    name: t.topic,
    value: t.in ?? 0,
    text: {
      key: t.offline > 0 ? `${P}.flow.topicOffline` : `${P}.flow.topic`,
      values: { in: rate(t.in), n: t.partitions, offline: t.offline },
    },
    ...(t.offline > 0
      ? { severity: 'critical' as Severity }
      : t.under > 0
        ? { severity: 'warning' as Severity }
        : {}),
    link: topicLink(t.topic),
  }));
  const right = shown.map((g): SankeyNode => ({
    id: g.group,
    name: g.group,
    value: Math.max(g.consumed ?? 0, 0),
    text: {
      key:
        g.members === 0 && g.lag > 0
          ? `${P}.flow.groupNobody`
          : g.lag > 0
            ? `${P}.flow.groupBehind`
            : `${P}.flow.group`,
      values: {
        read: rate(g.consumed),
        members: g.members,
        behind: g.behind ? behindText(g.behind.seconds, g.behind.more) : g.lag.toLocaleString('en'),
      },
    },
    ...(g.severity ? { severity: g.severity } : {}),
    link: groupLink(g.group),
  }));
  const ids = new Set(middle.map((m) => m.id));
  const groupsShown = new Set(right.map((r) => r.id));
  const links = d.pairs
    .filter((p) => ids.has(p.topic) && groupsShown.has(p.group))
    .map((p) => {
      const g = d.groups.find((x) => x.group === p.group);
      // A group that reads nothing still draws a thin ribbon, so the pair shows.
      const value = Math.max(
        p.consumed,
        (d.topics.find((t) => t.topic === p.topic)?.in ?? 0) * 0.02,
        0.01,
      );
      return {
        from: p.topic,
        to: p.group,
        value,
        failed: null,
        ...(g?.severity ? { severity: g.severity } : {}),
      };
    });
  const written1 = one && ids.has(one.topic) ? one : null;
  const sends = written1
    ? producers
        .filter((c) => share(c) > 0)
        .map((c) => ({ from: clientId(c), to: written1.topic, value: share(c), failed: null }))
    : [];
  // Producers that can't be paired to a topic: no ribbons anywhere, ranked lists instead.
  const paired = producers.length === 0 || written1 !== null;
  return {
    id: 'flow',
    title: `${P}.flow.title`,
    kind: 'sankey',
    span: 2,
    state: middle.length || right.length ? 'ok' : 'empty',
    note: {
      key: !d.clients.length
        ? `${P}.flow.noFlows`
        : written1 && producers.length
          ? `${P}.flow.noteOne`
          : `${P}.flow.note`,
      values: { topic: written1?.topic ?? '' },
    },
    unit: 'per_second',
    left: producers.map(node),
    middle,
    right,
    links: [...sends, ...links],
    pairs: paired && links.length + sends.length > 0,
  };
}

// ---- 02 Consumer groups -----------------------------------------------------------------

export function rowsOf(d: KafkaData): RowsPanel {
  const rows = d.groups.slice(0, 8);
  return {
    id: 'groups',
    title: `${P}.rows.title`,
    kind: 'rows',
    span: 1,
    state: rows.length ? 'ok' : 'empty',
    note: { key: `${P}.rows.note` },
    more: { key: `${P}.rows.all`, tab: 'consumer_groups' },
    rows: rows.map((g) => {
      const pill: Text =
        g.members === 0 && g.lag > 0
          ? { key: `${P}.rows.nobody` }
          : g.leaderless.length
            ? { key: `${P}.rows.leaderless` }
            : g.rebalances >= REBALANCING
              ? { key: `${P}.rows.rebalancing`, values: { n: g.rebalances } }
              : g.lag > 0 && g.growth > 0 && g.lag > LAG_HIGH
                ? { key: `${P}.rows.growing`, values: { n: perMin(g.growth).toLocaleString('en') } }
                : g.members === 0
                  ? { key: `${P}.rows.idle` }
                  : { key: `${P}.rows.fine` };
      return {
        id: g.group,
        name: g.group,
        ...(g.topics.length ? { sub: g.topics.slice(0, 2).join(', ') } : {}),
        pill: { text: pill, ...(g.severity ? { severity: g.severity } : {}) },
        values: [
          { value: g.members, unit: 'count' as const },
          { value: g.lag, unit: 'count' as const },
          { value: g.behind ? g.behind.seconds : g.lag > 0 ? null : 0, unit: 'seconds' as const },
        ],
        ...(g.severity ? { severity: g.severity } : {}),
        link: groupLink(g.group),
      };
    }),
    total: d.groups.length,
  };
}

// ---- The cards ----------------------------------------------------------------------------

export function cardsOf(d: KafkaData): SummariesPanel {
  const cards: SummariesPanel['cards'] = [];
  const of = d.brokers.length;
  const up = d.brokers.filter((b) => b.up).length;
  cards.push({
    id: 'brokers',
    titleKey: `${P}.cards.brokers`,
    value: of ? up : null,
    unit: 'count',
    words: of ? { key: `${P}.cards.ofBrokers`, values: { of } } : { key: `${P}.cards.noBrokers` },
    text:
      d.latency.produce !== null
        ? {
            key: `${P}.cards.latency`,
            values: {
              produce: Math.round(d.latency.produce),
              fetch: d.latency.fetch === null ? '–' : Math.round(d.latency.fetch),
            },
          }
        : { key: `${P}.cards.noLatency` },
    bar: of
      ? [
          { share: up / of, tone: 'green' },
          { share: (of - up) / of, tone: 'red' },
        ]
      : [{ share: 1, tone: 'empty' }],
    legend: [
      { text: { key: `${P}.cards.answering`, values: { n: up } }, tone: 'green' },
      ...(of - up > 0
        ? [{ text: { key: `${P}.cards.down`, values: { n: of - up } }, tone: 'red' as const }]
        : []),
    ],
    ...(of - up > 0 ? { severity: 'critical' as Severity } : {}),
    open: 'brokers',
  });
  const total = d.topics.reduce((a, t) => a + t.partitions, 0);
  const off = d.topics.reduce((a, t) => a + t.offline, 0);
  const under = d.topics.reduce((a, t) => a + t.under, 0);
  const underMin = d.topics.reduce((a, t) => a + t.underMin, 0);
  const healthy = Math.max(0, total - off - under);
  cards.push({
    id: 'partitions',
    titleKey: `${P}.cards.partitions`,
    value: total ? off + under : null,
    unit: 'count',
    words: total
      ? { key: `${P}.cards.inTrouble`, values: { of: total } }
      : { key: `${P}.cards.noPartitions` },
    text: !total
      ? { key: `${P}.cards.noTopics` }
      : off > 0
        ? { key: `${P}.cards.offline`, values: { n: off } }
        : under > 0
          ? { key: `${P}.cards.under`, values: { n: under, min: underMin } }
          : {
              key: `${P}.cards.allInSync`,
              values: { moves: d.moves.leader, shrinks: d.moves.isr },
            },
    bar: total
      ? [
          { share: healthy / total, tone: 'green' },
          { share: under / total, tone: 'amber' },
          { share: off / total, tone: 'red' },
        ]
      : [{ share: 1, tone: 'empty' }],
    legend: [
      { text: { key: `${P}.cards.inSync`, values: { n: healthy } }, tone: 'green' },
      ...(under
        ? [{ text: { key: `${P}.cards.underN`, values: { n: under } }, tone: 'amber' as const }]
        : []),
      ...(off
        ? [{ text: { key: `${P}.cards.offlineN`, values: { n: off } }, tone: 'red' as const }]
        : []),
    ],
    ...(off > 0
      ? { severity: 'critical' as Severity }
      : under > 0
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'topics',
  });
  const withDisk = d.brokers.filter((b) => b.usable !== null && b.total !== null && b.total > 0);
  const used = (b: BrokerNow) => 1 - b.usable! / b.total!;
  const fullest = [...withDisk].sort((a, b) => used(b) - used(a))[0];
  const soonest = [...d.brokers]
    .filter((b) => b.daysLeft !== null)
    .sort((a, b) => a.daysLeft! - b.daysLeft!)[0];
  const usedShare = fullest ? used(fullest) : null;
  const logs = d.brokers.some((b) => b.log !== null)
    ? d.brokers.reduce((a, b) => a + (b.log ?? 0), 0)
    : null;
  cards.push({
    id: 'disk',
    titleKey: `${P}.cards.disk`,
    value: logs,
    unit: 'bytes',
    words: { key: logs === null ? NOT_KNOWN : `${P}.cards.logs` },
    text: soonest
      ? {
          key: soonest.daysLeft! < 1 ? `${P}.cards.fullHours` : `${P}.cards.fullDays`,
          values: {
            name: soonest.id,
            days: Math.round(soonest.daysLeft!),
            hours: Math.max(1, Math.round(soonest.daysLeft! * 24)),
          },
        }
      : fullest
        ? { key: `${P}.cards.diskFree`, values: { free: bytes(fullest.usable!), name: fullest.id } }
        : // Kafka 3.3 and later report the disk under each log directory; a broker that
          // does and still gave none is said as such, not as too old.
          { key: atLeast(d.version, 3, 3) ? `${P}.cards.noDiskReported` : `${P}.cards.noDisk` },
    bar:
      usedShare !== null
        ? [
            {
              share: usedShare,
              tone: usedShare > 0.9 ? 'red' : usedShare > 0.8 ? 'amber' : 'blue',
            },
            { share: 1 - usedShare, tone: 'empty' },
          ]
        : [{ share: 1, tone: 'empty' }],
    legend:
      usedShare === null
        ? []
        : [
            {
              text: { key: `${P}.cards.used`, values: { pct: Math.round(usedShare * 100) } },
              tone: usedShare > 0.8 ? 'amber' : 'blue',
            },
          ],
    ...((soonest?.daysLeft ?? 99) < 2 || (usedShare ?? 0) > 0.9
      ? { severity: 'critical' as Severity }
      : (soonest?.daysLeft ?? 99) < 7 || (usedShare ?? 0) > 0.8
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'brokers',
  });
  cards.push({
    id: 'controller',
    titleKey: `${P}.cards.controller`,
    value: d.moves.controller,
    unit: 'count',
    words: { key: `${P}.cards.controllerMoves` },
    text: d.controller
      ? d.quorum
        ? {
            key: `${P}.cards.kraft`,
            values: { name: d.controller, leader: d.quorum.leader, voters: d.quorum.voters },
          }
        : { key: `${P}.cards.controllerIs`, values: { name: d.controller } }
      : { key: `${P}.cards.noController` },
    bar: [{ share: 1, tone: d.controller ? (d.moves.controller > 0 ? 'amber' : 'green') : 'red' }],
    legend: [
      {
        text: { key: `${P}.cards.leaderMoves`, values: { n: d.moves.leader } },
        tone: d.moves.leader > 0 ? 'amber' : 'grey',
      },
    ],
    ...(!d.controller && d.brokers.length
      ? { severity: 'critical' as Severity }
      : d.moves.controller > 0
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'brokers',
  });
  return { id: 'cards', title: `${P}.cards.title`, kind: 'summaries', span: 2, state: 'ok', cards };
}

// ---- The page and the drawers --------------------------------------------------------------

export async function kafkaOnePage(
  input: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<Panel[]> {
  const span = zoomed(input).range;
  const { ctx, now, d } = await readPage(input, (c) => kafkaData(c, reasonsOf, span), aligned);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  if (!d.msgIn.length && !d.groups.length && !d.topics.length) return [];
  // A long chart has lines of its own, with each step's peak.
  const long = w.step > 60 || (d === now && !showsNow(input));
  const drawn = long ? { ...d, ...(await kafkaLines(ctx, d)) } : d;
  const causes = causesOf(d);
  const lost = d.lost?.ended[0];
  const changes = await changeMarkers(
    ctx,
    d.clients
      .map((c) => c.link)
      .filter((l): l is Extract<Link, { kind: 'workload' }> => l?.kind === 'workload'),
    P,
    lost ? [lost.name] : [],
  );
  const markers = [
    ...eventMarkers(drawn).filter((m) => m.at >= w.start),
    // Red: the last change of the lost member before it was lost, not every one of its own.
    ...chartMarkers(changes, w, lastBefore(redChanges(changes), firstOf(lost?.at, d.lost?.since))),
  ].sort((a, b) => a.at - b.at);
  return [
    heroOf(now, d === now ? causes : causesOf(now)),
    chartOf(drawn, markers),
    flowOf(d),
    rowsOf(d),
    causesPanel(causes),
    cardsOf(d),
  ];
}

const series = (rows: QuerySeries[], label: string) =>
  rows.map((r) => ({ name: r.labels[label] ?? '', points: pointsOf(r) }));

/** A group: why first, its lag in time and per partition, its members, its rebalances. */
async function groupDrawer(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<Panel[]> {
  const group = ctx.params?.group ?? '';
  if (!group) return [];
  const s = `${one(ctx.row.id)},group="${esc(group)}"`;
  const w = rateWin(ctx);
  const [d, lag, read, parts, rebal] = await Promise.all([
    kafkaData(ctx, reasonsOf),
    peaks(ctx, `sum by (topic) (watchlog_kafka_group_lag{${s}})`),
    range(ctx, `sum by (topic) (rate(watchlog_kafka_group_committed_offset{${s}}[${w}]))`),
    peaks(ctx, `topk(8, max by (topic, partition) (watchlog_kafka_group_partition_lag{${s}}))`),
    range(ctx, `sum(increase(watchlog_kafka_group_rebalances_total{${s}}[5m]))`),
  ]);
  const g = d.groups.find((x) => x.group === group);
  const mine = causesOf(d).filter((c) => c.id === `group:${group}`);
  const ex = extra(ctx);
  const members = (ex.members ?? []).filter((m) => m.group === group);
  const partitions = (ex.partition_lag ?? []).filter((p) => p.group === group);
  const events = (ex.events ?? []).filter(
    (e) => e.group === group && (e.kind === 'member_joined' || e.kind === 'member_left'),
  );
  const lostLinks = d.lost?.group === group ? d.lost.ended : [];
  const out: Panel[] = [];
  if (mine.length) out.push(causesPanel(mine));
  out.push(
    {
      id: 'facts',
      title: `${P}.group.facts`,
      kind: 'facts',
      span: 2,
      state: g ? 'ok' : 'empty',
      rows: g
        ? [
            { labelKey: `${P}.group.state`, value: g.state || '–' },
            { labelKey: `${P}.group.members`, value: g.members, unit: 'count' },
            { labelKey: `${P}.group.lag`, value: g.lag, unit: 'count' },
            {
              labelKey: `${P}.group.behind`,
              value: g.behind
                ? behindText(g.behind.seconds, g.behind.more)
                : g.lag > 0
                  ? '–'
                  : behindText(0),
            },
            { labelKey: `${P}.group.read`, value: rate(g.consumed) },
            { labelKey: `${P}.group.topics`, value: g.topics.join(', ') || '–' },
            { labelKey: `${P}.group.rebalances`, value: g.rebalances, unit: 'count' },
          ]
        : [],
    } as Panel,
    {
      id: 'lag',
      title: `${P}.group.lagOverTime`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: lag.length ? 'ok' : 'empty',
      series: series(lag, 'topic'),
    },
    {
      id: 'read',
      title: `${P}.group.readOverTime`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: read.length ? 'ok' : 'empty',
      series: series(read, 'topic'),
    },
    {
      id: 'partitions',
      title: `${P}.group.partitions`,
      kind: 'table',
      span: 2,
      state: partitions.length ? 'ok' : 'empty',
      note: { key: `${P}.group.partitionsNote` },
      columns: [
        `${P}.group.cols.topic`,
        `${P}.group.cols.partition`,
        `${P}.group.cols.lag`,
        `${P}.group.cols.member`,
      ],
      rows: partitions.map((p) => ({
        cells: [
          p.topic,
          p.partition,
          p.lag,
          p.client_host ? hostName(d.owners, p.client_host) : (p.client_id ?? '–'),
        ],
        severity: g?.members === 0 ? ('critical' as Severity) : undefined,
      })),
    } as Panel,
    {
      id: 'partitionLag',
      title: `${P}.group.partitionLag`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: parts.length ? 'ok' : 'empty',
      series: parts.map((r) => ({
        name: `${r.labels.topic ?? ''} ${r.labels.partition ?? ''}`,
        points: pointsOf(r),
      })),
    },
    {
      id: 'rebalances',
      title: `${P}.group.rebalancesOverTime`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: rebal.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.group.rebalancesSeries`, points: pointsOf(rebal[0]) }],
    },
    {
      id: 'members',
      title: `${P}.group.membersNow`,
      kind: 'table',
      span: 2,
      state: members.length || lostLinks.length ? 'ok' : 'empty',
      columns: [
        `${P}.group.cols.member`,
        `${P}.group.cols.clientId`,
        `${P}.group.cols.assigned`,
        `${P}.group.cols.state`,
      ],
      rows: [
        ...members.map((m) => ({
          cells: [hostName(d.owners, m.client_host), m.client_id, m.assigned, '✓'],
        })),
        ...lostLinks.map((e) => ({
          cells: [
            shortName({ name: e.name }),
            '–',
            0,
            `${e.how}${e.at ? `, ${ago(e.at, ctx.now)}` : ''}`,
          ],
          severity: 'critical' as Severity,
        })),
      ],
    } as Panel,
    {
      id: 'events',
      title: `${P}.group.events`,
      kind: 'table',
      span: 2,
      state: events.length ? 'ok' : 'empty',
      note: { key: `${P}.group.eventsNote` },
      columns: [`${P}.group.cols.when`, `${P}.group.cols.what`, `${P}.group.cols.member`],
      rows: [...events]
        .reverse()
        .slice(0, 20)
        .map((e) => ({
          cells: [
            ago(e.at, ctx.now),
            e.kind === 'member_left' ? '−' : '+',
            e.client_host ? hostName(d.owners, e.client_host) : (e.client_id ?? '–'),
          ],
          severity:
            e.kind === 'member_left' && g?.severity === 'critical'
              ? ('critical' as Severity)
              : undefined,
        })),
    } as Panel,
  );
  return out;
}

/** A topic: its in-rate, size against retention, partitions, the groups that read it. */
async function topicDrawer(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<Panel[]> {
  const topic = ctx.params?.topic ?? '';
  if (!topic) return [];
  const s = `${one(ctx.row.id)},topic="${esc(topic)}"`;
  const w = rateWin(ctx);
  const [d, msgIn, size, lag] = await Promise.all([
    kafkaData(ctx, reasonsOf),
    range(ctx, `sum(rate(watchlog_kafka_topic_end_offset{${s}}[${w}]))`),
    range(ctx, `max(watchlog_kafka_topic_size_bytes{${s}})`),
    peaks(ctx, `sum by (group) (watchlog_kafka_group_lag{${s}})`),
  ]);
  const t = d.topics.find((x) => x.topic === topic);
  const mine = causesOf(d).filter(
    (c) =>
      c.id === `topic:${topic}` ||
      d.groups.find((g) => `group:${g.group}` === c.id)?.leaderless.includes(topic),
  );
  const bad = (extra(ctx).partitions ?? []).filter((p) => p.topic === topic);
  const readers = d.pairs.filter((p) => p.topic === topic);
  const retention = t?.retention ?? null;
  const out: Panel[] = [];
  if (mine.length) out.push(causesPanel(mine));
  out.push(
    {
      id: 'facts',
      title: `${P}.topic.facts`,
      kind: 'facts',
      span: 2,
      state: t ? 'ok' : 'empty',
      rows: t
        ? [
            { labelKey: `${P}.topic.in`, value: rate(t.in) },
            { labelKey: `${P}.topic.partitions`, value: t.partitions, unit: 'count' },
            { labelKey: `${P}.topic.size`, value: t.size === null ? '–' : bytes(t.size) },
            {
              labelKey: `${P}.topic.retention`,
              value: retention === null ? '–' : retention < 0 ? '∞' : behindText(retention),
            },
            {
              labelKey: `${P}.topic.growth`,
              value: t.growth === null ? '–' : `${bytes(Math.max(0, t.growth) * 3600)}/h`,
            },
            { labelKey: `${P}.topic.trouble`, value: t.offline + t.under },
          ]
        : [],
    } as Panel,
    {
      id: 'in',
      title: `${P}.topic.inOverTime`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: msgIn.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.chart.in`, points: pointsOf(msgIn[0]) }],
    },
    {
      id: 'size',
      title: `${P}.topic.sizeOverTime`,
      kind: 'line',
      span: 1,
      unit: 'bytes',
      state: size.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.topic.sizeSeries`, points: pointsOf(size[0]) }],
    },
    {
      id: 'readers',
      title: `${P}.topic.readers`,
      kind: 'table',
      span: 1,
      state: readers.length ? 'ok' : 'empty',
      columns: [`${P}.group.cols.group`, `${P}.group.cols.lag`, `${P}.group.cols.read`],
      rows: readers.map((r) => ({
        cells: [r.group, Math.round(r.lag), rate(r.consumed)],
        severity: d.groups.find((g) => g.group === r.group)?.severity,
      })),
    } as Panel,
    {
      id: 'lag',
      title: `${P}.topic.lagOverTime`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: lag.length ? 'ok' : 'empty',
      series: series(lag, 'group'),
    },
    {
      id: 'partitions',
      title: `${P}.topic.bad`,
      kind: 'table',
      span: 2,
      state: bad.length ? 'ok' : 'empty',
      columns: [
        `${P}.group.cols.partition`,
        `${P}.topic.cols.leader`,
        `${P}.topic.cols.replicas`,
        `${P}.topic.cols.isr`,
        `${P}.group.cols.state`,
      ],
      rows: bad.map((p) => ({
        cells: [p.partition, p.leader < 0 ? '–' : p.leader, p.replicas, p.isr || '–', p.state],
        severity: (p.state === 'offline' ? 'critical' : 'warning') as Severity,
      })),
    } as Panel,
  );
  return out;
}

/** A broker: answering or not, its partitions and leaders, its log size and disk. */
async function brokerDrawer(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<Panel[]> {
  const broker = ctx.params?.broker ?? '';
  if (!broker) return [];
  const s = `${one(ctx.row.id)},broker="${esc(broker)}"`;
  const [d, log, usable, parts, leaders] = await Promise.all([
    kafkaData(ctx, reasonsOf),
    range(ctx, `max(watchlog_kafka_broker_log_bytes{${s}})`),
    range(ctx, `max(watchlog_kafka_broker_disk_usable_bytes{${s}})`),
    range(ctx, `max(watchlog_kafka_broker_partitions{${s}})`),
    range(ctx, `max(watchlog_kafka_broker_leaders{${s}})`),
  ]);
  const b = d.brokers.find((x) => x.id === broker);
  const mine = causesOf(d).filter((c) => c.id === `broker:${broker}`);
  const moved = d.events.filter(
    (e) =>
      (e.kind === 'leader_moved' || e.kind === 'controller_moved') &&
      (String(e.from) === broker || String(e.to) === broker),
  );
  const out: Panel[] = [];
  if (mine.length) out.push(causesPanel(mine));
  out.push(
    {
      id: 'facts',
      title: `${P}.broker.facts`,
      kind: 'facts',
      span: 2,
      state: b ? 'ok' : 'empty',
      rows: b
        ? [
            { labelKey: `${P}.broker.host`, value: b.host },
            { labelKey: `${P}.broker.answers`, value: b.up ? '✓' : '✗' },
            { labelKey: `${P}.broker.controller`, value: b.controller ? '✓' : '' },
            { labelKey: `${P}.broker.log`, value: b.log === null ? '–' : bytes(b.log) },
            { labelKey: `${P}.broker.free`, value: b.usable === null ? '–' : bytes(b.usable) },
            {
              labelKey: `${P}.broker.full`,
              value: b.daysLeft === null ? '–' : `${Math.round(b.daysLeft)} d`,
            },
          ]
        : [],
    } as Panel,
    {
      id: 'disk',
      title: `${P}.broker.diskOverTime`,
      kind: 'line',
      span: 1,
      unit: 'bytes',
      state: log.length ? 'ok' : 'empty',
      series: [
        { nameKey: `${P}.broker.logSeries`, points: pointsOf(log[0]) },
        ...(usable.length
          ? [{ nameKey: `${P}.broker.freeSeries`, points: pointsOf(usable[0]) }]
          : []),
      ],
    },
    {
      id: 'partitions',
      title: `${P}.broker.partitionsOverTime`,
      kind: 'line',
      span: 1,
      unit: 'count',
      state: parts.length ? 'ok' : 'empty',
      series: [
        { nameKey: `${P}.broker.replicas`, points: pointsOf(parts[0]) },
        { nameKey: `${P}.broker.leaders`, points: pointsOf(leaders[0]) },
      ],
    },
    {
      id: 'moves',
      title: `${P}.broker.moves`,
      kind: 'table',
      span: 2,
      state: moved.length ? 'ok' : 'empty',
      columns: [
        `${P}.group.cols.when`,
        `${P}.broker.cols.leaders`,
        `${P}.broker.cols.controller`,
        `${P}.broker.cols.from`,
        `${P}.broker.cols.to`,
      ],
      rows: [...moved]
        .reverse()
        .slice(0, 20)
        .map((e) => ({
          cells: [
            ago(e.at, ctx.now),
            e.kind === 'leader_moved' ? (e.count ?? 1) : '–',
            e.kind === 'controller_moved' ? '✓' : '',
            e.from ?? '–',
            e.to ?? '–',
          ],
        })),
    } as Panel,
  );
  return out;
}

export function drawers(reasonsOf: (ctx: PageContext) => Promise<Reason[]>) {
  const at = (input: PageContext) => aligned(zoomed(input));
  return {
    group: (input: PageContext) => groupDrawer(at(input), reasonsOf),
    topic: (input: PageContext) => topicDrawer(at(input), reasonsOf),
    broker: (input: PageContext) => brokerDrawer(at(input), reasonsOf),
    client: (input: PageContext) => clientDrawer(at(input), P),
  };
}
