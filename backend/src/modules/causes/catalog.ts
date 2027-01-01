// SPDX-License-Identifier: AGPL-3.0-only
// The cause catalog (ADR-150): the rule codes in tie-break order. Apart from rules.ts so that
// ranking and the rules can use it without an import cycle.
/** ADR-150's catalog, in tie-break order. */
export const CATALOG = [
  'dependency_down',
  'bad_change',
  'oom_limit',
  'crash_exit',
  'image_pull',
  'unschedulable',
  'node_or_host',
  // 0.16 (ADR-233): the switch port, uplink or device a server or node sits behind.
  'network_port',
  'application_finding',
  // 0.10 (ADR-225): an expired or wrong certificate where a failing edge arrives.
  'certificate_bad',
  'connection_refused',
  'dns_nxdomain',
  'cpu_throttled',
  'job_failed',
  // 1.28 (ADR-337): it can't start, its checks fail, the cluster refuses it, its disk, its load.
  'config_missing',
  'volume_pending',
  'volume_mount',
  'start_command',
  'start_identity',
  'start_timeout',
  'quota_exceeded',
  'admission_denied',
  'volume_full',
  'signal_crash',
  'liveness_killed',
  'readiness_failing',
  'dns_failing',
  'hpa_at_max',
  'traffic_surge',
  'packet_loss',
  // 1.29 (ADR-338): what the program wrote before it stopped.
  'port_in_use',
  'permission_denied',
  'auth_failed',
  'schema_missing',
  'file_missing',
  'env_missing',
  'config_invalid',
  'tls_error',
  'fd_exhausted',
  'heap_exhausted',
  'connect_timeout',
  // 1.30 (ADR-339): what the machine under it has run out of or waits for.
  'inodes_full',
  'disk_read_only',
  'conntrack_full',
  'accept_queue_full',
  'clock_wrong',
  'disk_slow',
  'fd_limit_near',
  'memory_thrash',
  // ADR-187: the egress alerts' own rule, asked only for them.
  'change_before_egress',
] as const;
export type RuleCode = (typeof CATALOG)[number];

export const catalogIndex = (code: string) => {
  const i = (CATALOG as readonly string[]).indexOf(code);
  return i < 0 ? CATALOG.length : i;
};

/**
 * The egress alerts (ADR-187): change_before_egress is asked for them alone, and their symptom
 * is the first connection (the alert's start), not when it fired.
 */
export const EGRESS_ALERT_KEYS: ReadonlySet<string> = new Set([
  'egress.new_destination',
  'egress.raw_ip',
  'egress.large_upload_new',
  'egress.shut_open',
]);
