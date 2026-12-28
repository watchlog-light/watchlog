// SPDX-License-Identifier: AGPL-3.0-only
// Learning leaves incidents out (ADR-196): a minute is left out of a series' baseline when an
// alert other than an anomaly alert was firing on its subject, the subject's workload or
// Compose service, or a pod or container of it. Anomaly alerts' own minutes stay in, so a
// lasting change becomes the new normal.
//
// Alerts and series name their subjects differently (slice 1, ADR-196's as-built note):
//   Kubernetes alerts: `namespace, workload_kind, workload` (pod alerts add `pod, node`);
//     a node alert has `node` and no workload or pod;
//   Docker alerts: `container` with the host as `node` (series say `host`); Compose-level
//     alerts `compose_project, compose_service`; a host alert `node` (and `mount`) alone;
//   Servers' services (ADR-344): a systemd service `node, unit`, a process group `node, group`
//     and the `unit` it runs in (series say `host`); a failed connection between them
//     `workload_kind` (Service, ProcessGroup) and `workload`, the destination without its
//     server; a job, a certificate or a destination `node` and its own name;
//   integration alerts: `service`; failed connections add their destination (`dst_*`).
// Both sides become subject tokens; a minute is left out when they share one.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import type { ClusterKind } from './keys.js';

/** The default rule key of anomaly alerts (ADR-200); built in slice 4. */
export const ANOMALY_RULE_KEY = 'anomaly.unusual';

/** Docker: the Compose project and service of each container, by container name. */
export type ComposeOf = Map<string, { project: string; service: string }>;

const workload = (ns?: string, kind?: string, name?: string) =>
  ns && kind && name ? `w:${ns}/${kind}/${name}` : null;
const container = (name?: string) => (name ? `c:${name}` : null);
const compose = (project?: string, service?: string) =>
  project && service ? `s:${project}/${service}` : null;

function withCompose(out: (string | null)[], name: string | undefined, of: ComposeOf) {
  const c = name ? of.get(name) : undefined;
  if (c) out.push(compose(c.project, c.service));
}

/**
 * What an alert's labels may hold when it is about the machine as a whole: its name, and the
 * part of it. With any other label (a unit, a group, a job, a certificate, a destination) the
 * alert is about that thing, and the machine and its other services go on learning (ADR-344).
 */
const MACHINE_LABELS = new Set(['node', 'mount', 'device', 'dir', 'agent']);
const aboutTheMachine = (l: Record<string, string>) =>
  !!l.node && Object.entries(l).every(([k, v]) => !v || MACHINE_LABELS.has(k));

/**
 * The tokens of servers' services (ADR-344). A service's alert covers its unit's series and
 * those of the process groups in it; a group's alert covers its own and its unit's, whose
 * numbers hold it, never the other groups of that unit (pm2's and supervisord's programs).
 *   `u:` a unit; `in:` being in one; `g:` a group in its unit; `gn:` a group by its name (a
 *   failed connection's source names no unit); `e:` an edge's or an HTTP series' end, `d:` a
 *   unit or group a failed connection goes to: neither says on which server.
 */
const unitToken = (host: string, unit: string) => `u:${host}/${unit}`;
const inUnit = (host: string, unit: string) => `in:${host}/${unit}`;
const groupToken = (host: string, unit: string | undefined, group: string) =>
  `g:${host}/${unit ?? ''}/${group}`;
const groupName = (host: string, group: string) => `gn:${host}/${group}`;
const SERVICE = 'Service';
const GROUP = 'ProcessGroup';
const end = (kind?: string, name?: string) =>
  name && (kind === SERVICE || kind === GROUP) ? `${kind}/${name}` : null;

/** A server's series: its unit or group, and the ends of an edge or an HTTP series. */
function serviceSeriesTokens(l: Record<string, string>): string[] {
  const out: string[] = [];
  if (l.host && l.group) {
    out.push(groupToken(l.host, l.unit, l.group), groupName(l.host, l.group));
    out.push(`d:${GROUP}/${l.group}`);
    if (l.unit) out.push(inUnit(l.host, l.unit));
  } else if (l.host && l.unit) {
    out.push(unitToken(l.host, l.unit), `d:${SERVICE}/${l.unit}`);
  }
  for (const e of [end(l.workload_kind, l.workload), end(l.dst_workload_kind, l.dst_workload)]) {
    if (e) out.push(`e:${e}`);
  }
  return out;
}

