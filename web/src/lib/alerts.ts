// SPDX-License-Identifier: AGPL-3.0-only
// What an alert is about, where to look, and how long it lasted (ADR-075, ADR-081).
import { counted } from '@watchlog/cause-words';
import type { Alert, EgressSource } from '@watchlog/api-types';
import type { RouteLocationRaw } from 'vue-router';
import { serviceName } from './applications';
import type { Tone } from './kube';

/**
 * A server's systemd service or process group named the way flow series name it: `workload`
 * with `workload_kind` "Service" or "ProcessGroup" and no namespace (a failed-connections
 * alert's source). Read as `unit` or `group`, so it is never taken for a Kubernetes workload
 * ("Service undefined/demo-load.service"). The backend's render.ts does the same.
 */
export function serverWorkloadLabels(l: Record<string, string>): Record<string, string> {
  if (!l.workload || l.namespace || l.unit || l.group) return l;
  const { workload, workload_kind: kind, ...rest } = l;
  if (kind === 'Service') return { ...rest, unit: workload };
  if (kind === 'ProcessGroup' || kind === 'Process') return { ...rest, group: workload };
  return l;
}

/** "wl-test/web (Deployment)", "node worker-1", "host-1/redis" — like the messages. */
export function alertWhere(a: Pick<Alert, 'labels'>): string {
  const l = serverWorkloadLabels(a.labels);
  // An Uptime monitor (ADR-290): "monitor Checkout".
  if (l.monitor) return `monitor ${l.monitor}`;
  // A monitored service's rule (ADR-229): "Redis shop/redis", as the messages say.
  if (l.service_name) return `${serviceName(l.service_type ?? '') || 'service'} ${l.service_name}`;
  if (l.pvc) return `${l.namespace}/${l.pvc} (PVC)`;
  if (l.workload) {
    const base = `${l.namespace}/${l.workload} (${l.workload_kind})`;
    return l.container && !l.pod ? `${base} · ${l.container}` : base;
  }
  if (l.pod) return `${l.namespace}/${l.pod} (Pod)`;
  // Agent alerts: the agent itself, never "cluster-agent on cluster-agent".
  if (l.agent === 'all') return 'all agents';
  if (l.agent === 'cluster') return 'cluster-agent';
  if (l.agent) return `${l.agent === 'docker' ? 'host' : 'node'} ${l.node}`;
  // An egress alert on a Compose service (ADR-187).
  if (l.compose_service) return `${l.compose_project}/${l.compose_service} (Compose service)`;
  if (l.container) return `${l.node}/${l.container}`;
  if (l.mount) return `${l.node} ${l.mount}`;
  // A server's systemd service or process group (ADR-208).
  if (l.group && l.node) return `${l.node} › ${l.group} (process group)`;
  if (l.unit && l.node) return `${l.node} › ${l.unit}`;
  // A unit or group whose server isn't known (an alert from before 1.0.0): its name alone.
  if (l.group) return `${l.group} (process group)`;
  if (l.unit) return l.unit;
  if (l.node) return l.condition ? `node ${l.node} (${l.condition})` : `node ${l.node}`;
  if (l.namespace) return `namespace ${l.namespace}`;
  return Object.values(l).join(' ');
}

/** Security's one rule (ADR-352): a sign of a break-in. It tells what is new, and never reminds. */
export const BREAK_IN_RULE = 'security.break_in';
export const isBreakIn = (a: { rule?: { key: string | null } | null }) =>
  a.rule?.key === BREAK_IN_RULE;

