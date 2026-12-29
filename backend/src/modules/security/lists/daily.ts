// SPDX-License-Identifier: AGPL-3.0-only
// Cloud's lists, rebuilt once a day (ADR-351, ADR-356): the public sources are read again, checked
// against the last ones and stored for every organisation. A build that fails or doesn't look right
// changes nothing: the last lists stay. Elsewhere the release's own files are used.
import type { Database } from '../../../db/index.js';
import { buildChecked } from './build.js';
import { httpGet } from './fetch.js';
import { readLists, readNetwork, readPools } from './files.js';
import { networkChecked, type Network } from './network.js';
import type { Get } from './sources.js';
import type { Lists } from './types.js';

/** How often it asks whether a day has passed; a failed build is tried again then. */
export const LISTS_EVERY_MS = 3 * 3_600_000;
const A_DAY_MS = 23 * 3_600_000;

interface Deps {
  systemDb: Database;
  log: { warn(o: object, m: string): void };
  get?: Get;
}

/** Rebuilds what is a day old; whether anything new was stored. */
export async function refreshLists(deps: Deps, nowMs: number): Promise<boolean> {
  const get = deps.get ?? httpGet();
  const network = (last?: Network) => networkChecked(get, readPools(), last);
  // One after the other, and one that fails doesn't keep the other from being read.
  const holes = await refresh<Lists>(deps, nowMs, 'lists', readLists, (l) => buildChecked(get, l));
  const tor = await refresh<Network>(deps, nowMs, 'network', readNetwork, network);
  return holes || tor;
}

async function refresh<T extends { date: string }>(
  { systemDb, log }: Deps,
  nowMs: number,
  name: 'lists' | 'network',
  files: () => T | undefined,
  build: (last?: T) => Promise<T>,
): Promise<boolean> {
  const row = await systemDb
    .selectFrom('security_lists')
    .selectAll()
    .where('name', '=', name)
    .executeTakeFirst();
  if (row && nowMs - row.built_at.getTime() < A_DAY_MS) return false;
  const own = files();
  const stored = row?.body as T | undefined;
  let next: T;
  try {
    next = await build(stored && (!own || stored.date > own.date) ? stored : own);
  } catch (err) {
    log.warn(
      { list: name, err: (err as Error).message.slice(0, 300) },
      'a list from outside was not rebuilt; the last one stays',
    );
    return false;
  }
  const values = { body: JSON.stringify(next), built_at: new Date(nowMs) };
  await systemDb
    .insertInto('security_lists')
    .values({ name, ...values })
    .onConflict((oc) => oc.column('name').doUpdateSet(values))
    .execute();
  return true;
}
