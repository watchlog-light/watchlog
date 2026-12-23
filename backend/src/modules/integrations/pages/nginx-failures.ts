// SPDX-License-Identifier: AGPL-3.0-only
// Why Nginx's requests fail (1.6.1): one source for the hero's cause, "Why it fails" and the
// upstream's and URL's drawers, so they say the same thing with the same shares.
//
// The access log says what each try at an upstream server got (an answer, a 5xx the backend
// sent itself, a timeout, a failed connection, no live server); the error log adds why a
// connection failed (refused, unreachable, reset) and what Nginx refused on its own (limits,
// worker_connections, bodies too large, TLS handshakes, emerg). A 502 a backend sends itself is
// never in the error log, so the error log alone missed the demo's bad release; and a timed-out
// try that Nginx retried on another server costs time but no failed request, so the error log
// alone overstated it.
//
// ingress-nginx answers a request for a Service with no ready endpoint itself, with a 503: the
// access log names the upstream ($proxy_upstream_name, `<namespace>-<service>-<port>`) and no
// address, so no try counts it. 1.23.0 agents count those requests by upstream and code
// (watchlog_nginx_answered_total); a 503 there whose Service has no ready endpoint now is
// "noEndpoints", as Traefik's page counts its own 503s (ADR-318, ADR-322). Measured on kind
// with ingress-nginx 1.12.1 and a Deployment scaled to 0.
import type { LogSel } from './nginx-logs.js';
import { goingSince } from './changes.js';
import { history, pastEvents } from './one-page.js';
import { instant, range } from './query.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import type { CausesPanel, Link, PageContext, Severity, Text } from './types.js';

const P = 'integrations.nginx.page.causes';

export type FailureKind =
  | 'answers5xx'
  | 'timeout'
  | 'refused'
  | 'unreachable'
  | 'broken'
  | 'failed'
  | 'noLive'
  | 'noEndpoints'
  | 'limit'
  | 'capacity'
  | 'client'
  | 'config';

export interface Failure {
  kind: FailureKind;
  upstream: string;
  server: string;
  /** The workload behind the server's address ("catalog.js"), when the agents know it. */
  backend: string;
  zone: string;
  /** Failed tries (upstream kinds) or error-log events (Nginx's own refusals) in the window. */
  count: number;
  /** Of every failure in the window: the same denominator wherever it is shown. */
  share: number;
  /** When its current run began (six hours back), unix seconds; null once it is over. */
  since: number | null;
  /** A timed-out try Nginx answered from another server (no 504 for most of them). */
  retried: boolean;
}

const SEVERITY: Record<FailureKind, Severity> = {
  answers5xx: 'critical',
  timeout: 'critical',
  refused: 'critical',
  unreachable: 'critical',
  noLive: 'critical',
  noEndpoints: 'critical',
  broken: 'warning',
  failed: 'warning',
  limit: 'warning',
  capacity: 'critical',
  client: 'info',
  config: 'critical',
};
/** The error log's words for each kind (the phrase under a cause). */
const PHRASE: Record<FailureKind, string> = {
  answers5xx: 'answers5xx',
  timeout: 'upstream_timeout',
  refused: 'upstream_refused',
  unreachable: 'upstream_unreachable',
  broken: 'upstream_reset',
  failed: 'upstream_closed',
  noLive: 'no_live_upstreams',
  noEndpoints: 'no_endpoints',
  limit: 'limit_req',
  capacity: 'worker_connections',
  client: 'body_too_large',
  config: 'emerg',
};
const OWN: Record<string, FailureKind> = {
  limit_req: 'limit',
  limit_conn: 'limit',
  worker_connections: 'capacity',
  too_many_open_files: 'capacity',
  body_too_large: 'client',
  ssl_handshake: 'client',
  emerg: 'config',
  alert: 'config',
};
const CONNECT: Record<string, FailureKind> = {
  upstream_refused: 'refused',
  upstream_unreachable: 'unreachable',
  upstream_reset: 'broken',
  upstream_closed: 'broken',
  upstream_big_header: 'broken',
};

