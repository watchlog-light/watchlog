// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' map, 1.15.3, in a real browser: Next problem lands on the problem's node in the middle
// of the panel's free part (at 1288×684 and 1440×900), its cell's nucleus in view, nothing under
// the card or the buttons; a click on the map leaves no outline round it, the keyboard gets the
// green ring; full screen with the card, the switch and the drawer inside; a wheel or a pinch
// that starts at a zoom limit never scrolls the page. Every state passes the layout checks.
// Against a running dashboard, as a demo visitor (WATCHLOG_DEMO_MODE) or the account named:
//   WATCHLOG_E2E_URL=http://localhost:4088 [WATCHLOG_E2E_EMAIL=… WATCHLOG_E2E_PASSWORD=…] \
//   pnpm exec playwright test e2e/vitals-map.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each state there.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const shot = (page: Page, name: string) =>
  SHOTS ? page.screenshot({ path: `${SHOTS}/vitals-${name}.png` }) : Promise.resolve();

async function signIn(page: Page) {
  const setup = await (await page.request.get('/api/v1/setup')).json();
  if (setup.demoMode) {
    const res = await page.request.post('/api/v1/demo/session');
    expect(res.ok(), await res.text()).toBe(true);
    return;
  }
  const email = process.env.WATCHLOG_E2E_EMAIL;
  const password = process.env.WATCHLOG_E2E_PASSWORD;
  if (!email || !password) throw new Error('set WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD');
  const res = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  expect(res.ok(), await res.text()).toBe(true);
}

/** The map, with a problem selected and the move to it over. */
async function openMap(page: Page) {
  await signIn(page);
  await page.goto('/vitals?view=map');
  await expect(page.getByTestId('vitals-thing').first()).toBeVisible();
  // The map opens fitted and moves to the first problem in half a second; then it pulses.
  await page.waitForTimeout(900);
}

type Rect = { x: number; y: number; width: number; height: number };
const centre = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const within = (p: { x: number; y: number }, r: Rect) =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The selected problem's node, its cell's nucleus, the panel, the card and the buttons. */
async function boxes(page: Page) {
  const node = page.locator('[data-testid="vitals-thing"][data-selected] circle').last();
  const cell = page.locator('[data-testid="vitals-cell"]', {
    has: page.locator('[data-testid="vitals-thing"][data-selected]'),
  });
  return {
    node: (await node.boundingBox())!,
    nucleus: (await cell.locator('[data-testid="vitals-nucleus"] circle').nth(1).boundingBox())!,
    map: (await page.getByTestId('vitals-map').boundingBox())!,
    card: (await page.getByTestId('vitals-card').boundingBox())!,
    zoom: (await page.getByTestId('vitals-zoom').boundingBox())!,
  };
}

for (const [width, height] of [
  [1288, 684],
  [1440, 900],
] as const)
  test(`${width}×${height}: Next problem lands on the problem, clear of the card and buttons`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openMap(page);
    const next = page.getByTestId('vitals-card-next');
    test.skip(!(await next.count()), 'one problem only');
    const seen = new Set<string>();
    for (let i = 0; i < 3; i++) {
      await next.click();
      await page.waitForTimeout(650);
      if (!(await page.locator('[data-testid="vitals-thing"][data-selected]').count())) continue;
      const b = await boxes(page);
      seen.add((await page.locator('[data-testid="vitals-cell"]').count()).toString());
      for (const r of [b.node, b.nucleus]) {
        expect(within(centre(r), b.map)).toBe(true);
        expect(overlaps(r, b.card)).toBe(false);
        expect(overlaps(r, b.zoom)).toBe(false);
      }
      if (i === 0) await shot(page, `next-problem-${width}x${height}`);
    }
    const problems = await layoutProblems(page);
    expect(problems, report('/vitals?view=map', width, problems)).toEqual([]);
  });

