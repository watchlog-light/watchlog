// SPDX-License-Identifier: AGPL-3.0-only
// Screenshots that can't lie (1.6.1): every screenshot the dashboard's specs take goes through
// here, and the run fails when the page is the sign-in page (a session that expired or a
// login that was refused) instead of what the shot is named after.
import type { Page, PageScreenshotOptions } from '@playwright/test';

/** Throws when the page shows the sign-in page, a 2FA step or the setup page. */
export async function assertSignedIn(page: Page, what: string): Promise<void> {
  const path = new URL(page.url()).pathname;
  const form = await page
    .locator('form input[type="password"]')
    .first()
    .isVisible()
    .catch(() => false);
  if (/^\/(login|signin|setup)(\/|$)/.test(path) || form)
    throw new Error(`${what}: the screenshot would show the sign-in page (${path}), not the page`);
}

/** A screenshot, refused on the sign-in page. */
export async function shot(
  page: Page,
  what: string,
  options: PageScreenshotOptions,
): Promise<Buffer> {
  await assertSignedIn(page, what);
  return page.screenshot(options);
}
