// SPDX-License-Identifier: AGPL-3.0-only
// bad_change (ADR-150 #2), the object's own form: a rollout or image change of the subject
// (Kubernetes), or a re-create, new image or Compose change (Docker, ADR-149), inside the
// window and not after the symptom, after which the new version fails: it crashes or is
// OOM-killed. The chain: the new version's failure, after the change (where it starts).
//
// - "The new version": Kubernetes pods created at or after the change, while no older pod
//   fails the same way (old pods failing too means it began before the change); on Docker the
//   container the change re-created (created within minutes of the marker).
// - A new version that can't pull its image is image_pull's, which names the change itself:
//   "can't pull X, the image it was changed to" says more than "fails since a change".
// - Its cause covers crash_exit and oom_limit on the same object: they are a step of its
//   chain, not a second cause.
// - The dependency form (slice 3, ADR-153): at the far end of an edge the walk followed
//   (`ev.via`), a version change of the dependency shortly before its calls turned slow (p95
//   ≥ 1 s) or erroring (5xx ≥ 1 %), from the edge's last hour. A dependency whose new version
//   crashes is the object form at the far end (dependency_down's when nothing is ready); a
//   slow edge with no change before it stays a "possible" dependency check (cpu_throttled may
//   explain it, slice 4).
import { edgeTrouble, shortName } from '../checks.js';
import { focusObject } from '../resolve.js';
import type { EvContainer, EvMarker, EvPod, Evidence } from '../evidence.js';
import { LAST_LINE_CODES } from '../log-lines.js';
import type { Match, Rule } from '../rules.js';
import type { Step } from '../types.js';
import { isProof, logOf, saidStep } from './last-lines.js';
import { isUnit, unitExitCode, unitRef, unitReleased, unitSymptom } from './unit.js';
import {
  changeStep,
  iso,
  containerRef,
  containerRestarts,
  lastDockerExit,
  oomKills,
  podMemoryLimit,
  podRef,
  RECREATE_SLACK_S,
  recentTermination,
  ROLLOUT_PODS_MS,
  ROLLOUT_SLACK_MS,
  terminations,
  versionChanges,
} from './common.js';

export const PULL_REASONS = new Set([
  'ImagePullBackOff',
  'ErrImagePull',
  'InvalidImageName',
  'ErrImageNeverPull',
]);

/** How the new version fails. */
export type Failure =
  | {
      kind: 'crash';
      exitCode: number;
      reason: string | null;
      object: Step['object'];
      since: string | null;
    }
  | { kind: 'oom'; limit: number | null; object: Step['object']; since: string | null }
  | { kind: 'pull'; object: Step['object']; since: string | null };

/** A Kubernetes pod's failure: pulling, OOM-killed, or exiting non-zero; null when fine. */
export function podFailure(ev: Evidence, p: EvPod): Failure | null {
  const object = podRef(p);
  const pulling =
    PULL_REASONS.has(p.failing ?? '') ||
    (p.containers ?? []).some((c) => PULL_REASONS.has(c.reason ?? ''));
  if (pulling) return { kind: 'pull', object, since: p.createdAt };
  const t = terminations(p)[0];
  if (!t || !recentTermination(ev, p, t)) return null;
  if (t.reason === 'OOMKilled')
    return { kind: 'oom', limit: podMemoryLimit(p, t.container), object, since: p.createdAt };
  if (t.exitCode !== 0)
    return { kind: 'crash', exitCode: t.exitCode, reason: t.reason, object, since: p.createdAt };
  return null;
}

/** A Docker container's failure in the window: OOM kills, or a non-zero exit. */
export function containerFailure(ev: Evidence, c: EvContainer): Failure | null {
  const object = containerRef(c);
  const since = c.createdAt ? new Date(c.createdAt * 1000).toISOString() : null;
  if ((oomKills(ev, c)?.n ?? 0) > 0 || (c.oomKilled && c.state !== 'running'))
    return { kind: 'oom', limit: c.memoryLimitBytes, object, since };
  const exit = lastDockerExit(ev, c);
  const restarted = (containerRestarts(ev, c)?.n ?? c.restartCount) > 0;
  if (exit && exit.exitCode !== 0 && (restarted || c.state !== 'running'))
    return { kind: 'crash', exitCode: exit.exitCode, reason: null, object, since };
  return null;
}

