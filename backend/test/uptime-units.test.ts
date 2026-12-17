// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's pure parts (ADR-290): the state machine over generated runs of checks, the usual
// range, uptime and strips from incidents and gaps, target parsing, and the two files the
// backend and the Go engine share (address classes, refused ports), so they never drift.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blockReason } from '../src/lib/egress.js';
import {
  dayFacts,
  LONG_DAY_MS,
  strip,
  uptimeOver,
  type MonitorHistory,
  type Span,
} from '../src/modules/uptime/history.js';
import {
  freshRun,
  slowAbove,
  step,
  usualFromHours,
  type MonitorState,
  type Usual,
} from '../src/modules/uptime/state.js';
import { BLOCKED_PORTS, parseTarget, TargetError } from '../src/modules/uptime/target.js';
import { responseMs, seriesOf, UPTIME_SERIES } from '../src/modules/uptime/engine.js';

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`../../agent/internal/uptime/testdata/${name}`, import.meta.url), 'utf8'),
  ) as T;

/** A small seeded generator, so a failure names its seed and repeats. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

interface Check {
  atMs: number;
  ok: boolean;
  totalMs: number;
  unreliable?: boolean;
}

function run(checks: Check[], downAfter: number, usual: Usual | null = null) {
  let state: MonitorState = 'waiting';
  let r = freshRun();
  const transitions: { to: MonitorState; sinceMs: number; atMs: number }[] = [];
  for (const c of checks) {
    const s = step(state, r, c, downAfter, usual);
    r = s.run;
    if (s.transition) {
      transitions.push({ ...s.transition, atMs: c.atMs });
      state = s.transition.to;
    }
  }
  return { state, transitions };
}

describe('the state machine (ADR-290)', () => {
  it('over 500 generated runs: down exactly when downAfter failures come in a row, from the first', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const next = rng(seed);
      const downAfter = [2, 3, 5][seed % 3]!;
      const checks: Check[] = [];
      let t = 0;
      for (let i = 0; i < 60; i++) {
        // Failures come in bursts, as outages do; some results are unreliable.
        const ok = next() > (i % 17 < 6 ? 0.7 : 0.15);
        const unreliable = next() < 0.05;
        t += ok ? 300_000 : 30_000;
        checks.push({ atMs: t, ok, totalMs: 100, unreliable });
      }
      const { transitions } = run(checks, downAfter);
      // The expected transitions, worked out the plain way from the reliable checks.
      const reliable = checks.filter((c) => !c.unreliable);
      const expected: { to: MonitorState; sinceMs: number }[] = [];
      let state: MonitorState = 'waiting';
      let streak: Check[] = [];
      for (const c of reliable) {
        if (!c.ok) {
          streak.push(c);
          if (state !== 'down' && streak.length === downAfter) {
            expected.push({ to: 'down', sinceMs: streak[0]!.atMs });
            state = 'down';
          }
          continue;
        }
        streak = [];
        if (state === 'down' || state === 'waiting') {
          expected.push({ to: 'up', sinceMs: c.atMs });
          state = 'up';
        }
      }
      expect(
        transitions.map(({ to, sinceMs }) => ({ to, sinceMs })),
        `seed ${seed}`,
      ).toEqual(expected);
    }
  });

  it('one failure is rechecked, not down; one success ends down', () => {
    const t = (s: number) => s * 1000;
    expect(
      run(
        [
          { atMs: t(0), ok: true, totalMs: 1 },
          { atMs: t(300), ok: false, totalMs: 0 },
        ],
        2,
      ).state,
    ).toBe('up');
    const r = run(
      [
        { atMs: t(0), ok: true, totalMs: 1 },
        { atMs: t(300), ok: false, totalMs: 0 },
        { atMs: t(330), ok: false, totalMs: 0 },
        { atMs: t(360), ok: true, totalMs: 1 },
      ],
      2,
    );
    expect(r.transitions).toEqual([
      { to: 'up', sinceMs: t(0), atMs: t(0) },
      { to: 'down', sinceMs: t(300), atMs: t(330) },
      { to: 'up', sinceMs: t(360), atMs: t(360) },
    ]);
  });

  it('unreliable results (the prober cut off) change nothing, however many', () => {
    const checks: Check[] = [{ atMs: 0, ok: true, totalMs: 1 }];
    for (let i = 1; i <= 50; i++)
      checks.push({ atMs: i * 30_000, ok: false, totalMs: 0, unreliable: true });
    expect(run(checks, 2)).toMatchObject({ state: 'up', transitions: [{ to: 'up' }] });
  });

  it('slow: 3 in a row above max(2 × p75, p75 + 500 ms), back after 3 inside; none without a usual range', () => {
    const usual: Usual = { p25: 80, p50: 100, p75: 150 };
    expect(slowAbove(usual)).toBe(650);
    expect(slowAbove({ p25: 500, p50: 800, p75: 1000 })).toBe(2000);
    expect(slowAbove(null)).toBeNull();
    const ms = [100, 700, 700, 100, 700, 700, 700, 900, 120, 700, 110, 105, 100];
    const checks = ms.map((totalMs, i) => ({ atMs: i * 60_000, ok: true, totalMs }));
    const r = run(checks, 2, usual);
    expect(r.transitions).toEqual([
      { to: 'up', sinceMs: 0, atMs: 0 },
      // From the first of the 3 slow ones.
      { to: 'slow', sinceMs: 4 * 60_000, atMs: 6 * 60_000 },
      { to: 'up', sinceMs: 12 * 60_000, atMs: 12 * 60_000 },
    ]);
    expect(run(checks, 2, null).transitions).toHaveLength(1);
    // Down wins over slow, and slow comes back only from up.
    const down = run(
      [
        ...checks.slice(0, 7),
        { atMs: 7 * 60_000, ok: false, totalMs: 0 },
        { atMs: 7 * 60_000 + 30_000, ok: false, totalMs: 0 },
      ],
      2,
      usual,
    );
    expect(down.state).toBe('down');
  });

  it('the usual range: medians of the hours, from 24 hours with checks', () => {
    const hours = Array.from({ length: 23 }, (_, i) => ({
      p25: 80 + i,
      p50: 100 + i,
      p75: 150 + i,
    }));
    expect(usualFromHours(hours)).toBeNull();
    expect(usualFromHours([...hours, { p25: null, p50: null, p75: null }])).toBeNull();
    expect(usualFromHours([...hours, { p25: 103, p50: 123, p75: 173 }])).toEqual({
      p25: 91.5,
      p50: 111.5,
      p75: 161.5,
    });
  });
});

describe("the response time without the checker's DNS lookups (ADR-305)", () => {
  it('an HTTP or keyword check leaves its lookups out; TCP and ping never had them', () => {
    const r = { ok: true, total_ms: 4_100, dns_ms: 4_000 };
    expect(responseMs('http', r)).toBe(100);
    expect(responseMs('keyword', r)).toBe(100);
    // A TCP check's total is its connect, a ping's its round trip: nothing to take off.
    expect(responseMs('tcp', { ok: true, total_ms: 30, dns_ms: 4_000 })).toBe(30);
    expect(responseMs('ping', { ok: true, total_ms: 12, dns_ms: 9 })).toBe(12);
    // An address with no name: no lookup, the whole time.
    expect(responseMs('http', { ok: true, total_ms: 80 })).toBe(80);
    // Rounding never makes it negative; a failure has none.
    expect(responseMs('http', { ok: true, total_ms: 10, dns_ms: 10.1 })).toBe(0);
    expect(responseMs('http', { ok: false, total_ms: 10, dns_ms: 2 })).toBeNull();
    expect(responseMs('http', { ok: true })).toBeNull();
  });

  it('what a check writes: the response time, the whole time and the phases', () => {
    const series = seriesOf('m1', 'http', {
      id: 'm1',
      at_ms: 1_000,
      ok: true,
      total_ms: 140,
      dns_ms: 5,
      connect_ms: 20,
      tls_ms: 40,
      first_byte_ms: 70,
    });
    const value = (name: string, phase?: string) =>
      series.find((s) => s.name === name && s.labels.phase === phase)?.samples[0]?.[1];
    expect(value(UPTIME_SERIES.response)).toBe(135);
    expect(value(UPTIME_SERIES.total)).toBe(140);
    expect(value(UPTIME_SERIES.phase, 'dns')).toBe(5);
    expect(UPTIME_SERIES.total).toBe('watchlog_uptime_response_ms');
    // A failure: up 0, nothing else.
    expect(seriesOf('m1', 'http', { id: 'm1', at_ms: 1_000, ok: false })).toHaveLength(1);
  });
});

describe('uptime and strips from incidents and gaps (ADR-290)', () => {
  const H = 3_600_000;
  const day = 24 * H;
  const h = (over: Partial<MonitorHistory> = {}): MonitorHistory => ({
    createdAtMs: 0,
    down: [],
    slow: [],
    gaps: [],
    ...over,
  });

  it('is down time over checked time; gaps are neither', () => {
    expect(uptimeOver(h(), 0, day).uptime).toBe(1);
    expect(uptimeOver(h({ down: [[0, 0.24 * H]] }), 0, day).uptime).toBeCloseTo(1 - 0.01, 10);
    // A gap of half the day: the same down time over half the checked time.
    const g = uptimeOver(h({ down: [[0, 0.24 * H]], gaps: [[12 * H, day]] }), 0, day);
    expect(g.checkedMs).toBe(12 * H);
    expect(g.uptime).toBeCloseTo(1 - 0.02, 10);
    // Down while unchecked doesn't count.
    expect(uptimeOver(h({ down: [[12 * H, 13 * H]], gaps: [[12 * H, day]] }), 0, day).uptime).toBe(
      1,
    );
    // Before the monitor existed is nothing; never checked is null.
    expect(uptimeOver(h({ createdAtMs: 23 * H, down: [[23 * H, 23.5 * H]] }), 0, day).uptime).toBe(
      0.5,
    );
    expect(uptimeOver(h({ gaps: [[0, day]] }), 0, day).uptime).toBeNull();
    // An open incident overlapping the window's edges is clipped to it.
    expect(uptimeOver(h({ down: [[-H, H]] }), 0, 2 * H).uptime).toBe(0.5);
  });

  it('strips: none before creation, unchecked, down over slow, slow only past its minimum', () => {
    const bars = strip(
      h({
        createdAtMs: H,
        down: [[5 * H + 60_000, 5 * H + 120_000]],
        slow: [
          [6 * H, 6 * H + 10 * 60_000],
          [7 * H, 7 * H + 20 * 60_000],
          [5 * H, 6 * H],
        ],
        gaps: [[2 * H, 3 * H]],
      }),
      0,
      8 * H,
      8,
      15 * 60_000,
    );
    expect(bars).toEqual(['none', 'up', 'unchecked', 'up', 'up', 'down', 'up', 'slow']);
  });
});

describe('one uptime definition: the time outside the stretches with no answer (ADR-303)', () => {
  const MIN = 60_000;
  const H = 60 * MIN;
  const DAY = 24 * H;
  const EVERY = 5 * MIN;
  const RECHECK = 30_000;
  /**
   * A monitor checked every 5 minutes from 0 to `to`, down after 2 failures in a row (a
   * measurement's), its failed checks repeated 30 s later as the checker does: the stretches
   * the engine writes, from `failing(t)` for each check made at t (the repeats included).
   */
  function run(failing: (t: number) => boolean, to: number) {
    let state: MonitorState = 'waiting';
    let r = freshRun();
    const down: Span[] = [];
    let open: number | null = null;
    let checks = 0;
    let samples = 0;
    for (let t = 0; t < to; t += EVERY) {
      checks++;
      // The check, then its repeats while it fails and isn't down yet.
      for (let at = t, n = 0; ; at += RECHECK, n++) {
        samples++;
        const s = step(state, r, { atMs: at, ok: !failing(at), totalMs: 200 }, 2, null);
        r = s.run;
        if (s.transition) {
          if (s.transition.to === 'down') open = s.transition.sinceMs;
          else if (state === 'down' && open !== null) {
            down.push([open, at]);
            open = null;
          }
          state = s.transition.to;
        }
        if (!failing(at) || state === 'down' || n >= 1) break;
      }
    }
    if (open !== null) down.push([open, to]);
    const h: MonitorHistory = { createdAtMs: 0, down, slow: [], gaps: [] };
    return { down, h, checks, samples, uptime: uptimeOver(h, 0, to).uptime };
  }

  it('a single miss that answers on its repeat is no downtime, and the repeat is no check', () => {
    const miss = 3 * H;
    const r = run((t) => t === miss, DAY);
    expect(r.down).toEqual([]);
    expect(r.uptime).toBe(1);
    // 288 checks in the day; the repeat is one more sample, not one more check.
    expect(r.checks).toBe(288);
    expect(r.samples).toBe(289);
    expect(dayFacts(r.h, 0, DAY, 1)[0]).toEqual({
      kind: 'clean',
      downMs: 0,
      stretches: 0,
      answered: 1,
    });
  });

  it('two misses in a row start a stretch that lasts until the next answer', () => {
    const miss = 3 * H;
    // The check and its repeat fail; the next check, 5 minutes after the first, answers.
    const r = run((t) => t >= miss && t < miss + RECHECK + 1, DAY);
    expect(r.down).toEqual([[miss, miss + EVERY]]);
    expect(r.uptime).toBeCloseTo(1 - 5 / 1440, 12);
    expect(dayFacts(r.h, 0, DAY, 1)[0]).toMatchObject({
      kind: 'some',
      downMs: EVERY,
      stretches: 1,
    });
  });

  it('a day: green without downtime, amber up to 4 hours, red above', () => {
    const at = (ms: number) => run((t) => t >= H && t < H + ms, DAY);
    // 20 minutes: four checks fail, the stretch runs to the first answer.
    expect(dayFacts(at(20 * MIN).h, 0, DAY, 1)[0]).toMatchObject({ kind: 'some', stretches: 1 });
    // Exactly 4 hours without an answer is still amber; a minute more is red.
    const four = { createdAtMs: 0, down: [[H, H + LONG_DAY_MS]] as Span[], slow: [], gaps: [] };
    expect(dayFacts(four, 0, DAY, 1)[0]!.kind).toBe('some');
    const over = { ...four, down: [[H, H + LONG_DAY_MS + MIN]] as Span[] };
    expect(dayFacts(over, 0, DAY, 1)[0]).toMatchObject({ kind: 'long', downMs: LONG_DAY_MS + MIN });
    const long = at(5 * H + 10 * MIN);
    const f = dayFacts(long.h, 0, DAY, 1)[0]!;
    expect(f.kind).toBe('long');
    expect(f.answered).toBeCloseTo(1 - f.downMs / DAY, 12);
    // The status pages, the dashboard and the report read the same figure.
    expect(long.uptime).toBeCloseTo(f.answered!, 12);
  });

  it('days: none before it existed, unchecked when nothing was, each stretch counted where it falls', () => {
    const facts = dayFacts(
      {
        createdAtMs: DAY + 12 * H,
        // Two short ones on day 3, one across the midnight into day 4, one inside a gap.
        down: [
          [2 * DAY + H, 2 * DAY + H + 5 * MIN],
          [2 * DAY + 2 * H, 2 * DAY + 2 * H + 5 * MIN],
          [3 * DAY - 10 * MIN, 3 * DAY + 10 * MIN],
          [4 * DAY + H, 4 * DAY + 2 * H],
        ],
        slow: [[2 * DAY, 3 * DAY]],
        gaps: [[4 * DAY, 5 * DAY]],
      },
      0,
      5 * DAY,
      5,
    );
    expect(facts.map((f) => f.kind)).toEqual(['none', 'clean', 'some', 'some', 'unchecked']);
    // The first day was checked from noon only: all of that answered.
    expect(facts[1]).toEqual({ kind: 'clean', downMs: 0, stretches: 0, answered: 1 });
    // Slow isn't downtime; the stretch across midnight counts on both days, each its part.
    expect(facts[2]).toMatchObject({ downMs: 20 * MIN, stretches: 3 });
    expect(facts[3]).toMatchObject({ downMs: 10 * MIN, stretches: 1 });
    expect(facts[4]).toEqual({ kind: 'unchecked', downMs: 0, stretches: 0, answered: null });
  });
});