test('a click on the map leaves no outline round it; the keyboard gets the green ring', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMap(page);
  const map = (await page.getByTestId('vitals-map').boundingBox())!;
  await page.mouse.click(map.x + 40, map.y + 60);
  const focus = await page.evaluate(() => {
    const a = document.activeElement!;
    const ring = document.querySelector('[data-testid="vitals-focus-ring"]')!;
    return {
      testid: a.getAttribute('data-testid'),
      outline: getComputedStyle(a).outlineStyle,
      ring: getComputedStyle(ring).display,
    };
  });
  expect(focus).toEqual({ testid: 'vitals-svg', outline: 'none', ring: 'none' });
  await shot(page, 'after-click-1440');
  // From the Map/List switch, Tab reaches the map (past any down monitors' links): the ring shows
  // inside the panel.
  await page.getByTestId('vitals-view-list').focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (await page.getByTestId('vitals-svg').evaluate((el) => el === document.activeElement)) break;
  }
  await expect(page.getByTestId('vitals-svg')).toBeFocused();
  await expect(page.getByTestId('vitals-focus-ring')).toBeVisible();
});

test('full screen: the panel fills the screen with the card, the switch and the drawer; out again', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMap(page);
  const full = page.getByTestId('vitals-full');
  await expect(full).toHaveAttribute('aria-label', 'Full screen');
  await full.click();
  await expect(full).toHaveAttribute('aria-pressed', 'true');
  await expect(full).toHaveAttribute('aria-label', 'Exit full screen');
  const panel = page.getByTestId('vitals-panel');
  const inFull = await page.evaluate(
    () => document.fullscreenElement?.getAttribute('data-testid') ?? null,
  );
  // Real full screen, or (where the browser refuses) the panel over the whole window.
  if (inFull) expect(inFull).toBe('vitals-panel');
  else await expect(panel).toHaveClass(/fixed/);
  await page.waitForTimeout(700);
  const box = (await panel.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(1440 - 1);
  expect(box.height).toBeGreaterThanOrEqual(900 - 1);
  for (const id of ['vitals-card', 'vitals-card-next', 'vitals-legend', 'vitals-tools'])
    await expect(page.getByTestId(id)).toBeVisible();
  // A tooltip on hover.
  await page.locator('[data-testid="vitals-thing"][data-selected] circle').last().hover();
  await expect(page.getByTestId('vitals-tip')).toBeVisible();
  await shot(page, 'full-screen-1440');
  const problems = await layoutProblems(page);
  expect(problems, report('/vitals full screen', 1440, problems)).toEqual([]);
  // The switch works there.
  await page.getByTestId('vitals-full-show-everything').click();
  await expect(page.getByTestId('vitals-full-show-everything')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByTestId('vitals-full-show-problems').click();
  // "Open the problem": the drawer opens inside the full screen panel.
  await page.getByTestId('vitals-card-open').click();
  const drawer = page.getByTestId('ac-drawer');
  await expect(drawer).toBeVisible();
  expect(await panel.evaluate((p) => !!p.querySelector('[data-testid="ac-drawer"]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  // Out by the button: focus back on it.
  if (
    await page.evaluate(
      () => !!document.fullscreenElement || !!document.querySelector('[data-full]'),
    )
  )
    await full.click();
  await expect(full).toHaveAttribute('aria-pressed', 'false');
  await expect(full).toBeFocused();
  await expect(page.getByTestId('vitals-tools')).toHaveCount(0);
});

test('a wheel or a pinch that starts at a zoom limit never scrolls the page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMap(page);
  const map = (await page.getByTestId('vitals-map').boundingBox())!;
  await page.mouse.move(map.x + map.width * 0.6, map.y + map.height * 0.4);
  const scrolled = () =>
    page.evaluate(() => (document.querySelector('main')?.scrollTop ?? 0) + window.scrollY);
  const before = await scrolled();
  for (const dir of [-1, -1, 1, 1]) {
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, dir * 200);
    // The gesture ends; the next one starts at the limit.
    await page.waitForTimeout(250);
  }
  await page.keyboard.down('Control');
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 40);
  await page.waitForTimeout(250);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 40);
  await page.keyboard.up('Control');
  expect(await scrolled()).toBe(before);
  const k = await page
    .getByTestId('vitals-world')
    .evaluate((g) => Number(/scale\(([^)]+)\)/.exec(g.getAttribute('transform') ?? '')?.[1]));
  expect(Number.isFinite(k)).toBe(true);
  expect(k).toBeGreaterThan(0.1);
  expect(k).toBeLessThanOrEqual(3);
});
