// SPDX-License-Identifier: AGPL-3.0-only
// RabbitMQ's page on one scroll (1.7, docs/dev/application-page.md): "Right now", the chart
// (Publish against deliver, Queue depth, Connections, Memory), 01 the message flow in three
// columns (publishers → queues → consumers, as ranked lists: RabbitMQ's metrics don't say which
// client publishes to or consumes which queue), 02 the queues worst first, 03 why it backs up,
// and the cards (Nodes, Alarms, Connections and churn, Dead letters). Every earlier tab stays a
// view in a drawer; a queue, a client and a node open drawers of their own.
//
// One source per number: the hero's ready, publish and deliver are the chart's lines at their
// end; its consumers are the queue rows' sum (consumersOf), as the rows and the checks have it;
// the hero's cause is the first of "Why it backs up", which the queue's drawer starts with.
import { clientRows } from './rabbitmq-clients.js';
import { queuePage } from './rabbitmq-queue.js';
import { esc, queueRows, watermarkIn } from './rabbitmq-queues.js';
import { aligned, consumersOf, nodesTab } from './rabbitmq-tabs.js';
import { endedClients, lastConsumedAt, queueGrowth, type Ended } from './rabbitmq.js';
import { chartMarkers, lastBefore, redChanges } from './changes.js';
import { readPage, showsNow, zoomed } from './one-page.js';
import { bytes } from './owners.js';
import { instant, one, peaks, peakStack, pointsOf, range, valueOf, windowOf } from './query.js';
import {
  changeMarkers,
  clientDrawer,
  clientId,
  firstOf,
  lostLine,
  lostMarker,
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
  QueueRow,
  Reason,
  RowsPanel,
  SankeyNode,
  SankeyPanel,
  Severity,
  SummariesPanel,
  Text,
} from './types.js';
import { NOT_KNOWN } from './types.js';

const P = 'integrations.rabbitmq.page';

export const lastOf = (pts: Point[]): number | null => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1];
  return null;
};
const rateWin = (ctx: PageContext) =>
  `${Math.max(120, 2 * windowOf(ctx.range, ctx.now, ctx.step).step)}s`;
const perMin = (perSecond: number) => Math.round(Math.abs(perSecond) * 60);
const rate = (v: number | null) =>
  v === null ? '–' : `${v >= 10 ? Math.round(v).toLocaleString('en') : +v.toFixed(1)}/s`;

/** A queue's drawer id: its name in the default vhost, else "vhost\u0000queue". */
export const queueId = (q: Pick<QueueRow, 'vhost' | 'queue'>) =>
  q.vhost === '/' ? q.queue : `${q.vhost}\u0000${q.queue}`;
export function parseQueueId(id: string, vhost?: string): { vhost: string; queue: string } {
  const i = id.indexOf('\u0000');
  return i >= 0
    ? { vhost: id.slice(0, i), queue: id.slice(i + 1) }
    : { vhost: vhost ?? '/', queue: id };
}
const queueLink = (q: QueueRow): Link => ({
  kind: 'item',
  tab: 'queue',
  id: queueId(q),
  name: q.name,
});

/** The chart's lines. */
export interface RabbitLines {
  publish: Point[];
  deliver: Point[];
  ready: Point[];
  /** Ready by queue, for the Depth view's stack: the busiest by name, the rest as one. */
  readyBy: QuerySeries[];
  /** `ready` counts queues `readyBy` leaves out (a long range reads the largest alone). */
  more?: boolean;
  unacked: Point[];
  connections: Point[];
  channels: Point[];
  opened: Point[];
  memory: Point[];
  limit: Point[];
}

/**
 * The lines of a long range, which keep each step's peak: a queue that filled and drained
 * between two points of a 6-hour chart was not on it. The Depth stack is one real moment per
 * step, the fullest, so its parts add up; the queues drawn by name are those that held most.
 */
