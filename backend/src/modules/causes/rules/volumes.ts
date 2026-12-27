// SPDX-License-Identifier: AGPL-3.0-only
// volume_pending, volume_mount and volume_full (ADR-337): the disk it asks for doesn't exist yet,
// can't be mounted, or has no room left.
//
// volume_pending is Kubernetes' alone (a server has no claims). volume_mount on a server is a
// mount unit that failed: the services that need it never start, and systemd calls them
// inactive, not failed, so the mount is what WatchLog shows. A container's missing bind mount
// fails on the operator's terminal and never reaches the agent.
//
// volume_full is likely only where the full disk is the failing object's own: a claim its pod
// mounts, or the kubelet's eviction for the pod's own storage limit. A server's full disk may
// have nothing to do with a service that fails on it: a lead (its log line decides, slice 2).
import { shortName } from '../checks.js';
import type { EvClaim, EvPod, Evidence } from '../evidence.js';
import { nodeObject } from '../resolve.js';
import type { Match, Rule } from '../rules.js';
import type { Facts, Sentence, Step } from '../types.js';
import {
  again,
  containerRef,
  containerRestarts,
  earliest,
  failureSince,
  iso,
  podEvents,
  podRef,
  podRestarts,
} from './common.js';
import { missingRef } from './config-missing.js';
import { cannotStart, podsDown, saidOf, still } from './starting.js';
import { CRASH_RULES, isProof, logOf } from './last-lines.js';
import { isUnit, unitFailedAt, unitRef, unitSince } from './unit.js';

const MAX_SAID = 160;

/** Why a claim isn't bound: its own events, in the provisioner's words. */
export function claimTrouble(c: EvClaim): Sentence {
  for (const e of c.events) {
    const cls = /storageclass\S* "([^"]+)" not found/.exec(e.message);
    if (cls) return { code: 'claim_no_class', facts: { claim: c.name, storageClass: cls[1]! } };
    if (
      /no persistent volumes available for this claim and no storage class is set/.test(e.message)
    )
      return { code: 'claim_no_volume', facts: { claim: c.name } };
    if (e.reason === 'ProvisioningFailed')
      return {
        code: 'claim_failed',
        facts: { claim: c.name, said: e.message.split('\n')[0]!.slice(0, MAX_SAID) },
      };
  }
  return { code: 'claim_pending', facts: { claim: c.name } };
}

export const volumePending: Rule = {
  code: 'volume_pending',
  platforms: ['kubernetes'],
  applies: (f) => f.kind === 'pod' || f.kind === 'workload',
  match(ev: Evidence): Match | null {
    const name = shortName(ev);
    for (const p of ev.pods) {
      if (p.phase !== 'Pending' || p.node) continue;
      const e = podEvents(ev, p).find((x) => x.reason === 'FailedScheduling' && still(ev, x));
      if (!e) continue;
      const gone = /persistentvolumeclaim "([^"]+)" not found/.exec(e.message);
      const unbound = /unbound immediate PersistentVolumeClaims/.test(e.message);
      if (!gone && !unbound) continue;
      const claim = (ev.claims ?? []).find((c) => c.phase === 'Pending');
      const m: Sentence = gone
        ? { code: 'claim_missing', facts: { claim: gone[1]! } }
        : claim
          ? claimTrouble(claim)
          : { code: 'claim_unbound', facts: {} };
      const facts: Facts = { name, ...m.facts };
      return cannotStart(
        ev,
        p,
        { text: e.message, first: e.firstSeen, last: e.lastSeen },
        {
          code: 'volume_pending',
          facts,
          step: m,
          headline: { code: m.code, facts },
          // A claim that only waits may be about to be bound: the reason isn't known.
          complete: m.code !== 'claim_pending' && m.code !== 'claim_unbound',
          covers: ['unschedulable'],
        },
      );
    }
    return null;
  },
  explains: ['self', 'events'],
};

