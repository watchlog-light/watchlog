// SPDX-License-Identifier: AGPL-3.0-only
// A queue and the reader it lost are one row (ADR-336). RabbitMQ's queue without consumers,
// Kafka's group without members and Redis's stream group whose consumer went quiet name the
// reader in one of three places:
//   - the likely cause recorded on the queue's alert: its chain goes on to the reader;
//   - the application's finding (`links`), which is all there is without an alert;
//   - the systemd services and process groups that left the broker (`lostClients`): nothing
//     says how they ended, so no sentence names them, but their own row does.
// The queue joins the reader's row only when that row is the same failure: the same recorded
// start of the cause, an OOM kill on both sides, or two beginnings within 15 minutes.
import type { CauseSummary } from '../causes/likely.js';
import type { ObjectRef, Step } from '../causes/types.js';
import type { Problem } from './problems.js';

/** The findings about something that lost its readers. */
const LOST_READERS: ReadonlySet<unknown> = new Set([
  'queue_no_consumers',
  'group_no_members',
  'stream_group_orphaned',
]);
/** The rules that alert on them. */
const LOST_READER_RULES: ReadonlySet<string> = new Set([
  'rabbitmq_queue_unconsumed',
  'kafka_group_lost',
]);

/** Two beginnings this close are one failure: a queue's alert waits 5 minutes, a kill's doesn't. */
const SAME_FAILURE_MS = 15 * 60_000;

export type Reader =
  | { kind: 'workload'; namespace: string; name: string }
  | { kind: 'compose'; project: string; name: string }
  | { kind: 'container' | 'service' | 'process'; host: string | null; name: string };

export interface LostReader {
  readers: Reader[];
  /** How the finding says the reader ended ("OOMKilled, CrashLoopBackOff"). */
  how: string | null;
  /** Where the recorded likely cause starts: its last step's code and object. */
  root: string | null;
}

/** An application's finding, as far as this needs it. */
export interface LostFinding {
  code: string;
  facts: Record<string, unknown>;
  links?: { kind: string; id: string; name: string }[];
  lostClients?: { kind: 'service' | 'process'; host: string; name: string }[];
}

/** An object as a merge key: a pod by its workload, so two pods of one workload are one. */
export function objectKey(o: ObjectRef): string {
  if (o.kind === 'pod' && o.workload) return `pod:${o.ref.split('/')[0]}/${o.workload}`;
  return `${o.kind}:${o.ref}`;
}

const rootOf = (chain: Step[] | undefined): string | null => {
  const last = chain?.at(-1);
  return last ? `${last.code}|${objectKey(last.object)}` : null;
};

/** `host/name`, or a name alone. */
function hosted(ref: string): { host: string | null; name: string } {
  const i = ref.indexOf('/');
  return i < 0 ? { host: null, name: ref } : { host: ref.slice(0, i), name: ref.slice(i + 1) };
}

function readerOf(o: Pick<ObjectRef, 'kind' | 'ref' | 'workload'>): Reader | null {
  const parts = o.ref.split('/');
  if (o.kind === 'pod' && o.workload)
    return { kind: 'workload', namespace: parts[0]!, name: o.workload };
  if (o.kind === 'workload' && parts.length > 1)
    return { kind: 'workload', namespace: parts[0]!, name: parts.at(-1)! };
  if (o.kind === 'compose_service' && parts.length > 1)
    return { kind: 'compose', project: parts[0]!, name: parts.slice(1).join('/') };
  if (o.kind === 'container') return { kind: 'container', ...hosted(o.ref) };
  return null;
}

const likelyLoss = (c: CauseSummary | undefined): boolean =>
  c?.state === 'likely' && LOST_READERS.has(c.likely?.facts.finding);

/** The readers a problem says are gone; null when it isn't about lost readers or names none. */
export function lostReader(
  p: { ruleKey: string | null; recorded?: CauseSummary; facts: Record<string, unknown> },
  finding: LostFinding | null | undefined,
): LostReader | null {
  const byCause = likelyLoss(p.recorded);
  const byFinding =
    !!finding &&
    LOST_READERS.has(finding.code) &&
    (p.facts.finding === finding.code || LOST_READER_RULES.has(p.ruleKey ?? ''));
  const chain = byCause ? p.recorded!.chain : undefined;
  const readers = [
    ...(chain ?? []).slice(1).map((s) => readerOf(s.object)),
    // The first link only: the one the finding's sentence names, the closest in time.
    ...(byFinding ? (finding.links ?? []).slice(0, 1) : []).map((l) =>
      l.kind === 'workload' || l.kind === 'container'
        ? readerOf({ kind: l.kind, ref: l.id })
        : null,
    ),
    ...(byFinding ? (finding.lostClients ?? []) : []),
  ].filter((r): r is Reader => r !== null);
  if (!readers.length) return null;
  const how = byFinding ? finding.facts.how : p.recorded?.likely?.facts.how;
  return { readers, how: typeof how === 'string' ? how : null, root: rootOf(chain) };
}

/** Whether a problem is about this reader itself. */
function isAbout(p: Problem, r: Reader): boolean {
  const l = p.labels;
  if (l.service || l.monitor_id || l.job || l.certificate !== undefined) return false;
  const host = l.node ?? l.host;
  switch (r.kind) {
    case 'workload':
      return l.namespace === r.namespace && l.workload === r.name;
    case 'compose':
      return l.compose_project === r.project && l.compose_service === r.name;
    case 'container':
      return l.container === r.name && (!r.host || r.host === host);
    case 'service':
    case 'process': {
      const kind = r.kind === 'service' ? 'Service' : 'ProcessGroup';
      const name =
        (l.workload_kind === kind ? l.workload : undefined) ??
        // A process group inside a unit carries both: it is about the group.
        (r.kind === 'process' ? l.group : l.group ? undefined : l.unit);
      return name === r.name && host === r.host;
    }
  }
}

/** How far apart they began; null when a beginning isn't known. */
const apart = (a: Problem, b: Problem): number | null =>
  a.since && b.since ? Math.abs(Date.parse(a.since) - Date.parse(b.since)) : null;

/** The open problem of the reader this queue lost in the same failure, the closest in time. */
export function readerProblem(queue: Problem, items: Problem[]): Problem | null {
  const lost = queue.joins?.lost;
  if (!lost) return null;
  const same = items.filter((p) => {
    if (p === queue || p.class !== 'broken' || p.joins?.lost) return false;
    if ((p.clusterId ?? '') !== (queue.clusterId ?? '')) return false;
    if (!lost.readers.some((r) => isAbout(p, r))) return false;
    if (lost.root && p.recorded?.state === 'likely' && rootOf(p.recorded.chain) === lost.root)
      return true;
    if (p.type === 'oom' && lost.how?.includes('OOMKilled')) return true;
    const gap = apart(queue, p);
    return gap !== null && gap <= SAME_FAILURE_MS;
  });
  return (
    same.sort((a, b) => (apart(queue, a) ?? Infinity) - (apart(queue, b) ?? Infinity) || 0)[0] ??
    null
  );
}
