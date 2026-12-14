// SPDX-License-Identifier: AGPL-3.0-only
// Applications (SPEC §4.12): what the list shows for each monitored or discovered service.
import { whenAndAgo } from './format';
import type {
  Application,
  ApplicationConnected,
  ApplicationHealth,
  ApplicationReason,
  DiscoveredService,
} from '@watchlog/api-types';
import type { RouteLocationRaw } from 'vue-router';

export type Family = 'databases' | 'caches' | 'queues' | 'proxies' | 'search';

/** Each type's name, its family (the list's filters) and the one-word kind under the name. */
export const SERVICE_TYPES: Record<string, { name: string; family: Family }> = {
  postgres: { name: 'PostgreSQL', family: 'databases' },
  mysql: { name: 'MySQL', family: 'databases' },
  mongodb: { name: 'MongoDB', family: 'databases' },
  redis: { name: 'Redis', family: 'caches' },
  rabbitmq: { name: 'RabbitMQ', family: 'queues' },
  kafka: { name: 'Kafka', family: 'queues' },
  nginx: { name: 'Nginx', family: 'proxies' },
  traefik: { name: 'Traefik', family: 'proxies' },
  'php-fpm': { name: 'PHP-FPM', family: 'proxies' },
  elasticsearch: { name: 'Elasticsearch', family: 'search' },
};
export const FAMILIES: Family[] = ['databases', 'caches', 'queues', 'proxies', 'search'];

export const serviceName = (type: string) => SERVICE_TYPES[type]?.name ?? type;
export const familyOf = (type: string): Family => SERVICE_TYPES[type]?.family ?? 'databases';

/**
 * What runs, with its version: "Redis 7.2", or "Valkey 8.0 (Redis-compatible)" when a
 * compatible server answers for the type (the collector or the image says which).
 */
export function productText(s: { type: string; version: string | null; product?: string | null }): {
  key: string;
  values: Record<string, unknown>;
} {
  if (s.product === 'valkey') {
    return s.version
      ? { key: 'applications.product.valkey', values: { version: s.version } }
      : { key: 'applications.product.valkeyNoVersion', values: {} };
  }
  if (s.product === 'mariadb') {
    return s.version
      ? { key: 'applications.product.mariadb', values: { version: s.version } }
      : { key: 'applications.product.mariadbNoVersion', values: {} };
  }
  if (s.product === 'ingress-nginx') {
    return s.version
      ? { key: 'applications.product.ingressNginx', values: { version: s.version } }
      : { key: 'applications.product.ingressNginxNoVersion', values: {} };
  }
  return s.version
    ? {
        key: 'applications.product.named',
        values: { name: serviceName(s.type), version: s.version },
      }
    : { key: 'applications.product.nameOnly', values: { name: serviceName(s.type) } };
}

/** Types whose statements or query shapes WatchLog can keep (ADR-138's switch). */
export const QUERY_TEXT = new Set(['postgres', 'mysql', 'mongodb']);

/** Types that need a read-only user before WatchLog can read them (ADR-134). */
export const NEEDS_USER = new Set(['postgres', 'mysql', 'mongodb']);

const ORDER: Record<ApplicationHealth, number> = { critical: 0, warning: 1, unknown: 2, ok: 3 };

export type SortKey = 'problems' | 'name' | 'cluster';

export function sortApplications(list: Application[], by: SortKey): Application[] {
  const byName = (a: Application, b: Application) => a.name.localeCompare(b.name);
  return [...list].sort((a, b) => {
    if (by === 'name') return byName(a, b);
    if (by === 'cluster') return a.cluster.name.localeCompare(b.cluster.name) || byName(a, b);
    return ORDER[a.health] - ORDER[b.health] || byName(a, b);
  });
}

/** Counts per family, for the filter chips (only families with services). */
export function familyCounts(list: Application[]): { family: Family; n: number }[] {
  const n = new Map<Family, number>();
  for (const a of list) n.set(familyOf(a.type), (n.get(familyOf(a.type)) ?? 0) + 1);
  return FAMILIES.filter((f) => n.has(f)).map((f) => ({ family: f, n: n.get(f)! }));
}

