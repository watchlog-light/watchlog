// SPDX-License-Identifier: AGPL-3.0-only
// Metric default rules (ADR-072): a query catalog expression as an instant query,
// isolated by extra_label=cluster_id, compared with the rule's thresholds.
import { counted } from '@watchlog/cause-words';
import { buildQuery, type MetricKey, type QueryScope } from '../query/catalog.js';
import type { Condition, DefaultRule } from './defaults.js';
import type { ClusterKind, EvalContext, RuleEvaluator } from './engine.js';
import type { Observation, Severity } from './state-machine.js';
import { authorisedScope } from '../../lib/victoria.js';

/** Instant queries use a 60 s step: rates over 2 minutes (rateWindow). */
const STEP_S = 60;

interface MetricSpec {
  /** The catalog key per cluster kind (host equivalents for Docker). */
  metric: Partial<Record<ClusterKind, MetricKey>>;
  /** Fingerprint and labels of one result series; null skips it. */
  scope(
    series: Record<string, string>,
  ): { fingerprint: string; labels: Record<string, string> } | null;
  summary(value: number, labels: Record<string, string>): string;
  /** A usage ratio whose linear trend says when it is full (disk, PVC). */
  trend?: boolean;
}

export function validCondition(c: unknown): c is Condition {
  const v = c as Condition;
  return (
    !!v &&
    (v.op === '>' || v.op === '<') &&
    Number.isFinite(v.value) &&
    (v.critical === undefined || Number.isFinite(v.critical))
  );
}

const crosses = (op: Condition['op'], v: number, t: number) => (op === '>' ? v > t : v < t);

export interface ThresholdHit {
  labels: Record<string, string>;
  value: number;
  severity: Severity;
  /** A usage ratio rising steadily: when it reaches 100 % (only when meaningful). */
  fullInSeconds?: number;
  /** The rise in percentage points per hour, rounded to 0.5. */
  risePerHour?: number;
}

const TREND_MIN_RISE_PER_HOUR = 0.005;
const TREND_MAX_S = 7 * 86_400;

/**
 * "Full in ~6 h" for a usage ratio (alerts redesign item 6): the slope over the last
 * hour, kept only when it rises at least 0.5 points an hour and would reach 100 %
 * within a week. Rounded (hours above 2 h, else 10 min) so the alert is not rewritten
 * every cycle.
 */
export function fullIn(value: number, slopePerSecond: number) {
  const perHour = slopePerSecond * 3600;
  if (!(perHour >= TREND_MIN_RISE_PER_HOUR) || value >= 1) return undefined;
  const s = (1 - value) / slopePerSecond;
  if (s < 600 || s > TREND_MAX_S) return undefined;
  const rounded = s >= 7200 ? Math.round(s / 3600) * 3600 : Math.round(s / 600) * 600;
  return { fullInSeconds: rounded, risePerHour: Math.round(perHour * 200) / 2 };
}

/**
 * Runs a catalog expression with a scope as an instant query and returns the series
 * past the rule's thresholds. Only numbers from the rule reach the query, never text.
 * With a resolve level (`condition.clear`, ADR-270) a series between it and the threshold
 * is kept only when `held` says its alert is firing: a firing alert stays open until its
 * value falls back past the resolve level, and nothing new opens below the threshold.
 */
export async function queryThreshold(
  ctx: EvalContext,
  key: MetricKey,
  scope: QueryScope,
  held?: (labels: Record<string, string>) => boolean,
): Promise<ThresholdHit[]> {
  if (!ctx.victoria) throw new Error('VictoriaMetrics is not configured');
  const cond = ctx.rule.condition;
  if (!validCondition(cond)) throw new Error('invalid condition');
  const { expr } = buildQuery(key, scope, STEP_S);
  const clear = held && Number.isFinite(cond.clear) ? cond.clear : undefined;
  const thresholds = [cond.value, cond.critical ?? cond.value, clear ?? cond.value];
  const bound = cond.op === '>' ? Math.min(...thresholds) : Math.max(...thresholds);
  const series = await ctx.victoria.query(
    // The org's own cluster, read under withOrg by the engine (ADR-174).
    authorisedScope(ctx.cluster.id),
    `(${expr}) ${cond.op} ${Number(bound)}`,
    ctx.now / 1000,
  );
  const out: ThresholdHit[] = [];
  for (const s of series) {
    const v = s.points[0]?.[1];
    if (v === null || v === undefined) continue;
    const critical = cond.critical !== undefined && crosses(cond.op, v, cond.critical);
    if (!critical && !crosses(cond.op, v, cond.value)) {
      if (clear === undefined || !crosses(cond.op, v, clear) || !held!(s.labels)) continue;
    }
    out.push({
      labels: s.labels,
      value: v,
      severity: critical ? 'critical' : (ctx.rule.severity as Severity),
    });
  }
  return out;
}

