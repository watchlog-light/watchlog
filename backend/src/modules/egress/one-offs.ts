// SPDX-License-Identifier: AGPL-3.0-only
// One-off containers, pods and Jobs (ADR-368). `docker run` gives every run a random name, so
// each run is a source of its own: it learns for 7 days, is gone after seconds, and could never
// raise "New external destination". A minute job finds them and writes down their image, and
// whoever reads joins them by it. The exact source stays in the inventory.
//
// A container outside Compose is a one-off when it has ended and its whole life, from the first
// start of that name to the last end, was under 10 minutes: a name that comes back another day
// (a nightly `backup`) is a source like any other and keeps learning by its name. On Kubernetes:
// a pod without a controller and a Job without a CronJob that finished.
//
// What is known comes from Docker's events (image, start, exit, removal; kept for 15 days) and
// the objects. What isn't known stays undecided. Time comes from the caller.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { identityKey, imageIdentity, syncExpected } from './expected.js';
import {
  eachCluster,
  type EgressDeps,
  type EgressReport,
  type SourceIdentity,
} from './inventory.js';

export const EGRESS_ONE_OFFS_EVERY_MS = 60_000;
/** The same for every source not decided yet, as after an upgrade. */
export const EGRESS_ONE_OFFS_ALL_EVERY_MS = 3_600_000;
/** Longer than this, or still running, isn't a one-off. */
export const ONE_OFF_MAX_MS = 10 * 60_000;
/** The minute job looks at sources used this recently. */
const RECENT_MS = 3_600_000;
/** A one-off used again this long after its end: its name came back. */
const BACK_MS = 3 * 60_000;
/** Docker's events are kept 15 days by default: nothing is known of what is older. */
const KNOWN_DAYS = 31;
const DAY_MS = 86_400_000;
const CHUNK = 500;

/**
 * An image as the one-offs are joined by: without tag and digest, so a new version of the same
 * image goes on with what the old one learned. An image without a name is its short id.
 */
export function imageKey(image: string | null | undefined): string | null {
  const text = (image ?? '').trim();
  if (!text || text.length > 512) return null;
  const id = /^(?:sha256:)?([0-9a-f]{12})[0-9a-f]{0,52}$/.exec(text);
  if (id) return `sha256:${id[1]}`;
  const name = text.replace(/@sha256:[0-9a-f]+$/, '');
  // A tag is after the last slash; a colon before it is a registry's port.
  const slash = name.lastIndexOf('/');
  const colon = name.indexOf(':', slash + 1);
  const bare = (colon < 0 ? name : name.slice(0, colon)).replace(/^docker\.io\/(library\/)?/, '');
  // As long as an API source may be.
  return bare && bare.length <= 253 ? bare : null;
}

/** What is known of one run of a source: when it began, when it ended and from what image. */
export interface Run {
  from: number | null;
  to: number | null;
  /** It ended by itself (a Job or pod that finished), however long it ran. */
  finished?: boolean;
  image: string | null;
}

export interface Verdict {
  image: string | null;
  /** Null: not decided (it runs, or nothing is known). */
  oneOff: boolean | null;
  from: number | null;
  to: number | null;
}

/** Decides one source from its runs. */
export function judge(runs: Run[], nowMs: number): Verdict {
  const known = runs.filter((r) => r.from !== null || r.to !== null);
  const image = [...runs].reverse().find((r) => r.image)?.image ?? null;
  if (!known.length) return { image, oneOff: null, from: null, to: null };
  const from = Math.min(...known.map((r) => r.from ?? r.to!));
  const running = known.some((r) => r.to === null);
  if (running) {
    return { image, oneOff: nowMs - from >= ONE_OFF_MAX_MS ? false : null, from, to: null };
  }
  const to = Math.max(...known.map((r) => r.to!));
  const finished = known.length === 1 && known[0]!.finished === true;
  return { image, oneOff: finished || to - from < ONE_OFF_MAX_MS, from, to };
}

type Json = Record<string, unknown>;
export const asJson = (v: unknown): Json =>
  (typeof v === 'string' ? (JSON.parse(v) as Json) : ((v ?? {}) as Json)) ?? {};
