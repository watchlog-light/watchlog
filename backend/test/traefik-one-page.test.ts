// SPDX-License-Identifier: AGPL-3.0-only
// Traefik's page on one scroll (1.7): from the access log the agents read (watchlog_traefik_*,
// shapes from Traefik 3.6 and 2.11 in the lab) and its metrics. A service with no server up
// after a rollout is the hero's sentence, the flow's red node, the routers' first row, the
// first cause and the router's drawer, with the same numbers; the healthy page is calm.
// (Before 1.7: the Traefik page (v0.5 slice 3, SPEC §4.12, ADR-165): its tabs from Traefik's own
// series as the collector writes them (shapes from Traefik 3.6 on the e2e VM: the service
// label renamed traefik_service), the backend with no server up found from the Service's
// ready endpoints when there are no health checks, Traefik's own 503s (counted on the
// entrypoint, never on a service), probable cause's link to the backend, and metrics_off.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { causesOf, changeBefore } from '../src/modules/integrations/pages/traefik-page.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = `traefik-one-${Date.now()}`;
const MIN = 60_000;
const NOW = Math.floor(Date.now() / 15_000) * 15_000;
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

async function cluster(name: string, kind: 'kubernetes' | 'server') {
  const res = await api('POST', '/clusters', { name, kind });
  return { id: res.json().cluster.id as string, token: res.json().token.value as string };
}

/** 30 minutes of a series, every 15 s, from `value(i)` (i = 0…120). */
async function write(
  clusterId: string,
  name: string,
  labels: Record<string, string>,
  value: (i: number) => number | null,
) {
  const series: TestSeries[] = [];
  for (let i = 0, t = NOW - 30 * MIN; t <= NOW; i++, t += 15_000) {
    const v = value(i);
    if (v === null) continue;
    series.push({ labels: { __name__: name, run: RUN, ...labels }, value: v, timestampMs: t });
  }
  await vm.write(authorisedScope(clusterId), encode(series));
}

async function status(token: string, host: string, targets: object[]) {
  const r = await ctx.app.inject({
    method: 'POST',
    url: '/ingest/v1/integrations/status',
    headers: { authorization: `Bearer ${token}`, 'x-watchlog-agent': 'integrations' },
    payload: {
      host,
      mode: host ? 'docker' : 'kubernetes',
      version: 't',
      config_version: '',
      self: {},
      targets,
    },
  });
  expect(r.statusCode, r.body).toBe(204);
}

async function service(clusterId: string, ns: string, name: string, ready: number) {
  await ctx.db
    .insertInto('objects')
    .values({
      id: newId(),
      cluster_id: clusterId,
      source: 'kubernetes',
      kind: 'Service',
      namespace: ns,
      name,
      uid: newId(),
      node: '',
      spec_summary: JSON.stringify({}),
      status_summary: JSON.stringify({
        ready_endpoints: ready,
        workloads: [{ kind: 'Deployment', name }],
      }),
    })
    .execute();
}

type Panel = { id: string; kind: string; state: string; [k: string]: unknown };
type Hero = {
  severity: string;
  sentence: { key: string; values?: Record<string, unknown> };
  cause?: { key: string; values?: Record<string, unknown> }[];
  open?: { kind: string; id: string };
  numbers: { id: string; value: number | null; of?: number | null }[];
};

const OWNER = { namespace: 'kube-system', workload_kind: 'Deployment', workload: 'traefik' };
const CART = 'shop-cart-80@kubernetes';
const WEB = 'shop-storefront-80@kubernetes';
const RCART = 'websecure-shop-cart-7b1c@kubernetescrd';
const RWEB = 'websecure-shop-web-2f4e@kubernetescrd';
const DOWN_AT = 80;
/** The log reader's restart, inside the last 5 minutes (i = 100…120). */
const RESTART = 108;
const LE = [
  '0.005',
  '0.01',
  '0.025',
  '0.05',
  '0.1',
  '0.25',
  '0.5',
  '1',
  '2.5',
  '5',
  '10',
  '30',
  '60',
  '+Inf',
];

async function traefikApp(k8s: { id: string; token: string }, workload = 'traefik') {
  const id = (
    await api('POST', '/applications', {
      clusterId: k8s.id,
      type: 'traefik',
      target: {
        kind: 'workload',
        namespace: 'kube-system',
        workload_kind: 'Deployment',
        workload,
        port: 8000,
      },
    })
  ).json().application.id as string;
  await status(k8s.token, '', [
    {
      id,
      state: 'ok',
      service_version: '3.6.2',
      product: 'traefik',
      members: [{ name: `${workload}-5cf77f8d77-w6qdr`, up: true }],
      extra: {
        traefik: [
          { metrics: true, metrics_at: ':9100/metrics', routers: true, health_checks: false },
        ],
      },
    },
  ]);
  return id;
}

