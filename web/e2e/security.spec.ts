// SPDX-License-Identifier: AGPL-3.0-only
// The Security page in a browser (SPEC §4.20, ADR-360): one card with its tabs, the scene of the
// open one and its side box, in both themes, from answers the real backend gave. "Right now" is a
// sphere whose lights are real connections; Open ports is a door for each port, and what is open
// stands open; Logins is a wall of wrong passwords with the one login to check; Containers is every
// container and pod inside its machine, and how far somebody inside gets. A login that wasn't yours
// reddens the page; a fixed door closes green; an attack keeps its card on top with the tabs below
// and no sphere. Needs only the web server (WATCHLOG_E2E_URL); the API is answered by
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
import { CROWDED, DRAWN, DRAWN_KUBE, HUGE, OTHER_DOORS } from './fixtures/security-drawn';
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
    await expect(page.locator('#sec-panel canvas')).toBeVisible();
    await page.clock.runFor(1500);
  }
  if (name === 'ports') await expect(page.getByTestId('scene-door').first()).toBeVisible();
  if (name === 'logins') await expect(page.getByTestId('scene-wall')).toBeVisible();
  if (name === 'containers') await expect(page.getByTestId('scene-cell').first()).toBeVisible();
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

      // Containers: every container inside its server; one is pressed, and the colour spreads.
      await openTab(page, 'containers');
      await expect(page.getByTestId('scene-home')).toHaveCount(3);
      await expect(page.getByTestId('scene-reach-head')).toHaveText(
        'They would control all of web-1',
      );
      await shot(page, `${theme}-servers-containers`);
      await page.getByTestId('scene-chip-ordinary').click();
      await expect(page.getByTestId('scene-reach-head')).toHaveText(
        'They would control one container',
      );
    });

    test('a cluster: pods inside their nodes, and no more said of them than is known', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await mockSecurity(page, DRAWN_KUBE, 'kubernetes');
      await page.goto('/security');
      await ready(page);
      await openTab(page, 'now');
      await shot(page, `${theme}-kubernetes-now`);
      await openTab(page, 'containers');
      await expect(page.getByTestId('scene-home')).toHaveCount(5);
      await expect(page.getByTestId('scene-cell')).toHaveCount(70);
      // Who talks to whom is drawn only where the map has seen it.
      await page.getByTestId('scene-chip').filter({ hasText: 'log-shipper' }).click();
      await expect(page.getByTestId('scene-line')).toHaveCount(2);
      // What a pod's service account may do isn't known: an ordinary one isn't green.
      await page.getByTestId('scene-chip-ordinary').click();
      await expect(page.getByTestId('scene-side-head')).toContainText('We found no extra power');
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
      const said = page.getByTestId('security-headline');
      await expect(said).toHaveText("You said a login wasn't yours");
      await expect(page.getByTestId('security-command')).toContainText('usermod -e 1');
      await openTab(page, 'now');
      await expect(page.locator('#sec-panel')).toContainText('Someone got past the wall');
      await expect(page.getByTestId('scene-side')).toContainText('is inside');
      // It outlives a reload.
      await page.reload();
      await ready(page);
      await expect(said).toHaveText("You said a login wasn't yours");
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
      const names = () => page.getByTestId('scene-door').locator('b').allTextContents();
      const before = await names();
      await expect(page.locator('[data-testid="scene-door"][data-kind="done"]')).toHaveCount(0);
      agent.become({
        answer: {
          ...FLEET.answer,
          findings: FLEET.answer.findings.filter((f) => f.code !== 'redis_open'),
          lanes: FLEET.answer.lanes.map((l) =>
            l.why === 'redis_open' ? { ...l, state: 'closed', why: 'private' } : l,
          ),
        } as Scene['answer'],
        tries: FLEET.tries,
      });
      await page.clock.runFor(31_000);
      await expect(page.locator('[data-testid="scene-door"][data-kind="done"]')).toHaveText(
        /Redis.*closed now/,
      );
      // It stays where it was, and pressed.
      expect(await names()).toEqual(before);
      await expect(page.getByTestId('scene-side-head')).toHaveText('Redis is closed now');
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

test('at 1190 px all eight tabs are inside the card, whole and beside each other', async ({
  browser,
}) => {
  for (const [scene, kind] of [
    [DRAWN, 'server'],
    [CROWDED, 'server'],
    [DRAWN_KUBE, 'kubernetes'],
    [MIXED, 'server'],
  ] as const) {
    const page = await browser.newPage({ viewport: { width: 1190, height: 900 } });
    await mockSecurity(page, scene, kind);
    await page.goto('/security');
    await ready(page);
    const card = (await page.getByTestId('security-card').boundingBox())!;
    const tabs = await page.getByTestId('security-tab').all();
    expect(tabs).toHaveLength(8);
    let right = card.x;
    for (const one of tabs) {
      const box = (await one.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(right - 0.5);
      right = box.x + box.width;
      // Neither its name nor its line is cut.
      const cut = await one.evaluate((e) =>
        [e, ...e.querySelectorAll('*')].some(
          (x) => x.scrollWidth > x.clientWidth + 1 && x.clientWidth > 0,
        ),
      );
      expect(cut, await one.innerText()).toBe(false);
    }
    expect(right).toBeLessThanOrEqual(card.x + card.width);
    await page.close();
  }
});

test('no open port looks or reads like a closed one', async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 900 });
  for (const scene of [OTHER_DOORS, CROWDED, FLEET]) {
    await page.unrouteAll();
    await mockSecurity(page, scene, 'server');
    await page.goto('/security');
    await ready(page);
    await openTab(page, 'ports');
    const all = page.getByTestId('scene-doors-all');
    if (await all.count()) await all.click();
    const open = scene.answer.lanes.filter((l) => !['closed', 'key', 'login'].includes(l.state));
    const doors = await page.getByTestId('scene-door').evaluateAll((its) =>
      its.map((e) => ({
        say: `${e.getAttribute('aria-label')} ${e.textContent}`,
        shut: getComputedStyle(e.querySelector('.leaf')!).transform === 'none',
        kind: e.getAttribute('data-kind')!,
      })),
    );
    // One more may stand ajar: it asks for a login, and strangers guess there.
    expect(doors.filter((d) => !d.shut && d.kind !== 'guess')).toHaveLength(open.length);
    for (const d of doors)
      if (d.shut) expect(['closed', 'key', 'login', 'blind']).toContain(d.kind);
      else expect(d.say).not.toMatch(/\b(closed|shut)\b/);
  }
});

