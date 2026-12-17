// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's periodic work in the alert worker (ADR-290), across every org on the owner's
// connection:
//   - the hourly summaries: checks, failures and response percentiles per monitor and hour,
//     read from VictoriaMetrics into uptime_hours (the usual range and the slow state use them);
//   - retention: hours 14 days; incidents and gaps by plan (Free 90 days, Pro 13 months);
//   - a downgrade: the monitors beyond Free's 5 and the intervals under 5 minutes, named to the
//     Owners by email before the grace ends (ADR-177), then paused and lengthened;
//   - a host whose owner asked WatchLog to stop: its Cloud monitors paused ("blocked");
//   - once a process, the checks stored before 1.16.6 rewritten to the response time without
//     the checker's DNS lookups, and their hours summarised again (ADR-305).
import type { Database } from '../../db/index.js';
import { deliver, render } from '../../lib/mail.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { transport } from '../alerts/channels.js';
import { uptimeDowngradeEmail } from '../emails/notices.js';
import { uptimePlan, type CloudPlan } from '../entitlements/plans.js';
import type { EntitlementsService } from '../entitlements/service.js';
import type { AlertingSettings } from '../settings/service.js';
import { UPTIME_SERIES } from './engine.js';
import { rewriteResponse } from './rewrite-response.js';
import { newId } from '../../lib/ids.js';

export const UPTIME_JOBS_EVERY_MS = 10 * 60_000;
/** Hours are summarised this many back, so a short outage of the worker loses none. */
const HOURS_BACK = 3;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const HOURS_KEPT_DAYS = 14;
/** History without a plan (the demo). */
const DEMO_HISTORY_DAYS = 90;

export interface UptimeJobDeps {
  systemDb: Database;
  victoria: VictoriaQueryClient | undefined;
  /** Null without plans (the demo): no downgrades, the demo's history length. */
  entitlements: EntitlementsService | null;
  settings: () => Promise<Pick<AlertingSettings, 'smtp' | 'publicUrl'>>;
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
}

/** Whether this process has rewritten the stored checks' response time (ADR-305). */
let responseRewritten = false;

export async function runUptimeJobs(deps: UptimeJobDeps, nowMs: number): Promise<void> {
  await pauseBlocked(deps, nowMs);
  // Once a process: the checks stored before 1.16.6 get their time without the lookups (and
  // their hours summarised again). Tried again on the next run if a store didn't answer.
  if (!responseRewritten) {
    try {
      const oldest = await rewriteResponse(deps, nowMs);
      for (const [orgId, fromMs] of oldest) {
        // Whole hours only: the store's first hour may hold part of its checks.
        const firstHour = Math.ceil(fromMs / HOUR_MS) * HOUR_MS;
        const lastHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
        const hoursBack = Math.min(
          HOURS_KEPT_DAYS * 24,
          Math.floor((lastHour - firstHour) / HOUR_MS),
        );
        if (hoursBack > 0) await rollupHours(deps, nowMs, { orgIds: [orgId], hoursBack });
      }
      responseRewritten = true;
    } catch (err) {
      deps.log.warn(
        { err: (err as Error).message.slice(0, 200) },
        'uptime: the stored response times were not rewritten (tried again next run)',
      );
    }
  }
  await rollupHours(deps, nowMs);
  await applyRetention(deps, nowMs);
  if (deps.entitlements) await runDowngrades(deps, nowMs);
}

/**
 * Pauses monitors (the ones still running among ids): their open gaps and incidents end, a
 * "paused" gap starts. In the caller's transaction.
 */
async function pauseMonitors(
  tx: Database,
  orgId: string,
  ids: string[],
  reason: 'plan' | 'blocked',
  now: Date,
): Promise<void> {
  if (!ids.length) return;
  const paused = await tx
    .updateTable('uptime_monitors')
    .set({ paused_at: now, pause_reason: reason })
    .where('org_id', '=', orgId)
    .where('id', 'in', ids)
    .where('paused_at', 'is', null)
    .returning('id')
    .execute();
  const pausedIds = paused.map((m) => m.id);
  if (!pausedIds.length) return;
  await tx
    .updateTable('uptime_gaps')
    .set({ ended_at: now })
    .where('monitor_id', 'in', pausedIds)
    .where('ended_at', 'is', null)
    .execute();
  await tx
    .insertInto('uptime_gaps')
    .values(
      pausedIds.map((id) => ({
        id: newId(),
        org_id: orgId,
        monitor_id: id,
        reason: 'paused',
        started_at: now,
      })),
    )
    .execute();
  await tx
    .updateTable('uptime_incidents')
    .set({ ended_at: now })
    .where('monitor_id', 'in', pausedIds)
    .where('ended_at', 'is', null)
    .execute();
}

