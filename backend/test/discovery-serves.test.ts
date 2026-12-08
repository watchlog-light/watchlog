// SPDX-License-Identifier: AGPL-3.0-only
// Discovery offers a database only once it shows it serves (1.11.2, ADR-275). The reviewer's
// cluster offered the demo's stock-sync, a psql client on the postgres image, as a PostgreSQL:
// its one session was opened before the agent started and stayed idle, so the eBPF client
// check had nothing to go on. Now a pod with a client image needs a port it declares, a
// Service in front of it, or a connection that reached it; a container on a Server fleet the
// same where the cluster has flows (without eBPF, Compose databases are offered as before).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { authorisedScope, VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  closeTestContext,
  createTestContext,
  setupAdmin,
  TEST_VM_URL,
  type TestContext,
} from './helpers.js';
import { encode, type TestSeries } from './support/remote-write.js';

const RUN = `discovery-serves-${Date.now()}`;
const MIN = 60_000;
const vm = new VictoriaQueryClient(TEST_VM_URL);

let ctx: TestContext;
let cookie: string;
beforeEach(async () => {
  ctx = await createTestContext();
  cookie = await setupAdmin(ctx.app);
});
afterEach(() => closeTestContext(ctx));
afterAll(async () => {
  await fetch(
    `${TEST_VM_URL}/api/v1/admin/tsdb/delete_series?match[]=${encodeURIComponent(`{run="${RUN}"}`)}`,
    { method: 'POST' },
  );
});

const api = (method: string, url: string) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    cookies: { wl_session: cookie },
  });

async function addCluster(name: string, kind: 'kubernetes' | 'server') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clusters',
    cookies: { wl_session: cookie },
    payload: { name, kind },
  });
  expect(res.statusCode).toBe(201);
  return res.json().cluster.id as string;
}

async function object(
  clusterId: string,
  kind: 'Pod' | 'Service' | 'DockerContainer',
  namespace: string,
  name: string,
  spec: object,
  status: object,
  node = 'node-1',
) {
  await ctx.db
    .insertInto('objects')
    .values({
      id: newId(),
      cluster_id: clusterId,
      source: kind === 'DockerContainer' ? 'docker' : 'kubernetes',
      kind,
      namespace,
      name,
      uid: newId(),
      node,
      spec_summary: JSON.stringify(spec),
      status_summary: JSON.stringify(status),
    })
    .execute();
}

const pod = (
  clusterId: string,
  ns: string,
  workload: [string, string],
  image: string,
  opts: { ports?: number[]; labels?: Record<string, string> } = {},
) =>
  object(
    clusterId,
    'Pod',
    ns,
    `${workload[1]}-0`,
    {
      workload: { kind: workload[0], name: workload[1] },
      labels: opts.labels ?? {},
      containers: [
        { name: 'c0', image, ports: (opts.ports ?? []).map((port) => ({ port, protocol: 'TCP' })) },
      ],
    },
    { phase: 'Running' },
  );

const service = (
  clusterId: string,
  ns: string,
  name: string,
  selector: Record<string, string>,
  ports: number[],
) =>
  object(
    clusterId,
    'Service',
    ns,
    name,
    {
      type: 'ClusterIP',
      headless: ports.length === 0,
      ports: ports.map((port) => ({ port, protocol: 'TCP' })),
      selector,
    },
    { workloads: [], ready_endpoints: 1 },
    '',
  );

const container = (
  clusterId: string,
  name: string,
  image: string,
  opts: { project?: string; service?: string; published?: number[] } = {},
) =>
  object(
    clusterId,
    'DockerContainer',
    opts.project ?? '',
    name,
    {
      image,
      compose_service: opts.service,
      exposed: [5432, 6379].filter((p) => image.includes(p === 5432 ? 'postgres' : 'redis')),
      ports: (opts.published ?? []).map((p) => ({ private_port: p, public_port: p })),
    },
    { state: 'running' },
    'srv-1',
  );

