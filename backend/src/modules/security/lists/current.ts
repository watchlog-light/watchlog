// SPDX-License-Identifier: AGPL-3.0-only
// The lists in use (ADR-351, ADR-356): the release's own files, or, in Cloud, the newer ones its
// worker built and stored.
import type { Database } from '../../../db/index.js';
import { readLists, readNetwork, readPools } from './files.js';
import type { Network } from './network.js';
import type { Lists } from './types.js';

export interface ListsSource {
  /** The lists of holes; undefined when the release has none that can be read. */
  current(): Promise<Lists | undefined>;
  /** What programs shouldn't talk to. */
  network(): Promise<Network | undefined>;
}

/** How long a process keeps what it read from the database. */
const KEEP_MS = 10 * 60_000;

/** The release's files, read once. */
const once = <T>(read: () => T | undefined) => {
  let files: T | undefined | null = null;
  return () => (files === null ? (files = read()) : files);
};
const fromFiles = { lists: once(readLists), network: once(readNetwork) };

/** One list: the release's, or the stored one when it is of a later day. */
function newest<T extends { date: string }>(
  db: Database,
  name: 'lists' | 'network',
  own: () => T | undefined,
  now: () => number,
) {
  let stored: T | undefined;
  let readAt = -Infinity;
  let reading: Promise<void> | null = null;
  const read = async () => {
    const row = await db
      .selectFrom('security_lists')
      .select('body')
      .where('name', '=', name)
      .executeTakeFirst();
    stored = row?.body as T | undefined;
    readAt = now();
  };
  return async () => {
    if (now() - readAt > KEEP_MS) {
      reading ??= read().finally(() => (reading = null));
      // The last ones stay when the database can't be asked.
      await reading.catch((err: unknown) => {
        if (!stored && !own()) throw err;
      });
    }
    const files = own();
    return stored && (!files || stored.date > files.date) ? stored : files;
  };
}

export function listsSource(db: Database, now: () => number = Date.now): ListsSource {
  const network = newest(db, 'network', fromFiles.network, now);
  let last: Network | undefined;
  return {
    current: newest(db, 'lists', fromFiles.lists, now),
    async network() {
      const n = await network();
      // The pools are the release's own, also beside relays that were stored by an older one.
      const pools = fromFiles.network()?.pools ?? readPools();
      if (!n || n.pools === pools) return n;
      if (last?.relays !== n.relays) last = { ...n, pools };
      return last;
    },
  };
}
