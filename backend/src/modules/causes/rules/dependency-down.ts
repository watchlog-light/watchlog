// SPDX-License-Identifier: AGPL-3.0-only
// dependency_down (ADR-150 #1): what the subject calls has nothing ready. It runs at the far
// end of an edge the walk followed (`ev.via`, slice 3), on the dependency's own evidence:
//   - Kubernetes: the workload has no ready pods: scaled to 0 (the scale marker is where it
//     starts), or every pod failing;
//   - Docker (ADR-149): no container of it runs (stopped or exited). A stopped container's
//     name leaves Docker's DNS, so the caller sees failed lookups and an edge that went quiet
//     rather than failed connects (slice 0, gap 3): either counts as the caller's side.
// The dependency's own cause (the object rules: OOM-killed, crashing, a bad change, an image
// it can't pull…) ends the chain: two hops, the caller, the dependency, why it is down. The
// walk puts the edge in front: "web calls api → api has no pods → scaled from 1 to 0".
//
// It covers the object rules on the dependency (their cause is a step of its chain), and the
// caller's dns_nxdomain on Docker (the name that fails is the stopped container's).
//
// Scaled to 0 and back (1.21.0, the demo's api): the caller's alert can fire, and its cause be
// worked out, after the dependency was scaled up again. Its pods are ready now, but its
// failures began with the scale to 0 and stopped soon after the scale up: it had no pods, which
// is said in the past ("…was scaled to 0: nothing answered its calls until it was scaled up
// again"), and connection_refused ("…runs, but nothing accepts connections") stays out.
//
// Traefik's service with no server up (application_finding) ends with the same scale step
// when its backend has no cause of its own (1.21.0): `stillScaledToZero`, `scaledStep`.
import { shortName } from '../checks.js';
import type { EvMarker, EvWorkload, Evidence } from '../evidence.js';
import { workloadObject } from '../resolve.js';
import type { Match, Rule, RuleCode } from '../rules.js';
import type { Candidate, Step } from '../types.js';
import { wentQuiet } from '../walk.js';
import { changeObject, containerRef, SAME_MS } from './common.js';
import { isUnit, unitExitCode, unitFailing, unitRef, unitSince, unitSymptom } from './unit.js';
import { OWN_CODES, ownCause, tail } from './own.js';

/** A caller's checks that fail because this doesn't answer (ADR-337): this is why, not they. */
export const PROBES: RuleCode[] = ['liveness_killed', 'readiness_failing', 'start_timeout'];

/** The newest scale-down to 0 of the workload in the window, not after the symptom. */
function scaledToZero(ev: Evidence): EvMarker | null {
  const until = Date.parse(ev.symptomAt ?? ev.window.to) + SAME_MS;
  return (
    ev.changes
      .filter(
        (m) =>
          m.kind === 'scale' &&
          ev.ownTargets.includes(m.target) &&
          Number((m.details as { to?: unknown }).to) === 0 &&
          Date.parse(m.ts) >= Date.parse(ev.window.from) &&
          Date.parse(m.ts) <= until,
      )
      .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))[0] ?? null
  );
}

/** The first scale up from 0 after `zero`, in the window. */
function scaledUp(ev: Evidence, zero: EvMarker): EvMarker | null {
  return (
    ev.changes
      .filter(
        (m) =>
          m.kind === 'scale' &&
          ev.ownTargets.includes(m.target) &&
          Number((m.details as { to?: unknown }).to) > 0 &&
          Date.parse(m.ts) > Date.parse(zero.ts),
      )
      .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))[0] ?? null
  );
}

/**
 * Scaled to 0 and not scaled up again before the symptom: the scale marker, else null. On
 * Kubernetes only (a server's units and containers have no replicas).
 */
export function stillScaledToZero(ev: Evidence): EvMarker | null {
  if (ev.platform !== 'kubernetes') return null;
  const zero = scaledToZero(ev);
  if (!zero) return null;
  const up = scaledUp(ev, zero);
  return up && Date.parse(up.ts) < Date.parse(ev.symptomAt ?? ev.window.to) ? null : zero;
}

/** The scale to 0 as a chain's last step: from how many, and when. */
export function scaledStep(ev: Evidence, zero: EvMarker): Step {
  return {
    object: changeObject(ev, zero),
    source: 'change_marker',
    code: 'scaled',
    facts: { from: Number((zero.details as { from?: unknown }).from ?? 0), to: 0 },
    at: zero.ts,
    since: null,
    next: null,
  };
}

