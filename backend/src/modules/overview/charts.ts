// SPDX-License-Identifier: AGPL-3.0-only
// The one chart of a problem (ADR-334): the card's, and the same data small in its row. Four
// kinds, chosen by what the problem is about:
//   line      a number: its rule's metric, with the value past which it is a problem
//   strip     something that runs or stops: green while it does, orange while not
//   runs      a scheduled job: its last runs, one block each
//   validity  a certificate: its whole life, and what is left
// It reads the alert's own chart queries (alerts/rule-charts.ts), so the card and the alert's
// page never show two different things. A problem is named by its item id, which says all a
// chart needs; one with nothing to draw has null, never an empty chart.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { OrgQueriesBusy } from '../../lib/org-queries.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { extraQueries, INTEGRATION_KEYS, queriesFor, subjectOf, unitOf } from '../anomaly/keys.js';
import type { Condition } from '../alerts/defaults.js';
import type { RuleSnapshot } from '../alerts/engine.js';
import {
  bandRows,
  chartCtx,
  containerStrip,
  lastWindow,
  objectScope,
  podStrips,
  processStrip,
  ruleChart,
  unitStrip,
  type BandRow,
  type ChartLine,
  type ChartTarget,
  type Ctx,
} from '../alerts/rule-charts.js';
import { defaultRuleOf } from '../alerts/rules.js';
import { serviceChartScope } from '../alerts/threshold.js';
import { rangeNear } from '../causes/story.js';
import { RECENT_RUNS } from '../certs-jobs/service.js';
import { alertDefaultByKey } from '../integrations/alert-defaults.js';
import { exprFor } from '../own-metrics/expr.js';
import { exprMetric, listMetrics } from '../own-metrics/read.js';
import { escapeLabelValue, selector } from '../query/catalog.js';
import { BREAK_IN_RULE } from '../security/alerts.js';
import { UPTIME_SERIES, usualOfMonitor } from '../uptime/engine.js';
import { slowAbove } from '../uptime/state.js';

export interface LineChart {
  kind: 'line';
  from: number;
  to: number;
  /** The catalog metric, or an own metric's name; null for a panel without one. */
  metric: string | null;
  unit: string | null;
  points: [number, number | null][];
  /** Past this value it is a problem; null when no one value says so. */
  bad: { op: '>' | '<'; value: number } | null;
  /** The rule's threshold, for the dashed line; null when it is 0 or not a rule's. */
  limit: number | null;
}
/** What a strip's two colours mean: running or stopped, up or down, … */
export type StripWords =
  | 'running'
  | 'up'
  | 'ready'
  | 'healthy'
  | 'reporting'
  | 'reachable'
  | 'node_ready'
  | 'pressure'
  | 'writable';
export interface StripChart {
  kind: 'strip';
  from: number;
  to: number;
  words: StripWords;
  segments: { from: number; to: number; on: boolean }[];
  /** Restarts and kills in the window: a crash of a few seconds is one of these. */
  crashes: number[];
}
export interface RunsChart {
  kind: 'runs';
  runs: { at: number | null; result: 'worked' | 'failed' | 'missed' | 'running' }[];
}
export interface ValidityChart {
  kind: 'validity';
  from: number;
  to: number;
  now: number;
}
export type ProblemChart = LineChart | StripChart | RunsChart | ValidityChart;

/** Problems asked for in one call: more than a page shows of one cluster. */
export const CHART_IDS_MAX = 60;
export const HOUR_S = 3600;
export const DAY_S = 86_400;
/** At most this many points in a line: twice what the card's width shows. */
const LINE_POINTS = 240;

/** Rules whose object runs or stops: the strip, by what reads it. */
type StripReader = (c: Ctx, t: ChartTarget) => Promise<{ rows: BandRow[] }>;
const STRIPS: Record<string, StripReader> = {
  'k8s.pod.crashloop': podStrips,
  'k8s.container.oomkilled': podStrips,
  'k8s.pod.pending': podStrips,
  'k8s.pod.imagepull': podStrips,
  'docker.container.restarts': (c, t) =>
    t.clusterKind === 'kubernetes' ? podStrips(c, t) : containerStrip(c, t),
  'server.unit.failed': unitStrip,
  'server.unit.crashloop': unitStrip,
  'server.unit.oom': unitStrip,
  'server.process.crashloop': processStrip,
  'server.process.oom': processStrip,
  'server.process.gone': processStrip,
};
/** The other rules on a state: each reads its own series (chartOf). */
const OTHER_STRIPS = new Set([
  'docker.container.unhealthy',
  'k8s.node.notready',
  'k8s.node.pressure',
  'k8s.deployment.unavailable',
  'agent.not_reporting',
  'node.disk.readonly',
  'watchlog.ingest.failing',
  'uptime.down',
  'unreachable',
]);

