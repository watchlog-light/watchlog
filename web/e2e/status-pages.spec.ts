// SPDX-License-Identifier: AGPL-3.0-only
// The public status page's services (1.15.1, ADR-291) in a real browser at 1440 and 390 px:
// every row of the list is one link to the service's own page (chevron, focus ring, the usual
// response time), and that page shows the state in a sentence, its uptime figures, the
// response-time chart drawn by the server (ranges as plain links, the line broken where there
// was no answer, a narrower chart with readable labels on a phone), the 90 days and its own
// outages. The page has no script at all; no cookie is set; the CSP and cache headers are the
// list's; nothing about the monitor beyond its public name, state, times and milliseconds; a
// wrong id is the made-up slug's 404. "Show response times" off removes every millisecond
// from the list, the service page and the JSON. Reached by keyboard only.
//
// Against a running Cloud backend with Uptime on and a status host, and its dashboard. The
// spec signs up its own account, so each run is fresh: two monitors, one 40 days old with two
// past outages, one an hour old, their checks sent through the prober's own ingest route with
// the times they would have had (nothing waits), and the page built from them:
//   WATCHLOG_E2E_URL=http://localhost:4198 WATCHLOG_E2E_API_URL=http://127.0.0.1:4190 \
//   WATCHLOG_E2E_STATUS_URL=http://status.localhost:4190 WATCHLOG_E2E_PROBER_TOKEN=… \
//   WATCHLOG_E2E_MAILPIT_URL=http://127.0.0.1:8025 WATCHLOG_E2E_DATABASE_URL=<owner's URL> \
//     pnpm exec playwright test e2e/status-pages.spec.ts
// The backend runs with WATCHLOG_EDITION=cloud, WATCHLOG_UPTIME=on, WATCHLOG_PROBER_TOKEN, the
// Turnstile test keys and WATCHLOG_STATUS_URL; sign-up public (cloud_settings signup_mode).
// The database URL (psql) only moves the older monitor's creation 40 days back.
// WATCHLOG_E2E_SHOT_DIR saves the list and both service pages at both widths.
import { execFileSync } from 'node:child_process';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';

const API = process.env.WATCHLOG_E2E_API_URL ?? 'http://127.0.0.1:4190';
const STATUS = (process.env.WATCHLOG_E2E_STATUS_URL ?? '').replace(/\/+$/, '');
const PROBER_TOKEN = process.env.WATCHLOG_E2E_PROBER_TOKEN ?? '';
const MAILPIT = process.env.WATCHLOG_E2E_MAILPIT_URL ?? 'http://127.0.0.1:8025';
const DATABASE_URL = process.env.WATCHLOG_E2E_DATABASE_URL ?? '';
const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const CACHE = 'public, max-age=30, stale-while-revalidate=60, stale-if-error=86400';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const RUN = Date.now().toString(36);
const EMAIL = `status-e2e-${RUN}@example.com`;
const PASSWORD = `e2e-${RUN}-Passw0rd!`;
const SLUG = `acme-${RUN}`;
// The monitors' own names and addresses: the public pages must never show them.
const SECRET = {
  oldName: 'shop-prod-https',
  oldTarget: 'https://example.com/checkout',
  newName: 'search-api internal',
  newTarget: 'https://example.org/search',
};

interface Seeded {
  checkoutId: string;
  searchId: string;
  checkout: string;
  search: string;
  outages: { from: number; to: number }[];
  searchCreated: number;
}
let seeded: Seeded;

test.skip(!STATUS || !PROBER_TOKEN || !DATABASE_URL, 'needs a Cloud backend with a status host');
test.describe.configure({ mode: 'serial' });

