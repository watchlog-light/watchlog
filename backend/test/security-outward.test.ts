// SPDX-License-Identifier: AGPL-3.0-only
// What Security reads beside the agents' own look (SPEC §4.20, ADR-355, ADR-356): a report of what
// programs do, stored with nothing the schema doesn't name; Egress's two alerts and a database's
// new destinations; which workloads are new; and the lists of pools and Tor for the agents.
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { outwardOf } from '../src/modules/security/outward.js';
import { readNetwork } from '../src/modules/security/lists/files.js';
import { refreshLists } from '../src/modules/security/lists/daily.js';
import { listsSource } from '../src/modules/security/lists/current.js';
import { networkProblems, relays } from '../src/modules/security/lists/network.js';
import type { TestContext } from './helpers.js';
import { DAY, fixture, MIN, setup as newCluster } from './security-setup.js';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.app.close();
});
async function setup(kind: 'server' | 'kubernetes') {
  const t = await newCluster(kind);
  ctx = t.ctx;
  return t;
}
const unix = (ms: number) => Math.floor(ms / 1000);

/** The lab's Ubuntu server, as an agent of 1.34.0 tells it. */
function withPrograms(programs: object[], looked: Record<string, string> = {}) {
  const r = fixture('ubuntu');
  return {
    ...r,
    v: 3,
    looked: {
      ...(r.looked as object),
      programs: 'ok',
      reads: 'ok',
      wipes: 'ok',
      escapes: 'ok',
      hidden: 'ok',
      pools: 'ok',
      tor: 'ok',
      ...looked,
    },
    programs,
  };
}

describe('a report of what programs do', () => {
  it('is stored without what nobody named, and found at the first look', async () => {
    const t = await setup('server');
    const planted = 'S3cret-in-a-command-line';
    const r = withPrograms([
      {
        path: '',
        is: ['memory'],
        where: { kind: 'service', name: 'app.service', cwd: planted },
        since: unix(Date.now()) - 300,
        args: planted,
        env: [planted],
        pid: 4711,
        to: [
          {
            addr: '198.51.100.9',
            port: 4444,
            open: true,
            at: unix(Date.now()) - 200,
            sni: planted,
          },
        ],
      },
    ]);
    await t.beat(r.node, 'docker', '1.34.0');
    expect(await t.post(r)).toBe(204);
    const [row] = await ctx.db.selectFrom('security_reports').selectAll().execute();
    expect(row!.programs_at).not.toBeNull();
    expect(row!.report).toMatchObject({ kept: 3, programs: [{ is: ['memory'] }] });
    expect(JSON.stringify(row)).not.toContain(planted);
    expect(JSON.stringify(row)).not.toContain('4711');
    await t.round();
    const { body } = await t.page();
    const [found] = body.findings.filter((f: { level: string }) => f.level === 'break-in');
    expect(found).toMatchObject({
      code: 'run_memory_only',
      facts: { node: r.node, kind: 'service', name: 'app.service', path: '' },
    });
    // It learns the rest: what is odd today is how the server is set up.
    const check = (code: string) => body.checks.find((c: { code: string }) => c.code === code);
    expect(check('run_from_tmp').state).toBe('learning');
    expect(check('mining').state).toBe('fine');
  });

  it('an agent without the kernel’s help says what it can’t see, and never that all is fine', async () => {
    const t = await setup('server');
    const r = withPrograms([], {
      programs: 'swept',
      reads: 'no-ebpf',
      wipes: 'no-ebpf',
      escapes: 'no-ebpf',
      hidden: 'ok',
      pools: 'no-ebpf',
      tor: 'list-missing',
    });
    await t.beat(r.node, 'docker', '1.34.0');
    await t.post(r);
    await t.round();
    const { body } = await t.page();
    const check = (code: string) => body.checks.find((c: { code: string }) => c.code === code);
    expect(check('run_memory_only').state).toBe('fine');
    for (const code of ['server_shell', 'reverse_shell', 'secrets_read', 'mining_pool'])
      expect(check(code), code).toMatchObject({
        state: 'blind',
        blind: [{ why: 'no-ebpf', nodes: [r.node] }],
      });
    expect(check('tor').blind).toEqual([{ why: 'no-network-list', nodes: [r.node] }]);
  });
});

