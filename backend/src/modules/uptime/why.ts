// SPDX-License-Identifier: AGPL-3.0-only
// "Served by" and the "Why" (ADR-290). A monitor can be linked to one thing: a Kubernetes
// workload or Service, a server's service, process group or container, or an application.
// While a linked monitor is down, Probable cause is asked about that thing; a likely or
// possible cause is the monitor's Why, kept on the open incident (and the incident keeps it
// once it ends, as ADR-280 keeps alerts' causes). No new cause rules: the thing is asked as
// GET /causes would be asked about it:
//   - a workload, a container, an application: as themselves;
//   - a Kubernetes Service: the workload behind its ready endpoints;
//   - a server's service or process group: its firing alert, when it has one (ADR-213).
import { sql } from 'kysely';
import { headlineText } from '@watchlog/cause-words';
import type { Database } from '../../db/index.js';
import type { CausesAnswer } from '../causes/engine.js';
import type { ListJob } from '../causes/likely.js';
import type { Facts, Sentence } from '../causes/types.js';

/** Where a suggestion came from; absent when a person picked the thing. */
export type ServedBySource = 'ingress' | 'traefik' | 'nginx';

export type ServedBy = (
  | { kind: 'workload'; clusterId: string; namespace: string; workloadKind: string; name: string }
  | { kind: 'service'; clusterId: string; namespace: string; name: string }
  | { kind: 'unit' | 'process' | 'container'; clusterId: string; host: string; name: string }
  | { kind: 'application'; clusterId: string; id: string }
) & { source?: ServedBySource };

export const SERVED_BY_KINDS = [
  'workload',
  'service',
  'unit',
  'process',
  'container',
  'application',
] as const;

/** The kinds each cluster kind has. */
export const SERVED_BY_PLATFORM: Record<ServedBy['kind'], 'kubernetes' | 'server' | 'any'> = {
  workload: 'kubernetes',
  service: 'kubernetes',
  unit: 'server',
  process: 'server',
  container: 'server',
  application: 'any',
};

/** A step of the Why's chain, short: what the pages draw as "because" links. */
export interface WhyStep {
  code: string;
  facts: Facts;
  name: string;
  kind: string;
}

export interface UptimeWhy {
  /** `none`: asked, and nothing explains it yet (asked again a minute later). */
  state: 'likely' | 'possible' | 'none';
  /** The headline in English, times in UTC: the alert's message. Empty for `none`. */
  text: string;
  /** The headline (causes.headline.<code>), for the pages to word in the reader's language. */
  headline: Sentence | null;
  /** GET /causes?cluster=<clusterId>&subject=<subject>: the whole answer ("Open the cause"). */
  subject: string;
  clusterId: string;
  /** The cause's chain, the symptom first, where it starts last (at most 4 steps). */
  chain: WhyStep[];
  /** When it was worked out, ms. */
  at: number;
}

/** A down monitor's Why is asked again this often while nothing better is known. */
export const WHY_EVERY_MS = 60_000;

/** How the Why is asked: the worker's in-process causes (alerts/likely-cause.ts's WorkOut). */
export type WhyAsk = (orgId: string, jobs: ListJob[]) => Promise<(CausesAnswer | undefined)[]>;

const asString = (v: unknown, max = 253) =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;

/** A stored `served_by` value, checked; null when it is absent or malformed. */
export function servedByOf(raw: unknown): ServedBy | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const clusterId = asString(r.clusterId, 36);
  const source: { source?: ServedBySource } =
    r.source === 'ingress' || r.source === 'traefik' || r.source === 'nginx'
      ? { source: r.source }
      : {};
  if (!clusterId) return null;
  switch (r.kind) {
    case 'workload': {
      const namespace = asString(r.namespace);
      const workloadKind = asString(r.workloadKind, 40);
      const name = asString(r.name);
      return namespace && workloadKind && name
        ? { kind: 'workload', clusterId, namespace, workloadKind, name, ...source }
        : null;
    }
    case 'service': {
      const namespace = asString(r.namespace);
      const name = asString(r.name);
      return namespace && name ? { kind: 'service', clusterId, namespace, name, ...source } : null;
    }
    case 'unit':
    case 'process':
    case 'container': {
      const host = asString(r.host);
      const name = asString(r.name);
      return host && name ? { kind: r.kind, clusterId, host, name, ...source } : null;
    }
    case 'application': {
      const id = asString(r.id, 36);
      return id ? { kind: 'application', clusterId, id, ...source } : null;
    }
    default:
      return null;
  }
}

/** The workload behind a Kubernetes Service's ready endpoints (the agent sends them). */
async function serviceWorkload(
  db: Database,
  s: Extract<ServedBy, { kind: 'service' }>,
): Promise<{ kind: string; name: string } | null> {
  const row = await db
    .selectFrom('objects')
    .select('status_summary')
    .where('cluster_id', '=', s.clusterId)
    .where('kind', '=', 'Service')
    .where('namespace', '=', s.namespace)
    .where('name', '=', s.name)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  const list = (row?.status_summary as { workloads?: unknown } | undefined)?.workloads;
  if (!Array.isArray(list)) return null;
  // The agent's { kind, name } (k8s/records.go's Workload): the first one.
  for (const w of list as { kind?: unknown; name?: unknown }[]) {
    if (typeof w?.kind === 'string' && typeof w.name === 'string') {
      return { kind: w.kind, name: w.name };
    }
  }
  return null;
}

