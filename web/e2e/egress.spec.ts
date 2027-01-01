// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page in a browser (SPEC §4.14, ADR-367 to ADR-370): one card that answers "is
// something of mine talking to a place I don't know?", with a map, a question beside it and every
// address under it; and the page of something that is gone. Every button, in both themes, with a
// mouse and with a keyboard, at every width, with and without motion. Needs only the web server
// (WATCHLOG_E2E_URL); the API is answered by e2e/fixtures/egress.ts, which remembers the answers.
// WATCHLOG_E2E_SHOTS=<folder> keeps a picture of each step.
import { expect, test, type Page } from '@playwright/test';
import {
  BUSY,
  CLUSTER,
  EMPTY,
  FLEET,
  KUBE,
  mapOf,
  mockEgress,
  NOW,
  type Scene,
} from './fixtures/egress';
import { layoutProblems, viewportFor } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => document.querySelector('main')!.scrollHeight + 70);
  await page.setViewportSize({ width: size.width, height: Math.max(700, height) });
  await page.clock.runFor(600);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await page.setViewportSize(size);
};
const seat = (page: Page, id: string) =>
  page.locator(`[data-testid="egress-map"] [data-id="${id}"]`);
const head = (page: Page) => page.getByTestId('egress-side-head');
const title = (page: Page) => page.getByTestId('egress-title');
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);
async function open(page: Page, scene: Scene, path = '/egress') {
  const api = await mockEgress(page, scene);
  await page.goto(path);
  await expect(page.getByTestId('egress-card')).toBeVisible();
  return api;
}
const over = (scene: Scene, x: Scene['over']): Scene => ({
  ...scene,
  over: { ...scene.over, ...x },
});

