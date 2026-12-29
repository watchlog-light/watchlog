// SPDX-License-Identifier: AGPL-3.0-only
// Someone is inside, from the agent's reports to the page (SPEC §4.20, ADR-357): the incident of
// the drawing in the database, what an Owner or Admin may say of it and a Viewer may not, its one
// message, what the public demo shows of it, and what is forgotten.
import { storyOf, type AttackItem, type AttackMarks } from '@watchlog/security-words';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { attackText } from '../src/modules/security/alerts.js';
import { shortFacts } from '../src/modules/security/address.js';
import { attackOf } from '../src/modules/security/routes.js';
import {
  forget,
  judgeCluster,
  openIncident,
  runSecurity,
  SEEN_MAX,
} from '../src/modules/security/task.js';
import { createUserSession, type TestContext } from './helpers.js';
import { attackAt, STRANGER, type Times } from './security-attack.js';
import { DAY, fixture, MIN, setup as newCluster } from './security-setup.js';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.app.close();
});

const PARTS = Object.fromEntries(
  [
    ...'logins users admins keys cron units preload modules files sshd sudoers log guards dns'.split(
      ' ',
    ),
    ...'programs reads wipes escapes pools tor hidden containers'.split(' '),
  ].map((p) => [p, 'ok']),
);

/** A fleet of one server that has learned, and is attacked: `look(min)` is the worker's round. */
async function setup() {
  const start = Date.now();
  const clock = { now: start };
  const t = await newCluster('server', { now: () => clock.now });
  ctx = t.ctx;
  const base = fixture('debian');
  const { node } = base;
  const unix = (min: number) => Math.floor((start + min * MIN) / 1000);
  await t.beat(node, 'docker', '1.34.0');
  const says = async (min: number, times: Times) => {
    const its = attackAt(min, unix, times);
    const report = {
      ...base,
      v: 3,
      looked: { ...(base.looked as object), ...PARTS },
      logins: [],
      ...its,
      ports: [...(base.ports as object[]), ...its.ports!],
    };
    expect(await t.post(report, node)).toBe(204);
  };
  const look = async (min: number, times: Times = {}) => {
    clock.now = start + min * MIN;
    await says(min, times);
    return t.round(clock.now - Date.now());
  };
  await look(-2);
  await t.age(9);
  await look(-1);
  const page = async () => {
    const { body } = await t.page();
    const incident = body.incident as {
      items: AttackItem[];
      marks: AttackMarks;
      openedAt: string;
      quietSince: string | null;
    } | null;
    const story =
      incident && storyOf(incident.items, { side: 'servers', name: 'one', marks: incident.marks });
    return { body, incident, story };
  };
  /** The menu's number. */
  const count = async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/security/count',
      query: { cluster: t.id },
      cookies: { wl_session: t.cookie },
    });
    return res.json().attacks as number;
  };
  const incidents = () =>
    ctx.db
      .selectFrom('security_incidents')
      .select(['how', 'ended_at', 'items', 'marks'])
      .orderBy('opened_at')
      .execute();
  return {
    ...t,
    node,
    clock,
    look,
    count,
    view: page,
    incidents,
    at: (min: number) => new Date(start + min * MIN),
  };
}