/** What to ask Probable cause about for a linked thing, or null (nothing to ask). */
export async function whyJob(db: Database, s: ServedBy): Promise<ListJob | null> {
  const cluster = await db
    .selectFrom('clusters')
    .select(['id', 'name', 'kind'])
    .where('id', '=', s.clusterId)
    .executeTakeFirst();
  if (!cluster) return null;
  const ref = { id: cluster.id, name: cluster.name, kind: cluster.kind as 'kubernetes' | 'server' };
  switch (s.kind) {
    case 'workload':
      return {
        cluster: ref,
        subject: {
          kind: 'workload',
          namespace: s.namespace,
          workloadKind: s.workloadKind,
          name: s.name,
        },
      };
    case 'service': {
      const w = await serviceWorkload(db, s);
      return w
        ? {
            cluster: ref,
            subject: {
              kind: 'workload',
              namespace: s.namespace,
              workloadKind: w.kind,
              name: w.name,
            },
          }
        : null;
    }
    case 'container':
      return { cluster: ref, subject: { kind: 'container', host: s.host, name: s.name } };
    case 'application':
      return { cluster: ref, subject: { kind: 'application', ref: s.id } };
    case 'unit':
    case 'process': {
      // A server's service or process group is explained through its firing alert (ADR-213).
      const label = s.kind === 'unit' ? 'unit' : 'group';
      const alert = await db
        .selectFrom('alert_states as a')
        .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
        .select('a.id')
        .where('a.cluster_id', '=', s.clusterId)
        .where('a.state', '=', 'firing')
        .where('r.rule_key', 'like', 'server.%')
        .where(sql<string>`a.labels->>'node'`, '=', s.host)
        .where(sql<string>`a.labels->>${label}`, '=', s.name)
        .orderBy('a.fired_at', 'desc')
        .executeTakeFirst();
      return alert ? { cluster: ref, subject: { kind: 'alert', id: alert.id } } : null;
    }
  }
}

/** An answer as a Why: likely or possible, worded; `none` otherwise. */
export function whyOfAnswer(
  a: CausesAnswer | undefined,
  job: ListJob,
  now: number,
): UptimeWhy | null {
  if (!a) return null;
  const subject = `${a.subject.kind}:${a.subject.ref}`;
  const base = { subject, clusterId: job.cluster.id, at: now };
  if (a.state !== 'likely' && a.state !== 'possible') {
    return { ...base, state: 'none', text: '', headline: null, chain: [] };
  }
  const text = headlineText(a.headline, { utc: true });
  if (!text) return { ...base, state: 'none', text: '', headline: null, chain: [] };
  const top = a.causes.find((c) => c.strength === a.state);
  return {
    ...base,
    state: a.state,
    text,
    headline: a.headline,
    chain: (top?.chain ?? []).slice(0, 4).map((s) => ({
      code: s.code,
      facts: s.facts,
      name: s.object.name,
      kind: s.object.kind,
    })),
  };
}

/** The stored Why of an incident, checked; null when absent. */
export function storedWhy(raw: unknown): UptimeWhy | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as UptimeWhy;
  if (w.state !== 'likely' && w.state !== 'possible' && w.state !== 'none') return null;
  return w;
}

/** A Why worth showing: likely or possible. */
export const shownWhy = (w: UptimeWhy | null): UptimeWhy | null =>
  w && (w.state === 'likely' || w.state === 'possible') && w.text ? w : null;

/**
 * Asks Probable cause about the things behind an org's down monitors whose open incident has
 * no Why, or one older than WHY_EVERY_MS, and keeps each answer on the incident. A `none`
 * answer never replaces a Why that was found: the incident keeps the last cause it had.
 * Never throws; returns the incidents it updated.
 */
export async function refreshWhys(
  db: Database,
  ask: WhyAsk,
  orgId: string,
  monitors: { id: string; served_by: unknown; why: unknown }[],
  now: number,
): Promise<Map<string, UptimeWhy>> {
  const out = new Map<string, UptimeWhy>();
  const due: { id: string; job: ListJob; old: UptimeWhy | null }[] = [];
  for (const m of monitors) {
    const s = servedByOf(m.served_by);
    if (!s) continue;
    const old = storedWhy(m.why);
    if (old && now - old.at < WHY_EVERY_MS) continue;
    const job = await whyJob(db, s).catch(() => null);
    if (job) due.push({ id: m.id, job, old });
  }
  if (!due.length) return out;
  const answers = await ask(
    orgId,
    due.map((d) => d.job),
  ).catch(() => due.map(() => undefined));
  for (const [i, d] of due.entries()) {
    const fresh = whyOfAnswer(answers[i], d.job, now);
    if (!fresh) continue;
    const kept = fresh.state === 'none' && shownWhy(d.old) ? { ...d.old!, at: now } : fresh;
    await db
      .updateTable('uptime_incidents')
      .set({ why: JSON.stringify(kept) })
      .where('monitor_id', '=', d.id)
      .where('kind', '=', 'down')
      .where('ended_at', 'is', null)
      .execute();
    out.set(d.id, kept);
  }
  return out;
}
