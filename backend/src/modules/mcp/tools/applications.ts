// SPDX-License-Identifier: AGPL-3.0-only
// list_applications and get_application (SPEC §4.12, ADR-135): the services WatchLog
// monitors (Redis, PostgreSQL, MySQL, MongoDB, Nginx, Traefik, RabbitMQ, Kafka…), their health with its reasons, and
// who connects to them, on Kubernetes clusters and Server fleets.
import { Type } from 'typebox';
import { clusterField, resolveCluster, type ClusterRef } from '../clusters.js';
import { name, text, ToolError } from '../output.js';
import { ClusterArg, defineTool, describe, NameArg, notFound, summary } from './common.js';

const MAX_REASONS = 10;
const MAX_CONNECTED = 15;

interface ApiApplication {
  id: string;
  type: string;
  name: string;
  version: string | null;
  cluster: ClusterRef;
  where: { group: string | null; host: string | null; address: string | null };
  health: 'ok' | 'warning' | 'critical' | 'unknown';
  reason: { code: string; facts: Record<string, string | number | null> };
  /** The most severe active finding when it decides the health. */
  finding?: ApiReason | null;
  members: { up: number; total: number };
  monitoredSince: string;
  lastReportAt: string | null;
}

interface ApiReason {
  severity: 'ok' | 'info' | 'warning' | 'critical';
  code: string;
  facts: Record<string, string | number | null>;
  links?: { kind: string; id: string; name: string }[];
}

interface ApiDetail {
  application: ApiApplication;
  reasons: ApiReason[];
  connected: {
    flows: boolean;
    items: {
      kind: 'workload' | 'container';
      name: string;
      namespace: string | null;
      workloadKind: string | null;
      composeService: string | null;
      connections: number;
      failed: number;
    }[];
  } | null;
  page: { id: string; tabs: { id: string; title: string }[] };
}

const fact = (v: string | number | null | undefined, max = 253) =>
  typeof v === 'number' ? v : text(v, max);

/**
 * Integrations' own reasons (SPEC §4.12): what the code means. `{fact}` takes a number or a
 * measure ("3 GiB", "7 min") of the facts, never a name: names come from the cluster and stay in
 * the facts beside the sentence (ADR-129). A `[part]` is left out when one of its facts is missing.
 */
