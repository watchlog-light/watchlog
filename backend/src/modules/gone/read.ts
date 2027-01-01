// SPDX-License-Identifier: AGPL-3.0-only
// What something was that is gone (ADR-367): a container, a pod or a workload whose page was
// opened after its end. Put together from what is kept anyway: Docker's and Kubernetes' events
// (15 days), the objects that were deleted, and the egress inventory (90 days), which also says
// what it tried to reach. What isn't known is null, and the page leaves it out. Time comes from
// the caller.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import type { ClusterScope, VictoriaQueryClient } from '../../lib/victoria.js';
import { identityKey } from '../egress/expected.js';
import { SOURCE_LABELS, type ClusterKind, type SourceIdentity } from '../egress/inventory.js';
import { asJson, imageKey, loadOneOffs, time } from '../egress/one-offs.js';
import { placeOf, type Place } from '../egress/places.js';
import type { DestinationClass } from '../egress/inventory.js';
import { escapeLabelValue } from '../query/catalog.js';
import type { PodSpec, PodStatus } from '../kubernetes/views.js';

const DAY_MS = 86_400_000;
/** As far back as anything of it may be kept. */
const LOOKBACK_MS = 31 * DAY_MS;
/** The places listed; the count has them all. */
const PLACES_MAX = 5;

export type GoneAsk =
  | { kind: 'container'; host: string; name: string }
  | { kind: 'pod'; namespace: string; name: string }
  | { kind: 'workload'; namespace: string; workloadKind: string; name: string }
  | { kind: 'unit'; host: string; workloadKind: 'Service' | 'ProcessGroup'; name: string };

export interface Gone {
  name: string;
  /** Its server, or its namespace. */
  where: string;
  /** Deployment, Service, ...; null for a container or a pod. */
  workloadKind: string | null;
  image: string | null;
  compose: { project: string; service: string | null } | null;
  /** The workload a pod belonged to. */
  owner: { kind: string; name: string } | null;
  from: string | null;
  to: string | null;
  /** How long its last run took. */
  ranMs: number | null;
  end: {
    /** exited: by itself; stopped: somebody stopped it; killed: by a signal; memory: no memory left. */
    how: 'exited' | 'stopped' | 'killed' | 'memory' | 'finished' | 'failed' | 'deleted';
    code: number | null;
  } | null;
  /** What it talked to or tried; null when that isn't known (a pod of a workload: see there). */
  tried: {
    count: number;
    places: {
      key: string;
      name: string;
      kind: Place['kind'];
      port: number;
      /** null: no counters of that time. */
      through: boolean | null;
    }[];
  } | null;
  /** More of the same image that day, on the same server or in the same namespace. */
  alike: number;
  /** The Egress page shows it among the one-offs, for this range. */
  onMap: { range: '24h' | '7d' | '30d'; runs: number } | null;
}

export interface GoneCluster {
  id: string;
  kind: ClusterKind;
  scope: ClusterScope;
}

interface Ctx {
  db: Database;
  victoria: Pick<VictoriaQueryClient, 'query'> | null;
  orgId: string;
  cluster: GoneCluster;
  nowMs: number;
}

const dayOf = (ms: number) => new Date(Math.floor(ms / DAY_MS) * DAY_MS);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const signalled = (code: number | null) => code !== null && code > 128 && code < 160;

/** Null: nothing is known of it (or it is still there). */
export async function readGone(ctx: Ctx, ask: GoneAsk): Promise<Gone | null> {
  switch (ask.kind) {
    case 'container':
      return ctx.cluster.kind === 'server' ? goneContainer(ctx, ask) : null;
    case 'pod':
      return ctx.cluster.kind === 'kubernetes' ? gonePod(ctx, ask) : null;
    case 'workload':
      return ctx.cluster.kind === 'kubernetes' ? goneWorkload(ctx, ask) : null;
    case 'unit':
      return ctx.cluster.kind === 'server' ? goneUnit(ctx, ask) : null;
  }
}

/** Its events by reason: the first and last time of each, and the newest message. */
async function eventsOf(ctx: Ctx, key: string) {
  const rows = await ctx.db
    .selectFrom('k8s_events')
    .select(['reason', 'message', 'first_ts', 'last_ts'])
    .where('org_id', '=', ctx.orgId)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('day', '>=', dayOf(ctx.nowMs - LOOKBACK_MS))
    .where('involved_key', '=', key)
    .orderBy('last_ts')
    .execute();
  const out = new Map<string, { first: number; last: number; message: string }>();
  for (const r of rows) {
    const have = out.get(r.reason);
    out.set(r.reason, {
      first: Math.min(have?.first ?? Infinity, r.first_ts.getTime()),
      last: r.last_ts.getTime(),
      message: r.message,
    });
  }
  return out;
}

