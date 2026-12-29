// SPDX-License-Identifier: AGPL-3.0-only
// Security's one message (ADR-352): a sign of a break-in is told once for a cluster or fleet, what
// is new a quarter of an hour later at the earliest, and its end once; what is odd or to fix never
// sends anything. The rule goes where the organisation's critical rules go, and a name chosen by
// somebody else is text in every channel.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  slackBody,
  telegramMessage,
  webhookBody,
  withCode,
} from '../src/modules/alerts/channels.js';
import type { MessagePayload } from '../src/modules/alerts/outbox.js';
import { renderMessage } from '../src/modules/alerts/render.js';
import { ensureDefaultRules, lookupEvaluator } from '../src/modules/alerts/rules.js';
import type { AlertWorker } from '../src/modules/alerts/worker.js';
import { rulesFor } from '../src/modules/causes/engine.js';
import { alertEmail } from '../src/modules/emails/alerts.js';
import { BREAK_IN_RULE, breakInText } from '../src/modules/security/alerts.js';
import { clusterAttack, serverAttack } from '../../packages/security-words/test/attacks.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';
import { createOrgCluster, insertChannel, T0, testWorker } from './support/alerts.js';

const MIN = 60_000;
let ctx: TestContext | undefined;
let worker: AlertWorker | undefined;
afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

const at = (min: number) => new Date(T0 + min * MIN);
const preload = (node: string, file = '/usr/local/lib/x.so') => ({
  code: 'ld_preload',
  level: 'break-in',
  facts: { node, file, since: at(0).toISOString() },
});
const guessed = (node: string, user = 'deploy') => ({
  code: 'login_after_guessing',
  level: 'break-in',
  facts: {
    node,
    user,
    addr: '203.0.113.9',
    way: 'password',
    wrong: 2140,
    at: '2026-12-28T03:12:44Z',
  },
});

