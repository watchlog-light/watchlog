// SPDX-License-Identifier: AGPL-3.0-only
// Security from the agents' reports to the page (SPEC §4.20): the reports five real installs
// sent (test/fixtures/security, from the lab), stored with nothing the schema doesn't name, the
// worker's round that opens, keeps and ends findings, the lists for the agents and the API.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { judgeCluster, runSecurity, forget, mayEnd } from '../src/modules/security/task.js';
import { mergeVisits } from '../src/modules/security/ingest.js';
import { readLists } from '../src/modules/security/lists/files.js';
import { refreshLists } from '../src/modules/security/lists/daily.js';
import { listsSource } from '../src/modules/security/lists/current.js';
import { DEFAULT_SYSTEM_NAMESPACES } from '../src/modules/settings/service.js';
import { createTestContext, setupAdmin, type TestContext } from './helpers.js';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.app.close();
});

const MIN = 60_000;
const DAY = 86_400_000;
type Report = Record<string, unknown> & { node: string };
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/security/${name}.json`, import.meta.url), 'utf8'),
  ) as Report;

async function setup(kind: 'server' | 'kubernetes', learningDays = 7) {
  ctx = await createTestContext();
  const { app, db } = ctx;
  const cookie = await setupAdmin(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/clusters',
    cookies: { wl_session: cookie },
    payload: { name: 'one', kind },
  });
  const id = created.json().cluster.id as string;
  const token = created.json().token.value as string;
  const headers = (agent: string) => ({
    authorization: `Bearer ${token}`,
    'x-watchlog-agent': agent,
  });
  const post = async (body: object, agent = 'web-1') => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/v1/objects',
      headers: {
        ...headers(agent),
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      payload: gzipSync(JSON.stringify(body)),
    });
    return res.statusCode;
  };
  const beat = async (node: string, mode: string, version = '1.32.0') => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/v1/heartbeat',
      headers: headers(node),
      payload: { agent_version: version, mode, node, capabilities: {}, series: 1 },
    });
    expect(res.statusCode).toBe(200);
  };
  const cluster = await db
    .selectFrom('clusters')
    .select(['id', 'org_id', 'kind'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const deps = {
    db,
    lists: listsSource(db),
    namespaces: async () => ({ system: DEFAULT_SYSTEM_NAMESPACES, watchlog: true }),
    learningDays,
    orgs: async () => [cluster.org_id],
    log: { warn: (o: object, m: string) => expect.fail(`${m} ${JSON.stringify(o)}`) },
  };
  /** A round `later` ms from now, with every agent and report as fresh as now. */
  const round = async (later = 0) => {
    if (later) {
      const at = new Date(Date.now() + later);
      await db.updateTable('agent_instances').set({ last_seen_at: at }).execute();
      await db.updateTable('clusters').set({ last_seen_at: at }).execute();
      await db.updateTable('security_reports').set({ received_at: at }).execute();
    }
    return judgeCluster(deps, cluster, new Date(Date.now() + later + 1));
  };
  const page = async (url = '/security', cluster = id) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1${url}?cluster=${cluster}`,
      cookies: { wl_session: cookie },
    });
    return { status: res.statusCode, body: res.json() };
  };
  const found = async () =>
    (await page()).body.findings.map((f: { code: string }) => f.code).sort() as string[];
  return { id, cluster, token, headers, post, beat, round, page, found, deps };
}

