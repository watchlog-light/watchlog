// SPDX-License-Identifier: AGPL-3.0-only
// One cluster's or fleet's problems with what they are built from, read in one place for its
// Overview (ADR-110) and GET /problems (the Problems page and the sidebar's count), so the two
// lists never differ. Kubernetes: the firing alerts, the nodes, the pods and the volumes' usage.
// Server fleets: the firing alerts (services, process groups and containers alike), the
// containers, the hosts reporting now and the recent host boots. `addCauses` adds each
// problem's probable cause the same way for both routes.
import { containerStops } from '../docker/stops.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../../db/index.js';
import type { QuerySeries } from '../../lib/victoria.js';
import { causeReader, problemSubject, type CausesService } from '../causes/likely.js';
import type { ClusterRef } from '../causes/resolve.js';
import { CLUSTER_STALE_MS } from '../clusters/service.js';
import { hostBoots } from '../docker/host-restart.js';
import type { ObjectRow } from '../kubernetes/views.js';
import { buildQuery, type QueryScope } from '../query/catalog.js';
import {
  loadFindings,
  loadMuting,
  noFindings,
  noMuting,
  type ApplicationFinding,
  type FindingInput,
  type Muting,
} from './findings.js';
import { kubernetesProblems, podWorkloads, serverProblems } from './cluster-problems.js';
import { refusedWorkloads } from './refused.js';
import { uptimeProblems } from '../uptime/problems.js';
import { firingAlerts, type Problem, type Problems } from './problems.js';

/** One instant query; the caller decides what a storage error gives. */
export type Instant = (expr: string) => Promise<QuerySeries[]>;

/** GET /applications read in process, as the caller: the health the sidebar's badge counts. */
export type ApplicationsOf = (clusterId?: string) => Promise<ApplicationFinding[]>;

/**
 * Reads the applications for the problem lists. When they can't be read the list stands
 * without them, and the Applications page says what is wrong.
 */
export const applicationsReader =
  (app: FastifyInstance, request: FastifyRequest): ApplicationsOf =>
  (clusterId) =>
    causeReader(app, request)
      .get<{ applications: ApplicationFinding[] }>(
        '/applications',
        clusterId ? { cluster: clusterId } : {},
      )
      .then((r) => r.applications)
      .catch((err: Error) => {
        request.log.warn({ err: err.message }, 'applications for problems failed');
        return [];
      });

/** One cluster's findings and what is snoozed; nothing without an org (an internal caller). */
async function extrasOf(
  db: Database,
  cluster: { id: string; orgId?: string },
  nowMs: number,
  applications: ApplicationsOf | undefined,
): Promise<{ findings: FindingInput; muting: Muting }> {
  if (!cluster.orgId) return { findings: noFindings(), muting: noMuting() };
  const [found, muting] = await Promise.all([
    Promise.resolve(applications?.(cluster.id) ?? []).then((apps) =>
      loadFindings(db, [cluster.id], nowMs, apps),
    ),
    loadMuting(db, cluster.orgId, nowMs),
  ]);
  return { findings: found.get(cluster.id) ?? noFindings(), muting };
}

/** The findings in these namespaces: a reader of a few sees nothing of the others. */
function inNamespaces(f: FindingInput, namespaces: string[] | undefined): FindingInput {
  if (!namespaces) return f;
  return {
    ...f,
    certificates: [],
    applications: [],
    jobs: f.jobs.filter((j) => namespaces.includes(j.name.split('/')[0]!)),
  };
}

/** The alert rule of an agent that stopped reporting (alerts/defaults.ts). */
const NOT_REPORTING = 'agent.not_reporting';

/** The cluster's agents: their node or host, mode, capabilities and last report. */
export function agentRows(db: Database, clusterId: string) {
  return db
    .selectFrom('agent_instances')
    .select(['node', 'mode', 'capabilities', 'last_seen_at'])
    .where('cluster_id', '=', clusterId)
    .execute();
}

/** A Kubernetes cluster's objects of these kinds, in these namespaces when given. */
export function kubernetesObjects(
  db: Database,
  clusterId: string,
  kinds: string[],
  namespaces?: string[],
) {
  let q = db
    .selectFrom('objects')
    .select(['kind', 'namespace', 'name', 'node', 'spec_summary', 'status_summary'])
    .where('cluster_id', '=', clusterId)
    .where('source', '=', 'kubernetes')
    .where('kind', 'in', kinds)
    .where('deleted_at', 'is', null);
  if (namespaces) q = q.where('namespace', 'in', namespaces);
  return q.execute() as Promise<ObjectRow[]>;
}

