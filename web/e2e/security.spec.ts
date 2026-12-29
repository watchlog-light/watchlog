// SPDX-License-Identifier: AGPL-3.0-only
// The Security page in a browser (SPEC §4.20, ADR-359): the four scenes behind tabs, in both
// themes, from answers the real backend gave. "Right now" is a sphere whose lights are real
// connections; Open ports is a door for each port; Logins is a wall of wrong passwords with the
// one login to check; Containers is the machines and how far someone inside gets. A login marked
// not-ours reddens the sphere; a fixed door closes green; an attack keeps its card on top with the
// tabs below and no sphere. Needs only the web server (WATCHLOG_E2E_URL); the API is answered by
// e2e/fixtures/security.ts. WATCHLOG_E2E_SHOTS=<folder> keeps a picture of each step.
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
  MIXED,
  mockSecurity,
  OLD,
  type Scene,
} from './fixtures/security';
import { layoutProblems, viewportFor, WIDTHS } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => document.querySelector('main')!.scrollHeight + 60);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
  await page.clock.runFor(350);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await page.setViewportSize(size);
};
const ready = async (page: Page) => {
  await expect(
    page.getByTestId('security-headline').or(page.getByTestId('attack-title')),
  ).toBeVisible();
  await expect(page.getByTestId('security-skeleton')).toHaveCount(0);
};
const tab = (page: Page, name: string) =>
  page.locator(`[data-testid="security-tab"][data-tab="${name}"]`);
const circle = (page: Page, name: string) =>
  page.getByTestId('attack-circle').filter({ hasText: name });

/** Open a scene tab and wait for the scene to be on screen. */
async function openTab(page: Page, name: 'now' | 'ports' | 'logins' | 'containers') {
  await tab(page, name).click();
  await expect(page.locator('#sec-panel')).toBeVisible();
  if (name === 'now') {
    await expect(
      page.locator('#sec-panel canvas, [data-testid="orb-quiet"]').first(),
    ).toBeVisible();
    await page.clock.runFor(1500);
  }
  if (name === 'ports') await expect(page.getByTestId('scene-door').first()).toBeVisible();
  if (name === 'logins') await expect(page.locator('#sec-panel svg g.col').first()).toBeVisible();
  if (name === 'containers')
    await expect(
      page.locator('[data-testid="scene-cell"], [data-testid="scene-clear"]').first(),
    ).toBeVisible();
}

