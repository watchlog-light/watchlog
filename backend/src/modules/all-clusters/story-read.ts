// SPDX-License-Identifier: AGPL-3.0-only
// The reads Vitals' story needs (1.17.0, ADR-310), around story.ts's pure rules. Everything is
// what WatchLog already stores, read for one problem of one cluster or fleet of the org:
//   - the problem: its alert (the id the page has, `<cluster>:alert:<id>`), and while it fires
//     the alerts it groups (the same rule in the same place, as the page's problems); its first
//     alert is where it started;
//   - the other alerts of that cluster or fleet that fired in its window, open or resolved;
//   - where each thing runs: Kubernetes nodes from the pods, a server from the subject, an
//     application from its target; a process group's systemd service; the server's Served by
//     routes (nginx, Traefik);
//   - the service map's calls in the window (eBPF flows, from 15 minutes before it started),
//     and the calls a connection alert names;
//   - its probable cause (the 15 s cache the alert page shares) and the change before it.
import type { Database } from '../../db/index.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import { readChanges } from '../anomaly/story-read.js';
import type { CausesService } from '../causes/likely.js';
import type { Reader } from '../causes/evidence.js';
import type { ChangeKind } from '../causes/story.js';
import type { Step } from '../causes/types.js';
import { clustersForOrg } from '../clusters/service.js';
import {
  alertSubject,
  isIntegrationCert,
  ruleOf,
  type Alert,
  type ClusterKind,
  type SubjectContext,
} from './problems.js';
import { resolvedTitle, type ClusterRef, type Subject } from './service.js';
import {
  buildStory,
  STORY_CHANGE_MS,
  STORY_FLOWS_BEFORE_MS,
  type Story,
  type StoryAlert,
  type StoryCause,
  type StoryChange,
  type StoryEdge,
  type StoryRoute,
  type Whereabouts,
} from './story.js';

/** At most this many other alerts are read for one story. */
export const STORY_CANDIDATES_MAX = 300;
/** The longest window the flows are read over: the service map's own longest range. */
const FLOWS_MAX_S = 7 * 86_400;
const CONNECTION_RULE = 'network.connections.failed';
/** A problem's id on the page: `<cluster id>:alert:<alert id>`. */
const PROBLEM_ID = /^([0-9a-f-]{36}):alert:([0-9a-f-]{36})$/i;

export interface StoryDeps {
  db: Database;
  victoria?: VictoriaQueryClient | undefined;
  causes?: CausesService | undefined;
  /** Reads the probable cause as the caller (the route's request). */
  reader?: Reader | undefined;
  orgId: string;
  nowMs: number;
  log: { warn(obj: object, msg: string): void };
}

interface Row {
  id: string;
  cluster_id: string | null;
  rule_id: string;
  rule_key: string | null;
  default_key: string | null;
  name: string;
  severity: string;
  labels: unknown;
  details: unknown;
  started_at: Date;
  fired_at: Date | null;
  resolved_at: Date | null;
  state: string;
}

const COLUMNS = [
  'alert_states.id',
  'alert_states.cluster_id',
  'alert_states.rule_id',
  'alert_rules.rule_key',
  'alert_rules.default_key',
  'alert_rules.name',
  'alert_states.severity',
  'alert_states.labels',
  'alert_states.details',
  'alert_states.started_at',
  'alert_states.fired_at',
  'alert_states.resolved_at',
  'alert_states.state',
] as const;

const asAlert = (r: Row, clusterId: string): Alert => ({
  id: r.id,
  clusterId,
  ruleId: r.rule_id,
  ruleKey: r.rule_key,
  defaultKey: r.default_key,
  ruleName: r.name,
  severity: r.severity,
  silenced: false,
  labels: (r.labels ?? {}) as Record<string, string>,
  details: (r.details ?? {}) as Record<string, unknown>,
  startedAt: r.started_at,
  firedAt: r.fired_at,
});

