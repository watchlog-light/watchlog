// SPDX-License-Identifier: AGPL-3.0-only
// VictoriaMetrics client. Every call carries the cluster it is scoped to, and the
// server enforces it with extra_label (measured: it cannot be escaped; ADR-026/028).
import { currentOrgId, currentScope } from '../db/org-context.js';
import type { OrgQueryLimiter } from './org-queries.js';

export class VictoriaError extends Error {
  constructor(
    message: string,
    /** HTTP status from VictoriaMetrics, or 0 when it was unreachable. */
    readonly status: number,
  ) {
    super(message);
  }
}

declare const authorised: unique symbol;

/**
 * A cluster authorised for the caller's org (ADR-174): every VictoriaMetrics call needs one.
 * Only clusterForOrg (modules/clusters/service.ts) makes one from a user's request; the
 * paths whose cluster comes from a cluster token or the org's own rows make one with
 * authorisedScope, and a test allow-lists them (test/isolation/guards.test.ts).
 */
export interface ClusterScope {
  readonly clusterId: string;
  /**
   * Several clusters of one org at once (ADR-226): queries only, enforced with
   * `extra_filters[]` (one regex over the ids; VictoriaMetrics ANDs it with every selector,
   * measured: a selector naming another cluster answers nothing). `clusterId` is the first,
   * so the retention tier (the org's) is found as for one cluster.
   */
  readonly clusterIds?: readonly string[];
  readonly [authorised]: true;
}

