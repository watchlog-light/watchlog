// SPDX-License-Identifier: AGPL-3.0-only
// A queue and the reader it lost are one row (ADR-336): by the queue's recorded likely cause, or
// by its application's finding when no alert speaks for it; on Kubernetes, and on servers for
// containers, systemd services and process groups. And what stays apart: a reader that
// recovered, another failure, another place. Pure data, a fixed clock.
import { describe, expect, it } from 'vitest';
import type { CauseSummary } from '../src/modules/causes/likely.js';
import type { ObjectRef, Step } from '../src/modules/causes/types.js';
import {
  noFindings,
  type ApplicationFinding,
  type FindingInput,
} from '../src/modules/overview/findings.js';
import {
  buildProblems,
  mergeProblems,
  type FiringAlert,
  type Problem,
} from '../src/modules/overview/problems.js';
import type { LostFinding } from '../src/modules/overview/readers.js';

const NOW = Date.UTC(2026, 11, 26, 12);
const MIN = 60_000;
const ago = (min: number) => new Date(NOW - min * MIN);
let n = 0;
const alert = (ruleKey: string, min: number, over: Partial<FiringAlert> = {}): FiringAlert => ({
  id: `a${++n}`,
  ruleId: `r-${ruleKey}`,
  ruleKey,
  ruleName: ruleKey,
  severity: 'critical',
  silenced: false,
  labels: {},
  details: {},
  startedAt: ago(min),
  firedAt: ago(min),
  ...over,
});
const build = (
  alerts: FiringAlert[],
  apps: ApplicationFinding[] = [],
  platform: 'kubernetes' | 'server' = 'kubernetes',
  objects: Parameters<typeof buildProblems>[0]['objects'] = [],
) =>
  buildProblems({
    alerts,
    attention: [],
    podWorkload: new Map(),
    clusterName: 'prod',
    clusterId: 'c1',
    now: NOW,
    platform,
    objects,
    findings: { ...noFindings(), applications: apps } satisfies FindingInput,
  });

const app = (id: string, finding: LostFinding): ApplicationFinding => ({
  id,
  type: 'rabbitmq',
  name: id,
  product: null,
  cluster: { id: 'c1' },
  health: 'critical',
  reason: { code: 'connected', facts: {} },
  finding,
});
const at = (min: number) => ago(min).getTime() / 1000;
/** A queue that lost shop/worker, as RabbitMQ's page says it without an alert. */
const lostWorker = (min: number, how = 'Error', name = 'worker'): LostFinding => ({
  code: 'queue_no_consumers',
  facts: { queue: 'orders', consumer: `shop/${name}`, how, sinceAt: at(min), since: 'x ago' },
  links: [{ kind: 'workload', id: `shop/Deployment/${name}`, name: `shop/${name}` }],
});

const pod: ObjectRef = {
  kind: 'pod',
  ref: 'shop/worker-1',
  name: 'worker-1',
  platform: 'kubernetes',
  workload: 'worker',
};
const broker = (id: string): ObjectRef => ({
  kind: 'application',
  ref: id,
  name: id,
  platform: 'kubernetes',
});
const step = (code: string, object: ObjectRef): Step => ({
  code,
  facts: {},
  object,
  source: 'kubernetes',
  at: null,
  since: null,
  next: null,
});
const cause = (rule: string, facts: CauseSummary['headline']['facts'], chain: Step[]) =>
  ({
    state: 'likely',
    likely: {
      rule,
      code: rule,
      facts,
      since: null,
      headline: { code: rule, facts },
      subject: 'x',
    },
    possible: [],
    headline: { code: rule, facts },
    about: chain[0]!.object,
    checked: 3,
    chain,
  }) satisfies CauseSummary;
const queueCause = (id: string, queue = 'orders', end = 'memory_limit') =>
  cause('application_finding', { finding: 'queue_no_consumers', queue, consumer: 'shop/worker' }, [
    step('queue_no_consumers', broker(id)),
    step('oom_killed_restarts', pod),
    step(end, pod),
  ]);
const workerCause = cause('oom_limit', { limitBytes: 1 }, [
  step('oom_killed_restarts', pod),
  step('memory_limit', pod),
]);
const queueAlert = (id: string, min: number, over: Partial<FiringAlert> = {}) =>
  alert('', min, {
    ruleKey: null,
    defaultKey: 'rabbitmq_queue_unconsumed',
    labels: { service: id, service_name: id },
    ...over,
  });
const worker = { namespace: 'shop', workload: 'worker', pod: 'worker-1' };

