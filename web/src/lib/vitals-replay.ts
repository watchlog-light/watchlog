// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay (1.14.0): the map as it was at a moment of the last 24 hours, from GET
// /overview/all/replay (the alerts' episodes, from the history WatchLog already keeps). One
// layout for the whole day, so nothing jumps while the handle moves: every thing that had a
// problem during the day is named and sized as a problem, and a moment only says which of them
// had one then. Nothing is made up. A problem with no alert (a pod's state, a disk filling) has
// no past and is left out; the count badges are today's, so the map doesn't draw them; the cells
// are today's clusters and fleets. Pure: the replay and the live answer in, the map's data out.
import type {
  AllClusters,
  AllClustersReplay,
  AllClustersRow,
  ReplayEpisode,
} from '@watchlog/api-types';
import type { RowKey, Subject } from '@/lib/all-clusters-board';

/** A replayed thing's id starts with this: the map tells them from today's problems by it. */
export const REPLAY_PREFIX = 'replay:';
/** A whole replay at normal speed: the 24 hours in 16 seconds. */
export const PLAY_MS = 16_000;
/** Under prefers-reduced-motion it steps instead: an hour at a time. */
export const STEP_MS = 3_600_000;

type Severity = 'critical' | 'warning';
type Tile = AllClustersRow['tiles']['hosts'];
type TileItem = Tile['items'][number];

/** Where a thing goes on the map: the tiles' rows, as the live page sorts them. */
const ROW: Record<Subject['kind'], RowKey> = {
  node: 'hosts',
  server: 'hosts',
  application: 'applications',
  workload: 'workloads',
  unit: 'workloads',
  group: 'workloads',
  container: 'workloads',
  job: 'jobs',
  device: 'wifi',
  certificate: 'certificates',
};

/** One id per thing, the same in every episode that names it. */
export function replayId(s: Subject): string {
  return `${REPLAY_PREFIX}${s.cluster.id}|${s.kind}|${s.namespace ?? ''}|${s.name}`;
}

/** A thing that had a problem during the day. */
export interface ReplayThing {
  id: string;
  subject: Subject;
  /** Its episodes, the newest first. */
  episodes: ReplayEpisode[];
  worst: Severity;
}

/** An episode as a span of time, with what it was about. */
export interface ReplaySpan {
  from: number;
  /** Infinity while it is still open. */
  to: number;
  severity: Severity;
  cluster: string;
  /** Its things' ids; an episode that names nothing counts as its own problem in its cell. */
  ids: string[];
  episode: ReplayEpisode;
}

export interface ReplayIndex {
  from: number;
  to: number;
  things: Map<string, ReplayThing>;
  /** The oldest first. */
  spans: ReplaySpan[];
  truncated: boolean;
}

/** The replay, kept to today's clusters and fleets. */
export function indexReplay(r: AllClustersReplay, clusters: Iterable<string>): ReplayIndex {
  const keep = new Set(clusters);
  const things = new Map<string, ReplayThing>();
  const spans: ReplaySpan[] = [];
  for (const e of r.episodes) {
    if (!keep.has(e.cluster.id)) continue;
    const ids = e.subjects.map((s) => {
      const id = replayId(s);
      const had = things.get(id);
      if (had) {
        had.episodes.push(e);
        if (e.severity === 'critical') had.worst = 'critical';
      } else things.set(id, { id, subject: s, episodes: [e], worst: e.severity });
      return id;
    });
    spans.push({
      from: Date.parse(e.from),
      to: e.to ? Date.parse(e.to) : Infinity,
      severity: e.severity,
      cluster: e.cluster.id,
      ids: [...new Set(ids)],
      episode: e,
    });
  }
  // The answer is the newest first; the bar draws them in time order.
  spans.sort((a, b) => a.from - b.from);
  return {
    from: Date.parse(r.from),
    to: Date.parse(r.to),
    things,
    spans,
    truncated: r.truncated,
  };
}

/** What the map shows at one moment. */
export interface ReplayFrame {
  at: number;
  /** The things with a problem then, at their worst then; the rest are quiet. */
  status: Record<string, Severity>;
  /** Each cell's problems then. */
  cells: Record<string, { critical: number; warning: number }>;
  /** Problems then, everywhere. */
  open: number;
  /** Changes only when what the frame shows does: the map redraws only then. */
  sig: string;
}

const open = (s: ReplaySpan, at: number) => s.from <= at && at < s.to;

export function frameAt(ix: ReplayIndex, at: number): ReplayFrame {
  const worst = new Map<string, { cluster: string; severity: Severity }>();
  for (const s of ix.spans) {
    if (s.from > at) break;
    if (!open(s, at)) continue;
    const ids = s.ids.length ? s.ids : [`alert:${s.episode.alertId}`];
    for (const id of ids) {
      const had = worst.get(id);
      if (!had || s.severity === 'critical')
        worst.set(id, { cluster: s.cluster, severity: s.severity });
    }
  }
  const status: Record<string, Severity> = {};
  const cells: Record<string, { critical: number; warning: number }> = {};
  for (const [id, w] of worst) {
    if (id.startsWith(REPLAY_PREFIX)) status[id] = w.severity;
    const c = (cells[w.cluster] ??= { critical: 0, warning: 0 });
    c[w.severity]++;
  }
  const sig = [...worst]
    .map(([id, w]) => `${id}=${w.severity}`)
    .sort()
    .join(',');
  return { at, status, cells, open: worst.size, sig };
}

