// SPDX-License-Identifier: AGPL-3.0-only
// PHP-FPM's page on one scroll (1.7): from the pool's status page (service=<id>) and what the
// agents read where PHP-FPM runs (watchlog_phpfpm_*{<owner>}: the slow and error logs counted,
// workers' memory, the connections they hold; shapes from PHP-FPM 8.3 in the lab). A pool out
// of workers, its workers holding every connection a monitored MySQL allows, is the hero's
// sentence, the flow's red nodes, the first slow script, the first cause and the pool's drawer,
// with the same numbers, on Kubernetes; a server's PHP-FPM, healthy, is calm.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  TEST_VM_URL,
  closeTestContext,
  createTestContext,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = `phpfpm-one-${Date.now()}`;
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

async function app(clusterId: string, type: string, target: object) {
  const r = await api('POST', '/applications', { clusterId, type, target });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().application.id as string;
}

type Panel = { id: string; kind: string; state: string; [k: string]: unknown };
type Hero = {
  severity: string;
  sentence: { key: string; values?: Record<string, unknown> };
  cause?: { key: string; values?: Record<string, unknown> }[];
  open?: { kind: string; id: string };
  numbers: { id: string; value: number | null; of?: number | null }[];
};

const panels = async (id: string, tab: string, extra = '') =>
  (await api('GET', `/applications/${id}/panels?tab=${tab}&range=3600${extra}`)).json()
    .panels as Panel[];
const kind = <T = Panel>(ps: Panel[], k: string) => ps.find((p) => p.kind === k) as T;

const FULL_AT = 80;
const DB = '10.244.1.7:3306';