/** A small, fixed random: the same response times on every run. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function psql(sql: string) {
  execFileSync('psql', [DATABASE_URL, '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], {
    stdio: 'pipe',
  });
}

async function verificationToken(email: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const list = (await r.json()) as { messages?: { ID: string }[] };
    const id = list.messages?.[0]?.ID;
    if (id) {
      const m = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
        Text: string;
      };
      const token = m.Text.match(/\/verify-email\/([A-Za-z0-9_-]+)/)?.[1];
      if (token) return token;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no verification email for ${email}`);
}

async function createMonitor(api: APIRequestContext, name: string, target: string) {
  const r = await api.post('/api/v1/uptime/monitors', {
    data: { name, kind: 'http', target, intervalS: 300, checker: { kind: 'cloud' } },
  });
  expect(r.status(), await r.text()).toBe(201);
  const body = (await r.json()) as { id?: string; monitor?: { id: string } };
  return (body.monitor?.id ?? body.id)!;
}

/** Checks every 5 minutes from `from` to now, as the prober would have sent them. */
function checks(
  id: string,
  from: number,
  now: number,
  base: number,
  down: { from: number; to: number }[],
) {
  const rnd = random(from % 9973);
  const out: Record<string, unknown>[] = [];
  for (let at = from; at < now - 30_000; at += 5 * MIN) {
    if (down.some((d) => at >= d.from && at < d.to)) {
      out.push({ id, at_ms: at, ok: false, error_kind: 'timeout', error: 'timed out after 10 s' });
      continue;
    }
    const hour = new Date(at).getUTCHours();
    const ms = base + base * 0.2 * Math.sin((hour / 24) * 2 * Math.PI) + (rnd() - 0.5) * base * 0.3;
    const spike = rnd() < 0.01 ? base * 1.5 : 0;
    out.push({ id, at_ms: at, ok: true, status: 200, total_ms: Math.round(ms + spike) });
  }
  return out;
}

async function ingest(api: APIRequestContext, results: Record<string, unknown>[]) {
  for (let i = 0; i < results.length; i += 1000) {
    const r = await api.post(`${API}/ingest/v1/uptime/results`, {
      headers: { authorization: `Bearer ${PROBER_TOKEN}` },
      data: { network_ok: true, results: results.slice(i, i + 1000) },
    });
    expect(r.status(), await r.text()).toBe(200);
    expect(((await r.json()) as { dropped: number }).dropped).toBe(0);
  }
}

