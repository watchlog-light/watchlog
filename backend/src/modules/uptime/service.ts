// SPDX-License-Identifier: AGPL-3.0-only
// Monitors as the API sees them (ADR-290): reading and changing an org's monitors on the
// request's connection (RLS), the plan's limits, and the per-target limits that span every
// org (on the owner's connection, counting only).
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import type { CloudPlan } from '../entitlements/plans.js';
import { UPTIME_TARGET_LIMITS, uptimePlan } from '../entitlements/plans.js';
import { spansOf, type MonitorHistory, type Span } from './history.js';
import type { MonitorKind } from './target.js';
import type { ServedBy } from './why.js';

export const INTERVALS = [60, 300, 900] as const;
export const DOWN_AFTER = [2, 3, 5] as const;

export interface MonitorInput {
  name: string;
  kind: MonitorKind;
  target: string;
  host: string;
  intervalS: number;
  timeoutS: number;
  downAfter: number;
  expectMin: number;
  expectMax: number;
  keyword: string | null;
  checker: 'cloud' | 'agent';
  checkerClusterId: string | null;
  checkerHost: string;
  channelIds: string[];
  /** The thing it is linked to; undefined (a change) keeps the one it has. */
  servedBy?: ServedBy | null;
}

export type LimitRefusal =
  | { limit: 'monitors'; max: number; detail: string }
  | { limit: 'interval'; max: number; detail: string }
  | { limit: 'target'; detail: string };

/** The org's plan's uptime limits: refuses a new monitor or an interval it doesn't allow. */
export async function checkPlan(
  db: Database,
  orgId: string,
  plan: CloudPlan | null,
  intervalS: number,
  adding: boolean,
): Promise<LimitRefusal | null> {
  // No plan: the demo (a Community install with its demo flag) has no limits.
  if (!plan) return null;
  const p = uptimePlan(plan);
  if (intervalS < p.minIntervalS) {
    return {
      limit: 'interval',
      max: p.minIntervalS,
      detail: `Checks every ${intervalS / 60} minute${intervalS === 60 ? '' : 's'} are on Pro. Your plan checks every ${p.minIntervalS / 60} minutes at most.`,
    };
  }
  if (adding) {
    const row = await db
      .selectFrom('uptime_monitors')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('org_id', '=', orgId)
      .executeTakeFirstOrThrow();
    if (Number(row.n) >= p.monitors) {
      return {
        limit: 'monitors',
        max: p.monitors,
        detail: `Your plan has ${p.monitors} monitors and all are in use. Remove one, or upgrade to Pro for 50.`,
      };
    }
  }
  return null;
}

/**
 * The limits per target across every org (ADR-290): at most 20 monitors of one host, and at
 * most 60 checks a minute to it, counting this monitor (and leaving out the one it replaces).
 */
export async function checkTarget(
  systemDb: Database,
  host: string,
  intervalS: number,
  replacing: string | null,
): Promise<LimitRefusal | null> {
  const rows = await systemDb
    .selectFrom('uptime_monitors')
    .select(['interval_s'])
    .where('host', '=', host)
    .where('paused_at', 'is', null)
    .$if(replacing !== null, (qb) => qb.where('id', '!=', replacing!))
    .execute();
  const monitors = rows.length + 1;
  const perMinute = rows.reduce((s, r) => s + 60 / r.interval_s, 0) + 60 / intervalS;
  const L = UPTIME_TARGET_LIMITS;
  if (monitors > L.monitorsPerHost || perMinute > L.checksPerMinutePerHost) {
    return {
      limit: 'target',
      detail: `${host} is already checked often by WatchLog Cloud, for several accounts. Check it less often, or write to support@watchlog.io.`,
    };
  }
  return null;
}

export async function insertMonitor(
  db: Database,
  orgId: string,
  userId: string | null,
  m: MonitorInput,
): Promise<string> {
  const id = newId();
  await db
    .insertInto('uptime_monitors')
    .values({
      id,
      org_id: orgId,
      name: m.name,
      kind: m.kind,
      target: m.target,
      host: m.host,
      interval_s: m.intervalS,
      timeout_s: m.timeoutS,
      down_after: m.downAfter,
      expect_min: m.expectMin,
      expect_max: m.expectMax,
      keyword: m.keyword,
      checker: m.checker,
      checker_cluster_id: m.checkerClusterId,
      checker_host: m.checkerHost,
      channel_ids: m.channelIds,
      served_by: m.servedBy ? JSON.stringify(m.servedBy) : null,
      created_by: userId,
    })
    .execute();
  return id;
}

/** Histories of an org's monitors over [from, to]: incidents and gaps (Cloud ones too). */
export async function histories(
  db: Database,
  systemDb: Database,
  monitors: readonly { id: string; checker: string; created_at: Date }[],
  from: number,
  now: number,
): Promise<Map<string, MonitorHistory>> {
  const out = new Map<string, MonitorHistory>();
  if (!monitors.length) return out;
  const ids = monitors.map((m) => m.id);
  const since = new Date(from);
  const [incidents, gaps, proberGaps] = await Promise.all([
    db
      .selectFrom('uptime_incidents')
      .select(['monitor_id', 'kind', 'started_at', 'ended_at'])
      .where('monitor_id', 'in', ids)
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', since)]))
      .execute(),
    db
      .selectFrom('uptime_gaps')
      .select(['monitor_id', 'started_at', 'ended_at'])
      .where('monitor_id', 'in', ids)
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', since)]))
      .execute(),
    monitors.some((m) => m.checker === 'cloud')
      ? systemDb
          .selectFrom('uptime_prober_gaps')
          .select(['started_at', 'ended_at'])
          .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', since)]))
          .execute()
      : Promise.resolve([]),
  ]);
  const prober: Span[] = spansOf(proberGaps, now);
  for (const m of monitors) {
    const own = (rows: { monitor_id: string; started_at: Date; ended_at: Date | null }[]) =>
      spansOf(
        rows.filter((r) => r.monitor_id === m.id),
        now,
      );
    out.set(m.id, {
      createdAtMs: m.created_at.getTime(),
      down: own(incidents.filter((i) => i.kind === 'down')),
      slow: own(incidents.filter((i) => i.kind === 'slow')),
      gaps: [...own(gaps), ...(m.checker === 'cloud' ? prober : [])],
    });
  }
  return out;
}