describe('targets (ADR-290)', () => {
  it('parses web addresses to their canonical form and host', () => {
    expect(parseTarget('http', 'Shop.Example.org')).toEqual({
      target: 'https://shop.example.org/',
      host: 'shop.example.org',
      port: 443,
    });
    expect(parseTarget('http', 'http://shop.example.org:8080/health?x=1#top')).toEqual({
      target: 'http://shop.example.org:8080/health?x=1',
      host: 'shop.example.org',
      port: 8080,
    });
    expect(parseTarget('keyword', 'https://bücher.example/').host).toBe('xn--bcher-kva.example');
    expect(parseTarget('http', 'https://shop.example.org./').host).toBe('shop.example.org');
    expect(parseTarget('http', 'http://[2001:db8::1]/')).toMatchObject({
      host: '2001:db8::1',
      port: 80,
    });
    expect(parseTarget('tcp', 'DB.example.org:5432')).toEqual({
      target: 'db.example.org:5432',
      host: 'db.example.org',
      port: 5432,
    });
    expect(parseTarget('tcp', '[2001:db8::1]:5432').target).toBe('[2001:db8::1]:5432');
    expect(parseTarget('ping', 'router.example.org')).toEqual({
      target: 'router.example.org',
      host: 'router.example.org',
      port: null,
    });
  });

  it('refuses other schemes, user info, bad hosts and ports, and long addresses', () => {
    const refuses = (kind: 'http' | 'tcp' | 'ping', raw: string, k: 'invalid' | 'blocked') => {
      try {
        parseTarget(kind, raw);
      } catch (err) {
        expect(err, raw).toBeInstanceOf(TargetError);
        expect((err as TargetError).kind, raw).toBe(k);
        return;
      }
      throw new Error(`${raw} was accepted`);
    };
    refuses('http', 'ftp://files.example.org/', 'blocked');
    refuses('http', 'file:///etc/passwd', 'blocked');
    refuses('http', 'gopher://example.org/', 'blocked');
    refuses('http', 'https://user:pw@example.org/', 'blocked');
    refuses('http', '', 'invalid');
    refuses('http', 'https://exa mple.org/', 'invalid');
    refuses('http', `https://example.org/${'a'.repeat(2100)}`, 'invalid');
    refuses('tcp', 'db.example.org', 'invalid');
    refuses('tcp', 'db.example.org:0', 'invalid');
    refuses('tcp', 'db.example.org:70000', 'invalid');
    refuses('ping', 'not a host', 'invalid');
  });

  it("the refused ports are the Go engine's", () => {
    const shared = fixture<{ ports: number[] }>('blocked-ports.json');
    expect([...BLOCKED_PORTS].sort((a, b) => a - b)).toEqual(shared.ports);
  });

  it("the address classes are the Go engine's (lib/egress.ts against the shared file)", () => {
    const shared = fixture<{ cases: { address: string; class: string | null }[] }>(
      'address-classes.json',
    );
    expect(shared.cases.length).toBeGreaterThanOrEqual(90);
    for (const c of shared.cases) expect(blockReason(c.address), c.address).toBe(c.class);
  });
});
