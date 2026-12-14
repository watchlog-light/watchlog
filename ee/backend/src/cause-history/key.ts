// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// Which occurrences are "the same cause" (Has this happened before?, Pro): the same rule
// explaining the same object. Pod names change from one occurrence to the next, so a pod is
// keyed by its workload (from the alert's labels); a container or service by its own name, and
// `target` is what it calls. The
// writer stores the key with each resolved alert; the route keys the firing ones the same way.

/** A likely cause as alert_states.cause.likely holds it (causes/likely.ts LikelyCause). */
export interface LikelyShape {
  rule: string;
  code: string;
  facts: Facts;
  headline: { code: string; facts: Facts };
  subject: string;
}

export type Facts = Record<string, string | number | null>;

/** The labels an alert's object is named by, first found wins (the cluster's own kinds). */
const NAME_LABELS = [
  'workload',
  'service_name',
  'compose_service',
  'container',
  'unit',
  'group',
  'pod',
  'device',
  'node',
];

const text = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A sentence's facts as the API sends them: strings, numbers and nulls only. */
export function cleanFacts(v: unknown): Facts {
  const out: Facts = {};
  if (!isObject(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    out[k] = x === null || typeof x === 'string' || typeof x === 'number' ? x : JSON.stringify(x);
  }
  return out;
}

/** A stored likely cause, read defensively: null when it has no rule, code or headline. */
export function readLikely(v: unknown): LikelyShape | null {
  if (!isObject(v) || !isObject(v.headline)) return null;
  const rule = text(v.rule);
  const code = text(v.code);
  if (!rule || !code) return null;
  return {
    rule,
    code,
    facts: cleanFacts(v.facts),
    headline: { code: text(v.headline.code), facts: cleanFacts(v.headline.facts) },
    subject: text(v.subject),
  };
}

/**
 * The cause's key and the name it is shown by: `<rule>|<name>|<target>`, where name is the
 * headline's `name` (else the alert's object from its labels) and target the headline's
 * `target` ('' when it has none). A pod is named by its workload (ADR-287): its name changes
 * with every rollout, so two pods of one workload are one cause, shown without the hash.
 */
export function causeKey(
  likely: Pick<LikelyShape, 'rule' | 'headline'>,
  labels: Record<string, unknown> = {},
): { key: string; name: string } {
  const facts = likely.headline.facts;
  const named =
    text(facts.name) || NAME_LABELS.map((k) => text(labels[k])).find((n) => n !== '') || '';
  const workload = text(labels.workload);
  const name = workload && named === text(labels.pod) ? workload : named;
  return { key: `${likely.rule}|${name}|${text(facts.target)}`, name };
}
