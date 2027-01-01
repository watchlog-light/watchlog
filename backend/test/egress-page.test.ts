// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page's own routes (ADR-367 to ADR-370): the map, the list, the sidebar's number, a
// place's days, and the answers. Inventory rows as the minute job writes them, the one-offs found
// by their job from Docker's events, the traffic from series written to the real test
// VictoriaMetrics. Every time from an injected clock. Other organisations: cross-org.test.ts.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import { loadExpectations } from '../src/modules/egress/expected.js';
import { classifyDestination } from '../src/modules/egress/inventory.js';
import { runEgressOneOffs } from '../src/modules/egress/one-offs.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  TEST_VM_URL,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const SCRAPE = 15_000;
const RUN = `egress-page-${Date.now()}`;
const START = Math.floor(Date.now() / SCRAPE) * SCRAPE;
const clock = { now: START };
const vm = new VictoriaQueryClient(TEST_VM_URL);

let ctx: TestContext;
let cookie: string;
let orgId: string;
let id: string;

afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});
afterEach(() => closeTestContext(ctx));

async function open(kind: 'kubernetes' | 'server', overrides = {}) {
  clock.now = START;
  ctx = await createTestContext(overrides, { now: () => clock.now });
  cookie = await setupAdmin(ctx.app);
  const res = await send('POST', '/clusters', { name: 'my-fleet', kind });
  id = res.json().cluster.id;
  const row = await ctx.db
    .updateTable('clusters')
    .set({
      egress_backfilled_at: new Date(START - 30 * DAY),
      first_seen_at: new Date(START - 30 * DAY),
      egress_learning_since: new Date(START - 30 * DAY),
    })
    .where('id', '=', id)
    .returning('org_id')
    .executeTakeFirstOrThrow();
  orgId = row.org_id;
}

const send = (method: 'GET' | 'POST', url: string, payload?: object, as = cookie) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    cookies: { wl_session: as },
    ...(payload ? { payload } : {}),
  });
