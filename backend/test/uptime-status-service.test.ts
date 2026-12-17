// SPDX-License-Identifier: AGPL-3.0-only
// A service's own page on the status host (ADR-291): every row of the list is a link to it,
// at `/<slug>/<id>` (`/<id>` on the root page), where the id is a short public one. Its
// response chart is SVG drawn on the server from VictoriaMetrics, the line stopping at each
// outage; no script, the same policy, cache and headers as the list; nothing the monitor
// carries. A wrong id is the made-up slug's 404, another org's id never opens, the root's ids
// and the slugs never collide, "Show response times" off leaves no millisecond anywhere, and
// a paused monitor isn't on the page (S3-4).
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { newId } from '../src/lib/ids.js';
import type { VictoriaQueryClient } from '../src/lib/victoria.js';
import { newServiceId, SERVICE_ID_RE } from '../src/modules/uptime/status-page.js';
import { STATUS_CACHE, STATUS_CSP } from '../src/modules/uptime/status-public.js';
import {
  buildService,
  type PageRow,
  type SnapshotDeps,
} from '../src/modules/uptime/status-snapshot.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  createUserSession,
  type TestContext,
} from './helpers.js';

const STATUS_URL = 'https://status.watchlog.test';
const SH = 'status.watchlog.test';
const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  ingestUrl: 'https://ingest.watchlog.example',
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: { enabled: true, deny: [], statusUrl: STATUS_URL },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

const onStatus = (c: TestContext, url: string) =>
  c.app.inject({ method: 'GET', url, headers: { host: SH } });