/** The one-line reason as an i18n key and its values. */
export function reasonText(
  a: Pick<Application, 'reason' | 'cluster'>,
  formatTime: (iso: string) => string,
): { key: string; values: Record<string, unknown> } {
  const f = a.reason.facts;
  switch (a.reason.code) {
    case 'collector_missing':
      return f.host
        ? { key: 'applications.reason.collectorMissingHost', values: { host: f.host } }
        : { key: 'applications.reason.collectorMissing', values: { cluster: a.cluster.name } };
    case 'collector_silent':
      return {
        key: 'applications.reason.collectorSilent',
        values: { since: formatTime(String(f.since)) },
      };
    case 'unreachable':
      return f.error
        ? { key: 'applications.reason.unreachableError', values: { error: f.error } }
        : { key: 'applications.reason.unreachable', values: {} };
    case 'login_failed':
      return { key: 'applications.reason.loginFailed', values: { error: f.error ?? '' } };
    case 'connected':
      return Number(f.up) < Number(f.members)
        ? { key: 'applications.reason.someDown', values: { up: f.up, members: f.members } }
        : { key: 'applications.reason.connected', values: {} };
    case 'no_metrics':
      return noMetricsText(f, 'applications.reason.noMetrics');
    case 'paused':
      return f.by && f.at
        ? {
            key: 'applications.reason.pausedBy',
            values: { by: f.by, at: formatTime(String(f.at)) },
          }
        : { key: 'applications.reason.paused', values: {} };
    default:
      return { key: 'applications.reason.waiting', values: {} };
  }
}

const NO_METRICS_HINTS = new Set([
  'stub_status_missing',
  'ingress_metrics_off',
  'metrics_off',
  'prometheus_plugin_off',
  'phpfpm_status_off',
]);

/**
 * No metrics (0.10.1): connected, but no key number has data. The words name the one step:
 * the integration's hint, else the collector's log, on the server or in the cluster.
 */
function noMetricsText(
  f: Record<string, unknown>,
  base: string,
): { key: string; values: Record<string, unknown> } {
  const hint = typeof f.hint === 'string' && NO_METRICS_HINTS.has(f.hint) ? f.hint : null;
  if (hint) return { key: `${base}.${hint}`, values: {} };
  return {
    key: `${base}.${f.kind === 'kubernetes' ? 'kubernetes' : 'server'}`,
    values: { host: f.host ?? '', command: f.command ?? '' },
  };
}

/** The health chip's words: "No metrics" is its own state, not "Waiting" (0.10.1). */
export function healthKey(a: Pick<Application, 'health' | 'reason'>): string {
  return a.reason.code === 'no_metrics'
    ? 'applications.health.noMetrics'
    : `applications.health.${a.health}`;
}

/** "staging/postgres" with the cluster's words for where it runs. */
export function whereText(a: Pick<Application, 'cluster' | 'where'>): string {
  const parts = [a.cluster.name];
  if (a.where.host && a.cluster.kind === 'server') parts.push(a.where.host);
  if (a.where.group) parts.push(a.where.group);
  if (a.where.address) parts.push(a.where.address);
  return parts.join(' · ');
}

/** What a discovered service's row says about how it was found. */
export function discoveredHint(d: DiscoveredService): {
  key: string;
  values: Record<string, unknown>;
} {
  if (d.confidence === 'port')
    return { key: 'applications.discovered.byPort', values: { port: d.port } };
  return d.cluster.kind === 'server' && d.group
    ? {
        key: 'applications.discovered.byImageCompose',
        values: { image: d.image, project: d.group, port: d.port },
      }
    : { key: 'applications.discovered.byImage', values: { image: d.image, port: d.port } };
}

/**
 * The fact that counts in a finding's sentence when it isn't `n` ("1 request a second |
 * {answered} requests a second"): it goes in the values as `count`, which vue-i18n reads
 * before `n` to pick the form.
 */
const COUNT_OF: Record<string, string> = {
  no_server_up: 'answered',
  phpfpm_max_children: 'times',
  phpfpm_queue: 'queue',
  phpfpm_slow: 'slow',
  certificate_expiring: 'days',
  no_persistence_store: 'keys',
};

