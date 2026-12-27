// SPDX-License-Identifier: AGPL-3.0-only
// What the alert page draws a likely cause from (ADR-328): the two recorded RabbitMQ answers
// (kind and Docker), a PostgreSQL lock's holder, where an application runs (workload, Compose
// service, container, systemd service, address only), and the broker's one publisher.
import { describe, expect, it } from 'vitest';
import { explain } from '../src/modules/causes/engine.js';
import { linksOf, throughLink } from '../src/modules/causes/rules/application-finding.js';
import { applicationPlace } from '../src/modules/causes/scene.js';
import { parseSubject } from '../src/modules/causes/subject.js';
import { onePublisher } from '../src/modules/integrations/pages/client-role.js';
import {
  BEFORE_SLICE_4,
  beforeSlice4,
  evidence,
  healthyBeforeChange,
  recording,
  replay,
  type RecordingName,
} from './support/causes.js';

async function answer(name: RecordingName, patch?: Parameters<typeof replay>[1]) {
  const rec = recording(name);
  const reader = replay(rec, patch, beforeSlice4(rec) ? BEFORE_SLICE_4 : undefined);
  return explain(reader, rec.cluster, parseSubject(rec.subject), { now: rec.now });
}

describe('the scene of a likely cause', () => {
  it('a RabbitMQ consumer OOM-killed on Kubernetes: its workload and container, no guessed publisher', async () => {
    const s = (await answer('kube-rabbit-consumer-oom')).causes[0]!.scene!;
    expect(s).toMatchObject({
      kind: 'queue_consumer_oom',
      root: {
        runtime: 'kubernetes',
        namespace: 'rabbitmq-e2e',
        kind: 'Deployment',
        name: 'consumer',
        container: 'consumer',
      },
      publisher: null,
      pid: null,
    });
    expect(s.app).toMatchObject({ runtime: 'kubernetes', namespace: 'rabbitmq-e2e' });
  });

  it('the same on Docker: its container, with its Compose project and service', async () => {
    const s = (await answer('docker-rabbit-consumer-oom')).causes[0]!.scene!;
    expect(s.root).toEqual({
      runtime: 'docker',
      host: 'docker-01',
      container: 'rabbitmq-e2e-consumer-1',
      project: 'rabbitmq-e2e',
      service: 'consumer',
    });
    expect(s.app).toMatchObject({ runtime: 'docker', host: 'docker-01' });
  });

  it('no other cause has one', async () => {
    for (const a of [
      await answer('kube-dependency-down'),
      await answer('docker-rabbit-consumer-change', healthyBeforeChange),
    ])
      for (const c of a.causes) expect(c.scene).toBeUndefined();
  });

  const lock = (type: string, facts: Record<string, string | number | null>) => {
    const ev = evidence('kube-workload-healthy', (e) => {
      e.focus = { kind: 'application', id: 'p1' };
      e.application = {
        id: 'p1',
        type,
        name: 'shop/postgres',
        health: 'critical',
        reason: { code: 'connected', facts: {} },
        target: {
          kind: 'workload',
          namespace: 'shop',
          workload_kind: 'StatefulSet',
          workload: 'postgres',
        },
        reasons: [
          {
            severity: 'critical',
            code: 'lock_waits',
            facts: { n: 1, holder: 'shop/stock-sync', held: '17 min', table: 'stock', ...facts },
          },
        ],
      };
    });
    return throughLink(ev, linksOf(ev)[0]!, [], evidence('kube-workload-healthy'))?.scene;
  };

  it("a PostgreSQL lock: the holder's session id and whether it is idle", () => {
    expect(lock('postgres', { pid: 4711, idle: 1, waiter: 'shop/api' })).toMatchObject({
      kind: 'row_lock',
      app: { kind: 'StatefulSet', name: 'postgres' },
      root: { runtime: 'kubernetes' },
      pid: 4711,
      idle: true,
      waiter: 'shop/api',
    });
    expect(lock('postgres', { pid: 4711, idle: 0 })).toMatchObject({ idle: false, waiter: null });
    // An older collector sends neither.
    expect(lock('postgres', { pid: null, idle: null })).toMatchObject({ pid: null, idle: null });
    // MySQL's lock is worded with the same codes, but its commands are others.
    expect(lock('mysql', { idle: 1 })).toBeUndefined();
  });
});

describe('applicationPlace', () => {
  it('names a workload, a Compose service, a container and a systemd service, and nothing else', () => {
    expect(
      applicationPlace({
        kind: 'compose',
        host: 'docker-01',
        compose_project: 'shop',
        compose_service: 'rabbitmq',
        port: 5672,
      }),
    ).toEqual({
      runtime: 'docker',
      host: 'docker-01',
      container: null,
      project: 'shop',
      service: 'rabbitmq',
    });
    expect(
      applicationPlace({ kind: 'container', host: 'docker-01', container: 'mq', port: 5672 }),
    ).toMatchObject({ runtime: 'docker', container: 'mq', service: null });
    expect(
      applicationPlace({
        kind: 'native',
        host: 'srv-1',
        source: 'service',
        workload: 'rabbitmq-server.service',
      }),
    ).toEqual({ runtime: 'host', host: 'srv-1', unit: 'rabbitmq-server.service' });
    expect(
      applicationPlace({ kind: 'native', host: 'srv-1', source: 'process', workload: 'beam.smp' }),
    ).toEqual({ runtime: 'host', host: 'srv-1', unit: null });
    expect(applicationPlace({ kind: 'address', address: '10.0.0.5:5672' })).toBeNull();
    expect(applicationPlace({})).toBeNull();
  });
});

describe('onePublisher', () => {
  const MB = 1024 * 1024;
  const flow = (workload: string, dir: string, bytes: number) => ({
    labels: { namespace: 'shop', workload_kind: 'Deployment', workload, dir },
    bytes,
  });
  const pub = [flow('pub', 'sent', 9 * MB), flow('pub', 'received', MB)];
  const sub = [flow('worker', 'sent', MB), flow('worker', 'received', 9 * MB)];

  it('is the only client that sends far more than it receives', () => {
    expect(onePublisher([...pub, ...sub])).toEqual({
      kind: 'workload',
      ref: 'shop/Deployment/pub',
      name: 'shop/pub',
    });
    expect(
      onePublisher([
        { labels: { host: 'docker-01', container: 'pub-1', dir: 'sent' }, bytes: 9 * MB },
      ]),
    ).toEqual({ kind: 'container', ref: 'docker-01/pub-1', name: 'pub-1' });
  });

  it('is nobody with two of them, or none: RabbitMQ does not say who fills a queue', () => {
    expect(onePublisher([...pub, flow('other', 'sent', 9 * MB)])).toBeNull();
    expect(onePublisher(sub)).toBeNull();
    expect(onePublisher([])).toBeNull();
  });
});