export interface FailureData {
  tries: QuerySeries[];
  connect: QuerySeries[];
  own: QuerySeries[];
  first: QuerySeries[];
  info: QuerySeries[];
  c504: QuerySeries[];
  /** 503s Nginx answered for an upstream it never tried, by upstream (1.23.0 agents). */
  answered?: QuerySeries[];
  answeredFirst?: QuerySeries[];
  /** The upstreams whose Service has no ready endpoint now: its `namespace/name`, its workload. */
  empty?: Map<string, { service: string; backend: string }>;
}

/**
 * The Services behind ingress-nginx's upstream names (`<namespace>-<service>-<port>`, the port
 * as its number or its name) that have no ready endpoint now. Names that match no Service, or
 * a Service with endpoints (a 503 a limit answered), are left out.
 */
export async function emptyServices(
  ctx: PageContext,
  names: string[],
): Promise<Map<string, { service: string; backend: string }>> {
  const out = new Map<string, { service: string; backend: string }>();
  const wanted = new Set(names.filter(Boolean));
  if (!wanted.size) return out;
  const namespaces = new Set<string>();
  for (const n of wanted) {
    const parts = n.split('-');
    for (let i = 1; i < parts.length - 1; i++) namespaces.add(parts.slice(0, i).join('-'));
  }
  if (!namespaces.size) return out;
  const rows = await ctx.db
    .selectFrom('objects')
    .select(['namespace', 'name', 'spec_summary', 'status_summary'])
    .where('cluster_id', '=', ctx.row.cluster_id)
    .where('kind', '=', 'Service')
    .where('deleted_at', 'is', null)
    .where('namespace', 'in', [...namespaces])
    .execute();
  for (const r of rows) {
    const spec = (r.spec_summary ?? {}) as { ports?: { name?: string; port?: number }[] };
    const st = (r.status_summary ?? {}) as {
      ready_endpoints?: number;
      workloads?: { name: string }[];
    };
    if ((st.ready_endpoints ?? 0) > 0) continue;
    for (const p of spec.ports ?? [])
      for (const port of [p.port, p.name]) {
        const name = `${r.namespace}-${r.name}-${port}`;
        if (port !== undefined && port !== '' && wanted.has(name))
          out.set(name, {
            service: `${r.namespace}/${r.name}`,
            backend: st.workloads?.[0]?.name ?? '',
          });
      }
  }
  return out;
}

/** A failure counter's last six hours, a point a minute, zeros where it has none. */
export const pastRuns = async (ctx: PageContext, expr: string): Promise<QuerySeries[]> =>
  (await range(history(ctx), expr)).map((r) => ({ ...r, points: pastEvents(ctx, r.points) }));

export async function failureQueries(ctx: PageContext, sel: LogSel): Promise<FailureData> {
  const O = sel.owner;
  const R = `${ctx.range}s`;
  const T = `watchlog_nginx_upstream_server_tries_total{${O},outcome=~"5xx|timeout|failed|no_live"}`;
  const A = `watchlog_nginx_answered_total{${O},code="503"}`;
  const [tries, connect, own, first, info, c504, answered, answeredFirst] = await Promise.all([
    instant(ctx, `sum by (upstream, server, outcome) (increase(${T}[${R}])) > 0`),
    instant(
      ctx,
      `sum by (upstream, server, cause) (increase(watchlog_nginx_errors_total{${O},cause=~"upstream_refused|upstream_unreachable|upstream_reset|upstream_closed|upstream_big_header"}[${R}])) > 0`,
    ),
    instant(
      ctx,
      `sum by (cause, zone) (increase(watchlog_nginx_errors_total{${O},cause=~"${Object.keys(OWN).join('|')}"}[${R}])) > 0`,
    ),
    // When each failure began: six hours a minute at a time, whatever the page's range.
    pastRuns(ctx, `sum by (upstream, server, outcome) (increase(${T}[1m]))`),
    instant(
      ctx,
      `max by (upstream, server, dst_workload) (last_over_time(watchlog_nginx_upstream_server_info{${O}}[1h]))`,
    ),
    instant(ctx, `sum(increase(watchlog_nginx_requests_total{${sel.L},code="504"}[${R}]))`),
    instant(ctx, `sum by (upstream) (increase(${A}[${R}])) > 0`),
    pastRuns(ctx, `sum by (upstream) (increase(${A}[1m]))`),
  ]);
  const empty = answered.length
    ? await emptyServices(
        ctx,
        answered.map((r) => r.labels.upstream ?? ''),
      )
    : new Map<string, { service: string; backend: string }>();
  return { tries, connect, own, first, info, c504, answered, answeredFirst, empty };
}

