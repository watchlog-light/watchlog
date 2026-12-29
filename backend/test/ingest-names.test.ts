// SPDX-License-Identifier: AGPL-3.0-only
// A name that somebody on the monitored side chose never costs a server its whole report.
import { Type } from 'typebox';
import { afterEach, describe, expect, it } from 'vitest';
import { fit, withoutZeros } from '../src/modules/ingest/fit.js';
import type { TestContext } from './helpers.js';
import { fixture, setup } from './security-setup.js';

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
});

const LONG = 'ü'.repeat(100_000);
const cut = (max: number) => `${'ü'.repeat(max - 1)}…`;
const CUT = cut(253);

describe('a zero character', () => {
  it('is taken out of JSON, and only that', () => {
    for (const v of [
      'a\u0000b',
      '\u0000\u0000',
      '\\u0000',
      'a\\\u0000',
      '\\\\u0000',
      'C:\\\\\\u0000',
      '\u0001',
      '\\',
    ])
      expect(JSON.parse(withoutZeros(JSON.stringify({ [v]: v }))), JSON.stringify(v)).toEqual({
        [v.replaceAll('\u0000', '\ufffd')]: v.replaceAll('\u0000', '\ufffd'),
      });
  });
});

describe('a name of any length', () => {
  const Body = Type.Object({
    name: Type.String({ maxLength: 5 }),
    word: Type.String({ maxLength: 5, pattern: '^[a-z]*$' }),
    any: Type.String(),
    list: Type.Optional(
      Type.Union([Type.Array(Type.String({ maxLength: 3 }), { maxItems: 9 }), Type.Null()]),
    ),
    in: Type.Optional(Type.Object({ name: Type.String({ maxLength: 3 }) })),
  });

  it('is cut to what is kept, in letters', () => {
    expect(
      fit(Body, {
        name: 'üüüüüü',
        word: 'abcdefgh',
        any: 'abcdefgh',
        list: ['abcd', 'abc', 4],
        in: { name: '😀😀😀😀', other: 'abcdefgh' },
        more: 'abcdefgh',
      }),
    ).toEqual({
      name: 'üüüü…',
      word: 'abcdefgh',
      any: 'abcdefgh',
      list: ['ab…', 'abc', 4],
      in: { name: '😀😀…', other: 'abcdefgh' },
      more: 'abcdefgh',
    });
    expect(fit(Body, { name: '😀😀😀😀😀', list: null })).toEqual({
      name: '😀😀😀😀😀',
      list: null,
    });
    for (const v of [null, 7, 'text', [], undefined]) expect(fit(Body, v)).toEqual(v);
  });
});

describe('an agent’s report', () => {
  it('is kept whatever somebody on the server is called', async () => {
    const t = await setup('server');
    ctx = t.ctx;
    const base = fixture('debian');
    await t.beat(base.node, 'docker', '1.34.0');
    const status = await t.post(
      {
        ...base,
        os: { id: 'My OS', version: LONG, name: 'a\u0000b', kernel: '6.1.0' },
        containers: [{ name: LONG, project: 'x\u0000y', writes: ['/'], since: 1 }],
        changes: { users: [{ id: 'u', name: LONG, since: 5 }], units: [{ name: LONG, since: 5 }] },
        programs: [
          {
            path: `/tmp/${LONG}`,
            is: ['temp'],
            where: { kind: 'container', name: LONG, project: LONG },
            by: LONG,
            since: 5,
          },
        ],
      },
      base.node,
    );
    expect(status).toBe(204);
    const { report } = await ctx.db
      .selectFrom('security_reports')
      .select('report')
      .executeTakeFirstOrThrow();
    expect(report).toMatchObject({
      os: { id: 'My OS', name: 'a\ufffdb' },
      containers: [{ name: CUT, project: 'x\ufffdy' }],
      changes: { users: [{ name: cut(256) }], units: [{ name: CUT }] },
      programs: [{ where: { name: CUT, project: CUT } }],
    });
    expect(JSON.stringify(report).length).toBeLessThan(40_000);
    // The worker takes it like any other.
    await t.round();
    await t.round(2 * 60_000);
    expect((await t.page()).status).toBe(200);
  });

  it('is kept whatever a container’s labels say, and so are its events', async () => {
    const t = await setup('server');
    ctx = t.ctx;
    const base = fixture('debian');
    await t.beat(base.node, 'docker', '1.34.0');
    const box = {
      id: 'a'.repeat(64),
      name: 'web',
      image: 'nginx',
      state: 'running',
      status: 'Up',
      restart_count: 0,
      exit_code: 0,
      oom_killed: false,
      created_at: 1,
    };
    const post = (project: string) =>
      t.post(
        {
          source: 'docker',
          kind: 'snapshot',
          node: base.node,
          inventory: {
            host: {
              docker_version: '29',
              api_version: '1.51',
              os: 'linux',
              arch: 'arm64',
              kernel_version: '6.1.0',
            },
            containers: [{ ...box, compose_project: project, compose_service: 'web' }],
          },
        },
        base.node,
      );
    expect([await post('x\u0000y'), await post(LONG)]).toEqual([204, 204]);
    const events = await ctx.app.inject({
      method: 'POST',
      url: '/ingest/v1/events',
      headers: t.headers(base.node),
      payload: {
        events: ['x\u0000y', LONG].map((namespace, i) => ({
          uid: `aaaaaaaaaaaa:Died:${i}`,
          namespace,
          host: base.node,
          involved: { kind: 'Container', name: `web-${i}` },
          type: 'Warning',
          reason: 'Died',
          message: 'Exited with code 1',
          count: 1,
          first_ts: new Date().toISOString(),
          last_ts: new Date().toISOString(),
        })),
      },
    });
    expect(events.statusCode).toBe(204);
    const kept = await ctx.db.selectFrom('k8s_events').select('namespace').distinct().execute();
    expect(kept.map((e) => e.namespace).sort()).toEqual(['x\ufffdy', CUT].sort());
  });
});
