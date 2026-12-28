// SPDX-License-Identifier: AGPL-3.0-only
// The Security page in a browser (SPEC §4.20), in both themes, from the answers the real backend
// gave to the lab's reports: the ports with their dots, a fix open in place, a tile's own
// findings, where it couldn't look, and the layout rules at every width. Needs only the web
// server (WATCHLOG_E2E_URL); the API is answered by e2e/fixtures/security.ts.
// WATCHLOG_E2E_SHOTS=<folder> keeps a picture of each step.
import { expect, test, type Page } from '@playwright/test';
import { CALM, FLEET, KUBE, LONG, MIXED, mockSecurity, OLD } from './fixtures/security';
import { layoutProblems, viewportFor, WIDTHS } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOTS;
/** The whole page: the shell scrolls inside <main>, so the window grows to hold it. */
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => document.querySelector('main')!.scrollHeight + 60);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
  await page.waitForTimeout(400); // the opening of a fix
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await page.setViewportSize(size);
};
const ready = async (page: Page) => {
  await expect(page.getByTestId('security-headline')).toBeVisible();
  await expect(page.getByTestId('security-skeleton')).toHaveCount(0);
};

for (const theme of ['light', 'dark'] as const)
  test.describe(theme, () => {
    test.use({ colorScheme: theme, timezoneId: 'UTC' } as never);

    test('servers and a cluster: the ports, the tiles, a fix in its place', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('security-headline')).toHaveText('6 things to fix, 1 to check');
      await expect(page.getByTestId('security-lane')).toHaveCount(7);
      // Strangers came just now: that is said before the worker's next round has seen it.
      await expect(page.getByTestId('security-lane').first()).toContainText('visited from outside');
      await page.clock.runFor(4000);
      expect(await page.getByTestId('security-dot').count()).toBeGreaterThan(2);
      await shot(page, `${theme}-servers`);
      await page.locator('[data-row="ssh_password"]').getByTestId('security-fix').click();
      await expect(page.getByTestId('security-command').first()).toContainText('sshd -t');
      await shot(page, `${theme}-servers-fix`);
      await page.locator('[data-area="updates"]').click();
      await expect(page.getByTestId('security-row')).toHaveCount(2);
      await shot(page, `${theme}-servers-updates`);
      await page.unrouteAll();
      await mockSecurity(page, KUBE, 'kubernetes');
      await page.goto('/security');
      await ready(page);
      await page.clock.runFor(4000);
      await shot(page, `${theme}-kubernetes`);
    });

    test('calm, partly blind, and blind', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      for (const [name, answer, title] of [
        ['calm', CALM, 'Nothing to fix'],
        ['mixed', MIXED, '4 things to fix'],
        ['old', OLD, "We can't look yet"],
      ] as const) {
        await page.unrouteAll();
        await mockSecurity(page, answer, 'server');
        await page.goto('/security');
        await ready(page);
        await expect(page.getByTestId('security-headline')).toHaveText(title);
        await page.clock.runFor(4000);
        await shot(page, `${theme}-${name}`);
      }
    });

    test('a phone', async ({ browser }) => {
      const context = await browser.newContext({
        ...viewportFor(390),
        colorScheme: theme,
        timezoneId: 'UTC',
      });
      const page = await context.newPage();
      await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      await page.clock.runFor(4000);
      await page.locator('[data-row="redis_open"]').getByTestId('security-fix').click();
      await shot(page, `${theme}-phone`);
      await context.close();
    });
  });

test('with reduced motion nothing moves, and the same is said', async ({ browser }) => {
  const context = await browser.newContext({ ...viewportFor(1280), reducedMotion: 'reduce' });
  const page = await context.newPage();
  await mockSecurity(page, FLEET, 'server');
  await page.goto('/security');
  await ready(page);
  await page.clock.runFor(4000);
  await expect(page.getByTestId('security-dot')).toHaveCount(0);
  const running = await page.evaluate(
    () => document.getAnimations().filter((a) => a.playState === 'running').length,
  );
  expect(running).toBe(0);
  await expect(page.getByTestId('security-visitors')).toContainText('38 from outside');
  await context.close();
});

test('the layout rules at every width', async ({ browser }) => {
  for (const width of [...WIDTHS, 1440]) {
    const context = await browser.newContext(viewportFor(width));
    const page = await context.newPage();
    for (const [name, answer, kind] of [
      ['servers', FLEET, 'server'],
      ['kubernetes', KUBE, 'kubernetes'],
      ['long names', LONG, 'kubernetes'],
      ['mixed', MIXED, 'server'],
      ['old', OLD, 'server'],
    ] as const) {
      await page.unrouteAll();
      await mockSecurity(page, answer, kind);
      await page.goto('/security');
      await ready(page);
      const all = page.getByTestId('security-lanes-all');
      if (await all.count()) await all.click();
      for (const button of await page.getByTestId('security-fix').all()) {
        await button.click();
        expect(await layoutProblems(page), `${name} at ${width}`).toEqual([]);
      }
      expect(await layoutProblems(page), `${name} at ${width}`).toEqual([]);
    }
    await context.close();
  }
});