/** The page's problem grouping: an application's alerts are one; else the same rule. */
function groupKey(a: Alert): string | null {
  const app = a.labels.service && !isIntegrationCert(a) ? a.labels.service : null;
  return app ? `app:${app}` : ruleOf({ ruleKey: a.ruleKey, ruleId: a.ruleId });
}

// --------------------------------------------------------------------------- endpoints

/**
 * A service-map endpoint, the same on both sides of a flow: a Kubernetes workload by its
 * namespace and name; on a server, a systemd service, a process group or a container (by its
 * Compose service when it has one) with the server it runs on.
 */
export const endpoint = {
  workload: (namespace: string, name: string) => `w:${namespace}/${name}`,
  unit: (host: string, name: string) => `u:${host}/${name}`,
  group: (host: string, name: string) => `g:${host}/${name}`,
  container: (host: string, name: string) => `c:${host}/${name}`,
};

/** A flow's (or a connection alert's) source and target as endpoints; null for neither. */
export function flowEnds(
  l: Record<string, string | undefined>,
  kind: ClusterKind,
  composeOf: (host: string, container: string) => string,
): { from: string | null; to: string | null } {
  const host = l.host ?? l.node ?? '';
  let from: string | null = null;
  if (kind === 'kubernetes') {
    if (l.workload && l.namespace) from = endpoint.workload(l.namespace, l.workload);
  } else if (l.workload && host) {
    from =
      l.workload_kind === 'ProcessGroup'
        ? endpoint.group(host, l.workload)
        : endpoint.unit(host, l.workload);
  } else if (l.container && host) {
    from = endpoint.container(host, l.compose_service || composeOf(host, l.container));
  }
  let to: string | null = null;
  if (l.dst_kind === 'workload' && l.dst_workload) {
    if (kind === 'kubernetes') {
      if (l.dst_namespace) to = endpoint.workload(l.dst_namespace, l.dst_workload);
    } else if (host) {
      to =
        l.dst_workload_kind === 'ProcessGroup'
          ? endpoint.group(host, l.dst_workload)
          : endpoint.unit(host, l.dst_workload);
    }
  } else if (l.dst_kind === 'container' && l.dst && host) {
    to = endpoint.container(host, composeOf(host, l.dst));
  }
  return { from, to };
}

interface IntegrationRow {
  id: string;
  name: string;
  type: string;
  cluster_id: string;
  target: unknown;
}

type Target =
  | { kind: 'workload'; namespace: string; workload: string }
  | { kind: 'compose'; host: string; compose_service: string }
  | { kind: 'container'; host: string; container: string }
  | { kind: 'native'; host: string; source: 'service' | 'process'; workload: string }
  | { kind: 'address' };

/** Where things run, for one cluster or fleet. */
export interface Places {
  kind: ClusterKind;
  /** Kubernetes: "namespace/workload" → the nodes its pods run on. */
  podNodes: Map<string, Set<string>>;
  /** A server's process group → the systemd service it runs inside ("host/group" → unit). */
  groupUnit: Map<string, string>;
  integrations: Map<string, IntegrationRow>;
  composeOf: (host: string, container: string) => string;
}

