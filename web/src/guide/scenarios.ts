// SPDX-License-Identifier: AGPL-3.0-only
// The demo's scenarios (ADR-314): what each card says and where each step points. The backend
// says where each one last happened (GET /demo/scenarios); the words are in ./en.json. Steps run
// on that occurrence: 1 the alert arrives, 2 WatchLog names the cause, 3 the evidence, 4 the last
// page. A step whose page has nothing to show says so in one line and never points at an empty
// area: its target is only asked for when the data says it is there.
import type { Causes, DemoScenarioOccurrence } from '@watchlog/api-types';
import type { RouteLocationRaw } from 'vue-router';

export type ScenarioId =
  | 'rabbitmq-queue'
  | 'postgres-lock'
  | 'crashing-workload'
  | 'server-release'
  | 'api-503'
  | 'redis-memory';
export type ScenarioIcon = 'queue' | 'database' | 'box' | 'server' | 'globe';

export interface ScenarioDef {
  id: ScenarioId;
  icon: ScenarioIcon;
  tag: 'kubernetes' | 'database' | 'server' | 'cache';
  /** A Server fleet's: its last step speaks of servers, not a cluster (ADR-124). */
  server?: boolean;
  /** The cause headlines its step 2 text describes; another answer gets the plain sentence. */
  causes: string[];
  /** Step 3: the evidence's page and the region on it, from the occurrence and its cause. */
  evidence: (o: DemoScenarioOccurrence, a: Causes | null) => Target | null;
}

export interface Target {
  to: RouteLocationRaw;
  /** A CSS selector inside the page's content. */
  selector: string;
}

/** The first pod a likely cause names (a queue's consumer), as namespace and name. */
export function causePod(a: Causes | null): { namespace: string; name: string } | null {
  for (const c of a?.causes ?? []) {
    for (const s of c.chain ?? []) {
      if (s.object.kind !== 'pod') continue;
      const [namespace, name] = s.object.ref.split('/');
      if (namespace && name) return { namespace, name };
    }
  }
  return null;
}

const alertPage = (o: DemoScenarioOccurrence): RouteLocationRaw => ({
  name: 'alert',
  params: { id: o.alertId },
  query: { cluster: o.clusterId },
});

/** A region of the occurrence's own alert page. */
const alertRegion = (o: DemoScenarioOccurrence, selector: string): Target => ({
  to: alertPage(o),
  selector,
});

const podPage = (clusterId: string, namespace: string, name: string): RouteLocationRaw => ({
  name: 'pod',
  params: { namespace, name },
  query: { cluster: clusterId },
});

export const SCENARIOS: readonly ScenarioDef[] = [
  {
    id: 'rabbitmq-queue',
    icon: 'queue',
    tag: 'kubernetes',
    causes: ['app_consumer_oom'],
    evidence: (o, a) => {
      const pod = causePod(a);
      return pod
        ? {
            to: podPage(o.clusterId, pod.namespace, pod.name),
            selector: '[data-testid="termination"]',
          }
        : null;
    },
  },
  {
    id: 'postgres-lock',
    icon: 'database',
    tag: 'database',
    causes: ['app_lock_held', 'app_lock_held_any'],
    // Who holds the lock shows only while somebody waits on it.
    evidence: (o) =>
      o.labels.service && o.firing
        ? {
            to: { name: 'application', params: { id: o.labels.service } },
            // "Why it is slow": the holder, its open transaction and who waits.
            selector: '#sec-causes',
          }
        : null,
  },
  {
    // pricing's bad release, rolled back ten minutes later (1.21.0): the cause's strip of the
    // pod's last hour, the release marker and the failed runs after it. The pod itself is gone
    // once rolled back, so it is the alert page's, firing or not.
    id: 'crashing-workload',
    icon: 'box',
    tag: 'kubernetes',
    causes: ['bad_change_crash'],
    evidence: (o) => alertRegion(o, '[data-testid="cause-chart"]'),
  },
  {
    id: 'server-release',
    icon: 'server',
    tag: 'server',
    server: true,
    causes: ['bad_change_crash', 'bad_change'],
    evidence: (o) => ({
      to: { name: 'all-clusters', query: { replay: `${o.clusterId}:alert:${o.alertId}` } },
      selector: '[data-testid="vitals-replay"]',
    }),
  },
  {
    // api scaled to 0 twice an hour (1.22.0, ADR-318): Traefik answers its calls with 503 itself.
    // Its page's "Why it fails" counts them while the alert is open, and "No server up" opens
    // api, scaled to 0. Once it has resolved, the step says so instead.
    id: 'api-503',
    icon: 'globe',
    tag: 'kubernetes',
    causes: ['app_no_server_scaled'],
    evidence: (o) =>
      o.labels.service && o.firing
        ? {
            to: { name: 'application', params: { id: o.labels.service } },
            selector: '#sec-causes',
          }
        : null,
  },
  {
    // What fills the memory, while it is full: the key sample by prefix (1.21.0).
    id: 'redis-memory',
    icon: 'database',
    tag: 'cache',
    causes: ['app_redis_held'],
    evidence: (o) =>
      o.labels.service && o.firing
        ? {
            to: { name: 'application', params: { id: o.labels.service } },
            selector: '#sec-prefixes',
          }
        : null,
  },
];

