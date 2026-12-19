// SPDX-License-Identifier: AGPL-3.0-only
// Problems, not alerts (1.9.0): the same rule in one cluster or fleet is one problem, groups
// with the same likely cause are joined, and a row of tiles shows the ones with a problem, then
// 6 healthy ones. Pure: no database.
import { describe, expect, it } from 'vitest';
import {
  alertSubject,
  groupByRule,
  joinByCause,
  rowOf,
  stepSubject,
  tileRow,
  unitsOf,
  type Alert,
  type Explained,
} from '../src/modules/all-clusters/problems.js';
import type { Problem } from '../src/modules/overview/problems.js';
import type { ClusterRef, Subject } from '../src/modules/all-clusters/service.js';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const K8S: ClusterRef = { id: 'c-k8s', name: 'prod', kind: 'kubernetes' };
const SRV: ClusterRef = { id: 'c-srv', name: 'db-servers', kind: 'server' };
const ctx = {
  integrations: new Map([
    ['i-pg', { id: 'i-pg', name: 'orders-db', type: 'postgres', cluster_id: 'c-srv' }],
    ['i-ngx', { id: 'i-ngx', name: 'edge-nginx', type: 'nginx', cluster_id: 'c-srv' }],
  ]),
};

let n = 0;
function alert(over: Partial<Alert> & { labels: Record<string, string> }, minAgo = 10): Alert {
  const at = new Date(NOW - minAgo * 60_000);
  return {
    id: `a${++n}`,
    clusterId: K8S.id,
    ruleId: 'r-default',
    ruleKey: null,
    ruleName: 'rule',
    severity: 'warning',
    silenced: false,
    details: {},
    startedAt: at,
    firedAt: at,
    ...over,
  };
}
const item = (a: Alert, title: string): Problem => ({
  id: `alert:${a.id}`,
  source: 'alert',
  severity: a.severity === 'critical' ? 'critical' : 'warning',
  type: 'other',
  title,
  why: null,
  since: (a.firedAt ?? a.startedAt).toISOString(),
  alertId: a.id,
  object: null,
  related: 0,
  ruleKey: a.ruleKey,
});

