// SPDX-License-Identifier: AGPL-3.0-only
// Uptime monitors a seed file adds (ADR-290): how the read-only live demo, which refuses every
// change, gets its monitors. Agent checks only (the demo has no prober), each from a cluster's
// integrations collector (Kubernetes) or a server's (Server fleets), added once that collector
// reports, under the same rules as POST /uptime/monitors. A monitor is matched by its name and
// never overwritten: one with the same name already there is left as it is.
import { Type, type Static } from 'typebox';
import type { Database } from '../../db/index.js';
import { ClusterKindInput, normalizeKind } from '../clusters/schemas.js';
import { DOWN_AFTER, INTERVALS, insertMonitor } from '../uptime/service.js';
import { KINDS, parseTarget, TargetError } from '../uptime/target.js';
import type { ServedBy } from '../uptime/why.js';

const Name = Type.String({ minLength: 1, maxLength: 253 });
/** One of these values, typed as their union (a mapped array would type as `never`). */
const lits = <T extends readonly (string | number)[]>(values: T) =>
  Type.Union(values.map((v) => Type.Literal(v))) as unknown as ReturnType<
    typeof Type.Unsafe<T[number]>
  >;

const SeedServedBySchema = Type.Union([
  Type.Object(
    { kind: Type.Literal('workload'), namespace: Name, workloadKind: Name, name: Name },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('service'), namespace: Name, name: Name },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Union([Type.Literal('unit'), Type.Literal('process'), Type.Literal('container')]),
      host: Name,
      name: Name,
    },
    { additionalProperties: false },
  ),
]);

export const SeedMonitorSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 80 }),
    kind: lits(KINDS),
    target: Type.String({ minLength: 1, maxLength: 2048 }),
    /** The word a keyword monitor looks for. */
    keyword: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    intervalS: Type.Optional(lits(INTERVALS)),
    downAfter: Type.Optional(lits(DOWN_AFTER)),
    /** The cluster or fleet whose collector checks it: by kind, and by name or id. */
    clusterKind: ClusterKindInput,
    cluster: Type.Optional(Name),
    /** Server fleets: the server whose collector checks it. Kubernetes has one collector. */
    host: Type.Optional(Name),
    /** The thing that serves it, in the same cluster or fleet (its Why). */
    servedBy: Type.Optional(SeedServedBySchema),
  },
  { additionalProperties: false },
);
export type SeedMonitor = Static<typeof SeedMonitorSchema>;

export const SeedUptimeSchema = Type.Object(
  { monitors: Type.Array(SeedMonitorSchema, { maxItems: 20 }) },
  { additionalProperties: false },
);
export type SeedUptime = Static<typeof SeedUptimeSchema>;

export interface SeedUptimeResult {
  created: string[];
  /** Waiting for their cluster or its collector: tried again later. */
  pending: string[];
  failed: { name: string; reason: string }[];
}

export interface SeedUptimeLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

/** Adds each seeded monitor whose collector reports and that isn't there yet; safe to repeat. */
export async function applySeedUptime(
  db: Database,
  seed: SeedUptime,
  notify: (clusterId: string) => void,
  log: SeedUptimeLogger,
): Promise<SeedUptimeResult> {
  const result: SeedUptimeResult = { created: [], pending: [], failed: [] };
  if (seed.monitors.length === 0) return result;
  const org = await db
    .selectFrom('orgs')
    .select('id')
    .orderBy('created_at')
    .limit(1)
    .executeTakeFirst();
  if (!org) {
    result.pending = seed.monitors.map((m) => m.name);
    return result;
  }
  const [clusters, collectors, existing] = await Promise.all([
    db.selectFrom('clusters').select(['id', 'name', 'kind']).where('org_id', '=', org.id).execute(),
    db
      .selectFrom('integration_collectors')
      .select(['cluster_id', 'host'])
      .where('org_id', '=', org.id)
      .execute(),
    db.selectFrom('uptime_monitors').select('name').where('org_id', '=', org.id).execute(),
  ]);
  const names = new Set(existing.map((m) => m.name));
  const touched = new Set<string>();
  for (const m of seed.monitors) {
    if (names.has(m.name)) continue;
    let parsed;
    try {
      parsed = parseTarget(m.kind, m.target);
    } catch (err) {
      if (!(err instanceof TargetError)) throw err;
      result.failed.push({ name: m.name, reason: err.message });
      continue;
    }
    if (m.kind === 'keyword' && !m.keyword) {
      result.failed.push({ name: m.name, reason: 'a keyword monitor needs its keyword' });
      continue;
    }
    const kind = normalizeKind(m.clusterKind);
    const cluster = clusters.find(
      (c) => c.kind === kind && (m.cluster === undefined || [c.id, c.name].includes(m.cluster)),
    );
    const host = kind === 'kubernetes' ? '' : (m.host ?? '').trim();
    if (!cluster || !collectors.some((c) => c.cluster_id === cluster.id && c.host === host)) {
      result.pending.push(m.name);
      continue;
    }
    const servedBy = m.servedBy ? ({ ...m.servedBy, clusterId: cluster.id } as ServedBy) : null;
    await insertMonitor(db, org.id, null, {
      name: m.name,
      kind: m.kind,
      target: parsed.target,
      host: parsed.host,
      intervalS: m.intervalS ?? 60,
      timeoutS: 10,
      downAfter: m.downAfter ?? 2,
      expectMin: 200,
      expectMax: 399,
      keyword: m.kind === 'keyword' ? m.keyword!.trim() : null,
      checker: 'agent',
      checkerClusterId: cluster.id,
      checkerHost: host,
      channelIds: [],
      servedBy,
    });
    names.add(m.name);
    touched.add(cluster.id);
    result.created.push(m.name);
  }
  for (const id of touched) notify(id);
  if (result.created.length) log.info({ monitors: result.created }, 'seed: uptime monitors added');
  for (const f of result.failed) log.warn(f, 'seed: uptime monitor not added');
  return result;
}
