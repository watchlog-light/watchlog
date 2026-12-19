// SPDX-License-Identifier: AGPL-3.0-only
// "Served by" (ADR-290): a monitor linked to the thing that serves it, on Kubernetes (a
// workload, a Service) and on Server fleets (a service, a process group, a container), or an
// application. The link is checked when it is saved (the org's cluster, the right platform, a
// thing that is there), named for the pages, and marked gone when the thing goes. The picker
// suggests what an Ingress, or a fleet's nginx or Traefik, already routes the address's host
// to, and finds things by name.
// The list's head sums up every monitor not paused.
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import type { Resolver } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import { closeTestContext, createTestContext, type TestContext, markVerified } from './helpers.js';

const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  ingestUrl: 'https://ingest.watchlog.example',
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: { enabled: true, proberToken: 'prober-token-for-tests-0123456789abcdef', deny: [] },
};
const offline = (async () => new Response('offline', { status: 599 })) as typeof fetch;
const resolve: Resolver = async () => [{ address: '93.184.216.34', family: 4 }];

let ctx: TestContext | undefined;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

/** A verified Owner on Pro, with a Kubernetes cluster and a Server fleet. */
async function setup() {
  const c = await createTestContext(CLOUD, { fetch: offline, resolve });
  ctx = c;
  // The prober's gaps are the installation's, not an org's: none left from another test.
  await c.db.deleteFrom('uptime_prober_gaps').execute();
  const res = await c.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    payload: { email: `owner-${Date.now()}@acme.example`, password: 'a long enough password' },
  });
  expect(res.statusCode, res.body).toBe(201);
  const cookie = res.cookies.find((x) => x.name === 'wl_session')!.value;
  await markVerified(c.db, cookie);
  const call = (method: string, url: string, payload?: object) =>
    c.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
  const me = (await call('GET', '/me')).json().user;
  const orgId = me.org.id as string;
  await c.db
    .updateTable('users')
    .set({ email_verified_at: new Date() })
    .where('id', '=', me.id)
    .execute();
  await c.app.entitlements!.put(orgId, { plan: 'pro', source: 'staff' });
  let fleetToken = '';
  const cluster = async (name: string, kind: 'kubernetes' | 'server') => {
    const r = await call('POST', '/clusters', { name, kind });
    expect(r.statusCode, r.body).toBe(201);
    if (kind === 'server') fleetToken = r.json().token.value as string;
    return r.json().cluster.id as string;
  };
  const k8s = await cluster('prod', 'kubernetes');
  const fleet = await cluster('servers', 'server');

  const object = (
    clusterId: string,
    kind: string,
    namespace: string,
    name: string,
    extra: { node?: string; status?: object } = {},
  ) =>
    c.db
      .insertInto('objects')
      .values({
        id: newId(),
        org_id: orgId,
        cluster_id: clusterId,
        source: kind === 'DockerContainer' ? 'docker' : 'kubernetes',
        kind,
        uid: newId(),
        namespace,
        name,
        node: extra.node ?? '',
        spec_summary: JSON.stringify({}),
        status_summary: JSON.stringify(extra.status ?? {}),
      })
      .execute();
  await object(k8s, 'Deployment', 'shop', 'checkout-api');
  await object(k8s, 'Service', 'shop', 'checkout', {
    status: {
      workloads: [{ kind: 'Deployment', name: 'checkout-api' }],
      ready_endpoints: 2,
      hosts: ['shop.acme.example', 'www.acme.example'],
    },
  });
  await object(k8s, 'Service', 'shop', 'static', { status: { hosts: ['cdn.acme.example'] } });
  await object(fleet, 'DockerContainer', 'billing', 'billing-api', { node: 'web-1' });
  await c.db
    .insertInto('agent_instances')
    .values({
      id: newId(),
      org_id: orgId,
      cluster_id: fleet,
      node: 'web-1',
      mode: 'docker',
      agent_version: '1.15.0',
      last_seen_at: new Date(),
    })
    .execute();
  const appId = newId();
  await c.db
    .insertInto('integrations')
    .values({
      id: appId,
      org_id: orgId,
      cluster_id: fleet,
      name: 'checkout-db',
      type: 'postgres',
      target: JSON.stringify({ host: 'db.internal', port: 5432 }),
    })
    .execute();
  return { c, call, orgId, k8s, fleet, fleetToken, appId };
}