describe('grouping', () => {
  it('the same rule on the same cluster is one problem: two OOM-killed workloads', () => {
    const a = alert(
      { ruleKey: 'k8s.container.oomkilled', labels: { namespace: 'shop', workload: 'api' } },
      30,
    );
    const b = alert(
      {
        ruleKey: 'k8s.container.oomkilled',
        labels: { namespace: 'shop', workload: 'worker' },
        severity: 'critical',
      },
      5,
    );
    const c = alert(
      { ruleKey: 'k8s.pod.crashloop', labels: { namespace: 'shop', workload: 'web' } },
      3,
    );
    const units = unitsOf(
      K8S,
      [item(a, 'api OOM'), item(b, 'worker OOM'), item(c, 'web crash')],
      [a, b, c],
    );
    const groups = groupByRule(units);
    expect(groups.map((g) => g.units.length)).toEqual([2, 1]);
    const row = rowOf(groups[0]!, ctx);
    expect(row.alerts.map((x) => x.id)).toEqual([b.id, a.id]); // critical first
    expect(row.severity).toBe('critical');
    expect(row.since).toBe(b.firedAt!.toISOString()); // the newest member
    expect(row.title).toBe('worker OOM'); // the worst member names it
    expect(row.places).toHaveLength(1);
    expect(row.where.map((w) => w.name)).toEqual(['worker', 'api']); // the head's first
  });

  it('never across clusters, and silenced alerts and object findings are left out', () => {
    const a = alert({ ruleKey: 'server.unit.failed', labels: { node: 'h1', unit: 'x.service' } });
    const b = alert({
      clusterId: SRV.id,
      ruleKey: 'server.unit.failed',
      labels: { node: 'h2', unit: 'x.service' },
    });
    const s = alert({ ruleKey: 'server.unit.failed', labels: { unit: 'y' }, silenced: true });
    const object: Problem = { ...item(a, 'obj'), id: 'object:x', source: 'object', alertId: null };
    const units = [
      ...unitsOf(K8S, [item(a, 'a'), item(s, 's'), object], [a, s]),
      ...unitsOf(SRV, [item(b, 'b')], [b]),
    ];
    expect(groupByRule(units)).toHaveLength(2);
  });

  it('two PostgreSQL alerts with one likely cause are one problem with 2 alerts', () => {
    const conns = alert(
      {
        clusterId: SRV.id,
        ruleId: 'r-pg-conns',
        labels: { service: 'i-pg', service_name: 'orders-db' },
        severity: 'critical',
      },
      8,
    );
    const slow = alert(
      {
        clusterId: SRV.id,
        ruleId: 'r-pg-slow',
        labels: { service: 'i-pg', service_name: 'orders-db' },
      },
      4,
    );
    const groups = groupByRule(
      unitsOf(SRV, [item(conns, 'connections'), item(slow, 'slow queries')], [conns, slow]),
    );
    // One application, one "Right now" sentence: one problem, whatever the rules (1.9.0).
    expect(groups).toHaveLength(1);
    expect(groups[0]!.units).toHaveLength(2);
    const cause: Explained = {
      state: 'likely',
      possible: [],
      likely: {
        rule: 'app-saturated',
        code: 'pg_connections_full',
        facts: {},
        since: null,
        headline: { code: 'x', facts: {} } as never,
        subject: 'application:i-pg',
      },
      headline: { code: 'x', facts: {} },
      about: { kind: 'application', ref: 'i-pg', name: 'orders-db', platform: 'server' },
      checked: 4,
      steps: [
        {
          kind: 'application',
          ref: 'i-pg',
          name: 'orders-db',
          platform: 'server',
          type: 'postgres',
        } as never,
        { kind: 'host', ref: 'pg-02', name: 'pg-02', platform: 'server' } as never,
      ],
    };
    groups[0]!.cause = cause;
    const joined = joinByCause(groups);
    expect(joined).toHaveLength(1);
    const row = rowOf(joined[0]!, ctx);
    expect(row.alerts).toHaveLength(2);
    expect(row.title).toBe('connections');
    expect(row.likelyCause?.code).toBe('pg_connections_full');
    expect(row.subject).toMatchObject({
      kind: 'application',
      id: 'i-pg',
      type: 'postgres',
      name: 'orders-db',
    });
    expect(row.where.map((w) => `${w.kind}:${w.name}`)).toEqual([
      'application:orders-db',
      'server:pg-02',
    ]);
    // Two groups with the same likely cause join; a different cause stays apart.
    const [u1, u2] = groups[0]!.units;
    expect(
      joinByCause([
        { units: [u1!], cause },
        { units: [u2!], cause },
      ]),
    ).toHaveLength(1);
    expect(
      joinByCause([
        { units: [u1!], cause },
        {
          units: [u2!],
          cause: {
            ...cause,
            likely: {
              ...cause.likely!,
              code: 'other',
              headline: { code: 'y', facts: {} } as never,
            },
          },
        },
      ]),
    ).toHaveLength(2);
    // Another cause with the same sentence (a unit crash-looping and failed): one problem.
    expect(
      joinByCause([
        { units: [u1!], cause },
        { units: [u2!], cause: { ...cause, likely: { ...cause.likely!, rule: 'unit-failed' } } },
      ]),
    ).toHaveLength(1);
  });
});

