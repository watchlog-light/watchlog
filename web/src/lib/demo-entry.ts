// SPDX-License-Identifier: AGPL-3.0-only
// Where /demo leads once the visitor is in (ADR-122, ADR-314): `?scenario=<id>` starts that
// scenario, `?redirect=` a page of this app, and plain /demo the scenarios' picker. The site's
// old `?tour=servers` (ADR-246's tour, gone since ADR-271) starts the Server scenario.
import type { LocationQuery, RouteLocationRaw } from 'vue-router';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const OLD_TOURS: Record<string, string> = { servers: 'server-release' };

export function demoTarget(query: LocationQuery): RouteLocationRaw {
  const asked = typeof query.scenario === 'string' ? query.scenario : null;
  const tour = typeof query.tour === 'string' ? OLD_TOURS[query.tour] : undefined;
  const scenario = asked ?? tour ?? null;
  if (scenario && ID.test(scenario)) return { name: 'scenario', params: { id: scenario } };
  const redirect = typeof query.redirect === 'string' ? query.redirect : null;
  // Only a path of this app, never another site.
  if (redirect && redirect.startsWith('/') && !redirect.startsWith('//')) return redirect;
  return { name: 'scenarios' };
}
