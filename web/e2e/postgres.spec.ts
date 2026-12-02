// SPDX-License-Identifier: AGPL-3.0-only
// PostgreSQL's page on one scroll (1.7) in a real browser (e2e/db-page.ts). Against a running
// dashboard with a monitored PostgreSQL:
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_POSTGRES_BROKEN=<id with a finding> WATCHLOG_E2E_POSTGRES_HEALTHY=<id or id?from=…&to=…> \
//     pnpm exec playwright test e2e/postgres.spec.ts
import { dbPageSpec } from './db-page';

dbPageSpec({
  env: 'POSTGRES',
  name: 'PostgreSQL',
  broken: /waiting on a lock|almost used up|slower/,
  views: ['transactions', 'rows', 'connections', 'busy'],
  legend: 'lock',
  tabs: [
    'overview',
    'queries',
    'waits',
    'connections',
    'locks',
    'replication',
    'tables',
    'vacuum',
    'alerts',
  ],
});
