// SPDX-License-Identifier: AGPL-3.0-only
// The causes a program named itself (ADR-338): eleven rules over what the last log lines of the
// failed run said (Evidence.log: a code and a few facts, log-lines.ts; never a line). They share
// one form: the failure as crash_exit or job_failed has it, then what the log said.
//
// Likely only when it was the run's last error and the process ended by itself right after it, or
// when a second fact agrees: who listens on the port, the certificate WatchLog knows, the failing
// connection. Otherwise possible. A process somebody stopped (SIGTERM, SIGKILL) wrote its last
// error for another reason.
//
// refused, no_space and io_error are no causes of their own: they join the exit's chain, let the walk go on
// to what refuses (engine.ts), and back the full disk (volumes.ts) or the read-only one (machine.ts).
import { shortName } from '../checks.js';
import type { EvCertificate, EvEdge, EvLog, Evidence } from '../evidence.js';
import type { MachineLimit } from '../limits.js';
import { LAST_LINE_CODES, type LogCode } from '../log-lines.js';
import type { RuleCode } from '../catalog.js';
import { unitObject, containerObject } from '../resolve.js';
import type { Match, Rule } from '../rules.js';
import type { Facts, Step } from '../types.js';
import { iso, VERSION_KINDS, changeStep } from './common.js';
import { crashExit } from './crash-exit.js';
import { jobFailed } from './job-failed.js';
import { isUnit, unitExitCode, unitFailedAt, unitSince, unitSymptom } from './unit.js';

/** The rules whose failure these explain. */
export const CRASH_RULES: RuleCode[] = ['crash_exit', 'signal_crash', 'job_failed'];
const COUNTS = new Set(['restarts', 'restarts_backoff', 'restarts_policy']);
const STOPPED = new Set([137, 143]);
const APPS: Record<string, string> = { postgres: 'PostgreSQL', mysql: 'MySQL', redis: 'Redis' };
const HEAPS: Record<string, string> = { node: 'Node.js', java: 'Java', php: 'PHP' };

/** The process ended by itself: an exit code of its own, or none known. */
const byItself = (l: EvLog) => l.exitCode === null || !STOPPED.has(l.exitCode);
/** The line is proof on its own. */
export const isProof = (l: EvLog) => l.last && byItself(l);

/** The failure itself: when it began, and the steps that say it (the newest last). */
export function failure(ev: Evidence): Pick<Match, 'since' | 'again' | 'chain'> | null {
  const m = jobFailed.match(ev) ?? crashExit.match(ev);
  if (m)
    return {
      since: m.since,
      ...(m.again !== undefined ? { again: m.again } : {}),
      chain: m.chain.filter((s) => s.code !== 'last_event').slice(0, 2),
    };
  const u = ev.unit;
  if (!u?.problem || u.problem.kind === 'gone') return null;
  return { since: unitSince(ev, u) ?? iso(unitFailedAt(u)), chain: [unitSymptom(ev, u, null)] };
}

/** The exit code the evidence shows now, when it is another than the run's that was read. */
function anotherExit(ev: Evidence, l: EvLog): boolean {
  if (l.exitCode === null) return false;
  const now = ev.unit
    ? unitExitCode(ev, ev.unit)
    : Number((jobFailed.match(ev) ?? crashExit.match(ev))?.facts.exitCode ?? NaN);
  return typeof now === 'number' && !Number.isNaN(now) && now !== l.exitCode;
}

/** What the log said, while it is still about this failure. */
export function logOf(ev: Evidence): EvLog | null {
  const l = ev.log;
  return l && !anotherExit(ev, l) ? l : null;
}

/** The outgoing connection that fails, or the only one, to the port the log names. */
export function saidEdge(ev: Evidence, l: EvLog): EvEdge | null {
  const { port, host } = l.facts;
  const to = ev.map.outgoing.filter((e) =>
    port !== undefined ? e.port === port : e.failedPerSecond > 0,
  );
  const named = to.find((e) => !!host && (e.service === host || e.target.endsWith(`/${host}`)));
  const failing = to.filter((e) => e.failedPerSecond > 0);
  return named ?? (failing.length === 1 ? failing[0]! : to.length === 1 ? to[0]! : null);
}

/** What it called, by its name on the service map rather than its address, when that is known. */
function named(ev: Evidence, l: EvLog): EvLog {
  if (l.code !== 'connect_timeout' && l.code !== 'refused') return l;
  const to = saidEdge(ev, l)?.target;
  if (!to || !/^[wcu]:/.test(to)) return l;
  return { ...l, facts: { ...l.facts, host: to.slice(2).split('/').at(-1)! } };
}