const INTEGRATION_SENTENCES: Record<string, string> = {
  // Redis
  memory_near_max: 'Memory is near maxmemory[ ({pct}%)].',
  evicting: 'Keys are being evicted to make room[: {n} in 15 minutes].',
  no_maxmemory: "No maxmemory is set: memory can grow until the container's limit.",
  slow_keys_command: 'KEYS appears in the slow log; it blocks the server while it walks every key.',
  replica_down: 'A replica is disconnected from its primary.',
  save_failed: 'The last RDB save or AOF write failed.',
  clients_rejected: 'Connections were refused at maxclients[: {n} in 15 minutes].',
  clients_blocked: 'Clients are blocked waiting (BLPOP, XREAD, WAIT).',
  // PostgreSQL
  connections_near_max: 'Connections are near max_connections[ ({pct}%)].',
  long_query: 'A client query has been running longer than 5 minutes[ ({duration})].',
  idle_in_transaction:
    'Sessions are idle inside a transaction[ ({n}, the longest for {duration})]: they hold locks and block vacuum.',
  lock_waits:
    "Sessions are waiting for locks[ ({n})] that another session holds[; the longest has waited {duration}][; the holder's transaction has been open for {held}].",
  // PostgreSQL and MySQL, 1.2
  statement_slower:
    'A top statement runs[ {x} times] slower than its usual[ (mean {mean})], with no rise in calls.',
  long_transaction:
    'A transaction has been open for a long time[ ({age})][ and blocks {blocks} sessions].',
  slot_fills_disk:
    "A replication slot keeps WAL that fills the data volume[ in {eta}] at its last hour's growth.",
  waits_mostly:
    'Over the last 15 minutes most active sessions waited on one thing[ ({pct}% of them)][; {sessions} were active on average].',
  sequence_near_max: 'A sequence is near its maximum[ ({pct}%)]: inserts fail when it runs out.',
  setting_risky: 'A setting that risks data or performance is set.',
  pending_restart: 'Changed settings wait for a restart[ ({n})].',
  connections_vs_memory:
    'max_connections[ ({max})] with work_mem and shared_buffers could need[ {need},] more than twice the memory limit[ ({mem})].',
  connection_leak:
    'One client keeps[ {n}] connections that all sit idle[ for at least {idle}]: probably a connection leak[; connections are at {pct}% of the limit].',
  history_list_long:
    "InnoDB's history list is long[ ({n})]: a long transaction keeps purge from cleaning up.",
  binlog_fills_disk: "The binary logs fill the data volume[ in {eta}] at their last hour's growth.",
  buffer_pool_vs_memory:
    'innodb_buffer_pool_size[ ({pool})] is close to the memory limit[ ({mem})].',
  redo_nearly_full:
    "The redo log is nearly full[ ({pct}%)]: writes stall when the checkpoint can't keep up.",
  deadlocks: 'Deadlocks happened in the last 15 minutes[ ({n})].',
  replica_lag: 'A replica is behind its primary[ by {duration}].',
  slot_retains_wal: 'An inactive replication slot keeps WAL on disk[ ({size})].',
  wraparound_risk:
    "A database's transaction ID age is high[ ({n})]: at 2,000 M PostgreSQL stops accepting writes.",
  cache_hit_low: 'Few reads come from shared buffers[ ({pct}%)].',
  autovacuum_not_finishing: 'Autovacuum is not finishing on some tables[ ({n})].',
  statements_unavailable: 'pg_stat_statements is not installed, so query statistics are missing.',
  // MySQL and MariaDB (the codes above that PostgreSQL shares mean the same)
  connections_refused:
    'Connections were refused at max_connections[ ({max})][: {n} in 15 minutes].',
  replica_stopped: 'Replication stopped on a replica: its IO or SQL thread is not running.',
  buffer_pool_hit_low: 'Few reads come from the InnoDB buffer pool[ ({pct}%)].',
  tmp_disk_tables_high:
    'Queries create temporary tables on disk[ ({perSec} a second)]: sorts or GROUP BY that outgrow memory.',
  performance_schema_off:
    "performance_schema is off (MariaDB's default), so statement statistics are missing; performance_schema=ON and a restart turn it on.",
  table_stats_unavailable:
    "The user can't read mysql.innodb_table_stats, so table sizes are missing.",
  // MongoDB (replica_lag and connections_near_max above mean the same)
  no_primary: 'The replica set has no primary: writes fail until one is elected.',
  slow_collscan:
    'Slow operations scan whole collections[ ({perMin} a minute, mean {mean})]: an index on the fields they filter by would stop it.',
  cache_pressure:
    'The WiredTiger cache is under pressure[ ({pct}% used, {dirtyPct}% dirty)]: operations wait for eviction.',
  operations_queued: 'Operations wait for a ticket[ ({n} queued)].',
  collscan_fills_cache:
    'Collection scans by one client fill the WiredTiger cache[ ({cachePct}%)][: {perMin} slow ones a minute, each reading about {examined} documents].',
  cursors_no_timeout:
    'Cursors that never time out are idle[ ({n})][, for {idle}]: each keeps its resources until its client closes it.',
  indexes_unused:
    'Indexes are unused since the server started[ ({n})]: each slows every write and takes cache.',
  access_control_off:
    'Access control is off: anyone who reaches the port can read and change data.',
  voting_members_even:
    'The replica set has an even number of voting members[ ({n})]: it can split with no majority.',
  single_member_set: 'The replica set has a single member: no failover.',
  fcv_behind: "The feature compatibility version is behind the server's version.",
  mongos_only: "A mongos: only its own operations and connections are seen, not the shards'.",
  // Redis and Valkey (1.4, ADR-247)
  prefix_fills_memory:
    'Memory is near maxmemory[ ({memPct}%)] and keys are evicted[ ({evictPerMin} a minute)]: the keys of one prefix grew[ from {from}% to {pct}% of memory] in two hours[; {noTtl}% of them have no TTL].',
  prefix_holds_memory:
    'Memory is near maxmemory[ ({memPct}%)] and keys are evicted[ ({evictPerMin} a minute)]: the keys of one prefix hold much of it[ ({pct}%)][; {noTtl}% of them have no TTL].',
  main_thread_saturated:
    'The main thread is saturated[ ({pct}% of one core)]: Redis is at its limit whatever the memory says.',
  save_wont_fit:
    "The next save's fork may not fit under the memory limit[: it needs about {need}, and {left} is left]; it may be killed.",
  stream_group_orphaned:
    'A stream group has no consumer reading[ (lag {lag})][: its last consumer has read nothing for {idle}].',
  client_buffer_near_limit:
    "A client's output buffer is near its limit[ ({pct}%)]: Redis disconnects it at the limit.",
  backlog_short:
    'The replication backlog[ ({size})] is short[: about {seconds} s of writes]; a longer disconnect forces a full resync.',
  cluster_unhealthy: 'The cluster is unhealthy[: {failing} slots fail].',
  sentinel_master_down: 'Sentinel considers a master down.',
  no_password: 'Redis needs no password, and it listens beyond this host.',
  noeviction_cache:
    'The policy is noeviction on an instance used as a cache[ ({pct}% of its keys have a TTL)]: writes fail when it is full.',
  no_persistence_store:
    'No persistence at all on an instance used as a store: a restart loses its data[ ({keys} keys, {size})].',
  thp_always: 'Transparent huge pages are always on this host.',
  overcommit_off: 'vm.overcommit_memory is 0 on this host: a save may fail to fork.',
  oplog_window_short:
    'The oplog holds few writes[ ({duration})]: a secondary down longer than that needs a full resync.',
  // Nginx
  errors_high: 'Many requests answer 5xx[ ({pct}%)][; one upstream sends {upstreamPct}% of them].',
  upstream_no_endpoints: 'An upstream has no ready endpoint, so requests to it fail.',
  latency_high: 'The p95 response time is high[ ({p95})].',
  connections_dropped:
    'Nginx dropped connections[: {n} in 15 minutes]; worker_connections is reached.',
  certificate_expiring: 'A certificate it serves expires soon[ (in {days} days)].',
  ingress_metrics_off:
    "ingress-nginx doesn't serve its metrics (--enable-metrics): requests come from eBPF and connections are missing.",
  stub_status_missing: 'Plain Nginx has no stub_status, so its connections are missing.',
  no_http_source: 'Added by address: no agent sees its HTTP traffic.',
  nginx_log_5xx:
    'Many requests answer 5xx[ ({pct}%)][; one upstream sends {upstreamPct}% of them].',
  nginx_server_refuses:
    'Nginx answers 502 because a server of an upstream refuses connections[ ({up} of {of} servers answer)].',
  nginx_server_times_out: 'A server of an upstream times out[ ({up} of {of} servers answer)].',
  nginx_server_fails: "A server of an upstream can't be reached[ ({up} of {of} servers answer)].",
  nginx_upstream_none: 'An upstream has no server answering: every request to it fails.',
  nginx_504_url: 'Requests to one URL answer 504: the backend takes too long[ (over {seconds} s)].',
  nginx_clients_give_up:
    'Clients give up waiting (499) on one URL[: {pct}% of its requests][, its p95 is {p95}].',
  nginx_worker_connections: 'worker_connections is reached[: {n} connections dropped a minute].',
  nginx_one_address: 'One address sends much of the traffic[ ({pct}% of all requests)].',
  nginx_cache_drop: 'The share of requests the cache answers fell[ from {before}% to {now}%].',
  nginx_reload_failed: 'A reload failed: Nginx still runs the old configuration.',
  nginx_log_off: 'access_log is off: sites, URLs, latency and clients are missing.',
  nginx_log_syslog: "The access log goes to syslog, which WatchLog doesn't read.",
  nginx_log_unreadable: 'WatchLog may not read the access log.',
  nginx_log_missing: "The access log's file isn't there yet.",
  nginx_log_none: 'No access log was found for this Nginx.',
  nginx_log_format_unknown: "WatchLog doesn't recognise the access log's format.",
  nginx_log_no_times: 'The access log has no timings, so there is no latency.',
  // PHP-FPM
  phpfpm_status_off: "The pool's status page is off, so WatchLog sees only that it answers.",
  phpfpm_max_children:
    'Every worker was busy in the last 10 minutes (pm.max_children reached)[; {queue} requests are waiting].',
  phpfpm_queue: 'Requests are waiting for a free worker[ ({queue})].',
  phpfpm_busy: 'Nearly all workers are busy[ ({busy}%)]: close to pm.max_children.',
  phpfpm_slow:
    'Requests took longer than request_slowlog_timeout in the last 10 minutes[ ({slow})].',
  // Traefik (errors_high, latency_high and certificate_expiring above mean the same)
  no_server_up:
    "Traefik answers 503 itself[ ({answered} a second)]: a service it routes to has no server up, so its backend gets no requests; the backend's own state says why.",
  config_reload_failed:
    "Traefik's last configuration reload failed; it keeps serving the one it loaded before.",
  metrics_off:
    "Traefik doesn't serve its Prometheus metrics: requests come from eBPF (plain HTTP only), and TLS traffic and Traefik's own 502/503/504 are missing.",
  // RabbitMQ
  queue_no_consumers:
    'A queue has no consumers[ ({ready} messages ready)][ and grows by {perMin} a minute]; the links, when there are any, are the clients that ended when it lost them.',
  queue_growing: 'A queue grows although it has consumers[ (by {perMin} a minute)].',
  memory_alarm: 'A node is in a memory alarm: publishers are blocked.',
  disk_alarm: 'A node is in a disk alarm: publishers are blocked.',
  unacked_high: 'Many messages are delivered but not acknowledged[ ({n})].',
  dead_letters_growing: 'Messages are being dead-lettered[: {n} in 15 minutes].',
  prometheus_plugin_off:
    'The rabbitmq_prometheus plugin is off[ on {n} nodes]; enabling it needs no restart.',
  // Kafka (ADR-166)
  offline_partitions:
    'Kafka partitions have no leader[ ({n})]: they can be neither written nor read.',
  under_replicated: 'Kafka partitions have fewer in-sync replicas than replicas[ ({n})].',
  broker_down: 'Kafka brokers are missing from the cluster[ ({n} fewer than in the last hour)].',
  group_lag_growing:
    'A consumer group falls behind while it has members[ (lag {lag})][, growing by {perMin} a minute].',
  group_no_members:
    'A consumer group has no members[ (lag {lag})][ and falls behind by {perMin} a minute]; the links, when there are any, are the clients that ended when it lost them.',
};