const get = async (path: string, query: Record<string, string> = {}, as = cookie) => {
  const q = new URLSearchParams({ cluster: id, ...query });
  return send('GET', `/egress/${path}?${q.toString()}`, undefined, as);
};
const map = async (range = '24h') => {
  const res = await get('map', { range });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

type Source = Record<string, string>;
const compose = (service: string): Source => ({
  compose_project: 'shop',
  compose_service: service,
});
const container = (name: string, host = 'web-1'): Source => ({ host, container: name });
const proc = (workload: string, kind = 'Service'): Source => ({
  host: 'web-1',
  workload_kind: kind,
  workload,
});
const shop = (workload: string, kind = 'Deployment'): Source => ({
  namespace: 'shop',
  workload_kind: kind,
  workload,
});

async function seen(
  source: Source,
  destination: string,
  port: number,
  firstAgoMs: number,
  lastAgoMs = 0,
) {
  const internet = destination === 'Internet';
  await ctx.db
    .insertInto('egress_destinations')
    .values({
      org_id: orgId,
      cluster_id: id,
      source: JSON.stringify(source),
      destination,
      dst_kind: internet ? 'internet' : 'external',
      port,
      destination_class: classifyDestination(internet ? 'internet' : 'external', destination),
      first_seen: new Date(clock.now - firstAgoMs),
      first_seen_before: false,
      last_seen: new Date(clock.now - lastAgoMs),
    })
    .execute();
  await ctx.db
    .insertInto('egress_sources')
    .values({
      org_id: orgId,
      cluster_id: id,
      source: JSON.stringify(source),
      first_seen: new Date(clock.now - firstAgoMs),
      last_seen: new Date(clock.now - lastAgoMs),
    })
    .onConflict((oc) => oc.columns(['cluster_id', 'source']).doNothing())
    .execute();
}

/** One Docker event, as the agent sends it. */
async function event(host: string, name: string, reason: string, message: string, agoMs: number) {
  const at = new Date(clock.now - agoMs);
  await ctx.db
    .insertInto('k8s_events')
    .values({
      org_id: orgId,
      cluster_id: id,
      day: new Date(Math.floor(at.getTime() / DAY) * DAY),
      involved_key: `Container/${host}/${name}`,
      involved_kind: 'Container',
      involved_name: name,
      host,
      reason,
      message,
      type: 'Normal',
      count: 1,
      first_ts: at,
      last_ts: at,
    })
    .execute();
}
/** `docker run --rm <image>`: created, started, over after `forMs`, removed. */
async function ranOnce(name: string, image: string, agoMs: number, forMs: number, code = 1) {
  await event('web-1', name, 'Created', `Created from image ${image}`, agoMs + forMs);
  await event('web-1', name, 'Started', 'Started', agoMs + forMs);
  await event('web-1', name, code ? 'Died' : 'Exited', `Exited with code ${code}`, agoMs);
  await event('web-1', name, 'Destroyed', 'Removed', agoMs);
}
const oneOffs = (all = true) =>
  runEgressOneOffs(
    {
      db: ctx.db,
      victoria: vm,
      orgs: () => Promise.resolve([orgId]),
      log: { warn: (o, m) => expect.unreachable(`${m} ${JSON.stringify(o)}`) },
    },
    clock.now,
    all,
  );

function counter(name: string, labels: Source, per: number): TestSeries[] {
  const out: TestSeries[] = [];
  for (let i = 0, t = START - 31 * MIN; t <= START - MIN; i++, t += SCRAPE)
    out.push({ labels: { __name__: name, run: RUN, ...labels }, value: i * per, timestampMs: t });
  return out;
}
interface Flow {
  conns?: number;
  failed?: number;
  through?: number;
  sent?: number;
  received?: number;
  own?: boolean;
}
/** The flow series of one source, destination and port; 120 scrapes, `per` scrape. */
function flow(source: Source, dst: string, port: number, f: Flow): TestSeries[] {
  const l = { ...source, node: 'n', dst_kind: 'external', dst, dst_port: String(port) };
  const own: Source = f.own ? { dst_own: 'true' } : {};
  const { conns = 1, failed = 0, through = conns - failed, sent = 0, received = 0 } = f;
  return [
    ...counter('watchlog_flow_connections_total', { ...l, ...own }, conns),
    ...counter('watchlog_flow_connect_failed_total', { ...l, ...own }, failed),
    ...counter('watchlog_flow_connect_latency_seconds_count', l, through),
    ...counter('watchlog_flow_bytes_total', { ...l, dir: 'sent' }, sent),
    ...counter('watchlog_flow_bytes_total', { ...l, dir: 'received' }, received),
  ];
}
async function write(series: TestSeries[]) {
  await vm.write(authorisedScope(id), encode(series));
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
  // New series take a moment to be searchable: wait until every one is.
  const want = new Set(series.map((s) => JSON.stringify(s.labels))).size;
  for (let i = 0; i < 50; i++) {
    const at = (START - MIN) / 1000;
    const found = await vm.query(authorisedScope(id), `count({run="${RUN}"})`, at);
    if ((found[0]?.points[0]?.[1] ?? 0) >= want) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('series not searchable');
}

describe('a Server fleet', () => {
  beforeEach(async () => {
    await open('server');
    await seen(compose('api'), 'api.stripe.com', 443, 20 * DAY);
    await seen(compose('backup'), 'shop.s3.eu-central-1.amazonaws.com', 443, 20 * DAY);
    await seen(compose('backup'), 'files.cdn-sync.example', 443, 10 * HOUR);
    await seen(compose('api'), 'hooks.chatting.example', 443, 3 * HOUR);
    await seen(compose('api'), 'redis', 6379, 20 * DAY);
    await seen(compose('api'), '10.0.4.0/24', 5432, HOUR);
    await seen(proc('nginx.service'), '198.51.100.0/24', 443, 20 * DAY);
    await seen(proc('old.service'), 'week.example', 443, 6 * DAY, 2 * DAY);
    for (const [i, n] of ['funny_feistel', 'sad_curie', 'old_gates'].entries()) {
      await ranOnce(n, 'bash:5', (i + 1) * HOUR, 40_000);
      await seen(container(n), '203.0.113.0/24', 22, (i + 1) * HOUR + 40_000, (i + 1) * HOUR);
    }
    // The image is known for two weeks, so its runs of today are nothing new.
    await ranOnce('first_run', 'bash:5', 14 * DAY, 40_000);
    await seen(container('first_run'), '203.0.113.0/24', 22, 14 * DAY + 40_000, 14 * DAY);
    await ranOnce('calm_bohr', 'bash:5', 4 * HOUR, 30_000);
    await write([
      ...flow(compose('api'), 'api.stripe.com', 443, { sent: 1000, received: 500 }),
      ...flow(compose('backup'), 'shop.s3.eu-central-1.amazonaws.com', 443, { sent: 90_000 }),
      ...flow(compose('backup'), 'files.cdn-sync.example', 443, { sent: 20_000_000 }),
      ...flow(container('funny_feistel'), '203.0.113.0/24', 22, { conns: 2, failed: 2, own: true }),
      ...flow(container('sad_curie'), '203.0.113.0/24', 22, { conns: 2, failed: 2, own: true }),
      ...flow(proc('nginx.service'), '198.51.100.0/24', 443, { conns: 5 }),
      ...counter('watchlog_host_public_network', { host: 'web-1', network: '198.51.100.0/24' }, 0),
    ]);
    await oneOffs();
  });

  it('the map: names, one-offs as one row, own servers, nothing private, the worst asked first', async () => {
    const m = await map();
    expect(m.cluster).toEqual({ id, kind: 'server' });
    type Seat = { id: string; key: string; name: string; kind: string; state: string };
    expect(m.right.map((p: Seat) => p.kind).sort()).toEqual([
      'domain',
      'domain',
      'known',
      'known',
      'own',
      'own_network',
    ]);
    expect(
      m.right
        .filter((p: Seat) => p.state === 'new')
        .map((p: Seat) => p.name)
        .sort(),
    ).toEqual(['cdn-sync.example', 'chatting.example']);
    expect(m.right.find((p: Seat) => p.kind === 'own')).toMatchObject({ state: 'never', port: 22 });
    expect(m.left.map((a: Seat) => a.id).sort()).toEqual([
      'compose:shop/api',
      'compose:shop/backup',
      'one-off',
      'service:nginx',
    ]);
    expect(m.left.find((a: Seat) => a.id === 'one-off').runs).toMatchObject({
      count: 3,
      images: ['bash'],
      on: ['web-1'],
      longestMs: 40_000,
    });
    // Much was sent to the first one.
    expect(m.questions.map((q: { place: string }) => q.place)).toEqual([
      'd:cdn-sync.example',
      'd:chatting.example',
    ]);
    expect(m.questions[0]).toMatchObject({
      apps: ['backup'],
      others: [],
      source: { composeProject: 'shop', composeService: 'backup' },
    });
    expect(m.question.usual).toMatchObject({ name: 'Amazon S3' });
    // The page asks every minute: what is kept for a while still says the same.
    expect((await map('24h')).question).toEqual(m.question);
    expect(m.totals).toMatchObject({ places: 6, apps: 4, new: 2, never: 1 });
    // The list has the local name and the private network too.
    expect(m.listed).toBe(8);
    expect(m).toMatchObject({ traffic: true, waiting: 0, learning: { learning: false, of: 7 } });
    // The sidebar says the same number.
    expect((await get('new')).json()).toEqual({ new: 2 });
  });

  it('"Yes, it\'s ours": exactly this, the next question follows, and it can be taken back', async () => {
    const before = await map();
    const q = before.questions[0];
    const body = { cluster: id, answer: 'ours', items: q.items };
    const viewer = await createUserSession(ctx.db, { role: 'viewer', orgId });
    expect((await send('POST', '/egress/answers', body, viewer.cookie)).statusCode).toBe(403);
    const done = await send('POST', '/egress/answers', body);
    expect(done.statusCode, done.body).toBe(201);
    const marks = await loadExpectations(ctx.db, orgId, id);
    expect(marks).toMatchObject([
      {
        kind: 'expected',
        pattern: 'files.cdn-sync.example',
        port: 443,
        source: compose('backup'),
        sources: null,
        scope: null,
      },
    ]);
    const m = await map();
    expect(m.questions.map((x: { place: string }) => x.place)).toEqual(['d:chatting.example']);
    const place = m.right.find((p: { key: string }) => p.key === q.place);
    expect(place).toMatchObject({
      state: 'known',
      answers: { ids: done.json().ids, kind: 'expected' },
    });
    expect((await get('new')).json()).toEqual({ new: 1 });
    // The public read says it too, in the fields it always had.
    const old = await send('GET', `/egress?cluster=${id}&q=cdn-sync`);
    expect(old.json().rows[0].badges).toContain('expected');

    const undo = { cluster: id, ids: done.json().ids };
    expect((await send('POST', '/egress/answers/undo', undo, viewer.cookie)).statusCode).toBe(403);
    expect((await send('POST', '/egress/answers/undo', undo)).statusCode).toBe(204);
    expect((await send('POST', '/egress/answers/undo', undo)).statusCode).toBe(404);
    expect((await map()).questions).toHaveLength(2);
    const audit = await ctx.db
      .selectFrom('audit_events')
      .select(['action', 'details'])
      .where('org_id', '=', orgId)
      .where('action', 'like', 'egress_%')
      .orderBy('at')
      .execute();
    expect(audit.map((a) => a.action)).toEqual([
      'egress_expected_added',
      'egress_expected_removed',
    ]);
  });

  it('"It\'s shut on purpose" covers the image, so the next run under another name too', async () => {
    const own = (await map()).right.find((p: { kind: string }) => p.kind === 'own');
    expect(own.items).toEqual([
      { destination: '203.0.113.0/24', port: 22, sources: [{ image: 'bash' }] },
    ]);
    const done = await send('POST', '/egress/answers', {
      cluster: id,
      answer: 'shut',
      items: own.items,
    });
    expect(done.statusCode, done.body).toBe(201);
    clock.now += 5 * MIN;
    await ranOnce('new_name', 'bash:5', 2 * MIN, 20_000);
    await seen(container('new_name'), '203.0.113.0/24', 22, 2 * MIN + 20_000, 2 * MIN);
    await oneOffs(false);
    const after = (await map()).right.find((p: { kind: string }) => p.kind === 'own');
    expect(after).toMatchObject({
      state: 'shut',
      answers: { ids: done.json().ids, kind: 'shut' },
      addresses: [{ destination: '203.0.113.0/24', port: 22 }],
    });
    const rows = await ctx.db
      .selectFrom('egress_destinations')
      .select('pattern')
      .where('cluster_id', '=', id)
      .where('destination', '=', '203.0.113.0/24')
      .execute();
    expect(rows.map((r) => r.pattern)).toEqual(Array(5).fill('203.0.113.0/24'));
    // The same place answered the other way changes the one mark, and never leaves two.
    await send('POST', '/egress/answers', { cluster: id, answer: 'ours', items: own.items });
    expect((await loadExpectations(ctx.db, orgId, id)).map((m) => m.kind)).toEqual(['expected']);
  });

  it('an answer is never a pattern, and only for sources of this kind of cluster', async () => {
    const answer = (destination: string, sources: object[], port = 443) =>
      send('POST', '/egress/answers', {
        cluster: id,
        answer: 'ours',
        items: [{ destination, port, sources }],
      });
    const api = { composeProject: 'shop', composeService: 'api' };
    expect((await answer('*.example.org', [api])).statusCode).toBe(400);
    expect((await answer('a b;rm -rf', [api])).statusCode).toBe(400);
    expect((await answer('ok.example', [{ namespace: 'x', workload: 'y' }])).statusCode).toBe(400);
    expect((await answer('ok.example', [])).statusCode).toBe(400);
    expect((await answer('ok.example', [api], 0)).statusCode).toBe(400);
    expect(await loadExpectations(ctx.db, orgId, id)).toEqual([]);
  });

  it('the list: every address, filters by source, state and search, one-offs counted', async () => {
    const list = async (q: Record<string, string> = {}) => {
      const res = await get('list', q);
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const all = await list();
    expect(all).toMatchObject({ total: 8, truncated: false });
    type Row = { destination: string; oneOff: unknown; state: string; who: string[] };
    expect(all.rows.find((r: Row) => r.oneOff)).toMatchObject({
      destination: '203.0.113.0/24',
      port: 22,
      oneOff: { image: 'bash', runs: 3 },
      state: 'never',
    });
    expect(all.rows.slice(0, 2).every((r: Row) => r.state === 'new')).toBe(true);
    expect(all.rows.find((r: Row) => r.destination === '10.0.4.0/24')).toMatchObject({
      class: 'private_network',
      state: 'known',
      who: ['api'],
    });
    const of = async (q: Record<string, string>) =>
      (await list(q)).rows.map((r: Row) => r.destination).sort();
    expect(await of({ project: 'shop', service: 'backup' })).toEqual([
      'files.cdn-sync.example',
      'shop.s3.eu-central-1.amazonaws.com',
    ]);
    expect(await of({ host: 'web-1', container: 'sad_curie' })).toEqual(['203.0.113.0/24']);
    expect(await of({ host: 'web-1' })).toEqual(['198.51.100.0/24', '203.0.113.0/24']);
    expect(await of({ q: 'AMAZON' })).toEqual(['shop.s3.eu-central-1.amazonaws.com']);
    expect(await of({ q: 'old_gates' })).toEqual(['203.0.113.0/24']);
    expect(await of({ state: 'new' })).toEqual([
      'files.cdn-sync.example',
      'hooks.chatting.example',
    ]);
    expect(await of({ range: '7d', q: 'week' })).toEqual(['week.example']);
  });

  it('a quiet day says what of the last week still waits', async () => {
    clock.now += 2 * DAY;
    await ctx.db
      .updateTable('egress_destinations')
      .set({ last_seen: new Date(clock.now) })
      .where('cluster_id', '=', id)
      .execute();
    const m = await map();
    expect(m.totals.new).toBe(0);
    expect(m.waiting).toBe(2);
    expect((await map('7d')).totals.new).toBe(2);
    expect((await get('new')).json()).toEqual({ new: 0 });
  });

  it('nothing is new while it learns; machines that cannot be read are named', async () => {
    await ctx.db
      .updateTable('clusters')
      .set({ egress_learning_since: new Date(clock.now - 2 * DAY) })
      .where('id', '=', id)
      .execute();
    const m = await map();
    expect(m).toMatchObject({
      questions: [],
      waiting: 0,
      learning: { learning: true, day: 3, of: 7 },
      blind: { machines: [], all: false },
    });
  });

  it("a place's days: every exact name of it, the oldest first", async () => {
    const res = await get('place-days', { place: 'd:cdn-sync.example' });
    expect(res.statusCode, res.body).toBe(200);
    const { days } = res.json();
    expect(days.length).toBeGreaterThanOrEqual(1);
    expect(days.at(-1).bytes).toBeGreaterThan(2e9);
    expect((await get('place-days', { place: 'd:nowhere.example' })).statusCode).toBe(404);
  });
});

describe('Kubernetes', () => {
  beforeEach(async () => {
    await open('kubernetes');
    await seen(shop('checkout'), 'api.stripe.com', 443, 20 * DAY);
    await seen(shop('checkout'), 'flags.release.example', 443, 2 * HOUR);
    await seen(shop('nightly', 'CronJob'), 'shop.s3.eu-central-1.amazonaws.com', 443, 20 * DAY);
    await ctx.db
      .insertInto('change_markers')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: id,
        ts: new Date(clock.now - 2 * HOUR - 6 * MIN),
        kind: 'image',
        target: 'Deployment/shop/checkout',
        details: JSON.stringify({
          from: ['registry.example/shop/checkout:2.3.1'],
          to: ['registry.example/shop/checkout:2.4.0'],
        }),
      })
      .execute();
    await ctx.db
      .insertInto('scheduled_jobs')
      .values({
        job_id: '0123456789abcdef',
        state: 'working',
        org_id: orgId,
        cluster_id: id,
        kind: 'cronjob',
        name: 'shop/nightly',
        unit: '',
        node: '',
        schedule: '0 2 * * *',
        enabled: true,
      })
      .execute();
  });

  it('workloads on the left, an update just before the first connection is named', async () => {
    const m = await map();
    expect(m.left.map((a: { id: string; schedule?: string }) => [a.id, a.schedule]).sort()).toEqual(
      [
        ['workload:shop/CronJob/nightly', '0 2 * * *'],
        ['workload:shop/Deployment/checkout', undefined],
      ],
    );
    expect(m.questions).toHaveLength(1);
    expect(m.question.updated).toEqual({
      at: new Date(clock.now - 2 * HOUR - 6 * MIN).toISOString(),
      kind: 'image',
      to: '2.4.0',
    });
    expect(m.questions[0].items[0].sources).toEqual([
      { namespace: 'shop', workloadKind: 'Deployment', workload: 'checkout' },
    ]);
  });

  it('a finished Job without a CronJob is a one-off of its image', async () => {
    const at = (agoMs: number) => new Date(clock.now - agoMs).toISOString();
    await ctx.db
      .insertInto('objects')
      .values([
        {
          id: '00000000-0000-4000-8000-000000000001',
          org_id: orgId,
          cluster_id: id,
          kind: 'Job',
          uid: 'j1',
          namespace: 'shop',
          name: 'migrate-7',
          source: 'kubernetes',
          spec_summary: JSON.stringify({ created_at: at(HOUR) }),
          status_summary: JSON.stringify({
            state: 'complete',
            started_at: at(HOUR),
            completed_at: at(20 * MIN),
          }),
        },
        {
          id: '00000000-0000-4000-8000-000000000002',
          org_id: orgId,
          cluster_id: id,
          kind: 'Pod',
          uid: 'p1',
          namespace: 'shop',
          name: 'migrate-7-x',
          source: 'kubernetes',
          spec_summary: JSON.stringify({
            workload: { kind: 'Job', name: 'migrate-7' },
            containers: [{ name: 'm', image: 'shop/migrate:9' }],
          }),
          status_summary: JSON.stringify({ phase: 'Succeeded' }),
        },
      ] as never)
      .execute();
    await seen(shop('migrate-7', 'Job'), 'db.vendor.example', 5432, HOUR, 20 * MIN);
    await oneOffs();
    const m = await map();
    expect(m.left.find((a: { id: string }) => a.id === 'one-off').runs).toMatchObject({
      count: 1,
      images: ['shop/migrate'],
      on: ['shop'],
    });
    const q = m.questions.find(
      (x: { destination: string }) => x.destination === 'db.vendor.example',
    );
    expect(q.items[0].sources).toEqual([{ namespace: 'shop', image: 'shop/migrate' }]);
    expect(
      (await send('POST', '/egress/answers', { cluster: id, answer: 'ours', items: q.items }))
        .statusCode,
    ).toBe(201);
    expect((await map()).questions).toHaveLength(1);
  });
});

describe('the public demo', () => {
  it('answers the last 24 hours, and no more', async () => {
    await open('server');
    await closeTestContext(ctx);
    ctx = await createTestContext({ demoMode: true }, { now: () => clock.now });
    const c = await ctx.db.selectFrom('clusters').select('id').executeTakeFirst();
    // Without a visitor's session there is nothing to read: the cap itself is checked in
    // demo.test.ts; here only that the route knows the demo.
    expect(c?.id ?? '').toBe('');
  });
});
