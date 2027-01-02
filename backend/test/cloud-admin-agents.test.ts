// SPDX-License-Identifier: AGPL-3.0-only
// The internal admin API's agents, keys and overview (ADR-372), read by the Cloud admin's panel:
// whose each server, cluster and key is, how many of each kind it sends, what was refused, and
// what needs a look. Generated accounts: none, one agent, 1,000, a fleet with one key, a cluster
// with 50 nodes, a suspended org, a deleted one, a name with markup in it. Every name that must
// never be shown is marked, and every answer is searched for the mark. The clock is injected.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { sha256 } from '../src/lib/tokens.js';
import { VictoriaQueryClient } from '../src/lib/victoria.js';
import { issueClusterToken } from '../src/modules/clusters/tokens.js';
import { AgentDays, agentOf } from '../src/modules/ingest/agent-days.js';
import type { AgentRow } from '../src/modules/internal/admin-agents.js';
import type { KeyRow } from '../src/modules/internal/admin-keys.js';
import type { MonitorRow } from '../src/modules/internal/admin-monitors.js';
import { STAFF_HEADER } from '../src/modules/internal/admin.js';
import {
  agentFactsTask,
  fillEarlierDays,
  pruneAgentDays,
  recordAgentFacts,
} from '../src/modules/internal/agent-facts.js';
import { minorsBehind } from '../src/modules/internal/agents.js';
import { weeksInARow } from '../src/modules/internal/admin-users.js';
import { buildInternalApp } from '../src/modules/internal/app.js';
import { cloudWorld, RUN, writeSeries, type CloudWorld } from './isolation/cloud.js';
import { TEST_VM_URL } from './helpers.js';
import { encode } from './support/remote-write.js';

const TOKEN = 'a'.repeat(48);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SERVED = '1.39.0';
/** In every name the panel must never show. */
const MARK = 'zzhidden';

let w: CloudWorld;
let internal: FastifyInstance;
let NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms);

const get = async <T>(url: string, status = 200): Promise<T> => {
  const res = await internal.inject({
    method: 'GET',
    url: `/internal/admin${url}`,
    headers: { authorization: `Bearer ${TOKEN}`, [STAFF_HEADER]: 'grace@watchlog.test' },
  });
  expect(res.statusCode, res.body).toBe(status);
  expect(res.body).not.toContain(MARK);
  return res.json() as T;
};
interface List {
  agents: AgentRow[];
  total: number;
  totals: Record<string, number>;
  served: string;
}
interface Keys {
  keys: KeyRow[];
  total: number;
  totals: Record<string, number>;
}
interface Overview {
  looks: {
    kind: string;
    email: string | null;
    at: string | null;
    agents: { id: string; name: string; version: string | null }[];
    count: number;
    othersSending: number;
    requests: number;
    status: number | null;
    endpoint: string | null;
    nodes: number | null;
    start: string | null;
  }[];
  agents: Record<string, number>;
  keys: Record<string, number>;
  users: number;
  newThisWeek: number;
  pro: number;
  paying: number;
  unknownKeyRequests: number;
  goneKeyRequests: number;
  new: { email: string; verified: boolean; copied: boolean; sends: boolean; alerts: boolean }[];
}

// ------------------------------------------------------------------------- generated accounts

const clear = () =>
  sql`TRUNCATE orgs, users, retired_cluster_tokens, key_refusals, oauth_clients CASCADE`.execute(
    w.owner,
  );

async function account(
  email: string,
  org: string,
  opts: { plan?: string; source?: string; createdAt?: Date; test?: boolean } = {},
) {
  const orgId = newId();
  const userId = newId();
  const plan = opts.plan ?? 'free';
  const created_at = opts.createdAt ?? ago(40 * DAY);
  await w.owner
    .insertInto('orgs')
    .values({ id: orgId, name: org, slug: `org-${orgId.slice(-8)}`, plan, created_at })
    .execute();
  await w.owner
    .insertInto('users')
    .values({
      id: userId,
      email,
      name: email.split('@')[0]!,
      created_at,
      email_verified_at: created_at,
      test_account: opts.test ?? false,
    })
    .execute();
  await w.owner
    .insertInto('memberships')
    .values({ id: newId(), org_id: orgId, user_id: userId, role: 'owner', created_at })
    .execute();
  await w.owner
    .insertInto('entitlements')
    .values({ org_id: orgId, plan, source: opts.source ?? 'signup', pro_features: plan !== 'free' })
    .onConflict((oc) => oc.doNothing())
    .execute();
  return { orgId, userId, email };
}
type Account = Awaited<ReturnType<typeof account>>;

async function cluster(a: Account, name: string, kind: 'server' | 'kubernetes' = 'server') {
  const id = newId();
  await w.owner
    .insertInto('clusters')
    .values({ id, org_id: a.orgId, name, kind, first_seen_at: ago(30 * DAY), status: 'active' })
    .execute();
  const token = await issueClusterToken(w.owner, id);
  await w.owner
    .updateTable('cluster_tokens')
    .set({ last_used_at: new Date(NOW) })
    .where('id', '=', token.id)
    .execute();
  return { id, orgId: a.orgId, token };
}
type Cluster = Awaited<ReturnType<typeof cluster>>;

async function agent(
  c: Cluster,
  node: string,
  opts: { version?: string; seen?: number; mode?: string; caps?: object; clock?: number } = {},
) {
  const id = newId();
  await w.owner
    .insertInto('agent_instances')
    .values({
      id,
      cluster_id: c.id,
      org_id: c.orgId,
      node,
      mode: opts.mode ?? 'docker',
      agent_version: opts.version ?? SERVED,
      capabilities: JSON.stringify(
        opts.caps ?? { ebpf: 'enabled', logs: 'on', install_method: 'script' },
      ),
      series: 1000,
      last_seen_at: ago(opts.seen ?? 30_000),
      created_at: ago(20 * DAY),
      clock_offset_ms: opts.clock ?? 12,
    })
    .execute();
  return id;
}

async function objects(c: Cluster, kind: string, n: number, node = '', deleted = false) {
  if (!n) return;
  await w.owner
    .insertInto('objects')
    .values(
      Array.from({ length: n }, (_, i) => ({
        id: newId(),
        cluster_id: c.id,
        org_id: c.orgId,
        kind,
        name: `${MARK}-${kind.toLowerCase()}-${node}-${i}`,
        namespace: `${MARK}-ns`,
        node,
        uid: newId(),
        source: kind === 'DockerContainer' ? 'docker' : 'kubernetes',
        spec_summary: JSON.stringify({ image: `${MARK}/image:1` }),
        deleted_at: deleted ? new Date(NOW) : null,
      })),
    )
    .execute();
}