/** A number, or a measure WatchLog formatted: "75", "3.2 GiB", "7 min", "2 h 5 min". */
const MEASURE = /^[<>~≈]?\s?\d[\d.,]*\s?(%|[a-zA-Zµ]{1,7})?(\s\d[\d.,]*\s?[a-zA-Z]{1,7})?$/;
const measure = (v: unknown): string | null =>
  typeof v === 'number' && Number.isFinite(v)
    ? String(v)
    : typeof v === 'string' && MEASURE.test(v)
      ? v
      : null;

/** A sentence with its numbers filled in; a `[part]` without one of its own is left out. */
function filled(sentence: string, facts: Record<string, unknown>): string {
  return sentence.replace(/\[([^\]]*)\]/g, (_m, part: string) => {
    let whole = true;
    const said = part.replace(/\{(\w+)\}/g, (_f, k: string) => {
      const v = measure(facts[k]);
      whole &&= v !== null;
      return v ?? '';
    });
    return whole ? said : '';
  });
}

/** WatchLog's sentence for a reason code; the facts come with it, cleaned. */
export const REASON_CODES = Object.keys(INTEGRATION_SENTENCES);
/** A code this version has no sentence for (a newer finding): its code and facts stand alone. */
export const NO_SENTENCE = 'WatchLog sees something about it; the code says what.';
/** The same finding with more or less known about it (`nginx_server_fails_backend`). */
const VARIANT =
  /_(backend|plain|upstream|rollout|reload|for|unknown|nowhen|long|last|held|open|tried|queue)$/;