/** A crash loop goes on when it last failed this shortly before; its back-off is a minute at most. */
const LOOPING_S = 5 * 60;

/** The container this change replaced was failing right up to it: the change didn't bring it. */
function failedBefore(ev: Evidence, c: EvContainer, f: Failure): boolean {
  const last = (f.kind === 'oom' ? oomKills(ev, c) : containerRestarts(ev, c))?.before;
  return last !== undefined && last >= c.createdAt! - LOOPING_S;
}

/** The new version's failure, and what it wrote before it stopped (ADR-338), when that is proof. */
function withLastLine(ev: Evidence, failure: Step): Step[] {
  const l = logOf(ev);
  if (!l || !isProof(l) || l.code === 'env_file_missing') return [failure];
  return [
    { ...failure, next: 'because' },
    { ...saidStep(ev, l, failure.object), next: 'after' },
  ];
}

/** The failure of the version a change brought, when it fails; null otherwise. */
export function newVersionFailure(ev: Evidence, m: EvMarker): Failure | null {
  const at = Date.parse(m.ts);
  if (ev.platform === 'kubernetes') {
    const created = (p: EvPod) => (p.createdAt ? Date.parse(p.createdAt) : NaN);
    const after = ev.pods.filter(
      (p) => created(p) >= at - ROLLOUT_SLACK_MS && created(p) <= at + ROLLOUT_PODS_MS,
    );
    const before = ev.pods.filter((p) => created(p) < at - ROLLOUT_SLACK_MS);
    for (const p of after) {
      const f = podFailure(ev, p);
      if (!f) continue;
      // Old pods failing the same way: it isn't the new version's.
      if (before.some((o) => podFailure(ev, o)?.kind === f.kind)) return null;
      return f;
    }
    return null;
  }
  // Docker: the containers this change re-created.
  const target = m.target.split('/');
  for (const c of ev.containers) {
    const mine =
      m.kind === 'compose'
        ? c.composeProject === target[2] && c.host === target[1]
        : m.target === `Container/${c.host}/${c.name}`;
    if (!mine || !c.createdAt || Math.abs(c.createdAt - at / 1000) > RECREATE_SLACK_S) continue;
    const f = containerFailure(ev, c);
    if (f && failedBefore(ev, c, f)) return null;
    if (f) return f;
  }
  return null;
}

function failureStep(ev: Evidence, f: Exclude<Failure, { kind: 'pull' }>): Step {
  const kube = ev.platform === 'kubernetes';
  if (f.kind === 'oom')
    return {
      object: f.object,
      source: kube ? 'kubernetes' : 'docker',
      code: f.limit ? 'new_version_oom' : 'new_version_oom_no_limit',
      facts: f.limit ? { limitBytes: f.limit } : {},
      at: null,
      since: f.since,
      next: 'after',
    };
  return {
    object: f.object,
    source: kube ? 'kubernetes' : 'docker',
    code: kube ? 'new_version_crash' : 'new_container_crash',
    facts: kube ? { exitCode: f.exitCode, reason: f.reason ?? 'Error' } : { exitCode: f.exitCode },
    at: null,
    since: f.since,
    next: 'after',
  };
}

/**
 * The dependency form: the far end's version change shortly before the near edge turned slow
 * or erroring. Complete when the edge's last hour shows the trouble beginning after the
 * change; without that history, partial.
 */
