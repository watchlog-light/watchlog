// SPDX-License-Identifier: AGPL-3.0-only
// What each rule charts (alert detail page and the rule editor's preview), next to the
// rule catalog (defaults.ts, metric-rules.ts). Metric and custom threshold rules chart
// their own metric with the warning and critical thresholds. State rules have no
// threshold metric, so each has a defined chart:
//
//   crash loop / Docker restarting  state strip (running / failed, restart ticks) + CPU and
//                                   memory (ADR-286)
//   service failed / crash loop,    state strip of the unit or process group (ADR-286)
//   process group crash loop / gone
//   OOMKilled                       memory working set, the limit as the threshold line,
//                                   OOM kills as markers
//   node NotReady / pressure        node condition timeline + CPU and memory
//   Pending / ImagePull             phase timeline of the affected pods
//   Deployment unavailable          desired vs ready replicas (two step lines)
//   Docker unhealthy                health check results (✓/✕ strip) + CPU and memory
//   agent / cluster not reporting   samples received per minute, the silent gap marked
//   egress (ADR-187)                connections per minute from the source to the
//                                   destination and port; bytes sent for a large upload
//
// Every query is scoped to the alert's object (node, pod, workload, container), one
// series per object, at most MAX_SERIES with the rest counted.
import { authorisedScope, type QuerySeries, type VictoriaQueryClient } from '../../lib/victoria.js';
import {
  buildQuery,
  chooseStep,
  escapeLabelValue,
  metricUnit,
  selector,
  type MetricKey,
  type QueryScope,
  type Unit,
} from '../query/catalog.js';
import type { Condition } from './defaults.js';

export const MAX_SERIES = 10;

export type PanelId =
  | 'metric'
  | 'restarts'
  | 'cpu'
  | 'memory'
  | 'conditions'
  | 'phases'
  | 'replicas'
  | 'health'
  | 'samples'
  | 'connections'
  | 'sent'
  | 'state';
export type Tone = 'ok' | 'warning' | 'critical' | 'neutral';

export interface ChartLine {
  name: string;
  /** [unix seconds, value]; a missing step is null, so gaps stay gaps. */
  points: [number, number | null][];
  /** Drawn as steps (counts, replicas). */
  step?: boolean;
}
export interface ChartThreshold {
  kind: 'warning' | 'critical' | 'limit';
  value: number;
}
export interface BandSegment {
  from: number;
  to: number;
  state: string;
  tone: Tone;
}
export interface BandRow {
  name: string;
  segments: BandSegment[];
  /** A state strip's restarts (unix seconds, one per step with a restart). */
  ticks?: number[];
}
export interface ChartPanel {
  id: PanelId;
  /** `state`: one thin strip per object, running or failed, with its restarts (ADR-286). */
  kind: 'line' | 'bands' | 'state';
  /** The catalog metric of a `metric` panel. */
  metric: string | null;
  unit: Unit | null;
  lines: ChartLine[];
  thresholds: ChartThreshold[];
  rows: BandRow[];
  /** Objects beyond MAX_SERIES ("and N more"). */
  more: number;
}
export interface ChartMark {
  ts: number;
  kind: 'oom' | 'lastData';
}

/** What a chart is about: the alert's rule, object and thresholds. */
export interface ChartTarget {
  ruleKey: string | null;
  /** The catalog metric for this cluster kind (default metric rules and custom rules). */
  metric: string | null;
  clusterKind: 'kubernetes' | 'server';
  labels: Record<string, string>;
  details: Record<string, unknown>;
  condition: Condition | null;
  severity: string;
  /** An application alert's own scope (threshold.ts serviceChartScope), on top of its labels. */
  scope?: QueryScope | null;
}

export interface ChartRange {
  victoria: VictoriaQueryClient;
  clusterId: string;
  from: number;
  to: number;
}

export interface Ctx extends ChartRange {
  step: number;
  range(expr: string, step?: number): Promise<QuerySeries[]>;
}

export interface ChartResult {
  panels: ChartPanel[];
  marks: ChartMark[];
  /** Agent rules: from the last data until it came back (or the window's end). */
  silent: { from: number; to: number } | null;
}

// ------------------------------------------------------------------ helpers

/** Labels that say where a series is, in the order a chart names it. */
const NAME_ORDER = ['node', 'host', 'namespace', 'workload', 'pod', 'container'];

/** "watchlog-worker2 · /var": where first, then the rest in the series' order. */
export function seriesName(labels: Record<string, string>, fallback = ''): string {
  const rank = (k: string) => {
    const i = NAME_ORDER.indexOf(k);
    return i < 0 ? NAME_ORDER.length : i;
  };
  return (
    Object.entries(labels)
      .filter(([k]) => k !== '__name__' && k !== 'cluster_id')
      .sort(([a], [b]) => rank(a) - rank(b))
      .map(([, v]) => v)
      .join(' · ') || fallback
  );
}