/** A stored time in milliseconds: a date, its text, or Unix seconds (a container's creation). */
export const time = (v: unknown): number | null => {
  const t =
    v instanceof Date
      ? v.getTime()
      : typeof v === 'string'
        ? Date.parse(v)
        : typeof v === 'number'
          ? v * 1000
          : Number.NaN;
  // Docker and Go write year 1 for "never".
  return Number.isFinite(t) && t > 0 ? t : null;
};

const ENDS = new Set(['Exited', 'Died', 'Destroyed']);

/** The runs of containers outside Compose, by `host/name`, from Docker's events and the objects. */
async function containerRuns(
  db: Database,
  orgId: string,
  clusterId: string,
  list: { host: string; container: string }[],
  nowMs: number,
): Promise<Map<string, Run[]>> {
  const out = new Map<string, Run[]>();
  const keys = list.map((c) => `Container/${c.host}/${c.container}`);
  const [events, objects] = await Promise.all([
    db
      .selectFrom('k8s_events')
      .select(['involved_key', 'reason', 'message', 'first_ts', 'last_ts'])
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', clusterId)
      .where('day', '>=', new Date(nowMs - KNOWN_DAYS * DAY_MS))
      .where('involved_key', 'in', keys)
      .where('reason', 'in', ['Created', 'Started', ...ENDS])
      .orderBy('last_ts')
      .execute(),
    db
      .selectFrom('objects')
      .select(['node', 'name', 'spec_summary', 'status_summary', 'deleted_at'])
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', clusterId)
      .where('kind', '=', 'DockerContainer')
      .where('name', 'in', [...new Set(list.map((c) => c.container))])
      .execute(),
  ]);
  const seen = new Map<string, Run & { start: number | null }>();
  for (const e of events) {
    const r = seen.get(e.involved_key) ?? { from: null, to: null, start: null, image: null };
    const first = time(e.first_ts)!;
    const last = time(e.last_ts)!;
    if (ENDS.has(e.reason)) r.to = Math.max(r.to ?? 0, last);
    else {
      r.from = Math.min(r.from ?? Infinity, first);
      r.start = Math.max(r.start ?? 0, last);
      const image = /^Created from image (.+)$/.exec(e.message)?.[1];
      if (e.reason === 'Created' && image) r.image = image;
    }
    seen.set(e.involved_key, r);
  }
  for (const [key, r] of seen) {
    // An end before the last start is an earlier run's.
    const ended = r.to !== null && (r.start === null || r.to >= r.start) ? r.to : null;
    out.set(key.slice('Container/'.length), [{ from: r.from, to: ended, image: r.image }]);
  }
  for (const o of objects) {
    const key = `${o.node}/${o.name}`;
    const spec = asJson(o.spec_summary);
    const st = asJson(o.status_summary);
    const image = typeof spec.image === 'string' ? spec.image : null;
    const have = out.get(key);
    if (have) {
      have[0]!.image ??= image;
      continue;
    }
    const over = o.deleted_at !== null || st.state === 'exited' || st.state === 'dead';
    out.set(key, [
      {
        from: time(spec.created_at) ?? time(st.started_at),
        to: over ? (time(st.finished_at) ?? time(o.deleted_at)) : null,
        image,
      },
    ]);
  }
  return out;
}

const firstImage = (spec: Json): string | null => {
  const c = (spec.containers as { image?: string }[] | undefined)?.[0]?.image;
  return typeof c === 'string' ? c : null;
};