/**
 * The kind of chart a rule's problems get, by its key (a service rule by its default key), or
 * null: a question draws nothing. A rule with no entry here watches a number: a line, when it
 * has a metric.
 */
export function chartKind(key: string | null, hasMetric: boolean): ProblemChart['kind'] | null {
  if (key) {
    if (key.startsWith('egress.') || key === 'node.clock.wrong' || key === BREAK_IN_RULE)
      return null;
    if (key.startsWith('job.')) return 'runs';
    if (key.startsWith('cert.') || /(\.cert|certificate)_expiring$/.test(key)) return 'validity';
    if (key in STRIPS || OTHER_STRIPS.has(key)) return 'strip';
    if (key === 'anomaly.unusual' || key === 'uptime.slow') return 'line';
  }
  return hasMetric ? 'line' : null;
}

/** An application's finding, as the service rule that watches the same number. */
export const FINDING_RULE: Record<string, string> = {
  unreachable: 'unreachable',
  login_failed: 'unreachable',
  memory_near_max: 'redis_memory_high',
  evicting: 'redis_evicting',
  replica_down: 'redis_replica_down',
  save_failed: 'redis_save_failed',
  clients_blocked: 'redis_blocked_clients',
  main_thread_saturated: 'redis_main_thread_busy',
  client_buffer_near_limit: 'redis_client_buffer',
  no_primary: 'mongodb_no_primary',
  cache_pressure: 'mongodb_app_eviction',
  oplog_window_short: 'mongodb_oplog_window',
  under_replicated: 'kafka_under_replicated',
  offline_partitions: 'kafka_offline_partitions',
  broker_down: 'kafka_broker_down',
  group_lag_growing: 'kafka_group_lag_growing',
  no_server_up: 'traefik_no_server_up',
  phpfpm_busy: 'phpfpm_busy',
  phpfpm_queue: 'phpfpm_listen_queue',
  phpfpm_max_children: 'phpfpm_max_children_reached',
  unacked_high: 'rabbitmq_unacked_high',
  queue_no_consumers: 'rabbitmq_queue_unconsumed',
};

/** What a chart is drawn from: an alert, or an object no alert speaks for. */
interface Subject extends ChartTarget {
  clusterId: string | null;
  /** Service rules and findings: the default key behind the metric. */
  defaultKey: string | null;
  own: boolean;
  monitorId: string | null;
  ruleScope: unknown;
  /** A solved alert's own window; null while it is open. */
  solved: { started: number; ended: number } | null;
}

const sec = (d: Date | string) => Math.floor(new Date(d).getTime() / 1000);

/**
 * The window (ADR-334): the last hour for a problem that began in it, else the last 24 hours. A
 * solved one keeps the hour or the day it is in; one solved before that, the day around it.
 */
export function problemWindow(
  now: number,
  recent: boolean,
  solved: { started: number; ended: number } | null,
): { from: number; to: number } {
  if (!solved) return { from: now - (recent ? HOUR_S : DAY_S), to: now };
  if (now - solved.started < HOUR_S) return { from: now - HOUR_S, to: now };
  if (now - solved.ended < DAY_S - HOUR_S) return { from: now - DAY_S, to: now };
  const to = Math.min(now, solved.ended + HOUR_S);
  return { from: to - DAY_S, to };
}

/** Reads the item id: `alert:<id>`, or `object:<Kind>:<where>/<name>` (problems.ts, findings.ts). */
export function parseItemId(
  id: string,
): { alert: string } | { kind: string; where: string; name: string } | null {
  const alert = /^alert:([0-9a-f-]{36})$/.exec(id);
  if (alert) return { alert: alert[1]! };
  const object = /^object:([A-Za-z]+):(?:([^/]*)\/)?(.+)$/s.exec(id);
  return object ? { kind: object[1]!, where: object[2] ?? '', name: object[3]! } : null;
}