/** The page of the object an alert is about, if there is one. */
export function alertTarget(
  a: Pick<Alert, 'labels' | 'cluster'> & { rule?: Pick<Alert['rule'], 'key'> },
): RouteLocationRaw | null {
  const l = serverWorkloadLabels(a.labels);
  const key = a.rule?.key ?? '';
  if (key === BREAK_IN_RULE) return { name: 'security', query: { cluster: a.cluster.id } };
  // An Uptime monitor (ADR-290): its page.
  if (key.startsWith('uptime.') && a.labels.monitor_id) {
    return { name: 'uptime-monitor', params: { id: a.labels.monitor_id } };
  }
  // Certificates and scheduled jobs have their own pages (0.13.0), searched by name.
  if (key.startsWith('cert.') || key.startsWith('job.')) {
    const q = l.certificate ?? l.workload ?? l.job;
    return {
      name: key.startsWith('cert.') ? 'certificates' : 'scheduled-jobs',
      query: { cluster: a.cluster.id, ...(q ? { q } : {}) },
    };
  }
  // A silent cluster or its cluster-agent: the cluster's page lists its agents.
  if (l.agent === 'all' || l.agent === 'cluster') {
    return { name: 'cluster-settings', params: { id: a.cluster.id } };
  }
  // A monitored service, on either kind: its Applications page.
  if (l.service) return { name: 'application', params: { id: l.service } };
  if (a.cluster.kind === 'server') {
    if (l.compose_service && l.compose_project) {
      return {
        name: 'containers',
        query: { project: l.compose_project, service: l.compose_service },
      };
    }
    if (l.container && l.node) {
      return { name: 'docker-container', params: { host: l.node, name: l.container } };
    }
    if (l.node && (l.unit || l.group)) {
      const workload = l.unit ? `service:${l.unit}` : `process:${l.group}`;
      return { name: 'server-workload', params: { server: l.node, workload } };
    }
    return l.node ? { name: 'docker-host', params: { host: l.node } } : null;
  }
  if (l.pod && l.namespace) return { name: 'pod', params: { namespace: l.namespace, name: l.pod } };
  if (l.workload && l.namespace) {
    return {
      name: 'workloads',
      query: { view: 'pods', wkind: l.workload_kind, wname: l.workload, wns: l.namespace },
    };
  }
  if (l.pvc && l.namespace) return { name: 'workloads', query: { ns: l.namespace } };
  if (l.node) return { name: 'node', params: { name: l.node } };
  return null;
}

/** The name of that object, for "Open …". */
export function alertTargetName(a: Pick<Alert, 'labels' | 'cluster'>): string {
  const l = serverWorkloadLabels(a.labels);
  if (l.agent === 'all' || l.agent === 'cluster') return a.cluster.name;
  if (a.labels.monitor) return a.labels.monitor;
  if (l.service_name) return l.service_name;
  if (l.compose_service) return `${l.compose_project}/${l.compose_service}`;
  return (
    l.pod ?? l.workload ?? l.unit ?? l.group ?? l.container ?? l.pvc ?? l.node ?? a.cluster.name
  );
}

export function severityTone(severity: string): Tone {
  return severity === 'critical' ? 'critical' : 'warning';
}

/** The tone of an alert's state: resolved is fine, pending not yet. */
export function stateTone(a: Pick<Alert, 'state' | 'severity'>): Tone {
  if (a.state === 'resolved') return 'ok';
  if (a.state === 'pending') return 'neutral';
  return severityTone(a.severity);
}