/** The runs of pods without a controller and Jobs without a CronJob, by `namespace/kind/name`. */
async function podRuns(
  db: Database,
  orgId: string,
  clusterId: string,
  list: { namespace: string; kind: string; name: string }[],
): Promise<Map<string, Run[]>> {
  const rows = await db
    .selectFrom('objects')
    .select(['kind', 'namespace', 'name', 'spec_summary', 'status_summary', 'deleted_at'])
    .where('org_id', '=', orgId)
    .where('cluster_id', '=', clusterId)
    .where('kind', 'in', ['Pod', 'Job'])
    .where('namespace', 'in', [...new Set(list.map((x) => x.namespace))])
    .where(
      sql<boolean>`coalesce(spec_summary->'workload'->>'name', name) = ANY(${list.map((x) => x.name)}::text[])`,
    )
    .orderBy('created_at')
    .execute();
  const out = new Map<string, Run[]>();
  const add = (key: string, r: Run) => out.set(key, [...(out.get(key) ?? []), r]);
  const images = new Map<string, string>();
  const jobs = new Set(
    rows.filter((r) => r.kind === 'Job').map((r) => `${r.namespace}/Job/${r.name}`),
  );
  for (const r of rows) {
    const spec = asJson(r.spec_summary);
    const st = asJson(r.status_summary);
    const gone = time(r.deleted_at);
    if (r.kind === 'Job') {
      const finished = st.state === 'complete' || st.state === 'failed';
      add(`${r.namespace}/Job/${r.name}`, {
        from: time(st.started_at),
        to: time(st.completed_at) ?? (finished || gone !== null ? gone : null),
        finished,
        image: null,
      });
      continue;
    }
    const w = spec.workload as { kind?: string; name?: string } | undefined;
    if (w?.kind !== 'Pod' && w?.kind !== 'Job') continue;
    const key = `${r.namespace}/${w.kind}/${w.name}`;
    const image = firstImage(spec);
    if (image) images.set(key, image);
    // A Job's own record says when it ran; its pods only say from what image.
    if (w.kind === 'Job' && jobs.has(key)) continue;
    const finished = st.phase === 'Succeeded' || st.phase === 'Failed';
    const ends = ((st.containers as { last_termination?: Json; finished_at?: string }[]) ?? [])
      .map((c) => time(c.finished_at) ?? time(c.last_termination?.finished_at))
      .filter((x): x is number => x !== null);
    const from = time(st.started_at);
    add(key, {
      from,
      to: finished || gone !== null ? (ends.length ? Math.max(...ends) : (gone ?? from)) : null,
      finished,
      image,
    });
  }
  for (const [key, runs] of out) for (const r of runs) r.image ??= images.get(key) ?? null;
  return out;
}

const runKey = (s: SourceIdentity) =>
  s.container !== undefined
    ? `${s.host}/${s.container}`
    : `${s.namespace}/${s.workload_kind}/${s.workload}`;

/** One cluster: decides the sources that could be one-offs and aren't decided yet. */
async function decideCluster(
  db: Database,
  orgId: string,
  cluster: { id: string; kind: string },
  nowMs: number,
  all: boolean,
): Promise<number> {
  const rows = await db
    .selectFrom('egress_sources')
    .select(['source', 'image', 'one_off', 'ran_from', 'ran_to'])
    .where('org_id', '=', orgId)
    .where('cluster_id', '=', cluster.id)
    .where('last_seen', '>=', new Date(nowMs - (all ? KNOWN_DAYS * DAY_MS : RECENT_MS)))
    .where(
      cluster.kind === 'kubernetes'
        ? sql<boolean>`source->>'workload_kind' IN ('Pod', 'Job')`
        : sql<boolean>`source ? 'container'`,
    )
    .where(
      sql<boolean>`(one_off IS NULL OR (one_off AND last_seen > ran_to + ${BACK_MS} * interval '1 millisecond'))`,
    )
    .execute();
  let changed = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows
      .slice(i, i + CHUNK)
      .map((r) => ({ ...r, source: asJson(r.source) as SourceIdentity }));
    const runs =
      cluster.kind === 'kubernetes'
        ? await podRuns(
            db,
            orgId,
            cluster.id,
            chunk.map((r) => ({
              namespace: r.source.namespace!,
              kind: r.source.workload_kind!,
              name: r.source.workload!,
            })),
          )
        : await containerRuns(
            db,
            orgId,
            cluster.id,
            chunk.map((r) => ({ host: r.source.host!, container: r.source.container! })),
            nowMs,
          );
    const found: SourceIdentity[] = [];
    for (const r of chunk) {
      const v = judge(runs.get(runKey(r.source)) ?? [], nowMs);
      const image = imageKey(v.image) ?? r.image;
      const oneOff = v.oneOff ?? (r.one_off ? false : null);
      if (image === r.image && oneOff === r.one_off && v.to === time(r.ran_to)) continue;
      await db
        .updateTable('egress_sources')
        .set({
          image,
          one_off: oneOff,
          ran_from: v.from === null ? null : new Date(v.from),
          ran_to: v.to === null ? null : new Date(v.to),
        })
        .where('org_id', '=', orgId)
        .where('cluster_id', '=', cluster.id)
        .where(sql<boolean>`source = ${JSON.stringify(r.source)}::jsonb`)
        .execute();
      changed++;
      if (oneOff !== r.one_off) found.push(r.source);
    }
    // A mark for the image covers this run too, now that the run is known to be one of its.
    await syncExpected(db, orgId, cluster.id, found);
  }
  return changed;
}

