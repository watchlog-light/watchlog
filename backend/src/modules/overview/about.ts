// SPDX-License-Identifier: AGPL-3.0-only
// What a problem is about (ADR-334): the kind of thing (the row's icon), what people call it and
// where it is, read from the labels its alert or its finding carries.

export const PROBLEM_KINDS = [
  'application',
  'workload',
  'container',
  'service',
  'process',
  'server',
  'node',
  'volume',
  'job',
  'certificate',
  'monitor',
  'destination',
  'device',
  'cluster',
] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

export interface ProblemAbout {
  /** What people call it: `payments-worker`, `nginx.service`, `follizo.com`. */
  name: string;
  /** Where it is: its namespace, Compose project or server; null when it is nowhere else. */
  where: string | null;
  /** Its id for the page about it: the application's, certificate's, job's or monitor's. */
  id: string | null;
  /** An application's type (postgres, redis…), for its logo. */
  type: string | null;
}

export interface AboutInput {
  ruleKey: string | null;
  labels: Record<string, string>;
  details: Record<string, unknown>;
  platform: 'kubernetes' | 'server';
  clusterName: string;
  /** The application behind a service label: its type and name. */
  application?: (id: string) => { type: string; name: string } | undefined;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** A server workload's kind by its label (`workload_kind` or the rule's own labels). */
function serverWorkload(l: Record<string, string>): { kind: ProblemKind; name: string } | null {
  if (l.workload)
    return {
      kind: /process/i.test(l.workload_kind ?? '') ? 'process' : 'service',
      name: l.workload,
    };
  // A process group inside a unit carries both: the group is what the alert is about.
  if (l.group) return { kind: 'process', name: l.group };
  if (l.unit) return { kind: 'service', name: l.unit };
  return null;
}

export function problemAbout(i: AboutInput): { kind: ProblemKind; about: ProblemAbout } {
  const l = i.labels;
  const out = (
    kind: ProblemKind,
    name: string,
    where: string | null | undefined,
    id: string | null = null,
    type: string | null = null,
  ) => ({ kind, about: { name, where: where || null, id, type } });

  if (l.monitor_id) return out('monitor', l.monitor ?? l.monitor_id, null, l.monitor_id);
  if (l.certificate !== undefined)
    return out('certificate', l.certificate, l.node, str(i.details.certId));
  if (l.job) return out('job', l.job, l.node, str(i.details.jobId));
  if (l.workload_kind === 'CronJob')
    return out('job', l.workload ?? '', l.namespace, str(i.details.jobId));
  if (l.service) {
    const app = i.application?.(l.service);
    return out(
      'application',
      app?.name ?? l.service_name ?? l.service,
      null,
      l.service,
      app?.type ?? null,
    );
  }
  if (l.device) return out('device', l.device, null);
  if (l.pvc) return out('volume', l.pvc, l.namespace);
  // One-off containers and Jobs of an image (ADR-368): there is no one object to lead to.
  if (l.image && !l.container && !l.workload)
    return out(
      i.platform === 'server' ? 'container' : 'workload',
      `${l.image} (one-off)`,
      l.namespace ?? null,
    );
  if (i.platform === 'server') {
    if (l.compose_service) return out('container', l.compose_service, l.compose_project);
    if (l.container) return out('container', l.container, l.node ?? l.host);
    const w = serverWorkload(l);
    if (w) return out(w.kind, w.name, l.node ?? l.host);
    const host = l.node ?? l.host;
    if (host) return out('server', host, null);
  } else {
    const name = l.workload ?? l.pod ?? l.container;
    if (name) return out('workload', name, l.namespace);
    if (l.src_workload) return out('workload', l.src_workload, l.src_namespace);
    if (l.node) return out('node', l.node, null);
    if (l.namespace) return out('workload', l.namespace, null);
  }
  // Only a destination (a merged egress alert of a whole server has its node, above).
  if (l.destination) return out('destination', l.destination, null);
  return out('cluster', i.clusterName, null);
}