/** Points on every step of [from, to]; steps without a value become null. */
export function densify(
  points: [number, number | null][],
  from: number,
  to: number,
  step: number,
): [number, number | null][] {
  const at = new Map(points.map(([t, v]) => [Math.round(t), v]));
  const out: [number, number | null][] = [];
  const first = Math.ceil(from / step) * step;
  for (let t = first; t <= to; t += step) out.push([t, at.get(t) ?? null]);
  return out;
}

const peak = (s: QuerySeries) => Math.max(-Infinity, ...s.points.map(([, v]) => v ?? -Infinity));

/** The MAX_SERIES busiest series as lines; the rest are counted. */
function lines(
  c: Ctx,
  series: QuerySeries[],
  opts: { step?: boolean; name?: (l: Record<string, string>) => string } = {},
): { lines: ChartLine[]; more: number } {
  const sorted = [...series].sort((a, b) => peak(b) - peak(a));
  return {
    lines: sorted.slice(0, MAX_SERIES).map((s) => ({
      name: opts.name?.(s.labels) ?? seriesName(s.labels, 'total'),
      points: densify(s.points, c.from, c.to, c.step),
      ...(opts.step ? { step: true } : {}),
    })),
    more: Math.max(0, sorted.length - MAX_SERIES),
  };
}

function linePanel(
  id: PanelId,
  unit: Unit | null,
  l: { lines: ChartLine[]; more: number },
  extra: Partial<ChartPanel> = {},
): ChartPanel {
  return { id, kind: 'line', metric: null, unit, thresholds: [], rows: [], ...l, ...extra };
}

/**
 * Timelines from "one series per state" metrics (pod phase, node condition, health):
 * only the current state has a series, so at each step the state whose last sample is
 * newest wins (the query returns tlast_over_time per state).
 */
