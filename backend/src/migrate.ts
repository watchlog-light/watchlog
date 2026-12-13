// SPDX-License-Identifier: AGPL-3.0-only
// One-shot migration entry point: `node dist/migrate.js` (SPEC §5.5 `backend migrate`).
import { loadAppRoleName, loadOwnerDatabase } from './config.js';
import pg from 'pg';
import type { DbConnection } from './db/connection.js';
import { describeDbError, waitForDatabase } from './db/index.js';
import { migrateEeUp, migrateUp } from './db/migrate.js';
import { grantAppRole } from './db/app-role.js';

// DATABASE_URL, or its parts (ADR-284); a setting that can't be read is one line, not a trace.
let owner: DbConnection;
try {
  owner = loadOwnerDatabase();
} catch (err) {
  console.error(`migration failed: ${(err as Error).message}`);
  process.exit(1);
}
try {
  // PostgreSQL may still be starting (a fresh install): wait instead of failing (ADR-118).
  await waitForDatabase(
    async () => {
      const client = new pg.Client(owner);
      try {
        await client.connect();
        await client.query('select 1');
      } finally {
        await client.end().catch(() => undefined);
      }
    },
    { log: (msg) => console.log(msg) },
  );
  const ran = await migrateUp(owner);
  console.log(ran.length ? `applied migrations: ${ran.join(', ')}` : 'database is up to date');
  // Enterprise modules (ee/, ADR-233): their own tables, only when ee/ is there.
  const ee = await migrateEeUp(owner);
  if (ee.length) console.log(`applied Enterprise migrations: ${ee.join(', ')}`);
  // Cloud (ADR-174): the request path's role gets the tables, new ones included.
  if (process.env.WATCHLOG_EDITION === 'cloud') {
    const role = loadAppRoleName();
    await grantAppRole(owner, role);
    console.log(`granted ${role} the tables (Row-Level Security decides the rows)`);
  }
} catch (err) {
  console.error(`migration failed: ${describeDbError(err, owner)}`);
  process.exit(1);
}