async function goneContainer(ctx: Ctx, ask: { host: string; name: string }): Promise<Gone | null> {
  const source: SourceIdentity = { host: ask.host, container: ask.name };
  const [events, object] = await Promise.all([
    eventsOf(ctx, `Container/${ask.host}/${ask.name}`),
    ctx.db
      .selectFrom('objects')
      .select(['spec_summary', 'status_summary', 'deleted_at'])
      .where('org_id', '=', ctx.orgId)
      .where('cluster_id', '=', ctx.cluster.id)
      .where('kind', '=', 'DockerContainer')
      .where('node', '=', ask.host)
      .where('name', '=', ask.name)
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst(),
  ]);
  if (object && !object.deleted_at) return null;
  const spec = asJson(object?.spec_summary) as {
    image?: string;
    compose_project?: string;
    compose_service?: string;
    created_at?: number;
  };
  const st = asJson(object?.status_summary) as {
    started_at?: string;
    finished_at?: string;
    exit_code?: number;
    oom_killed?: boolean;
  };
  const exit = [events.get('Exited'), events.get('Died')]
    .filter((e) => e !== undefined)
    .sort((a, b) => b.last - a.last)[0];
  const from =
    events.get('Started')?.last ??
    time(st.started_at) ??
    events.get('Created')?.last ??
    time(spec.created_at);
  const ended =
    exit?.last ?? time(st.finished_at) ?? events.get('Destroyed')?.last ?? time(object?.deleted_at);
  const to = ended !== null && (from === null || ended >= from) ? ended : null;
  const service = spec.compose_project
    ? { compose_project: spec.compose_project, compose_service: spec.compose_service ?? '' }
    : null;
  const tried = await triedOf(ctx, service?.compose_service ? service : source, from, to);
  const image =
    /^Created from image (.+)$/.exec(events.get('Created')?.message ?? '')?.[1] ??
    spec.image ??
    tried?.image ??
    (await imageFromMetrics(ctx, ask));
  if (!events.size && !object && !tried) return null;
  const said = /^Exited with code (\d+)$/.exec(exit?.message ?? '')?.[1];
  const code = said !== undefined ? Number(said) : to !== null ? (st.exit_code ?? null) : null;
  const near = (reason: string) => {
    const e = events.get(reason);
    return !!e && to !== null && Math.abs(e.last - to) < 120_000;
  };
  const how = near('OOMKilled')
    ? 'memory'
    : near('Stopped')
      ? 'stopped'
      : signalled(code)
        ? 'killed'
        : code !== null
          ? 'exited'
          : null;
  const created = events.get('Created');
  const alike = created && !spec.compose_project ? await alikeContainers(ctx, ask, created) : 0;
  return {
    name: ask.name,
    where: ask.host,
    workloadKind: null,
    image: image ?? null,
    compose: spec.compose_project
      ? { project: spec.compose_project, service: spec.compose_service ?? null }
      : null,
    owner: null,
    from: iso(from ?? tried?.first ?? null),
    to: iso(to ?? tried?.last ?? null),
    ranMs: from !== null && to !== null ? to - from : null,
    end: how ? { how, code } : null,
    tried: tried?.tried ?? null,
    alike,
    onMap: await onMap(ctx, source, tried?.image ?? imageKey(image)),
  };
}

/** How many other containers were made from the same image on the same server, that day. */
async function alikeContainers(
  ctx: Ctx,
  ask: { host: string; name: string },
  created: { last: number; message: string },
): Promise<number> {
  const r = await ctx.db
    .selectFrom('k8s_events')
    .select((eb) => eb.fn.count(eb.ref('involved_name')).distinct().as('n'))
    .where('org_id', '=', ctx.orgId)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('day', '=', dayOf(created.last))
    .where('host', '=', ask.host)
    .where('involved_kind', '=', 'Container')
    .where('reason', '=', 'Created')
    .where('message', '=', created.message)
    .where('involved_name', '<>', ask.name)
    .executeTakeFirst();
  return Number(r?.n ?? 0);
}

/** The image label of its last state sample, for one older than Docker's events. */
async function imageFromMetrics(ctx: Ctx, ask: { host: string; name: string }) {
  if (!ctx.victoria) return null;
  const sel = `host="${escapeLabelValue(ask.host)}", container="${escapeLabelValue(ask.name)}"`;
  const series = await ctx.victoria
    .query(
      ctx.cluster.scope,
      `topk(1, tlast_over_time(watchlog_container_state{${sel}, image!=""}[30d])) by (container)`,
      ctx.nowMs / 1000,
    )
    .catch(() => []);
  return series[0]?.labels.image ?? null;
}

