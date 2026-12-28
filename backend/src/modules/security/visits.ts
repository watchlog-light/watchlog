// SPDX-License-Identifier: AGPL-3.0-only
// Who comes in by the lanes (ADR-350): connections counted by the agents' kernel side, by port
// and by whether they came from a public address. Never which address.
import type { ClusterScope, QuerySeries, VictoriaQueryClient } from '../../lib/victoria.js';
import type { Lane } from './lanes.js';

const METRIC = 'watchlog_port_connections_total';
const HOUR = 3600;
/** The bars of the page's chart. */
export const HOURS = 24;
/** The page asks this often, so a dot is a connection of the last few seconds. */
export const JUST_NOW_S = 30;

export interface LaneVisits {
  id: string;
  /** Connections from public addresses, and from the server's own networks. */
  public: number;
  private: number;
}

const value = (s: QuerySeries) => Math.max(0, Math.round(s.points.at(-1)?.[1] ?? 0));

/** The connections of the last seconds, by lane. */
export async function visitsOf(
  victoria: VictoriaQueryClient,
  scope: ClusterScope,
  lanes: Lane[],
): Promise<LaneVisits[]> {
  const series = await victoria.query(
    scope,
    `sum by (host, node, namespace, workload_kind, workload, port, from) (increase(${METRIC}[${JUST_NOW_S}s])) > 0`,
  );
  const ports = new Map<string, { public: number; private: number }>();
  for (const s of series) {
    const l = s.labels;
    const at = l.workload
      ? `${l.namespace}/${l.workload_kind}/${l.workload}:${l.port}`
      : `${l.host || l.node}:${l.port}`;
    const n = ports.get(at) ?? { public: 0, private: 0 };
    n[l.from === 'public' ? 'public' : 'private'] += value(s);
    ports.set(at, n);
  }
  return lanes.flatMap((lane) => {
    const places = lane.nodes
      ? lane.nodes.map((node) => `${node}:${lane.port}`)
      : (lane.to ?? []).map((w) => `${lane.namespace}/${w.kind}/${w.name}:${lane.inside}`);
    const sum = { id: lane.id, public: 0, private: 0 };
    for (const place of places) {
      sum.public += ports.get(place)?.public ?? 0;
      sum.private += ports.get(place)?.private ?? 0;
    }
    return sum.public + sum.private > 0 ? [sum] : [];
  });
}

/**
 * Visits from public addresses by the hour, the oldest first; the last is this hour so far.
 * `null` is an hour nothing was counted in: the agents weren't there, or can't count.
 */
export async function visitsByHour(
  victoria: VictoriaQueryClient,
  scope: ClusterScope,
  nowS: number,
): Promise<(number | null)[]> {
  const start = nowS - (nowS % HOUR);
  const sum = (window: number) => `sum(increase(${METRIC}{from="public"}[${window}s]))`;
  const [past, current] = await Promise.all([
    victoria.queryRange(scope, sum(HOUR), start - (HOURS - 2) * HOUR, start, HOUR),
    victoria.query(scope, sum(Math.max(60, nowS - start)), nowS),
  ]);
  const at = new Map((past[0]?.points ?? []).map(([t, v]) => [t, v]));
  const hours: (number | null)[] = Array.from({ length: HOURS - 1 }, (_, i) => {
    const v = at.get(start - (HOURS - 2 - i) * HOUR);
    return v === undefined || v === null ? null : Math.round(v);
  });
  hours.push(current[0] ? value(current[0]) : null);
  return hours;
}
