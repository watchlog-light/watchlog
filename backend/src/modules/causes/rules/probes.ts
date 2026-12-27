// SPDX-License-Identifier: AGPL-3.0-only
// liveness_killed, readiness_failing and start_timeout (ADR-337): a check decides, and it fails.
// Kubernetes: the kubelet's Unhealthy event says what the probe got, its Killing event that it
// restarts the container for it. Docker restarts nothing for a failing health check: an unhealthy
// container runs on (readiness_failing). Servers: systemd's watchdog (Result=watchdog), and a
// service that didn't report it was up in time (Result=timeout while starting).
//
// Near misses: a container that ends by itself while its probe also fails (its kills are fewer
// than its restarts: crash_exit's); a service that timed out while stopping.
import { shortName } from '../checks.js';
import { nodeShortOfMemory } from './common.js';
import type { EvEvent, EvPod, Evidence } from '../evidence.js';
import type { Match, Rule } from '../rules.js';
import type { RuleCode } from '../catalog.js';
import type { Facts, Sentence, Step } from '../types.js';
import {
  again,
  changeStep,
  containerRef,
  failureSince,
  iso,
  podEvents,
  podRef,
  podRestarts,
  terminations,
} from './common.js';
import { broughtBy, still, waitingStep } from './starting.js';
import { isUnit, unitFailedAt, unitRef, unitSince } from './unit.js';

export type Probe = 'liveness' | 'readiness' | 'startup';
const MAX_SAID = 120;
/** A pod that starts may fail its readiness check this long before it means anything. */
const STARTING_MS = 2 * 60_000;

/** What a probe got, from the kubelet's words after "… probe failed: " or a health check's output. */
export function probeGot(output: string): Sentence {
  const text = output.trim();
  const status = /HTTP probe failed with statuscode: (\d{3})/.exec(text);
  if (status) return { code: 'probe_status', facts: { status: Number(status[1]) } };
  const refused = /dial tcp \S*:(\d+): connect: connection refused/.exec(text);
  if (refused) return { code: 'probe_refused', facts: { port: Number(refused[1]) } };
  if (/context deadline exceeded|Client\.Timeout exceeded|i\/o timeout|timed out/i.test(text))
    return { code: 'probe_timeout', facts: {} };
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => !!l);
  return line
    ? { code: 'probe_said', facts: { said: line.slice(0, MAX_SAID) } }
    : { code: 'probe_failed', facts: {} };
}

const PREFIX: Record<Probe, RegExp> = {
  liveness: /^Liveness probe (?:failed|errored)(?: and resulted in unknown state)?:? ?/i,
  readiness: /^Readiness probe (?:failed|errored)(?: and resulted in unknown state)?:? ?/i,
  startup: /^Startup probe (?:failed|errored)(?: and resulted in unknown state)?:? ?/i,
};

/** The pod's newest failure of this probe, still going on. */
const failing = (ev: Evidence, p: EvPod, probe: Probe): EvEvent | undefined =>
  podEvents(ev, p).find(
    (e) => e.reason === 'Unhealthy' && PREFIX[probe].test(e.message) && still(ev, e),
  );

function gotStep(p: EvPod, probe: Probe, e: EvEvent, next: Step['next'] = null): Step {
  const got = probeGot(e.message.replace(PREFIX[probe], ''));
  return {
    object: podRef(p),
    source: 'kubernetes',
    code: got.code,
    facts: { probe, ...got.facts },
    at: null,
    since: e.firstSeen,
    next,
  };
}

/** The kubelet restarts the container because this probe fails. */
function killedFor(ev: Evidence, probe: 'liveness' | 'startup'): Match | null {
  const words = new RegExp(`failed ${probe} probe, will be restarted`);
  for (const p of ev.pods) {
    const kill = podEvents(ev, p).find(
      (e) => e.reason === 'Killing' && words.test(e.message) && still(ev, e, 20 * 60_000),
    );
    if (!kill || terminations(p)[0]?.reason === 'OOMKilled') continue;
    const e = podEvents(ev, p).find(
      (x) => x.reason === 'Unhealthy' && PREFIX[probe].test(x.message),
    );
    const restarts = podRestarts(ev, p);
    // It mostly ends by itself: the probe isn't what restarts it.
    if (restarts && restarts.n >= 2 * Math.max(1, kill.count) + 2) continue;
    const n = restarts?.n ?? 0;
    const change = broughtBy(ev, p);
    const name = shortName(ev);
    const killed: Step = {
      object: podRef(p),
      source: 'kubernetes',
      code: 'killed_by_probe',
      facts: { probe },
      at: kill.lastSeen,
      since: null,
      next: e ? 'because' : null,
    };
    const chain: Step[] = [
      // Three steps at most: with a change, the chain ends at it.
      ...(n && !(e && change)
        ? [
            {
              object: podRef(p),
              source: 'kubernetes' as const,
              code: 'restarts',
              facts: { n },
              at: iso(restarts?.last),
              since: null,
              next: 'because' as const,
            },
          ]
        : []),
      killed,
      ...(e ? [gotStep(p, probe, e, change ? 'after' : null)] : []),
      ...(e && change ? [changeStep(ev, change)] : []),
    ];
    const code: RuleCode = probe === 'liveness' ? 'liveness_killed' : 'start_timeout';
    return {
      code,
      facts: { name, probe, ...(e ? probeGot(e.message.replace(PREFIX[probe], '')).facts : {}) },
      since: change?.ts ?? failureSince(ev, kill.firstSeen, iso(restarts?.first)),
      again: again(ev, kill.lastSeen),
      chain,
      // A node short of memory may be what makes it too slow to answer.
      complete: !!e && !nodeShortOfMemory(ev, p.node),
      headline: { code, facts: { name } },
      covers: [
        'crash_exit',
        'signal_crash',
        'readiness_failing',
        ...(change ? ['bad_change' as const] : []),
      ],
      explains: change ? ['self', 'events', 'changes'] : ['self', 'events'],
    };
  }
  return null;
}

