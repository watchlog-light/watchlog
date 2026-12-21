// SPDX-License-Identifier: AGPL-3.0-only
// A workload that is at 0 on purpose (ADR-321): its desired replicas are 0. The page says so
// in its headline instead of "No rule explains…": that it is scaled to 0, since when, the
// change that did it when one was recorded (a deploy marker on the same object; never a
// guess at who), and the callers whose calls fail since then, linked. It is a statement on
// the page, not a cause, an alert or a problem: scaling to 0 is normal (staging, autoscalers
// that scale to zero), so nothing fires or is counted because of it.
import type { EvEdge, EvMarker, Evidence, Reader } from './evidence.js';
import { soft } from './gather.js';
import { containerObject, workloadObject, type ClusterRef } from './resolve.js';
import type { ObjectRef, Sentence } from './types.js';
import { edgeHistory, type EdgeSeries } from './walk.js';

/** A caller whose calls to it fail since it went to 0. */
export interface AtZeroCaller {
  object: ObjectRef;
  /** edge: its calls on the service map fail; finding: its application says so. */
  via: 'edge' | 'finding';
  /** The share of its connections or requests that fail (edge), 0–100. */
  pct: number | null;
  /** The application's finding (finding), as the application page words it. */
  finding: { code: string; facts: Record<string, string | number | null> } | null;
  /** When its calls began to fail, when the series says. */
  since: string | null;
}

export interface AtZero {
  /** scaled: the workload's desired replicas are 0. */
  kind: 'scaled';
  /** When it went to 0: the scale to 0 or the stop; null when not recorded. */
  since: string | null;
  /** The replicas it had before (scaled), when recorded. */
  from: number | null;
  /** The recorded change that did it: a deploy marker's title and source. */
  change: { title: string; source: string | null } | null;
  callers: AtZeroCaller[];
}

/** How far back the scale to 0 is looked for when it isn't in the window. */
const SINCE_LOOKBACK_S = 7 * 86_400;
/** A deploy marker this close to the scale is the change that did it. */
const CHANGE_NEAR_MS = 120_000;
/** A failing edge counts from 1 % failed connections or 5xx answers. */
const FAILING = 0.01;
const MAX_CALLERS = 5;

const scaleTo = (m: EvMarker) => Number((m.details as { to?: unknown }).to);

/** The newest scale to 0 of the workload among `markers`, if it wasn't scaled up after it. */
export function lastScaleToZero(markers: EvMarker[], target: string): EvMarker | null {
  const own = markers
    .filter((m) => m.kind === 'scale' && m.target === target)
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  const newest = own[0];
  return newest && scaleTo(newest) === 0 ? newest : null;
}

/** A deploy marker (an external change) on the same object, close to the scale. */
export function changeNear(markers: EvMarker[], zero: EvMarker): AtZero['change'] {
  const at = Date.parse(zero.ts);
  const m = markers
    .filter(
      (x) =>
        x.kind === 'external' &&
        x.target === zero.target &&
        Math.abs(Date.parse(x.ts) - at) <= CHANGE_NEAR_MS,
    )
    .sort((a, b) => Math.abs(Date.parse(a.ts) - at) - Math.abs(Date.parse(b.ts) - at))[0];
  const d = (m?.details ?? {}) as { title?: unknown; source?: unknown };
  return typeof d.title === 'string' && d.title
    ? { title: d.title, source: typeof d.source === 'string' && d.source ? d.source : null }
    : null;
}

/** The object of a map node id: w:<ns>/<Kind>/<name> or c:<host>/<name>; else null. */
function nodeRef(id: string): ObjectRef | null {
  if (id.startsWith('w:')) {
    const [ns, kind, ...rest] = id.slice(2).split('/');
    return ns && kind && rest.length ? workloadObject(ns, kind, rest.join('/')) : null;
  }
  if (id.startsWith('c:')) {
    const i = id.indexOf('/');
    return i > 2 ? containerObject(id.slice(2, i), id.slice(i + 1)) : null;
  }
  return null;
}

const failing = (e: EvEdge) =>
  e.health === 'critical' ||
  (e.failedRatio ?? 0) >= FAILING ||
  (e.http?.serverErrorRatio ?? 0) >= FAILING;

const pctOf = (e: EvEdge) => {
  const r = Math.max(e.failedRatio ?? 0, e.http?.serverErrorRatio ?? 0);
  return r > 0 ? Math.round(r * 100) : null;
};

/**
 * The callers whose calls fail since `since`: the failing edges into the focus, and the
 * applications whose findings name it (Traefik's "No server up", an ingress's Service with no
 * endpoint). An application's own workload isn't listed again as an edge. A caller failing
 * since before it went to 0 fails for another reason and isn't listed.
 */
