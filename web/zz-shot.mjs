// node shot.mjs <path> <out.png> <width> <theme> <mode: page|window|clip> [action]
// One saved session for every shot; a shot of the sign-in page fails the run.
import { chromium } from '@playwright/test';
const [path, out, width = '1440', theme = 'dark', mode = 'page', action = ''] = process.argv.slice(2);
const b = await chromium.launch();
const ctx = await b.newContext({ storageState: process.env.STATE, viewport: { width: Number(width), height: Number(process.env.H || 900) }, colorScheme: theme === 'light' ? 'light' : 'dark' });
const page = await ctx.newPage();
await page.goto('http://localhost:4188' + path, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const guard = async () => {
  const p = new URL(page.url()).pathname;
  const pw = await page.locator('form input[type="password"]').first().isVisible().catch(() => false);
  if (/^\/(login|signin|setup)/.test(p) || pw) { console.error('SIGN-IN PAGE: refusing to save', out); process.exit(2); }
};
await guard();
if (mode === 'page') {
  const h = await page.evaluate(() => { const m = document.querySelector('#main'); return m.scrollHeight + m.getBoundingClientRect().top; });
  await page.setViewportSize({ width: Number(width), height: Math.ceil(h) + 4 });
  await page.waitForTimeout(700);
}
if (action) { await eval(`(async () => { ${action} })()`); await page.waitForTimeout(700); }
await guard();
const hero = await page.getByTestId('hero-sentence').textContent().catch(() => '');
const clipX = Number(process.env.CLIPX || 0);
if (mode === 'page') await page.locator('[data-testid="nginx-page"]').screenshot({ path: out });
else if (clipX) await page.screenshot({ path: out, clip: { x: clipX, y: 0, width: Number(width) - clipX, height: Number(process.env.H || 900) } });
else await page.screenshot({ path: out });
console.log('saved', out.split('/').pop(), '|', (hero || '').trim());
await b.close();
