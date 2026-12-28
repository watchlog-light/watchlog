// SPDX-License-Identifier: AGPL-3.0-only
// All clusters and fleets, 1.9.0 (the design AllClusters): the board's shapes from
// GET /overview/all. Pure functions: the rows of a cluster or fleet in their order, where a tile
// leads, which clusters fold, the reporting line and What changed's chart. The backend groups
// and orders the problems and the tiles; nothing here regroups or recounts them.
import type { AllClusters, AllClustersChange, AllClustersRow } from '@watchlog/api-types';
import type { RouteLocationRaw } from 'vue-router';
import { gaugeLevel } from '@/lib/panels';
import type { Tr } from '@/lib/all-clusters';
import { nearRange, usualRanges, type UsualRanges } from '@/lib/what-changed';

export type TileRow = AllClustersRow['tiles']['hosts'];
export type TileItem = TileRow['items'][number];
export type Subject = TileItem['subject'];
export type RowKey = 'hosts' | 'applications' | 'workloads' | 'jobs' | 'wifi' | 'certificates';

/** A thing's key on the map: its cell with its kind, namespace and name (names repeat across cells). */
export const subjectKey = (s: Subject) =>
  `${s.cluster.id}:${s.kind}:${s.namespace ?? ''}/${s.name}`;
export type Idle = NonNullable<TileRow['items'][number]['idle']>;
/** The things of which nothing runs and nothing is wrong (ADR-330), by their key. */
export function idleThings(clusters: Pick<AllClustersRow, 'tiles'>[]): Map<string, Idle> {
  return new Map(
    clusters.flatMap((c) =>
      c.tiles.workloads.items.flatMap((i) =>
        i.idle && i.status === 'healthy' ? [[subjectKey(i.subject), i.idle] as const] : [],
      ),
    ),
  );
}

/** A row of a cluster's panel: its label's key, its icon's name, its tiles and its end. */
export interface BoardRow {
  key: RowKey;
  /** The testid's name and the label's i18n key: nodes, servers, applications, workloads, services… */
  name: string;
  row: TileRow;
  /** Workloads and services end with a link to their list instead of "N more, healthy". */
  allLink: RouteLocationRaw | null;
  /** Where "N more, healthy" leads. */
  list: RouteLocationRaw;
}

/** The rows of a panel in the design's order; a row with nothing in it is left out. */
export function boardRows(c: Pick<AllClustersRow, 'id' | 'kind' | 'tiles'>): BoardRow[] {
  const q = { cluster: c.id };
  const k8s = c.kind === 'kubernetes';
  const rows: BoardRow[] = [
    {
      key: 'hosts',
      name: k8s ? 'nodes' : 'servers',
      row: c.tiles.hosts,
      allLink: null,
      list: { name: k8s ? 'nodes' : 'servers', query: q },
    },
    {
      key: 'applications',
      name: 'applications',
      row: c.tiles.applications,
      allLink: null,
      list: { name: 'applications', query: q },
    },
    {
      key: 'workloads',
      name: k8s ? 'workloads' : 'services',
      row: c.tiles.workloads,
      allLink: { name: k8s ? 'workloads' : 'servers', query: q },
      list: { name: k8s ? 'workloads' : 'servers', query: q },
    },
    {
      key: 'jobs',
      name: 'jobs',
      row: c.tiles.jobs,
      allLink: null,
      list: { name: 'scheduled-jobs', query: q },
    },
  ];
  if (c.tiles.wifi && c.tiles.wifi.items.length) {
    rows.push({
      key: 'wifi',
      name: 'wifi',
      row: c.tiles.wifi,
      allLink: null,
      list: { name: 'network', query: q },
    });
  }
  rows.push({
    key: 'certificates',
    name: 'certificates',
    row: c.tiles.certificates,
    allLink: null,
    list: { name: 'certificates', query: q },
  });
  return rows.filter((r) => r.row.total > 0);
}

/**
 * Where a tile, a "Go to" or a "Where to look" link leads: the thing's own page, else its list.
 * A fleet's service, process group or container carries its server in `namespace`.
 */
export function subjectLink(s: Subject): RouteLocationRaw {
  const q = { cluster: s.cluster.id };
  switch (s.kind) {
    case 'node':
      return { name: 'node', params: { name: s.name }, query: q };
    case 'server':
      return { name: 'server', params: { server: s.name }, query: q };
    case 'application':
      return s.id
        ? { name: 'application', params: { id: s.id }, query: q }
        : { name: 'applications', query: q };
    case 'workload':
      return {
        name: 'workloads',
        query: {
          ...q,
          view: 'pods',
          ...(s.type ? { wkind: s.type } : {}),
          ...(s.namespace ? { wns: s.namespace } : {}),
          wname: s.name,
        },
      };
    case 'unit':
    case 'group':
      return s.namespace
        ? {
            name: 'server-workload',
            params: {
              server: s.namespace,
              workload: `${s.kind === 'unit' ? 'service' : 'process'}:${s.name}`,
            },
            query: q,
          }
        : { name: 'servers', query: q };
    case 'container':
      return s.namespace
        ? { name: 'docker-container', params: { host: s.namespace, name: s.name }, query: q }
        : { name: 'containers', query: q };
    // A fleet's job or certificate carries its server, which its page asks with (?node=).
    case 'job':
      return s.id
        ? {
            name: 'scheduled-job',
            params: { jobId: s.id },
            query: { ...q, ...(s.namespace ? { node: s.namespace } : {}) },
          }
        : { name: 'scheduled-jobs', query: q };
    case 'certificate':
      return s.id
        ? {
            name: 'certificate',
            params: { certId: s.id },
            query: { ...q, ...(s.namespace ? { node: s.namespace } : {}) },
          }
        : { name: 'certificates', query: q };
    case 'device':
      return { name: 'network', query: q };
  }
}

