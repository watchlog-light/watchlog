// SPDX-License-Identifier: AGPL-3.0-only
// Where a problem's cause starts on Vitals' map (1.14.0): the last step of the probable cause's
// chain, as the thing the map draws for it, and nothing when the map has nothing to point at.
import type { OverviewProblem } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import type { Subject } from '@/lib/all-clusters-board';
import { causeStart, isStart, startSubject } from '@/lib/vitals-cause';

type Step = NonNullable<OverviewProblem['causeChain']>[number];
type Obj = Step['object'] & { workload?: string };

const step = (object: Obj, code = 'some_code'): Step =>
  ({ object, source: 'kubernetes', code, facts: {}, at: null, since: null, next: null }) as Step;
const likely = (...objects: Obj[]) => ({
  causeState: 'likely' as const,
  likelyCause: { rule: 'r', code: 'c', facts: {}, since: null } as OverviewProblem['likelyCause'],
  causeChain: objects.map((o) => step(o)),
});
const k8s = { platform: 'kubernetes' as const };
const srv = { platform: 'server' as const };
const CLUSTER = { id: 'c1', name: 'prod', kind: 'kubernetes' as const };
const subject = (s: Partial<Subject>): Subject => ({
  kind: 'workload',
  name: '',
  namespace: null,
  id: null,
  type: null,
  cluster: CLUSTER,
  ...s,
});

