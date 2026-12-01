// SPDX-License-Identifier: AGPL-3.0-only
// The Nginx page on one scroll (1.6, ADR-255): the period dragged on the chart, the URLs
// worst first, the flow from sites to upstreams, the causes in plain words, the hero; then
// the whole page from log series, for an Nginx on Kubernetes and one on a server, broken
// and (zoomed to before the break) healthy.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  causesOf,
  MIN_ZOOM,
  rate,
  sankey,
  sumPoints,
  worstFirst,
  zoomed,
} from '../src/modules/integrations/pages/nginx-page.js';
import type { PatternRow, UpRow } from '../src/modules/integrations/pages/nginx-logs.js';
import type { PageContext } from '../src/modules/integrations/pages/types.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const NOW_MS = 1_800_000_000_000;
const base = { now: NOW_MS, range: 3600, params: {} } as unknown as PageContext;

describe('the period dragged on the chart', () => {
  it('becomes every section’s window: now is its end, the range its length', () => {
    const now = NOW_MS / 1000;
    const z = zoomed({ ...base, params: { from: String(now - 1800), to: String(now - 600) } });
    expect(z.now).toBe((now - 600) * 1000);
    expect(z.range).toBe(1200);
  });
  it('ends now at the latest, lasts 5 minutes at least, and starts inside the range', () => {
    const now = NOW_MS / 1000;
    expect(
      zoomed({ ...base, params: { from: String(now - 60), to: String(now + 900) } }),
    ).toMatchObject({
      now: NOW_MS,
      range: MIN_ZOOM,
    });
    expect(zoomed({ ...base, params: { from: String(now - 99_999), to: String(now) } }).range).toBe(
      3600,
    );
  });
  it('is no period when missing, reversed or not a number', () => {
    expect(zoomed(base)).toBe(base);
    for (const params of [
      { from: '20', to: '10' },
      { from: 'x', to: '10' },
    ])
      expect(zoomed({ ...base, params })).toMatchObject({ now: NOW_MS, range: 3600 });
  });
});

const pat = (pattern: string, rps: number, r5 = 0, r499 = 0): PatternRow => ({
  site: 'shop',
  pattern,
  rps,
  r5,
  r499,
  p95: 0.1,
  inBackend: null,
  upstream: null,
  retried: null,
  bytes: null,
});

describe('the URLs, worst first', () => {
  it('puts failing ones first by failed requests, then giving up, then the busiest', () => {
    const order = worstFirst([
      pat('GET /products/{id}', 620),
      pat('GET /search', 180, 0, 0.046),
      pat('GET /cart', 400, 0.12),
      pat('POST /checkout/confirm', 210, 0.31),
      pat('GET /v1/orders/{id}', 340),
      pat('other', 9999, 0.5),
    ]).map((p) => p.pattern);
    expect(order).toEqual([
      'POST /checkout/confirm',
      'GET /cart',
      'GET /search',
      'GET /products/{id}',
      'GET /v1/orders/{id}',
    ]);
  });
});

describe('small helpers', () => {
  it('sums series by timestamp and writes rates', () => {
    expect(
      sumPoints([
        {
          labels: {},
          points: [
            [1, 2],
            [2, null],
            [3, 1],
          ],
        },
        {
          labels: {},
          points: [
            [1, 3],
            [2, 4],
          ],
        },
      ]),
    ).toEqual([
      [1, 5],
      [2, 4],
      [3, 1],
    ]);
    expect([rate(1640.4), rate(48.6), rate(4.24), rate(0.04)]).toEqual([
      '1,640/s',
      '49/s',
      '4.2/s',
      '0/s',
    ]);
  });
});

const up = (name: string, rps: number, r5: number, servers: number, answering: number): UpRow => ({
  name,
  rps,
  r5,
  p95: 0.05,
  servers,
  answering,
  backends: [],
  retried: null,
  lastRollout: null,
  ...(answering < servers || r5 >= 0.05 ? { severity: 'critical' as const } : {}),
});
const series = (labels: Record<string, string>, value: number) => ({
  labels,
  points: [[0, value]] as [number, number][],
});

