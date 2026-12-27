// SPDX-License-Identifier: AGPL-3.0-only
// What the machine under it has run out of or waits for (ADR-339): eight rules over
// Evidence.limits (GET …/machine-limits).
//
// Five may be likely, each only with a second fact that ties the machine to this failure:
//   inodes_full        its last line says the disk has no room, while a disk has no inode left;
//   disk_read_only     its last line says it can't write, to a disk that turned read-only;
//   conntrack_full     its last line says a connection never got an answer, while the server's
//                      connection table is full;
//   accept_queue_full  its checks or the calls to it fail, while the kernel drops connections it
//                      doesn't accept, and nothing it calls or its CPU limit holds it up;
//   clock_wrong        its last line says a certificate has expired (or isn't valid yet), which
//                      WatchLog knows is valid, while the machine's clock is off that way.
// Three are leads and never more: many things share a slow disk or a machine short of memory,
// and a process near its limit of open files isn't at it.
//
// conntrack_full has no Kubernetes form: a pod sees its own namespace's table, not the node's.
import { shortName, edgeTrouble } from '../checks.js';
import type { EvLog, Evidence } from '../evidence.js';
import type { Limit, MachineLimit } from '../limits.js';
import { focusObject, nodeObject } from '../resolve.js';
import type { Match, Rule } from '../rules.js';
import type { RuleCode } from '../catalog.js';
import type { Facts, Step } from '../types.js';
import { failure, isProof, logOf, saidStep } from './last-lines.js';
import { surge, callsWell, atItsLimit, slowness } from './load.js';
import { livenessKilled, readinessFailing } from './probes.js';
import { isUnit } from './unit.js';

/** No inode left, or so few that what needs several gets none. */
export const INODES_FULL = 0.99;
/** The kernel drops new connections at the table's end; a scrape sees it a little before. */
export const TABLE_FULL = 0.99;
const COUNTS = new Set(['restarts', 'restarts_backoff', 'restarts_policy']);

const applies: Rule['applies'] = (f) =>
  ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind);

const having = (ev: Evidence, limit: Limit) => (ev.limits ?? []).filter((l) => l.limit === limit);
const pctOf = (l: MachineLimit) => Math.min(100, Math.floor(l.value * 100));
const under = (path: string, mount: string) =>
  mount === '/' || path === mount || path.startsWith(`${mount}/`);

/** The step for what the machine lacks. */
function step(ev: Evidence, l: MachineLimit, code: string, facts: Facts): Step {
  const own = !!l.object || !l.machine;
  return {
    object: own ? focusObject(ev.focus, ev.platform)! : nodeObject(l.machine!, ev.platform),
    source: 'metrics',
    code,
    facts: own ? facts : { host: l.machine, ...facts },
    at: null,
    since: l.since,
    next: null,
  };
}

/** The failure, what its log said, and the machine's step: three steps at most. */
function chainOf(before: Step[], last: Step): Step[] {
  const room = before.length > 2 ? before.filter((s) => !COUNTS.has(s.code)) : before;
  return [
    ...room.slice(-2).map((s) => ({ ...s, next: 'because' as const })),
    { ...last, next: null },
  ];
}

/** It failed, and its last line says one of these: the chain so far. */
function said(
  ev: Evidence,
  is: (l: EvLog) => boolean,
): { l: EvLog; f: NonNullable<ReturnType<typeof failure>>; steps: Step[] } | null {
  const l = logOf(ev);
  if (!l || !is(l)) return null;
  const f = failure(ev);
  return f ? { l, f, steps: [...f.chain, saidStep(ev, l, f.chain.at(-1)!.object)] } : null;
}

/** Where containers and pods keep what they write themselves. */
const STORES = ['/var/lib/docker', '/var/lib/containerd', '/var/lib/kubelet', '/var/lib/rancher'];
/** A scrape sees the disk a little later than the program does. */
const SEEN_MS = 2 * 60_000;