const labelKey = (l: Record<string, string>) =>
  Object.entries(l)
    .filter(([k]) => k !== '__name__')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');

async function addTrend(ctx: EvalContext, key: MetricKey, hits: ThresholdHit[]) {
  const { expr } = buildQuery(key, {}, STEP_S);
  const slopes = await ctx.victoria!.query(
    authorisedScope(ctx.cluster.id),
    `deriv((${expr})[1h:1m])`,
    ctx.now / 1000,
  );
  const by = new Map(slopes.map((s) => [labelKey(s.labels), s.points[0]?.[1] ?? null]));
  for (const hit of hits) {
    const slope = by.get(labelKey(hit.labels));
    if (slope === null || slope === undefined) continue;
    Object.assign(hit, fullIn(hit.value, slope));
  }
}

export function metricRule(spec: MetricSpec): RuleEvaluator {
  return {
    kinds: Object.keys(spec.metric) as ClusterKind[],
    async evaluate(ctx) {
      const key = spec.metric[ctx.cluster.kind];
      if (!key) return [];
      const out: Observation[] = [];
      // A resolve level holds only alerts that are firing (not pending), as Raw IP's does.
      const condition = ctx.rule.condition as unknown as Condition;
      const firing = Number.isFinite(condition.clear) ? await firingFingerprints(ctx) : null;
      const hits = await queryThreshold(
        ctx,
        key,
        {},
        firing ? (l) => firing.has(spec.scope(l)?.fingerprint ?? '') : undefined,
      );
      if (spec.trend && hits.length) await addTrend(ctx, key, hits);
      for (const hit of hits) {
        const scope = spec.scope(hit.labels);
        if (!scope) continue;
        const cond = ctx.rule.condition as unknown as Condition;
        out.push({
          ...scope,
          severity: hit.severity,
          details: {
            summary: spec.summary(hit.value, scope.labels),
            value: hit.value,
            threshold: cond.value,
            ...(cond.critical !== undefined ? { critical: cond.critical } : {}),
            ...(cond.clear !== undefined ? { clear: cond.clear } : {}),
            forSeconds: ctx.rule.for_seconds,
            ...(hit.fullInSeconds !== undefined
              ? { fullInSeconds: hit.fullInSeconds, risePerHour: hit.risePerHour }
              : {}),
          },
        });
      }
      return out;
    },
  };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The rule's firing alerts in this cluster, by fingerprint (a resolve level holds them). */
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

/** One alert per source and destination of failing connections. */
function flowScope(l: Record<string, string>) {
  const src = l.workload ?? l.container;
  if (!src || !l.dst_kind) return null;
  const labels: Record<string, string> = {};
  for (const k of [
    'namespace',
    'workload_kind',
    'workload',
    'container',
    'dst_kind',
    'dst_namespace',
    'dst_workload_kind',
    'dst_workload',
    'dst_service',
    'dst',
  ]) {
    if (l[k]) labels[k] = l[k]!;
  }
  const dst = l.dst_workload ?? l.dst_service ?? l.dst ?? l.dst_kind;
  // On a server the source is one server's unit, process group or container: the alert names
  // the server (`node`, as every server alert does), next to the edge's own labels, which the
  // service map looks the alert up by.
  if (l.host) labels.node = l.host;
  return {
    fingerprint: `flow:${l.host ? `${l.host}:` : ''}${l.namespace ?? ''}/${src}>${l.dst_kind}:${l.dst_namespace ?? ''}/${dst}`,
    labels,
  };
}

/** Kubernetes node series carry `node`, Docker host series `host`; both become `node`. */
function nodeScope(l: Record<string, string>, ...extra: string[]) {
  const node = l.node ?? l.host;
  if (!node) return null;
  const labels: Record<string, string> = { node };
  for (const k of extra) if (l[k] !== undefined) labels[k] = l[k]!;
  const kind = l.node !== undefined ? 'node' : 'host';
  return { fingerprint: [`${kind}:${node}`, ...extra.map((k) => l[k] ?? '')].join(':'), labels };
}

export const METRIC_RULES: DefaultRule[] = [
  {
    // Phase 4 (ADR-102): eBPF flows; nothing fires without them.
    key: 'network.connections.failed',
    metrics: { kubernetes: 'flow.failed.ratio', server: 'flow.failed.ratio' },
    unit: 'ratio',
    name: 'Service-to-service failed connections',
    severity: 'warning',
    forSeconds: 300,
    condition: { op: '>', value: 0.05 },
    evaluator: metricRule({
      metric: { kubernetes: 'flow.failed.ratio', server: 'flow.failed.ratio' },
      scope: (l) => flowScope(l),
      summary: (v) => `${pct(v)} of connections failed`,
    }),
  },
  {
    key: 'node.cpu.high',
    metrics: { kubernetes: 'node.cpu.utilization', server: 'host.cpu.utilization' },
    unit: 'ratio',
    name: 'Node CPU high',
    severity: 'warning',
    forSeconds: 600,
    condition: { op: '>', value: 0.9 },
    evaluator: metricRule({
      metric: { kubernetes: 'node.cpu.utilization', server: 'host.cpu.utilization' },
      scope: (l) => nodeScope(l),
      summary: (v) => `CPU ${pct(v)}`,
    }),
  },
  {
    key: 'node.disk.usage',
    metrics: { kubernetes: 'node.filesystem.utilization', server: 'host.filesystem.utilization' },
    unit: 'ratio',
    name: 'Node disk usage',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 0.85, critical: 0.95 },
    evaluator: metricRule({
      metric: { kubernetes: 'node.filesystem.utilization', server: 'host.filesystem.utilization' },
      trend: true,
      scope: (l) => nodeScope(l, 'mount'),
      summary: (v, l) => `${l.mount} ${pct(v)} used`,
    }),
  },
  {
    // ADR-339. A disk with room and no inodes left: "no space left on device" all the same.
    key: 'node.inodes.usage',
    metrics: { kubernetes: 'node.filesystem.inodes', server: 'host.filesystem.inodes' },
    unit: 'ratio',
    name: 'Disk almost out of inodes',
    severity: 'warning',
    forSeconds: 300,
    condition: { op: '>', value: 0.9 },
    evaluator: metricRule({
      metric: { kubernetes: 'node.filesystem.inodes', server: 'host.filesystem.inodes' },
      scope: (l) => nodeScope(l, 'mount'),
      summary: (v, l) => `${l.mount} ${pct(v)} of its inodes used`,
    }),
  },
  {
    // ADR-339. It was written to within the hour and is read-only now; firing, it stays open
    // while it is (0.5, below the threshold and above the resolve level).
    key: 'node.disk.readonly',
    metrics: { kubernetes: 'node.filesystem.readonly', server: 'host.filesystem.readonly' },
    unit: 'count',
    name: 'Disk turned read-only',
    severity: 'warning',
    forSeconds: 60,
    condition: { op: '>', value: 0.9, clear: 0.4 },
    evaluator: metricRule({
      metric: { kubernetes: 'node.filesystem.readonly', server: 'host.filesystem.readonly' },
      scope: (l) => nodeScope(l, 'mount'),
      summary: (_v, l) => `${l.mount} is read-only`,
    }),
  },
  {
    // ADR-339. Servers only: from a pod the kernel shows the pod's own table, not the node's.
    key: 'node.conntrack.usage',
    metrics: { server: 'host.conntrack.utilization' },
    unit: 'ratio',
    name: 'Connection table almost full',
    severity: 'warning',
    forSeconds: 120,
    condition: { op: '>', value: 0.9 },
    evaluator: metricRule({
      metric: { server: 'host.conntrack.utilization' },
      scope: (l) => nodeScope(l),
      summary: (v) => `connection table ${pct(v)} full`,
    }),
  },
  {
    key: 'k8s.pvc.usage',
    metrics: { kubernetes: 'pvc.utilization' },
    unit: 'ratio',
    name: 'PVC usage',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 0.85 },
    evaluator: metricRule({
      metric: { kubernetes: 'pvc.utilization' },
      trend: true,
      scope: (l) =>
        l.namespace && l.persistentvolumeclaim
          ? {
              fingerprint: `pvc:${l.namespace}/${l.persistentvolumeclaim}`,
              labels: { namespace: l.namespace, pvc: l.persistentvolumeclaim },
            }
          : null,
      summary: (v) => `${pct(v)} used`,
    }),
  },
  {
    // The share of the time throttled, as cpu_throttled reads it (ADR-160): 25 % is at least
    // 0.25 s throttled every second for 15 minutes, which a near-idle container never is.
    key: 'k8s.container.throttling',
    metrics: { kubernetes: 'workload.container.cpu.throttled_share' },
    unit: 'ratio',
    name: 'Container CPU throttling',
    severity: 'warning',
    forSeconds: 900,
    // Resolves below 12 %, about half the threshold (ADR-270): throttling that hovers around
    // 25 % is one alert while it stays busy, not one each time it dips.
    condition: { op: '>', value: 0.25, clear: 0.12 },
    evaluator: metricRule({
      metric: { kubernetes: 'workload.container.cpu.throttled_share' },
      scope: (l) =>
        l.namespace && l.workload && l.workload_kind && l.container
          ? {
              fingerprint: `pod:${l.namespace}/${l.workload_kind}/${l.workload}:${l.container}`,
              labels: {
                namespace: l.namespace,
                workload: l.workload,
                workload_kind: l.workload_kind,
                container: l.container,
              },
            }
          : null,
      summary: (v, l) => `${l.container}: throttled ${pct(v)} of the time`,
    }),
  },
  {
    // The Docker form (ADR-124, ADR-160): the same share, per container.
    key: 'docker.container.throttling',
    metrics: { server: 'container.cpu.throttled_share' },
    unit: 'ratio',
    name: 'Docker container CPU throttling',
    severity: 'warning',
    forSeconds: 900,
    // Resolves below 12 %, about half the threshold (ADR-270): throttling that hovers around
    // 25 % is one alert while it stays busy, not one each time it dips.
    condition: { op: '>', value: 0.25, clear: 0.12 },
    evaluator: metricRule({
      metric: { server: 'container.cpu.throttled_share' },
      scope: (l) =>
        l.host && l.container
          ? {
              fingerprint: `docker:${l.host}/${l.container}`,
              labels: { node: l.host, container: l.container },
            }
          : null,
      summary: (v) => `throttled ${pct(v)} of the time`,
    }),
  },
  {
    key: 'docker.container.restarts',
    metrics: { server: 'container.restarts.increase' },
    unit: 'count',
    name: 'Docker container restarting',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 3 },
    evaluator: metricRule({
      metric: { server: 'container.restarts.increase' },
      scope: (l) =>
        l.host && l.container
          ? {
              fingerprint: `docker:${l.host}/${l.container}`,
              labels: { node: l.host, container: l.container },
            }
          : null,
      summary: (v) => `${counted(Math.round(v), 'restart')} in 10 min`,
    }),
  },
  // Servers (ADR-208): systemd services and process groups, per server.
  {
    key: 'server.unit.failed',
    metrics: { server: 'unit.failed' },
    unit: 'count',
    name: 'Service failed',
    severity: 'critical',
    forSeconds: 60,
    condition: { op: '>', value: 0 },
    // A unit a timer starts is a scheduled job: "Scheduled job failed" keeps one alert while
    // its runs fail; here its next run starting would resolve and re-fire it (ADR-268).
    evaluator: withoutTimerUnits(
      metricRule({
        metric: { server: 'unit.failed' },
        scope: (l) => unitScope(l),
        summary: () => 'failed',
      }),
    ),
  },
  {
    key: 'server.unit.crashloop',
    metrics: { server: 'unit.crashes.increase' },
    unit: 'count',
    name: 'Service crash-looping',
    severity: 'critical',
    forSeconds: 0,
    condition: { op: '>', value: 2 },
    evaluator: metricRule({
      metric: { server: 'unit.crashes.increase' },
      scope: (l) => unitScope(l),
      summary: (v) =>
        `${counted(Math.round(v), 'crash or restart', 'crashes or restarts')} in 10 min`,
    }),
  },
  {
    key: 'server.process.crashloop',
    metrics: { server: 'process.exits.failed.increase' },
    unit: 'count',
    name: 'Process group crash-looping',
    severity: 'critical',
    forSeconds: 0,
    condition: { op: '>', value: 2 },
    evaluator: metricRule({
      metric: { server: 'process.exits.failed.increase' },
      scope: (l) => groupScope(l),
      summary: (v) => `${counted(Math.round(v), 'failed exit')} in 10 min`,
    }),
  },
  {
    key: 'server.unit.oom',
    metrics: { server: 'unit.oom_kills.increase' },
    unit: 'count',
    name: 'Service OOM-killed',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 0 },
    evaluator: metricRule({
      metric: { server: 'unit.oom_kills.increase' },
      scope: (l) => unitScope(l),
      summary: (v) => `${counted(Math.round(v), 'OOM kill')} in 10 min`,
    }),
  },
  {
    key: 'server.process.oom',
    metrics: { server: 'process.oom_kills.increase' },
    unit: 'count',
    name: 'Process OOM-killed',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 0 },
    evaluator: metricRule({
      metric: { server: 'process.oom_kills.increase' },
      scope: (l) => groupScope(l),
      summary: (v) => `${counted(Math.round(v), 'OOM kill')} in 10 min`,
    }),
  },
  {
    key: 'server.process.gone',
    metrics: { server: 'process.gone' },
    unit: 'count',
    name: 'Process group gone',
    severity: 'warning',
    forSeconds: 120,
    condition: { op: '>', value: 0 },
    evaluator: openWhileGone(
      metricRule({
        metric: { server: 'process.gone' },
        scope: (l) => groupScope(l),
        summary: () => 'no process left',
      }),
    ),
  },
  {
    key: 'server.unit.memory',
    metrics: { server: 'unit.memory.utilization' },
    unit: 'ratio',
    name: 'Service near its memory limit',
    severity: 'warning',
    forSeconds: 300,
    condition: { op: '>', value: 0.9 },
    evaluator: metricRule({
      metric: { server: 'unit.memory.utilization' },
      scope: (l) => unitScope(l),
      summary: (v) => `${pct(v)} of MemoryMax`,
    }),
  },
  {
    key: 'server.unit.throttling',
    metrics: { server: 'unit.cpu.throttled_share' },
    unit: 'ratio',
    name: 'Service CPU-throttled',
    severity: 'warning',
    forSeconds: 900,
    // Resolves below 12 %, about half the threshold (ADR-270): throttling that hovers around
    // 25 % is one alert while it stays busy, not one each time it dips.
    condition: { op: '>', value: 0.25, clear: 0.12 },
    evaluator: metricRule({
      metric: { server: 'unit.cpu.throttled_share' },
      scope: (l) => unitScope(l),
      summary: (v) => `throttled ${pct(v)} of the time`,
    }),
  },
  {
    key: 'server.memory.high',
    metrics: { server: 'host.memory.utilization' },
    unit: 'ratio',
    name: 'Server memory high',
    severity: 'warning',
    forSeconds: 600,
    condition: { op: '>', value: 0.9 },
    evaluator: metricRule({
      metric: { server: 'host.memory.utilization' },
      scope: (l) => nodeScope(l),
      summary: (v) => `memory ${pct(v)}`,
    }),
  },
];

