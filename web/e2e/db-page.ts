// SPDX-License-Identifier: AGPL-3.0-only
// The database pages on one scroll (1.7, ADR-254) in a real browser, shared by
// postgres.spec.ts, mysql.spec.ts and mongodb.spec.ts: at 1440 and 390 px, in the theme of
// WATCHLOG_E2E_THEME, the broken page (the hero, the chart's views, a legend item alone, the
// section pills), a statement's drawer with its chart hovered, a service's drawer from the flow,
// a card's view, every earlier tab in its drawer, and the healthy page. Every view passes the
// layout checks. WATCHLOG_E2E_SHOT_DIR saves a screenshot of each step.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';
import { assertSignedIn, shot as guardedShot } from './shots';

export interface DbSpec {
  /** The application type, as the env names it: POSTGRES, MYSQL, MONGODB. */
  env: string;
  name: string;
  /** Words the broken hero's sentence contains. */
  broken: RegExp;
  /** The chart's views, the default last. */
  views: string[];
  /** A legend item of the first view. */
  legend: string;
  /** The earlier tabs, each a view of its own now. */
  tabs: string[];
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

/**
 * WATCHLOG_E2E_<ENV>_BROKEN: an application with a finding; WATCHLOG_E2E_<ENV>_HEALTHY: one
 * without (or the same one with `?from=…&to=…` of a calm period).
 */
export function dbPageSpec(spec: DbSpec) {
  const BROKEN = process.env[`WATCHLOG_E2E_${spec.env}_BROKEN`] ?? '';
  const HEALTHY = process.env[`WATCHLOG_E2E_${spec.env}_HEALTHY`] ?? '';
  const skip = () =>
    test.skip(!SESSION || !BROKEN, `set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_${spec.env}_BROKEN`);
  const shot = async (page: Page, name: string, width: number, fullPage = false) => {
    const file = `${spec.env.toLowerCase()}-${THEME}-${width}-${name}`;
    // Loaded first: no request in flight and no skeleton left.
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await expect(page.locator('.animate-pulse:visible')).toHaveCount(0, { timeout: 10_000 });
    if (SHOTS && fullPage) {
      // The page scrolls inside #main, not the document: the window grows to the whole of it.
      const vp = page.viewportSize()!;
      const height = await page.evaluate(() => {
        const main = document.getElementById('main')!;
        return Math.ceil(main.getBoundingClientRect().top + main.scrollHeight);
      });
      await page.setViewportSize({ width: vp.width, height: Math.max(height, vp.height) });
      await page.waitForTimeout(300);
      await guardedShot(page, name, { path: `${SHOTS}/${file}.png` });
      await page.setViewportSize(vp);
    } else if (SHOTS) await guardedShot(page, name, { path: `${SHOTS}/${file}.png` });
    else await assertSignedIn(page, name);
  };
  const loaded = async (page: Page) => {
    await assertSignedIn(page, `the ${spec.name} page`);
    // The page's one request can take a while on a loaded machine.
    await expect(page.getByTestId('hero')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('views-chart')).toBeVisible({ timeout: 30_000 });
  };

  for (const width of [1440, 390]) {
    test(`${width} px: the broken ${spec.name} page, its chart, pills and drawers`, async ({
      page,
    }) => {
      skip();
      await setup(page, width);
      await page.goto(`/applications/${BROKEN}`);
      await loaded(page);
      await expect(page.getByRole('tab')).toHaveCount(0);
      await expect(page.getByTestId('hero')).toHaveAttribute('data-state', 'broken');
      await expect(page.getByTestId('hero-sentence')).toContainText(spec.broken);
      await expect(page.getByTestId('hero-numbers').locator('dd')).toHaveCount(4);
      await layoutOk(page, 'broken page');
      await shot(page, 'broken', width);
      // The whole page at 1440, every block, to set beside Nginx's.
      if (width === 1440) await shot(page, 'broken-full', width, true);

      // The chart's views: the choice is in the address.
      await page
        .getByTestId('views-chart')
        .evaluate((el) => el.scrollIntoView({ block: 'center' }));
      for (const v of spec.views) {
        await page.getByTestId(`chart-view-${v}`).click();
        await expect(page.getByTestId('views-chart')).toHaveAttribute('data-view', v);
        await shot(page, `view-${v}`, width);
      }
      const legend = page.getByTestId(`legend-${spec.legend}`);
      await legend.click();
      await expect(legend).toHaveAttribute('aria-pressed', 'true');
      await legend.click();
      await expect(legend).toHaveAttribute('aria-pressed', 'false');

      // "See what broke" scrolls to the cause; the pills jump to each section.
      await page.getByTestId('see-what-broke').click();
      await expect
        .poll(async () =>
          page.evaluate(() =>
            ['sec-causes', 'sec-statements', 'sec-cards', 'sec-flow'].some((id) => {
              const r = document.getElementById(id)?.getBoundingClientRect();
              return !!r && r.top < window.innerHeight && r.bottom > 0;
            }),
          ),
        )
        .toBe(true);
      for (const target of ['sec-flow', 'sec-statements', 'sec-causes']) {
        await page.locator(`[data-testid="jump-pill"][data-target="${target}"]`).click();
        await expect(page.locator(`#${target}`)).toBeInViewport();
      }
      await expect(page.getByTestId('jump-pills')).toBeInViewport();

      // A statement's drawer: from its row, in the address, ↓ ↑, Esc, focus back.
      const row = page.getByTestId('state-row').first();
      await row.click();
      await expect(drawer(page)).toBeVisible();
      await expect(page).toHaveURL(/open=statement/);
      const first = await page.getByTestId('drawer-title').textContent();
      await layoutOk(page, 'statement drawer');
      await shot(page, 'drawer-statement', width);
      if ((await page.getByTestId('state-row').count()) > 1) {
        await page.keyboard.press('ArrowDown');
        await expect(page.getByTestId('drawer-title')).not.toHaveText(first ?? '');
        await page.keyboard.press('ArrowUp');
        await expect(page.getByTestId('drawer-title')).toHaveText(first ?? '');
      }
      await page.keyboard.press('Escape');
      await expect(drawer(page)).toHaveCount(0);
      await expect(row).toBeFocused();

      // A service's drawer from the flow, reloaded from its address.
      await page.locator('[data-testid="jump-pill"][data-target="sec-flow"]').click();
      const node = page
        .locator('[data-testid="flow-node"][role="button"], button[data-testid="flow-row"]')
        .first();
      // From the keyboard: a node's box can fall on the diagram's empty space.
      await node.focus();
      await page.keyboard.press('Enter');
      await expect(drawer(page)).toBeVisible();
      await page.goto(page.url());
      await expect(drawer(page)).toBeVisible();
      await layoutOk(page, 'service drawer');
      await shot(page, 'drawer-client', width);
      await page.keyboard.press('Escape');

      // A cause opens what it names; a card opens its view in a wide drawer.
      await page.locator('#sec-cards').scrollIntoViewIfNeeded();
      await shot(page, 'cards', width);
      await page.getByTestId('summary-card').first().click();
      await expect(drawer(page)).toHaveAttribute('data-wide', 'true');
      await page.keyboard.press('Escape');
    });

    test(`${width} px: a ${spec.name} drawer's chart hovers and reads its values`, async ({
      page,
    }) => {
      skip();
      await setup(page, width);
      await page.goto(`/applications/${BROKEN}`);
      await loaded(page);
      await page.getByTestId('state-row').first().click();
      const chart = drawer(page).getByTestId('drawer-chart').first();
      await expect(chart).toBeVisible();
      await expect(chart.getByTestId('chart-time-tick').first()).toBeVisible();
      await expect(chart.getByTestId('chart-value-tick').first()).toBeVisible();
      const plot = chart.getByTestId('chart-plot');
      // A long drawer puts its chart below the fold: bring it into view before pointing at it.
      await plot.scrollIntoViewIfNeeded();
      const box = (await plot.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
      const tip = chart.getByTestId('chart-tooltip');
      await expect(tip).toBeVisible();
      await expect(tip).toContainText(/\d+:\d\d/);
      await plot.focus();
      await page.keyboard.press('ArrowLeft');
      await expect(tip).toBeVisible();
      await shot(page, 'drawer-chart-hover', width);
    });

    test(`${width} px: every earlier ${spec.name} tab opens in its drawer`, async ({ page }) => {
      skip();
      await setup(page, width);
      for (const v of spec.tabs) {
        await page.goto(`/applications/${BROKEN}?open=${v}`);
        await expect(drawer(page)).toBeVisible();
        if (v === 'alerts') await expect(page.getByTestId('alerts-tab')).toBeVisible();
        else await expect(page.getByTestId('drawer-list')).toBeVisible();
        await layoutOk(page, `view ${v}`);
      }
      await page.goto(`/applications/${BROKEN}?tab=${spec.tabs[1]}`);
      await expect(drawer(page)).toBeVisible();
      await expect(page.getByRole('tab')).toHaveCount(0);
      // Setup says what WatchLog reads.
      await page.goto(`/applications/${BROKEN}?open=connection`);
      await expect(drawer(page)).toBeVisible();
      await shot(page, 'setup', width);
    });

    test(`${width} px: the healthy ${spec.name} page`, async ({ page }) => {
      test.skip(
        !SESSION || !HEALTHY,
        `set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_${spec.env}_HEALTHY`,
      );
      await setup(page, width);
      await page.goto(`/applications/${HEALTHY}`);
      await loaded(page);
      await expect(page.getByTestId('hero')).toHaveAttribute('data-state', 'healthy');
      await expect(page.getByTestId('hero-sentence')).toHaveText('Everything is answering.');
      await expect(page.getByTestId('see-what-broke')).toHaveCount(0);
      await expect(page.locator('[data-testid="cause"][data-severity="critical"]')).toHaveCount(0);
      await expect(
        page.locator('[data-testid="summary-card"][data-severity="critical"]'),
      ).toHaveCount(0);
      await layoutOk(page, 'healthy page');
      await shot(page, 'healthy', width);
      if (width === 1440) await shot(page, 'healthy-full', width, true);
    });
  }
}