/** How long after the scale up failures may go on and still be the scale to 0's. */
const BACK_MS = 3 * SAME_MS;

/**
 * A Kubernetes dependency that is ready now, but had no pods when the caller's failures began:
 * scaled to 0 at or before the start of their run, and failing no later than BACK_MS after its
 * scale up (the data lags a minute, the new pod takes a few seconds). Null when its pods are not
 * ready now, when nothing was scaled to 0, or when the failures went on after it came back.
 */
export function scaledDownAndBack(ev: Evidence): { zero: EvMarker; up: EvMarker | null } | null {
  const w = ev.workload;
  if (ev.platform !== 'kubernetes' || !ev.via || !w || !w.ready) return null;
  const zero = scaledToZero(ev);
  if (!zero) return null;
  const h = ev.via.history;
  if (h?.troubleSince && Date.parse(h.troubleSince) < Date.parse(zero.ts) - SAME_MS) return null;
  const up = scaledUp(ev, zero);
  const failing = (ev.via.edge.failedLastMinute ?? 0) > 0;
  if (up && failing && h?.end && Date.parse(h.end) - Date.parse(up.ts) > BACK_MS) return null;
  return { zero, up };
}

/** The headline from the dependency's own cause, when there is one. */
function headline(
  name: string,
  target: string,
  own: Candidate | null,
  fallback: Match['headline'],
) {
  const f = own?.facts ?? {};
  if (own?.rule === 'oom_limit' && typeof f.limitBytes === 'number')
    return { code: 'dependency_down_oom', facts: { name, target, limitBytes: f.limitBytes } };
  if (own?.rule === 'crash_exit' && typeof f.exitCode === 'number')
    return { code: 'dependency_down_crash', facts: { name, target, exitCode: f.exitCode } };
  if (own?.rule === 'bad_change')
    return { code: 'dependency_down_change', facts: { name, target } };
  if (own?.rule === 'image_pull' && f.image)
    return { code: 'dependency_down_pull', facts: { name, target, image: f.image } };
  if (own?.rule === 'node_or_host' && (f.node || f.host))
    return {
      code: f.host ? 'dependency_down_host' : 'dependency_down_node',
      facts: { name, target, node: String(f.node ?? f.host) },
    };
  return fallback;
}

/** Scaled to 0 while the caller's failures began, ready again now: it had no pods then. */
function back(ev: Evidence, w: EvWorkload): Match | null {
  const was = scaledDownAndBack(ev);
  if (!was) return null;
  const name = ev.via!.from;
  const target = shortName(ev);
  return {
    code: 'dependency_down',
    facts: { name, target, platform: 'kubernetes', ready: w.ready ?? 0, desired: w.desired ?? 0 },
    since: was.zero.ts,
    chain: [
      {
        object: workloadObject(w.namespace, w.kind, w.name),
        source: 'kubernetes',
        code: 'had_no_pods',
        facts: {},
        at: was.up?.ts ?? null,
        since: was.zero.ts,
        next: 'because',
      },
      scaledStep(ev, was.zero),
    ],
    complete: true,
    headline: { code: 'dependency_down_scaled_back', facts: { name, target } },
    covers: OWN_CODES as RuleCode[],
    coversCaller: [...PROBES],
  };
}

function kube(ev: Evidence): Match | null {
  const w = ev.workload;
  if (!w || w.ready === null) return null;
  if (w.ready > 0) return back(ev, w);
  const via = ev.via!;
  const name = via.from;
  const target = shortName(ev);
  const object = workloadObject(w.namespace, w.kind, w.name);
  const scale = (w.desired ?? 0) === 0 ? scaledToZero(ev) : null;
  const own = scale ? null : ownCause(ev);
  const since = scale?.ts ?? own?.since ?? via.history?.troubleSince ?? null;
  const down: Step = {
    object,
    source: 'kubernetes',
    code: (w.desired ?? 0) === 0 ? 'no_pods' : 'no_ready_pods',
    facts: (w.desired ?? 0) === 0 ? {} : { n: w.desired },
    at: null,
    since,
    next: scale || own ? 'because' : null,
  };
  const rest: Step[] = scale ? [scaledStep(ev, scale)] : own ? tail(own.chain, 1) : [];
  return {
    code: 'dependency_down',
    facts: { name, target, platform: 'kubernetes', ready: 0, desired: w.desired ?? 0 },
    since,
    chain: [down, ...rest],
    complete: true,
    headline: scale
      ? { code: 'dependency_down_scaled', facts: { name, target } }
      : headline(name, target, own, { code: 'dependency_down', facts: { name, target } }),
    covers: OWN_CODES as RuleCode[],
    coversCaller: [...PROBES],
  };
}