/** Every status badge: a neutral pill; only its icon carries the colour (the badge rule). */
export const PILL =
  'inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-1 px-2.5 text-13 text-text';

const RANK: Record<AllClustersRow['status'], number> = {
  critical: 0,
  warning: 1,
  healthy: 2,
  waiting: 3,
};

/**
 * The panels in order (problems first) and, with more than 4 clusters and fleets, the healthy
 * ones folded into one compact line each.
 */
export function arrangeClusters<T extends Pick<AllClustersRow, 'status'>>(
  clusters: T[],
): { panels: T[]; folded: T[] } {
  const sorted = clusters
    .map((c, i) => ({ c, i }))
    .sort((a, b) => RANK[a.c.status] - RANK[b.c.status] || a.i - b.i)
    .map((x) => x.c);
  if (sorted.length <= 4) return { panels: sorted, folded: [] };
  const busy = (c: T) => c.status === 'critical' || c.status === 'warning';
  return { panels: sorted.filter(busy), folded: sorted.filter((c) => !busy(c)) };
}

/** "Kubernetes 1.37 · 2 nodes, both reporting", "Server fleet · 1 server, reporting". */
export function clusterLine(
  c: Pick<AllClustersRow, 'kind' | 'version' | 'reporting'>,
  tr: Tr,
): string {
  const k8s = c.kind === 'kubernetes';
  const kind = k8s
    ? c.version
      ? tr('allClusters.kind.kubernetesVersion', { v: c.version })
      : tr('allClusters.kind.kubernetes')
    : tr('allClusters.kind.server');
  const { live, total } = c.reporting;
  if (total === 0) return kind;
  const hosts = tr(k8s ? 'allClusters.hosts.nodes' : 'allClusters.hosts.servers', { n: total });
  const key =
    live < total
      ? 'allClusters.board.reporting.some'
      : total === 1
        ? 'allClusters.board.reporting.one'
        : total === 2
          ? 'allClusters.board.reporting.both'
          : 'allClusters.board.reporting.all';
  return `${kind} · ${tr(key, { hosts, n: total - live })}`;
}

/** A CPU or memory bar's fill: the metric colour, the warning one at the product's threshold. */
export const barFill = (ratio: number | null) =>
  ratio !== null && gaugeLevel(ratio, 1).severity !== 'ok' ? 'bg-warning' : 'bg-info';

/** The critical share of the open-problems bar, 0–1. */
export function criticalShare(t: AllClusters['totals']): number {
  const n = t.critical + t.warning;
  return n > 0 ? t.critical / n : 0;
}

/** "83.8×": how far above its usual range; the existing factor otherwise. */
export function changeFactor(row: Pick<AllClustersChange, 'value'> & UsualRanges): string | null {
  const r = nearRange(row);
  return r.usualHigh > 0 && r.value > r.usualHigh ? `${(r.value / r.usualHigh).toFixed(1)}×` : null;
}

/** What changed's small chart in a w×h box: the usual band and the line (or a "now" mark). */
export function changeChart(
  r: Pick<AllClustersChange, 'value' | 'points'> & UsualRanges,
  w = 120,
  h = 36,
): { bands: { y: number; height: number }[]; line: string; now: { x: number; y: number } } {
  const vals = (r.points ?? [])
    .map((p) => (p[1] === null || p[1] === undefined ? null : Number(p[1])))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const ranges = usualRanges(r);
  const top = Math.max(r.value, ...ranges.map((x) => x.high), ...vals, 0) * 1.1 || 1;
  const y = (v: number) => +(h - 1 - (Math.max(0, v) / top) * (h - 2)).toFixed(1);
  const bands = ranges.map((x) => ({
    y: y(x.high),
    height: Math.max(1, +(y(x.low) - y(x.high)).toFixed(1)),
  }));
  const pts = (r.points ?? []).map((p) => (p[1] === null ? null : Number(p[1])));
  let line = '';
  if (pts.length >= 2) {
    let pen = false;
    pts.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      line += `${pen ? 'L' : 'M'}${((i * w) / (pts.length - 1)).toFixed(1)} ${y(v)} `;
      pen = true;
    });
  }
  return { bands, line: line.trim(), now: { x: w - 2, y: y(r.value) } };
}

/** A small line chart's path and area in a w×h box from [ts, value] points. */
export function lineChart(points: (number | null)[][], w = 600, h = 120) {
  const vals = points.map((p) => (p[1] === null || p[1] === undefined ? null : Number(p[1])));
  const finite = vals.filter((v): v is number => v !== null && Number.isFinite(v));
  if (vals.length < 2 || !finite.length) return { line: '', area: '', last: null as number | null };
  const top = Math.max(...finite, 0) * 1.15 || 1;
  const x = (i: number) => ((i * w) / (vals.length - 1)).toFixed(1);
  const y = (v: number) => (h - 1 - (Math.max(0, v) / top) * (h - 4)).toFixed(1);
  let line = '';
  let pen = false;
  vals.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    line += `${pen ? 'L' : 'M'}${x(i)} ${y(v)} `;
    pen = true;
  });
  const area = `M0 ${h} ${line.replace(/M/g, 'L')} L${w} ${h} Z`;
  return { line: line.trim(), area, last: finite[finite.length - 1]! };
}
