// SPDX-License-Identifier: AGPL-3.0-only
// PHP-FPM's page on one scroll (1.7) in a real browser, at 1440 and 390 px, in the theme of
// WATCHLOG_E2E_THEME (e2e/web-apps-page.ts): broken by the demo story
// (deploy/test/demo/php-fpm/scenario.yaml: workers pile up on a database lock), and calm.
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_PHPFPM_BROKEN=<id> WATCHLOG_E2E_PHPFPM_HEALTHY=<id> \
//     pnpm exec playwright test e2e/php-fpm.spec.ts
import { webAppPageSpec } from './web-apps-page';

webAppPageSpec({
  name: 'php-fpm',
  broken: process.env.WATCHLOG_E2E_PHPFPM_BROKEN ?? '',
  healthy: process.env.WATCHLOG_E2E_PHPFPM_HEALTHY ?? '',
  views: ['workers', 'requests', 'time', 'memory'],
  pills: ['sec-flow', 'sec-slow', 'sec-causes'],
  brokenText: /out of workers|nearly out|stopped|crash/,
  healthyText: 'Everything is answering.',
  rowItem: 'script',
  flowItem: 'script',
  earlier: ['overview', 'requests', 'pools', 'slow', 'memory', 'restarts', 'alerts', 'connection'],
});