/** A server agent's inventory snapshot with its routes (ADR-290). */
async function sendRoutes(c: TestContext, token: string, node: string, routes: object[] | null) {
  const r = await c.app.inject({
    method: 'POST',
    url: '/ingest/v1/objects',
    headers: { authorization: `Bearer ${token}`, 'x-watchlog-agent': node },
    payload: { source: 'inventory', node, ...(routes ? { routes } : {}) },
  });
  expect(r.statusCode, r.body).toBe(204);
}

const http = (target: string, extra: object = {}) => ({
  kind: 'http',
  target,
  intervalS: 300,
  checker: { kind: 'cloud' },
  ...extra,
});

describe('Served by (ADR-290)', () => {
  it('links a monitor to a workload, names it, keeps it on a change without it, and clears it', async () => {
    const { c, call, k8s } = await setup();
    const servedBy = {
      kind: 'workload',
      clusterId: k8s,
      namespace: 'shop',
      workloadKind: 'Deployment',
      name: 'checkout-api',
    };
    const made = await call('POST', '/uptime/monitors', http('shop.acme.example', { servedBy }));
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id as string;
    expect(made.json().servedBy).toEqual({
      ...servedBy,
      name: 'shop/checkout-api',
      clusterName: 'prod',
      clusterKind: 'kubernetes',
      gone: false,
    });
    expect(made.json().why).toBeNull();

    // A change that doesn't name it keeps it.
    const kept = await call('PATCH', `/uptime/monitors/${id}`, http('shop.acme.example'));
    expect(kept.statusCode, kept.body).toBe(200);
    expect(kept.json().servedBy).toMatchObject({ kind: 'workload', name: 'shop/checkout-api' });

    // The workload goes: the link stays, marked gone.
    await c.db
      .updateTable('objects')
      .set({ deleted_at: new Date() })
      .where('name', '=', 'checkout-api')
      .execute();
    const gone = await call('GET', `/uptime/monitors/${id}`);
    expect(gone.json().servedBy).toMatchObject({ name: 'shop/checkout-api', gone: true });

    const cleared = await call(
      'PATCH',
      `/uptime/monitors/${id}`,
      http('shop.acme.example', { servedBy: null }),
    );
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json().servedBy).toBeNull();
  });

  it("links a server's service, a container and an application on a Server fleet, and a Service on Kubernetes", async () => {
    const { call, k8s, fleet, appId } = await setup();
    const link = async (servedBy: object) => {
      const r = await call(
        'POST',
        '/uptime/monitors',
        http(`a${newId().slice(0, 8)}.acme.example`, { servedBy }),
      );
      expect(r.statusCode, r.body).toBe(201);
      return r.json().servedBy;
    };
    expect(
      await link({ kind: 'unit', clusterId: fleet, host: 'web-1', name: 'nginx.service' }),
    ).toMatchObject({
      kind: 'unit',
      name: 'nginx.service',
      host: 'web-1',
      clusterName: 'servers',
      clusterKind: 'server',
      gone: false,
    });
    expect(
      await link({ kind: 'process', clusterId: fleet, host: 'web-1', name: 'gunicorn' }),
    ).toMatchObject({
      kind: 'process',
      name: 'gunicorn',
      gone: false,
    });
    expect(
      await link({ kind: 'container', clusterId: fleet, host: 'web-1', name: 'billing-api' }),
    ).toMatchObject({
      kind: 'container',
      name: 'billing-api',
      gone: false,
    });
    expect(await link({ kind: 'application', clusterId: fleet, id: appId })).toMatchObject({
      kind: 'application',
      id: appId,
      name: 'checkout-db',
    });
    expect(
      await link({
        kind: 'service',
        clusterId: k8s,
        namespace: 'shop',
        name: 'checkout',
        source: 'ingress',
      }),
    ).toMatchObject({ kind: 'service', name: 'shop/checkout', source: 'ingress' });
  });

  it("refuses a thing that isn't there, on the wrong platform, or with its fields missing", async () => {
    const { c, call, k8s, fleet } = await setup();
    for (const servedBy of [
      // Not there.
      {
        kind: 'workload',
        clusterId: k8s,
        namespace: 'shop',
        workloadKind: 'Deployment',
        name: 'nope',
      },
      { kind: 'unit', clusterId: fleet, host: 'web-9', name: 'nginx.service' },
      { kind: 'container', clusterId: fleet, host: 'web-2', name: 'billing-api' },
      { kind: 'application', clusterId: fleet, id: newId() },
      // A workload on a Server fleet; a server's service on Kubernetes.
      {
        kind: 'workload',
        clusterId: fleet,
        namespace: 'shop',
        workloadKind: 'Deployment',
        name: 'checkout-api',
      },
      { kind: 'unit', clusterId: k8s, host: 'node-1', name: 'kubelet.service' },
      // Not a workload kind; no name.
      {
        kind: 'workload',
        clusterId: k8s,
        namespace: 'shop',
        workloadKind: 'Secret',
        name: 'checkout-api',
      },
      { kind: 'service', clusterId: k8s, namespace: 'shop' },
      // Not a cluster of the org's.
      { kind: 'service', clusterId: newId(), namespace: 'shop', name: 'checkout' },
    ]) {
      const r = await call('POST', '/uptime/monitors', http('shop.acme.example', { servedBy }));
      expect(r.statusCode, JSON.stringify(servedBy)).toBe(400);
    }
    const n = await c.db
      .selectFrom('uptime_monitors')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(n.n)).toBe(0);
  });

  it('suggests what an Ingress routes the host to, and finds things by name', async () => {
    const { call, k8s, fleet } = await setup();
    const s = await call('GET', '/uptime/served-by?host=SHOP.acme.example.');
    expect(s.statusCode, s.body).toBe(200);
    // The workload behind the Service, matched from its Ingress.
    expect(s.json()).toEqual({
      suggestions: [
        {
          kind: 'workload',
          clusterId: k8s,
          clusterName: 'prod',
          clusterKind: 'kubernetes',
          namespace: 'shop',
          workloadKind: 'Deployment',
          name: 'shop/checkout-api',
          source: 'ingress',
          gone: false,
        },
      ],
      things: [],
    });
    // A Service with no workload named: the Service.
    const cdn = (await call('GET', '/uptime/served-by?host=cdn.acme.example')).json();
    expect(cdn.suggestions).toMatchObject([
      { kind: 'service', name: 'shop/static', source: 'ingress' },
    ]);
    expect(
      (await call('GET', '/uptime/served-by?host=other.example.org')).json().suggestions,
    ).toEqual([]);

    const found = (await call('GET', '/uptime/served-by?q=checkout')).json().things;
    expect(found.map((t: { kind: string; name: string }) => `${t.kind} ${t.name}`).sort()).toEqual([
      'application checkout-db',
      'service shop/checkout',
      'workload shop/checkout-api',
    ]);
    const billing = (await call('GET', '/uptime/served-by?q=BILL')).json().things;
    expect(billing).toMatchObject([
      { kind: 'container', name: 'billing-api', host: 'web-1', clusterId: fleet },
    ]);
    // One letter, or a pattern's wildcards, find nothing.
    expect((await call('GET', '/uptime/served-by?q=c')).json().things).toEqual([]);
    expect((await call('GET', '/uptime/served-by?q=%25%25')).json().things).toEqual([]);
  });
});