/** A line of "What WatchLog sees": health codes as in the list, the rest by their code. */
export function reasonLine(
  r: ApplicationReason,
  cluster: Application['cluster'],
  formatTime: (iso: string) => string,
  now = Date.now(),
): { key: string; values: Record<string, unknown> } {
  const l = reasonWords(r, cluster, formatTime, now);
  const count = r.facts[COUNT_OF[r.code] ?? ''];
  return typeof count === 'number'
    ? { key: l.key, values: { ...l.values, count: count === 1 ? 1 : 2 } }
    : l;
}

function reasonWords(
  r: ApplicationReason,
  cluster: Application['cluster'],
  formatTime: (iso: string) => string,
  now: number,
): { key: string; values: Record<string, unknown> } {
  const f = r.facts;
  const has = (v: unknown) => v !== null && v !== undefined && v !== '';
  switch (r.code) {
    case 'member_down':
      return f.error
        ? {
            key: 'applications.reason.memberDownError',
            values: { member: f.member, error: f.error },
          }
        : { key: 'applications.reason.memberDown', values: { member: f.member } };
    case 'needs_permission':
      return {
        key: 'applications.reason.needsPermission',
        values: { tab: f.tab, missing: f.missing },
      };
    case 'source_unsupported':
      return { key: 'applications.reason.sourceUnsupported', values: { tab: f.tab } };
    case 'no_metrics':
      // The page shows the command under the line, so the words don't repeat it.
      return noMetricsText(f, 'applications.reason.noMetricsPage');
    case 'waiting':
    case 'collector_missing':
    case 'collector_silent':
    case 'unreachable':
    case 'login_failed':
    case 'connected':
    case 'paused':
      return reasonText({ reason: r, cluster }, formatTime);
    case 'errors_high':
      // Which words depend on what is known: the upstream, and its last rollout.
      return {
        key: f.upstream
          ? !has(f.upstreamPct)
            ? // Traefik's own 503s for a backend with no server up carry no share.
              'integrations.reasons.errors_high_for'
            : f.rollout
              ? 'integrations.reasons.errors_high'
              : 'integrations.reasons.errors_high_upstream'
          : 'integrations.reasons.errors_high_plain',
        values: { ...f },
      };
    case 'queue_no_consumers': {
      // Since when (in the reader's time), or "more than 6 hours"; the consumer that
      // ended, when it did, or that none did.
      const since = typeof f.sinceAt === 'number' ? whenAndAgo(f.sinceAt, now) : null;
      const who = !has(f.consumer) ? '_unknown' : has(f.when) ? '' : '_nowhen';
      return {
        key: `integrations.reasons.queue_no_consumers${since ? '' : '_long'}${who}`,
        values: { ...f, since },
      };
    }
    case 'group_no_members': {
      // Kafka (ADR-166): since when, and the member that ended (how, when), the last
      // member when none is known to have ended, or nobody.
      const since = typeof f.sinceAt === 'number' ? whenAndAgo(f.sinceAt, now) : null;
      const who = !has(f.member)
        ? '_unknown'
        : !has(f.how)
          ? '_last'
          : has(f.when)
            ? ''
            : '_nowhen';
      return {
        key: `integrations.reasons.group_no_members${since ? '' : '_long'}${who}`,
        values: { ...f, since },
      };
    }
    case 'slow_collscan':
    case 'collscan_fills_cache':
      // MongoDB's scans: who sends them, when a client was seen sending the shape; the cache's
      // share only when it is known (application threads evicting can call it full without).
      return {
        key: `integrations.reasons.${has(f.cachePct) ? r.code : 'slow_collscan'}${has(f.client) ? '' : '_plain'}`,
        values: { ...f },
      };
    case 'offline_partitions':
    case 'under_replicated':
      return {
        key: `integrations.reasons.${r.code}${has(f.topic) ? '' : '_plain'}`,
        values: { ...f },
      };
    case 'autovacuum_not_finishing':
    case 'memory_alarm':
    case 'disk_alarm': {
      const named = r.code === 'autovacuum_not_finishing' ? f.table : f.member;
      return {
        key: `integrations.reasons.${r.code}${has(named) ? '' : '_plain'}`,
        values: { ...f },
      };
    }
    case 'long_transaction':
      // Plural by the sessions it blocks; one that blocks nobody is only old.
      return Number(f.blocks) > 0
        ? { key: 'integrations.reasons.long_transaction', values: { ...f, n: f.blocks } }
        : { key: 'integrations.reasons.long_transaction_open', values: { ...f } };
    case 'lock_waits':
      // MySQL names the table and how long the holder's transaction has been open.
      return {
        key:
          has(f.table) && has(f.held)
            ? 'integrations.reasons.lock_waits_held'
            : 'integrations.reasons.lock_waits',
        values: { ...f },
      };
    case 'replica_stopped':
      return {
        key: has(f.member)
          ? 'integrations.reasons.replica_stopped'
          : 'integrations.reasons.replica_stopped_plain',
        values: { ...f, error: f.error ?? '' },
      };
    case 'dead_letters_growing':
      return {
        key:
          f.n === null || f.n === undefined
            ? 'integrations.reasons.dead_letters_growing_queue'
            : 'integrations.reasons.dead_letters_growing',
        values: { ...f },
      };
    case 'no_server_up':
      // Traefik: the backend when WatchLog knows it, else only Traefik's own 503s.
      return {
        key: has(f.backend)
          ? 'integrations.reasons.no_server_up'
          : 'integrations.reasons.no_server_up_unknown',
        values: { ...f },
      };
    case 'metrics_off':
      return {
        key: f.tried
          ? 'integrations.reasons.metrics_off_tried'
          : 'integrations.reasons.metrics_off',
        values: { ...f },
      };
    case 'stub_status_missing':
      return {
        key: f.tried
          ? 'integrations.reasons.stub_status_missing_tried'
          : 'integrations.reasons.stub_status_missing',
        values: { ...f },
      };
    default:
      // An integration's own reasons (slices 7+): integrations.reasons.<code>.
      return { key: `integrations.reasons.${r.code}`, values: { ...f } };
  }
}

