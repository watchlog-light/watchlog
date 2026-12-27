// SPDX-License-Identifier: AGPL-3.0-only
// Where to look when no cause is proven (ADR-338): what else broke in the same minutes, and the
// last change to the object before it. Leads, never causes: an answer that is likely has none of
// this, and nothing here counts as one. For a firing alert only; the third lead, the last error
// line, is read live by whoever shows the answer, and is never part of it.
import type { EvAlert, Evidence, EvMarker, Reader } from './evidence.js';
import { ApiReadError } from '../mcp/reader.js';
import { alertSubject } from '../alerts/render.js';
import { changeStep, VERSION_KINDS } from './rules/common.js';
import { unitRef } from './rules/unit.js';
import type { Step } from './types.js';

/** What broke this long before it, or this long after it, broke "at the same time". */
export const BEFORE_MS = 10 * 60_000;
export const AFTER_MS = 2 * 60_000;
/** How far back the last change is looked for. */
export const CHANGE_HOURS = 6;
const MAX_BROKE = 3;
const MAX_TARGETS = 4;

export interface Around {
  /** Other alerts that began in the same minutes, the nearest first; null: not known. */
  broke: { alertId: string; title: string; name: string; rule: string; at: string }[] | null;
  /** The last change to it in the hours before; null: none seen. Left out: not known. */
  change?: Pick<Step, 'object' | 'code' | 'facts' | 'at'> | null;
  hours: number;
}

type ListedAlert = EvAlert & { title: string; heldBy?: string };

const about = (l: Record<string, string>) => {
  const s = alertSubject(l);
  return `${s.kind} ${s.name}`;
};
const place = (l: Record<string, string>) => l.namespace ?? l.node ?? l.host ?? null;

async function known<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof ApiReadError) return null;
    throw err;
  }
}

async function brokeWith(
  reader: Reader,
  ev: Evidence,
  own: EvAlert,
  at: number,
): Promise<Around['broke']> {
  const list = (view: 'firing' | 'history') =>
    known(
      reader
        .get<{ alerts: ListedAlert[] }>('/alerts', { view, clusterId: ev.clusterId, limit: 200 })
        .then((r) => r.alerts),
    );
  const [firing, history] = await Promise.all([list('firing'), list('history')]);
  if (!firing || !history) return null;
  const same = new Set([about(own.labels)]);
  const here = place(own.labels);
  const near = (a: ListedAlert) => Math.abs(Date.parse(a.startedAt) - at);
  const out: ListedAlert[] = [];
  for (const a of [...firing, ...history]
    .filter((a) => {
      const t = Date.parse(a.startedAt);
      return (
        a.id !== own.id &&
        a.heldBy !== own.id &&
        a.state !== 'pending' &&
        t >= at - BEFORE_MS &&
        t <= at + AFTER_MS
      );
    })
    // Beside it first (its namespace or server), then the nearest in time.
    .sort(
      (a, b) =>
        Number(place(b.labels) === here) - Number(place(a.labels) === here) || near(a) - near(b),
    )) {
    // One line per object: two alerts about one thing are one thing that broke.
    const k = about(a.labels);
    if (same.has(k)) continue;
    same.add(k);
    out.push(a);
    if (out.length === MAX_BROKE) break;
  }
  return out.map((a) => ({
    alertId: a.id,
    title: a.title,
    name: alertSubject(a.labels).name,
    rule: a.rule.name,
    at: a.startedAt,
  }));
}

async function lastChange(
  reader: Reader,
  ev: Evidence,
  at: number,
): Promise<Around['change'] | undefined> {
  const from = at - CHANGE_HOURS * 3600_000;
  if (ev.unit) {
    const u = ev.unit;
    const release = u.releaseAt === null ? null : u.releaseAt * 1000;
    if (release === null || release < from) return null;
    // Only the newest one is known: what came before it isn't.
    if (release > at) return undefined;
    return {
      object: unitRef(u),
      code: 'executable_changed',
      facts: {},
      at: new Date(release).toISOString(),
    };
  }
  if (!ev.ownTargets.length || ev.ownTargets.length > MAX_TARGETS) return undefined;
  const reads = await Promise.all(
    ev.ownTargets.map((target) =>
      known(
        reader.get<{ markers: EvMarker[]; truncated?: boolean }>(
          `/clusters/${ev.clusterId}/change-markers`,
          { from: Math.floor(from / 1000), to: Math.ceil(at / 1000), target },
        ),
      ),
    ),
  );
  if (reads.some((r) => !r)) return undefined;
  const last = reads
    .flatMap((r) => r!.markers)
    .filter((m) => (VERSION_KINDS as readonly string[]).includes(m.kind) && Date.parse(m.ts) <= at)
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))[0];
  if (!last) return null;
  const { object, code, facts, at: when } = changeStep(ev, last);
  return { object, code, facts, at: when };
}

/** The leads around a firing alert whose cause isn't proven. */
export async function aroundOf(
  reader: Reader,
  ev: Evidence,
  own: EvAlert,
): Promise<Around | undefined> {
  const at = Date.parse(ev.symptomAt ?? own.startedAt);
  if (Number.isNaN(at)) return undefined;
  const [broke, change] = await Promise.all([
    brokeWith(reader, ev, own, at),
    lastChange(reader, ev, at),
  ]);
  return { broke, ...(change === undefined ? {} : { change }), hours: CHANGE_HOURS };
}