/** A server's alert about a unit, a group, or a failed connection between them. */
function serviceAlertTokens(l: Record<string, string>): string[] {
  const out: string[] = [];
  if (l.node && l.group) {
    out.push(groupToken(l.node, l.unit, l.group), `e:${GROUP}/${l.group}`);
    if (l.unit) out.push(unitToken(l.node, l.unit));
  } else if (l.node && l.unit) {
    out.push(unitToken(l.node, l.unit), inUnit(l.node, l.unit), `e:${SERVICE}/${l.unit}`);
  }
  if (l.workload_kind === SERVICE && l.node && l.workload) {
    out.push(unitToken(l.node, l.workload), inUnit(l.node, l.workload));
  }
  if (l.workload_kind === GROUP && l.node && l.workload) {
    out.push(groupName(l.node, l.workload));
  }
  const source = end(l.workload_kind, l.workload);
  if (source) out.push(`e:${source}`);
  const dst = end(l.dst_workload_kind, l.dst_workload);
  if (dst) out.push(`e:${dst}`, `d:${dst}`);
  return out;
}

/**
 * The subjects a series belongs to. A container is named by its name alone: a Compose
 * re-create keeps it (ADR-029), and an edge's destination container has no host label.
 */
export function seriesTokens(
  kind: ClusterKind,
  subject: Record<string, string>,
  composeOf: ComposeOf = new Map(),
): Set<string> {
  const l = subject;
  const out: (string | null)[] = [];
  if (l.service) out.push(`i:${l.service}`);
  if (kind === 'kubernetes') {
    out.push(workload(l.namespace, l.workload_kind, l.workload));
    if (l.dst_kind === 'workload') {
      out.push(workload(l.dst_namespace, l.dst_workload_kind, l.dst_workload));
    }
    if (l.node && !l.workload) out.push(`n:${l.node}`);
  } else {
    out.push(container(l.container), compose(l.compose_project, l.compose_service));
    withCompose(out, l.container, composeOf);
    if (l.dst_kind === 'container') {
      out.push(container(l.dst));
      withCompose(out, l.dst, composeOf);
    }
    out.push(...serviceSeriesTokens(l));
    if (l.host && !l.container) out.push(`h:${l.host}`);
  }
  return new Set(out.filter((t): t is string => t !== null));
}

/** The subjects an alert is about, from its labels. */
export function alertTokens(
  kind: ClusterKind,
  labels: Record<string, string>,
  composeOf: ComposeOf = new Map(),
): Set<string> {
  const l = labels;
  const out: (string | null)[] = [];
  if (l.service) out.push(`i:${l.service}`);
  if (kind === 'kubernetes') {
    out.push(workload(l.namespace, l.workload_kind, l.workload));
    // Failed connections name their destination too (ADR-203): an outage of the destination
    // is its own incident, so the destination's minutes are left out as well as the caller's.
    if (l.dst_kind === 'workload') {
      out.push(workload(l.dst_namespace, l.dst_workload_kind, l.dst_workload));
    }
    if (l.node && !l.workload && !l.pod) out.push(`n:${l.node}`);
  } else {
    out.push(container(l.container), compose(l.compose_project, l.compose_service));
    withCompose(out, l.container, composeOf);
    if (l.dst_kind === 'container') {
      out.push(container(l.dst));
      withCompose(out, l.dst, composeOf);
    }
    out.push(...serviceAlertTokens(l));
    // The host is `node` in alerts. Only an alert about the machine itself covers all of it.
    if (aboutTheMachine(l)) out.push(`h:${l.node}`);
  }
  return new Set(out.filter((t): t is string => t !== null));
}

/** An alert's firing time on a set of subjects, [from, to) in ms. */
export interface Firing {
  from: number;
  to: number;
  tokens: Set<string>;
  /** The rule it is of. */
  rule: string;
}

/**
 * The alerts of a cluster that fired in [from, to), other than anomaly alerts, with the
 * time each was on: from `started_at` (the condition first held, before the rule's "for")
 * to `resolved_at`. Alerts that never fired don't count. Runs inside the org (RLS);
 * `resolved_at` null is still firing.
 */