/**
 * A host whose owner asked WatchLog to stop (uptime_blocked_hosts): its Cloud monitors pause
 * with the reason "blocked", which a person can't resume. The prober already stopped: the
 * work list leaves blocked hosts out (UptimeEngine.cloudWork).
 */
export async function pauseBlocked(deps: UptimeJobDeps, nowMs: number): Promise<number> {
  const { systemDb, log } = deps;
  const rows = await systemDb
    .selectFrom('uptime_monitors as m')
    .innerJoin('uptime_blocked_hosts as b', 'b.host', 'm.host')
    .select(['m.id', 'm.org_id'])
    .where('m.checker', '=', 'cloud')
    .where('m.paused_at', 'is', null)
    .execute();
  const byOrg = new Map<string, string[]>();
  for (const r of rows) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r.id]);
  const now = new Date(nowMs);
  for (const [orgId, ids] of byOrg) {
    await systemDb.transaction().execute((tx) => pauseMonitors(tx, orgId, ids, 'blocked', now));
    log.info({ orgId, paused: ids.length }, 'uptime: monitors of a blocked host paused');
  }
  return rows.length;
}

const PHIS = ['0.25', '0.5', '0.75', '0.9'] as const;

/**
 * Summarises the last complete hours of every org's monitors into uptime_hours: the last
 * HOURS_BACK, or `hoursBack` of the orgs in `orgIds` (the response time's rewrite, ADR-305).
 */
export async function rollupHours(
  deps: UptimeJobDeps,
  nowMs: number,
  opts: { hoursBack?: number; orgIds?: readonly string[] } = {},
): Promise<number> {
  const { systemDb, victoria } = deps;
  if (!victoria) return 0;
  const orgs = opts.orgIds
    ? opts.orgIds.map((org_id) => ({ org_id }))
    : await systemDb.selectFrom('uptime_monitors').select('org_id').distinct().execute();
  const lastHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const hoursBack = opts.hoursBack ?? HOURS_BACK;
  let written = 0;
  for (const { org_id: orgId } of orgs) {
    const known = new Set(
      (
        await systemDb
          .selectFrom('uptime_monitors')
          .select('id')
          .where('org_id', '=', orgId)
          .execute()
      ).map((m) => m.id),
    );
    // The org's own id is its uptime series' cluster_id (ADR-290).
    const scope = authorisedScope(orgId);
    for (let h = hoursBack; h >= 1; h--) {
      const end = lastHour - (h - 1) * HOUR_MS;
      const at = end / 1000;
      try {
        const [counts, ups, quantiles] = await Promise.all([
          victoria.query(scope, `count_over_time(${UPTIME_SERIES.up}[1h])`, at),
          victoria.query(scope, `sum_over_time(${UPTIME_SERIES.up}[1h])`, at),
          victoria.query(
            scope,
            `quantiles_over_time("phi", ${PHIS.join(', ')}, ${UPTIME_SERIES.response}[1h])`,
            at,
          ),
        ]);
        const rows = new Map<
          string,
          { checks: number; ups: number; q: Partial<Record<(typeof PHIS)[number], number>> }
        >();
        const row = (id: string) => {
          let r = rows.get(id);
          if (!r) rows.set(id, (r = { checks: 0, ups: 0, q: {} }));
          return r;
        };
        for (const s of counts) {
          const id = s.labels.monitor_id;
          if (id && known.has(id)) row(id).checks = Math.round(s.points[0]?.[1] ?? 0);
        }
        for (const s of ups) {
          const id = s.labels.monitor_id;
          if (id && known.has(id)) row(id).ups = Math.round(s.points[0]?.[1] ?? 0);
        }
        for (const s of quantiles) {
          const id = s.labels.monitor_id;
          const phi = s.labels.phi as (typeof PHIS)[number] | undefined;
          const v = s.points[0]?.[1];
          if (id && known.has(id) && phi && PHIS.includes(phi) && v !== null && v !== undefined) {
            row(id).q[phi] = Math.round(v);
          }
        }
        const values = [...rows]
          .filter(([, r]) => r.checks > 0)
          .map(([id, r]) => ({
            monitor_id: id,
            org_id: orgId,
            hour: new Date(end - HOUR_MS),
            checks: r.checks,
            failures: Math.max(0, r.checks - r.ups),
            p25_ms: r.q['0.25'] ?? null,
            p50_ms: r.q['0.5'] ?? null,
            p75_ms: r.q['0.75'] ?? null,
            p90_ms: r.q['0.9'] ?? null,
          }));
        if (!values.length) continue;
        await systemDb
          .insertInto('uptime_hours')
          .values(values)
          .onConflict((oc) =>
            oc.columns(['monitor_id', 'hour']).doUpdateSet((eb) => ({
              checks: eb.ref('excluded.checks'),
              failures: eb.ref('excluded.failures'),
              p25_ms: eb.ref('excluded.p25_ms'),
              p50_ms: eb.ref('excluded.p50_ms'),
              p75_ms: eb.ref('excluded.p75_ms'),
              p90_ms: eb.ref('excluded.p90_ms'),
            })),
          )
          .execute();
        written += values.length;
      } catch (err) {
        deps.log.warn(
          { orgId, err: (err as Error).message.slice(0, 200) },
          'uptime: hour not summarised',
        );
      }
    }
  }
  return written;
}

