// SPDX-License-Identifier: AGPL-3.0-only
// Where an Nginx service's numbers come from (SPEC §4.12, v0.3 slice 10), for its page,
// its list row, its alert rules and MCP alike:
//   - ingress-nginx with its metrics on: the controller's own series, which the
//     collector labels service=<id> (ingress_namespace, ingress, backend, status);
//   - anything else (plain Nginx, or ingress-nginx without --enable-metrics): the node
//     agents' eBPF HTTP series (ADR-139), which carry the workload or container, not the
//     service: they are selected by the service's target and port, and given its id
//     with label_set so a rule or a list sees one series per service.
import type { Database } from '../../db/index.js';

/** As catalog.ts escapes label values (kept here: catalog.ts imports this file). */
const escapeLabelValue = (v: string) =>
  v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

/** One Nginx service as its expressions need it. */
export interface NginxSource {
  id: string;
  /** true: ingress-nginx's own metrics; false: eBPF. */
  ingress: boolean;
  /** The eBPF server series' matchers (workload or container, and port); null: none. */
  server: string | null;
  /** The eBPF client series' matchers (its upstream edges); null: none. */
  client: string | null;
  /**
   * The log series' matchers (1.5, ADR-251): the agents label the series they derive from
   * Nginx's logs with the same owner as their eBPF series (workload, container, or the
   * server's unit); null when the target has none.
   */
  logs: string | null;
  /** One site, URL pattern or upstream (1.5: their pages' alerts), on the log series. */
  item?: NginxItem;
}

/** A site, URL pattern or upstream of an Nginx service. */
export interface NginxItem {
  site?: string;
  pattern?: string;
  upstream?: string;
}

/** The log series' matcher of an item. */
export const itemMatchers = (i: NginxItem | undefined): string =>
  [
    ...(i?.site ? [m('site', i.site)] : []),
    ...(i?.pattern ? [m('pattern', i.pattern)] : []),
    ...(i?.upstream ? [m('upstream', i.upstream)] : []),
  ].join(',');

type Target =
  | { kind: 'workload'; namespace: string; workload_kind: string; workload: string; port: number }
  | { kind: 'compose'; compose_project: string; compose_service: string; port: number }
  | { kind: 'container'; container: string; port: number }
  | { kind: 'native'; host: string; source: 'service' | 'process'; workload: string; port: number }
  | { kind: 'address'; address: string };

const m = (label: string, v: string) => `${label}="${escapeLabelValue(v)}"`;

/** The eBPF source labels of a service's target (the node agents' Source labels). */
export function sourceMatchers(t: Target): string | null {
  switch (t.kind) {
    case 'workload':
      return [
        m('namespace', t.namespace),
        m('workload_kind', t.workload_kind),
        m('workload', t.workload),
      ].join(',');
    case 'compose':
      return [
        m('compose_project', t.compose_project),
        m('compose_service', t.compose_service),
      ].join(',');
    case 'container':
      return m('container', t.container);
    case 'native':
      // A service installed on a server (ADR-212): the server agent's eBPF series carry the
      // host and the unit or process group as the workload (0.10.1: missing until then, so a
      // server's Nginx showed no requests, errors or latency).
      return [
        m('host', t.host),
        m('workload_kind', t.source === 'service' ? 'Service' : 'ProcessGroup'),
        m('workload', t.workload),
      ].join(',');
    default:
      return null;
  }
}

/** What the collector last said about it: ingress-nginx with metrics, or not. */
export function nginxSource(row: {
  id: string;
  target: unknown;
  status_details: unknown;
}): NginxSource {
  const extra = (
    row.status_details as { extra?: { nginx?: { flavour?: string; metrics?: boolean }[] } } | null
  )?.extra?.nginx?.[0];
  const t = row.target as Target;
  const src = sourceMatchers(t);
  const port = 'port' in t ? t.port : null;
  return {
    id: row.id,
    ingress: extra?.flavour === 'ingress' && extra.metrics === true,
    server: src && port ? `${src},${m('port', String(port))}` : null,
    client: src,
    logs: src,
  };
}

/** Kinds of numbers the alert catalog asks for. */
export type NginxMetric =
  | 'requests'
  | '5xx_ratio'
  | 'p95'
  | 'upstream_down'
  | 'cert_expiry'
  /** 1.5 (ADR-251), from the logs: p95 against its usual, dropped connections, a failed
   * reload, rate-limit rejections against their usual. */
  | 'p95_vs_usual'
  | 'dropped'
  | 'reload_failed'
  | 'ratelimit_vs_usual';