/** What the kubelet says of a volume it couldn't mount; null for a missing Secret or ConfigMap. */
export function mountTrouble(text: string): Sentence | null {
  if (missingRef(text)) return null;
  const taken = /for volume "([^"]+)"\s+Volume is already used by pod\(s\) (.+)$/.exec(text);
  if (taken)
    return {
      code: 'volume_attached',
      facts: { volume: taken[1]!, pods: taken[2]!.trim().slice(0, MAX_SAID) },
    };
  const m = /(?:MountVolume\.\w+|AttachVolume\.\w+) failed for volume "([^"]+)"\s*:\s*(.+)$/s.exec(
    text,
  );
  if (!m) return null;
  const lines = m[2]!.split('\n').map((l) => l.trim());
  // mount(8)'s own last line says it; before it come the command and its arguments.
  const said =
    [...lines].reverse().find((l) => /^(mount|Output: mount)[.\w]*:/.test(l)) ??
    lines.find((l) => !!l) ??
    '';
  return {
    code: 'volume_not_mounted',
    facts: {
      volume: m[1]!,
      // Where the kubelet keeps it says nothing to a reader.
      said: said
        .replace(/^Output: /, '')
        .replace(/ on \/var\/lib\/kubelet\/\S+/, '')
        .slice(0, MAX_SAID),
    },
  };
}

function mountUnit(ev: Evidence): Match | null {
  const u = ev.unit;
  const f = u?.problem ? u.failure : null;
  if (!u || f?.what !== 'mount' || !f.name) return null;
  const facts = { name: u.name, path: f.name };
  return {
    code: 'volume_mount',
    facts,
    since: unitSince(ev, u),
    chain: [
      {
        object: unitRef(u),
        source: 'metrics',
        code: 'mount_failed',
        facts: { path: f.name },
        at: null,
        since: iso(unitFailedAt(u)),
        next: null,
      },
    ],
    complete: true,
    headline: { code: 'mount_failed', facts },
  };
}

export const volumeMount: Rule = {
  code: 'volume_mount',
  platforms: ['kubernetes', 'server'],
  applies: (f) => f.kind === 'pod' || f.kind === 'workload' || isUnit(f.kind),
  match(ev: Evidence): Match | null {
    if (ev.platform === 'server') return mountUnit(ev);
    const name = shortName(ev);
    for (const p of podsDown(ev)) {
      for (const said of saidOf(ev, p, ['FailedMount', 'FailedAttachVolume'])) {
        const m = mountTrouble(said.text);
        if (!m) continue;
        const facts: Facts = { name, ...m.facts };
        return cannotStart(ev, p, said, {
          code: 'volume_mount',
          facts,
          step: m,
          headline: { code: m.code, facts },
        });
      }
    }
    return null;
  },
  explains: ['self', 'events'],
};