function sentenceOf(code: string): string {
  for (let c = code; ; c = c.replace(VARIANT, '')) {
    const said = INTEGRATION_SENTENCES[c];
    if (said) return said;
    if (!VARIANT.test(c)) return NO_SENTENCE;
  }
}

export function reasonSentence(r: { code: string; facts: Record<string, unknown> }): string {
  const f = r.facts;
  switch (r.code) {
    case 'waiting':
      return 'Monitored; waiting for the first report from its collector.';
    case 'collector_missing':
      return f.host
        ? 'No integrations collector has reported from its Docker host yet.'
        : 'No integrations collector has reported from this cluster yet.';
    case 'collector_silent':
      return 'Its integrations collector stopped reporting.';
    case 'unreachable':
      return "The collector can't connect to it.";
    case 'login_failed':
      return 'The collector connects, but its user or password is refused: the access in its settings needs fixing.';
    case 'connected':
      return Number(f.up) < Number(f.members)
        ? 'The collector reaches some of its members, not all.'
        : 'The collector connects to it.';
    case 'no_metrics':
      return f.hint
        ? 'Connected, but none of its key numbers has data; not healthy until one does. Its hint, beside this, names what to fix, with a command when there is one.'
        : "Connected, but none of its key numbers has data; not healthy until one does. Check the integrations collector's log (on a server in Docker: docker logs --tail 50 watchlog-integrations).";
    case 'paused':
      return 'Monitoring is paused: nothing is read until someone resumes it in the service settings.';
    case 'member_down':
      return "One member can't be reached.";
    case 'needs_permission':
      return "A tab can't be filled: the collector's user lacks a privilege.";
    case 'source_unsupported':
      return "A tab can't be filled: the server doesn't have the command it reads (a managed service).";
    default:
      return filled(sentenceOf(r.code), f);
  }
}