describe('a server fleet', () => {
  it('shows what the five installs of the lab have, and when a fix is seen', async () => {
    const t = await setup('server');
    for (const name of ['ubuntu', 'debian', 'rocky'] as const) {
      const r = fixture(name);
      await t.beat(r.node, 'docker');
      expect(await t.post(r)).toBe(204);
    }
    await t.round();
    const { status, body } = await t.page();
    expect(status).toBe(200);
    expect(body.side).toBe('servers');
    expect(body.machines).toEqual(
      ['lima-wl-sec', 'lima-wl-sec-debian', 'lima-wl-sec-rocky'].map((node) => ({
        node,
        counts: true,
      })),
    );
    const lines = body.findings.map(
      (f: { code: string; level: string; facts: Record<string, unknown> }) =>
        `${f.level} ${f.code} ${f.facts.node} ${f.facts.name ?? f.facts.package ?? f.facts.project ?? ''}`,
    );
    expect(lines.sort()).toMatchInlineSnapshot(`
      [
        "fix container_docker_socket lima-wl-sec watchlog-agent",
        "fix container_privileged lima-wl-sec demo-control-plane",
        "fix container_privileged lima-wl-sec demo-worker",
        "fix container_root lima-wl-sec demo-control-plane",
        "fix container_root lima-wl-sec demo-worker",
        "fix container_root lima-wl-sec pub1",
        "fix container_root lima-wl-sec pub2",
        "fix container_root lima-wl-sec second",
        "fix container_root lima-wl-sec watchlog-agent",
        "fix container_root lima-wl-sec wlt-mail",
        "fix container_root lima-wl-sec wlt-vm",
        "fix firewall_off lima-wl-sec ",
        "fix kernel_exploited lima-wl-sec linux",
        "fix kernel_exploited lima-wl-sec-rocky kernel",
        "fix package_exploited lima-wl-sec brotli",
      ]
    `);
    // It learns: what is there today isn't new.
    const check = (code: string) => body.checks.find((c: { code: string }) => c.code === code);
    expect(check('port_new')).toMatchObject({ area: 'ports', state: 'learning' });
    expect(check('ssh_password')).toEqual({ code: 'ssh_password', area: 'ports', state: 'fine' });

    // The kernel is updated and restarted: the next report ends that finding only.
    const fixed = fixture('ubuntu');
    fixed.holes = (fixed.holes as { package: string }[]).filter((h) => h.package !== 'linux');
    await t.post(fixed);
    expect(await t.round()).toEqual({ opened: 0, ended: 1 });
    expect(await t.found()).not.toContain('kernel_exploited@lima-wl-sec');
    // It comes back within a day: the same finding goes on.
    await t.post(fixture('ubuntu'));
    expect(await t.round()).toEqual({ opened: 0, ended: 0 });
    const rows = await ctx.db.selectFrom('security_findings').select(['id', 'ended_at']).execute();
    expect(rows.every((r) => r.ended_at === null)).toBe(true);
  });

  it('a new container with a port is new after the learning, and known 7 days later', async () => {
    const t = await setup('server');
    const r = fixture('ubuntu');
    await t.beat(r.node, 'docker');
    await t.post(r);
    await t.round();
    const more = fixture('ubuntu');
    (more.ports as object[]).push({
      port: 8443,
      bound: 'all',
      by: { kind: 'container', name: 'x' },
      inside: 443,
    });
    (more.containers as object[]).push({ name: 'x', image: 'ghcr.io/somebody/x' });
    await t.post(more);
    await t.round(8 * DAY);
    const news = async () =>
      (await t.found()).filter((c) => c === 'port_new' || c === 'image_unknown_source');
    expect(await news()).toEqual(['image_unknown_source', 'port_new']);
    await t.round(14 * DAY);
    expect(await news()).toEqual(['image_unknown_source', 'port_new']);
    await t.round(15 * DAY + MIN);
    expect(await news()).toEqual([]);
  });

  it('a silent server keeps its findings, says so, and is never fine', async () => {
    const t = await setup('server');
    const r = fixture('ubuntu');
    await t.beat(r.node, 'docker');
    await t.post(r);
    await t.round();
    const before = await t.found();
    expect(before.length).toBeGreaterThan(0);
    await ctx.db
      .updateTable('agent_instances')
      .set({ last_seen_at: new Date(Date.now() - 4 * MIN) })
      .execute();
    await judgeCluster(t.deps, t.cluster, new Date());
    expect(await t.found()).toEqual(before);
    const { body } = await t.page();
    expect(body.machines).toEqual([{ node: r.node, blind: 'silent' }]);
    for (const c of body.checks) expect(c.blind).toEqual([{ why: 'silent', nodes: [r.node] }]);
    expect(body.checks.some((c: { state: string }) => c.state === 'fine')).toBe(false);
  });

  it('an old agent, one with Security off, and no agent at all', async () => {
    const t = await setup('server');
    await t.round();
    expect((await t.page()).body).toMatchObject({
      lookedAt: null,
      startedAt: null,
      checks: [],
      findings: [],
      lanes: [],
    });
    await t.beat('old-1', 'docker', '1.31.0');
    await t.beat('off-1', 'docker');
    await t.post({ source: 'security', node: 'off-1', v: 1, off: true, looked: {}, ports: null });
    await t.beat('new-1', 'docker');
    await t.round();
    const { body } = await t.page();
    expect(body.startedAt).toBeNull();
    expect(body.machines).toEqual([
      { node: 'new-1', blind: 'waiting' },
      { node: 'off-1', blind: 'off' },
      { node: 'old-1', blind: 'old-agent' },
    ]);
    // Turned on again: the learning starts then, not when it was turned off.
    await ctx.db
      .updateTable('security_reports')
      .set({ first_at: new Date(Date.now() - 30 * DAY) })
      .execute();
    await t.post({ ...fixture('ubuntu'), node: 'off-1' });
    await t.round();
    const started = new Date((await t.page()).body.startedAt as string).getTime();
    expect(Date.now() - started).toBeLessThan(MIN);
  });
});