describe("where a problem's cause starts, on the map", () => {
  it('is the last step of the chain, a change as the workload it changed', () => {
    const p = likely(
      { kind: 'edge', ref: 'w:a>w:b:80', name: 'a → b', ...k8s },
      { kind: 'workload', ref: 'causes-e2e/Deployment/api', name: 'causes-e2e/api', ...k8s },
      { kind: 'change', ref: 'Deployment/causes-e2e/api', name: 'api', ...k8s },
    );
    expect(causeStart(p)).toMatchObject({
      row: 'workloads',
      kinds: ['workload'],
      name: 'api',
      namespace: 'causes-e2e',
      type: 'Deployment',
    });
    expect(causeStart(p)!.step.object.kind).toBe('change');
  });

  it('names each kind of object as the map does', () => {
    const at = (o: Obj) => {
      const s = causeStart(likely(o));
      return (
        s && { row: s.row, kind: s.kinds.join('|'), name: s.name, namespace: s.namespace, id: s.id }
      );
    };
    // A pod: its workload, when the answer names it.
    expect(
      at({ kind: 'pod', ref: 'shop/api-7d9-x2', name: 'api-7d9-x2', workload: 'api', ...k8s }),
    ).toEqual({ row: 'workloads', kind: 'workload', name: 'api', namespace: 'shop', id: null });
    expect(at({ kind: 'pod', ref: 'shop/api-7d9-x2', name: 'api-7d9-x2', ...k8s })).toBeNull();
    expect(
      at({ kind: 'workload', ref: 'shop/StatefulSet/db', name: 'shop/db', ...k8s }),
    ).toMatchObject({ kind: 'workload', name: 'db', namespace: 'shop' });
    expect(at({ kind: 'application', ref: 'app-1', name: 'shop/postgres', ...k8s })).toEqual({
      row: 'applications',
      kind: 'application',
      name: 'shop/postgres',
      namespace: null,
      id: 'app-1',
    });
    expect(at({ kind: 'node', ref: 'node-a', name: 'node-a', ...k8s })).toMatchObject({
      row: 'hosts',
      kind: 'node',
      name: 'node-a',
    });
    // A server by its name; a server's step naming one of its services: that service, whose
    // kind the step doesn't say, so never a mark of its own.
    expect(at({ kind: 'host', ref: 'web-01', name: 'web-01', ...srv })).toMatchObject({
      row: 'hosts',
      kind: 'server',
      name: 'web-01',
    });
    expect(
      at({ kind: 'host', ref: 'web-01', name: 'invoices.service', host: 'web-01', ...srv }),
    ).toMatchObject({
      row: 'workloads',
      kind: 'unit|group|container',
      name: 'invoices.service',
      namespace: 'web-01',
    });
    expect(
      causeStart(likely({ kind: 'host', ref: 'web-01', name: 'api', host: 'web-01', ...srv }))!
        .markable,
    ).toBe(false);
    // A CronJob: its job, named ns/name as the jobs are.
    expect(
      at({ kind: 'workload', ref: 'shop/CronJob/analytics', name: 'shop/analytics', ...k8s }),
    ).toEqual({
      row: 'jobs',
      kind: 'job',
      name: 'shop/analytics',
      namespace: null,
      id: null,
    });
    expect(
      at({ kind: 'change', ref: 'CronJob/shop/analytics', name: 'analytics', ...k8s }),
    ).toMatchObject({
      row: 'jobs',
      kind: 'job',
      name: 'shop/analytics',
    });
    expect(at({ kind: 'container', ref: 'web-01/shop-api-1', name: 'shop-api-1', ...srv })).toEqual(
      { row: 'workloads', kind: 'container', name: 'shop-api-1', namespace: 'web-01', id: null },
    );
    // Changes on servers: the service, process group or container they changed.
    const change = (ref: string) => at({ kind: 'change', ref, name: 'x', ...srv });
    expect(change('Service/web-01/invoices.service')).toMatchObject({
      kind: 'unit',
      name: 'invoices.service',
      namespace: 'web-01',
    });
    expect(change('ProcessGroup/web-01/node')).toMatchObject({ kind: 'group', name: 'node' });
    expect(change('Container/web-01/shop-api-1')).toMatchObject({ kind: 'container' });
    // What the map has no circle for: nothing.
    expect(change('Node/node-a')).toBeNull();
    expect(at({ kind: 'edge', ref: 'w:a>w:b:80', name: 'a → b', ...k8s })).toBeNull();
    expect(at({ kind: 'alert', ref: 'a1', name: 'High CPU', ...k8s })).toBeNull();
    expect(at({ kind: 'cluster', ref: 'c1', name: 'prod', ...k8s })).toBeNull();
    expect(at({ kind: 'compose_service', ref: 'shop/api', name: 'shop/api', ...srv })).toBeNull();
  });

  it('only for a likely cause: a possible one or none draws no line', () => {
    const p = likely({ kind: 'node', ref: 'node-a', name: 'node-a', ...k8s });
    expect(causeStart({ ...p, causeState: 'possible' })).toBeNull();
    expect(causeStart({ ...p, causeState: 'none', likelyCause: undefined })).toBeNull();
    expect(causeStart({ ...p, causeChain: [] })).toBeNull();
  });

  it("knows the map's subject that is where it starts, and links to it", () => {
    const s = causeStart(
      likely({ kind: 'change', ref: 'Deployment/shop/api', name: 'api', ...k8s }),
    )!;
    expect(isStart(subject({ name: 'api', namespace: 'shop' }), s)).toBe(true);
    expect(isStart(subject({ name: 'api', namespace: 'other' }), s)).toBe(false);
    expect(isStart(subject({ kind: 'unit', name: 'api', namespace: 'shop' }), s)).toBe(false);
    const app = causeStart(
      likely({ kind: 'application', ref: 'app-1', name: 'shop/postgres', ...k8s }),
    )!;
    expect(isStart(subject({ kind: 'application', name: 'shop/postgres', id: 'app-1' }), app)).toBe(
      true,
    );
    expect(isStart(subject({ kind: 'application', name: 'shop/postgres', id: 'app-2' }), app)).toBe(
      false,
    );
    // A job by its name, with or without its namespace.
    const job = causeStart(
      likely({ kind: 'workload', ref: 'shop/CronJob/analytics', name: 'shop/analytics', ...k8s }),
    )!;
    expect(isStart(subject({ kind: 'job', name: 'shop/analytics' }), job)).toBe(true);
    expect(isStart(subject({ kind: 'job', name: 'shop/analytics', namespace: 'shop' }), job)).toBe(
      true,
    );
    // A service named by a server's step: whichever kind the map has it as.
    const svc = causeStart(
      likely({ kind: 'host', ref: 'web-01', name: 'api', host: 'web-01', ...srv }),
    )!;
    expect(isStart(subject({ kind: 'group', name: 'api', namespace: 'web-01' }), svc)).toBe(true);
    expect(isStart(subject({ kind: 'unit', name: 'api', namespace: 'web-02' }), svc)).toBe(false);
    expect(startSubject(s, CLUSTER)).toEqual({
      kind: 'workload',
      name: 'api',
      namespace: 'shop',
      id: null,
      type: 'Deployment',
      cluster: CLUSTER,
    });
  });
});