const cleanFacts = (facts: Record<string, string | number | null>) =>
  Object.fromEntries(
    Object.entries(facts)
      .slice(0, 12)
      .map(([k, v]) => [text(k, 64), fact(v, k === 'error' ? 512 : 253)]),
  );

const where = (a: ApiApplication) =>
  a.cluster.kind === 'kubernetes'
    ? { namespace: name(a.where.group), address: name(a.where.address) }
    : {
        host: name(a.where.host),
        composeProject: name(a.where.group),
        address: name(a.where.address),
      };

const appField = (a: ApiApplication) => ({
  id: a.id,
  type: a.type,
  name: name(a.name),
  version: text(a.version, 64),
  ...where(a),
  health: a.health,
  reason: {
    code: a.reason.code,
    sentence: reasonSentence(a.reason),
    facts: cleanFacts(a.reason.facts),
  },
  // Why the health is what it is, when a finding (not reachability) decides it.
  ...(a.finding
    ? {
        finding: {
          severity: a.finding.severity,
          code: a.finding.code,
          sentence: reasonSentence(a.finding),
          facts: cleanFacts(a.finding.facts),
        },
      }
    : {}),
  members: a.members,
  lastReportAt: a.lastReportAt,
});

export const listApplicationsTool = defineTool({
  name: 'list_applications',
  title: 'List monitored services',
  description: describe(
    'The services WatchLog monitors in a cluster or Server fleet: databases, caches, queues and web servers (Redis, PostgreSQL, MySQL and MariaDB, MongoDB, Nginx, Traefik, RabbitMQ, Kafka), problems first.',
    "Each has its type, version, where it runs (namespace on Kubernetes; host and Compose project on Docker), health (ok, warning, critical, unknown) with a reason code, a sentence and facts, and how many of its members (pods or containers) the collector reaches. Pass `cluster` to see one cluster; leave it out to see every cluster the token can read. Use get_application for one service's reasons and who connects to it.",
    'Example question: "Is any of our databases unhealthy?"',
  ),
  input: Type.Object(
    {
      cluster: ClusterArg,
      type: Type.Optional(
        Type.Union(
          [
            Type.Literal('redis'),
            Type.Literal('postgres'),
            Type.Literal('nginx'),
            Type.Literal('rabbitmq'),
            Type.Literal('mysql'),
            Type.Literal('mongodb'),
            Type.Literal('traefik'),
            Type.Literal('kafka'),
            Type.Literal('php-fpm'),
            Type.Literal('elasticsearch'),
          ],
          { description: 'Only services of this type.' },
        ),
      ),
    },
    { additionalProperties: false },
  ),
  summarize: (a) => summary(a.cluster, a.type),
  async run(args, { api }) {
    const cluster = args.cluster ? await resolveCluster(api, args.cluster) : null;
    const { applications } = await api.get<{ applications: ApiApplication[] }>(
      '/applications',
      cluster ? { cluster: cluster.id } : undefined,
    );
    const items = applications.filter((a) => !args.type || a.type === args.type);
    return {
      body: {
        ...(cluster ? { cluster: clusterField(cluster) } : {}),
        counts: {
          total: items.length,
          critical: items.filter((a) => a.health === 'critical').length,
          warning: items.filter((a) => a.health === 'warning').length,
        },
      },
      list: {
        key: 'applications',
        items: items.map((a) => ({
          ...appField(a),
          ...(cluster ? {} : { cluster: clusterField(a.cluster) }),
        })),
        total: items.length,
        noun: 'services',
        narrow: 'Problems come first. Pass `cluster` or `type` to narrow it.',
      },
    };
  },
});

