// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay, the story of one problem (1.17.0, ADR-310), in a real browser at 1440×900 and
// 390×844, dark and light: "How it spread" on the card opens it; no element of the map, its cells,
// its circles and dots, the panel, the header or the card's place moves or changes size between
// the live map and any step (bounding boxes, compared under reduced motion so nothing breathes);
// each step's words; → ← and the timeline's marks, Space, Esc and "Back to live"; with motion the
// reached things pulse and the spread's dashes move, under reduced motion neither. The replay
// passes the layout checks at both widths.
// The story is the page's first problem with two more things of its cell, served for the replay
// route, so the words are known; WATCHLOG_E2E_REAL_STORY=1 keeps the backend's own story (the
// demo's) and checks the words' shape only. Against a running dashboard, as a demo visitor
// (WATCHLOG_DEMO_MODE) or the account named:
//   WATCHLOG_E2E_URL=http://localhost:4088 [WATCHLOG_E2E_EMAIL=… WATCHLOG_E2E_PASSWORD=…] \
//   pnpm exec playwright test e2e/vitals-replay.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves the replay at steps 1, 3 and the last there.
import { expect, test, type Page } from '@playwright/test';
import type { AllClusters, VitalsStory } from '@watchlog/api-types';
import { layoutProblems, report } from './layout-checks';

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const REAL = process.env.WATCHLOG_E2E_REAL_STORY === '1';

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

const MIN = 60_000;
/** The page's first problem with up to two more things of its cell: change, start, reached, now. */
function storyOf(d: AllClusters): VitalsStory | null {
  const p = d.problems[0];
  const cluster = p?.places[0]?.cluster;
  const row = d.clusters.find((c) => c.id === cluster?.id);
  if (!p || !cluster || !row) return null;
  const items = Object.values(row.tiles).flatMap((r) => r?.items ?? []);
  const origin = items.find((i) => i.problemId === p.id)?.subject ?? p.subject;
  if (!origin) return null;
  const others = items
    .filter((i) => i.subject.name !== origin.name || i.subject.kind !== origin.kind)
    .slice(0, 2)
    .map((i) => i.subject);
  const now = Date.now();
  const at = (m: number) => new Date(now - m * MIN).toISOString();
  const things = [
    {
      n: 1,
      subject: origin,
      alertId: p.alerts[0]!.id,
      title: p.title,
      severity: p.severity,
      since: at(18),
    },
    ...others.map((s, i) => ({
      n: i + 2,
      subject: s,
      alertId: `00000000-0000-4000-8000-00000000099${i}`,
      title: `${s.name} answers errors`,
      severity: 'warning' as const,
      since: at(12 - i * 4),
    })),
  ];
  return {
    cluster: { id: cluster.id, name: cluster.name, kind: cluster.kind },
    from: at(19),
    to: null,
    now: new Date(now).toISOString(),
    things,
    steps: [
      {
        kind: 'change',
        at: at(19),
        thing: null,
        change: { name: origin.name, kind: 'release', step: null, facts: {}, before: 60 },
      },
      { kind: 'started', at: at(18), thing: 1, cause: null },
      ...others.map((s, i): VitalsStory['steps'][number] => ({
        kind: 'reached',
        at: at(12 - i * 4),
        thing: i + 2,
        link:
          i === 0
            ? {
                code: 'calls' as const,
                from: 2,
                to: 1,
                facts: { caller: s.name, callee: origin.name, perMin: 41, failedPct: 62 },
              }
            : {
                code: 'same_host' as const,
                from: 3,
                to: 1,
                facts: { host: cluster.name, thing: null },
              },
      })),
      {
        kind: 'now',
        at: new Date(now).toISOString(),
        thing: null,
        end: { count: things.length, seconds: 18 * 60, clears: false },
      },
    ],
  };
}

/** The map with its first problem selected and the move to it over; the story served. */
async function openMap(page: Page): Promise<VitalsStory | null> {
  await signIn(page);
  const overview = page.waitForResponse(
    (r) => r.url().includes('/api/v1/overview/all?') && r.status() === 200,
  );
  await page.goto('/vitals?view=map');
  const d = (await (await overview).json()) as AllClusters;
  const story = REAL ? null : storyOf(d);
  if (story)
    await page.route('**/api/v1/overview/all/replay?**', (route) => route.fulfill({ json: story }));
  await expect(page.getByTestId('vitals-thing').first()).toBeVisible();
  // The map opens fitted and moves to the first problem in half a second.
  await page.waitForTimeout(900);
  return story;
}

