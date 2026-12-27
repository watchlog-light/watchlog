// SPDX-License-Identifier: AGPL-3.0-only
// traffic_surge and hpa_at_max (ADR-337): it is slow because it is asked for more than usual, and
// because it can't grow any more. Both are about slowness only: something that crashes has a
// better reason, and a workload at its most replicas that answers in time has no problem.
//
// Both are likely only with the proof that the workload itself can't do more: it is held at its CPU
// limit (or it just grew to its most replicas). In the lab, a neighbour that filled the machine made
// a pod slow just when its own traffic rose; without a limit there is no telling, so: possible.
//
// Near misses: traffic that rose after it got slow (callers that try again); an autoscaler whose
// least and most replicas are the same; one at its most while nothing is slow; one that was at its
// most long before it got slow, with the traffic it always has (possible, never likely).
import { edgeTrouble, shortName } from '../checks.js';
import type { Evidence } from '../evidence.js';
import { focusObject, workloadObject } from '../resolve.js';
import type { Match, Rule } from '../rules.js';
import { sharePct, throttled } from '../throttle.js';
import type { Facts, Step } from '../types.js';
import { iso, SAME_MS } from './common.js';
import { isUnit, unitThrottled } from './unit.js';

/** At least this many times the usual rate, and this many a second, is a surge. */
export const SURGE_FACTOR = 3;
export const SURGE_MIN_PER_S = 1;

const round = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);

interface Slow {
  step: Step;
  since: string | null;
}

/** It answers slowly, or is held at its CPU limit: the symptom both rules explain. */
export function slowness(ev: Evidence): Slow | null {
  const object = focusObject(ev.focus, ev.platform);
  if (!object) return null;
  const t = ev.traffic;
  if (t?.slowSince && t.p95Ms !== null) {
    const since = iso(t.slowSince);
    return {
      step: {
        object,
        source: 'service_map',
        ...(t.p95UsualMs
          ? { code: 'answers_slowly', facts: { p95Ms: t.p95Ms, fromMs: t.p95UsualMs } }
          : { code: 'answers_slowly_now', facts: { p95Ms: t.p95Ms } }),
        at: null,
        since,
        next: 'because',
      },
      since,
    };
  }
  const cpu = throttled(ev);
  const share = cpu?.share ?? (ev.unit ? unitThrottled(ev.unit) : null);
  if (share === null || share === undefined) return null;
  return {
    step: {
      object: cpu?.object ?? object,
      source: 'metrics',
      code: 'cpu_throttled_share',
      facts: { container: cpu?.container ?? shortName(ev), pct: sharePct(share) },
      at: null,
      since: cpu?.since ?? null,
      next: 'because',
    },
    since: cpu?.since ?? null,
  };
}

/** Held at its own CPU limit: more work is what it can't do. */
export const atItsLimit = (ev: Evidence) =>
  !!throttled(ev) || (!!ev.unit && !!unitThrottled(ev.unit));

/** Nothing it calls fails or is slow: then the slowness is its own. */
export const callsWell = (ev: Evidence) =>
  !ev.map.outgoing.some((e) => edgeTrouble(e)) && !ev.unit?.connections.some((c) => c.failed > 0);

export function surge(ev: Evidence): { facts: Facts; since: string } | null {
  const t = ev.traffic;
  if (!t || t.since === null || t.now < SURGE_MIN_PER_S || t.now < SURGE_FACTOR * t.usual)
    return null;
  return {
    facts: { usual: round(t.usual), now: round(t.now), times: Math.round(t.now / t.usual) },
    since: iso(t.since)!,
  };
}

const surgeCode = (ev: Evidence) =>
  ev.traffic?.unit === 'connections' ? 'traffic_rose_connections' : 'traffic_rose';

export const trafficSurge: Rule = {
  code: 'traffic_surge',
  platforms: ['kubernetes', 'server'],
  applies: (f) =>
    ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind),
  match(ev: Evidence): Match | null {
    const s = surge(ev);
    const slow = s ? slowness(ev) : null;
    if (!s || !slow) return null;
    const first = !!slow.since && Date.parse(s.since) <= Date.parse(slow.since) + SAME_MS;
    if (slow.since && !first) return null;
    const facts: Facts = { name: shortName(ev), ...s.facts };
    const code = surgeCode(ev);
    return {
      code: 'traffic_surge',
      facts,
      since: s.since,
      chain: [
        slow.step,
        { ...slow.step, source: 'service_map', code, facts: s.facts, since: s.since, next: null },
      ],
      complete: first && callsWell(ev) && atItsLimit(ev),
      headline: { code, facts },
      ...(first ? { covers: ['cpu_throttled'] } : {}),
    };
  },
  explains: ['cpu'],
};

/** It reached its most replicas at most this long before it got slow. */
const REACHED_MS = 5 * 60_000;

/**
 * More pods would help: its pods use all the CPU they may, or it grew to its most replicas and
 * then got slow. One that has been there for days and is slow only now may have another reason (a
 * node that is full, for one).
 */
function neededMore(ev: Evidence, atMaxSince: string | null, slowSince: string | null): boolean {
  if (atItsLimit(ev)) return true;
  return (
    atMaxSince !== null &&
    slowSince !== null &&
    Date.parse(atMaxSince) >= Date.parse(slowSince) - REACHED_MS
  );
}

export const hpaAtMax: Rule = {
  code: 'hpa_at_max',
  platforms: ['kubernetes'],
  applies: (f) => f.kind === 'workload',
  match(ev: Evidence): Match | null {
    const w = ev.workload;
    const a = (ev.autoscalers ?? []).find(
      (x) =>
        x.max !== null &&
        x.current !== null &&
        x.current >= x.max &&
        (x.min === null || x.min < x.max),
    );
    const slow = a && w ? slowness(ev) : null;
    if (!a || !w || !slow) return null;
    const s = surge(ev);
    const facts: Facts = { name: shortName(ev), max: a.max };
    const atMax: Step = {
      object: workloadObject(w.namespace, w.kind, w.name),
      source: 'kubernetes',
      code: 'hpa_at_max',
      facts: { max: a.max },
      at: null,
      since: a.atMaxSince,
      next: s ? 'because' : null,
    };
    return {
      code: 'hpa_at_max',
      facts,
      since: s?.since ?? a.atMaxSince,
      chain: [
        slow.step,
        atMax,
        ...(s
          ? [
              {
                ...atMax,
                source: 'service_map' as const,
                code: surgeCode(ev),
                facts: s.facts,
                since: s.since,
                next: null,
              },
            ]
          : []),
      ],
      complete: callsWell(ev) && neededMore(ev, a.atMaxSince, slow.since),
      headline: {
        code: s ? 'hpa_at_max_surge' : 'hpa_at_max',
        facts: { ...facts, ...(s?.facts ?? {}) },
      },
      covers: ['traffic_surge', 'cpu_throttled'],
    };
  },
  explains: ['self', 'cpu'],
};
