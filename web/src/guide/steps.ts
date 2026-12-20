// SPDX-License-Identifier: AGPL-3.0-only
// A run's step as an address (ADR-314): the step's page with `?scenario=` and `?step=` added, so
// the address alone says where the guide is. Step 4 is the last page, outside the app's shell.
import type { Causes } from '@watchlog/api-types';
import type { LocationQuery, RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router';
import type { Run } from './run';
import { planStep, scenarioOf, type StepNo } from './scenarios';

/** The query the guide adds to a step's page. */
export const GUIDE_QUERY = ['scenario', 'step'] as const;

function withGuide(to: RouteLocationRaw, r: Run): RouteLocationRaw {
  if (typeof to === 'string') return to;
  const query = ('query' in to && to.query ? to.query : {}) as LocationQuery;
  return { ...to, query: { ...query, scenario: r.id, step: String(r.step) } };
}

/** Where a run's step is. A step 3 with no page of its own stays on the alert's. */
export function stepAddress(r: Run, a: Causes | null): RouteLocationRaw {
  if (r.step === 4) return { name: 'scenario-done', params: { id: r.id } };
  const def = scenarioOf(r.id);
  if (!def) return { name: 'scenarios' };
  const to = planStep(def, r.step, r.o, a).to ?? planStep(def, 2, r.o, a).to!;
  return withGuide(to, r);
}

/** The guide's place in an address: a scenario and a step 1–3, or nothing. */
export function guideInQuery(q: LocationQuery): { id: string; step: StepNo } | null {
  const id = typeof q.scenario === 'string' ? q.scenario : null;
  const n = Number(typeof q.step === 'string' ? q.step : '1');
  if (!id || !scenarioOf(id)) return null;
  return { id, step: n === 2 || n === 3 ? n : 1 };
}

/** The address without the guide's query (leaving the scenario keeps the page). */
export function withoutGuide(route: RouteLocationNormalizedLoaded): RouteLocationRaw {
  const query = { ...route.query };
  for (const k of GUIDE_QUERY) delete query[k];
  return { path: route.path, query, hash: route.hash };
}