export function bandRows(
  series: QuerySeries[],
  row: (l: Record<string, string>) => string,
  state: (l: Record<string, string>) => string,
  tone: (row: string, state: string) => Tone,
  step: number,
  order?: string[],
): BandRow[] {
  const byRow = new Map<string, Map<number, { state: string; at: number }>>();
  for (const s of series) {
    const r = row(s.labels);
    const st = state(s.labels);
    const steps = byRow.get(r) ?? new Map<number, { state: string; at: number }>();
    byRow.set(r, steps);
    for (const [t, v] of s.points) {
      if (v === null) continue;
      const cur = steps.get(t);
      if (!cur || v > cur.at) steps.set(t, { state: st, at: v });
    }
  }
  const rows: BandRow[] = [];
  for (const [name, steps] of byRow) {
    const segments: BandSegment[] = [];
    for (const t of [...steps.keys()].sort((a, b) => a - b)) {
      const st = steps.get(t)!.state;
      const last = segments.at(-1);
      // Contiguous steps of one state are one segment; a missing step breaks it.
      if (last && last.state === st && t - last.to <= step) last.to = t + step;
      else segments.push({ from: t, to: t + step, state: st, tone: tone(name, st) });
    }
    rows.push({ name, segments });
  }
  const rank = (n: string) => (order?.includes(n) ? order.indexOf(n) : (order?.length ?? 0));
  return rows.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** The query scope of an alert's object, from its labels and facts. */
export function objectScope(t: ChartTarget): QueryScope {
  const l = t.labels;
  if (t.clusterKind === 'server') {
    return {
      ...(l.node ? { host: l.node } : {}),
      ...(l.container ? { container: l.container } : {}),
    };
  }
  const s: QueryScope = {};
  if (l.namespace) s.namespace = l.namespace;
  const pods = Array.isArray(t.details.pods)
    ? (t.details.pods as unknown[]).filter((p): p is string => typeof p === 'string')
    : [];
  if (l.workload) {
    s.workload = l.workload;
    if (l.workload_kind) s.workloadKind = l.workload_kind;
    if (pods.length) s.pods = pods;
  } else if (l.pod) {
    s.pod = l.pod;
  }
  if (!l.namespace && l.node) s.node = l.node;
  return s;
}

/** Labels a catalog query cannot scope by, compared on the result (mount, PVC). */
function sameObject(t: ChartTarget, series: Record<string, string>): boolean {
  const l = t.labels;
  // Flow alerts: the same destination (Phase 4).
  for (const k of ['dst_kind', 'dst_namespace', 'dst_workload', 'dst_service', 'dst']) {
    if (l[k] !== undefined && series[k] !== undefined && series[k] !== l[k]) return false;
  }
  if (l.mount !== undefined && series.mount !== undefined && series.mount !== l.mount) return false;
  if (l.pvc !== undefined && series.persistentvolumeclaim !== l.pvc) return false;
  if (
    l.container !== undefined &&
    series.container !== undefined &&
    series.container !== l.container
  )
    return false;
  // An application's alert carries its series' labels: its member, pool or group.
  if (l.service !== undefined)
    for (const [k, v] of Object.entries(l))
      if (!SERVICE_NAMING.has(k) && series[k] !== undefined && series[k] !== v) return false;
  return true;
}
/** Labels that name an application for people, and are no part of which series it is. */
const SERVICE_NAMING = new Set(['service_name', 'service_type']);

export function thresholdsOf(cond: Condition | null, severity: string): ChartThreshold[] {
  if (!cond) return [];
  const out: ChartThreshold[] = [
    {
      kind: severity === 'critical' && cond.critical === undefined ? 'critical' : 'warning',
      value: cond.value,
    },
  ];
  if (cond.critical !== undefined) out.push({ kind: 'critical', value: cond.critical });
  return out;
}

async function catalogPanel(
  c: Ctx,
  id: PanelId,
  key: MetricKey,
  scope: QueryScope,
  opts: { step?: boolean; filter?: (l: Record<string, string>) => boolean } = {},
): Promise<ChartPanel> {
  const { expr, unit } = buildQuery(key, scope, c.step);
  const series = (await c.range(expr)).filter((s) => opts.filter?.(s.labels) ?? true);
  return linePanel(id, unit, lines(c, series, { step: opts.step }));
}

const k8s = (t: ChartTarget) => t.clusterKind === 'kubernetes';

/** CPU and memory of the alert's pods, Docker container or node. */
async function cpuMemory(c: Ctx, t: ChartTarget): Promise<ChartPanel[]> {
  const scope = objectScope(t);
  const l = t.labels;
  let keys: [MetricKey, MetricKey];
  if (!k8s(t)) keys = ['container.cpu.usage', 'container.memory.working_set'];
  else if (!l.namespace && l.node) keys = ['node.cpu.utilization', 'node.memory.utilization'];
  else keys = ['pod.cpu.usage', 'pod.memory.working_set'];
  return Promise.all([
    catalogPanel(c, 'cpu', keys[0], scope),
    catalogPanel(c, 'memory', keys[1], scope),
  ]);
}

/** A panel's limit line: the lowest value its limit series take (the tightest limit). */
function withLimit(panel: ChartPanel, limits: QuerySeries[]): ChartPanel {
  const values = limits.flatMap((s) => s.points.map(([, v]) => v)).filter((v) => v !== null);
  if (values.length) panel.thresholds = [{ kind: 'limit', value: Math.min(...values) }];
  return panel;
}

/**
 * Beside a state strip (ADR-287): the object's CPU and memory, each with its limit line, from
 * the pod's containers, the Docker container, the systemd unit, or the process group (its
 * unit's limits, when it runs in one). The web shows one of them only when the likely cause is
 * about it (memory at its limit, CPU throttling); otherwise the strip stands alone.
 */
async function usageWithLimits(c: Ctx, t: ChartTarget): Promise<ChartPanel[]> {
  const l = t.labels;
  const host: QueryScope = l.node ? { host: l.node } : {};
  type Keys = { cpu: MetricKey; mem: MetricKey; cpuLimit?: MetricKey; memLimit?: MetricKey };
  let keys: Keys;
  let scope: QueryScope;
  let limitScope: QueryScope;
  if (k8s(t)) {
    const container = typeof t.details.container === 'string' ? t.details.container : undefined;
    scope = limitScope = { ...objectScope(t), ...(container ? { container } : {}) };
    keys = {
      cpu: 'pod.container.cpu.usage',
      mem: 'pod.container.memory.working_set',
      cpuLimit: 'pod.container.cpu.limit',
      memLimit: 'pod.container.memory.limit',
    };
  } else if (t.ruleKey?.startsWith('server.unit.')) {
    scope = limitScope = { ...host, unit: l.unit ?? '' };
    keys = {
      cpu: 'unit.cpu.usage',
      mem: 'unit.memory.working_set',
      cpuLimit: 'unit.cpu.limit',
      memLimit: 'unit.memory.limit',
    };
  } else if (t.ruleKey?.startsWith('server.process.')) {
    scope = {
      ...host,
      ...(l.unit !== undefined ? { unit: l.unit } : {}),
      ...(l.group ? { group: l.group } : {}),
    };
    limitScope = { ...host, unit: l.unit ?? '' };
    keys = {
      cpu: 'process.cpu.usage',
      mem: 'process.memory.rss',
      // A process group has no limits of its own; inside a unit, the unit's apply.
      ...(l.unit ? { cpuLimit: 'unit.cpu.limit', memLimit: 'unit.memory.limit' } : {}),
    } as Keys;
  } else {
    scope = limitScope = objectScope(t);
    keys = {
      cpu: 'container.cpu.usage',
      mem: 'container.memory.working_set',
      cpuLimit: 'container.cpu.limit',
      memLimit: 'container.memory.limit',
    };
  }
  const limit = (key?: MetricKey) =>
    key ? c.range(buildQuery(key, limitScope, c.step).expr) : Promise.resolve([]);
  const [cpu, cpuLimit, memory, memLimit] = await Promise.all([
    catalogPanel(c, 'cpu', keys.cpu, scope),
    limit(keys.cpuLimit),
    catalogPanel(c, 'memory', keys.mem, scope),
    limit(keys.memLimit),
  ]);
  return [withLimit(cpu, cpuLimit), withLimit(memory, memLimit)];
}

// ------------------------------------------------------------------ state strips (ADR-286)

/**
 * What a state strip says an object was doing at each step: four words, one colour each.
 * An alert on a state (a failed service, a crash loop, a gone process group) has a 0/1 series
 * that charts as a block; the strip shows the same as running and failed stretches instead.
 */
export type StripState = 'running' | 'failed' | 'starting' | 'stopped';
const STRIP_TONE: Record<StripState, Tone> = {
  running: 'ok',
  failed: 'critical',
  starting: 'warning',
  stopped: 'neutral',
};

/** systemd's ActiveState (and SubState): "activating (auto-restart)" waits after a crash. */
export function unitStripState(state: string, sub = ''): StripState {
  if (state === 'active' || state === 'reloading') return 'running';
  if (state === 'failed') return 'failed';
  if (state === 'activating') return sub === 'auto-restart' ? 'failed' : 'starting';
  if (state === 'deactivating') return 'starting';
  return 'stopped';
}

/** Docker's container state. */
export function containerStripState(state: string): StripState {
  if (state === 'running') return 'running';
  if (state === 'created') return 'starting';
  if (state === 'paused') return 'stopped';
  return 'failed';
}

/** A pod's phase, or its container's waiting reason, which says more when there is one. */
export function podStripState(state: string): StripState {
  if (state === 'Running') return 'running';
  if (state === 'Succeeded') return 'stopped';
  if (state === 'Pending' || state === 'ContainerCreating' || state === 'PodInitializing')
    return 'starting';
  return 'failed';
}

/** The steps with at least one restart (an increase per step of half or more: a whole one). */
export function restartTicks(series: QuerySeries[]): number[] {
  const at = new Set<number>();
  for (const s of series) for (const [t, v] of s.points) if (v !== null && v >= 0.5) at.add(t);
  return [...at].sort((a, b) => a - b);
}

/** A run of 0/1-like values as strip segments: above zero runs, zero is `zero`. */
export function valueSegments(
  points: [number, number | null][],
  step: number,
  zero: StripState = 'failed',
): BandSegment[] {
  const out: BandSegment[] = [];
  for (const [t, v] of [...points].sort((a, b) => a[0] - b[0])) {
    if (v === null) continue;
    const state: StripState = v > 0 ? 'running' : zero;
    const last = out.at(-1);
    // A step without a value is a gap: no data, neither running nor failed.
    if (last && last.state === state && t <= last.to) last.to = t + step;
    else out.push({ from: t, to: t + step, state, tone: STRIP_TONE[state] });
  }
  return out;
}

const statePanel = (rows: BandRow[], more = 0): ChartPanel => ({
  ...linePanel('state', null, { lines: [], more }),
  kind: 'state',
  rows,
});

/** One strip from "one series per state" metrics, the newest state winning at each step. */
function stripRow(
  c: Ctx,
  name: string,
  series: QuerySeries[],
  state: (l: Record<string, string>) => StripState,
  ticks: QuerySeries[],
): BandRow {
  const rows = bandRows(
    series,
    () => name,
    state,
    (_r, st) => STRIP_TONE[st as StripState],
    c.step,
  );
  return { name, segments: rows[0]?.segments ?? [], ticks: restartTicks(ticks) };
}

/** A server's systemd unit: its ActiveState, and its restarts or failed exits per step. */
export async function unitStrip(c: Ctx, t: ChartTarget): Promise<ChartPanel> {
  const unit = t.labels.unit ?? '';
  const scope: QueryScope = { ...(t.labels.node ? { host: t.labels.node } : {}), unit };
  const sel = selector(scope);
  const [states, restarts, exits] = await Promise.all([
    c.range(
      `max by (state, sub) (tlast_over_time(watchlog_service_state${sel}[${lastWindow(c)}]))`,
    ),
    c.range(`sum(increase(watchlog_service_restarts_total${sel}[${c.step}s]))`),
    c.range(
      `sum(increase(watchlog_service_exits_total${selector(scope, 'exit=~"error|signal"')}[${c.step}s]))`,
    ),
  ]);
  const row = stripRow(c, unit, states, (l) => unitStripState(l.state ?? '', l.sub), restarts);
  // A unit that fails without systemd restarting it: its failed exits are the ticks.
  if (!row.ticks?.length) row.ticks = restartTicks(exits);
  return statePanel([row]);
}

/** A server's process group: running while it has a process, and the processes it started. */
export async function processStrip(c: Ctx, t: ChartTarget): Promise<ChartPanel> {
  const l = t.labels;
  const scope: QueryScope = {
    ...(l.node ? { host: l.node } : {}),
    ...(l.unit !== undefined ? { unit: l.unit } : {}),
    ...(l.group ? { group: l.group } : {}),
  };
  const sel = selector(scope);
  const [instances, exits, starts] = await Promise.all([
    c.range(`max(watchlog_process_group_instances${sel})`),
    c.range(
      `sum(increase(watchlog_process_group_exits_total${selector(scope, 'exit=~"error|signal"')}[${c.step}s]))`,
    ),
    c.range(`sum(increase(watchlog_process_group_starts_total${sel}[${c.step}s]))`),
  ]);
  const ticks = restartTicks(exits);
  return statePanel([
    {
      name: l.group ?? l.unit ?? '',
      segments: valueSegments(instances[0]?.points ?? [], c.step),
      ticks: ticks.length ? ticks : restartTicks(starts),
    },
  ]);
}

/** A Docker container: its state, and its restarts per step. */
export async function containerStrip(c: Ctx, t: ChartTarget): Promise<ChartPanel> {
  const scope = objectScope(t);
  const sel = selector(scope);
  const [states, restarts] = await Promise.all([
    c.range(`max by (state) (tlast_over_time(watchlog_container_state${sel}[${lastWindow(c)}]))`),
    c.range(`sum(increase(watchlog_container_restarts_total${sel}[${c.step}s]))`),
  ]);
  const name = t.labels.container ?? '';
  return statePanel([
    stripRow(c, name, states, (l) => containerStripState(l.state ?? ''), restarts),
  ]);
}

/**
 * The alert's pods (its `pods`, else its pod, else the workload's pods with the most restarts):
 * each one's phase or waiting reason, and its restarts per step. Three queries for all of them.
 */
export async function podStrips(c: Ctx, t: ChartTarget): Promise<ChartPanel> {
  const l = t.labels;
  const listed = Array.isArray(t.details.pods)
    ? (t.details.pods as unknown[]).filter((p): p is string => typeof p === 'string')
    : [];
  let pods = listed.length ? listed : l.pod ? [l.pod] : [];
  if (!pods.length) {
    const found = await c.range(buildQuery('pod.restarts', objectScope(t), c.step).expr);
    pods = [...found]
      .sort((a, b) => peak(b) - peak(a))
      .map((x) => x.labels.pod)
      .filter((p): p is string => !!p);
  }
  const shown = pods.slice(0, MAX_SERIES);
  if (!shown.length) return statePanel([]);
  const sel = selector({ ...(l.namespace ? { namespace: l.namespace } : {}), pods: shown });
  const w = lastWindow(c);
  const [phases, waiting, restarts] = await Promise.all([
    c.range(`max by (pod, phase) (tlast_over_time(watchlog_kube_pod_status_phase${sel}[${w}]))`),
    c.range(
      `max by (pod, reason) (tlast_over_time(watchlog_kube_pod_container_status_waiting_reason${sel}[${w}]))`,
    ),
    c.range(
      `sum by (pod) (increase(watchlog_kube_pod_container_restarts_total${sel}[${c.step}s]))`,
    ),
  ]);
  // A waiting reason (CrashLoopBackOff) says more than "Running": it wins where it has a sample.
  const lift = waiting.map((s) => ({
    labels: { pod: s.labels.pod ?? '', phase: s.labels.reason ?? '' },
    points: s.points.map(([ts, v]) => [ts, v === null ? null : v + 1e9] as [number, number | null]),
  }));
  const of = (pod: string) => (x: QuerySeries) => x.labels.pod === pod;
  const rows = shown.map((pod) =>
    stripRow(
      c,
      pod,
      [...phases.filter(of(pod)), ...lift.filter(of(pod))],
      (x) => podStripState(x.phase ?? ''),
      restarts.filter(of(pod)),
    ),
  );
  return statePanel(rows, Math.max(0, pods.length - MAX_SERIES));
}

// ------------------------------------------------------------------ definitions

type Definition = (
  c: Ctx,
  t: ChartTarget,
) => Promise<Omit<ChartResult, 'silent'> & { silent?: ChartResult['silent'] }>;

const PHASE_TONE: Record<string, Tone> = {
  Running: 'ok',
  Succeeded: 'ok',
  Pending: 'warning',
  ContainerCreating: 'warning',
  PodInitializing: 'warning',
};
const phaseTone = (_row: string, state: string): Tone => PHASE_TONE[state] ?? 'critical';

/** Window of tlast_over_time: at least a minute, so a 15 s scrape is never missed. */
export const lastWindow = (c: Ctx) => `${Math.max(60, c.step)}s`;

/** The last heartbeat of a silent agent, also from summaries written before lastSeen. */
export function lastSeenOf(details: Record<string, unknown>): number | null {
  const raw =
    typeof details.lastSeen === 'string'
      ? details.lastSeen
      : typeof details.summary === 'string'
        ? (/\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(details.summary)?.[0] ?? null)
        : null;
  const t = raw ? Date.parse(raw) : NaN;
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}

/**
 * An alert on a state (ADR-286, ADR-287): the state strip of its pods, container, unit or
 * process group, then CPU and memory with their limits for the web to show when the likely
 * cause is about one of them.
 */
const stripAndUsage =
  (strip: (c: Ctx, t: ChartTarget) => Promise<ChartPanel>): Definition =>
  async (c, t) => {
    const [panel, usage] = await Promise.all([strip(c, t), usageWithLimits(c, t)]);
    return { panels: [panel, ...usage], marks: [] };
  };
const podOrContainerStrip = (c: Ctx, t: ChartTarget) =>
  k8s(t) ? podStrips(c, t) : containerStrip(c, t);

/**
 * An egress alert's chart: the source's connections (or bytes sent) to its destination and port,
 * per minute, summed over nodes, or over a Compose service's containers. Every label value is
 * escaped: destinations come from DNS answers.
 */
async function egressChart(
  c: Ctx,
  t: ChartTarget,
  what: 'connections' | 'sent' | 'through',
): ReturnType<Definition> {
  const l = t.labels;
  const m: string[] = ['dst_kind="external"'];
  const add = (k: string, v: string | undefined) => {
    if (v !== undefined) m.push(`${k}="${escapeLabelValue(v)}"`);
  };
  add('namespace', l.namespace);
  add('workload_kind', l.workload_kind);
  add('workload', l.workload);
  add('compose_project', l.compose_project);
  add('compose_service', l.compose_service);
  add('host', l.compose_service ? undefined : l.node);
  add('container', l.compose_service ? undefined : l.container);
  // One-off containers and Jobs (ADR-368): any run, whatever its random name.
  if (l.image)
    m.push(l.namespace ? 'workload_kind=~"Pod|Job"' : 'container!="", compose_service=""');
  add('dst', l.destination);
  add('dst_port', l.port);
  if (what === 'sent') m.push('dir="sent"');
  const step = Math.max(60, c.step);
  const metric = {
    sent: 'watchlog_flow_bytes_total',
    connections: 'watchlog_flow_connections_total',
    // The completed handshakes: what got through (ADR-370).
    through: 'watchlog_flow_connect_latency_seconds_count',
  }[what];
  const series = await c.range(`sum(increase(${metric}{${m.join(', ')}}[${step}s]))`, step);
  const wide = { ...c, step };
  const panel = linePanel(
    what === 'through' ? 'connections' : what,
    what === 'sent' ? 'bytes' : 'count',
    lines(wide, series, { name: () => `${l.destination ?? ''}${l.port ? `:${l.port}` : ''}` }),
  );
  return { panels: [panel], marks: [] };
}

export const RULE_CHARTS: Record<string, Definition> = {
  'k8s.pod.crashloop': stripAndUsage(podOrContainerStrip),

  'k8s.container.oomkilled': async (c, t) => {
    const container = typeof t.details.container === 'string' ? t.details.container : undefined;
    const scope = { ...objectScope(t), ...(container ? { container } : {}) };
    const sel = selector(scope);
    const [memory, limit, kills] = await Promise.all([
      catalogPanel(c, 'memory', 'pod.container.memory.working_set', scope),
      c.range(buildQuery('pod.container.memory.limit', scope, c.step).expr),
      // A restart while the last termination says OOMKilled is an OOM kill.
      c.range(
        `sum(increase(watchlog_kube_pod_container_restarts_total${sel}[${c.step}s]) > 0 ` +
          `and on (namespace, pod, container) watchlog_kube_pod_container_last_termination_reason${selector(scope, 'reason="OOMKilled"')})`,
      ),
    ]);
    const limits = limit.flatMap((s) => s.points.map(([, v]) => v)).filter((v) => v !== null);
    if (limits.length)
      memory.thresholds = [{ kind: 'limit', value: Math.min(...(limits as number[])) }];
    const marks = (kills[0]?.points ?? [])
      .filter(([, v]) => v !== null && v > 0)
      .map(([ts]) => ({ ts, kind: 'oom' as const }));
    return { panels: [memory], marks };
  },

  'k8s.node.notready': nodeConditions,
  'k8s.node.pressure': nodeConditions,

  'k8s.pod.pending': podPhases,
  'k8s.pod.imagepull': podPhases,

  'k8s.deployment.unavailable': async (c, t) => {
    const l = t.labels;
    const sel = selector(
      { namespace: l.namespace, workload: l.workload },
      'state=~"desired|ready"',
    );
    const series = await c.range(`max by (state) (watchlog_kube_deployment_replicas${sel})`);
    const panel = linePanel(
      'replicas',
      'count',
      lines(c, series, { step: true, name: (s) => s.state ?? '' }),
    );
    // Desired first, then ready, whatever their values.
    panel.lines.sort((a, b) => (a.name === 'desired' ? -1 : b.name === 'desired' ? 1 : 0));
    return { panels: [panel], marks: [] };
  },

  'docker.container.unhealthy': async (c, t) => {
    const scope = objectScope(t);
    const [health, usage] = await Promise.all([
      c.range(
        `max by (status) (tlast_over_time(watchlog_container_health${selector(scope)}[${lastWindow(c)}]))`,
      ),
      cpuMemory(c, t),
    ]);
    const rows = bandRows(
      health,
      () => t.labels.container ?? '',
      (l) => l.status ?? 'unknown',
      (_r, s) => (s === 'healthy' ? 'ok' : s === 'unhealthy' ? 'critical' : 'neutral'),
      c.step,
    );
    return {
      panels: [
        { ...linePanel('health', null, { lines: [], more: 0 }), kind: 'bands', rows },
        ...usage,
      ],
      marks: [],
    };
  },

  'agent.not_reporting': async (c, t) => {
    const l = t.labels;
    // The cluster-agent's own series carry neither node nor host.
    const sel =
      l.agent === 'cluster'
        ? selector({}, 'node=""', 'host=""')
        : l.agent === 'node'
          ? selector({ node: l.node })
          : l.agent === 'docker'
            ? selector({ host: l.node })
            : selector({});
    // Each scrape reports how many series the agent sends: summed over a minute, that
    // is the samples it delivered per minute.
    const step = Math.max(60, c.step);
    const series = await c.range(
      `sum by (node, host) (sum_over_time(watchlog_agent_series${sel}[${step}s])) / ${step / 60}`,
      step,
    );
    const wide = { ...c, step };
    const panel = linePanel(
      'samples',
      'count',
      lines(wide, series, { name: (s) => s.node || s.host || 'cluster-agent' }),
    );
    const seen = lastSeenOf(t.details);
    return {
      panels: [panel],
      marks: seen ? [{ ts: seen, kind: 'lastData' }] : [],
      silent: seen ? { from: seen, to: c.to } : null,
    };
  },

  // A wrong clock (ADR-339) has no series of its own: what arrives from the machine, at the times
  // it gave it.
  'node.clock.wrong': (c, t) =>
    RULE_CHARTS['agent.not_reporting']!(c, {
      ...t,
      labels: { ...t.labels, agent: t.clusterKind === 'kubernetes' ? 'node' : 'docker' },
      details: {},
    }),

  // Ingest failing (ADR-117): what the cluster's agents still deliver, per agent.
  'watchlog.ingest.failing': async (c) => {
    const step = Math.max(60, c.step);
    const series = await c.range(
      `sum by (node, host) (sum_over_time(watchlog_agent_series${selector({})}[${step}s])) / ${step / 60}`,
      step,
    );
    const wide = { ...c, step };
    return {
      panels: [
        linePanel(
          'samples',
          'count',
          lines(wide, series, { name: (s) => s.node || s.host || 'cluster-agent' }),
        ),
      ],
      marks: [],
    };
  },

  'egress.new_destination': (c, t) => egressChart(c, t, 'connections'),
  'egress.raw_ip': (c, t) => egressChart(c, t, 'connections'),
  'egress.large_upload_new': (c, t) => egressChart(c, t, 'sent'),
  'egress.shut_open': (c, t) => egressChart(c, t, 'through'),

  'docker.container.restarts': stripAndUsage(podOrContainerStrip),

  // ADR-286: a unit or a process group that failed, crash-loops or is gone: the strip.
  'server.unit.failed': stripAndUsage(unitStrip),
  'server.unit.crashloop': stripAndUsage(unitStrip),
  'server.process.crashloop': stripAndUsage(processStrip),
  'server.process.gone': stripAndUsage(processStrip),
};

async function nodeConditions(c: Ctx, t: ChartTarget) {
  const node = t.labels.node ?? '';
  const [cond, usage] = await Promise.all([
    c.range(
      `max by (condition, status) (tlast_over_time(watchlog_kube_node_condition${selector({ node })}[${lastWindow(c)}]))`,
    ),
    cpuMemory(c, t),
  ]);
  const rows = bandRows(
    cond,
    (l) => l.condition ?? '',
    (l) => (l.status === 'true' ? 'True' : l.status === 'false' ? 'False' : 'Unknown'),
    (row, state) =>
      state === 'Unknown'
        ? 'neutral'
        : (row === 'Ready') === (state === 'True')
          ? 'ok'
          : 'critical',
    c.step,
    ['Ready', 'MemoryPressure', 'DiskPressure', 'PIDPressure'],
  );
  return {
    panels: [
      { ...linePanel('conditions', null, { lines: [], more: 0 }), kind: 'bands' as const, rows },
      ...usage,
    ],
    marks: [],
  };
}

async function podPhases(c: Ctx, t: ChartTarget) {
  const sel = selector(objectScope(t));
  const w = lastWindow(c);
  const [phases, waiting] = await Promise.all([
    c.range(`max by (pod, phase) (tlast_over_time(watchlog_kube_pod_status_phase${sel}[${w}]))`),
    c.range(
      `max by (pod, reason) (tlast_over_time(watchlog_kube_pod_container_status_waiting_reason${sel}[${w}]))`,
    ),
  ]);
  // A waiting reason (ImagePullBackOff, ContainerCreating) says more than "Pending":
  // it wins at the steps where it has a sample.
  const lift = waiting.map((s) => ({
    labels: { pod: s.labels.pod ?? '', phase: s.labels.reason ?? '' },
    points: s.points.map(([ts, v]) => [ts, v === null ? null : v + 1e9] as [number, number | null]),
  }));
  const rows = bandRows(
    [...phases, ...lift],
    (l) => l.pod ?? '',
    (l) => l.phase ?? '',
    phaseTone,
    c.step,
  );
  const shown = rows.slice(0, MAX_SERIES);
  return {
    panels: [
      {
        ...linePanel('phases', null, { lines: [], more: Math.max(0, rows.length - MAX_SERIES) }),
        kind: 'bands' as const,
        rows: shown,
      },
    ],
    marks: [],
  };
}

/** The rule's own metric, scoped to the alert's object, with its thresholds. */
async function metricPanel(
  c: Ctx,
  t: ChartTarget,
  opts: { step?: boolean } = {},
): Promise<ChartPanel> {
  const key = t.metric as MetricKey;
  const panel = await catalogPanel(
    c,
    'metric',
    key,
    { ...objectScope(t), ...t.scope },
    {
      step: opts.step,
      filter: (l) => sameObject(t, l),
    },
  );
  return {
    ...panel,
    metric: key,
    unit: metricUnit(key),
    thresholds: thresholdsOf(t.condition, t.severity),
  };
}

/** The chart of one alert's object over [from, to]. */
/**
 * The rules whose chart starts with a state strip (ADR-286): while one fires, its window is the
 * last hour, or the picker's range, so the strip shows what the object does now rather than
 * since a start that can be weeks ago.
 */
export const STATE_STRIP_RULES: ReadonlySet<string> = new Set([
  'k8s.pod.crashloop',
  'docker.container.restarts',
  'server.unit.failed',
  'server.unit.crashloop',
  'server.process.crashloop',
  'server.process.gone',
]);

/** The queries of one chart: its window's step, and reads scoped to its cluster. */
export function chartCtx(r: ChartRange): Ctx {
  const step = chooseStep(r.to - r.from);
  return {
    ...r,
    step,
    range: (expr, s = step) =>
      // The cluster of the org's own alert or rule, which the callers read (ADR-174).
      r.victoria.queryRange(authorisedScope(r.clusterId), expr, r.from, r.to, s),
  };
}

export async function ruleChart(r: ChartRange, t: ChartTarget): Promise<ChartResult> {
  const c = chartCtx(r);
  const def = t.ruleKey ? RULE_CHARTS[t.ruleKey] : undefined;
  if (def) {
    const res = await def(c, t);
    return { silent: null, ...res };
  }
  if (t.metric && metricUnit(t.metric)) {
    return { panels: [await metricPanel(c, t)], marks: [], silent: null };
  }
  return { panels: [], marks: [], silent: null };
}