async function signIn(api: APIRequestContext) {
  const r = await api.post(`${API}/api/v1/auth/login`, {
    data: { email: EMAIL, password: PASSWORD },
  });
  expect(r.status(), await r.text()).toBe(200);
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(5 * 60_000);
  const api = await playwright.request.newContext({ baseURL: API });
  const signup = await api.post('/api/v1/auth/signup', {
    data: {
      email: EMAIL,
      password: PASSWORD,
      name: 'Status e2e',
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
    },
  });
  expect(signup.status(), await signup.text()).toBe(201);
  const token = await verificationToken(EMAIL);
  expect((await api.post('/api/v1/auth/verify-email', { data: { token } })).status()).toBe(200);
  await signIn(api);

  const now = Date.now();
  const checkoutId = await createMonitor(api, SECRET.oldName, SECRET.oldTarget);
  const searchId = await createMonitor(api, SECRET.newName, SECRET.newTarget);
  // 40 days of history for the first; the second was added an hour ago.
  // On a 5-minute boundary, so its checks fall on round times (the outages' times below).
  const checkoutCreated = Math.floor((now - 40 * DAY) / (5 * MIN)) * 5 * MIN;
  const searchCreated = now - HOUR;
  psql(
    `UPDATE uptime_monitors SET created_at = to_timestamp(${checkoutCreated / 1000}) WHERE id = '${checkoutId}';` +
      `UPDATE uptime_monitors SET created_at = to_timestamp(${searchCreated / 1000}) WHERE id = '${searchId}';`,
  );
  // Two outages: 45 minutes three days ago, 15 minutes twelve days ago, from the first check
  // without an answer to the first with one.
  const at = (daysAgo: number, h: number, m: number) => {
    const d = new Date(now - daysAgo * DAY);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m);
  };
  const outages = [
    { from: at(12, 2, 40), to: at(12, 2, 55) },
    { from: at(3, 13, 5), to: at(3, 13, 50) },
  ];
  await ingest(api, checks(checkoutId, checkoutCreated + 5 * MIN, now, 180, outages));
  await ingest(api, checks(searchId, searchCreated + 30_000, now, 90, []));
  // The store makes new series searchable within seconds: wait until the dashboard reads both,
  // so the page's first build (kept 30 s) has their times.
  for (const id of [checkoutId, searchId]) {
    await expect
      .poll(
        async () => {
          const r = await api.get(`/api/v1/uptime/monitors/${id}/checks?minutes=60`);
          const body = (await r.json()) as { points?: (number | null)[][] };
          return (body.points ?? []).some((p) => typeof p[1] === 'number');
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  }

  const put = await api.put('/api/v1/uptime/status-page', {
    data: {
      slug: SLUG,
      name: 'Acme Shop',
      enabled: true,
      noindex: true,
      watchlogLine: true,
      showResponseTimes: true,
      monitors: [
        { id: checkoutId, publicName: 'Checkout' },
        { id: searchId, publicName: 'Search' },
      ],
    },
  });
  expect(put.status(), await put.text()).toBe(200);
  const page = (await put.json()) as {
    page: { monitors: { id: string; publicId: string }[] };
  };
  const pub = new Map(page.page.monitors.map((m) => [m.id, m.publicId]));
  seeded = {
    checkoutId,
    searchId,
    checkout: pub.get(checkoutId)!,
    search: pub.get(searchId)!,
    outages,
    searchCreated,
  };
  await api.dispose();
});

/** A visitor's page: no cookies, every Set-Cookie and CSP report kept. */
async function visitor(browser: import('@playwright/test').Browser, width: number) {
  const ctx = await browser.newContext({
    ...(width >= 1024 ? { viewport: { width, height: 900 } } : viewportFor(width)),
  });
  const page = await ctx.newPage();
  const seen = { cookies: [] as string[], csp: [] as string[], errors: [] as string[] };
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) seen.csp.push(m.text());
    else if (m.type() === 'error') seen.errors.push(m.text());
  });
  page.on('pageerror', (e) => seen.errors.push(String(e)));
  page.on('response', async (r) => {
    for (const h of await r.headersArray()) {
      if (h.name.toLowerCase() === 'set-cookie') seen.cookies.push(new URL(r.url()).pathname);
    }
  });
  return { ctx, page, seen };
}

/**
 * A day bar's box (ADR-303), once it shows: its three lines, and whether it is wholly on the
 * screen (never cut off by its card or the page's edge).
 */
