// SPDX-License-Identifier: AGPL-3.0-only
// All clusters and fleets never scrolls sideways because of a tile's tooltip (1.9.1): the
// tooltips were hidden with `invisible`, still took layout space, and one of up to 360 px
// starting at the left of a tile near the right edge of the right-hand panel widened <main>.
// A long-named problem tile is put last in every cluster's widest row (GET /overview/all is
// rewritten in flight); <main> must not be wider than its box before a hover, nor while that
// tile, or any other problem tile of the right-hand panel, is hovered. At 1440 and 390 px.
// Measured in a browser because the unit tests' DOM has no layout. Against a running Pro
// dashboard with an account, or the live demo:
//   WATCHLOG_E2E_URL=… WATCHLOG_E2E_EMAIL=… WATCHLOG_E2E_PASSWORD=… or WATCHLOG_E2E_DEMO=true
//   pnpm exec playwright test e2e/all-clusters-tooltip.spec.ts
import { expect, test, type Page } from '@playwright/test';
import { viewportFor } from './layout-checks';

const email = process.env.WATCHLOG_E2E_EMAIL;
const password = process.env.WATCHLOG_E2E_PASSWORD;
const demo = process.env.WATCHLOG_E2E_DEMO === 'true';

const LONG = 'reporting-and-invoicing-export-worker.service';
const PROBLEM =
  'reporting-and-invoicing-export-worker.service fails since its last change: the new version exits with code 1.';

interface Row {
  items: { subject: { kind: string; name: string }; status: string; problem: string | null }[];
}

async function signIn(page: Page) {
  if (demo) {
    const res = await page.request.post('/api/v1/demo/session');
    expect(res.ok(), `demo session: ${res.status()}`).toBe(true);
    return;
  }
  if (!email || !password) throw new Error('set WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD');
  const res = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Puts the long-named problem tile last in each cluster's widest row. */
async function withLongTile(page: Page) {
  await page.route('**/api/v1/overview/all**', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const c of body.clusters as { tiles: Record<string, Row | null> }[]) {
      const rows = Object.values(c.tiles).filter((r): r is Row => !!r && r.items.length > 0);
      const widest = rows.sort((a, b) => b.items.length - a.items.length)[0];
      if (!widest) continue;
      widest.items.push({
        ...widest.items[0]!,
        subject: { ...widest.items[0]!.subject, name: LONG },
        status: 'critical',
        problem: PROBLEM,
      });
    }
    await route.fulfill({ response: res, json: body });
  });
}

const mainWidth = (page: Page) =>
  page.evaluate(() => {
    const m = document.querySelector('main')!;
    return { scroll: m.scrollWidth, client: m.clientWidth };
  });

for (const width of [1440, 390]) {
  test(`no sideways scroll from a tile's tooltip, ${width} px`, async ({ page }) => {
    await page.setViewportSize(
      width === 1440 ? { width, height: 1000 } : viewportFor(width).viewport,
    );
    await signIn(page);
    await withLongTile(page);
    await page.goto('/vitals?view=list');
    await expect(page.getByTestId('ac-cluster').first()).toBeVisible();
    await expect(page.getByTestId('ac-tile').filter({ hasText: LONG }).first()).toBeVisible();

    const before = await mainWidth(page);
    expect(before.scroll, 'before any hover').toBeLessThanOrEqual(before.client);

    // The right-hand panel: the one whose right edge is furthest right.
    const panels = page.getByTestId('ac-cluster');
    const rights = await panels.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().right),
    );
    const right = panels.nth(rights.indexOf(Math.max(...rights)));

    const tiles = right.locator('[data-testid="ac-tile"]:not([data-status="healthy"])');
    const long = right.getByTestId('ac-tile').filter({ hasText: LONG });
    for (const tile of [long, ...(await tiles.all())]) {
      await tile.scrollIntoViewIfNeeded();
      await tile.hover();
      await expect(tile.locator('xpath=..').getByRole('tooltip')).toBeVisible();
      const during = await mainWidth(page);
      expect(during.scroll, `while hovering ${await tile.textContent()}`).toBeLessThanOrEqual(
        during.client,
      );
      // The tooltip stays inside the window, opened toward the side with room.
      const box = await tile.locator('xpath=..').getByRole('tooltip').boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
  });
}