async function alertSubject(db: Database, orgId: string, id: string): Promise<Subject | null> {
  const row = await db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .leftJoin('clusters as c', 'c.id', 's.cluster_id')
    .select([
      's.cluster_id',
      's.labels',
      's.details',
      's.started_at',
      's.resolved_at',
      's.rule_snapshot',
      'r.rule_key',
      'r.default_key',
      'r.type',
      'r.metric',
      'r.condition',
      'r.scope',
      'r.severity',
      'c.kind',
    ])
    .where('s.id', '=', id)
    .where('s.org_id', '=', orgId)
    .executeTakeFirst();
  if (!row) return null;
  const kind = row.kind === 'server' ? 'server' : 'kubernetes';
  const snap = row.rule_snapshot as RuleSnapshot | null;
  const def = defaultRuleOf(row.rule_key);
  const condition = (snap ? snap.condition : row.condition) as Condition | null;
  const labels = row.labels as Record<string, string>;
  return {
    clusterId: row.cluster_id,
    clusterKind: kind,
    ruleKey: row.rule_key,
    defaultKey: row.default_key,
    own: (row.details as { own?: boolean }).own === true,
    metric: def ? (def.metrics?.[kind] ?? null) : (snap?.metric ?? row.metric),
    labels,
    details: row.details as Record<string, unknown>,
    condition:
      condition && typeof condition === 'object' && 'value' in condition ? condition : null,
    severity: row.severity,
    monitorId: labels.monitor_id ?? null,
    ruleScope: row.scope,
    solved: row.resolved_at ? { started: sec(row.started_at), ended: sec(row.resolved_at) } : null,
  };
}

/** An object's chart target: the rule that would speak for it, and its labels. */
function objectSubject(
  o: { kind: string; where: string; name: string },
  cluster: { id: string; kind: 'kubernetes' | 'server' } | null,
  finding: string | null,
): Subject | null {
  const base = {
    clusterId: cluster?.id ?? null,
    clusterKind: cluster?.kind ?? ('server' as const),
    severity: 'warning',
    details: {},
    condition: null,
    metric: null,
    defaultKey: null,
    own: false,
    monitorId: null,
    ruleScope: null,
    solved: null,
  };
  const of = (ruleKey: string, labels: Record<string, string>, details = {}): Subject => {
    const def = defaultRuleOf(ruleKey);
    return {
      ...base,
      ruleKey,
      labels,
      details,
      metric: def?.metrics?.[base.clusterKind] ?? null,
      condition: def?.condition ?? null,
    };
  };
  switch (o.kind) {
    case 'Pod':
      return of('k8s.pod.crashloop', { namespace: o.where, workload: o.name });
    case 'Container':
      return of('docker.container.restarts', { node: o.where, container: o.name });
    case 'Node':
      return of('k8s.node.notready', { node: o.name });
    case 'PersistentVolumeClaim':
      return of('k8s.pvc.usage', { namespace: o.where, pvc: o.name });
    case 'Certificate':
      return of('cert.expiring', { node: o.where }, { certId: o.name });
    case 'Job':
      return of('job.failed', { node: o.where }, { jobId: o.name });
    case 'Monitor':
      return { ...of('uptime.down', { monitor_id: o.name }), monitorId: o.name };
    case 'Application': {
      const key = finding ? FINDING_RULE[finding] : undefined;
      const def = key ? alertDefaultByKey(key) : undefined;
      if (!def) return null;
      return {
        ...base,
        ruleKey: null,
        defaultKey: def.key,
        metric: def.metric,
        condition: def.condition,
        labels: { service: o.name },
      };
    }
    default:
      return null;
  }
}

