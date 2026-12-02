// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's page on one scroll without its logs (1.7) in a real browser, at 1440 and 390 px:
// ingress-nginx's metrics or eBPF only. The hero and the chart as with the log; the flow from
// what that data has; the URLs section says the log adds them; the causes from status codes and
// endpoints; the cards include "The access log: not read", whose drawer is Setup.
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_NGINX_NOLOGS=<id> pnpm exec playwright test e2e/nginx-nologs.spec.ts
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';
import { assertSignedIn, shot as guardedShot } from './shots';

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const THEME = process.env.WATCHLOG_E2E_THEME === 'light' ? 'light' : 'dark';
const SESSION = process.env.WATCHLOG_E2E_SESSION?.replace(/^wl_session=/, '') ?? '';
const ID = process.env.WATCHLOG_E2E_NGINX_NOLOGS ?? '';

async function layoutOk(page: Page, where: string) {
  await expect
    .poll(async () => (await layoutProblems(page)).length, { timeout: 4_000 })
    .toBe(0)
    .catch(() => undefined);
  const problems = await layoutProblems(page);
  expect(problems, report(where, page.viewportSize()?.width ?? 0, problems)).toEqual([]);
}

for (const width of [1440, 390]) {
  test(`${width} px: the page without the access log`, async ({ page }) => {
    test.skip(!SESSION || !ID, 'set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_NGINX_NOLOGS');
    await page.setViewportSize(
      width < 1024 ? viewportFor(width).viewport : { width, height: 1000 },
    );
    const url = process.env.WATCHLOG_E2E_URL ?? 'http://localhost:4088';
    await page.context().addCookies([{ name: 'wl_session', value: SESSION, url }]);
    await page.goto(`/applications/${ID}`);
    await assertSignedIn(page, 'the Nginx page without logs');
    await expect(page.getByTestId('hero')).toBeVisible();
    await expect(page.getByTestId('hero-numbers').locator('dd')).toHaveCount(4);
    await expect(page.getByTestId('views-chart')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
    // URLs need the log: the section says so instead of showing nothing.
    await expect(page.locator('#sec-urls')).toContainText('URLs come from the access log');
    await expect(page.locator('#sec-flow')).toContainText(/ingress-nginx's metrics|eBPF/);
    await layoutOk(page, 'page without logs');
    if (SHOTS)
      await guardedShot(page, 'nologs', { path: `${SHOTS}/nginx-${THEME}-${width}-nologs.png` });
    // The access log's card opens Setup.
    const card = page
      .locator('[data-testid="summary-card"]')
      .filter({ hasText: /The access log\s*not read/ });
    await expect(card).toHaveCount(1);
    await card.click();
    await expect(page.getByTestId('drawer')).toBeVisible();
    await expect(page).toHaveURL(/open=connection/);
    await layoutOk(page, 'setup drawer');
  });
}