async function jobs(c: Cluster, n: number, node = '', kind = 'cron') {
  await w.owner
    .insertInto('scheduled_jobs')
    .values(
      Array.from({ length: n }, (_, i) => ({
        cluster_id: c.id,
        org_id: c.orgId,
        job_id: sha256(`${kind}-${node}-${i}`).toString('hex').slice(0, 16),
        kind,
        name: `${MARK}-job-${i}`,
        node,
        enabled: true,
        state: 'working',
      })),
    )
    .execute();
}

async function app(c: Cluster, type: string, host = '') {
  await w.owner
    .insertInto('integrations')
    .values({
      id: newId(),
      cluster_id: c.id,
      org_id: c.orgId,
      type,
      name: `${MARK}-${type}-${newId().slice(-6)}`,
      collector_host: host,
      target: JSON.stringify({ host: `${MARK}.internal`, port: 1 }),
    })
    .execute();
}

async function ownMetric(c: Cluster, name: string, server: string | null, tokenId?: string) {
  const metric_id = newId();
  await w.owner
    .insertInto('own_metrics')
    .values({
      id: metric_id,
      cluster_id: c.id,
      org_id: c.orgId,
      name: `${MARK}_${name}`,
      type: 'gauge',
    })
    .execute();
  const source_id = newId();
  await w.owner
    .insertInto('own_sources')
    .values({
      id: source_id,
      cluster_id: c.id,
      org_id: c.orgId,
      kind: 'push',
      key: `${MARK}-${source_id}`,
      label: `${MARK}-source`,
      token_id: tokenId ?? null,
    })
    .execute();
  await w.owner
    .insertInto('own_series')
    .values({
      cluster_id: c.id,
      org_id: c.orgId,
      metric_id,
      source_id,
      series_name: `${MARK}_${name}`,
      fingerprint: sha256(metric_id).toString('hex').slice(0, 24),
      labels: JSON.stringify({ shop: MARK }),
      ...(server ? { owner_kind: 'server', owner_name: server } : {}),
    })
    .execute();
}

const facts = (c: Cluster, node: string, services: number | null, os: string | null) =>
  w.owner
    .insertInto('agent_facts')
    .values({ cluster_id: c.id, org_id: c.orgId, node, services, os })
    .execute();

const monitor = (a: Account, v: Record<string, unknown> = {}) => {
  const id = newId();
  return w.owner
    .insertInto('uptime_monitors')
    .values({
      id,
      org_id: a.orgId,
      name: `${MARK}-monitor`,
      kind: 'http',
      target: `https://${MARK}.example/health`,
      host: `${MARK}.example`,
      interval_s: 300,
      checker: 'cloud',
      ...v,
    })
    .execute()
    .then(() => id);
};

const event = (a: Account, name: string, at: Date, props: Record<string, string> = {}) =>
  w.owner
    .insertInto('funnel_events')
    .values({
      id: newId(),
      org_id: a.orgId,
      user_id: a.userId,
      name,
      ts: at,
      props: JSON.stringify(props),
      once_key: null,
    })
    .execute();

beforeAll(async () => {
  w = await cloudWorld();
  internal = await buildInternalApp(
    { token: 'b'.repeat(48), adminToken: TOKEN, host: '127.0.0.1', port: 0 },
    {
      systemDb: w.owner,
      entitlements: w.app.entitlements!,
      funnel: w.app.funnel,
      logLevel: 'silent',
      now: () => NOW,
      version: SERVED,
    },
  );
  await internal.ready();
}, 120_000);

afterAll(async () => {
  await internal?.close();
  await w?.close();
});

beforeEach(async () => {
  NOW = Date.now();
  await clear();
});

// ------------------------------------------------------------------------------------ the list