/** Deletes what is past its retention: hours after 14 days, history by the org's plan. */
export async function applyRetention(deps: UptimeJobDeps, nowMs: number): Promise<void> {
  const { systemDb, entitlements } = deps;
  await systemDb
    .deleteFrom('uptime_hours')
    .where('hour', '<', new Date(nowMs - HOURS_KEPT_DAYS * DAY_MS))
    .execute();
  const orgs = await systemDb.selectFrom('uptime_monitors').select('org_id').distinct().execute();
  let longest = DEMO_HISTORY_DAYS;
  for (const { org_id: orgId } of orgs) {
    const days = entitlements
      ? uptimePlan((await entitlements.get(orgId)).plan).historyDays
      : DEMO_HISTORY_DAYS;
    longest = Math.max(longest, days);
    const before = new Date(nowMs - days * DAY_MS);
    // Only what has ended: an incident or gap still open is still history in the making.
    await systemDb
      .deleteFrom('uptime_incidents')
      .where('org_id', '=', orgId)
      .where('ended_at', '<', before)
      .execute();
    await systemDb
      .deleteFrom('uptime_gaps')
      .where('org_id', '=', orgId)
      .where('ended_at', '<', before)
      .execute();
    await systemDb
      .deleteFrom('uptime_certificates')
      .where('org_id', '=', orgId)
      .where('current', '=', false)
      .where('last_seen', '<', before)
      .execute();
  }
  // The prober's gaps are every org's: kept as long as the longest history.
  await systemDb
    .deleteFrom('uptime_prober_gaps')
    .where('ended_at', '<', new Date(nowMs - longest * DAY_MS))
    .execute();
}

interface DowngradePlan {
  pause: { id: string; name: string }[];
  lengthen: { id: string; name: string }[];
}