for (const theme of ['dark', 'light'] as const)
  test.describe(theme, () => {
    test.use({
      colorScheme: theme,
      timezoneId: 'UTC',
      viewport: { width: 1288, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write'],
    } as never);

    test('asks about the new places one after the other, and takes an answer back', async ({
      page,
    }) => {
      const api = await open(page, FLEET);
      await expect(title(page)).toHaveText('2 new places since yesterday');
      await expect(page.getByTestId('egress-kick')).toHaveText('Is this yours? 1 of 2');
      await expect(head(page)).toHaveText('files.cdn-sync.example');
      await shot(page, `${theme}-asks`);

      await page.getByTestId('egress-yes').click();
      await expect(title(page)).toHaveText('One new place since yesterday');
      await expect(head(page)).toHaveText('api.github.com');
      expect(api.sent[0]!.body).toMatchObject({
        cluster: CLUSTER,
        answer: 'ours',
        items: [{ destination: 'files.cdn-sync.example', port: 443 }],
      });
      await page.getByTestId('egress-yes').click();
      await expect(title(page)).toHaveText('Nothing new');
      await expect(head(page)).toHaveText('You know every place here');
      await shot(page, `${theme}-all-known`);

      // The way back stands on that place's own box.
      await seat(page, 'd:cdn-sync.example').click();
      await page.getByTestId('egress-undo').click();
      await expect(title(page)).toHaveText('One new place since yesterday');
      await expect(page.getByTestId('egress-kick')).toHaveText('Is this yours?');
    });

    test('“No”: three steps to run himself, copied as they stand, and nothing is stored', async ({
      page,
    }) => {
      const api = await open(page, FLEET);
      await page.getByTestId('egress-no').click();
      await expect(head(page)).toHaveText('Stop backup, then look');
      const commands = page.getByTestId('egress-command');
      await expect(commands).toHaveCount(3);
      await page.getByTestId('egress-copy').nth(1).click();
      await expect(page.getByTestId('egress-copy').nth(1)).toHaveText('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        "sudo docker pause 'backup'",
      );
      await shot(page, `${theme}-no`);
      await page.getByTestId('egress-close').click();
      await expect(head(page)).toHaveText('files.cdn-sync.example');
      await page.getByTestId('egress-no').click();
      expect(api.sent).toEqual([]);
      await page.getByTestId('egress-security').click();
      await expect(page).toHaveURL(/\/security\?cluster=/);
    });

    test('never gets through: shut on purpose, and back; or it should work', async ({ page }) => {
      const api = await open(page, FLEET);
      await seat(page, 'own:22').click();
      await expect(head(page)).toHaveText('Port 22 of your own server');
      await shot(page, `${theme}-never`);
      await page.getByTestId('egress-shut').click();
      await expect(page.getByTestId('egress-kick')).toHaveText('Shut on purpose');
      expect(api.sent[0]!.body).toMatchObject({
        answer: 'shut',
        items: [{ destination: '203.0.113.0/24', port: 22, sources: [{ image: 'bash' }] }],
      });
      await shot(page, `${theme}-shut`);
      await page.getByTestId('egress-undo').click();
      await expect(page.getByTestId('egress-kick')).toHaveText('Never gets through');
      await page.getByTestId('egress-works').click();
      await expect(page).toHaveURL(/#logs$|list=1/);
    });

    test('pressing a name keeps its own lines; each box leads on', async ({ page }) => {
      await open(page, BUSY);
      const api = seat(page, 'compose:storefront/api');
      await api.click();
      await expect(api).toHaveAttribute('aria-pressed', 'true');
      await expect(head(page)).toHaveText('api');
      await expect(seat(page, 'compose:storefront/checkout')).toHaveCSS('opacity', '0.5');
      await shot(page, `${theme}-app`);
      // Once more lets go.
      await api.click();
      await expect(api).toHaveAttribute('aria-pressed', 'false');
      await expect(head(page)).toHaveText('files.cdn-sync.example');

      await seat(page, 'p:amazon-s3-storage').click();
      await expect(page.getByTestId('egress-days')).toBeVisible();
      await shot(page, `${theme}-place`);
      await page.getByTestId('egress-close').click();

      await page.locator('[data-testid="egress-right"][data-id="more"]').click();
      await expect(head(page)).toHaveText('47 more places');
      await page.locator('[data-testid="egress-left"][data-id="more"]').click();
      await expect(head(page)).toHaveText('14 more services');
      await page.getByTestId('egress-list').last().click();

      await api.click();
      await page.getByTestId('egress-page').last().click();
      await expect(page).toHaveURL(/\/containers\?.*project=storefront/);
    });

    test('the list: folded, searched, filtered, and its marks', async ({ page }) => {
      await open(page, FLEET);
      await expect(page.getByTestId('egress-row')).toHaveCount(0);
      await page.getByTestId('egress-list-head').click();
      await expect(page.getByTestId('egress-row').first()).toBeVisible();
      const all = await page.getByTestId('egress-row').count();
      expect(all).toBeGreaterThan(9);
      await shot(page, `${theme}-list`);
      await page.getByTestId('state-new').click();
      await expect(page.getByTestId('egress-row')).toHaveCount(2);
      expect(query(page)).toMatchObject({ list: '1', state: 'new' });
      await page.getByTestId('state-never').click();
      await expect(page.getByTestId('egress-row')).toHaveCount(1);
      await page.getByTestId('state-all').click();
      await page.getByTestId('egress-search').fill('stripe');
      await page.clock.runFor(500);
      await expect(page.getByTestId('egress-row')).toHaveCount(2);

      // The one-offs: one row per image and place, with a count.
      await seat(page, 'one-off').click();
      await page.getByTestId('egress-seat-list').click();
      await expect(page.getByTestId('egress-row')).toHaveCount(1);
      await expect(page.getByTestId('egress-row')).toContainText('25 × bash');
      await page.getByTestId('egress-only').click();
      await expect(page.getByTestId('egress-row')).toHaveCount(all);

      // A mark is listed and can be taken away there.
      await expect(page.getByTestId('marks-empty')).toBeVisible();
      await page.getByTestId('egress-close').click();
      await page.getByTestId('egress-yes').click();
      await expect(page.getByTestId('mark')).toHaveCount(1);
      await page.getByTestId('mark-remove').click();
      await expect(page.getByTestId('mark')).toHaveCount(0);
      await expect(title(page)).toHaveText('2 new places since yesterday');
    });

    test('a quiet cluster, and what still waits from the last 7 days', async ({ page }) => {
      await open(page, over(KUBE, { waiting: 3 }));
      await expect(title(page)).toHaveText('Nothing new');
      await shot(page, `${theme}-kubernetes`);
      await page.getByTestId('egress-week').first().click();
      await expect(page).toHaveURL(/range=7d/);
      await expect(page.getByTestId('range-7d')).toHaveAttribute('aria-pressed', 'true');
      await page.getByTestId('range-30d').click();
      await expect(title(page)).toHaveText('Nothing new in 30 days');
      await page.getByTestId('range-24h').click();
      expect(query(page).range).toBeUndefined();
    });

    test('learning, not allowed to look, nothing yet, and an error, in the same frame', async ({
      page,
    }) => {
      const api = await open(
        page,
        over(KUBE, {
          learning: {
            since: new Date(NOW - 1.3 * 86_400_000).toISOString(),
            until: new Date(NOW + 5.7 * 86_400_000).toISOString(),
            learning: true,
            day: 2,
            of: 7,
            firstSeenPending: false,
          },
        }),
      );
      await expect(title(page)).toHaveText('Learning what is usual');
      await expect(page.getByTestId('egress-line')).toHaveText(
        'Day 2 of 7. No messages about new places yet.',
      );
      await shot(page, `${theme}-learning`);

      api.become(over(EMPTY, { blind: { machines: ['web-1', 'db-1'], all: true } }));
      await page.reload();
      await expect(title(page)).toHaveText('We can’t see where they connect');
      await expect(page.getByTestId('egress-line')).toHaveText(
        'The WatchLog agent isn’t allowed to read connections on web-1 and db-1.',
      );
      await expect(page.getByRole('link', { name: 'How to allow it' })).toBeVisible();

      api.become(EMPTY);
      await page.reload();
      await expect(title(page)).toHaveText('Nothing has talked to the outside yet');
      await page.getByTestId('egress-help').click();
      await expect(page).toHaveURL(/range=30d/);

      api.become({ ...FLEET, broken: true });
      await page.reload();
      await expect(title(page)).toHaveText('We can’t show this right now');
      await shot(page, `${theme}-error`);
      api.become(FLEET);
      await page.getByTestId('egress-help').click();
      await expect(title(page)).toHaveText('2 new places in 30 days');
    });

    test('something that is gone says what it was', async ({ page }) => {
      await mockEgress(page, FLEET);
      await page.goto(`/containers/web-1/funny_feistel?cluster=${CLUSTER}`);
      await expect(page.getByTestId('gone-title')).toHaveText('This container ran for 40 seconds');
      await shot(page, `${theme}-gone`);
      await page.getByTestId('gone-map').click();
      await expect(head(page)).toHaveText('25 one-off containers');
    });
  });

test.describe('keyboard, readers and motion', () => {
  test.use({ timezoneId: 'UTC', viewport: { width: 1288, height: 900 } } as never);

  test('everything can be reached, pressed and left without a mouse', async ({ page }) => {
    await open(page, FLEET);
    await expect(page.getByTestId('egress-map')).toBeVisible();
    await seat(page, 'compose:storefront/checkout').focus();
    // Left side top to bottom, then the right side, in the order of the picture.
    const order = [];
    for (let i = 0; i < 9; i++) {
      order.push(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.id));
      await page.keyboard.press('Tab');
    }
    const map = mapOf(FLEET, { marks: new Map() }, '24h');
    expect(order).toEqual(
      [...map.left.map((a) => a.id), ...map.right.map((p) => p.key)].slice(0, 9),
    );

    await seat(page, 'own:22').focus();
    await page.keyboard.press('Enter');
    await expect(head(page)).toHaveText('Port 22 of your own server');
    await expect(seat(page, 'own:22')).toBeFocused();
    const ring = await seat(page, 'own:22').evaluate((e) => getComputedStyle(e).outlineStyle);
    expect(ring).toBe('solid');
    await page.keyboard.press('Escape');
    await expect(head(page)).toHaveText('files.cdn-sync.example');
    await page.keyboard.press('Space');
    await expect(head(page)).toHaveText('Port 22 of your own server');

    // An answer takes its button away: the focus goes to the box, not to nowhere.
    await page.getByTestId('egress-shut').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('egress-kick')).toHaveText('Shut on purpose');
    await expect(page.getByTestId('egress-side')).toBeFocused();
    await page.getByTestId('egress-list-head').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('details[data-testid="egress-list"]')).toHaveAttribute('open', '');
  });

  test('the map reads as sentences, and its picture is silent', async ({ page }) => {
    await open(page, FLEET);
    const lines = page.getByTestId('egress-sentences').getByRole('listitem');
    await expect(lines).toHaveCount(FLEET.apps.length);
    await expect(lines.filter({ hasText: 'backup' })).toHaveText(
      'backup: Amazon S3 (storage) and cdn-sync.example (new yesterday).',
    );
    await expect(page.getByTestId('egress-map').locator('svg.wires')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    await expect(page.getByTestId('egress-side')).toHaveAttribute('aria-live', 'polite');
  });

  test('the lights rest with reduced motion', async ({ page }) => {
    const moving = () =>
      page.evaluate(
        () =>
          document
            .querySelector('[data-testid="egress-card"]')!
            .getAnimations({ subtree: true })
            .filter(
              (a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity,
            ).length,
      );
    await open(page, FLEET);
    await expect(page.getByTestId('egress-map')).toBeVisible();
    expect(await moving()).toBeGreaterThan(5);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await expect(page.getByTestId('egress-map')).toBeVisible();
    await expect.poll(moving).toBe(0);
  });

  test('a hidden tab neither moves nor asks', async ({ page }) => {
    await open(page, BUSY);
    await expect(page.getByTestId('egress-map')).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    let asked = 0;
    page.on('request', (r) => (asked += Number(r.url().includes('/egress/'))));
    await page.clock.runFor(5 * 60_000);
    expect(asked).toBe(0);
    const running = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="egress-card"]')!
          .getAnimations({ subtree: true })
          .filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity)
          .length,
    );
    expect(running).toBe(0);
  });
});

