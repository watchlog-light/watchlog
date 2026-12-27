// SPDX-License-Identifier: AGPL-3.0-only
// A pod's volume claims and a workload's autoscaler (ADR-337), as its detail and the cause rules
// show them: what the agent already sends of both, joined to the volumes' use.
import { Type, type Static } from 'typebox';
import { EventSchema, NullableNumber, NullableString } from './schemas.js';
import type { ObjectRow } from './views.js';

/** From this share used a claim counts as full. */
export const CLAIM_FULL_RATIO = 0.98;

export const ClaimSchema = Type.Object({
  name: Type.String(),
  /** Pending, Bound or Lost; null when the claim doesn't exist. */
  phase: NullableString,
  storageClass: NullableString,
  /** Used share, 0 to 1; null when the kubelet doesn't report it. */
  used: NullableNumber,
  /** Since when it is full (98 %), within the last hour; null when it isn't, or for longer. */
  fullSince: NullableString,
  events: Type.Array(EventSchema),
});
export type Claim = Static<typeof ClaimSchema>;

export interface Autoscaler {
  name: string;
  min: number | null;
  max: number | null;
  current: number | null;
  lastScaleAt: string | null;
}

/** When a claim's used share last rose to full and stayed there. */
export function fullSince(points: [number, number | null][], from: number): string | null {
  let start: number | null = null;
  let first = true;
  for (const [t, v] of points) {
    if (v === null) continue;
    if (v < CLAIM_FULL_RATIO) start = null;
    else start ??= first ? from - 1 : t;
    first = false;
  }
  return start === null || start < from ? null : new Date(start * 1000).toISOString();
}

interface HpaSpec {
  target?: { kind?: string; name?: string };
  min?: number | null;
  max?: number | null;
}
interface HpaStatus {
  current?: number | null;
  last_scale?: string | null;
}

/** The autoscaler of each workload, by "<namespace>/<Kind>/<name>". */
export function autoscalers(rows: ObjectRow[]): Map<string, Autoscaler> {
  const out = new Map<string, Autoscaler>();
  for (const r of rows) {
    const spec = r.spec_summary as HpaSpec;
    const st = r.status_summary as HpaStatus;
    if (!spec.target?.kind || !spec.target.name) continue;
    out.set(`${r.namespace}/${spec.target.kind}/${spec.target.name}`, {
      name: r.name,
      // Kubernetes' own default when the object doesn't say.
      min: spec.min ?? 1,
      max: spec.max ?? null,
      current: st.current ?? null,
      lastScaleAt: st.last_scale ?? null,
    });
  }
  return out;
}
