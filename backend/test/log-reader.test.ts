// SPDX-License-Identifier: AGPL-3.0-only
// The last log lines read when an alert about something that crashed fires (ADR-338): what is
// asked of the agent, what is kept (a code and facts, never a line), how often, and when nothing
// may be read. A stand-in for the broker answers with recorded lines.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import type { LogBroker, LogLine, LogSink, LogSpec } from '../src/modules/logs/broker.js';
import {
  AGAIN_MS,
  LogReader,
  ORG_PER_MIN,
  AT_ONCE,
  failedContainer,
} from '../src/modules/causes/log-reader.js';
import { logsRead } from '../src/modules/alerts/likely-cause.js';
import type { LogsAccess } from '../src/modules/settings/service.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';
import { insertRule } from './support/alerts.js';

const SECRET = 'WLTOKEN-unit-7f3a';
const T = Date.parse('2026-12-27T10:00:00Z');
const at = (s: number) => new Date(T + s * 1000).toISOString();

let ctx: TestContext;
let cookie: string;
let orgId: string;
let asked: { clusterId: string; host: string; spec: LogSpec }[];
let answer: (spec: LogSpec) => LogLine[] | 'never';
let access: LogsAccess;
let now: number;
let logged: string[];
let reader: LogReader;

beforeEach(async () => {
  ctx = await createTestContext();
  cookie = await setupAdmin(ctx.app);
  orgId = (await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow()).id;
  asked = [];
  answer = () => [];
  access = 'all';
  now = Date.now();
  logged = [];
  const note = (o: object, msg: string) => void logged.push(JSON.stringify(o) + msg);
  reader = new LogReader({
    systemDb: ctx.db,
    db: ctx.db,
    broker: {
      submit(clusterId: string, host: string, spec: LogSpec, sink: LogSink) {
        asked.push({ clusterId, host, spec });
        const lines = answer(spec);
        if (lines !== 'never')
          queueMicrotask(() => {
            sink.chunk({ lines });
            sink.end();
          });
        return () => {};
      },
    } as unknown as LogBroker,
    access: () => Promise.resolve(access),
    log: { info: note, warn: note },
    now: () => now,
    readMs: 200,
  });
});
afterEach(() => closeTestContext(ctx));

async function cluster(kind: 'server' | 'kubernetes') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clusters',
    cookies: { wl_session: cookie },
    payload: { name: kind, kind },
  });
  expect(res.statusCode).toBe(201);
  return res.json().cluster.id as string;
}
async function object(clusterId: string, o: Record<string, unknown>) {
  await ctx.db
    .insertInto('objects')
    .values({
      id: newId(),
      cluster_id: clusterId,
      source: o.source as string,
      kind: o.kind as string,
      namespace: (o.namespace as string) ?? '',
      name: o.name as string,
      uid: newId(),
      node: (o.node as string) ?? '',
      spec_summary: JSON.stringify(o.spec ?? {}),
      status_summary: JSON.stringify(o.status ?? {}),
    })
    .execute();
}
const rules = new Map<string, string>();
async function alert(
  clusterId: string,
  ruleKey: string,
  labels: Record<string, string>,
  over: { firedAt?: Date; details?: object } = {},
) {
  const key = `${orgId}/${ruleKey}`;
  if (!rules.has(key))
    rules.set(key, await insertRule(ctx.db, orgId, { rule_key: ruleKey, name: ruleKey }));
  const id = newId();
  await ctx.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: rules.get(key)!,
      cluster_id: clusterId,
      fingerprint: id,
      state: 'firing',
      severity: 'critical',
      labels: JSON.stringify(labels),
      details: JSON.stringify(over.details ?? {}),
      started_at: over.firedAt ?? new Date(now),
      fired_at: over.firedAt ?? new Date(now),
      cause_asked_at: new Date(now),
    })
    .execute();
  return id;
}
const row = (id: string) =>
  ctx.db.selectFrom('alert_states').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const tick = async () => {
  await Promise.all(await reader.tick());
};

/** A pod whose container crashes again and again, and its alert. */
async function crashing(over: Record<string, unknown> = {}, firedAt?: Date) {
  const id = await cluster('kubernetes');
  await object(id, {
    source: 'kubernetes',
    kind: 'Pod',
    namespace: 'shop',
    name: 'orders-1',
    status: {
      containers: [
        {
          name: 'app',
          state: 'waiting',
          reason: 'CrashLoopBackOff',
          last_termination: { reason: 'Error', exit_code: 1, finished_at: at(10) },
          ...over,
        },
      ],
    },
  });
  return {
    cluster: id,
    alert: await alert(
      id,
      'k8s.pod.crashloop',
      { namespace: 'shop', pod: 'orders-1' },
      firedAt ? { firedAt } : {},
    ),
  };
}
const PORT_TAKEN: LogLine[] = [
  { ts: at(9), text: `starting with ${SECRET}` },
  {
    ts: at(10),
    stream: 'stderr',
    text: `Error: listen EADDRINUSE: address already in use :::8080 ${SECRET}`,
  },
];

