// SPDX-License-Identifier: AGPL-3.0-only
// A monitored service's default alert rules (SPEC §4.12, slice 5): threshold rules scoped
// to that one service, created when monitoring starts. The connect drawer's "Default
// alerts" step turns each on or off; the ones left off stay in the rule list, ready to
// enable. Each integration adds its own (Redis memory, PostgreSQL connections) as it lands.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { insertThresholdRule } from '../alerts/rules.js';
import type { Condition } from '../alerts/defaults.js';
import type { IntegrationType } from './collector-config.js';

export interface ServiceAlertDefault {
  /** Unique across types; stored on the rule (default_key) so it can be reset. */
  key: string;
  name: string;
  metric: string;
  condition: Condition;
  forSeconds: number;
  /**
   * Warning unless set. Critical is for a service that is down or losing data; work that runs
   * long on purpose (a backup, a migration, a consumer that runs on a schedule) is a warning
   * (ADR-270: the long query, blocked session, lost group and unconsumed queue rules).
   */
  severity?: 'warning' | 'critical';
}

/** Every service, whatever its type: reachable, and quick to connect. */
const GENERIC: ServiceAlertDefault[] = [
  {
    key: 'unreachable',
    name: 'Service unreachable',
    metric: 'service.reachable.ratio',
    // A member down is a warning; none reachable is critical.
    condition: { op: '<', value: 1, critical: 0.01 },
    forSeconds: 120,
  },
  {
    key: 'slow_connect',
    name: 'Service slow to connect',
    metric: 'service.connect.time',
    condition: { op: '>', value: 0.5 },
    forSeconds: 300,
  },
];