describe('the attack of the drawing', () => {
  it('is one incident, ticked by the agent, and over with the last step', async () => {
    const t = await setup();
    expect((await t.view()).body).toMatchObject({ incident: null, past: 0 });
    expect(await t.count()).toBe(0);
    for (const min of [0, 2, 4, 5]) await t.look(min);
    const { body, incident, story } = await t.view();
    expect(await t.count()).toBe(1);
    expect(incident!.quietSince).toBeNull();
    expect(incident!.items.some((i) => 'about' in i)).toBe(false);
    expect(story).toMatchObject({ state: 'inside', done: 0 });
    expect(story!.circles.map((c) => c.kind)).toEqual([
      'who',
      'door',
      'box',
      'program',
      'pool',
      'key',
      'job',
    ]);
    // Each finding of the page says which part of the attack it is.
    const parts = body.findings.filter((f: { attack?: string }) => f.attack);
    expect(new Set(parts.map((f: { attack: string }) => f.attack))).toEqual(
      new Set(incident!.items.filter((i) => i.link !== 'time').map((i) => i.id)),
    );
    expect(body.findings.length).toBeGreaterThan(parts.length);
    // And each part which finding it is: an answer to a step is one to that.
    const items = body.incident.items as { id: string; code: string; finding?: string }[];
    const ids = new Map(body.findings.map((f: { id: string; code: string }) => [f.id, f.code]));
    expect(items.map((i) => ids.get(i.finding!))).toEqual(items.map((i) => i.code));
    expect(parts.map((f: { level: string }) => f.level)).toContain('break-in');

    // What still runs isn't stopped because somebody says so.
    const step = (kind: string) => story!.steps.find((s) => s.kind === kind)!.id;
    const mark = (step: string, done = true, as?: string) =>
      t.send('/security/incident/steps', { cluster: t.id, step, done }, as);
    expect((await mark(step('stop'))).status).toBe(409);
    expect((await mark('nothing of the kind')).status).toBe(404);
    expect((await mark(step('move'), false)).status).toBe(404);
    const viewer = await createUserSession(ctx.db, { role: 'viewer', orgId: t.cluster.org_id });
    expect((await mark(step('move'), true, viewer.cookie)).status).toBe(403);

    // "I closed the port another way", and it wasn't.
    expect((await mark(step('close'))).status).toBe(204);
    expect((await t.view()).story).toMatchObject({ done: 1 });
    expect((await mark(step('close'), false)).status).toBe(204);
    expect((await t.view()).story).toMatchObject({ done: 0 });
    // Said of this server, not of one they may get into later.
    expect((await mark(step('move'))).status).toBe(204);
    expect((await t.view()).incident!.marks).toMatchObject({ [step('move')]: { nodes: [t.node] } });
    expect((await mark(step('move'), false)).status).toBe(204);

    const times = { frozen: 10, closed: 11, key: 12, job: 13 };
    for (const min of [10, 11, 12, 13]) await t.look(min, times);
    expect((await t.view()).story).toMatchObject({ state: 'out', done: 4 });
    // They are locked out: the menu is quiet, and the last step still stands there.
    expect(await t.count()).toBe(0);
    expect((await mark(step('move'))).status).toBe(204);
    // The answer looks at once, with the clock of the server: the next round ends it.
    await t.look(14, times);
    expect((await t.view()).body).toMatchObject({ incident: null, past: 1 });
    // The frozen container still stands there: no new incident, and no sign of a break-in.
    await t.look(20, times);
    const after = await t.view();
    expect(after.body).toMatchObject({ incident: null, past: 1 });
    expect(after.body.findings.filter((f: { level: string }) => f.level === 'break-in')).toEqual(
      [],
    );
    expect(await t.incidents()).toMatchObject([{ how: 'done' }]);
    // It goes on: that is a new one.
    await t.look(30, { ...times, unfrozen: 30 });
    expect((await t.view()).body.incident).not.toBeNull();
    expect(await t.incidents()).toMatchObject([{ how: 'done' }, { how: null }]);

    const told = await ctx.db
      .selectFrom('audit_events')
      .select(['action', 'details'])
      .where('action', 'like', 'security_%')
      .orderBy('at')
      .execute();
    expect(told).toEqual([
      { action: 'security_step_marked', details: { cluster: t.id, step: 'close' } },
      { action: 'security_step_unmarked', details: { cluster: t.id, step: 'close' } },
      { action: 'security_step_marked', details: { cluster: t.id, step: 'move' } },
      { action: 'security_step_unmarked', details: { cluster: t.id, step: 'move' } },
      { action: 'security_step_marked', details: { cluster: t.id, step: 'move' } },
    ]);
  });

  it('"It was us" ends it and all of its signs, until that is taken back', async () => {
    const t = await setup();
    for (const min of [0, 2, 4, 5]) await t.look(min);
    const ours = (as?: string) => t.send('/security/incident/ours', { cluster: t.id }, as);
    const viewer = await createUserSession(ctx.db, { role: 'viewer', orgId: t.cluster.org_id });
    expect((await ours(viewer.cookie)).status).toBe(403);
    const said = await ours();
    expect(said.status).toBe(201);
    await t.look(6);
    // It isn't an attack of the past either.
    expect((await t.view()).body).toMatchObject({ incident: null, past: 0 });
    expect(
      (await t.view()).body.findings.filter((f: { level: string }) => f.level === 'break-in'),
    ).toEqual([]);
    expect(await t.incidents()).toMatchObject([{ how: 'ours' }]);
    expect((await ours()).status).toBe(404);

    const { ids } = said.body as { ids: string[] };
    expect((await t.send('/security/ours/undo', { cluster: t.id, ids })).status).toBe(204);
    await t.look(7);
    const { incident, story } = await t.view();
    expect(story!.state).toBe('inside');
    // As old as it is.
    expect(incident!.openedAt.slice(0, 16)).toBe(t.at(0).toISOString().slice(0, 16));
  });

  it('ends a day after the last of theirs was there, and is forgotten after thirty', async () => {
    const t = await setup();
    const times = { removed: 10, closed: 11, key: 12, job: 13 };
    for (const min of [0, 2, 4, 5, 10, 11, 12, 13]) await t.look(min, times);
    await t.look(14 + 24 * 60, times);
    expect(await t.incidents()).toMatchObject([{ how: 'quiet' }]);
    const ended = t.at(14 + 24 * 60).getTime();
    await forget(ctx.db, t.cluster.org_id, new Date(ended + 30 * DAY - MIN));
    expect(await t.incidents()).toHaveLength(1);
    await forget(ctx.db, t.cluster.org_id, new Date(ended + 30 * DAY + MIN));
    expect(await t.incidents()).toHaveLength(0);
  });

  it('isn’t over because nobody hears from the server any more', async () => {
    const t = await setup();
    for (const min of [0, 2, 4, 5]) await t.look(min);
    // Nothing comes now: the rounds are the worker's own, and it looks only where it has to.
    const round = async (min: number) => {
      t.clock.now = t.at(min).getTime();
      const run = await runSecurity(t.deps, t.clock.now);
      expect(run.errors).toBe(0);
      return run.clusters;
    };
    const mark = (step: string) =>
      t.send('/security/incident/steps', { cluster: t.id, step, done: true });
    const stop = (await t.view()).story!.steps.find((s) => s.kind === 'stop')!.id;
    expect((await mark(stop)).status).toBe(409);
    for (const min of [30, 24 * 60, 6 * 24 * 60]) {
      expect(await round(min)).toBe(1);
      const { incident, story } = await t.view();
      expect(incident!.quietSince).toBeNull();
      expect(incident!.items.filter((i) => i.link !== 'time').every((i) => i.unseen)).toBe(true);
      expect(story!.state).toBe('inside');
      expect(await t.count()).toBe(1);
    }
    // Nobody can see it, so whoever did it may say so.
    expect((await mark(stop)).status).toBe(204);
    expect((await t.view()).story).toMatchObject({ state: 'was', done: 1 });

    // Seven days without a word: the server is given up, and a day later the attack is over.
    const gone = 7 * 24 * 60 + 60;
    expect(await round(gone)).toBe(1);
    expect((await t.view()).story).toMatchObject({ state: 'was' });
    expect(await t.count()).toBe(1);
    expect(await round(gone + 12 * 60)).toBe(1);
    expect(await t.incidents()).toMatchObject([{ how: null }]);
    expect(await round(gone + 24 * 60 + 10)).toBe(1);
    expect(await t.incidents()).toMatchObject([{ how: 'quiet' }]);
    expect((await t.view()).body.findings).toEqual([]);
    expect(await round(gone + 3 * 24 * 60)).toBe(0);
  });

  it('what they left standing still is no new attack, however long it stands there', async () => {
    const t = await setup();
    const times = { frozen: 10, closed: 11, key: 12, job: 13 };
    for (const min of [0, 2, 4, 5, 10, 11, 12, 13]) await t.look(min, times);
    await t.look(14 + 24 * 60, times);
    expect(await t.incidents()).toMatchObject([{ how: 'quiet' }]);
    for (const day of [10, 20, 30, 40]) {
      await t.look(day * 24 * 60, times);
      await forget(ctx.db, t.cluster.org_id, t.at(day * 24 * 60));
    }
    await t.look(40 * 24 * 60 + 5, times);
    expect((await t.view()).body).toMatchObject({ incident: null, past: 0 });
    expect(await t.incidents()).toEqual([]);
    // It runs again: that is one.
    await t.look(40 * 24 * 60 + 10, { ...times, unfrozen: 40 * 24 * 60 + 10 });
    expect(await t.incidents()).toMatchObject([{ how: null }]);
  });

  it('is told once, by what they do', async () => {
    const t = await setup();
    for (const min of [0, 2, 4, 5]) await t.look(min);
    const { incident } = await t.view();
    const text = attackText(incident!.items, { side: 'servers', name: 'one', machines: 1 });
    expect(text.title).toBe(`Someone is inside ${t.node}`);
    expect(text.why.replace(/\d+ \w+ at \d\d:\d\d UTC/g, '<when>')).toMatchInlineSnapshot(`
      "They are using your CPU to mine coins.
      A new job runs a program from a temporary folder. syslogd on lima-wl-sec-debian. Since <when>. Is it yours?
      A new SSH key was added. On lima-wl-sec-debian. For the user root, <when>. Is it yours?
      A mining program is running. /tmp/.x in relaxed_noyce on lima-wl-sec-debian. It uses a whole core and talks to pool.example.
      And 3 more."
    `);
    // Whatever they chose the name of is code, never a link.
    expect(text.code).toEqual(
      expect.arrayContaining([
        'relaxed_noyce',
        '/tmp/.x',
        'pool.example',
        'syslogd',
        '/etc/cron.d',
      ]),
    );
  });

  it('another organisation can neither see it nor say anything of it', async () => {
    const t = await setup();
    await t.look(0);
    const { cookie } = await createUserSession(ctx.db, { role: 'owner' });
    expect((await t.send('/security/incident/ours', { cluster: t.id }, cookie)).status).toBe(404);
    expect(
      (await t.send('/security/incident/steps', { cluster: t.id, step: 'x', done: true }, cookie))
        .status,
    ).toBe(404);
  });

  it('two looks at once make one incident', async () => {
    const t = await setup();
    await t.look(0);
    const now = new Date(t.at(1).getTime());
    await sql`UPDATE security_reports SET received_at = ${now}`.execute(ctx.db);
    await sql`UPDATE agent_instances SET last_seen_at = ${now}`.execute(ctx.db);
    await Promise.all([1, 2, 3].map(() => judgeCluster(t.deps, t.cluster, now)));
    expect(await t.incidents()).toHaveLength(1);
  });
});

