// SPDX-License-Identifier: AGPL-3.0-only
// The likely cause in the notifications (ADR-148, ADR-157). When an alert fires, the worker
// asks probable cause about it (GET /causes's answer for `alert:<id>`) with a 2 s budget, just
// before its firing message goes out, and keeps the answer with the alert: the cause it had
// when it fired. A likely cause adds one line to the message ("Likely cause: …"), and the
// webhook an object; possible, none and an answer not ready in time add nothing, and the
// message is never held back for it. The resolve message says "Was likely: …" from the same
// stored answer, so it repeats what the firing message said. An alert that sends no message
// (no channel, quiet, silenced) gets its cause kept too, a little after it fires
// (`keepCauses`), so "Has this happened before?" (ADR-279) has every alert's cause.
import type { FastifyInstance } from 'fastify';
import { sql, type Selectable } from 'kysely';
import { headlineText } from '@watchlog/cause-words';
import type { Database } from '../../db/index.js';
import type { Notifications } from '../../db/types.js';
import { internalCallMark } from '../../lib/internal-call.js';
import { SERVICE_ORG_HEADER } from '../../plugins/service-identity.js';
import type { CausesAnswer } from '../causes/engine.js';
import { LOG_RULE_KEYS } from '../causes/log-reader.js';
import { keeps } from '../causes/recorded.js';
import {
  likelyCause,
  NO_CAUSE_HEADER,
  type CausesService,
  type ListJob,
} from '../causes/likely.js';
import type { Facts, Platform, Sentence } from '../causes/types.js';
import { ApiReader } from '../mcp/reader.js';
import type { MessagePayload } from './outbox.js';
import { changeLine } from './text.js';

/** ADR-148: the cause is worked out within 2 s, else the message goes without it. */
export const NOTIFY_BUDGET_MS = 2_000;

/** One step of the likely cause's chain, short (the webhook's `chain`). */
export interface NotifyStep {
  /** The step's object as GET /causes takes it (`workload:causes-e2e/Deployment/api`). */
  subject: string;
  name: string;
  /** The step's code (causes.step.<code>): `edge_failed`, `no_pods`, `scaled`. */
  fact: string;
  facts: Facts;
  /** A state that lasts began, or a moment (a change, a kill): one of them, when known. */
  since?: string;
  at?: string;
}

/**
 * The likely cause as a message carries it: ADR-155's short form, its headline in English
 * (`text`, the line's words) and the chain, short.
 */
export interface NotifyCause {
  rule: string;
  code: string;
  facts: Facts;
  since: string | null;
  headline: Sentence;
  subject: string;
  text: string;
  chain: NotifyStep[];
}

/** What was found when the alert fired, kept with it (alert_states.cause). */
export interface StoredCause {
  /** likely, possible, none; `late` when no answer came within the budget. */
  state: CausesAnswer['state'] | 'late';
  /** How long working it out took, ms. */
  ms: number;
  likely?: NotifyCause;
  /** What changed around it (Pro): its first row, as one line; absent on Free or without one. */
  changed?: string;
}

/** An answer's likely cause as a message carries it; undefined unless likely (and worded). */
export function notifyCause(a: CausesAnswer): NotifyCause | undefined {
  const lc = likelyCause(a);
  const top = a.causes.find((c) => c.strength === 'likely');
  if (!lc || !top) return undefined;
  // Messages write times in UTC, as the alert's own facts do.
  const text = headlineText(lc.headline, { utc: true });
  if (!text) return undefined;
  return {
    rule: lc.rule,
    code: lc.code,
    facts: lc.facts,
    since: lc.since,
    headline: lc.headline,
    subject: lc.subject,
    text,
    chain: top.chain.map((s) => ({
      subject: `${s.object.kind}:${s.object.ref}`,
      name: s.object.name,
      fact: s.code,
      facts: s.facts,
      ...(s.since ? { since: s.since } : {}),
      ...(s.at ? { at: s.at } : {}),
    })),
  };
}

