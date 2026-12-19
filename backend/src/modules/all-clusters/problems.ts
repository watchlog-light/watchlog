// SPDX-License-Identifier: AGPL-3.0-only
// Problems, not alerts (1.9.0; supersedes ADR-226's 30-minute merge): a problem is one or more
// firing, unsilenced alerts of the org that have
//   (a) the same likely cause (rule, code and subject, in the same cluster or fleet), or
//   (b) the same alert rule (its default key, or the rule itself for a custom rule) in the
//       same cluster or fleet: two OOM-killed workloads, two missed timers, both nodes above
//       their memory line; an application's alerts are one problem, since its page writes one
//       probable-cause sentence for it (the two PostgreSQL alerts of one lock).
// The summary groups by (b) first; the route works out the likely cause of each group's head;
// groups whose likely cause is the same are then joined. Object findings with no alert are no
// problem here, so "N alerts, grouped by cause into M problems" adds up. The page, the API and
// MCP all read these groups.
import { rank, type FiringAlert, type Problem } from '../overview/problems.js';
import type { CauseSummary } from '../causes/likely.js';
import type { ObjectRef } from '../causes/types.js';
import type { ClusterRef, ProblemAlert, ProblemRow, Subject, Tile, TileRow } from './service.js';

export type ClusterKind = 'kubernetes' | 'server';

export type Alert = FiringAlert & { clusterId: string; defaultKey?: string | null };

/** One alert item of a cluster's Needs attention, with every alert it holds. */
export interface Unit {
  cluster: ClusterRef;
  problem: Problem;
  alerts: Alert[];
}

/** A cause worked out for a group's head: the summary and the likely cause's chain objects. */
export interface Explained extends CauseSummary {
  steps: ObjectRef[];
}

export interface Group {
  units: Unit[];
  cause?: Explained;
}

/** What the subjects need from the stored integrations. */
export interface Integration {
  id: string;
  name: string;
  type: string;
  cluster_id: string;
}

/** The rule's identity: its default key, else the rule itself. */
export function ruleOf(p: { ruleKey: string | null; ruleId: string | null }): string | null {
  return p.ruleKey ? `key:${p.ruleKey}` : p.ruleId ? `rule:${p.ruleId}` : null;
}

const isPodRule = (k: string | null) => rank(k) < rank(null);
const podKey = (l: Record<string, string>) => {
  const s = `${l.namespace ?? ''}/${l.workload ?? l.pod ?? l.container ?? ''}`;
  return s === '/' ? null : s;
};

/**
 * A cluster's alert items (object findings left out) with the alerts each holds: the item's
 * own, and the pod-health alerts buildProblems merged into it.
 */
export function unitsOf(cluster: ClusterRef, items: Problem[], alerts: Alert[]): Unit[] {
  const active = alerts.filter((a) => !a.silenced);
  const byId = new Map(active.map((a) => [a.id, a]));
  const units: Unit[] = [];
  const byPod = new Map<string, Unit>();
  for (const p of items) {
    if (p.source !== 'alert' || !p.alertId) continue;
    const head = byId.get(p.alertId);
    if (!head) continue;
    const u: Unit = { cluster, problem: p, alerts: [head] };
    units.push(u);
    const k = isPodRule(head.ruleKey) ? podKey(head.labels) : null;
    if (k) byPod.set(k, u);
  }
  const heads = new Set(units.map((u) => u.problem.alertId));
  for (const a of active) {
    if (heads.has(a.id)) continue;
    const k = isPodRule(a.ruleKey) ? podKey(a.labels) : null;
    const u = k ? byPod.get(k) : undefined;
    if (u) u.alerts.push(a);
  }
  return units;
}

const isCritical = (u: Unit) => u.problem.severity === 'critical';
const sinceOf = (a: Alert) => (a.firedAt ?? a.startedAt).toISOString();

/** (b): the same rule in the same cluster or fleet is one group. Keeps the input's order. */
export function groupByRule(units: Unit[]): Group[] {
  const out: Group[] = [];
  const at = new Map<string, Group>();
  for (const u of units) {
    const first = u.alerts[0]!;
    // An application's alerts share its probable-cause sentence (its page's "Right now"): one
    // problem per application, whatever the rules. Its certificate is a thing of its own.
    const app = first.labels.service && !isIntegrationCert(first) ? first.labels.service : null;
    const rule = app ? `app:${app}` : ruleOf({ ruleKey: first.ruleKey, ruleId: first.ruleId });
    const key = rule ? `${u.cluster.id}\u0000${rule}` : null;
    const g = key ? at.get(key) : undefined;
    if (g) g.units.push(u);
    else {
      const n: Group = { units: [u] };
      out.push(n);
      if (key) at.set(key, n);
    }
  }
  return out;
}