/**
 * When the current episode began: the start of the last run of failing points, a quiet stretch
 * of 3 points or more ending a run (so an earlier bad release in the window isn't "since").
 * Null once the last 15 minutes, the window of the page's 5xx share, are quiet.
 */
export const episodeStart = (points: (number | null)[][]): number | null =>
  goingSince(points, 3, 15);

/** Every failure in the window, largest first, with its share of all of them. */
export function failures(d: FailureData): Failure[] {
  const backend = new Map<string, string>();
  for (const r of d.info)
    if (r.labels.dst_workload)
      backend.set(`${r.labels.upstream}\u0000${r.labels.server}`, r.labels.dst_workload);
  const first = new Map<string, number>();
  for (const r of d.first) {
    const t = episodeStart(r.points);
    if (t) first.set(`${r.labels.upstream}\u0000${r.labels.server}\u0000${r.labels.outcome}`, t);
  }
  const timeouts = d.tries
    .filter((r) => r.labels.outcome === 'timeout')
    .reduce((s, r) => s + (r.points[0]?.[1] ?? 0), 0);
  const c504 = d.c504[0]?.points[0]?.[1] ?? 0;
  const out: Omit<Failure, 'share'>[] = [];
  for (const r of d.tries) {
    const up = r.labels.upstream ?? '';
    const server = r.labels.server ?? '';
    const outcome = r.labels.outcome ?? '';
    const count = r.points[0]?.[1] ?? 0;
    if (count <= 0) continue;
    let kind: FailureKind =
      outcome === '5xx'
        ? 'answers5xx'
        : outcome === 'timeout'
          ? 'timeout'
          : outcome === 'no_live'
            ? 'noLive'
            : 'failed';
    if (kind === 'failed') {
      // Why the connection failed: the error log's cause for that server, the most common.
      const why = d.connect
        .filter(
          (c) => c.labels.server === server && (!c.labels.upstream || c.labels.upstream === up),
        )
        .sort((a, b) => (b.points[0]?.[1] ?? 0) - (a.points[0]?.[1] ?? 0))[0];
      kind = CONNECT[why?.labels.cause ?? ''] ?? 'failed';
    }
    out.push({
      kind,
      upstream: up,
      server,
      backend: backend.get(`${up}\u0000${server}`) ?? '',
      zone: '',
      count,
      since: first.get(`${up}\u0000${server}\u0000${outcome}`) ?? null,
      // Most timed-out tries were answered by another server: fewer 504s than timeouts.
      retried: kind === 'timeout' && c504 < timeouts / 2,
    });
  }
  // Nginx's own 503 for a Service with no ready endpoint (ingress-nginx; no try counted it).
  for (const r of d.answered ?? []) {
    const up = r.labels.upstream ?? '';
    const svc = d.empty?.get(up);
    const count = r.points[0]?.[1] ?? 0;
    if (!svc || count <= 0) continue;
    const points = d.answeredFirst?.find((x) => x.labels.upstream === up)?.points;
    out.push({
      kind: 'noEndpoints',
      upstream: up,
      server: svc.service,
      backend: svc.backend,
      zone: '',
      count,
      since: points ? episodeStart(points) : null,
      retried: false,
    });
  }
  const own = new Map<string, Omit<Failure, 'share'>>();
  for (const r of d.own) {
    const kind = OWN[r.labels.cause ?? ''];
    if (!kind) continue;
    const zone = r.labels.zone ?? '';
    const k = `${kind}\u0000${kind === 'limit' ? zone : ''}`;
    const e = own.get(k) ?? {
      kind,
      upstream: '',
      server: '',
      backend: '',
      zone: kind === 'limit' ? zone : '',
      count: 0,
      since: null,
      retried: false,
    };
    e.count += r.points[0]?.[1] ?? 0;
    own.set(k, e);
  }
  const all = [...out, ...own.values()];
  const total = all.reduce((s, f) => s + f.count, 0);
  return all
    .map((f) => ({ ...f, share: total > 0 ? f.count / total : 0 }))
    .sort((a, b) => b.count - a.count);
}