/** What Free's limits would pause and lengthen in an org: the newest beyond 5 pause. */
export async function downgradeOf(
  systemDb: Database,
  orgId: string,
  plan: CloudPlan,
): Promise<DowngradePlan> {
  const p = uptimePlan(plan);
  const active = await systemDb
    .selectFrom('uptime_monitors')
    .select(['id', 'name', 'interval_s'])
    .where('org_id', '=', orgId)
    .where('paused_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const kept = active.slice(0, p.monitors);
  return {
    pause: active.slice(p.monitors).map(({ id, name }) => ({ id, name })),
    lengthen: kept
      .filter((m) => m.interval_s < p.minIntervalS)
      .map(({ id, name }) => ({ id, name })),
  };
}

/**
 * Orgs in a downgrade's grace (ADR-177) whose monitors are over the new plan: named to the
 * Owners once, by email, and in Uptime (GET /uptime/monitors' `downgrade`); paused and
 * lengthened when the grace ends. An org that upgrades again or comes under the limits by
 * itself loses its pending downgrade.
 */
export async function runDowngrades(deps: UptimeJobDeps, nowMs: number): Promise<void> {
  const { systemDb, entitlements, log } = deps;
  if (!entitlements) return;
  const now = new Date(nowMs);
  const orgs = await systemDb.selectFrom('uptime_monitors').select('org_id').distinct().execute();
  for (const { org_id: orgId } of orgs) {
    const ent = await entitlements.get(orgId);
    const { pause, lengthen } = await downgradeOf(systemDb, orgId, ent.plan);
    const pending = await systemDb
      .selectFrom('uptime_downgrades')
      .selectAll()
      .where('org_id', '=', orgId)
      .executeTakeFirst();
    if (!pause.length && !lengthen.length) {
      if (pending && !pending.applied_at) {
        await systemDb.deleteFrom('uptime_downgrades').where('org_id', '=', orgId).execute();
      }
      continue;
    }
    // A downgrade gives its grace; without one (staff lowered the plan) it applies at once.
    const due = ent.graceUntil && ent.graceUntil > now ? ent.graceUntil : now;
    const ids = pause.map((m) => m.id);
    if (!pending || pending.applied_at) {
      await systemDb
        .insertInto('uptime_downgrades')
        .values({ org_id: orgId, due_at: due, monitors: ids })
        .onConflict((oc) =>
          oc
            .column('org_id')
            .doUpdateSet({ due_at: due, monitors: ids, notified_at: null, applied_at: null }),
        )
        .execute();
    } else if (
      pending.due_at.getTime() !== due.getTime() ||
      ids.join() !== pending.monitors.join()
    ) {
      await systemDb
        .updateTable('uptime_downgrades')
        .set({ due_at: due, monitors: ids })
        .where('org_id', '=', orgId)
        .execute();
    }
    if (due > now) {
      if (!pending?.notified_at || pending.applied_at) {
        await notifyDowngrade(deps, orgId, ent.plan, due, pause, lengthen, nowMs);
      }
      continue;
    }
    // The grace is over: pause the newest beyond the limit, lengthen the short intervals.
    await systemDb.transaction().execute(async (tx) => {
      await pauseMonitors(tx, orgId, ids, 'plan', now);
      if (lengthen.length) {
        await tx
          .updateTable('uptime_monitors')
          .set({ interval_s: uptimePlan(ent.plan).minIntervalS })
          .where('org_id', '=', orgId)
          .where(
            'id',
            'in',
            lengthen.map((m) => m.id),
          )
          .execute();
      }
      await tx
        .updateTable('uptime_downgrades')
        .set({ applied_at: now })
        .where('org_id', '=', orgId)
        .execute();
    });
    log.info(
      { orgId, paused: ids.length, lengthened: lengthen.length },
      'uptime: downgrade applied',
    );
  }
}

async function notifyDowngrade(
  deps: UptimeJobDeps,
  orgId: string,
  plan: CloudPlan,
  due: Date,
  pause: { name: string }[],
  lengthen: { name: string }[],
  nowMs: number,
): Promise<void> {
  const { systemDb, log } = deps;
  const settings = await deps.settings();
  // Without an email server it waits, like the plan-limit emails; Uptime shows it meanwhile.
  if (!settings.smtp) return;
  const org = await systemDb
    .selectFrom('orgs')
    .select('name')
    .where('id', '=', orgId)
    .executeTakeFirst();
  if (!org) return;
  const owners = await systemDb
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('u.email')
    .where('m.org_id', '=', orgId)
    .where('m.role', '=', 'owner')
    .execute();
  const email = render(
    uptimeDowngradeEmail({
      orgName: org.name,
      plan,
      due,
      pause: pause.map((m) => m.name),
      lengthen: lengthen.map((m) => m.name),
      site: settings.publicUrl,
    }),
    'cloud',
  );
  try {
    for (const o of owners) {
      await deliver(transport(settings.smtp.transport), settings.smtp, { to: o.email, email });
    }
    await systemDb
      .updateTable('uptime_downgrades')
      .set({ notified_at: new Date(nowMs) })
      .where('org_id', '=', orgId)
      .execute();
  } catch (err) {
    log.warn(
      { orgId, err: (err as Error).message.slice(0, 200) },
      'uptime downgrade email not sent; retrying later',
    );
  }
}

/** The pending downgrade of an org, for its Uptime page; read under RLS. */
export async function pendingDowngrade(db: Database, orgId: string) {
  const row = await db
    .selectFrom('uptime_downgrades')
    .select(['due_at', 'monitors'])
    .where('org_id', '=', orgId)
    .where('applied_at', 'is', null)
    .executeTakeFirst();
  return row ? { dueAt: row.due_at.getTime(), monitorIds: row.monitors } : null;
}