export const getApplicationTool = defineTool({
  name: 'get_application',
  title: 'Get a monitored service',
  description: describe(
    'One monitored service (Redis, PostgreSQL, MySQL, MongoDB, Nginx, Traefik, RabbitMQ, Kafka…): its health, every reason WatchLog sees (most severe first, each with a code, a sentence, facts and the workloads or containers it points to), and the workloads or containers that connect to it over the last hour, with connection and failed-connect counts (from network flows; `connected.flows` is false when the agents report none).',
    'Pass `name` as list_applications shows it ("shop/redis" on Kubernetes, "billing/postgres" for a Compose service, or a container name), or its id.',
    'For RabbitMQ it adds `rabbitmq`: the queues that need a look (type, ready, unacked, in and out a second, consumers, how busy, drains in) and the clients that connected in the last 24 hours (bytes each way, a "mostly" guess from the traffic direction, how they ended); pass `queue` for one queue\'s facts, timeline and probable cause. RabbitMQ\'s metrics do not say which client consumes which queue.',
    'For PostgreSQL and MySQL it adds `database`: what the database waited on over the last 15 minutes (the share of active sessions by wait: cpu, io, lock, client, other), the statements that cost the most (calls a second, mean time now and as usual, share of the time, "sent mostly by" when one client clearly sends it, a "probably missing an index" or "N× slower" hint), and who blocks whom (the blocking tree, root blocker first, with each session\'s client, state and how long). Pass `statement` (a queryid or digest from those lists) for one statement\'s facts, its mean time over the last hour, its senders and the tables it names. Statement text is normalised (no values).',
    'Example question: "Why is payments/postgres critical, and which services use it?"',
  ),
  input: Type.Object(
    {
      cluster: ClusterArg,
      name: NameArg('The service name from list_applications, or its id.'),
      queue: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 255,
          description:
            'RabbitMQ only: one queue\'s detail ("orders", or "billing/orders" outside the default vhost).',
        }),
      ),
      statement: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 64,
          pattern: '^[-0-9a-zA-Z]+$',
          description:
            "PostgreSQL or MySQL only: one statement's detail, by its queryid or digest.",
        }),
      ),
    },
    { additionalProperties: false },
  ),
  summarize: (a) => summary(a.cluster, a.name),
  async run(args, { api }) {
    const cluster = await resolveCluster(api, args.cluster);
    const { applications } = await api.get<{ applications: ApiApplication[] }>('/applications', {
      cluster: cluster.id,
    });
    const wanted = args.name.trim();
    const match = applications.filter((a) => a.id === wanted || a.name === wanted);
    if (match.length !== 1) {
      throw new ToolError(
        match.length === 0
          ? 'No monitored service with this name in this cluster.'
          : 'Several services have this name: pass the id.',
        'Take the name or id from list_applications.',
        {
          name: name(wanted),
          services: (match.length ? match : applications).slice(0, 20).map((a) => ({
            id: a.id,
            type: a.type,
            name: name(a.name),
          })),
        },
      );
    }
    const d = await api.get<ApiDetail>(`/applications/${match[0]!.id}`).catch((err: unknown) =>
      notFound(err, 'The service is no longer monitored.', 'Run list_applications again.', {
        name: name(wanted),
      }),
    );
    const rabbit =
      d.page.id === 'rabbitmq' ? await rabbitmqOf(api, match[0]!.id, args.queue) : null;
    const database =
      d.page.id === 'postgres' || d.page.id === 'mysql'
        ? await databaseOf(api, match[0]!.id, args.statement)
        : null;
    return {
      body: {
        cluster: clusterField(cluster),
        ...(rabbit ? { rabbitmq: rabbit } : {}),
        ...(database ? { database } : {}),
        application: {
          ...appField(d.application),
          monitoredSince: d.application.monitoredSince,
          pages: d.page.id === 'generic' ? 'reachability only' : d.page.tabs.map((t) => t.id),
        },
        reasons: d.reasons.slice(0, MAX_REASONS).map((r) => ({
          severity: r.severity,
          code: r.code,
          sentence: reasonSentence(r),
          facts: cleanFacts(r.facts),
          ...(r.links?.length
            ? {
                links: r.links.slice(0, 5).map((l) => ({
                  kind: l.kind,
                  id: name(l.id),
                  name: name(l.name),
                })),
              }
            : {}),
        })),
        connected: d.connected
          ? {
              flows: d.connected.flows,
              window: '1h',
              items: d.connected.items.slice(0, MAX_CONNECTED).map((c) => ({
                kind: c.kind,
                name: name(c.name),
                ...(c.kind === 'workload'
                  ? { namespace: name(c.namespace), workloadKind: text(c.workloadKind, 64) }
                  : {
                      composeProject: name(c.namespace),
                      composeService: name(c.composeService),
                    }),
                connections: c.connections,
                failed: c.failed,
              })),
            }
          : null,
      },
    };
  },
});