/** Each row as the ids of what is in it, the one that stands for it first. */
const rows = (items: Problem[]) => {
  const label = (p: Problem) => p.about.name;
  const by = new Map<string, Problem[]>();
  for (const p of items) by.set(p.row, [...(by.get(p.row) ?? []), p]);
  return [...by]
    .map(([id, list]) => {
      const head = list.find((p) => id === p.id || id === `${p.clusterId}:${p.id}`)!;
      return [label(head), ...list.filter((p) => p !== head).map(label)];
    })
    .sort((a, b) => a.join().localeCompare(b.join()));
};

describe("a queue's likely cause leads to a reader with a row", () => {
  it('puts the queue in the row of the killed reader, which stands for it', () => {
    const p = build([
      queueAlert('mq', 2, { recorded: queueCause('mq') }),
      alert('k8s.container.oomkilled', 8, { labels: worker, recorded: workerCause }),
    ]);
    expect(rows(p.items)).toEqual([['worker', 'mq']]);
    expect(p.rows).toBe(1);
    // Both stay in the counts of what is wrong; only the rows are fewer.
    expect(p).toMatchObject({ critical: 2, questions: 0 });
  });

  it('knows the same start of the cause however far apart the two alerts began', () => {
    const items = (end: string) =>
      build([
        queueAlert('mq', 2, { recorded: queueCause('mq', 'orders', end) }),
        alert('k8s.pod.crashloop', 300, { labels: worker, recorded: workerCause }),
      ]);
    expect(items('memory_limit').rows).toBe(1);
    expect(items('bad_change').rows).toBe(2);
  });

  it('leaves the queue its own row when the reader recovered first', () => {
    const p = build([queueAlert('mq', 2, { recorded: queueCause('mq') })]);
    expect(rows(p.items)).toEqual([['mq']]);
  });

  it('puts two queues that lost the same reader in its row, and in one of their own after it', () => {
    const queues = [
      queueAlert('mq', 2, { recorded: queueCause('mq') }),
      queueAlert('mq', 3, { recorded: queueCause('mq', 'emails') }),
    ];
    const reader = alert('k8s.container.oomkilled', 8, { labels: worker, recorded: workerCause });
    expect(rows(build([...queues, reader]).items)).toEqual([['worker', 'mq', 'mq']]);
    expect(rows(build(queues).items)).toEqual([['mq', 'mq']]);
    // Two brokers: one row while the reader is down, one each once it is back.
    const other = queueAlert('mq-2', 3, { recorded: queueCause('mq-2') });
    expect(build([queues[0]!, other, reader]).rows).toBe(1);
    expect(build([queues[0]!, other]).rows).toBe(2);
  });
});

describe('a queue without an alert', () => {
  it('joins the reader its finding names, when both began together', () => {
    const crash = (min: number) => alert('k8s.pod.crashloop', min, { labels: worker });
    const apps = [app('mq', lostWorker(6))];
    expect(rows(build([crash(8)], apps).items)).toEqual([['worker', 'mq']]);
    // Another failure of the same reader, hours before: two problems.
    expect(build([crash(180)], apps).rows).toBe(2);
    // The reader is only slower: that is not why the queue has no reader.
    expect(
      build([alert('k8s.workload.memory', 6, { labels: worker, ruleKey: null })], apps).rows,
    ).toBe(2);
    // Nobody saw when the consumers left, and nothing else says it is the same failure.
    const unknown = { ...lostWorker(6), facts: { ...lostWorker(6).facts, sinceAt: null } };
    expect(build([crash(8)], [app('mq', unknown)]).rows).toBe(2);
  });

  it('joins a reader that is killed again and again by the kill, not by the time', () => {
    const p = build(
      [alert('k8s.container.oomkilled', 180, { labels: worker })],
      [app('mq', lostWorker(6, 'OOMKilled, CrashLoopBackOff'))],
    );
    expect(p.rows).toBe(1);
  });

  it('keeps to the reader the finding names first, in its own namespace', () => {
    const finding = lostWorker(6);
    finding.links!.push({ kind: 'workload', id: 'shop/Deployment/other', name: 'shop/other' });
    const at5 = (labels: Record<string, string>) => [alert('k8s.pod.crashloop', 5, { labels })];
    const apps = [app('mq', finding)];
    expect(build(at5({ namespace: 'shop', workload: 'other' }), apps).rows).toBe(2);
    expect(build(at5({ namespace: 'test', workload: 'worker' }), apps).rows).toBe(2);
    expect(build(at5({ namespace: 'shop', workload: 'worker' }), apps).rows).toBe(1);
  });

  it("reads Kafka's group the same way, and an application that lost nobody never joins", () => {
    const crash = [alert('k8s.pod.crashloop', 8, { labels: worker })];
    expect(build(crash, [app('kafka', { ...lostWorker(6), code: 'group_no_members' })]).rows).toBe(
      1,
    );
    expect(build(crash, [app('mq', { ...lostWorker(6), code: 'queue_growing' })]).rows).toBe(2);
  });

  it('takes a down monitor the queue explains into the same row', () => {
    const queue = queueAlert('mq', 2, { recorded: queueCause('mq') });
    const p = build(
      [queue, alert('k8s.container.oomkilled', 8, { labels: worker, recorded: workerCause })],
      [],
      'kubernetes',
      [
        {
          id: 'alert:m',
          source: 'alert',
          severity: 'critical',
          type: 'other',
          title: 'shop.demo is down',
          why: null,
          since: ago(1).toISOString(),
          alertId: 'm',
          object: null,
          related: 0,
          ruleKey: 'uptime.down',
          labels: { monitor_id: 'mon', monitor: 'shop.demo' },
          facts: {},
          monitorId: 'mon',
          joins: { subject: `alert:${queue.id}` },
        },
      ],
    );
    expect(p.rows).toBe(1);
    expect(rows(p.items)[0]![0]).toBe('shop.demo');
  });
});