describe('a Kubernetes cluster', () => {
  it('shows what the lab’s kind cluster has, with its nodes and its own agent’s look', async () => {
    const t = await setup('kubernetes');
    const nodes = ['kind-control-plane', 'kind-worker'].map(fixture);
    const objects = [
      ...nodes.map((r) => ({ kind: 'Node', uid: r.node, name: r.node, spec: {}, status: {} })),
      {
        kind: 'Pod',
        uid: 'p1',
        namespace: 'default',
        name: 'standin',
        spec: {
          containers: [{ name: 'c', image: 'debian:12-slim' }],
          workload: { kind: 'Pod', name: 'standin' },
        },
        status: {},
      },
    ];
    expect(
      await t.post({
        source: 'kubernetes',
        kind: 'snapshot',
        snapshot_id: newId(),
        final: true,
        kinds: ['Node', 'Pod'],
        objects,
      }),
    ).toBe(204);
    for (const r of nodes) {
      await t.beat(r.node, 'node');
      expect(await t.post(r)).toBe(204);
    }
    await t.round();
    const blind = (code: string, body: { checks: { code: string }[] }) =>
      body.checks.find((c) => c.code === code);
    let { body } = await t.page();
    expect(blind('cluster_admin_new', body)).toMatchObject({
      state: 'blind',
      blind: [{ why: 'no-cluster-agent', nodes: [] }],
    });
    await t.beat('cluster', 'cluster');
    expect(await t.post(fixture('kind-cluster'))).toBe(204);
    await t.round();
    ({ body } = await t.page());
    expect(blind('cluster_admin_new', body)).toMatchObject({ state: 'learning' });
    expect(blind('kernel_exploited', body)).toEqual({
      code: 'kernel_exploited',
      area: 'updates',
      state: 'blind',
      blind: [{ why: 'foreign', nodes: nodes.map((r) => r.node) }],
    });
    const lines = body.findings.map(
      (f: { code: string; facts: Record<string, unknown> }) =>
        `${f.code} ${f.facts.node ?? f.facts.namespace}`,
    );
    expect(lines.sort()).toEqual([
      'container_root default',
      'package_exploited demo-control-plane',
      'package_exploited demo-worker',
    ]);
    // A node that leaves the cluster takes its findings with it.
    await t.post({
      source: 'kubernetes',
      kind: 'snapshot',
      snapshot_id: newId(),
      final: true,
      kinds: ['Node', 'Pod'],
      objects: objects.slice(0, 1),
    });
    await t.round();
    expect(await t.found()).toEqual(['package_exploited']);
  });
});

