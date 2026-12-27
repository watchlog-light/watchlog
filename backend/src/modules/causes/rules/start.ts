// SPDX-License-Identifier: AGPL-3.0-only
// start_command and start_identity (ADR-337): its command can't be executed, or the user, group or
// directory it should run with isn't there.
//
// Kubernetes: the kubelet's own words when the runtime refused to start the container
// (StartError, RunContainerError, CreateContainerConfigError). Docker: the daemon's
// (State.Error of a container that was created and never ran). Servers: systemd's exit statuses
// 203/EXEC, 200/CHDIR, 216/GROUP and 217/USER, when the agent also found the file, directory or
// name missing: a program may exit with 203 on its own, and then it isn't this rule.
//
// Exit codes 126 and 127 are a shell's "can't execute" and "not found", and any program's own
// choice: alone they are a lead (possible), never likely.
import { shortName } from '../checks.js';
import type { Evidence } from '../evidence.js';
import type { Match, Rule } from '../rules.js';
import type { Facts, Sentence } from '../types.js';
import { containerRef, iso } from './common.js';
import { crashExit } from './crash-exit.js';
import { cannotStart, podsDown, saidOf } from './starting.js';
import { isUnit, unitFailedAt, unitRef, unitSince } from './unit.js';

const NEVER_RAN = 'start_command';
const MAX_SAID = 160;

/** Why the runtime couldn't start the process, from its message; null when it says another thing. */
export function startFailure(text: string): (Sentence & { rule: string }) | null {
  if (/container has runAsNonRoot and image will run as root/.test(text))
    return { rule: 'start_identity', code: 'start_identity_root', facts: {} };
  const named = /container has runAsNonRoot and image has non-numeric user \(([^)]+)\)/.exec(text);
  if (named)
    return { rule: 'start_identity', code: 'start_identity_named', facts: { user: named[1]! } };
  const user = /unable to find (user|group) ([^\s:]+): no matching entries/.exec(text);
  if (user)
    return {
      rule: 'start_identity',
      code: `start_identity_${user[1]!}`,
      facts: { [user[1]!]: user[2]! },
    };
  if (!/unable to start container process/.test(text)) return null;
  // containerd 1 ends its answer with its error's kind.
  text = text.replace(/: unknown$/, '');
  const exec = /exec: "([^"]+)": (.+)$/s.exec(text);
  if (exec) {
    const command = exec[1]!;
    const why = exec[2]!;
    if (/no such file or directory|not found/.test(why))
      return { rule: NEVER_RAN, code: 'start_command_missing', facts: { command } };
    if (/permission denied/.test(why))
      return { rule: NEVER_RAN, code: 'start_command_denied', facts: { command } };
    if (/exec format error/.test(why))
      return { rule: NEVER_RAN, code: 'start_command_arch', facts: { command } };
  }
  const said = text.slice(text.lastIndexOf('error during container init: ')).trim();
  return {
    rule: NEVER_RAN,
    code: 'start_command_refused',
    facts: { said: said.replace(/^error during container init: /, '').slice(0, MAX_SAID) },
  };
}

function kube(ev: Evidence, rule: string): Match | null {
  const name = shortName(ev);
  for (const p of podsDown(ev)) {
    for (const said of saidOf(ev, p, ['Failed'])) {
      const m = startFailure(said.text);
      if (!m || m.rule !== rule) continue;
      const facts: Facts = { name, ...m.facts };
      return cannotStart(ev, p, said, {
        code: rule,
        facts,
        step: { code: m.code, facts: m.facts },
        headline: { code: m.code, facts },
        covers: ['crash_exit', 'job_failed'],
      });
    }
  }
  return null;
}

/** A container the daemon created and couldn't start: it never ran, and its error says why. */
function docker(ev: Evidence, rule: string): Match | null {
  for (const c of ev.containers) {
    if (c.state !== 'created' || !c.stateError) continue;
    const m = startFailure(c.stateError);
    if (!m || m.rule !== rule) continue;
    const facts: Facts = { name: shortName(ev), ...m.facts };
    return {
      code: rule,
      facts,
      since: iso(c.createdAt),
      chain: [
        {
          object: containerRef(c),
          source: 'docker',
          code: m.code,
          facts: m.facts,
          at: iso(c.createdAt),
          since: null,
          next: null,
        },
      ],
      complete: true,
      headline: { code: m.code, facts },
      covers: ['crash_exit'],
    };
  }
  return null;
}

/** systemd's own exit statuses, and what each couldn't use. Of a user, no name: none leaves a server. */
const UNIT_FORMS: Record<string, { rule: string; code: string; fact?: string }> = {
  exec: { rule: 'start_command', code: 'start_command_missing', fact: 'command' },
  exec_denied: { rule: 'start_command', code: 'start_command_denied', fact: 'command' },
  exec_arch: { rule: 'start_command', code: 'start_command_arch', fact: 'command' },
  exec_interpreter: { rule: 'start_command', code: 'start_command_interpreter', fact: 'command' },
  directory: { rule: 'start_identity', code: 'start_identity_directory', fact: 'path' },
  user: { rule: 'start_identity', code: 'start_identity_user' },
  group: { rule: 'start_identity', code: 'start_identity_group' },
};

function unit(ev: Evidence, rule: string): Match | null {
  const u = ev.unit;
  const f = u?.problem ? u.failure : null;
  const form = f?.what ? UNIT_FORMS[f.what] : undefined;
  if (!u || !f || form?.rule !== rule || (form.fact && !f.name)) return null;
  const missing: Facts = form.fact ? { [form.fact]: f.name } : {};
  const facts: Facts = { name: u.name, ...missing };
  return {
    code: rule,
    facts,
    since: unitSince(ev, u),
    chain: [
      {
        object: unitRef(u),
        source: 'metrics',
        code: form.code,
        facts: missing,
        at: null,
        since: iso(unitFailedAt(u)),
        next: null,
      },
    ],
    complete: true,
    headline: { code: form.code, facts },
    covers: ['crash_exit', 'job_failed', 'dependency_down', 'cpu_throttled'],
  };
}

/** A shell's 126 or 127: a lead beside the exit itself. */
function shellExit(ev: Evidence): Match | null {
  const m = crashExit.match(ev);
  const exitCode = m?.facts.exitCode;
  if (!m || (exitCode !== 126 && exitCode !== 127)) return null;
  const code = exitCode === 127 ? 'start_command_exit_missing' : 'start_command_exit_denied';
  const last = m.chain[m.chain.length - 1]!;
  return {
    code: 'start_command',
    facts: { name: shortName(ev), exitCode },
    since: m.since,
    chain: [{ ...last, code, facts: { exitCode }, next: null }],
    complete: false,
    headline: { code, facts: { name: shortName(ev), exitCode } },
  };
}

const FORMS = (rule: string) => (ev: Evidence) =>
  isUnit(ev.focus.kind)
    ? unit(ev, rule)
    : ev.platform === 'server'
      ? docker(ev, rule)
      : kube(ev, rule);

const applies: Rule['applies'] = (f) =>
  ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind);

export const startCommand: Rule = {
  code: 'start_command',
  platforms: ['kubernetes', 'server'],
  applies,
  match: (ev) => FORMS('start_command')(ev) ?? shellExit(ev),
  explains: ['self', 'events'],
};

export const startIdentity: Rule = {
  code: 'start_identity',
  platforms: ['kubernetes', 'server'],
  applies,
  match: FORMS('start_identity'),
  explains: ['self', 'events'],
};
