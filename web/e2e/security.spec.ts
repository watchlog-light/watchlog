// SPDX-License-Identifier: AGPL-3.0-only
// The Security page in a browser (SPEC §4.20), in both themes, from answers the real backend
// gave: the ports with their dots, who was turned away, a sign of a break-in, a fix open in
// place, "Yes, it's ours" with its Undo, a tile's own findings, where it couldn't look, and the
// layout rules at every width. Needs only the web server (WATCHLOG_E2E_URL); the API is answered
// by e2e/fixtures/security.ts.
// WATCHLOG_E2E_SHOTS=<folder> keeps a picture of each step.
import { expect, test, type Page } from '@playwright/test';
import {
  BEFORE,
  CALM,
  FLEET,
  KUBE,
  LONG,
  LONG_SIGNS,
  MIXED,
  mockSecurity,
  OLD,
  SIGNS,
} from './fixtures/security';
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
      await expect(page.getByTestId('security-headline')).toHaveText('3 things to check');
      await expect(page.getByTestId('security-line')).toContainText('4,989 tries since yesterday');
      await expect(page.getByTestId('security-lane')).toHaveCount(7);
      await expect(page.getByTestId('security-lane').first()).toContainText('being guessed');
      await expect(page.getByTestId('security-feed')).toContainText('Tried root and admin');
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
      await expect(page.getByTestId('security-feed')).toContainText('38 from outside');
      await page.clock.runFor(4000);
      await shot(page, `${theme}-kubernetes`);
    });

    test('a sign of a break-in: one press to what to do, and it can be dealt with', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, SIGNS, 'server');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('security-headline')).toHaveText('2 signs of a break-in');
      await page.clock.runFor(4000);
      await shot(page, `${theme}-signs`);
      await page.getByTestId('security-go').click();
      const row = page.locator('[data-row="login_after_guessing"]');
      await expect(row.getByTestId('security-fix')).toBeFocused();
      await expect(row.getByTestId('security-done')).toBeVisible();
      await shot(page, `${theme}-signs-steps`);
      await row.getByTestId('security-done').click();
      await expect(row).toHaveCount(0);
      await expect(page.getByTestId('security-headline')).toHaveText('1 sign of a break-in');
    });

    test('"Yes, it\u2019s ours": gone with one press, back with Undo, and kept in a list', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      const row = (id: string) => page.locator(`[data-row="${id}"]`);
      await row('ssh_key_new').getByTestId('security-ours').click();
      await expect(row('ssh_key_new')).toHaveCount(0);
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(row('ssh_key_new')).toHaveCount(1);
      for (const id of ['ssh_key_new', 'login_new_network', 'port_new']) {
        await row(id).getByTestId('security-ours').click();
        await expect(row(id)).toHaveCount(0);
      }
      // Everything that waited for an answer has one.
      await expect(page.getByTestId('security-headline')).toHaveText('No sign of a break-in');
      const marked = page.getByTestId('security-marked');
      await expect(marked).toContainText('3 marked by your team');
      await marked.locator('summary').click();
      await expect(page.getByTestId('security-marked-item')).toHaveCount(3);
      await shot(page, `${theme}-ours`);
      await page.getByTestId('security-back').first().click();
      await expect(row('ssh_key_new')).toHaveCount(1);
      await expect(page.getByTestId('security-marked-item')).toHaveCount(2);
    });

    test('calm, partly blind, and blind', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      for (const [name, answer, title] of [
        ['calm', CALM, 'No sign of a break-in'],
        ['mixed', MIXED, 'No sign of a break-in where we could look'],
        ['before', BEFORE, '3 things to fix'],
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
      await page.unrouteAll();
      await mockSecurity(page, SIGNS, 'server');
      await page.goto('/security');
      await ready(page);
      await page.clock.runFor(4000);
      await page.getByTestId('security-go').click();
      await shot(page, `${theme}-phone-signs`);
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
  await expect(page.getByTestId('security-feed')).toContainText('38 times');
  await context.close();
});

test('the layout rules at every width', async ({ browser }) => {
  for (const width of [...WIDTHS, 1440]) {
    const context = await browser.newContext(viewportFor(width));
    const page = await context.newPage();
    for (const [name, answer, kind] of [
      ['servers', FLEET, 'server'],
      ['signs', SIGNS, 'server'],
      ['kubernetes', KUBE, 'kubernetes'],
      ['long names', LONG, 'kubernetes'],
      ['long names of a break-in', LONG_SIGNS, 'server'],
      ['mixed', MIXED, 'server'],
      ['before', BEFORE, 'server'],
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
