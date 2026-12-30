// SPDX-License-Identifier: AGPL-3.0-only
// The internal API's shared answers (ADR-177, ADR-179): an org's entitlements and usage.
import { Type } from 'typebox';
import { customLimits, type Entitlement } from '../entitlements/plans.js';

export const Limit = Type.Union([Type.Integer({ minimum: 0, maximum: 1_000_000 }), Type.Null()]);
export const PlanLiteral = Type.Union([
  Type.Literal('free'),
  Type.Literal('pro'),
  Type.Literal('enterprise'),
]);

export const EntitlementView = Type.Object({
  orgId: Type.String(),
  plan: PlanLiteral,
  source: Type.String(),
  clusters: Limit,
  nodes: Limit,
  users: Limit,
  retentionDays: Type.Integer(),
  proFeatures: Type.Boolean(),
  betaUntil: Type.Union([Type.String(), Type.Null()]),
  graceUntil: Type.Union([Type.String(), Type.Null()]),
  previousRetentionDays: Type.Union([Type.Integer(), Type.Null()]),
  retentionChangedAt: Type.Union([Type.String(), Type.Null()]),
  stored: Type.Boolean(),
  /** The nodes Free has for this org when it isn't the plan's default (kept from before 1.37.0). */
  freeNodes: Limit,
  /** Which limits are the org's own (not its plan's default): an admin form fills in only these. */
  custom: Type.Object({
    clusters: Type.Boolean(),
    nodes: Type.Boolean(),
    users: Type.Boolean(),
    retentionDays: Type.Boolean(),
  }),
});

export const UsageView = Type.Object({
  orgId: Type.String(),
  from: Type.String(),
  to: Type.String(),
  hoursInPeriod: Type.Integer(),
  p95: Type.Integer(),
  peak: Type.Integer(),
  hours: Type.Array(
    Type.Object({
      hour: Type.String(),
      nodes: Type.Integer(),
      dockerHosts: Type.Integer(),
      // Network devices (ADR-233), as many as there are. `total`, and so the p95 and the peak,
      // count three as one server (ADR-362).
      devices: Type.Integer(),
      total: Type.Integer(),
    }),
  ),
});

export function entitlementView(e: Entitlement) {
  return {
    orgId: e.orgId,
    plan: e.plan,
    source: e.source,
    clusters: e.clusters,
    nodes: e.nodes,
    users: e.users,
    retentionDays: e.retentionDays,
    proFeatures: e.proFeatures,
    betaUntil: e.betaUntil?.toISOString() ?? null,
    graceUntil: e.graceUntil?.toISOString() ?? null,
    previousRetentionDays: e.previousRetentionDays,
    retentionChangedAt: e.retentionChangedAt?.toISOString() ?? null,
    stored: e.stored,
    freeNodes: e.freeNodes,
    custom: customLimits(e),
  };
}