/** A flow counter that grew over the last 20 minutes, with the given labels. */
async function flow(clusterId: string, name: string, labels: Record<string, string>) {
  const now = Math.floor(Date.now() / 15_000) * 15_000;
  const series: TestSeries[] = [];
  for (let t = now - 20 * MIN, i = 0; t <= now; t += 15_000, i++) {
    series.push({ labels: { __name__: name, run: RUN, ...labels }, value: i * 3, timestampMs: t });
  }
  await vm.write(authorisedScope(clusterId), encode(series));
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
}

const names = async (clusterId: string) =>
  (
    (await api('GET', `/applications/discovered?cluster=${clusterId}`)).json().discovered as {
      name: string;
    }[]
  )
    .map((d) => d.name)
    .sort();

describe('discovery offers a database once it shows it serves', () => {
  it('Kubernetes: a client pod is left out; a declared port, a Service or a connection keeps one', async () => {
    const k8s = await addCluster('review-k8s', 'kubernetes');
    // stock-sync: the postgres image, no port, no Service, nothing seen yet.
    await pod(k8s, 'shop', ['Deployment', 'stock-sync'], 'postgres:16-alpine');
    // A PostgreSQL with no declared port, behind its Service on 5432.
    await pod(k8s, 'shop', ['StatefulSet', 'postgres'], 'postgres:16-alpine', {
      labels: { app: 'postgres' },
    });
    await service(k8s, 'shop', 'postgres', { app: 'postgres' }, [5432]);
    // A MongoDB StatefulSet behind its headless Service, which names the pods and no port.
    await pod(k8s, 'shop', ['StatefulSet', 'mongodb'], 'mongo:8.0', { labels: { app: 'mongodb' } });
    await service(k8s, 'shop', 'mongodb', { app: 'mongodb' }, []);
    // A MariaDB that declares its port.
    await pod(k8s, 'shop', ['StatefulSet', 'mariadb'], 'mariadb:11.4', { ports: [3306] });
    // A Redis reached on 6379 (a connection established to it), no port, no Service.
    await pod(k8s, 'shop', ['Deployment', 'cache'], 'redis:7.4-alpine');
    await flow(k8s, 'watchlog_flow_connect_latency_seconds_count', {
      namespace: 'shop',
      workload_kind: 'Deployment',
      workload: 'orders',
      dst_kind: 'workload',
      dst_namespace: 'shop',
      dst_workload_kind: 'Deployment',
      dst_workload: 'cache',
      dst_port: '6379',
    });
    // A Service on another port is not one in front of the database: a migration job's pod
    // on the postgres image that some Service selects for its metrics.
    await pod(k8s, 'shop', ['Deployment', 'migrate'], 'postgres:16-alpine', {
      labels: { 'app.kubernetes.io/part-of': 'shop' },
    });
    await service(k8s, 'shop', 'shop-metrics', { 'app.kubernetes.io/part-of': 'shop' }, [9187]);
    // Not a client image: nginx is offered by its image as before.
    await pod(k8s, 'web', ['Deployment', 'nginx'], 'nginx:1.27');

    expect(await names(k8s)).toEqual([
      'shop/cache',
      'shop/mariadb',
      'shop/mongodb',
      'shop/postgres',
      'web/nginx',
    ]);
  });

  it('Server fleet: without flows, as before; with flows, a container nothing reached is left out', async () => {
    const quiet = await addCluster('no-ebpf', 'server');
    await container(quiet, 'tools-psql-1', 'postgres:16', { project: 'tools', service: 'psql' });
    await container(quiet, 'shop-db-1', 'postgres:16', { project: 'shop', service: 'db' });
    expect(await names(quiet)).toEqual(['shop/db', 'tools/psql']);

    const busy = await addCluster('with-ebpf', 'server');
    await container(busy, 'tools-psql-1', 'postgres:16', { project: 'tools', service: 'psql' });
    await container(busy, 'shop-db-1', 'postgres:16', { project: 'shop', service: 'db' });
    await container(busy, 'cache-1', 'redis:7.4', { published: [6379] });
    // The shop's app reaches its database; nothing reaches the psql container.
    await flow(busy, 'watchlog_flow_connect_latency_seconds_count', {
      container: 'shop-app-1',
      dst_kind: 'container',
      dst: 'shop-db-1',
      dst_port: '5432',
    });
    expect(await names(busy)).toEqual(['cache-1', 'shop/db']);
  });
});