/** Answers for some alerts of one org, within a budget (undefined: none in time). */
export type WorkOut = (
  orgId: string,
  jobs: ListJob[],
  /** Part of the budget is spent already (a message that waited for the last log lines), ms. */
  spentMs?: number,
) => Promise<(CausesAnswer | undefined)[]>;

/** A message waits this long, of its 2 s, for the last log lines of what failed (ADR-338). */
export const LOG_WAIT_MS = 900;

/**
 * Waits until the backend has read the last log lines of these alerts, those whose rule has them
 * read, at most `maxMs`. Returns how long it waited.
 */
export async function logsRead(
  db: Database,
  alertIds: string[],
  maxMs = LOG_WAIT_MS,
): Promise<number> {
  const began = Date.now();
  for (;;) {
    const unread = await db
      .selectFrom('alert_states as a')
      .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
      .select('a.id')
      .where('a.id', 'in', alertIds)
      .where('a.state', '=', 'firing')
      .where('r.rule_key', 'in', [...LOG_RULE_KEYS])
      .where('a.log_read_at', 'is', null)
      // Not where log reading is off (Settings): nothing will be read.
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('server_settings as s')
              .select('s.key')
              .where('s.key', '=', 'logs')
              .where(sql<string>`s.value->>'access'`, '<>', 'all'),
          ),
        ),
      )
      .limit(1)
      .execute();
    const spent = Date.now() - began;
    if (!unread.length || spent >= maxMs) return spent;
    await new Promise((r) => setTimeout(r, Math.min(100, maxMs - spent)));
  }
}

/**
 * The worker's way to ask: its in-process app (buildApp with `serviceReads`) read as a viewer
 * of the org (plugins/service-identity.ts), marked in-process, and without causes in the
 * answers it reads, as the backend's own reads are.
 */
export function workerCauses(
  app: FastifyInstance,
  service: CausesService,
  budgetMs = NOTIFY_BUDGET_MS,
): WorkOut {
  return (orgId, jobs, spentMs = 0) => {
    const reader = new ApiReader(app, {
      [SERVICE_ORG_HEADER]: orgId,
      ...internalCallMark(),
      [NO_CAUSE_HEADER]: '1',
    });
    return service.answers(reader, orgId, jobs, { budgetMs: budgetMs - spentMs });
  };
}

/** What changed around one alert, as one line, or null (Free, none, too late). */
export type ChangesOut = (
  orgId: string,
  clusterId: string,
  alertId: string,
) => Promise<string | null>;

/**
 * The worker's way to read What changed around an alert (ADR-199): the same in-process app,
 * as a viewer of the org. Free orgs get 403 (What changed is Pro), which means no line; so
 * does anything not answered within the budget.
 */