describe('names that somebody chose', () => {
  /** A look at the same server with these programs in its temporary folder. */
  const withPaths = async (t: Awaited<ReturnType<typeof setup>>, min: number, paths: string[]) => {
    const base = fixture('debian');
    const report = {
      ...base,
      v: 3,
      looked: { ...(base.looked as object), ...PARTS },
      programs: paths.map((path) => ({
        path,
        is: ['temp'],
        where: { kind: 'container', name: 'c'.repeat(253) },
        since: Math.floor(t.at(min - 1).getTime() / 1000),
      })),
    };
    expect(await t.post(report, t.node)).toBe(204);
    return t.round(t.at(min).getTime() - Date.now());
  };

  it('are told apart where they are longer than a key may be', async () => {
    const t = await setup();
    const long = `/tmp/${'ü'.repeat(480)}`;
    expect(await withPaths(t, 1, [`${long}/a`, `${long}/b`])).toMatchObject({ opened: 2 });
    expect(await withPaths(t, 2, [`${long}/a`, `${long}/b`])).toEqual({ opened: 0, ended: 0 });
    expect(await withPaths(t, 3, [`${long}/b`])).toEqual({ opened: 0, ended: 1 });
    const kept = await ctx.db
      .selectFrom('security_findings')
      .select(['key', 'facts'])
      .where('code', '=', 'run_from_tmp')
      .orderBy('ended_at', (o) => o.asc().nullsLast())
      .execute();
    expect(kept.map((f) => (f.facts as { path: string }).path)).toEqual([`${long}/a`, `${long}/b`]);
    for (const f of kept) expect(Buffer.byteLength(f.key)).toBeLessThanOrEqual(1000);
  });

  it('don’t fill the memory of what is normal', async () => {
    const t = await setup();
    await sql`INSERT INTO security_seen (org_id, cluster_id, kind, key, first_seen, last_seen)
              SELECT ${t.cluster.org_id}, ${t.id}, 'program', 'made up ' || n, now(), now()
                FROM generate_series(1, ${SEEN_MAX}) n`.execute(ctx.db);
    const size = async () =>
      Number(
        (
          await ctx.db
            .selectFrom('security_seen')
            .select((eb) => eb.fn.countAll().as('n'))
            .executeTakeFirstOrThrow()
        ).n,
      );
    const full = await size();
    expect(await withPaths(t, 1, ['/tmp/one', '/tmp/two'])).toMatchObject({ opened: 2 });
    expect(await withPaths(t, 2, ['/tmp/one', '/tmp/two'])).toEqual({ opened: 0, ended: 0 });
    expect(await size()).toBe(full);
    expect((await t.page()).status).toBe(200);
  });
});

