// SPDX-License-Identifier: AGPL-3.0-only
// What the Traefik and PHP-FPM specs share (1.7, the page on one scroll): the broken page with
// its hero, the chart's views (each hovered), the jump pills, a row's drawer with its chart
// hovered, the "All …" list searched and sorted, a flow node's drawer, the earlier tabs in their
// drawers, and the healthy page, each passing the layout checks.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';
import { assertSignedIn, shot as guardedShot } from './shots';

export interface WebAppPageSpec {
  /** "traefik": names the screenshots. */
  name: string;
  broken: string;
  healthy: string;
  /** The chart's views, the first being the default. */
  views: string[];
  /** The jump pills' targets. */
  pills: string[];
  /** The broken hero's sentence and the healthy one's. */
  brokenText: RegExp;
  healthyText: string;
  /** The drawer a row opens (`open=<item>:`). */
  rowItem: string;
  /** The first flow node's drawer: an item name, or several with | between them. */
  flowItem: string;
  /** The earlier tabs, each now a drawer. */
  earlier: string[];
}

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const THEME = process.env.WATCHLOG_E2E_THEME === 'light' ? 'light' : 'dark';
const SESSION = process.env.WATCHLOG_E2E_SESSION?.replace(/^wl_session=/, '') ?? '';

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
const drawer = (page: Page) => page.getByTestId('drawer');
/** The drawer open with its panels in, not the grey block that stands in while they load. */
async function drawerLoaded(page: Page, wide?: boolean) {
  await expect(drawer(page)).toBeVisible();
  if (wide) await expect(drawer(page)).toHaveAttribute('data-wide', 'true');
  await expect(drawer(page).locator('[role="status"]')).toHaveCount(0, { timeout: 15_000 });
}