for (const theme of ['light', 'dark'] as const)
  test.describe(theme, () => {
    test.use({
      colorScheme: theme,
      timezoneId: 'UTC',
      permissions: ['clipboard-read', 'clipboard-write'],
    } as never);

    test('servers: the four scenes behind tabs, each tab its own findings', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      // The scene tabs come first, "Right now" at the head.
      const tabs = page.getByTestId('security-tab');
      await expect(tabs.first()).toHaveAttribute('data-tab', 'now');
      await expect(page.locator('[data-testid="security-tab"]').nth(3)).toHaveAttribute(
        'data-tab',
        'containers',
      );

      // Right now: a sphere, with its title and the real-connection note.
      await openTab(page, 'now');
      await expect(page.locator('#sec-panel')).toContainText('Who is at your doors');
      await expect(page.locator('#sec-panel canvas')).toBeVisible();
      await shot(page, `${theme}-servers-now`);

      // Open ports: a door for each port, the name over the port, and the list is ports only.
      await openTab(page, 'ports');
      const ssh = page.locator('[data-door="ssh_password"]');
      await expect(ssh).toBeVisible();
      await expect(ssh.locator('b')).toHaveText('SSH');
      await ssh.click();
      await expect(page.getByTestId('scene-side')).toContainText('SSH');
      // No login/update/container finding leaks under Open ports.
      const portList = page.getByTestId('security-list');
      if (await portList.count())
        await expect(portList).not.toContainText('A new SSH key was added');
      await shot(page, `${theme}-servers-ports`);

      // Logins: the wall, "N wrong." with no "N right", and the one login to check.
      await openTab(page, 'logins');
      await expect(page.locator('#sec-panel')).toContainText('wrong.');
      await expect(page.locator('#sec-panel')).not.toContainText('right.');
      await expect(page.getByTestId('scene-mark')).toHaveCount(1);
      await shot(page, `${theme}-servers-logins`);

      // Containers: a hexagon per risky machine, and no talk-lines claim.
      await openTab(page, 'containers');
      await expect(page.getByTestId('scene-cell').first()).toBeVisible();
      await page.getByTestId('scene-cell').first().click();
      await expect(page.getByTestId('scene-side')).toBeVisible();
      await shot(page, `${theme}-servers-containers`);
    });

    test('a cluster: the containers scene names workloads, never pods it cannot count', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, KUBE, 'kubernetes');
      await page.goto('/security');
      await ready(page);
      await openTab(page, 'now');
      await shot(page, `${theme}-kubernetes-now`);
      await openTab(page, 'containers');
      const cluster = page.locator('[data-testid="scene-cell"][data-reach="cluster"]').first();
      if (await cluster.count()) {
        await cluster.click();
        await expect(page.getByTestId('scene-side')).toContainText('control');
      }
      // The reach side never prints a pod count or a talk-line it has no inventory for.
      await expect(page.getByTestId('scene-side')).not.toContainText('pods');
      await shot(page, `${theme}-kubernetes-containers`);
    });

    test('a login marked not-ours reddens the sphere', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      await openTab(page, 'logins');
      await page.getByTestId('scene-mark').first().click();
      await expect(page.getByTestId('scene-side')).toBeVisible();
      await page.getByTestId('scene-no').click();
      await openTab(page, 'now');
      await expect(page.locator('#sec-panel')).toContainText('Someone got past the wall');
      await expect(page.getByTestId('scene-side')).toContainText('is inside');
      await shot(page, `${theme}-breach`);
    });

    test('a fixed door closes green once the agent confirms', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const agent = await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      await openTab(page, 'ports');
      const all = page.getByTestId('scene-doors-all');
      if (await all.count()) await all.click();
      await page.locator('[data-door="redis_open"]').click();
      await page.getByTestId('scene-how').click();
      await page.getByTestId('security-copy').first().click();
      // Nothing closes on the drawing's tick; only the agent's next report does.
      await page.clock.runFor(4000);
      await expect(page.locator('[data-door="redis_open"][data-kind="done"]')).toHaveCount(0);
      agent.become({
        answer: {
          ...FLEET.answer,
          findings: FLEET.answer.findings.filter((f) => f.code !== 'redis_open'),
          lanes: FLEET.answer.lanes.map((l) =>
            l.why === 'redis_open' ? { ...l, state: 'closed' } : l,
          ),
        } as Scene['answer'],
        tries: FLEET.tries,
      });
      await page.clock.runFor(31_000);
      await expect(page.locator('[data-door="redis_open"][data-kind="done"]')).toBeVisible();
      await shot(page, `${theme}-door-closed`);
    });

    test('somebody is inside: the attack card on top, the tabs below, no sphere', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const agent = await mockSecurity(page, ATTACK, 'server');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('attack-title')).toHaveText('Someone is inside web-2');
      await expect(page.getByTestId('nav-attack')).toContainText('1');
      await expect(page.getByTestId('attack-circle')).toHaveCount(7);
      await expect(page.getByTestId('attack-cpu')).toHaveText('97%');
      // The tabs are below the card, "Right now" and its sphere are gone.
      await expect(tab(page, 'now')).toHaveCount(0);
      await expect(page.locator('#sec-panel canvas')).toHaveCount(0);
      await expect(page.getByTestId('security-tab').first()).toBeVisible();
      await shot(page, `${theme}-attack`);

      await circle(page, 'relaxed_noyce').click();
      await expect(page.getByTestId('attack-facts')).toContainText('from outside');
      await page.getByTestId('attack-how').click();
      await expect(page.getByTestId('attack-command')).toHaveText(
        "sudo docker pause 'relaxed_noyce'",
      );
      await page.getByTestId('attack-copy').click();
      await expect(page.getByTestId('attack-waiting')).toContainText('Waiting for web-2');
      agent.become(ATTACK_AFTER);
      await page.clock.runFor(12_500);
      await expect(page.getByTestId('attack-title')).toHaveText('They are locked out of web-2');
      await expect(page.getByTestId('nav-attack')).toHaveCount(0);
      // A stopped part of the attack stands still under its tab (Programs).
      await tab(page, 'programs').click();
      await expect(page.getByTestId('security-still')).toBeVisible();
      await shot(page, `${theme}-attack-after`);
    });

    test('a cluster attack, and "It was us"', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, ATTACK_KUBE, 'kubernetes');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('attack-title')).toHaveText('Someone is inside production');
      await shot(page, `${theme}-attack-kubernetes`);
      await page.unrouteAll();
      await mockSecurity(page, GUESSED, 'server');
      await page.goto('/security');
      await ready(page);
      await expect(page.getByTestId('attack-title')).toHaveText('Someone got into web-1');
      await page.getByTestId('attack-ours').click();
      await expect(page.getByTestId('security-attack')).toHaveCount(0);
      await expect(page.getByTestId('security-headline')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    });

    test('"Yes, it\u2019s ours": gone with one press, back with Undo', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, FLEET, 'server');
      await page.goto('/security');
      await ready(page);
      // A new SSH key with no time isn't a wall mark: it's a logins-tab row to answer.
      await openTab(page, 'logins');
      const row = page.locator('[data-row="ssh_key_new"]');
      await expect(row).toHaveCount(1);
      await row.getByTestId('security-ours').click();
      await expect(row).toHaveCount(0);
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(page.locator('[data-row="ssh_key_new"]')).toHaveCount(1);
      await shot(page, `${theme}-ours`);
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
      await openTab(page, 'ports');
      await shot(page, `${theme}-phone`);
      await context.close();
    });
  });