describe('GET /internal/admin/agents', () => {
  it('with no account at all: nothing, and no error', async () => {
    const out = await get<List>('/agents');
    expect(out).toMatchObject({ agents: [], total: 0, served: SERVED });
    expect(out.totals).toMatchObject({ all: 0, sending: 0, silent: 0, refused: 0, nodesNow: 0 });
    expect((await get<Keys>('/keys')).keys).toEqual([]);
    const o = await get<Overview>('/overview');
    expect(o).toMatchObject({ looks: [], users: 0, new: [], unknownKeyRequests: 0 });
    expect(await get('/counts')).toEqual({ monitors: 0, users: 0, agents: 0, keys: 0 });
  });

  it('a server of a fleet and a cluster: whose, what each sends, never a name inside', async () => {
    const sara = await account('sara@storefront.internal', 'Storefront');
    const fleet = await cluster(sara, 'shop servers');
    const web1 = await agent(fleet, 'web-1');
    await agent(fleet, 'web-2', { version: '1.36.4', seen: 3 * HOUR });
    await objects(fleet, 'DockerContainer', 42, 'web-1');
    await objects(fleet, 'DockerContainer', 7, 'web-1', true);
    await objects(fleet, 'DockerContainer', 18, 'web-2');
    await jobs(fleet, 6, 'web-1');
    await app(fleet, 'redis', 'web-1');
    await app(fleet, 'redis', 'web-1');
    await app(fleet, 'postgres', 'web-1');
    await facts(fleet, 'web-1', 11, 'Ubuntu 24.04.1 LTS');
    await ownMetric(fleet, 'orders', 'web-1');
    await ownMetric(fleet, 'carts', null);
    await monitor(sara); // named on Monitors only
    await w.owner
      .insertInto('certificates')
      .values({
        cert_id: sha256('cert').toString('hex').slice(0, 16),
        cluster_id: fleet.id,
        org_id: fleet.orgId,
        node: 'web-1',
        chain: 'complete',
        fingerprint: sha256('leaf').toString('hex'),
        names: [`${MARK}.example`],
        not_before: ago(DAY),
        not_after: new Date(NOW + DAY),
      })
      .execute();

    const acme = await account('devops@acme.internal', 'Acme', { plan: 'pro', source: 'billing' });
    const prod = await cluster(acme, 'production', 'kubernetes');
    for (let i = 0; i < 50; i++) await agent(prod, `node-${i}`, { mode: 'node' });
    await agent(prod, 'cluster-agent', { mode: 'cluster', caps: { cilium: true } });
    await objects(prod, 'Node', 50);
    await objects(prod, 'Pod', 146);
    await objects(prod, 'Deployment', 9);
    await jobs(prod, 14, '', 'cronjob');

    const out = await get<List>('/agents');
    expect(out.agents.map((a) => a.name)).toEqual(['production', 'web-1', 'web-2']);
    expect(out.totals).toMatchObject({ all: 3, sending: 2, silent: 1, old: 1, nodesNow: 51 });
    const [k8s, one, two] = out.agents;
    expect(k8s).toMatchObject({
      id: prod.id,
      kind: 'cluster',
      nodes: 50,
      org: { name: 'Acme', plan: 'pro', state: 'active' },
      owner: { email: 'devops@acme.internal', testAccount: false },
      containers: 146,
      // A cluster's services are its workloads, told on its own page.
      services: null,
      jobs: 14,
      apps: 0,
      state: 'sending',
      newest: true,
      old: false,
    });
    expect(one).toMatchObject({
      id: web1,
      kind: 'server',
      fleet: 'shop servers',
      system: 'Ubuntu 24.04.1 LTS',
      containers: 42,
      services: 11,
      jobs: 6,
      apps: 3,
      // One of the fleet's two metrics names this server; the other names none.
      metrics: 1,
      state: 'sending',
    });
    expect(two).toMatchObject({ state: 'silent', old: true, containers: 18, services: null });
    expect(Date.parse(two!.lastDataAt!)).toBe(NOW - 3 * HOUR);

    // The sum the brief asks for: nodes that send now are the Orgs page's.
    const orgs = await get<{ orgs: { nodesNow: number }[] }>('/orgs');
    expect(orgs.orgs.reduce((n, o) => n + o.nodesNow, 0)).toBe(out.totals.nodesNow);

    interface Detail {
      agent: AgentRow;
      series: number;
      appTypes: { type: string; n: number }[];
      certificates: number;
      workloads: number | null;
      metricsOfFleet: number;
      connections: { state: string; cause: string | null };
      cilium: boolean;
      security: { state: string };
      days: { day: string; samples: number | null }[];
      installMethod: string | null;
      key: { prefix: string; revoked: boolean } | null;
      clockOffsetMs: number;
      machines: { name: string; clusterAgent: boolean }[];
    }
    const page = await get<Detail>(`/agents/${web1}`);
    expect(page).toMatchObject({
      series: 1000,
      appTypes: [
        { type: 'redis', n: 2 },
        { type: 'postgres', n: 1 },
      ],
      certificates: 1,
      workloads: null,
      metricsOfFleet: 1,
      connections: { state: 'on', cause: null },
      installMethod: 'script',
      key: { prefix: fleet.token.prefix, revoked: false },
      clockOffsetMs: 12,
      machines: [],
    });
    expect(page.days).toHaveLength(14);
    expect(page.days.at(-1)!.day).toBe(new Date(NOW).toISOString().slice(0, 10));
    const cl = await get<Detail>(`/agents/${prod.id}`);
    expect(cl.machines).toHaveLength(51);
    expect(cl).toMatchObject({ workloads: 9, cilium: true, series: 51_000 });
    expect(cl.machines.filter((m) => m.clusterAgent)).toHaveLength(1);
    await get(`/agents/${newId()}`, 404);
    await get('/agents/nothing', 404);
  });

  it('searches, filters, orders and pages; a markup name is only a name', async () => {
    const max = await account('max@lab.internal', 'Lab <script>alert(1)</script>');
    const lab = await cluster(max, 'lab');
    await agent(lab, 'home-lab', { version: '1.31.0' });
    await agent(lab, 'new-box');
    await agent(lab, 'long-gone', { seen: 31 * DAY });
    await objects(lab, 'DockerContainer', 3, 'new-box');
    const noor = await account('noor@clinic.internal', 'Clinic');
    const clinic = await cluster(noor, 'clinic');
    await agent(clinic, 'db-main', { seen: 20 * MINUTE });

    const names = async (q: string) => (await get<List>(`/agents${q}`)).agents.map((a) => a.name);
    expect(await names('')).toEqual(['home-lab', 'new-box', 'db-main']);
    expect(await names('?q=CLINIC')).toEqual(['db-main']);
    expect(await names('?q=max@lab')).toEqual(['home-lab', 'new-box']);
    expect(await names('?q=script')).toEqual(['home-lab', 'new-box']);
    expect(await names('?q=1.31')).toEqual(['home-lab']);
    expect(await names('?state=silent')).toEqual(['db-main']);
    expect(await names('?state=old')).toEqual(['home-lab']);
    expect(await names('?state=gone')).toEqual(['long-gone']);
    expect(await names(`?user=${noor.userId}`)).toEqual(['db-main']);
    expect(await names(`?org=${max.orgId}`)).toEqual(['home-lab', 'new-box']);
    expect(await names('?org=x')).toEqual([]);
    expect(await names('?sort=containers&dir=desc')).toEqual(['new-box', 'home-lab', 'db-main']);
    expect(await names('?sort=version')).toEqual(['home-lab', 'new-box', 'db-main']);
    expect(await names('?sort=lastDataAt')).toEqual(['db-main', 'home-lab', 'new-box']);
    expect(await names('?limit=1&offset=1')).toEqual(['new-box']);
    const all = await get<List>('/agents?limit=1');
    expect(all.total).toBe(3);
    expect(all.totals).toMatchObject({ all: 3, gone: 1, old: 1, silent: 1 });
    await get('/agents?sort=token_hash', 400);
  });

  it('a suspended org and one being deleted: neither silent nor to look at; a deleted one: gone', async () => {
    const a = await account('a@sus.internal', 'Suspended');
    await agent(await cluster(a, 'f1'), 'srv-a', { seen: 2 * DAY });
    await w.owner
      .updateTable('orgs')
      .set({ suspended_at: ago(DAY), suspended_reason: 'x' })
      .where('id', '=', a.orgId)
      .execute();
    const b = await account('b@del.internal', 'Leaving');
    await agent(await cluster(b, 'f2'), 'srv-b', { seen: DAY });
    await w.owner
      .updateTable('orgs')
      .set({ deletion_requested_at: ago(DAY), deletion_due_at: new Date(NOW + 6 * DAY) })
      .where('id', '=', b.orgId)
      .execute();
    const c = await account('c@gone.internal', 'Gone');
    await agent(await cluster(c, 'f3'), 'srv-c');
    await w.owner.deleteFrom('orgs').where('id', '=', c.orgId).execute();

    const out = await get<List>('/agents');
    expect(out.agents.map((x) => [x.name, x.state, x.org.state])).toEqual([
      ['srv-a', 'stopped', 'suspended'],
      ['srv-b', 'stopped', 'deleting'],
    ]);
    expect(out.totals).toMatchObject({ all: 2, stopped: 2, silent: 0 });
    expect((await get<Overview>('/overview')).looks).toEqual([]);
  });

  it('a page of 50 of 1,000 agents in under 300 ms', async () => {
    const ids: { a: Account; c: Cluster }[] = [];
    for (let i = 0; i < 40; i++) {
      const a = await account(`u${i}@many.example`, `Org ${i}`);
      ids.push({ a, c: await cluster(a, `fleet ${i}`) });
    }
    await sql`
      INSERT INTO agent_instances (id, cluster_id, org_id, node, mode, agent_version, capabilities,
                                   series, last_seen_at)
      SELECT gen_random_uuid(), c.id, c.org_id, 'srv-' || n, 'docker', '1.38.1',
             '{"ebpf":"enabled"}', 900, ${ago(MINUTE)}::timestamptz
        FROM clusters c, generate_series(1, 25) n`.execute(w.owner);
    await sql`
      INSERT INTO objects (id, cluster_id, org_id, kind, name, node, uid, source)
      SELECT gen_random_uuid(), a.cluster_id, a.org_id, 'DockerContainer', ${MARK} || n, a.node,
             gen_random_uuid()::text, 'docker'
        FROM agent_instances a, generate_series(1, 40) n`.execute(w.owner);
    await sql`
      INSERT INTO agent_days (org_id, cluster_id, node, day, samples, last_ok_at)
      SELECT a.org_id, a.cluster_id, a.node, current_date - n, 1000000, now() - n * interval '1 day'
        FROM agent_instances a, generate_series(0, 29) n`.execute(w.owner);
    await sql`ANALYZE agent_instances, objects, agent_days, clusters`.execute(w.owner);
    const took: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      const out = await get<List>(`/agents?offset=${i * 50}`);
      took.push(performance.now() - t);
      expect(out.agents).toHaveLength(50);
      expect(out.total).toBe(1000);
      expect(out.agents[0]!.containers).toBe(40);
    }
    took.sort((a, b) => a - b);
    // A shared CI runner is several times slower than a server.
    expect(took[3]).toBeLessThan(process.env.CI ? 1200 : 300);
    console.log(`1,000 agents, a page of 50: ${took.map((t) => t.toFixed(0)).join(', ')} ms`);
  }, 60_000);
});