/** Writes what the agents send for one Traefik: its log's series and its metrics. */
async function traefikData(clusterId: string, id: string, broken: boolean, workload = 'traefik') {
  const o = { ...OWNER, workload };
  const s = (x: Record<string, string>) => ({
    service: id,
    service_type: 'traefik',
    member: 'm',
    ...x,
  });
  const bad = (i: number) => (broken && i >= DOWN_AT ? (i - DOWN_AT) * 10 : 0);
  const site = 'shop.example.com';
  await Promise.all([
    write(clusterId, 'watchlog_traefik_requests_total', { ...o, site, code: '200' }, (i) => i * 30),
    write(clusterId, 'watchlog_traefik_requests_total', { ...o, site, code: '503' }, bad),
    write(
      clusterId,
      'watchlog_traefik_site_upstream_requests_total',
      { ...o, site, upstream: WEB, class: 'ok' },
      (i) => i * 30,
    ),
    write(
      clusterId,
      'watchlog_traefik_site_upstream_requests_total',
      { ...o, site, upstream: CART, class: '5xx' },
      bad,
    ),
    write(
      clusterId,
      'watchlog_traefik_route_requests_total',
      { ...o, site, router: RWEB, upstream: WEB, class: '2xx' },
      (i) => i * 30,
    ),
    // Traefik's 503 lines without a server name no service: the reader writes "-", and the
    // router's earlier lines say whose they are. The reader restarts 3 minutes before the end:
    // the 5xx it named stop, and the same requests go on as "-". Counted once, not twice.
    write(
      clusterId,
      'watchlog_traefik_route_requests_total',
      { ...o, site, router: RCART, upstream: CART, class: '2xx' },
      (i) => (i < DOWN_AT || !broken ? i * 5 : DOWN_AT * 5),
    ),
    write(
      clusterId,
      'watchlog_traefik_route_requests_total',
      { ...o, site, router: RCART, upstream: CART, class: '5xx' },
      (i) => (broken && i <= RESTART ? bad(i) : null),
    ),
    write(
      clusterId,
      'watchlog_traefik_route_requests_total',
      { ...o, site, router: RCART, upstream: '-', class: '5xx' },
      (i) => (!broken ? 0 : i >= RESTART ? bad(i) - bad(RESTART) : null),
    ),
    write(
      clusterId,
      'watchlog_traefik_answered_total',
      { ...o, router: RCART, upstream: '-', code: '503' },
      bad,
    ),
    write(
      clusterId,
      'watchlog_traefik_router_seconds',
      { ...o, router: RWEB, quantile: '0.95' },
      () => 0.12,
    ),
    write(
      clusterId,
      'watchlog_traefik_pattern_requests_total',
      { ...o, site, pattern: 'GET /cart/{id}', class: '5xx', router: RCART },
      bad,
    ),
    write(
      clusterId,
      'watchlog_traefik_pattern_requests_total',
      { ...o, site, pattern: 'GET /products/{id}', class: '2xx', router: RWEB },
      (i) => i * 30,
    ),
    ...LE.map((le, j) =>
      write(
        clusterId,
        'watchlog_traefik_request_seconds_bucket',
        { ...o, site, le },
        (i) => i * 30 * Math.min(1, (j + 1) / 7) + bad(i),
      ),
    ),
    ...LE.map((le, j) =>
      write(
        clusterId,
        'watchlog_traefik_upstream_seconds_bucket',
        { ...o, upstream: WEB, le },
        (i) => i * 30 * Math.min(1, (j + 1) / 7),
      ),
    ),
    write(
      clusterId,
      'watchlog_traefik_log_info',
      { ...o, path: 'stdout', state: 'reading', format: 'traefik-json' },
      () => 1,
    ),
    write(
      clusterId,
      'traefik_entrypoint_requests_total',
      s({ entrypoint: 'websecure', code: '200' }),
      (i) => i * 30,
    ),
    write(
      clusterId,
      'traefik_entrypoint_requests_total',
      s({ entrypoint: 'websecure', code: '503' }),
      bad,
    ),
    write(
      clusterId,
      'traefik_router_requests_total',
      s({ router: RWEB, traefik_service: WEB, code: '200' }),
      (i) => i * 30,
    ),
    write(
      clusterId,
      'traefik_router_requests_total',
      s({ router: RCART, traefik_service: CART, code: '503' }),
      bad,
    ),
    write(
      clusterId,
      'traefik_router_requests_total',
      s({ router: RCART, traefik_service: CART, code: '200' }),
      (i) => (i < DOWN_AT || !broken ? i * 5 : DOWN_AT * 5),
    ),
    write(
      clusterId,
      'traefik_service_requests_total',
      s({ traefik_service: WEB, code: '200' }),
      (i) => i * 30,
    ),
    write(
      clusterId,
      'traefik_service_requests_total',
      s({ traefik_service: CART, code: '200' }),
      (i) => (i < DOWN_AT || !broken ? i * 5 : DOWN_AT * 5),
    ),
    write(clusterId, 'traefik_open_connections', s({ entrypoint: 'websecure' }), () => 40),
    write(
      clusterId,
      'traefik_entrypoint_responses_bytes_total',
      s({ entrypoint: 'websecure' }),
      (i) => i * 30_000,
    ),
    write(
      clusterId,
      'traefik_tls_certs_not_after',
      s({ cn: 'shop.example.com' }),
      () => NOW / 1000 + 41 * 86_400,
    ),
    write(clusterId, 'traefik_process_resident_memory_bytes', s({}), () => 90e6),
    write(clusterId, 'traefik_config_last_reload_success', s({}), () => NOW / 1000 - 3600),
  ]);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

const panels = async (id: string, tab: string, extra = '') =>
  (await api('GET', `/applications/${id}/panels?tab=${tab}&range=3600${extra}`)).json()
    .panels as Panel[];
const kind = <T = Panel>(ps: Panel[], k: string) => ps.find((p) => p.kind === k) as T;

describe("Traefik's page on one scroll", () => {
  it('says the service with no server up, the same way in every place', async () => {
    const k8s = await cluster('prod', 'kubernetes');
    await service(k8s.id, 'shop', 'cart', 0);
    await service(k8s.id, 'shop', 'storefront', 2);
    const id = await traefikApp(k8s);
    await traefikData(k8s.id, id, true);
    // The break's event before the 503s began, and the fix's after: only the break is red.
    for (const [ago, title] of [
      [11, 'cart 2.4.0 rolled out'],
      [2, 'cart 2.4.1 rolled out: ready again'],
    ] as const)
      await ctx.db
        .insertInto('change_markers')
        .values({
          id: newId(),
          cluster_id: k8s.id,
          ts: new Date(NOW - ago * MIN),
          kind: 'external',
          target: 'Deployment/shop/cart',
          namespace: 'shop',
          details: JSON.stringify({ title }),
        })
        .execute();
    const d = (await api('GET', `/applications/${id}`)).json();
    expect(d.page.onePage).toBe(true);

    const page = await panels(id, 'page');
    expect(page.map((p) => p.kind)).toEqual([
      'hero',
      'chart',
      'sankey',
      'rows',
      'causes',
      'summaries',
    ]);
    const hero = kind<Hero>(page, 'hero');
    expect(hero.severity).toBe('critical');
    expect(hero.sentence.key).toBe('integrations.traefik.page.hero.noServer');
    expect(hero.sentence.values?.name).toBe('shop-cart-80');
    expect(hero.open).toMatchObject({ kind: 'workload', id: 'shop/Deployment/cart' });
    expect(hero.cause?.[0]?.key).toBe('integrations.traefik.page.hero.answers503');
    expect(hero.cause?.[1]).toMatchObject({
      key: 'integrations.traefik.page.hero.backendReady',
      values: { ready: 0 },
    });

    // One source per number: the hero's rate is the flow's left column; the p95 the chart's.
    const flow = kind<{ left: { value: number }[]; right: { id: string; severity?: string }[] }>(
      page,
      'sankey',
    );
    const rps = hero.numbers.find((n) => n.id === 'rps')!.value!;
    expect(rps).toBeCloseTo(
      flow.left.reduce((a, n) => a + n.value, 0),
      6,
    );
    // And its 5xx share is the flow's: failed over everything the flow carries.
    const links = (flow as unknown as { links: { value: number; failed: number | null }[] }).links;
    expect(hero.numbers.find((n) => n.id === '5xx')!.value).toBeCloseTo(
      links.reduce((a, l) => a + (l.failed ?? 0), 0) / links.reduce((a, l) => a + l.value, 0),
      6,
    );
    expect(flow.right.find((n) => n.id === CART)?.severity).toBe('critical');
    // 10 failed requests every 15 s, once, though the reader named them two ways in the window.
    expect(
      (flow.right as { id: string; value: number }[]).find((n) => n.id === CART)?.value,
    ).toBeCloseTo(10 / 15, 2);
    const chart = kind<{
      views: { id: string; series: { id: string; points: [number, number | null][] }[] }[];
    }>(page, 'chart');
    expect(chart.views.map((x) => x.id)).toEqual(['status', 'latency', 'bandwidth', 'connections']);
    const pills = (
      page.find((p) => p.kind === 'chart') as unknown as {
        markers: { text: { values: { title?: string } }; severity?: string }[];
      }
    ).markers.map((m) => [m.text.values.title, m.severity]);
    expect(pills).toEqual([
      ['cart 2.4.0 rolled out', 'critical'],
      ['cart 2.4.1 rolled out: ready again', 'info'],
    ]);
    expect(hero.cause?.at(-1)).toMatchObject({
      key: 'integrations.traefik.page.hero.sinceAfter',
      values: { change: 'cart 2.4.0 rolled out' },
    });
    const p95Line = chart.views[0]!.series.find((x) => x.id === 'p95')!.points;
    const p95 = hero.numbers.find((n) => n.id === 'p95')!.value;
    expect(p95).toBe([...p95Line].reverse().find((p) => p[1] !== null)?.[1] ?? null);
    expect(hero.numbers.find((n) => n.id === 'services')).toMatchObject({ value: 1, of: 2 });

    // 02: the cart router first, red; 03: no server up first, with since.
    const rows = kind<{ rows: { id: string; severity?: string }[] }>(page, 'rows');
    expect(rows.rows[0]).toMatchObject({ id: RCART, severity: 'critical' });
    const causes = kind<{ items: { id: string; share: number; since: number | null }[] }>(
      page,
      'causes',
    );
    expect(causes.items[0]!.id).toBe(`noServer:${CART}`);
    expect(causes.items[0]!.share).toBeCloseTo(1, 2);
    expect(causes.items[0]!.since).not.toBeNull();

    // The router's drawer starts with the same cause and the same share.
    const drawer = await panels(id, 'router', `&router=${encodeURIComponent(RCART)}`);
    const dc = kind<{ items: { id: string; share: number }[] }>(drawer, 'causes');
    expect(dc.items[0]).toMatchObject({ id: causes.items[0]!.id, share: causes.items[0]!.share });
    const svc = await panels(id, 'service', `&service=${encodeURIComponent(CART)}`);
    expect(kind<{ items: { id: string }[] }>(svc, 'causes').items[0]!.id).toBe(causes.items[0]!.id);

    // Every earlier tab is a view; Setup says what is read.
    for (const tab of [
      'overview',
      'services',
      'entrypoints',
      'routers',
      'urls',
      'clients',
      'middlewares',
      'connection',
    ])
      expect(
        (await api('GET', `/applications/${id}/panels?tab=${tab}&range=3600`)).statusCode,
      ).toBe(200);
    const urls = await panels(id, 'urls');
    expect(JSON.stringify(urls)).toContain('GET /cart/{id}');
  });

  it("counts the 503s Traefik answers itself with no router labels and no access lines (the demo's)", async () => {
    // Traefik's metrics without router labels (its default), and a log it reads that has no
    // access line: the page counted none of its own 503s while the finding said 0.7/s (1.21.0).
    const k8s = await cluster('bare', 'kubernetes');
    await service(k8s.id, 'shop', 'cart', 0);
    await service(k8s.id, 'shop', 'storefront', 2);
    const id = await traefikApp(k8s, 'traefik-bare');
    const o = { ...OWNER, workload: 'traefik-bare' };
    const s = (x: Record<string, string>) => ({
      service: id,
      service_type: 'traefik',
      member: 'm',
      ...x,
    });
    const bad = (i: number) => (i >= DOWN_AT ? (i - DOWN_AT) * 10 : 0);
    await Promise.all([
      write(
        k8s.id,
        'watchlog_traefik_log_info',
        { ...o, path: 'stdout and stderr', state: 'reading', log: 'both' },
        () => 1,
      ),
      write(k8s.id, 'watchlog_traefik_format_has', { ...o, var: 'router' }, () => 0),
      write(
        k8s.id,
        'traefik_entrypoint_requests_total',
        s({ entrypoint: 'web', code: '200' }),
        (i) => i * 30,
      ),
      write(
        k8s.id,
        'traefik_entrypoint_requests_total',
        s({ entrypoint: 'web', code: '503' }),
        bad,
      ),
      write(
        k8s.id,
        'traefik_service_requests_total',
        s({ traefik_service: WEB, code: '200' }),
        (i) => i * 30,
      ),
      write(
        k8s.id,
        'traefik_service_requests_total',
        s({ traefik_service: CART, code: '200' }),
        (i) => (i < DOWN_AT ? i * 5 : DOWN_AT * 5),
      ),
    ]);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);

    const page = await panels(id, 'page');
    const hero = kind<Hero>(page, 'hero');
    expect(hero.sentence.key).toBe('integrations.traefik.page.hero.noServer');
    expect(hero.sentence.values?.name).toBe('shop-cart-80');
    // 10 requests every 15 s that no service counts: Traefik answered them itself.
    expect(hero.cause?.[0]).toMatchObject({
      key: 'integrations.traefik.page.hero.answers503',
      values: { rate: '0.7/s' },
    });
    const causes = kind<{ items: { id: string; share: number }[]; quiet?: unknown }>(
      page,
      'causes',
    );
    expect(causes.quiet).toBeFalsy();
    expect(causes.items[0]!.id).toBe(`noServer:${CART}`);
    expect(causes.items[0]!.share).toBeCloseTo(1, 2);
    // The finding under the probable cause says the same rate, from the same expression.
    const d = (await api('GET', `/applications/${id}`)).json();
    const none = (d.reasons as { code: string; facts: Record<string, unknown> }[]).find(
      (r) => r.code === 'no_server_up',
    )!;
    expect(none.facts).toMatchObject({ service: CART, answered: 0.7 });
    // The service's drawer starts with the same cause.
    const svc = await panels(id, 'service', `&service=${encodeURIComponent(CART)}`);
    expect(kind<{ items: { id: string }[] }>(svc, 'causes').items[0]!.id).toBe(`noServer:${CART}`);
    // The Middlewares card counts the same 503s (about 400 in the range), not 0 (1.22.2).
    const cards = kind<{ cards: { id: string; text: { values?: Record<string, number> } }[] }>(
      page,
      'summaries',
    );
    const mw = cards.cards.find((c) => c.id === 'middlewares')!;
    expect(mw.text.values?.answered).toBeGreaterThan(300);
    expect(mw.text.values?.answered).toBeLessThan(500);
  });

  it('is calm when every service has a server up', async () => {
    const k8s = await cluster('calm', 'kubernetes');
    await service(k8s.id, 'shop', 'cart', 2);
    await service(k8s.id, 'shop', 'storefront', 2);
    const id = await traefikApp(k8s, 'traefik-calm');
    await traefikData(k8s.id, id, false, 'traefik-calm');
    const page = await panels(id, 'page');
    const hero = kind<Hero>(page, 'hero');
    expect(hero.severity).toBe('ok');
    expect(hero.sentence.key).toBe('integrations.traefik.page.hero.healthy');
    expect(hero.numbers).toHaveLength(4);
    expect(JSON.stringify(page)).not.toContain('"severity":"critical"');
    expect(kind<{ items: unknown[]; quiet?: unknown }>(page, 'causes').quiet).toBeTruthy();
  });
});