const ID = (s: NginxSource, expr: string) =>
  `label_set(${expr}, "service", "${escapeLabelValue(s.id)}", "service_type", "nginx")`;

/**
 * One expression for several services, one series each (labels service and
 * service_type): ingress-nginx's own series by service, the others' eBPF series given
 * their id. `sel` adds the request's scope to the collector's series.
 */
export function nginxExpr(
  metric: NginxMetric,
  sources: NginxSource[],
  sel: (...extra: string[]) => string,
  r: string,
): string {
  const BY = 'service, service_type';
  const parts: string[] = [];
  // An item's alert (a site, a pattern, an upstream) reads only the log series.
  const ing = (x: string) => {
    if (!sources.some((x) => x.item)) parts.push(x);
  };
  switch (metric) {
    case 'requests':
      ing(`sum by (${BY}) (rate(nginx_ingress_controller_requests${sel()}[${r}]))`);
      break;
    case '5xx_ratio':
      ing(
        // No 5xx series at all is 0 %, not no answer (the list showed "—").
        `(sum by (${BY}) (rate(nginx_ingress_controller_requests${sel('status=~"5.."')}[${r}])) or sum by (${BY}) (rate(nginx_ingress_controller_requests${sel()}[${r}])) * 0) / (sum by (${BY}) (rate(nginx_ingress_controller_requests${sel()}[${r}])) > 0)`,
      );
      break;
    case 'p95':
      ing(
        `histogram_quantile(0.95, sum by (${BY}, le) (rate(nginx_ingress_controller_request_duration_seconds_bucket${sel()}[${r}])))`,
      );
      break;
    case 'upstream_down':
      // An Ingress whose backend Service has no ready endpoint (the controller says so).
      ing(
        `max by (${BY}, ingress_namespace, ingress) (nginx_ingress_controller_orphan_ingress${sel('type="no-endpoint"')})`,
      );
      break;
    case 'cert_expiry':
      ing(
        `min by (${BY}, tls_host) (nginx_ingress_controller_ssl_expire_time_seconds${sel()}) - time()`,
      );
      break;
  }
  for (const s of sources) {
    // The logs first (1.5): what they cover they answer; eBPF stays behind them for an
    // Nginx whose logs aren't read (`or` keeps the left side where both have the service).
    // ingress-nginx's own metrics stay first for what they cover (requests, 5xx, latency,
    // upstreams, certificates); the logs add the rest.
    const own = ['requests', '5xx_ratio', 'p95', 'upstream_down', 'cert_expiry'].includes(metric);
    const lg = !s.ingress || s.item || !own ? logExpr(metric, s, r) : null;
    if (lg) parts.push(ID(s, lg));
    if (s.ingress || s.item) continue;
    if (metric === 'requests' && s.server) {
      parts.push(ID(s, `sum(rate(watchlog_http_server_requests_total{${s.server}}[${r}]))`));
    } else if (metric === '5xx_ratio' && s.server) {
      parts.push(
        ID(
          s,
          `(sum(rate(watchlog_http_server_requests_total{${s.server},class="5xx"}[${r}])) or vector(0)) / (sum(rate(watchlog_http_server_requests_total{${s.server}}[${r}])) > 0)`,
        ),
      );
    } else if (metric === 'p95' && s.server) {
      parts.push(
        ID(
          s,
          `histogram_quantile(0.95, sum by (le) (rate(watchlog_http_server_request_duration_seconds_bucket{${s.server}}[${r}])))`,
        ),
      );
    } else if (metric === 'upstream_down' && s.client) {
      // An upstream every connection to which failed (no endpoint, or none answering).
      const by =
        'dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst_service, dst, dst_port';
      const failed = `sum by (${by}) (increase(watchlog_flow_connect_failed_total{${s.client}}[5m]))`;
      const tried = `sum by (${by}) (increase(watchlog_flow_connections_total{${s.client}}[5m]))`;
      parts.push(ID(s, `(${failed} >= ${tried}) and (${failed} > 0)`));
    }
  }
  return parts.length ? parts.map((p) => `(${p})`).join(' or ') : 'vector(0) < 0';
}