// ---------------------------------------------------------------------- what ingest writes down

describe('what each agent sent and what was refused (ingest)', () => {
  const sample = (host: string) => [
    {
      labels: { __name__: 'watchlog_agent_series', host },
      value: 1000,
      timestampMs: NOW,
    },
  ];
  const write = (token: string, host: string, headers: Record<string, string> = {}) =>
    w.app.inject({
      method: 'POST',
      url: '/ingest/v1/write',
      headers: {
        ...headers,
        authorization: `Bearer ${token}`,
        'x-watchlog-agent': host,
        'user-agent': 'watchlog-agent/1.37.1',
        'content-type': 'application/x-protobuf',
        'content-encoding': 'snappy',
      },
      payload: encode(sample(host).map((s) => ({ ...s, labels: { ...s.labels, run: RUN } }))),
    });
  const flush = () => w.app.agentDays!.flush();

  it('counts samples a day, and says when a key was used', async () => {
    const a = await account('ann@count.internal', 'Count');
    const c = await cluster(a, 'fleet');
    await w.owner.updateTable('cluster_tokens').set({ last_used_at: null }).execute();
    for (let i = 0; i < 3; i++) expect((await write(c.token.value, 'srv')).statusCode).toBe(204);
    await flush();
    const days = await w.owner
      .selectFrom('agent_days')
      .select(['node', 'samples', 'refused', 'version', 'token_id', 'last_ok_at'])
      .execute();
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ node: 'srv', refused: 0, version: '1.37.1' });
    expect(Number(days[0]!.samples)).toBe(3);
    expect(days[0]!.token_id).toBe(c.token.id);
    expect((await write(c.token.value, 'srv')).statusCode).toBe(204);
    await flush();
    const [d] = await w.owner.selectFrom('agent_days').select('samples').execute();
    expect(Number(d!.samples)).toBe(4);
    const key = (await get<Keys>('/keys')).keys[0]!;
    expect(key).toMatchObject({ state: 'in_use', agents: 1, sending: 1, names: ['srv'] });
  });

  it('where an agent connects from: the last address and its country, on its rows only', async () => {
    const a = await account('ann@from.internal', 'From');
    const c = await cluster(a, 'fleet');
    await agent(c, 'srv');
    await agent(c, 'quiet');
    const at = (ip: string, cc: string) => ({ 'x-real-ip': ip, 'cf-ipcountry': cc });
    expect((await write(c.token.value, 'srv', at('203.0.113.7', 'DE'))).statusCode).toBe(204);
    await flush();
    const row = async (name: string) =>
      (await get<List>('/agents')).agents.find((x) => x.name === name)!;
    expect((await row('srv')).address).toEqual({ ip: '203.0.113.7', country: 'DE' });
    expect((await row('quiet')).address).toBeNull();
    // It moved: the earlier address is gone, not kept beside it.
    await write(c.token.value, 'srv', at('2001:db8::9', 'XX'));
    await flush();
    expect((await row('srv')).address).toEqual({ ip: '2001:db8::9', country: null });
    const kept = await w.owner.selectFrom('agent_addresses').select(['node', 'org_id']).execute();
    expect(kept).toEqual([{ node: 'srv', org_id: a.orgId }]);
    expect((await get<List>('/agents?q=2001:db8')).agents.map((x) => x.name)).toEqual(['srv']);
    // A key that doesn't work tells of nobody.
    await write('wl_ct_nobodys-key', 'srv', at('198.51.100.1', 'US'));
    await flush();
    expect((await row('srv')).address!.ip).toBe('2001:db8::9');
    // Gone 30 days after it was last heard from, and with its cluster.
    await pruneAgentDays(w.owner, NOW + 29 * DAY);
    expect(await w.owner.selectFrom('agent_addresses').select('node').execute()).toHaveLength(1);
    await pruneAgentDays(w.owner, NOW + 31 * DAY);
    expect(await w.owner.selectFrom('agent_addresses').select('node').execute()).toEqual([]);
  });

  it('a cluster is where its own agent is; each node has its own', async () => {
    const a = await account('kim@from.internal', 'From');
    const c = await cluster(a, 'prod', 'kubernetes');
    await agent(c, 'node-1', { mode: 'node' });
    await agent(c, 'cluster-agent', { mode: 'cluster', seen: 50_000 });
    await write(c.token.value, 'node-1', { 'x-real-ip': '203.0.113.1', 'cf-ipcountry': 'FR' });
    await flush();
    const one = async () => (await get<List>('/agents')).agents[0]!;
    expect((await one()).address!.ip).toBe('203.0.113.1');
    await write(c.token.value, 'cluster-agent', {
      'x-real-ip': '203.0.113.2',
      'cf-ipcountry': 'NL',
    });
    await flush();
    expect((await one()).address).toEqual({ ip: '203.0.113.2', country: 'NL' });
    const page = await get<{ machines: { name: string; address: { ip: string } | null }[] }>(
      `/agents/${c.id}`,
    );
    expect(page.machines.map((m) => [m.name, m.address?.ip])).toEqual([
      ['cluster-agent', '203.0.113.2'],
      ['node-1', '203.0.113.1'],
    ]);
  });

  it("a revoked key: its agent is refused, and whose it is known; never the key's hash", async () => {
    const liam = await account('liam@orders.internal', 'Orders');
    const c = await cluster(liam, 'orders');
    await w.owner
      .updateTable('cluster_tokens')
      .set({ revoked_at: ago(DAY), last_used_at: null })
      .where('id', '=', c.token.id)
      .execute();
    for (let i = 0; i < 5; i++)
      expect((await write(c.token.value, 'orders-prod')).statusCode).toBe(401);
    await flush();
    const out = await get<List>('/agents');
    expect(out.agents).toHaveLength(1);
    expect(out.agents[0]).toMatchObject({
      name: 'orders-prod',
      state: 'refused',
      owner: { email: 'liam@orders.internal' },
      version: '1.37.1',
      old: true,
      lastDataAt: null,
      containers: null,
      services: null,
      refusals: { today: 5, status: 401, endpoint: null, key: true },
    });
    const page = await get<{ key: object; days: { samples: number | null }[]; security: object }>(
      `/agents/${out.agents[0]!.id}`,
    );
    expect(page.key).toEqual({ prefix: c.token.prefix, revoked: true, retired: false });
    expect(page.security).toEqual({ state: 'unknown', cause: null });
    const keys = await get<Keys>('/keys');
    expect(keys.keys[0]).toMatchObject({
      prefix: `wl_ct_${c.token.prefix}`,
      state: 'refused',
      refusedToday: 5,
      names: ['orders-prod'],
      lastUsedAt: null,
      byOwner: true,
    });
    const body = JSON.stringify([out, page, keys]);
    expect(body).not.toContain(c.token.value);
    expect(body).not.toContain(sha256(c.token.value).toString('hex'));
    expect(body).not.toContain(sha256(c.token.value).toString('base64'));
    const o = await get<Overview>('/overview');
    expect(o.looks[0]).toMatchObject({
      kind: 'refused',
      email: 'liam@orders.internal',
      requests: 5,
      status: 401,
      agents: [{ name: 'orders-prod' }],
    });
  });

  it("a deleted cluster's key still has its owner; a key nobody has is only counted", async () => {
    const a = await account('eve@retired.internal', 'Retired');
    const c = await cluster(a, 'old fleet');
    const session = await import('../src/modules/auth/sessions.js').then((m) =>
      m.createSession(w.owner, a.userId, { ttlMs: HOUR } as never),
    );
    const gone = await w.app.inject({
      method: 'DELETE',
      url: `/api/v1/clusters/${c.id}`,
      cookies: { wl_session: (session as { token: string }).token },
    });
    expect(gone.statusCode, gone.body).toBe(204);
    expect((await write(c.token.value, 'left-behind')).statusCode).toBe(401);
    for (let i = 0; i < 4; i++) {
      expect((await write(`wl_ct_${'x'.repeat(42)}${i}`, `stranger-${i}`)).statusCode).toBe(401);
    }
    // Without a WatchLog key: somebody's scanner, not counted.
    expect((await write('hello', 'nobody')).statusCode).toBe(401);
    await flush();
    const out = await get<List>('/agents');
    expect(out.agents).toHaveLength(1);
    expect(out.agents[0]).toMatchObject({
      name: 'left-behind',
      state: 'refused',
      fleet: null,
      owner: { email: 'eve@retired.internal' },
    });
    const page = await get<{ key: object }>(`/agents/${out.agents[0]!.id}`);
    expect(page.key).toEqual({ prefix: c.token.prefix, revoked: false, retired: true });
    expect((await get<Keys>('/keys')).keys).toMatchObject([
      { state: 'refused', retired: true, prefix: `wl_ct_${c.token.prefix}`, refusedToday: 1 },
    ]);
    const o = await get<Overview>('/overview');
    expect(o).toMatchObject({ unknownKeyRequests: 4, goneKeyRequests: 0 });
    // Nothing of a stranger's key or name is kept.
    const rows = await sql<{ t: string }>`SELECT k::text AS t FROM key_refusals k`.execute(w.owner);
    expect(rows.rows.map((r) => r.t).join()).not.toContain('stranger');
    // Then its organization goes too: its requests have no owner, and are told apart.
    await w.owner.deleteFrom('orgs').where('id', '=', a.orgId).execute();
    await write(c.token.value, 'left-behind');
    await flush();
    expect(await get<Overview>('/overview')).toMatchObject({
      unknownKeyRequests: 4,
      goneKeyRequests: 1,
    });
  });

  it('a wrong body is an error of the agent, a suspended org is not', async () => {
    const a = await account('bob@err.internal', 'Err');
    const c = await cluster(a, 'fleet');
    await agent(c, 'srv');
    const bad = () =>
      w.app.inject({
        method: 'POST',
        url: '/ingest/v1/write',
        headers: {
          authorization: `Bearer ${c.token.value}`,
          'x-watchlog-agent': 'srv',
          'content-type': 'application/x-protobuf',
          'content-encoding': 'snappy',
        },
        payload: Buffer.from(`${MARK} not snappy`),
      });
    expect((await bad()).statusCode).toBe(400);
    await flush();
    // One bad minute is nothing to look at; five are.
    expect((await get<Overview>('/overview')).looks).toEqual([]);
    await w.owner
      .updateTable('ingest_errors')
      .set({ failing_since: ago(6 * MINUTE) })
      .execute();
    const o = await get<Overview>('/overview');
    expect(o.looks).toMatchObject([
      { kind: 'error', status: 400, endpoint: 'write', requests: 1, agents: [{ name: 'srv' }] },
    ]);
    expect((await get<List>('/agents')).agents[0]).toMatchObject({
      state: 'sending',
      error: { status: 400, endpoint: 'write' },
    });
    await w.owner
      .updateTable('orgs')
      .set({ suspended_at: new Date(NOW) })
      .execute();
    w.app.entitlements!.invalidate(a.orgId);
    expect((await bad()).statusCode).toBe(402);
    await flush();
    const [d] = await w.owner.selectFrom('agent_days').select('refused').execute();
    expect(d!.refused).toBe(1);
  });

  it('keeps what it could not write, and caps names and keys', async () => {
    const warned: string[] = [];
    const log = { warn: (_: object, m: string) => void warned.push(m) };
    const a = await account('cap@cap.internal', 'Cap');
    const c = await cluster(a, 'fleet');
    const days = new AgentDays(w.owner, log, () => NOW);
    const who = { clusterId: c.id, tokenId: c.token.id, node: 'srv', version: null };
    days.accepted(who, 10);
    await w.owner.schema.alterTable('agent_days').renameTo('agent_days_away').execute();
    try {
      await days.flush();
    } finally {
      await w.owner.schema.alterTable('agent_days_away').renameTo('agent_days').execute();
    }
    expect(warned).toEqual(['agent days not recorded']);
    days.accepted(who, 5);
    await days.flush();
    const [d] = await w.owner.selectFrom('agent_days').select('samples').execute();
    expect(Number(d!.samples)).toBe(15);
    // 1,200 invented keys between two writes: one row.
    for (let i = 0; i < 1200; i++) days.refusedKey(`wl_ct_${i}`, { node: `n${i}`, version: null });
    await days.flush();
    const r = await w.owner.selectFrom('key_refusals').select(['requests', 'node']).execute();
    expect(r).toEqual([{ requests: 1200, node: '' }]);
  });

  it('tells an agent from a collector, and a name from anything else', () => {
    const of = (agent: string, ua = '') => agentOf({ 'x-watchlog-agent': agent, 'user-agent': ua });
    expect(of('web-1', 'watchlog-agent/1.38.1')).toEqual({ node: 'web-1', version: '1.38.1' });
    expect(of('cluster-agent', 'watchlog-cluster-agent/1.38.1').version).toBe('1.38.1');
    expect(of('integrations:web-1').node).toBeNull();
    expect(of('<script>').node).toBeNull();
    expect(of('').node).toBeNull();
  });
});