/**
 * The disk it wrote to, and whether that is sure. A service names its path as the server has it. A
 * container's or a pod's path is its own, so there the disk is sure when it holds what containers
 * write, or when it is the only one and it broke within the hour with the failures after it: one
 * that had failed before, or a disk that has been so for days, may have nothing to do with it.
 */
function diskOf(
  ev: Evidence,
  l: EvLog,
  disks: MachineLimit[],
  failedSince: string | null,
): { d: MachineLimit; sure: boolean } | null {
  const { path } = l.facts;
  const byLength = [...disks].sort((a, b) => (b.at?.length ?? 0) - (a.at?.length ?? 0));
  if (isUnit(ev.focus.kind) && path) {
    const d = byLength.find((x) => x.at && under(path, x.at));
    return d ? { d, sure: true } : null;
  }
  const holds = byLength.find((x) => x.at === '/' || STORES.some((s) => x.at && under(s, x.at)));
  if (holds) return { d: holds, sure: true };
  const d = byLength[0];
  if (!d) return null;
  const sure =
    disks.length === 1 &&
    !!d.since &&
    !!failedSince &&
    Date.parse(failedSince) >= Date.parse(d.since) - SEEN_MS;
  return { d, sure };
}

export const inodesFull: Rule = {
  code: 'inodes_full',
  platforms: ['kubernetes', 'server'],
  applies,
  match(ev: Evidence): Match | null {
    const s = said(ev, (l) => l.code === 'no_space');
    if (!s) return null;
    const claim = having(ev, 'volume_inodes').find((l) => l.value >= INODES_FULL);
    const disk = diskOf(
      ev,
      s.l,
      having(ev, 'inodes').filter((l) => l.value >= INODES_FULL),
      s.f.since,
    );
    const l = claim ?? disk?.d;
    if (!l) return null;
    const complete = (!!claim || !!disk?.sure) && isProof(s.l);
    const name = shortName(ev);
    const facts: Facts = claim
      ? { claim: claim.object!.name, pct: pctOf(l) }
      : { mount: l.at, pct: pctOf(l) };
    const code = claim ? 'inodes_full_claim' : 'inodes_full';
    return {
      code: 'inodes_full',
      facts: { name, ...facts },
      since: s.f.since,
      ...(s.f.again !== undefined ? { again: s.f.again } : {}),
      chain: chainOf(s.steps, step(ev, l, code, facts)),
      complete,
      headline: { code, facts: { name, host: l.machine, ...facts } },
      covers: complete ? ['crash_exit', 'signal_crash', 'job_failed', 'readiness_failing'] : [],
    };
  },
  explains: ['self', 'host'],
};

export const diskReadOnly: Rule = {
  code: 'disk_read_only',
  platforms: ['kubernetes', 'server'],
  applies,
  match(ev: Evidence): Match | null {
    const s = said(
      ev,
      (l) => l.code === 'io_error' || (l.code === 'permission_denied' && !!l.facts.readOnly),
    );
    const disk = s ? diskOf(ev, s.l, having(ev, 'read_only'), s.f.since) : null;
    if (!s || !disk) return null;
    const l = disk.d;
    // A container may have a read-only root of its own: only a disk that turned read-only
    // within the hour, not one that has been so for days, tells the two apart.
    const turned = l.value >= 1;
    const tied = disk.sure && (turned || (isUnit(ev.focus.kind) && !!s.l.facts.path));
    // It failed before the disk did.
    const later =
      !!l.since && !!s.l.endedAt && Date.parse(l.since) > Date.parse(s.l.endedAt) + SEEN_MS;
    const complete = tied && !later && isProof(s.l);
    const name = shortName(ev);
    const facts: Facts = { mount: l.at };
    return {
      code: 'disk_read_only',
      facts: { name, ...facts },
      since: s.f.since,
      ...(s.f.again !== undefined ? { again: s.f.again } : {}),
      chain: chainOf(s.steps, step(ev, l, 'disk_read_only', facts)),
      complete,
      headline: { code: 'disk_read_only', facts: { name, host: l.machine, ...facts } },
      covers: complete
        ? ['permission_denied', 'crash_exit', 'signal_crash', 'job_failed', 'readiness_failing']
        : [],
    };
  },
  explains: ['self', 'host'],
};