async function dayTip(page: Page, bar: import('@playwright/test').Locator) {
  const tip = bar.locator('.tip');
  await expect(tip).toBeVisible();
  const box = (await tip.boundingBox())!;
  const vw = page.viewportSize()!.width;
  // Nothing covers it: its corners and middle are the box itself. It ignores the pointer (it
  // never takes the row's click), which elementFromPoint honours: it takes it for this look.
  const onTop = await tip.evaluate((el) => {
    const h = el as HTMLElement;
    h.style.pointerEvents = 'auto';
    const r = el.getBoundingClientRect();
    const points = [
      [r.left + 4, r.top + 4],
      [r.right - 4, r.top + 4],
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 4, r.bottom - 4],
      [r.right - 4, r.bottom - 4],
    ];
    const ok = points.every(([x, y]) => {
      const hit = document.elementFromPoint(x!, y!);
      return !!hit && (hit === el || el.contains(hit));
    });
    h.style.pointerEvents = '';
    return ok;
  });
  return {
    date: (await tip.locator('.tip-date').textContent())!,
    what: (await tip.locator('.tip-what').textContent())!,
    more: (await tip.locator('.tip-more').count())
      ? await tip.locator('.tip-more').textContent()
      : null,
    inside: box.x >= 0 && box.x + box.width <= vw && box.y >= 0,
    onTop,
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Nothing of the monitor beyond its public name, state, times and milliseconds. */
function expectNoSecrets(text: string, where: string) {
  for (const s of Object.values(SECRET)) expect(text, `${where}: ${s}`).not.toContain(s);
  expect(text, `${where}: the hosts`).not.toMatch(/example\.(com|org)/);
  expect(text, `${where}: a database id`).not.toMatch(UUID);
  expect(text, `${where}: causes and errors`).not.toMatch(/timed out|timeout|error_kind|cause/i);
  expect(text, `${where}: status codes`).not.toMatch(/\bstatus(Code)?["\s:]+2\d\d\b/i);
  expect(text, `${where}: the checker`).not.toMatch(/prober|collector|agent|WatchLog Cloud\b/i);
}

/** The rendered size of a visible chart's axis labels, in CSS pixels. */
async function chartLabelPx(page: Page) {
  return page.evaluate(() => {
    const svg = [...document.querySelectorAll<SVGSVGElement>('svg.chart')].find(
      (s) => s.getBoundingClientRect().width > 0,
    )!;
    const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    // The axis and band labels (sized by attribute), then the columns' boxes (ADR-292, sized by
    // the stylesheet, hidden until pointed at): both stay readable.
    const axis = [...svg.querySelectorAll(':scope > text')];
    const sizes = [
      ...axis.map((t) => Number(t.getAttribute('font-size')) * scale),
      ...[...svg.querySelectorAll('.tip text')].map(
        (t) => parseFloat(getComputedStyle(t).fontSize) * scale,
      ),
    ];
    return {
      chart: svg.getAttribute('class'),
      min: Math.min(...sizes),
      labels: axis.length,
      described: (svg.getAttribute('aria-label') ?? '').length,
    };
  });
}

/** The line's points never fall inside a no-answer band, and no piece crosses one. */
async function lineCrossesBand(page: Page) {
  return page.evaluate(() => {
    const svg = [...document.querySelectorAll<SVGSVGElement>('svg.chart')].find(
      (s) => s.getBoundingClientRect().width > 0,
    )!;
    const bands = [...svg.querySelectorAll('rect.band')].map((r) => {
      const x = Number(r.getAttribute('x'));
      return [x, x + Number(r.getAttribute('width'))] as const;
    });
    const pieces = [...svg.querySelectorAll('path.line')].map((p) =>
      (p.getAttribute('d') ?? '')
        .slice(1)
        .split(' L')
        .map((pt) => Number(pt.split(',')[0])),
    );
    let crossing = 0;
    for (const xs of pieces) {
      for (let i = 1; i < xs.length; i++) {
        for (const [a, b] of bands) if (xs[i - 1]! < b && xs[i]! > a) crossing++;
      }
    }
    return { bands: bands.length, pieces: pieces.length, crossing };
  });
}

for (const width of [1440, 390] as const) {
  test(`the list links each service, with its usual response time, at ${width} px`, async ({
    browser,
  }) => {
    const { ctx, page, seen } = await visitor(browser, width);
    const res = (await page.goto(`${STATUS}/${SLUG}`))!;
    expect(res.status()).toBe(200);
    expect(res.headers()['content-security-policy']).toBe(CSP);
    expect(res.headers()['cache-control']).toBe(CACHE);
    const rows = page.locator('a.svc-link');
    await expect(rows).toHaveCount(2);
    expect(await rows.nth(0).getAttribute('href')).toBe(`/${SLUG}/${seeded.checkout}`);
    expect(await rows.nth(1).getAttribute('href')).toBe(`/${SLUG}/${seeded.search}`);
    expect(seeded.checkout).toMatch(/^[a-z0-9]{8}$/);
    for (const i of [0, 1]) {
      await expect(rows.nth(i).locator('.svc-ms')).toHaveText(/^\d+ ms$/);
      await expect(rows.nth(i).locator('svg.chev')).toBeVisible();
    }
    // The whole row is the link: its box holds the name, the figures and the bars.
    const box = (await rows.nth(0).boundingBox())!;
    const bars = (await rows.nth(0).locator('ol.bars').boundingBox())!;
    expect(bars.y + bars.height).toBeLessThanOrEqual(box.y + box.height + 1);
    const html = await res.text();
    expectNoSecrets(html, 'list HTML');
    const problems = await layoutProblems(page);
    expect(problems, report('status list', width, problems)).toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-list-${width}.png`, fullPage: true });

    // Each bar has its box (ADR-303): pointing at one shows it, above everything and on the
    // screen; it never takes the row's click. A tap on a phone follows the row's link.
    const listBars = rows.nth(0).locator('ol.bars li');
    await expect(listBars).toHaveCount(90);
    expect(await listBars.nth(89).getAttribute('tabindex')).toBeNull();
    if (width >= 1024) {
      for (const i of [0, 45, 89]) {
        await listBars.nth(i).hover();
        const t = await dayTip(page, listBars.nth(i));
        expect(t.inside, `bar ${i}'s box on the screen`).toBe(true);
        expect(t.onTop, `bar ${i}'s box on top`).toBe(true);
      }
      const amber = rows.nth(0).locator('ol.bars li.some');
      await expect(amber).toHaveCount(2);
      await amber.nth(1).hover();
      const t = await dayTip(page, amber.nth(1));
      expect([t.what, t.more]).toEqual([
        'Down for 45 minutes',
        'in 1 stretch · answered 96.8% of the day',
      ]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-list-tip-amber-${width}.png` });
      await listBars.nth(89).click();
    } else {
      await listBars.nth(89).tap();
    }
    await expect(page).toHaveURL(new RegExp(`/${SLUG}/${seeded.checkout}$`));
    await page.goBack();

    // The JSON: the per-service fields added, the old ones kept, nothing private.
    const json = await page.evaluate(async (u) => {
      const r = await fetch(u);
      return { status: r.status, body: await r.text() };
    }, `${STATUS}/${SLUG}/status.json`);
    expect(json.status).toBe(200);
    expectNoSecrets(json.body, 'status.json');
    const j = JSON.parse(json.body) as {
      overall: unknown;
      monitors: Record<string, unknown>[];
    };
    expect(j.overall).toBeTruthy();
    expect(j.monitors.map((m) => m.id)).toEqual([seeded.checkout, seeded.search]);
    for (const m of j.monitors) {
      for (const k of ['name', 'state', 'since', 'uptime90d', 'days', 'checkedEveryS'])
        expect(m).toHaveProperty(k);
      expect(typeof m.responseMs).toBe('number');
    }

    expect(await ctx.cookies()).toEqual([]);
    expect(seen.cookies).toEqual([]);
    expect(seen.csp).toEqual([]);
    await ctx.close();
  });

  test(`a service that had outages: its page, ranges and chart, at ${width} px`, async ({
    browser,
  }) => {
    const { ctx, page, seen } = await visitor(browser, width);
    const res = (await page.goto(`${STATUS}/${SLUG}/${seeded.checkout}?range=7d`))!;
    expect(res.status()).toBe(200);
    expect(res.headers()['content-security-policy']).toBe(CSP);
    expect(res.headers()['cache-control']).toBe(CACHE);
    const html = await res.text();
    // No script at all on the service page.
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expectNoSecrets(html, 'service HTML');
    await expect(page.locator('h1#state')).toHaveText('Checkout is working');
    await expect(page.locator('.svc-top')).toContainText('Checked every 5 minutes');
    await expect(page.locator('.svc-top')).toContainText(/No outage for \d+ (days?|hours?)/);
    for (const label of ['Last 24 hours', 'Last 7 days', 'Last 30 days', 'Last 90 days'])
      await expect(page.locator('.svc-top')).toContainText(label);
    await expect(page.locator('a.back')).toHaveAttribute('href', `/${SLUG}`);
    // The ranges are plain links; the one shown is marked.
    const ranges = page.locator('nav.ranges a');
    await expect(ranges).toHaveText(['24 hours', '7 days', '30 days']);
    await expect(page.locator('nav.ranges a[aria-current="page"]')).toHaveText('7 days');
    for (const label of ['Usually', 'Fastest', 'Slowest'])
      await expect(page.locator('#response').locator('..').locator('..')).toContainText(label);
    // Three days ago it got no answer for 45 minutes: a red band, and the line stops there.
    const crossing = await lineCrossesBand(page);
    expect(crossing.bands).toBeGreaterThanOrEqual(1);
    expect(crossing.pieces).toBeGreaterThanOrEqual(2);
    expect(crossing.crossing).toBe(0);
    const visibleChart = page.locator('svg.chart:visible');
    await expect(visibleChart).toHaveCount(1);
    await expect(visibleChart).toContainText('No answer');
    // A description for screen readers, and labels that stay readable on a phone.
    const labels = await chartLabelPx(page);
    expect(labels.described).toBeGreaterThan(40);
    expect(labels.chart).toBe(width < 480 ? 'chart chart-narrow' : 'chart chart-wide');
    expect(labels.min).toBeGreaterThanOrEqual(11);
    // The 90 days, each bar with its date and state.
    const days = page.locator('ol.bars-big li');
    await expect(days).toHaveCount(90);
    // The last bar ends now: today's date (UTC), as the "Today" under it says.
    const today = new Date().toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    // Each bar's box (ADR-303): no title; pointed at, or tapped on a phone, it shows the date,
    // what happened and its figures, turned inwards near the ends, always on the screen.
    expect(await days.nth(89).getAttribute('title')).toBeNull();
    expect(await days.nth(89).getAttribute('tabindex')).toBe('-1');
    const show = async (i: number) => {
      if (width >= 1024) await days.nth(i).hover();
      else await days.nth(i).tap();
      return dayTip(page, days.nth(i));
    };
    const last = await show(89);
    expect([last.date, last.what, last.more]).toEqual([
      `${today} · so far`,
      'No downtime',
      'Answered 100% of the day so far',
    ]);
    expect(last.inside && last.onTop).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-service-tip-today-${width}.png` });
    const first = await show(0);
    expect([first.what, first.more]).toEqual(['Not monitored yet', null]);
    expect(first.inside && first.onTop).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-service-tip-none-${width}.png` });
    const amberIndex = await days.evaluateAll((els) =>
      els.findIndex((e) => e.classList.contains('some')),
    );
    const amber = await show(amberIndex);
    expect([amber.what, amber.more]).toEqual([
      'Down for 15 minutes',
      'in 1 stretch · answered 98.9% of the day',
    ]);
    expect(amber.inside && amber.onTop).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-service-tip-amber-${width}.png` });
    const green = await show(amberIndex + 1);
    expect([green.what, green.more]).toEqual(['No downtime', 'Answered 100% of the day']);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-service-tip-green-${width}.png` });
    // This service's outages, times only.
    const outages = page.locator('ul.outages li');
    await expect(outages).toHaveCount(2);
    await expect(outages.nth(0)).toContainText('Down for 45 minutes, from 13:05 to 13:50 UTC.');
    await expect(outages.nth(1)).toContainText('Down for 15 minutes, from 02:40 to 02:55 UTC.');
    const problems = await layoutProblems(page);
    expect(problems, report('service page 7d', width, problems)).toEqual([]);
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/status-service-${width}.png`, fullPage: true });

    // 30 days: the same page, from the store's steps.
    const month = (await page.goto(`${STATUS}/${SLUG}/${seeded.checkout}?range=30d`))!;
    expect(month.status()).toBe(200);
    await expect(page.locator('nav.ranges a[aria-current="page"]')).toHaveText('30 days');
    expect((await lineCrossesBand(page)).crossing).toBe(0);
    // An unknown range is the default one, not an error.
    const odd = (await page.goto(`${STATUS}/${SLUG}/${seeded.checkout}?range=1y`))!;
    expect(odd.status()).toBe(200);
    await expect(page.locator('nav.ranges a[aria-current="page"]')).toHaveText('24 hours');

    expect(await ctx.cookies()).toEqual([]);
    expect(seen.cookies).toEqual([]);
    expect(seen.csp).toEqual([]);
    await ctx.close();
  });

  test(`a service added an hour ago starts where it starts, at ${width} px`, async ({
    browser,
  }) => {
    const { ctx, page, seen } = await visitor(browser, width);
    const res = (await page.goto(`${STATUS}/${SLUG}/${seeded.search}`))!;
    expect(res.status()).toBe(200);
    expectNoSecrets(await res.text(), 'new service HTML');
    await expect(page.locator('h1#state')).toHaveText('Search is working');
    await expect(page.locator('.svc-top')).toContainText('No outage since checks began');
    // No red and no line before it existed.
    const c = await lineCrossesBand(page);
    expect(c.bands).toBe(0);
    await expect(page.locator('svg.chart:visible')).not.toContainText('No answer');
    await expect(page.locator('.chart-note')).toContainText('Since it was added');
    const days = page.locator('ol.bars-big li');
    // Before it began, every day is "not monitored yet"; its one day is green (ADR-303).
    expect(
      await days.evaluateAll((li) => li.slice(0, 89).every((l) => l.classList.contains('none'))),
    ).toBe(true);
    expect(await days.nth(89).getAttribute('class')).toMatch(/^clean /);
    await expect(page.locator('p.empty').last()).toHaveText('No outages in the last 90 days.');
    const problems = await layoutProblems(page);
    expect(problems, report('new service page', width, problems)).toEqual([]);
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/status-service-new-${width}.png`, fullPage: true });
    expect(await ctx.cookies()).toEqual([]);
    expect(seen.cookies).toEqual([]);
    expect(seen.csp).toEqual([]);
    await ctx.close();
  });
}

test('one chart shows at every width, its labels never under 11 px', async ({ browser }) => {
  const seen: string[] = [];
  for (const width of [
    320, 360, 390, 412, 459, 460, 480, 560, 626, 627, 700, 768, 829, 830, 1024, 1440,
  ]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${STATUS}/${SLUG}/${seeded.checkout}?range=7d`);
    await expect(page.locator('svg.chart:visible')).toHaveCount(1);
    const l = await chartLabelPx(page);
    seen.push(`${width}: ${l.chart} ${l.min.toFixed(1)} px`);
    expect(l.min, `${width} px: ${l.chart}`).toBeGreaterThanOrEqual(11);
    // Nothing wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await ctx.close();
  }
  test.info().annotations.push({ type: 'label sizes', description: seen.join('; ') });
});