describe('where requests go', () => {
  const sel = { owner: 'x="1"', L: 'x="1"', site: null };
  const ups = [up('checkout', 610, 0.11, 3, 2), up('catalog', 1190, 0, 2, 2)];
  it('draws a ribbon per site and upstream, the failing upstream red, Nginx itself grey', () => {
    const p = sankey(base, sel, ups, {
      sites: null,
      pairs: [
        series({ site: 'shop', upstream: 'checkout', class: 'ok' }, 543),
        series({ site: 'shop', upstream: 'checkout', class: '5xx' }, 67),
        series({ site: 'shop', upstream: 'catalog', class: 'ok' }, 600),
        series({ site: 'api', upstream: 'catalog', class: 'ok' }, 590),
        series({ site: 'static', upstream: '-', class: 'ok' }, 240),
        series({ site: '-', upstream: '-', class: 'ok' }, 50),
      ],
    });
    expect(p.pairs).toBe(true);
    expect(p.left.map((n) => [n.id, Math.round(n.value)])).toEqual([
      ['shop', 1210],
      ['api', 590],
      ['static', 240],
      ['__rest', 50],
    ]);
    expect(p.right.map((n) => n.id)).toEqual(['catalog', 'checkout', '-']);
    expect(p.right.find((n) => n.id === '-')!.muted).toBe(true);
    const red = p.links.find((l) => l.to === 'checkout')!;
    expect(red).toMatchObject({ from: 'shop', value: 610, failed: 67, severity: 'critical' });
    expect(p.links.find((l) => l.to === 'catalog' && l.from === 'api')!.severity).toBeUndefined();
    expect(p.right.find((n) => n.id === 'checkout')!.text).toEqual({
      key: 'integrations.nginx.page.flow.upFailing',
      values: { rate: '610/s', up: 2, of: 3, pct: 11 },
    });
    // The sides add up: ribbons out of a site are the site.
    const shop = p.links.filter((l) => l.from === 'shop').reduce((s, l) => s + l.value, 0);
    expect(shop).toBe(p.left[0]!.value);
  });
  it('without pairs (agents before 1.6), lists both sides and says why', () => {
    const p = sankey(base, sel, ups, {
      pairs: [],
      sites: [
        {
          site: 'shop',
          rps: 1640,
          r5: 0.098,
          r4: 0,
          r499: 0,
          p95: null,
          out: null,
          hit: null,
          certDays: null,
        },
      ],
    });
    expect(p.pairs).toBe(false);
    expect(p.links).toEqual([]);
    expect(p.note?.key).toBe('integrations.nginx.page.flow.noPairs');
    expect(p.left[0]).toMatchObject({ id: 'shop', severity: 'critical' });
  });
});

describe('why it fails', () => {
  const ctx = { ...base, range: 600 };
  it('groups the error log’s causes in plain words, three and the rest', () => {
    const p = causesOf(ctx, {
      detail: [
        series({ cause: 'upstream_refused', upstream: 'checkout', server: '10.0.3.14:8080' }, 680),
        series({ cause: 'upstream_timeout', upstream: 'checkout', server: '10.0.3.12:8080' }, 200),
        series({ cause: 'limit_req', zone: 'api_per_ip' }, 100),
        series({ cause: 'ssl_handshake' }, 15),
        series({ cause: 'body_too_large' }, 5),
        series({ cause: 'reload' }, 3),
      ],
      first: [series({ cause: 'upstream_refused' }, 1_799_999_000)],
    });
    expect(p.items.map((i) => [i.id, Math.round(i.share * 100)])).toEqual([
      ['refused', 68],
      ['timeout', 20],
      ['limit', 10],
      ['rest', 2],
    ]);
    expect(p.items[0]).toMatchObject({
      text: {
        key: 'integrations.nginx.page.causes.refused.text',
        values: { server: '10.0.3.14:8080' },
      },
      phrase: 'integrations.nginx.page.causes.phrase.upstream_refused',
      perMinute: 68,
      since: 1_799_999_000,
      severity: 'critical',
      link: { kind: 'item', tab: 'upstream', id: 'checkout' },
    });
    expect(p.items[2]!.text.key).toBe('integrations.nginx.page.causes.limit.zone');
  });
  it('says one calm line when nothing failed', () => {
    const p = causesOf(ctx, { detail: [series({ cause: 'reload' }, 2)], first: [] });
    expect(p.items).toEqual([]);
    expect(p.quiet?.key).toBe('integrations.nginx.page.causes.quiet');
  });
});