/** The charts of these items, by id; null for one with nothing to draw. */
export async function problemCharts(input: {
  db: Database;
  victoria?: VictoriaQueryClient;
  orgId: string;
  cluster: { id: string; kind: 'kubernetes' | 'server' } | null;
  /** Item ids, an application's with its finding (`object:Application:<id>@evicting`). */
  ids: string[];
  /** Those that began within the last hour: the last hour, not the last day. */
  recent: ReadonlySet<string>;
  now: number;
  warn: (err: Error) => void;
}): Promise<Record<string, ProblemChart | null>> {
  const out: Record<string, ProblemChart | null> = {};
  const queue = [...new Set(input.ids)];
  const one = async (asked: string): Promise<ProblemChart | null> => {
    const [id, finding] = asked.split('@') as [string, string | undefined];
    const parsed = parseItemId(id);
    if (!parsed) return null;
    const s =
      'alert' in parsed
        ? await alertSubject(input.db, input.orgId, parsed.alert)
        : objectSubject(parsed, input.cluster, finding ?? null);
    if (!s) return null;
    // A cluster's items only: the caller was checked against that one.
    if (s.clusterId && s.clusterId !== input.cluster?.id) return null;
    return chartOf(
      input,
      s,
      problemWindow(Math.floor(input.now / 1000), input.recent.has(asked), s.solved),
    );
  };
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        out[id] = await one(id).catch((err: Error) => {
          if (err instanceof OrgQueriesBusy) throw err; // the org's cap: 429
          input.warn(err);
          return null;
        });
      }
    }),
  );
  return out;
}

async function chartOf(
  input: Parameters<typeof problemCharts>[0],
  s: Subject,
  w: { from: number; to: number },
): Promise<ProblemChart | null> {
  const { db, victoria } = input;
  const key = s.ruleKey ?? s.defaultKey ?? '';
  const kind = chartKind(key, s.metric !== null || s.own);
  if (!kind) return null;
  if (kind === 'runs') return s.clusterId ? runsChart(db, s) : null;
  if (kind === 'validity') return validityChart(db, s, Math.floor(input.now / 1000));
  if (!victoria) return null;
  if (s.monitorId) return monitorChart(input, victoria, s, w);
  if (!s.clusterId) return null;
  const c = chartCtx({ victoria, clusterId: s.clusterId, ...w });
  const strip = STRIPS[key];
  if (strip) return stripFrom(w, 'running', (await strip(c, s)).rows, c.step);
  switch (key) {
    case 'docker.container.unhealthy':
      return healthStrip(c, s, w);
    case 'k8s.node.notready':
    case 'k8s.node.pressure':
      return nodeStrip(c, s, w);
    case 'k8s.deployment.unavailable': {
      const panel = (await ruleChart({ victoria, clusterId: s.clusterId, ...w }, s)).panels[0];
      const of = (name: string) => panel?.lines.find((l) => l.name === name)?.points ?? [];
      const desired = new Map(of('desired'));
      return stripOfValues(
        w,
        'ready',
        of('ready').map(([t, v]) => {
          const want = desired.get(t) ?? null;
          return [t, v === null || want === null ? null : v >= want ? 1 : 0];
        }),
        c.step,
      );
    }
    case 'agent.not_reporting':
    case 'watchlog.ingest.failing': {
      const panel = (await ruleChart({ victoria, clusterId: s.clusterId, ...w }, s)).panels[0];
      const step = Math.max(60, c.step);
      // Silence is the absence of samples: a step without one is "not reporting".
      const at = new Map<number, number>();
      for (const l of panel?.lines ?? [])
        for (const [t, v] of l.points) at.set(t, Math.max(at.get(t) ?? 0, v ?? 0));
      return stripOfValues(w, 'reporting', [...at], step);
    }
    case 'anomaly.unusual':
      return anomalyLine(db, c, s, w);
    default:
  }
  if (s.own) return ownLine(db, c, s, w);
  if (!s.metric) return null;
  const scope = await serviceChartScope(db, s.clusterId, s.metric, s.labels, s.ruleScope);
  const panel = (await ruleChart({ victoria, clusterId: s.clusterId, ...w }, { ...s, scope }))
    .panels[0];
  if (!panel || panel.kind !== 'line') return null;
  const cond = s.condition;
  const line = worst(panel.lines, cond?.op ?? '>');
  if (!line) return null;
  if (key === 'unreachable')
    return stripOfValues(
      w,
      'reachable',
      line.points.map(([t, v]) => [t, v === null ? null : v >= 1 ? 1 : 0]),
      c.step,
    );
  // 1 while it is, 0.5 once it has been for an hour (the catalog): read-only either way.
  if (key === 'node.disk.readonly')
    return stripOfValues(
      w,
      'writable',
      line.points.map(([t, v]) => [t, v === null ? null : v < 0.4 ? 1 : 0]),
      c.step,
    );
  return lineFrom(w, line.points, {
    metric: panel.metric,
    unit: panel.unit,
    bad: cond ? { op: cond.op, value: cond.value } : null,
    limit: cond && cond.value > 0 ? cond.value : null,
  });
}

