// SPDX-License-Identifier: AGPL-3.0-only
// The causes of 1.28 that are read from numbers, not from words (ADR-337): more traffic than
// usual, an autoscaler at its most, a DNS server that doesn't answer, packets sent again. The
// series are generated: an hour of points with one change in it; each has its near misses.
import { describe, expect, it } from 'vitest';
import type { EvEdge, Evidence, EvUnit } from '../src/modules/causes/evidence.js';
import { DNS_OTHERS } from '../src/modules/causes/rules/network.js';
import { SURGE_FACTOR } from '../src/modules/causes/rules/load.js';
import { rank } from '../src/modules/causes/rank.js';
import { runRules } from '../src/modules/causes/rules.js';
import { lossOf, trafficOf } from '../src/modules/causes/signals.js';
import { badChange } from '../src/modules/causes/rules/bad-change.js';
import { evidence } from './support/causes.js';

const STEP = 60;
const failingCall: EvEdge = {
  id: 'w:shop/Deployment/web>w:shop/Deployment/api:9898',
  source: 'w:shop/Deployment/web',
  target: 'w:shop/Deployment/api',
  port: 9898,
  service: 'api',
  connectionsPerSecond: 1,
  failedPerSecond: 1,
  failedRatio: 1,
  latencyP95Seconds: null,
  failedLastMinute: 60,
  http: null,
  health: 'critical',
};
/** An hour of points, `value(minute)` each. */
const hour = (from: number, value: (minute: number) => number): [number, number][] =>
  Array.from({ length: 60 }, (_, i) => [from + i * STEP, value(i)]);

/** A healthy workload whose answers got slow 10 minutes ago. */
function slow(patch?: (ev: Evidence, from: number) => void): Evidence {
  return evidence('kube-workload-healthy', (ev) => {
    const from = ev.now / 1000 - 3600;
    ev.symptomAt = new Date(ev.now - 10 * 60_000).toISOString();
    ev.map.outgoing = [];
    ev.changes = [];
    ev.events = [];
    ev.pods = ev.pods.map((p) => ({ ...p, ready: true, failing: null, restarts: 0 }));
    ev.metrics = null;
    ev.traffic = trafficOf(
      [
        {
          requests: hour(from, () => 20),
          p95: hour(from, (m) => (m < 50 ? 0.05 : 0.9)),
        },
      ],
      from,
      STEP,
      SURGE_FACTOR,
    );
    patch?.(ev, from);
  });
}
const surge = (ev: Evidence, from: number, rose = 48, times = 6) => {
  ev.traffic = trafficOf(
    [
      {
        requests: hour(from, (m) => (m < rose ? 20 : 20 * times)),
        p95: hour(from, (m) => (m < 50 ? 0.05 : 0.9)),
      },
    ],
    from,
    STEP,
    SURGE_FACTOR,
  );
};
/** Held at its CPU limit half the time, since it got slow: it can't do more by itself. */
const held = (ev: Evidence, from: number) => {
  const p = ev.pods[0]!;
  const key = `${p.namespace}/${p.name}/${p.containers?.[0]?.name ?? 'web'}`;
  ev.metrics = {
    from: new Date(from * 1000).toISOString(),
    step: STEP,
    cpuThrottled: { [key]: hour(from, (m) => (m < 50 ? 0 : 0.5)) },
  } as unknown as Evidence['metrics'];
};
const surgeAtLimit = (ev: Evidence, from: number) => {
  surge(ev, from);
  held(ev, from);
};
const ranked = (ev: Evidence) => rank(runRules(ev), ev.symptomAt, ev.window.from);
/** The likely cause, with its sentence. */
const likely = (ev: Evidence) => {
  const c = ranked(ev).kept.find((k) => k.cause.strength === 'likely');
  return c && { rule: c.cause.rule, headline: c.candidate.headline };
};
const rules = (ev: Evidence) => ranked(ev).causes.map((c) => c.rule);