test.describe('who may answer, and links from elsewhere', () => {
  test.use({ timezoneId: 'UTC', viewport: { width: 1288, height: 900 } } as never);

  test('a viewer reads the question and who can answer it', async ({ page }) => {
    await open(page, { ...FLEET, role: 'viewer' });
    await expect(page.getByTestId('egress-viewer')).toHaveText('An Owner or Admin can answer.');
    for (const b of ['yes', 'no']) await expect(page.getByTestId(`egress-${b}`)).toHaveCount(0);
    await seat(page, 'own:22').click();
    await expect(page.getByTestId('egress-shut')).toHaveCount(0);
    await expect(page.getByTestId('egress-works')).toBeVisible();
    await page.getByTestId('egress-list-head').click();
    await expect(page.getByTestId('marks-add')).toHaveCount(0);
  });

  test('the demo: one day, no ranges', async ({ page }) => {
    await open(page, { ...FLEET, demo: true }, '/egress?range=30d');
    await expect(title(page)).toHaveText('2 new places since yesterday');
    await expect(page.getByTestId('egress-range')).toHaveCount(0);
  });

  const LINKS: [string, string, string][] = [
    ['a Compose service', 'project=storefront&service=api', 'api'],
    ['a container', 'host=web-1&container=backup', 'backup'],
    ['an alert’s address', 'q=api.github.com', 'api.github.com'],
    ['one-off containers', 'image=bash', '25 one-off containers'],
  ];
  for (const [name, q, says] of LINKS)
    test(`a link from ${name} opens the page at its part`, async ({ page }) => {
      await open(page, FLEET, `/egress?cluster=${CLUSTER}&${q}`);
      await expect(head(page)).toHaveText(says);
    });

  test('a link to a source the map has no row for opens the list, filtered', async ({ page }) => {
    await open(page, FLEET, `/egress?cluster=${CLUSTER}&host=web-1&container=nobody`);
    await expect(page.locator('details[data-testid="egress-list"]')).toHaveAttribute('open', '');
    await expect(page.getByTestId('egress-no-match')).toBeVisible();
    await page.getByTestId('egress-clear').click();
    await expect(page.getByTestId('egress-row').first()).toBeVisible();
  });
});

