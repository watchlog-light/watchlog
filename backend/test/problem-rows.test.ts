// SPDX-License-Identifier: AGPL-3.0-only
// One row per cause (ADR-286, ADR-334), worked out with the list: alerts with the same recorded
// cause on the same subject, a source's questions, a down monitor and what explains it, the
// applications of one silent collector; and what stands for the row. Pure data, a fixed clock.
import { describe, expect, it } from 'vitest';
import type { CauseSummary } from '../src/modules/causes/likely.js';
import type { ObjectRef } from '../src/modules/causes/types.js';
import { buildProblems, type FiringAlert } from '../src/modules/overview/problems.js';
import { noFindings, type FindingInput } from '../src/modules/overview/findings.js';

const NOW = Date.UTC(2026, 11, 25, 12);
const MIN = 60_000;
let n = 0;
const alert = (over: Partial<FiringAlert>): FiringAlert => ({
  id: `a${++n}`,
  ruleId: `r-${over.ruleKey ?? 'own'}`,
  ruleKey: null,
  ruleName: 'My rule',
  severity: 'warning',
  silenced: false,
  labels: {},
  details: {},
  startedAt: new Date(NOW - 10 * MIN),
  firedAt: new Date(NOW - 10 * MIN),
  ...over,
});
const pod = (name: string, workload: string): ObjectRef => ({
  kind: 'pod',
  ref: `shop/${name}`,
  name,
  platform: 'kubernetes',
  workload,
});
const step = (code: string, object: ObjectRef) =>
  ({ code, facts: {}, object, source: 'kubernetes', at: null, since: null, next: null }) as const;
/** A likely cause: `first` shows it, `root` starts it. */
const likely = (rule: string, first: ObjectRef, root: ObjectRef): CauseSummary => ({
  state: 'likely',
  likely: {
    rule,
    code: rule,
    facts: {},
    since: null,
    headline: { code: rule, facts: {} },
    subject: 'x',
  },
  possible: [],
  headline: { code: rule, facts: {} },
  about: first,
  checked: 3,
  chain: [step('seen', first), step('starts', root)],
});
const build = (
  alerts: FiringAlert[],
  findings: Partial<FindingInput> = {},
  objects: Parameters<typeof buildProblems>[0]['objects'] = [],
  platform: 'kubernetes' | 'server' = 'kubernetes',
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
    findings: { ...noFindings(), ...findings },
  });
const rowsOf = (p: ReturnType<typeof build>) => new Set(p.items.map((i) => i.row)).size;

describe('one row per cause', () => {
  it('joins two alerts whose recorded cause is the same on the same workload', () => {
    const app = {
      kind: 'application',
      ref: 'q',
      name: 'rabbitmq',
      platform: 'kubernetes',
    } as const;
    const cause = (p: string) => likely('oom_limit', app, pod(p, 'payments-worker'));
    const p = build([
      alert({
        ruleKey: null,
        defaultKey: 'rabbitmq_queue_unconsumed',
        recorded: cause('payments-worker-1'),
        startedAt: new Date(NOW - 8 * MIN),
        firedAt: new Date(NOW - 8 * MIN),
      }),
      alert({ ruleKey: 'anomaly.unusual', recorded: cause('payments-worker-2') }),
      alert({
        ruleKey: 'k8s.deployment.unavailable',
        labels: { namespace: 'shop', workload: 'x' },
      }),
    ]);
    expect(p.items).toHaveLength(3);
    expect(p.rows).toBe(2);
    expect(rowsOf(p)).toBe(2);
    // The most urgent class stands for the row: the unread queue, not "unusual".
    const queue = p.items.find((i) => i.rule?.key === 'rabbitmq_queue_unconsumed')!;
    expect(p.items.filter((i) => i.row === queue.id)).toHaveLength(2);
  });

  it('never joins alerts with no clear cause, nor another subject', () => {
    const none: CauseSummary = {
      state: 'none',
      possible: [],
      headline: { code: 'none_found', facts: { n: 4 } },
      about: pod('a', 'a'),
      checked: 4,
    };
    const p = build([
      alert({ recorded: none }),
      alert({ recorded: none }),
      alert({ recorded: likely('oom_limit', pod('a-1', 'a'), pod('a-1', 'a')) }),
      alert({ recorded: likely('oom_limit', pod('b-1', 'b'), pod('b-1', 'b')) }),
    ]);
    expect(p.rows).toBe(4);
  });

  it("makes one question of one source's destinations, counted as nothing wrong", () => {
    const labels = { compose_project: 'cloud', compose_service: 'prober', port: '443' };
    const p = build(
      [
        alert({ ruleKey: 'egress.raw_ip', labels: { ...labels, destination: '8.8.8.0/24' } }),
        alert({ ruleKey: 'egress.raw_ip', labels: { ...labels, destination: '9.9.9.0/24' } }),
        alert({
          ruleKey: 'egress.raw_ip',
          labels: { ...labels, compose_service: 'web', destination: '9.9.9.0/24' },
        }),
      ],
      {},
      [],
      'server',
    );
    expect(p).toMatchObject({ rows: 2, questions: 3, critical: 0, warning: 0, types: [] });
    expect(p.oldestSince).toBeNull();
    expect(p.items[0]).toMatchObject({
      class: 'question',
      kind: 'container',
      about: { name: 'prober', where: 'cloud' },
    });
  });

  it('puts a down monitor and the alert that explains it in one row, the monitor first', () => {
    const unit = alert({
      ruleKey: 'server.unit.failed',
      severity: 'critical',
      labels: { node: 'web-1', unit: 'nginx.service' },
    });
    const p = build(
      [unit],
      {},
      [
        {
          id: 'alert:m',
          source: 'alert',
          severity: 'critical',
          type: 'other',
          title: 'shop.demo is down',
          why: null,
          since: new Date(NOW - 12 * MIN).toISOString(),
          alertId: 'm',
          object: null,
          related: 0,
          ruleKey: 'uptime.down',
          labels: { monitor_id: 'mon', monitor: 'shop.demo' },
          facts: {},
          monitorId: 'mon',
          joins: { subject: `alert:${unit.id}` },
        },
      ],
      'server',
    );
    expect(p.rows).toBe(1);
    expect(new Set(p.items.map((i) => i.row))).toEqual(new Set(['alert:m']));
  });

  it('puts the applications one silent collector stopped reading in one row', () => {
    const app = (id: string, host: string) => ({
      id,
      type: 'redis',
      name: id,
      product: null,
      cluster: { id: 'c1' },
      health: 'critical',
      reason: { code: 'collector_silent', facts: { host, since: '2026-12-25T11:00:00.000Z' } },
    });
    const p = build([], { applications: [app('a', 'h1'), app('b', 'h1'), app('c', 'h2')] });
    expect(p.items).toHaveLength(3);
    expect(p.rows).toBe(2);
    expect(p.items[0]).toMatchObject({ class: 'broken', kind: 'application' });
  });
});
