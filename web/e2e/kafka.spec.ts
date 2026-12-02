// SPDX-License-Identifier: AGPL-3.0-only
// Kafka's page on one scroll (1.7) in a real browser, at 1440 and 390 px, in the theme of
// WATCHLOG_E2E_THEME (e2e/queues-page.ts): broken by the demo story
// (deploy/test/demo/kafka/scenario.yaml: the audit consumer OOM-killed, its group behind with
// no members), and calm.
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_KAFKA_BROKEN=<id> WATCHLOG_E2E_KAFKA_HEALTHY=<id> \
//     pnpm exec playwright test e2e/kafka.spec.ts
import { queuesPageSpec } from './queues-page';

queuesPageSpec({
  name: 'kafka',
  broken: process.env.WATCHLOG_E2E_KAFKA_BROKEN ?? '',
  healthy: process.env.WATCHLOG_E2E_KAFKA_HEALTHY ?? '',
  views: ['messages', 'lag', 'bytes', 'health'],
  pills: ['sec-flow', 'sec-groups', 'sec-causes'],
  brokenText: /behind|no members|leader|rebalancing|answer/,
  healthyText: 'Every consumer group keeps up.',
  rowItem: 'group',
  earlier: ['overview', 'topics', 'consumer_groups', 'brokers', 'internals'],
});
