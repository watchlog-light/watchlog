// SPDX-License-Identifier: AGPL-3.0-only
// RabbitMQ's page on one scroll (1.7) in a real browser, at 1440 and 390 px, in the theme of
// WATCHLOG_E2E_THEME (e2e/queues-page.ts): broken by the demo story
// (deploy/test/demo/rabbitmq/scenario.yaml: invoice-worker OOM-killed, orders grows with no
// consumer), and calm. The queue's own page keeps its address.
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_RMQ_BROKEN=<id> WATCHLOG_E2E_RMQ_HEALTHY=<id> WATCHLOG_E2E_RMQ_QUEUE=orders \
//     pnpm exec playwright test e2e/rabbitmq.spec.ts
import { expect, test } from '@playwright/test';
import { queuesPageSpec } from './queues-page';

const BROKEN = process.env.WATCHLOG_E2E_RMQ_BROKEN ?? '';
const QUEUE = process.env.WATCHLOG_E2E_RMQ_QUEUE ?? '';
const SESSION = process.env.WATCHLOG_E2E_SESSION?.replace(/^wl_session=/, '') ?? '';

queuesPageSpec({
  name: 'rabbitmq',
  broken: BROKEN,
  healthy: process.env.WATCHLOG_E2E_RMQ_HEALTHY ?? '',
  views: ['rates', 'depth', 'connections', 'memory'],
  pills: ['sec-flow', 'sec-queues', 'sec-causes'],
  brokenText: /queue|publishers/,
  healthyText: 'Every queue is consumed.',
  rowItem: 'queue',
  earlier: ['overview', 'queues', 'clients', 'nodes', 'alerts'],
});

test("a queue's page from before 1.7 still opens", async ({ page }) => {
  test.skip(!SESSION || !BROKEN || !QUEUE, 'set WATCHLOG_E2E_RMQ_BROKEN and _RMQ_QUEUE');
  const url = process.env.WATCHLOG_E2E_URL ?? 'http://localhost:4088';
  await page.context().addCookies([{ name: 'wl_session', value: SESSION, url }]);
  await page.goto(`/applications/${BROKEN}/queues/${encodeURIComponent(QUEUE)}`);
  await expect(page.getByText(QUEUE).first()).toBeVisible();
});