type Rects = Record<string, [number, number, number, number]>;
/** Every element of the map, its cells, its circles and dots, the panel and the header, placed. */
const SELECTORS = [
  '[data-testid="ac-header"]',
  '[data-testid="vitals-view"]',
  '[data-testid="vitals-map"]',
  '[data-testid="vitals-svg"]',
  '[data-testid="vitals-zoom"]',
  '[data-testid="vitals-root"]',
  '[data-testid="vitals-cell"]',
  '[data-testid="vitals-membrane"]',
  '[data-testid="vitals-nucleus"]',
  '[data-testid="vitals-category"]',
  '[data-testid="vitals-thing"]',
  '[data-testid="vitals-healthy"]',
  '[data-testid="vitals-dot"]',
  '[data-testid="vitals-dot-more"]',
  '[data-testid="vitals-more"]',
];
/** In the page's coordinates (the app shell scrolls <main>), so a scroll to a button moves nothing. */
const rects = (page: Page): Promise<Rects> =>
  page.evaluate((sels) => {
    const out: Record<string, [number, number, number, number]> = {};
    // Wide, the card keeps its place over the map, and the panel its size; narrow, the step box
    // takes the card's place under the map, so the panel's part under it changes height.
    const wide = ['[data-testid="vitals-card"]', '[data-testid="vitals-panel"]'];
    const all = window.innerWidth >= 900 ? [...sels, ...wide] : sels;
    const main = document.querySelector('main');
    const dx = window.scrollX + (main?.scrollLeft ?? 0);
    const dy = window.scrollY + (main?.scrollTop ?? 0);
    for (const s of all)
      document.querySelectorAll(s).forEach((el, i) => {
        const r = el.getBoundingClientRect();
        const box = [r.x + dx, r.y + dy, r.width, r.height];
        out[`${s}#${i}`] = box.map((v) => Math.round(v * 2) / 2) as [
          number,
          number,
          number,
          number,
        ];
      });
    return out;
  }, SELECTORS);
function moved(a: Rects, b: Rects): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => {
    const x = a[k];
    const y = b[k];
    return !x || !y || x.some((v, i) => Math.abs(v - y[i]!) > 0.5);
  });
}

const box = (page: Page) => page.getByTestId('vitals-story-box');
const stepOf = async (page: Page) => Number(await box(page).getAttribute('data-step'));