describe('what Egress knows', () => {
  const cluster = (t: Awaited<ReturnType<typeof setup>>) => t.cluster as never;
  const alert = async (
    t: Awaited<ReturnType<typeof setup>>,
    key: string,
    labels: object,
    details: object,
    state = 'firing',
  ) => {
    const rule = await ctx.db
      .selectFrom('alert_rules')
      .select(['id', 'org_id'])
      .where('org_id', '=', t.cluster.org_id)
      .where((eb) => eb.or([eb('rule_key', '=', key), eb('default_key', '=', key)]))
      .executeTakeFirstOrThrow();
    await ctx.db
      .insertInto('alert_states')
      .values({
        id: newId(),
        org_id: rule.org_id,
        rule_id: rule.id,
        cluster_id: t.id,
        fingerprint: newId(),
        state,
        severity: 'warning',
        labels: JSON.stringify(labels),
        details: JSON.stringify(details),
        started_at: new Date(),
      } as never)
      .execute();
    return rule.id;
  };

  it('its firing alerts, one line for each that sends', async () => {
    const t = await setup('server');
    const to = { destination: 'internet:198.51.100.9', port: '4444' };
    await alert(
      t,
      'egress.raw_ip',
      { node: 'web-1', ...to },
      {
        connections: 90,
        threshold: 4,
        members: [
          {
            labels: { node: 'web-1', workload_kind: 'Service', workload: 'app.service' },
            connections: 60,
          },
          { labels: { compose_project: 'shop', compose_service: 'api' }, connections: 30 },
          { labels: { compose_project: 'shop', compose_service: 'mailer' }, connections: 2 },
        ],
      },
    );
    const rule = await alert(
      t,
      'egress.large_upload_new',
      { node: 'web-1', container: 'backup', destination: 'files.example', port: '443' },
      { sentBytes: 900 },
    );
    await alert(t, 'egress.raw_ip', { node: 'web-1', container: 'old', ...to }, {}, 'resolved');
    const now = new Date();
    const read = () => outwardOf(ctx.db, cluster(t), now, () => ({ images: [] }));
    const got = await read();
    expect(got.rawIp).toMatchObject([
      { node: 'web-1', kind: 'service', name: 'app.service', port: 4444, n: 60 },
      { kind: 'container', project: 'shop', name: 'api', port: 4444, n: 30 },
      { kind: 'container', project: 'shop', name: 'mailer', port: 4444, n: 2, few: true },
    ]);
    expect(got.rawIp).not.toContainEqual(expect.objectContaining({ name: 'api', few: true }));
    expect(got.uploads).toMatchObject([
      { node: 'web-1', kind: 'container', name: 'backup', destination: 'files.example', n: 900 },
    ]);
    // A rule that is turned off tells nothing, which isn't "nothing found".
    await ctx.db
      .updateTable('alert_rules')
      .set({ enabled: false })
      .where('id', '=', rule)
      .execute();
    expect((await read()).uploads).toBe('off');
  });

  it('what a database began to call, also when it never called anything before', async () => {
    const t = await setup('kubernetes');
    const now = Date.now();
    const db = { namespace: 'shop', workload_kind: 'StatefulSet', workload: 'orders-db' };
    const young = { namespace: 'shop', workload_kind: 'StatefulSet', workload: 'search' };
    const api = { namespace: 'shop', workload_kind: 'Deployment', workload: 'api' };
    const row = (source: object, destination: string, days: number, more: object = {}) => ({
      org_id: t.cluster.org_id,
      cluster_id: t.id,
      source: JSON.stringify(source),
      destination,
      destination_class: 'name',
      dst_kind: 'external',
      port: 443,
      first_seen: new Date(now - days * DAY),
      last_seen: new Date(now),
      ...more,
    });
    await ctx.db
      .insertInto('egress_destinations')
      .values([
        row(db, 'paste.example', 1),
        row(young, 'plugins.example', 0.1),
        row(db, 'old.example', 9),
        row(db, 'ntp.example', 1, { first_seen_before: true }),
        row(db, '10.0.0.0/8', 1, { destination_class: 'private_network' }),
        row(api, 'payments.example', 1),
      ])
      .execute();
    const made = new Date(now - 3 * 3_600_000);
    const about = (w: { name: string }) => ({
      images: w.name === 'api' ? ['node:24'] : ['postgres:17'],
      ...(w.name === 'search' ? { made } : {}),
    });
    const got = await outwardOf(ctx.db, cluster(t), new Date(now), about);
    expect(got.databases.map((d) => [`${d.namespace}/${d.name}`, d.destination, d.made])).toEqual([
      ['shop/search', 'plugins.example', made],
      ['shop/orders-db', 'paste.example', undefined],
    ]);
  });
});

