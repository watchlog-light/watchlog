// SPDX-License-Identifier: AGPL-3.0-only
// Where a problem's cause starts, on Vitals' map (1.14.0): the object of the last step of its
// probable cause's chain (the card's second chip, the Probable cause panel's "where it
// starts"), as the thing the map draws for it. Nothing new is decided here: a pod is drawn as
// its workload (the object says which, ADR-286), a change as what it changed
// (Deployment/shop/api → the workload shop/api, Service/host/name → that service), a CronJob as
// its job, an application, node or server as itself. A server's step names a service on its host
// without saying whether it is a service, a process group or a container: the map points at it
// only when it names it, never with a mark of its own. Anything else (a connection, an alert, a
// pod whose workload the answer doesn't name) gives null, and the map draws no line: less,
// never a guess.
import type { OverviewProblem } from '@watchlog/api-types';
import type { RowKey, Subject } from '@/lib/all-clusters-board';
import { problemGroup } from '@/lib/problems';

type Step = NonNullable<OverviewProblem['causeChain']>[number];
type ChainObject = Step['object'] & { workload?: string };

/** The thing where a cause starts: the category it is drawn in and how to know its subject. */
export interface CauseStart {
  row: RowKey;
  /** The subject's kind; the first is the mark's link. */
  kinds: Subject['kind'][];
  name: string;
  /** A workload's namespace; a server's service, process group or container: its host. */
  namespace: string | null;
  /** An application: its id. */
  id: string | null;
  /** A workload's kind: Deployment, StatefulSet… */
  type: string | null;
  /** The chain's last step: its icon. */
  step: Step;
  /** The map may draw a mark for it when it names nothing there (it knows the kind for sure). */
  markable: boolean;
}

type Drawn = Omit<CauseStart, 'step'>;
const base = { namespace: null, id: null, type: null, markable: true };

const WORKLOADS: RowKey = 'workloads';

/** A Kubernetes workload; a CronJob is drawn with the jobs, by `ns/name`. */
function workload(namespace: string, kind: string, name: string): Drawn {
  if (kind === 'CronJob')
    return { ...base, row: 'jobs', kinds: ['job'], name: `${namespace}/${name}` };
  return { ...base, row: WORKLOADS, kinds: ['workload'], name, namespace, type: kind };
}

/** A change marker's target as the thing it changed; null when the map has no circle for it. */
function changed(ref: string): Drawn | null {
  const [kind, where, ...rest] = ref.split('/');
  const name = rest.join('/');
  if (!kind || !where || !name) return null;
  const on = (k: Subject['kind']): Drawn => ({
    ...base,
    row: WORKLOADS,
    kinds: [k],
    name,
    namespace: where,
  });
  if (kind === 'Service') return on('unit');
  if (kind === 'ProcessGroup') return on('group');
  if (kind === 'Container') return on('container');
  if (kind === 'Node') return null;
  return workload(where, kind, name);
}

function drawn(o: ChainObject): Drawn | null {
  const parts = o.ref.split('/');
  switch (o.kind) {
    case 'pod':
      return o.workload
        ? { ...base, row: WORKLOADS, kinds: ['workload'], name: o.workload, namespace: parts[0]! }
        : null;
    case 'workload':
      return parts.length >= 3 ? workload(parts[0]!, parts[1]!, parts.slice(2).join('/')) : null;
    case 'container':
      return parts.length >= 2
        ? {
            ...base,
            row: WORKLOADS,
            kinds: ['container'],
            name: parts.slice(1).join('/'),
            namespace: parts[0]!,
          }
        : null;
    case 'application':
      return { ...base, row: 'applications', kinds: ['application'], name: o.name, id: o.ref };
    case 'node':
      return { ...base, row: 'hosts', kinds: ['node'], name: o.ref };
    case 'host':
      // The server itself, or one of its services by name (its kind unknown).
      return o.name === o.ref
        ? { ...base, row: 'hosts', kinds: ['server'], name: o.ref }
        : {
            ...base,
            row: WORKLOADS,
            kinds: ['unit', 'group', 'container'],
            name: o.name,
            namespace: o.ref,
            markable: false,
          };
    case 'change':
      return changed(o.ref);
    default:
      return null;
  }
}

/** Where the problem's probable cause starts, as the map draws it; null for none. */
export function causeStart(
  p: Pick<OverviewProblem, 'causeState' | 'likelyCause' | 'causeChain'>,
): CauseStart | null {
  if (problemGroup(p) !== 'likely') return null;
  const step = p.causeChain?.at(-1);
  if (!step) return null;
  const at = drawn(step.object);
  return at ? { ...at, step } : null;
}

/** The subject is the thing where the cause starts. */
export function isStart(s: Subject, c: CauseStart): boolean {
  if (!c.kinds.includes(s.kind)) return false;
  switch (s.kind) {
    case 'application':
      return !!c.id && s.id === c.id;
    case 'node':
    case 'server':
    case 'job':
      // A job is named `ns/name`; its namespace isn't always given.
      return s.name === c.name;
    default:
      return s.name === c.name && (s.namespace ?? null) === c.namespace;
  }
}

/** The subject the map links "where it starts" to, in its cluster. */
export function startSubject(c: CauseStart, cluster: Subject['cluster']): Subject {
  return {
    kind: c.kinds[0]!,
    name: c.name,
    namespace: c.namespace,
    id: c.id,
    type: c.type,
    cluster,
  };
}