/** Every minute for what was used in the last hour; `all`: whatever can still be known. */
export function runEgressOneOffs(
  deps: EgressDeps,
  nowMs: number,
  all = false,
): Promise<EgressReport> {
  return eachCluster(deps, all ? 'one-offs-all' : 'one-offs', (orgId, cluster) =>
    decideCluster(deps.db, orgId, cluster, nowMs, all),
  );
}

// ------------------------------------------------------------------------------ reading

export interface OneOff {
  image: string | null;
  oneOff: boolean | null;
  from: Date | null;
  to: Date | null;
}

/** What is known of the sources that are, or may yet be, one-offs, by `identityKey`. */
export async function loadOneOffs(
  db: Database,
  orgId: string,
  clusterId: string,
  since: Date,
): Promise<Map<string, OneOff>> {
  const rows = await db
    .selectFrom('egress_sources')
    .select(['source', 'image', 'one_off', 'ran_from', 'ran_to'])
    .where('org_id', '=', orgId)
    .where('cluster_id', '=', clusterId)
    .where('last_seen', '>=', since)
    .where((eb) => eb.or([eb('image', 'is not', null), eb('one_off', '=', true)]))
    .execute();
  return new Map(
    rows.map((r) => [
      identityKey(asJson(r.source) as SourceIdentity),
      { image: r.image, oneOff: r.one_off, from: r.ran_from, to: r.ran_to },
    ]),
  );
}

/**
 * The image's identity of a source that is a one-off or may turn out to be one (it runs now):
 * for "shut on purpose", which can't wait until the run is over. Null for the rest.
 */
export const maybeJoined = (
  source: SourceIdentity,
  o: OneOff | undefined,
): SourceIdentity | null =>
  o?.image && o.oneOff !== false ? imageIdentity(o.image, source.namespace) : null;

/** What an image has learned: since when it is known, and each of its destinations. */
export interface ImageHistory {
  /** The first of its runs. */
  first: Date;
  /** `destination\0port` → first seen by any of its runs, and whether that was "before". */
  destinations: Map<string, { first: Date; before: boolean }>;
}

/** The joined history of the cluster's one-offs, by `identityKey` of the image's identity. */
export async function imageHistory(
  db: Database,
  orgId: string,
  clusterId: string,
): Promise<Map<string, ImageHistory>> {
  const rows = await sql<{
    image: string;
    namespace: string | null;
    source_first: Date;
    destination: string;
    port: number;
    first: Date;
    before: boolean;
  }>`
    WITH joined AS (
      SELECT source, image, source->>'namespace' AS namespace,
             min(first_seen) OVER (PARTITION BY image, source->>'namespace') AS source_first
        FROM egress_sources
       WHERE org_id = ${orgId} AND cluster_id = ${clusterId} AND one_off AND image IS NOT NULL
    )
    SELECT j.image, j.namespace, j.source_first, d.destination, d.port,
           min(d.first_seen) AS first,
           (array_agg(d.first_seen_before ORDER BY d.first_seen))[1] AS before
      FROM joined j
      JOIN egress_destinations d ON d.cluster_id = ${clusterId} AND d.org_id = ${orgId}
       AND d.source = j.source AND d.destination_class IN ('name', 'public_network')
     GROUP BY j.image, j.namespace, j.source_first, d.destination, d.port`.execute(db);
  const out = new Map<string, ImageHistory>();
  for (const r of rows.rows) {
    const key = identityKey(imageIdentity(r.image, r.namespace ?? undefined));
    const h = out.get(key) ?? { first: new Date(r.source_first), destinations: new Map() };
    h.destinations.set(`${r.destination}\u0000${r.port}`, {
      first: new Date(r.first),
      before: r.before,
    });
    out.set(key, h);
  }
  return out;
}