describe('addresses for everybody', () => {
  it('leave the public demo its drawing, and nobody a whole one', async () => {
    const t = await setup();
    for (const min of [0, 2, 4, 5]) await t.look(min);
    const row = (await openIncident(ctx.db, t.id))!;
    const { items, marks } = attackOf(row, true);
    expect(JSON.stringify(items)).toContain('203.0.113.x');
    expect(JSON.stringify(items)).not.toContain(STRANGER);
    expect(storyOf(items, { side: 'servers', name: 'one', marks }).circles).toHaveLength(7);
  });

  it('are shortened wherever they stand, and the insides are left', () => {
    expect(
      shortFacts({
        id: 'reverse_shell web-1 203.0.113.50',
        facts: {
          tied: { addr: '203.0.113.50', port: 4444 },
          to: [{ addr: '10.0.0.5' }, { addr: '2001:db8:1::9' }],
          by: { from: { addr: '203.0.113.50' } },
        },
      }),
    ).toEqual({
      id: 'reverse_shell web-1 203.0.113.x',
      facts: {
        tied: { addr: '203.0.113.x', port: 4444 },
        to: [{ addr: '10.0.0.5' }, { addr: '2001:db8:x' }],
        by: { from: { addr: '203.0.113.x' } },
      },
    });
  });
});