/** Compact duration between two ISO timestamps, e.g. "12m", "3h 5m", "2d 4h". */
export function duration(fromIso: string, toIso: string): string {
  const s = Math.max(0, Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** The egress alerts' rule keys (ADR-187). */
export const isEgressAlert = (a: Pick<Alert, 'rule'>) => !!a.rule.key?.startsWith('egress.');

/** An egress alert's source, as the Egress API names sources (its `sources[]`). */
export function egressSourceOf(a: Pick<Alert, 'labels'>): EgressSource {
  const l = a.labels;
  if (l.workload) {
    return {
      namespace: l.namespace,
      workloadKind: l.workload_kind,
      workload: l.workload,
    } as EgressSource;
  }
  if (l.compose_service) {
    return { composeProject: l.compose_project, composeService: l.compose_service } as EgressSource;
  }
  // One-off containers or Jobs, joined by their image (ADR-368).
  if (l.image)
    return {
      ...(l.namespace ? { namespace: l.namespace } : {}),
      image: l.image,
    } as unknown as EgressSource;
  return { host: l.node, container: l.container } as EgressSource;
}

/** The Egress page's query for an egress alert: its source and its destination. */
export function egressQueryOf(a: Pick<Alert, 'labels'>): Record<string, string> {
  const l = a.labels;
  const q: Record<string, string> = {};
  if (l.workload)
    Object.assign(q, { namespace: l.namespace, kind: l.workload_kind, workload: l.workload });
  else if (l.compose_service)
    Object.assign(q, { project: l.compose_project, service: l.compose_service });
  else if (l.image)
    Object.assign(q, { ...(l.namespace ? { namespace: l.namespace } : {}), image: l.image });
  else Object.assign(q, { host: l.node, container: l.container });
  return q;
}

const SILENCE_LABELS = [
  'certificate',
  'job',
  'container',
  'compose_project',
  'compose_service',
  'unit',
  'group',
  'service',
  'monitor_id',
  'pvc',
  'mount',
] as const;

/** Silence matchers for an alert: its rule and cluster plus its scope (ADR-077). */
export function silenceMatchersFor(a: Alert): Record<string, string> {
  const m: Record<string, string> = { rule: a.rule.id, cluster: a.cluster.id };
  if (a.labels.namespace) m.namespace = a.labels.namespace;
  if (a.labels.workload) m.workload = a.labels.workload;
  else if (a.labels.node) m.node = a.labels.node;
  // The thing itself, where the server matches it (ADR-334): one certificate, job, container or
  // unit, not every one of its server's.
  for (const k of SILENCE_LABELS) if (a.labels[k]) m[k] = a.labels[k]!;
  return m;
}

/** A threshold for display: ratios as percent, counts as they are. */
export function formatThreshold(value: number, unit: string | null): string {
  return unit === 'ratio' ? `${Math.round(value * 1000) / 10} %` : String(value);
}

export function formatSeconds(s: number): string {
  if (s === 0) return '0';
  if (s % 3600 === 0) return `${s / 3600}h`;
  if (s % 60 === 0) return `${s / 60}m`;
  return `${s}s`;
}

/**
 * What an alert is about, as "Deployment" + "payments/payments-api" (the design's where line).
 * `kind` is a key of `alerts.scopeKind`; a service's also has its product in `type`
 * ("Traefik" for "Traefik service traefik/traefik", ADR-229).
 */
export function alertScope(a: Pick<Alert, 'labels' | 'cluster' | 'podCount'>): {
  kind: string;
  type?: string;
  name: string;
  extra: string | null;
} {
  const l = serverWorkloadLabels(a.labels);
  // An Uptime monitor (ADR-290): its alert has no cluster, its monitor's name says what.
  if (a.cluster.kind === 'uptime') return { kind: 'monitor', name: l.monitor ?? '', extra: null };
  if (l.agent === 'all') return { kind: a.cluster.kind, name: a.cluster.name, extra: null };
  if (l.service_name) {
    const type = l.service_type ? serviceName(l.service_type) : undefined;
    return { kind: 'service', type, name: l.service_name, extra: null };
  }
  if (l.pvc) return { kind: 'PVC', name: `${l.namespace}/${l.pvc}`, extra: null };
  if (l.workload) {
    return {
      kind: l.workload_kind ?? 'Pod',
      name: `${l.namespace}/${l.workload}`,
      extra: l.container && !l.pod ? l.container : null,
    };
  }
  if (l.pod) return { kind: 'Pod', name: `${l.namespace}/${l.pod}`, extra: l.container ?? null };
  if (a.cluster.kind === 'server') {
    // An egress alert's Compose service (ADR-187).
    if (l.compose_service) {
      return { kind: 'compose', name: `${l.compose_project}/${l.compose_service}`, extra: null };
    }
    // A systemd service or a process group on a server (ADR-208).
    // Without its server (an alert from before 1.0.0): the name alone, never " › name".
    const on = (name: string) => (l.node ? `${l.node} › ${name}` : name);
    if (l.unit) return { kind: 'unit', name: on(l.unit), extra: null };
    if (l.group) return { kind: 'group', name: on(l.group), extra: null };
    if (l.node) return { kind: 'host', name: l.node, extra: l.container ?? null };
    return { kind: a.cluster.kind, name: a.cluster.name, extra: null };
  }
  if (l.agent === 'cluster') return { kind: 'cluster-agent', name: a.cluster.name, extra: null };
  if (l.node) return { kind: 'node', name: l.node, extra: l.mount ?? l.condition ?? null };
  if (l.namespace) return { kind: 'namespace', name: l.namespace, extra: null };
  // A rule over the whole cluster: no narrower subject.
  return { kind: a.cluster.kind, name: a.cluster.name, extra: null };
}

export type DeliveryTone = 'ok' | 'critical' | 'neutral';
export function deliveryTone(status: string): DeliveryTone {
  return status === 'sent' ? 'ok' : status === 'failed' ? 'critical' : 'neutral';
}

/** Alerts grouped by cluster, clusters with critical alerts first. */
export function byCluster<T extends Pick<Alert, 'cluster' | 'severity'>>(alerts: T[]) {
  const groups = new Map<string, { cluster: T['cluster']; alerts: T[] }>();
  for (const a of alerts) {
    const g = groups.get(a.cluster.id) ?? { cluster: a.cluster, alerts: [] as T[] };
    g.alerts.push(a);
    groups.set(a.cluster.id, g);
  }
  const crit = (g: { alerts: T[] }) => g.alerts.filter((a) => a.severity === 'critical').length;
  return [...groups.values()].sort(
    (a, b) => crit(b) - crit(a) || a.cluster.name.localeCompare(b.cluster.name),
  );
}

/** "**bold** text" → segments; translations mark the values to stress with ** (no HTML). */
export function boldParts(text: string): { text: string; bold: boolean }[] {
  return text
    .split('**')
    .map((t, i) => ({ text: t, bold: i % 2 === 1 }))
    .filter((p) => p.text);
}

/** "2 min", "10 min", "1 h", "30 s" */
export function humanSeconds(s: number): string {
  if (s < 60) return `${s} s`;
  if (s % 3600 === 0) return `${s / 3600} h`;
  return `${Math.round(s / 60)} min`;
}

/** A threshold in the unit people read: 85%, 512 MiB, 0.5 cores, 3. */
export function formatValueIn(value: number, unit: string | null): string {
  if (unit === 'ratio') {
    const pct = value * 100;
    return `${Math.abs(pct) >= 1 ? Math.round(pct * 10) / 10 : plainNumber(pct)}%`;
  }
  if (unit === 'bytes') {
    return value >= 2 ** 30
      ? `${Math.round((value / 2 ** 30) * 10) / 10} GiB`
      : `${Math.round(value / 2 ** 20)} MiB`;
  }
  if (unit === 'cores') return counted(Math.round(value * 100) / 100, 'core');
  if (unit === 'seconds') return durationText(value);
  if (unit === 'per_second') return `${plainNumber(value)}/s`;
  return plainNumber(value);
}

/**
 * Two decimals at most, two significant digits below 1, so a small value stays visible
 * (0.000015, never 0): the backend's alert values (values.ts) read the same.
 */
export function plainNumber(v: number): string {
  const a = Math.abs(v);
  if (a === 0 || !Number.isFinite(v)) return Number.isFinite(v) ? '0' : String(v);
  if (a >= 1) return String(Math.round(v * 100) / 100);
  return String(Number(v.toFixed(Math.min(12, 1 - Math.floor(Math.log10(a))))));
}

const tenths = (v: number) => (v < 10 ? Math.round(v * 10) / 10 : Math.round(v));

/** "350 ms", "4.5 s", "12 min", "3.2 h", "5.9 days", as the backend's alert texts write them. */
export function durationText(seconds: number): string {
  const a = Math.abs(seconds);
  const sign = seconds < 0 ? '-' : '';
  if (a === 0) return '0 s';
  if (a < 1) return `${sign}${plainNumber(a * 1000 < 1 ? a * 1000 : Math.round(a * 1000))} ms`;
  if (a < 90) return `${sign}${tenths(a)} s`;
  if (a < 90 * 60) return `${sign}${Math.round(a / 60)} min`;
  if (a < 48 * 3600) return `${sign}${tenths(a / 3600)} h`;
  return `${sign}${tenths(a / 86_400)} days`;
}

export type RuleGroup = 'pods' | 'nodes' | 'docker' | 'security' | 'watchlog' | 'custom';
const GROUP_OF: Record<string, RuleGroup> = {
  'k8s.pod.crashloop': 'pods',
  'k8s.container.oomkilled': 'pods',
  'k8s.pod.pending': 'pods',
  'k8s.pod.imagepull': 'pods',
  'k8s.deployment.unavailable': 'pods',
  'k8s.container.throttling': 'pods',
  'network.connections.failed': 'pods',
  'k8s.pvc.usage': 'pods',
  'node.disk.usage': 'nodes',
  'node.cpu.high': 'nodes',
  'node.disk.readonly': 'nodes',
  'node.inodes.usage': 'nodes',
  'node.conntrack.usage': 'nodes',
  'node.clock.wrong': 'nodes',
  'k8s.node.notready': 'nodes',
  'k8s.node.pressure': 'nodes',
  'docker.container.unhealthy': 'docker',
  'docker.container.restarts': 'docker',
  'docker.container.throttling': 'docker',
  'server.unit.failed': 'docker',
  'server.unit.crashloop': 'docker',
  'server.process.crashloop': 'docker',
  'server.unit.oom': 'docker',
  'server.process.oom': 'docker',
  'server.process.gone': 'docker',
  'server.unit.memory': 'docker',
  'server.unit.throttling': 'docker',
  'server.memory.high': 'docker',
  [BREAK_IN_RULE]: 'security',
  'agent.not_reporting': 'watchlog',
};
export const RULE_GROUPS: RuleGroup[] = [
  'pods',
  'nodes',
  'docker',
  'security',
  'watchlog',
  'custom',
];
export function ruleGroup(rule: { type: string; ruleKey: string | null }): RuleGroup {
  if (rule.type === 'threshold' || !rule.ruleKey) return 'custom';
  return (
    GROUP_OF[rule.ruleKey] ??
    (rule.ruleKey.startsWith('docker.') || rule.ruleKey.startsWith('server.') ? 'docker' : 'pods')
  );
}
/** Position within its group: built-in rules in GROUP_OF order (most urgent first), then the rest. */
const ORDER = Object.keys(GROUP_OF);
export function ruleOrder(rule: { ruleKey: string | null }): number {
  const i = rule.ruleKey ? ORDER.indexOf(rule.ruleKey) : -1;
  return i < 0 ? ORDER.length : i;
}

/** Metrics offered for custom rules, per cluster kind (the API accepts any catalog key). */
export const CUSTOM_METRICS: Record<'kubernetes' | 'docker', { key: string; unit: string }[]> = {
  kubernetes: [
    { key: 'node.cpu.utilization', unit: 'ratio' },
    { key: 'node.memory.utilization', unit: 'ratio' },
    { key: 'node.filesystem.utilization', unit: 'ratio' },
    { key: 'node.load1', unit: 'load' },
    { key: 'pod.cpu.usage', unit: 'cores' },
    { key: 'pod.memory.working_set', unit: 'bytes' },
    // Restarts in the last 15 min (ADR-229); rules on the total were moved to it.
    { key: 'pod.restarts.increase', unit: 'count' },
    { key: 'workload.cpu.usage', unit: 'cores' },
    { key: 'workload.memory.working_set', unit: 'bytes' },
    { key: 'workload.container.cpu.throttled_share', unit: 'ratio' },
    // Throttled ÷ used (ADR-072), kept so the custom rules made on it stay editable (ADR-160).
    { key: 'workload.container.cpu.throttling', unit: 'ratio' },
    { key: 'namespace.cpu.usage', unit: 'cores' },
    { key: 'namespace.memory.working_set', unit: 'bytes' },
    { key: 'pvc.utilization', unit: 'ratio' },
  ],
  docker: [
    { key: 'host.cpu.utilization', unit: 'ratio' },
    { key: 'host.memory.utilization', unit: 'ratio' },
    { key: 'host.filesystem.utilization', unit: 'ratio' },
    { key: 'host.load1', unit: 'load' },
    { key: 'container.cpu.usage', unit: 'cores' },
    { key: 'container.cpu.throttled_share', unit: 'ratio' },
    { key: 'container.memory.working_set', unit: 'bytes' },
    { key: 'container.restarts.increase', unit: 'count' },
  ],
};

/** A monitored service's metrics (SPEC §4.12), the same on both kinds of cluster. */
export const SERVICE_METRICS: {
  key: string;
  unit: string;
  /** Where a new rule starts: below 100 % reachable, above 500 ms to connect. */
  start: { op: '>' | '<'; value: number };
}[] = [
  { key: 'service.reachable.ratio', unit: 'ratio', start: { op: '<', value: 1 } },
  { key: 'service.connect.time', unit: 'seconds', start: { op: '>', value: 0.5 } },
];

/** Each integration's own metrics, after the generic ones (SPEC §4.12). */
export const SERVICE_METRICS_BY_TYPE: Record<string, typeof SERVICE_METRICS> = {
  redis: [
    { key: 'redis.memory.ratio', unit: 'ratio', start: { op: '>', value: 0.9 } },
    { key: 'redis.memory.used', unit: 'bytes', start: { op: '>', value: 2 ** 30 } },
    { key: 'redis.hit.ratio', unit: 'ratio', start: { op: '<', value: 0.8 } },
    { key: 'redis.ops.rate', unit: 'per_second', start: { op: '>', value: 10_000 } },
    { key: 'redis.evicted.rate', unit: 'per_second', start: { op: '>', value: 0 } },
    { key: 'redis.connected_clients', unit: 'count', start: { op: '>', value: 1000 } },
    { key: 'redis.blocked_clients', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'redis.replica.down', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'redis.save.failed', unit: 'count', start: { op: '>', value: 0 } },
  ],
  postgres: [
    { key: 'postgres.connections.ratio', unit: 'ratio', start: { op: '>', value: 0.9 } },
    { key: 'postgres.connections', unit: 'count', start: { op: '>', value: 100 } },
    { key: 'postgres.transactions.rate', unit: 'per_second', start: { op: '>', value: 5000 } },
    { key: 'postgres.cache_hit.ratio', unit: 'ratio', start: { op: '<', value: 0.9 } },
    { key: 'postgres.query.longest', unit: 'seconds', start: { op: '>', value: 300 } },
    {
      key: 'postgres.idle_in_transaction.longest',
      unit: 'seconds',
      start: { op: '>', value: 300 },
    },
    { key: 'postgres.replication.lag', unit: 'seconds', start: { op: '>', value: 30 } },
    { key: 'postgres.xid.age', unit: 'count', start: { op: '>', value: 1_500_000_000 } },
    { key: 'postgres.deadlocks.rate', unit: 'per_second', start: { op: '>', value: 0 } },
    { key: 'postgres.database.size', unit: 'bytes', start: { op: '>', value: 50 * 2 ** 30 } },
    { key: 'postgres.lock_waits', unit: 'count', start: { op: '>', value: 0 } },
  ],
  mysql: [
    { key: 'mysql.connections.ratio', unit: 'ratio', start: { op: '>', value: 0.9 } },
    { key: 'mysql.connections', unit: 'count', start: { op: '>', value: 100 } },
    { key: 'mysql.queries.rate', unit: 'per_second', start: { op: '>', value: 5000 } },
    { key: 'mysql.slow_queries.rate', unit: 'per_second', start: { op: '>', value: 1 } },
    { key: 'mysql.buffer_pool_hit.ratio', unit: 'ratio', start: { op: '<', value: 0.9 } },
    { key: 'mysql.query.longest', unit: 'seconds', start: { op: '>', value: 300 } },
    { key: 'mysql.replication.lag', unit: 'seconds', start: { op: '>', value: 30 } },
    { key: 'mysql.replication.stopped', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'mysql.deadlocks.rate', unit: 'per_second', start: { op: '>', value: 0 } },
    { key: 'mysql.lock_waits', unit: 'count', start: { op: '>', value: 0 } },
  ],
  mongodb: [
    { key: 'mongodb.primary.missing', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'mongodb.members.down', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'mongodb.replication.lag', unit: 'seconds', start: { op: '>', value: 30 } },
    { key: 'mongodb.slow_ops.rate', unit: 'count', start: { op: '>', value: 20 } },
    { key: 'mongodb.oplog.window', unit: 'seconds', start: { op: '<', value: 86400 } },
    { key: 'mongodb.connections.ratio', unit: 'ratio', start: { op: '>', value: 0.9 } },
    { key: 'mongodb.connections', unit: 'count', start: { op: '>', value: 500 } },
    { key: 'mongodb.ops.rate', unit: 'per_second', start: { op: '>', value: 5000 } },
    { key: 'mongodb.cache.ratio', unit: 'ratio', start: { op: '>', value: 0.95 } },
    { key: 'mongodb.cache.app_eviction', unit: 'ratio', start: { op: '>', value: 0.05 } },
    {
      key: 'mongodb.cache.app_evicted_pages',
      unit: 'per_second',
      start: { op: '>', value: 1 },
    },
  ],
  traefik: [
    { key: 'traefik.5xx.ratio', unit: 'ratio', start: { op: '>', value: 0.05 } },
    { key: 'traefik.latency.p95', unit: 'seconds', start: { op: '>', value: 1 } },
    { key: 'traefik.services.down', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'traefik.certificate.expiry', unit: 'seconds', start: { op: '<', value: 1209600 } },
    { key: 'traefik.config.reload_failed', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'traefik.requests.rate', unit: 'per_second', start: { op: '>', value: 1000 } },
  ],
  nginx: [
    { key: 'nginx.5xx.ratio', unit: 'ratio', start: { op: '>', value: 0.05 } },
    { key: 'nginx.latency.p95', unit: 'seconds', start: { op: '>', value: 1 } },
    { key: 'nginx.requests.rate', unit: 'per_second', start: { op: '>', value: 1000 } },
    { key: 'nginx.upstream.down', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'nginx.certificate.expiry', unit: 'seconds', start: { op: '<', value: 14 * 86_400 } },
  ],
  rabbitmq: [
    { key: 'rabbitmq.queue.unconsumed', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'rabbitmq.messages.ready', unit: 'count', start: { op: '>', value: 10_000 } },
    { key: 'rabbitmq.messages.unacked', unit: 'count', start: { op: '>', value: 10_000 } },
    { key: 'rabbitmq.publish.rate', unit: 'per_second', start: { op: '>', value: 1000 } },
    { key: 'rabbitmq.deliver.rate', unit: 'per_second', start: { op: '<', value: 1 } },
    { key: 'rabbitmq.consumers', unit: 'count', start: { op: '<', value: 1 } },
    { key: 'rabbitmq.memory.ratio', unit: 'ratio', start: { op: '>', value: 0.8 } },
    { key: 'rabbitmq.alarms', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'rabbitmq.dead_lettered.rate', unit: 'per_second', start: { op: '>', value: 0 } },
    { key: 'rabbitmq.queue.ready', unit: 'count', start: { op: '>', value: 5000 } },
    { key: 'rabbitmq.queue.consumers', unit: 'count', start: { op: '<', value: 1 } },
    { key: 'rabbitmq.queue.in.rate', unit: 'per_second', start: { op: '>', value: 0 } },
    { key: 'rabbitmq.queue.watermark_eta', unit: 'seconds', start: { op: '<', value: 3600 } },
  ],
  'php-fpm': [
    { key: 'php-fpm.max_children_reached.increase', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'php-fpm.listen_queue', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'php-fpm.processes.busy_ratio', unit: 'ratio', start: { op: '>', value: 0.9 } },
    { key: 'php-fpm.slow_requests.increase', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'php-fpm.request.duration.p95', unit: 'seconds', start: { op: '>', value: 1 } },
    { key: 'php-fpm.requests.rate', unit: 'per_second', start: { op: '>', value: 1000 } },
  ],
  kafka: [
    { key: 'kafka.partitions.offline', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'kafka.partitions.under_replicated', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'kafka.brokers.missing', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'kafka.group.lost', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'kafka.group.lag.growth', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'kafka.group.lag', unit: 'count', start: { op: '>', value: 10_000 } },
    { key: 'kafka.groups.empty', unit: 'count', start: { op: '>', value: 0 } },
    { key: 'kafka.messages_in.rate', unit: 'per_second', start: { op: '>', value: 10_000 } },
  ],
};
export const serviceMetrics = (type?: string) => [
  ...SERVICE_METRICS,
  ...(type ? (SERVICE_METRICS_BY_TYPE[type] ?? []) : []),
];

/**
 * Durations are typed in the unit they are counted in (1.11.2): a certificate's expiry in
 * days, an oplog window or a time to fill in hours, a long query or transaction in minutes,
 * a replication lag in seconds; latencies stay in milliseconds.
 */
const DURATION_INPUT: Record<string, 'days' | 'hours' | 'minutes' | 'secs'> = {
  'cert.expires_in': 'days',
  'nginx.certificate.expiry': 'days',
  'traefik.certificate.expiry': 'days',
  'mongodb.oplog.window': 'hours',
  'postgres.slot.fill_eta': 'hours',
  'mysql.binlog.fill_eta': 'hours',
  'rabbitmq.queue.watermark_eta': 'hours',
  'postgres.query.longest': 'minutes',
  'postgres.idle_in_transaction.longest': 'minutes',
  'postgres.blocked.longest': 'minutes',
  'postgres.xact.oldest': 'minutes',
  'mysql.query.longest': 'minutes',
  'mysql.blocked.longest': 'minutes',
  'mysql.xact.oldest': 'minutes',
  'postgres.replication.lag': 'secs',
  'mysql.replication.lag': 'secs',
  'mongodb.replication.lag': 'secs',
};

/** The unit a threshold is typed in: the metric's, or for a duration the one above. */
export function inputUnit(unit: string | null, metric?: string | null): string | null {
  return unit === 'seconds' ? (DURATION_INPUT[metric ?? ''] ?? 'seconds') : unit;
}

/** Thresholds are typed in the unit people read: percent, MiB, and durations as above. */
export const INPUT_FACTOR: Record<string, number> = {
  ratio: 0.01,
  bytes: 2 ** 20,
  seconds: 0.001,
  secs: 1,
  minutes: 60,
  hours: 3600,
  days: 86_400,
};
export const toInput = (v: number, unit: string | null, metric?: string | null) =>
  Math.round((v / (INPUT_FACTOR[inputUnit(unit, metric) ?? ''] ?? 1)) * 100) / 100;
/** Percent back to a ratio by division (95 / 100 is 0.95; 95 * 0.01 is not). */
export const fromInput = (v: number, unit: string | null, metric?: string | null) =>
  unit === 'ratio' ? v / 100 : v * (INPUT_FACTOR[inputUnit(unit, metric) ?? ''] ?? 1);
