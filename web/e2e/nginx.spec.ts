// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's page on one scroll (1.6, ADR-252) in a real browser, at 1440 and 390 px, in the theme
// of WATCHLOG_E2E_THEME: the hero (broken or healthy), the chart's views and a period chosen with
// the keyboard, the section pills, the drawers (open, Esc, ↑ ↓, a link that opens one, focus
// back where it was), and every earlier tab still there, each in its drawer. Every view passes
// the layout checks.
//
// Against a running dashboard with monitored Nginx whose logs are read:
//   WATCHLOG_E2E_URL=http://localhost:4188 WATCHLOG_E2E_SESSION=… \
//   WATCHLOG_E2E_NGINX_SERVER=<id of one with a finding> WATCHLOG_E2E_NGINX_HEALTHY=<id> \
//     pnpm exec playwright test e2e/nginx.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each step.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';
import { assertSignedIn, shot as guardedShot } from './shots';

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const THEME = process.env.WATCHLOG_E2E_THEME === 'light' ? 'light' : 'dark';
const SESSION = process.env.WATCHLOG_E2E_SESSION?.replace(/^wl_session=/, '') ?? '';
const BROKEN = process.env.WATCHLOG_E2E_NGINX_SERVER ?? '';
const HEALTHY = process.env.WATCHLOG_E2E_NGINX_HEALTHY ?? '';
// The twelve tabs before 1.6, each now a drawer of its own (the Overview is the page).
const VIEWS = [
  'overview',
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
  if (SHOTS) await guardedShot(page, name, { path: `${SHOTS}/${THEME}-${width}-${name}.png` });
  else await assertSignedIn(page, name);
}
async function loaded(page: Page) {
  await assertSignedIn(page, 'the Nginx page');
  await expect(page.getByTestId('hero')).toBeVisible();
  await expect(page.getByTestId('views-chart')).toBeVisible();
}
const drawer = (page: Page) => page.getByTestId('drawer');