export const conntrackFull: Rule = {
  code: 'conntrack_full',
  platforms: ['server'],
  applies,
  match(ev: Evidence): Match | null {
    const full = having(ev, 'conntrack').find((l) => l.value >= TABLE_FULL);
    if (!full) return null;
    const s = said(ev, (l) => l.code === 'connect_timeout');
    const calls = ev.map.outgoing.find((e) => edgeTrouble(e)?.code === 'failed');
    const failed = ev.unit?.connections.some((c) => c.failed > 0);
    if (!s && !calls && !failed) return null;
    const complete = !!s && isProof(s.l);
    const name = shortName(ev);
    const facts: Facts = { pct: pctOf(full) };
    return {
      code: 'conntrack_full',
      facts: { name, ...facts },
      since: s ? s.f.since : full.since,
      ...(s?.f.again !== undefined ? { again: s.f.again } : {}),
      chain: chainOf(s?.steps ?? [], step(ev, full, 'conntrack_full', facts)),
      complete,
      headline: { code: 'conntrack_full', facts: { name, host: full.machine, ...facts } },
      covers: complete ? ['connect_timeout', 'crash_exit', 'signal_crash', 'job_failed'] : [],
    };
  },
  explains: ['dependencies', 'host'],
};

/** What shows that it doesn't answer: a check of it, the call the walk came by, or its callers'. */
function unanswered(ev: Evidence): { steps: Step[]; since: string | null; again?: string } | null {
  const probe = livenessKilled.match(ev) ?? readinessFailing.match(ev);
  const timedOut = probe?.chain.find((x) => x.code === 'probe_timeout');
  if (probe && timedOut)
    return {
      steps: [timedOut],
      since: probe.since,
      ...(probe.again ? { again: probe.again } : {}),
    };
  if (ev.via && edgeTrouble(ev.via.edge))
    return { steps: [], since: ev.via.history?.troubleSince ?? ev.via.history?.slowSince ?? null };
  const called = ev.map.incoming.some((e) =>
    ['failed', 'slow'].includes(edgeTrouble(e)?.code ?? ''),
  );
  return called ? { steps: [], since: null } : null;
}

export const acceptQueueFull: Rule = {
  code: 'accept_queue_full',
  platforms: ['kubernetes', 'server'],
  applies,
  match(ev: Evidence): Match | null {
    // A container's kernel counts what was dropped for it; on a server the count is the whole
    // server's, and the waiting line of its own listener says it is this one.
    const own = having(ev, 'not_accepted_container')[0];
    const line = having(ev, 'waiting').sort((a, b) => b.value - a.value)[0];
    const l = own ?? (line && having(ev, 'not_accepted').length ? line : undefined);
    const symptom = l ? unanswered(ev) : null;
    if (!l || !symptom) return null;
    const name = shortName(ev);
    const code = own ? 'accept_queue_full' : 'accept_queue_full_port';
    const facts: Facts = own ? { n: Math.round(own.value) } : { port: line!.port };
    const complete = callsWell(ev) && !atItsLimit(ev) && !surge(ev);
    return {
      code: 'accept_queue_full',
      facts: { name, ...facts },
      since: symptom.since ?? l.since,
      ...(symptom.again ? { again: symptom.again } : {}),
      chain: chainOf(symptom.steps, step(ev, l, code, facts)),
      complete,
      headline: { code: 'accept_queue_full', facts: { name } },
      covers: complete ? ['readiness_failing', 'liveness_killed'] : [],
      ...(ev.via ? { explains: ['dependencies' as const] } : {}),
    };
  },
  explains: ['self'],
};

