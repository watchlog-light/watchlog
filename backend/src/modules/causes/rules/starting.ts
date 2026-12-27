// SPDX-License-Identifier: AGPL-3.0-only
// What the rules about something that can't start share (ADR-337): the pods that are not up yet,
// what the kubelet says of them, the rollout that brought them and the workload that waits for
// them. A stuck rollout is a symptom: its chain leads on to why its new pods aren't ready.
// The messages are matched as the kubelet, containerd and Docker write them, recorded from real
// ones (test/fixtures/failures/). They are data (ADR-129): only what a pattern names is kept.
import type { EvEvent, EvMarker, EvPod, Evidence } from '../evidence.js';
import { workloadObject } from '../resolve.js';
import type { Match } from '../rules.js';
import type { CheckTopic, Step } from '../types.js';
import {
  changeStep,
  earliest,
  failureSince,
  again,
  podEvents,
  podRef,
  ROLLOUT_PODS_MS,
  ROLLOUT_SLACK_MS,
  versionChanges,
} from './common.js';

/** The kubelet repeats a failing start every few minutes at the latest; older is over. */
export const STILL_MS = 10 * 60_000;
/** The controller retries a refused pod with a back-off of up to about 17 minutes. */
export const REFUSED_MS = 20 * 60_000;

const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

/** The event was seen again this shortly before the window's end: it still goes on. */
export const still = (ev: Evidence, e: EvEvent, within = STILL_MS) =>
  ms(e.lastSeen) >= ms(ev.window.to) - within;

/** The pods that are not up: Pending, or a container that waits; the newest first. */
export const podsDown = (ev: Evidence): EvPod[] =>
  ev.pods
    .filter(
      (p) =>
        !p.ready &&
        p.phase !== 'Succeeded' &&
        (p.phase === 'Pending' ||
          !!p.failing ||
          (p.containers ?? []).some((c) => c.state === 'waiting')),
    )
    .sort((a, b) => (ms(b.createdAt) || 0) - (ms(a.createdAt) || 0));

export interface Said {
  text: string;
  /** When it was first and last said; null for a container's own waiting message (now). */
  first: string | null;
  last: string | null;
}

/** What the kubelet says of a pod that isn't up: its events, then its containers' messages. */
export function saidOf(ev: Evidence, p: EvPod, reasons: readonly string[]): Said[] {
  return [
    ...podEvents(ev, p)
      .filter((e) => reasons.includes(e.reason) && still(ev, e))
      .map((e) => ({ text: e.message, first: e.firstSeen, last: e.lastSeen })),
    ...(p.containers ?? [])
      .filter((c) => c.state === 'waiting' && c.message)
      .map((c) => ({ text: c.message!, first: null, last: null })),
  ];
}

/** The change that brought this pod: a new version of its workload just before it was made. */
export function broughtBy(ev: Evidence, p: EvPod): EvMarker | null {
  const made = ms(p.createdAt);
  if (Number.isNaN(made)) return null;
  return (
    versionChanges(ev).find(
      (m) =>
        m.kind !== 'external' &&
        made >= ms(m.ts) - ROLLOUT_SLACK_MS &&
        made <= ms(m.ts) + ROLLOUT_PODS_MS,
    ) ?? null
  );
}

/** "1 of 3 pods is ready", in front of why the others aren't: for a workload that waits for them. */
export function waitingStep(ev: Evidence): Step | null {
  const w = ev.workload;
  if (!w || !w.desired || w.ready === null) return null;
  const updated = w.updated ?? w.desired;
  if (w.ready >= w.desired && updated >= w.desired) return null;
  const rolling = updated < w.desired || versionChanges(ev).some((m) => m.kind !== 'external');
  return {
    object: workloadObject(w.namespace, w.kind, w.name),
    source: 'kubernetes',
    code: rolling ? 'rollout_waits' : 'pods_not_ready',
    facts: { ready: w.ready, desired: w.desired },
    at: null,
    since: null,
    next: 'because',
  };
}

/**
 * A pod that can't start for a reason the kubelet names: the workload that waits, the reason, and
 * the change that brought it. Complete: the reason is the kubelet's own word for this pod, now.
 */
export function cannotStart(
  ev: Evidence,
  p: EvPod,
  said: Said,
  m: {
    code: string;
    facts: Match['facts'];
    step: { code: string; facts: Match['facts'] };
    headline: Match['headline'];
    complete?: boolean;
    covers?: Match['covers'];
  },
): Match {
  const change = broughtBy(ev, p);
  const waits = waitingStep(ev);
  const why: Step = {
    object: podRef(p),
    source: 'kubernetes',
    ...m.step,
    at: null,
    since: earliest(said.first, p.createdAt),
    next: change ? 'after' : null,
  };
  const explains: CheckTopic[] = change ? ['self', 'events', 'changes'] : ['self', 'events'];
  return {
    code: m.code,
    facts: m.facts,
    since: change?.ts ?? failureSince(ev, said.first, p.createdAt),
    again: again(ev, said.last ?? p.createdAt),
    chain: [...(waits ? [waits] : []), why, ...(change ? [changeStep(ev, change)] : [])],
    complete: m.complete ?? true,
    headline: m.headline,
    explains,
    ...(m.covers ? { covers: m.covers } : {}),
  };
}