async function gonePod(ctx: Ctx, ask: { namespace: string; name: string }): Promise<Gone | null> {
  const row = await ctx.db
    .selectFrom('objects')
    .select(['spec_summary', 'status_summary', 'deleted_at'])
    .where('org_id', '=', ctx.orgId)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('kind', '=', 'Pod')
    .where('namespace', '=', ask.namespace)
    .where('name', '=', ask.name)
    .orderBy('updated_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row && !row.deleted_at) return null;
  const spec = asJson(row?.spec_summary) as unknown as PodSpec;
  const st = asJson(row?.status_summary) as unknown as PodStatus;
  const bare = spec.workload?.kind === 'Pod' || !spec.workload;
  const source = { namespace: ask.namespace, workload_kind: 'Pod', workload: ask.name };
  const from = time(st.started_at) ?? time(spec.created_at);
  const ends = (st.containers ?? []).flatMap((c) => {
    const at = c.state === 'terminated' ? time(c.last_termination?.finished_at) : null;
    return at === null ? [] : [at];
  });
  const to = ends.length ? Math.max(...ends) : time(row?.deleted_at);
  const tried = bare ? await triedOf(ctx, source, from, to) : null;
  if (!row && !tried) return null;
  // The container that ended worst says how the pod ended.
  const over = (st.containers ?? []).filter((c) => !c.init && c.state === 'terminated');
  const worst = over.sort((a, b) => (b.exit_code ?? 0) - (a.exit_code ?? 0))[0];
  const code = worst?.exit_code ?? null;
  const end: Gone['end'] =
    worst?.reason === 'OOMKilled'
      ? { how: 'memory', code }
      : st.phase === 'Succeeded'
        ? { how: 'finished', code }
        : st.phase === 'Failed'
          ? { how: 'failed', code }
          : row
            ? { how: 'deleted', code: null }
            : null;
  const image = spec.containers?.[0]?.image ?? tried?.image ?? null;
  return {
    name: ask.name,
    where: ask.namespace,
    workloadKind: null,
    image,
    compose: null,
    owner: bare ? null : spec.workload!,
    from: iso(from ?? tried?.first ?? null),
    to: iso(to ?? tried?.last ?? null),
    ranMs: from !== null && to !== null && to >= from ? to - from : null,
    end,
    tried: tried?.tried ?? null,
    alike: bare ? await alikeRuns(ctx, ask.namespace, 'Pod', ask.name, image, from) : 0,
    onMap: bare ? await onMap(ctx, source, tried?.image ?? imageKey(image)) : null,
  };
}

async function goneWorkload(
  ctx: Ctx,
  ask: { namespace: string; workloadKind: string; name: string },
): Promise<Gone | null> {
  const source = {
    namespace: ask.namespace,
    workload_kind: ask.workloadKind,
    workload: ask.name,
  };
  const row = await ctx.db
    .selectFrom('objects')
    .select(['spec_summary', 'status_summary', 'deleted_at'])
    .where('org_id', '=', ctx.orgId)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('kind', '=', ask.workloadKind)
    .where('namespace', '=', ask.namespace)
    .where('name', '=', ask.name)
    .orderBy('updated_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row && !row.deleted_at) return null;
  const spec = asJson(row?.spec_summary) as {
    containers?: { image?: string }[];
    created_at?: string;
  };
  const st = asJson(row?.status_summary) as {
    state?: string;
    started_at?: string;
    completed_at?: string;
  };
  const from = time(st.started_at) ?? time(spec.created_at);
  const gone = time(row?.deleted_at);
  const job = ask.workloadKind === 'Job';
  const done = st.state === 'complete' || st.state === 'failed';
  const to = (job ? time(st.completed_at) : null) ?? gone;
  const tried = await triedOf(ctx, source, from, to);
  if (!row && !tried) return null;
  const image =
    spec.containers?.[0]?.image ?? tried?.image ?? (job ? await jobImage(ctx, ask) : null);
  return {
    name: ask.name,
    where: ask.namespace,
    workloadKind: ask.workloadKind,
    image,
    compose: null,
    owner: null,
    from: iso(from ?? tried?.first ?? null),
    to: iso(to ?? tried?.last ?? null),
    ranMs: from !== null && to !== null && to >= from ? to - from : null,
    end: !row
      ? null
      : job && done
        ? { how: st.state === 'failed' ? 'failed' : 'finished', code: null }
        : { how: 'deleted', code: null },
    tried: tried?.tried ?? null,
    alike: job ? await alikeRuns(ctx, ask.namespace, 'Job', ask.name, image, from) : 0,
    onMap: job ? await onMap(ctx, source, tried?.image ?? imageKey(image)) : null,
  };
}

/** A service or a process group: nothing keeps it once it is gone but its traffic and events. */
async function goneUnit(
  ctx: Ctx,
  ask: { host: string; workloadKind: 'Service' | 'ProcessGroup'; name: string },
): Promise<Gone | null> {
  const source = { host: ask.host, workload_kind: ask.workloadKind, workload: ask.name };
  const [tried, events] = await Promise.all([
    triedOf(ctx, source, null, null),
    eventsOf(ctx, `${ask.workloadKind}/${ask.host}/${ask.name}`),
  ]);
  if (!tried && !events.size) return null;
  const last = Math.max(0, ...[...events.values()].map((e) => e.last));
  const stopped = events.get('Stopped');
  return {
    name: ask.name,
    where: ask.host,
    workloadKind: ask.workloadKind,
    image: null,
    compose: null,
    owner: null,
    from: iso(tried?.first ?? null),
    to: iso(last || tried?.last || null),
    ranMs: null,
    end: stopped && stopped.last === last ? { how: 'stopped', code: null } : null,
    tried: tried?.tried ?? null,
    alike: 0,
    onMap: null,
  };
}

/** The image of a Job's pods: the Job's own record doesn't name it. */
async function jobImage(ctx: Ctx, ask: { namespace: string; name: string }) {
  const row = await ctx.db
    .selectFrom('objects')
    .select(sql<string | null>`spec_summary->'containers'->0->>'image'`.as('image'))
    .where('org_id', '=', ctx.orgId)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('kind', '=', 'Pod')
    .where('namespace', '=', ask.namespace)
    .where(sql<boolean>`spec_summary->'workload'->>'kind' = 'Job'`)
    .where(sql<boolean>`spec_summary->'workload'->>'name' = ${ask.name}`)
    .limit(1)
    .executeTakeFirst();
  return row?.image ?? null;
}

/** Other bare pods, or other Jobs, of the same image in the same namespace, that day. */
async function alikeRuns(
  ctx: Ctx,
  namespace: string,
  kind: 'Pod' | 'Job',
  name: string,
  image: string | null,
  from: number | null,
): Promise<number> {
  if (!image || from === null) return 0;
  const day = dayOf(from);
  const r = await ctx.db
    .selectFrom('objects')
    .select(sql<string>`count(DISTINCT spec_summary->'workload'->>'name')`.as('n'))
    .where('org_id', '=', ctx.orgId)
    .where('cluster_id', '=', ctx.cluster.id)
    .where('kind', '=', 'Pod')
    .where('namespace', '=', namespace)
    .where(sql<boolean>`spec_summary->'workload'->>'kind' = ${kind}`)
    .where(sql<boolean>`spec_summary->'workload'->>'name' <> ${name}`)
    .where(sql<boolean>`spec_summary->'containers'->0->>'image' = ${image}`)
    .where(
      sql<boolean>`(spec_summary->>'created_at')::timestamptz >= ${day}
        AND (spec_summary->>'created_at')::timestamptz < ${new Date(day.getTime() + DAY_MS)}`,
    )
    .executeTakeFirst();
  return Number(r?.n ?? 0);
}

/** The range in which the Egress page shows it among the one-offs, and how many it has then. */
async function onMap(
  ctx: Ctx,
  source: SourceIdentity,
  image: string | null,
): Promise<Gone['onMap']> {
  if (!image) return null;
  const all = await loadOneOffs(
    ctx.db,
    ctx.orgId,
    ctx.cluster.id,
    new Date(ctx.nowMs - 30 * DAY_MS),
  );
  const me = all.get(identityKey(source));
  if (!me?.oneOff || !me.to) return null;
  // An hour of room: the page is still open when the day it opens on has moved on.
  const age = ctx.nowMs - me.to.getTime() + 3_600_000;
  const range = age < DAY_MS ? '24h' : age < 7 * DAY_MS ? '7d' : '30d';
  const since = ctx.nowMs - { '24h': 1, '7d': 7, '30d': 30 }[range] * DAY_MS;
  const runs = [...all.values()].filter(
    (o) => o.oneOff && o.image === me.image && (o.to?.getTime() ?? 0) >= since,
  ).length;
  return { range, runs };
}

/** What the inventory has of a source, and whether each place ever let it through. */
async function triedOf(
  ctx: Ctx,
  source: SourceIdentity,
  from: number | null,
  to: number | null,
): Promise<{
  tried: NonNullable<Gone['tried']>;
  image: string | null;
  first: number;
  last: number;
} | null> {
  const key = JSON.stringify(source);
  const [rows, kept] = await Promise.all([
    ctx.db
      .selectFrom('egress_destinations')
      .select(['destination', 'port', 'destination_class', 'first_seen', 'last_seen'])
      .where('org_id', '=', ctx.orgId)
      .where('cluster_id', '=', ctx.cluster.id)
      .where(sql<boolean>`source = ${key}::jsonb`)
      .orderBy('last_seen', 'desc')
      .limit(500)
      .execute(),
    ctx.db
      .selectFrom('egress_sources')
      .select(['image', 'first_seen', 'last_seen'])
      .where('org_id', '=', ctx.orgId)
      .where('cluster_id', '=', ctx.cluster.id)
      .where(sql<boolean>`source = ${key}::jsonb`)
      .executeTakeFirst(),
  ]);
  if (!kept || !rows.length) return null;
  const counted = await countersOf(ctx, source, from ?? kept.first_seen.getTime(), to);
  const places = new Map<
    string,
    { place: Place; port: number; through: boolean | null; own: boolean }
  >();
  for (const r of rows) {
    const c = counted.get(`${r.destination}\u0000${r.port}`);
    const own = c?.own === true;
    const p = own
      ? { ...placeOf(r.destination, 'public_network'), key: `own:${r.port}`, kind: 'own' as const }
      : placeOf(r.destination, r.destination_class as DestinationClass);
    const through = c ? c.through > 0 || c.failed === 0 : null;
    const have = places.get(p.key);
    if (have) have.through = have.through === true || through === true ? true : have.through;
    else places.set(p.key, { place: p, port: r.port, through, own });
  }
  // What never let it through says most, then a name people know.
  const list = [...places.values()].sort(
    (a, b) =>
      Number(b.through === false) - Number(a.through === false) ||
      Number(b.place.kind === 'known') - Number(a.place.kind === 'known'),
  );
  return {
    image: kept.image,
    first: kept.first_seen.getTime(),
    last: kept.last_seen.getTime(),
    tried: {
      count: list.length,
      places: list.slice(0, PLACES_MAX).map((x) => ({
        key: x.place.key,
        name: x.place.name,
        kind: x.place.kind,
        port: x.port,
        through: x.through,
      })),
    },
  };
}

/** Its handshakes that completed and failed, per destination and port, while it ran. */
async function countersOf(ctx: Ctx, source: SourceIdentity, from: number, to: number | null) {
  const out = new Map<string, { through: number; failed: number; own: boolean }>();
  if (!ctx.victoria) return out;
  const at = Math.min(ctx.nowMs, (to ?? ctx.nowMs) + 5 * 60_000) / 1000;
  const window = Math.min(30 * 86_400, Math.max(600, Math.ceil(at - from / 1000) + 300));
  const labels = new Set(SOURCE_LABELS[ctx.cluster.kind].split(', '));
  const sel = Object.entries(source)
    .filter(([k]) => labels.has(k))
    .map(([k, v]) => `${k}="${escapeLabelValue(v)}"`)
    .join(', ');
  const ask = (metric: string, by: string) =>
    ctx
      .victoria!.query(
        ctx.cluster.scope,
        `sum by (${by}) (increase(${metric}{dst_kind=~"external|internet", ${sel}}[${window}s]))`,
        at,
      )
      .catch(() => []);
  const [all, failed, through] = await Promise.all([
    ask('watchlog_flow_connections_total', 'dst_kind, dst, dst_port, dst_own'),
    ask('watchlog_flow_connect_failed_total', 'dst_kind, dst, dst_port'),
    ask('watchlog_flow_connect_latency_seconds_count', 'dst_kind, dst, dst_port'),
  ]);
  const of = (l: Record<string, string>) => {
    const internet = l.dst_kind === 'internet';
    const k = `${internet ? 'Internet' : l.dst}\u0000${internet ? 0 : Number(l.dst_port ?? 0)}`;
    const have = out.get(k) ?? { through: 0, failed: 0, own: false };
    out.set(k, have);
    return have;
  };
  for (const s of all) if (s.labels.dst_own === 'true') of(s.labels).own = true;
  for (const s of failed) of(s.labels).failed += Math.round(s.points[0]?.[1] ?? 0);
  for (const s of through) of(s.labels).through += Math.round(s.points[0]?.[1] ?? 0);
  return out;
}