// ---------------------------------------------------------------------------- the worker's part

describe('what only the metrics know (the worker)', () => {
  const log = { info: () => undefined, warn: () => undefined };

  it('counts services and groups, reads the system, fills earlier days once, and prunes', async () => {
    const a = await account('vic@facts.internal', 'Facts');
    const c = await cluster(a, 'fleet');
    await agent(c, 'web-1');
    await agent(c, 'quiet', { seen: 2 * HOUR });
    await facts(c, 'quiet', 4, 'Debian GNU/Linux 12 (bookworm)');
    const at = (ago: number) => NOW - ago;
    const s = (name: string, labels: Record<string, string>, value: number, t: number) => ({
      labels: { __name__: name, host: 'web-1', ...labels },
      value,
      timestampMs: t,
    });
    const r = await writeSeries(
      w.app,
      c.token.value,
      [
        s('watchlog_agent_series', {}, 900, at(MINUTE)),
        s('watchlog_agent_series', { day: 'y' }, 900, at(DAY)),
        s('watchlog_server_info', { os: 'Ubuntu 24.04.1 LTS' }, 1, at(MINUTE)),
        s('watchlog_service_state', { unit: `${MARK}-a.service`, state: 'active' }, 1, at(MINUTE)),
        s('watchlog_service_state', { unit: `${MARK}-b.service`, state: 'failed' }, 1, at(MINUTE)),
        s('watchlog_process_group_instances', { group: `${MARK}-g` }, 3, at(MINUTE)),
        s('watchlog_process_group_instances', { group: 'other processes' }, 9, at(MINUTE)),
      ],
      'web-1',
    );
    expect(r.statusCode).toBe(204);
    const victoria = new VictoriaQueryClient(TEST_VM_URL);
    await victoria.settleWrites();
    const deps = { systemDb: w.owner, victoria, log };
    await recordAgentFacts(deps, NOW);
    const out = await get<List>('/agents');
    expect(out.agents.find((x) => x.name === 'web-1')).toMatchObject({
      services: 3,
      system: 'Ubuntu 24.04.1 LTS',
    });
    // One that is silent keeps what was last known of it.
    expect(out.agents.find((x) => x.name === 'quiet')).toMatchObject({ services: 4 });

    await w.app.agentDays!.flush();
    expect(await fillEarlierDays(deps, NOW)).toBe(1);
    expect(await fillEarlierDays(deps, NOW)).toBe(0);
    const day = new Date(NOW - DAY).toISOString().slice(0, 10);
    const id = out.agents.find((x) => x.name === 'web-1')!.id;
    const page = await get<{ days: { day: string; samples: number | null }[] }>(`/agents/${id}`);
    expect(page.days.find((d) => d.day === day)!.samples).toBe(900);
    // Before counting began and not in the metrics: not known, never 0.
    expect(page.days[0]!.samples).toBeNull();

    await w.owner
      .insertInto('agent_days')
      .values({ cluster_id: c.id, org_id: c.orgId, node: 'web-1', day: ago(31 * DAY) })
      .execute();
    expect(await pruneAgentDays(w.owner, NOW)).toBe(1);
  });

  it('a metrics store that is away changes nothing and breaks nothing', async () => {
    const a = await account('dan@down.internal', 'Down');
    const c = await cluster(a, 'fleet');
    await agent(c, 'web-1');
    await facts(c, 'web-1', 7, 'Debian GNU/Linux 12 (bookworm)');
    const victoria = new VictoriaQueryClient('http://127.0.0.1:9', 500, 500);
    await agentFactsTask({ systemDb: w.owner, victoria, log })(NOW);
    expect((await get<List>('/agents')).agents[0]).toMatchObject({ services: 7 });
  });
});

