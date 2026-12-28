// SPDX-License-Identifier: AGPL-3.0-only

// Builds Security's lists (ADR-351): with every release for self-hosted installs
// (backend/scripts/security-lists.ts), and once a day in WatchLog Cloud.
import {
  debian,
  debianReleases,
  exploited,
  lifetimes,
  reachable,
  redhat,
  ubuntu,
  type Get,
} from './sources.js';
import { group, problems, sorted, type Fixes, type Lists } from './types.js';

export async function build(get: Get): Promise<Lists> {
  const kev = await exploited(get);
  const holes = new Set(kev.names.keys());
  const [u, r, life] = await Promise.all([ubuntu(get, holes), redhat(get, holes), lifetimes(get)]);
  const byUbuntu = group(u.filter(reachable));
  // Ubuntu's kernels for one cloud or board have names of their own; Debian has one kernel.
  const packages = new Set(Object.values(byUbuntu).flatMap((x) => Object.keys(x.packages)));
  const shared = [...packages].filter((p) => !p.startsWith('linux-')).sort();
  const d = await debian(get, holes, shared, debianReleases(life.debian ?? {}));
  const out: Omit<Lists, 'names'> = {
    date: kev.date,
    count: kev.names.size,
    ubuntu: byUbuntu,
    redhat: group(r.filter(reachable)),
    debian: group(d.filter(reachable)),
    lifetimes: life,
  };
  const used = new Set([out.ubuntu, out.redhat, out.debian].flatMap(cves));
  return {
    ...out,
    names: sorted(Object.fromEntries([...kev.names].filter(([c]) => used.has(c)))),
  };
}

function cves(f: Fixes): string[] {
  return Object.values(f).flatMap((r) =>
    Object.values(r.packages).flatMap((l) => l.flatMap((x) => x.cves)),
  );
}

/** Builds the lists and answers them only when they look right beside the last good ones. */
export async function buildChecked(get: Get, last?: Lists): Promise<Lists> {
  const next = await build(get);
  const wrong = problems(next, last);
  if (wrong.length > 0) throw new Error(`the new lists aren't used: ${wrong.join('; ')}`);
  return next;
}