// ------------------------------------------------------------------------------------ lines

/** Of several series, the one the problem is about: the highest now, or the lowest. */
function worst(lines: ChartLine[], op: '>' | '<'): ChartLine | undefined {
  const last = (l: ChartLine) => {
    for (let i = l.points.length - 1; i >= 0; i--)
      if (l.points[i]![1] !== null) return l.points[i]![1]!;
    return op === '>' ? -Infinity : Infinity;
  };
  return [...lines].sort((a, b) => (op === '>' ? last(b) - last(a) : last(a) - last(b)))[0];
}

/** A line of at most LINE_POINTS points; a cut bucket keeps its worst value, never its mean. */
export function thin(
  points: [number, number | null][],
  op: '>' | '<',
  max = LINE_POINTS,
): [number, number | null][] {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const out: [number, number | null][] = [];
  for (let i = 0; i < points.length; i += size) {
    const bucket = points.slice(i, i + size);
    const values = bucket.map(([, v]) => v).filter((v): v is number => v !== null);
    out.push([
      bucket.at(-1)![0],
      values.length ? (op === '>' ? Math.max(...values) : Math.min(...values)) : null,
    ]);
  }
  return out;
}

function lineFrom(
  w: { from: number; to: number },
  points: [number, number | null][],
  over: Pick<LineChart, 'metric' | 'unit' | 'bad' | 'limit'>,
): LineChart | null {
  if (points.filter(([, v]) => v !== null).length < 2) return null;
  return { kind: 'line', ...w, points: thin(points, over.bad?.op ?? '>'), ...over };
}

/** "Unusual for this hour": the series it scored, past the edge of its usual range. */
async function anomalyLine(db: Database, c: Ctx, s: Subject, w: { from: number; to: number }) {
  const key = typeof s.details.key === 'string' ? s.details.key : '';
  const q = [
    ...queriesFor(s.clusterKind, Object.keys(INTEGRATION_KEYS)),
    ...(await extraQueries(db, s.clusterId!)),
  ].find((x) => x.key === key);
  const period = typeof s.details.period === 'string' ? s.details.period : null;
  if (!q || !period) return null;
  const row = await db
    .selectFrom('anomaly_periods')
    .select('subject')
    .where('id', '=', period)
    .where('cluster_id', '=', s.clusterId!)
    .executeTakeFirst();
  if (!row) return null;
  const same = JSON.stringify(sorted(row.subject as Record<string, string>));
  const series = (await c.range(q.expr)).find(
    (x) => JSON.stringify(sorted(subjectOf(x.labels))) === same,
  );
  if (!series) return null;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const value = num(s.details.value);
  const usual = {
    usualLow: num(s.details.usualLow) ?? 0,
    usualHigh: num(s.details.usualHigh) ?? 0,
    busyLow: num(s.details.busyLow),
    busyHigh: num(s.details.busyHigh),
  };
  const near = value === null ? usual : rangeNear(usual, value);
  const low = num(s.details.usualLow) === null ? null : near.usualLow;
  const high = num(s.details.usualHigh) === null ? null : near.usualHigh;
  const below = value != null && low != null && value < low;
  const edge = below ? low : high;
  return lineFrom(w, series.points, {
    metric: key,
    unit: unitOf(key),
    bad: edge == null ? null : { op: below ? '<' : '>', value: edge },
    limit: null,
  });
}
const sorted = (o: Record<string, string>) =>
  Object.entries(o).sort(([a], [b]) => a.localeCompare(b));

/** A rule on one of the user's own metrics: the metric's line for the alert's owner. */
async function ownLine(db: Database, c: Ctx, s: Subject, w: { from: number; to: number }) {
  const is = s.details.is;
  const m = (await listMetrics(db, s.clusterId!)).find((x) => x.name === s.details.metric);
  if (!m || (is !== 'above' && is !== 'below' && is !== 'unusual')) return null;
  const owned = is !== 'unusual';
  const rows = await c.range(exprFor(exprMetric(m), { step: c.step, perOwner: owned }));
  const row = owned
    ? rows.find(
        (x) =>
          (x.labels.wl_workload ?? '') === (s.labels.workload ?? '') &&
          (x.labels.wl_server ?? '') === (s.labels.workload ? '' : (s.labels.node ?? '')),
      )
    : rows[0];
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const threshold = num(s.details.threshold);
  const below =
    is === 'below' || (is === 'unusual' && num(s.details.value)! < num(s.details.usualLow)!);
  const edge = owned ? threshold : num(below ? s.details.usualLow : s.details.usualHigh);
  return lineFrom(w, row?.points ?? [], {
    metric: m.name,
    unit: typeof s.details.unit === 'string' ? s.details.unit : null,
    bad: edge === null ? null : { op: below ? '<' : '>', value: edge },
    limit: owned && threshold ? threshold : null,
  });
}

