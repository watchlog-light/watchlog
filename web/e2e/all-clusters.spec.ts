// SPDX-License-Identifier: AGPL-3.0-only
// Vitals (1.14.0; All clusters and fleets, 0.11, ADR-226; 1.9.0) in a real browser, at 1440 and
// 390 px. The list: Pro with problems (fix this first, across everything, the panels and their
// tiles, the drawer, the sidebar's list, landing on /vitals), Pro all healthy, and the upgrade
// card for Cloud Free and Community. The map at 1440 px: the first problem selected with its card,
// zoom, and as drawn by the browser no label covers a circle or another label or leaves the map.
// Every width passes the layout checks (no page scroll).
// Against a running dashboard and an account of the edition named:
//   WATCHLOG_E2E_URL=http://localhost:4198 WATCHLOG_E2E_EDITION=pro|healthy|free|community \
//   WATCHLOG_E2E_EMAIL=… WATCHLOG_E2E_PASSWORD=… pnpm exec playwright test e2e/all-clusters.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each state there.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';

const email = process.env.WATCHLOG_E2E_EMAIL;
const password = process.env.WATCHLOG_E2E_PASSWORD;
const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const edition = process.env.WATCHLOG_E2E_EDITION ?? 'pro';

async function signIn(page: Page) {
  if (!email || !password) throw new Error('set WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD');
  // Cloud's test Turnstile key accepts this token: sign-in is never locked by repeated runs.
  const turnstile = process.env.WATCHLOG_E2E_TURNSTILE;
  const res = await page.request.post('/api/v1/auth/login', {
    data: { email, password, ...(turnstile ? { turnstileToken: turnstile } : {}) },
  });
  expect(res.ok(), await res.text()).toBe(true);
}
const shot = (page: Page, name: string) =>
  SHOTS
    ? page.screenshot({ path: `${SHOTS}/all-clusters-${edition}-${name}.png`, fullPage: true })
    : Promise.resolve();

for (const width of [1440, 390]) {
  test(`${edition}, ${width} px`, async ({ page }) => {
    await page.setViewportSize(
      width === 1440 ? { width, height: 1000 } : viewportFor(width).viewport,
    );
    await signIn(page);
    await page.goto('/vitals?view=list');
    await expect(page.getByRole('heading', { level: 1, name: 'Vitals' })).toBeVisible();

    if (edition === 'pro') {
      // 1.9.0: what needs you first, everything at a glance, one tile per thing.
      await expect(page.getByTestId('fix-first')).toContainText('Fix this first');
      await expect(page.getByTestId('across')).toContainText('grouped by cause into');
      await expect(page.getByTestId('ac-cluster').first()).toBeVisible();
      await expect(page.getByTestId('ac-tile').first()).toBeVisible();
      await expect(page.locator('[data-testid^="ac-row-"]').first()).toBeVisible();
      // Every badge is a neutral pill: no coloured background.
      const tinted = await page
        .locator('[data-testid="ac-tile"], [data-testid="ac-pill"]')
        .evaluateAll(
          (els) => els.filter((el) => /\bbg-(critical|warning|ok)\b/.test(el.className)).length,
        );
      expect(tinted).toBe(0);
      // The first problem opens in the drawer; Esc closes it.
      await page.getByTestId('ac-fix-open').click();
      await expect(page.getByTestId('ac-drawer')).toBeVisible();
      await expect(page.getByTestId('ac-drawer-alert').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ac-drawer')).toHaveCount(0);
      if (await page.getByTestId('ac-next').count()) {
        await page.getByTestId('ac-next').first().click();
        await expect(page.getByTestId('ac-drawer')).toBeVisible();
        await page.keyboard.press('Escape');
      }
      if (width === 1440) {
        await expect(page.getByTestId('nav-all')).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('nav-env').first()).toBeVisible();
        // The range is in the URL.
        await page.getByTestId('ac-range').getByRole('button', { name: '1h' }).click();
        await expect(page).toHaveURL(/range=3600/);
      }
    } else if (edition === 'healthy') {
      await expect(page.getByTestId('ac-healthy')).toContainText(
        'Everything is running. Nothing needs you.',
      );
      await expect(page.getByTestId('ac-cluster').first()).toBeVisible();
    } else {
      await expect(page.getByTestId('ac-upgrade')).toBeVisible();
      await expect(page.getByTestId('ac-content')).toHaveAttribute('aria-hidden', 'true');
      await expect(page.getByTestId('nav-all').or(page.getByTestId('nav-open'))).toHaveCount(1);
      if (edition === 'community')
        await expect(page.getByTestId('ac-up-cloud')).toHaveText('Try WatchLog Cloud');
      else await expect(page.getByTestId('ac-upgrade')).toContainText('Upgrade to Pro');
    }
    await shot(page, String(width));
    const problems = await layoutProblems(page);
    expect(problems, report('/vitals?view=list', width, problems)).toEqual([]);
  });
}