export async function rabbitLines(ctx: PageContext): Promise<RabbitLines> {
  const s = one(ctx.row.id);
  const w = rateWin(ctx);
  const g = (m: string) => `sum(rate(rabbitmq_global_messages_${m}_total{${s}}[${w}]))`;
  const [publish, deliver, depth, connections, channels, opened, memory, limit] = await Promise.all(
    [
      range(ctx, g('received')),
      range(ctx, g('delivered')),
      peakStack(ctx, [
        `topk_max(${TOP_QUEUES}, sum by (vhost, queue) (rabbitmq_detailed_queue_messages_ready{${s}}), "part=others")`,
        `label_replace(sum(rabbitmq_detailed_queue_messages_unacked{${s}}), "part", "unacked", "", "")`,
      ]),
      peaks(ctx, `sum(rabbitmq_connections{${s}})`),
      peaks(ctx, `sum(rabbitmq_channels{${s}})`),
      peaks(ctx, `sum(rate(rabbitmq_connections_opened_total{${s}}[120s]))`),
      peaks(ctx, `max(rabbitmq_process_resident_memory_bytes{${s}})`),
      range(ctx, `max(rabbitmq_resident_memory_limit_bytes{${s}})`),
    ],
  );
  const readyBy = depth.filter((r) => !r.labels.part);
  const others = depth.filter((r) => r.labels.part === 'others');
  const times = [...new Set(depth.flatMap((r) => r.points.map((p) => p[0])))].sort((a, b) => a - b);
  return {
    publish: pointsOf(publish[0]),
    deliver: pointsOf(deliver[0]),
    ready: sumOf(
      [...readyBy, ...others],
      times.map((t) => [t, 0] as Point),
    ),
    readyBy,
    more: others.length > 0,
    unacked: pointsOf(depth.find((r) => r.labels.part === 'unacked')),
    connections: pointsOf(connections[0]),
    channels: pointsOf(channels[0]),
    opened: pointsOf(opened[0]),
    memory: pointsOf(memory[0]),
    limit: pointsOf(limit[0]),
  };
}

/** Every number the page shows, each read once. */
export interface RabbitData extends RabbitLines {
  rows: QueueRow[];
  growth: Map<string, number>;
  clients: ClientRow[];
  ended: Ended[];
  lostAt: number | null;
  reasons: Reason[];
  nodes: { up: number; of: number; versions: string[]; alarms: string[] };
  memRatio: number | null;
  diskHead: number | null;
  deadLettered: number | null;
  closedPerMin: number | null;
  watermarkIn: number | null;
  now: number;
}