/** A sentence's identity: its code and facts, the facts in a stable order. */
const sentenceKey = (h: { code: string; facts?: Record<string, unknown> }) =>
  JSON.stringify([h.code, Object.entries(h.facts ?? {}).sort(([a], [b]) => a.localeCompare(b))]);

/**
 * (a): groups with the same likely cause in the same cluster or fleet are joined: the same
 * cause (rule, code and subject), or the same sentence (its headline's code and facts), as two
 * alerts of one failing unit ("fails since its last change", crash-looping and failed) read.
 */
export function joinByCause(groups: Group[]): Group[] {
  const out: Group[] = [];
  const at = new Map<string, Group>();
  for (const g of groups) {
    const l = g.cause?.likely;
    const c = g.units[0]!.cluster.id;
    const keys = l
      ? [
          `${c}\u0000cause\u0000${l.rule}\u0000${l.code}\u0000${l.subject}`,
          ...(l.headline ? [`${c}\u0000sentence\u0000${sentenceKey(l.headline)}`] : []),
        ]
      : [];
    const key = keys.find((k) => at.has(k)) ?? keys[0] ?? null;
    const into = key ? at.get(key) : undefined;
    if (into) {
      into.units.push(...g.units);
      for (const k of keys) if (!at.has(k)) at.set(k, into);
    } else {
      const n: Group = { units: [...g.units], ...(g.cause ? { cause: g.cause } : {}) };
      out.push(n);
      for (const k of keys) at.set(k, n);
    }
  }
  return out;
}

/** Critical first, then the newest (the design's order). */
export function byWorstNewest<T extends { severity: string; since: string | null }>(
  a: T,
  b: T,
): number {
  return (
    Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
    (b.since ?? '').localeCompare(a.since ?? '')
  );
}

/** A group's severity and newest start, before it becomes a row (to order the cause jobs). */
export function groupOrder(g: Group): { severity: string; since: string | null } {
  const alerts = g.units.flatMap((u) => u.alerts);
  return {
    severity: g.units.some(isCritical) ? 'critical' : 'warning',
    since: alerts.map(sinceOf).sort().at(-1) ?? null,
  };
}

/** The head of a group: its worst item, the oldest of those. */
export function headOf(g: Group): Unit {
  return [...g.units].sort(
    (a, b) =>
      Number(isCritical(b)) - Number(isCritical(a)) ||
      (a.problem.since ?? '').localeCompare(b.problem.since ?? ''),
  )[0]!;
}

export interface SubjectContext {
  integrations: Map<string, Integration>;
}

const subj = (
  kind: Subject['kind'],
  name: string,
  cluster: ClusterRef,
  extra: Partial<Pick<Subject, 'namespace' | 'id' | 'type'>> = {},
): Subject => ({
  kind,
  name,
  namespace: extra.namespace ?? null,
  id: extra.id ?? null,
  type: extra.type ?? null,
  cluster,
});

function application(ref: string, cluster: ClusterRef, ctx: SubjectContext): Subject {
  const i =
    ctx.integrations.get(ref) ??
    [...ctx.integrations.values()].find((x) => x.cluster_id === cluster.id && x.name === ref);
  return subj('application', i?.name ?? ref, cluster, {
    id: i?.id ?? null,
    type: i?.type ?? null,
  });
}

/** A GET /causes subject string (`workload:ns/Deployment/api`) as a Subject; null for none. */
export function causeSubject(
  raw: string,
  cluster: ClusterRef,
  ctx: SubjectContext,
): Subject | null {
  const colon = raw.indexOf(':');
  if (colon < 1) return null;
  const kind = raw.slice(0, colon);
  const parts = raw.slice(colon + 1).split('/');
  switch (kind) {
    case 'workload':
      return parts.length >= 3
        ? subj('workload', parts[2]!, cluster, { namespace: parts[0]!, type: parts[1]! })
        : subj('workload', parts.at(-1)!, cluster, { namespace: parts[0] ?? null });
    case 'container':
      return subj('container', parts.at(-1)!, cluster, {
        namespace: parts.length > 1 ? parts[0]! : null,
      });
    case 'compose_service':
      return subj('container', parts.at(-1)!, cluster);
    case 'application':
      return application(parts.join('/'), cluster, ctx);
    default:
      return null; // alerts, pods and edges have no page of their own here
  }
}

