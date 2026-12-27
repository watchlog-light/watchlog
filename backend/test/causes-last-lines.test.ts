// SPDX-License-Identifier: AGPL-3.0-only
// The causes a program names itself (ADR-338): what its last log lines said, as a code and facts,
// on the captured crash loops of a pod, a container, a CronJob and a server's service. Each with
// what looks alike and must not be called likely.
import { readFileSync, readdirSync } from 'node:fs';
import { HEADLINES } from '@watchlog/cause-words';
import { holderOf } from '../src/modules/causes/gather.js';
import { describe, expect, it } from 'vitest';
import {
  LAST_LINE_CODES,
  readEnd,
  type LogCode,
  type LogFacts,
} from '../src/modules/causes/log-lines.js';
import type { EvLog, EvUnit, Evidence } from '../src/modules/causes/evidence.js';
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
const answer = (ev: Evidence) => rank(runRules(ev), ev.symptomAt, ev.window.from);
const pod = (l: EvLog, patch?: (ev: Evidence) => void) =>
  evidence('kube-workload-crash', (ev) => {
    ev.log = l;
    patch?.(ev);
  });
const container = (l: EvLog, patch?: (ev: Evidence) => void) =>
  evidence('docker-container-crash', (ev) => {
    ev.log = l;
    patch?.(ev);
  });
