// SPDX-License-Identifier: AGPL-3.0-only
// The Security page in a browser (SPEC §4.20), in both themes, from answers the real backend
// gave: the ports with their dots, who was turned away, a fix open in place, "Yes, it's ours" with
// its Undo, a tile's own findings, where it couldn't look; an attack from its first command to
// "They are locked out", its replay and what is offered without Pro; and the layout rules at every
// width. Needs only the web server (WATCHLOG_E2E_URL); the API is answered by
// e2e/fixtures/security.ts.
// WATCHLOG_E2E_SHOTS=<folder> keeps a picture of each step.
import { expect, test, type Page } from '@playwright/test';
import {
  ATTACK,
  ATTACK_AFTER,
  ATTACK_KUBE,
  BEFORE,
  CALM,
  FLEET,
  GUESSED,
  KUBE,
  LONG,
  LONG_ATTACK,
  MIXED,
  mockSecurity,
  OLD,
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
  const top = page.getByTestId('security-headline').or(page.getByTestId('attack-title'));
  await expect(top).toBeVisible();
  await expect(page.getByTestId('security-skeleton')).toHaveCount(0);
};
const circle = (page: Page, name: string) =>
  page.getByTestId('attack-circle').filter({ hasText: name });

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

    test('somebody is inside: every step until they are locked out', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const agent = await mockSecurity(page, ATTACK, 'server');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('attack-title')).toHaveText('Someone is inside web-2');
      await expect(page.getByTestId('attack-line').first()).toContainText('mine coins');
      await expect(page.getByTestId('nav-attack')).toContainText('1');
      await expect(page.getByTestId('attack-circle')).toHaveCount(7);
      await expect(page.getByTestId('attack-cpu')).toHaveText('97%');
      await shot(page, `${theme}-attack`);
      // What is known of a circle, and from there to its step.
      await circle(page, 'relaxed_noyce').click();
      await expect(page.getByTestId('attack-facts')).toContainText('from outside');
      await shot(page, `${theme}-attack-circle`);
      await page.getByTestId('attack-how').click();
      await expect(page.getByTestId('attack-command')).toHaveText(
        "sudo docker pause 'relaxed_noyce'",
      );
      // Copied, and nothing is ticked by that; then the agent has seen it.
      await page.getByTestId('attack-copy').click();
      await expect(page.getByTestId('attack-waiting')).toContainText('Waiting for web-2');
      await expect(page.getByTestId('attack-done')).toHaveText('0 of 5 done');
      await shot(page, `${theme}-attack-waiting`);
      agent.become(ATTACK_AFTER);
      await page.clock.runFor(12_500);
      await expect(page.getByTestId('attack-title')).toHaveText('They are locked out of web-2');
      await expect(page.getByTestId('attack-done')).toHaveText('4 of 5 done');
      await expect(page.getByTestId('nav-attack')).toHaveCount(0);
      await expect(page.locator('[data-area="programs"]')).toContainText('Stopped');
      await shot(page, `${theme}-attack-after`);
      await page.getByTestId('attack-mark').click();
      await expect(page.getByTestId('attack-done')).toHaveText('5 of 5 done');
      await shot(page, `${theme}-attack-done`);
    });

    test('a cluster, a guessed password, and "It was us"', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, ATTACK_KUBE, 'kubernetes');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('attack-title')).toHaveText('Someone is inside production');
      await expect(page.getByTestId('attack-steps')).toContainText('where you use kubectl');
      await expect(page.getByTestId('attack-around')).toContainText("We don't know");
      await shot(page, `${theme}-attack-kubernetes`);
      await page.unrouteAll();
      await mockSecurity(page, GUESSED, 'server');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('attack-title')).toHaveText('Someone got into web-1');
      await expect(page.getByTestId('attack-steps')).toContainText("Change deploy's password");
      await shot(page, `${theme}-attack-guessed`);
      await page.getByTestId('attack-ours').click();
      await expect(page.getByTestId('security-attack')).toHaveCount(0);
      await expect(page.getByTestId('security-headline')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    });

    test('Pro replays it and lists what is over; without Pro both are offered', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, ATTACK, 'server', { edition: 'pro', past: 2 });
      await page.goto('/security');
      await ready(page);
      await page.getByTestId('attack-replay').click();
      await page.clock.runFor(4200);
      await expect(page.getByTestId('attack-title')).toHaveText('It connects to a mining pool');
      await expect(page.getByTestId('attack-replay')).toHaveText('Back to live');
      await expect(page.getByTestId('attack-head')).toHaveCount(1);
      await shot(page, `${theme}-replay`);
      await page.getByTestId('attack-replay').click();
      // The chart is a slider: the arrow keys go back in time too.
      const scrub = page.getByTestId('attack-scrub');
      await scrub.focus();
      await scrub.press('Home');
      await expect(page.getByTestId('attack-head')).toHaveCount(1);
      await scrub.press('End');
      await expect(page.getByTestId('attack-title')).toHaveText('Someone is inside web-2');
      await page.getByTestId('past-open').first().click();
      await expect(page.getByTestId('past-moment').first()).toContainText('They start a container');
      await shot(page, `${theme}-past`);
      await page.unrouteAll();
      await mockSecurity(page, ATTACK, 'server', { edition: 'cloud-free', past: 2 });
      await page.goto('/security');
      await ready(page);
      await page.getByTestId('attack-replay-offer').click();
      await expect(page.getByTestId('attack-offer')).toContainText(
        '$3 a server each month, $15 at least.',
      );
      await expect(page.getByTestId('security-past-count')).toHaveText(
        '2 more attacks in the last 30 days',
      );
      await shot(page, `${theme}-free`);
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
      await expect(page.getByTestId('security-headline')).toHaveText('Nobody got in');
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
        ['calm', CALM, 'Nobody got in'],
        ['mixed', MIXED, 'No sign of a break-in where we could look'],
        ['before', BEFORE, 'No sign of a break-in where we could look'],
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
      await mockSecurity(page, ATTACK, 'server', { edition: 'pro', past: 2 });
      await page.goto('/security');
      await ready(page);
      // What to do comes first, then the same circles as a list.
      const side = await page.getByTestId('attack-side').boundingBox();
      const list = await page.getByTestId('attack-list').boundingBox();
      expect(side!.y + side!.height).toBeLessThanOrEqual(list!.y);
      await expect(page.getByTestId('attack-circle')).toHaveCount(7);
      await shot(page, `${theme}-phone-attack`);
      await circle(page, 'Mining pool').click();
      await expect(page.getByTestId('attack-facts')).toBeInViewport();
      await context.close();
    });
  });