describe('what is stored', () => {
  it('only what the schema names: a planted key, password, address or command line stays nowhere', async () => {
    const t = await setup('server');
    const planted = 'zz-planted-9f3c';
    const r = fixture('ubuntu');
    Object.assign(r, {
      env: { PASSWORD: planted },
      cmdline: `redis-server --requirepass ${planted}`,
    });
    Object.assign((r.ports as object[])[0]!, { peer: planted, addresses: [planted] });
    Object.assign((r.containers as object[])[0]!, {
      env: [`TOKEN=${planted}`],
      command: [planted],
      mounts: [`/home/${planted}`],
    });
    Object.assign(r.ssh as object, { keys: [planted], users: [planted] });
    await t.beat(r.node, 'docker');
    expect(await t.post(r)).toBe(204);
    await t.round();
    for (const table of [
      'security_reports',
      'security_findings',
      'security_seen',
      'security_state',
    ] as const) {
      const { rows } = await sql<{
        all: string;
      }>`SELECT string_agg(t::text, ' ') AS all FROM ${sql.table(table)} t`.execute(ctx.db);
      expect(rows[0]!.all, table).toBeTruthy();
      expect(rows[0]!.all, table).not.toContain(planted);
    }
  });

  it('a report that breaks the rules is refused', async () => {
    const t = await setup('server');
    const base = { source: 'security', node: 'web-1', v: 1 };
    expect(await t.post({ ...base, ports: [{ port: 70000, bound: 'all' }] })).toBe(400);
    expect(
      await t.post({
        ...base,
        holes: [{ package: '$(id)', installed: '1', fixed: '2', cves: [] }],
      }),
    ).toBe(400);
    expect(
      await t.post({ ...base, holes: [{ package: 'a', installed: '1', fixed: '2', cves: ['x'] }] }),
    ).toBe(400);
    expect(
      await t.post({ ...base, containers: [{ name: 'a', writes: ['/home/ada; rm -rf /'] }] }),
    ).toBe(400);
    expect(await t.post({ ...base, public: 'Card <b>' })).toBe(400);
    expect(await t.post(base)).toBe(204);
  });
});

describe('visits of a port', () => {
  const now = new Date('2026-12-28T12:30:00Z');
  const s = now.getTime() / 1000;
  const port = (over: object = {}) => [{ port: 5432, bound: 'all', ...over }];
  it('the newest hour is kept for 7 days, also when the agent forgot it', () => {
    const first = mergeVisits({}, port({ publicAt: s - 3600 }), now);
    expect(first).toEqual({ 5432: { as: 'all', at: s - 3600 } });
    expect(mergeVisits(first, port(), now)).toEqual(first);
    expect(mergeVisits(first, port(), new Date(now.getTime() + 7 * DAY))).toEqual({
      5432: { as: 'all' },
    });
    expect(mergeVisits(first, [], now)).toEqual({});
    // A clock that is ahead can't keep a visit for ever.
    expect(mergeVisits({}, port({ publicAt: s + 1e6 }), now)[5432]!.at).toBe(s);
  });
  it('one from before the port was closed says nothing about it now', () => {
    const open = mergeVisits({}, port({ publicAt: s }), now);
    const shut = mergeVisits(open, port({ shut: true, publicAt: s }), now);
    expect(shut).toEqual({ 5432: { as: 'all shut', since: s } });
    // Somebody came in all the same, an hour later.
    const later = new Date(now.getTime() + 2 * 3600_000);
    expect(mergeVisits(shut, port({ shut: true, publicAt: s + 5400 }), later)[5432]).toMatchObject({
      at: s + 5400,
    });
  });
});

describe('the worker’s round', () => {
  it('judges a cluster when its agents sent something, or now and then', async () => {
    const t = await setup('server');
    const r = fixture('debian');
    await t.beat(r.node, 'docker');
    await t.post(r);
    const at = Date.now() + 1000;
    expect(await runSecurity(t.deps, at)).toMatchObject({ clusters: 1, errors: 0 });
    expect(await runSecurity(t.deps, at + MIN)).toMatchObject({ clusters: 0 });
    expect(await runSecurity(t.deps, at + 5 * MIN)).toMatchObject({ clusters: 1 });
  });

  it('forgets what is past its time, and learns anew after a long absence', async () => {
    const t = await setup('server');
    const r = fixture('ubuntu');
    await t.beat(r.node, 'docker');
    await t.post(r);
    await t.round();
    const { db } = ctx;
    const n = async (table: 'security_findings' | 'security_seen' | 'security_reports') =>
      Number(
        (
          await db
            .selectFrom(table)
            .select((eb) => eb.fn.countAll().as('n'))
            .executeTakeFirstOrThrow()
        ).n,
      );
    const [findings, seen] = [await n('security_findings'), await n('security_seen')];
    // The names of people go sooner than what a machine does once a month.
    const now = new Date();
    await db
      .insertInto('security_seen')
      .values({
        org_id: t.cluster.org_id,
        cluster_id: t.cluster.id,
        kind: 'admin',
        key: ' User ann@example.com',
        first_seen: now,
        last_seen: now,
        known_at: now,
      })
      .execute();
    await db.updateTable('security_findings').set({ ended_at: new Date() }).execute();
    await forget(db, t.cluster.org_id, new Date(Date.now() + 6 * DAY));
    expect([
      await n('security_findings'),
      await n('security_seen'),
      await n('security_reports'),
    ]).toEqual([findings, seen + 1, 1]);
    await forget(db, t.cluster.org_id, new Date(Date.now() + 31 * DAY));
    expect([
      await n('security_findings'),
      await n('security_seen'),
      await n('security_reports'),
    ]).toEqual([0, seen, 0]);
    expect(
      (await db.selectFrom('security_state').select('started_at').executeTakeFirstOrThrow())
        .started_at,
    ).toBeNull();
    await forget(db, t.cluster.org_id, new Date(Date.now() + 91 * DAY));
    expect(await n('security_seen')).toBe(0);
  });

  it('only a look can end a finding', () => {
    const blind = (why: string, nodes: string[] = []) => ({
      state: 'blind' as const,
      blind: [{ why, nodes }],
    });
    expect(mayEnd({ node: 'a' }, { state: 'fine' })).toBe(true);
    expect(mayEnd({ node: 'a' }, blind('silent', ['a']))).toBe(false);
    expect(mayEnd({ node: 'a' }, blind('silent', ['b']))).toBe(true);
    expect(mayEnd({ namespace: 'x' }, blind('waiting'))).toBe(false);
    // A node that can never be looked at doesn't hold others' findings for ever.
    expect(mayEnd({ namespace: 'x' }, blind('no-agent', ['virtual']))).toBe(true);
    expect(mayEnd({ node: 'a' }, blind('off', ['a']))).toBe(true);
  });
});