export function slowAfterChange(ev: Evidence): Match | null {
  const via = ev.via;
  const t = via ? edgeTrouble(via.edge) : null;
  // Failed connects are dependency_down's or connection_refused's.
  if (!via || !t || t.code === 'failed') return null;
  const h = via.history;
  const start = h ? (t.code === 'slow' ? h.slowSince : h.troubleSince) : null;
  // The trouble began before the hour (or isn't current in the series): no change explains it.
  if (h && !start) return null;
  const marker = versionChanges(ev, start).find(
    (m) => !start || Date.parse(m.ts) >= Date.parse(start) - ROLLOUT_PODS_MS,
  );
  const object = focusObject(ev.focus, ev.platform);
  if (!marker || !object) return null;
  const name = via.from;
  const target = shortName(ev);
  const slow = t.code === 'slow';
  const p95Ms = Number(t.facts.p95Ms ?? 0);
  const step: Step = {
    object,
    source: 'service_map',
    code: slow
      ? h?.p95Before !== null && h?.p95Before !== undefined
        ? 'new_version_slow'
        : 'new_version_slow_now'
      : 'new_version_errors',
    facts: slow
      ? h?.p95Before !== null && h?.p95Before !== undefined
        ? { fromMs: Math.round(h.p95Before * 1000), p95Ms }
        : { p95Ms }
      : { pct: t.facts.pct ?? null },
    at: null,
    since: start,
    next: 'after',
  };
  return {
    code: 'bad_change',
    facts: {
      name,
      dependency: target,
      change: marker.kind,
      target: marker.target,
      failure: slow ? 'slow' : 'errors',
    },
    since: marker.ts,
    chain: [step, changeStep(ev, marker)],
    complete: !!start,
    headline: slow
      ? { code: 'bad_change_slow', facts: { name, target, p95Ms } }
      : { code: 'bad_change_errors', facts: { name, target, pct: t.facts.pct ?? null } },
    explains: ['dependencies'],
  };
}

/** A service's or process group's release (ADR-213): its executable replaced, then it failed. */
function unitChange(ev: Evidence): Match | null {
  const u = ev.unit;
  if (!u?.problem || !unitReleased(u)) return null;
  const name = u.name;
  const exitCode = unitExitCode(ev, u);
  const at = iso(u.releaseAt);
  return {
    code: 'bad_change',
    facts: {},
    since: at,
    chain: [
      ...withLastLine(ev, unitSymptom(ev, u, 'after')),
      {
        object: {
          ...unitRef(u),
          kind: 'change',
          ref: `${u.source === 'service' ? 'Service' : 'ProcessGroup'}/${u.host}/${name}`,
        },
        source: 'metrics',
        code: 'executable_changed',
        facts: {},
        at,
        since: null,
        next: null,
      },
    ],
    complete: true,
    headline:
      exitCode !== null
        ? { code: 'bad_change_crash', facts: { name, exitCode } }
        : { code: 'bad_change', facts: { name } },
    covers: ['crash_exit', 'oom_limit', 'dependency_down', 'cpu_throttled', ...LAST_LINE_CODES],
  };
}

export const badChange: Rule = {
  code: 'bad_change',
  platforms: ['kubernetes', 'server'],
  applies: (f) =>
    ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind),
  match(ev): Match | null {
    if (isUnit(ev.focus.kind)) return unitChange(ev);
    for (const m of versionChanges(ev)) {
      const f = newVersionFailure(ev, m);
      if (!f) continue;
      if (f.kind === 'pull') return null;
      const name = shortName(ev);
      const change = changeStep(ev, m);
      return {
        code: 'bad_change',
        facts: { name, change: m.kind, target: m.target, failure: f.kind },
        since: m.ts,
        chain: [...withLastLine(ev, failureStep(ev, f)), change],
        complete: true,
        headline:
          f.kind === 'oom' && f.limit
            ? { code: 'bad_change_oom', facts: { name, limitBytes: f.limit } }
            : f.kind === 'crash'
              ? { code: 'bad_change_crash', facts: { name, exitCode: f.exitCode } }
              : { code: 'bad_change', facts: { name } },
        covers: ['crash_exit', 'oom_limit', ...LAST_LINE_CODES],
      };
    }
    return slowAfterChange(ev);
  },
  explains: ['self', 'events', 'changes'],
};