// ----------------------------------------------------------------------------------- strips

/** Values as a strip: above zero is on; a step without a value is a gap. */
function stripOfValues(
  w: { from: number; to: number },
  words: StripWords,
  points: [number, number | null][],
  step: number,
): StripChart | null {
  const segments: StripChart['segments'] = [];
  for (const [t, v] of [...points].sort((a, b) => a[0] - b[0])) {
    if (v === null) continue;
    push(segments, { from: t, to: t + step, on: v > 0 }, step);
  }
  return strip(w, words, segments, []);
}

function push(list: StripChart['segments'], s: StripChart['segments'][number], step: number) {
  const last = list.at(-1);
  if (last && last.on === s.on && s.from - last.to <= step) last.to = s.to;
  else list.push(s);
}

/** An alert's state strip in two colours: what isn't running (failed, starting, stopped) is off. */
function stripFrom(
  w: { from: number; to: number },
  words: StripWords,
  rows: BandRow[],
  step: number,
): StripChart | null {
  // Several pods: one bar, off wherever any of them is off (the problem is that one is).
  const at = new Map<number, boolean>();
  for (const r of rows)
    for (const s of r.segments)
      for (let t = s.from; t < s.to; t += step)
        at.set(t, (at.get(t) ?? true) && (s.state === 'running' || s.tone === 'ok'));
  const segments: StripChart['segments'] = [];
  for (const [t, on] of [...at].sort((a, b) => a[0] - b[0]))
    push(segments, { from: t, to: t + step, on }, step);
  const crashes = [...new Set(rows.flatMap((r) => r.ticks ?? []))].sort((a, b) => a - b);
  return strip(w, words, segments, crashes);
}

function strip(
  w: { from: number; to: number },
  words: StripWords,
  segments: StripChart['segments'],
  crashes: number[],
): StripChart | null {
  const inside = segments
    .map((s) => ({ ...s, from: Math.max(w.from, s.from), to: Math.min(w.to, s.to) }))
    .filter((s) => s.to > s.from);
  if (!inside.length) return null;
  return {
    kind: 'strip',
    ...w,
    words,
    segments: inside,
    crashes: crashes.filter((t) => t >= w.from && t <= w.to),
  };
}

async function healthStrip(c: Ctx, s: Subject, w: { from: number; to: number }) {
  const rows = bandRows(
    await c.range(
      `max by (status) (tlast_over_time(watchlog_container_health${selector(objectScope(s))}[${lastWindow(c)}]))`,
    ),
    () => 'health',
    (l) => l.status ?? 'unknown',
    (_r, st) => (st === 'unhealthy' ? 'critical' : 'ok'),
    c.step,
  );
  return stripFrom(w, 'healthy', rows, c.step);
}

async function nodeStrip(c: Ctx, s: Subject, w: { from: number; to: number }) {
  const pressure = s.ruleKey === 'k8s.node.pressure';
  const condition = pressure ? (s.labels.condition ?? 'MemoryPressure') : 'Ready';
  const rows = bandRows(
    await c.range(
      `max by (status) (tlast_over_time(watchlog_kube_node_condition${selector(
        { node: s.labels.node ?? '' },
        `condition="${escapeLabelValue(condition)}"`,
      )}[${lastWindow(c)}]))`,
    ),
    () => condition,
    (l) => l.status ?? '',
    (_r, st) => ((st === 'true') !== pressure ? 'ok' : 'critical'),
    c.step,
  );
  return stripFrom(w, pressure ? 'pressure' : 'node_ready', rows, c.step);
}

