// SPDX-License-Identifier: AGPL-3.0-only
// All clusters and fleets (0.11, ADR-226; 1.9.0) in a real browser, at 1440 and 390 px: Pro with
// problems (fix this first, across everything, the panels and their tiles, the drawer, the
// sidebar's list, landing on /all), Pro all healthy, and the upgrade card for Cloud Free and
// Community. Every width passes the layout checks (no page scroll).
// Against a running dashboard and an account of the edition named:
//   WATCHLOG_E2E_URL=http://localhost:4198 WATCHLOG_E2E_EDITION=pro|healthy|free|community \
//   WATCHLOG_E2E_EMAIL=… WATCHLOG_E2E_PASSWORD=… pnpm exec playwright test e2e/all-clusters.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each state there.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';

const email = process.env.WATCHLOG_E2E_EMAIL;
const password = process.env.WATCHLOG_E2E_PASSWORD;
const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const edition = process.env.WATCHLOG_E2E_EDITION ?? 'pro';

async function signIn(page: Page) {
  if (!email || !password) throw new Error('set WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD');
  // Cloud's test Turnstile key accepts this token: sign-in is never locked by repeated runs.
  const turnstile = process.env.WATCHLOG_E2E_TURNSTILE;
  const res = await page.request.post('/api/v1/auth/login', {
    data: { email, password, ...(turnstile ? { turnstileToken: turnstile } : {}) },
  });
  expect(res.ok(), await res.text()).toBe(true);
}
const shot = (page: Page, name: string) =>
  SHOTS
    ? page.screenshot({ path: `${SHOTS}/all-clusters-${edition}-${name}.png`, fullPage: true })
    : Promise.resolve();

for (const width of [1440, 390]) {
  test(`${edition}, ${width} px`, async ({ page }) => {
    await page.setViewportSize(
      width === 1440 ? { width, height: 1000 } : viewportFor(width).viewport,
    );
    await signIn(page);
    await page.goto('/all');
    await expect(
      page.getByRole('heading', { level: 1, name: 'All clusters and fleets' }),
    ).toBeVisible();

    if (edition === 'pro') {
      // 1.9.0: what needs you first, everything at a glance, one tile per thing.
      await expect(page.getByTestId('fix-first')).toContainText('Fix this first');
      await expect(page.getByTestId('across')).toContainText('grouped by cause into');
      await expect(page.getByTestId('ac-cluster').first()).toBeVisible();
      await expect(page.getByTestId('ac-tile').first()).toBeVisible();
      await expect(page.locator('[data-testid^="ac-row-"]').first()).toBeVisible();
      // Every badge is a neutral pill: no coloured background.
      const tinted = await page
        .locator('[data-testid="ac-tile"], [data-testid="ac-pill"]')
        .evaluateAll(
          (els) => els.filter((el) => /\bbg-(critical|warning|ok)\b/.test(el.className)).length,
        );
      expect(tinted).toBe(0);
      // The first problem opens in the drawer; Esc closes it.
      await page.getByTestId('ac-fix-open').click();
      await expect(page.getByTestId('ac-drawer')).toBeVisible();
      await expect(page.getByTestId('ac-drawer-alert').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ac-drawer')).toHaveCount(0);
      if (await page.getByTestId('ac-next').count()) {
        await page.getByTestId('ac-next').first().click();
        await expect(page.getByTestId('ac-drawer')).toBeVisible();
        await page.keyboard.press('Escape');
      }
      if (width === 1440) {
        await expect(page.getByTestId('nav-all')).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('nav-env').first()).toBeVisible();
        // The range is in the URL.
        await page.getByTestId('ac-range').getByRole('button', { name: '1h' }).click();
        await expect(page).toHaveURL(/range=3600/);
      }
    } else if (edition === 'healthy') {
      await expect(page.getByTestId('ac-healthy')).toContainText(
        'Everything is running. Nothing needs you.',
      );
      await expect(page.getByTestId('ac-cluster').first()).toBeVisible();
    } else {
      await expect(page.getByTestId('ac-upgrade')).toBeVisible();
      await expect(page.getByTestId('ac-content')).toHaveAttribute('aria-hidden', 'true');
      await expect(page.getByTestId('nav-all').or(page.getByTestId('nav-open'))).toHaveCount(1);
      if (edition === 'community')
        await expect(page.getByTestId('ac-up-cloud')).toHaveText('Try WatchLog Cloud');
      else await expect(page.getByTestId('ac-upgrade')).toContainText('Upgrade to Pro');
    }
    await shot(page, String(width));
    const problems = await layoutProblems(page);
    expect(problems, report('/all', width, problems)).toEqual([]);
  });
}

test(`${edition}: where signing in lands`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.goto('/');
  if (edition === 'pro' || edition === 'healthy') await expect(page).toHaveURL(/\/all$/);
  else await expect(page).not.toHaveURL(/\/all/);
});
