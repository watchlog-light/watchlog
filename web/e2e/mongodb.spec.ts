// SPDX-License-Identifier: AGPL-3.0-only
// MongoDB's page on one scroll (1.7) in a real browser (e2e/db-page.ts). Against a running
// dashboard with a monitored MongoDB:
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_MONGODB_BROKEN=<id with a finding> WATCHLOG_E2E_MONGODB_HEALTHY=<id or id?from=…&to=…> \
//     pnpm exec playwright test e2e/mongodb.spec.ts
import { dbPageSpec } from './db-page';

dbPageSpec({
  env: 'MONGODB',
  name: 'MongoDB',
  broken: /slower than usual|reads a whole collection|used up|no primary|down|cache is full/,
  views: ['operations', 'latency', 'connections', 'busy'],
  legend: 'running',
  tabs: [
    'overview',
    'operations',
    'waits',
    'clients',
    'replica',
    'collections',
    'storage',
    'alerts',
  ],
});
