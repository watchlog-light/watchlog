// SPDX-License-Identifier: AGPL-3.0-only
// Who got in, who was turned away and what changed, from the agents' reports to the page (SPEC
// §4.20, ADR-352 to ADR-354): the learning of a cluster that was updated, "Yes, it's ours" and
// taking it back, who may say so, what is forgotten, and that a password somebody typed as a
// user name is nowhere.
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { GUESSED_NAMES } from '../src/modules/security/report.js';
import { forget, judgeCluster } from '../src/modules/security/task.js';
import { triesOf } from '../src/modules/security/tries.js';
import { createUserSession, testConfig, type TestContext } from './helpers.js';
import { DAY, fixture, MIN, setup as newCluster } from './security-setup.js';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.app.close();
});
const HOUR = 60 * MIN;
const KEY = 'SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g';
const PARTS = Object.fromEntries(
  'logins users admins keys cron units preload modules files sshd sudoers log guards dns'
    .split(' ')
    .map((p) => [p, 'ok']),
);

/** A server as 1.33.0's agent tells of it: what it has open, who logs in, what changed. */
const report = (over: object = {}) => {
  const r = fixture('debian');
  return {
    ...r,
    v: 2,
    looked: { ...(r.looked as object), ...PARTS },
    logins: [],
    changes: {},
    ...over,
  };
};
const unix = (ms: number) => Math.floor(ms / 1000);
const login = (at: number, over: object = {}) => ({
  user: 'ana',
  addr: '203.0.113.9',
  way: 'key',
  key: KEY,
  first: unix(at),
  last: unix(at),
  ...over,
});
const tries = (node: string, at: number, over: object = {}) => ({
  source: 'security-tries',
  node,
  v: 1,
  looked: 'ok',
  hour: Math.floor(unix(at) / 3600) * 3600,
  hours: Array<number>(24).fill(0),
  who: [],
  others: 0,
  ...over,
});

interface Finding {
  id: string;
  code: string;
  level: string;
  since: string;
  facts: Record<string, unknown>;
}
/** A fleet of one server that has learned: ana logs in from the office. */
async function setup() {
  const t = await newCluster('server');
  ctx = t.ctx;
  const node = fixture('debian').node;
  await t.beat(node, 'docker', '1.33.0');
  const says = async (over: object = {}) => expect(await t.post(report(over), node)).toBe(204);
  await says({ logins: [login(Date.now(), { addr: '198.51.100.20' })] });
  await t.round();
  await t.age(8);
  const people = async () =>
    ((await t.page()).body.findings as Finding[]).filter((f) =>
      /^(login|ssh_key|user)_/.test(f.code),
    );
  const check = async (code: string) =>
    (await t.page()).body.checks.find((c: { code: string }) => c.code === code);
  return { ...t, node, says, people, check };
}