describe('the change the hero names', () => {
  const m = (at: number, title: string) => ({
    at,
    kind: 'rollout' as const,
    text: { key: 'e', values: { title } },
  });
  it('is the latest one before the trouble began, not a later one on the same server', () => {
    const since = 10_000;
    const marks = [m(since - 600, 'fix'), m(since - 40, 'break'), m(since + 100, 'other app')];
    expect(changeBefore(since, marks)?.text.values?.title).toBe('break');
    // With none before, one that arrived within two minutes after.
    expect(changeBefore(since, [m(since + 100, 'late')])?.text.values?.title).toBe('late');
    expect(changeBefore(since, [m(since + 300, 'unrelated')])).toBeUndefined();
  });
});

describe("Traefik's own 503s with no service down now (ADR-318)", () => {
  it('are said without a name or a link once the service came back', () => {
    const t = 1_766_250_000;
    const panel = causesOf(
      [
        {
          kind: 'noServer',
          service: '-',
          count: 240,
          points: [
            [t, 0.8],
            [t + 60, 0],
          ],
          phrase: 'traefik_entrypoint_requests_total{code="503"}',
        },
      ],
      [],
    );
    expect(panel.items).toHaveLength(1);
    expect(panel.items[0]).toMatchObject({
      id: 'noServer:-',
      share: 1,
      text: { key: 'integrations.traefik.page.causes.noServer.textAny', values: { n: 240 } },
    });
    expect(panel.items[0]!.link).toBeUndefined();
  });
});