export function workerChanges(app: FastifyInstance, budgetMs = NOTIFY_BUDGET_MS): ChangesOut {
  return async (orgId, clusterId, alertId) => {
    const reader = new ApiReader(app, { [SERVICE_ORG_HEADER]: orgId, ...internalCallMark() });
    const read = reader
      .get<{ rows: Parameters<typeof changeLine>[0][] }>('/what-changed', {
        cluster: clusterId,
        alert: alertId,
      })
      .then((a) => (a.rows[0] ? changeLine(a.rows[0]) : null))
      .catch(() => null);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), budgetMs);
    });
    try {
      return await Promise.race([read, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Kinds whose message gets the line: the firing ones, and the resolve ("Was likely"). */
const CARRIES = new Set(['firing', 'escalated', 'renotify', 'resolved']);
/** Kinds that work the cause out when the alert has none yet: the alert fires (or escalates). */
const WORKS_OUT = new Set(['firing', 'escalated']);

export interface CauseLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

/** Alerts to work out, by org. */
type Wanted = Map<string, { orgId: string; jobs: ListJob[] }>;

/**
 * Works out each org's alerts within the budget (orgs side by side) and keeps each answer
 * with its alert. The first answer kept stays: two workers, or a message and `keepCauses`,
 * agree.
 */
async function workOutAndKeep(
  db: Database,
  workOut: WorkOut,
  wanted: Wanted,
  log: CauseLog,
  now: number,
  changesOut?: ChangesOut,
  spentMs = 0,
): Promise<void> {
  await Promise.all(
    [...wanted.values()].map(async ({ orgId, jobs }) => {
      const began = Date.now();
      // What changed around each alert (Pro), side by side with the cause, same budget.
      const changesP = changesOut
        ? Promise.all(
            jobs.map((j) =>
              changesOut(orgId, j.cluster.id, (j.subject as { id: string }).id).catch(() => null),
            ),
          )
        : Promise.resolve(jobs.map(() => null));
      const [answers, changes] = await Promise.all([
        workOut(orgId, jobs, spentMs).catch((err: Error) => {
          log.warn({ err: err.message }, 'likely causes could not be worked out');
          return jobs.map(() => undefined);
        }),
        changesP,
      ]);
      const ms = Date.now() - began;
      await Promise.all(
        jobs.map(async (j, i) => {
          const a = answers[i];
          const likely = a && notifyCause(a);
          const changed = changes[i];
          const stored: StoredCause = {
            state: a ? a.state : 'late',
            ms,
            ...(likely ? { likely } : {}),
            ...(changed ? { changed } : {}),
          };
          const id = (j.subject as { id: string }).id;
          // The first answer kept stays: two workers sending to two channels agree.
          await db
            .updateTable('alert_states')
            .set({ cause: JSON.stringify(stored), cause_at: new Date(now) })
            .where('id', '=', id)
            .where('cause_at', 'is', null)
            .execute();
          // The whole answer, for the alert's page once it resolves (ADR-313), if none yet.
          if (a) {
            await db
              .updateTable('alert_states')
              .set({
                cause_seen: JSON.stringify(a),
                cause_seen_at: new Date(now),
                cause_asked_at: new Date(now),
              })
              .where('id', '=', id)
              .where('cause_seen_at', 'is', null)
              .execute();
          }
        }),
      );
      log.info(
        {
          org: orgId,
          alerts: jobs.length,
          likely: answers.filter((a) => a?.state === 'likely').length,
          late: answers.filter((a) => !a).length,
          ms,
        },
        'likely causes worked out for firing alerts',
      );
    }),
  );
}

/** `keepCauses` runs this often in the alert worker. */
export const KEEP_EVERY_MS = 15_000;
/** It leaves an alert alone this long after it fires, so its first message works it out. */
export const KEEP_AFTER_MS = 30_000;
/** Alerts that fired longer ago keep none: no work on old alerts after an upgrade. */
export const KEEP_WITHIN_MS = 30 * 60_000;
/** At most this many alerts a run, across orgs, the newest first. */
export const KEEP_PER_RUN = 20;
/**
 * Its budget for each org's batch (ADR-281): no message waits on it, so it has longer than a
 * message's 2 s; with that, a batch of several alerts doesn't come back late.
 */
export const KEEP_BUDGET_MS = 10_000;

/**
 * Keeps the cause of firing alerts that have none a little after they fire: an alert whose
 * rule sends no message (no channel), or a quiet or silenced one. The same stored answer as a
 * message's, asked with `workOut` (the worker's is built with KEEP_BUDGET_MS); nothing is sent.
 * Never throws. Returns how many it asked about.
 */
export async function keepCauses(
  db: Database,
  workOut: WorkOut,
  log: CauseLog,
  now = Date.now(),
): Promise<number> {
  try {
    const rows = await db
      .selectFrom('alert_states as a')
      .innerJoin('clusters as c', 'c.id', 'a.cluster_id')
      .select(['a.id', 'a.org_id', 'c.id as clusterId', 'c.name as clusterName', 'c.kind as kind'])
      .where('a.state', '=', 'firing')
      .where('a.cause_at', 'is', null)
      .where('a.fired_at', '<=', new Date(now - KEEP_AFTER_MS))
      .where('a.fired_at', '>=', new Date(now - KEEP_WITHIN_MS))
      .orderBy('a.fired_at', 'desc')
      .limit(KEEP_PER_RUN)
      .execute();
    if (!rows.length) return 0;
    const wanted: Wanted = new Map();
    for (const r of rows) {
      const w = wanted.get(r.org_id) ?? { orgId: r.org_id, jobs: [] };
      w.jobs.push({
        cluster: { id: r.clusterId, name: r.clusterName, kind: r.kind as Platform },
        subject: { kind: 'alert', id: r.id },
      });
      wanted.set(r.org_id, w);
    }
    await workOutAndKeep(db, workOut, wanted, log, now);
    return rows.length;
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'likely causes could not be kept');
    return 0;
  }
}

/** `recordCauses` runs this often in the alert worker (ADR-313). */
export const RECORD_EVERY_MS = 60_000;
/** An alert that fired within RECORD_RECENT_MS is asked again after this long. */
export const RECORD_FRESH_MS = 5 * 60_000;
export const RECORD_RECENT_MS = 6 * 3_600_000;
/** One firing for longer is asked hourly: its cause has had time to show. */
export const RECORD_STALE_MS = 60 * 60_000;
/** At most this many alerts a run, across orgs, the least recently asked first. */
export const RECORD_PER_RUN = 20;

/**
 * Keeps the cause of firing alerts while they fire (ADR-313): every alert of a cluster or a
 * fleet that fired at least KEEP_AFTER_MS ago is asked again every RECORD_FRESH_MS (hourly
 * after RECORD_RECENT_MS), and the answer replaces the kept one when it is at least as sure
 * (likely over possible over none). The alert's page answers from it once the alert resolves,
 * and while it fires when the cause no longer shows now (a bad release rolled back before the
 * alert resolves). On every install: it is what a resolved alert's page shows. Never throws.
 * Returns how many it asked about.
 */
export async function recordCauses(
  db: Database,
  workOut: WorkOut,
  log: CauseLog,
  now = Date.now(),
): Promise<number> {
  try {
    const rows = await db
      .selectFrom('alert_states as a')
      .innerJoin('clusters as c', 'c.id', 'a.cluster_id')
      .select([
        'a.id',
        'a.org_id',
        'a.cause_seen',
        'c.id as clusterId',
        'c.name as clusterName',
        'c.kind as kind',
      ])
      .where('a.state', '=', 'firing')
      .where('a.fired_at', '<=', new Date(now - KEEP_AFTER_MS))
      .where((eb) =>
        eb.or([
          eb('a.cause_asked_at', 'is', null),
          eb.and([
            eb('a.fired_at', '>=', new Date(now - RECORD_RECENT_MS)),
            eb('a.cause_asked_at', '<=', new Date(now - RECORD_FRESH_MS)),
          ]),
          eb('a.cause_asked_at', '<=', new Date(now - RECORD_STALE_MS)),
        ]),
      )
      .orderBy('a.cause_asked_at', (o) => o.asc().nullsFirst())
      .orderBy('a.fired_at', 'desc')
      .limit(RECORD_PER_RUN)
      .execute();
    if (!rows.length) return 0;
    const byOrg = new Map<string, typeof rows>();
    for (const r of rows) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
    let kept = 0;
    await Promise.all(
      [...byOrg.entries()].map(async ([orgId, list]) => {
        const jobs: ListJob[] = list.map((r) => ({
          cluster: { id: r.clusterId, name: r.clusterName, kind: r.kind as Platform },
          subject: { kind: 'alert', id: r.id },
        }));
        const answers = await workOut(orgId, jobs).catch((err: Error) => {
          log.warn({ err: err.message }, 'causes could not be recorded');
          return jobs.map(() => undefined);
        });
        await Promise.all(
          list.map(async (r, i) => {
            const a = answers[i];
            const replace = a !== undefined && keeps(a, r.cause_seen as CausesAnswer | null);
            if (replace) kept++;
            await db
              .updateTable('alert_states')
              .set({
                cause_asked_at: new Date(now),
                ...(replace ? { cause_seen: JSON.stringify(a), cause_seen_at: new Date(now) } : {}),
              })
              .where('id', '=', r.id)
              .where('state', '=', 'firing')
              .execute();
          }),
        );
      }),
    );
    log.info({ alerts: rows.length, kept }, 'causes recorded for firing alerts');
    return rows.length;
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'causes could not be recorded');
    return 0;
  }
}

/**
 * Before claimed messages are sent: works out the cause of each alert that fires in them and
 * has none yet (each org within the budget, orgs side by side), keeps it with the alert, and
 * puts the likely ones on the messages' items (in memory and in the stored payload, so a
 * retry says the same). Never throws: a message goes without the line rather than late.
 */
export async function attachCauses(
  db: Database,
  workOut: WorkOut,
  rows: Selectable<Notifications>[],
  log: CauseLog,
  now = Date.now(),
  changesOut?: ChangesOut,
): Promise<void> {
  const carrying = rows.filter((r) => CARRIES.has(r.kind));
  if (!carrying.length) return;
  const payloadOf = (r: Selectable<Notifications>) => r.payload as unknown as MessagePayload;
  const ids = [...new Set(carrying.flatMap((r) => payloadOf(r).items.map((i) => i.alertId)))];
  try {
    const states = await db
      .selectFrom('alert_states')
      .select(['id', 'org_id', 'state', 'cause', 'cause_at'])
      .where('id', 'in', ids)
      .execute();
    const byId = new Map(states.map((s) => [s.id, s]));

    // Work out what's missing: alerts firing now, in a message that fires.
    const wanted: Wanted = new Map();
    for (const r of carrying.filter((x) => WORKS_OUT.has(x.kind))) {
      const p = payloadOf(r);
      // An organisation's own alert (Uptime, ADR-290) carries its Why in its details instead.
      const cluster = p.cluster.id === null ? null : { ...p.cluster, id: p.cluster.id };
      if (!cluster) continue;
      for (const it of p.items) {
        const s = byId.get(it.alertId);
        if (!s || s.cause_at !== null || s.state !== 'firing') continue;
        const w = wanted.get(s.org_id) ?? { orgId: s.org_id, jobs: [] };
        if (!w.jobs.some((j) => j.subject.kind === 'alert' && j.subject.id === it.alertId)) {
          w.jobs.push({
            cluster: { ...cluster, kind: cluster.kind as 'kubernetes' | 'server' },
            subject: { kind: 'alert', id: it.alertId },
          });
        }
        wanted.set(s.org_id, w);
      }
    }
    if (wanted.size) {
      // What the program wrote last, read by the backend as the alert fires (ADR-338): a moment
      // for it, out of the same 2 s.
      const waited = await logsRead(
        db,
        [...wanted.values()].flatMap((w) => w.jobs.map((j) => (j.subject as { id: string }).id)),
      );
      await workOutAndKeep(db, workOut, wanted, log, now, changesOut, waited);
    }

    // Put what is kept on each message's items.
    const kept = await db
      .selectFrom('alert_states')
      .select(['id', 'cause'])
      .where('id', 'in', ids)
      .where('cause_at', 'is not', null)
      .execute();
    const keptOf = new Map(kept.map((k) => [k.id, k.cause as StoredCause | null] as const));
    for (const r of carrying) {
      const p = payloadOf(r);
      let changed = false;
      const items = p.items.map((it) => {
        const c = keptOf.get(it.alertId);
        const lc = c?.likely && !it.likelyCause ? c.likely : undefined;
        // What changed around it goes on the firing messages only (the resolve repeats none).
        const wc = c?.changed && !it.whatChanged && r.kind !== 'resolved' ? c.changed : undefined;
        if (!lc && !wc) return it;
        changed = true;
        return { ...it, ...(lc ? { likelyCause: lc } : {}), ...(wc ? { whatChanged: wc } : {}) };
      });
      if (!changed) continue;
      const next: MessagePayload = { ...p, items };
      r.payload = next as unknown as Selectable<Notifications>['payload'];
      await db
        .updateTable('notifications')
        .set({ payload: JSON.stringify(next) })
        .where('id', '=', r.id)
        .execute();
    }
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'likely causes left out of the messages');
  }
}
