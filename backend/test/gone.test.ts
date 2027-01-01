// SPDX-License-Identifier: AGPL-3.0-only
// GET /api/v1/clusters/:id/gone (ADR-367): what a container, a pod, a workload or a service was
// that no longer exists, from Docker's events, the deleted objects and the egress inventory; what
// isn't known is null, and nothing at all is 404. Every time from an injected clock. Other
// organisations: test/isolation/cross-org.test.ts ("egress page").
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { classifyDestination } from '../src/modules/egress/inventory.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Midday of today (events have a table part per day), so that "that day" is one day. */
const NOW = Math.floor(Date.now() / DAY) * DAY + 12 * HOUR;

let ctx: TestContext;
let cookie: string;
let orgId: string;
let id: string;
afterEach(() => closeTestContext(ctx));

async function open(kind: 'kubernetes' | 'server') {
  ctx = await createTestContext({}, { now: () => NOW });
  cookie = await setupAdmin(ctx.app);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clusters',
    cookies: { wl_session: cookie },
    payload: { name: 'c', kind },
  });
  id = res.json().cluster.id;
  orgId = (
    await ctx.db
      .selectFrom('clusters')
      .select('org_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  ).org_id;
}
const gone = (query: Record<string, string>) =>
  ctx.app.inject({
    method: 'GET',
    url: `/api/v1/clusters/${id}/gone`,
    query,
    cookies: { wl_session: cookie },
  });
const was = async (query: Record<string, string>) => {
  const res = await gone(query);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

async function event(key: string, reason: string, message: string, at: number) {
  const [kind, host, name] = key.split('/') as [string, string, string];
  await ctx.db
    .insertInto('k8s_events')
    .values({
      org_id: orgId,
      cluster_id: id,
      day: new Date(Math.floor(at / DAY) * DAY),
      involved_key: key,
      involved_kind: kind,
      involved_name: name,
      host,
      reason,
      message,
      type: 'Normal',
      count: 1,
      first_ts: new Date(at),
      last_ts: new Date(at),
    })
    .execute();
}
async function ran(
  name: string,
  o: { at: number; ms?: number; image?: string; code?: number; before?: string[] },
) {
  const key = `Container/web-1/${name}`;
  const { at, ms = 40_000, image = 'bash:5', code = 1 } = o;
  await event(key, 'Created', `Created from image ${image}`, at);
  await event(key, 'Started', 'Started', at);
  for (const reason of o.before ?? []) await event(key, reason, reason, at + ms - 1000);
  await event(key, code ? 'Died' : 'Exited', `Exited with code ${code}`, at + ms);
  await event(key, 'Destroyed', 'Removed', at + ms);
}
async function talked(
  source: Record<string, string>,
  destinations: [string, number][],
  at: number,
  oneOff?: string,
) {
  for (const [destination, port] of destinations)
    await ctx.db
      .insertInto('egress_destinations')
      .values({
        org_id: orgId,
        cluster_id: id,
        source: JSON.stringify(source),
        destination,
        dst_kind: 'external',
        port,
        destination_class: classifyDestination('external', destination),
        first_seen: new Date(at),
        last_seen: new Date(at + 20_000),
      })
      .execute();
  await ctx.db
    .insertInto('egress_sources')
    .values({
      org_id: orgId,
      cluster_id: id,
      source: JSON.stringify(source),
      first_seen: new Date(at),
      last_seen: new Date(at + 20_000),
      ...(oneOff
        ? { image: oneOff, one_off: true, ran_from: new Date(at), ran_to: new Date(at + 40_000) }
        : {}),
    })
    .execute();
}
async function object(o: {
  kind: string;
  namespace?: string;
  name: string;
  node?: string;
  spec: object;
  status: object;
  deletedAt?: number;
}) {
  await ctx.db
    .insertInto('objects')
    .values({
      id: newId(),
      org_id: orgId,
      cluster_id: id,
      kind: o.kind,
      uid: newId(),
      namespace: o.namespace ?? '',
      name: o.name,
      node: o.node ?? '',
      source: o.kind === 'DockerContainer' ? 'docker' : 'kubernetes',
      spec_summary: JSON.stringify(o.spec),
      status_summary: JSON.stringify(o.status),
      deleted_at: o.deletedAt ? new Date(o.deletedAt) : null,
    })
    .execute();
}
const iso = (t: number) => new Date(t).toISOString();

describe('a container', () => {
  const ask = { kind: 'container', host: 'web-1', name: 'funny_feistel' };

  it('how long it ran, its image, how it ended, what it tried and how many more there were', async () => {
    await open('server');
    const at = NOW - DAY;
    await ran('funny_feistel', { at });
    for (let i = 0; i < 24; i++) await ran(`other_${i}`, { at: at + i * MIN });
    // Not like it: another image, and another day.
    await ran('db', { at, image: 'postgres:17' });
    await ran('old', { at: at - 2 * DAY });
    await talked(
      { host: 'web-1', container: 'funny_feistel' },
      [
        ['203.0.113.0/24', 22],
        ['api.stripe.com', 443],
      ],
      at,
      'bash',
    );
    expect(await was(ask)).toEqual({
      name: 'funny_feistel',
      where: 'web-1',
      workloadKind: null,
      image: 'bash:5',
      compose: null,
      owner: null,
      from: iso(at),
      to: iso(at + 40_000),
      ranMs: 40_000,
      end: { how: 'exited', code: 1 },
      tried: {
        count: 2,
        places: [
          { key: 'p:stripe-payments', name: 'Stripe', kind: 'known', port: 443, through: null },
          {
            key: 'n:203.0.113.0/24',
            name: '203.0.113.0/24',
            kind: 'network',
            port: 22,
            through: null,
          },
        ],
      },
      alike: 24,
      onMap: { range: '7d', runs: 1 },
    });
  });

  it('says who ended it: a stop, a signal, or no memory left', async () => {
    await open('server');
    const at = NOW - HOUR;
    await ran('a', { at, code: 143, before: ['Stopped'] });
    await ran('b', { at, code: 137 });
    await ran('c', { at, code: 137, before: ['OOMKilled'] });
    await ran('d', { at, code: 0 });
    const end = async (name: string) => (await was({ ...ask, name })).end;
    expect(await end('a')).toEqual({ how: 'stopped', code: 143 });
    expect(await end('b')).toEqual({ how: 'killed', code: 137 });
    expect(await end('c')).toEqual({ how: 'memory', code: 137 });
    expect(await end('d')).toEqual({ how: 'exited', code: 0 });
  });

  it('a Compose service: no "more like it", and its service as what talked', async () => {
    await open('server');
    await object({
      kind: 'DockerContainer',
      name: 'shop-api-1',
      node: 'web-1',
      spec: {
        image: 'shop/api:2',
        compose_project: 'shop',
        compose_service: 'api',
        created_at: (NOW - 3 * DAY) / 1000,
      },
      status: { state: 'running', started_at: iso(NOW - 3 * DAY) },
      deletedAt: NOW - HOUR,
    });
    await talked({ compose_project: 'shop', compose_service: 'api' }, [['db.example', 1]], NOW);
    expect(await was({ ...ask, name: 'shop-api-1' })).toMatchObject({
      image: 'shop/api:2',
      compose: { project: 'shop', service: 'api' },
      ranMs: 3 * DAY - HOUR,
      end: null,
      tried: { count: 1 },
      alike: 0,
      onMap: null,
    });
  });

  it('404 when nothing is kept, and while it is still there', async () => {
    await open('server');
    expect((await gone(ask)).statusCode).toBe(404);
    await object({
      kind: 'DockerContainer',
      name: 'funny_feistel',
      node: 'web-1',
      spec: { image: 'bash:5' },
      status: { state: 'running' },
    });
    expect((await gone(ask)).statusCode).toBe(404);
    expect((await gone({ kind: 'container', name: 'x' })).statusCode).toBe(400);
    expect((await gone({ kind: 'pod', namespace: 'x', name: 'x' })).statusCode).toBe(404);
  });
});

describe('a service and a process group', () => {
  it('when it was last seen, and where it talked', async () => {
    await open('server');
    await talked(
      { host: 'web-1', workload_kind: 'ProcessGroup', workload: 'miner' },
      [['pool.example', 3333]],
      NOW - DAY,
    );
    await event('Service/web-1/old.service', 'Stopped', 'Stopped', NOW - 9 * DAY);
    const of = (workloadKind: string, name: string) =>
      was({ kind: 'workload', host: 'web-1', workloadKind, name });
    expect(await of('ProcessGroup', 'miner')).toMatchObject({
      workloadKind: 'ProcessGroup',
      where: 'web-1',
      to: iso(NOW - DAY + 20_000),
      end: null,
      tried: { count: 1, places: [{ name: 'pool.example', port: 3333 }] },
    });
    expect(await of('Service', 'old.service')).toMatchObject({
      to: iso(NOW - 9 * DAY),
      end: { how: 'stopped', code: null },
      tried: null,
    });
  });
});

describe('Kubernetes', () => {
  const pod = (name: string, o: object = {}, at = NOW - 2 * HOUR) =>
    object({
      kind: 'Pod',
      namespace: 'shop',
      name,
      spec: {
        created_at: iso(at),
        workload: { kind: 'Pod', name },
        containers: [{ name: 'c', image: 'busybox:1' }],
        ...o,
      },
      status: {
        phase: 'Failed',
        started_at: iso(at),
        containers: [
          {
            name: 'c',
            ready: false,
            restart_count: 0,
            state: 'terminated',
            exit_code: 3,
            reason: 'Error',
            last_termination: { reason: 'Error', exit_code: 3, finished_at: iso(at + 50_000) },
          },
        ],
      },
      deletedAt: at + MIN,
    });

  it('a bare pod: how it ended, and the others like it that day', async () => {
    await open('kubernetes');
    await pod('debug-1');
    await pod('debug-2');
    await pod('debug-3');
    await pod('other-day', {}, NOW - 3 * DAY);
    expect(await was({ kind: 'pod', namespace: 'shop', name: 'debug-1' })).toMatchObject({
      image: 'busybox:1',
      owner: null,
      ranMs: 50_000,
      end: { how: 'failed', code: 3 },
      alike: 2,
    });
  });

  it("a workload's pod says whose it was, and leaves its traffic to the workload", async () => {
    await open('kubernetes');
    await pod('checkout-abc', { workload: { kind: 'Deployment', name: 'checkout' } });
    await talked(
      { namespace: 'shop', workload_kind: 'Deployment', workload: 'checkout' },
      [['api.stripe.com', 443]],
      NOW,
    );
    expect(await was({ kind: 'pod', namespace: 'shop', name: 'checkout-abc' })).toMatchObject({
      owner: { kind: 'Deployment', name: 'checkout' },
      tried: null,
      alike: 0,
      onMap: null,
    });
  });

  it('a workload that was deleted, and a Job that finished', async () => {
    await open('kubernetes');
    await object({
      kind: 'Deployment',
      namespace: 'shop',
      name: 'old-api',
      spec: { created_at: iso(NOW - 9 * DAY), containers: [{ name: 'c', image: 'shop/api:1' }] },
      status: {},
      deletedAt: NOW - DAY,
    });
    await talked(
      { namespace: 'shop', workload_kind: 'Deployment', workload: 'old-api' },
      [['api.stripe.com', 443]],
      NOW - 2 * DAY,
    );
    await object({
      kind: 'Job',
      namespace: 'shop',
      name: 'migrate-9',
      spec: { created_at: iso(NOW - HOUR) },
      status: {
        state: 'complete',
        started_at: iso(NOW - HOUR),
        completed_at: iso(NOW - HOUR + 90_000),
      },
      deletedAt: NOW - MIN,
    });
    const of = (workloadKind: string, name: string) =>
      was({ kind: 'workload', namespace: 'shop', workloadKind, name });
    expect(await of('Deployment', 'old-api')).toMatchObject({
      image: 'shop/api:1',
      from: iso(NOW - 9 * DAY),
      to: iso(NOW - DAY),
      end: { how: 'deleted', code: null },
      tried: { count: 1 },
    });
    expect(await of('Job', 'migrate-9')).toMatchObject({
      ranMs: 90_000,
      end: { how: 'finished', code: null },
      tried: null,
    });
  });
});
