// SPDX-License-Identifier: AGPL-3.0-only
// 1.26.2: the service map, Workloads and Vitals at 1440, at 1440 with the scenario guide open and
// at 390: nothing cropped, nothing covered, names that can be read (ADR-330). Against a running
// live demo (WATCHLOG_DEMO_MODE), as a visitor:
//   WATCHLOG_E2E_URL=http://localhost:4088 pnpm exec playwright test e2e/layout-guide.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each state there.
import { expect, test, type Page } from '@playwright/test';

const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const SIZES = [
  { name: '1440', width: 1440, height: 900, guide: false },
  { name: '1440 with the guide', width: 1440, height: 900, guide: true },
  { name: '390', width: 390, height: 844, guide: false },
];

async function open(page: Page, path: string, size: (typeof SIZES)[number], kind?: string) {
  await page.setViewportSize({ width: size.width, height: size.height });
  const res = await page.request.post('/api/v1/demo/session');
  expect(res.ok(), await res.text()).toBe(true);
  const { clusters } = await (await page.request.get('/api/v1/clusters')).json();
  const q = new URLSearchParams();
  if (kind)
    q.set('cluster', clusters.find((c: { id: string; kind: string }) => c.kind === kind).id);
  if (size.guide) {
    q.set('scenario', 'api-503');
    q.set('step', '2');
  }
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}${q}`);
  // Mark the elements `cut` names below: partly out of the frame or under a control.
  await page.addScriptTag({
    content: `window.cut = (els, frame, covers) => els.flatMap((el) => {
      const r = el.getBoundingClientRect(), f = frame.getBoundingClientRect(), e = 1;
      if (!r.width || r.right <= f.left || r.left >= f.right || r.bottom <= f.top || r.top >= f.bottom) return [];
      const out = r.left < f.left - e || r.right > f.right + e || r.top < f.top - e || r.bottom > f.bottom + e;
      const under = covers.some((c) => { const o = c.getBoundingClientRect(); return o.width && r.left < o.right - e && r.right > o.left + e && r.top < o.bottom - e && r.bottom > o.top + e; });
      return out || under ? [(el.textContent || el.getAttribute('data-testid') || el.tagName).trim() + (out ? ' cropped' : ' covered')] : [];
    });`,
  });
}
const shot = (page: Page, name: string) =>
  SHOTS ? page.screenshot({ path: `${SHOTS}/${name.replace(/ /g, '-')}.png` }) : undefined;
declare global {
  interface Window {
    cut(els: Element[], frame: Element, covers: Element[]): string[];
  }
}

for (const size of SIZES) {
  test(`service map at ${size.name}`, async ({ page }) => {
    await open(page, '/service-map?view=map', size, 'kubernetes');
    await expect(page.getByTestId('map-node').first()).toBeVisible();
    await page.waitForTimeout(800);
    await shot(page, `map ${size.name}`);
    const seen = await page.evaluate(() => {
      const all = (s: string) => [...document.querySelectorAll(s)];
      const drawing = document.querySelector('[data-testid="map-drawing"]')!;
      const names = all('.node-label') as SVGTextElement[];
      return {
        cut: window.cut(all('[data-testid="map-node"]'), drawing, [
          ...all('[data-testid="map-tools"]'),
          ...all('[data-testid="map-caption"]'),
        ]),
        px: Math.min(
          ...names.map((n) => parseFloat(getComputedStyle(n).fontSize) * n.getScreenCTM()!.a),
        ),
        drawing: drawing.getBoundingClientRect().width,
      };
    });
    expect(seen.cut).toEqual([]);
    expect(seen.px).toBeGreaterThanOrEqual(10.9);
    expect(seen.drawing).toBeGreaterThan(size.width === 390 ? 340 : 480);
    const map = (await page.getByTestId('view-map-panel').boundingBox())!;
    const panel = (await page.getByTestId('map-panel').boundingBox())!;
    if (size.guide || size.width === 390) {
      expect(panel.y).toBeGreaterThanOrEqual(map.y + map.height);
      await expect(page.getByTestId('map-filters-disclosure')).toBeVisible();
    } else expect(panel.x).toBeGreaterThanOrEqual(map.x + map.width);
  });

  for (const kind of ['kubernetes', 'server'])
    test(`${kind} workloads at ${size.name}`, async ({ page }) => {
      await open(page, '/workloads', size, kind);
      const table = page.getByTestId(
        kind === 'server' ? 'server-workload-table' : 'workload-table',
      );
      await expect(table).toBeVisible();
      await shot(page, `workloads ${kind} ${size.name}`);
      const seen = await table.evaluate((t) => {
        const box = t.parentElement!;
        const title = document.querySelector('header h1')!;
        const over = (e: Element) => e.scrollWidth > e.clientWidth + 1;
        return {
          scrolls: over(box),
          title: over(title),
          // The value and its "req …" inside their own cell.
          bars: [...t.querySelectorAll('[data-testid="resource-bar"] > .top')]
            .filter(over)
            .map((e) => e.textContent),
          image: Math.min(...[...t.querySelectorAll('td.c-img')].map((e) => e.clientWidth)),
        };
      });
      expect(seen.scrolls).toBe(false);
      expect(seen.title).toBe(false);
      expect(seen.bars).toEqual([]);
      expect(seen.image).toBeGreaterThanOrEqual(120);
    });

  test(`Vitals at ${size.name}: every problem's cluster whole`, async ({ page }) => {
    await open(page, '/vitals?view=map', size);
    await expect(page.getByTestId('vitals-thing').first()).toBeVisible();
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(1200);
      await page.getByTestId('vitals-map').scrollIntoViewIfNeeded();
      await shot(page, `vitals ${size.name} ${i}`);
      const cut = await page.evaluate(() => {
        const map = document.querySelector('[data-testid="vitals-map"]')!;
        const shown = (e: Element) => !e.closest('[data-veiled]');
        const drawn = [
          ...map.querySelectorAll(
            '[data-testid="vitals-cell"] text, [data-testid="vitals-thing"] circle, [data-testid="vitals-root"] text, [data-testid="vitals-start"]',
          ),
        ].filter(shown);
        const svg = map.querySelector('svg')!;
        const covers = [
          ...document.querySelectorAll(
            '[data-testid="vitals-card"], [data-testid="vitals-zoom"], [data-testid="vitals-legend"]',
          ),
        ];
        return window.cut(drawn, svg, covers);
      });
      expect(cut, `problem ${i + 1}`).toEqual([]);
      const next = page.getByTestId('vitals-card-next');
      if (!(await next.isVisible())) break;
      await next.click();
    }
  });
}

