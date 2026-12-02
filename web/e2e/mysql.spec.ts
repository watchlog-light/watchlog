// SPDX-License-Identifier: AGPL-3.0-only
// MySQL's page on one scroll (1.7) in a real browser (e2e/db-page.ts). Against a running
// dashboard with a monitored MySQL:
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_MYSQL_BROKEN=<id with a finding> WATCHLOG_E2E_MYSQL_HEALTHY=<id or id?from=…&to=…> \
//     pnpm exec playwright test e2e/mysql.spec.ts
import { dbPageSpec } from './db-page';

dbPageSpec({
  env: 'MYSQL',
  name: 'MySQL',
  broken: /almost used up|waiting on a lock|slower/,
  views: ['statements', 'rows', 'connections', 'busy'],
  legend: 'cpu',
  tabs: [
    'overview',
    'queries',
    'waits',
    'connections',
    'locks',
    'replication',
    'tables',
    'storage',
    'alerts',
  ],
});
