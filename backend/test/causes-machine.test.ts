// SPDX-License-Identifier: AGPL-3.0-only
// The causes under a program (ADR-339): what its node or server has run out of or waits for, on
// the captured crash loops of a pod, a container and a server's service. Each with what looks
// alike and must not be called likely.
import { describe, expect, it } from 'vitest';
import type { EvLog, EvUnit, Evidence } from '../src/modules/causes/evidence.js';
import type { Limit, MachineLimit } from '../src/modules/causes/limits.js';
import type { LogCode, LogFacts } from '../src/modules/causes/log-lines.js';
import { limitOf } from '../src/modules/causes/machine-limits.js';
import { rank } from '../src/modules/causes/rank.js';
import { runRules } from '../src/modules/causes/rules.js';
import { evidence } from './support/causes.js';

const log = (code: LogCode, facts: LogFacts = {}, over: Partial<EvLog> = {}): EvLog => ({
  code,
  facts,
  last: true,
  endedAt: null,
  exitCode: null,
  ...over,
});
const limit = (l: Limit, over: Partial<MachineLimit> = {}): MachineLimit => ({
  limit: l,
  machine: 'app-1',
  at: null,
  object: null,
  unit: null,
  port: null,
  value: 1,
  since: null,
  ...over,
});
const answer = (ev: Evidence) => rank(runRules(ev), ev.symptomAt, ev.window.from);
const NOW = Date.parse('2026-12-27T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

type Make = (l: EvLog | null, limits: MachineLimit[], patch?: (ev: Evidence) => void) => Evidence;
const pod: Make = (l, limits, patch) =>
  evidence('kube-workload-crash', (ev) => {
    ev.log = l;
    ev.limits = limits;
    patch?.(ev);
  });
const container: Make = (l, limits, patch) =>
  evidence('docker-container-crash', (ev) => {
    ev.log = l;
    ev.limits = limits;
    patch?.(ev);
  });
const unit: Make = (l, limits, patch) =>
  evidence('docker-container-crash', (ev) => {
    ev.now = NOW;
    ev.symptomAt = ago(10);
    ev.window = { from: ago(70), to: ago(0) };
    ev.focus = { kind: 'service', host: 'app-1', name: 'orders.service' };
    ev.containers = [];
    ev.events = [];
    ev.changes = [];
    ev.hosts = [];
    ev.map.outgoing = [];
    ev.metrics = null;
    ev.log = l;
    ev.limits = limits;
    const u: EvUnit = {
      source: 'service',
      name: 'orders.service',
      host: 'app-1',
      problem: { kind: 'failed', severity: 'critical', code: 1 },
      lastExitCode: 1,
      memoryBytes: null,
      memoryLimitBytes: null,
      points: [[NOW / 1000 - 600, 1, 0, 0, 0]],
      crashLoopSince: null,
      releaseAt: null,
      throttledShare: null,
      connections: [],
      failure: null,
      timer: null,
    };
    ev.unit = u;
    patch?.(ev);
  });
/** Minutes after the captured container's first failure. */
const later = (min: number) => {
  const ev = evidence('docker-container-crash');
  const since = answer(ev).causes.find((c) => c.rule === 'crash_exit')!.since!;
  return new Date(Date.parse(since) + min * 60_000).toISOString();
};
const EACH = [
  ['a pod', pod],
  ['a container', container],
  ['a service', unit],
] as const;
const rules = (ev: Evidence) => answer(ev).causes.map((c) => c.rule);
const strength = (ev: Evidence, rule: string) =>
  answer(ev).causes.find((c) => c.rule === rule)?.strength;

describe('inodes_full', () => {
  const full = [limit('inodes', { at: '/', value: 1 })];
  it.each(EACH)('is likely for %s that says no space is left', (_, of) => {
    const a = answer(of(log('no_space'), full));
    expect(a.causes[0]).toMatchObject({ rule: 'inodes_full', strength: 'likely' });
    expect(a.causes[0]!.chain.map((s) => s.code).slice(-2)).toEqual([
      'said_no_space',
      'inodes_full',
    ]);
    expect(rules(of(log('no_space'), full))).not.toContain('crash_exit');
  });
  it('is the claim’s own on Kubernetes', () => {
    const claim = limit('volume_inodes', {
      machine: null,
      object: { kind: 'claim', namespace: 'causes-e2e', name: 'spool' },
    });
    const a = answer(pod(log('no_space'), [claim]));
    expect(a.causes[0]).toMatchObject({ code: 'inodes_full', strength: 'likely' });
    expect(a.causes[0]!.chain.at(-1)!.facts).toEqual({ claim: 'spool', pct: 100 });
  });
  it('goes by the path a service names', () => {
    const data = limit('inodes', { at: '/data' });
    expect(strength(unit(log('no_space', { path: '/data/q/1' }), [data]), 'inodes_full')).toBe(
      'likely',
    );
    expect(rules(unit(log('no_space', { path: '/database/1' }), [data]))).not.toContain(
      'inodes_full',
    );
  });
  it('is sure of another disk of a container’s server only when it ran out just before', () => {
    const at = (min: number | null) =>
      container(log('no_space'), [
        limit('inodes', { at: '/data', since: min === null ? null : later(min) }),
      ]);
    // It failed for the first time a moment after the disk ran out, long after, or before it.
    expect(strength(at(-1), 'inodes_full')).toBe('likely');
    expect(strength(at(30), 'inodes_full')).toBe('possible');
    expect(strength(at(null), 'inodes_full')).toBe('possible');
    const two = container(log('no_space'), [
      limit('inodes', { at: '/data', since: later(-1) }),
      limit('inodes', { at: '/backup', since: later(-1) }),
    ]);
    expect(strength(two, 'inodes_full')).toBe('possible');
  });
  it('is nothing beside a program that says something else, or with inodes left', () => {
    expect(rules(unit(log('refused'), full))).not.toContain('inodes_full');
    expect(rules(unit(null, full))).not.toContain('inodes_full');
    expect(rules(unit(log('no_space'), [limit('inodes', { at: '/', value: 0.95 })]))).not.toContain(
      'inodes_full',
    );
  });
});

describe('disk_read_only', () => {
  const turned = [limit('read_only', { at: '/', since: null })];
  it.each(EACH)('is likely for %s that can’t write since the disk turned', (_, of) => {
    for (const l of [log('permission_denied', { readOnly: 1 }), log('io_error')]) {
      const a = answer(of(l, turned));
      expect(a.causes[0]).toMatchObject({ rule: 'disk_read_only', strength: 'likely' });
      expect(rules(of(l, turned))).not.toContain('permission_denied');
    }
  });
  it('is not likely for a container when the disk has been read-only for long', () => {
    const old = [limit('read_only', { at: '/', value: 0.5 })];
    const l = log('permission_denied', { readOnly: 1, path: '/out' });
    expect(strength(container(l, old), 'disk_read_only')).toBe('possible');
    expect(strength(unit(l, old), 'disk_read_only')).toBe('likely');
  });
  it('a change shortly before is no better reason than the disk its last line names', () => {
    const changed = evidence('docker-container-bad-recreate', (ev) => {
      ev.log = log('io_error', { path: '/data/b' });
      ev.limits = turned;
    });
    expect(rules(evidence('docker-container-bad-recreate'))).toContain('bad_change');
    expect(answer(changed).causes[0]).toMatchObject({ rule: 'disk_read_only', strength: 'likely' });
    expect(rules(changed)).not.toContain('bad_change');
  });
  it('is not likely when the program failed before the disk did', () => {
    const l = log('permission_denied', { readOnly: 1 }, { endedAt: ago(10) });
    expect(
      strength(unit(l, [limit('read_only', { at: '/', since: ago(2) })]), 'disk_read_only'),
    ).toBe('possible');
  });
  it('is nothing for a right it lacks', () => {
    expect(rules(unit(log('permission_denied', { path: '/x' }), turned))).not.toContain(
      'disk_read_only',
    );
  });
});

describe('conntrack_full', () => {
  const full = [limit('conntrack')];
  it('is likely when its last line says a connection got no answer', () => {
    for (const of of [container, unit]) {
      const ev = of(log('connect_timeout', { host: '10.0.0.9', port: 5432 }), full);
      expect(answer(ev).causes[0]).toMatchObject({ rule: 'conntrack_full', strength: 'likely' });
      expect(rules(ev)).not.toContain('connect_timeout');
    }
  });
  it('is a lead beside failing calls, and nothing for a program that calls nobody', () => {
    const failing = unit(null, full, (ev) => {
      ev.unit!.connections = [{ failed: 3 } as EvUnit['connections'][number]];
    });
    expect(strength(failing, 'conntrack_full')).toBe('possible');
    expect(rules(unit(null, full))).not.toContain('conntrack_full');
    expect(
      rules(unit(log('connect_timeout'), [limit('conntrack', { value: 0.96 })])),
    ).not.toContain('conntrack_full');
  });
  it('is not likely when it failed before the table was full', () => {
    // It has failed for 10 minutes; its last run may well have ended after the table filled.
    const l = log('connect_timeout', {}, { endedAt: ago(1) });
    const since = (min: number) => unit(l, [limit('conntrack', { since: ago(min) })]);
    expect(strength(since(8), 'conntrack_full')).toBe('possible');
    expect(answer(since(8)).causes[0]).not.toMatchObject({ rule: 'conntrack_full' });
    // A scrape sees the table up to a minute later than the program does.
    expect(strength(since(9), 'conntrack_full')).toBe('likely');
    expect(strength(since(11), 'conntrack_full')).toBe('likely');
  });
  it('goes by the newest spell of failures: one that was over long before is another', () => {
    const l = log('connect_timeout', {}, { endedAt: ago(1) });
    const at = (...min: number[]) =>
      unit(l, [limit('conntrack', { since: ago(8) })], (ev) => {
        ev.unit!.points = min.map((m) => [NOW / 1000 - m * 60, 1, 0, 0, 0]);
      });
    expect(strength(at(40, 35, 7, 3), 'conntrack_full')).toBe('likely');
    // It has failed every ten minutes since before the table was full.
    expect(strength(at(40, 31, 22, 13, 4), 'conntrack_full')).toBe('possible');
  });
  it('has no Kubernetes form', () => {
    expect(rules(pod(log('connect_timeout'), full))).not.toContain('conntrack_full');
  });
});

describe('accept_queue_full', () => {
  const unhealthy = (output: string) => (ev: Evidence) => {
    ev.metrics = null;
    ev.events = [];
    ev.changes = [];
    Object.assign(ev.containers[0]!, {
      state: 'running',
      health: 'unhealthy',
      restarting: false,
      exitCode: 0,
      problem: null,
      healthDetail: { since: ev.symptomAt, failingStreak: 4, probes: [{ output }] },
    });
  };
  const dropped = [
    limit('not_accepted_container', { object: { kind: 'container', name: 'x' }, value: 42 }),
  ];
  it('is likely when its check times out while connections are dropped', () => {
    const a = answer(container(null, dropped, unhealthy('wget: download timed out')));
    expect(a.causes[0]).toMatchObject({ rule: 'accept_queue_full', strength: 'likely' });
    expect(a.causes[0]!.chain.map((s) => s.code)).toEqual(['probe_timeout', 'accept_queue_full']);
  });
  it('is not likely for a few dropped connections', () => {
    const few = [
      limit('not_accepted_container', { object: { kind: 'container', name: 'x' }, value: 9 }),
    ];
    expect(strength(container(null, few, unhealthy('timed out')), 'accept_queue_full')).toBe(
      'possible',
    );
  });
  it('is not likely on a machine whose disk is slow or that is short of memory', () => {
    const timedOut = unhealthy('timed out');
    const disk = [limit('disk_wait', { at: 'sda', value: 400 }), limit('io_stall', { value: 0.6 })];
    expect(strength(container(null, [...dropped, ...disk], timedOut), 'accept_queue_full')).toBe(
      'possible',
    );
    expect(
      strength(
        container(null, [...dropped, limit('memory_stall', { value: 0.3 })], timedOut),
        'accept_queue_full',
      ),
    ).toBe('possible');
  });
  it('waits, with a CPU limit, until its numbers can say whether that holds it up', () => {
    const limited = (min: number, throttledFor = 0) =>
      container(null, dropped, (ev) => {
        const end = Date.parse(ev.window.to);
        ev.symptomAt = new Date(end - min * 60_000).toISOString();
        unhealthy('timed out')(ev);
        const c = ev.containers[0]!;
        c.cpuLimitCores = 0.5;
        ev.metrics = {
          from: new Date(end - 3_600_000).toISOString(),
          to: ev.window.to,
          step: 15,
          restarts: {},
          oomKills: {},
          memory: {},
          cpuThrottled: {
            [`${c.host}/${c.name}`]: Array.from({ length: 240 }, (_, i) => [
              end / 1000 - (239 - i) * 15,
              i >= 240 - throttledFor * 4 ? 0.7 : 0,
            ]),
          },
        } as unknown as Evidence['metrics'];
      });
    expect(strength(limited(1), 'accept_queue_full')).toBe('possible');
    expect(strength(limited(10), 'accept_queue_full')).toBe('likely');
    // Held at its limit in the last minute only: its five minutes don't show it yet.
    expect(strength(limited(10, 1), 'accept_queue_full')).toBe('possible');
  });
  it('is nothing when its check gets an answer, or nothing is dropped', () => {
    expect(
      rules(container(null, dropped, unhealthy('HTTP probe failed with statuscode: 500'))),
    ).not.toContain('accept_queue_full');
    expect(rules(container(null, [], unhealthy('timed out')))).not.toContain('accept_queue_full');
  });
  it('takes a service’s waiting line only together with the server’s count', () => {
    const line = limit('waiting', {
      object: { kind: 'service', name: 'orders.service' },
      port: 8080,
      value: 129,
    });
    const called = (ev: Evidence) => {
      ev.unit!.problem = null;
      ev.map.incoming = [
        { source: 'w', target: 'u', port: 8080, failedRatio: 0.5, failedPerSecond: 1 },
      ] as Evidence['map']['incoming'];
    };
    expect(
      strength(
        unit(null, [line, limit('not_accepted', { value: 90 })], called),
        'accept_queue_full',
      ),
    ).toBe('likely');
    expect(rules(unit(null, [line], called))).not.toContain('accept_queue_full');
  });
});

describe('accept_queue_full on a server', () => {
  const slowFor = (min: number, patch: Partial<NonNullable<Evidence['unit']>> = {}) =>
    unit(
      null,
      [
        limit('waiting', {
          object: { kind: 'service', name: 'orders.service' },
          port: 8080,
          value: 9,
        }),
        limit('not_accepted', { value: 40 }),
      ],
      (ev) => {
        ev.symptomAt = ago(min);
        ev.unit!.problem = null;
        Object.assign(ev.unit!, patch);
        ev.traffic = {
          unit: 'requests',
          usual: 14,
          now: 1,
          since: null,
          slowSince: NOW / 1000 - min * 60,
          p95Ms: 1500,
          p95UsualMs: 4,
        };
      },
    );
  it('is likely for a service whose own answers became slow, with its line full', () => {
    expect(answer(slowFor(10)).causes[0]).toMatchObject({
      rule: 'accept_queue_full',
      strength: 'likely',
    });
  });
  it('waits for the CPU’s numbers only when the service has a CPU limit', () => {
    // The backend says 0 for a service without one.
    expect(strength(slowFor(1, { throttledShare: 0 }), 'accept_queue_full')).toBe('likely');
    const limited = { throttledShare: 0, cpuLimitCores: 0.5 };
    expect(strength(slowFor(1, limited), 'accept_queue_full')).toBe('possible');
    expect(strength(slowFor(10, limited), 'accept_queue_full')).toBe('likely');
  });
});

describe('clock_wrong', () => {
  const DAY = 86_400;
  const cert = (daysLeft: number) => (ev: Evidence) => {
    ev.certificates = [
      {
        id: 'c',
        node: 'pay-1',
        names: ['pay.test'],
        notAfter: ev.now / 1000 + daysLeft * DAY,
        daysLeft,
        status: 'ok',
        nameMismatch: [],
        firstSeen: 0,
        endpoints: [{ kind: 'x', workload: 'y', port: 443, sni: null }],
      },
    ];
  };
  const says = (why: LogFacts['why']) => log('tls_error', { why, host: 'pay.test', port: 443 });
  const ahead = [limit('clock', { value: 40 * DAY })];
  const behind = [limit('clock', { value: -40 * DAY })];
  it.each(EACH)('is a lead for %s, and the certificate is no likely cause then', (_, of) => {
    for (const [why, clock, code] of [
      ['expired', ahead, 'clock_ahead'],
      ['early', behind, 'clock_behind'],
    ] as const) {
      const ev = of(says(why), clock, cert(30));
      expect(strength(ev, 'clock_wrong')).toBe('possible');
      expect(strength(ev, 'tls_error')).toBe('possible');
      const c = answer(ev).causes.find((x) => x.rule === 'clock_wrong')!;
      expect(c.chain.at(-1)).toMatchObject({ code });
      expect(strength(of(says(why), [], cert(30)), 'tls_error')).toBe('likely');
    }
  });
  it('a certificate that has expired by WatchLog’s clock too is still the cause', () => {
    expect(strength(unit(says('expired'), ahead, cert(-1)), 'tls_error')).toBe('likely');
  });
  it('is nothing when the clock is off the other way', () => {
    const ev = unit(says('expired'), behind, cert(30));
    expect(rules(ev)).not.toContain('clock_wrong');
    expect(strength(ev, 'tls_error')).toBe('likely');
  });
});

describe('the leads', () => {
  const slow = (ev: Evidence) => {
    ev.unit!.problem = null;
    ev.map.incoming = [
      { source: 'w', target: 'u', port: 80, http: { p95Seconds: 3, requestsPerSecond: 5 } },
    ] as Evidence['map']['incoming'];
  };
  const cases: [string, MachineLimit[]][] = [
    [
      'disk_slow',
      [limit('disk_wait', { at: 'sda', value: 240 }), limit('io_stall', { value: 0.6 })],
    ],
    ['memory_thrash', [limit('memory_stall', { value: 0.4 })]],
    ['fd_limit_near', [limit('open_files_group', { value: 0.92 })]],
  ];
  it.each(cases)('%s is possible for what is slow, never likely, and nothing else', (rule, l) => {
    expect(strength(unit(null, l, slow), rule)).toBe('possible');
    expect(rules(unit(null, l))).not.toContain(rule);
  });
  it('a slow disk nothing waits for is no lead', () => {
    expect(rules(unit(null, [limit('disk_wait', { value: 240 })], slow))).not.toContain(
      'disk_slow',
    );
  });
});

describe('a limit from its series', () => {
  const T = 1_800_000_000;
  const series = (at: number[], labels = {}) => ({
    labels: { limit: 'inodes', host: 'app-1', mount: '/', ...labels },
    points: at.map((m): [number, number] => [T - m * 60, 0.97]),
  });
  it('has its newest value and began after the last break', () => {
    expect(
      limitOf(series([50, 49, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]), T - 3600, T),
    ).toMatchObject({
      machine: 'app-1',
      at: '/',
      value: 0.97,
      since: new Date((T - 720) * 1000).toISOString(),
    });
  });
  it('has no beginning when it was there before the hour, and is nothing once it ended', () => {
    const hour = Array.from({ length: 61 }, (_, i) => 60 - i);
    expect(limitOf(series(hour), T - 3600, T)!.since).toBeNull();
    expect(limitOf(series([20, 19, 18]), T - 3600, T)).toBeNull();
  });
});