describe('Served by suggestions on Server fleets (ADR-290)', () => {
  it("suggests what a fleet's nginx and Traefik route the host to, beside the Ingresses", async () => {
    const { c, call, k8s, fleet, fleetToken } = await setup();
    await sendRoutes(c, fleetToken, 'web-1', [
      { host: 'shop.acme.example', kind: 'unit', name: 'shop.service', source: 'nginx' },
      { host: 'api.acme.example', kind: 'process', name: 'gunicorn app:app', source: 'nginx' },
      { host: 'billing.acme.example', kind: 'container', name: 'billing-api', source: 'traefik' },
      // The same container by both: one suggestion, its first source.
      { host: 'billing.acme.example', kind: 'container', name: 'billing-api', source: 'nginx' },
    ]);
    const suggested = async (host: string) =>
      (await call('GET', `/uptime/served-by?host=${host}`)).json().suggestions;
    // The Ingress's first, then the fleet's nginx.
    expect(await suggested('shop.acme.example')).toEqual([
      expect.objectContaining({ kind: 'workload', clusterId: k8s, source: 'ingress' }),
      {
        kind: 'unit',
        clusterId: fleet,
        clusterName: 'servers',
        clusterKind: 'server',
        name: 'shop.service',
        host: 'web-1',
        source: 'nginx',
        gone: false,
      },
    ]);
    expect(await suggested('API.acme.example.')).toMatchObject([
      { kind: 'process', name: 'gunicorn app:app', host: 'web-1', source: 'nginx' },
    ]);
    expect(await suggested('billing.acme.example')).toMatchObject([
      { kind: 'container', name: 'billing-api', host: 'web-1', source: 'nginx' },
    ]);

    // A suggestion links as it is.
    const made = await call('POST', '/uptime/monitors', {
      ...http('billing.acme.example'),
      servedBy: {
        kind: 'container',
        clusterId: fleet,
        host: 'web-1',
        name: 'billing-api',
        source: 'traefik',
      },
    });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json().servedBy).toMatchObject({ kind: 'container', source: 'traefik' });

    // Each snapshot with routes replaces the server's; one without them leaves them.
    await sendRoutes(c, fleetToken, 'web-1', null);
    expect(await suggested('api.acme.example')).toHaveLength(1);
    await sendRoutes(c, fleetToken, 'web-1', [
      { host: 'api.acme.example', kind: 'unit', name: 'api.service', source: 'nginx' },
    ]);
    expect(await suggested('api.acme.example')).toMatchObject([
      { kind: 'unit', name: 'api.service' },
    ]);
    expect(await suggested('billing.acme.example')).toEqual([]);
    await sendRoutes(c, fleetToken, 'web-1', []);
    expect(await suggested('api.acme.example')).toEqual([]);
  });

  it("refuses routes that aren't a host and a server's thing", async () => {
    const { c, fleetToken } = await setup();
    for (const routes of [
      [{ host: '*.acme.example', kind: 'unit', name: 'nginx.service', source: 'nginx' }],
      [{ host: 'shop.acme.example', kind: 'workload', name: 'web', source: 'nginx' }],
      [{ host: 'shop.acme.example', kind: 'unit', name: 'nginx.service', source: 'ingress' }],
      [{ host: 'shop.acme.example', kind: 'unit', name: '', source: 'nginx' }],
      Array.from({ length: 201 }, (_, i) => ({
        host: `h${i}.acme.example`,
        kind: 'unit',
        name: 'nginx.service',
        source: 'nginx',
      })),
    ]) {
      const r = await c.app.inject({
        method: 'POST',
        url: '/ingest/v1/objects',
        headers: { authorization: `Bearer ${fleetToken}`, 'x-watchlog-agent': 'web-1' },
        payload: { source: 'inventory', node: 'web-1', routes },
      });
      expect(r.statusCode, JSON.stringify(routes[0])).toBe(400);
    }
    const n = await c.db
      .selectFrom('served_routes')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(n.n)).toBe(0);
  });

  it("never suggests another organisation's routes", async () => {
    const { c, call, fleetToken } = await setup();
    await sendRoutes(c, fleetToken, 'web-1', [
      { host: 'shop.acme.example', kind: 'unit', name: 'shop.service', source: 'nginx' },
    ]);
    // Another organisation, its own fleet routing the same host.
    const other = await c.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: `other-${Date.now()}@globex.example`, password: 'a long enough password' },
    });
    expect(other.statusCode, other.body).toBe(201);
    const cookie = other.cookies.find((x) => x.name === 'wl_session')!.value;
    await markVerified(c.db, cookie);
    const as = (method: string, url: string, payload?: object) =>
      c.app.inject({
        method: method as 'GET',
        url: `/api/v1${url}`,
        cookies: { wl_session: cookie },
        ...(payload ? { payload } : {}),
      });
    const otherOrg = (await as('GET', '/me')).json().user.org.id as string;
    await c.app.entitlements!.put(otherOrg, { plan: 'pro', source: 'staff' });
    const f = await as('POST', '/clusters', { name: 'globex-servers', kind: 'server' });
    expect(f.statusCode, f.body).toBe(201);
    await sendRoutes(c, f.json().token.value as string, 'globex-web', [
      { host: 'shop.acme.example', kind: 'container', name: 'globex-shop', source: 'traefik' },
      { host: 'globex.example', kind: 'container', name: 'globex-shop', source: 'traefik' },
    ]);

    const mine = (await call('GET', '/uptime/served-by?host=shop.acme.example')).json();
    expect(JSON.stringify(mine)).not.toMatch(/globex/);
    expect(mine.suggestions.map((s: { name: string }) => s.name)).toEqual([
      'shop/checkout-api',
      'shop.service',
    ]);
    expect((await call('GET', '/uptime/served-by?host=globex.example')).json().suggestions).toEqual(
      [],
    );
    const theirs = (await as('GET', '/uptime/served-by?host=shop.acme.example')).json();
    expect(theirs.suggestions).toMatchObject([
      { kind: 'container', name: 'globex-shop', host: 'globex-web', source: 'traefik' },
    ]);
    expect(JSON.stringify(theirs)).not.toMatch(/shop\.service|checkout/);
  });
});