/** A chain step's object as a Subject; null when it has no page. */
export function stepSubject(
  o: ObjectRef,
  cluster: ClusterRef,
  ctx: SubjectContext,
): Subject | null {
  switch (o.kind) {
    case 'workload':
    case 'application':
      return causeSubject(`${o.kind}:${o.ref}`, cluster, ctx);
    case 'container':
    case 'compose_service': {
      // A fleet's container names the server it runs on in `namespace`.
      const s = causeSubject(`${o.kind}:${o.ref}`, cluster, ctx);
      return s && o.host ? { ...s, namespace: o.host } : s;
    }
    case 'node':
      return subj(cluster.kind === 'server' ? 'server' : 'node', o.name, cluster);
    case 'host':
      // A fleet's workload on its host (the server causes' step): its name is the workload's,
      // its ref the server's. A systemd unit by its suffix, else a process group.
      if (o.name !== o.ref && o.name !== o.host)
        return subj(
          /\.(service|timer|socket|mount|path|target)$/.test(o.name) ? 'unit' : 'group',
          o.name,
          cluster,
          { namespace: o.host ?? o.ref },
        );
      return subj('server', o.name, cluster);
    default:
      return null;
  }
}

/** Whether an alert is about a certificate an integration serves (Nginx, Traefik). */
export const isIntegrationCert = (a: Alert) =>
  !!a.labels.service && /certificate/.test(a.defaultKey ?? '');

/** What an alert is about, from its labels: the thing with a page. */
export function alertSubject(a: Alert, cluster: ClusterRef, ctx: SubjectContext): Subject | null {
  const l = a.labels;
  const d = a.details ?? {};
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  if (isIntegrationCert(a)) return integrationCert(a, cluster, ctx);
  if (l.service) return application(l.service, cluster, ctx);
  // A network device (Pro): the device the alert names.
  if (l.device_id || l.device)
    return subj('device', l.device || l.device_id!, cluster, { id: l.device_id ?? null });
  if (a.ruleKey?.startsWith('cert.') || l.certificate)
    return subj('certificate', l.certificate || str(d.certId) || 'certificate', cluster, {
      id: str(d.certId),
      namespace: l.node ?? null,
    });
  if (l.job || a.ruleKey?.startsWith('job.') || l.workload_kind === 'CronJob') {
    const name = l.job ?? l.workload ?? str(d.jobId) ?? 'job';
    return subj('job', name, cluster, {
      id: str(d.jobId),
      namespace: cluster.kind === 'kubernetes' ? (l.namespace ?? null) : (l.node ?? null),
    });
  }
  if (cluster.kind === 'kubernetes') {
    if (l.workload)
      return subj('workload', l.workload, cluster, {
        namespace: l.namespace ?? null,
        type: l.workload_kind ?? null,
      });
    if (l.node && !l.pod) return subj('node', l.node, cluster);
    return null;
  }
  // A fleet's unit, group and container name the server they run on in `namespace`.
  const server = l.node || l.host || null;
  if (l.unit) return subj('unit', l.unit, cluster, { namespace: server });
  if (l.group) return subj('group', l.group, cluster, { namespace: server });
  // A connection alert names its source as the flows do (1.17.0): a service or process group
  // on its server, not the server ("demo-load.service cannot reach orders.service").
  if (server && l.workload && (l.workload_kind === 'Service' || l.workload_kind === 'ProcessGroup'))
    return subj(l.workload_kind === 'Service' ? 'unit' : 'group', l.workload, cluster, {
      namespace: server,
    });
  if (l.compose_service || l.container)
    return subj('container', l.compose_service || l.container!, cluster, {
      namespace: server,
    });
  if (l.node || l.host) return subj('server', l.node || l.host!, cluster);
  return null;
}

/** An integration certificate alert's certificate: a tile of its own. */
export function integrationCert(a: Alert, cluster: ClusterRef, ctx: SubjectContext): Subject {
  const app = application(a.labels.service!, cluster, ctx);
  const name = a.labels.tls_host || a.labels.cn || `${app.type ?? app.name} certificate`;
  return subj('certificate', name, cluster, { type: app.type });
}

/** One key per thing: what a tile and an alert agree on. */
export function subjectKey(s: Subject): string {
  if (s.kind === 'device') return `${s.cluster.id}:device:${s.name}`;
  if ((s.kind === 'application' || s.kind === 'certificate' || s.kind === 'job') && s.id)
    return `${s.cluster.id}:${s.kind}#${s.id}`;
  const ns = s.kind === 'workload' ? `${s.namespace ?? ''}/` : '';
  return `${s.cluster.id}:${s.kind}:${ns}${s.name}`;
}