/** The step for what the log said, by code and facts. */
export function saidStep(ev: Evidence, l: EvLog, object: Step['object']): Step {
  const s = SAYS[l.code](named(ev, l), shortName(ev));
  return {
    object,
    source: 'log',
    code: `said_${s.form}`,
    facts: s.facts,
    at: l.endedAt,
    since: null,
    next: null,
  };
}

interface Said {
  /** The sentence's form: causes.step.said_<form>, causes.headline.<form>. */
  form: string;
  facts: Facts;
}

const place = (l: EvLog) =>
  l.facts.host && l.facts.port !== undefined
    ? `${l.facts.host}:${l.facts.port}`
    : (l.facts.host ?? null);

const say = (form: string, facts: Facts): Said => ({ form, facts });

/** Each code's sentence: the most it can say with the facts it has. */
const SAYS: Record<LogCode, (l: EvLog, name: string) => Said> = {
  port_in_use: ({ facts: f }, name) =>
    f.port !== undefined
      ? say('port_in_use', { name, port: f.port })
      : say('port_in_use_any', { name }),
  permission_denied: ({ facts: f }, name) =>
    f.path && f.readOnly
      ? say('permission_denied_read_only', { name, path: f.path })
      : f.path
        ? say('permission_denied', { name, path: f.path })
        : f.port !== undefined
          ? say('permission_denied_port', { name, port: f.port })
          : f.readOnly
            ? say('permission_denied_read_only_any', { name })
            : say('permission_denied_any', { name }),
  auth_failed: ({ facts: f }, name) => say('auth_failed', { name, app: APPS[f.app ?? ''] ?? '?' }),
  schema_missing: ({ facts: f }, name) =>
    f.table
      ? say('schema_missing', { name, table: f.table })
      : f.column
        ? say('schema_missing_column', { name, column: f.column })
        : f.database
          ? say('schema_missing_database', { name, database: f.database })
          : say('schema_missing_any', { name }),
  file_missing: ({ facts: f }, name) =>
    f.path
      ? say('file_missing', { name, path: f.path })
      : f.module
        ? say('file_missing_module', { name, module: f.module })
        : say('file_missing_any', { name }),
  env_missing: ({ facts: f }, name) =>
    f.name ? say('env_missing', { name, variable: f.name }) : say('env_missing_any', { name }),
  config_invalid: ({ facts: f }, name) =>
    f.path && f.line
      ? say('config_invalid', { name, path: f.path, line: f.line })
      : f.line
        ? say('config_invalid_line', { name, line: f.line })
        : say('config_invalid_any', { name }),
  tls_error: (l, name) => {
    const why = l.facts.why ?? 'authority';
    return l.facts.host
      ? say(`tls_error_${why}`, { name, host: place(l) })
      : say(`tls_error_${why}_any`, { name });
  },
  fd_exhausted: (_, name) => say('fd_exhausted', { name }),
  heap_exhausted: ({ facts: f }, name) =>
    f.limitBytes
      ? say('heap_exhausted_limit', { name, limitBytes: f.limitBytes })
      : say('heap_exhausted', { name, runtime: HEAPS[f.heap ?? ''] ?? '?' }),
  connect_timeout: (l, name) =>
    place(l)
      ? say('connect_timeout', { name, target: place(l) })
      : say('connect_timeout_any', { name }),
  refused: (l, name) =>
    place(l) ? say('refused', { name, target: place(l) }) : say('refused_any', { name }),
  no_space: ({ facts: f }, name) =>
    f.path ? say('no_space_path', { name, path: f.path }) : say('no_space', { name }),
  io_error: ({ facts: f }, name) =>
    f.path ? say('io_error_path', { name, path: f.path }) : say('io_error', { name }),
  env_file_missing: (_, name) => say('config_missing_file_any', { name }),
};

/** Who listens on the port a server's service or process group wants. */
function owner(ev: Evidence): { step: Step; name: string } | null {
  const o = ev.portOwner;
  if (!o) return null;
  return {
    name: o.name,
    step: {
      object: o.kind === 'container' ? containerObject(o.host, o.name) : unitObject(o.host, o.name),
      source: 'metrics',
      code: 'listens_on',
      facts: { port: o.port },
      at: null,
      since: null,
      next: null,
    },
  };
}

/** The certificate WatchLog knows of the server the program names, when it says the same. */
function badCertificate(ev: Evidence, l: EvLog): EvCertificate | null {
  const { host, port, why } = l.facts;
  if (!host || (why !== 'expired' && why !== 'name')) return null;
  return (
    (ev.certificates ?? []).find(
      (c) =>
        (why === 'expired'
          ? c.notAfter * 1000 < Date.parse(l.endedAt ?? new Date(ev.now).toISOString()) &&
            c.names.includes(host)
          : c.nameMismatch.includes(host)) &&
        (port === undefined || c.endpoints.some((e) => e.port === port)),
    ) ?? null
  );
}