for (const scheme of ['dark', 'light'] as const)
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test.describe(`${width}×${height}, ${scheme}`, () => {
      test.use({
        colorScheme: scheme,
        viewport: { width, height },
        hasTouch: width < 1024,
        isMobile: width < 768,
      });

      test('the layout is frozen at every step; the words; the keys', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const story = await openMap(page);
        const spread = page.getByTestId('vitals-card-spread');
        test.skip(!(await spread.count()), 'no problem with a story');
        const live = await rects(page);
        await spread.click();
        await expect(box(page)).toBeVisible();
        await expect(box(page)).toHaveCSS('height', '176px');
        const n = await page.getByTestId('vitals-story-mark-button').count();
        expect(n).toBeGreaterThanOrEqual(2);
        expect(n).toBeLessThanOrEqual(6);
        // Every step: nothing of the map moved or changed size; the words of the step.
        const kinds: string[] = [];
        for (let i = 1; i <= n; i++) {
          if (i > 1) await page.keyboard.press('ArrowRight');
          await expect(box(page)).toHaveAttribute('data-step', String(i));
          expect(moved(live, await rects(page)), `step ${i}`).toEqual([]);
          await expect(page.getByTestId('vitals-story-count')).toHaveText(
            new RegExp(`^Step ${i} of ${n} · `),
          );
          kinds.push((await box(page).getAttribute('data-kind')) ?? '');
          if (SHOTS && (i === 1 || i === 3 || i === n))
            await page.screenshot({ path: `${SHOTS}/replay-${width}-${scheme}-step${i}.png` });
        }
        expect(kinds[0]).toMatch(/^(change|started)$/);
        expect(kinds.at(-1)).toMatch(/^(now|resolved)$/);
        if (story) {
          const origin = story.things[0]!.subject!.name;
          await page.getByTestId('vitals-story-mark-button').first().click();
          await expect(page.getByTestId('vitals-story-title')).toHaveText(
            `${origin} got a new version`,
          );
          await expect(page.getByTestId('vitals-replay-subject')).toHaveText(origin);
          // On a phone the times go under the subject, which keeps its line: "orders.service"
          // was cut to "o…" beside them.
          const subject = page.getByTestId('vitals-replay-subject');
          if (width < 640) {
            const s = (await subject.boundingBox())!;
            const t = (await page.getByTestId('vitals-replay-span').boundingBox())!;
            expect(t.y).toBeGreaterThanOrEqual(s.y + s.height - 1);
          }
          if (origin.length <= 14)
            expect(await subject.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          await page.keyboard.press('ArrowRight');
          await expect(page.getByTestId('vitals-story-title')).toHaveText(story.things[0]!.title);
          if (story.things[1]) {
            await page.keyboard.press('ArrowRight');
            await expect(page.getByTestId('vitals-story-why')).toHaveText(
              `Linked because ${story.things[1].subject!.name} calls ${origin} (service map, 41 calls a minute); 62% of those calls failed.`,
            );
          }
        }
        // ← goes back; → stops on the last.
        for (let i = 0; i < n + 1; i++) await page.keyboard.press('ArrowRight');
        expect(await stepOf(page)).toBe(n);
        await page.keyboard.press('ArrowLeft');
        expect(await stepOf(page)).toBe(n - 1);
        // Space plays from the first step after the last: the next one comes in about 2.6 s.
        await page.getByTestId('vitals-story-mark-button').first().click();
        await page.locator('body').press(' ');
        await expect(page.getByTestId('vitals-story-play')).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(() => stepOf(page), { timeout: 4000 }).toBe(2);
        await page.locator('body').press(' ');
        await expect(page.getByTestId('vitals-story-play')).toHaveAttribute(
          'aria-pressed',
          'false',
        );
        // The replay passes the layout checks.
        const problems = await layoutProblems(page);
        expect(problems, report('/vitals (replay)', width, problems)).toEqual([]);
        // Esc ends it: the live map, as it was.
        await page.keyboard.press('Escape');
        await expect(box(page)).toHaveCount(0);
        await expect(page.getByTestId('vitals-replay-pill')).toHaveCount(0);
        expect(moved(live, await rects(page))).toEqual([]);
        // Back to live too.
        await spread.click();
        await expect(box(page)).toBeVisible();
        await page.getByTestId('vitals-replay-back').click();
        await expect(box(page)).toHaveCount(0);
      });

      test('motion: the reached pulse and the dashes move; under reduced motion neither', async ({
        page,
      }) => {
        await openMap(page);
        const spread = page.getByTestId('vitals-card-spread');
        test.skip(!(await spread.count()), 'no problem with a story');
        await spread.click();
        await expect(box(page)).toBeVisible();
        const n = await page.getByTestId('vitals-story-mark-button').count();
        // Where it started pulses on its own step, when the map draws it.
        const started = (await box(page).getAttribute('data-kind')) === 'started' ? 0 : 1;
        await page.getByTestId('vitals-story-mark-button').nth(started).click();
        if (await page.locator('[data-testid="vitals-story-mark"][data-n="1"]').count())
          await expect(page.getByTestId('vitals-story-pulse').first()).toBeAttached();
        await page
          .getByTestId('vitals-story-mark-button')
          .nth(n - 1)
          .click();
        const edges = page.locator('[data-testid="vitals-spread"][data-on]');
        if (await edges.count()) await expect(edges.first()).toHaveClass(/vt-spread/);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(page.getByTestId('vitals-story-pulse')).toHaveCount(0);
        if (await edges.count()) await expect(edges.first()).not.toHaveClass(/vt-spread/);
        // The steps work the same.
        await page.keyboard.press('ArrowLeft');
        expect(await stepOf(page)).toBe(n - 1);
      });
    });