describe('the lists of what programs shouldn’t talk to', () => {
  it('pools and Tor in one answer, and nothing again while they are the same', async () => {
    const t = await setup('server');
    const get = (q: string, tag?: string) =>
      ctx.app.inject({
        method: 'GET',
        url: `/ingest/v1/security-list?${q}`,
        headers: { ...t.headers('web-1'), ...(tag ? { 'if-none-match': tag } : {}) },
      });
    const res = await get('kind=network');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    const list = res.json();
    expect(list.date).toBe(readNetwork()!.date);
    expect(list.pools).toContain('pool.supportxmr.com');
    expect(list.relays.length).toBeGreaterThan(2000);
    // The agent reads at most 1 MiB, and takes 20,000 relays.
    expect(res.body.length).toBeLessThan(900_000);
    expect((await get('kind=network', res.headers.etag as string)).statusCode).toBe(304);
    expect((await get('kind=other')).statusCode).toBe(404);
  });

  it('the release’s own list holds only public addresses and names nobody visits', () => {
    const own = readNetwork()!;
    expect(networkProblems(own)).toEqual([]);
    expect(own.pools).toEqual([...new Set(own.pools)]);
    // A website is no pool: a proxy that somebody reads one through isn't mining.
    for (const p of own.pools) expect(p).not.toMatch(/^(www|api|docs|help|blog|status)\./);
  });

  it('a list that looks wrong isn’t used', () => {
    const good = readNetwork()!;
    const wrong = (change: object) => networkProblems({ ...good, ...change }, good).join();
    expect(wrong({ date: 'today' })).toContain('date');
    expect(wrong({ date: '2020-01-01' })).toContain('older');
    expect(wrong({ relays: good.relays.slice(0, 3000) })).toContain('3000 relays');
    for (const bad of [
      '10.0.0.1:443',
      '198.51.100.9:0',
      '[fe80::1]:443',
      'x.example:443',
      '1.2.3.4',
    ])
      expect(wrong({ relays: [...good.relays.slice(1), bad] }), bad).toContain(bad);
    expect(wrong({ pools: ['pool.example', 'nohost'] })).toContain('nohost');
  });

  it('Cloud reads Tor’s once a day and keeps the release’s pools', async () => {
    await setup('server');
    const good = readNetwork()!;
    const warned: object[] = [];
    const log = { warn: (o: object) => void warned.push(o) };
    let asked = 0;
    const get = async (url: string) => {
      if (!url.includes('onionoo')) throw new Error('unreachable');
      asked++;
      return JSON.stringify({
        relays_published: '2099-01-02 03:00:00',
        relays: good.relays.map((r) => ({ or_addresses: [r] })),
      });
    };
    expect((await relays(get)).relays).toEqual(good.relays);
    const now = Date.now();
    try {
      expect(await refreshLists({ systemDb: ctx.db, log, get }, now)).toBe(true);
      expect(warned).toMatchObject([{ list: 'lists' }]); // the holes' sources can't be reached
      expect(await refreshLists({ systemDb: ctx.db, log, get }, now + MIN)).toBe(false);
      expect(asked).toBe(2);
      const list = await listsSource(ctx.db).network();
      expect(list).toMatchObject({ date: '2099-01-02', pools: good.pools });
    } finally {
      await ctx.db.deleteFrom('security_lists').execute();
    }
  });
});