/** The status page's series and the node's, for one pool of 8 workers. */
async function fpmData(
  clusterId: string,
  id: string,
  owner: Record<string, string>,
  broken: boolean,
) {
  const s = (x: Record<string, string>) => ({
    service: id,
    service_type: 'php-fpm',
    member: 'www',
    pool: 'www',
    ...x,
  });
  const o = (x: Record<string, string>) => ({ ...owner, ...x });
  const full = (i: number) => broken && i >= FULL_AT;
  await Promise.all([
    write(clusterId, 'watchlog_phpfpm_processes', s({ state: 'active' }), (i) => (full(i) ? 8 : 2)),
    write(clusterId, 'watchlog_phpfpm_processes', s({ state: 'idle' }), (i) => (full(i) ? 0 : 6)),
    write(clusterId, 'watchlog_phpfpm_listen_queue', s({}), (i) => (full(i) ? 34 : 0)),
    write(clusterId, 'watchlog_phpfpm_listen_queue_length', s({}), () => 4096),
    write(clusterId, 'watchlog_phpfpm_max_children_reached_total', s({}), (i) =>
      full(i) ? i - FULL_AT + 1 : 0,
    ),
    write(clusterId, 'watchlog_phpfpm_accepted_connections_total', s({}), (i) => i * 60),
    write(clusterId, 'watchlog_phpfpm_slow_requests_total', s({}), (i) =>
      full(i) ? (i - FULL_AT) * 8 : 0,
    ),
    write(clusterId, 'watchlog_phpfpm_info', s({ pm: 'static' }), () => 1),
    ...(
      [
        ['0.5', 0.04, 2.1],
        ['0.95', 0.2, 2.4],
        ['1', 0.4, 3.0],
      ] as const
    ).map(([qn, ok, bad]) =>
      write(clusterId, 'watchlog_phpfpm_request_duration_seconds', s({ quantile: qn }), (i) =>
        full(i) ? bad : ok,
      ),
    ),
    write(clusterId, 'watchlog_phpfpm_busy_workers', s({ script: 'index.php' }), (i) =>
      full(i) ? 8 : 2,
    ),
    // The node: workers, memory, the connections they hold, the slow log.
    write(clusterId, 'watchlog_phpfpm_workers_running', o({ pool: 'www' }), () => 8),
    write(clusterId, 'watchlog_phpfpm_workers_memory_bytes', o({ pool: 'www' }), () => 8 * 24e6),
    write(clusterId, 'watchlog_phpfpm_worker_memory_max_bytes', o({ pool: 'www' }), () => 26e6),
    write(clusterId, 'watchlog_phpfpm_workers_started_total', o({ pool: 'www' }), (i) =>
      Math.floor(i / 20),
    ),
    write(
      clusterId,
      'watchlog_phpfpm_worker_connections',
      o({
        dest: DB,
        dst_kind: 'workload',
        dst_namespace: 'shop',
        dst_workload_kind: 'StatefulSet',
        dst_workload: 'mysql',
        dst_port: '3306',
      }),
      (i) => (full(i) ? 6 : 1),
    ),
    write(
      clusterId,
      'watchlog_phpfpm_slow_requests_logged_total',
      o({ pool: 'www', script: 'index.php', function: 'query', kind: 'database' }),
      (i) => (full(i) ? (i - FULL_AT) * 6 : 0),
    ),
    write(
      clusterId,
      'watchlog_phpfpm_slow_requests_logged_total',
      o({ pool: 'www', script: 'index.php', function: 'file_get_contents', kind: 'network' }),
      (i) => (full(i) ? (i - FULL_AT) * 1 : 0),
    ),
    write(
      clusterId,
      'watchlog_phpfpm_log_events_total',
      o({ pool: 'www', event: 'max_children' }),
      (i) => (full(i) ? i - FULL_AT + 1 : 0),
    ),
    write(
      clusterId,
      'watchlog_phpfpm_log_events_total',
      o({ pool: 'www', event: 'recycled' }),
      (i) => Math.floor(i / 20),
    ),
    write(
      clusterId,
      'watchlog_phpfpm_log_info',
      o({ path: 'stdout and stderr', state: 'reading', log: 'both' }),
      () => 1,
    ),
    write(clusterId, 'watchlog_phpfpm_read_seconds_total', o({}), (i) => i * 0.001),
  ]);
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

const K8S_OWNER = { namespace: 'shop', workload_kind: 'Deployment', workload: 'storefront' };

describe("PHP-FPM's page on one scroll", () => {
  it('says the pool out of workers and what they hold, the same way in every place', async () => {
    const k8s = await cluster('prod', 'kubernetes');
    const id = await app(k8s.id, 'php-fpm', {
      kind: 'workload',
      ...K8S_OWNER,
      port: 9000,
    });
    const db = await app(k8s.id, 'mysql', {
      kind: 'workload',
      namespace: 'shop',
      workload_kind: 'StatefulSet',
      workload: 'mysql',
      port: 3306,
    });
    await fpmData(k8s.id, id, K8S_OWNER, true);
    const dbs = { service: db, service_type: 'mysql', member: 'mysql-0' };
    await write(k8s.id, 'watchlog_mysql_threads_connected', dbs, (i) => (i >= FULL_AT ? 6 : 2));
    await write(k8s.id, 'watchlog_mysql_setting', { ...dbs, name: 'max_connections' }, () => 6);
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    // The release before the queue began, and the fix after: only the release is red.
    const queueAt = NOW - 30 * MIN + FULL_AT * 15_000;
    for (const [at, title] of [
      [queueAt - 60_000, 'storefront 5.2.0 rolled out'],
      [NOW - MIN, 'storefront 5.2.1 rolled out: the lock is taken after pricing'],
    ] as const)
      await ctx.db
        .insertInto('change_markers')
        .values({
          id: newId(),
          cluster_id: k8s.id,
          ts: new Date(at),
          kind: 'external',
          target: 'Deployment/shop/storefront',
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
    expect(hero.sentence).toMatchObject({
      key: 'integrations.php-fpm.page.hero.outOfWorkers',
      values: { name: 'www' },
    });
    expect(hero.cause?.[0]).toMatchObject({
      key: 'integrations.php-fpm.page.hero.allBusy',
      values: { busy: 8, of: 8, queue: 34 },
    });
    expect(hero.cause?.map((c) => c.key)).toContain('integrations.php-fpm.page.hero.holdFull');
    expect(hero.open).toMatchObject({ kind: 'workload', id: 'shop/StatefulSet/mysql' });
    expect(hero.cause?.at(-1)).toMatchObject({
      key: 'integrations.php-fpm.page.hero.sinceAfter',
      values: { change: 'storefront 5.2.0 rolled out' },
    });
    const pills = (
      page.find((p) => p.kind === 'chart') as unknown as {
        markers: { kind: string; text: { values: { title?: string } }; severity?: string }[];
      }
    ).markers
      .filter((m) => m.kind === 'rollout')
      .map((m) => [m.text.values.title, m.severity]);
    expect(pills).toEqual([
      ['storefront 5.2.0 rolled out', 'critical'],
      ['storefront 5.2.1 rolled out: the lock is taken after pricing', 'info'],
    ]);

    // One source per number: the hero's are the chart's last points.
    const chart = kind<{
      views: { id: string; series: { id: string; points: [number, number | null][] }[] }[];
    }>(page, 'chart');
    expect(chart.views.map((x) => x.id)).toEqual(['workers', 'requests', 'time', 'memory']);
    const last = (view: string, sid: string) =>
      [...chart.views.find((x) => x.id === view)!.series.find((x) => x.id === sid)!.points]
        .reverse()
        .find((p) => p[1] !== null)?.[1] ?? null;
    expect(hero.numbers.find((n) => n.id === 'busy')).toMatchObject({ value: 8, of: 8 });
    expect(hero.numbers.find((n) => n.id === 'busy')!.value).toBe(last('workers', 'busy'));
    expect(hero.numbers.find((n) => n.id === 'p95')!.value).toBe(last('time', 'p95'));
    expect(hero.numbers.find((n) => n.id === 'queue')!.value).toBe(last('workers', 'queue'));

    // 01: index.php → www → mysql, the pool and the database red.
    const flow = kind<{
      left: { id: string }[];
      middle: { id: string; severity?: string }[];
      right: { id: string; name: string; severity?: string; app?: { id: string } }[];
      links: { from: string; to: string }[];
    }>(page, 'sankey');
    expect(flow.left[0]!.id).toBe('script index.php');
    expect(flow.middle[0]).toMatchObject({ id: 'pool www', severity: 'critical' });
    expect(flow.right[0]).toMatchObject({ name: 'mysql', severity: 'critical', app: { id: db } });
    expect(flow.links).toContainEqual(
      expect.objectContaining({ from: 'pool www', to: `dest ${DB}` }),
    );

    // 02: index.php first, in query(); 03: waiting on the database first, with since.
    const rows = kind<{
      rows: { id: string; severity?: string; sub?: string; pill: { text: { key: string } } }[];
    }>(page, 'rows');
    expect(rows.rows[0]).toMatchObject({ id: 'index.php', severity: 'critical' });
    expect(rows.rows[0]!.pill.text.key).toBe('integrations.php-fpm.page.slow.kind.database');
    expect(rows.rows[0]!.sub).toMatch(/\(\)$/);
    const causes = kind<{ items: { id: string; share: number; since: number | null }[] }>(
      page,
      'causes',
    );
    expect(causes.items[0]!.id).toBe('database:mysql');
    expect(causes.items[0]!.share).toBeGreaterThan(0.8);
    expect(causes.items[0]!.since).not.toBeNull();

    // The pool's drawer starts with the same cause and share.
    const drawer = await panels(id, 'pool', `&pool=${encodeURIComponent('pool www')}`);
    const dc = kind<{ items: { id: string; share: number }[] }>(drawer, 'causes');
    expect(dc.items[0]).toMatchObject({ id: causes.items[0]!.id, share: causes.items[0]!.share });
    const script = await panels(id, 'script', '&script=index.php');
    expect(JSON.stringify(script)).toContain('query()');

    // The old tabs and the new views all answer; Setup says what is read.
    for (const tab of ['overview', 'requests', 'pools', 'slow', 'memory', 'restarts', 'connection'])
      expect(
        (await api('GET', `/applications/${id}/panels?tab=${tab}&range=3600`)).statusCode,
      ).toBe(200);
    const setup = await panels(id, 'connection');
    expect(setup[0]!.id).toBe('reads');
    expect(JSON.stringify(page)).not.toContain('secret');
  });

  it("is calm on a server's PHP-FPM that has workers to spare", async () => {
    const srv = await cluster('web-01', 'server');
    const owner = { host: 'web-01', workload_kind: 'Service', workload: 'php8.2-fpm' };
    const id = await app(srv.id, 'php-fpm', {
      kind: 'native',
      host: 'web-01',
      source: 'service',
      workload: 'php8.2-fpm',
      port: 9000,
    });
    await fpmData(srv.id, id, owner, false);
    await write(
      srv.id,
      'watchlog_phpfpm_pool_setting',
      { ...owner, pool: 'www', setting: 'pm.max_children' },
      () => 8,
    );
    await fetch(`${TEST_VM_URL}/internal/force_flush`);
    const page = await panels(id, 'page');
    const hero = kind<Hero>(page, 'hero');
    expect(hero.severity).toBe('ok');
    expect(hero.sentence.key).toBe('integrations.php-fpm.page.hero.healthy');
    expect(hero.numbers).toHaveLength(4);
    expect(JSON.stringify(page)).not.toContain('"severity":"critical"');
    expect(kind<{ items: unknown[]; quiet?: unknown }>(page, 'causes').quiet).toBeTruthy();
    const drawer = await panels(id, 'pool', '&pool=www');
    expect(JSON.stringify(drawer)).toContain('pm.max_children');
  });
});