export async function rabbitData(
  ctx: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<RabbitData> {
  const s = one(ctx.row.id);
  const w = rateWin(ctx);
  const g = (m: string) => `sum(rate(rabbitmq_global_messages_${m}_total{${s}}[${w}]))`;
  const [
    publish,
    deliver,
    ready,
    readyBy,
    unacked,
    connections,
    channels,
    opened,
    memory,
    limit,
    rows,
    growth,
    clients,
    reasons,
    info,
    alarms,
    memRatio,
    diskHead,
    dead,
    closed,
    wm,
  ] = await Promise.all([
    range(ctx, g('received')),
    range(ctx, g('delivered')),
    range(ctx, `sum(rabbitmq_detailed_queue_messages_ready{${s}})`),
    range(ctx, `sum by (vhost, queue) (rabbitmq_detailed_queue_messages_ready{${s}})`),
    range(ctx, `sum(rabbitmq_detailed_queue_messages_unacked{${s}})`),
    range(ctx, `sum(rabbitmq_connections{${s}})`),
    range(ctx, `sum(rabbitmq_channels{${s}})`),
    range(ctx, `sum(rate(rabbitmq_connections_opened_total{${s}}[${w}]))`),
    range(ctx, `max(rabbitmq_process_resident_memory_bytes{${s}})`),
    range(ctx, `max(rabbitmq_resident_memory_limit_bytes{${s}})`),
    queueRows(ctx),
    queueGrowth(ctx),
    clientRows(ctx).catch(() => [] as ClientRow[]),
    reasonsOf(ctx),
    instant(ctx, `max by (member, version) (watchlog_rabbitmq_node_info{${s}})`),
    instant(
      ctx,
      `max by (member) ({__name__=~"rabbitmq_alarms_(memory_used|free_disk_space)_watermark",${s}}) > 0`,
    ),
    instant(
      ctx,
      `max(rabbitmq_process_resident_memory_bytes{${s}} / (rabbitmq_resident_memory_limit_bytes{${s}} > 0))`,
    ),
    instant(
      ctx,
      `min(rabbitmq_disk_space_available_bytes{${s}} - rabbitmq_disk_space_available_limit_bytes{${s}})`,
    ),
    instant(
      ctx,
      `sum(increase({__name__=~"rabbitmq_global_messages_dead_lettered_.*_total",${s}}[1h]))`,
    ),
    instant(ctx, `sum(rate(rabbitmq_connections_closed_total{${s}}[15m])) * 60`),
    watermarkIn(ctx),
  ]);
  // The queue that lost its consumers: when, and the clients that ended then.
  const idle = rows.find((q) => q.severity === 'critical' && q.consumers === 0);
  const lostAt = idle
    ? await lastConsumedAt(ctx, `vhost="${esc(idle.vhost)}",queue="${esc(idle.queue)}"`)
    : null;
  const ended = idle ? await endedClients(ctx, lostAt).catch(() => []) : [];
  const members =
    (ctx.row.status_details as { members?: { name: string; up?: boolean }[] } | null)?.members ??
    [];
  const names = new Set([...members.map((m) => m.name), ...info.map((r) => r.labels.member ?? '')]);
  names.delete('');
  return {
    publish: pointsOf(publish[0]),
    deliver: pointsOf(deliver[0]),
    // Every queue's ready, summed here from the per-queue lines: the Depth view's stack and the
    // hero then read one source.
    ready: readyBy.length ? sumOf(readyBy, pointsOf(ready[0])) : pointsOf(ready[0]),
    readyBy,
    unacked: pointsOf(unacked[0]),
    connections: pointsOf(connections[0]),
    channels: pointsOf(channels[0]),
    opened: pointsOf(opened[0]),
    memory: pointsOf(memory[0]),
    limit: pointsOf(limit[0]),
    // A queue's ready in its row and its cause is its Depth line's end, as the hero's total.
    rows: rows.map((r) => {
      const line = readyBy.find(
        (x) => (x.labels.vhost ?? '/') === r.vhost && (x.labels.queue ?? '') === r.queue,
      );
      const end = line ? lastOf(pointsOf(line)) : null;
      return end === null || end === undefined ? r : { ...r, ready: end };
    }),
    growth,
    clients,
    ended,
    lostAt,
    reasons,
    nodes: {
      up: members.length ? members.filter((m) => m.up !== false).length : names.size,
      of: names.size,
      versions: [...new Set(info.map((r) => r.labels.version ?? '').filter(Boolean))].sort(),
      alarms: alarms.map((a) => a.labels.member ?? ''),
    },
    memRatio: valueOf(memRatio),
    diskHead: valueOf(diskHead),
    deadLettered: valueOf(dead),
    closedPerMin: valueOf(closed),
    watermarkIn: wm,
    now: ctx.now,
  };
}

// ---- Why it backs up ------------------------------------------------------------------

type Cause = CausesPanel['items'][number];

/** The causes, worst first: each queue with a finding (its share of the backlog), alarms. */
export function causesOf(d: RabbitData): Cause[] {
  const out: Cause[] = [];
  const total = d.rows.reduce((a, q) => a + q.ready + q.unacked, 0);
  const share = (q: QueueRow) => (total > 0 ? (q.ready + q.unacked) / total : 0);
  for (const a of d.nodes.alarms.slice(0, 2))
    out.push({
      id: `alarm:${a}`,
      share: 1,
      title: { key: `${P}.causes.alarm.title` },
      text: { key: `${P}.causes.alarm.text`, values: { name: a } },
      phrase: `${P}.ev.alarm`,
      perMinute: null,
      since: null,
      severity: 'critical',
      link: { kind: 'item', tab: 'node', id: a, name: a },
    });
  for (const q of d.rows.filter((r) => r.severity).slice(0, 4)) {
    const g = d.growth.get(q.name) ?? 0;
    const kind =
      q.consumers === 0 && q.ready > 0
        ? 'nobody'
        : q.busy !== null && q.busy >= 0.95
          ? 'busy'
          : q.unacked > 10_000
            ? 'unacked'
            : q.drain.state === 'growing'
              ? 'growing'
              : 'never';
    const first = d.ended[0];
    out.push({
      id: `queue:${queueId(q)}`,
      share: share(q),
      title: { key: `${P}.causes.${kind}.title` },
      text: {
        key:
          kind === 'nobody' && first
            ? `${P}.causes.nobody.lost`
            : `${P}.causes.${kind}.${g > 0.05 ? 'growing' : 'text'}`,
        values: {
          name: q.name,
          ready: q.ready.toLocaleString('en'),
          perMin: perMin(g).toLocaleString('en'),
          busy: q.busy === null ? '–' : Math.round(q.busy * 100),
          unacked: q.unacked.toLocaleString('en'),
          consumer: first ? shortName({ name: first.name }) : '',
          how: first?.how ?? '',
        },
      },
      phrase: `${P}.ev.${kind}`,
      perMinute: g > 0 ? perMin(g) : null,
      since: kind === 'nobody' ? d.lostAt : null,
      severity: q.severity === 'critical' ? 'critical' : 'warning',
      link: queueLink(q),
    });
  }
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

export function nowOf(d: RabbitData) {
  return {
    ready: lastOf(d.ready),
    publish: lastOf(d.publish),
    deliver: lastOf(d.deliver),
    consumers: consumersOf(d.rows),
  };
}

export function heroOf(d: RabbitData, causes: Cause[]): HeroPanel {
  const n = nowOf(d);
  const nobody = d.rows.some((q) => q.severity === 'critical' && q.consumers === 0);
  const lags =
    n.deliver !== null && n.publish !== null && n.deliver < n.publish * 0.9 && (n.ready ?? 0) > 0;
  const numbers: HeroPanel['numbers'] = [
    {
      id: 'ready',
      labelKey: `${P}.n.ready`,
      value: n.ready,
      unit: 'count',
      ...(causes.some((c) => c.id.startsWith('queue:') && c.severity === 'critical')
        ? { severity: 'critical' as Severity }
        : {}),
    },
    { id: 'publish', labelKey: `${P}.n.publish`, value: n.publish, unit: 'per_second' },
    {
      id: 'deliver',
      labelKey: `${P}.n.deliver`,
      value: n.deliver,
      unit: 'per_second',
      ...(lags ? { severity: 'warning' as Severity } : {}),
    },
    {
      id: 'consumers',
      labelKey: `${P}.n.consumers`,
      value: n.consumers,
      unit: 'count',
      ...(nobody && n.consumers === 0 ? { severity: 'critical' as Severity } : {}),
    },
  ];
  const base = { id: 'hero', title: `${P}.hero.title`, span: 2 as const, state: 'ok' as const };
  const first = causes[0];
  const bad = d.reasons.filter((r) => r.severity === 'critical' || r.severity === 'warning');
  if (!first) {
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
    return {
      ...base,
      kind: 'hero',
      severity: 'ok',
      sentence: { key: `${P}.hero.healthy` },
      cause: [
        {
          key: `${P}.hero.${d.rows.length === 1 ? 'healthyLineOne' : 'healthyLine'}`,
          values: { deliver: rate(n.deliver), publish: rate(n.publish), queues: d.rows.length },
        },
      ],
      numbers,
    };
  }
  // The hero names the lost consumer in its own line, with the time: its first line is the
  // queue alone.
  const lostKey = `${P}.causes.nobody.lost`;
  const cause: Text[] = [
    {
      key:
        first.text.key !== lostKey
          ? first.text.key
          : `${P}.causes.nobody.${first.perMinute ? 'growing' : 'text'}`,
      values: first.text.values,
    },
  ];
  let open: Link | undefined;
  let sentence: Text;
  if (first.id.startsWith('alarm:')) {
    sentence = { key: `${P}.hero.alarm` };
  } else {
    const q = d.rows.find((r) => `queue:${queueId(r)}` === first.id)!;
    const g = d.growth.get(q.name) ?? 0;
    const lost = d.ended[0];
    if (q.consumers === 0) {
      sentence = { key: `${P}.hero.${g > 0.05 ? 'nobodyGrowing' : 'nobody'}` };
      if (d.lostAt)
        cause.push(
          lost && lost.at
            ? // Each time is its own event's: the chart marks both.
              lostLine(P, d.lostAt, {
                name: shortName({ name: lost.name }),
                how: lost.how,
                at: lost.at,
              })
            : { key: `${P}.hero.lastConsumer`, values: { at: d.lostAt } },
        );
      if (lost) open = { kind: lost.kind, id: lost.id, name: shortName({ name: lost.name }) };
    } else {
      sentence = { key: `${P}.hero.${q.busy !== null && q.busy >= 0.95 ? 'busy' : 'growing'}` };
    }
    // The memory watermark only when it is near (a day): further out it is noise.
    if (d.watermarkIn !== null && g > 0 && d.watermarkIn <= 86_400)
      cause.push({ key: `${P}.hero.watermark`, values: { mins: Math.round(d.watermarkIn / 60) } });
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

/** Lines summed at the times of `at` (a missing point counts as none). */
function sumOf(lines: QuerySeries[], at: Point[]): Point[] {
  const ms = lines.map((l) => new Map(l.points.map((p) => [p[0], p[1]])));
  return at.map(([t]) => {
    const vs = ms.map((m) => m.get(t)).filter((v): v is number => v !== null && v !== undefined);
    return [t, vs.length ? vs.reduce((a, v) => a + v, 0) : null] as Point;
  });
}

/** Queues drawn one by one in the Depth view; the rest stack as one. */
export const TOP_QUEUES = 4;
const QUEUE_TONES = ['amber', 'blue', 'green', 'red'] as const;

/**
 * The Depth view's ready messages: the queues holding most at the end by name, then the rest
 * summed, so the stack's top is every queue's ready, as the hero's. The critical queue is red.
 */
export function depthOf(
  d: Pick<RabbitData, 'ready' | 'readyBy' | 'rows' | 'more'>,
): ChartPanel['views'][number]['series'] {
  // The hour's chart ranks by now, as the rows do; a long one by the most each held.
  const end = (s: QuerySeries) =>
    d.more === undefined
      ? (lastOf(pointsOf(s)) ?? 0)
      : Math.max(0, ...s.points.map((p) => p[1] ?? 0));
  const ranked = [...d.readyBy].filter((s) => end(s) > 0).sort((a, b) => end(b) - end(a));
  if (!ranked.length)
    return [
      {
        id: 'ready',
        nameKey: `${P}.chart.ready`,
        tone: 'amber',
        points: d.ready,
        stacked: true,
        gradient: true,
      },
    ];
  const top = ranked.slice(0, TOP_QUEUES);
  const times = d.ready.map((p) => p[0]);
  const at = (s: QuerySeries) => new Map(s.points.map((p) => [p[0], p[1] ?? 0]));
  const tops = top.map(at);
  const out: ChartPanel['views'][number]['series'] = top.map((s, i) => {
    const q = { vhost: s.labels.vhost ?? '/', queue: s.labels.queue ?? '' };
    const row = d.rows.find((r) => r.vhost === q.vhost && r.queue === q.queue);
    return {
      id: `queue:${queueId(q)}`,
      name: q.vhost === '/' ? q.queue : `${q.vhost}/${q.queue}`,
      tone: row?.severity === 'critical' ? 'red' : QUEUE_TONES[i % QUEUE_TONES.length]!,
      points: times.map((t) => [t, tops[i]!.get(t) ?? 0] as Point),
      stacked: true,
      ...(i === 0 ? { gradient: true } : {}),
    };
  });
  // The rest: every queue's ready minus the ones drawn.
  if (d.more || ranked.length > TOP_QUEUES || d.readyBy.length > top.length)
    out.push({
      id: 'otherQueues',
      nameKey: `${P}.chart.otherQueues`,
      tone: 'grey',
      points: d.ready.map(([t, v]) => [
        t,
        v === null ? null : Math.max(0, v - tops.reduce((a, m) => a + (m.get(t) ?? 0), 0)),
      ]),
      stacked: true,
    });
  return out;
}

export function chartOf(d: RabbitData, markers: ChartPanel['markers']): ChartPanel {
  return {
    id: 'chart',
    title: `${P}.chart.title`,
    kind: 'chart',
    span: 2,
    state: d.publish.length || d.ready.length ? 'ok' : 'empty',
    views: [
      {
        id: 'rates',
        titleKey: `${P}.chart.rates`,
        unit: 'per_second',
        series: [
          { id: 'publish', nameKey: `${P}.chart.publish`, tone: 'blue', points: d.publish },
          {
            id: 'deliver',
            nameKey: `${P}.chart.deliver`,
            tone: 'green',
            points: d.deliver,
            gradient: true,
          },
        ],
      },
      {
        id: 'depth',
        titleKey: `${P}.chart.depth`,
        unit: 'count',
        totalKey: `${P}.chart.inQueues`,
        series: [
          ...depthOf(d),
          {
            id: 'unacked',
            nameKey: `${P}.chart.unacked`,
            tone: 'violet',
            points: d.unacked,
            stacked: true,
          },
        ],
      },
      {
        id: 'connections',
        titleKey: `${P}.chart.connections`,
        unit: 'count',
        series: [
          {
            id: 'connections',
            nameKey: `${P}.chart.open`,
            tone: 'blue',
            points: d.connections,
            gradient: true,
          },
          { id: 'channels', nameKey: `${P}.chart.channels`, tone: 'violet', points: d.channels },
          {
            id: 'opened',
            nameKey: `${P}.chart.opened`,
            tone: 'amber',
            points: d.opened,
            right: 'per_second',
          },
        ],
      },
      {
        id: 'memory',
        titleKey: `${P}.chart.memory`,
        unit: 'bytes',
        series: [
          {
            id: 'used',
            nameKey: `${P}.chart.used`,
            tone: 'blue',
            points: d.memory,
            gradient: true,
          },
          ...(d.limit.length
            ? [
                {
                  id: 'watermark',
                  nameKey: `${P}.chart.watermark`,
                  tone: 'grey' as const,
                  points: d.limit,
                },
              ]
            : []),
        ],
      },
    ],
    markers,
  };
}

/** The clients that ended in the window, red unless connected again. */
export function endedMarkers(d: RabbitData, from: number): ChartPanel['markers'] {
  const back = new Set(d.clients.filter((x) => x.state.key !== 'ended').map((x) => x.name));
  return d.ended
    .filter((e) => e.at !== null && e.at >= from)
    .map((e) => ({
      at: e.at!,
      kind: 'event' as const,
      text: { key: `${P}.marker.ended`, values: { name: shortName({ name: e.name }), how: e.how } },
      severity: (back.has(e.name) ? 'info' : 'critical') as Severity,
    }));
}

// ---- 01 Message flow --------------------------------------------------------------------

export function flowOf(d: RabbitData): SankeyPanel {
  const node = (c: ClientRow, dir: 'sends' | 'receives'): SankeyNode => ({
    id: clientId(c),
    name: shortName(c),
    value: c[dir] ?? 0,
    text:
      c.severity && c.state.key === 'ended'
        ? { key: `${P}.flow.ended`, values: stateValues(c, d.now) }
        : { key: `${P}.flow.${dir}`, values: { v: `${bytes(c[dir] ?? 0)}/s` } },
    ...(c.severity ? { severity: c.severity } : {}),
    link: { kind: 'item', tab: 'client', id: clientId(c), name: c.name },
  });
  const publishers = d.clients.filter((c) => c.mostly === 'publishes').slice(0, 6);
  const consumers = d.clients.filter((c) => c.mostly === 'consumes').slice(0, 6);
  const queues = [...d.rows]
    .sort(
      (a, b) =>
        Number(!!b.severity) - Number(!!a.severity) ||
        (b.in ?? 0) - (a.in ?? 0) ||
        b.ready - a.ready,
    )
    .slice(0, 6)
    .map((q): SankeyNode => ({
      id: queueId(q),
      name: q.name,
      value: q.in ?? 0,
      text: {
        key: q.consumers === 0 && q.ready > 0 ? `${P}.flow.queueNobody` : `${P}.flow.queue`,
        values: {
          in: rate(q.in),
          ready: q.ready.toLocaleString('en'),
          consumers: q.consumers ?? 0,
        },
      },
      ...(q.severity ? { severity: q.severity } : {}),
      link: queueLink(q),
    }));
  return {
    id: 'flow',
    title: `${P}.flow.title`,
    kind: 'sankey',
    span: 2,
    state: queues.length ? 'ok' : 'empty',
    note: { key: d.clients.length ? `${P}.flow.note` : `${P}.flow.noFlows` },
    unit: 'per_second',
    left: publishers.map((c) => node(c, 'sends')),
    middle: queues,
    right: consumers.map((c) => node(c, 'receives')),
    links: [],
    pairs: false,
  };
}

// ---- 02 Queues ----------------------------------------------------------------------------

export function rowsOf(d: RabbitData): RowsPanel {
  const rows = d.rows.slice(0, 8);
  return {
    id: 'queues',
    title: `${P}.rows.title`,
    kind: 'rows',
    span: 1,
    state: rows.length ? 'ok' : 'empty',
    note: { key: `${P}.rows.note` },
    more: { key: `${P}.rows.all`, tab: 'queues' },
    rows: rows.map((q) => {
      const g = d.growth.get(q.name) ?? 0;
      const pill: Text =
        q.consumers === 0 && q.ready > 0
          ? { key: `${P}.rows.nobody` }
          : q.busy !== null && q.busy >= 0.95 && q.ready > 0
            ? { key: `${P}.rows.busy`, values: { pct: Math.round(q.busy * 100) } }
            : g > 0.05
              ? { key: `${P}.rows.growing`, values: { n: perMin(g).toLocaleString('en') } }
              : q.drain.state === 'eta'
                ? {
                    key: `${P}.rows.draining`,
                    values: { mins: Math.max(1, Math.round(q.drain.seconds / 60)) },
                  }
                : { key: `${P}.rows.fine` };
      return {
        id: queueId(q),
        name: q.name,
        ...(q.type ? { sub: q.type } : {}),
        pill: { text: pill, ...(q.severity ? { severity: q.severity } : {}) },
        values: [
          { value: q.in, unit: 'per_second' as const },
          { value: q.consumers, unit: 'count' as const },
          { value: q.ready, unit: 'count' as const },
        ],
        ...(q.severity ? { severity: q.severity } : {}),
        link: queueLink(q),
      };
    }),
    total: d.rows.length,
  };
}

// ---- The cards ----------------------------------------------------------------------------

export function cardsOf(d: RabbitData): SummariesPanel {
  const cards: SummariesPanel['cards'] = [];
  const { up, of, versions, alarms } = d.nodes;
  const down = of - up;
  cards.push({
    id: 'nodes',
    titleKey: `${P}.cards.nodes`,
    value: of ? up : null,
    unit: 'count',
    words: of ? { key: `${P}.cards.ofNodes`, values: { of } } : { key: `${P}.cards.noNodes` },
    text:
      versions.length > 1
        ? { key: `${P}.cards.mixed`, values: { versions: versions.join(', ') } }
        : { key: `${P}.cards.version`, values: { version: versions[0] ?? '–' } },
    bar: of
      ? [
          { share: up / of, tone: 'green' },
          { share: down / of, tone: 'red' },
        ]
      : [{ share: 1, tone: 'empty' }],
    legend: [
      { text: { key: `${P}.cards.answering`, values: { n: up } }, tone: 'green' },
      ...(down > 0
        ? [{ text: { key: `${P}.cards.down`, values: { n: down } }, tone: 'red' as const }]
        : []),
    ],
    ...(down > 0 ? { severity: 'critical' as Severity } : {}),
    open: 'nodes',
  });
  const mem = d.memRatio;
  cards.push({
    id: 'alarms',
    titleKey: `${P}.cards.alarms`,
    value: alarms.length,
    unit: 'count',
    words: { key: `${P}.cards.alarmsOn` },
    text: alarms.length
      ? { key: `${P}.cards.alarmOn`, values: { name: alarms[0]! } }
      : {
          key: `${P}.cards.noAlarm`,
          values: {
            mem: mem === null ? '–' : Math.round(mem * 100),
            disk: d.diskHead === null ? '–' : bytes(Math.max(0, d.diskHead)),
          },
        },
    bar:
      mem !== null
        ? [
            { share: Math.min(1, mem), tone: mem >= 1 ? 'red' : mem > 0.8 ? 'amber' : 'blue' },
            { share: Math.max(0, 1 - mem), tone: 'empty' },
          ]
        : [{ share: 1, tone: 'empty' }],
    legend: [
      {
        text: {
          key: `${P}.cards.memoryOf`,
          values: { pct: mem === null ? '–' : Math.round(mem * 100) },
        },
        tone: mem !== null && mem > 0.8 ? 'amber' : 'blue',
      },
    ],
    ...(alarms.length
      ? { severity: 'critical' as Severity }
      : mem !== null && mem > 0.8
        ? { severity: 'warning' as Severity }
        : {}),
    open: 'nodes',
  });
  const conns = lastOf(d.connections);
  const opened = lastOf(d.opened);
  const churn = opened !== null && conns ? (opened * 60) / conns : null;
  cards.push({
    id: 'connections',
    titleKey: `${P}.cards.connections`,
    value: conns,
    unit: 'count',
    words: { key: conns === null ? NOT_KNOWN : `${P}.cards.open` },
    text: {
      key: churn !== null && churn > 0.5 ? `${P}.cards.churnHigh` : `${P}.cards.churnLow`,
      values: {
        opened: opened === null ? '–' : Math.round(opened * 60),
        closed: d.closedPerMin === null ? '–' : Math.round(d.closedPerMin),
      },
    },
    bar: [{ share: 1, tone: churn !== null && churn > 0.5 ? 'amber' : 'blue' }],
    legend: [
      {
        text: {
          key: `${P}.cards.openedMin`,
          values: { n: opened === null ? '–' : Math.round(opened * 60) },
        },
        tone: 'grey',
      },
    ],
    ...(churn !== null && churn > 0.5 ? { severity: 'warning' as Severity } : {}),
    open: 'clients',
  });
  const dl = d.deadLettered;
  const dlq = d.rows.filter((q) => /dead.?letter|\.dlq|\.dlx|-dlq|_dlq/i.test(q.queue));
  const held = dlq.reduce((a, q) => a + q.ready, 0);
  cards.push({
    id: 'dead',
    titleKey: `${P}.cards.dead`,
    value: dl === null ? held : Math.round(dl),
    unit: 'count',
    words: { key: dl === null ? `${P}.cards.deadHeld` : `${P}.cards.deadHour` },
    text: dlq.length
      ? { key: `${P}.cards.dlq`, values: { n: dlq.length, held: held.toLocaleString('en') } }
      : { key: `${P}.cards.noDlq` },
    bar: [{ share: 1, tone: (dl ?? 0) > 0 ? 'amber' : 'green' }],
    legend: [
      {
        text: { key: `${P}.cards.held`, values: { n: held.toLocaleString('en') } },
        tone: held > 0 ? 'amber' : 'grey',
      },
    ],
    ...((dl ?? 0) > 0 ? { severity: 'warning' as Severity } : {}),
    open: 'queues',
  });
  return { id: 'cards', title: `${P}.cards.title`, kind: 'summaries', span: 2, state: 'ok', cards };
}

// ---- The page and the drawers --------------------------------------------------------------

export async function rabbitOnePage(
  input: PageContext,
  reasonsOf: (ctx: PageContext) => Promise<Reason[]>,
): Promise<Panel[]> {
  const { ctx, now, d } = await readPage(input, (c) => rabbitData(c, reasonsOf), aligned);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  // A long chart has lines of its own, with each step's peak.
  const long = w.step > 60 || (d === now && !showsNow(input));
  const lines = long ? await rabbitLines(ctx) : d;
  if (!lines.publish.length && !lines.ready.length && !d.rows.length) return [];
  const causes = causesOf(d);
  const lost = d.ended[0];
  const from = ctx.now / 1000 - ctx.range;
  const idle = d.rows.find((q) => q.severity === 'critical' && q.consumers === 0);
  const changes = await changeMarkers(
    ctx,
    d.clients
      .map((c) => c.link)
      .filter((l): l is Extract<Link, { kind: 'workload' }> => l?.kind === 'workload'),
    P,
    lost ? [lost.name] : [],
  );
  const markers = [
    ...endedMarkers(d, from),
    ...lostMarker(P, d.lostAt, lost?.at ?? null, from, { name: idle?.queue ?? '' }),
    // Red: the last change of the lost consumer before it was lost, not every one of its own.
    ...chartMarkers(changes, w, lastBefore(redChanges(changes), firstOf(lost?.at, d.lostAt))),
  ].sort((a, b) => a.at - b.at);
  return [
    heroOf(now, d === now ? causes : causesOf(now)),
    chartOf({ ...d, ...lines }, markers),
    flowOf(d),
    rowsOf(d),
    causesPanel(causes),
    cardsOf(d),
  ];
}

export function drawers(reasonsOf: (ctx: PageContext) => Promise<Reason[]>) {
  return {
    /** A queue: the page's cause about it first, then its own page (1.1.0). */
    queue: async (input: PageContext): Promise<Panel[]> => {
      const ctx = aligned(zoomed(input));
      const { vhost, queue } = parseQueueId(ctx.params?.queue ?? '', ctx.params?.vhost);
      if (!queue) return [];
      const params = { ...ctx.params, vhost, queue };
      const [d, body] = await Promise.all([
        rabbitData(ctx, reasonsOf),
        queuePage({ ...input, params }),
      ]);
      const mine = causesOf(d).filter((c) => c.id === `queue:${queueId({ vhost, queue })}`);
      return [...(mine.length ? [causesPanel(mine)] : []), ...body];
    },
    client: (input: PageContext) => clientDrawer(aligned(zoomed(input)), P),
    /** A node: its limits, its memory against the watermark, the connections it opened. */
    node: async (input: PageContext): Promise<Panel[]> => {
      const ctx = aligned(zoomed(input));
      const node = ctx.params?.node ?? '';
      const panels = await nodesTab(ctx);
      return panels.map((p) => {
        if (p.kind === 'nodes') return { ...p, items: p.items.filter((i) => i.name === node) };
        if (p.kind === 'line' && p.id === 'memory')
          return { ...p, series: p.series.filter((x) => !x.name || x.name === node) };
        return p;
      });
    },
  };
}
