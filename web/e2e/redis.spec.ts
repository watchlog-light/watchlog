// SPDX-License-Identifier: AGPL-3.0-only
// Redis's page on one scroll (1.7) in a real browser, at 1440 and 390 px, in the theme of
// WATCHLOG_E2E_THEME (e2e/queues-page.ts): broken by the demo story
// (deploy/test/demo/redis/scenario.yaml: cart:* without a TTL until Redis evicts), and calm.
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_REDIS_BROKEN=<id> WATCHLOG_E2E_REDIS_HEALTHY=<id> \
//     pnpm exec playwright test e2e/redis.spec.ts
import { queuesPageSpec } from './queues-page';

queuesPageSpec({
  name: 'redis',
  broken: process.env.WATCHLOG_E2E_REDIS_BROKEN ?? '',
  healthy: process.env.WATCHLOG_E2E_REDIS_HEALTHY ?? '',
  views: ['memory', 'commands', 'hits', 'clients'],
  pills: ['sec-flow', 'sec-prefixes', 'sec-causes'],
  brokenText: /evicted|full|saturated|save/,
  healthyText: 'Everything is answering.',
  rowItem: 'prefix',
  earlier: ['overview', 'memory', 'commands', 'clients', 'persistence', 'replication', 'alerts'],
});
