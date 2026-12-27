// SPDX-License-Identifier: AGPL-3.0-only
import { nginxExpr, type NginxSource } from './nginx.js';
// Curated metrics for POST /query/range (ADR-028). Templates are fixed MetricsQL;
// user input only ever becomes escaped label values. cluster_id is enforced by
// VictoriaMetrics (extra_label), never by these templates.

/** Traefik's entrypoints that carry users' traffic: not its metrics or API entrypoints. */
const TRAEFIK_EP = 'entrypoint!~"metrics|traefik"';

export type Unit =
  'ratio' | 'bytes' | 'bytes_per_second' | 'cores' | 'load' | 'count' | 'seconds' | 'per_second';
export type Agg = 'sum' | 'avg' | 'max' | 'min';

export interface QueryScope {
  host?: string;
  container?: string;
  composeProject?: string;
  /** Kubernetes scope (ADR-062): node agents label host series with `node`. */
  node?: string;
  namespace?: string;
  /** Namespace filter of the top bar (any of these). */
  namespaces?: string[];
  pod?: string;
  workloadKind?: string;
  workload?: string;
  /** Exactly these pods (a resolved label selector, ADR-085). */
  pods?: string[];
  /** A server's systemd service (ADR-208): its series carry unit=<name>. */
  unit?: string;
  /** A server's process group (ADR-208): its series carry group=<name>. */
  group?: string;
  /** A monitored service (SPEC §4.12): the collector labels its series service=<id>. */
  service?: string;
  /** Every monitored service of a type: the collector labels them service_type=<type>. */
  serviceType?: string;
  /** One RabbitMQ queue (1.1.0): its series carry vhost and queue. */
  vhost?: string;
  queue?: string;
  /**
   * One database statement (1.2): PostgreSQL's series carry queryid, MySQL's digest; the
   * label follows the metric (resolveScope).
   */
  statement?: string;
  statementLabel?: 'queryid' | 'digest' | 'shape';
  /** One database table (1.2): its series carry db and table ("db/schema.table"). */
  table?: string;
  /**
   * The free bytes of a database's data volume (1.2, resolved from its target): a scalar
   * expression the fill-the-disk metrics divide by the growth of what they keep.
   */
  freeBytes?: string;
  /**
   * Nginx services whose numbers come from eBPF (resolved from the database by
   * resolveScope): their series carry the workload, not the service id.
   */
  nginx?: NginxSource[];
}

interface Entry {
  unit: Unit;
  /** Aggregation used when the request does not choose one. */
  agg: Agg;
  expr: (
    sel: (...extra: string[]) => string,
    rate: string,
    agg: Agg,
    scope: QueryScope,
    /** The step as a window (`60s`): a counter's increase in it is one point's count. */
    step: string,
  ) => string;
}

/** The units cron jobs run under: they stay active while their jobs come and go. */
const CRON_UNITS = 'cron.service|crond.service|anacron.service|atd.service';
/** A group started more often than this in the last hour is never "gone" (process.gone). */
const GONE_MAX_STARTS = 30;

