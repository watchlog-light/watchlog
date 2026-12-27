// SPDX-License-Identifier: AGPL-3.0-only
// signal_crash (ADR-337): it keeps crashing on a signal of its own making: SIGSEGV, SIGABRT,
// SIGBUS, SIGILL, SIGFPE. The same evidence as crash_exit, whose exit code (128 plus the signal)
// says which. Never SIGKILL or SIGTERM: those are somebody stopping it, or an OOM kill.
import { shortName } from '../checks.js';
import type { Evidence } from '../evidence.js';
import type { Match, Rule } from '../rules.js';
import { iso } from './common.js';
import { crashExit } from './crash-exit.js';
import { isUnit, unitExitCode, unitFailedAt, unitRef, unitSince } from './unit.js';

export const CRASH_SIGNALS: Record<number, string> = {
  132: 'SIGILL',
  134: 'SIGABRT',
  135: 'SIGBUS',
  136: 'SIGFPE',
  139: 'SIGSEGV',
};
/**
 * The headline's words: only an access to memory that isn't its own is a memory error. A SIGBUS may
 * be a full disk under a mapped file, and a program aborts itself for any reason.
 */
const said = (signal: string) => (signal === 'SIGSEGV' ? 'signal_crash_memory' : 'signal_crash');
const EXIT_STEPS = new Set([
  'exit_code',
  'exit_code_every',
  'exit_code_docker',
  'exit_code_docker_every',
  'exited_code',
]);

/** A service one crash left failed: systemd says it dumped core. */
function failedOnce(ev: Evidence): Match | null {
  const u = ev.unit;
  if (u?.problem?.kind !== 'failed') return null;
  const exitCode = unitExitCode(ev, u);
  const signal = exitCode === null ? undefined : CRASH_SIGNALS[exitCode];
  if (!signal) return null;
  return {
    code: 'signal_crash',
    facts: { name: u.name, signal, exitCode },
    since: unitSince(ev, u),
    chain: [
      {
        object: unitRef(u),
        source: 'metrics',
        code: 'signal_crash',
        facts: { signal },
        at: null,
        since: iso(unitFailedAt(u)),
        next: null,
      },
    ],
    complete: true,
    headline: { code: `${said(signal)}_once`, facts: { name: u.name, signal } },
  };
}

export const signalCrash: Rule = {
  code: 'signal_crash',
  platforms: ['kubernetes', 'server'],
  applies: (f) =>
    ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind),
  match(ev): Match | null {
    const m = crashExit.match(ev);
    const signal = CRASH_SIGNALS[Number(m?.facts.exitCode)];
    if (!m) return isUnit(ev.focus.kind) ? failedOnce(ev) : null;
    if (!signal) return null;
    const name = shortName(ev);
    return {
      ...m,
      code: 'signal_crash',
      facts: { ...m.facts, signal },
      chain: m.chain.map((s) =>
        EXIT_STEPS.has(s.code) ? { ...s, code: 'signal_crash', facts: { signal } } : s,
      ),
      headline: { code: said(signal), facts: { name, signal } },
      covers: ['crash_exit'],
    };
  },
  explains: ['self', 'events'],
};