export async function failingCallers(
  reader: Reader,
  cluster: ClusterRef,
  ev: Evidence,
  self: ObjectRef,
  since: string | null,
  now: number,
): Promise<AtZeroCaller[]> {
  const from = since ? Date.parse(since) - 60_000 : null;
  const apps = await soft(
    reader.get<{
      applications: {
        id: string;
        name: string;
        health: string;
        cluster: { id: string };
        target: Record<string, unknown>;
      }[];
    }>('/applications'),
    { applications: [] },
  );
  const troubled = apps.applications.filter(
    (a) => a.cluster.id === cluster.id && (a.health === 'critical' || a.health === 'warning'),
  );
  const byFinding: AtZeroCaller[] = [];
  const appWorkloads = new Set<string>();
  for (const a of troubled.slice(0, 10)) {
    const d = await soft(
      reader.get<{
        reasons: {
          code: string;
          facts: Record<string, string | number | null>;
          links?: { kind: string; id: string }[];
        }[];
      }>(`/applications/${a.id}`),
      null,
    );
    const r = d?.reasons.find((x) =>
      (x.links ?? []).some((l) => l.kind === 'workload' && l.id === self.ref),
    );
    if (!r) continue;
    const t = a.target as { namespace?: unknown; workload?: unknown; workload_kind?: unknown };
    if (
      typeof t.namespace === 'string' &&
      typeof t.workload === 'string' &&
      typeof t.workload_kind === 'string'
    )
      appWorkloads.add(`${t.namespace}/${t.workload_kind}/${t.workload}`);
    byFinding.push({
      object: { kind: 'application', ref: a.id, name: a.name, platform: cluster.kind },
      via: 'finding',
      pct: null,
      finding: { code: r.code, facts: r.facts },
      since: null,
    });
  }
  const own = new Set(ev.map.ids);
  const edges = ev.map.incoming.filter((e) => own.has(e.target) && failing(e));
  const byEdge: AtZeroCaller[] = [];
  for (const e of edges.slice(0, MAX_CALLERS)) {
    const o = nodeRef(e.source);
    if (!o || appWorkloads.has(o.ref)) continue;
    const s = await soft(
      reader.get<EdgeSeries>(`/clusters/${cluster.id}/service-map/edge`, {
        source: e.source,
        target: e.target,
        port: e.port ?? undefined,
        range: 3600,
      }),
      null,
    );
    const h = s ? edgeHistory(s, Math.floor(now / 1000) - 3600, null) : null;
    const began = h?.troubleSince ?? null;
    if (from !== null && began !== null && Date.parse(began) < from) continue;
    byEdge.push({ object: o, via: 'edge', pct: pctOf(e), finding: null, since: began });
  }
  return [...byFinding, ...byEdge].slice(0, MAX_CALLERS);
}

/**
 * A Kubernetes workload scaled to 0: since when (its scale marker, looked for back a week
 * when it isn't in the window), the deploy marker that did it, and its failing callers.
 * Null when its desired replicas aren't 0 (or unknown).
 */
export async function scaledToZero(
  reader: Reader,
  cluster: ClusterRef,
  ev: Evidence,
  self: ObjectRef,
  now: number,
): Promise<AtZero | null> {
  const w = ev.workload;
  if (cluster.kind !== 'kubernetes' || ev.gone || !w || w.desired !== 0) return null;
  const target = `${w.kind}/${w.namespace}/${w.name}`;
  let markers = ev.changes;
  let zero = lastScaleToZero(markers, target);
  if (!zero) {
    const older = await soft(
      reader.get<{ markers: EvMarker[] }>(`/clusters/${cluster.id}/change-markers`, {
        namespaces: w.namespace,
        from: Math.floor(now / 1000) - SINCE_LOOKBACK_S,
        to: Math.floor(now / 1000),
      }),
      { markers: [] as EvMarker[] },
    );
    markers = older.markers;
    zero = lastScaleToZero(markers, target);
  }
  const fromN = zero ? Number((zero.details as { from?: unknown }).from) : NaN;
  return {
    kind: 'scaled',
    since: zero?.ts ?? null,
    from: Number.isFinite(fromN) && fromN > 0 ? fromN : null,
    change: zero ? changeNear(markers, zero) : null,
    callers: await failingCallers(reader, cluster, ev, self, zero?.ts ?? null, now),
  };
}

/** The headline of something at 0: what it is, since when, what did it, who fails. */
export function atZeroHeadline(z: AtZero, name: string): Sentence {
  const callers = z.callers.map((c) => c.object.name).join(', ');
  const base = 'scaled_to_zero';
  const form = z.since ? (z.change ? '_change' : '_at') : '';
  return {
    code: `${base}${form}${callers ? '_callers' : ''}`,
    facts: {
      name,
      ...(z.since ? { at: z.since } : {}),
      ...(z.from !== null ? { replicas: z.from } : {}),
      ...(z.change ? { change: z.change.title, source: z.change.source ?? '' } : {}),
      ...(callers ? { callers, n: z.callers.length } : {}),
    },
  };
}
