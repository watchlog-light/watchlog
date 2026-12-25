// SPDX-License-Identifier: AGPL-3.0-only
// Problems (1.22.0, ADR-317): one alert item of a cluster's Problems list is one problem, one
// rule on one thing (1.9.0 grouped them by rule and joined them by cause); a row of tiles shows
// the ones with a problem, then 6 healthy ones. Pure: no database.
import { describe, expect, it } from 'vitest';
import {
  alertSubject,
  problemsOf,
  rowOf,
  stepSubject,
  tileRow,
  unitsOf,
  type Alert,
  type Explained,
} from '../src/modules/all-clusters/problems.js';
import { scaledToZero } from '../src/modules/kubernetes/views.js';
import { containerAtRest } from '../src/modules/servers/workloads.js';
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
  class: 'broken',
  kind: 'workload',
  about: { name: title, where: null, id: null, type: null },
  rule: { id: a.ruleId, key: a.ruleKey, name: a.ruleName },
  labels: a.labels,
  facts: a.details,
  row: `alert:${a.id}`,
});

describe('one problem per thing', () => {
  it('two workloads OOM-killed under one rule are two problems, each with its own row', () => {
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
    const rows = problemsOf(units).map((g) => rowOf(g, ctx));
    expect(rows.map((r) => r.title)).toEqual(['api OOM', 'worker OOM', 'web crash']);
    // Each row is its own alert's: its id, its time and its thing, never the other's.
    expect(rows[0]!.id).toBe(`c-k8s:alert:${a.id}`);
    expect(rows[0]!.alerts.map((x) => x.id)).toEqual([a.id]);
    expect(rows[0]!.since).toBe(a.firedAt!.toISOString());
    expect(rows[0]!.where.map((w) => w.name)).toEqual(['api']);
    expect(rows[1]!.severity).toBe('critical');
    expect(rows[1]!.where.map((w) => w.name)).toEqual(['worker']);
  });

  it("a pod's health alerts stay one problem, as on Problems (ADR-110)", () => {
    const oom = alert(
      { ruleKey: 'k8s.container.oomkilled', labels: { namespace: 'shop', workload: 'api' } },
      8,
    );
    const crash = alert(
      { ruleKey: 'k8s.pod.crashloop', labels: { namespace: 'shop', workload: 'api' } },
      4,
    );
    // buildProblems lists the pod once (its most specific alert); unitsOf adds the other.
    const groups = problemsOf(unitsOf(K8S, [item(oom, 'api OOM')], [oom, crash]));
    expect(groups).toHaveLength(1);
    expect(
      rowOf(groups[0]!, ctx)
        .alerts.map((x) => x.id)
        .sort(),
    ).toEqual([oom.id, crash.id].sort());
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
    expect(problemsOf(units)).toHaveLength(2);
  });

  it('two services failing under one rule on one server are two problems', () => {
    const orders = alert(
      {
        clusterId: SRV.id,
        ruleKey: 'server.unit.crashloop',
        labels: { node: 'web-01', unit: 'orders.service' },
        severity: 'critical',
      },
      1,
    );
    const invoices = alert(
      {
        clusterId: SRV.id,
        ruleKey: 'server.unit.crashloop',
        labels: { node: 'web-01', unit: 'invoices.service' },
        severity: 'critical',
      },
      9,
    );
    const rows = problemsOf(
      unitsOf(SRV, [item(orders, 'orders'), item(invoices, 'invoices')], [orders, invoices]),
    ).map((g) => rowOf(g, ctx));
    expect(rows.map((r) => r.id)).toEqual([
      `c-srv:alert:${orders.id}`,
      `c-srv:alert:${invoices.id}`,
    ]);
    expect(rows.map((r) => r.subject?.name)).toEqual(['orders.service', 'invoices.service']);
  });

  it("an application's two alerts are two problems, each with its cause and its thing", () => {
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
    const groups = problemsOf(
      unitsOf(SRV, [item(conns, 'connections'), item(slow, 'slow queries')], [conns, slow]),
    );
    // One rule on one thing each (1.9.0 made them one problem, whatever the rules).
    expect(groups).toHaveLength(2);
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
    const row = rowOf(groups[0]!, ctx);
    expect(row.alerts).toHaveLength(1);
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
    expect(rowOf(groups[1]!, ctx)).toMatchObject({ title: 'slow queries' });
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
    const rows = problemsOf(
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

    // At 0 or stopped (ADR-330): named before the healthy ones, never over a problem.
    const idle = new Map([
      ['c-k8s:workload:shop/w50', 'scaled_to_zero' as const],
      ['c-k8s:workload:shop/w42', 'scaled_to_zero' as const],
    ]);
    const rest = tileRow(inventory, hits, (s) => s.kind === 'workload', idle);
    expect(rest.items.slice(0, 4).map((t) => [t.subject.name, t.status, t.idle])).toEqual([
      ['w42', 'critical', undefined],
      ['w07', 'warning', undefined],
      ['w50', 'healthy', 'scaled_to_zero'],
      ['w00', 'healthy', undefined],
    ]);
    expect(rest.total).toBe(60);
  });

  it('what rests: replicas 0; a container that was stopped, finished or never started', () => {
    const w = (kind: string, spec: object | null) => scaledToZero({ kind, spec_summary: spec });
    expect(w('Deployment', { replicas: 0 })).toBe(true);
    expect(w('StatefulSet', { replicas: 0 })).toBe(true);
    expect(w('Deployment', { replicas: 2 })).toBe(false);
    expect(w('Deployment', null)).toBe(false);
    expect(w('DaemonSet', { replicas: 0 })).toBe(false);
    const finished_at = '2026-12-07T11:00:00Z';
    const stop = Date.parse(finished_at) / 1000;
    expect(containerAtRest({ state: 'exited', exit_code: 0, finished_at }, undefined)).toBe(true);
    expect(containerAtRest({ state: 'created' }, undefined)).toBe(true);
    // Exit 137 after a docker stop is how it took the stop; without one it is a failure.
    expect(containerAtRest({ state: 'exited', exit_code: 137, finished_at }, stop)).toBe(true);
    expect(containerAtRest({ state: 'exited', exit_code: 137, finished_at }, undefined)).toBe(
      false,
    );
    expect(containerAtRest({ state: 'exited', exit_code: 0, oom_killed: true }, stop)).toBe(false);
    expect(containerAtRest({ state: 'running' }, undefined)).toBe(false);
    expect(containerAtRest(null, undefined)).toBe(false);
  });
});