/** Where a subject runs and its service-map endpoints. */
export function whereaboutsOf(s: Subject, p: Places): Whereabouts {
  const none: Whereabouts = { hosts: [], endpoints: [] };
  if (p.kind === 'kubernetes') {
    switch (s.kind) {
      case 'node':
        return { hosts: [s.name], endpoints: [] };
      case 'workload':
      case 'job': {
        if (!s.namespace) return none;
        const nodes = p.podNodes.get(`${s.namespace}/${s.name}`);
        return {
          hosts: nodes ? [...nodes] : [],
          endpoints: s.kind === 'workload' ? [endpoint.workload(s.namespace, s.name)] : [],
        };
      }
      case 'application': {
        const t = appTarget(s, p);
        if (t?.kind !== 'workload') return none;
        const nodes = p.podNodes.get(`${t.namespace}/${t.workload}`);
        return {
          hosts: nodes ? [...nodes] : [],
          endpoints: [endpoint.workload(t.namespace, t.workload)],
          ...proxyOf(s, null),
        };
      }
      default:
        return none;
    }
  }
  // A Server fleet: the server is in the subject's namespace.
  const host = s.namespace ?? '';
  switch (s.kind) {
    case 'server':
      return { hosts: [s.name], endpoints: [] };
    case 'unit':
      return host ? { hosts: [host], endpoints: [endpoint.unit(host, s.name)] } : none;
    case 'group': {
      if (!host) return none;
      const unit = p.groupUnit.get(`${host}/${s.name}`);
      return {
        hosts: [host],
        endpoints: [endpoint.group(host, s.name)],
        inside: unit ? endpoint.unit(host, unit) : null,
      };
    }
    case 'container':
      return host ? { hosts: [host], endpoints: [endpoint.container(host, s.name)] } : none;
    case 'job':
    case 'certificate':
      return host ? { hosts: [host], endpoints: [] } : none;
    case 'application': {
      const t = appTarget(s, p);
      if (!t || t.kind === 'address' || t.kind === 'workload') return none;
      const e =
        t.kind === 'native'
          ? t.source === 'process'
            ? endpoint.group(t.host, t.workload)
            : endpoint.unit(t.host, t.workload)
          : t.kind === 'compose'
            ? endpoint.container(t.host, t.compose_service)
            : endpoint.container(t.host, p.composeOf(t.host, t.container));
      const unit =
        t.kind === 'native' && t.source === 'process'
          ? p.groupUnit.get(`${t.host}/${t.workload}`)
          : undefined;
      return {
        hosts: [t.host],
        endpoints: [e],
        ...(unit ? { inside: endpoint.unit(t.host, unit) } : {}),
        ...proxyOf(s, t.host),
      };
    }
    default:
      return none;
  }
}

function appTarget(s: Subject, p: Places): Target | null {
  const i = s.id ? p.integrations.get(s.id) : undefined;
  return (i?.target as Target | undefined) ?? null;
}

/** An Nginx or Traefik on a server: the routes Served by knows for that server are its own. */
function proxyOf(s: Subject, host: string | null): Pick<Whereabouts, 'proxy'> {
  if (!host || (s.type !== 'nginx' && s.type !== 'traefik')) return {};
  return { proxy: { source: s.type, host } };
}

// ------------------------------------------------------------------------------- reads

async function readPlaces(
  deps: StoryDeps,
  cluster: ClusterRef,
  scope: ReturnType<Awaited<ReturnType<typeof clustersForOrg>>['scopeOf']>,
  integrationRows: IntegrationRow[],
  atS: number,
  windowS: number,
): Promise<Places> {
  const { db } = deps;
  const integrations = new Map(integrationRows.map((i) => [i.id, i]));
  if (cluster.kind === 'kubernetes') {
    const pods = await db
      .selectFrom('objects')
      .select(['namespace', 'node', 'spec_summary'])
      .where('cluster_id', '=', cluster.id)
      .where('kind', '=', 'Pod')
      .where('deleted_at', 'is', null)
      .execute();
    const podNodes = new Map<string, Set<string>>();
    for (const r of pods) {
      const w = (r.spec_summary as { workload?: { name?: string } } | null)?.workload?.name;
      if (!w || !r.node) continue;
      const k = `${r.namespace}/${w}`;
      const s = podNodes.get(k) ?? new Set<string>();
      s.add(r.node);
      podNodes.set(k, s);
    }
    return {
      kind: 'kubernetes',
      podNodes,
      groupUnit: new Map(),
      integrations,
      composeOf: (_h, c) => c,
    };
  }
  const [containers, groups] = await Promise.all([
    db
      .selectFrom('objects')
      .select(['node', 'name', 'spec_summary'])
      .where('cluster_id', '=', cluster.id)
      .where('kind', '=', 'DockerContainer')
      .execute(),
    scope && deps.victoria
      ? deps.victoria
          .query(
            scope,
            `max by (host, unit, group) (last_over_time(watchlog_process_group_instances[${windowS}s]))`,
            atS,
          )
          .catch((err: Error) => {
            deps.log.warn({ err: err.message }, 'vitals story: process groups failed');
            return [];
          })
      : Promise.resolve([]),
  ]);
  const compose = new Map<string, string>();
  for (const c of containers) {
    const svc = (c.spec_summary as { compose_service?: string } | null)?.compose_service;
    if (svc && c.node) compose.set(`${c.node}/${c.name}`, svc);
  }
  const groupUnit = new Map<string, string>();
  for (const g of groups) {
    const l = g.labels;
    if (l.host && l.group && l.unit) groupUnit.set(`${l.host}/${l.group}`, l.unit);
  }
  return {
    kind: 'server',
    podNodes: new Map(),
    groupUnit,
    integrations,
    composeOf: (h, c) => compose.get(`${h}/${c}`) ?? c,
  };
}