/**
 * The clock of its node or server is wrong in the direction that makes a valid certificate look
 * expired (ahead) or not valid yet (behind): then the certificate may be fine (ADR-339).
 */
export function clockDoubt(ev: Evidence, l: EvLog): MachineLimit | null {
  const { why } = l.facts;
  if (l.code !== 'tls_error' || (why !== 'expired' && why !== 'early')) return null;
  return (
    (ev.limits ?? []).find(
      (x) => x.limit === 'clock' && (why === 'expired' ? x.value > 0 : x.value < 0),
    ) ?? null
  );
}

/** A change of what refuses the login, in the hour before the failure began. */
function targetChange(ev: Evidence, edge: EvEdge | null, since: string | null): Step | null {
  if (!edge) return null;
  const id = edge.target;
  const target = id.startsWith('w:')
    ? ((p) => `${p[1]}/${p[0]}/${p.slice(2).join('/')}`)(id.slice(2).split('/'))
    : null;
  const until = Date.parse(since ?? ev.symptomAt ?? ev.window.to);
  const m = ev.changes
    .filter(
      (c) =>
        (target
          ? c.target === target
          : id.startsWith('c:') && c.target.endsWith(`/${id.slice(2)}`)) &&
        (VERSION_KINDS as readonly string[]).includes(c.kind) &&
        Date.parse(c.ts) >= Date.parse(ev.window.from) &&
        Date.parse(c.ts) <= until + 60_000,
    )
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))[0];
  return m ? changeStep(ev, m) : null;
}

/** A second fact that agrees with the line, with the step that says it when it has one. */
function agrees(
  ev: Evidence,
  l: EvLog,
  since: string | null,
): { yes: boolean; step: Step | null; owner?: string } {
  switch (l.code) {
    case 'port_in_use': {
      const o = owner(ev);
      return { yes: !!o, step: o?.step ?? null, ...(o ? { owner: o.name } : {}) };
    }
    case 'tls_error':
      // By WatchLog's own clock when the machine's is wrong.
      return {
        yes: !!badCertificate(
          ev,
          clockDoubt(ev, l) ? { ...l, endedAt: new Date(ev.now).toISOString() } : l,
        ),
        step: null,
      };
    case 'connect_timeout':
      return { yes: (saidEdge(ev, l)?.failedPerSecond ?? 0) > 0, step: null };
    case 'auth_failed':
      // The change is context: the login is refused with or without it.
      return { yes: false, step: targetChange(ev, saidEdge(ev, l), since) };
    default:
      return { yes: false, step: null };
  }
}

function rule(code: (typeof LAST_LINE_CODES)[number]): Rule {
  return {
    code,
    platforms: ['kubernetes', 'server'],
    applies: (f) =>
      ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind),
    match(ev): Match | null {
      const l = logOf(ev);
      if (l?.code !== code) return null;
      const f = failure(ev);
      if (!f) return null;
      const doubt = clockDoubt(ev, l);
      const proof = isProof(l) && !doubt;
      const more = byItself(l) ? agrees(ev, l, f.since) : { yes: false, step: null };
      const object = f.chain.at(-1)!.object;
      const said = saidStep(ev, l, object);
      const s = SAYS[code](named(ev, l), shortName(ev));
      const room = more.step ? 1 : 2;
      const before = f.chain.length > room ? f.chain.filter((x) => !COUNTS.has(x.code)) : f.chain;
      const chain = [...before.slice(-room), said, ...(more.step ? [more.step] : [])];
      const headline =
        'owner' in more && more.owner
          ? { code: 'port_in_use_by', facts: { ...s.facts, owner: more.owner } }
          : { code: s.form, facts: s.facts };
      return {
        code,
        facts: headline.facts,
        since: f.since,
        ...(f.again !== undefined ? { again: f.again } : {}),
        chain: chain.map((x, i) => ({
          ...x,
          next:
            i === chain.length - 1
              ? null
              : x.source === 'log' && l.code === 'auth_failed'
                ? 'after'
                : 'because',
        })),
        complete: proof || more.yes,
        headline,
        covers: proof || more.yes ? [...CRASH_RULES, 'readiness_failing'] : [],
      };
    },
    explains: ['self', 'events'],
  };
}

export const LAST_LINE_RULES: readonly Rule[] = LAST_LINE_CODES.map(rule);
