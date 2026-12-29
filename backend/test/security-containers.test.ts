// SPDX-License-Identifier: AGPL-3.0-only
// GET /security/containers (SPEC §4.20, ADR-360): what the checks on containers looked at, for the
// picture of the Containers tab. It never says more than the checks do: whatever they find is here
// as a power, and what they don't judge or couldn't see says so.
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import type { LookedAtAll } from '../src/modules/security/powers.js';
import type { TestContext } from './helpers.js';
import { fixture, setup as newCluster } from './security-setup.js';

let ctx: TestContext;
afterEach(async () => {
  await ctx?.app.close();
});
async function setup(kind: 'server' | 'kubernetes') {
  const t = await newCluster(kind);
  ctx = t.ctx;
  const containers = async (cluster?: string) => {
    const { status, body } = await t.page('/security/containers', cluster);
    return { status, body: body as LookedAtAll };
  };
  return { ...t, containers };
}
const POWER: Record<string, string> = {
  container_privileged: 'privileged',
  container_docker_socket: 'socket',
  container_host_disk: 'disk',
  pod_host_network: 'network',
  container_root: 'root',
};
interface Finding {
  code: string;
  facts: {
    node?: string;
    namespace?: string;
    kind?: string;
    name?: string;
    workloads?: { name: string; kind?: string }[];
  };
}
/** Each container or workload a finding is about, with the power it names. */
const named = (findings: Finding[]) =>
  findings.flatMap(({ code, facts: f }) =>
    POWER[code]
      ? (f.workloads ?? [{ name: f.name!, kind: f.kind }]).map(
          (w) => `${f.node ?? `${f.namespace}/${w.kind}`}/${w.name} ${POWER[code]}`,
        )
      : [],
  );
const told = ({ items }: LookedAtAll) =>
  items.flatMap((i) =>
    i.powers.map((p) => `${i.node ?? `${i.namespace}/${i.kind}`}/${i.name} ${p}`),
  );

describe('servers', () => {
  it('holds every power a finding names, and none more', async () => {
    const t = await setup('server');
    for (const name of ['ubuntu', 'debian', 'rocky'] as const) {
      const r = fixture(name);
      await t.beat(r.node, 'docker');
      await t.post(r);
    }
    await t.round();
    const { status, body } = await t.containers();
    expect(status).toBe(200);
    expect(body.machines).toEqual(
      ['lima-wl-sec', 'lima-wl-sec-debian', 'lima-wl-sec-rocky'].map((node) => ({ node })),
    );
    const found = named((await t.page()).body.findings);
    expect(found.length).toBeGreaterThan(5);
    expect(told(body).sort()).toEqual(found.sort());
    // One without a power was looked at too: that is what the picture may paint green.
    const plain = body.items.find((i) => i.powers.length === 0);
    expect(plain).toMatchObject({ node: 'lima-wl-sec' });
  });

  it('says where it could not look, and what it leaves out', async () => {
    const t = await setup('server');
    const r = fixture('ubuntu');
    const containers = [
      { name: 'app', image: 'nginx' },
      { name: 'collector', image: 'grafana/promtail:3', writes: ['/var/log'], root: true },
      {
        name: 'watchlog-agent',
        image: 'ghcr.io/watchlog-light/watchlog-agent:1.36.0',
        socket: 'docker',
      },
    ];
    await t.beat(r.node, 'docker');
    await t.post({ ...r, containers });
    await t.beat('denied-1', 'docker');
    await t.post({ ...r, node: 'denied-1', looked: { containers: 'denied' }, containers: null });
    await t.beat('old-1', 'docker', '1.31.0');
    const { body } = await t.containers();
    expect(body.machines).toEqual([
      { node: 'denied-1', blind: 'denied' },
      { node: 'lima-wl-sec' },
      { node: 'old-1', blind: 'old-agent' },
    ]);
    expect(body.items).toEqual([
      { node: r.node, name: 'app', powers: [] },
      { node: r.node, name: 'collector', powers: ['root'], skipped: 'machine' },
      { node: r.node, name: 'watchlog-agent', powers: [], skipped: 'watchlog' },
    ]);
  });
});

describe('kubernetes', () => {
  const pod = (namespace: string, name: string) => ({
    kind: 'Pod',
    namespace,
    name: `${name}-1`,
    node: 'demo-worker',
    spec: { workload: { kind: 'Deployment', name }, containers: [{ name: 'c', image: 'nginx' }] },
  });
  const node = (name: string, roles: string[]) => ({
    kind: 'Node',
    namespace: '',
    name,
    node: '',
    spec: { roles },
  });

  it('knows each workload, the nodes that hold the cluster, and the cluster’s own', async () => {
    const t = await setup('kubernetes');
    await t.beat('cluster-agent', 'cluster');
    for (const n of ['demo-control-plane', 'demo-worker']) await t.beat(n, 'node');
    await ctx.db
      .insertInto('objects')
      .values(
        [
          node('demo-control-plane', ['control-plane']),
          node('demo-worker', []),
          pod('shop', 'web'),
          pod('ops', 'shipper'),
          pod('kube-system', 'proxy'),
        ].map(({ spec, ...o }) => ({
          ...o,
          id: newId(),
          org_id: t.cluster.org_id,
          cluster_id: t.id,
          source: 'kubernetes',
          uid: newId(),
          spec_summary: JSON.stringify(spec),
        })),
      )
      .execute();
    const report = fixture('kind-cluster');
    await t.post(
      {
        ...report,
        workloads: [
          { namespace: 'ops', kind: 'Deployment', name: 'shipper', privileged: ['c'] },
          { namespace: 'kube-system', kind: 'Deployment', name: 'proxy', privileged: ['c'] },
        ],
      },
      'cluster-agent',
    );
    await t.post(
      {
        ...fixture('kind-worker'),
        roots: [{ namespace: 'shop', kind: 'Deployment', workload: 'web', container: 'c' }],
      },
      'demo-worker',
    );
    await t.round();
    const { body } = await t.containers();
    expect(body.machines).toEqual([
      { node: 'demo-control-plane', blind: 'waiting', controls: true },
      { node: 'demo-worker' },
    ]);
    expect(body.blind).toBeUndefined();
    expect(body.items).toEqual([
      {
        namespace: 'kube-system',
        kind: 'Deployment',
        name: 'proxy',
        powers: [],
        skipped: 'cluster',
      },
      { namespace: 'ops', kind: 'Deployment', name: 'shipper', powers: ['privileged'] },
      { namespace: 'shop', kind: 'Deployment', name: 'web', powers: ['root'] },
    ]);
    const found = named((await t.page()).body.findings);
    expect(told(body).sort()).toEqual(found.sort());
  });

  it('without a cluster agent nobody knows what the pods may do, and it says so', async () => {
    const t = await setup('kubernetes');
    await t.beat('demo-worker', 'node');
    expect((await t.containers()).body).toMatchObject({ blind: 'no-cluster-agent', items: [] });
  });
});

describe('the API', () => {
  it('needs a session, and knows only its own clusters', async () => {
    const t = await setup('server');
    expect((await t.containers(newId())).status).toBe(404);
    const url = `/api/v1/security/containers?cluster=${t.id}`;
    expect((await ctx.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });
});