for (const width of [1440, 390]) {
  test(`${width} px: the broken page, its chart, pills and drawers`, async ({ page }) => {
    test.skip(!SESSION || !BROKEN, 'set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_NGINX_SERVER');
    await setup(page, width);
    await page.goto(`/applications/${BROKEN}`);
    await loaded(page);
    // No tab bar: one page.
    await expect(page.getByRole('tab')).toHaveCount(0);
    const hero = page.getByTestId('hero');
    await expect(hero).toHaveAttribute('data-state', 'broken');
    await expect(page.getByTestId('hero-sentence')).toContainText('failing');
    await expect(page.getByTestId('hero-numbers').locator('dd')).toHaveCount(4);
    await layoutOk(page, 'broken page');
    await shot(page, 'broken', width);

    // The chart's views: the choice is in the address; every view keeps the markers' layer.
    for (const v of ['latency', 'bandwidth', 'connections', 'status']) {
      await page.getByTestId(`chart-view-${v}`).click();
      await expect(page.getByTestId('views-chart')).toHaveAttribute('data-view', v);
      if (v !== 'status') await expect(page).toHaveURL(new RegExp(`view=${v}`));
    }
    // A legend item shows its series alone; again, all.
    const legend = page.getByTestId('legend-5xx');
    await legend.click();
    await expect(legend).toHaveAttribute('aria-pressed', 'true');
    await legend.click();
    await expect(legend).toHaveAttribute('aria-pressed', 'false');
    // A period with the keyboard: Shift and the arrows choose it, Enter zooms every section.
    const plot = page.getByTestId('chart-plot');
    await plot.focus();
    await page.keyboard.press('Home');
    for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('chart-selection')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/from=\d+&to=\d+|to=\d+.*from=\d+/);
    await expect(page.getByTestId('zoom-reset')).toBeVisible();
    await page.getByTestId('zoom-reset').click();
    await expect(page).not.toHaveURL(/from=/);

    // "See what broke" scrolls to the cause; the pills follow the section in view.
    await page.getByTestId('see-what-broke').click();
    await expect(page.locator('#sec-causes')).toBeInViewport();
    await expect(page.locator('[data-testid="jump-pill"][aria-current="true"]')).toHaveAttribute(
      'data-target',
      /sec-causes|sec-urls/,
    );
    await page.locator('[data-testid="jump-pill"][data-target="sec-flow"]').click();
    await expect(page.locator('#sec-flow')).toBeInViewport();
    // The pills stay under the header while the page scrolls, and never switch it.
    await page.locator('#sec-cards').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('jump-pills')).toBeInViewport();
    await expect(page.getByTestId('hero')).toHaveCount(1);

    // A URL's drawer: opens from its row, its address can be linked, ↓ moves to the next row,
    // Esc closes it and the focus comes back to the row.
    const row = page.getByTestId('state-row').first();
    await row.click();
    await expect(drawer(page)).toBeVisible();
    await expect(page).toHaveURL(/open=pattern%3A|open=pattern:/);
    const first = await page.getByTestId('drawer-title').textContent();
    await layoutOk(page, 'URL drawer');
    await shot(page, 'drawer-url', width);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('drawer-title')).not.toHaveText(first ?? '');
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('drawer-title')).toHaveText(first ?? '');
    // Focus stays inside: Tab never reaches the page behind.
    for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => !!document.activeElement?.closest('[data-testid="drawer"]')),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/open=/);
    await expect(row).toBeFocused();

    // An upstream's drawer from its link, reloaded: the servers side by side and the buttons.
    const up = page
      .locator('[data-testid="flow-node"][role="button"], button[data-testid="flow-row"]')
      .last();
    await up.click();
    await expect(drawer(page)).toBeVisible();
    const url = page.url();
    await page.goto(url);
    await expect(drawer(page)).toBeVisible();
    await layoutOk(page, 'flow drawer');
    await shot(page, 'drawer-flow', width);
    await page.keyboard.press('Escape');

    // A summary card opens its view in a wide drawer.
    await page.getByTestId('summary-card').first().click();
    await expect(drawer(page)).toHaveAttribute('data-wide', 'true');
    await page.keyboard.press('Escape');
    // "All N URL patterns": the whole list, searchable and sortable.
    await page.getByTestId('rows-all').click();
    const table = page.getByTestId('sortable-table').first();
    const rows = table.getByTestId('list-row');
    await expect(rows.first()).toBeVisible();
    const all = await rows.count();
    await table.getByTestId('list-search').fill('zzzz-nothing');
    await expect(rows).toHaveCount(0);
    await table.getByTestId('list-search').fill('');
    await expect(rows).toHaveCount(all);
    await table.getByTestId('list-sort').nth(2).click();
    await expect(table.locator('th[aria-sort="descending"]')).toHaveCount(1);
    await layoutOk(page, 'all URLs');
    await shot(page, 'drawer-all-urls', width);
  });

  test(`${width} px: every earlier tab opens in its drawer`, async ({ page }) => {
    test.skip(!SESSION || !BROKEN, 'set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_NGINX_SERVER');
    await setup(page, width);
    for (const v of VIEWS) {
      await page.goto(`/applications/${BROKEN}?open=${v}`);
      await expect(drawer(page)).toBeVisible();
      if (v === 'alerts') await expect(page.getByTestId('alerts-tab')).toBeVisible();
      else if (v === 'cache') {
        // Only where there is a cache; without one the drawer says the view isn't there.
        await expect(
          drawer(page).locator('[data-testid="drawer-list"], [role="alert"]').first(),
        ).toBeVisible();
      } else await expect(page.getByTestId('drawer-list')).toBeVisible();
      await layoutOk(page, `view ${v}`);
      await shot(page, `view-${v}`, width);
    }
    // The page lists every view at its foot, Overview included.
    await page.goto(`/applications/${BROKEN}`);
    await expect(page.getByTestId('all-views')).toBeVisible();
    await page.locator('[data-testid="all-views-item"][data-view="overview"]').click();
    await expect(drawer(page)).toBeVisible();
    await expect(page.getByTestId('drawer-list')).toBeVisible();
    await page.keyboard.press('Escape');
    // A link from before 1.6 (?tab=errors) opens the same drawer.
    await page.goto(`/applications/${BROKEN}?tab=errors`);
    await expect(drawer(page)).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  });

  test(`${width} px: a drawer's chart hovers and reads its values`, async ({ page }) => {
    test.skip(!SESSION || !BROKEN, 'set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_NGINX_SERVER');
    await setup(page, width);
    await page.goto(`/applications/${BROKEN}`);
    await loaded(page);
    await page.getByTestId('state-row').first().click();
    const chart = drawer(page).getByTestId('drawer-chart').first();
    await expect(chart).toBeVisible();
    await expect(chart.getByTestId('chart-time-tick').first()).toBeVisible();
    await expect(chart.getByTestId('chart-value-tick').first()).toBeVisible();
    const plot = chart.getByTestId('chart-plot');
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    const tip = chart.getByTestId('chart-tooltip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText(/\d+:\d\d/);
    await expect(tip).toContainText(/\/s|ms|\bs\b/);
    // The keyboard moves the guide as well.
    await plot.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(tip).toBeVisible();
    await shot(page, 'drawer-chart-hover', width);
  });

  test(`${width} px: the section bar sticks flush under the top bar, expanded and collapsed`, async ({
    page,
  }) => {
    test.skip(!SESSION || !BROKEN, 'set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_NGINX_SERVER');
    await setup(page, width);
    await page.goto(`/applications/${BROKEN}`);
    await loaded(page);
    const sidebars = width >= 1024 ? ['expanded', 'collapsed'] : ['phone'];
    for (const sb of sidebars) {
      if (sb === 'collapsed')
        await page
          .getByRole('button', { name: /collapse/i })
          .first()
          .click();
      const main = page.locator('#main');
      await main.evaluate((m) => m.scrollTo(0, m.scrollHeight / 2));
      const bar = page.getByTestId('jump-pills');
      await expect(bar).toHaveAttribute('data-stuck', 'true');
      // Flush: the bar's top is the content pane's top, i.e. the bottom of what is above it.
      const [barTop, mainTop] = await Promise.all([
        bar.evaluate((b) => b.getBoundingClientRect().top),
        main.evaluate((m) => m.getBoundingClientRect().top),
      ]);
      expect(Math.abs(barTop - mainTop), `${sb}: bar ${barTop} vs content ${mainTop}`).toBeLessThan(
        1,
      );
      // Opaque: what is under the bar's middle is the bar itself, not the content behind it.
      const covered = await bar.evaluate((b) => {
        const r = b.getBoundingClientRect();
        const el = document.elementFromPoint(r.right - 4, r.top + 3);
        return !!el && b.contains(el);
      });
      expect(covered, `${sb}: the bar covers what scrolls under it`).toBe(true);
      const before = await page
        .locator('[data-testid="jump-pill"][aria-current="true"]')
        .getAttribute('data-target');
      await main.evaluate((m) => m.scrollTo(0, m.scrollHeight));
      await expect(
        page.locator('[data-testid="jump-pill"][aria-current="true"]'),
      ).not.toHaveAttribute('data-target', before ?? '');
      await main.evaluate((m) => m.scrollTo(0, m.scrollHeight / 2));
      await shot(page, `scrolled-${sb}`, width);
      await main.evaluate((m) => m.scrollTo(0, 0));
    }
    // A pill lands its section's title just under the bar, not behind it.
    await page.locator('[data-testid="jump-pill"][data-target="sec-urls"]').click();
    const gap = () =>
      page.evaluate(() => {
        const t = document.getElementById('h-urls')!.getBoundingClientRect().top;
        const b = document
          .querySelector('[data-testid="jump-pills"]')!
          .getBoundingClientRect().bottom;
        return Math.round(t - b);
      });
    const atEnd = () =>
      page.locator('#main').evaluate((m) => m.scrollTop + m.clientHeight >= m.scrollHeight - 2);
    // Once the smooth scroll settles, the title sits just under the bar (or the page has no
    // more to scroll), and never behind it.
    await expect
      .poll(async () => (await gap()) < 60 || (await atEnd()), { timeout: 4_000 })
      .toBe(true);
    expect(await gap()).toBeGreaterThanOrEqual(-1);
  });

  test(`${width} px: the healthy page`, async ({ page }) => {
    test.skip(!SESSION || !HEALTHY, 'set WATCHLOG_E2E_SESSION and WATCHLOG_E2E_NGINX_HEALTHY');
    await setup(page, width);
    await page.goto(`/applications/${HEALTHY}`);
    await loaded(page);
    await expect(page.getByTestId('hero')).toHaveAttribute('data-state', 'healthy');
    await expect(page.getByTestId('hero-sentence')).toHaveText('Everything is answering.');
    await expect(page.getByTestId('see-what-broke')).toHaveCount(0);
    // Healthy has no red: "Nothing failed", or only small things (a warning at most).
    await expect(page.getByTestId('causes')).toBeVisible();
    await expect(page.locator('[data-testid="cause"][data-severity="critical"]')).toHaveCount(0);
    await expect(
      page.locator('[data-testid="summary-card"][data-severity="critical"]'),
    ).toHaveCount(0);
    await layoutOk(page, 'healthy page');
    await shot(page, 'healthy', width);
  });
}