/** The calls of the window from the eBPF flows: one edge per pair of endpoints. */
async function readEdges(
  deps: StoryDeps,
  cluster: ClusterRef,
  scope: Parameters<VictoriaQueryClient['query']>[0] | null,
  places: Places,
  atS: number,
  windowS: number,
): Promise<StoryEdge[]> {
  if (!scope || !deps.victoria) return [];
  const by =
    'namespace, workload_kind, workload, container, compose_service, dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst_service, dst, host';
  let conns: Awaited<ReturnType<VictoriaQueryClient['query']>>;
  let failed: typeof conns;
  try {
    [conns, failed] = await Promise.all([
      deps.victoria.query(
        scope,
        `sum by (${by}) (increase(watchlog_flow_connections_total[${windowS}s]))`,
        atS,
      ),
      deps.victoria.query(
        scope,
        `sum by (${by}) (increase(watchlog_flow_connect_failed_total[${windowS}s]))`,
        atS,
      ),
    ]);
  } catch (err) {
    // No flows: only the other facts link things.
    deps.log.warn({ err: (err as Error).message }, 'vitals story: flows failed');
    return [];
  }
  const out = new Map<string, { calls: number; failed: number }>();
  const add = (l: Record<string, string>, field: 'calls' | 'failed', v: number) => {
    const { from, to } = flowEnds(l, cluster.kind, places.composeOf);
    if (!from || !to || from === to) return;
    const k = `${from}\u0000${to}`;
    const e = out.get(k) ?? { calls: 0, failed: 0 };
    e[field] += v;
    out.set(k, e);
  };
  for (const s of conns) add(s.labels, 'calls', s.points[0]?.[1] ?? 0);
  for (const s of failed) add(s.labels, 'failed', s.points[0]?.[1] ?? 0);
  const minutes = windowS / 60;
  return [...out.entries()]
    .filter(([, e]) => e.calls > 0)
    .map(([k, e]) => {
      const [from, to] = k.split('\u0000') as [string, string];
      return {
        from,
        to,
        perMin: e.calls / minutes,
        failed: Math.min(1, e.failed / e.calls),
      };
    });
}

/** The routes Served by knows on this fleet's servers (nginx, Traefik). */
async function readRoutes(
  db: Database,
  cluster: ClusterRef,
  places: Places,
): Promise<StoryRoute[]> {
  if (cluster.kind !== 'server') return [];
  const rows = await db
    .selectFrom('served_routes')
    .select(['node', 'host', 'kind', 'name', 'source'])
    .where('cluster_id', '=', cluster.id)
    .execute();
  const out: StoryRoute[] = [];
  for (const r of rows) {
    if (r.source !== 'nginx' && r.source !== 'traefik') continue;
    const target =
      r.kind === 'unit'
        ? endpoint.unit(r.node, r.name)
        : r.kind === 'process'
          ? endpoint.group(r.node, r.name)
          : r.kind === 'container'
            ? endpoint.container(r.node, places.composeOf(r.node, r.name))
            : null;
    if (target) out.push({ source: r.source, node: r.node, host: r.host, target });
  }
  return out;
}

/** The change kinds Recent changes reads that are the subject's own. */
const OWN_CHANGES = new Set<ChangeKind>([
  'rollout',
  'image',
  'scale',
  'compose',
  'recreate',
  'unit_changed',
  'release',
  'service_restart',
  'external',
]);