describe('what is read and kept', () => {
  it("a pod: its container's last run, kept as a code and facts and never a line", async () => {
    const c = await crashing();
    answer = () => PORT_TAKEN;
    await tick();
    expect(asked).toEqual([
      {
        clusterId: c.cluster,
        host: '',
        spec: {
          namespace: 'shop',
          pod: 'orders-1',
          container: 'app',
          previous: true,
          lines: 200,
          follow: false,
        },
      },
    ]);
    const r = await row(c.alert);
    expect(r.log_seen).toEqual({
      object: { kind: 'pod', namespace: 'shop', name: 'orders-1', container: 'app' },
      code: 'port_in_use',
      facts: { port: 8080 },
      last: true,
      endedAt: at(10),
      exitCode: 1,
    });
    expect(r.log_reads).toBe(1);
    expect(r.log_read_at).not.toBeNull();
    // Its cause is worked out again, now with this.
    expect(r.cause_asked_at).toBeNull();
    // Nothing of a line in the row or in our own log.
    expect(JSON.stringify(r) + logged.join()).not.toMatch(/WLTOKEN|EADDRINUSE|already in use/);
  });

  it('a service: its journal, and the end the journal itself tells', async () => {
    const id = await cluster('server');
    const a = await alert(id, 'server.unit.failed', { host: 'app-1', unit: 'orders.service' });
    answer = () => [
      { ts: at(1), text: 'reading /etc/orders/app.yaml' },
      {
        ts: at(2),
        text: "FileNotFoundError: [Errno 2] No such file or directory: '/etc/orders/app.yaml'",
      },
      {
        ts: at(2),
        text: 'orders.service: Main process exited, code=exited, status=1/FAILURE',
      },
      { ts: at(2), text: "orders.service: Failed with result 'exit-code'." },
    ];
    await tick();
    expect(asked[0]).toMatchObject({ host: 'app-1', spec: { unit: 'orders.service' } });
    expect((await row(a)).log_seen).toMatchObject({
      object: { kind: 'service', host: 'app-1', name: 'orders.service' },
      code: 'file_missing',
      facts: { path: '/etc/orders/app.yaml' },
      last: true,
      exitCode: 1,
    });
  });

  it('a container and a process group, on their own host', async () => {
    const id = await cluster('server');
    await object(id, {
      source: 'docker',
      kind: 'DockerContainer',
      name: 'shop-api-1',
      node: 'app-1',
      status: { finished_at: at(10), exit_code: 1, oom_killed: false },
    });
    const a = await alert(id, 'docker.container.restarts', {
      node: 'app-1',
      container: 'shop-api-1',
    });
    await alert(id, 'server.process.crashloop', { host: 'app-1', group: 'worker' });
    answer = (s) => (s.container ? PORT_TAKEN : []);
    await tick();
    expect(asked.map((x) => [x.host, x.spec.container, x.spec.group ?? null]).sort()).toEqual([
      ['app-1', '', 'worker'],
      ['app-1', 'shop-api-1', null],
    ]);
    expect((await row(a)).log_seen).toMatchObject({
      object: { kind: 'container', host: 'app-1', name: 'shop-api-1' },
      code: 'port_in_use',
      last: true,
    });
  });

  it("a CronJob's newest failed pod, not the one that ran well", async () => {
    const id = await cluster('kubernetes');
    const pod = (name: string, exit: number, s: number) =>
      object(id, {
        source: 'kubernetes',
        kind: 'Pod',
        namespace: 'shop',
        name,
        spec: { workload: { kind: 'CronJob', name: 'importer' } },
        status: {
          containers: [
            {
              name: 'main',
              state: 'terminated',
              reason: exit ? 'Error' : 'Completed',
              exit_code: exit,
              finished_at: at(s),
            },
          ],
        },
      });
    await pod('importer-1', 1, 10);
    await pod('importer-2', 1, 70);
    await pod('importer-3', 0, 130);
    await alert(id, 'job.failed', {
      namespace: 'shop',
      workload: 'importer',
      workload_kind: 'CronJob',
    });
    await tick();
    expect(asked.map((x) => [x.spec.pod, x.spec.previous])).toEqual([['importer-2', false]]);
  });

  it('nothing is asked for what was killed for memory: its lines say nothing about that', async () => {
    const c = await crashing({
      last_termination: { reason: 'OOMKilled', exit_code: 137, finished_at: at(10) },
    });
    await tick();
    expect(asked).toEqual([]);
    expect(await row(c.alert)).toMatchObject({ log_seen: null, log_reads: 1 });
    expect(
      failedContainer([{ name: 'app', state: 'terminated', reason: 'OOMKilled', exit_code: 137 }]),
    ).toBeNull();
  });

  it('nothing for an alert about something else, or one that is over', async () => {
    const c = await crashing();
    await alert(c.cluster, 'k8s.node.not_ready', { node: 'n1' });
    await ctx.db
      .updateTable('alert_states')
      .set({ state: 'resolved' })
      .where('id', '=', c.alert)
      .execute();
    await tick();
    expect(asked).toEqual([]);
  });
});

