// SPDX-License-Identifier: AGPL-3.0-only
// What a problem means for the person who reads it (ADR-334): the one table that gives every
// rule its class, by what to do first and not by how sure the cause is.
//   broken    something stopped or fails
//   slower    a number past its threshold while the thing still works
//   soon      a date ahead: it runs out, or it expires
//   question  nothing is wrong: "is this right?"
// The groups of the Problems page (broken within the hour, within the day, for days) come from
// the class and when it began; the page, the API and MCP read the class from here.

export type ProblemClass = 'broken' | 'slower' | 'soon' | 'question';
export const PROBLEM_CLASSES: readonly ProblemClass[] = ['broken', 'slower', 'soon', 'question'];

const byClass: Record<ProblemClass, string[]> = {
  broken: [
    // Kubernetes
    'k8s.pod.crashloop',
    'k8s.container.oomkilled',
    'k8s.pod.pending',
    // The Problems page's own, with no alert (ADR-337)
    'k8s.pod.not_ready',
    'k8s.workload.refused',
    'k8s.pod.imagepull',
    'k8s.deployment.unavailable',
    'k8s.node.notready',
    // Containers on servers
    'docker.container.exited',
    'docker.container.not_started',
    'docker.container.oom',
    'docker.container.restarting',
    'docker.container.restarts',
    'docker.container.unhealthy',
    // Services and process groups on servers
    'server.unit.failed',
    'server.unit.crashloop',
    'server.unit.oom',
    'server.process.crashloop',
    'server.process.oom',
    'server.process.gone',
    // WatchLog itself no longer sees something
    'agent.not_reporting',
    // Its machine (ADR-339)
    'node.disk.readonly',
    'node.clock.wrong',
    'watchlog.ingest.failing',
    // Security (ADR-352)
    'security.break_in',
    // Connections, jobs, certificates, sites
    'network.connections.failed',
    // Somebody said that it should fail, and it no longer does (ADR-370)
    'egress.shut_open',
    'job.failed',
    'job.missed',
    'cert.problem',
    'uptime.down',
    // Applications (the service rules' default keys)
    'unreachable',
    'redis_replica_down',
    'redis_save_failed',
    'postgres_blocking',
    'mysql_blocking',
    'mysql_replication_stopped',
    'mongodb_no_primary',
    'mongodb_member_down',
    'mongodb_member_unhealthy',
    'nginx_5xx_high',
    'nginx_upstream_down',
    'nginx_connections_dropped',
    'nginx_reload_failed',
    'traefik_5xx_high',
    'traefik_no_server_up',
    'traefik_config_reload_failed',
    'kafka_offline_partitions',
    'kafka_broker_down',
    'kafka_group_lost',
    'rabbitmq_queue_unconsumed',
    'rabbitmq_alarm',
    'rabbitmq_node_down',
    // Network devices (Enterprise)
    'network.ap.disconnected',
    'network.device.hardware',
    'network.device.unreachable',
    'network.iscsi.session_lost',
    'network.nas.disk_smart',
    'network.nas.raid',
    'network.recorder.camera_offline',
    'network.recorder.iscsi_lost',
    'network.recorder.not_recording',
    'network.stack.member_lost',
    'network.uplink.down',
    'network.ups.on_battery',
    'network.ups.replace_battery',
  ],
  slower: [
    'k8s.container.throttling',
    'k8s.node.pressure',
    'k8s.pvc.usage',
    'node.cpu.high',
    'node.disk.usage',
    'node.inodes.usage',
    'node.conntrack.usage',
    'server.memory.high',
    'server.unit.memory',
    'server.unit.throttling',
    'docker.container.throttling',
    'anomaly.unusual',
    'job.slow',
    'uptime.slow',
    'slow_connect',
    'redis_memory_high',
    'redis_evicting',
    'redis_evicting_new',
    'redis_blocked_clients',
    'redis_main_thread_busy',
    'redis_stream_orphaned',
    'redis_client_buffer',
    'postgres_connections_high',
    'postgres_long_query',
    'postgres_replication_lag',
    'postgres_deadlocks',
    'postgres_long_transaction',
    'postgres_statement_slower',
    'mysql_connections_high',
    'mysql_long_query',
    'mysql_replication_lag',
    'mysql_deadlocks',
    'mysql_long_transaction',
    'mysql_statement_slower',
    'mongodb_replication_lag',
    'mongodb_slow_ops',
    'mongodb_app_eviction',
    'mongodb_app_evicted_pages',
    'mongodb_collscan_rate',
    'nginx_latency_vs_usual',
    'nginx_ratelimit_high',
    'traefik_latency_high',
    'kafka_under_replicated',
    'kafka_group_lag_growing',
    'rabbitmq_unacked_high',
    'rabbitmq_dead_letters',
    'phpfpm_max_children_reached',
    'phpfpm_listen_queue',
    'phpfpm_busy',
    'network.ap.channel_overlap',
    'network.ap.no_clients',
    'network.ap.weak_clients',
    'network.device.cert_changed',
    'network.device.cpu',
    'network.device.memory',
    'network.device.rebooted',
    'network.device.temperature',
    'network.link.busy',
    'network.nas.disk_hot',
    'network.port.errors',
    'network.port.optics',
    'network.port.speed_dropped',
    'network.ups.overload',
  ],
  soon: [
    'cert.expiring',
    'uptime.cert_expiring',
    'nginx_certificate_expiring',
    'traefik_certificate_expiring',
    'postgres_slot_fills_disk',
    'postgres_sequence_high',
    'postgres_xid_age',
    'mysql_binlog_fills_disk',
    'mongodb_oplog_window',
    'rabbitmq_watermark_soon',
    'network.nas.volume_full',
    'network.recorder.full_soon',
    'network.ups.runtime_low',
  ],
  question: ['egress.raw_ip', 'egress.new_destination', 'egress.large_upload_new'],
};