describe('subjects from labels', () => {
  it("names each kind's thing", () => {
    const s = (
      cluster: ClusterRef,
      labels: Record<string, string>,
      ruleKey: string | null = null,
      details = {},
    ) => alertSubject(alert({ labels, ruleKey, details }), cluster, ctx);
    expect(
      s(K8S, { namespace: 'shop', workload: 'api', workload_kind: 'Deployment' }),
    ).toMatchObject({
      kind: 'workload',
      namespace: 'shop',
      type: 'Deployment',
    });
    expect(s(K8S, { node: 'n1' })).toMatchObject({ kind: 'node', name: 'n1' });
    // A fleet's workload as a server cause's step: the unit on its server.
    expect(
      stepSubject(
        {
          kind: 'host',
          ref: 'web-01',
          name: 'invoices.service',
          platform: 'server',
          host: 'web-01',
        },
        SRV,
        ctx,
      ),
    ).toMatchObject({ kind: 'unit', name: 'invoices.service', namespace: 'web-01' });
    // A network device (Pro's access points, the demo's overlapping Wi-Fi).
    expect(s(K8S, { device: 'ap-warehouse', device_id: 'd1', other: 'ap-office' })).toMatchObject({
      kind: 'device',
      name: 'ap-warehouse',
      id: 'd1',
    });
    expect(s(SRV, { node: 'h1', unit: 'a.service' })).toMatchObject({
      kind: 'unit',
      name: 'a.service',
    });
    expect(s(SRV, { node: 'h1', group: 'php-fpm' })).toMatchObject({ kind: 'group' });
    expect(s(SRV, { node: 'h1', container: 'shop-web-1', compose_service: 'web' })).toMatchObject({
      kind: 'container',
      name: 'web',
    });
    expect(s(SRV, { node: 'h1' })).toMatchObject({ kind: 'server', name: 'h1' });
    // A connection alert names its source as the flows do (1.17.0): the service or the
    // process group on its server, not the server.
    const conn = { node: 'h1', dst_kind: 'workload', dst_workload: 'orders.service' };
    expect(
      s(
        SRV,
        { ...conn, workload_kind: 'Service', workload: 'load.service' },
        'network.connections.failed',
      ),
    ).toMatchObject({ kind: 'unit', name: 'load.service', namespace: 'h1' });
    expect(
      s(
        SRV,
        { ...conn, workload_kind: 'ProcessGroup', workload: 'load.js' },
        'network.connections.failed',
      ),
    ).toMatchObject({ kind: 'group', name: 'load.js', namespace: 'h1' });
    expect(s(SRV, { service: 'i-ngx' })).toMatchObject({ kind: 'application', type: 'nginx' });
    expect(s(SRV, { node: 'h1', job: 'backup' }, 'job.failed', { jobId: 'j1' })).toMatchObject({
      kind: 'job',
      id: 'j1',
    });
    expect(
      s(SRV, { node: 'h1', certificate: 'shop.example' }, 'cert.expiring', { certId: 'c1' }),
    ).toMatchObject({
      kind: 'certificate',
      id: 'c1',
    });
  });
});

describe('a row of tiles', () => {
  it('60 workloads: the ones with a problem, then 6 healthy by name; the rest counted', () => {
    const w = (i: number): Subject => ({
      kind: 'workload',
      name: `w${String(i).padStart(2, '0')}`,
      namespace: 'shop',
      id: null,
      type: 'Deployment',
      cluster: K8S,
    });
    const inventory = Array.from({ length: 60 }, (_, i) => w(i));
    const bad = alert({
      ruleKey: 'k8s.pod.crashloop',
      labels: { namespace: 'shop', workload: 'w42' },
      severity: 'critical',
    });
    const warn = alert({
      ruleKey: 'k8s.container.oomkilled',
      labels: { namespace: 'shop', workload: 'w07' },
    });
    const rows = groupByRule(
      unitsOf(K8S, [item(bad, 'w42 crash'), item(warn, 'w07 oom')], [bad, warn]),
    ).map((g) => rowOf(g, ctx));
    const hits = new Map(
      rows.map((r, i) => [
        `c-k8s:workload:shop/${i ? 'w07' : 'w42'}`,
        { subject: w(i ? 7 : 42), row: r },
      ]),
    );
    const row = tileRow(inventory, hits, (s) => s.kind === 'workload');
    expect(row.total).toBe(60);
    expect(row.items.map((t) => `${t.subject.name}:${t.status}`)).toEqual([
      'w42:critical',
      'w07:warning',
      'w00:healthy',
      'w01:healthy',
      'w02:healthy',
      'w03:healthy',
      'w04:healthy',
      'w05:healthy',
    ]);
    expect(row.items[0]).toMatchObject({ problem: 'w42 crash', problemId: rows[0]!.id });
    expect(row.healthyMore).toBe(60 - 2 - 6);
  });
});