describe('the lists', () => {
  it('the agent gets its own Linux’s fixes, and nothing again while they are the same', async () => {
    const t = await setup('server');
    const get = (q: string, tag?: string) =>
      ctx.app.inject({
        method: 'GET',
        url: `/ingest/v1/security-list?${q}`,
        headers: { ...t.headers('web-1'), ...(tag ? { 'if-none-match': tag } : {}) },
      });
    const res = await get('os=ubuntu&version=24.04');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ kind: 'deb', date: readLists()!.date });
    expect(Object.keys(res.json().packages).length).toBeGreaterThan(5);
    expect((await get('os=ubuntu&version=24.04', res.headers.etag as string)).statusCode).toBe(304);
    expect((await get('os=alpine&version=3.22')).statusCode).toBe(404);
    expect((await get('os=ubuntu')).statusCode).toBe(400);
    expect(
      (
        await ctx.app.inject({
          method: 'GET',
          url: '/ingest/v1/security-list?os=ubuntu&version=24.04',
        })
      ).statusCode,
    ).toBe(401);
  });

  it('Cloud builds them once a day; a build that fails leaves the last ones', async () => {
    await setup('server');
    const warned: string[] = [];
    const log = { warn: (_: object, m: string) => void warned.push(m) };
    const broken = async () => {
      throw new Error('unreachable');
    };
    const now = Date.now();
    expect(await refreshLists({ systemDb: ctx.db, log, get: broken }, now)).toBe(false);
    expect(warned).toHaveLength(1);
    const newer = { ...readLists()!, date: '2099-01-01' };
    await ctx.db
      .insertInto('security_lists')
      .values({ name: 'lists', body: JSON.stringify(newer), built_at: new Date(now) })
      .execute();
    try {
      expect(await refreshLists({ systemDb: ctx.db, log, get: broken }, now + 3_600_000)).toBe(
        false,
      );
      expect(warned).toHaveLength(1); // not asked: a day hasn't passed
      expect((await listsSource(ctx.db).current())!.date).toBe('2099-01-01');
    } finally {
      await ctx.db.deleteFrom('security_lists').execute();
    }
  });
});

describe('the API', () => {
  it('counts visits by lane and hour, needs a session, and knows only its own clusters', async () => {
    const t = await setup('server');
    const r = fixture('ubuntu');
    await t.beat(r.node, 'docker');
    await t.post(r);
    await t.round();
    const { status, body } = await t.page('/security/visits');
    expect(status).toBe(200);
    expect(body.hours).toHaveLength(24);
    expect(body.lanes).toEqual([]);
    for (const url of ['/security', '/security/visits']) {
      expect((await t.page(url, newId())).status).toBe(404);
      expect(
        (await ctx.app.inject({ method: 'GET', url: `/api/v1${url}?cluster=${t.id}` })).statusCode,
      ).toBe(401);
    }
  });
});
