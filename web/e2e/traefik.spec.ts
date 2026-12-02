// SPDX-License-Identifier: AGPL-3.0-only
// Traefik's page on one scroll (1.7) in a real browser, at 1440 and 390 px, in the theme of
// WATCHLOG_E2E_THEME (e2e/web-apps-page.ts): broken by the demo story
// (deploy/test/demo/traefik/scenario.yaml: cart has no ready server after a rollout), and calm.
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_TRAEFIK_BROKEN=<id> WATCHLOG_E2E_TRAEFIK_HEALTHY=<id> \
//     pnpm exec playwright test e2e/traefik.spec.ts
import { webAppPageSpec } from './web-apps-page';

webAppPageSpec({
  name: 'traefik',
  broken: process.env.WATCHLOG_E2E_TRAEFIK_BROKEN ?? '',
  healthy: process.env.WATCHLOG_E2E_TRAEFIK_HEALTHY ?? '',
  views: ['status', 'latency', 'bandwidth', 'connections'],
  pills: ['sec-flow', 'sec-routers', 'sec-causes'],
  brokenText: /no server up|fail/,
  healthyText: 'Everything is answering.',
  rowItem: 'router',
  flowItem: 'host|router',
  earlier: [
    'overview',
    'services',
    'entrypoints',
    'routers',
    'urls',
    'clients',
    'middlewares',
    'alerts',
    'connection',
  ],
});