async function lab(kind: 'server' | 'kubernetes') {
  ctx = await createTestContext();
  const { db } = ctx;
  const { orgId, clusterId } = await createOrgCluster(db, kind);
  const channel = await insertChannel(db, orgId);
  const clock = { now: T0 };
  const w = testWorker(db, clock, lookupEvaluator, {
    prepareOrg: (id) => ensureDefaultRules(db, id),
  });
  worker = w;
  const find = async (f: { code: string; level: string; facts: object }, min: number) => {
    const row = await db
      .insertInto('security_findings')
      .values({
        org_id: orgId,
        cluster_id: clusterId,
        code: f.code,
        level: f.level,
        key: randomUUID(),
        facts: JSON.stringify(f.facts),
        first_seen: at(min),
        last_seen: at(min),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  };
  const cycle = async (min: number) => {
    clock.now = T0 + min * MIN;
    await w.runCycle();
  };
  const sent = async () =>
    (
      await db
        .selectFrom('notifications')
        .select(['kind', 'payload', 'created_at'])
        .orderBy('created_at')
        .orderBy('id')
        .execute()
    ).map((n) => {
      const p = n.payload as unknown as MessagePayload;
      return { kind: n.kind, rule: p.rule.key, p };
    });
  return { db, orgId, clusterId, channel, find, cycle, sent };
}

describe.each(['server', 'kubernetes'] as const)('the break-in message on a %s', (kind) => {
  it('is one for the whole cluster, one more for what is new, and one at the end', async () => {
    const t = await lab(kind);
    await t.cycle(0);
    await t.db
      .updateTable('alert_rules')
      .set({ channel_ids: [t.channel] })
      .where('rule_key', '=', BREAK_IN_RULE)
      .execute();
    // What is odd and what is to fix stays on the page.
    await t.find({ code: 'user_new', level: 'odd', facts: { node: 'web-1', user: 'eva' } }, 0);
    await t.find({ code: 'login_guessing', level: 'fix', facts: { node: 'web-1', n: 9000 } }, 0);
    await t.cycle(1);
    expect(await t.sent()).toEqual([]);

    const first = await t.find(guessed('web-1'), 2);
    await t.cycle(2);
    expect((await t.sent()).map((m) => m.kind)).toEqual(['firing']);
    const one = renderMessage((await t.sent())[0]!.p, 'https://wl.example', { m: 'n1' });
    expect(one.title).toBe('🔴 CRITICAL · A login worked after many wrong ones');
    expect(one.items[0]!.why).toBe(
      'deploy on web-1. From 203.0.113.9, 28 Dec at 03:12 UTC, after 2,140 wrong passwords. Is it yours?',
    );
    expect(one.items[0]!.link).toBe(`https://wl.example/security?cluster=${t.clusterId}&m=n1`);
    expect(one.next).toBe(
      'No reminders. You get one more message if something new is found, and one when it is over.',
    );

    // Something new three minutes later: not yet, and not twice.
    const second = await t.find(preload('web-2'), 5);
    for (const min of [5, 10, 16.5]) await t.cycle(min);
    expect((await t.sent()).map((m) => m.kind)).toEqual(['firing']);
    await t.cycle(17);
    expect((await t.sent()).map((m) => m.kind)).toEqual(['firing', 'renotify']);
    const two = renderMessage((await t.sent())[1]!.p, 'https://wl.example');
    expect(two.title).toBe('🔴 SOMETHING NEW · 2 signs of a break-in');
    expect(two.badge).toBe('Critical · something new');
    expect(two.items[0]!.why!.split('\n').map((l) => l.split('.')[0])).toEqual([
      'A file loads itself into every program',
      'A login worked after many wrong ones',
    ]);
    // Nothing new: never a reminder, however long it stays.
    for (const min of [40, 300, 1500, 5000]) await t.cycle(min);
    expect(await t.sent()).toHaveLength(2);
    const open = await t.db
      .selectFrom('alert_states')
      .select(['state', 'labels', 'severity'])
      .execute();
    expect(open).toEqual([{ state: 'firing', labels: {}, severity: 'critical' }]);

    // One is dealt with, the other is gone: it is over once, after two rounds without a sign.
    await t.db.deleteFrom('security_findings').where('id', '=', first).execute();
    await t.cycle(5001);
    expect(await t.sent()).toHaveLength(2);
    await t.db
      .updateTable('security_findings')
      .set({ ended_at: at(5002) })
      .where('id', '=', second)
      .execute();
    for (const min of [5002, 5002.5, 5003, 5100]) await t.cycle(min);
    expect((await t.sent()).map((m) => m.kind)).toEqual(['firing', 'renotify', 'resolved']);
    const over = renderMessage((await t.sent())[2]!.p, 'https://wl.example');
    expect(over.title).toMatch(/^✅ RESOLVED · /);
    const email = alertEmail((await t.sent())[2]!.p, over);
    expect(email.intro?.[0]).toMatch(
      /^It is over: every step is done, nothing of it was left for a day,/,
    );
    expect(email.button).toEqual({
      label: 'Open Security',
      url: `https://wl.example/security?cluster=${t.clusterId}`,
    });
  });

  it('names the one server or node it is about', async () => {
    const t = await lab(kind);
    await t.find(preload('web-1'), 0);
    await t.cycle(0);
    expect(await t.db.selectFrom('alert_states').select(['labels', 'state']).execute()).toEqual([
      { labels: { node: 'web-1' }, state: 'firing' },
    ]);
  });
});

describe.each([
  ['server', serverAttack, 'Someone is inside web-2'],
  ['kubernetes', clusterAttack, 'Someone is inside prod'],
] as const)('an attack on a %s', (kind, attack, title) => {
  it('is told once as what it is, once more with what is new, and once when it is over', async () => {
    const t = await lab(kind);
    await t.db.updateTable('clusters').set({ name: 'prod' }).execute();
    await t.cycle(0);
    await t.db
      .updateTable('alert_rules')
      .set({ channel_ids: [t.channel] })
      .where('rule_key', '=', BREAK_IN_RULE)
      .execute();
    const items = attack().map((i) => ({ ...i, about: [] }));
    const known = items.slice(0, -1);
    const { id } = await t.db
      .insertInto('security_incidents')
      .values({
        org_id: t.orgId,
        cluster_id: t.clusterId,
        began_at: at(0),
        opened_at: at(1),
        changed_at: at(1),
        items: JSON.stringify(known),
        marks: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const min of [1, 2, 10]) await t.cycle(min);
    expect((await t.sent()).map((m) => m.kind)).toEqual(['firing']);
    const one = renderMessage((await t.sent())[0]!.p, 'https://wl.example');
    expect(one.title).toBe(`🔴 CRITICAL · ${title}`);
    expect(one.items[0]!.why).toMatch(/^They are using your CPU to mine coins\./);

    const set = (values: object) =>
      t.db.updateTable('security_incidents').set(values).where('id', '=', id).execute();
    await set({ items: JSON.stringify(items), changed_at: at(11) });
    for (const min of [11, 12, 16.5, 17, 60, 600]) await t.cycle(min);
    expect((await t.sent()).map((m) => m.kind)).toEqual(['firing', 'renotify']);

    // The machine they are on goes silent: what is told from then on says so.
    const node = items.find((i) => i.link === 'sign')!.facts.node as string;
    await t.db
      .insertInto('security_state')
      .values({
        org_id: t.orgId,
        cluster_id: t.clusterId,
        looked_at: at(600),
        machines: JSON.stringify([
          { node, blind: 'silent' },
          { node: 'elsewhere', blind: 'silent' },
        ]),
      })
      .execute();
    await set({ changed_at: at(620) });
    await t.cycle(620);
    const told = renderMessage((await t.sent()).at(-1)!.p, 'https://wl.example').items[0]!.why;
    expect(told).toContain(`${node} stopped sending. We can't see whether they are still there.`);
    expect(told).not.toContain('elsewhere');

    await set({ ended_at: at(700), how: 'done' });
    for (const min of [700, 700.5, 701, 800]) await t.cycle(min);
    expect((await t.sent()).map((m) => m.kind)).toEqual([
      'firing',
      'renotify',
      'renotify',
      'resolved',
    ]);
  });
});

describe('where it goes', () => {
  it('an update adds it with the channels of the critical default rules that are on, once', async () => {
    const t = await lab('server');
    const other = await insertChannel(t.db, t.orgId);
    const off = await insertChannel(t.db, t.orgId);
    await t.cycle(0);
    const channels = (key: string, ids: string[], over: object = {}) =>
      t.db
        .updateTable('alert_rules')
        .set({ channel_ids: ids, ...over })
        .where('rule_key', '=', key)
        .execute();
    const mine = () =>
      t.db
        .selectFrom('alert_rules')
        .select(['channel_ids', 'severity', 'reminder', 'renotify_seconds', 'enabled'])
        .where('rule_key', '=', BREAK_IN_RULE)
        .executeTakeFirstOrThrow();
    // A new organisation: no channel yet, as every rule.
    expect(await mine()).toEqual({
      channel_ids: [],
      severity: 'critical',
      reminder: 'repeat',
      renotify_seconds: 900,
      enabled: true,
    });

    await channels('agent.not_reporting', [t.channel]);
    await channels('k8s.node.notready', [t.channel, other]);
    // Off, or a warning: not where critical things go.
    await channels('k8s.pod.crashloop', [off], { enabled: false });
    await channels('node.disk.usage', [off], { severity: 'warning' });
    await t.db.deleteFrom('alert_rules').where('rule_key', '=', BREAK_IN_RULE).execute();
    await t.cycle(1);
    expect((await mine()).channel_ids.sort()).toEqual([t.channel, other].sort());

    // From then on it is a rule like the others: what somebody sets stays.
    await channels(BREAK_IN_RULE, []);
    await t.cycle(2);
    expect((await mine()).channel_ids).toEqual([]);
  });

  it('"Reset to default" keeps its own quarter of an hour', async () => {
    ctx = await createTestContext();
    const cookie = await setupAdmin(ctx.app);
    const call = async (method: 'GET' | 'PATCH' | 'POST', url: string, payload?: object) => {
      const res = await ctx!.app.inject({
        method,
        url: `/api/v1${url}`,
        cookies: { wl_session: cookie },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const rule = (await call('GET', '/alert-rules')).rules.find(
      (r: { ruleKey: string }) => r.ruleKey === BREAK_IN_RULE,
    );
    expect(rule).toMatchObject({ name: 'Sign of a break-in', renotifySeconds: 900 });
    await call('PATCH', `/alert-rules/${rule.id}`, { renotifySeconds: 3600 });
    expect(await call('POST', `/alert-rules/${rule.id}/reset`)).toMatchObject({
      renotifySeconds: 900,
      reminder: 'repeat',
    });
  });
});

describe('its words', () => {
  const said = (f: { code: string; level: string; facts: Record<string, unknown> }[]) =>
    breakInText(
      f.map((x, i) => ({ ...x, firstSeen: at(i) })),
      { side: 'servers', machines: 3 },
    );

  it('has the newest three signs, and how many more', () => {
    const t = said([
      guessed('web-1'),
      preload('web-1'),
      {
        code: 'system_file_replaced',
        level: 'break-in',
        facts: {
          node: 'web-1',
          file: '/usr/bin/ps',
          package: 'procps',
          os: 'ubuntu',
          since: at(0).toISOString(),
        },
      },
      {
        code: 'cron_downloads',
        level: 'break-in',
        facts: {
          node: 'web-1',
          name: 'x',
          file: '/etc/cron.d/x',
          how: 'runs',
          since: at(0).toISOString(),
        },
      },
    ]);
    expect(t.title).toBe('4 signs of a break-in');
    expect(t.why.split('\n')).toHaveLength(4);
    expect(t.why.split('\n').at(-1)).toBe('And 1 more.');
    // Only the names of what is said.
    expect(t.code).toEqual(['x', '/etc/cron.d/x', '/usr/bin/ps', 'procps', '/usr/local/lib/x.so']);
  });

  it('no cause is guessed beside it', () => {
    const alert = { rule: { key: BREAK_IN_RULE, metric: null } } as never;
    expect(rulesFor(alert)).toEqual([]);
  });
});

describe('a name somebody else chose', () => {
  const payload = (user: string): MessagePayload => {
    const t = breakInText([{ ...guessed('web-1', user), firstSeen: at(0) }], {
      side: 'servers',
      machines: 1,
    });
    return {
      version: 1,
      kind: 'firing',
      severity: 'critical',
      rule: { id: 'r', key: BREAK_IN_RULE, name: 'Sign of a break-in' },
      cluster: { id: 'c', name: 'prod', kind: 'server' },
      items: [
        {
          alertId: 'a',
          severity: 'critical',
          labels: { node: 'web-1' },
          details: { ...t },
          startedAt: at(0).toISOString(),
          firedAt: at(0).toISOString(),
          resolvedAt: null,
        },
      ],
      total: 1,
      at: at(1).toISOString(),
      reminder: { policy: 'repeat', everySeconds: 900 },
    };
  };
  const slack = (p: MessagePayload) =>
    (
      slackBody(renderMessage(p, 'https://wl.example'), p) as {
        attachments: { blocks: { text?: { text: string } }[] }[];
      }
    ).attachments[0]!.blocks[0]!.text!.text;

  it('is code in Slack, whatever it holds', () => {
    expect(slack(payload('deploy'))).toContain('`deploy` on web-1. From `203.0.113.9`');
    expect(slack(payload('<http://evil.example|here>'))).toContain(
      '`&lt;http://evil.example|here&gt;` on web-1',
    );
    // A backtick would end the code early.
    expect(slack(payload('a`http://evil.example'))).toContain("`a'http://evil.example` on web-1");
  });

  it('is code in Telegram, and never breaks the message', () => {
    const text = (user: string) =>
      telegramMessage(renderMessage(payload(user), 'https://wl.example')).text;
    expect(text('deploy')).toContain('<code>deploy</code> on web-1. From <code>203.0.113.9</code>');
    expect(text('<a href="http://evil.example">x</a>')).toContain(
      '<code>&lt;a href="http://evil.example"&gt;x&lt;/a&gt;</code> on web-1',
    );
    // A user called "code", "b" or "on" changes neither the tags nor the words around it.
    for (const user of ['code', 'b', 'on', 'i', 'login']) {
      const t = text(user);
      expect(t.replace(/<\/?(?:b|i|code)>/g, '')).not.toMatch(/[<>]/);
      expect(t.split('<code>')).toHaveLength(t.split('</code>').length);
      expect(t).toContain('<b>');
    }
    expect(text('on')).toContain('after 2,140 wrong passwords');
  });

  it('is plain text in the webhook and the email', () => {
    const p = payload('<b>eva</b>');
    const m = renderMessage(p, 'https://wl.example');
    expect(JSON.stringify(webhookBody(p, m, T0))).toContain('<b>eva</b> on web-1');
    const email = alertEmail(p, m);
    expect(email.subject).toBe('[Critical] A login worked after many wrong ones on web-1');
    expect(email.facts!.find((f) => f.label === 'Now')!.value).toContain('<b>eva</b> on web-1');
  });

  it('stands alone: one pass, the longest name first', () => {
    const wrap = (c: string) => `[${c}]`;
    const esc = (s: string) => s;
    expect(withCode('ana on anabel, ana', ['ana', 'anabel'], esc, wrap)).toBe(
      '[ana] on [anabel], [ana]',
    );
    expect(withCode('10.0.0.1 and 10.0.0.12', ['10.0.0.1'], esc, wrap)).toBe(
      '[10.0.0.1] and 10.0.0.12',
    );
    expect(withCode('a (b.c)* d', ['(b.c)*'], esc, wrap)).toBe('a [(b.c)*] d');
    expect(withCode('nothing', [], esc, wrap)).toBe('nothing');
    // A name inside a longer one isn't that name; at the end of a sentence it is.
    expect(withCode('web on web-1, not my.web. By web.', ['web'], esc, wrap)).toBe(
      '[web] on web-1, not my.web. By [web].',
    );
  });

  it('takes every character a name can hold', () => {
    const same = (c: string) => c;
    for (let i = 33; i < 127; i++) {
      const name = `a${String.fromCharCode(i)}b`;
      const said = withCode(`It is ${name}, yes`, [name], same, (c) => `[${c}]`);
      expect(said).toBe(`It is [${name}], yes`);
    }
    expect(
      withCode(
        'cdn-update-check.xyz:443 is new',
        ['cdn-update-check.xyz:443'],
        same,
        (c) => `[${c}]`,
      ),
    ).toBe('[cdn-update-check.xyz:443] is new');
  });
});
