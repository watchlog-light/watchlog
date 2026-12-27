// SPDX-License-Identifier: AGPL-3.0-only
// What the rules read of a server's service or process group (ADR-337; its own cause since
// ADR-213): when it began to fail, its release, its kills, its last exit, what it connects to.
// Each rule has its own form for a unit, so that ranking, timing, the chain and "What we
// checked" are the same as for a pod or a container. Pure functions of an evidence snapshot.
import type { EvUnit, Evidence } from '../evidence.js';
import { unitObject } from '../resolve.js';
import type { Step } from '../types.js';
import { failureSince, iso } from './common.js';

export const isUnit = (kind: string) => kind === 'service' || kind === 'process';

/** A release explains a failure that began within 30 minutes after it (2 minutes' slack). */
export const RELEASE_BEFORE_S = 1800;
const SLACK_S = 120;
/** Memory at or above this share of its limit is near it. */
const NEAR = 0.9;
/** Throttled for this share of the time or more (throttle.ts's bar). */
const THROTTLED = 0.25;

const sum = (u: EvUnit, k: number) => u.points.reduce((n, p) => n + (p[k] ?? 0), 0);

export const unitRef = (u: EvUnit) => unitObject(u.host, u.name);
export const unitKills = (u: EvUnit) => Math.round(sum(u, 4));
/** Restarts in the hour, else its failed exits. */
export const unitRestarts = (u: EvUnit) => Math.round(sum(u, 3) || sum(u, 1) + sum(u, 2));

/** When the failure of the last hour began: the crash loop's start, else the first crash (unix s). */
export function unitFailedAt(u: EvUnit): number | null {
  if (u.crashLoopSince !== null) return u.crashLoopSince;
  const first = u.points.find((p) => (p[1] ?? 0) + (p[2] ?? 0) + (p[3] ?? 0) + (p[4] ?? 0) > 0);
  return first ? first[0]! : null;
}

/** That time against the symptom: unknown when the hour began after it (common.ts). */
export const unitSince = (ev: Evidence, u: EvUnit) => failureSince(ev, iso(unitFailedAt(u)));

/**
 * Its executable was replaced shortly before it began to fail. Not when what was replaced failed
 * as well: a new copy of a broken program isn't what broke it.
 */
export function unitReleased(u: EvUnit): boolean {
  const failed = unitFailedAt(u);
  return (
    u.releaseAt !== null &&
    !u.failedBeforeRelease &&
    failed !== null &&
    u.releaseAt <= failed + SLACK_S &&
    failed - u.releaseAt <= RELEASE_BEFORE_S
  );
}

/** The connection of it that fails most, when one does. */
export const unitFailing = (u: EvUnit) =>
  [...u.connections].filter((c) => c.failed > 0).sort((a, b) => b.failed - a.failed)[0] ?? null;

/** The share of its memory limit it uses now, when that is near the limit. */
export function unitNearLimit(u: EvUnit): number | null {
  const { memoryBytes: used, memoryLimitBytes: limit } = u;
  return used !== null && limit && used / limit >= NEAR ? used / limit : null;
}

export const unitThrottled = (u: EvUnit) =>
  u.throttledShare !== null && u.throttledShare >= THROTTLED ? u.throttledShare : null;

/** "exited with code 3" of a group's own event, "killed by SIGSEGV". */
const EXITED = /^exited with code (\d+)/;
const KILLED = /^killed by (SIG[A-Z0-9]+)/;
const SIGNALS: Record<string, number> = {
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGBUS: 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGSEGV: 11,
  SIGTERM: 15,
};

/** Its last failed exit, the shell's way (137 for SIGKILL): systemd's, else a group's event. */
export function unitExitCode(ev: Evidence, u: EvUnit): number | null {
  if (u.lastExitCode) return u.lastExitCode;
  if (u.problem?.code) return u.problem.code;
  const from = Date.parse(ev.window.from);
  for (const e of ev.events) {
    if (e.reason !== 'FailedExit' || Date.parse(e.lastSeen) < from) continue;
    const exited = EXITED.exec(e.message);
    if (exited) return Number(exited[1]);
    const signal = SIGNALS[KILLED.exec(e.message)?.[1] ?? ''];
    if (signal) return 128 + signal;
  }
  return null;
}

/** The symptom as a chain's first step: its exit code, else how often it restarted. */
export function unitSymptom(ev: Evidence, u: EvUnit, next: Step['next']): Step {
  const exitCode = unitExitCode(ev, u);
  return {
    object: unitRef(u),
    source: 'metrics',
    code: exitCode !== null ? 'exit_code_docker' : 'restarts',
    facts: exitCode !== null ? { exitCode } : { n: unitRestarts(u) },
    at: null,
    since: iso(unitFailedAt(u)),
    next,
  };
}