/** Per type (SPEC §4.12): added to the generic ones. */
const BY_TYPE: Partial<Record<IntegrationType, ServiceAlertDefault[]>> = {
  redis: [
    {
      key: 'redis_memory_high',
      name: 'Redis memory above 90% of maxmemory',
      metric: 'redis.memory.ratio',
      condition: { op: '>', value: 0.9 },
      forSeconds: 300,
    },
    {
      key: 'redis_evicting',
      name: 'Redis evicting keys',
      metric: 'redis.evicted.rate',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
    },
    {
      key: 'redis_replica_down',
      name: 'Redis replica disconnected',
      metric: 'redis.replica.down',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'redis_save_failed',
      name: 'Redis save failed',
      metric: 'redis.save.failed',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
      severity: 'critical',
    },
    {
      key: 'redis_blocked_clients',
      name: 'Redis clients blocked',
      metric: 'redis.blocked_clients',
      condition: { op: '>', value: 0 },
      forSeconds: 120,
    },
    // 1.4 (ADR-247).
    {
      key: 'redis_evicting_new',
      name: 'Redis evicting keys where it evicted none the day before',
      metric: 'redis.evicted.new',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
    },
    {
      key: 'redis_main_thread_busy',
      name: 'Redis main thread saturated',
      metric: 'redis.main_thread.busy',
      condition: { op: '>', value: 0.9 },
      forSeconds: 300,
      severity: 'critical',
    },
    {
      key: 'redis_stream_orphaned',
      name: 'Redis stream group with lag and no consumer',
      metric: 'redis.stream.orphaned',
      condition: { op: '>', value: 0 },
      forSeconds: 120,
    },
    {
      key: 'redis_client_buffer',
      name: 'Redis client near its output-buffer limit',
      metric: 'redis.client.buffer_ratio',
      condition: { op: '>', value: 0.8 },
      forSeconds: 60,
    },
  ],
  postgres: [
    {
      key: 'postgres_connections_high',
      name: 'PostgreSQL connections above 90% of max_connections',
      metric: 'postgres.connections.ratio',
      condition: { op: '>', value: 0.9 },
      forSeconds: 300,
    },
    {
      key: 'postgres_long_query',
      name: 'PostgreSQL query running over 5 minutes',
      metric: 'postgres.query.longest',
      condition: { op: '>', value: 300 },
      forSeconds: 0,
    },
    {
      key: 'postgres_replication_lag',
      name: 'PostgreSQL replication lag above 30 s',
      metric: 'postgres.replication.lag',
      condition: { op: '>', value: 30 },
      forSeconds: 120,
    },
    {
      key: 'postgres_xid_age',
      name: 'PostgreSQL transaction ID age above 1,500 M',
      metric: 'postgres.xid.age',
      condition: { op: '>', value: 1_500_000_000 },
      forSeconds: 0,
      severity: 'critical',
    },
    {
      key: 'postgres_deadlocks',
      name: 'PostgreSQL deadlocks detected',
      metric: 'postgres.deadlocks.rate',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
    },
    // 1.2 (ADR-245): few and precise.
    {
      key: 'postgres_blocking',
      name: 'PostgreSQL session blocked over 1 minute',
      metric: 'postgres.blocked.longest',
      condition: { op: '>', value: 60 },
      forSeconds: 0,
    },
    {
      key: 'postgres_long_transaction',
      name: 'PostgreSQL transaction open over 30 minutes',
      metric: 'postgres.xact.oldest',
      condition: { op: '>', value: 1800 },
      forSeconds: 0,
    },
    {
      key: 'postgres_statement_slower',
      name: 'PostgreSQL statement far slower than usual',
      metric: 'postgres.statement.slower',
      condition: { op: '>', value: 3 },
      forSeconds: 600,
    },
    {
      key: 'postgres_slot_fills_disk',
      name: 'PostgreSQL replication slot fills the disk within a day',
      metric: 'postgres.slot.fill_eta',
      condition: { op: '<', value: 86_400 },
      forSeconds: 600,
      severity: 'critical',
    },
    {
      key: 'postgres_sequence_high',
      name: 'PostgreSQL sequence above 90% of its maximum',
      metric: 'postgres.sequence.used',
      condition: { op: '>', value: 0.9 },
      forSeconds: 0,
    },
  ],
  mysql: [
    {
      key: 'mysql_connections_high',
      name: 'MySQL connections above 90% of max_connections',
      metric: 'mysql.connections.ratio',
      condition: { op: '>', value: 0.9 },
      forSeconds: 300,
    },
    {
      key: 'mysql_long_query',
      name: 'MySQL query running over 5 minutes',
      metric: 'mysql.query.longest',
      condition: { op: '>', value: 300 },
      forSeconds: 0,
    },
    {
      key: 'mysql_replication_stopped',
      name: 'MySQL replication stopped',
      metric: 'mysql.replication.stopped',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'mysql_replication_lag',
      name: 'MySQL replication lag above 30 s',
      metric: 'mysql.replication.lag',
      condition: { op: '>', value: 30 },
      forSeconds: 120,
    },
    {
      key: 'mysql_deadlocks',
      name: 'MySQL deadlocks detected',
      metric: 'mysql.deadlocks.rate',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
    },
    // 1.2 (ADR-245). A key near its maximum isn't readable with the documented grants (Step 0).
    {
      key: 'mysql_blocking',
      name: 'MySQL session blocked over 1 minute',
      metric: 'mysql.blocked.longest',
      condition: { op: '>', value: 60 },
      forSeconds: 0,
    },
    {
      key: 'mysql_long_transaction',
      name: 'MySQL transaction open over 30 minutes',
      metric: 'mysql.xact.oldest',
      condition: { op: '>', value: 1800 },
      forSeconds: 0,
    },
    {
      key: 'mysql_statement_slower',
      name: 'MySQL statement far slower than usual',
      metric: 'mysql.statement.slower',
      condition: { op: '>', value: 3 },
      forSeconds: 600,
    },
    {
      key: 'mysql_binlog_fills_disk',
      name: 'MySQL binary logs fill the disk within a day',
      metric: 'mysql.binlog.fill_eta',
      condition: { op: '<', value: 86_400 },
      forSeconds: 600,
      severity: 'critical',
    },
  ],
  mongodb: [
    {
      key: 'mongodb_no_primary',
      name: 'MongoDB replica set has no primary',
      metric: 'mongodb.primary.missing',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'mongodb_replication_lag',
      name: 'MongoDB replication lag above 30 s',
      metric: 'mongodb.replication.lag',
      condition: { op: '>', value: 30 },
      forSeconds: 120,
    },
    {
      key: 'mongodb_member_down',
      name: 'MongoDB replica set member down',
      metric: 'mongodb.members.down',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'mongodb_slow_ops',
      name: 'MongoDB slow operations above 20 a minute',
      metric: 'mongodb.slow_ops.rate',
      condition: { op: '>', value: 20 },
      forSeconds: 300,
    },
    {
      key: 'mongodb_oplog_window',
      // 12 h since 1.4 (24 h before; rules created then keep theirs).
      name: 'MongoDB oplog window under 12 h',
      metric: 'mongodb.oplog.window',
      condition: { op: '<', value: 43200 },
      forSeconds: 600,
    },
    // 1.4 (ADR-247).
    {
      key: 'mongodb_member_unhealthy',
      name: 'MongoDB member down or more than 60 s behind',
      metric: 'mongodb.members.unhealthy',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    // 1.11.2: "above 0" fired on a healthy 8.0 server (a few microseconds a second of
    // application-thread eviction read as "0/s"). 8.0 counts time, older versions pages: two
    // rules, each with a threshold that means pressure.
    {
      key: 'mongodb_app_eviction',
      name: 'MongoDB application threads evicting from the cache',
      metric: 'mongodb.cache.app_eviction',
      condition: { op: '>', value: 0.05 },
      forSeconds: 300,
    },
    {
      key: 'mongodb_app_evicted_pages',
      name: 'MongoDB application threads evicting pages from the cache',
      metric: 'mongodb.cache.app_evicted_pages',
      condition: { op: '>', value: 1 },
      forSeconds: 300,
    },
    {
      key: 'mongodb_collscan_rate',
      name: 'MongoDB collection scans above 100 a minute',
      metric: 'mongodb.collscan.rate',
      condition: { op: '>', value: 100 },
      forSeconds: 300,
    },
  ],
  // 1.5 (ADR-251): few and precise; from the logs where they're read, else ingress-nginx's
  // metrics or eBPF.
  nginx: [
    {
      key: 'nginx_5xx_high',
      name: 'Nginx 5xx above 5%',
      metric: 'nginx.5xx.ratio',
      condition: { op: '>', value: 0.05 },
      forSeconds: 300,
      severity: 'critical',
    },
    {
      key: 'nginx_upstream_down',
      name: 'Nginx upstream with no server answering',
      metric: 'nginx.upstream.down',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'nginx_latency_vs_usual',
      name: 'Nginx p95 over twice its usual',
      metric: 'nginx.latency.vs_usual',
      condition: { op: '>', value: 2 },
      forSeconds: 600,
    },
    {
      key: 'nginx_connections_dropped',
      name: 'Nginx drops connections',
      metric: 'nginx.connections.dropped',
      condition: { op: '>', value: 0 },
      forSeconds: 120,
    },
    {
      key: 'nginx_reload_failed',
      name: 'Nginx reload or start failed',
      metric: 'nginx.reload.failed',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
      severity: 'critical',
    },
    {
      key: 'nginx_certificate_expiring',
      name: 'Nginx certificate expires within 14 days',
      metric: 'nginx.certificate.expiry',
      condition: { op: '<', value: 14 * 86_400 },
      forSeconds: 0,
    },
    {
      key: 'nginx_ratelimit_high',
      name: 'Nginx rate-limit rejections above the usual',
      metric: 'nginx.ratelimit.vs_usual',
      condition: { op: '>', value: 3 },
      forSeconds: 600,
    },
  ],
  traefik: [
    {
      key: 'traefik_5xx_high',
      name: 'Traefik 5xx above 5%',
      metric: 'traefik.5xx.ratio',
      condition: { op: '>', value: 0.05 },
      forSeconds: 300,
      severity: 'critical',
    },
    {
      key: 'traefik_latency_high',
      name: 'Traefik p95 above 1 s',
      metric: 'traefik.latency.p95',
      condition: { op: '>', value: 1 },
      forSeconds: 300,
    },
    {
      key: 'traefik_no_server_up',
      name: 'Traefik service with no server up',
      metric: 'traefik.services.down',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'traefik_certificate_expiring',
      name: 'Traefik certificate expires within 14 days',
      metric: 'traefik.certificate.expiry',
      condition: { op: '<', value: 14 * 86_400 },
      forSeconds: 0,
    },
    {
      key: 'traefik_config_reload_failed',
      name: "Traefik's last configuration reload failed",
      metric: 'traefik.config.reload_failed',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
    },
  ],
  kafka: [
    {
      key: 'kafka_offline_partitions',
      name: 'Kafka partitions offline',
      metric: 'kafka.partitions.offline',
      condition: { op: '>', value: 0 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'kafka_under_replicated',
      name: 'Kafka partitions under-replicated',
      metric: 'kafka.partitions.under_replicated',
      condition: { op: '>', value: 0 },
      forSeconds: 300,
    },
    {
      key: 'kafka_broker_down',
      name: 'Kafka broker down',
      metric: 'service.reachable.ratio',
      condition: { op: '<', value: 1 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'kafka_group_lag_growing',
      name: 'Kafka consumer group lag growing',
      metric: 'kafka.group.lag.growth',
      condition: { op: '>', value: 0 },
      forSeconds: 600,
    },
    {
      key: 'kafka_group_lost',
      name: 'Kafka consumer group lost its members',
      metric: 'kafka.group.lost',
      condition: { op: '>', value: 0 },
      forSeconds: 300,
    },
  ],
  rabbitmq: [
    {
      key: 'rabbitmq_queue_unconsumed',
      name: 'RabbitMQ queue growing with no consumers',
      metric: 'rabbitmq.queue.unconsumed',
      condition: { op: '>', value: 0 },
      forSeconds: 300,
    },
    {
      key: 'rabbitmq_alarm',
      name: 'RabbitMQ memory or disk alarm',
      metric: 'rabbitmq.alarms',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
      severity: 'critical',
    },
    {
      key: 'rabbitmq_unacked_high',
      name: 'RabbitMQ unacked messages above 10,000',
      metric: 'rabbitmq.messages.unacked',
      condition: { op: '>', value: 10_000 },
      forSeconds: 300,
    },
    {
      key: 'rabbitmq_node_down',
      name: 'RabbitMQ node down',
      metric: 'service.reachable.ratio',
      condition: { op: '<', value: 1 },
      forSeconds: 60,
      severity: 'critical',
    },
    {
      key: 'rabbitmq_dead_letters',
      name: 'RabbitMQ dead letters growing',
      metric: 'rabbitmq.dead_lettered.rate',
      condition: { op: '>', value: 0 },
      forSeconds: 300,
    },
    // 1.1.0: a growing queue that takes a node to its memory watermark within the hour.
    {
      key: 'rabbitmq_watermark_soon',
      name: 'RabbitMQ queue reaches the memory watermark within an hour',
      metric: 'rabbitmq.queue.watermark_eta',
      condition: { op: '<', value: 3600 },
      forSeconds: 300,
    },
  ],
  // PHP-FPM (ADR-212): out of workers first; a queue and a pool that is always busy next.
  'php-fpm': [
    {
      key: 'phpfpm_max_children_reached',
      name: 'PHP-FPM reached pm.max_children',
      metric: 'php-fpm.max_children_reached.increase',
      condition: { op: '>', value: 0 },
      forSeconds: 0,
    },
    {
      key: 'phpfpm_listen_queue',
      name: 'PHP-FPM requests waiting for a worker',
      metric: 'php-fpm.listen_queue',
      condition: { op: '>', value: 0 },
      forSeconds: 300,
    },
    {
      key: 'phpfpm_busy',
      name: 'PHP-FPM workers above 90% busy',
      metric: 'php-fpm.processes.busy_ratio',
      condition: { op: '>', value: 0.9 },
      forSeconds: 600,
    },
  ],
};

/** A default by its key, for "Reset to default". */
export function alertDefaultByKey(key: string): ServiceAlertDefault | undefined {
  return [...GENERIC, ...Object.values(BY_TYPE).flat()].find((d) => d.key === key);
}

export function alertDefaultsFor(type: IntegrationType): ServiceAlertDefault[] {
  return [...GENERIC, ...(BY_TYPE[type] ?? [])];
}

/**
 * Creates the service's default rules; those in `enabled` start on. They notify the
 * organization's channels, as a new rule in the rule editor does.
 */
export async function createServiceRules(
  db: Database,
  orgId: string,
  svc: { id: string; clusterId: string; type: IntegrationType },
  enabled: readonly string[],
): Promise<number> {
  const defaults = alertDefaultsFor(svc.type);
  const channels = await db
    .selectFrom('alert_channels')
    .select('id')
    .where('org_id', '=', orgId)
    .execute();
  for (const d of defaults) {
    await insertThresholdRule(db, orgId, {
      name: d.name,
      metric: d.metric,
      clusterId: svc.clusterId,
      scope: { service: svc.id },
      condition: d.condition,
      forSeconds: d.forSeconds,
      severity: d.severity ?? 'warning',
      enabled: enabled.includes(d.key),
      defaultKey: d.key,
      channelIds: channels.map((c) => c.id),
    });
  }
  return defaults.filter((d) => enabled.includes(d.key)).length;
}

/**
 * The defaults a type gained after a service's rules were made (1.2: blocking sessions, long
 * transactions…), for the seed only: a service monitored through the seed gets each one once,
 * on when the seed lists it. Services added by hand keep the rules they were given (the new
 * defaults stay one click away on their Alerts tab), so nobody gets alerts they didn't ask for.
 * Returns the keys added.
 */
export async function addMissingDefaults(
  db: Database,
  orgId: string,
  svc: { id: string; clusterId: string; type: IntegrationType },
  enabled: readonly string[],
  skip: ReadonlySet<string>,
): Promise<string[]> {
  const have = new Set(
    (
      await db
        .selectFrom('alert_rules')
        .select('default_key')
        .where('org_id', '=', orgId)
        .where(sql<boolean>`scope->>'service' = ${svc.id}`)
        .execute()
    ).map((r) => r.default_key),
  );
  const missing = alertDefaultsFor(svc.type).filter((d) => !have.has(d.key) && !skip.has(d.key));
  if (!missing.length) return [];
  const channels = await db
    .selectFrom('alert_channels')
    .select('id')
    .where('org_id', '=', orgId)
    .execute();
  for (const d of missing) {
    await insertThresholdRule(db, orgId, {
      name: d.name,
      metric: d.metric,
      clusterId: svc.clusterId,
      scope: { service: svc.id },
      condition: d.condition,
      forSeconds: d.forSeconds,
      severity: d.severity ?? 'warning',
      enabled: enabled.includes(d.key),
      defaultKey: d.key,
      channelIds: channels.map((c) => c.id),
    });
  }
  return missing.map((d) => d.key);
}

/** Removes the rules scoped to a service that is no longer monitored. */
export async function deleteServiceRules(db: Database, orgId: string, serviceId: string) {
  await db
    .deleteFrom('alert_rules')
    .where('org_id', '=', orgId)
    .where('type', '=', 'threshold')
    .where(sql<boolean>`scope->>'service' = ${serviceId}`)
    .execute();
}
