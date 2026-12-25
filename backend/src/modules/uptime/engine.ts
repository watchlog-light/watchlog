// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's runtime in the backend (ADR-290): what each checker is to check, and what its
// results change.
//   - The Cloud prober asks for every Cloud monitor (and the "try it" requests) through
//     GET /ingest/v1/uptime/work; each collector gets its own monitors in its config's
//     `uptime` section. Both schedule the checks themselves and post the results.
//   - A result is taken only from the checker its monitor names: the prober for Cloud
//     monitors, the right cluster's collector on the right server for agent ones.
//   - Each result goes to VictoriaMetrics (the org's tier, under the org's id) and through
//     the state machine (state.ts). PostgreSQL is written on a transition, an incident, a gap
//     or a new certificate, never per check. The run counters live in memory: after a
//     restart a monitor needs its N failures again before it is down, a delay of at most
//     two minutes and a half, never a false alarm.
//   - Time the checker couldn't be trusted (the prober's own network down, or silence) is a
//     gap: neither up nor down.
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { encodeWrite, type StoredSeries } from '../own-metrics/wire.js';
import {
  freshRun,
  step,
  usualFromHours,
  type MonitorState,
  type Run,
  type Usual,
} from './state.js';

/** How a checker reports one check (agent/internal/uptime's Result). */
export interface CheckResult {
  id: string;
  at_ms: number;
  ok: boolean;
  error_kind?: string;
  error?: string;
  status?: number;
  total_ms?: number;
  dns_ms?: number;
  connect_ms?: number;
  tls_ms?: number;
  first_byte_ms?: number;
  keyword_found?: boolean;
  redirects?: number;
  cert?: CertFacts;
}

export interface CertFacts {
  names?: string[];
  subject?: string;
  issuer?: string;
  issuerOrg?: string;
  notBefore?: number;
  notAfter?: number;
  fingerprint?: string;
  chain?: string;
  nameMismatch?: string[];
}

/** What a checker is sent for one monitor (agent/internal/uptime's Monitor, plus scheduling). */
export interface WorkItem {
  id: string;
  kind: string;
  target: string;
  timeout_s: number;
  expect_min: number;
  expect_max: number;
  keyword?: string;
  interval_s: number;
  down_after: number;
}

export interface MonitorRow {
  id: string;
  org_id: string;
  kind: string;
  target: string;
  host: string;
  interval_s: number;
  timeout_s: number;
  down_after: number;
  expect_min: number;
  expect_max: number;
  keyword: string | null;
  checker: string;
  checker_cluster_id: string | null;
  checker_host: string;
  paused_at: Date | null;
  state: string;
  state_since: Date;
  created_at: Date;
}

export type Source =
  | { kind: 'prober'; networkOk: boolean }
  | { kind: 'collector'; orgId: string; clusterId: string; host: string };

export interface Trial {
  id: string;
  orgId: string;
  item: WorkItem;
  checker: { kind: 'cloud' } | { kind: 'agent'; clusterId: string; host: string };
  createdAt: number;
  result: CheckResult | null;
  /** A new monitor's first check (firstCheck): its result counts as the monitor's. */
  firstOf?: { monitorId: string; attempt: number };
}

/** The last check of a monitor, for the pages (also read back from VictoriaMetrics). */
export interface LastCheck {
  atMs: number;
  ok: boolean;
  /** The response time without the checker's own lookups (responseMs); null for a failure. */
  totalMs: number | null;
  status: number | null;
  errorKind: string | null;
  error: string | null;
}

/** How often the API process looks for silent checkers (ADR-290). */
export const UPTIME_SWEEP_EVERY_MS = 30_000;
/** A trial waits this long for its result, then is forgotten. */
export const TRIAL_TTL_MS = 60_000;
/** A new monitor's first check is tried again this long after a failed one (the checkers' Recheck). */
export const FIRST_RECHECK_MS = 30_000;
/** The prober is silent when no batch came for this long (ADR-290: 2 minutes). */
export const PROBER_SILENT_MS = 120_000;
/** No gap is opened for this long after a start: the checkers haven't reported yet. */
export const START_GRACE_MS = 180_000;
/** A certificate's last_seen is written at most this often. */
const CERT_TOUCH_MS = 3_600_000;
/** The usual range is read again this often. */
const USUAL_TTL_MS = 3_600_000;

