// SPDX-License-Identifier: AGPL-3.0-only
// Uptime monitors from the seed file (ADR-290): how the read-only live demo gets its monitors.
// Agent checks only, each added once its cluster's (or server's) collector reports, under the
// API's rules, matched by name and never overwritten; a target the API refuses is refused.
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { loadSeedFile } from '../src/modules/seed/seed.js';
import { applySeedUptime, type SeedUptime } from '../src/modules/seed/uptime.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';

const SEED: SeedUptime = {
  monitors: [
    {
      name: 'Storefront',
      kind: 'http',
      target: 'http://frontend.shop.svc.cluster.local:9898/',
      clusterKind: 'kubernetes',
      servedBy: {
        kind: 'workload',
        namespace: 'shop',
        workloadKind: 'Deployment',
        name: 'frontend',
      },
    },
    {
      name: 'Shop database',
      kind: 'tcp',
      target: 'postgres.shop.svc.cluster.local:5432',
      intervalS: 300,
      clusterKind: 'kubernetes',
    },
    {
      name: 'Storefront cache',
      kind: 'tcp',
      target: '127.0.0.1:6379',
      clusterKind: 'docker',
      host: 'demo-docker-host',
      servedBy: { kind: 'container', host: 'demo-docker-host', name: 'storefront-cache-1' },
    },
  ],
};
const log = { info: () => {}, warn: () => {} };

describe('seeded Uptime monitors', () => {
  let ctx: TestContext;
  let cookie: string;
  beforeEach(async () => {
    ctx = await createTestContext();
    cookie = await setupAdmin(ctx.app);
  });
  afterEach(() => closeTestContext(ctx));

  const api = (method: string, url: string, payload?: object) =>
    ctx.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      cookies: { wl_session: cookie },
      ...(payload ? { payload } : {}),
    });
  const collector = async (clusterId: string, host: string) => {
    const org = await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow();
    await ctx.db
      .insertInto('integration_collectors')
      .values({
        id: newId(),
        org_id: org.id,
        cluster_id: clusterId,
        host,
        mode: host ? 'docker' : 'kubernetes',
        version: '1.15.0',
        last_seen_at: new Date(),
      })
      .execute();
  };
  const monitors = () =>
    ctx.db
      .selectFrom('uptime_monitors')
      .select([
        'name',
        'kind',
        'target',
        'host',
        'interval_s',
        'checker',
        'checker_cluster_id',
        'checker_host',
        'served_by',
      ])
      .orderBy('name')
      .execute();

  it('adds each monitor once its collector reports, from the agent, and never again', async () => {
    const notified: string[] = [];
    const apply = () => applySeedUptime(ctx.db, SEED, (id) => notified.push(id), log);
    // No cluster yet: all wait.
    expect(await apply()).toEqual({
      created: [],
      pending: ['Storefront', 'Shop database', 'Storefront cache'],
      failed: [],
    });
    const k8s = (await api('POST', '/clusters', { name: 'kind-demo', kind: 'kubernetes' })).json()
      .cluster.id as string;
    const fleet = (await api('POST', '/clusters', { name: 'demo-docker', kind: 'server' })).json()
      .cluster.id as string;
    // A cluster with no collector yet: still waiting (an agent check needs one, as in the API).
    expect((await apply()).pending).toHaveLength(3);
    await collector(k8s, '');
    expect(await apply()).toEqual({
      created: ['Storefront', 'Shop database'],
      pending: ['Storefront cache'],
      failed: [],
    });
    expect(notified).toEqual([k8s]);
    await collector(fleet, 'demo-docker-host');
    expect((await apply()).created).toEqual(['Storefront cache']);
    expect(await monitors()).toEqual([
      {
        name: 'Shop database',
        kind: 'tcp',
        target: 'postgres.shop.svc.cluster.local:5432',
        host: 'postgres.shop.svc.cluster.local',
        interval_s: 300,
        checker: 'agent',
        checker_cluster_id: k8s,
        checker_host: '',
        served_by: null,
      },
      {
        name: 'Storefront',
        kind: 'http',
        target: 'http://frontend.shop.svc.cluster.local:9898/',
        host: 'frontend.shop.svc.cluster.local',
        interval_s: 60,
        checker: 'agent',
        checker_cluster_id: k8s,
        checker_host: '',
        served_by: {
          kind: 'workload',
          clusterId: k8s,
          namespace: 'shop',
          workloadKind: 'Deployment',
          name: 'frontend',
        },
      },
      {
        name: 'Storefront cache',
        kind: 'tcp',
        target: '127.0.0.1:6379',
        host: '127.0.0.1',
        interval_s: 60,
        checker: 'agent',
        checker_cluster_id: fleet,
        checker_host: 'demo-docker-host',
        served_by: {
          kind: 'container',
          clusterId: fleet,
          host: 'demo-docker-host',
          name: 'storefront-cache-1',
        },
      },
    ]);
    // Again: nothing added, nothing changed, nothing waiting.
    expect(await apply()).toEqual({ created: [], pending: [], failed: [] });
    expect(await monitors()).toHaveLength(3);
  });

  it('leaves a monitor of the same name as it is, and refuses a target the API refuses', async () => {
    const k8s = (await api('POST', '/clusters', { name: 'kind-demo', kind: 'kubernetes' })).json()
      .cluster.id as string;
    await collector(k8s, '');
    const r = await applySeedUptime(
      ctx.db,
      {
        monitors: [
          { name: 'Bad', kind: 'http', target: 'ftp://example.com/', clusterKind: 'kubernetes' },
          {
            name: 'No word',
            kind: 'keyword',
            target: 'https://a.example/',
            clusterKind: 'kubernetes',
          },
          SEED.monitors[0]!,
        ],
      },
      () => {},
      log,
    );
    expect(r.created).toEqual(['Storefront']);
    expect(r.failed.map((f) => f.name)).toEqual(['Bad', 'No word']);
    await ctx.db
      .updateTable('uptime_monitors')
      .set({ target: 'http://frontend.shop.svc.cluster.local:9898/healthz' })
      .execute();
    expect((await applySeedUptime(ctx.db, SEED, () => {}, log)).created).toEqual(['Shop database']);
    expect((await monitors()).find((m) => m.name === 'Storefront')?.target).toBe(
      'http://frontend.shop.svc.cluster.local:9898/healthz',
    );
  });

  it('is a section the seed file accepts, and refuses one it does not know', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wl-seed-uptime-'));
    const ok = join(dir, 'ok.json');
    await writeFile(ok, JSON.stringify({ uptime: SEED }));
    expect(await loadSeedFile(ok)).toEqual({ uptime: SEED });
    const bad = join(dir, 'bad.json');
    await writeFile(
      bad,
      JSON.stringify({ uptime: { monitors: [{ ...SEED.monitors[0], checker: 'cloud' }] } }),
    );
    await expect(loadSeedFile(bad)).rejects.toThrow();
  });
});