/** Where a workload or container that connects to the service is shown. */
export function connectedLink(
  c: ApplicationConnected['items'][number],
  clusterId: string,
): RouteLocationRaw | undefined {
  if (c.kind === 'workload' && c.namespace && c.workloadKind)
    return {
      name: 'workloads',
      query: {
        cluster: clusterId,
        view: 'pods',
        wkind: c.workloadKind,
        wns: c.namespace,
        wname: c.name,
      },
    };
  if (c.kind === 'container' && c.namespace)
    return { name: 'containers', query: { cluster: clusterId, project: c.namespace } };
  return undefined;
}

/** The service's node on the service map, when it is one node there. */
export function serviceMapLink(a: Pick<Application, 'cluster' | 'target'>): RouteLocationRaw {
  const t = a.target;
  const node =
    t.kind === 'workload'
      ? `w:${t.namespace}/${t.workload_kind}/${t.workload}`
      : t.kind === 'container'
        ? `c:${t.container}`
        : undefined;
  return { name: 'service-map', query: { cluster: a.cluster.id, ...(node ? { node } : {}) } };
}

/** A service to connect: one that was found, or one added by hand (an address). */
export interface ConnectTarget {
  cluster: Application['cluster'];
  type: string;
  name: string;
  version: string | null;
  /** "valkey" when a compatible server answers for the type. */
  product?: string | null;
  image: string | null;
  port: number | null;
  host: string | null;
  group: string | null;
  target: Application['target'];
  /** Docker, an address added by hand: the host whose collector reaches it. */
  collectorHost?: string;
}

export type AccessMethod = 'none' | 'generated' | 'entered' | 'reference';

/** The ways to connect each type (ADR-134): a user for PostgreSQL, optional for Redis. */
export function accessOptions(type: string): AccessMethod[] {
  if (type === 'postgres') return ['generated', 'entered', 'reference'];
  if (type === 'redis' || type === 'kafka') return ['none', 'generated', 'entered', 'reference'];
  return ['none'];
}