const SERIES = {
  up: 'watchlog_uptime_up',
  /**
   * The response time every page, figure and the slow state read (ADR-305): the check without
   * the checker's own DNS lookups (responseMs).
   */
  response: 'watchlog_uptime_response_no_dns_ms',
  /** The whole check, DNS lookups included: what `response` was until 1.16.6. Written, unread. */
  total: 'watchlog_uptime_response_ms',
  phase: 'watchlog_uptime_phase_ms',
} as const;
export const UPTIME_SERIES = SERIES;

/**
 * A successful check's response time as WatchLog shows it (ADR-305): without the checker's
 * own DNS lookups, so a slow resolver of the checker's never reads as a slow site. An HTTP or
 * keyword check's total holds its lookups (every hop's), so they are taken off: what is left
 * is connecting, TLS and the first byte (and, for a keyword, reading the page up to it). A
 * TCP check's total is its connect and a ping's its round trip: neither holds the lookup.
 * Null for a failure or a result without a time.
 */
export function responseMs(
  kind: string,
  r: Pick<CheckResult, 'ok' | 'total_ms' | 'dns_ms'>,
): number | null {
  if (!r.ok || typeof r.total_ms !== 'number' || !Number.isFinite(r.total_ms)) return null;
  if (kind !== 'http' && kind !== 'keyword') return r.total_ms;
  const dns =
    typeof r.dns_ms === 'number' && Number.isFinite(r.dns_ms) && r.dns_ms > 0 ? r.dns_ms : 0;
  return Math.max(0, r.total_ms - dns);
}

const short = (s: string | undefined, n = 200) =>
  s === undefined ? null : s.length > n ? `${s.slice(0, n - 1)}…` : s;

/** How many first checks a new monitor gets at most: down_after, and one spare. */
const firstTries = (m: Pick<MonitorRow, 'down_after'>) => m.down_after + 1;

export function workItem(m: Pick<MonitorRow, keyof WorkItem | 'keyword'>): WorkItem {
  return {
    id: m.id,
    kind: m.kind,
    target: m.target,
    timeout_s: m.timeout_s,
    expect_min: m.expect_min,
    expect_max: m.expect_max,
    ...(m.keyword ? { keyword: m.keyword } : {}),
    interval_s: m.interval_s,
    down_after: m.down_after,
  };
}

const MONITOR_COLUMNS = [
  'id',
  'org_id',
  'kind',
  'target',
  'host',
  'interval_s',
  'timeout_s',
  'down_after',
  'expect_min',
  'expect_max',
  'keyword',
  'checker',
  'checker_cluster_id',
  'checker_host',
  'paused_at',
  'state',
  'state_since',
  'created_at',
] as const;

export interface UptimeEngineDeps {
  /** The owner's connection: the checkers' reads span every org, writes name the org. */
  systemDb: Database;
  victoria: VictoriaQueryClient | undefined;
  log: Pick<FastifyBaseLogger, 'warn' | 'info' | 'error'>;
  /** Wakes a cluster's collectors waiting on their configuration. */
  notifyCollectors: (clusterId: string) => void;
  /** A monitor's first check came back (Cloud's funnel, ADR-311): never the address. */
  onFirstResult?: (m: Pick<MonitorRow, 'id' | 'org_id' | 'kind'>, to: MonitorState) => void;
  now?: () => number;
  /** Runs `fn` in `ms` (a first check tried again); tests pass their own. */
  after?: (ms: number, fn: () => Promise<void>) => void;
}