/** Every known rule's class: a default rule's key, or a service rule's default key. */
export const CLASS_OF: ReadonlyMap<string, ProblemClass> = new Map(
  PROBLEM_CLASSES.flatMap((c) => byClass[c].map((k) => [k, c] as const)),
);

/** Rules about a date: the thing is broken once the date has passed. */
const EXPIRY = new Set([
  'cert.expiring',
  'uptime.cert_expiring',
  'nginx_certificate_expiring',
  'traefik_certificate_expiring',
]);
/** Rules about how full something is: "soon" when WatchLog can say when it is full. */
const FILLS = new Set(['node.disk.usage', 'k8s.pvc.usage']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A problem's class. `key` is its rule's key, or a service rule's default key; a rule people
 * wrote themselves has neither: a number past their threshold (`slower`).
 */
export function problemClass(
  key: string | null | undefined,
  details: Record<string, unknown> = {},
): ProblemClass {
  if (!key) return 'slower';
  if (EXPIRY.has(key)) {
    const left = num(details.value);
    return left !== null && left < 0 ? 'broken' : 'soon';
  }
  if (FILLS.has(key)) return num(details.fullInSeconds) !== null ? 'soon' : 'slower';
  return CLASS_OF.get(key) ?? 'slower';
}

/** Application findings about a date ahead: they fill or expire by an estimate. */
const FINDING_SOON = new Set([
  'slot_retains_wal',
  'slot_fills_disk',
  'binlog_fills_disk',
  'sequence_near_max',
  'wraparound_risk',
  'oplog_window_short',
  'certificate_expiring',
]);

/**
 * An application that needs a look without an alert of its own: one that WatchLog can't reach
 * or whose finding is critical is broken; a warning is something past its limit that works.
 */
export function applicationClass(health: string, code: string | null): ProblemClass {
  if (code && FINDING_SOON.has(code)) return 'soon';
  return health === 'critical' ? 'broken' : 'slower';
}
