// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page in a browser (ADR-334), in both themes, from generated data: the list and
// the card side by side, each kind of chart with something drawn, the narrow page with its card
// as a view of its own, the quiet page, and the layout rules at every width. Needs only the web
// server (WATCHLOG_E2E_URL); the API is answered by e2e/fixtures/problems.ts.
// WATCHLOG_E2E_SHOTS=<folder> keeps a picture of each step.
import { expect, test, type Page } from '@playwright/test';
import { BUSY, mockProblems, QUIET } from './fixtures/problems';
import { layoutProblems, viewportFor, WIDTHS } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOTS;
const shot = async (page: Page, name: string, fullPage = true) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
};
const card = (page: Page) => page.getByTestId('problem-card');

for (const theme of ['light', 'dark'] as const)
  test.describe(theme, () => {
    test.use({ colorScheme: theme, reducedMotion: 'reduce', timezoneId: 'UTC' } as never);

    test('desktop: the list, every card and its chart', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1010 });
      await mockProblems(page, BUSY);
      await page.goto('/problems');
      await expect(page.getByTestId('problem-row')).toHaveCount(11);
      await expect(card(page)).toHaveAttribute('data-row', /pricing|lock|worker|port/);
      for (const [id, chart] of [
        ['lock', 'line'],
        ['worker', 'strip'],
        ['pricing', 'strip'],
        ['analytics', 'line'],
        ['cert', 'validity'],
        ['legacy', 'strip'],
        ['job', 'runs'],
      ] as const) {
        await page.locator(`[data-testid="problem-row"][data-row="alert:${id}"]`).click();
        await expect(card(page)).toHaveAttribute('data-row', `alert:${id}`);
        await expect(card(page).getByTestId('problem-chart')).toHaveAttribute('data-chart', chart);
        expect(new URL(page.url()).searchParams.get('problem')).toBe(`alert:${id}`);
        await shot(page, `${theme}-${id}`);
      }
      // The last error it wrote, in its box; with no proven cause, the three places to look.
      await page.locator('[data-row="alert:port"]').click();
      await expect(card(page).getByTestId('last-error')).toContainText('EADDRINUSE');
      await expect(card(page)).toContainText('nginx.service has the port that orders.service');
      await shot(page, `${theme}-port`);
      await page.locator('[data-row="alert:indexer"]').click();
      await expect(card(page).getByTestId('problem-lead-row')).toHaveCount(3);
      await expect(card(page)).toContainText('No proven cause.');
      await expect(card(page).getByTestId('last-error')).toHaveCount(0);
      await shot(page, `${theme}-indexer`);
      const unseen = page.locator('[data-row="application:unseen"]');
      await expect(unseen).toContainText('start unknown');
      await expect(page.getByTestId('problems-list')).toContainText('Broken, start unknown');
      await unseen.click();
      await expect(card(page)).toContainText("Broken now. WatchLog didn't see it start.");
      await shot(page, `${theme}-unseen`);
      await page.locator('[data-row="alert:ask1"]').first().click();
      await expect(page.getByTestId('question-card')).toBeVisible();
      await shot(page, `${theme}-question`);
      await page.getByTestId('problems-solved-toggle').click();
      await page.getByTestId('problems-solved').getByTestId('problem-row').first().click();
      await expect(card(page)).toHaveAttribute('data-state', 'solved');
      await shot(page, `${theme}-solved`);
    });

    test('a phone: the list, then the card on its own, and back', async ({ browser }) => {
      const context = await browser.newContext({
        ...viewportFor(390),
        colorScheme: theme,
        timezoneId: 'UTC',
      });
      const page = await context.newPage();
      await mockProblems(page, BUSY);
      await page.goto('/problems');
      await expect(page.getByTestId('problem-row')).toHaveCount(11);
      await expect(card(page)).toHaveCount(0);
      await shot(page, `${theme}-phone-list`);
      await page.locator('[data-row="alert:worker"]').click();
      await expect(card(page)).toBeVisible();
      await expect(page.getByTestId('problems-list')).toHaveCount(0);
      await shot(page, `${theme}-phone-card`);
      for (const id of ['port', 'indexer']) {
        await page.goto(`/problems?problem=alert:${id}`);
        await expect(card(page)).toContainText('The last error it wrote');
        await shot(page, `${theme}-phone-${id}`);
      }
      await page.goto('/problems');
      await expect(page.getByTestId('problem-row')).toHaveCount(11);
      await context.close();
    });

    test('nothing broken: the question under it, its answer and Undo', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 800 });
      await mockProblems(page, QUIET);
      await page.goto('/problems');
      await expect(page.getByTestId('problems-quiet')).toBeVisible();
      await shot(page, `${theme}-quiet`);
      await page.getByTestId('question-yes').click();
      await expect(page.getByTestId('question-answered')).toBeVisible();
      await shot(page, `${theme}-answered`);
      await page.getByTestId('question-undo').click();
      await expect(page.getByTestId('question-card')).toBeVisible();
    });
  });

test('the layout rules at every width', async ({ browser }) => {
  for (const width of WIDTHS) {
    const context = await browser.newContext(viewportFor(width));
    const page = await context.newPage();
    for (const [items, path] of [
      [BUSY, '/problems'],
      ...['port', 'indexer', 'lock', 'cert', 'job', 'legacy', 'ask1'].map(
        (id) => [BUSY, `/problems?problem=alert:${id}`] as const,
      ),
      [BUSY, '/problems?problem=application:unseen'],
      [QUIET, '/problems'],
    ] as const) {
      await page.unrouteAll();
      await mockProblems(page, [...items]);
      await page.goto(path);
      await expect(page.getByTestId('problems-page')).toBeVisible();
      await expect(page.getByTestId('problems-skeleton')).toHaveCount(0);
      expect(await layoutProblems(page), `${path} at ${width}`).toEqual([]);
    }
    await context.close();
  }
});
