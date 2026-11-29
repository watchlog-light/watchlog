// SPDX-License-Identifier: AGPL-3.0-only
// The charts' tooltips in a real browser (1.4.3): hovering a line chart shows the time and each
// series' value with its unit; hovering a histogram's column, or reaching it with the keyboard,
// shows its bucket, count and share.
//
// Against a dashboard with a MongoDB service that reports, signed in with a session, or the
// live demo's entry:
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… pnpm exec playwright test e2e/chart-hover.spec.ts
//   WATCHLOG_E2E_URL=https://demo.watchlog.io WATCHLOG_E2E_DEMO=1 pnpm exec playwright test e2e/chart-hover.spec.ts
import { expect, test, type Page } from '@playwright/test';

const SESSION = process.env.WATCHLOG_E2E_SESSION?.replace(/^wl_session=/, '') ?? '';
const DEMO = process.env.WATCHLOG_E2E_DEMO === '1';

async function signIn(page: Page) {
  if (DEMO) {
    await page.goto('/demo?tour=off', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForURL((u) => !u.pathname.startsWith('/demo'), { timeout: 60_000 });
  } else {
    const url = process.env.WATCHLOG_E2E_URL ?? 'http://localhost:4088';
    await page.context().addCookies([{ name: 'wl_session', value: SESSION, url }]);
  }
}
async function mongo(page: Page): Promise<string> {
  const r = await page.request.get('/api/v1/applications', { timeout: 90_000 });
  const apps = (await r.json()).applications as { id: string; type: string }[];
  const a = apps.find((x) => x.type === 'mongodb');
  test.skip(!a, 'no MongoDB service');
  return a!.id;
}

test.beforeEach(async ({ page }) => {
  test.skip(!DEMO && !SESSION, 'set WATCHLOG_E2E_SESSION or WATCHLOG_E2E_DEMO=1');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
});

test('a line chart shows the time and each value with its unit on hover', async ({ page }) => {
  const id = await mongo(page);
  await page.goto(`/applications/${id}?tab=overview`);
  const chart = page.locator('[data-panel="ops"] [data-testid="chart"]');
  await expect(chart).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await chart.scrollIntoViewIfNeeded();
  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
  // ECharts writes its tooltip into the chart's element.
  const tip = chart.locator(':scope > div').filter({ hasText: /\/s/ }).last();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText(/\d{2}:\d{2}/);
  await expect(tip).toContainText(/Queries/);
});

test('a histogram column shows its value on hover and on keyboard focus', async ({ page }) => {
  const id = await mongo(page);
  await page.goto(`/applications/${id}?tab=operations`);
  const bars = page.locator('[data-panel="latency"] [data-testid="hist-bar"]');
  await expect(bars.first()).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-panel="latency"] [data-testid="hist-tick"]').last()).toHaveText(
    /^0%?$/,
  );
  await bars.first().hover();
  const tip = page.locator('[data-panel="latency"] [data-testid="hist-tooltip"]');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('≤1 ms');
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  await bars.nth(1).focus();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('≤10 ms');
  await expect(tip).toContainText(/%/);
});