interface ApiQueue {
  vhost: string;
  queue: string;
  name: string;
  type: string | null;
  ready: number;
  unacked: number;
  in: number | null;
  out: number | null;
  consumers: number | null;
  busy: number | null;
  drain: { state: string; seconds?: number };
  severity?: string;
}

/** RabbitMQ's queues that need a look, its clients, and one queue when asked (1.1.0). */
async function rabbitmqOf(
  api: { get<T>(path: string, query?: Record<string, string>): Promise<T> },
  id: string,
  queue?: string,
) {
  const soft = <T>(p: Promise<T>) => p.catch(() => null);
  const [q, c] = await Promise.all([
    soft(api.get<{ queues: ApiQueue[]; total: number }>(`/applications/${id}/rabbitmq/queues`)),
    soft(api.get<{ clients: Record<string, unknown>[] }>(`/applications/${id}/rabbitmq/clients`)),
  ]);
  const row = (x: ApiQueue) => ({
    name: name(x.name),
    type: x.type,
    ready: x.ready,
    unacked: x.unacked,
    inPerSecond: x.in,
    outPerSecond: x.out,
    consumers: x.consumers,
    busy: x.busy,
    drainsIn: x.drain.state === 'eta' ? `${x.drain.seconds}s` : x.drain.state,
    ...(x.severity ? { severity: x.severity } : {}),
  });
  let one: unknown = null;
  if (queue) {
    const slash = queue.indexOf('/');
    const vhost = slash > 0 ? queue.slice(0, slash) : '/';
    const qn = slash > 0 ? queue.slice(slash + 1) : queue;
    one = await soft(
      api.get(`/applications/${id}/rabbitmq/queues/${encodeURIComponent(qn)}`, { vhost }),
    );
    if (!one && slash > 0)
      one = await soft(api.get(`/applications/${id}/rabbitmq/queues/${encodeURIComponent(queue)}`));
  }
  return {
    queues: q
      ? {
          total: q.total,
          needALook: q.queues
            .filter((x) => x.severity)
            .slice(0, 20)
            .map(row),
          deepest: [...q.queues]
            .sort((a, b) => b.ready - a.ready)
            .slice(0, 10)
            .map(row),
          note: 'The 200 deepest queues of each node and every queue with messages and no consumer.',
        }
      : null,
    clients: c ? c.clients.slice(0, 30) : null,
    ...(queue
      ? { queue: one ?? { error: 'Queue not found among the queues WatchLog reads.' } }
      : {}),
  };
}

