// SPDX-License-Identifier: AGPL-3.0-only

// Cloud's lists, rebuilt once a day (ADR-351): the public sources are read again, checked against
// the last ones and stored for every organisation. A build that fails or doesn't look right
// changes nothing: the last lists stay. Elsewhere the release's own files are used.
import type { Database } from '../../../db/index.js';
import { buildChecked } from './build.js';
import { httpGet } from './fetch.js';
import { readLists } from './files.js';
import type { Get } from './sources.js';
import type { Lists } from './types.js';

/** How often it asks whether a day has passed; a failed build is tried again then. */
export const LISTS_EVERY_MS = 3 * 3_600_000;
const A_DAY_MS = 23 * 3_600_000;

export async function refreshLists(
  deps: { systemDb: Database; log: { warn(o: object, m: string): void }; get?: Get },
  nowMs: number,
): Promise<boolean> {
  const row = await deps.systemDb
    .selectFrom('security_lists')
    .selectAll()
    .where('name', '=', 'lists')
    .executeTakeFirst();
  if (row && nowMs - row.built_at.getTime() < A_DAY_MS) return false;
  const own = readLists();
  const stored = row?.body as Lists | undefined;
  const last = stored && (!own || stored.date > own.date) ? stored : own;
  let next: Lists;
  try {
    next = await buildChecked(deps.get ?? httpGet(), last);
  } catch (err) {
    deps.log.warn(
      { err: (err as Error).message.slice(0, 300) },
      'the lists of known holes were not rebuilt; the last ones stay',
    );
    return false;
  }
  const values = { body: JSON.stringify(next), built_at: new Date(nowMs) };
  await deps.systemDb
    .insertInto('security_lists')
    .values({ name: 'lists', ...values })
    .onConflict((oc) => oc.column('name').doUpdateSet(values))
    .execute();
  return true;
}