/** For the allow-listed callers only: the cluster is already known to be the org's. */
export function authorisedScope(clusterId: string): ClusterScope {
  return { clusterId } as ClusterScope;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * For clustersForOrg (modules/clusters/service.ts) only: every cluster in `clusterIds` is
 * already known to be the same org's. Queries only; writes, exports and deletions refuse it.
 */
export function authorisedClustersScope(clusterIds: readonly string[]): ClusterScope {
  if (clusterIds.length === 0) throw new Error('a clusters scope needs at least one cluster');
  for (const id of clusterIds) if (!UUID.test(id)) throw new Error(`not a cluster id: ${id}`);
  return { clusterId: clusterIds[0]!, clusterIds: [...clusterIds] } as unknown as ClusterScope;
}

/** Writes, exports and deletions take one cluster, never a clusters scope. */
function single(scope: ClusterScope): void {
  if (scope.clusterIds) throw new Error('a clusters scope can only query');
}

/**
 * Remote-write calls to VictoriaMetrics that have not answered yet, in this process: one of
 * the signals ingest sheds own metrics on (modules/ingest/pressure.ts).
 */
let writesInFlight = 0;
export const victoriaWritesInFlight = (): number => writesInFlight;

/**
 * Days a store keeps samples, from its /flags page: `-retentionPeriod` in h, d, w or y, or a
 * plain number of months (VictoriaMetrics' own unit; 1 month when the flag isn't set). Null
 * when the page doesn't say.
 */
export function retentionDaysOf(flags: string): number | null {
  if (!/^-\w/m.test(flags)) return null;
  const m = /^-retentionPeriod="?([0-9.]+)([hdwy]?)"?\s*$/m.exec(flags);
  if (!m) return 31;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const days = { h: n / 24, d: n, w: n * 7, y: n * 365, '': n * 31 }[
    m[2] as 'h' | 'd' | 'w' | 'y' | ''
  ];
  return Math.max(1, Math.round(days));
}

/** A store's retention is read again after this long. */
const RETENTION_EVERY_MS = 3_600_000;

export class VictoriaClient {
  private kept: { at: number; days: number | null } | null = null;

  constructor(
    protected readonly baseUrl: string,
    private readonly timeoutMs = 10_000,
    protected readonly queryTimeoutMs = 15_000,
  ) {}

  /**
   * How many days this store keeps samples (ADR-313: an alert's chart older than that says so
   * instead of drawing empty boxes). Read from /flags at most hourly; null when it can't say.
   */
  async retentionDays(_clusterId?: string, now = Date.now()): Promise<number | null> {
    if (this.kept && now - this.kept.at < RETENTION_EVERY_MS) return this.kept.days;
    let days: number | null = null;
    try {
      const res = await fetch(new URL('/flags', this.baseUrl), {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) days = retentionDaysOf(await res.text());
    } catch {
      // Unknown: the chart keeps its plain empty line.
    }
    this.kept = { at: now, days };
    return days;
  }

  protected queryUrl(path: string, scope: ClusterScope, params: Record<string, string>): string {
    return this.url(path, scope, params);
  }

  private url(path: string, scope: ClusterScope, params: Record<string, string> = {}): string {
    const u = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (scope.clusterIds) {
      u.searchParams.set('extra_filters[]', `{cluster_id=~"${scope.clusterIds.join('|')}"}`);
    } else {
      u.searchParams.set('extra_label', `cluster_id=${scope.clusterId}`);
    }
    return u.toString();
  }

  /** Forwards a remote_write body unchanged; cluster_id is injected by VictoriaMetrics. */
  async write(scope: ClusterScope, body: Uint8Array): Promise<void> {
    single(scope);
    writesInFlight++;
    try {
      let res: Response;
      try {
        res = await fetch(this.url('/api/v1/write', scope), {
          method: 'POST',
          headers: {
            'content-type': 'application/x-protobuf',
            'content-encoding': 'snappy',
            'x-prometheus-remote-write-version': '0.1.0',
          },
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
      }
      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        throw new VictoriaError(`VictoriaMetrics write failed: ${res.status} ${text}`, res.status);
      }
      await res.body?.cancel();
    } finally {
      writesInFlight--;
    }
  }

  /**
   * The cluster's raw series in [start, end] (unix seconds) as JSON lines, from
   * /api/v1/export, for the org's data export (ADR-181). One stream per VictoriaMetrics.
   */
  async exportSeries(scope: ClusterScope, start: number, end: number): Promise<Response[]> {
    single(scope);
    const url = this.url('/api/v1/export', scope, {
      'match[]': `{cluster_id="${scope.clusterId}"}`,
      start: String(start),
      end: String(end),
    });
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
    } catch (err) {
      throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
    }
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      throw new VictoriaError(`VictoriaMetrics export failed: ${res.status} ${text}`, res.status);
    }
    return [res];
  }

  /**
   * Each VictoriaMetrics this client reads and writes, on its own: one here, one per tier for
   * the tiered client. For work that must stay inside the store its data came from (ADR-305).
   */
  stores(): VictoriaClient[] {
    return [this];
  }

  /**
   * After samples were written into the past: makes them searchable now
   * (/internal/force_flush; otherwise within a second or so, and a query at once misses them),
   * then drops the cache of query results (/internal/resetRollupResultCache), where a range
   * cached before would leave them out.
   */
  async settleWrites(): Promise<void> {
    for (const path of ['/internal/force_flush', '/internal/resetRollupResultCache']) {
      let res: Response;
      try {
        res = await fetch(new URL(path, this.baseUrl), {
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
      }
      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        throw new VictoriaError(
          `VictoriaMetrics ${path} failed: ${res.status} ${text}`,
          res.status,
        );
      }
      await res.body?.cancel();
    }
  }

  /**
   * Deletes every series of the cluster (/api/v1/admin/tsdb/delete_series), for an org's
   * deletion (ADR-181). Answers how many series there were, per VictoriaMetrics.
   */
  async deleteSeries(scope: ClusterScope, now = Date.now()): Promise<Record<string, number>> {
    return { all: await this.deleteIn(this.baseUrl, scope, now) };
  }

  /**
   * Deletes the series a selector matches in every cluster of every org: installation-wide
   * guarantees only, such as the 24 hours Nginx client addresses are kept (ADR-251). Never
   * an org's action; those go through deleteSeries and its cluster scope.
   */
  async deleteMatchingEverywhere(match: string): Promise<void> {
    await deleteMatchingIn(this.baseUrl, match);
  }

  /**
   * One cluster's series with these labels, in [start, end] (unix seconds), as JSON lines:
   * Measurements (ADR-296) copy one monitor's checks into the org that claims it. The
   * cluster label is the scope's (extra_label), whatever `labels` says.
   */
  async exportMatching(
    scope: ClusterScope,
    labels: Record<string, string>,
    start: number,
    end: number,
  ): Promise<string[]> {
    single(scope);
    const url = this.url('/api/v1/export', scope, {
      'match[]': selectorOf(scope, labels),
      start: String(start),
      end: String(end),
    });
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
    } catch (err) {
      throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
    }
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      throw new VictoriaError(`VictoriaMetrics export failed: ${res.status} ${text}`, res.status);
    }
    return (await res.text()).split('\n').filter((l) => l.trim());
  }

  /**
   * Deletes one cluster's series with these labels (delete_series, scoped by extra_label):
   * a measurement's monitor when the measurement ends or is claimed (ADR-296).
   */
  async deleteMatching(scope: ClusterScope, labels: Record<string, string>): Promise<void> {
    await this.deleteMatchingScoped(this.baseUrl, scope, labels);
  }

  protected async deleteMatchingScoped(
    base: string,
    scope: ClusterScope,
    labels: Record<string, string>,
  ): Promise<void> {
    single(scope);
    const u = new URL('/api/v1/admin/tsdb/delete_series', base);
    u.searchParams.set('match[]', selectorOf(scope, labels));
    u.searchParams.set('extra_label', `cluster_id=${scope.clusterId}`);
    let res: Response;
    try {
      res = await fetch(u, { method: 'POST', signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
    } catch (err) {
      throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
    }
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      throw new VictoriaError(
        `VictoriaMetrics delete_series failed: ${res.status} ${text}`,
        res.status,
      );
    }
    await res.body?.cancel();
  }

  protected async deleteIn(base: string, scope: ClusterScope, now: number): Promise<number> {
    single(scope);
    const match = `{cluster_id="${scope.clusterId}"}`;
    const ask = async (path: string, params: Record<string, string>, method = 'GET') => {
      const u = new URL(path, base);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      u.searchParams.set('extra_label', `cluster_id=${scope.clusterId}`);
      let res: Response;
      try {
        res = await fetch(u, { method, signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
      } catch (err) {
        throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
      }
      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        throw new VictoriaError(
          `VictoriaMetrics ${path} failed: ${res.status} ${text}`,
          res.status,
        );
      }
      return res;
    };
    // Counted over the longest retention (30 days and a day), for the deletion's record.
    const listed = await ask('/api/v1/series', {
      'match[]': match,
      start: String(Math.floor(now / 1000) - 31 * 86_400),
      end: String(Math.floor(now / 1000)),
    });
    const body = (await listed.json().catch(() => ({}))) as { data?: unknown[] };
    await ask('/api/v1/admin/tsdb/delete_series', { 'match[]': match }, 'POST');
    return Array.isArray(body.data) ? body.data.length : 0;
  }
}

const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const LABEL_VALUE = /^[A-Za-z0-9_.:-]{1,200}$/;

/** A selector of the scope's cluster and these labels; refuses anything but plain values. */
function selectorOf(scope: ClusterScope, labels: Record<string, string>): string {
  const parts = [`cluster_id="${scope.clusterId}"`];
  for (const [k, v] of Object.entries(labels)) {
    if (!LABEL.test(k) || k === 'cluster_id' || !LABEL_VALUE.test(v)) {
      throw new Error(`not a plain label: ${k}`);
    }
    parts.push(`${k}="${v}"`);
  }
  return `{${parts.join(',')}}`;
}

/** Exports and deletions read or remove a whole cluster's series: minutes, not seconds. */
const EXPORT_TIMEOUT_MS = 10 * 60_000;

/** delete_series with a selector and no cluster label, in one VictoriaMetrics. */
export async function deleteMatchingIn(base: string, match: string): Promise<void> {
  const u = new URL('/api/v1/admin/tsdb/delete_series', base);
  u.searchParams.set('match[]', match);
  let res: Response;
  try {
    res = await fetch(u, { method: 'POST', signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
  } catch (err) {
    throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
  }
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new VictoriaError(
      `VictoriaMetrics delete_series failed: ${res.status} ${text}`,
      res.status,
    );
  }
  await res.body?.cancel();
}

/** One series of a query result. Values are numbers, or null for NaN/Inf. */
export interface QuerySeries {
  labels: Record<string, string>;
  points: [number, number | null][];
}

interface PromResponse {
  status: string;
  error?: string;
  data?: {
    resultType: 'matrix' | 'vector';
    result: {
      metric: Record<string, string>;
      value?: [number, string];
      values?: [number, string][];
    }[];
  };
}

function toNumber(v: string): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export class VictoriaQueryClient extends VictoriaClient {
  private limiter: OrgQueryLimiter | null = null;

  /**
   * Cloud (SR-9): each org's queries share ORG_QUERIES slots; the org is the request's
   * (db/org-context.ts). Queries outside an org's request are not counted.
   */
  limitPerOrg(limiter: OrgQueryLimiter): void {
    this.limiter = limiter;
  }

  private get(
    path: string,
    scope: ClusterScope,
    params: Record<string, string>,
  ): Promise<PromResponse> {
    const orgId = this.limiter ? currentOrgId() : null;
    return orgId
      ? this.limiter!.run(orgId, () => this.fetchQuery(path, scope, params), currentScope())
      : this.fetchQuery(path, scope, params);
  }

  private async fetchQuery(
    path: string,
    scope: ClusterScope,
    params: Record<string, string>,
  ): Promise<PromResponse> {
    let res: Response;
    try {
      res = await fetch(this.queryUrl(path, scope, params), {
        signal: AbortSignal.timeout(this.queryTimeoutMs),
      });
    } catch (err) {
      throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
    }
    const body = (await res
      .json()
      .catch(() => ({ status: 'error', error: 'invalid JSON' }))) as PromResponse;
    if (!res.ok || body.status !== 'success') {
      throw new VictoriaError(
        `VictoriaMetrics query failed: ${res.status} ${body.error ?? ''}`.trim(),
        res.status,
      );
    }
    return body;
  }

  /** Instant query; cluster_id is always enforced by VictoriaMetrics. */
  async query(scope: ClusterScope, expr: string, time?: number): Promise<QuerySeries[]> {
    const params: Record<string, string> = { query: expr };
    if (time !== undefined) params.time = String(time);
    const body = await this.get('/api/v1/query', scope, params);
    return (body.data?.result ?? []).map((r) => ({
      labels: r.metric,
      points: r.value ? [[r.value[0], toNumber(r.value[1])]] : [],
    }));
  }

  /**
   * An instant query over every cluster of every org, one answer per store: the worker's few
   * bounded counts for the Cloud admin (ADR-372), which group by `cluster_id`. Never for a
   * request of an org; those go through query and its cluster scope. A store that can't answer
   * is an error of its own, so the other's answer is kept.
   */
  async queryEverywhere(
    expr: string,
    time?: number,
  ): Promise<PromiseSettledResult<QuerySeries[]>[]> {
    return Promise.allSettled(
      this.stores().map((s) =>
        (s as VictoriaQueryClient).queryAllClusters(expr, time ?? Date.now() / 1000),
      ),
    );
  }

  private async queryAllClusters(expr: string, time: number): Promise<QuerySeries[]> {
    const u = new URL('/api/v1/query', this.baseUrl);
    u.searchParams.set('query', expr);
    u.searchParams.set('time', String(Math.floor(time)));
    let res: Response;
    try {
      res = await fetch(u, { signal: AbortSignal.timeout(this.queryTimeoutMs) });
    } catch (err) {
      throw new VictoriaError(`VictoriaMetrics unreachable: ${(err as Error).message}`, 0);
    }
    const body = (await res.json().catch(() => ({ status: 'error' }))) as PromResponse;
    if (!res.ok || body.status !== 'success') {
      throw new VictoriaError(`VictoriaMetrics query failed: ${res.status}`, res.status);
    }
    return (body.data?.result ?? []).map((r) => ({
      labels: r.metric,
      points: r.value ? [[r.value[0], toNumber(r.value[1])]] : [],
    }));
  }

  /** Range query; cluster_id is always enforced by VictoriaMetrics. */
  async queryRange(
    scope: ClusterScope,
    expr: string,
    start: number,
    end: number,
    step: number,
  ): Promise<QuerySeries[]> {
    const body = await this.get('/api/v1/query_range', scope, {
      query: expr,
      start: String(start),
      end: String(end),
      step: `${step}s`,
    });
    return (body.data?.result ?? []).map((r) => ({
      labels: r.metric,
      points: (r.values ?? []).map(([t, v]) => [t, toNumber(v)] as [number, number | null]),
    }));
  }
}