/** A Kubernetes cluster's problems, with the alerts, nodes and pods they come from. */
export async function kubernetesProblemInput(
  db: Database,
  instant: Instant,
  cluster: { id: string; name: string; orgId?: string },
  nowMs: number,
  namespaces?: string[],
  applications?: ApplicationsOf,
) {
  const scope: QueryScope = namespaces ? { namespaces } : {};
  const [alerts, nodes, pods, pvc, uptime, extras, refused] = await Promise.all([
    firingAlerts(db, cluster.id),
    kubernetesObjects(db, cluster.id, ['Node']),
    kubernetesObjects(db, cluster.id, ['Pod'], namespaces),
    instant(buildQuery('pvc.utilization', scope, 15).expr),
    // A namespace-scoped reader sees the cluster's own problems only.
    cluster.orgId && !namespaces ? uptimeProblems(db, cluster.orgId, cluster, nowMs) : [],
    extrasOf(db, cluster, nowMs, applications),
    refusedWorkloads(db, [cluster.id], nowMs, namespaces),
  ]);
  const podWorkload = podWorkloads(pods);
  const problems = kubernetesProblems({
    alerts,
    nodes,
    pods,
    pvc: pvc.flatMap((s) =>
      s.points[0]?.[1] == null
        ? []
        : [
            {
              namespace: s.labels.namespace ?? '',
              name: s.labels.persistentvolumeclaim ?? '',
              ratio: s.points[0][1],
            },
          ],
    ),
    refused: refused.get(cluster.id),
    clusterName: cluster.name,
    now: nowMs,
    podWorkload,
    uptime,
    clusterId: cluster.id,
    findings: inNamespaces(extras.findings, namespaces),
    muting: extras.muting,
  });
  return { alerts, nodes, pods, podWorkload, problems };
}

/**
 * A Server fleet's problems, with the agents, alerts, containers, live hosts and host boots
 * they come from.
 */
export async function serverProblemInput(
  db: Database,
  instant: Instant,
  cluster: { id: string; name: string; orgId?: string },
  nowMs: number,
  applications?: ApplicationsOf,
) {
  const [agents, alerts, containers, boots, uptime, stopsOf, extras] = await Promise.all([
    agentRows(db, cluster.id),
    firingAlerts(db, cluster.id),
    db
      .selectFrom('objects')
      .select(['node', 'name', 'namespace', 'spec_summary', 'status_summary'])
      .where('cluster_id', '=', cluster.id)
      .where('kind', '=', 'DockerContainer')
      .where('deleted_at', 'is', null)
      .execute(),
    hostBoots(instant, nowMs / 1000),
    cluster.orgId ? uptimeProblems(db, cluster.orgId, cluster, nowMs) : [],
    containerStops(db, [cluster.id], nowMs),
    extrasOf(db, cluster, nowMs, applications),
  ]);
  const stops = stopsOf.get(cluster.id) ?? new Map<string, number>();
  const liveHosts = new Set(
    agents
      .filter((a) => a.mode === 'docker' && nowMs - a.last_seen_at.getTime() <= CLUSTER_STALE_MS)
      .map((a) => a.node),
  );
  const problems = serverProblems({
    alerts,
    containers,
    liveHosts,
    boots,
    stops,
    clusterName: cluster.name,
    now: nowMs,
    uptime,
    clusterId: cluster.id,
    findings: extras.findings,
    muting: extras.muting,
  });
  return { agents, alerts, containers, liveHosts, boots, stops, problems };
}

/** A cluster's or fleet's problems alone: what its Overview's `problems` is. */
export async function clusterProblems(
  db: Database,
  instant: Instant,
  cluster: ClusterRef & { orgId?: string },
  nowMs: number,
  namespaces?: string[],
  applications?: ApplicationsOf,
): Promise<Problems> {
  return cluster.kind === 'server'
    ? (await serverProblemInput(db, instant, cluster, nowMs, applications)).problems
    : (await kubernetesProblemInput(db, instant, cluster, nowMs, namespaces, applications))
        .problems;
}

/**
 * Each problem's probable cause, in place (ADR-155, ADR-156): its state; the likely cause
 * with its evidence chain, else the first possible ones; the answer's headline, what it is
 * about and how many checks applied. The first LIST_MAX problems at most, within the list's
 * budget (CausesService.summaries); one not worked out in time keeps none of these fields.
 */
export async function addCauses(
  app: FastifyInstance,
  request: FastifyRequest,
  causes: CausesService,
  cluster: ClusterRef,
  items: Problem[],
): Promise<void> {
  const jobs = items.flatMap((p, i) => {
    // An agent that stopped reporting is where it starts: no cause line (ADR-159).
    if (p.ruleKey === NOT_REPORTING) return [];
    // A down monitor: its linked thing here, or nothing (its alert has no cluster).
    const subject = p.monitorId ? p.causeSubject : problemSubject(p, cluster.kind);
    return subject ? [{ i, job: { cluster, subject } }] : [];
  });
  const found = await causes.summaries(
    causeReader(app, request),
    request.user!.org.id,
    jobs.map((j) => j.job),
    // As the alert's own page answers (ADR-313): a surer cause seen earlier still stands.
    { kept: true },
  );
  jobs.forEach(({ i }, n) => {
    const s = found[n];
    if (!s) return;
    items[i] = {
      ...items[i]!,
      causeState: s.state,
      ...(s.likely ? { likelyCause: s.likely } : {}),
      ...(s.possible.length ? { possibleCauses: s.possible } : {}),
      ...(s.chain ? { causeChain: s.chain } : {}),
      causeHeadline: s.headline,
      causeAbout: s.about,
      causeChecked: s.checked,
    };
  });
}