test(`${edition}: the map at 1440 px`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
  await page.goto('/vitals?view=map');
  await expect(page.getByTestId('vitals-map')).toBeVisible();
  // Free and Community see the example, blurred and inert: drawn, never moved or used.
  const own = edition === 'pro' || edition === 'healthy';
  if (edition === 'pro') {
    await expect(page.getByTestId('vitals-card')).toContainText('Fix this first');
    await expect(page.locator('[data-testid="vitals-thing"][aria-pressed="true"]')).toHaveCount(1);
    await expect(page.getByTestId('fix-first')).toHaveCount(0);
    // It moves, and "Next problem" selects the next one.
    await expect(page.getByTestId('vitals-map')).toHaveAttribute('data-motion', 'on');
    const before = await page.getByTestId('vitals-card').textContent();
    const next = page.getByTestId('vitals-card-next');
    if (await next.count()) {
      await next.click();
      await expect(page.getByTestId('vitals-card')).not.toHaveText(before ?? '');
    }
  }
  if (edition === 'healthy')
    await expect(page.getByTestId('vitals-all-clear')).toContainText('Nothing needs you now');
  // As the browser draws it, held still (the same layout; a pulse or a floating dot is not a
  // clash): every label clear of every circle and every other label, and inside the map;
  // nothing drawn under the card. In Problems only and in Everything.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.getByTestId('vitals-map')).toHaveAttribute('data-motion', 'off');
  for (const show of own ? (['problems', 'everything'] as const) : (['problems'] as const)) {
    if (own) {
      await page.getByTestId(`vitals-show-${show}`).click();
      await page.getByTestId('vitals-fit').click();
      await expect(page.getByTestId(`vitals-show-${show}`)).toHaveAttribute('aria-pressed', 'true');
    }
    const clash = await page.getByTestId('vitals-svg').evaluate((svg) => {
      const box = svg.getBoundingClientRect();
      const rect = (el: Element) => el.getBoundingClientRect();
      const hit = (a: DOMRect, b: DOMRect, pad = 0) =>
        a.left < b.right - pad &&
        b.left < a.right - pad &&
        a.top < b.bottom - pad &&
        b.top < a.bottom - pad;
      const texts = [...svg.querySelectorAll('text')].filter((t) => t.textContent?.trim());
      const circles = [...svg.querySelectorAll('circle')].filter(
        (c) =>
          !c.closest('[aria-hidden="true"]') &&
          !c.classList.contains('opacity-0') &&
          Number(c.getAttribute('r')) < 40,
      );
      const card = document.querySelector(
        '[data-testid="vitals-card"], [data-testid="vitals-all-clear"]',
      );
      const out: string[] = [];
      for (const [i, t] of texts.entries()) {
        const r = rect(t);
        if (r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom)
          out.push(`"${t.textContent}" leaves the map`);
        // A circle's own texts (a count on its badge) are drawn on it on purpose.
        for (const u of texts.slice(i + 1))
          if (u.parentElement !== t.parentElement && hit(r, rect(u), 1))
            out.push(`"${t.textContent}" covers "${u.textContent}"`);
        for (const c of circles)
          if (c.parentElement !== t.parentElement && hit(r, rect(c), 1))
            out.push(`"${t.textContent}" covers a circle`);
        if (card && hit(r, rect(card))) out.push(`"${t.textContent}" is under the card`);
      }
      return out;
    });
    expect(clash, show).toEqual([]);
  }
  if (!own) return;
  await page.getByTestId('vitals-show-problems').click();
  // Zoom in and fit again.
  await page.getByTestId('vitals-zoom-in').click();
  await page.getByTestId('vitals-fit').click();
  const problems = await layoutProblems(page);
  expect(problems, report('/vitals?view=map', 1440, problems)).toEqual([]);

  // The replay (step 3): from the backend's alert history. With a day of alerts, Home on the
  // handle shows the map 24 hours ago with its own card, End is now again; with none, it says so.
  const bar = page.getByTestId('vitals-replay');
  await expect(bar).toBeVisible();
  await expect(page.getByTestId('vitals-replay-state')).not.toHaveText(/Loading/);
  const handle = page.getByTestId('vitals-replay-handle');
  if (await page.getByTestId('vitals-replay-play').isEnabled()) {
    await handle.focus();
    await handle.press('Home');
    await expect(bar).toHaveAttribute('data-replaying', 'true');
    await expect(page.getByTestId('vitals-replay-card')).toBeVisible();
    await expect(page.getByTestId('vitals-count')).toHaveCount(0);
    await handle.press('End');
    await expect(bar).not.toHaveAttribute('data-replaying', 'true');
    await expect(handle).toHaveAttribute('aria-valuetext', 'Now: the live map');
  } else {
    await expect(page.getByTestId('vitals-replay-state')).toHaveText(
      'No alert fired in the last 24 hours: there is nothing to replay.',
    );
  }
});

test(`${edition}: where signing in lands`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.goto('/');
  if (edition === 'pro' || edition === 'healthy') await expect(page).toHaveURL(/\/vitals$/);
  else await expect(page).not.toHaveURL(/\/vitals/);
});