/** A claim is full from this share; some filesystems keep 5 % for root, so 95 % may be too. */
export const CLAIM_FULL = 0.98;
const CLAIM_NEARLY = 0.95;
const EVICTED_OWN =
  /(?:Pod ephemeral local storage usage exceeds the total limit of containers|Container \S+ exceeded its local ephemeral storage limit) "?([\w.]+?)"?\.?(?:\s|$)|Usage of EmptyDir volume "([^"]+)" exceeds the limit "([^"]+)"/;

/** The pod wrote more than its own limit and was evicted for it. */
function evicted(ev: Evidence, p: EvPod): Match | null {
  const e = podEvents(ev, p).find((x) => x.reason === 'Evicted' && EVICTED_OWN.test(x.message));
  const text = e?.message ?? (p.phase === 'Failed' ? (p.message ?? '') : '');
  const m = EVICTED_OWN.exec(text);
  if (!m) return null;
  const limit = (m[1] ?? m[3])!.replace(/\.$/, '');
  const facts: Facts = { name: shortName(ev), limit };
  return {
    code: 'volume_full',
    facts,
    since: failureSince(ev, e?.firstSeen ?? p.createdAt),
    again: again(ev, e?.lastSeen ?? p.createdAt),
    chain: [
      {
        object: podRef(p),
        source: 'kubernetes',
        code: 'evicted_storage',
        facts: { limit },
        at: e?.lastSeen ?? null,
        since: null,
        next: null,
      },
    ],
    complete: true,
    headline: { code: 'evicted_storage', facts },
    covers: ['crash_exit', 'job_failed', 'node_or_host'],
  };
}

/** The program's last line was that no space is left. */
const saysFull = (ev: Evidence) => {
  const l = logOf(ev);
  return l?.code === 'no_space' && isProof(l);
};

function kubeFull(ev: Evidence): Match | null {
  for (const p of ev.pods) {
    const m = evicted(ev, p);
    if (m) return m;
  }
  const full = (ev.claims ?? []).find((c) => (c.used ?? 0) >= CLAIM_NEARLY);
  if (!full) return null;
  // It fails: it restarts, waits to be started again, or isn't ready.
  const p = ev.pods.find(
    (x) => x.failing || (podRestarts(ev, x)?.n ?? 0) > 0 || (!x.ready && x.phase === 'Running'),
  );
  if (!p) return null;
  const pct = Math.floor((full.used ?? 0) * 100);
  // Its last line says so too (ADR-338): then nearly full was full for what it wrote.
  const proven = (full.used ?? 0) >= CLAIM_FULL || saysFull(ev);
  const facts: Facts = { name: shortName(ev), claim: full.name, pct };
  const restarts = podRestarts(ev, p);
  const steps: Step[] = [
    ...(restarts?.n
      ? [
          {
            object: podRef(p),
            source: 'kubernetes' as const,
            code: 'restarts',
            facts: { n: restarts.n },
            at: iso(restarts.last),
            since: null,
            next: 'because' as const,
          },
        ]
      : []),
    {
      object: podRef(p),
      source: 'metrics',
      code: 'claim_full',
      facts: { claim: full.name, pct },
      at: null,
      since: iso(full.fullSince),
      next: null,
    },
  ];
  return {
    code: 'volume_full',
    facts,
    since: iso(full.fullSince) ?? failureSince(ev, iso(restarts?.first)),
    chain: steps,
    complete: proven,
    headline: { code: 'volume_full', facts },
    ...(proven ? { covers: ['crash_exit', 'liveness_killed', 'readiness_failing'] } : {}),
  };
}

/** A server's disk this full leaves a service nothing to write to. */
const DISK_FULL = 0.98;

function serverFull(ev: Evidence): Match | null {
  const h = ev.hosts.find((x) => (x.diskUtilization ?? 0) >= DISK_FULL);
  if (!h) return null;
  const c = ev.containers.find(
    (x) =>
      x.host === h.name &&
      ((containerRestarts(ev, x)?.n ?? 0) > 0 ||
        x.restarting ||
        (x.state !== 'running' && x.exitCode !== 0)),
  );
  const u = ev.unit?.problem && ev.unit.problem.kind !== 'gone' ? ev.unit : null;
  if (!c && !u) return null;
  const pct = Math.floor((h.diskUtilization ?? 0) * 100);
  const facts: Facts = { name: shortName(ev), host: h.name, pct };
  const said = saysFull(ev);
  return {
    code: 'volume_full',
    facts,
    since: null,
    chain: [
      {
        object: c ? containerRef(c) : unitRef(u!),
        source: c ? 'docker' : 'metrics',
        code: 'on_host',
        facts: { host: h.name, state: c?.state ?? u!.problem!.kind },
        at: null,
        since: earliest(u ? iso(unitFailedAt(u)) : null),
        next: 'because',
      },
      {
        object: nodeObject(h.name, 'server'),
        source: 'metrics',
        code: 'host_disk',
        facts: { host: h.name, pct },
        at: null,
        since: null,
        next: null,
      },
    ],
    // A full disk beside a failing service is a lead; its own last line makes it the cause.
    complete: said,
    headline: { code: said ? 'volume_full_host' : 'node_or_host_host_disk', facts },
    covers: said ? ['node_or_host', ...CRASH_RULES] : ['node_or_host'],
    explains: ['host'],
  };
}

export const volumeFull: Rule = {
  code: 'volume_full',
  platforms: ['kubernetes', 'server'],
  applies: (f) =>
    ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind),
  match: (ev) => (ev.platform === 'server' ? serverFull(ev) : kubeFull(ev)),
  explains: ['self', 'events'],
};