/** A monitor's usual response times, from the last 7 days of its hourly percentiles. */
export async function usualOfMonitor(
  db: Database,
  monitorId: string,
  nowMs: number,
): Promise<Usual | null> {
  const hours = await db
    .selectFrom('uptime_hours')
    .select(['p25_ms', 'p50_ms', 'p75_ms'])
    .where('monitor_id', '=', monitorId)
    .where('hour', '>=', new Date(nowMs - 7 * 86_400_000))
    .execute();
  return usualFromHours(hours.map((h) => ({ p25: h.p25_ms, p50: h.p50_ms, p75: h.p75_ms })));
}

export class UptimeEngine {
  private readonly db: Database;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly runs = new Map<string, Run>();
  private readonly lastChecks = new Map<string, LastCheck>();
  private readonly usual = new Map<string, { value: Usual | null; at: number }>();
  private readonly certs = new Map<string, { fingerprint: string; touchedAt: number }>();
  private readonly trials = new Map<string, Trial>();
  private proberSeenAt: number | null = null;
  private proberNetworkOk = true;
  /** Wakes the prober's long-poll when the Cloud work changes. */
  private workWaiters = new Set<() => void>();
  private workVersion = 0;

  constructor(private readonly deps: UptimeEngineDeps) {
    this.db = deps.systemDb;
    this.now = deps.now ?? Date.now;
    this.startedAt = this.now();
  }

  // ------------------------------------------------------------ what to check

  /** Monitors changed: wakes the prober and the collectors of the clusters named. */
  changed(clusterIds: readonly (string | null)[] = []): void {
    this.workVersion++;
    for (const w of this.workWaiters) w();
    this.workWaiters.clear();
    for (const id of new Set(clusterIds)) if (id) this.deps.notifyCollectors(id);
  }