const ENTRIES = {
  'host.cpu.utilization': {
    unit: 'ratio',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host) (rate(watchlog_node_cpu_seconds_total${s('mode!="idle"')}[${r}])) / ${a} by (host) (rate(watchlog_node_cpu_seconds_total${s()}[${r}]))`,
  },
  'host.memory.used': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (host) (watchlog_node_memory_bytes${s('state="total"')}) - ${a} by (host) (watchlog_node_memory_bytes${s('state="available"')})`,
  },
  'host.memory.utilization': {
    unit: 'ratio',
    agg: 'sum',
    expr: (s, _r, a) =>
      `1 - ${a} by (host) (watchlog_node_memory_bytes${s('state="available"')}) / ${a} by (host) (watchlog_node_memory_bytes${s('state="total"')})`,
  },
  'host.load1': {
    unit: 'load',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host) (watchlog_node_load1${s()})`,
  },
  'host.network.bytes': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) => `${a} by (host, dir) (rate(watchlog_node_network_bytes_total${s()}[${r}]))`,
  },
  'host.disk.io': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) => `${a} by (host, dir) (rate(watchlog_node_disk_io_bytes_total${s()}[${r}]))`,
  },
  'host.filesystem.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `1 - ${a} by (host, mount) (watchlog_node_filesystem_bytes${s('state="avail"')}) / ${a} by (host, mount) (watchlog_node_filesystem_bytes${s('state="size"')})`,
  },
  /** ADR-339: the share of a filesystem's inodes in use: at 1 no file can be made. */
  'host.filesystem.inodes': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, mount) (watchlog_node_filesystem_inodes_used_ratio${s()})`,
  },
  /**
   * ADR-339: 1 while a filesystem that was written to within the hour is read-only, 0.5 when it
   * has been read-only for longer (one mounted that way on purpose always is), else 0.
   */
  'host.filesystem.readonly': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, mount) (watchlog_node_filesystem_readonly${s()} * (1 - 0.5 * min_over_time(watchlog_node_filesystem_readonly${s()}[1h])))`,
  },
  'host.root_filesystem.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `1 - ${a} by (host) (watchlog_node_filesystem_bytes${s('mount="/"', 'state="avail"')}) / ${a} by (host) (watchlog_node_filesystem_bytes${s('mount="/"', 'state="size"')})`,
  },
  /** ADR-339: the share of the kernel's connection table in use: at 1 new connections are dropped. */
  'host.conntrack.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host) (watchlog_node_conntrack_used_ratio${s()})`,
  },
  'container.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, container) (rate(watchlog_container_cpu_seconds_total${s()}[${r}]))`,
  },
  'container.cpu.throttled': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, container) (rate(watchlog_container_cpu_throttled_seconds_total${s()}[${r}]))`,
  },
  /**
   * The share of the time a container is throttled at its CPU limit: its throttled seconds a
   * second, at most 1 (ADR-154's share; the agent has no CFS period counter). The most
   * throttled one when several match.
   */
  'container.cpu.throttled_share': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r, a) =>
      `${a} by (host, container) (clamp_max(rate(watchlog_container_cpu_throttled_seconds_total${s()}[${r}]), 1))`,
  },
  'container.cpu.limit': {
    unit: 'cores',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, container) (watchlog_container_cpu_limit_cores${s()})`,
  },
  'container.memory.working_set': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (host, container) (watchlog_container_memory_working_set_bytes${s()})`,
  },
  'container.memory.limit': {
    unit: 'bytes',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, container) (watchlog_container_memory_limit_bytes${s()})`,
  },
  'container.network.bytes': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, container, dir) (rate(watchlog_container_network_bytes_total${s()}[${r}]))`,
  },
  'container.fs.io': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, container, dir) (rate(watchlog_container_fs_io_bytes_total${s()}[${r}]))`,
  },
  'container.restarts': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, container) (watchlog_container_restarts_total${s()})`,
  },
  /** OOM kills (Docker's oom events) since the container started: a counter. */
  'container.oom_kills': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, container) (watchlog_container_oom_events_total${s()})`,
  },
  /**
   * DNS lookups answered NXDOMAIN, per second, by the client that looked up (eBPF, ADR-113;
   * search-path misses are counted apart and left out): when a name stopped resolving.
   */
  'dns.nxdomain.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r) =>
      `sum by (namespace, workload_kind, workload, host, container, compose_project, compose_service) (rate(watchlog_dns_requests_total${s('rcode="NXDOMAIN"')}[${r}]))`,
  },
  /** Lookups the DNS server failed or didn't answer (ADR-337: dns_failing). */
  'dns.unanswered.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r) =>
      `sum by (namespace, workload_kind, workload, host, container, compose_project, compose_service) (rate(watchlog_dns_requests_total${s('rcode=~"SERVFAIL|timeout"')}[${r}]))`,
  },
  /** Restarts within the last 10 minutes (the Docker restart rule, ADR-072). */
  'container.restarts.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, container) (increase(watchlog_container_restarts_total${s()}[10m]))`,
  },
  // Servers (ADR-208): systemd services ("unit", since `service.*` names Applications) and
  // process groups, by the server (host) they run on.
  'unit.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, unit) (rate(watchlog_service_cpu_seconds_total${s()}[${r}]))`,
  },
  /** The share of the time a unit is throttled at its CPUQuota (as for containers). */
  'unit.cpu.throttled_share': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r, a) =>
      `${a} by (host, unit) (clamp_max(rate(watchlog_service_cpu_throttled_seconds_total${s()}[${r}]), 1))`,
  },
  'unit.cpu.limit': {
    unit: 'cores',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, unit) (watchlog_service_cpu_limit_cores${s()})`,
  },
  'unit.memory.working_set': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (host, unit) (watchlog_service_memory_working_set_bytes${s()})`,
  },
  'unit.memory.limit': {
    unit: 'bytes',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, unit) (watchlog_service_memory_limit_bytes${s()})`,
  },
  /** Memory used against MemoryMax, for units that have one. */
  'unit.memory.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit) (watchlog_service_memory_working_set_bytes${s()} / on (host, unit) watchlog_service_memory_limit_bytes${s()})`,
  },
  'unit.io': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, unit, dir) (rate(watchlog_service_io_bytes_total${s()}[${r}]))`,
  },
  'unit.tasks': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (host, unit) (watchlog_service_tasks${s()})`,
  },
  // Certificates and scheduled jobs (0.10, ADR-224), for Servers and Kubernetes alike: an
  // endpoint keeps its series across a renewal (cert_id is the identity, not the fingerprint).
  /** Seconds until the certificate expires (negative once it has). */
  'cert.expires_in': {
    unit: 'seconds',
    agg: 'min',
    expr: (s, _r, a) =>
      `${a} by (host, cert, cert_id) (watchlog_cert_expires_at_seconds${s()} - time())`,
  },
  /** 1 while the certificate has a problem: problem="name" (mismatch) or "chain" (incomplete). */
  'cert.problem': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, cert, cert_id, problem) (watchlog_cert_problem${s()})`,
  },
  /** A scheduled job's failed runs in a row (0 after a good run). */
  'job.failed_streak': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, namespace, job, job_id, kind) (watchlog_job_failed_streak${s()})`,
  },
  /** Runs a scheduled job missed since its last good one (the server up, the job not run). */
  'job.missed_runs': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, namespace, job, job_id, kind) (watchlog_job_missed_runs${s()})`,
  },
  /** 1 while a job runs, or last ran, 3 times its usual duration and 5 minutes more. */
  'job.slow': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, namespace, job, job_id, kind) (watchlog_job_slow${s()})`,
  },
  /** systemd's restarts of the unit (NRestarts), since it was loaded. */
  'unit.restarts': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, unit) (watchlog_service_restarts_total${s()})`,
  },
  'unit.restarts.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit) (increase(watchlog_service_restarts_total${s()}[10m]))`,
  },
  /** 1 while the unit is failed (systemd's ActiveState). */
  'unit.failed': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (host, unit) (watchlog_service_state${s('state="failed"')})`,
  },
  /** Its main process's non-zero and signal exits within the last 10 minutes (eBPF). */
  'unit.exits.failed.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit) (sum by (host, unit) (increase(watchlog_service_exits_total${s('exit=~"error|signal"')}[10m])))`,
  },
  /** OOM kills within the last 10 minutes: eBPF's, or the cgroup's where eBPF is off. */
  'unit.oom_kills.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit) (increase(watchlog_service_oom_kills_total${s()}[10m]) or increase(watchlog_service_oom_events_total${s()}[10m]))`,
  },
  /** systemd restarts or failed exits in the last 10 minutes, whichever is higher: a crash loop at 3. */
  'unit.crashes.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s) => {
      const restarts = `sum by (host, unit) (increase(watchlog_service_restarts_total${s()}[10m]))`;
      const exits = `sum by (host, unit) (increase(watchlog_service_exits_total${s('exit=~"error|signal"')}[10m]))`;
      return `((${restarts}) >= (${exits})) or (${exits}) or (${restarts})`;
    },
  },
  // Per-step counts for the workload page's charts (each point is its own step, so an event
  // is drawn once; the `.increase` keys above count a trailing 10 minutes, for rules).
  /** systemd restarts of the unit in each step. */
  'unit.restarts.step': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a, _sc, st) =>
      `${a} by (host, unit) (increase(watchlog_service_restarts_total${s()}[${st}]))`,
  },
  /** Its main process's non-zero and signal exits in each step (eBPF). */
  'unit.exits.failed.step': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a, _sc, st) =>
      `${a} by (host, unit) (sum by (host, unit) (increase(watchlog_service_exits_total${s('exit=~"error|signal"')}[${st}])))`,
  },
  /** OOM kills in each step: eBPF's, or the cgroup's where eBPF is off. */
  'unit.oom_kills.step': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a, _sc, st) =>
      `${a} by (host, unit) (increase(watchlog_service_oom_kills_total${s()}[${st}]) or increase(watchlog_service_oom_events_total${s()}[${st}]))`,
  },
  'process.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (host, unit, group) (rate(watchlog_process_group_cpu_seconds_total${s()}[${r}]))`,
  },
  'process.memory.rss': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (host, unit, group) (watchlog_process_group_memory_rss_bytes${s()})`,
  },
  'process.instances': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (host, unit, group) (watchlog_process_group_instances${s()})`,
  },
  'process.threads': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (host, unit, group) (watchlog_process_group_threads${s()})`,
  },
  'process.open_files': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (host, unit, group) (watchlog_process_group_open_files${s()})`,
  },
  /** New processes within the last 10 minutes: restarts, for groups without a unit. */
  'process.starts.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit, group) (increase(watchlog_process_group_starts_total${s()}[10m]))`,
  },
  /** Non-zero and signal exits within the last 10 minutes (eBPF). */
  'process.exits.failed.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit, group) (sum by (host, unit, group) (increase(watchlog_process_group_exits_total${s('exit=~"error|signal"')}[10m])))`,
  },
  'process.oom_kills.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit, group) (increase(watchlog_process_group_oom_kills_total${s()}[10m]))`,
  },
  /** Processes the group started in each step. */
  'process.starts.step': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a, _sc, st) =>
      `${a} by (host, unit, group) (increase(watchlog_process_group_starts_total${s()}[${st}]))`,
  },
  /** Non-zero and signal exits in each step (eBPF). */
  'process.exits.failed.step': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a, _sc, st) =>
      `${a} by (host, unit, group) (sum by (host, unit, group) (increase(watchlog_process_group_exits_total${s('exit=~"error|signal"')}[${st}])))`,
  },
  'process.oom_kills.step': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a, _sc, st) =>
      `${a} by (host, unit, group) (increase(watchlog_process_group_oom_kills_total${s()}[${st}]))`,
  },
  /**
   * 1 for a group with no process left that ran for at least 10 minutes of the last hour
   * (the agent keeps a gone group an hour, ADR-208); a short-lived job is never "gone".
   * Only while its systemd unit still runs, or for a group with no unit: a one-off job whose
   * unit finished (a timer's oneshot, which the agent stops reporting once inactive) ended
   * normally, a failed unit has its own alert, and cron's jobs run under cron.service, which
   * never stops (0.13.0).
   * Never for processes replaced all the time (more than GONE_MAX_STARTS starts in the hour:
   * a shell loop's `sleep 1`, a command a script runs again and again), which have no process
   * left between two runs, or for PHP-FPM's pools, which start workers only when asked (an
   * ondemand pool, the status pool): PHP-FPM's master and its unit tell when it stops (1.20.0,
   * the demo's `sleep` and `pool www_status`).
   */
  'process.gone': {
    unit: 'count',
    agg: 'max',
    expr: (s) => {
      const groups = (extra: string) =>
        `max by (host, unit, group) (watchlog_process_group_instances${s('group!="other processes"', extra)})`;
      const gone = (extra: string) =>
        `((${groups(extra)} == 0) * 0 + 1 and on (host, unit, group) (sum by (host, unit, group) (sum_over_time((${groups(extra)} > bool 0)[1h:1m])) >= 10))`;
      const running = `max by (host, unit) (watchlog_service_state${s('state="active"')})`;
      const replaced = `sum by (host, unit, group) (increase(watchlog_process_group_starts_total${s()}[1h])) > ${GONE_MAX_STARTS}`;
      const pools = `max by (host, unit, group) (watchlog_process_group_instances${s('by="php-fpm"', 'group=~"pool .+"')})`;
      return `((${gone(`unit!="",unit!~"${CRON_UNITS}"`)} and on (host, unit) ${running}) or ${gone('unit=""')}) unless on (host, unit, group) (${replaced} or ${pools})`;
    },
  },
  /** Its executable replaced on disk within the last 10 minutes: a new release. */
  'process.releases.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (host, unit, group) (increase(watchlog_process_group_releases_total${s()}[10m]))`,
  },
  // Kubernetes nodes: the node agent's host series carry `node` instead of `host`.
  'node.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (node) (rate(watchlog_node_cpu_seconds_total${s('mode!="idle"')}[${r}]))`,
  },
  'node.cpu.utilization': {
    unit: 'ratio',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (node) (rate(watchlog_node_cpu_seconds_total${s('mode!="idle"')}[${r}])) / ${a} by (node) (rate(watchlog_node_cpu_seconds_total${s()}[${r}]))`,
  },
  'node.memory.used': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (node) (watchlog_node_memory_bytes${s('state="total"')}) - ${a} by (node) (watchlog_node_memory_bytes${s('state="available"')})`,
  },
  'node.memory.utilization': {
    unit: 'ratio',
    agg: 'sum',
    expr: (s, _r, a) =>
      `1 - ${a} by (node) (watchlog_node_memory_bytes${s('state="available"')}) / ${a} by (node) (watchlog_node_memory_bytes${s('state="total"')})`,
  },
  'node.load1': {
    unit: 'load',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (node) (watchlog_node_load1${s()})`,
  },
  'node.network.bytes': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) => `${a} by (node, dir) (rate(watchlog_node_network_bytes_total${s()}[${r}]))`,
  },
  'node.disk.io': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) => `${a} by (node, dir) (rate(watchlog_node_disk_io_bytes_total${s()}[${r}]))`,
  },
  'node.filesystem.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `1 - ${a} by (node, mount) (watchlog_node_filesystem_bytes${s('state="avail"')}) / ${a} by (node, mount) (watchlog_node_filesystem_bytes${s('state="size"')})`,
  },
  /** ADR-339: the share of a filesystem's inodes in use: at 1 no file can be made. */
  'node.filesystem.inodes': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (node, mount) (watchlog_node_filesystem_inodes_used_ratio${s()})`,
  },
  /**
   * ADR-339: 1 while a filesystem that was written to within the hour is read-only, 0.5 when it
   * has been read-only for longer (one mounted that way on purpose always is), else 0.
   */
  'node.filesystem.readonly': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (node, mount) (watchlog_node_filesystem_readonly${s()} * (1 - 0.5 * min_over_time(watchlog_node_filesystem_readonly${s()}[1h])))`,
  },
  'node.root_filesystem.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `1 - ${a} by (node) (watchlog_node_filesystem_bytes${s('mount="/"', 'state="avail"')}) / ${a} by (node) (watchlog_node_filesystem_bytes${s('mount="/"', 'state="size"')})`,
  },
  /**
   * 1 while a node condition is True, 0 otherwise. Only the current status has a
   * series (measured on kind: DiskPressure has status="false" only), so the other
   * statuses count as 0.
   */
  'node.condition': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (node, condition) (watchlog_kube_node_condition${s('status="true"')} or watchlog_kube_node_condition${s('status!="true"')} * 0)`,
  },
  // Kubernetes pods and their containers (container names are unique per pod only).
  'pod.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, pod) (rate(watchlog_container_cpu_seconds_total${s('pod!=""')}[${r}]))`,
  },
  'pod.memory.working_set': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (namespace, pod) (watchlog_container_memory_working_set_bytes${s('pod!=""')})`,
  },
  'pod.network.bytes': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, pod, dir) (rate(watchlog_pod_network_bytes_total${s()}[${r}]))`,
  },
  'pod.restarts': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (namespace, pod) (watchlog_kube_pod_container_restarts_total${s()})`,
  },
  /**
   * Restarts within the last 15 minutes (ADR-229): what a custom restarts rule means, so a pod
   * that stopped restarting resolves. `pod.restarts` (the count since the pod started) stays
   * for charts; it only grows, so a threshold on it never resolved.
   */
  'pod.restarts.increase': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (namespace, pod) (increase(watchlog_kube_pod_container_restarts_total${s()}[15m]))`,
  },
  'pod.container.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, pod, container) (rate(watchlog_container_cpu_seconds_total${s('pod!=""')}[${r}]))`,
  },
  'pod.container.cpu.throttled': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, pod, container) (rate(watchlog_container_cpu_throttled_seconds_total${s('pod!=""')}[${r}]))`,
  },
  'pod.container.cpu.limit': {
    unit: 'cores',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (namespace, pod, container) (watchlog_container_cpu_limit_cores${s('pod!=""')})`,
  },
  'pod.container.memory.working_set': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (namespace, pod, container) (watchlog_container_memory_working_set_bytes${s('pod!=""')})`,
  },
  'pod.container.memory.limit': {
    unit: 'bytes',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (namespace, pod, container) (watchlog_container_memory_limit_bytes${s('pod!=""')})`,
  },
  'pod.container.fs.io': {
    unit: 'bytes_per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, pod, container, dir) (rate(watchlog_container_fs_io_bytes_total${s('pod!=""')}[${r}]))`,
  },
  /**
   * Throttled CPU time per CPU time used (ADR-072). Not a share of the time: a near-idle
   * container throttled for a moment reads several times 1. The default rule reads
   * workload.container.cpu.throttled_share instead (ADR-160); kept for custom rules.
   */
  'workload.container.cpu.throttling': {
    unit: 'ratio',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, workload_kind, workload, container) (rate(watchlog_container_cpu_throttled_seconds_total${s('pod!=""')}[${r}])) / ${a} by (namespace, workload_kind, workload, container) (rate(watchlog_container_cpu_seconds_total${s('pod!=""')}[${r}]))`,
  },
  /**
   * The share of the time a workload container is throttled at its CPU limit: throttled
   * seconds a second, at most 1, of its most throttled pod (ADR-154, ADR-160).
   */
  'workload.container.cpu.throttled_share': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r, a) =>
      `${a} by (namespace, workload_kind, workload, container) (clamp_max(rate(watchlog_container_cpu_throttled_seconds_total${s('pod!=""')}[${r}]), 1))`,
  },
  'workload.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace, workload_kind, workload) (rate(watchlog_container_cpu_seconds_total${s('pod!=""')}[${r}]))`,
  },
  'workload.memory.working_set': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (namespace, workload_kind, workload) (watchlog_container_memory_working_set_bytes${s('pod!=""')})`,
  },
  // The requests a workload (Kubernetes) or container (Docker) serves (v0.8 slice 2, ADR-196):
  // the service map's HTTP/1.x series (ADR-139), seen from the callers' side and grouped by
  // the destination, so the subject is the server. Its scope names the destination.
  'workload.http.requests.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (_s, r, a, scope) =>
      `${a} by (${HTTP_DST}) (rate(watchlog_http_requests_total${dstSel(scope)}[${r}]))`,
  },
  /** The share of the requests answered 5xx; no series while nothing is served. */
  'workload.http.errors.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (_s, r, _a, scope) =>
      `sum by (${HTTP_DST}) (rate(watchlog_http_requests_total${dstSel(scope, 'class="5xx"')}[${r}])) / (sum by (${HTTP_DST}) (rate(watchlog_http_requests_total${dstSel(scope)}[${r}])) > 0)`,
  },
  'workload.http.latency.p95': {
    unit: 'seconds',
    agg: 'max',
    expr: (_s, r, _a, scope) =>
      `histogram_quantile(0.95, sum by (${HTTP_DST}, le) (rate(watchlog_http_request_duration_seconds_bucket${dstSel(scope)}[${r}])))`,
  },
  'namespace.cpu.usage': {
    unit: 'cores',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (namespace) (rate(watchlog_container_cpu_seconds_total${s('pod!=""')}[${r}]))`,
  },
  'namespace.memory.working_set': {
    unit: 'bytes',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (namespace) (watchlog_container_memory_working_set_bytes${s('pod!=""')})`,
  },
  'pvc.utilization': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (namespace, persistentvolumeclaim) (watchlog_pod_volume_bytes${s('state="used"')}) / ${a} by (namespace, persistentvolumeclaim) (watchlog_pod_volume_bytes${s('state="capacity"')})`,
  },
  /**
   * Share of TCP connections that failed, per source and destination (Phase 4,
   * ADR-102). Only edges with at least 3 connections a minute count, so one refused
   * connection on an idle edge is not 100 %.
   */
  'flow.failed.ratio': {
    unit: 'ratio',
    agg: 'sum',
    expr: (s, r) => {
      // `host` is a server's own label (Kubernetes series carry `node`, so a cluster's edges
      // still sum over its nodes): a unit's name alone doesn't say which server it runs on.
      const by =
        'host, namespace, workload_kind, workload, container, dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst_service, dst';
      // A share is at most 1: the two counters are scraped apart, so the failed rate can
      // come out a little above the total (an alert read "102% of connections failed").
      return `clamp_max(sum by (${by}) (rate(watchlog_flow_connect_failed_total${s()}[${r}])) / (sum by (${by}) (rate(watchlog_flow_connections_total${s()}[${r}])) > 0.05), 1)`;
    },
  },
  /**
   * Monitored services (v0.3, SPEC §4.12), on Kubernetes and Docker alike: the share of a
   * service's members its collector reaches, and how long it takes to connect. Each
   * integration adds its own keys (redis.*, postgres.*) as it lands.
   */
  'service.reachable.ratio': {
    unit: 'ratio',
    agg: 'avg',
    expr: (s) =>
      `sum by (service, service_type) (watchlog_integration_up${s()}) / count by (service, service_type) (watchlog_integration_up${s()})`,
  },
  'service.connect.time': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type) (watchlog_integration_connect_seconds${s()})`,
  },
  // Redis (v0.3 slice 7, SPEC §4.12): per member where a member can differ.
  'redis.memory.used': {
    unit: 'bytes',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, member) (watchlog_redis_memory_used_bytes${s()})`,
  },
  'redis.memory.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_redis_memory_used_bytes${s()}) / (max by (service, service_type, member) (watchlog_redis_memory_max_bytes${s()}) > 0)`,
  },
  'redis.hit.ratio': {
    unit: 'ratio',
    agg: 'avg',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(watchlog_redis_keyspace_hits_total${s()}[${r}])) / (sum by (service, service_type) (rate(watchlog_redis_keyspace_hits_total${s()}[${r}])) + sum by (service, service_type) (rate(watchlog_redis_keyspace_misses_total${s()}[${r}])) > 0)`,
  },
  'redis.ops.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_redis_commands_processed_total${s()}[${r}]))`,
  },
  'redis.evicted.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_redis_evicted_keys_total${s()}[${r}]))`,
  },
  'redis.connected_clients': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (service, service_type) (watchlog_redis_connected_clients${s()})`,
  },
  'redis.blocked_clients': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (service, service_type) (watchlog_redis_blocked_clients${s()})`,
  },
  /** 1 when a replica's link to its primary is down, or a primary sees a replica offline. */
  'redis.replica.down': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type) ((1 - watchlog_redis_master_link_up${s()}) or (1 - watchlog_redis_replica_online${s()}))`,
  },
  /** 1 when the last RDB save or AOF write failed. */
  'redis.save.failed': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type) ((1 - watchlog_redis_rdb_last_save_ok${s()}) or (1 - watchlog_redis_aof_last_write_ok${s()}))`,
  },
  // 1.4 (ADR-247): evictions where there were none, the main thread, streams, buffers.
  /** Keys evicted a second, on an instance that evicted none the day before. */
  'redis.evicted.new': {
    unit: 'per_second',
    agg: 'max',
    expr: (s, r) =>
      `(sum by (service, service_type) (rate(watchlog_redis_evicted_keys_total${s()}[${r}])) > 0) and on (service, service_type) (sum by (service, service_type) (increase(watchlog_redis_evicted_keys_total${s()}[1d] offset 1h)) == 0)`,
  },
  /** The main thread's share of one core (Redis's own counter). */
  'redis.main_thread.busy': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r) =>
      `max by (service, service_type) (rate(watchlog_redis_main_thread_cpu_seconds_total${s()}[${r}]))`,
  },
  /** Stream groups with entries waiting and no consumer that read in 5 minutes. */
  'redis.stream.orphaned': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `count by (service, service_type) (((max by (service, service_type, stream, group) (watchlog_redis_stream_group_pending${s()}) > 0) or (max by (service, service_type, stream, group) (watchlog_redis_stream_group_lag${s()}) > 0)) and on (service, service_type, stream, group) (max by (service, service_type, stream, group) (watchlog_redis_stream_group_active_consumers${s()}) == 0))`,
  },
  /** The fullest client output buffer against its class's limit. */
  'redis.client.buffer_ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_redis_client_output_buffer_ratio${s()})`,
  },
  // PostgreSQL (v0.3 slice 8, SPEC §4.12).
  'postgres.connections': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, member) (watchlog_postgres_backends${s('db=""')})`,
  },
  'postgres.connections.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `sum by (service, service_type, member) (watchlog_postgres_backends${s('db=""')}) / on (service, service_type, member) (max by (service, service_type, member) (watchlog_postgres_setting${s('name="max_connections"')}) > 0)`,
  },
  'postgres.transactions.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_postgres_xact_commit_total${s()}[${r}]) + rate(watchlog_postgres_xact_rollback_total${s()}[${r}]))`,
  },
  'postgres.cache_hit.ratio': {
    unit: 'ratio',
    agg: 'avg',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(watchlog_postgres_blks_hit_total${s()}[${r}])) / (sum by (service, service_type) (rate(watchlog_postgres_blks_hit_total${s()}[${r}])) + sum by (service, service_type) (rate(watchlog_postgres_blks_read_total${s()}[${r}])) > 0)`,
  },
  /** The longest-running active query of client backends (not autovacuum or walsenders). */
  'postgres.query.longest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_postgres_backend_max_seconds${s('kind="active"')})`,
  },
  'postgres.idle_in_transaction.longest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_postgres_backend_max_seconds${s('kind="idle_in_transaction"')})`,
  },
  /** A primary's replicas' replay lag, or a replica's own. */
  'postgres.replication.lag': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type) (watchlog_postgres_replica_lag_seconds${s()} or watchlog_postgres_replay_lag_seconds${s()})`,
  },
  'postgres.xid.age': {
    unit: 'count',
    agg: 'max',
    expr: (s) => `max by (service, service_type, db) (watchlog_postgres_xid_age${s()})`,
  },
  'postgres.deadlocks.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_postgres_deadlocks_total${s()}[${r}]))`,
  },
  'postgres.database.size': {
    unit: 'bytes',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, db) (watchlog_postgres_database_size_bytes${s()})`,
  },
  'postgres.lock_waits': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) => `${a} by (service, service_type) (watchlog_postgres_lock_waits${s()})`,
  },
  // 1.2 (ADR-245): blocking, long transactions, statements, slots, sequences, tables.
  /** How long the longest-waiting blocked session has waited (the blocking tree). */
  'postgres.blocked.longest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_postgres_longest_block_seconds${s()})`,
  },
  /** The oldest open transaction, idle or not. */
  'postgres.xact.oldest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_postgres_oldest_xact_seconds${s()})`,
  },
  /** Each top statement's mean time (a statement's own alert). */
  'postgres.statement.mean': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type, queryid) (rate(watchlog_postgres_statement_seconds_total${s()}[${r}])) / (sum by (service, service_type, queryid) (rate(watchlog_postgres_statement_calls_total${s()}[${r}])) > 0)`,
  },
  /** How many times slower than its usual a top statement is, when it is far slower. */
  'postgres.statement.slower': {
    unit: 'count',
    agg: 'max',
    expr: (s) => slowerExpr('watchlog_postgres', 'queryid', s),
  },
  /** Seconds until a replication slot's kept WAL fills the data volume at its last hour's growth. */
  'postgres.slot.fill_eta': {
    unit: 'seconds',
    agg: 'min',
    expr: (s, _r, _a, scope) =>
      scope.freeBytes
        ? `scalar(${scope.freeBytes}) / (max by (service, service_type, slot) (deriv(watchlog_postgres_slot_retained_bytes${s()}[1h])) > 0)`
        : 'vector(0) < 0',
  },
  /** The fullest readable sequence's share of its maximum. */
  'postgres.sequence.used': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, db, sequence) (watchlog_postgres_sequence_used_ratio${s()})`,
  },
  'postgres.table.dead_rows': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, db, table) (watchlog_postgres_table_dead_rows${s()})`,
  },
  'postgres.table.size': {
    unit: 'bytes',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, db, table) (watchlog_postgres_table_size_bytes${s()})`,
  },
  // MySQL and MariaDB (v0.5 slice 1, ADR-163): status variables and the process list, per
  // member where a member can differ.
  'mysql.connections': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, member) (watchlog_mysql_threads_connected${s()})`,
  },
  'mysql.connections.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_mysql_threads_connected${s()}) / on (service, service_type, member) (max by (service, service_type, member) (watchlog_mysql_setting${s('name="max_connections"')}) > 0)`,
  },
  'mysql.queries.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_mysql_questions_total${s()}[${r}]))`,
  },
  'mysql.slow_queries.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_mysql_slow_queries_total${s()}[${r}]))`,
  },
  'mysql.buffer_pool_hit.ratio': {
    unit: 'ratio',
    agg: 'avg',
    expr: (s, r) =>
      `1 - sum by (service, service_type) (rate(watchlog_mysql_buffer_pool_reads_total${s()}[${r}])) / (sum by (service, service_type) (rate(watchlog_mysql_buffer_pool_read_requests_total${s()}[${r}])) > 0)`,
  },
  /** The longest running statement of a client session (not replication threads). */
  'mysql.query.longest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_mysql_longest_query_seconds${s()})`,
  },
  'mysql.replication.lag': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_mysql_replica_lag_seconds${s()})`,
  },
  /** 1 on a replica whose IO or SQL thread isn't running. */
  'mysql.replication.stopped': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (1 - min by (service, service_type, member) (watchlog_mysql_replica_running${s()}))`,
  },
  'mysql.deadlocks.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_mysql_deadlocks_total${s()}[${r}]))`,
  },
  // 1.2 (ADR-245): blocking, long transactions, statements, binary logs, tables.
  'mysql.blocked.longest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_mysql_longest_block_seconds${s()})`,
  },
  'mysql.xact.oldest': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_mysql_oldest_xact_seconds${s()})`,
  },
  'mysql.statement.mean': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type, digest) (rate(watchlog_mysql_statement_seconds_total${s()}[${r}])) / (sum by (service, service_type, digest) (rate(watchlog_mysql_statement_calls_total${s()}[${r}])) > 0)`,
  },
  'mysql.statement.slower': {
    unit: 'count',
    agg: 'max',
    expr: (s) => slowerExpr('watchlog_mysql', 'digest', s),
  },
  /** Seconds until the binary logs fill the data volume at their last hour's growth. */
  'mysql.binlog.fill_eta': {
    unit: 'seconds',
    agg: 'min',
    expr: (s, _r, _a, scope) =>
      scope.freeBytes
        ? `scalar(${scope.freeBytes}) / (max by (service, service_type) (deriv(watchlog_mysql_binlog_bytes${s()}[1h])) > 0)`
        : 'vector(0) < 0',
  },
  'mysql.history_list': {
    unit: 'count',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_mysql_history_list_length${s()})`,
  },
  'mysql.table.size': {
    unit: 'bytes',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, db, table) (watchlog_mysql_table_size_bytes_estimate${s()})`,
  },
  'mysql.lock_waits': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type) (watchlog_mysql_row_lock_current_waits${s()})`,
  },
  // MongoDB (v0.5 slice 2, ADR-164): serverStatus per member; replica set members as each
  // member sees them (the worst view per member name).
  'mongodb.ops.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_mongodb_ops_total${s()}[${r}]))`,
  },
  'mongodb.connections': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, member) (watchlog_mongodb_connections${s('state="current"')})`,
  },
  'mongodb.connections.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_mongodb_connections${s('state="current"')}) / on (service, service_type, member) ((max by (service, service_type, member) (watchlog_mongodb_connections${s('state="current"')}) + max by (service, service_type, member) (watchlog_mongodb_connections${s('state="available"')})) > 0)`,
  },
  /** 1 while no member of a replica set is primary, as any reachable member sees it. */
  'mongodb.primary.missing': {
    unit: 'count',
    agg: 'max',
    expr: (s) => `1 - max by (service, service_type) (watchlog_mongodb_primary_seen${s()})`,
  },
  /** Members a reachable member sees as unhealthy. */
  'mongodb.members.down': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `count by (service, service_type) (max by (service, service_type, rs_member) (1 - watchlog_mongodb_member_health${s()}) > 0) or max by (service, service_type) (watchlog_mongodb_replica_set${s()}) * 0`,
  },
  'mongodb.replication.lag': {
    unit: 'seconds',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, rs_member) (watchlog_mongodb_replication_lag_seconds${s()})`,
  },
  /** "Slow query" log lines a minute (unit count: per minute), as the collector counts them. */
  'mongodb.slow_ops.rate': {
    unit: 'count',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_mongodb_slow_ops_total${s()}[${r}])) * 60`,
  },
  /**
   * The oplog's window, once the oplog is full (over 90 % of its size): before that, the
   * window is only how long the set has been running.
   */
  'mongodb.oplog.window': {
    unit: 'seconds',
    agg: 'min',
    expr: (s) =>
      `min by (service, service_type, member) (watchlog_mongodb_oplog_window_seconds${s()}) and on (service, service_type, member) (max by (service, service_type, member) (watchlog_mongodb_oplog_bytes${s('state="used"')}) / on (service, service_type, member) (max by (service, service_type, member) (watchlog_mongodb_oplog_bytes${s('state="max"')}) > 0) > 0.9)`,
  },
  'mongodb.cache.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (watchlog_mongodb_cache_bytes${s('state="used"')}) / on (service, service_type, member) (max by (service, service_type, member) (watchlog_mongodb_cache_bytes${s('state="max"')}) > 0)`,
  },
  // 1.4 (ADR-247): shapes, unhealthy members, eviction by application threads, scans.
  /** Each top shape's mean time (a shape's own alert). */
  'mongodb.statement.mean': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type, shape) (rate(watchlog_mongodb_statement_seconds_total${s()}[${r}])) / (sum by (service, service_type, shape) (rate(watchlog_mongodb_statement_calls_total${s()}[${r}])) > 0)`,
  },
  /** How many times slower than its usual a top shape is, when it is far slower. */
  'mongodb.statement.slower': {
    unit: 'count',
    agg: 'max',
    expr: (s) => slowerExpr('watchlog_mongodb', 'shape', s),
  },
  /** Members down, or more than 60 s behind the primary, as any reachable member sees them. */
  'mongodb.members.unhealthy': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `count by (service, service_type) ((max by (service, service_type, rs_member) (1 - watchlog_mongodb_member_health${s()}) > 0) or (max by (service, service_type, rs_member) (watchlog_mongodb_replication_lag_seconds${s()}) > 60)) or max by (service, service_type) (watchlog_mongodb_replica_set${s()}) * 0`,
  },
  /**
   * Application threads doing eviction, MongoDB 8.0 and later: the share of time they spend
   * on it (seconds a second; 0.05 is 50 ms a second). A healthy server shows a few
   * microseconds a second (1.11.2: the demo's peak was 15 µs), so it is a ratio with a real
   * threshold, not "above 0".
   */
  'mongodb.cache.app_eviction': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(watchlog_mongodb_app_eviction_seconds_total${s()}[${r}]))`,
  },
  /** The same before 8.0, which counts pages evicted by application threads, not time. */
  'mongodb.cache.app_evicted_pages': {
    unit: 'per_second',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(watchlog_mongodb_app_evicted_pages_total${s()}[${r}]))`,
  },
  /** Collection scans a minute (serverStatus; the oplog's tailable scans left out on 6.0+). */
  'mongodb.collscan.rate': {
    unit: 'count',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_mongodb_collection_scans_total${s()}[${r}])) * 60`,
  },
  // Kafka (v0.5 slice 4, ADR-166): the admin API's view of the cluster, written once per
  // scrape by the collector (no member label), groups and topics by name.
  'kafka.partitions.offline': {
    unit: 'count',
    agg: 'max',
    expr: (s) => `max by (service, service_type) (watchlog_kafka_partitions_offline${s()})`,
  },
  'kafka.partitions.under_replicated': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type) (watchlog_kafka_partitions_under_replicated${s()})`,
  },
  /** Brokers missing from Metadata against the most seen in the last hour. */
  'kafka.brokers.missing': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type) (max_over_time(watchlog_kafka_brokers${s()}[1h])) - max by (service, service_type) (watchlog_kafka_brokers${s()})`,
  },
  'kafka.messages_in.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(watchlog_kafka_topic_end_offset${s()}[${r}]))`,
  },
  /** Each group's lag, all its topics summed. */
  'kafka.group.lag': {
    unit: 'count',
    agg: 'max',
    expr: (s) => `sum by (service, service_type, group) (watchlog_kafka_group_lag${s()})`,
  },
  /** Each group whose lag grew over the last 10 minutes while it has members (per minute). */
  'kafka.group.lag.growth': {
    unit: 'count',
    agg: 'max',
    expr: (s) => {
      const by = 'service, service_type, group';
      return `(sum by (${by}) (deriv(watchlog_kafka_group_lag${s()}[10m])) * 60 > 0) and on (${by}) (max by (${by}) (watchlog_kafka_group_members${s()}) > 0)`;
    },
  },
  /** Each group with no member whose lag grows (5 min): the group lost its consumers. */
  'kafka.group.lost': {
    unit: 'count',
    agg: 'max',
    expr: (s) => {
      const by = 'service, service_type, group';
      return `(sum by (${by}) (watchlog_kafka_group_lag${s()}) > 0) and on (${by}) (max by (${by}) (watchlog_kafka_group_members${s()}) == 0) and on (${by}) (sum by (${by}) (deriv(watchlog_kafka_group_lag${s()}[5m])) > 0)`;
    },
  },
  'kafka.groups.empty': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `count by (service, service_type) (max by (service, service_type, group) (watchlog_kafka_group_members${s()}) == 0) or max by (service, service_type) (watchlog_kafka_groups${s()}) * 0`,
  },
  // RabbitMQ (v0.3 slice 11): the rabbitmq_prometheus series of every node.
  'rabbitmq.messages.ready': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (service, service_type) (rabbitmq_queue_messages_ready${s()})`,
  },
  'rabbitmq.messages.unacked': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (service, service_type) (rabbitmq_queue_messages_unacked${s()})`,
  },
  'rabbitmq.publish.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(rabbitmq_global_messages_received_total${s()}[${r}]))`,
  },
  'rabbitmq.deliver.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(rabbitmq_global_messages_delivered_total${s()}[${r}]))`,
  },
  'rabbitmq.consumers': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) => `${a} by (service, service_type) (rabbitmq_consumers${s()})`,
  },
  'rabbitmq.memory.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (rabbitmq_process_resident_memory_bytes${s()}) / (max by (service, service_type, member) (rabbitmq_resident_memory_limit_bytes${s()}) > 0)`,
  },
  /** A node in a memory or disk alarm: publishers are blocked. */
  'rabbitmq.alarms': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type, member) (rabbitmq_alarms_memory_used_watermark${s()}) + max by (service, service_type, member) (rabbitmq_alarms_free_disk_space_watermark${s()})`,
  },
  /** Ready messages of each queue with no consumer that keeps growing (5 min). */
  'rabbitmq.queue.unconsumed': {
    unit: 'count',
    agg: 'max',
    expr: (s) => {
      const by = 'service, service_type, vhost, queue';
      // Not a stream (it keeps what it holds) nor a dead-letter queue (1.1.0: their dead
      // letters are rabbitmq.dead_lettered.rate's).
      const m = s().slice(1, -1);
      const sel = (extra: string) => `{${m ? `${m},` : ''}${extra}}`;
      const skip = `unless on (${by}) (max by (${by}) (rabbitmq_detailed_queue_info${sel('type="stream"')}) or max by (${by}) (rabbitmq_detailed_queue_messages_ready${sel('queue=~"(?i).*(dead.?letter|\\\\.dlq|\\\\.dlx|-dlq|_dlq).*"')}))`;
      return `((sum by (${by}) (rabbitmq_detailed_queue_messages_ready${s()}) > 0) and (sum by (${by}) (rabbitmq_detailed_queue_consumers${s()}) == 0) and (sum by (${by}) (deriv(rabbitmq_detailed_queue_messages_ready${s()}[5m])) > 0)) ${skip}`;
    },
  },
  /** Each queue's ready messages (1.1.0): a queue's own depth alert. */
  'rabbitmq.queue.ready': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `sum by (service, service_type, vhost, queue) (rabbitmq_detailed_queue_messages_ready${s()})`,
  },
  /** Each queue's consumers (1.1.0). */
  'rabbitmq.queue.consumers': {
    unit: 'count',
    agg: 'min',
    expr: (s) =>
      `sum by (service, service_type, vhost, queue) (rabbitmq_detailed_queue_consumers${s()})`,
  },
  /**
   * Messages arriving in a queue per second (1.1.0): on a dead-letter queue, its dead letters
   * (RabbitMQ doesn't count dead letters per source queue).
   */
  'rabbitmq.queue.in.rate': {
    unit: 'per_second',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type, vhost, queue) (rate(rabbitmq_detailed_queue_exchange_messages_published_total${s()}[${r}]))`,
  },
  /**
   * Seconds until a node reaches its memory high watermark at the last 15 minutes' growth,
   * for each queue that grows meanwhile (1.1.0): "a queue will reach the memory watermark
   * within an hour". Nothing while memory doesn't grow.
   */
  'rabbitmq.queue.watermark_eta': {
    unit: 'seconds',
    agg: 'min',
    expr: (s) => {
      const by = 'service, service_type, member';
      const eta = `min by (service, service_type) ((max by (${by}) (rabbitmq_resident_memory_limit_bytes${s()}) - max by (${by}) (rabbitmq_process_resident_memory_bytes${s()})) / (max by (${by}) (deriv(rabbitmq_process_resident_memory_bytes${s()}[15m])) > 0))`;
      return `(sum by (service, service_type, vhost, queue) (deriv(rabbitmq_detailed_queue_messages_ready${s()}[15m])) > 0.1) * 0 + on (service, service_type) group_left () (${eta})`;
    },
  },
  /** Messages dead-lettered per second (3.12+). */
  'rabbitmq.dead_lettered.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r) => {
      const m = s().slice(1, -1);
      return `sum by (service, service_type) (rate({__name__=~"rabbitmq_global_messages_dead_lettered_.*_total"${m ? `,${m}` : ''}}[${r}]))`;
    },
  },
  // Nginx (v0.3 slice 10): ingress-nginx's own series, or eBPF for the others (nginx.ts).
  'nginx.requests.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, _a, scope) => nginxExpr('requests', scope.nginx ?? [], s, r),
  },
  'nginx.5xx.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('5xx_ratio', scope.nginx ?? [], s, r),
  },
  'nginx.latency.p95': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('p95', scope.nginx ?? [], s, r),
  },
  /** Upstreams with no ready endpoint (ingress-nginx), or every connection failing. */
  'nginx.upstream.down': {
    unit: 'count',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('upstream_down', scope.nginx ?? [], s, r),
  },
  /** 1.5 (ADR-251), from Nginx's logs: p95 now against the last day's usual. */
  'nginx.latency.vs_usual': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('p95_vs_usual', scope.nginx ?? [], s, r),
  },
  /** Connections dropped a minute (worker_connections or open files reached). */
  'nginx.connections.dropped': {
    unit: 'count',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('dropped', scope.nginx ?? [], s, r),
  },
  /** emerg lines in 10 minutes: a reload or start that failed. */
  'nginx.reload.failed': {
    unit: 'count',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('reload_failed', scope.nginx ?? [], s, r),
  },
  /** limit_req and limit_conn rejections a second against the last day's. */
  'nginx.ratelimit.vs_usual': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r, _a, scope) => nginxExpr('ratelimit_vs_usual', scope.nginx ?? [], s, r),
  },
  /** Seconds until a certificate expires: ingress-nginx's, or (1.5) the configuration's. */
  'nginx.certificate.expiry': {
    unit: 'seconds',
    agg: 'min',
    expr: (s, r, _a, scope) => nginxExpr('cert_expiry', scope.nginx ?? [], s, r),
  },
  // Traefik (v0.5 slice 3, ADR-165): its own Prometheus series, read by the collector with
  // Traefik's `service` label renamed traefik_service. The metrics and traefik (API)
  // entrypoints are Traefik's own traffic, left out.
  'traefik.requests.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type) (rate(traefik_entrypoint_requests_total${s(TRAEFIK_EP)}[${r}]))`,
  },
  'traefik.5xx.ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, r) =>
      `sum by (service, service_type) (rate(traefik_entrypoint_requests_total${s(`${TRAEFIK_EP},code=~"5.."`)}[${r}])) / (sum by (service, service_type) (rate(traefik_entrypoint_requests_total${s(TRAEFIK_EP)}[${r}])) > 0)`,
  },
  'traefik.latency.p95': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, r) =>
      `histogram_quantile(0.95, sum by (service, service_type, le) (rate(traefik_entrypoint_request_duration_seconds_bucket${s(TRAEFIK_EP)}[${r}])))`,
  },
  /**
   * Services with no server up: every server down by Traefik's health checks, or (without
   * health checks) 1 while Traefik answers 503 itself, "no available server": measured on
   * 3.6, those 503s are counted on the entrypoint and never on a service.
   */
  'traefik.services.down': {
    unit: 'count',
    agg: 'max',
    expr: (s, r) => {
      const ep = `sum by (service, service_type) (rate(traefik_entrypoint_requests_total${s('code="503"')}[${r}]))`;
      const svc = `sum by (service, service_type) (rate(traefik_service_requests_total${s('code="503"')}[${r}]))`;
      return `(count by (service, service_type) (max by (service, service_type, traefik_service) (traefik_service_server_up${s()}) == 0)) or (((${ep} - (${svc} or ${ep} * 0)) > 0.001) * 0 + 1)`;
    },
  },
  /** Seconds until the soonest certificate Traefik serves expires. */
  'traefik.certificate.expiry': {
    unit: 'seconds',
    agg: 'min',
    expr: (s) => `min by (service, service_type) (traefik_tls_certs_not_after${s()}) - time()`,
  },
  /** 1 when the last configuration reload failed (Traefik v2 only: v3 has no failure series). */
  'traefik.config.reload_failed': {
    unit: 'count',
    agg: 'max',
    expr: (s) =>
      `max by (service, service_type) (traefik_config_last_reload_failure${s()} > bool on (service, service_type, member) traefik_config_last_reload_success${s()})`,
  },
  // PHP-FPM (ADR-212): a pool's status page, per pool. `pool` keeps pools of one master apart.
  'php-fpm.processes.active': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_processes${s('state="active"')})`,
  },
  'php-fpm.processes.idle': {
    unit: 'count',
    agg: 'sum',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_processes${s('state="idle"')})`,
  },
  /** Busy workers out of all of them: near 1, requests start to queue. */
  'php-fpm.processes.busy_ratio': {
    unit: 'ratio',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_processes${s('state="active"')} / on (service, service_type, member, pool) (sum by (service, service_type, member, pool) (watchlog_phpfpm_processes${s()})))`,
  },
  /** Requests waiting for a free worker. */
  'php-fpm.listen_queue': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_listen_queue${s()})`,
  },
  /** Times the pool hit pm.max_children in the last 10 minutes. */
  'php-fpm.max_children_reached.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (increase(watchlog_phpfpm_max_children_reached_total${s()}[10m]))`,
  },
  /** Requests slower than request_slowlog_timeout in the last 10 minutes. */
  'php-fpm.slow_requests.increase': {
    unit: 'count',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (increase(watchlog_phpfpm_slow_requests_total${s()}[10m]))`,
  },
  'php-fpm.requests.rate': {
    unit: 'per_second',
    agg: 'sum',
    expr: (s, r, a) =>
      `${a} by (service, service_type, pool) (rate(watchlog_phpfpm_accepted_connections_total${s()}[${r}]))`,
  },
  /** The slowest current or last request of the pool's workers. */
  'php-fpm.request.duration.max': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_request_duration_seconds${s('quantile="1"')})`,
  },
  'php-fpm.request.duration.p95': {
    unit: 'seconds',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_request_duration_seconds${s('quantile="0.95"')})`,
  },
  'php-fpm.request.memory.max': {
    unit: 'bytes',
    agg: 'max',
    expr: (s, _r, a) =>
      `${a} by (service, service_type, pool) (watchlog_phpfpm_request_memory_bytes_max${s()})`,
  },
} satisfies Record<string, Entry>;

export type MetricKey = keyof typeof ENTRIES;
export const METRIC_KEYS = Object.keys(ENTRIES) as MetricKey[];

export function metricUnit(key: string): Unit | null {
  return key in ENTRIES ? (ENTRIES as Record<string, Entry>)[key]!.unit : null;
}

/** Escapes a value for a double-quoted MetricsQL label matcher. */
export function escapeLabelValue(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** A regex alternation matching exactly these values (metacharacters escaped). */
export function anyOf(values: string[]): string {
  return values.map((v) => escapeLabelValue(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('|');
}

function matchers(scope: QueryScope): string[] {
  const out: string[] = [];
  if (scope.host !== undefined) out.push(`host="${escapeLabelValue(scope.host)}"`);
  if (scope.container !== undefined) out.push(`container="${escapeLabelValue(scope.container)}"`);
  if (scope.composeProject !== undefined) {
    out.push(`compose_project="${escapeLabelValue(scope.composeProject)}"`);
  }
  if (scope.unit !== undefined) out.push(`unit="${escapeLabelValue(scope.unit)}"`);
  if (scope.group !== undefined) out.push(`group="${escapeLabelValue(scope.group)}"`);
  const k8s: [keyof QueryScope, string][] = [
    ['node', 'node'],
    ['namespace', 'namespace'],
    ['pod', 'pod'],
    ['workloadKind', 'workload_kind'],
    ['workload', 'workload'],
  ];
  for (const [key, label] of k8s) {
    const v = scope[key];
    if (typeof v === 'string') out.push(`${label}="${escapeLabelValue(v)}"`);
  }
  if (scope.namespaces?.length) out.push(`namespace=~"${anyOf(scope.namespaces)}"`);
  if (scope.pods?.length) out.push(`pod=~"${anyOf(scope.pods)}"`);
  if (scope.service !== undefined) out.push(`service="${escapeLabelValue(scope.service)}"`);
  if (scope.serviceType !== undefined) {
    out.push(`service_type="${escapeLabelValue(scope.serviceType)}"`);
  }
  if (scope.queue !== undefined) {
    out.push(`vhost="${escapeLabelValue(scope.vhost ?? '/')}"`);
    out.push(`queue="${escapeLabelValue(scope.queue)}"`);
  }
  if (scope.statement !== undefined)
    out.push(`${scope.statementLabel ?? 'queryid'}="${escapeLabelValue(scope.statement)}"`);
  if (scope.table !== undefined) {
    const [db, table] = scope.table.split('/', 2);
    out.push(`db="${escapeLabelValue(db ?? '')}"`, `table="${escapeLabelValue(table ?? '')}"`);
  }
  return out;
}

/**
 * A statement far slower than its usual (1.2): its mean over 15 minutes divided by its mean
 * over the 6 hours before, when it is 5 ms slower, ran 20 times or more, and its calls didn't
 * rise by half (then it is load, not a regression). The same rule as the page's (slowerOf).
 */
function slowerExpr(m: string, label: string, s: (...extra: string[]) => string): string {
  const by = `service, service_type, ${label}`;
  const rate = (metric: string, w: string, off = '') =>
    `sum by (${by}) (rate(${m}_statement_${metric}_total${s()}[${w}]${off}))`;
  const mean = `(${rate('seconds', '15m')} / ${rate('calls', '15m')})`;
  const usual = `(${rate('seconds', '6h', ' offset 15m')} / (${rate('calls', '6h', ' offset 15m')} > 0))`;
  return `(${mean} / ${usual}) and (${mean} - ${usual} > 0.005) and (${rate('calls', '15m')} * 900 >= 20) and (${rate('calls', '15m')} <= 1.5 * ${rate('calls', '6h', ' offset 15m')})`;
}

/** The labels that name the server of an HTTP series: a workload, or a Docker container. */
const HTTP_DST = 'dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst';

/**
 * The selector of the workload.http.* keys: the scope names the destination, so a workload
 * or namespace matches `dst_*`, and a Docker container matches `dst`.
 */
function dstSel(scope: QueryScope, ...extra: string[]): string {
  const out = [...extra];
  out.push(
    scope.container !== undefined
      ? `dst_kind="container",dst="${escapeLabelValue(scope.container)}"`
      : scope.namespace !== undefined ||
          scope.namespaces?.length ||
          scope.workload !== undefined ||
          scope.workloadKind !== undefined
        ? 'dst_kind="workload"'
        : 'dst_kind=~"workload|container"',
  );
  if (scope.namespace !== undefined) {
    out.push(`dst_namespace="${escapeLabelValue(scope.namespace)}"`);
  }
  if (scope.namespaces?.length) out.push(`dst_namespace=~"${anyOf(scope.namespaces)}"`);
  if (scope.workloadKind !== undefined) {
    out.push(`dst_workload_kind="${escapeLabelValue(scope.workloadKind)}"`);
  }
  if (scope.workload !== undefined) {
    out.push(`dst_workload="${escapeLabelValue(scope.workload)}"`);
  }
  return `{${out.join(',')}}`;
}

/** A series selector with the scope's matchers, for fixed expressions outside the catalog. */
export function selector(scope: QueryScope, ...extra: string[]): string {
  return `{${[...extra, ...matchers(scope)].join(',')}}`;
}

export const MIN_STEP_S = 15;
export const MAX_POINTS = 1000;

/** Step in seconds: at least 15 s and at most ~1,000 points, a multiple of 15 s. */
export function chooseStep(rangeS: number, requested?: number): number {
  const needed = Math.ceil(rangeS / MAX_POINTS);
  const step = Math.max(MIN_STEP_S, requested ?? 0, needed);
  return Math.ceil(step / MIN_STEP_S) * MIN_STEP_S;
}

/** Rate window: at least four 15 s scrapes, and at least two steps. */
export function rateWindow(step: number): string {
  return `${Math.max(60, 2 * step)}s`;
}

export interface BuiltQuery {
  expr: string;
  unit: Unit;
}

export function buildQuery(
  metric: MetricKey,
  scope: QueryScope,
  step: number,
  agg?: Agg,
): BuiltQuery {
  const entry: Entry = ENTRIES[metric];
  const base = matchers(scope);
  const sel = (...extra: string[]) => `{${[...extra, ...base].join(',')}}`;
  return {
    expr: entry.expr(sel, rateWindow(step), agg ?? entry.agg, scope, `${step}s`),
    unit: entry.unit,
  };
}