const NOW = Date.parse('2026-12-27T12:00:00Z');
function unit(l: EvLog | null, patch?: (ev: Evidence, u: EvUnit) => void): Evidence {
  return evidence('docker-container-crash', (ev) => {
    ev.now = NOW;
    ev.symptomAt = '2026-12-27T11:50:00.000Z';
    ev.window = { from: '2026-12-27T10:50:00.000Z', to: '2026-12-27T12:00:00.000Z' };
    ev.focus = { kind: 'service', host: 'app-1', name: 'orders.service' };
    ev.containers = [];
    ev.events = [];
    ev.changes = [];
    ev.hosts = [];
    ev.map.outgoing = [];
    ev.metrics = null;
    ev.log = l;
    ev.unit = {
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
    patch?.(ev, ev.unit);
  });
}

const FACTS: Record<(typeof LAST_LINE_CODES)[number], LogFacts> = {
  port_in_use: { port: 8080 },
  permission_denied: { path: '/srv/data/out.txt' },
  auth_failed: { app: 'postgres' },
  schema_missing: { table: 'orders' },
  file_missing: { path: '/etc/app/config.yaml' },
  env_missing: { name: 'DATABASE_URL' },
  config_invalid: { path: '/etc/nginx/nginx.conf', line: 3 },
  tls_error: { why: 'expired', host: 'pay.test', port: 443 },
  fd_exhausted: {},
  heap_exhausted: { heap: 'java' },
  connect_timeout: { host: '10.0.0.9', port: 5432 },
};

describe.each(LAST_LINE_CODES)('%s', (code) => {
  it.each([
    ['a pod', pod],
    ['a container', container],
    ['a service', unit],
  ] as const)('is likely for %s that ended right after saying it', (_, of) => {
    const a = answer(of(log(code, FACTS[code])));
    expect(a.state).toBe('likely');
    expect(a.causes[0]).toMatchObject({ rule: code, strength: 'likely' });
    const chain = a.causes[0]!.chain;
    expect(chain.at(-1)).toMatchObject({ source: 'log', next: null });
    expect(chain.length).toBeGreaterThan(1);
    // The exit is a step of it, not a second cause.
    expect(a.causes.map((c) => c.rule)).not.toContain('crash_exit');
  });
  it('is only possible when it said something else after it, or went on', () => {
    for (const of of [pod, container, unit]) {
      const a = answer(of(log(code, FACTS[code], { last: false })));
      expect(a.causes.find((c) => c.rule === code)?.strength).toBe('possible');
    }
  });
  it('is only possible when somebody stopped the process', () => {
    const a = answer(
      unit(log(code, FACTS[code], { exitCode: 143 }), (_, u) => {
        u.lastExitCode = 143;
        u.problem!.code = 143;
      }),
    );
    expect(a.state).not.toBe('likely');
  });
  it('is nothing once it ends another way', () => {
    const a = answer(unit(log(code, FACTS[code], { exitCode: 7 })));
    expect(a.causes.map((c) => c.rule)).not.toContain(code);
  });
  it('is nothing for what runs well', () => {
    const ev = evidence('kube-workload-healthy');
    ev.log = log(code, FACTS[code]);
    expect(answer(ev).causes.map((c) => c.rule)).not.toContain(code);
  });
  it('has no more than three steps, and stands in the new version’s chain', () => {
    const a = answer(
      unit(log(code, FACTS[code]), (_, u) => {
        u.releaseAt = NOW / 1000 - 660;
      }),
    );
    expect(a.causes[0]).toMatchObject({ rule: 'bad_change', strength: 'likely' });
    expect(a.causes).toHaveLength(1);
    expect(a.causes[0]!.chain.map((s) => s.source)).toEqual(['metrics', 'log', 'metrics']);
  });
});

describe('a second fact that agrees', () => {
  it('names who listens on the port, also when the line was not the last', () => {
    const a = answer(
      unit(log('port_in_use', { port: 8080 }, { last: false }), (ev) => {
        ev.portOwner = { kind: 'service', host: 'app-1', name: 'nginx.service', port: 8080 };
      }),
    );
    expect(a.causes[0]).toMatchObject({
      rule: 'port_in_use',
      strength: 'likely',
      facts: { name: 'orders.service', port: 8080, owner: 'nginx.service' },
    });
    expect(a.causes[0]!.chain.at(-1)).toMatchObject({
      code: 'listens_on',
      object: { name: 'nginx.service', ref: 'app-1' },
    });
    expect(a.kept[0]!.candidate.headline.code).toBe('port_in_use_by');
  });
  it('calls who listens by the name its owner looks for', () => {
    const w = (
      source: 'service' | 'process' | 'container',
      name: string,
      unit: string | null,
      ...ports: number[]
    ) => ({ source, name, unit, ports });
    const me = { host: 'app-1', name: 'orders.service' };
    const who = (...all: ReturnType<typeof w>[]) => holderOf(all, me, 8080)?.name ?? null;
    expect(
      who(
        w('process', 'nginx', 'nginx.service', 8080),
        w('service', 'nginx.service', 'nginx.service', 8080),
      ),
    ).toBe('nginx.service');
    // Its only program: the service. One of pm2's several: the program.
    expect(who(w('process', 'http.server', 'files.service', 8080))).toBe('files.service');
    expect(
      who(
        w('process', 'api', 'pm2-app.service', 8080),
        w('process', 'web', 'pm2-app.service', 3000),
      ),
    ).toBe('api');
    expect(who(w('container', 'shop-web-1', null, 8080))).toBe('shop-web-1');
    // Itself, an older copy that still runs; or nobody seen.
    expect(who(w('service', 'orders.service', 'orders.service', 8080))).toBeNull();
    expect(who(w('service', 'nginx.service', 'nginx.service', 80))).toBeNull();
  });
  it('knows the expired certificate, and not another name’s', () => {
    const cert = (names: string[]) => (ev: Evidence) => {
      ev.certificates = [
        {
          id: 'c1',
          node: 'app-2',
          names,
          notAfter: NOW / 1000 - 86_400,
          daysLeft: -1,
          status: 'expired',
          nameMismatch: [],
          firstSeen: 0,
          endpoints: [{ kind: 'service', workload: 'nginx.service', port: 443, sni: null }],
        },
      ];
    };
    const l = log('tls_error', FACTS.tls_error, { last: false });
    expect(answer(unit(l, cert(['pay.test']))).state).toBe('likely');
    expect(answer(unit(l, cert(['shop.test']))).state).not.toBe('likely');
  });
  it('sees the connection that fails to the port it timed out on', () => {
    const failing = (port: number, failed: number) => (ev: Evidence) => {
      ev.map.outgoing = [
        {
          id: 'e',
          source: 'u:app-1/orders.service',
          target: 'c:postgres',
          port,
          service: null,
          connectionsPerSecond: 1,
          failedPerSecond: failed,
          failedRatio: failed,
          latencyP95Seconds: null,
          http: null,
          health: 'ok',
        },
      ];
    };
    const l = log('connect_timeout', FACTS.connect_timeout, { last: false });
    const a = answer(unit(l, failing(5432, 1)));
    expect(a.causes[0]).toMatchObject({
      rule: 'connect_timeout',
      facts: { target: 'postgres:5432' },
    });
    expect(a.state).toBe('likely');
    expect(answer(unit(l, failing(5432, 0))).state).not.toBe('likely');
    expect(answer(unit(l, failing(6379, 1))).state).not.toBe('likely');
  });
});

describe('every form that a recorded program can lead to has its words', () => {
  const dir = new URL('./fixtures/log-lines/', import.meta.url);
  const words = JSON.parse(
    readFileSync(new URL('../../web/src/i18n/en.json', import.meta.url), 'utf8'),
  ).causes as { step: Record<string, string>; cause: Record<string, string> };
  it.each(readdirSync(dir))('%s', (file) => {
    const { runs } = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as {
      runs: { lines: { ts: string; text: string }[]; finishedAt: string }[];
    };
    for (const r of runs) {
      const f = readEnd(r.lines, r.finishedAt);
      if (!f) continue;
      // refused and no_space are steps of a crash loop, no causes of their own.
      const own = (LAST_LINE_CODES as readonly string[]).includes(f.code);
      const a = answer((own ? unit : pod)(log(f.code, f.facts)));
      const top = a.kept[0]!.candidate;
      expect(HEADLINES[top.headline.code], top.headline.code).toBeTruthy();
      expect(words.cause[top.code], top.code).toBeTruthy();
      const chain = a.causes[0]!.chain;
      expect(chain.some((s) => s.source === 'log')).toBe(true);
      for (const s of chain) {
        const said = words.step[s.code];
        expect(said, s.code).toBeTruthy();
        // Each value its sentence needs is there.
        for (const [, k] of said!.matchAll(/\{(\w+)\}/g))
          if (s.source === 'log' && k !== 'limit')
            expect(s.facts[k!], `${s.code}.${k}`).toBeTruthy();
      }
    }
  });
});

describe('what is no cause of its own', () => {
  it('one failed run that was refused has no cause of its own: the walk goes on to what refuses', () => {
    expect(answer(unit(log('refused', { host: 'db', port: 5432 }))).causes).toEqual([]);
  });
  it('a refused connection joins the exit it ended', () => {
    const a = answer(pod(log('refused', { host: 'db', port: 5432 })));
    expect(a.causes[0]).toMatchObject({ rule: 'crash_exit', strength: 'likely' });
    expect(a.causes[0]!.chain.at(-1)).toMatchObject({
      code: 'said_refused',
      facts: { target: 'db:5432' },
    });
  });
  it('no space left makes a full disk the cause; without one it stays a step', () => {
    const disk = (used: number) => (ev: Evidence) => {
      ev.hosts = [
        {
          name: 'app-1',
          status: 'active',
          lastSeenAt: null,
          cpuUtilization: null,
          memoryUtilization: null,
          diskUtilization: used,
        },
      ];
    };
    const l = log('no_space');
    expect(answer(unit(l, disk(0.99))).causes[0]).toMatchObject({
      rule: 'volume_full',
      strength: 'likely',
    });
    expect(answer(unit(null, disk(0.99))).state).not.toBe('likely');
    expect(answer(unit(l, disk(0.5))).causes.map((c) => c.rule)).not.toContain('volume_full');
  });
});