/** One alert per server and systemd service. */
/**
 * The units the server's timers start, as `<server>/<unit>`: the agent reports each timer as a
 * scheduled job (kind `timer`) with the unit it starts (systemd's Timer.Unit), stored in
 * `scheduled_jobs.unit`; a timer without one starts the service of its own name.
 */
export function timerUnits(ctx: EvalContext): Promise<Set<string>> {
  return ctx.memo(`timer-units:${ctx.cluster.id}`, async () => {
    const rows = await ctx.db
      .selectFrom('scheduled_jobs')
      .select(['node', 'name', 'unit'])
      .where('cluster_id', '=', ctx.cluster.id)
      .where('kind', '=', 'timer')
      .where('gone_at', 'is', null)
      .limit(20_000)
      .execute();
    return new Set(
      rows.map((r) => `${r.node}/${r.unit || r.name.replace(/\.timer$/, '.service')}`),
    );
  });
}

/** Leaves out the observations of units a timer starts (`node` and `unit` labels). */
function withoutTimerUnits(inner: RuleEvaluator): RuleEvaluator {
  return {
    kinds: inner.kinds,
    async evaluate(ctx) {
      const found = await inner.evaluate(ctx);
      if (!found.length) return found;
      const timers = await timerUnits(ctx);
      return found.filter((o) => !timers.has(`${o.labels.node ?? ''}/${o.labels.unit ?? ''}`));
    },
  };
}