test('a scene has its hexagons as soon as the pods are known, and loads nothing before', async ({
  page,
}) => {
  const asked: string[] = [];
  page.on('request', (x) => asked.push(new URL(x.url()).pathname));
  await mockSecurity(page, KUBE, 'kubernetes');
  await page.goto('/security');
  await ready(page);
  expect(asked.filter((x) => /containers$|pods$|service-map$/.test(x))).toEqual([]);
  await tab(page, 'containers').click();
  await expect(page.getByTestId('scene-reach')).toBeVisible();
  expect(await page.getByTestId('scene-cell').count()).toBeGreaterThan(5);
  expect(asked.some((x) => x.endsWith('/security/containers'))).toBe(true);
});

test('every part of a scene by the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 900 });
  await mockSecurity(page, DRAWN, 'server');
  await page.goto('/security');
  await ready(page);
  await tab(page, 'now').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, 'ports')).toBeFocused();
  await expect(tab(page, 'ports')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('scene-door').nth(2).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('scene-side-head')).toHaveText('SSH takes passwords');
  await openTab(page, 'logins');
  const hour = page.getByTestId('scene-hour');
  await hour.last().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(hour.nth(22)).toBeFocused();
  await expect(hour.nth(22)).toHaveAttribute('aria-pressed', 'true');
  await openTab(page, 'containers');
  const cells = page.getByTestId('scene-cell');
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await cells.first().focus();
  const first = await focused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).not.toBe(first);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-testid="scene-cell"][aria-pressed="true"]')).toBeFocused();
  // The pictures themselves are nothing to a screen reader.
  await openTab(page, 'now');
  await expect(page.locator('#sec-panel canvas')).toHaveAttribute('aria-hidden', 'true');
});

test('200 ports, 100,000 tries, 300 nodes with 5,000 pods: it stays light', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockSecurity(page, HUGE, 'kubernetes');
  await page.goto('/security');
  await ready(page);
  for (const name of ['ports', 'logins', 'containers', 'now'] as const) {
    const took = await page.evaluate(async (x) => {
      const from = performance.now();
      document.querySelector<HTMLElement>(`[data-testid="security-tab"][data-tab="${x}"]`)!.click();
      await new Promise((r) => setTimeout(r, 0));
      document.body.getBoundingClientRect();
      return performance.now() - from;
    }, name);
    expect(took, name).toBeLessThan(500);
    await openTab(page, name);
  }
  await openTab(page, 'containers');
  await expect(page.getByTestId('scene-home')).toHaveCount(7);
  expect(await page.locator('#sec-panel *').count()).toBeLessThan(1500);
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
      ['as drawn', DRAWN, 'server'],
      ['a cluster as drawn', DRAWN_KUBE, 'kubernetes'],
      ['crowded', CROWDED, 'server'],
      ['other doors', OTHER_DOORS, 'server'],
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