/** Samples straight into VictoriaMetrics, as the engine writes them (cluster_id: the org). */
async function vmImport(lines: string[]) {
  for (let i = 0; i < lines.length; i += 5000) {
    const r = await fetch(`${TEST_VM_URL}/api/v1/import/prometheus`, {
      method: 'POST',
      body: lines.slice(i, i + 5000).join('\n'),
    });
    expect(r.ok).toBe(true);
  }
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

function samples(
  orgId: string,
  monitorId: string,
  from: number,
  to: number,
  ms: (t: number) => number,
  down: [number, number][] = [],
): string[] {
  const out: string[] = [];
  const l = `{monitor_id="${monitorId}",cluster_id="${orgId}"}`;
  for (let t = from; t <= to; t += MIN) {
    const failed = down.some(([a, b]) => t >= a && t < b);
    out.push(`watchlog_uptime_up${l} ${failed ? 0 : 1} ${t}`);
    if (!failed) out.push(`watchlog_uptime_response_no_dns_ms${l} ${ms(t)} ${t}`);
  }
  return out;
}

/** Things a public page must never show, per org. */
const secretsOf = (label: string) => [
  `secret-${label}.example.org`,
  `SECRET_TOKEN_${label}`,
  `private-${label}`,
  `SECRET_ERROR_${label}`,
  `hidden-${label}`,
];

/**
 * An org with a page `acme-<label>`: Shop (up, an outage 3 hours ago, answers every minute
 * for a day), Checkout (an outage two days ago), Fresh (added an hour ago), Paused (on the
 * page, paused), and a monitor not on the page.
 */
async function seed(c: TestContext, label: string, opts: { orgId?: string; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  if (opts.orgId) {
    await c.db
      .insertInto('orgs')
      .values({ id: opts.orgId, name: `Acme ${label}`, slug: `org-${label}-${now}`, plan: 'free' })
      .execute();
  }
  const owner = await createUserSession(c.db, {
    role: 'owner',
    ...(opts.orgId ? { orgId: opts.orgId } : {}),
  });
  const { orgId } = owner;
  const call = (method: string, url: string, payload?: object) =>
    c.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      cookies: { wl_session: owner.cookie },
      ...(payload ? { payload } : {}),
    });
  const monitor = async (name: string, extra: Record<string, unknown> = {}) => {
    const id = newId();
    await c.db
      .insertInto('uptime_monitors')
      .values({
        id,
        org_id: orgId,
        name: `private-${label}-${name}`,
        kind: 'http',
        target: `https://secret-${label}.example.org/${name}?key=SECRET_TOKEN_${label}`,
        host: `secret-${label}.example.org`,
        interval_s: 60,
        checker: 'cloud',
        state: 'up',
        created_at: new Date(now - 100 * DAY),
        ...extra,
      } as never)
      .execute();
    return id;
  };
  const ids = {
    shop: await monitor('shop'),
    checkout: await monitor('checkout', { interval_s: 300 }),
    fresh: await monitor('fresh', { created_at: new Date(now - HOUR) }),
    paused: await monitor('paused', { paused_at: new Date(now - DAY), pause_reason: 'person' }),
    hidden: await monitor('hidden', { name: `hidden-${label}` }),
  };
  const shopDown: [number, number] = [now - 3 * HOUR - 15 * MIN, now - 3 * HOUR];
  const checkoutDown: [number, number] = [now - 2 * DAY, now - 2 * DAY + 7 * MIN];
  await c.db
    .insertInto('uptime_incidents')
    .values(
      (
        [
          [ids.shop, shopDown],
          [ids.checkout, checkoutDown],
          [ids.hidden, [now - DAY, now - DAY + 5 * MIN]],
        ] as [string, [number, number]][]
      ).map(([monitorId, [a, b]]) => ({
        id: newId(),
        org_id: orgId,
        monitor_id: monitorId,
        kind: 'down',
        started_at: new Date(a),
        ended_at: new Date(b),
        error_kind: 'http',
        error: `SECRET_ERROR_${label} HTTP 503`,
      })),
    )
    .execute();
  // Shop answers in about 180 ms, with one slow hour ten hours ago; Fresh in 150 ms.
  await vmImport([
    ...samples(
      orgId,
      ids.shop,
      now - 26 * HOUR,
      now - 2 * MIN,
      (t) => (Math.abs(t - (now - 10 * HOUR)) < 30 * MIN ? 640 : 170 + (t % 7) * 3),
      [shopDown],
    ),
    ...samples(orgId, ids.checkout, now - 26 * HOUR, now - 2 * MIN, () => 300),
    ...samples(orgId, ids.fresh, now - HOUR + MIN, now - 2 * MIN, () => 150),
  ]);
  const put = await call('PUT', '/uptime/status-page', {
    slug: `acme-${label}`,
    name: `Acme ${label}`,
    enabled: true,
    noindex: false,
    watchlogLine: true,
    monitors: [
      { id: ids.shop, publicName: `Shop ${label}` },
      { id: ids.checkout, publicName: `Checkout ${label}` },
      { id: ids.fresh, publicName: `Fresh ${label}` },
      { id: ids.paused, publicName: `Paused ${label}` },
    ],
  });
  expect(put.statusCode, put.body).toBe(200);
  const shown = put.json().page.monitors as { id: string; publicId: string }[];
  const pub = Object.fromEntries(
    Object.entries(ids).map(([k, id]) => [k, shown.find((m) => m.id === id)?.publicId ?? '']),
  ) as Record<keyof typeof ids, string>;
  return { orgId, call, ids, pub, shopDown, checkoutDown, owner };
}

function expectStatusHeaders(r: { headers: Record<string, unknown> }) {
  expect(r.headers['content-security-policy']).toBe(STATUS_CSP);
  expect(r.headers['x-content-type-options']).toBe('nosniff');
  expect(r.headers['cache-control']).toBe(STATUS_CACHE);
  expect(r.headers['set-cookie']).toBeUndefined();
}