function unitScope(l: Record<string, string>) {
  return l.host && l.unit
    ? { fingerprint: `unit:${l.host}/${l.unit}`, labels: { node: l.host, unit: l.unit } }
    : null;
}

/**
 * "Process group gone" stays open while the group has no process (1.22.0, ADR-319). It opens on
 * the catalog's condition: a group that ran at least 10 minutes of the last hour. That stops
 * being true about 50 minutes after the group died, the agent stops reporting a gone group
 * after an hour (GoneKeep) or when it restarts, and neither means the group is back. So an open
 * alert ends only on evidence: a process of the group again, or its systemd unit no longer
 * active while the server still reports units (stopped on purpose; a failed unit has its own
 * alert). A server that stops reporting keeps it open: "Agent not reporting" says why.
 */
function openWhileGone(base: RuleEvaluator): RuleEvaluator {
  return {
    ...base,
    async evaluate(ctx) {
      const out = await base.evaluate(ctx);
      const seen = new Set(out.map((o) => o.fingerprint));
      const open = (
        await ctx.db
          .selectFrom('alert_states')
          .select(['fingerprint', 'labels', 'details', 'severity'])
          .where('rule_id', '=', ctx.rule.id)
          .where('cluster_id', '=', ctx.cluster.id)
          .where('state', '=', 'firing')
          .execute()
      ).filter((r) => !seen.has(r.fingerprint));
      if (!open.length) return out;
      const scope = authorisedScope(ctx.cluster.id);
      const at = ctx.now / 1000;
      const [alive, active, reporting] = await Promise.all([
        ctx.victoria!.query(
          scope,
          'max by (host, group) (max_over_time(watchlog_process_group_instances[2m])) > 0',
          at,
        ),
        ctx.victoria!.query(
          scope,
          'max by (host, unit) (max_over_time(watchlog_service_state{state="active"}[2m])) > 0',
          at,
        ),
        ctx.victoria!.query(
          scope,
          'count by (host) (max_over_time(watchlog_service_state[2m]))',
          at,
        ),
      ]);
      const key = (...k: (string | undefined)[]) => k.join('\u0000');
      const back = new Set(alive.map((s) => key(s.labels.host, s.labels.group)));
      const running = new Set(active.map((s) => key(s.labels.host, s.labels.unit)));
      const units = new Set(reporting.map((s) => s.labels.host));
      for (const r of open) {
        const l = r.labels as Record<string, string>;
        if (!l.node || !l.group || back.has(key(l.node, l.group))) continue;
        if (l.unit && units.has(l.node) && !running.has(key(l.node, l.unit))) continue;
        out.push({
          fingerprint: r.fingerprint,
          severity: r.severity as Severity,
          labels: l,
          details: r.details as Observation['details'],
        });
      }
      return out;
    },
  };
}

/** One alert per server and process group (its unit, when it has one, as a label). */
function groupScope(l: Record<string, string>) {
  if (!l.host || !l.group) return null;
  return {
    fingerprint: `group:${l.host}/${l.group}`,
    labels: { node: l.host, group: l.group, ...(l.unit ? { unit: l.unit } : {}) },
  };
}