describe('on a Server fleet', () => {
  const lost = (over: Partial<LostFinding>): LostFinding => ({
    code: 'queue_no_consumers',
    facts: { queue: 'orders', sinceAt: at(6), how: null },
    links: [],
    ...over,
  });
  it.each([
    [
      'container',
      'docker.container.restarts',
      { node: 'h1', container: 'shop-worker-1' },
      lost({ links: [{ kind: 'container', id: 'shop-worker-1', name: 'shop-worker-1' }] }),
    ],
    [
      'systemd service',
      'server.unit.failed',
      { node: 'h1', unit: 'worker.service' },
      lost({ lostClients: [{ kind: 'service', host: 'h1', name: 'worker.service' }] }),
    ],
    [
      'process group',
      'server.process.gone',
      { node: 'h1', group: 'worker' },
      lost({ lostClients: [{ kind: 'process', host: 'h1', name: 'worker' }] }),
    ],
  ] as const)('joins a lost %s, on its own host only', (_, rule, labels, finding) => {
    const row = (l: Record<string, string>) =>
      build([alert(rule, 8, { labels: l })], [app('mq', finding)], 'server');
    expect(rows(row(labels).items)).toHaveLength(1);
    expect(row(labels).rows).toBe(1);
    if (finding.lostClients) expect(row({ ...labels, node: 'h2' }).rows).toBe(2);
    // With an alert on the queue, its cause not worked out: the finding still names the reader.
    const both = build(
      [alert(rule, 8, { labels }), queueAlert('mq', 2)],
      [app('mq', finding)],
      'server',
    );
    expect(both.items).toHaveLength(2);
    expect(both.rows).toBe(1);
  });

  it('joins a Compose service by the likely cause', () => {
    const service: ObjectRef = {
      kind: 'compose_service',
      ref: 'shop/worker',
      name: 'worker',
      platform: 'server',
    };
    const recorded = cause('application_finding', { finding: 'queue_no_consumers' }, [
      step('queue_no_consumers', broker('mq')),
      step('consumer_ended', service),
    ]);
    const p = build(
      [
        queueAlert('mq', 2, { recorded }),
        alert('docker.container.restarts', 5, {
          labels: { node: 'h1', compose_project: 'shop', compose_service: 'worker' },
        }),
      ],
      [],
      'server',
    );
    expect(p.rows).toBe(1);
  });
});

it('counts the same rows in the Everything scope, and never joins across clusters', async () => {
  const queue = build([queueAlert('mq', 2, { recorded: queueCause('mq') })]);
  const reader = build([
    alert('k8s.container.oomkilled', 8, { labels: worker, recorded: workerCause }),
  ]);
  const both = build([
    queueAlert('mq', 2, { recorded: queueCause('mq') }),
    alert('k8s.container.oomkilled', 8, { labels: worker, recorded: workerCause }),
  ]);
  const none = async () => [];
  expect((await mergeProblems([{ clusterId: 'a', problems: both }], none)).rows).toBe(1);
  const apart = await mergeProblems(
    [
      { clusterId: 'a', problems: queue },
      { clusterId: 'b', problems: reader },
    ],
    none,
  );
  expect(apart.rows).toBe(2);
});