// -------------------------------------------------------------------------------- the monitors

describe('GET /internal/admin/monitors', () => {
  interface Monitors {
    monitors: MonitorRow[];
    total: number;
    totals: Record<string, number>;
  }
  const http = (host: string, path = '/') => ({ target: `https://${host}${path}`, host });

  it('whose, its name and address, how it is checked and how it is; the worst first', async () => {
    const sara = await account('sara@shop.internal', 'Shop');
    const acme = await account('devops@acme.internal', 'Acme', { plan: 'pro' });
    const fleet = await cluster(acme, 'office');
    await monitor(sara, { name: 'Shop', ...http('shop.example'), state: 'up' });
    const down = await monitor(sara, {
      name: 'Orders API',
      ...http('api.shop.example', '/v1/health?key=zzhidden&zzhidden&page=2'),
      state: 'down',
      state_since: ago(2 * HOUR),
      state_error_kind: 'timeout',
      state_error: `${MARK} said so`,
    });
    await monitor(sara, {
      name: 'Word',
      kind: 'keyword',
      keyword: MARK,
      ...http('word.example'),
      paused_at: ago(DAY),
      pause_reason: 'person',
      state: 'down',
      state_error_kind: 'timeout',
    });
    await monitor(acme, {
      name: 'DB',
      kind: 'tcp',
      target: 'db.local:5432',
      host: 'db.local',
      checker: 'agent',
      checker_cluster_id: fleet.id,
      checker_host: 'office-1',
      interval_s: 60,
      state: 'up',
    });
    await monitor(acme, {
      name: 'Left behind',
      kind: 'ping',
      target: '10.0.0.9',
      host: '10.0.0.9',
      checker: 'agent',
      state: 'up',
    });
    const hour = (h: number, checks: number, failures: number) => ({
      monitor_id: down,
      org_id: sara.orgId,
      hour: new Date(Math.floor((NOW - h * HOUR) / HOUR) * HOUR),
      checks,
      failures,
    });
    await w.owner
      .insertInto('uptime_hours')
      .values([hour(1, 12, 12), hour(2, 12, 1), hour(30, 12, 12)])
      .execute();

    const out = await get<Monitors>('/monitors');
    expect(out.monitors.map((m) => [m.name, m.state])).toEqual([
      ['Orders API', 'down'],
      ['DB', 'up'],
      ['Shop', 'up'],
      ['Word', 'paused'],
      ['Left behind', 'unchecked'],
    ]);
    expect(out.totals).toEqual({
      all: 5,
      up: 2,
      slow: 0,
      down: 1,
      waiting: 0,
      paused: 1,
      unchecked: 1,
    });
    expect(out.monitors[0]).toMatchObject({
      // The query's names stay, its values don't (and MARK is in no answer: see get()).
      address: 'https://api.shop.example/v1/health?key=…&…&page=…',
      kind: 'http',
      intervalS: 300,
      checker: 'cloud',
      from: null,
      owner: { email: 'sara@shop.internal' },
      org: { name: 'Shop', plan: 'free', state: 'active' },
      errorKind: 'timeout',
      since: ago(2 * HOUR).toISOString(),
      checks24h: 24,
      failures24h: 13,
    });
    expect(out.monitors[1]).toMatchObject({
      address: 'db.local:5432',
      checker: 'agent',
      from: 'office-1',
      intervalS: 60,
      checks24h: 0,
    });
    expect(out.monitors[3]).toMatchObject({ pauseReason: 'person', errorKind: null });
    expect(await get('/counts')).toMatchObject({ monitors: 5 });
  });

  it('searches, filters, orders and pages; one user has only theirs', async () => {
    const a = await account('a@one.internal', 'One');
    const b = await account('b@two.internal', 'Two');
    for (let i = 1; i <= 12; i++)
      await monitor(a, { name: `m-${i}`, ...http(`m${i}.example`), state: 'up' });
    await monitor(b, { name: 'theirs', ...http('b.example'), state: 'slow' });
    const names = async (q: string) =>
      (await get<Monitors>(`/monitors${q}`)).monitors.map((m) => m.name);
    expect(await names(`?user=${b.userId}`)).toEqual(['theirs']);
    expect(await names(`?org=${a.orgId}&sort=name&dir=desc&limit=2`)).toEqual(['m-12', 'm-11']);
    expect(await names('?sort=name&limit=2&offset=10')).toEqual(['m-11', 'm-12']);
    expect(await names('?q=b.EXAMPLE')).toEqual(['theirs']);
    expect(await names('?q=b@two')).toEqual(['theirs']);
    expect(await names('?state=slow')).toEqual(['theirs']);
    expect(await names('?kind=ping')).toEqual([]);
    expect(await names('?user=nobody')).toEqual([]);
    expect((await get<Monitors>(`/monitors?user=${b.userId}`)).totals.all).toBe(1);
    await get('/monitors?sort=secret', 400);
  });

  it("a suspended org's are checked by nobody; Measurements' own aren't listed", async () => {
    const a = await account('s@sus.internal', 'Sus');
    await monitor(a, { name: 'mine', ...http('s.example'), state: 'up' });
    await w.owner
      .updateTable('orgs')
      .set({ suspended_at: ago(HOUR) })
      .execute();
    const ours = await account('system@ours.internal', 'System');
    await monitor(ours);
    await w.owner.insertInto('measurement_system').values({ system_org_id: ours.orgId }).execute();
    const out = await get<Monitors>('/monitors');
    expect(out.monitors.map((m) => [m.name, m.state])).toEqual([['mine', 'unchecked']]);
    expect(await get('/counts')).toMatchObject({ monitors: 1 });
  });

  it('with none at all: nothing, and no error', async () => {
    expect(await get('/monitors')).toMatchObject({ monitors: [], total: 0, totals: { all: 0 } });
  });
});