/** A down monitor's checks as a strip; a slow one's response times as a line. */
async function monitorChart(
  { db, orgId, now }: { db: Database; orgId: string; now: number },
  victoria: VictoriaQueryClient,
  s: Subject,
  w: { from: number; to: number },
): Promise<ProblemChart | null> {
  const m = await db
    .selectFrom('uptime_monitors')
    .select(['id', 'interval_s'])
    .where('org_id', '=', orgId)
    .where(sql<string>`id::text`, '=', s.monitorId!)
    .executeTakeFirst();
  if (!m) return null;
  const step = Math.max(m.interval_s, Math.ceil((w.to - w.from) / LINE_POINTS / 60) * 60);
  const slow = s.ruleKey === 'uptime.slow';
  const sel = `{monitor_id="${m.id}"}`;
  const expr = slow
    ? `max_over_time(${UPTIME_SERIES.response}${sel}[${step}s])`
    : `min_over_time(${UPTIME_SERIES.up}${sel}[${step}s])`;
  const series = await victoria.queryRange(authorisedScope(orgId), expr, w.from, w.to, step);
  // Each point is the end of its bucket.
  const points = series[0]?.points ?? [];
  if (!slow)
    return stripOfValues(
      w,
      'up',
      points.map(([t, v]) => [t - step, v]),
      step,
    );
  const usual = slowAbove(await usualOfMonitor(db, m.id, now));
  return lineFrom(w, points, {
    metric: 'uptime.response',
    unit: 'milliseconds',
    bad: usual === null ? null : { op: '>', value: usual },
    limit: null,
  });
}

// ------------------------------------------------------------------------- runs and validity

async function runsChart(db: Database, s: Subject): Promise<RunsChart | null> {
  const jobId = typeof s.details.jobId === 'string' ? s.details.jobId : '';
  const node = s.clusterKind === 'kubernetes' ? '' : (s.labels.node ?? '');
  const job = await db
    .selectFrom('scheduled_jobs')
    .select(['state', 'missed_runs'])
    .where('cluster_id', '=', s.clusterId!)
    .where('node', '=', node)
    .where('job_id', '=', jobId)
    .executeTakeFirst();
  if (!job) return null;
  const rows = await db
    .selectFrom('job_runs')
    .select(['started_at', 'result'])
    .where('cluster_id', '=', s.clusterId!)
    .where('node', '=', node)
    .where('job_id', '=', jobId)
    .orderBy('started_at', 'desc')
    .limit(RECENT_RUNS)
    .execute();
  const RESULT = { success: 'worked', failed: 'failed', running: 'running' } as const;
  const runs: RunsChart['runs'] = rows.reverse().flatMap((r) => {
    const result = RESULT[r.result as keyof typeof RESULT];
    return result ? [{ at: sec(r.started_at), result }] : [];
  });
  // The runs that never started have no row: the job counts them since its last run.
  const missed = job.state === 'missed' ? Math.min(job.missed_runs, RECENT_RUNS) : 0;
  for (let i = 0; i < missed; i++) runs.push({ at: null, result: 'missed' });
  return runs.length ? { kind: 'runs', runs: runs.slice(-RECENT_RUNS) } : null;
}

async function validityChart(db: Database, s: Subject, now: number): Promise<ValidityChart | null> {
  const span = (r: { not_before: Date; not_after: Date } | undefined): ValidityChart | null =>
    r ? { kind: 'validity', from: sec(r.not_before), to: sec(r.not_after), now } : null;
  if (s.monitorId)
    return span(
      await db
        .selectFrom('uptime_certificates')
        .select(['not_before', 'not_after'])
        .where(sql<string>`monitor_id::text`, '=', s.monitorId)
        .where('current', '=', true)
        .orderBy('not_after')
        .executeTakeFirst(),
    );
  if (!s.clusterId) return null;
  const certId = typeof s.details.certId === 'string' ? s.details.certId : null;
  const name = s.labels.tls_host ?? s.labels.cn ?? s.labels.certificate ?? null;
  if (!certId && !name) return null;
  let q = db
    .selectFrom('certificates')
    .select(['not_before', 'not_after'])
    .where('cluster_id', '=', s.clusterId)
    .where('current', '=', true);
  q = certId
    ? q.where('cert_id', '=', certId).where('node', '=', s.labels.node ?? '')
    : q.where(sql<boolean>`${name} = ANY(names)`);
  return span(await q.orderBy('not_after').executeTakeFirst());
}