describe("The list's head", () => {
  it("sums up the monitors not paused: down now, since when, this month's incidents, the typical response", async () => {
    const { c, call, orgId } = await setup();
    const empty = (await call('GET', '/uptime/monitors')).json().summary;
    expect(empty).toEqual({
      uptime30d: null,
      typicalMs: null,
      incidentsThisMonth: 0,
      downNow: 0,
      downSince: null,
    });

    const now = Date.now();
    const d = new Date(now);
    const month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const monitor = async (name: string, over: Record<string, unknown> = {}) => {
      const id = newId();
      await c.db
        .insertInto('uptime_monitors')
        .values({
          id,
          org_id: orgId,
          name,
          kind: 'http',
          target: `https://${name}.acme.example/`,
          host: `${name}.acme.example`,
          interval_s: 300,
          checker: 'cloud',
          state: 'up',
          created_at: new Date(month - 40 * 86_400_000),
          ...over,
        })
        .execute();
      return id;
    };
    const incident = (monitorId: string, at: number, ended: number | null) =>
      c.db
        .insertInto('uptime_incidents')
        .values({
          id: newId(),
          org_id: orgId,
          monitor_id: monitorId,
          kind: 'down',
          started_at: new Date(at),
          ended_at: ended === null ? null : new Date(ended),
        })
        .execute();
    const hours = (monitorId: string, p50: number) =>
      c.db
        .insertInto('uptime_hours')
        .values(
          Array.from({ length: 24 }, (_, i) => ({
            monitor_id: monitorId,
            org_id: orgId,
            hour: new Date(Math.floor(now / 3_600_000) * 3_600_000 - (i + 1) * 3_600_000),
            checks: 12,
            failures: 0,
            p25_ms: p50 - 10,
            p50_ms: p50,
            p75_ms: p50 + 10,
            p90_ms: p50 + 20,
          })),
        )
        .execute();
    const up = await monitor('shop');
    const downSince = month + 1;
    const down = await monitor('api', { state: 'down', state_since: new Date(downSince) });
    const paused = await monitor('old', {
      paused_at: new Date(now - 60_000),
      pause_reason: 'person',
    });
    await incident(down, downSince, null);
    await incident(up, month - 3_600_000, month - 3_000_000); // last month
    await incident(paused, month + 1, month + 2); // this month, though it's paused now
    await hours(up, 100);
    await hours(down, 300);
    await hours(paused, 900);

    const s = (await call('GET', '/uptime/monitors')).json().summary;
    expect(s).toMatchObject({
      typicalMs: 200,
      incidentsThisMonth: 2,
      downNow: 1,
      downSince,
    });
    expect(s.uptime30d).toBeGreaterThan(0);
    expect(s.uptime30d).toBeLessThan(1);
  });
});
