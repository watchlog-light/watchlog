// SPDX-License-Identifier: AGPL-3.0-only
// The sidebar's words and shapes (1.15.0): a closed group's count, and the rows of the
// Everything scope's list of clusters and fleets. Pure, so they are tested without the sidebar.
import type { AllClustersRow, Cluster } from '@watchlog/api-types';
import { countLine, type Tr } from '@/lib/all-clusters';

/** A count beside an item: red for something critical, amber for a warning, else quiet. */
export type CountTone = 'crit' | 'warn' | 'muted';
export interface NavCount {
  n: number;
  tone: CountTone;
}

/**
 * A closed group's count: the sum of its items' counts, red when any of them is critical,
 * amber when any is a warning; null when nothing in it counts.
 */
export function groupCount(counts: (NavCount | null | undefined)[]): NavCount | null {
  const shown = counts.filter((c): c is NavCount => !!c && c.n > 0);
  if (!shown.length) return null;
  const n = shown.reduce((sum, c) => sum + c.n, 0);
  const tone = shown.some((c) => c.tone === 'crit')
    ? 'crit'
    : shown.some((c) => c.tone === 'warn')
      ? 'warn'
      : 'muted';
  return { n, tone };
}

/** The state a row's ring shows: a problem in red or amber; healthy, waiting or unknown neutral. */
export type RingTone = 'critical' | 'warning' | 'healthy' | 'neutral';

export interface EnvRow {
  id: string;
  name: string;
  kind: 'kubernetes' | 'server';
  ring: RingTone;
  critical: number;
  warning: number;
  /** "Kubernetes, 2 nodes", "4 servers", "1 of 2 reporting". */
  sub: string;
  /** The tooltip: the whole name, then what the second line says. */
  title: string;
}

const hostsLine = (kind: 'kubernetes' | 'server', n: number, tr: Tr) =>
  kind === 'server'
    ? tr('allClusters.hosts.servers', { n })
    : tr('nav.env.kubernetes', { hosts: tr('allClusters.hosts.nodes', { n }) });

/**
 * The Everything scope's rows. With the organisation's summary (Pro), each with its state and
 * its critical and warning problems; without it (Free, Community without Pro), every cluster and
 * fleet with a neutral ring and no counts.
 */
export function envRows(rows: AllClustersRow[] | null | undefined, list: Cluster[], tr: Tr) {
  if (rows)
    return rows.map((r): EnvRow => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      ring: r.status === 'waiting' ? 'neutral' : r.status,
      critical: r.problems.critical,
      warning: r.problems.warning,
      sub: r.reporting.live < r.reporting.total ? countLine(r, tr) : hostsLine(r.kind, r.hosts, tr),
      title: `${r.name} · ${countLine(r, tr)}`,
    }));
  return list.map((c): EnvRow => {
    const kind = c.kind === 'server' ? 'server' : 'kubernetes';
    const n = c.nodeCount ?? 0;
    return {
      id: c.id,
      name: c.name,
      kind,
      ring: 'neutral',
      critical: 0,
      warning: 0,
      sub: hostsLine(kind, n, tr),
      title: `${c.name} · ${tr(kind === 'server' ? 'allClusters.hosts.servers' : 'allClusters.hosts.nodes', { n })}`,
    };
  });
}