/** A group as the page's row. */
export function rowOf(g: Group, ctx: SubjectContext): ProblemRow {
  const head = headOf(g);
  const rest: Partial<Problem> = { ...head.problem };
  delete rest.id;
  delete rest.related;
  delete rest.likelyCause;
  delete rest.causeState;
  delete rest.possibleCauses;
  const seen = new Set<string>();
  const members = g.units.flatMap((u) =>
    u.alerts.flatMap((a) => {
      if (seen.has(a.id)) return [];
      seen.add(a.id);
      return [{ a, cluster: u.cluster }];
    }),
  );
  const alerts: ProblemAlert[] = members
    .map(({ a, cluster }) => ({
      id: a.id,
      title: g.units.find((u) => u.problem.alertId === a.id)?.problem.title ?? head.problem.title,
      severity: (a.severity === 'critical' ? 'critical' : 'warning') as ProblemAlert['severity'],
      since: sinceOf(a),
      ruleKey: a.ruleKey,
      cluster,
    }))
    .sort(byWorstNewest);
  const places: ProblemRow['places'] = [];
  for (const u of [head, ...g.units]) {
    if (places.some((p) => p.cluster.id === u.cluster.id)) continue;
    places.push({ cluster: u.cluster, problemId: u.problem.id, alertId: u.problem.alertId });
  }
  const c = g.cause;
  // The alerts' objects in the alerts' order: the worst, then the newest.
  const order = new Map(alerts.map((x, i) => [x.id, i]));
  const objectSubjects = [...members]
    .sort((x, y) => order.get(x.a.id)! - order.get(y.a.id)!)
    .map(({ a, cluster }) => alertSubject(a, cluster, ctx))
    .filter((s): s is Subject => !!s);
  const likelySubject = c?.likely ? causeSubject(c.likely.subject, head.cluster, ctx) : null;
  // The head alert's object: what the title names.
  const headSubject = alertSubject(head.alerts[0]!, head.cluster, ctx);
  const where: Subject[] = [];
  const keys = new Set<string>();
  for (const s of [
    ...(c?.likely ? c.steps.map((o) => stepSubject(o, head.cluster, ctx)) : []),
    headSubject,
    ...objectSubjects,
  ]) {
    if (!s || where.length >= 4) continue;
    const k = subjectKey(s);
    if (keys.has(k)) continue;
    keys.add(k);
    where.push(s);
  }
  const { severity, since } = groupOrder(g);
  return {
    ...(rest as Omit<Problem, 'id' | 'related'>),
    id: `${head.cluster.id}:${head.problem.id}`,
    severity: severity as ProblemRow['severity'],
    since,
    ...(c ? { causeState: c.state } : {}),
    ...(c?.likely ? { likelyCause: c.likely } : {}),
    ...(c && c.possible.length ? { possibleCauses: c.possible } : {}),
    places,
    alerts,
    subject: likelySubject ?? headSubject ?? objectSubjects[0] ?? null,
    where,
  };
}

/** Healthy tiles shown after the ones with a problem. */
export const HEALTHY_SHOWN = 6;

const TILE_ORDER = { critical: 0, warning: 1, healthy: 2 } as const;

/**
 * A row of tiles: the inventory, each with its worst problem; things only an alert knows
 * still get a tile. Those with a problem first (critical first), then up to 6 healthy by name.
 */
export function tileRow(
  inventory: Subject[],
  hits: Map<string, { subject: Subject; row: ProblemRow }>,
  accepts: (s: Subject) => boolean,
): TileRow {
  const tiles = new Map<string, Tile>();
  for (const s of inventory) {
    const k = subjectKey(s);
    if (!tiles.has(k))
      tiles.set(k, { subject: s, status: 'healthy', problem: null, problemId: null });
  }
  for (const [k, { subject, row }] of hits) {
    if (!accepts(subject)) continue;
    const t = tiles.get(k);
    tiles.set(k, {
      // The inventory's subject, with the alert's server when the inventory has none.
      subject: t ? { ...t.subject, namespace: t.subject.namespace ?? subject.namespace } : subject,
      status: row.severity,
      problem: row.title,
      problemId: row.id,
    });
  }
  const all = [...tiles.values()];
  const bad = all
    .filter((t) => t.status !== 'healthy')
    .sort(
      (a, b) =>
        TILE_ORDER[a.status] - TILE_ORDER[b.status] || a.subject.name.localeCompare(b.subject.name),
    );
  const good = all
    .filter((t) => t.status === 'healthy')
    .sort((a, b) => a.subject.name.localeCompare(b.subject.name));
  const shown = good.slice(0, HEALTHY_SHOWN);
  return { total: all.length, items: [...bad, ...shown], healthyMore: good.length - shown.length };
}
