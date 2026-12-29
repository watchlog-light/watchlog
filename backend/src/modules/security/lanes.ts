// SPDX-License-Identifier: AGPL-3.0-only
// The lanes of the Security page (SPEC §4.20): every way in that is worth a look, what stands
// there and whether it is open. A lane is a port of the servers or nodes, equal ones together
// ("SSH 22, on all servers"), or a door of a cluster (a Service, a port of a node). Pure, like
// the evaluation it follows: what a lane says comes from the reports and the open findings.
import { rowId } from '@watchlog/security-words';
import { doorGrade, gradeOf, remembered, type Found, type Look, type Machine } from './evaluate.js';
import type { ReportedDoor, ReportedPort } from './report.js';

/**
 * `fix` and `new`: a finding is about it. `web`: made for visitors. `login` and `key`: open, but
 * it asks who comes. `open`: open, and that is all we know. `closed`: strangers can't use it.
 */
export type LaneState = 'fix' | 'new' | 'web' | 'login' | 'key' | 'open' | 'closed';

export interface Lane {
  id: string;
  /** What answers there, a word of the agent's list; '' when it isn't one of them. */
  kind: string;
  /** Who holds it: a service, a process, a container, or the door's Service. */
  name: string;
  port: number;
  state: LaneState;
  /** The finding's row (rowId); or why it is closed: `local`, `private`, `shut` or `limited`. */
  why?: string;
  /** The servers or nodes it is on; none for a cluster's door. */
  nodes?: string[];
  /** A public address used it in the last 7 days. */
  reached?: boolean;
  // A cluster's door.
  namespace?: string;
  type?: string;
  nodePort?: number;
  /** The workloads behind it and their own port, where its visits are counted. */
  to?: { kind: string; name: string }[];
  inside?: number;
}

/** At most this many are kept for the page. */
export const MAX_LANES = 100;

const ORDER: LaneState[] = ['fix', 'new', 'web', 'open', 'key', 'login', 'closed'];

export function lanesOf(given: Look, findings: Found[]): Lane[] {
  const look = remembered(given);
  const lanes = new Map<string, Lane>();
  const add = (lane: Omit<Lane, 'id'>) => {
    const { kind, name, port, state, why, namespace, type } = lane;
    const id = [namespace ?? '', type ?? '', kind || name, port, state, why ?? ''].join('|');
    const same = lanes.get(id);
    if (!same) {
      lanes.set(id, { id, ...lane });
      return;
    }
    same.nodes = [...new Set([...(same.nodes ?? []), ...(lane.nodes ?? [])])].sort();
    same.reached ||= lane.reached;
    // One kind of program under two names: the kind says it.
    if (same.name !== name) same.name = '';
  };
  const about = new Map<string, string[]>();
  for (const f of findings) {
    const at = placeOf(f);
    if (at) about.set(at, [...(about.get(at) ?? []), rowId(f)]);
  }
  /** What the findings say of a place: more than that it is new, when there is more. */
  const rowAt = (at: string) => {
    const rows = about.get(at) ?? [];
    return rows.find((r) => r !== 'port_new') ?? rows[0];
  };
  for (const m of look.machines) {
    if (m.blind || !m.report || m.report.off) continue;
    for (const p of m.report.ports ?? []) {
      const lane = portLane(m, p, rowAt(`${m.node}:${p.port}`));
      if (lane) add(lane);
    }
  }
  for (const d of look.cluster?.doors ?? [])
    add(doorLane(look, d, rowAt(`${d.type} ${d.namespace}/${d.name}:${d.port}`)));
  return [...lanes.values()]
    .sort(
      (a, b) =>
        ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
        Number(!!b.reached) - Number(!!a.reached) ||
        a.port - b.port ||
        a.id.localeCompare(b.id),
    )
    .slice(0, MAX_LANES);
}

/** The lane a finding is about; null for one that isn't about a port. */
function placeOf(f: Found): string | null {
  const { node, port, type, namespace, name } = f.facts as Record<
    string,
    string | number | undefined
  >;
  if (f.code === 'kube_api_open') return `${node}:${f.facts.anonymous ? 10250 : 10255}`;
  // What somebody made through a port is about that thing: the port itself may be closed since.
  if (port === undefined || f.facts.used) return null;
  if (node) return `${node}:${port}`;
  return type ? `${type} ${namespace}/${name}:${port}` : null;
}

function portLane(m: Machine, p: ReportedPort, row: string | undefined): Omit<Lane, 'id'> | null {
  const grade = gradeOf(m, p);
  const kind = p.kind ?? '';
  // What only the machine itself can use is worth a lane when it is something people know.
  if (grade === 'private' && !row && !kind) return null;
  const lane = {
    kind,
    name: p.by?.name ?? '',
    port: p.port,
    nodes: [m.node],
    reached: grade === 'reached',
  };
  if (row) return { ...lane, state: row === 'port_new' ? 'new' : 'fix', why: row };
  if (grade === 'private')
    return {
      ...lane,
      state: 'closed',
      why: p.bound === 'local' ? 'local' : p.shut ? 'shut' : 'private',
    };
  return { ...lane, state: openState(m, p) };
}

/** What an open port asks of who comes, as far as the agent saw. */
function openState(m: Machine, p: ReportedPort): LaneState {
  if (p.kind === 'web') return 'web';
  if (p.login === 'asks') return 'login';
  const ssh = m.report!.ssh;
  if (p.kind === 'ssh' && ssh?.password === 'no' && ssh.root !== 'yes' && ssh.root !== 'some')
    return 'key';
  if (p.kind === 'kubelet' && m.report!.kubelet && !m.report!.kubelet.anonymous) return 'login';
  return 'open';
}

function doorLane(look: Look, d: ReportedDoor, row: string | undefined): Omit<Lane, 'id'> {
  const lane = {
    kind: d.kind ?? '',
    name: d.name,
    port: d.port,
    namespace: d.namespace,
    type: d.type,
    ...(d.nodePort ? { nodePort: d.nodePort } : {}),
    ...(d.to?.length ? { to: d.to } : {}),
    ...(d.inside ? { inside: d.inside } : {}),
  };
  if (row) return { ...lane, state: row === 'port_new' ? 'new' : 'fix', why: row };
  if (d.guarded) return { ...lane, state: 'login' };
  if (!doorGrade(look, d))
    return { ...lane, state: 'closed', why: d.limited ? 'limited' : 'private' };
  return { ...lane, state: d.kind === 'web' ? 'web' : 'open' };
}