// ------------------------------------------------------------------------------------ the keys

describe('GET /internal/admin/keys', () => {
  async function apiToken(a: Account, v: Record<string, unknown>) {
    const id = newId();
    await w.owner
      .insertInto('api_tokens')
      .values({
        id,
        org_id: a.orgId,
        user_id: a.userId,
        name: 'grafana-sync',
        prefix: 'wl_pat_7Fq2',
        token_hash: sha256(id),
        last_used_ip: '203.0.113.77',
        created_at: ago(20 * DAY),
        ...v,
      } as never)
      .execute();
    return id;
  }

  it('every kind with whose, how and its state; newest use first; no address and no hash', async () => {
    const a = await account('devops@acme.internal', 'Acme', { plan: 'pro' });
    const c = await cluster(a, 'production', 'kubernetes');
    await agent(c, 'n1', { mode: 'node' });
    await agent(c, 'n2', { mode: 'node', seen: HOUR });
    await w.owner
      .updateTable('cluster_tokens')
      .set({ last_used_at: ago(10_000) })
      .execute();
    const used = await apiToken(a, { last_used_at: ago(MINUTE), used_rest_at: ago(MINUTE) });
    await apiToken(a, { name: 'old script' });
    await apiToken(a, { name: 'was', expires_at: ago(DAY) });
    await apiToken(a, { name: 'gone', revoked_at: ago(DAY) });
    const client = newId();
    await w.owner
      .insertInto('oauth_clients')
      .values({
        id: client,
        client_id: 'wlc_1',
        kind: 'dcr',
        client_name: 'Claude',
        redirect_uris: ['https://claude.ai/cb'],
      } as never)
      .execute();
    const claude = await apiToken(a, {
      kind: 'oauth',
      name: 'Claude',
      prefix: 'wl_oag_9fK2',
      token_hash: null,
      oauth_client_id: client,
      last_used_at: ago(9 * DAY),
    });
    await w.owner
      .insertInto('mcp_calls')
      .values({
        id: newId(),
        org_id: a.orgId,
        token_id: used,
        tool: 'get_problems',
        args: `${MARK}-args`,
        status: 'ok',
        duration_ms: 1,
        bytes: 1,
        at: ago(HOUR),
      })
      .execute();
    const mt = newId();
    await w.owner
      .insertInto('own_metric_tokens')
      .values({
        id: mt,
        cluster_id: c.id,
        org_id: a.orgId,
        name: 'checkout-metrics',
        prefix: 'abcdefgh',
        token_hash: sha256(mt),
        created_by: a.userId,
        last_used_at: ago(2 * MINUTE),
      })
      .execute();
    await ownMetric(c, 'm1', null, mt);
    await ownMetric(c, 'm2', null, mt);

    const out = await get<Keys>('/keys');
    expect(out.keys.map((k) => [k.kind, k.name, k.state])).toEqual([
      ['agent', 'production', 'in_use'],
      ['api', 'grafana-sync', 'in_use'],
      ['metrics', 'checkout-metrics', 'in_use'],
      ['app', 'Claude', 'quiet'],
      ['api', 'old script', 'never'],
    ]);
    expect(out.keys[0]).toMatchObject({ agents: 2, sending: 1, agentId: c.id, byOwner: true });
    expect(out.keys[1]).toMatchObject({ rest: true, questions7d: 1, byOwner: false });
    expect(out.keys[2]).toMatchObject({ metrics: 2, prefix: 'wl_mt_abcdefgh' });
    expect(out.keys[3]).toMatchObject({ prefix: 'wl_oag_9fK2', questions7d: 0 });
    expect(out.totals).toMatchObject({
      all: 5,
      inUse: 3,
      quiet: 1,
      never: 1,
      ended: 2,
      agent: 1,
      api: 2,
      app: 1,
      metrics: 1,
    });
    expect(JSON.stringify(out)).not.toContain('203.0.113.77');
    expect(JSON.stringify(out)).not.toMatch(/hash/i);
    const names = async (q: string) => (await get<Keys>(`/keys${q}`)).keys.map((k) => k.name);
    expect(await names('?kind=api')).toEqual(['grafana-sync', 'old script']);
    expect(await names('?state=unused')).toEqual(['Claude', 'old script']);
    expect((await names('?state=ended')).sort()).toEqual(['gone', 'was']);
    expect(await names('?q=wl_oag')).toEqual(['Claude']);
    expect(await names(`?user=${newId()}`)).toEqual([]);

    // The owner of a token sees that staff saw it: once a day, and not for an agent key.
    const seen = await w.owner
      .selectFrom('api_token_events')
      .select(['token_id', 'kind', 'detail'])
      .where('kind', '=', 'staff_access')
      .execute();
    expect(seen.map((s) => s.token_id)).toContain(claude);
    expect(seen.filter((s) => s.token_id === claude)).toHaveLength(1);
    expect(seen[0]!.detail).toEqual({ page: 'keys', by: 'WatchLog staff' });
    NOW += DAY + MINUTE;
    await get<Keys>('/keys?q=claude');
    const again = await w.owner
      .selectFrom('api_token_events')
      .select('id')
      .where('token_id', '=', claude)
      .where('kind', '=', 'staff_access')
      .execute();
    expect(again).toHaveLength(2);
  });

  it('one key of a fleet names its servers', async () => {
    const a = await account('sara@storefront.internal', 'Storefront');
    const c = await cluster(a, 'fleet');
    for (const n of ['web-10', 'web-2', 'web-1', 'backup']) await agent(c, n);
    await agent(c, 'late', { seen: HOUR });
    const [k] = (await get<Keys>('/keys')).keys;
    expect(k).toMatchObject({
      name: null,
      names: ['backup', 'late', 'web-1'],
      moreNames: 2,
      agents: 5,
      sending: 4,
      agentId: null,
    });
  });
});