interface ApiPanel {
  id: string;
  kind: string;
  state: string;
  rows?: Record<string, unknown>[];
  nodes?: Record<string, unknown>[];
  series?: { nameKey?: string; name?: string; points: [number, number | null][] }[];
  items?: { label: string; value: number }[];
}

const panelOf = (panels: ApiPanel[] | undefined, id: string) => panels?.find((p) => p.id === id);
const lastOf = (points: [number, number | null][] | undefined) =>
  points?.filter((p) => p[1] !== null).at(-1)?.[1] ?? null;

/** A database's waits, costliest statements and blocking tree, and one statement when asked (1.2). */
async function databaseOf(
  api: { get<T>(path: string, query?: Record<string, string>): Promise<T> },
  id: string,
  statement?: string,
) {
  const soft = <T>(p: Promise<T>) => p.catch(() => null);
  const now = Math.floor(Date.now() / 1000);
  const tab = (t: string, extra: Record<string, string> = {}) =>
    soft(
      api.get<{ panels: ApiPanel[] }>(`/applications/${id}/panels`, {
        tab: t,
        range: '3600',
        ...extra,
      }),
    );
  const [waits, queries, locks, one] = await Promise.all([
    tab('waits', { from: String(now - 900), to: String(now) }),
    tab('queries'),
    tab('locks'),
    statement ? tab('statement', { statement }) : Promise.resolve(null),
  ]);
  const summary = panelOf(waits?.panels, 'summary');
  const stmtRow = (r: Record<string, unknown>) => ({
    id: r.id,
    text: text(String(r.text ?? ''), 300),
    callsPerSecond: r.calls,
    meanSeconds: r.mean,
    usualSeconds: r.usual,
    share: r.share,
    ...(r.sentBy ? { sentMostlyBy: name(String((r.sentBy as { name: string }).name)) } : {}),
    ...(r.hint ? { hint: r.hint } : {}),
  });
  return {
    waitsLast15Minutes: summary?.rows ?? null,
    statements: (panelOf(queries?.panels, 'top')?.rows ?? []).slice(0, 10).map(stmtRow),
    blocking: (panelOf(locks?.panels, 'tree')?.nodes ?? []).slice(0, 20).map((n) => ({
      depth: n.depth,
      client: name(String(n.name ?? '')),
      state: n.state,
      seconds: n.seconds,
      transactionSeconds: n.xact,
      ...(n.query ? { query: text(String(n.query), 300) } : {}),
    })),
    note: 'Statement text is normalised; "sent mostly by" appears only when one client sends at least 70% of a statement.',
    ...(statement
      ? {
          statement: one
            ? {
                facts: panelOf(one.panels, 'facts')?.rows ?? null,
                meanSecondsNow: lastOf(panelOf(one.panels, 'mean')?.series?.[0]?.points),
                meanSecondsLastHour:
                  panelOf(one.panels, 'mean')?.series?.[0]?.points.slice(-12) ?? null,
                senders:
                  panelOf(one.panels, 'senders')?.items?.map((x) => ({
                    client: name(x.label),
                    share: x.value,
                  })) ?? null,
                tables: panelOf(one.panels, 'tables')?.rows ?? null,
              }
            : { error: 'Statement not found among the top statements WatchLog reads.' },
        }
      : {}),
  };
}