/** systemd's watchdog killed it, or it wasn't up in time. */
function unit(ev: Evidence, rule: 'liveness_killed' | 'start_timeout'): Match | null {
  const u = ev.unit;
  const f = u?.problem ? u.failure : null;
  if (!u || !f) return null;
  const starting = f.result === 'timeout';
  if (rule === 'liveness_killed' ? f.result !== 'watchdog' : !starting) return null;
  const code = rule === 'liveness_killed' ? 'watchdog_killed' : 'start_timeout_unit';
  const facts: Facts = { name: u.name };
  return {
    code: rule,
    facts,
    since: unitSince(ev, u),
    chain: [
      {
        object: unitRef(u),
        source: 'metrics',
        code,
        facts: {},
        at: null,
        since: iso(unitFailedAt(u)),
        next: null,
      },
    ],
    // systemd says "timeout" for a slow stop too: only the agent knows which it was.
    complete: rule === 'liveness_killed' || f.what === 'starting',
    headline: { code, facts },
    covers: ['crash_exit', 'signal_crash', 'job_failed'],
  };
}

export const livenessKilled: Rule = {
  code: 'liveness_killed',
  platforms: ['kubernetes', 'server'],
  applies: (f) => f.kind === 'pod' || f.kind === 'workload' || isUnit(f.kind),
  match: (ev) =>
    ev.platform === 'server' ? unit(ev, 'liveness_killed') : killedFor(ev, 'liveness'),
  explains: ['self', 'events'],
};

export const startTimeout: Rule = {
  code: 'start_timeout',
  platforms: ['kubernetes', 'server'],
  applies: (f) => f.kind === 'pod' || f.kind === 'workload' || isUnit(f.kind),
  match: (ev) => (ev.platform === 'server' ? unit(ev, 'start_timeout') : killedFor(ev, 'startup')),
  explains: ['self', 'events'],
};

/** It runs, and gets no traffic: its readiness probe fails, or its health check does (Docker). */
function notReady(ev: Evidence): Match | null {
  for (const p of ev.pods) {
    if (p.ready || p.phase !== 'Running' || p.failing) continue;
    const e = failing(ev, p, 'readiness');
    if (!e) continue;
    const name = shortName(ev);
    const change = broughtBy(ev, p);
    const waits = waitingStep(ev);
    return {
      code: 'readiness_failing',
      facts: { name, probe: 'readiness' },
      since: change?.ts ?? failureSince(ev, e.firstSeen, p.createdAt),
      again: again(ev, e.lastSeen),
      chain: [
        ...(waits ? [waits] : []),
        gotStep(p, 'readiness', e, change ? 'after' : null),
        ...(change ? [changeStep(ev, change)] : []),
      ],
      // Until then it may only need more time to start.
      complete: Date.parse(ev.window.to) - Date.parse(e.firstSeen) >= STARTING_MS,
      headline: { code: 'readiness_failing', facts: { name } },
      explains: change ? ['self', 'events', 'changes'] : ['self', 'events'],
    };
  }
  return null;
}

function unhealthy(ev: Evidence): Match | null {
  for (const c of ev.containers) {
    if (c.state !== 'running' || c.health !== 'unhealthy') continue;
    const output = c.healthDetail?.probes?.at(-1)?.output ?? '';
    const got = probeGot(output);
    const name = shortName(ev);
    return {
      code: 'readiness_failing',
      facts: { name, probe: 'health' },
      since: failureSince(ev, c.healthDetail?.since),
      chain: [
        {
          object: containerRef(c),
          source: 'docker',
          code: got.code,
          facts: { probe: 'health', ...got.facts },
          at: null,
          since: c.healthDetail?.since ?? null,
          next: null,
        },
      ],
      complete: true,
      headline: { code: 'readiness_failing_container', facts: { name } },
      explains: ['self'],
    };
  }
  return null;
}

export const readinessFailing: Rule = {
  code: 'readiness_failing',
  platforms: ['kubernetes', 'server'],
  applies: (f) => ['pod', 'workload', 'container', 'compose_service'].includes(f.kind),
  match: (ev) => (ev.platform === 'server' ? unhealthy(ev) : notReady(ev)),
  explains: ['self', 'events'],
};