function docker(ev: Evidence): Match | null {
  const via = ev.via!;
  if (!ev.containers.length || ev.containers.some((c) => c.state === 'running')) return null;
  // The caller's side: failed connects, an edge that went quiet, or failed lookups.
  const quiet = wentQuiet(via.edge, via.history, Date.parse(ev.window.to));
  if (!quiet && via.dnsErrorsPerSecond <= 0 && via.edge.failedPerSecond <= 0) return null;
  const c = [...ev.containers].sort(
    (a, b) => Date.parse(b.finishedAt ?? '') - Date.parse(a.finishedAt ?? ''),
  )[0]!;
  const name = via.from;
  const target = shortName(ev);
  const own = ownCause(ev);
  const since =
    (c.finishedAt && !Number.isNaN(Date.parse(c.finishedAt)) ? c.finishedAt : null) ??
    own?.since ??
    null;
  const stopped: Step = {
    object: containerRef(c),
    source: 'docker',
    code: 'container_stopped',
    facts: { exitCode: c.exitCode },
    at: since,
    since: null,
    next: null,
  };
  return {
    code: 'dependency_down',
    facts: { name, target, platform: 'server', exitCode: c.exitCode },
    since,
    chain: own ? tail(own.chain, 2) : [stopped],
    complete: true,
    headline: headline(name, target, own, {
      code: 'dependency_down_stopped',
      facts: { name, target, exitCode: c.exitCode },
    }),
    covers: OWN_CODES as RuleCode[],
    coversCaller: ['dns_nxdomain', 'dependency_down', ...PROBES],
  };
}

/** The far end is a service or process group that has failed or keeps crashing (ADR-337). */
function unitDown(ev: Evidence): Match | null {
  const u = ev.unit;
  const p = u?.problem;
  if (!u || !p || (p.kind !== 'failed' && p.kind !== 'crash_looping')) return null;
  const name = ev.via!.from;
  const target = u.name;
  const own = ownCause(ev);
  const exitCode = unitExitCode(ev, u);
  const since = own?.since ?? unitSince(ev, u);
  return {
    code: 'dependency_down',
    facts: { name, target, platform: 'server', ...(exitCode === null ? {} : { exitCode }) },
    since,
    chain: own ? tail(own.chain, 2) : [unitSymptom(ev, u, null)],
    complete: true,
    headline: headline(name, target, own, {
      code: 'dependency_down_unit',
      facts: { name, target },
    }),
    covers: OWN_CODES as RuleCode[],
    coversCaller: ['dependency_down', 'crash_exit', ...PROBES],
  };
}

/** A service or process group whose connections fail (ADR-213): a lead on what it calls. */
function unit(ev: Evidence): Match | null {
  if (ev.via) return unitDown(ev);
  const u = ev.unit;
  const c = u?.problem ? unitFailing(u) : null;
  if (!u || !c) return null;
  const pct = c.rate > 0 ? Math.min(100, Math.round((c.failed / c.rate) * 100)) : 100;
  return {
    code: 'dependency_down',
    facts: { target: c.to },
    since: unitSince(ev, u),
    chain: [
      {
        object: unitRef(u),
        source: 'service_map',
        code: 'edge_failed',
        facts: { pct },
        at: null,
        since: null,
        next: null,
      },
    ],
    complete: false,
    headline: { code: 'dependency_down_unit', facts: { name: u.name, target: c.to } },
  };
}

export const dependencyDown: Rule = {
  code: 'dependency_down',
  platforms: ['kubernetes', 'server'],
  // Only at the far end of an edge: on its own, a workload scaled to 0 is no problem. A service's
  // or process group's connections are read with it: it has no place of its own on the map.
  applies: (f) => ['workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind),
  match: (ev) =>
    isUnit(ev.focus.kind)
      ? unit(ev)
      : !ev.via
        ? null
        : ev.platform === 'server'
          ? docker(ev)
          : kube(ev),
  explains: ['dependencies'],
};
