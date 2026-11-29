// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's page from its logs in a real browser (1.5, ADR-251), at 1440 and 390 px, in the theme
// of WATCHLOG_E2E_THEME: every tab, the site chips, a site's, a URL pattern's, an upstream's and
// a client address's page, for an Nginx on a server and one on Kubernetes. Every page passes
// the layout checks.
//
// Against a running dashboard with monitored Nginx whose logs are read:
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_NGINX_SERVER=<id> WATCHLOG_E2E_NGINX_K8S=<id> \
//     pnpm exec playwright test e2e/nginx.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each step; WATCHLOG_E2E_HEALTHY=1 when nothing is
// wrong (no finding expected).
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const THEME = process.env.WATCHLOG_E2E_THEME === 'light' ? 'light' : 'dark';
const HEALTHY = process.env.WATCHLOG_E2E_HEALTHY === '1';
const SESSION = process.env.WATCHLOG_E2E_SESSION?.replace(/^wl_session=/, '') ?? '';
const SERVICES = [
  ['nginx-server', process.env.WATCHLOG_E2E_NGINX_SERVER ?? ''],
  ['nginx-k8s', process.env.WATCHLOG_E2E_NGINX_K8S ?? ''],
] as const;
const READY = !!SESSION && !!SERVICES[0][1];
const TABS = [
  'sites',
  'urls',
  'upstreams',
  'errors',
  'latency',
  'clients',
  'cache',
  'connections',
  'tls',
  'alerts',
  'connection',
];

async function setup(page: Page, width: number) {
  await page.setViewportSize(width < 1024 ? viewportFor(width).viewport : { width, height: 1000 });
  const url = process.env.WATCHLOG_E2E_URL ?? 'http://localhost:4088';
  await page.context().addCookies([{ name: 'wl_session', value: SESSION, url }]);
}
async function layoutOk(page: Page, where: string) {
  await expect
    .poll(async () => (await layoutProblems(page)).length, { timeout: 4_000 })
    .toBe(0)
    .catch(() => undefined);
  const problems = await layoutProblems(page);
  expect(problems, report(where, page.viewportSize()?.width ?? 0, problems)).toEqual([]);
}
async function shot(page: Page, name: string, width: number) {
  if (!SHOTS) return;
  const vp = page.viewportSize()!;
  const h = await page.evaluate(() => {
    const m = document.querySelector('main');
    return (m ? m.scrollHeight + m.getBoundingClientRect().top : 0) || document.body.scrollHeight;
  });
  await page.setViewportSize({
    width: vp.width,
    height: Math.ceil(Math.min(Math.max(h, vp.height), 14000)),
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${THEME}-${width}-${name}.png`, fullPage: true });
  await page.setViewportSize(vp);
}
async function settled(page: Page) {
  await expect(page.locator('[data-testid="panels"]').first()).toBeVisible();
  await expect(page.locator('[data-testid="panels"][aria-busy="true"]')).toHaveCount(0);
}

for (const width of [1440, 390]) {
  for (const [where, id] of SERVICES) {
    test(`${width} px, ${where}: every tab`, async ({ page }) => {
      test.skip(!READY || !id, 'set WATCHLOG_E2E_SESSION and the service ids');
      await setup(page, width);
      await page.goto(`/applications/${id}`);
      await settled(page);
      // Overview: the finding first, the flow, the six tiles, the checks beside the upstreams.
      if (!HEALTHY && where === 'nginx-server')
        await expect(page.getByTestId('reason').first()).toBeVisible();
      await expect(page.locator('[data-panel="flow"] [data-testid="flow"]')).toBeVisible();
      await expect(page.locator('[data-panel="summary"] [data-tile]')).toHaveCount(6);
      await expect(page.locator('[data-panel="checks"]')).toBeVisible();
      await layoutOk(page, `${where} overview`);
      await shot(page, `${where}-overview`, width);
      const tabs = page.getByRole('tab');
      for (const t of TABS) {
        // Cache is there only when there is one.
        if (t === 'cache' && (await tabs.filter({ hasText: 'Cache' }).count()) === 0) continue;
        await page.goto(`/applications/${id}?tab=${t}`);
        if (t === 'alerts') await expect(page.getByTestId('alerts-tab')).toBeVisible();
        else await settled(page);
        await layoutOk(page, `${where} ${t}`);
        await shot(page, `${where}-${t}`, width);
      }
    });
  }

  test(`${width} px: the site chips and the item pages`, async ({ page }) => {
    test.skip(!READY, 'set WATCHLOG_E2E_SESSION and the server Nginx id');
    await setup(page, width);
    const id = SERVICES[0][1];
    // A site chip filters the tab and stays when the tab changes.
    await page.goto(`/applications/${id}?tab=sites`);
    await settled(page);
    const chips = page.getByTestId('tab-filter');
    await expect(chips).toBeVisible();
    await chips.getByRole('button', { name: 'shop.lab' }).click();
    await expect(page).toHaveURL(/site=shop\.lab/);
    await settled(page);
    await layoutOk(page, 'sites filtered');
    await shot(page, 'nginx-sites-filtered', width);
    await page.goto(`/applications/${id}?tab=errors&site=shop.lab`);
    await settled(page);
    await expect(chips.getByRole('button', { name: 'shop.lab' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // A site, from the Sites table.
    await page.goto(`/applications/${id}?tab=sites`);
    await settled(page);
    await page.locator('[data-panel="sites"] [data-testid="table-row"] a').first().click();
    await expect(page).toHaveURL(new RegExp(`/applications/${id}/items/site/`));
    await settled(page);
    await layoutOk(page, 'site');
    await shot(page, 'nginx-site', width);
    // A URL pattern, from the URLs tab.
    await page.goto(`/applications/${id}?tab=urls`);
    await settled(page);
    await page.locator('[data-panel="urls"] [data-testid="table-row"] a').first().click();
    await expect(page).toHaveURL(new RegExp(`/applications/${id}/items/pattern/`));
    await settled(page);
    await expect(page.getByTestId('db-item-name')).toContainText('/');
    await layoutOk(page, 'pattern');
    await shot(page, 'nginx-pattern', width);
    // An upstream, its servers side by side.
    await page.goto(`/applications/${id}?tab=upstreams`);
    await settled(page);
    await page
      .locator('[data-panel="upstreams"] [data-testid="table-row"] a', { hasText: 'checkout' })
      .click();
    await expect(page).toHaveURL(new RegExp(`/applications/${id}/items/upstream/checkout`));
    await settled(page);
    await expect(page.locator('[data-panel="servers"]')).toBeVisible();
    await layoutOk(page, 'upstream');
    await shot(page, 'nginx-upstream', width);
    await page.getByTestId('db-item-back').click();
    await expect(page).toHaveURL(/tab=upstreams/);
    // A client address, from the Clients tab.
    await page.goto(`/applications/${id}?tab=clients`);
    await settled(page);
    const client = page.locator('[data-panel="busiest"] [data-testid="table-row"] a').first();
    if ((await client.count()) > 0) {
      await client.click();
      await expect(page).toHaveURL(new RegExp(`/applications/${id}/items/client/`));
      await settled(page);
      await layoutOk(page, 'client');
      await shot(page, 'nginx-client', width);
    }
  });
}
