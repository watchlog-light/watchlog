// SPDX-License-Identifier: AGPL-3.0-only

// The lists in use (ADR-351): the release's own files, or, in Cloud, the newer ones its worker
// built and stored.
import type { Database } from '../../../db/index.js';
import { readLists } from './files.js';
import type { Lists } from './types.js';

export interface ListsSource {
  /** The lists; undefined when the release has none that can be read. */
  current(): Promise<Lists | undefined>;
}

/** How long a process keeps what it read from the database. */
const KEEP_MS = 10 * 60_000;

let files: Lists | undefined | null = null;
const fromFiles = () => (files ??= readLists() ?? undefined);

/** The lists of the release, or the stored ones when they are of a later day. */
export function listsSource(db: Database, now: () => number = Date.now): ListsSource {
  let stored: Lists | undefined;
  let readAt = -Infinity;
  let reading: Promise<void> | null = null;
  const read = async () => {
    const row = await db
      .selectFrom('security_lists')
      .select('body')
      .where('name', '=', 'lists')
      .executeTakeFirst();
    stored = row?.body as Lists | undefined;
    readAt = now();
  };
  return {
    async current() {
      if (now() - readAt > KEEP_MS) {
        reading ??= read().finally(() => (reading = null));
        // The last ones stay when the database can't be asked.
        await reading.catch((err: unknown) => {
          if (!stored && !fromFiles()) throw err;
        });
      }
      const own = fromFiles();
      return stored && (!own || stored.date > own.date) ? stored : own;
    },
  };
}