/** The thing to show when the selection follows the replay: the newest problem open then. */
export function newestOpen(ix: ReplayIndex, at: number): string | null {
  let best: ReplaySpan | null = null;
  for (const s of ix.spans) {
    if (s.from > at) break;
    if (!open(s, at) || !s.ids.length) continue;
    if (
      !best ||
      s.from > best.from ||
      (s.from === best.from && s.severity === 'critical' && best.severity !== 'critical')
    )
      best = s;
  }
  return best?.ids[0] ?? null;
}

/** The replay bar's pulse: the day in this many slices (10 minutes each). */
export const PULSE_SLICES = 144;

/**
 * The day's pulse, for the replay bar: in each slice, the things that had a problem at some
 * point of it (an alert that names nothing counts as one), each counted once at its worst there.
 */
export function replayPulse(
  ix: ReplayIndex,
  slices = PULSE_SLICES,
): { critical: number; warning: number }[] {
  const w = (ix.to - ix.from) / slices;
  const out = Array.from({ length: slices }, () => new Map<string, Severity>());
  for (const s of ix.spans) {
    // The end is not in the span: one that ends on a slice's start is not in that slice.
    const a = Math.max(0, Math.floor((s.from - ix.from) / w));
    const b = Math.min(slices - 1, Math.floor((Math.min(s.to, ix.to) - 1 - ix.from) / w));
    for (let i = a; i <= b; i++) {
      const slice = out[i]!;
      for (const id of s.ids.length ? s.ids : [`alert:${s.episode.alertId}`])
        if (slice.get(id) !== 'critical') slice.set(id, s.severity);
    }
  }
  return out.map((m) => {
    const critical = [...m.values()].filter((v) => v === 'critical').length;
    return { critical, warning: m.size - critical };
  });
}

const RANK: Record<TileItem['status'], number> = { critical: 0, warning: 1, healthy: 2 };

/**
 * Today's answer with the day's problems in place of today's: each cell names every thing that
 * had a problem during the day, at its worst, with its newest alert's title. In Everything, the
 * healthy things today's answer names are drawn too, unless the day named them. The cells'
 * counts are the most each severity could have had at once, so the words under a nucleus at any
 * moment fit the room the layout kept for them.
 */
export function replayData(live: AllClusters, ix: ReplayIndex, everything: boolean): AllClusters {
  const byCluster = new Map<string, ReplayThing[]>();
  for (const th of ix.things.values()) {
    const list = byCluster.get(th.subject.cluster.id) ?? [];
    list.push(th);
    byCluster.set(th.subject.cluster.id, list);
  }
  const most = new Map<string, { critical: Set<string>; warning: Set<string> }>();
  for (const s of ix.spans) {
    const m = most.get(s.cluster) ?? { critical: new Set(), warning: new Set() };
    for (const id of s.ids.length ? s.ids : [`alert:${s.episode.alertId}`]) m[s.severity].add(id);
    most.set(s.cluster, m);
  }

  const clusters = live.clusters.map((c): AllClustersRow => {
    const day = byCluster.get(c.id) ?? [];
    const tile = (key: RowKey, now: Tile | null): Tile | null => {
      const named: TileItem[] = day
        .filter((th) => ROW[th.subject.kind] === key)
        .map((th) => ({
          subject: th.subject,
          status: th.worst,
          problem: th.episodes[0]!.title,
          problemId: th.id,
        }));
      const ids = new Set(named.map((i) => i.problemId));
      const healthy = everything
        ? (now?.items ?? []).filter((i) => i.status === 'healthy' && !ids.has(replayId(i.subject)))
        : [];
      const items = [...named, ...healthy].sort(
        (a, b) => RANK[a.status] - RANK[b.status] || a.subject.name.localeCompare(b.subject.name),
      );
      if (!now && !items.length) return null;
      const total = Math.max(now?.total ?? 0, named.length + healthy.length);
      return { total, items, healthyMore: Math.max(0, total - items.length) };
    };
    const m = most.get(c.id);
    const critical = m?.critical.size ?? 0;
    const warning = m?.warning.size ?? 0;
    return {
      ...c,
      status: critical
        ? 'critical'
        : warning
          ? 'warning'
          : c.status === 'waiting'
            ? 'waiting'
            : 'healthy',
      problems: { critical, warning },
      tiles: {
        hosts: tile('hosts', c.tiles.hosts)!,
        applications: tile('applications', c.tiles.applications)!,
        workloads: tile('workloads', c.tiles.workloads)!,
        jobs: tile('jobs', c.tiles.jobs)!,
        wifi: tile('wifi', c.tiles.wifi),
        certificates: tile('certificates', c.tiles.certificates)!,
      },
    };
  });
  return {
    ...live,
    clusters,
    problems: [],
    totals: { ...live.totals, problems: ix.things.size },
  };
}

/** A cell's state at a moment: today's "waiting" stays, since the past can't say more. */
export function cellStatusAt(
  row: Pick<AllClustersRow, 'status'>,
  counts: { critical: number; warning: number } | undefined,
): AllClustersRow['status'] {
  if (counts?.critical) return 'critical';
  if (counts?.warning) return 'warning';
  return row.status === 'waiting' ? 'waiting' : 'healthy';
}

/** "14:05", or "Yesterday 14:05" for the day before `now`'s: 24-hour, as the app's clock times. */
export function replayTime(
  at: number,
  now: number,
  locale: string,
  yesterday: (time: string) => string,
): string {
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(at));
  return new Date(at).toDateString() === new Date(now).toDateString() ? time : yesterday(time);
}