export const clockWrong: Rule = {
  code: 'clock_wrong',
  platforms: ['kubernetes', 'server'],
  applies,
  match(ev: Evidence): Match | null {
    const s = said(
      ev,
      (l) => l.code === 'tls_error' && (l.facts.why === 'expired' || l.facts.why === 'early'),
    );
    if (!s) return null;
    const clock = having(ev, 'clock').find((l) =>
      s.l.facts.why === 'expired' ? l.value > 0 : l.value < 0,
    );
    if (!clock) return null;
    const { host, port, why } = s.l.facts;
    const at = Date.parse(s.l.endedAt ?? new Date(ev.now).toISOString());
    // The certificate it was given is valid now, and by the machine's clock it isn't.
    const valid = (ev.certificates ?? []).some(
      (c) =>
        !!host &&
        c.names.includes(host) &&
        (port === undefined || c.endpoints.some((e) => e.port === port)) &&
        c.notAfter * 1000 > at &&
        (why === 'early' || c.notAfter * 1000 < at + clock.value * 1000),
    );
    const complete = valid && isProof(s.l);
    const name = shortName(ev);
    const facts: Facts = { seconds: Math.abs(clock.value) };
    const code = clock.value > 0 ? 'clock_ahead' : 'clock_behind';
    return {
      code: 'clock_wrong',
      facts: { name, ...facts },
      since: s.f.since,
      ...(s.f.again !== undefined ? { again: s.f.again } : {}),
      chain: chainOf(s.steps, step(ev, clock, code, facts)),
      complete,
      headline: { code, facts: { name, host: clock.machine, ...facts } },
      covers: complete ? ['tls_error', 'crash_exit', 'signal_crash', 'job_failed'] : [],
    };
  },
  explains: ['self', 'host'],
};

/** It answers slowly or not at all, without having ended: what the three leads may explain. */
function laggard(ev: Evidence): { steps: Step[]; since: string | null } | null {
  const u = unanswered(ev);
  if (u) return u;
  const s = ev.traffic?.slowSince ? slowness(ev) : null;
  return s ? { steps: [s.step], since: s.since } : null;
}

function lead(
  code: RuleCode,
  find: (ev: Evidence) => { l: MachineLimit; facts: Facts } | null,
): Rule {
  return {
    code,
    platforms: ['kubernetes', 'server'],
    applies,
    match(ev: Evidence): Match | null {
      const symptom = laggard(ev);
      const x = symptom ? find(ev) : null;
      if (!symptom || !x) return null;
      return {
        code,
        facts: { name: shortName(ev), ...x.facts },
        since: x.l.since,
        chain: chainOf(symptom.steps, step(ev, x.l, code, x.facts)),
        complete: false,
        headline: { code, facts: { name: shortName(ev), host: x.l.machine, ...x.facts } },
      };
    },
    explains: ['host'],
  };
}

/** Requests wait for the disk, and programs wait with them. */
export const diskSlow = lead('disk_slow', (ev) => {
  const l = having(ev, 'disk_wait')[0];
  const stalled = l && having(ev, 'io_stall').some((x) => x.machine === l.machine);
  return stalled ? { l, facts: { dev: l.at, ms: Math.round(l.value) } } : null;
});

export const memoryThrash = lead('memory_thrash', (ev) => {
  const l = having(ev, 'memory_stall')[0];
  return l ? { l, facts: { pct: pctOf(l) } } : null;
});

export const fdLimitNear = lead('fd_limit_near', (ev) => {
  const l = [...having(ev, 'open_files'), ...having(ev, 'open_files_group')].sort(
    (a, b) => b.value - a.value,
  )[0];
  return l ? { l, facts: { pct: pctOf(l) } } : null;
});

export const MACHINE_RULES: readonly Rule[] = [
  inodesFull,
  diskReadOnly,
  conntrackFull,
  acceptQueueFull,
  clockWrong,
  diskSlow,
  fdLimitNear,
  memoryThrash,
];