test('with reduced motion nothing moves, and the same is said', async ({ browser }) => {
  const context = await browser.newContext({ ...viewportFor(1280), reducedMotion: 'reduce' });
  const page = await context.newPage();
  const running = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  await mockSecurity(page, FLEET, 'server');
  await page.goto('/security');
  await ready(page);
  await page.clock.runFor(4000);
  await expect(page.getByTestId('security-dot')).toHaveCount(0);
  expect(await running()).toBe(0);
  await expect(page.getByTestId('security-feed')).toContainText('38 times');
  await page.unrouteAll();
  await mockSecurity(page, ATTACK, 'server', { edition: 'pro' });
  await page.goto('/security');
  await ready(page);
  await page.clock.runFor(1000);
  expect(await running()).toBe(0);
  // The replay goes from one moment to the next.
  await page.getByTestId('attack-replay').click();
  await page.clock.runFor(2100);
  await expect(page.getByTestId('attack-title')).toHaveText('They start a container');
  expect(await running()).toBe(0);
  await context.close();
});

// Each width on its own, so that they run beside each other.
for (const width of [...WIDTHS, 1440])
  test(`the layout rules at ${width} px`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext(viewportFor(width));
    const page = await context.newPage();
    const holds = async (name: string) =>
      expect(await layoutProblems(page), `${name} at ${width}`).toEqual([]);
    for (const [name, answer, kind] of [
      ['servers', FLEET, 'server'],
      ['kubernetes', KUBE, 'kubernetes'],
      ['long names', LONG, 'kubernetes'],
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
        await holds(name);
      }
      await holds(name);
    }
    for (const [name, answer, kind, edition] of [
      ['an attack', ATTACK, 'server', 'pro'],
      ['after the steps', ATTACK_AFTER, 'server', 'community'],
      ['an attack on a cluster', ATTACK_KUBE, 'kubernetes', 'cloud-free'],
      ['a guessed password', GUESSED, 'server', 'community'],
      ['long names of an attack', LONG_ATTACK, 'server', 'pro'],
    ] as const) {
      await page.unrouteAll();
      await mockSecurity(page, answer, kind, { edition, past: 2 });
      await page.goto('/security');
      await ready(page);
      await holds(name);
      const offer = page.getByTestId('attack-replay-offer');
      if (await offer.count()) await offer.click();
      const past = page.getByTestId('past-open');
      if (await past.count()) await past.first().click();
      for (const step of await page.locator('[data-testid="attack-step"] > button').all()) {
        await step.click();
        await holds(name);
      }
      for (const one of await page.getByTestId('attack-circle').all()) {
        await one.click();
        await holds(name);
      }
      for (const tile of await page.getByTestId('security-tile').all()) {
        await tile.click();
        await holds(name);
      }
    }
    await context.close();
  });