describe('logins of a fleet', () => {
  it('an update starts learning them, while the rest of Security goes on', async () => {
    const t = await newCluster('server');
    ctx = t.ctx;
    const old = fixture('debian');
    await t.beat(old.node, 'docker', '1.32.0');
    await t.post(old, old.node);
    await t.round();
    // A month with 1.32.0.
    const month = new Date(Date.now() - 30 * DAY);
    await ctx.db.updateTable('security_state').set({ started_at: month }).execute();
    await ctx.db.updateTable('security_reports').set({ first_at: month }).execute();
    await t.round();
    const state = async (code: string) =>
      (await t.page()).body.checks.find((c: { code: string }) => c.code === code);
    expect(await state('port_new')).toMatchObject({ state: 'fine' });
    expect(await state('login_new_network')).toEqual({
      code: 'login_new_network',
      area: 'logins',
      state: 'blind',
      blind: [{ why: 'old-agent', nodes: [old.node] }],
    });
    await t.beat(old.node, 'docker', '1.33.0');
    await t.post(report({ logins: [login(Date.now())] }), old.node);
    await t.round();
    expect(await state('port_new')).toMatchObject({ state: 'fine' });
    const learning = await state('login_new_network');
    expect(learning).toMatchObject({ state: 'learning' });
    expect(Date.parse(learning.until) - Date.now()).toBeGreaterThan(6.9 * DAY);
  });

  it('"Yes, it’s ours": gone at once, listed, not said again, and back as it was when taken back', async () => {
    const t = await setup();
    const at = Date.now();
    await t.says({ logins: [login(at)] });
    await t.round();
    const [finding] = await t.people();
    expect(finding).toMatchObject({
      code: 'login_new_network',
      level: 'odd',
      facts: { user: 'ana', addr: '203.0.113.9', way: 'key' },
    });
    const body = { cluster: t.id, findings: [finding!.id] };
    const viewer = await createUserSession(ctx.db, { role: 'viewer', orgId: t.cluster.org_id });
    expect((await t.send('/security/ours', body, viewer.cookie)).status).toBe(403);
    expect(await t.people()).toHaveLength(1);

    const done = await t.send('/security/ours', body);
    expect(done).toMatchObject({ status: 201, body: { ids: [expect.any(String)] } });
    expect(await t.people()).toEqual([]);
    expect(await t.check('login_new_network')).toMatchObject({ state: 'fine', ours: 1 });
    expect((await t.page()).body.ours).toBe(1);
    const { body: list } = await t.page('/security/ours');
    expect(list).toMatchObject({
      total: 1,
      items: [
        { id: done.body.ids[0], code: 'login_new_network', how: 'ours', facts: finding!.facts },
      ],
    });
    expect(list.items[0].by).toBeTruthy();
    // Said twice: nothing more happens.
    expect((await t.send('/security/ours', body)).body).toEqual({ ids: [] });
    // The next look, and another address of that network: nothing.
    await t.says({ logins: [login(at), login(at, { addr: '203.0.7.7' })] });
    await t.round();
    expect(await t.people()).toEqual([]);

    // Taken back while the agent no longer tells of that login.
    await t.says({ logins: [] });
    const undo = { cluster: t.id, ids: done.body.ids };
    expect((await t.send('/security/ours/undo', undo, viewer.cookie)).status).toBe(403);
    expect((await t.send('/security/ours/undo', undo)).status).toBe(204);
    const [again] = await t.people();
    expect(again).toMatchObject({
      code: 'login_new_network',
      since: finding!.since,
      facts: finding!.facts,
    });
    expect((await t.page()).body.ours).toBe(0);
    // What was said is in the audit log, without a name or an address.
    const events = await ctx.db
      .selectFrom('audit_events')
      .select(['action', 'details'])
      .where('action', 'like', 'security_%')
      .orderBy('at')
      .execute();
    expect(events).toEqual([
      {
        action: 'security_expected_added',
        details: { cluster: t.id, check: 'login_new_network', n: 1, how: 'ours' },
      },
      {
        action: 'security_expected_removed',
        details: { cluster: t.id, check: 'login_new_network', n: 1 },
      },
    ]);
  });

  it('a login after many wrong passwords: "dealt with" covers that one, and nothing of its network', async () => {
    const t = await setup();
    const at = Date.now();
    const guessed = login(at, { way: 'password', key: undefined, wrong: 214 });
    await t.says({ logins: [guessed] });
    await t.round();
    const [finding] = await t.people();
    expect(finding).toMatchObject({ code: 'login_after_guessing', level: 'break-in' });
    const answer = await t.send('/security/ours', {
      cluster: t.id,
      findings: [finding!.id],
      how: 'done',
    });
    expect(answer.status).toBe(201);
    await t.round();
    expect(await t.people()).toEqual([]);
    // The same stranger, once more.
    await t.says({
      logins: [guessed, login(at + MIN, { way: 'password', key: undefined, wrong: 300 })].slice(1),
    });
    await t.round();
    expect(await t.people()).toMatchObject([{ code: 'login_after_guessing', level: 'break-in' }]);
    // Taken back: open again by itself is only what still is.
    expect((await t.page('/security/ours')).body.items[0].how).toBe('done');
  });

  it('"dealt with" is for a break-in only, a missing update can’t be answered, and others’ can’t be touched', async () => {
    const t = await setup();
    const r = report({
      holes: [{ package: 'openssl', installed: '1', fixed: '2', cves: ['CVE-2026-1234'] }],
      ssh: { port: 22, password: 'yes', root: 'no', include: true },
      public: 'card',
      ports: [
        { port: 22, bound: 'all', kind: 'ssh', by: { kind: 'service', name: 'ssh.service' } },
      ],
    });
    await t.post(r, t.node);
    await t.round();
    const all = (await t.page()).body.findings as Finding[];
    const of = (code: string) => all.find((f) => f.code === code)!.id;
    const say = (findings: string[], how?: string) =>
      t.send('/security/ours', { cluster: t.id, findings, ...(how ? { how } : {}) });
    expect((await say([of('package_exploited')])).status).toBe(400);
    expect((await say([of('ssh_password')], 'done')).status).toBe(400);
    expect((await t.page()).body.findings).toHaveLength(all.length);
    // On purpose: an open door stays open, and off the page.
    expect((await say([of('ssh_password')])).status).toBe(201);
    expect(await t.found()).not.toContain('ssh_password');
    expect(await t.check('ssh_password')).toEqual({
      code: 'ssh_password',
      area: 'ports',
      state: 'fine',
      ours: 1,
    });
    // Another organisation sees nothing and can answer nothing.
    const other = await createUserSession(ctx.db, { role: 'owner' });
    const id = of('package_exploited');
    expect(
      (await t.send('/security/ours', { cluster: t.id, findings: [id] }, other.cookie)).status,
    ).toBe(404);
    expect(
      (await t.send('/security/ours/undo', { cluster: t.id, ids: [id] }, other.cookie)).status,
    ).toBe(404);
    for (const url of ['/security/ours', '/security/tries']) {
      const res = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1${url}?cluster=${t.id}`,
        cookies: { wl_session: other.cookie },
      });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it('a worker’s look and an answer at the same moment: the finding is gone once', async () => {
    const t = await setup();
    await t.says({ logins: [login(Date.now())] });
    await t.round();
    const [finding] = await t.people();
    const now = new Date(Date.now() + MIN);
    await Promise.all([
      ...Array.from({ length: 4 }, () => judgeCluster(t.deps, t.cluster, now)),
      t.send('/security/ours', { cluster: t.id, findings: [finding!.id] }),
      ...Array.from({ length: 4 }, () => judgeCluster(t.deps, t.cluster, now)),
    ]);
    expect(await t.people()).toEqual([]);
    const rows = await ctx.db
      .selectFrom('security_findings')
      .select('id')
      .where('code', '=', 'login_new_network')
      .execute();
    // Not kept as a finding that ended, either: nobody fixed anything.
    expect(rows).toEqual([]);
  });
});

describe('who was turned away', () => {
  it('counts by the hour, and the latest with what they tried', async () => {
    const t = await setup();
    const now = Date.now();
    const hours = Array.from({ length: 24 }, (_, i) => i);
    const who = [
      {
        addr: '203.0.113.40',
        n: 200,
        last: unix(now) - 20,
        names: ['postgres', 'root'],
        password: true,
      },
      { addr: '2001:db8::7', n: 76, last: unix(now) - 5, names: [], other: true },
    ];
    expect(await t.post(tries(t.node, now, { hours, who, others: 3 }), t.node)).toBe(204);
    await t.round();
    const { status, body } = await t.page('/security/tries');
    expect(status).toBe(200);
    expect(body).toMatchObject({ hours, total: 276, sure: true });
    expect(body.nodes).toEqual([{ node: t.node, total: 276, hour: 23 }]);
    expect(body.latest).toEqual([
      {
        node: t.node,
        addr: '2001:db8::7',
        n: 76,
        at: expect.any(String),
        names: [],
        other: true,
        password: false,
      },
      {
        node: t.node,
        addr: '203.0.113.40',
        n: 200,
        at: expect.any(String),
        names: ['postgres', 'root'],
        other: false,
        password: true,
      },
    ]);
    // Silent for longer than it takes to say it again: nobody knows any more.
    await ctx.db
      .updateTable('security_tries')
      .set({ received_at: new Date(now - 100 * MIN) })
      .execute();
    expect((await t.page('/security/tries')).body).toMatchObject({
      hours: Array(24).fill(null),
      total: 0,
      latest: [],
    });
  });

  it('the public demo shows no whole address', async () => {
    const t = await setup();
    const now = Date.now();
    const who = [{ addr: '203.0.113.40', n: 5, last: unix(now), names: ['root'] }];
    await t.post(tries(t.node, now, { who }), t.node);
    await t.says({ logins: [login(now)] });
    await t.round();
    const [finding] = await t.people();
    const demo = await buildApp(testConfig({ demoMode: true }), { db: ctx.db, setup: ctx.setup });
    const get = async (url: string) =>
      (
        await demo.inject({
          method: 'GET',
          url: `/api/v1${url}?cluster=${t.id}`,
          cookies: { wl_session: t.cookie },
        })
      ).body;
    await ctx.db.updateTable('security_tries').set({ received_at: new Date() }).execute();
    expect(await get('/security/tries')).toContain('"addr":"203.0.113.x"');
    expect(await get('/security')).toContain('"addr":"203.0.113.x"');
    await t.send('/security/ours', { cluster: t.id, findings: [finding!.id] });
    expect(await get('/security/ours')).toContain('"addr":"203.0.113.x"');
    for (const url of ['/security', '/security/ours', '/security/tries']) {
      expect(await get(url), url).not.toContain('203.0.113.40');
      expect(await get(url), url).not.toContain('203.0.113.9');
    }
    const refused = await demo.inject({
      method: 'POST',
      url: '/api/v1/security/ours',
      cookies: { wl_session: t.cookie },
      payload: { cluster: t.id, findings: [finding!.id] },
    });
    expect(refused.statusCode).toBe(403);
    await demo.close();
  });

  it('a report from the hour before ends where its hours end', () => {
    const at = Date.parse('2026-12-28T12:20:00Z');
    const { hours, total, nodes } = triesOf(
      [
        {
          node: 'web-1',
          report: {
            v: 1,
            looked: 'ok',
            hour: at / 1000 - 20 * 60 - 3600,
            hours: Array.from({ length: 24 }, (_, i) => i + 1),
            who: [],
            others: 0,
          },
        },
      ],
      new Set(),
      at,
    );
    expect(hours.slice(-3)).toEqual([23, 24, 0]);
    expect(total).toBe(300 - 1);
    expect(nodes).toEqual([{ node: 'web-1', total: 299, hour: 0 }]);
  });

  it('knows the same names as the agent', () => {
    const go = readFileSync(
      new URL('../../agent/internal/security/logins/names.go', import.meta.url),
      'utf8',
    );
    const list = go.slice(go.indexOf('var Names'), go.indexOf('\n}'));
    const names = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    expect(names).toEqual([...GUESSED_NAMES]);
  });
});

describe('what is stored', () => {
  const planted = 'zz-planted-9f3c';
  const everything = async () => {
    const out: string[] = [];
    for (const table of [
      'security_reports',
      'security_tries',
      'security_findings',
      'security_expected',
      'security_seen',
      'security_state',
      'audit_events',
    ]) {
      const { rows } = await sql<{ all: string | null }>`
        SELECT string_agg(t::text, ' ') AS all FROM ${sql.table(table)} t`.execute(ctx.db);
      out.push(`${table}: ${rows[0]!.all ?? ''}`);
    }
    return out.join('\n');
  };
  it('a password typed as a user name is "another name", also from an agent that would send it', async () => {
    const t = await setup();
    const who = [
      {
        addr: '203.0.113.40',
        n: 9,
        last: unix(Date.now()),
        names: ['root', planted],
        user: planted,
      },
    ];
    expect(await t.post(tries(t.node, Date.now(), { who, line: planted }), t.node)).toBe(204);
    expect((await t.page('/security/tries')).body.latest[0]).toMatchObject({
      names: ['root'],
      other: true,
    });
    expect(await everything()).not.toContain(planted);
  });
  it('a key, a comment, a command and a value of a setting stay where they are', async () => {
    const t = await setup();
    const since = unix(Date.now());
    const id = 'a1b2c3d4e5f60718';
    await t.says({
      logins: [{ ...login(Date.now()), line: planted, password: planted }],
      changes: {
        users: [{ id, name: 'eva', since, home: `/home/${planted}`, hash: planted }],
        keys: [
          {
            id,
            name: 'eva',
            type: 'ED25519',
            print: KEY,
            line: 2,
            since,
            key: planted,
            comment: planted,
          },
        ],
        jobs: [
          { id, name: 'geo', source: '/etc/cron.d/geo', how: 'saves', since, command: planted },
        ],
        units: [{ name: 'shop.service', since, exec: planted }],
        ssh: { id, since, moved: ['permitrootlogin'], values: { allowusers: planted } },
        sudo: { id, n: 2, free: 1, since, rules: [planted] },
        dns: { id, servers: ['203.0.113.0/24'], since, search: planted },
        env: { TOKEN: planted },
      },
    });
    await t.round();
    expect(await t.found()).toEqual(
      expect.arrayContaining(['ssh_key_new', 'user_new', 'cron_downloads', 'dns_changed']),
    );
    const key = (await t.people()).find((f) => f.code === 'ssh_key_new')!;
    await t.send('/security/ours', { cluster: t.id, findings: [key.id] });
    const all = await everything();
    expect(all).toContain('ssh_key_new');
    expect(all).not.toContain(planted);
  });
  it('people are forgotten after 30 days, guessers after one, answers when they are taken back', async () => {
    const t = await setup();
    const { db } = ctx;
    const at = Date.now();
    await t.says({
      logins: [login(at), login(at, { user: 'eva', way: 'password', key: undefined, wrong: 99 })],
    });
    await t.post(tries(t.node, Date.now()), t.node);
    await t.round();
    const [a, b] = await t.people();
    const guessed = [a!, b!].find((f) => f.code === 'login_after_guessing')!;
    const other = [a!, b!].find((f) => f !== guessed)!;
    await t.send('/security/ours', { cluster: t.id, findings: [guessed.id], how: 'done' });
    await t.send('/security/ours', { cluster: t.id, findings: [other.id] });
    await db.updateTable('security_expected').set({ created_at: new Date() }).execute();
    await db.updateTable('security_seen').set({ last_seen: new Date() }).execute();
    await db.updateTable('security_tries').set({ received_at: new Date() }).execute();
    await db.updateTable('security_reports').set({ received_at: new Date() }).execute();
    const left = async (after: number) => {
      await forget(db, t.cluster.org_id, new Date(Date.now() + after));
      const kinds = await db.selectFrom('security_seen').select('kind').distinct().execute();
      const how = await db.selectFrom('security_expected').select('how').orderBy('how').execute();
      return {
        tries: (await db.selectFrom('security_tries').select('node').execute()).length,
        people: kinds
          .map((k) => k.kind)
          .filter((k) => ['login', 'way', 'root'].includes(k))
          .sort(),
        ours: how.map((h) => h.how),
      };
    };
    expect(await left(23 * HOUR)).toEqual({
      tries: 1,
      people: ['login', 'way'],
      ours: ['done', 'ours'],
    });
    expect(await left(25 * HOUR)).toEqual({
      tries: 0,
      people: ['login', 'way'],
      ours: ['done', 'ours'],
    });
    expect(await left(31 * DAY)).toEqual({ tries: 0, people: [], ours: ['ours'] });
    const { logins_at, changes_at } = await db
      .selectFrom('security_state')
      .select(['logins_at', 'changes_at'])
      .executeTakeFirstOrThrow();
    expect([logins_at, changes_at]).toEqual([null, null]);
  });
});