describe('traffic_surge', () => {
  it('names a rise to several times the usual that came before the slow answers', () => {
    expect(likely(slow(surgeAtLimit))).toMatchObject({
      rule: 'traffic_surge',
      headline: { code: 'traffic_rose', facts: { usual: 20, now: 120, times: 6 } },
    });
  });
  // Lab, `surge-calm`: the machine was full of its neighbours' work when its own traffic rose.
  it('is only possible when it is not held at a CPU limit of its own', () => {
    expect(ranked(slow(surge)).causes[0]).toMatchObject({
      rule: 'traffic_surge',
      strength: 'possible',
    });
  });
  it('near misses: twice the usual, a rise after it got slow, slow callees, nothing slow', () => {
    expect(rules(slow((ev, from) => surge(ev, from, 48, 2)))).not.toContain('traffic_surge');
    expect(rules(slow((ev, from) => surge(ev, from, 57)))).not.toContain('traffic_surge');
    const callee = slow((ev, from) => {
      surgeAtLimit(ev, from);
      ev.map.outgoing = [failingCall];
    });
    expect(likely(callee)?.rule).not.toBe('traffic_surge');
    const fast = slow((ev, from) => {
      surge(ev, from);
      ev.traffic = { ...ev.traffic!, slowSince: null, p95Ms: null, p95UsualMs: null };
    });
    expect(rules(fast)).not.toContain('traffic_surge');
  });
});

describe('hpa_at_max', () => {
  const at = (current: number, max = 10, min = 2) => [
    { name: 'web', current, min, max, atMaxSince: null },
  ];
  it('names a slow workload that already runs its most, and the traffic behind it', () => {
    const plain = slow((ev) => {
      ev.autoscalers = at(10);
      ev.symptomAt = null;
    });
    expect(ranked(plain).causes[0]).toMatchObject({ rule: 'hpa_at_max' });
    const busy = slow((ev, from) => {
      surgeAtLimit(ev, from);
      ev.autoscalers = at(10);
    });
    expect(likely(busy)).toMatchObject({
      rule: 'hpa_at_max',
      headline: { code: 'hpa_at_max_surge', facts: { max: 10, times: 6 } },
    });
  });
  it('is likely when it grew to its most just before, only possible when it was there for long', () => {
    const since = (minutes: number) =>
      slow((ev) => {
        ev.autoscalers = [
          { ...at(10)[0]!, atMaxSince: new Date(ev.now - minutes * 60_000).toISOString() },
        ];
      });
    // It got slow 10 minutes ago.
    expect(likely(since(14))).toMatchObject({ rule: 'hpa_at_max' });
    // Lab: a quarter of an hour before is not "just before".
    expect(likely(since(24))).toBeUndefined();
    // Lab, `most-pods-calm`: at its most from the start, slow because the machine was full.
    const old = ranked(since(300)).causes[0];
    expect(old).toMatchObject({ rule: 'hpa_at_max', strength: 'possible' });
  });
  it('near misses: room left, a fixed size, at its most and fast', () => {
    expect(rules(slow((ev) => (ev.autoscalers = at(9))))).not.toContain('hpa_at_max');
    expect(rules(slow((ev) => (ev.autoscalers = at(3, 3, 3))))).not.toContain('hpa_at_max');
    const fast = slow((ev) => {
      ev.autoscalers = at(10);
      ev.traffic = null;
    });
    expect(rules(fast)).not.toContain('hpa_at_max');
  });
});