test("the guide's label covers nothing of its step", async ({ page }) => {
  for (const size of [SIZES[1]!, { ...SIZES[2]!, guide: true }]) {
    await open(page, '/vitals', size);
    await page.goto('/');
    const { scenarios } = await (await page.request.get('/api/v1/demo/scenarios')).json();
    const alertId = scenarios.find((s: { id: string }) => s.id === 'api-503').occurrence?.alertId;
    test.skip(!alertId, 'the scenario has not happened yet');
    await page.goto(`/alerts/${alertId}?scenario=api-503&step=1`);
    const back = page.getByText('Take me back');
    const label = page.getByTestId('guide-frame-label');
    await expect(label.or(back)).toBeVisible();
    if (await back.isVisible()) await back.click();
    await expect(label).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, `guide ${size.width}`);
    const hit = await label.evaluate((l) => {
      const r = l.getBoundingClientRect();
      return [...document.querySelectorAll('#main [data-testid="alert-header"] *, #main a')]
        .filter((e) => !e.children.length && (e.textContent ?? '').trim())
        .filter((e) => {
          const o = e.getBoundingClientRect();
          return (
            r.left < o.right && r.right > o.left && r.top < o.bottom - 1 && r.bottom > o.top + 1
          );
        })
        .map((e) => e.textContent);
    });
    expect(hit).toEqual([]);
  }
});