test('a wrong service id answers the made-up slug’s 404', async ({ browser }) => {
  const { ctx, page } = await visitor(browser, 1440);
  const made = (await page.goto(`${STATUS}/no-such-page-${RUN}`))!;
  expect(made.status()).toBe(404);
  const madeBody = await made.text();
  for (const path of [
    `/${SLUG}/zzzz9999`,
    `/${SLUG}/${seeded.checkoutId}`,
    `/${SLUG}/${seeded.checkout.toUpperCase()}`,
    `/${SLUG}/${seeded.checkout}/x`,
  ]) {
    const r = (await page.goto(`${STATUS}${path}`))!;
    expect(r.status(), path).toBe(404);
    expect(await r.text(), path).toBe(madeBody);
    expect(r.headers()['cache-control'], path).toBe(made.headers()['cache-control']);
    expect(r.headers()['content-type'], path).toBe(made.headers()['content-type']);
  }
  expect(made.headers()['cache-control']).toBe('no-store');
  expect(await ctx.cookies()).toEqual([]);
  await ctx.close();
});

test('keyboard only: Tab reaches each row, its focus ring shows, Enter opens it', async ({
  browser,
}) => {
  const { ctx, page } = await visitor(browser, 1440);
  await page.goto(`${STATUS}/${SLUG}`);
  const focused = () =>
    page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      const s = a ? getComputedStyle(a) : null;
      return {
        href: a?.getAttribute('href') ?? null,
        outline: s ? `${s.outlineStyle} ${s.outlineWidth}` : '',
      };
    });
  let f = await focused();
  for (let i = 0; i < 5 && f.href !== `/${SLUG}/${seeded.checkout}`; i++) {
    await page.keyboard.press('Tab');
    f = await focused();
  }
  expect(f.href).toBe(`/${SLUG}/${seeded.checkout}`);
  expect(f.outline).toMatch(/^solid [2-9]/);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-list-focus-1440.png` });
  await page.keyboard.press('Tab');
  expect((await focused()).href).toBe(`/${SLUG}/${seeded.search}`);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/${SLUG}/${seeded.checkout}`);
  // On the service page: the back link first, then the ranges.
  await page.keyboard.press('Tab');
  f = await focused();
  expect(f.href).toBe(`/${SLUG}`);
  expect(f.outline).toMatch(/^solid [2-9]/);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect((await focused()).href).toBe(`/${SLUG}/${seeded.checkout}?range=7d`);
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/${SLUG}/${seeded.checkout}?range=7d`);
  await expect(page.locator('nav.ranges a[aria-current="page"]')).toHaveText('7 days');
  await ctx.close();
});

test('“Show response times” off: no milliseconds on the list, the page or the JSON', async ({
  browser,
}) => {
  // The setting, as an Owner turns it off in the dashboard.
  const owner = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const dash = await owner.newPage();
  const login = await dash.request.post('/api/v1/auth/login', {
    data: { email: EMAIL, password: PASSWORD },
  });
  expect(login.status()).toBe(200);
  await dash.goto('/uptime/status-page');
  const toggle = dash.locator('[data-testid="status-page-response-times"] input');
  await expect(toggle).toBeChecked();
  await dash.locator('[data-testid="status-page-response-times"]').click();
  await expect(toggle).not.toBeChecked();
  await dash.locator('[data-testid="status-page-save"]').click();
  await expect(dash.getByText('Status page saved')).toBeVisible();
  if (SHOTS) await dash.screenshot({ path: `${SHOTS}/status-settings-1440.png`, fullPage: true });
  await owner.close();

  const { ctx, page } = await visitor(browser, 1440);
  const list = (await page.goto(`${STATUS}/${SLUG}`))!;
  const html = await list.text();
  expect(html).not.toMatch(/\d+ ms\b/);
  await expect(page.locator('.svc-ms')).toHaveCount(0);
  await expect(page.locator('a.svc-link')).toHaveCount(2);
  const svc = (await page.goto(`${STATUS}/${SLUG}/${seeded.checkout}`))!;
  const svcHtml = await svc.text();
  expect(svcHtml).not.toContain('Response time');
  expect(svcHtml).not.toMatch(/<svg class="chart/);
  expect(svcHtml).not.toMatch(/\d+ ms\b/);
  await expect(page.locator('h1#state')).toHaveText('Checkout is working');
  const json = await page.evaluate(
    (u) => fetch(u).then((r) => r.text()),
    `${STATUS}/${SLUG}/status.json`,
  );
  expect(json).not.toMatch(/responseMs|usualMs|fastestMs|slowestMs/);
  await ctx.close();
});