/** The wide drawing's bands and line points, in its own units. */
function wideChart(html: string) {
  const svg = html.match(/<svg class="chart chart-wide"[\s\S]*?<\/svg>/)![0];
  const bands = [
    ...svg.matchAll(/<rect class="band" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g),
  ].map((m) => [Number(m[1]), Number(m[1]) + Number(m[2])] as const);
  const lines = [...svg.matchAll(/<path class="line" d="M([^"]+)"/g)].map((m) =>
    m[1]!.split(' L').map((p) => p.split(',').map(Number) as [number, number]),
  );
  return { svg, bands, lines };
}

describe("a service's page on the status host (ADR-291)", () => {
  it('links every row of the list to its page, which shows its state, uptime, chart and outages and nothing else', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seed(ctx, 'sva');
    const list = await onStatus(ctx, '/acme-sva');
    expect(list.statusCode, list.body).toBe(200);
    // One link per shown service, in order; the paused one isn't on the page.
    const links = [...list.body.matchAll(/<a class="svc-link" href="\/acme-sva\/([a-z0-9]{8})"/g)];
    expect(links.map((m) => m[1])).toEqual([a.pub.shop, a.pub.checkout, a.pub.fresh]);
    expect(list.body).not.toContain('Paused sva');
    for (const id of Object.values(a.pub).filter(Boolean)) {
      expect(id).toMatch(SERVICE_ID_RE);
      expect(Object.values(a.ids)).not.toContain(id);
    }
    // The usual response time over 24 hours beside the uptime, on the list and in its JSON.
    expect(list.body).toMatch(
      /<span class="svc-uptime mono">[\d.]+%<\/span><span class="svc-ms mono">1\d\d ms<\/span>/,
    );
    expect(list.body).toContain('<svg class="chev"');
    const json = (await onStatus(ctx, '/acme-sva/status.json')).json();
    expect(json.monitors.map((m: { id: string }) => m.id)).toEqual([
      a.pub.shop,
      a.pub.checkout,
      a.pub.fresh,
    ]);
    const [shop, checkout, fresh] = json.monitors;
    expect(shop).toMatchObject({ checkedEveryS: 60, lastOutageEndedAt: a.shopDown[1] });
    expect(shop.responseMs).toBeGreaterThanOrEqual(170);
    expect(shop.responseMs).toBeLessThan(200);
    expect(shop.uptime24h).toBeCloseTo(1 - 15 / (24 * 60), 4);
    expect(checkout).toMatchObject({ checkedEveryS: 300, responseMs: 300, uptime24h: 1 });
    expect(fresh).toMatchObject({ responseMs: 150, lastOutageEndedAt: null });

    const page = await onStatus(ctx, `/acme-sva/${a.pub.shop}`);
    expect(page.statusCode, page.body).toBe(200);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expectStatusHeaders(page);
    const b = page.body;
    // No script at all, no inline style or handler.
    expect(b).not.toMatch(/<script|\sstyle=|<style|\son[a-z]+=|javascript:/i);
    expect(b).toContain('<h1 id="state">Shop sva is working</h1>');
    expect(b).toContain('No outage for 3 hours. Checked every minute.');
    expect(b).toContain('href="/acme-sva"><svg');
    expect(b).toContain('All services');
    for (const label of ['Last 24 hours', 'Last 7 days', 'Last 30 days', 'Last 90 days'])
      expect(b).toContain(label);
    // The ranges are plain links; 24 hours by default.
    expect(b).toContain(
      `<a href="/acme-sva/${a.pub.shop}?range=24h" aria-current="page">24 hours</a>`,
    );
    expect(b).toContain(`<a href="/acme-sva/${a.pub.shop}?range=7d">7 days</a>`);
    expect(b).toMatch(/Usually<\/p><p class="fig-value mono">1\d\d<span class="fig-unit"> ms/);
    expect(b).toMatch(/Slowest<\/p><p class="fig-value mono">6\d\d</);
    // The number leaves our lookup out, and says so (ADR-305).
    expect(b).toContain("Our checker's own DNS lookup isn't counted. Times in UTC.");
    // Four drawings of the chart, each described for a screen reader, the outage named.
    expect(
      b.match(/<svg class="chart chart-(wide|medium|small|narrow)" role="img" aria-label="/g),
    ).toHaveLength(4);
    const at = (ms: number) => new Date(ms).toISOString().slice(11, 16);
    expect(b).toContain(`No answer from ${at(a.shopDown[0])} to ${at(a.shopDown[1])} (UTC).`);
    // The line stops at the outage: no point inside its band, no segment across it.
    const { bands, lines } = wideChart(b);
    expect(bands).toHaveLength(1);
    const [x1, x2] = bands[0]!;
    for (const line of lines) {
      for (const [x] of line)
        expect(x <= x1 + 0.5 || x >= x2 - 0.5, `${x} in ${x1}..${x2}`).toBe(true);
      for (let i = 1; i < line.length; i++) {
        expect(line[i - 1]![0] < x1 && line[i]![0] > x2).toBe(false);
      }
    }
    expect(lines.length).toBeGreaterThanOrEqual(2);
    // Day by day: 90 larger bars, each with its box: the date and what happened (ADR-303).
    const bars = b.match(/<ol class="bars bars-big"[\s\S]*?<\/ol>/)![0];
    expect(
      bars.match(
        /<li class="(none|unchecked|clean|some|long) at\d{1,2}" tabindex="-1"><span class="tip"><span class="tip-date mono">[A-Z][a-z]{2} \d{1,2}( · so far)?<\/span><span class="tip-what[a-z -]*">[A-Za-z0-9 ]+<\/span>/g,
      ),
    ).toHaveLength(90);
    expect(bars).not.toContain('title=');
    // Its own outages only: Checkout's isn't here.
    expect(b).toContain('Down for 15 minutes');
    expect(b).not.toContain('Down for 7 minutes');
    expect(b).not.toContain('Checkout sva');
    for (const secret of [
      ...secretsOf('sva'),
      a.orgId,
      ...Object.values(a.ids),
      'keyword',
      'agent',
      'GET ',
      'HTTP 503',
    ]) {
      expect(b, secret).not.toContain(secret);
      expect(list.body, secret).not.toContain(secret);
    }

    // The other ranges; anything else is 24 hours.
    const week = await onStatus(ctx, `/acme-sva/${a.pub.shop}?range=7d`);
    expect(week.statusCode).toBe(200);
    expect(week.body).toContain('aria-current="page">7 days</a>');
    expect(week.body).toContain('Response time over the last 7 days');
    const month = await onStatus(ctx, `/acme-sva/${a.pub.shop}?range=30d`);
    expect(month.body).toContain('aria-current="page">30 days</a>');
    const odd = await onStatus(ctx, `/acme-sva/${a.pub.shop}?range=%3Cscript%3E`);
    expect(odd.statusCode).toBe(200);
    expect(odd.body).toContain('aria-current="page">24 hours</a>');
    expect(odd.body).not.toContain('<script');
    // An object's own names are no range either: each is the first range, as the status
    // host's cache (one copy for every unknown range) assumes.
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const r = await onStatus(ctx, `/acme-sva/${a.pub.shop}?range=${name}`);
      expect(r.statusCode, name).toBe(200);
      expect(r.body, name).toContain('aria-current="page">24 hours</a>');
      expect(r.body, name).toContain('Response time over the last 24 hours');
    }

    // A monitor newer than the range: the chart starts where it does, with no red at all.
    const f = await onStatus(ctx, `/acme-sva/${a.pub.fresh}?range=7d`);
    expect(f.statusCode).toBe(200);
    expect(f.body).toContain('No outage since checks began, 1 hour ago.');
    expect(f.body).toContain('Since it was added,');
    const fc = wideChart(f.body);
    expect(fc.bands).toEqual([]);
    expect(fc.svg).not.toContain('No answer');
    expect(fc.lines[0]![0]![0]).toBeLessThan(46 + 40);
  });

  it("answers a wrong id with the made-up slug's 404, and never opens another org's service", async () => {
    const rootId = newId();
    ctx = await createTestContext(
      { ...CLOUD, uptime: { ...CLOUD.uptime!, statusRootOrg: rootId } },
      { fetch: offline },
    );
    const a = await seed(ctx, 'swa', { orgId: rootId });
    const b = await seed(ctx, 'swb');
    const madeUp = await onStatus(ctx, '/no-such-page-swz');
    expect(madeUp.statusCode).toBe(404);
    for (const url of [
      `/acme-swa/${b.pub.shop}`,
      `/acme-swb/${a.pub.shop}`,
      '/acme-swa/abcd2345',
      `/acme-swa/${a.ids.shop}`,
      `/acme-swa/${a.pub.shop.toUpperCase()}`,
      `/acme-swa/${a.pub.shop}x`,
      `/acme-swa/${a.pub.paused}`,
      `/no-such-page-swz/${a.pub.shop}`,
      `/${b.pub.shop}`,
      '/abcd2345',
      `/acme-swa/${a.pub.shop}/status.json`,
    ]) {
      const r = await onStatus(ctx, url);
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).toBe(madeUp.body);
      for (const h of ['content-type', 'cache-control', 'content-security-policy']) {
        expect(r.headers[h], `${url} ${h}`).toBe(madeUp.headers[h]);
      }
    }
    // The root page's services are at /<id>, linked from the root's list, back to /.
    const root = await onStatus(ctx, '/');
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain(`<a class="svc-link" href="/${a.pub.shop}"`);
    const own = await onStatus(ctx, `/${a.pub.shop}`);
    expect(own.statusCode, own.body).toBe(200);
    expect(own.body).toContain('Shop swa is working');
    expect(own.body).toContain('<a class="back" href="/">');
    expect(own.body).toContain(`href="/${a.pub.shop}?range=7d"`);
    // At its slug too, linked from there.
    expect((await onStatus(ctx, '/acme-swa')).body).toContain(`href="/acme-swa/${a.pub.shop}"`);
    expect((await onStatus(ctx, `/acme-swa/${a.pub.shop}`)).statusCode).toBe(200);
    // Another org's page keeps its own services.
    expect((await onStatus(ctx, `/acme-swb/${b.pub.shop}`)).statusCode).toBe(200);
  });

  it('keeps the root page’s service ids and every slug apart, and ids across saves', async () => {
    const rootId = newId();
    ctx = await createTestContext(
      { ...CLOUD, uptime: { ...CLOUD.uptime!, statusRootOrg: rootId } },
      { fetch: offline },
    );
    const a = await seed(ctx, 'ska', { orgId: rootId });
    const b = await seed(ctx, 'skb');
    const body = {
      name: 'B',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [{ id: b.ids.shop, publicName: 'Shop' }],
    };
    // A slug that is one of the root's services is taken, said as any taken slug.
    const clash = await b.call('PUT', '/uptime/status-page', { ...body, slug: a.pub.shop });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().detail).toBe(`The address “${a.pub.shop}” is taken: choose another`);
    // A service keeps its id when the page is saved again, renamed and reordered.
    const again = await a.call('PUT', '/uptime/status-page', {
      slug: 'acme-ska',
      name: 'Acme',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [
        { id: a.ids.fresh, publicName: 'Fresh, renamed' },
        { id: a.ids.shop, publicName: 'Shop, renamed' },
      ],
    });
    expect(again.statusCode, again.body).toBe(200);
    const kept = again.json().page.monitors as { id: string; publicId: string }[];
    expect(kept.map((m) => m.publicId)).toEqual([a.pub.fresh, a.pub.shop]);
    // Checkout left the page: its old address is the plain 404.
    expect((await onStatus(ctx, `/acme-ska/${a.pub.checkout}`)).statusCode).toBe(404);
    // A fresh id is never a reserved word nor one in use.
    const queue = ['settings', 'watchlog', 'abcd2345', 'zz99yy88'].map((w) =>
      Uint8Array.from(w, (ch) => 'abcdefghijklmnopqrstuvwxyz0123456789'.indexOf(ch)),
    );
    const fake = () => queue.shift()!;
    expect(newServiceId(new Set(['abcd2345']), fake)).toBe('zz99yy88');
  });

  it('shows no response time anywhere when the page keeps them to itself', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seed(ctx, 'sra');
    const base = {
      slug: 'acme-sra',
      name: 'Acme sra',
      enabled: true,
      noindex: false,
      watchlogLine: true,
      monitors: [
        { id: a.ids.shop, publicName: 'Shop sra' },
        { id: a.ids.fresh, publicName: 'Fresh sra' },
      ],
    };
    expect((await a.call('GET', '/uptime/status-page')).json().page.showResponseTimes).toBe(true);
    const off = await a.call('PUT', '/uptime/status-page', { ...base, showResponseTimes: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json().page.showResponseTimes).toBe(false);
    // A save that doesn't name it (an older client) leaves it off.
    const older = await a.call('PUT', '/uptime/status-page', base);
    expect(older.json().page.showResponseTimes).toBe(false);
    const list = await onStatus(ctx, '/acme-sra');
    expect(list.body).not.toContain('svc-ms');
    expect(list.body).not.toMatch(/\d ms/);
    const json = await onStatus(ctx, '/acme-sra/status.json');
    expect(json.body).not.toContain('responseMs');
    expect(json.body).not.toMatch(/"(response|usual|fastest|slowest)/i);
    const page = await onStatus(ctx, `/acme-sra/${a.pub.shop}`);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Shop sra is working');
    expect(page.body).not.toContain('Response time');
    expect(page.body).not.toContain('<svg class="chart');
    expect(page.body).not.toMatch(/\d ms|\bms\b/);
    expect(page.body).not.toContain('range=');
  });

  it('builds a service page at most every 30 s, per range', async () => {
    let t = Date.now();
    ctx = await createTestContext(CLOUD, { fetch: offline, now: () => t });
    const a = await seed(ctx, 'sca', { now: t });
    const url = `/acme-sca/${a.pub.shop}`;
    const first = (await onStatus(ctx, url)).body;
    await ctx.db
      .updateTable('uptime_monitors')
      .set({ state: 'down', state_since: new Date(t) })
      .where('id', '=', a.ids.shop)
      .execute();
    t += 10_000;
    expect((await onStatus(ctx, url)).body).toBe(first);
    // Another range is its own snapshot.
    expect((await onStatus(ctx, `${url}?range=7d`)).body).toContain('Shop sca is down');
    t += 21_000;
    expect((await onStatus(ctx, url)).body).toContain('Shop sca is down');
  });

  it('reads the 30 days from steps of the store, never its raw points', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seed(ctx, 'sva30');
    const page = (await ctx.db
      .selectFrom('status_pages')
      .select([
        'org_id',
        'slug',
        'name',
        'noindex',
        'watchlog_line',
        'show_response_times',
        'logo_updated_at',
        'updated_at',
      ])
      .where('org_id', '=', a.orgId)
      .executeTakeFirstOrThrow()) as PageRow;
    const calls: { expr: string; step?: number; points?: number }[] = [];
    const victoria = {
      query: async (_s: unknown, expr: string) => {
        calls.push({ expr });
        return [];
      },
      queryRange: async (_s: unknown, expr: string, start: number, end: number, step: number) => {
        calls.push({ expr, step, points: (end - start) / step + 1 });
        return [];
      },
    } as unknown as VictoriaQueryClient;
    const deps: SnapshotDeps = {
      db: ctx.db,
      systemDb: ctx.db,
      engine: { proberStatus: () => ({ ok: true, since: null, reason: null }) } as never,
      victoria,
      planOf: async () => null,
    };
    const month = await buildService(deps, page, a.pub.shop, '30d');
    expect(month?.response?.range).toBe('30d');
    const ranges = calls.filter((c) => c.step !== undefined);
    expect(ranges).toHaveLength(2);
    for (const r of ranges) {
      expect(r.step).toBe(10_800);
      expect(r.points).toBeLessThanOrEqual(241);
      expect(r.expr).toMatch(/\[10800s\]\)$/);
    }
    expect(calls.find((c) => c.step === undefined)!.expr).toMatch(
      /quantiles_over_time\("phi", 0, 0\.5, 1, .*\[2592000s\]\)$/,
    );
    // A day: steps of 6 minutes; nothing for a page without response times.
    calls.length = 0;
    await buildService(deps, page, a.pub.shop, '24h');
    expect(calls.filter((c) => c.step).map((c) => c.step)).toEqual([360, 360]);
    calls.length = 0;
    const hidden = await buildService(
      deps,
      { ...page, show_response_times: false },
      a.pub.shop,
      '24h',
    );
    expect(hidden?.response).toBeUndefined();
    expect(calls).toEqual([]);
    // Fresh, an hour old: each check, a minute at a time; 7 days are steps again (ADR-292).
    calls.length = 0;
    await buildService(deps, page, a.pub.fresh, '24h');
    expect(calls.filter((c) => c.step).map((c) => c.step)).toEqual([60, 60, 60]);
    expect(calls.filter((c) => c.step).every((c) => c.points! <= 62)).toBe(true);
    calls.length = 0;
    await buildService(deps, page, a.pub.fresh, '7d');
    expect(calls.filter((c) => c.step).map((c) => c.step)).toEqual([60, 60]);
  });

  it('shows each check of the day where they fit, and a step with its times otherwise (ADR-292)', async () => {
    ctx = await createTestContext(CLOUD, { fetch: offline });
    const a = await seed(ctx, 'svk');
    const cols = (html: string) => {
      const svg = html.match(/<svg class="chart chart-wide"[\s\S]*?<\/svg>/)![0];
      return [...svg.matchAll(/<g class="col" tabindex="-1">([\s\S]*?)<\/g><\/g>/g)].map(
        (m) => m[1]!,
      );
    };
    // Fresh answers every minute for its hour: one column per check, its own time and answer.
    const fresh = await onStatus(ctx, `/acme-svk/${a.pub.fresh}`);
    expect(fresh.statusCode, fresh.body).toBe(200);
    expectStatusHeaders(fresh);
    const checks = cols(fresh.body);
    expect(checks.length).toBeGreaterThanOrEqual(55);
    expect(checks.length).toBeLessThanOrEqual(60);
    for (const c of checks) {
      expect(c).toMatch(
        /<text x="[\d.]+" y="[\d.]+">\d\d:\d\d<\/text><text class="val" [^>]+>150 ms<\/text>/,
      );
    }
    expect(fresh.body).toContain('Point at the chart to read a check');
    // Shop answers every minute for a day: too many checks, so 6-minute steps with their
    // times and median; its outage's steps say "No answer" and have no dot.
    const shop = await onStatus(ctx, `/acme-svk/${a.pub.shop}`);
    const steps = cols(shop.body);
    expect(steps.length).toBeGreaterThan(200);
    expect(steps.length).toBeLessThanOrEqual(242);
    expect(steps.filter((c) => / ms median<\/text>$/.test(c)).length).toBeGreaterThan(200);
    expect(steps.some((c) => /\d\d:\d\d to \d\d:\d\d<\/text>/.test(c))).toBe(true);
    const out = steps.filter((c) => c.includes('>No answer</text>'));
    expect(out.length).toBeGreaterThanOrEqual(2);
    for (const c of out) expect(c).not.toContain('<circle');
    expect(shop.body).toContain('Point at the chart to read a value');
    // Nothing more on the page: no script, no inline style.
    expect(shop.body).not.toMatch(/<script|style=/);
  });
});