describe('how often', () => {
  it('once, and once more after five minutes only when nothing was proven', async () => {
    const c = await crashing();
    await tick();
    await tick();
    expect(asked).toHaveLength(1);
    now += AGAIN_MS + 1000;
    answer = () => PORT_TAKEN;
    await tick();
    expect(asked).toHaveLength(2);
    expect((await row(c.alert)).log_seen).toMatchObject({ code: 'port_in_use' });
    now += 10 * AGAIN_MS;
    await tick();
    expect(asked).toHaveLength(2);
  });
  it('not again when the first read proved it', async () => {
    await crashing();
    answer = () => PORT_TAKEN;
    await tick();
    now += 10 * AGAIN_MS;
    await tick();
    expect(asked).toHaveLength(1);
  });
  it('a second read that finds nothing leaves what the first one found', async () => {
    const c = await crashing();
    answer = () => [...PORT_TAKEN, { ts: at(40), text: 'shutting down' }];
    await tick();
    const first = (await row(c.alert)).log_seen;
    expect(first).toMatchObject({ code: 'port_in_use', last: false });
    now += AGAIN_MS + 1000;
    answer = () => [];
    await tick();
    expect(asked).toHaveLength(2);
    expect((await row(c.alert)).log_seen).toEqual(first);
  });
  it('one read at a time for an alert that has long been open, also while an agent is slow', async () => {
    await crashing({}, new Date(now - 3 * 3600_000));
    answer = () => 'never';
    const first = await reader.tick();
    expect(first).toHaveLength(1);
    expect(await reader.tick()).toHaveLength(0);
    await Promise.all(first);
    expect(asked).toHaveLength(1);
    expect(logged.join()).toContain('timeout');
  });
  it(`${AT_ONCE} at the same time, ${ORG_PER_MIN} a minute for an organisation, the rest later`, async () => {
    const id = await cluster('server');
    for (let i = 0; i < ORG_PER_MIN + 4; i++)
      await alert(id, 'server.unit.failed', { host: 'app-1', unit: `u${i}.service` });
    answer = () => 'never';
    await tick();
    expect(asked).toHaveLength(AT_ONCE);
    await tick();
    await tick();
    expect(asked).toHaveLength(ORG_PER_MIN);
    now += 61_000;
    await tick();
    expect(asked).toHaveLength(ORG_PER_MIN + 4);
  });
});

describe('when nothing may be read', () => {
  it.each(['off', 'admins'] as const)('Settings says %s', async (a) => {
    const c = await crashing();
    access = a;
    answer = () => PORT_TAKEN;
    await tick();
    expect(asked).toEqual([]);
    expect(await row(c.alert)).toMatchObject({ log_seen: null, log_reads: 0 });
    // Turned on again: read within a minute or so.
    access = 'all';
    now += 61_000;
    await tick();
    expect(asked).toHaveLength(1);
  });
  it("turned off at the agent's install", async () => {
    const c = await crashing();
    await ctx.db
      .insertInto('agent_instances')
      .values({
        id: newId(),
        cluster_id: c.cluster,
        node: 'cluster-agent',
        mode: 'cluster',
        agent_version: '1.29.0',
        last_seen_at: new Date(),
        capabilities: JSON.stringify({ logs: 'off' }),
      })
      .execute();
    await tick();
    expect(asked).toEqual([]);
  });
});

describe('GET /clusters/:id/log-findings', () => {
  const findings = async (clusterId: string) =>
    (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/clusters/${clusterId}/log-findings`,
        cookies: { wl_session: cookie },
      })
    ).json().findings as unknown[];
  it('gives the codes and facts of firing alerts, and nothing once logs are not for everybody', async () => {
    const c = await crashing();
    answer = () => PORT_TAKEN;
    await tick();
    expect(await findings(c.cluster)).toEqual([
      {
        alertId: c.alert,
        object: { kind: 'pod', namespace: 'shop', name: 'orders-1', container: 'app' },
        workload: null,
        unit: null,
        code: 'port_in_use',
        facts: { port: 8080 },
        last: true,
        endedAt: at(10),
        exitCode: 1,
        readAt: expect.any(String),
      },
    ]);
    for (const a of ['admins', 'off']) {
      await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/settings/logs',
        cookies: { wl_session: cookie },
        payload: { access: a },
      });
      expect(await findings(c.cluster)).toEqual([]);
    }
  });
});

describe('a message waits for the read, a moment at most', () => {
  it('until it is done, or its time is up, and not where logs are off', async () => {
    const c = await crashing();
    expect(await logsRead(ctx.db, [c.alert], 150)).toBeGreaterThanOrEqual(150);
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/logs',
      cookies: { wl_session: cookie },
      payload: { access: 'off' },
    });
    expect(await logsRead(ctx.db, [c.alert], 5000)).toBeLessThan(1000);
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/logs',
      cookies: { wl_session: cookie },
      payload: { access: 'all' },
    });
    const waiting = logsRead(ctx.db, [c.alert], 5000);
    await tick();
    expect(await waiting).toBeLessThan(2000);
  });
});