export const scenarioOf = (id: string): ScenarioDef | undefined =>
  SCENARIOS.find((s) => s.id === id);

export type StepNo = 1 | 2 | 3;

export interface StepPlan {
  /** The step's page; null when it has none (no evidence to open). */
  to: RouteLocationRaw | null;
  /** What to frame there; null when the page has nothing to show for this step now. */
  selector: string | null;
  /** The one line said instead of a frame, when there is nothing to show. */
  missingKey: string | null;
}

/** Scenarios whose step 3 has its own words for "nothing now". */
const HAS_MISSING = new Set<ScenarioId>(['postgres-lock', 'api-503', 'redis-memory']);

/** Where a step points, from the occurrence and its answer (null until it is loaded). */
export function planStep(
  def: ScenarioDef,
  step: StepNo,
  o: DemoScenarioOccurrence,
  a: Causes | null,
): StepPlan {
  if (step === 1) {
    return { to: alertPage(o), selector: '[data-testid="alert-header"]', missingKey: null };
  }
  if (step === 2) {
    // A cause that names nothing is no place to point at.
    const named = !!a && a.state !== 'none';
    return {
      to: alertPage(o),
      selector: named ? '[data-testid="cause-panel"]' : null,
      missingKey: a && !named ? 'guide.panel.noCause' : null,
    };
  }
  const e = def.evidence(o, a);
  if (!e) {
    const own = `guide.s.${def.id}.s3.missing`;
    return {
      to: null,
      selector: null,
      missingKey: HAS_MISSING.has(def.id) ? own : 'guide.panel.missing',
    };
  }
  return { to: e.to, selector: e.selector, missingKey: null };
}

/** Step 2's words: the scenario's own when the answer is the cause they describe. */
export function causeBodyKey(def: ScenarioDef, a: Causes | null): string {
  return a && def.causes.includes(a.headline.code)
    ? `guide.s.${def.id}.s2.body`
    : 'guide.panel.causeOther';
}

/** Whether step 2's "Try it" line fits the answer (it names the object the cause names). */
export const causeTryFits = (def: ScenarioDef, a: Causes | null) =>
  !!a && def.causes.includes(a.headline.code);

/**
 * The Cloud sign-up a guide button opens, with where it came from (ADR-311): utm_source=demo
 * and the scenario's address as the page, so Admin › Paths shows both. No id: the picker's.
 */
export function signupHref(base: string, origin: string, id: string): string {
  const u = new URL(base);
  u.searchParams.set('utm_source', 'demo');
  u.searchParams.set('page', id ? `${origin}/scenarios/${id}` : `${origin}/scenarios`);
  return u.toString();
}
