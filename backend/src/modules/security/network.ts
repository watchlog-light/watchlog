// SPDX-License-Identifier: AGPL-3.0-only
// What services and workloads send out (SPEC §4.20, ADR-356): a bare address without a name, a
// lot of data to somewhere new, a database that calls the internet. Egress counts the connections
// and raises its own alerts; Security says the same things beside the rest, never a second time
// as a message. What it did while Security was learning is normal.
import type { SecurityCode, SecurityFacts } from '@watchlog/security-words';
import {
  isYoung,
  learnsUntil,
  machineLearnsUntil,
  systemic,
  type Judge,
  type Talker,
} from './judge.js';

const CODES = ['raw_ip', 'large_upload', 'database_calls_out'] as const satisfies SecurityCode[];

export function network(j: Judge) {
  const { look } = j;
  const { rawIp, uploads, databases } = look.outward;
  const all = learnsUntil(look, look.programsAt);
  // A server is learned on its own, as what runs on it is; a workload with its cluster.
  const own = new Map(
    look.side === 'servers'
      ? look.machines.map((m) => [m.node, machineLearnsUntil(look, m.programsAt, look.programsAt)])
      : [],
  );
  for (const m of look.machines) {
    if (m.blind || !m.report || m.report.off) continue;
    for (const code of CODES) {
      const why = m.flows === 'ok' || (m.flows === 'no-bytes' && code !== 'large_upload');
      if (why) j.learns(code, own.get(m.node) ?? all);
      else j.blind(code, m.flows === 'no-bytes' ? 'kernel' : 'no-ebpf', m.node);
    }
  }
  const learning = (t: Talker) => look.now < (own.get(t.node ?? '') ?? all);
  if (rawIp === 'off') j.blind('raw_ip', 'rule-off');
  else for (const t of rawIp) talks(j, 'raw_ip', t, learning(t), { n: t.n });
  if (uploads === 'off') j.blind('large_upload', 'rule-off');
  else for (const t of uploads) talks(j, 'large_upload', t, learning(t), { bytes: t.n });
  // What a database fetches on its first day is how it is set up.
  for (const t of databases)
    talks(j, 'database_calls_out', t, learning(t) || isYoung(look, t.made), {});
}

function talks(j: Judge, code: SecurityCode, t: Talker, usual: boolean, more: SecurityFacts) {
  // The cluster's own machinery and WatchLog's agents talk to their makers.
  if (t.namespace !== undefined && systemic(j.look, t.namespace)) return;
  const { own } = j.look;
  if (own.has([t.namespace ?? t.node, ...(t.namespace ? [t.kind] : []), t.name].join('/'))) return;
  const who = [t.kind, t.namespace ?? t.project, t.name].filter(Boolean).join(' ');
  const name = `${code} ${who} ${t.destination}`;
  if (!j.isNew('talks', name, usual)) return;
  const key = `${t.node ? `${t.node} ` : ''}${who} ${t.destination}:${t.port}`;
  // It begins with enough connections of its own, and goes on while Egress lists it.
  if (t.few && !j.open(code, key)) return;
  j.found(
    code,
    key,
    {
      ...(t.node ? { node: t.node } : {}),
      kind: t.kind,
      name: t.name,
      ...(t.namespace !== undefined ? { namespace: t.namespace } : {}),
      ...(t.project ? { project: t.project } : {}),
      destination: t.destination,
      port: t.port,
      since: t.since.toISOString(),
      ...more,
    },
    { about: [`talks ${name}`] },
  );
}
