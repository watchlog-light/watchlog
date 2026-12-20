// SPDX-License-Identifier: AGPL-3.0-only
// The demo's scenarios (ADR-314): each one is a fault the demo makes on purpose, found by its
// alert's rule key and labels. GET /demo/scenarios answers each one's newest occurrence, the
// firing one first, else the last resolved within 7 days, and nothing when there is neither.
// The guide's words and steps are the web's (web/src/guide/); this is only where to look.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';

export interface DemoScenario {
  id: string;
  /** The rule's key: its own, or the default rule's it came from. */
  rule: string;
  /** Labels the alert must carry, each with this value. */
  labels: Record<string, string>;
}

export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  {
    id: 'rabbitmq-queue',
    rule: 'rabbitmq_queue_unconsumed',
    labels: { queue: 'orders.payments' },
  },
  {
    id: 'postgres-lock',
    rule: 'postgres_blocking',
    labels: { service_name: 'shop/postgres' },
  },
  {
    // pricing's bad release and its rollback every hour (1.21.0): "since its last change" on
    // Kubernetes, as server-release tells it on a server.
    id: 'crashing-workload',
    rule: 'k8s.pod.crashloop',
    labels: { namespace: 'shop', workload: 'pricing' },
  },
  {
    id: 'server-release',
    rule: 'server.unit.crashloop',
    labels: { node: 'demo-server', unit: 'orders.service' },
  },
  {
    // api scaled to 0 twice an hour: Traefik answers its calls with 503 itself (1.21.0).
    id: 'api-503',
    rule: 'traefik_no_server_up',
    labels: { service_name: 'traefik/traefik' },
  },
  {
    // Sessions written with no expiry fill Redis twice an hour (1.21.0).
    id: 'redis-memory',
    rule: 'redis_memory_high',
    labels: { service_name: 'shop/redis' },
  },
];

/** How far back a resolved occurrence still counts: older, the picker hides the scenario. */
export const SCENARIO_LOOKBACK_MS = 7 * 86_400_000;

export interface Occurrence {
  alertId: string;
  clusterId: string;
  firing: boolean;
  firedAt: string;
  resolvedAt: string | null;
  labels: Record<string, string>;
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** The newest occurrence of one scenario in an org, or null. */
export async function occurrenceOf(
  db: Database,
  orgId: string,
  s: DemoScenario,
  now = new Date(),
): Promise<Occurrence | null> {
  const since = new Date(now.getTime() - SCENARIO_LOOKBACK_MS);
  const row = await db
    .selectFrom('alert_states as s')
    .innerJoin('alert_rules as r', 'r.id', 's.rule_id')
    .select(['s.id', 's.cluster_id', 's.state', 's.fired_at', 's.resolved_at', 's.labels'])
    .where('s.org_id', '=', orgId)
    .where('s.cluster_id', 'is not', null)
    .where('s.fired_at', 'is not', null)
    .where(sql<boolean>`coalesce(r.rule_key, r.default_key) = ${s.rule}`)
    .where(sql<boolean>`s.labels @> ${JSON.stringify(s.labels)}::jsonb`)
    .where((eb) =>
      eb.or([
        eb.and([eb('s.state', '=', 'firing'), eb('s.held', '=', false)]),
        eb.and([eb('s.state', '=', 'resolved'), eb('s.resolved_at', '>=', since)]),
      ]),
    )
    .orderBy(sql`s.state = 'firing'`, 'desc')
    .orderBy(sql`coalesce(s.resolved_at, s.fired_at)`, 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!row) return null;
  return {
    alertId: row.id,
    clusterId: row.cluster_id!,
    firing: row.state === 'firing',
    firedAt: iso(row.fired_at!),
    resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
    labels: Object.fromEntries(
      Object.entries((row.labels ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
    ),
  };
}

/** Every scenario with its newest occurrence (null when it has none to show). */
export async function scenarioOccurrences(
  db: Database,
  orgId: string,
  now = new Date(),
): Promise<{ id: string; occurrence: Occurrence | null }[]> {
  return Promise.all(
    DEMO_SCENARIOS.map(async (s) => ({
      id: s.id,
      occurrence: await occurrenceOf(db, orgId, s, now),
    })),
  );
}