/** Whether a Recent changes entry is about the subject itself. */
function changeOf(
  c: Awaited<ReturnType<typeof readChanges>>[number],
  s: Subject,
  kind: ClusterKind,
): boolean {
  if (!OWN_CHANGES.has(c.kind)) return false;
  if (kind === 'kubernetes')
    return s.kind === 'workload' && c.name === s.name && (c.namespace ?? null) === s.namespace;
  if (s.kind === 'server') return c.kind === 'external' && c.host === s.name;
  if (s.kind !== 'unit' && s.kind !== 'group' && s.kind !== 'container') return false;
  return c.name === s.name && (!c.host || !s.namespace || c.host === s.namespace);
}

/** The probable cause's change step, before the first alert: what changed and when. */
function causeChange(steps: Step[]): Step | null {
  return steps.find((st) => st.object.kind === 'change' && st.at) ?? null;
}

/**
 * One problem's story, or null when the id names no problem of the org (another org's, gone,
 * or never fired).
 */
export async function readStory(deps: StoryDeps, problemId: string): Promise<Story | null> {
  const { db, orgId, nowMs } = deps;
  const m = PROBLEM_ID.exec(problemId);
  if (!m) return null;
  const [, clusterId, alertId] = m as unknown as [string, string, string];
  const { rows, scopeOf } = await clustersForOrg(db, orgId);
  const row = rows.find((c) => c.id === clusterId);
  if (!row) return null;
  const cluster: ClusterRef = {
    id: row.id,
    name: row.name,
    kind: row.kind === 'server' ? 'server' : 'kubernetes',
  };
  const base = () =>
    db
      .selectFrom('alert_states')
      .innerJoin('alert_rules', 'alert_rules.id', 'alert_states.rule_id')
      .select(COLUMNS)
      .where('alert_states.org_id', '=', orgId)
      .where('alert_states.cluster_id', '=', cluster.id);
  const asked = (await base().where('alert_states.id', '=', alertId).executeTakeFirst()) as
    Row | undefined;
  if (!asked?.fired_at) return null;
  const askedAlert = asAlert(asked, cluster.id);

  // The problem: while it fires, every firing alert it groups (the same rule in the same place,
  // as the page); its first alert is where it started.
  const open = asked.state === 'firing' && !asked.resolved_at;
  let members: Row[] = [asked];
  if (open) {
    const key = groupKey(askedAlert);
    const firing = (await base()
      .where('alert_states.state', '=', 'firing')
      .where('alert_states.resolved_at', 'is', null)
      .where('alert_states.fired_at', 'is not', null)
      .where('alert_states.silenced', '=', false)
      .where('alert_states.held', '=', false)
      .execute()) as Row[];
    members = firing.filter(
      (r) => r.id === asked.id || (key && groupKey(asAlert(r, cluster.id)) === key),
    );
    if (!members.some((r) => r.id === asked.id)) members.push(asked);
  }
  const originRow = members.reduce((a, b) =>
    b.fired_at!.getTime() < a.fired_at!.getTime() ||
    (b.fired_at!.getTime() === a.fired_at!.getTime() && b.id < a.id)
      ? b
      : a,
  );
  const startMs = originRow.fired_at!.getTime();
  const end = open ? null : (asked.resolved_at?.getTime() ?? nowMs);
  const until = end ?? nowMs;

  const [candidateRows, integrationRows] = await Promise.all([
    base()
      .where('alert_states.fired_at', 'is not', null)
      .where('alert_states.fired_at', '>', new Date(startMs))
      .where('alert_states.fired_at', '<=', new Date(until))
      .where('alert_states.silenced', '=', false)
      .where('alert_states.held', '=', false)
      .orderBy('alert_states.fired_at')
      .orderBy('alert_states.id')
      .limit(STORY_CANDIDATES_MAX)
      .execute() as Promise<Row[]>,
    db
      .selectFrom('integrations')
      .select(['id', 'name', 'type', 'cluster_id', 'target'])
      .where('org_id', '=', orgId)
      .where('cluster_id', '=', cluster.id)
      .execute() as Promise<IntegrationRow[]>,
  ]);
  const ctx: SubjectContext = {
    integrations: new Map(integrationRows.map((i) => [i.id, i])),
  };
  const storyAlert = (r: Row): StoryAlert => {
    const a = asAlert(r, cluster.id);
    return {
      id: r.id,
      title: resolvedTitle(r, cluster, nowMs),
      severity: r.severity === 'critical' ? 'critical' : 'warning',
      firedAt: r.fired_at!.getTime(),
      resolvedAt: r.resolved_at ? r.resolved_at.getTime() : null,
      subject: alertSubject(a, cluster, ctx),
    };
  };
  const origin = storyAlert(originRow);
  const candidates = candidateRows.map(storyAlert);

  const scope = scopeOf(cluster.id);
  const atS = Math.floor(until / 1000);
  const windowS = Math.min(
    FLOWS_MAX_S,
    Math.max(300, Math.ceil((until - (startMs - STORY_FLOWS_BEFORE_MS)) / 1000)),
  );
  const places = await readPlaces(deps, cluster, scope, integrationRows, atS, windowS);
  const [flowEdges, routes, causeAnswer] = await Promise.all([
    readEdges(deps, cluster, scope, places, atS, windowS),
    readRoutes(db, cluster, places),
    deps.causes && deps.reader
      ? deps.causes
          // As the alert's page has it (ADR-313): a resolved problem's cause is the one kept.
          .answers(deps.reader, orgId, [{ cluster, subject: { kind: 'alert', id: origin.id } }], {
            kept: true,
          })
          .then((a) => a[0])
          .catch((err: Error) => {
            deps.log.warn({ err: err.message }, 'vitals story: cause failed');
            return undefined;
          })
      : Promise.resolve(undefined),
  ]);
  // A connection alert names its own call: "demo-load.service cannot reach orders.service".
  const alertEdges: StoryEdge[] = [];
  for (const r of [originRow, ...candidateRows]) {
    if (r.rule_key !== CONNECTION_RULE) continue;
    const { from, to } = flowEnds(
      r.labels as Record<string, string>,
      cluster.kind,
      places.composeOf,
    );
    const v = Number((r.details as { value?: unknown } | null)?.value);
    if (from && to && from !== to)
      alertEdges.push({
        from,
        to,
        perMin: null,
        failed: Number.isFinite(v) ? Math.min(1, v) : null,
      });
  }

  const cause: StoryCause | null = causeAnswer
    ? { state: causeAnswer.state, headline: causeAnswer.headline }
    : null;
  // The change: the probable cause's own (likely first), else Recent changes on the subject.
  let change: StoryChange | null = null;
  const chains = causeAnswer
    ? [...causeAnswer.causes].sort(
        (a, b) => Number(b.strength === 'likely') - Number(a.strength === 'likely'),
      )
    : [];
  for (const c of chains) {
    const st = causeChange(c.chain);
    if (!st || Date.parse(st.at!) > startMs) continue;
    change = {
      at: Date.parse(st.at!),
      name: st.object.name,
      kind: null,
      step: { code: st.code, facts: st.facts },
      facts: {},
    };
    break;
  }
  if (!change && origin.subject) {
    try {
      const recent = await readChanges(db, cluster.id, startMs - STORY_CHANGE_MS, startMs);
      const own = recent.filter((c) => changeOf(c, origin.subject!, cluster.kind)).at(-1);
      if (own)
        change = { at: own.at, name: own.name, kind: own.kind, step: null, facts: own.facts };
    } catch (err) {
      deps.log.warn({ err: (err as Error).message }, 'vitals story: changes failed');
    }
  }

  return buildStory({
    nowMs,
    cluster,
    origin,
    end,
    candidates,
    whereabouts: (s) => whereaboutsOf(s, places),
    edges: [...flowEdges, ...alertEdges],
    routes,
    change,
    cause,
  });
}