describe('dns_failing', () => {
  const dns = (servfail: number, timeout: number, others: number, lookups = 1) =>
    slow((ev) => {
      ev.traffic = null;
      ev.map.mode = 'flows';
      ev.map.dns = [
        {
          node: 'w:shop/Deployment/web',
          requestsPerSecond: lookups,
          nxdomainPerSecond: 0,
          servfailPerSecond: servfail,
          timeoutPerSecond: timeout,
          searchMissPerSecond: 0,
          errorRatio: (servfail + timeout) / lookups,
        },
      ];
      ev.map.dnsFailingSince = new Date(ev.now - 11 * 60_000).toISOString();
      ev.map.dnsOthers = { lookingUp: 20, failing: others };
    });
  it('is likely only when others fail in the same minutes', () => {
    expect(likely(dns(0, 0.8, 8))).toMatchObject({
      rule: 'dns_failing',
      headline: { code: 'dns_failing_others', facts: { others: 8, perMinute: 48 } },
    });
    const alone = ranked(dns(0, 0.8, DNS_OTHERS - 1)).causes[0];
    expect(alone).toMatchObject({ rule: 'dns_failing', strength: 'possible' });
  });
  it('near miss: a few lookups of many', () => {
    expect(rules(dns(0.01, 0.01, 8, 50))).not.toContain('dns_failing');
  });
});

describe('packet_loss', () => {
  const NOW = 1_795_000_000;
  const loss = (share: (m: number) => number) =>
    lossOf(
      hour(NOW - 3600, (m) => 1000 * share(m)),
      hour(NOW - 3600, (m) => 1000 * (1 - share(m)) * 1448),
      NOW - 3600,
      STEP,
    );
  const with_ = (l: ReturnType<typeof lossOf>) =>
    slow((ev) => {
      ev.traffic = null;
      ev.loss = l && { edge: null, ...l };
    });
  it('is a lead, never likely, and only for a rise', () => {
    const ev = with_(loss((m) => (m < 45 ? 0.001 : 0.08)));
    expect(ranked(ev).causes[0]).toMatchObject({ rule: 'packet_loss', strength: 'possible' });
    expect(rules(with_(loss(() => 0.08)))).not.toContain('packet_loss');
    expect(rules(with_(loss((m) => (m < 45 ? 0.001 : 0.012))))).not.toContain('packet_loss');
  });
});

describe('a release of a service', () => {
  const NOW = Date.parse('2026-12-27T10:00:00Z');
  const unit = (releaseMinAgo: number): EvUnit => ({
    source: 'service',
    name: 'invoices.service',
    host: 'app-1',
    problem: { kind: 'crash_looping', severity: 'critical', code: 1 },
    lastExitCode: 1,
    memoryBytes: null,
    memoryLimitBytes: null,
    points: Array.from({ length: 60 }, (_, i) => [NOW / 1000 - 3600 + i * 60, 1, 0, 1, 0]),
    crashLoopSince: null,
    releaseAt: NOW / 1000 - releaseMinAgo * 60,
    throttledShare: null,
    connections: [],
    failure: null,
    timer: null,
  });
  const failing = (symptomMinAgo: number, releaseMinAgo: number) =>
    evidence('kube-workload-healthy', (ev) => {
      ev.platform = 'server';
      ev.focus = { kind: 'service', host: 'app-1', name: 'invoices.service' };
      ev.now = NOW;
      ev.window = {
        from: new Date(NOW - 60 * 60_000).toISOString(),
        to: new Date(NOW).toISOString(),
      };
      ev.symptomAt = new Date(NOW - symptomMinAgo * 60_000).toISOString();
      ev.pods = [];
      ev.workload = null;
      ev.nodes = [];
      ev.events = [];
      ev.changes = [];
      ev.map.outgoing = [];
      ev.unit = unit(releaseMinAgo);
    });
  it('never explains an alert that began before it (invoices.service on the review servers)', () => {
    const ev = failing(30 * 24 * 60, 20);
    const release = ranked(ev).causes.find((c) => c.rule === 'bad_change');
    expect(release?.strength).not.toBe('likely');
    expect(badChange.platforms).toContain('server');
  });
  it("isn't blamed for what already failed before it (invoices.service on the demo, 1.28.0)", () => {
    const ev = failing(60, 62);
    expect(badChange.match(ev)).not.toBeNull();
    ev.unit!.failedBeforeRelease = true;
    expect(badChange.match(ev)).toBeNull();
    expect(ranked(ev).causes[0]).toMatchObject({ rule: 'crash_exit', strength: 'likely' });
  });
});