/** A cluster's Nginx services (or one of them) as expression sources. */
export async function nginxSources(
  db: Database,
  clusterId: string,
  serviceId?: string,
): Promise<NginxSource[]> {
  let q = db
    .selectFrom('integrations')
    .select(['id', 'target', 'status_details'])
    .where('cluster_id', '=', clusterId)
    .where('type', '=', 'nginx');
  if (serviceId) q = q.where('id', '=', serviceId);
  return (await q.execute()).map(nginxSource);
}

/** A log series selector of one source: its owner and item. */
const logSel = (s: NginxSource) => `{${[s.logs, itemMatchers(s.item)].filter(Boolean).join(',')}}`;

/**
 * The expression of one source from its log series (1.5, ADR-251), or null when the logs
 * don't answer that metric. Each is one series without labels (the caller sets the id).
 */
export function logExpr(metric: NginxMetric, s: NginxSource, r: string): string | null {
  if (!s.logs) return null;
  const L = logSel(s);
  const req = s.item?.pattern || s.item?.upstream ? 'watchlog_nginx_pattern_requests_total' : '';
  switch (metric) {
    case 'requests':
      return req
        ? `sum(rate(${req}${L}[${r}]))`
        : `sum(rate(watchlog_nginx_requests_total${L}[${r}]))`;
    case '5xx_ratio':
      return req
        ? `(sum(rate(${req}${withM(L, 'class="5xx"')}[${r}])) or vector(0)) / (sum(rate(${req}${L}[${r}])) > 0)`
        : `(sum(rate(watchlog_nginx_requests_total${withM(L, 'code=~"5.."')}[${r}])) or vector(0)) / (sum(rate(watchlog_nginx_requests_total${L}[${r}])) > 0)`;
    case 'p95':
      if (s.item?.pattern)
        return `max(avg_over_time(watchlog_nginx_pattern_seconds${withM(L, 'quantile="0.95"')}[${r}]))`;
      if (s.item?.upstream)
        return `histogram_quantile(0.95, sum by (le) (rate(watchlog_nginx_upstream_seconds_bucket${L}[${r}])))`;
      return `histogram_quantile(0.95, sum by (le) (rate(watchlog_nginx_request_seconds_bucket${L}[${r}])))`;
    case 'p95_vs_usual': {
      // Now (10 minutes) over the median of the last day's 5-minute p95s, when p95 is at
      // least 100 ms (a 2 ms to 5 ms change is noise).
      const bucket = s.item?.upstream
        ? 'watchlog_nginx_upstream_seconds_bucket'
        : 'watchlog_nginx_request_seconds_bucket';
      const now = `histogram_quantile(0.95, sum by (le) (rate(${bucket}${L}[10m])))`;
      const usual = `quantile_over_time(0.5, histogram_quantile(0.95, sum by (le) (rate(${bucket}${L}[5m])))[1d:5m] offset 10m)`;
      return `(${now} > 0.1) / (${usual} > 0)`;
    }
    case 'upstream_down':
      // An upstream no server answered in 5 minutes: every try failed, timed out or found
      // none live, and there were tries.
      return `count((sum by (upstream) (increase(watchlog_nginx_upstream_server_tries_total${withM(L, 'outcome="ok"')}[5m])) or sum by (upstream) (increase(watchlog_nginx_upstream_server_tries_total${L}[5m])) * 0) == 0 and sum by (upstream) (increase(watchlog_nginx_upstream_server_tries_total${L}[5m])) >= 5)`;
    case 'dropped':
      // Connections dropped a minute: worker_connections reached (the error log), or
      // accepted minus handled (stub_status).
      return `sum(rate(watchlog_nginx_errors_total${withM(L, 'cause=~"worker_connections|too_many_open_files"')}[${r}])) * 60`;
    case 'reload_failed':
      return `sum(increase(watchlog_nginx_errors_total${withM(L, 'cause="emerg"')}[10m]))`;
    case 'ratelimit_vs_usual':
      // limit_req and limit_conn rejections a second against the last day's, when at least
      // one a second.
      return `(sum(rate(watchlog_nginx_errors_total${withM(L, 'cause=~"limit_req|limit_conn"')}[10m])) > 1) / clamp_min(sum(rate(watchlog_nginx_errors_total${withM(L, 'cause=~"limit_req|limit_conn"')}[1d] offset 10m)), 0.05)`;
    case 'cert_expiry':
      return `min(watchlog_nginx_certificate_expiry_seconds${L}) - time()`;
  }
  return null;
}

function withM(sel: string, extra: string): string {
  return sel === '{}' ? `{${extra}}` : `${sel.slice(0, -1)},${extra}}`;
}