  /** Waits until the Cloud work changes or `ms` pass. */
  waitForWork(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.workWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.workWaiters.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  /**
   * Every Cloud monitor to check, in orgs that aren't suspended or being deleted, on hosts
   * whose owner didn't ask WatchLog to stop (the jobs then pause those monitors as "blocked").
   */
  async cloudWork(): Promise<{ version: string; monitors: WorkItem[]; trials: WorkItem[] }> {
    const rows = await this.db
      .selectFrom('uptime_monitors as m')
      .innerJoin('orgs as o', 'o.id', 'm.org_id')
      .select(MONITOR_COLUMNS.map((c) => `m.${c}` as const))
      .where('m.checker', '=', 'cloud')
      .where('m.paused_at', 'is', null)
      .where('o.suspended_at', 'is', null)
      .where('o.deletion_requested_at', 'is', null)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('uptime_blocked_hosts as b')
              .select('b.host')
              .whereRef('b.host', '=', 'm.host'),
          ),
        ),
      )
      .orderBy('m.id')
      .execute();
    const monitors = rows.map(workItem);
    const trials = this.pendingTrials((t) => t.checker.kind === 'cloud');
    const version = createHash('sha256')
      .update(JSON.stringify([monitors, trials.map((t) => t.id)]))
      .digest('hex')
      .slice(0, 16);
    return { version, monitors, trials };
  }

  /** One collector's monitors (its cluster, its server) and the trials asked of it. */
  async agentWork(
    clusterId: string,
    host: string,
  ): Promise<{ monitors: WorkItem[]; trials: WorkItem[] } | undefined> {
    const rows = await this.db
      .selectFrom('uptime_monitors')
      .select(MONITOR_COLUMNS)
      .where('checker', '=', 'agent')
      .where('checker_cluster_id', '=', clusterId)
      .where('checker_host', '=', host)
      .where('paused_at', 'is', null)
      .orderBy('id')
      .execute();
    const trials = this.pendingTrials(
      (t) =>
        t.checker.kind === 'agent' && t.checker.clusterId === clusterId && t.checker.host === host,
    );
    if (!rows.length && !trials.length) return undefined;
    return { monitors: rows.map(workItem), trials };
  }

  // ------------------------------------------------------------ trials ("try it")

  startTrial(
    orgId: string,
    item: Omit<WorkItem, 'id'>,
    checker: Trial['checker'],
    firstOf?: Trial['firstOf'],
  ): Trial {
    this.sweepTrials();
    const trial: Trial = {
      id: `trial_${randomUUID()}`,
      orgId,
      item: { ...item, id: '' },
      checker,
      createdAt: this.now(),
      result: null,
      ...(firstOf ? { firstOf } : {}),
    };
    trial.item.id = trial.id;
    this.trials.set(trial.id, trial);
    this.changed(checker.kind === 'agent' ? [checker.clusterId] : []);
    return trial;
  }

  /** A trial of this org, or null (unknown, another org's, or expired). */
  trial(orgId: string, id: string): Trial | null {
    this.sweepTrials();
    const t = this.trials.get(id);
    return t && t.orgId === orgId && !t.firstOf ? t : null;
  }

  /**
   * A new monitor's first check, at once (ADR-311): its checker runs it as a trial now instead
   * of at the monitor's place in its interval, which on a 5-minute plan is up to 5 minutes
   * away. The result counts as the monitor's own check. While the monitor still waits after
   * one (it failed, or the prober's network was down), it is tried again FIRST_RECHECK_MS
   * later, down_after + 1 times at most (one spare for a try that didn't count), so an address
   * that doesn't answer reads as down within a minute or two too. A monitor gone, paused or
   * already checked gets none.
   */
  async firstCheck(monitorId: string, attempt = 1): Promise<void> {
    const m = (await this.db
      .selectFrom('uptime_monitors')
      .select(MONITOR_COLUMNS)
      .where('id', '=', monitorId)
      .executeTakeFirst()) as MonitorRow | undefined;
    if (!m || m.paused_at || m.state !== 'waiting' || attempt > firstTries(m)) return;
    if (m.checker !== 'cloud' && !m.checker_cluster_id) return;
    const checker: Trial['checker'] =
      m.checker === 'cloud'
        ? { kind: 'cloud' }
        : { kind: 'agent', clusterId: m.checker_cluster_id!, host: m.checker_host };
    this.startTrial(m.org_id, workItem(m), checker, { monitorId: m.id, attempt });
  }

  private firstCheckAgain(monitorId: string, attempt: number): void {
    const run = () =>
      this.firstCheck(monitorId, attempt).catch((err: Error) =>
        this.deps.log.warn({ err: err.message }, 'uptime: first check not asked again'),
      );
    if (this.deps.after) this.deps.after(FIRST_RECHECK_MS, run);
    else setTimeout(() => void run(), FIRST_RECHECK_MS).unref?.();
  }

  private pendingTrials(match: (t: Trial) => boolean): WorkItem[] {
    this.sweepTrials();
    return [...this.trials.values()].filter((t) => !t.result && match(t)).map((t) => t.item);
  }

  private sweepTrials(): void {
    const cutoff = this.now() - TRIAL_TTL_MS;
    for (const [id, t] of this.trials) if (t.createdAt < cutoff) this.trials.delete(id);
  }

  // ------------------------------------------------------------ results

  /**
   * Applies a batch from one checker. Results for monitors that checker doesn't check, or
   * for unknown monitors, are dropped and counted. Returns how many were taken.
   */
  async take(
    source: Source,
    results: readonly CheckResult[],
  ): Promise<{ taken: number; dropped: number }> {
    const now = this.now();
    if (source.kind === 'prober') await this.proberSeen(now, source.networkOk);
    let dropped = 0;
    const monitorResults: CheckResult[] = [];
    /** A first check's result (as the monitor's), with the trial it came from. */
    const firstOf = new Map<CheckResult, Trial>();
    for (const r of results) {
      if (r.id.startsWith('trial_')) {
        const t = this.trials.get(r.id);
        const fromIt =
          t &&
          (source.kind === 'prober'
            ? t.checker.kind === 'cloud'
            : t.checker.kind === 'agent' &&
              t.checker.clusterId === source.clusterId &&
              t.checker.host === source.host);
        if (t && fromIt && !t.result) {
          t.result = r;
          if (t.firstOf) {
            const asMonitor = { ...r, id: t.firstOf.monitorId };
            firstOf.set(asMonitor, t);
            monitorResults.push(asMonitor);
          }
        } else dropped++;
        continue;
      }
      monitorResults.push(r);
    }
    if (!monitorResults.length) return { taken: 0, dropped };
    const ids = [...new Set(monitorResults.map((r) => r.id))].filter((id) =>
      /^[0-9a-f-]{36}$/.test(id),
    );
    const rows = ids.length
      ? await this.db
          .selectFrom('uptime_monitors')
          .select(MONITOR_COLUMNS)
          .where('id', 'in', ids)
          .execute()
      : [];
    const byId = new Map(rows.map((m) => [m.id, m as MonitorRow]));
    const series = new Map<string, StoredSeries[]>();
    let taken = 0;
    // In time order, so the state machine sees checks as they happened.
    for (const r of [...monitorResults].sort((a, b) => a.at_ms - b.at_ms)) {
      const m = byId.get(r.id);
      const first = firstOf.get(r);
      if (
        !m ||
        !this.fromItsChecker(m, source) ||
        m.paused_at ||
        // A first check of an address changed since: not this monitor's check.
        (first && (first.item.target !== m.target || first.item.kind !== m.kind))
      ) {
        dropped++;
        continue;
      }
      const unreliable = source.kind === 'prober' && !source.networkOk;
      taken++;
      if (!unreliable) {
        const list = series.get(m.org_id) ?? [];
        list.push(...seriesOf(m.id, m.kind, r));
        series.set(m.org_id, list);
        this.lastChecks.set(m.id, {
          atMs: r.at_ms,
          ok: r.ok,
          totalMs: responseMs(m.kind, r),
          status: r.status ?? null,
          errorKind: r.error_kind ?? null,
          error: short(r.error),
        });
      }
      const state = await this.apply(m, r, unreliable);
      if (first?.firstOf && state === 'waiting' && first.firstOf.attempt < firstTries(m)) {
        this.firstCheckAgain(m.id, first.firstOf.attempt + 1);
      }
      if (r.cert?.fingerprint && !unreliable) await this.certificate(m, r.cert, now);
    }
    await this.write(series);
    return { taken, dropped };
  }

  private fromItsChecker(m: MonitorRow, source: Source): boolean {
    if (source.kind === 'prober') return m.checker === 'cloud';
    return (
      m.checker === 'agent' &&
      m.org_id === source.orgId &&
      m.checker_cluster_id === source.clusterId &&
      m.checker_host === source.host
    );
  }

  /** Applies one check; returns the monitor's state after it. */
  private async apply(m: MonitorRow, r: CheckResult, unreliable: boolean): Promise<MonitorState> {
    const run = this.runs.get(m.id) ?? freshRun();
    const usual = await this.usualOf(m);
    const s = step(
      m.state as MonitorState,
      run,
      // The time without the checker's own lookups (ADR-305): a slow resolver is never slow.
      { atMs: r.at_ms, ok: r.ok, totalMs: responseMs(m.kind, r) ?? 0, unreliable },
      m.down_after,
      usual,
    );
    this.runs.set(m.id, s.run);
    if (!unreliable) await this.closeGap(m, r.at_ms);
    if (!s.transition) return m.state as MonitorState;
    const { to, sinceMs } = s.transition;
    const from = m.state as MonitorState;
    const at = new Date(sinceMs);
    if (from === 'waiting' && to !== 'waiting') this.deps.onFirstResult?.(m, to);
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('uptime_monitors')
        .set({
          state: to,
          state_since: at,
          state_error_kind: to === 'down' ? (r.error_kind ?? 'error') : null,
          state_error: to === 'down' ? short(r.error) : null,
        })
        .where('id', '=', m.id)
        .execute();
      // Leaving down or slow ends that incident; entering one starts it.
      for (const kind of ['down', 'slow'] as const) {
        if (from === kind && to !== kind) {
          await tx
            .updateTable('uptime_incidents')
            .set({ ended_at: new Date(r.at_ms) })
            .where('monitor_id', '=', m.id)
            .where('kind', '=', kind)
            .where('ended_at', 'is', null)
            .execute();
        }
      }
      if (to === 'down' || to === 'slow') {
        await tx
          .insertInto('uptime_incidents')
          .values({
            id: newId(),
            org_id: m.org_id,
            monitor_id: m.id,
            kind: to,
            started_at: at,
            error_kind: to === 'down' ? (r.error_kind ?? 'error') : null,
            error: to === 'down' ? short(r.error) : null,
          })
          .onConflict((oc) =>
            oc.columns(['monitor_id', 'kind']).where('ended_at', 'is', null).doNothing(),
          )
          .execute();
      }
    });
    m.state = to;
    m.state_since = at;
    return to;
  }

  /** The usual range, from the last 7 days of hourly percentiles; cached an hour. */
  async usualOf(m: Pick<MonitorRow, 'id' | 'org_id'>): Promise<Usual | null> {
    const hit = this.usual.get(m.id);
    if (hit && this.now() - hit.at < USUAL_TTL_MS) return hit.value;
    const value = await usualOfMonitor(this.db, m.id, this.now());
    this.usual.set(m.id, { value, at: this.now() });
    return value;
  }

  private async certificate(m: MonitorRow, c: CertFacts, now: number): Promise<void> {
    const fp = c.fingerprint!.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(fp) || !c.notAfter || !c.notBefore) return;
    const known = this.certs.get(m.id);
    if (known && known.fingerprint === fp && now - known.touchedAt < CERT_TOUCH_MS) return;
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('uptime_certificates')
        .set({ current: false })
        .where('monitor_id', '=', m.id)
        .where('current', '=', true)
        .where('fingerprint', '!=', fp)
        .execute();
      await tx
        .insertInto('uptime_certificates')
        .values({
          monitor_id: m.id,
          org_id: m.org_id,
          fingerprint: fp,
          names: (c.names ?? []).slice(0, 20).map((n) => n.slice(0, 253)),
          subject: (c.subject ?? '').slice(0, 300),
          issuer: (c.issuer ?? '').slice(0, 300),
          issuer_org: (c.issuerOrg ?? '').slice(0, 300),
          not_before: new Date(c.notBefore! * 1000),
          not_after: new Date(c.notAfter! * 1000),
          chain: (c.chain ?? '').slice(0, 20),
          name_mismatch: (c.nameMismatch ?? []).length > 0,
          last_seen: new Date(now),
          current: true,
        })
        .onConflict((oc) =>
          oc
            .columns(['monitor_id', 'fingerprint'])
            .doUpdateSet({ last_seen: new Date(now), current: true }),
        )
        .execute();
    });
    this.certs.set(m.id, { fingerprint: fp, touchedAt: now });
  }

  private async write(byOrg: Map<string, StoredSeries[]>): Promise<void> {
    const vm = this.deps.victoria;
    if (!vm) return;
    for (const [orgId, series] of byOrg) {
      if (!series.length) continue;
      try {
        // The org's own id as `cluster_id`: its uptime series are the org's (ADR-290).
        await vm.write(authorisedScope(orgId), encodeWrite(series));
      } catch (err) {
        this.deps.log.warn({ err: (err as Error).message, orgId }, 'uptime: writing checks failed');
      }
    }
  }

  /** The last check of each monitor this process has seen. */
  lastCheck(id: string): LastCheck | null {
    return this.lastChecks.get(id) ?? null;
  }

  // ------------------------------------------------------------ gaps

  /** Whether Cloud checks can be trusted now, and since when not. */
  proberStatus(): { ok: boolean; since: number | null; reason: 'network' | 'silent' | null } {
    const now = this.now();
    if (!this.proberNetworkOk) return { ok: false, since: this.proberDownSince, reason: 'network' };
    const seen = this.proberSeenAt ?? this.startedAt;
    if (now - seen > PROBER_SILENT_MS && now - this.startedAt > START_GRACE_MS) {
      return { ok: false, since: seen, reason: 'silent' };
    }
    return { ok: true, since: null, reason: null };
  }

  private proberDownSince: number | null = null;

  private async proberSeen(now: number, networkOk: boolean): Promise<void> {
    const wasSilent = !this.proberStatus().ok && this.proberNetworkOk;
    this.proberSeenAt = now;
    if (networkOk && (!this.proberNetworkOk || wasSilent)) {
      this.proberNetworkOk = true;
      this.proberDownSince = null;
      await this.db
        .updateTable('uptime_prober_gaps')
        .set({ ended_at: new Date(now) })
        .where('ended_at', 'is', null)
        .execute();
    } else if (!networkOk && this.proberNetworkOk) {
      this.proberNetworkOk = false;
      this.proberDownSince = now;
      await this.openProberGap('network', now);
      this.deps.log.warn({}, 'uptime: the prober lost its own network; Cloud checks are paused');
    }
  }

  private async openProberGap(reason: 'network' | 'silent', at: number): Promise<void> {
    await this.db
      .insertInto('uptime_prober_gaps')
      .values({ id: newId(), reason, started_at: new Date(at) })
      .onConflict((oc) =>
        oc
          .expression(sql`(true)`)
          .where('ended_at', 'is', null)
          .doNothing(),
      )
      .execute();
  }

  /**
   * Runs every 30 s: opens a gap for an agent monitor whose collector stopped reporting, and
   * one for the prober when it went silent.
   */
  async sweep(): Promise<void> {
    const now = this.now();
    if (now - this.startedAt < START_GRACE_MS) return;
    const prober = this.proberStatus();
    if (!prober.ok && prober.reason === 'silent') await this.openProberGap('silent', prober.since!);
    const agentMonitors = await this.db
      .selectFrom('uptime_monitors')
      .select(['id', 'org_id', 'interval_s', 'created_at'])
      .where('checker', '=', 'agent')
      .where('paused_at', 'is', null)
      .execute();
    for (const m of agentMonitors) {
      const last =
        this.lastChecks.get(m.id)?.atMs ?? Math.max(this.startedAt, m.created_at.getTime());
      const late = Math.max(2 * m.interval_s * 1000, 180_000);
      if (now - last > late) {
        await this.db
          .insertInto('uptime_gaps')
          .values({
            id: newId(),
            org_id: m.org_id,
            monitor_id: m.id,
            reason: 'not_checked',
            started_at: new Date(last),
          })
          .onConflict((oc) => oc.column('monitor_id').where('ended_at', 'is', null).doNothing())
          .execute();
      }
    }
  }

  private async closeGap(m: MonitorRow, atMs: number): Promise<void> {
    await this.db
      .updateTable('uptime_gaps')
      .set({ ended_at: new Date(atMs) })
      .where('monitor_id', '=', m.id)
      .where('reason', '=', 'not_checked')
      .where('ended_at', 'is', null)
      .execute();
  }

  /** Forgets a deleted monitor's counters. */
  forget(id: string): void {
    this.runs.delete(id);
    this.lastChecks.delete(id);
    this.usual.delete(id);
    this.certs.delete(id);
  }
}

/**
 * The series one result writes: up, and for a success its response time (without the
 * lookups, ADR-305), its whole time and its phases.
 */
export function seriesOf(monitorId: string, kind: string, r: CheckResult): StoredSeries[] {
  const at = r.at_ms;
  const out: StoredSeries[] = [
    { name: SERIES.up, labels: { monitor_id: monitorId }, samples: [[at, r.ok ? 1 : 0]] },
  ];
  const response = responseMs(kind, r);
  if (response !== null && typeof r.total_ms === 'number') {
    out.push({
      name: SERIES.response,
      labels: { monitor_id: monitorId },
      samples: [[at, Math.round(response * 10) / 10]],
    });
    out.push({
      name: SERIES.total,
      labels: { monitor_id: monitorId },
      samples: [[at, Math.round(r.total_ms * 10) / 10]],
    });
    for (const [phase, v] of [
      ['dns', r.dns_ms],
      ['connect', r.connect_ms],
      ['tls', r.tls_ms],
      ['first_byte', r.first_byte_ms],
    ] as const) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out.push({
          name: SERIES.phase,
          labels: { monitor_id: monitorId, phase },
          samples: [[at, Math.round(v * 10) / 10]],
        });
      }
    }
  }
  return out;
}