export async function firingAlerts(
  db: Database,
  kind: ClusterKind,
  clusterId: string,
  from: number,
  to: number,
  composeOf: ComposeOf,
): Promise<Firing[]> {
  const rows = await db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .select(['s.rule_id', 's.labels', 's.started_at', 's.fired_at', 's.resolved_at'])
    .where('s.cluster_id', '=', clusterId)
    .where('s.fired_at', 'is not', null)
    .where(sql<boolean>`coalesce(s.started_at, s.fired_at) < ${new Date(to)}`)
    .where((eb) =>
      eb.or([eb('s.resolved_at', 'is', null), eb('s.resolved_at', '>', new Date(from))]),
    )
    .where(sql<boolean>`coalesce(r.rule_key, '') <> ${ANOMALY_RULE_KEY}`)
    .execute();
  return rows.map((r) => ({
    // From when its condition first held: the rule's "for" (often 5 minutes) only delays the
    // notification, and a 7-minute incident would otherwise teach its first 5 (ADR-203).
    from: Math.min(r.started_at?.getTime() ?? Infinity, r.fired_at!.getTime()),
    to: r.resolved_at?.getTime() ?? Number.POSITIVE_INFINITY,
    tokens: alertTokens(kind, (r.labels ?? {}) as Record<string, string>, composeOf),
    rule: r.rule_id,
  }));
}

// ---- Routine alerts (ADR-347)

const HOUR_MS = 3_600_000;
/** An alert open longer than this is an incident, whatever its history. */
export const ROUTINE_MAX_MS = 2 * HOUR_MS;
/** The days before that are looked at, and how many must have had it at that hour of the day. */
export const ROUTINE_DAYS = 7;
export const ROUTINE_MIN_DAYS = 5;

/** What a minute of a series is under: no alert, only routine ones, or an incident. */
export type Under = 'none' | 'routine' | 'incident';

/**
 * Which alerts are routine: the same rule on the same subject was on, for at most 2 hours each
 * time, at that hour of the day on 5 of the 7 days before. `firing` has to reach 7 days further
 * back than the minutes asked about.
 */
export class AlertMinutes {
  private readonly byToken = new Map<string, Firing[]>();
  /** Rule and subject → the hours (since the epoch) in which it was on, briefly. */
  private readonly hours = new Map<string, Set<number>>();

  constructor(
    firing: readonly Firing[],
    /** An alert still open counts as long as it has lasted by then; without it, as endless. */
    private readonly nowMs = Number.POSITIVE_INFINITY,
  ) {
    for (const f of firing) {
      const brief = this.brief(f);
      for (const tok of f.tokens) {
        const list = this.byToken.get(tok);
        if (list) list.push(f);
        else this.byToken.set(tok, [f]);
        if (!brief) continue;
        const key = `${f.rule}|${tok}`;
        let set = this.hours.get(key);
        if (!set) this.hours.set(key, (set = new Set()));
        const last = Math.floor((Math.min(f.to, this.nowMs) - 1) / HOUR_MS);
        for (let h = Math.floor(f.from / HOUR_MS); h <= last; h++) set.add(h);
      }
    }
  }

  private brief(f: Firing): boolean {
    return Math.min(f.to, this.nowMs) - f.from <= ROUTINE_MAX_MS;
  }

  /** The alerts that touch [from, to) on one of the subjects: what `under` reads. */
  on(tokens: Set<string>, from: number, to: number): { f: Firing; key: string }[] {
    const out: { f: Firing; key: string }[] = [];
    for (const tok of tokens) {
      for (const f of this.byToken.get(tok) ?? []) {
        if (f.from < to && f.to > from) out.push({ f, key: `${f.rule}|${tok}` });
      }
    }
    return out;
  }

  under(t: number, on: readonly { f: Firing; key: string }[]): Under {
    let under: Under = 'none';
    for (const { f, key } of on) {
      if (t < f.from || t >= f.to) continue;
      if (!this.brief(f)) return 'incident';
      const hours = this.hours.get(key)!;
      const hour = Math.floor(t / HOUR_MS);
      let days = 0;
      for (let d = 1; d <= ROUTINE_DAYS; d++) if (hours.has(hour - 24 * d)) days++;
      if (days < ROUTINE_MIN_DAYS) return 'incident';
      under = 'routine';
    }
    return under;
  }
}

/** Docker: each container's Compose project and service, from the container list. */
export async function composeMap(db: Database, clusterId: string): Promise<ComposeOf> {
  const rows = await db
    .selectFrom('objects')
    .select(['name', 'namespace', sql<string | null>`spec_summary->>'compose_service'`.as('svc')])
    .where('cluster_id', '=', clusterId)
    .where('kind', '=', 'DockerContainer')
    .execute();
  const out: ComposeOf = new Map();
  for (const r of rows) {
    if (r.namespace && r.svc) out.set(r.name, { project: r.namespace, service: r.svc });
  }
  return out;
}