test('with reduced motion nothing moves', async ({ browser }) => {
  const context = await browser.newContext({ ...viewportFor(1280), reducedMotion: 'reduce' });
  const page = await context.newPage();
  const running = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  await mockSecurity(page, FLEET, 'server');
  await page.goto('/security');
  await ready(page);
  await page.clock.runFor(4000);
  expect(await running()).toBe(0);
  await page.unrouteAll();
  await mockSecurity(page, ATTACK, 'server', { edition: 'pro' });
  await page.goto('/security');
  await ready(page);
  await page.clock.runFor(1000);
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
      ['mixed', MIXED, 'server'],
      ['before', BEFORE, 'server'],
      ['old', OLD, 'server'],
    ] as const) {
      await page.unrouteAll();
      await mockSecurity(page, answer, kind);
      await page.goto('/security');
      await ready(page);
      for (const one of await page.getByTestId('security-tab').all()) {
        await one.click();
        await page.clock.runFor(200);
        await holds(name);
      }
    }
    for (const [name, answer, kind, edition] of [
      ['an attack', ATTACK, 'server', 'pro'],
      ['a guessed password', GUESSED, 'server', 'community'],
    ] as const) {
      await page.unrouteAll();
      await mockSecurity(page, answer, kind, { edition, past: 2 });
      await page.goto('/security');
      await ready(page);
      await holds(name);
      for (const one of await page.getByTestId('attack-circle').all()) {
        await one.click();
        await holds(name);
      }
      for (const one of await page.getByTestId('security-tab').all()) {
        await one.click();
        await page.clock.runFor(200);
        await holds(name);
      }
    }
    await context.close();
  });