export function webAppPageSpec(s: WebAppPageSpec) {
  const shot = async (page: Page, name: string, width: number) => {
    if (SHOTS)
      await guardedShot(page, name, { path: `${SHOTS}/${s.name}-${THEME}-${width}-${name}.png` });
    else await assertSignedIn(page, name);
  };
  const loaded = async (page: Page) => {
    await assertSignedIn(page, `the ${s.name} page`);
    await expect(page.getByTestId('hero')).toBeVisible();
    await expect(page.getByTestId('views-chart')).toBeVisible();
  };

  for (const width of [1440, 390]) {
    test(`${width} px: the broken page, its chart views, pills and a drawer`, async ({ page }) => {
      test.skip(!SESSION || !s.broken, `set WATCHLOG_E2E_SESSION and the ${s.name} ids`);
      await setup(page, width);
      await page.goto(`/applications/${s.broken}`);
      await loaded(page);
      await expect(page.getByRole('tab')).toHaveCount(0);
      await expect(page.getByTestId('hero')).toHaveAttribute('data-state', 'broken');
      await expect(page.getByTestId('hero-sentence')).toHaveText(s.brokenText);
      await expect(page.getByTestId('hero-numbers').locator('dd')).toHaveCount(4);
      await layoutOk(page, 'broken page');
      await shot(page, 'broken', width);

      for (const v of [...s.views.slice(1), s.views[0]!]) {
        await page.getByTestId(`chart-view-${v}`).click();
        await expect(page.getByTestId('views-chart')).toHaveAttribute('data-view', v);
        // A view with nothing to draw says why ("every partition had its leader").
        await expect(
          page.getByTestId('chart-plot').or(page.getByTestId('chart-empty')),
        ).toBeVisible();
        const plot = page.getByTestId('views-chart').getByTestId('chart-plot').first();
        if (await plot.count()) {
          // On a phone the views wrap above the plot: bring the plot into view first.
          await plot.scrollIntoViewIfNeeded();
          const box = (await plot.boundingBox())!;
          await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
          await expect(page.getByTestId('views-chart').getByTestId('chart-tooltip')).toBeVisible();
        }
        if (width === 1440) await shot(page, `view-${v}`, width);
      }

      await page.getByTestId('see-what-broke').click();
      await expect(page.locator('#sec-causes')).toBeInViewport();
      for (const target of s.pills) {
        await page.locator(`[data-testid="jump-pill"][data-target="${target}"]`).click();
        await expect(page.locator(`#${target}`)).toBeInViewport();
      }

      // A row's drawer: its address, its chart hovered with values, Esc back to the row.
      const row = page.getByTestId('state-row').first();
      await row.scrollIntoViewIfNeeded();
      await row.click();
      await drawerLoaded(page);
      await expect(page).toHaveURL(new RegExp(`open=${s.rowItem}(%3A|:)`));
      const chart = drawer(page).getByTestId('drawer-chart').first();
      await expect(chart).toBeVisible();
      await expect(chart.getByTestId('chart-time-tick').first()).toBeVisible();
      const plot = chart.getByTestId('chart-plot');
      await plot.scrollIntoViewIfNeeded();
      const box = (await plot.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
      await expect(chart.getByTestId('chart-tooltip')).toBeVisible();
      await expect(chart.getByTestId('chart-tooltip')).toContainText(/\d+:\d\d/);
      await layoutOk(page, `${s.rowItem} drawer`);
      await shot(page, `drawer-${s.rowItem}`, width);
      // The drawer's address opens it again.
      await page.goto(page.url());
      await expect(drawer(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer(page)).toHaveCount(0);

      // "All …": the whole list, searchable and sortable.
      await page.getByTestId('rows-all').first().click();
      await drawerLoaded(page);
      const table = page.getByTestId('sortable-table').first();
      const rows = table.getByTestId('list-row');
      await expect(rows.first()).toBeVisible();
      const all = await rows.count();
      await table.getByTestId('list-search').fill('zzzz-nothing');
      await expect(rows).toHaveCount(0);
      await table.getByTestId('list-search').fill('');
      await expect(rows).toHaveCount(all);
      await table.getByTestId('list-sort').nth(1).click();
      await expect(table.locator('th[aria-sort]')).not.toHaveCount(0);
      await layoutOk(page, 'all rows');
      await shot(page, 'drawer-all', width);
      await page.keyboard.press('Escape');

      // A card opens its view in a wide drawer; a flow node opens its drawer.
      await page.getByTestId('summary-card').first().click();
      await drawerLoaded(page, true);
      await layoutOk(page, 'card drawer');
      await shot(page, 'drawer-card', width);
      await page.keyboard.press('Escape');
      const node = page
        .locator('[data-testid="flow-node"][role="button"], button[data-testid="flow-row"]')
        .first();
      if (await node.count()) {
        await node.click();
        await drawerLoaded(page);
        await expect(page).toHaveURL(new RegExp(`open=(${s.flowItem})(%3A|:)`));
        await layoutOk(page, 'flow drawer');
        await shot(page, 'drawer-flow', width);
        await page.keyboard.press('Escape');
      }
    });

    test(`${width} px: every earlier tab opens in its drawer`, async ({ page }) => {
      test.skip(!SESSION || !s.broken, `set WATCHLOG_E2E_SESSION and the ${s.name} ids`);
      await setup(page, width);
      for (const v of s.earlier) {
        await page.goto(`/applications/${s.broken}?open=${v}`);
        await expect(drawer(page)).toBeVisible();
        if (v === 'alerts') await expect(page.getByTestId('alerts-tab')).toBeVisible();
        await layoutOk(page, `view ${v}`);
      }
      // A link from before 1.7 (?tab=<view>) opens the same drawer.
      await page.goto(`/applications/${s.broken}?tab=${s.earlier[1]}`);
      await expect(drawer(page)).toBeVisible();
      await expect(page.getByRole('tab')).toHaveCount(0);
    });

    test(`${width} px: the healthy page`, async ({ page }) => {
      test.skip(!SESSION || !s.healthy, `set WATCHLOG_E2E_SESSION and the ${s.name} ids`);
      await setup(page, width);
      await page.goto(`/applications/${s.healthy}`);
      await loaded(page);
      await expect(page.getByTestId('hero')).toHaveAttribute('data-state', 'healthy');
      await expect(page.getByTestId('hero-sentence')).toHaveText(s.healthyText);
      await expect(page.getByTestId('see-what-broke')).toHaveCount(0);
      await expect(page.getByTestId('hero-numbers').locator('dd')).toHaveCount(4);
      await expect(page.locator('[data-testid="cause"][data-severity="critical"]')).toHaveCount(0);
      await expect(
        page.locator('[data-testid="summary-card"][data-severity="critical"]'),
      ).toHaveCount(0);
      await layoutOk(page, 'healthy page');
      await shot(page, 'healthy', width);
    });
  }
}