// ---- The whole page from log series ----------------------------------------------------

const MIN = 60_000;
const NOW = Math.floor(Date.now() / 15_000) * 15_000;
const RUN = `nginx-one-page-${Date.now()}`;
const vm = new VictoriaQueryClient(TEST_VM_URL);
let ctx: TestContext;
let cookie: string;
const api = (method: string, url: string, payload?: object) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    cookies: { wl_session: cookie },
    ...(payload ? { payload } : {}),
  });

beforeEach(async () => {
  ctx = await createTestContext();
  cookie = await setupAdmin(ctx.app);
});
afterEach(() => closeTestContext(ctx));
afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});

/**
 * 30 minutes every 15 s: healthy for 15, then checkout's third server refuses connections
 * (a 30 % 5xx share on its URL) after a rollout. Counters from rates a second.
 */
async function scenario(clusterId: string, owner: Record<string, string>, ns: string) {
  const out: TestSeries[] = [];
  const counter = (
    name: string,
    labels: Record<string, string>,
    perSec: (broken: boolean) => number,
  ) => {
    let v = 0;
    for (let t = NOW - 30 * MIN; t <= NOW; t += 15_000) {
      v += perSec(t > NOW - 15 * MIN) * 15;
      out.push({
        labels: { __name__: name, run: RUN, ...owner, ...labels },
        value: v,
        timestampMs: t,
      });
    }
  };
  const gauge = (
    name: string,
    labels: Record<string, string>,
    value: (broken: boolean) => number,
  ) => {
    for (let t = NOW - 30 * MIN; t <= NOW; t += 15_000)
      out.push({
        labels: { __name__: name, run: RUN, ...owner, ...labels },
        value: value(t > NOW - 15 * MIN),
        timestampMs: t,
      });
  };
  const R = 'watchlog_nginx_requests_total';
  counter(R, { site: 'shop.example.com', code: '200' }, (b) => (b ? 700 : 1000));
  counter(R, { site: 'shop.example.com', code: '502' }, (b) => (b ? 300 : 0));
  counter(R, { site: 'api.example.com', code: '200' }, () => 900);
  counter(R, { site: 'static.example.com', code: '200' }, () => 240);
  const P = 'watchlog_nginx_site_upstream_requests_total';
  counter(P, { site: 'shop.example.com', upstream: 'checkout', class: 'ok' }, (b) =>
    b ? 300 : 600,
  );
  counter(P, { site: 'shop.example.com', upstream: 'checkout', class: '5xx' }, (b) =>
    b ? 300 : 0,
  );
  counter(P, { site: 'shop.example.com', upstream: 'catalog', class: 'ok' }, () => 400);
  counter(P, { site: 'api.example.com', upstream: 'catalog', class: 'ok' }, () => 900);
  counter(P, { site: 'static.example.com', upstream: '-', class: 'ok' }, () => 240);
  const U = 'watchlog_nginx_upstream_requests_total';
  counter(U, { upstream: 'checkout', class: '2xx' }, (b) => (b ? 300 : 600));
  counter(U, { upstream: 'checkout', class: '5xx' }, (b) => (b ? 300 : 0));
  counter(U, { upstream: 'catalog', class: '2xx' }, () => 1300);
  const T = 'watchlog_nginx_upstream_server_tries_total';
  for (const s of ['10.0.3.12:8080', '10.0.3.13:8080'])
    counter(T, { upstream: 'checkout', server: s, outcome: 'ok' }, () => 200);
  counter(T, { upstream: 'checkout', server: '10.0.3.14:8080', outcome: 'ok' }, (b) =>
    b ? 0 : 200,
  );
  counter(T, { upstream: 'checkout', server: '10.0.3.14:8080', outcome: 'failed' }, (b) =>
    b ? 300 : 0,
  );
  for (const s of ['10.0.4.1:8080', '10.0.4.2:8080'])
    counter(T, { upstream: 'catalog', server: s, outcome: 'ok' }, () => 650);
  gauge(
    'watchlog_nginx_upstream_server_info',
    {
      upstream: 'checkout',
      server: '10.0.3.14:8080',
      dst_kind: 'workload',
      dst_namespace: ns,
      dst_workload_kind: 'Deployment',
      dst_workload: 'checkout-api',
    },
    () => 1,
  );
  const PR = 'watchlog_nginx_pattern_requests_total';
  counter(PR, { site: 'shop.example.com', pattern: 'POST /checkout/confirm', class: '2xx' }, (b) =>
    b ? 300 : 600,
  );
  counter(PR, { site: 'shop.example.com', pattern: 'POST /checkout/confirm', class: '5xx' }, (b) =>
    b ? 300 : 0,
  );
  counter(PR, { site: 'api.example.com', pattern: 'GET /products/{id}', class: '2xx' }, () => 900);
  counter(PR, { site: 'shop.example.com', pattern: 'GET /search', class: '2xx' }, () => 380);
  counter(PR, { site: 'shop.example.com', pattern: 'GET /search', class: '499' }, () => 1);
  counter(
    PR,
    { site: 'static.example.com', pattern: 'GET /assets/{file}.js', class: '2xx' },
    () => 240,
  );
  gauge(
    'watchlog_nginx_pattern_seconds',
    { site: 'shop.example.com', pattern: 'POST /checkout/confirm', quantile: '0.95' },
    (b) => (b ? 4.8 : 0.2),
  );
  counter(
    'watchlog_nginx_errors_total',
    { cause: 'upstream_refused', upstream: 'checkout', server: '10.0.3.14:8080' },
    (b) => (b ? 40 : 0),
  );
  counter('watchlog_nginx_errors_total', { cause: 'limit_req', zone: 'api_per_ip' }, () => 2);
  for (const [le, f] of [
    ['0.1', 0.9],
    ['1', 0.95],
    ['5', 1],
    ['+Inf', 1],
  ] as const)
    counter('watchlog_nginx_request_seconds_bucket', { site: 'shop.example.com', le }, (b) =>
      b ? 1000 * (le === '0.1' ? 0.6 : f) : 1000 * f,
    );
  for (let i = 0; i < out.length; i += 5000)
    await vm.write(authorisedScope(clusterId), encode(out.slice(i, i + 5000)));
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

type AnyPanel = { id: string; kind: string; state: string; [k: string]: unknown };

describe('the page from the logs', () => {
  it.each([
    ['Kubernetes', 'kubernetes' as const],
    ['a server', 'server' as const],
  ])('on %s: broken now, healthy when zoomed to before the break', async (_, kind) => {
    const c = (await api('POST', '/clusters', { name: `c-${kind}`, kind })).json();
    const clusterId = c.cluster.id as string;
    const target =
      kind === 'kubernetes'
        ? {
            kind: 'workload',
            namespace: 'edge',
            workload_kind: 'Deployment',
            workload: 'nginx',
            port: 80,
          }
        : { kind: 'native', host: 'web-01', source: 'service', workload: 'nginx', port: 80 };
    const owner: Record<string, string> =
      kind === 'kubernetes'
        ? { namespace: 'edge', workload_kind: 'Deployment', workload: 'nginx' }
        : { host: 'web-01', workload_kind: 'Service', workload: 'nginx' };
    const ns = kind === 'kubernetes' ? 'shop' : 'web-02';
    const id = (await api('POST', '/applications', { clusterId, type: 'nginx', target })).json()
      .application.id as string;
    await ctx.db
      .insertInto('change_markers')
      .values({
        id: newId(),
        cluster_id: clusterId,
        ts: new Date(NOW - 15 * MIN),
        kind: 'rollout',
        target: `Deployment/${ns}/checkout-api`,
        namespace: ns,
        details: JSON.stringify({ from: '3', to: '4' }),
      })
      .execute();
    await scenario(clusterId, owner, ns);

    const res = await api('GET', `/applications/${id}/panels?tab=page`);
    expect(res.statusCode, res.body).toBe(200);
    const panels = res.json().panels as AnyPanel[];
    expect(panels.map((p) => p.kind)).toEqual([
      'hero',
      'chart',
      'sankey',
      'rows',
      'causes',
      'summaries',
    ]);
    const [hero, chart, flow, urls, causes] = panels as [
      AnyPanel,
      AnyPanel,
      AnyPanel,
      AnyPanel,
      AnyPanel,
    ];
    expect(hero.severity).toBe('critical');
    expect((hero.sentence as { key: string }).key).toBe('integrations.nginx.page.hero.failing');
    expect((hero.cause as { key: string; values: Record<string, unknown> }[])[0]).toMatchObject({
      key: 'integrations.nginx.page.hero.rollout',
      values: { name: 'checkout' },
    });
    expect(hero.open).toMatchObject({ kind: 'workload', id: `${ns}/Deployment/checkout-api` });
    const numbers = hero.numbers as { id: string; value: number; of?: number }[];
    // The hero's rate is the flow's sites added up: one query.
    const left = flow.left as { value: number }[];
    expect(numbers[0]!.value).toBeCloseTo(
      left.reduce((s, n) => s + n.value, 0),
      6,
    );
    expect(numbers[3]).toMatchObject({ value: 1, of: 2 });
    expect((chart.views as { id: string }[]).map((v) => v.id)).toEqual([
      'status',
      'latency',
      'bandwidth',
      'connections',
    ]);
    expect((chart.markers as { kind: string }[]).some((m) => m.kind === 'rollout')).toBe(true);
    expect(flow.pairs).toBe(true);
    expect(
      (flow.links as { to: string; severity?: string }[]).find((l) => l.to === 'checkout')!
        .severity,
    ).toBe('critical');
    expect((urls.rows as { name: string; method: string }[])[0]).toMatchObject({
      method: 'POST',
      name: '/checkout/confirm',
    });
    expect((causes.items as { id: string }[])[0]!.id).toBe('refused');

    // Zoomed to the healthy first quarter hour: every section follows.
    const from = Math.floor((NOW - 29 * MIN) / 1000);
    const to = Math.floor((NOW - 16 * MIN) / 1000);
    const z = (await api('GET', `/applications/${id}/panels?tab=page&from=${from}&to=${to}`)).json()
      .panels as AnyPanel[];
    expect(z[0]!.severity).toBe('ok');
    expect((z[0]!.sentence as { key: string }).key).toBe('integrations.nginx.page.hero.healthy');
    expect((z[4]!.items as unknown[]).length).toBe(1); // only the rate limit
    // A drawer's item page follows the same period.
    const item = (
      await api(
        'GET',
        `/applications/${id}/panels?tab=upstream&upstream=checkout&from=${from}&to=${to}`,
      )
    ).json().panels as AnyPanel[];
    const tiles = item.find((p) => p.id === 'tiles')!.tiles as { id: string; value: number }[];
    expect(tiles.find((t) => t.id === '5xx')!.value ?? 0).toBe(0);
  });
});