// -------------------------------------------------------------------------------- the overview

describe('GET /internal/admin/overview', () => {
  it('what needs a look, worst first, without test accounts', async () => {
    const sara = await account('sara@storefront.internal', 'Storefront');
    const fleet = await cluster(sara, 'fleet');
    await agent(fleet, 'web-1');
    await agent(fleet, 'web-2', { seen: 3 * HOUR });
    await agent(fleet, 'web-3', { seen: 5 * HOUR });
    const max = await account('max@lab.internal', 'Lab');
    await agent(await cluster(max, 'lab'), 'home-lab', { version: '1.31.0' });
    await agent(await cluster(max, 'lab 2'), 'near', { version: '1.38.0' });
    const tester = await account('t@lab.internal', 'Testing', { test: true });
    await agent(await cluster(tester, 'x'), 'silent-test', { seen: HOUR });
    const inst = await account('ida@new.internal', 'New', { createdAt: ago(2 * DAY) });
    await event(inst, 'install_page_seen', ago(2 * HOUR), { kind: 'servers' });
    await event(inst, 'install_command_copied', ago(2 * HOUR));
    const fresh = await account('fay@new.internal', 'Fresh', { createdAt: ago(HOUR) });
    await event(fresh, 'install_command_copied', ago(10 * MINUTE));
    const pay = await account('pay@acme.internal', 'Acme', { createdAt: ago(20 * DAY) });
    await event(pay, 'checkout_opened', ago(4 * DAY), { interval: 'annual', nodes: '7' });
    const paid = await account('ok@acme.internal', 'Paid', { plan: 'pro', source: 'billing' });
    await event(paid, 'checkout_opened', ago(4 * DAY), { interval: 'monthly' });
    await event(paid, 'pro_paid', ago(4 * DAY));

    const o = await get<Overview>('/overview');
    expect(o.looks.map((l) => [l.kind, l.email])).toEqual([
      ['silent', 'sara@storefront.internal'],
      ['installed', 'ida@new.internal'],
      ['checkout', 'pay@acme.internal'],
      ['old', null],
    ]);
    expect(o.looks[0]).toMatchObject({
      count: 2,
      othersSending: 1,
      agents: [{ name: 'web-2' }, { name: 'web-3' }],
    });
    expect(o.looks[1]).toMatchObject({ start: 'servers' });
    expect(o.looks[2]).toMatchObject({ nodes: 7 });
    expect(o.looks[3]).toMatchObject({
      count: 1,
      agents: [{ name: 'home-lab', version: '1.31.0' }],
    });
    expect(o).toMatchObject({ users: 7, newThisWeek: 2, pro: 1, paying: 1 });
    expect(o.new.map((n) => [n.email, n.copied, n.sends])).toEqual([
      ['fay@new.internal', true, false],
      ['ida@new.internal', true, false],
    ]);
    const c = await get<Record<string, number>>('/counts');
    expect(c).toEqual({ monitors: 0, users: 7, agents: 6, keys: 4 });
    expect(c.agents).toBe(o.agents.all);
    expect(c.keys).toBe(o.keys.all);
  });

  it('one user: the way from signing up to paying', async () => {
    const sara = await account('sara@storefront.internal', 'Storefront');
    await w.owner
      .insertInto('alert_channels')
      .values({
        id: newId(),
        org_id: sara.orgId,
        type: 'telegram',
        name: `${MARK} chat`,
        verified_at: ago(10 * DAY),
      })
      .execute();
    for (const d of [1, 8, 15, 29]) await event(sara, 'returned', ago(d * DAY));
    const u = await get<{ way: Record<string, unknown> }>(`/users/${sara.userId}`);
    expect(u.way).toEqual({
      verifiedAt: ago(40 * DAY).toISOString(),
      alerts: { type: 'telegram', at: ago(10 * DAY).toISOString() },
      weeks: 3,
      checkoutAt: null,
      paidAt: null,
    });
    expect(weeksInARow([], new Date(NOW))).toBe(0);
  });

  it('counts minor versions, a major one as far behind, and a development build as none', () => {
    expect(minorsBehind('1.38.1', '1.39.0')).toBe(1);
    expect(minorsBehind('1.31.0', '1.39.0')).toBe(8);
    expect(minorsBehind('1.39.0', '1.39.0')).toBe(0);
    expect(minorsBehind('1.39.1', '1.39.0')).toBe(0);
    expect(minorsBehind('0.9.0', '1.39.0')).toBe(100);
    expect(minorsBehind('1.0.0', '0.0.0-dev')).toBe(0);
  });
});