test.describe('every width', () => {
  const STATES: [string, Scene, (page: Page) => Promise<void>][] = [
    ['asks', BUSY, async () => {}],
    ['no', FLEET, async (p) => p.getByTestId('egress-no').click()],
    ['never', FLEET, async (p) => seat(p, 'own:22').click()],
    ['place', FLEET, async (p) => seat(p, 'p:amazon-s3-storage').click()],
    ['list', FLEET, async (p) => p.getByTestId('egress-list-head').click()],
    ['kubernetes', KUBE, async (p) => p.getByTestId('egress-list-head').click()],
  ];
  for (const width of [320, 360, 390, 768, 900, 1024, 1288, 1440, 1920])
    test(`${width} px: nothing overflows, small or hard to press`, async ({ browser }) => {
      const context = await browser.newContext({ ...viewportFor(width), timezoneId: 'UTC' });
      for (const [name, scene, go] of STATES) {
        const page = await context.newPage();
        await open(page, scene);
        await expect(page.getByTestId('egress-map')).toBeVisible();
        await go(page);
        await page.clock.runFor(600);
        expect(await layoutProblems(page), `${name} at ${width} px`).toEqual([]);
        // No name is under another, and the box never covers the map.
        const over = await page.evaluate(() => {
          const r = (e: Element) => e.getBoundingClientRect();
          const seats = [...document.querySelectorAll('[data-testid="egress-map"] [data-id]')];
          const side = r(document.querySelector('[data-testid="egress-side"]')!);
          const cut = (a: DOMRect, b: DOMRect) =>
            a.left < b.right - 1 &&
            b.left < a.right - 1 &&
            a.top < b.bottom - 1 &&
            b.top < a.bottom - 1;
          return seats.filter(
            (x, i) => cut(r(x), side) || seats.some((y, j) => j > i && cut(r(x), r(y))),
          ).length;
        });
        expect(over, `${name} at ${width} px`).toBe(0);
        await shot(page, `${width}-${name}`);
        await page.close();
      }
      await context.close();
    });
});
