// SPDX-License-Identifier: AGPL-3.0-only
// What Egress knows that Security shows too (SPEC §4.20, ADR-356): its two alerts that are
// firing, by what sends (a server's service, process group or container, a cluster's workload),
// and where databases began to connect to. Read from what is stored; nothing is measured twice.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { EGRESS_LARGE_UPLOAD, EGRESS_RAW_IP } from '../egress/rules.js';
import type { SourceIdentity } from '../egress/inventory.js';
import { kindOfImage, SERVICE_KINDS } from '../integrations/discovery.js';
import type { ClusterRow } from './gather.js';
import { DAY_MS, KNOWN_AFTER_DAYS, type Outward, type Talker } from './judge.js';

/** The applications that keep data and have nobody on the internet to call. */
const STORES = new Set<string>(['redis', 'postgres', 'mysql', 'mongodb', 'elasticsearch']);
/** At most this many of each are shown: more is Egress's page. */
const MAX = 200;

export type Who = Pick<Talker, 'node' | 'kind' | 'name' | 'namespace' | 'project'>;
/** What is known of something that sends: its images, and when it was made if that was today. */
export type About = (who: Who) => { images: string[]; made?: Date };

/** Who sends, from an alert's labels (sourceLabels in egress/rules.ts). */
function whoOf(l: Record<string, string>): Who | null {
  if (l.namespace && l.workload && l.workload_kind)
    return { namespace: l.namespace, kind: l.workload_kind, name: l.workload };
  if (l.node && l.workload)
    return {
      node: l.node,
      kind: l.workload_kind === 'Service' ? 'service' : 'process',
      name: l.workload,
    };
  if (l.compose_project && l.compose_service)
    return { kind: 'container', project: l.compose_project, name: l.compose_service };
  return l.node && l.container ? { node: l.node, kind: 'container', name: l.container } : null;
}

/** The same of a row of the inventory, whose server is its `host`. */
const labelsOf = ({ host, ...rest }: SourceIdentity): Record<string, string> => ({
  ...rest,
  ...(host ? { node: host } : {}),
});

interface AlertRow {
  key: string;
  labels: Record<string, string>;
  details: {
    connections?: number;
    threshold?: number;
    sentBytes?: number;
    members?: { labels: Record<string, string>; connections: number }[];
  };
  started_at: Date;
}

/** `about` says which images something runs: only an image tells that a container is a database. */
export async function outwardOf(
  db: Database,
  cluster: ClusterRow,
  now: Date,
  about: About,
): Promise<Outward> {
  const [rules, firing, connected] = await Promise.all([
    sql<{ key: string }>`
      SELECT DISTINCT coalesce(rule_key, default_key) AS key
        FROM alert_rules
       WHERE org_id = ${cluster.org_id} AND enabled AND NOT plan_paused
         AND (cluster_id IS NULL OR cluster_id = ${cluster.id})
         AND coalesce(rule_key, default_key) = ANY(${[EGRESS_RAW_IP, EGRESS_LARGE_UPLOAD]}::text[])`.execute(
      db,
    ),
    sql<AlertRow>`
      SELECT coalesce(r.rule_key, r.default_key) AS key, a.labels, a.details, a.started_at
        FROM alert_states a JOIN alert_rules r ON r.id = a.rule_id
       WHERE a.cluster_id = ${cluster.id} AND a.state = 'firing'
         AND coalesce(r.rule_key, r.default_key) = ANY(${[EGRESS_RAW_IP, EGRESS_LARGE_UPLOAD]}::text[])
       ORDER BY a.started_at, a.id
       LIMIT ${sql.lit(MAX)}`.execute(db),
    sql<{ source: SourceIdentity; destination: string; port: number; first_seen: Date }>`
      SELECT source, destination, port, first_seen
        FROM egress_destinations
       WHERE cluster_id = ${cluster.id} AND NOT first_seen_before AND pattern IS NULL
         AND destination_class IN ('name', 'public_network', 'internet')
         AND first_seen >= ${new Date(now.getTime() - KNOWN_AFTER_DAYS * DAY_MS)}
       ORDER BY first_seen DESC
       LIMIT 2000`.execute(db),
  ]);
  const on = new Set(rules.rows.map((r) => r.key));
  const talkers = (key: string, n: (a: AlertRow, connections?: number) => number | undefined) =>
    firing.rows
      .filter((a) => a.key === key)
      .flatMap((a) =>
        (a.details.members ?? [{ labels: a.labels, connections: undefined }]).flatMap((m) => {
          const who = whoOf(m.labels);
          const { destination, port } = a.labels;
          if (!who || !destination) return [];
          const count = n(a, m.connections);
          const few = (m.connections ?? Infinity) <= (a.details.threshold ?? 0);
          return [
            {
              ...who,
              destination,
              port: Number(port) || 0,
              since: a.started_at,
              ...(count === undefined ? {} : { n: count }),
              ...(few ? { few } : {}),
            },
          ];
        }),
      )
      .slice(0, MAX);
  return {
    rawIp: on.has(EGRESS_RAW_IP)
      ? talkers(EGRESS_RAW_IP, (a, connections) => connections ?? a.details.connections)
      : 'off',
    uploads: on.has(EGRESS_LARGE_UPLOAD)
      ? talkers(EGRESS_LARGE_UPLOAD, (a) => a.details.sentBytes)
      : 'off',
    databases: connected.rows
      .flatMap((d) => {
        const who = whoOf(labelsOf(d.source));
        if (!who) return [];
        const { images, made } = about(who);
        const at = { destination: d.destination, port: d.port, since: d.first_seen };
        return isStore(who, images) ? [{ ...who, ...at, ...(made ? { made } : {}) }] : [];
      })
      .slice(0, MAX),
  };
}

/** Whether it is a database that serves; a job that runs a database's own client isn't. */
function isStore(who: Who, images: string[]): boolean {
  if (who.kind === 'service' || who.kind === 'process')
    return SERVICE_KINDS.some((k) => STORES.has(k.type) && !!k.native?.test(who.name));
  if (who.kind === 'Job' || who.kind === 'CronJob' || who.kind === 'Pod') return false;
  return images.some((image) => STORES.has(kindOfImage(image)?.type ?? ''));
}
