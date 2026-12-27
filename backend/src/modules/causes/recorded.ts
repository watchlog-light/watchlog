// SPDX-License-Identifier: AGPL-3.0-only
// The cause an alert had while it was firing (ADR-313). The alert-worker works out GET
// /causes's whole answer for `alert:<id>` while the alert fires and keeps it with the alert
// (alert_states.cause_seen): the latest answer at least as sure as the one kept before. A
// resolved alert is answered from it and never worked out again from today's data, which no
// longer shows what broke (the pod restarted, the release rolled back). A firing alert whose
// cause no longer shows now keeps the surer answer recorded earlier, with when it was recorded.
import type { Database } from '../../db/index.js';
import { closedSteps, runsOut, type CausesAnswer } from './engine.js';
import type { ClusterRef } from './resolve.js';

/** How sure an answer is: a kept answer is replaced only by one at least as sure. */
export const SURENESS: Record<CausesAnswer['state'], number> = { none: 0, possible: 1, likely: 2 };

/** One alert as the recorded answer needs it. */
export interface AlertRecord {
  id: string;
  clusterId: string | null;
  state: string;
  ruleName: string;
  startedAt: string;
  firedAt: string | null;
  resolvedAt: string | null;
  /** The answer kept while it fired; null when none was. */
  answer: CausesAnswer | null;
  /** When that answer was worked out. */
  at: string | null;
}

/** Where the recorded answers come from (the database; a fake in tests). */
export interface RecordedCauses {
  /** The org's alert with this id, or null (another org's, or none). */
  alert(orgId: string, alertId: string): Promise<AlertRecord | null>;
}

/** GET /causes's `recorded`: present when the answer is the one kept, not worked out now. */
export interface Recorded {
  /** When it was worked out; null when nothing was recorded while the alert fired. */
  at: string | null;
  /** True: the alert still fires and its cause no longer shows now. False: it resolved. */
  firing: boolean;
}

export type RecordedAnswer = CausesAnswer & { recorded?: Recorded };

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

/** A cause's start this long after the symptom came after it (rank.ts). */
const AFTER_MS = 60_000;

/**
 * A kept answer as it may be said today (ADR-337). Before 1.28 a server's service or process
 * group was called likely broken by a release that came after it had failed: a change after the
 * symptom can't have caused it, so such an answer is only possible, and a later one replaces it.
 */
export function sound(a: CausesAnswer | null): CausesAnswer | null {
  const top = a?.state === 'likely' ? a.causes.find((c) => c.strength === 'likely') : undefined;
  if (!a || !top || top.rule !== 'bad_change' || !top.since || !a.symptomSince) return a;
  if (Date.parse(top.since) <= Date.parse(a.symptomSince) + AFTER_MS) return a;
  return {
    ...a,
    state: 'possible',
    headline: {
      code: 'possible',
      facts: { name: a.headline.facts.name ?? a.subject.name, n: a.causes.length },
    },
    causes: a.causes.map((c) => ({ ...c, strength: 'possible' as const })),
  };
}

/** Reads as the caller: the request's connection is scoped to its org (Row-Level Security). */
export function dbRecorded(db: Database): RecordedCauses {
  return {
    async alert(orgId, alertId) {
      const row = await db
        .selectFrom('alert_states as a')
        .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
        .select([
          'a.id',
          'a.cluster_id',
          'a.state',
          'r.name as ruleName',
          'r.metric',
          'a.started_at',
          'a.fired_at',
          'a.resolved_at',
          'a.cause_seen',
          'a.cause_seen_at',
        ])
        .where('a.id', '=', alertId)
        .where('a.org_id', '=', orgId)
        .executeTakeFirst();
      if (!row) return null;
      return {
        id: row.id,
        clusterId: row.cluster_id,
        state: row.state,
        ruleName: row.ruleName,
        startedAt: iso(row.started_at)!,
        firedAt: iso(row.fired_at),
        resolvedAt: iso(row.resolved_at),
        // Kept before 1.28: a certificate's expiry was given its server's other findings.
        answer: runsOut(row.metric) ? null : sound((row.cause_seen as CausesAnswer | null) ?? null),
        at: iso(row.cause_seen_at),
      };
    },
  };
}

/** The kept answer, as the alert is now: resolved, or still firing with a weaker cause. */
export function fromRecord(rec: AlertRecord): RecordedAnswer {
  const a = rec.answer!;
  const resolvedAt = rec.state === 'resolved' ? rec.resolvedAt : null;
  return {
    ...a,
    resolvedAt,
    // A resolved alert's chain says nothing about later (engine.ts, closedSteps).
    causes: resolvedAt ? a.causes.map((c) => closedSteps(c, resolvedAt)) : a.causes,
    recorded: { at: rec.at, firing: rec.state !== 'resolved' },
  };
}

/**
 * A resolved alert with no answer kept (it ended before WatchLog kept them, or none was worked
 * out in time): one line that says so, never an answer from today's data.
 */
export function notRecorded(rec: AlertRecord, cluster: ClusterRef, now: number): RecordedAnswer {
  const symptom = rec.firedAt ?? rec.startedAt;
  const end = rec.resolvedAt ?? new Date(now).toISOString();
  return {
    subject: { kind: 'alert', ref: rec.id, name: rec.ruleName, platform: cluster.kind },
    object: null,
    cluster,
    state: 'none',
    checkedAt: new Date(now).toISOString(),
    symptomSince: symptom,
    resolvedAt: rec.resolvedAt,
    window: { from: new Date(Date.parse(symptom) - 60 * 60_000).toISOString(), to: end },
    headline: { code: 'none_not_recorded', facts: {} },
    causes: [],
    checks: [],
    flowsOff: null,
    recorded: { at: null, firing: false },
  };
}

/** Whether a new answer replaces the kept one: none kept, or it is at least as sure. */
export function keeps(next: CausesAnswer, kept: CausesAnswer | null): boolean {
  const was = sound(kept);
  return !was || SURENESS[next.state] >= SURENESS[was.state];
}