const itemLink = (up: string): Link => ({ kind: 'item', tab: 'upstream', id: up, name: up });

/** One failure in words: the title, the sentence, the log's phrase. */
export function failureItem(f: Failure, minutes: number): CausesPanel['items'][number] {
  const text: Text =
    f.kind === 'limit'
      ? f.zone
        ? { key: `${P}.limit.zone`, values: { zone: f.zone } }
        : { key: `${P}.limit.plain` }
      : f.upstream
        ? {
            key: `${P}.${f.kind}.${f.backend ? 'backend' : 'text'}`,
            values: { upstream: f.upstream, server: f.server, backend: f.backend },
          }
        : { key: `${P}.${f.kind}.plain` };
  return {
    id: `${f.kind}:${f.upstream}:${f.server}:${f.zone}`,
    share: f.share,
    title: { key: `${P}.${f.kind}.title` },
    text: f.retried ? { key: `${P}.timeout.retried`, values: text.values ?? {} } : text,
    phrase: `${P}.phrase.${PHRASE[f.kind]}`,
    perMinute: Math.round((f.count / minutes) * 10) / 10,
    since: f.since,
    severity: f.retried ? 'warning' : SEVERITY[f.kind],
    ...(f.upstream ? { link: itemLink(f.upstream) } : {}),
  };
}

/**
 * "Why it fails" from the failures: the three largest (3 % or more) and the rest. With an
 * upstream, only its own (the drawers), with the same shares as on the page.
 */
export function failuresPanel(
  list: Failure[],
  minutes: number,
  opts: { id?: string; upstream?: string } = {},
): CausesPanel {
  const base = {
    id: opts.id ?? 'causes',
    title: `${P}.title`,
    kind: 'causes' as const,
    span: 1 as const,
    note: { key: `${P}.note` },
  };
  const mine = opts.upstream ? list.filter((f) => f.upstream === opts.upstream) : list;
  if (!mine.length) return { ...base, state: 'ok', items: [], quiet: { key: `${P}.quiet` } };
  const main = opts.upstream
    ? mine.filter((f) => f.share >= 0.01).slice(0, 4)
    : mine.filter((f, i) => i < 3 && f.share >= 0.03);
  const rest = mine.filter((f) => !main.includes(f));
  const items = main.map((f) => failureItem(f, minutes));
  if (rest.length && !opts.upstream) {
    const share = rest.reduce((s, f) => s + f.share, 0);
    const count = rest.reduce((s, f) => s + f.count, 0);
    items.push({
      id: 'rest',
      share,
      title: { key: `${P}.rest.title` },
      text: {
        key: `${P}.rest.text`,
        values: { causes: [...new Set(rest.map((f) => f.kind))].join(',') },
      },
      phrase: [...new Set(rest.map((f) => `${P}.phrase.${PHRASE[f.kind]}`))].slice(0, 2).join('|'),
      perMinute: Math.round((count / minutes) * 10) / 10,
      since: null,
      severity: 'info',
    });
  }
  return { ...base, state: 'ok', items };
}
