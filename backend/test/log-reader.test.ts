// SPDX-License-Identifier: AGPL-3.0-only
// The last log lines read when an alert about something that crashed fires (ADR-338): what is
// asked of the agent, what is kept (a code and facts, never a line), how often, and when nothing
// may be read. A stand-in for the broker answers with recorded lines.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ofOneService } from '../src/modules/causes/gather.js';
import { newId } from '../src/lib/ids.js';
import type { LogBroker, LogChunk, LogLine, LogSink, LogSpec } from '../src/modules/logs/broker.js';
import {
  AGAIN_MS,
  LogReader,
  ORG_PER_MIN,
  AT_ONCE,
  failedContainer,
} from '../src/modules/causes/log-reader.js';
import { envFileMissing } from '../src/modules/causes/log-lines.js';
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
let answer: (spec: LogSpec) => LogLine[] | 'never' | 'no_agent';
/** What the agent knows of the run that wrote last to a file without times. */
let over: LogChunk['ended'];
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
  over = undefined;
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
        if (lines === 'no_agent') queueMicrotask(() => sink.end({ code: 'no_agent' }));
        else if (lines !== 'never')
          queueMicrotask(() => {
            sink.chunk({ lines, ...(over ? { ended: over } : {}) });
            sink.end();
          });
        return () => {};
      },
    } as unknown as LogBroker,
    access: () => Promise.resolve(access),
    log: { info: note, warn: note },
    now: () => now,
    readMs: 200,
    endEveryMs: 30,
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
  tokens.set(res.json().cluster.id, res.json().token.value);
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
const tokens = new Map<string, string>();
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

  it("a service systemd couldn't start: its own line says that the environment file isn't there (ADR-340)", async () => {
    const id = await cluster('server');
    const recorded = JSON.parse(
      readFileSync(new URL('./fixtures/failures/server.json', import.meta.url), 'utf8'),
    ) as { units: Record<string, { journal: string[] }> };
    for (const [unit, found] of [
      ['lab-noenv.service', true],
      ['lab-noenv-r.service', true],
      ['lab-nodir.service', false],
      ['lab-noexec.service', false],
    ] as const) {
      const a = await alert(id, 'server.unit.failed', { host: 'app-1', unit });
      answer = () => recorded.units[unit]!.journal.map((text, i) => ({ ts: at(i), text }));
      await tick();
      const seen = (await row(a)).log_seen as { code: string } | null;
      expect([unit, seen?.code === 'env_file_missing']).toEqual([unit, found]);
      if (found)
        expect(seen).toMatchObject({
          object: { kind: 'service', host: 'app-1', name: unit },
          facts: {},
          last: true,
          exitCode: null,
        });
    }
  });

  it('…and not when a later try got further: the file was put back', () => {
    const line = (text: string, i: number) => ({ ts: at(i), text });
    const missing = 'a.service: Failed to load environment files: No such file or directory';
    expect(envFileMissing([missing, 'Stopped a.service.'].map(line))).toBe(at(0));
    expect(envFileMissing([missing, 'Started a.service - A.'].map(line))).toBeNull();
    expect(
      envFileMissing(
        [missing, 'a.service: Main process exited, code=exited, status=1/FAILURE'].map(line),
      ),
    ).toBeNull();
    // A program that writes the words is not systemd.
    expect(
      envFileMissing(
        ['error: Failed to load environment files: No such file or directory'].map(line),
      ),
    ).toBeNull();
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

  it('a container that runs again: its end by its events, Docker has forgotten the code', async () => {
    const id = await cluster('server');
    const running = (name: string) =>
      object(id, {
        source: 'docker',
        kind: 'DockerContainer',
        name,
        node: 'app-1',
        status: { state: 'running', finished_at: at(10), exit_code: 0, oom_killed: false },
      });
    const died = (name: string, message: string) =>
      ctx.db
        .insertInto('k8s_events')
        .values({
          cluster_id: id,
          day: at(10).slice(0, 10),
          involved_key: `Container/app-1/${name}`,
          involved_kind: 'Container',
          involved_name: name,
          host: 'app-1',
          reason: 'Died',
          type: 'Warning',
          message,
          count: 3,
          first_ts: at(300),
          last_ts: at(10),
        })
        .execute();
    for (const name of ['api', 'stopped', 'silent']) await running(name);
    await died('api', 'Exited with code 1');
    await died('stopped', 'Exited with code 0');
    const alerts: string[] = [];
    for (const container of ['api', 'stopped', 'silent'])
      alerts.push(await alert(id, 'docker.container.restarts', { node: 'app-1', container }));
    answer = () => PORT_TAKEN;
    await tick();
    expect(asked.map((x) => x.spec.container)).toEqual(['api']);
    expect((await row(alerts[0]!)).log_seen).toMatchObject({
      object: { kind: 'container', host: 'app-1', name: 'api' },
      code: 'port_in_use',
      last: true,
      exitCode: 1,
    });
  });

  it('a program whose name two services share: the journal of the alert’s own service', async () => {
    const id = await cluster('server');
    const of = (unit: string, group = 'index.js') =>
      alert(id, 'server.process.crashloop', { node: 'app-1', group, unit });
    const shop = await of('shop.service');
    await of('mail.service');
    // pm2 and supervisord keep a file of each group instead.
    await of('pm2-root.service', 'api');
    await of('supervisor.service', 'worker');
    answer = (s) => (s.unit === 'shop.service' ? PORT_TAKEN : []);
    await tick();
    expect(asked.map((x) => x.spec.unit ?? x.spec.group).sort()).toEqual([
      'api',
      'mail.service',
      'shop.service',
      'worker',
    ]);
    expect((await row(shop)).log_seen).toMatchObject({
      object: { kind: 'process', host: 'app-1', name: 'index.js' },
      code: 'port_in_use',
    });
    const found = [{ unit: 'shop.service' }, { unit: 'mail.service' }];
    expect(ofOneService(found, 'mail.service')).toEqual([{ unit: 'mail.service' }]);
    // Asked about the name alone: neither service's line stands for both.
    expect(ofOneService(found)).toEqual([]);
    expect(ofOneService(found.slice(1))).toEqual([{ unit: 'mail.service' }]);
  });
  it('a process group: its log file has no times, so the agent says when that run was over', async () => {
    const id = await cluster('server');
    const read = async (group: string) => {
      const a = await alert(id, 'server.process.crashloop', { host: 'app-1', group });
      await tick();
      return (await row(a)).log_seen;
    };
    // Node.js prints more after the error: the end of the message has the file's time.
    answer = () => [
      {
        ts: null,
        stream: 'stderr',
        text: 'Error: listen EADDRINUSE: address already in use :::80',
      },
      { ts: null, stream: 'stderr', text: '    at Server.setupListenHandle (node:net:1940:16)' },
      { ts: null, stream: 'stderr', text: 'Node.js v24.18.0' },
    ];
    over = { wrote: at(10), by: at(11), exit_code: 1 };
    expect(await read('soon')).toMatchObject({
      object: { kind: 'process', host: 'app-1', name: 'soon' },
      code: 'port_in_use',
      last: true,
      endedAt: at(11),
      exitCode: 1,
    });
    // Over long after it wrote, or not known to be over: no proof.
    over = { wrote: at(10), by: at(40), exit_code: 1 };
    expect(await read('late')).toMatchObject({ code: 'port_in_use', last: false });
    over = undefined;
    expect(await read('running')).toMatchObject({ code: 'port_in_use', last: false });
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
    answer = () => [{ ts: at(9), text: 'starting' }];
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
  it('a request that no agent took is not a read: asked again, and both reads are kept', async () => {
    const c = await crashing();
    // The agents are being updated.
    answer = () => 'no_agent';
    await tick();
    await tick();
    expect(asked).toHaveLength(1);
    expect(await row(c.alert)).toMatchObject({ log_reads: 0, log_seen: null });
    now += AGAIN_MS + 1000;
    answer = () => [{ ts: at(9), text: 'starting' }];
    await tick();
    expect((await row(c.alert)).log_reads).toBe(1);
    now += AGAIN_MS + 1000;
    answer = () => PORT_TAKEN;
    await tick();
    expect(asked).toHaveLength(3);
    expect(await row(c.alert)).toMatchObject({ log_reads: 2, log_seen: { code: 'port_in_use' } });
  });
  it('not again when the first read proved it', async () => {
    await crashing();
    answer = () => PORT_TAKEN;
    await tick();
    now += 10 * AGAIN_MS;
    await tick();
    expect(asked).toHaveLength(1);
  });
  it('the previous run at once, when the next one has started and is silent so far', async () => {
    const c = await crashing({
      state: 'terminated',
      reason: 'Error',
      exit_code: 1,
      finished_at: at(10),
      last_termination: undefined,
    });
    answer = (s) => (s.previous ? PORT_TAKEN : []);
    await tick();
    expect(asked.map((x) => x.spec.previous)).toEqual([false, true]);
    expect(await row(c.alert)).toMatchObject({
      log_seen: { code: 'port_in_use', last: true },
      log_reads: 2,
    });
    now += 10 * AGAIN_MS;
    await tick();
    expect(asked).toHaveLength(2);
  });
  it("the other run at once, when the kubelet has dropped this one's log", async () => {
    const c = await crashing();
    const gone =
      'unable to retrieve container logs for containerd://90d1626bede7795aa34ce331d8a4d5ee';
    answer = (s) => (s.previous ? [{ ts: null, text: gone }] : PORT_TAKEN);
    await tick();
    expect(asked.map((x) => x.spec.previous)).toEqual([true, false]);
    expect((await row(c.alert)).log_seen).toMatchObject({ code: 'port_in_use' });
  });
  it('it crashed again meanwhile: that run’s own end decides, once the inventory has it', async () => {
    const ended = (finished_at: string) => ({
      containers: [
        {
          name: 'app',
          state: 'waiting',
          last_termination: { reason: 'Error', exit_code: 1, finished_at },
        },
      ],
    });
    const c = await crashing({ last_termination: { exit_code: 2, finished_at: at(1) } });
    answer = () => {
      void ctx.db
        .updateTable('objects')
        .set({ status_summary: JSON.stringify(ended(at(11))) })
        .where('cluster_id', '=', c.cluster)
        .execute();
      return PORT_TAKEN;
    };
    await tick();
    expect(await row(c.alert)).toMatchObject({
      log_seen: { code: 'port_in_use', last: true, endedAt: at(11), exitCode: 1 },
      log_reads: 1,
    });
  });
  it('a newer run that goes on after its error has no end, and nothing is proven', async () => {
    const d = await crashing({ last_termination: { exit_code: 2, finished_at: at(1) } });
    answer = () => PORT_TAKEN;
    await tick();
    expect((await row(d.alert)).log_seen).toMatchObject({ last: false, endedAt: null });
  });
  it('once more when a newer pod has replaced the one that was read', async () => {
    const c = await crashing();
    answer = () => PORT_TAKEN;
    await tick();
    await object(c.cluster, {
      source: 'kubernetes',
      kind: 'Pod',
      namespace: 'shop',
      name: 'orders-2',
      status: {
        containers: [
          {
            name: 'app',
            state: 'waiting',
            reason: 'CrashLoopBackOff',
            last_termination: { reason: 'Error', exit_code: 1, finished_at: at(200) },
          },
        ],
      },
    });
    await ctx.db
      .updateTable('alert_states')
      .set({ labels: JSON.stringify({ namespace: 'shop', pod: 'orders-2' }) })
      .where('id', '=', c.alert)
      .execute();
    now += AGAIN_MS + 1000;
    await tick();
    expect(asked.map((x) => x.spec.pod)).toEqual(['orders-1', 'orders-2']);
    now += 10 * AGAIN_MS;
    await tick();
    expect(asked).toHaveLength(2);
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

describe('GET /alerts/:id/last-error', () => {
  const ask = (id: string, c = cookie) =>
    ctx.app.inject({
      method: 'GET',
      url: `/api/v1/alerts/${id}/last-error`,
      cookies: { wl_session: c },
    });
  /** The agent's side of the app's own broker: one poll, one answer. */
  async function answerWith(token: string, lines: LogLine[]) {
    const headers = { authorization: `Bearer ${token}`, 'x-watchlog-agent': 'cluster-agent' };
    for (let i = 0; i < 20; i++) {
      const res = await ctx.app.inject({
        method: 'GET',
        url: '/ingest/v1/logs/requests?wait=1',
        headers,
      });
      if (res.statusCode !== 200) continue;
      const [req] = res.json().requests as { id: string; pod: string; previous: boolean }[];
      await ctx.app.inject({
        method: 'POST',
        url: `/ingest/v1/logs/${req!.id}`,
        headers,
        payload: { lines, done: true },
      });
      return req!;
    }
    throw new Error('nothing was asked');
  }

  it('reads the failed run now, gives its last error line, and stores nothing of it', async () => {
    const c = await crashing();
    const reading = ask(c.alert);
    const req = await answerWith(tokens.get(c.cluster)!, [
      ...PORT_TAKEN,
      { ts: at(10), text: '    at Server.listen (node:net:2099:7)' },
    ]);
    expect(req).toMatchObject({ pod: 'orders-1', container: 'app', previous: true });
    const res = await reading;
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      line: `listen EADDRINUSE: address already in use :::8080 ${SECRET}`,
      readAt: expect.any(String),
    });
    const audit = await ctx.db
      .selectFrom('audit_events')
      .selectAll()
      .where('action', '=', 'logs_read')
      .execute();
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit) + JSON.stringify(await row(c.alert))).not.toContain(SECRET);
  });
  it('asks nothing for an alert that is over or about something else, or that is unknown', async () => {
    const c = await crashing();
    const other = await alert(c.cluster, 'k8s.node.not_ready', { node: 'n1' });
    expect((await ask(other)).json()).toMatchObject({ line: null });
    await ctx.db
      .updateTable('alert_states')
      .set({ state: 'resolved' })
      .where('id', '=', c.alert)
      .execute();
    expect((await ask(c.alert)).json()).toMatchObject({ line: null });
    expect((await ask(newId())).statusCode).toBe(404);
  });
  it('is refused as container logs are', async () => {
    const c = await crashing();
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/logs',
      cookies: { wl_session: cookie },
      payload: { access: 'off' },
    });
    const res = await ask(c.alert);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('logs_off');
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
