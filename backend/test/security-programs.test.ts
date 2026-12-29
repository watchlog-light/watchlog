// SPDX-License-Identifier: AGPL-3.0-only
// What programs do (SPEC §4.20, ADR-355): every sign of a break-in beside what ordinary work looks
// like from the kernel's side, on servers and on a cluster's nodes, over several rounds.
import { describe, expect, it } from 'vitest';
import { judge, type Look, type StoredReport } from '../src/modules/security/evaluate.js';
import { covers } from '../src/modules/security/covers.js';
import { shapeOf } from '../src/modules/security/programs.js';
import type { Program } from '../src/modules/security/report.js';
import { ago, aMinuteLater, DAY, kube, NOW, servers, web1 } from './security-looks.js';

const OUT = '198.51.100.9';
const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const min = (n: number) => unix(NOW) - n * 60;

const program = (p: Partial<Program>): Program => ({
  path: '/usr/bin/x',
  is: [],
  where: { kind: 'service', name: 'nginx.service' },
  since: min(5),
  ...p,
});
const miner = program({
  path: '/tmp/.x',
  is: ['temp', 'dot'],
  where: { kind: 'container', name: 'relaxed_noyce' },
  root: true,
  cpu: 10,
  to: [{ addr: OUT, port: 4444, open: true, at: min(5) }],
});
const on = (programs: Program[], over: Partial<Look> = {}, r: Partial<StoredReport> = {}) =>
  servers({ programs, ...r }, over);
const inPod = (programs: Program[], over: Partial<Look> = {}) =>
  kube(
    {},
    {
      workloads: [{ namespace: 'shop', kind: 'Deployment', name: 'api', images: ['node:24'] }],
      ...over,
    },
    { programs },
  );
const pod = {
  kind: 'Deployment',
  name: 'api',
  namespace: 'shop',
  pod: 'api-7d9-x',
  container: 'api',
};

/** What was found, but for the ports: nobody said that SSH was there before. */
const found = (look: Look) => judge(look).findings.filter((f) => f.code !== 'port_new');
/** "run_from_tmp break-in" */
const said = (look: Look) =>
  found(look)
    .map((f) => `${f.code} ${f.level}`)
    .sort();
/** The same over the next rounds, a day long. */
function stays(look: Look, want: string[]) {
  let l = look;
  for (let i = 0; i < 3; i++) {
    expect(said(l), `round ${i}`).toEqual(want);
    l = aMinuteLater(l);
  }
}

describe('a program in a temporary folder', () => {
  it('is odd, and a break-in with an outside connection and one more sign', () => {
    stays(on([program({ path: '/tmp/build/server', is: ['temp'] })]), ['run_from_tmp odd']);
    stays(
      on([
        program({
          path: '/tmp/runner/tool',
          is: ['temp'],
          to: [{ addr: OUT, port: 443, at: min(2) }],
        }),
      ]),
      ['run_from_tmp odd'],
    );
    stays(on([miner]), ['run_from_tmp break-in']);
    expect(found(on([miner]))[0]).toMatchObject({
      key: 'web-1 container relaxed_noyce /tmp/.x',
      facts: { node: 'web-1', path: '/tmp/.x', name: 'relaxed_noyce', signs: ['dot'], root: true },
    });
  });

  it.each([
    ['/dev/shm', { path: '/dev/shm/k', is: ['temp'] }, ['run_from_tmp break-in']],
    [
      'its file is gone',
      { path: '/tmp/k', is: ['temp', 'gone'] },
      ['run_deleted break-in', 'run_from_tmp break-in'],
    ],
    [
      'a job of its own',
      { path: '/tmp/k', is: ['temp'], from: { job: 'abc' } },
      ['run_from_tmp break-in'],
    ],
  ])('one more sign: %s', (_, p, want) => {
    stays(on([program({ ...p, to: [{ addr: OUT, port: 443, open: true, at: min(2) }] })]), want);
  });

  it('counts a private address as nothing', () => {
    expect(said(on([{ ...miner, to: [{ addr: '10.0.0.9', port: 4444, at: min(5) }] }]))).toEqual([
      'run_from_tmp odd',
    ]);
  });

  it('is only odd when it ran before anybody looked, and after its restart too', () => {
    const look = on([{ ...miner, since: min(20) }], {}, {});
    const first = { ...look, programsAt: ago(0), startedAt: ago(9) };
    first.machines[0]!.programsAt = ago(0);
    const got = found(first);
    expect(got).toMatchObject([{ code: 'run_from_tmp', level: 'odd', facts: { before: true } }]);
    // The next day it is started again: still what was there before.
    const later = {
      ...aMinuteLater(first),
      now: new Date(NOW.getTime() + DAY),
      machines: on([{ ...miner, since: unix(NOW) + 80_000 }]).machines,
    };
    later.machines[0]!.programsAt = ago(0);
    expect(found(later)).toMatchObject([{ level: 'odd', facts: { before: true } }]);
  });

  it('that is always there is learned; a break-in never is', () => {
    const tool = program({ path: '/tmp/go-build77/b001/exe/main', is: ['temp'] });
    const learning = { programsAt: ago(1), startedAt: ago(30) };
    const look = on([tool], learning);
    look.machines[0]!.programsAt = ago(1);
    expect(said(look)).toEqual([]);
    expect(judge(look).checks.run_from_tmp).toMatchObject({ state: 'learning' });
    const next = aMinuteLater(look);
    const again = program({ path: '/tmp/go-build91342/b002/exe/main', is: ['temp'] });
    const after = {
      ...next,
      now: new Date(NOW.getTime() + 8 * DAY),
      machines: on([again]).machines,
    };
    expect(said(after)).toEqual([]);
    const bad = on([miner], learning);
    bad.machines[0]!.programsAt = ago(1);
    stays(bad, ['run_from_tmp break-in']);
  });

  it('stays a break-in when its connection closes, and is told a day after its end', () => {
    const look = on([miner]);
    const later = aMinuteLater(look);
    later.machines = on([{ ...miner, to: undefined, ended: min(0) }]).machines;
    const got = found(later);
    expect(got).toMatchObject([{ level: 'break-in', facts: { ended: NOW.toISOString() } }]);
    // An odd one is over when it is over.
    expect(said(on([program({ path: '/tmp/a', is: ['temp'], ended: min(1) })]))).toEqual([]);
  });

  it('can be said to be ours, for this program there', () => {
    const [f] = found(on([miner]));
    expect(f!.about).toEqual(['program container relaxed_noyce /tmp/.x']);
    const expected = new Map([[f!.about[0]!, NOW]]);
    const other = { ...miner, path: '/tmp/.y' };
    expect(found(on([miner, other], { expected })).map((x) => x.key)).toEqual([
      'web-1 container relaxed_noyce /tmp/.y',
    ]);
  });
});

describe('a program whose file is gone', () => {
  it('is odd, and a break-in from a temporary folder outside an ordinary login', () => {
    stays(on([program({ path: '/opt/app/worker', is: ['gone'] })]), ['run_deleted odd']);
    stays(on([program({ path: '/tmp/k', is: ['temp', 'gone'] })]), [
      'run_deleted break-in',
      'run_from_tmp odd',
    ]);
    const login = { user: 'ana', addr: '203.0.113.7' };
    stays(
      on([
        program({ path: '/tmp/k', is: ['temp', 'gone'], where: { kind: 'login' }, from: login }),
      ]),
      ['run_deleted odd', 'run_from_tmp odd'],
    );
  });

  it('is odd for a colleague at a hotel, who runs an installer there', () => {
    const from = { user: 'ana', addr: '203.0.113.7' };
    const at = { first: min(9), last: min(9), way: 'key' };
    const installer = program({
      path: '/tmp/k',
      is: ['temp', 'gone'],
      where: { kind: 'login' },
      from,
      to: [{ addr: OUT, port: 443, open: true, at: min(2) }],
    });
    // Its file is gone right after the start, and it talks to the outside: an installer does both.
    expect(said(on([installer], {}, { logins: [{ ...from, ...at }] }))).toEqual([
      'login_new_network odd',
      'run_deleted odd',
      'run_from_tmp break-in',
    ]);
    const plain = { ...installer, is: ['temp'] };
    expect(said(on([plain], {}, { logins: [{ ...from, ...at }] }))).toEqual([
      'login_new_network odd',
      'run_from_tmp odd',
    ]);
    // From where they always come, neither is held against them.
    expect(said(on([installer]))).toEqual(['run_deleted odd', 'run_from_tmp odd']);
  });

  it('is a break-in in a login that is a break-in itself', () => {
    const login = { user: 'ana', addr: '203.0.113.7', way: 'password', wrong: 400 };
    const at = { first: min(9), last: min(9) };
    const p = program({
      path: '/tmp/k',
      is: ['temp', 'gone'],
      where: { kind: 'login' },
      from: { user: 'ana', addr: '203.0.113.7' },
    });
    expect(said(on([p], {}, { logins: [{ ...login, ...at }] }))).toEqual([
      'login_after_guessing break-in',
      'run_deleted break-in',
      'run_from_tmp odd',
    ]);
  });
});

describe('what no ordinary program is', () => {
  it.each([
    ['only in memory', { path: '', is: ['memory'] }, ['run_memory_only break-in']],
    ['a runtime’s own copy', { path: '', is: ['memory', 'runtime'] }, ['run_memory_only odd']],
    [
      'a kernel thread’s name',
      { path: '/usr/bin/perl', is: ['kernel'] },
      ['fake_kernel_name break-in'],
    ],
    ['hidden', { path: '/usr/bin/k', is: ['hidden'] }, ['process_hidden break-in']],
  ])('%s', (_, p, want) => {
    stays(on([program(p)]), want);
  });

  it('counts at the first look too', () => {
    const look = on([program({ path: '', is: ['memory'], since: min(900) })], { programsAt: NOW });
    look.machines[0]!.programsAt = NOW;
    expect(said(look)).toEqual(['run_memory_only break-in']);
  });

  it('mining is two signs of three, a name alone is nothing', () => {
    const pool = [{ addr: OUT, port: 3333, what: 'pool', name: 'pool.example', at: min(3) }];
    expect(said(on([program({ path: '/opt/xmrig', is: ['miner'] })]))).toEqual([]);
    expect(said(on([program({ path: '/opt/render', hot: true, cpu: 10 })]))).toEqual([]);
    stays(on([program({ path: '/opt/xmrig', is: ['miner'], hot: true })]), ['mining break-in']);
    stays(on([program({ path: '/opt/a', to: pool })]), ['mining_pool break-in']);
    stays(on([program({ path: '/opt/a', to: pool, hot: true })]), [
      'mining break-in',
      'mining_pool break-in',
    ]);
    expect(found(on([program({ path: '/opt/a', to: pool, hot: true })]))).toMatchObject([
      { code: 'mining', facts: { signs: ['pool', 'hot'], to: [{ name: 'pool.example' }] } },
      { code: 'mining_pool' },
    ]);
  });

  it('a hidden process has no form on a node', () => {
    expect(said(inPod([program({ is: ['hidden'], where: pod })]))).toEqual([]);
  });
});

describe('shells and tools', () => {
  const tied = (addr: string) =>
    program({ path: '/usr/bin/dash', is: ['tied'], tied: { addr, port: 4444 } });

  it('a shell tied to an outside address is a break-in, to a private one odd', () => {
    stays(on([tied(OUT)]), ['reverse_shell break-in']);
    stays(on([tied('10.0.0.9')]), ['reverse_shell odd']);
    stays(inPod([{ ...tied(OUT), where: pod }]), ['reverse_shell break-in']);
  });

  it('stays for 7 days or until somebody answers, though it was short', () => {
    const look = aMinuteLater(on([{ ...tied(OUT), ended: min(4) }]));
    const over = (days: number) => ({
      ...look,
      now: new Date(NOW.getTime() + days * DAY),
      machines: on([]).machines,
    });
    expect(found(over(3))).toMatchObject([
      {
        code: 'reverse_shell',
        facts: {
          at: new Date(min(5) * 1000).toISOString(),
          ended: new Date(min(4) * 1000).toISOString(),
        },
      },
    ]);
    expect(said(over(8))).toEqual([]);
    const past = `past reverse_shell web-1 service nginx.service ${OUT} ${min(5)}`;
    const done = new Map([[past, NOW]]);
    expect(said({ ...on([tied(OUT)]), expected: done })).toEqual([]);
    // The same stranger once more is new.
    const again = { ...tied(OUT), since: min(1) };
    expect(said({ ...on([again]), expected: done })).toEqual(['reverse_shell break-in']);
  });

  it('a web server’s shell is odd, and what it always does is learned', () => {
    const shell = program({ path: '/usr/bin/dash', is: ['server'], by: 'php-fpm8.3' });
    stays(on([shell]), ['server_shell odd']);
    const learned = aMinuteLater(on([shell], { programsAt: ago(1) }));
    expect(said({ ...learned, programsAt: ago(30) })).toEqual([]);
  });

  it('a program that such a shell starts and that talks to the outside is a break-in', () => {
    const shell = program({
      path: '/usr/bin/dash',
      is: ['server'],
      by: 'node',
      where: pod,
      since: min(9),
    });
    const its = program({
      path: '/app/data/node-helper',
      is: ['new'],
      by: 'dash',
      where: pod,
      to: [{ addr: OUT, port: 443, at: min(4) }],
    });
    stays(inPod([shell, its]), ['exec_not_in_image break-in', 'server_shell odd']);
    stays(inPod([{ ...its, by: 'node' }]), ['exec_not_in_image odd']);
    // Where the application starts shells all day, its shell says nothing.
    const seen = new Map([
      ['does shell Deployment shop/api node', { firstSeen: ago(20), known: true }],
    ]);
    stays(inPod([shell, its], { seen }), ['exec_not_in_image odd']);
  });

  it('a shell opened in a container is odd, through an open port from outside a break-in', () => {
    const shell = program({ path: '/bin/sh', is: ['console'], where: pod });
    stays(inPod([shell]), ['container_shell odd']);
    stays(inPod([{ ...shell, from: { addr: OUT, port: 10250 } }]), ['container_shell break-in']);
    stays(inPod([{ ...shell, from: { addr: '10.0.0.4', port: 10250 } }]), ['container_shell odd']);
  });

  it('a scanning tool is odd', () => {
    stays(on([program({ path: '/usr/bin/nmap', is: ['scanner'], ended: min(3) })]), [
      'scan_tool odd',
    ]);
  });
});

describe('a workload’s first day', () => {
  const young = { born: new Map([['Deployment shop/api', new Date(NOW.getTime() - 3_600_000)]]) };
  const first = [
    program({ path: '/app/bin/tool', is: ['new'], where: pod }),
    program({ path: '/bin/sh', is: ['server'], by: 'node', where: pod }),
    program({ path: '/bin/sh', is: ['console'], where: pod }),
    program({
      path: '/usr/bin/curl',
      where: pod,
      to: [{ addr: '169.254.169.254', port: 80, what: 'cloud', at: min(3) }],
      did: [{ what: 'read', file: 'token', at: min(3) }],
    }),
  ];
  const all = [
    'cloud_keys odd',
    'container_shell odd',
    'exec_not_in_image odd',
    'secrets_read odd',
    'server_shell odd',
  ];

  it('is how it is, and stays known', () => {
    stays(inPod(first, young), []);
    const later = { ...aMinuteLater(inPod(first, young)), born: new Map() };
    expect(said(later)).toEqual([]);
    expect(said(inPod(first))).toEqual(all);
  });

  it('is no excuse for what is a break-in', () => {
    stays(inPod([{ ...miner, where: pod }], young), ['run_from_tmp break-in']);
  });

  it('is none for a container that was made from outside', () => {
    const where = { kind: 'container', name: 'relaxed_noyce' };
    const box = {
      name: 'relaxed_noyce',
      image: 'alpine',
      from: { addr: OUT, port: 2375 },
      since: min(9),
    };
    const born = { born: new Map([['container relaxed_noyce', NOW]]) };
    expect(
      said(on([program({ path: '/root/k', is: ['new'], where })], born, { containers: [box] })),
    ).toEqual(['docker_api_open break-in', 'exec_not_in_image odd']);
  });
});

describe('an agent that started again', () => {
  const began = min(90);
  /** The same machine once its agent has started again: it tells no more what it had seen. */
  const after = (p: Program[], minutes: number, r: Partial<StoredReport> = {}): Look => {
    const look = aMinuteLater(on(p, {}, { watch: { since: unix(ago(3)) }, ...r }));
    const now = new Date(NOW.getTime() + minutes * 60_000);
    const [m] = look.machines;
    const watch = { since: unix(NOW) + 120, boot: unix(ago(3)) };
    return { ...look, now, machines: [{ ...m!, report: { ...m!.report!, watch, programs: [] } }] };
  };
  const pool = [{ addr: OUT, port: 3333, what: 'pool', name: 'pool.example', at: began }];
  const paid = program({ path: '/opt/a', to: pool, since: began });
  const escaped = program({
    path: '/usr/bin/nsenter',
    where: { kind: 'container', name: 'web' },
    since: began,
    did: [{ what: 'leave', at: began }],
  });
  const box = { containers: [{ name: 'web', image: 'nginx', since: began - 60 }] };
  const how = (look: Look) =>
    found(look).map((f) => `${f.code}${f.unseen ? ' unseen' : ''}${f.facts.ended ? ' over' : ''}`);

  it('doesn’t end what only it had seen: nobody can say now', () => {
    expect(how(after([paid], 5))).toEqual(['mining_pool unseen']);
    expect(how(after([escaped], 5, box))).toEqual(['container_escape unseen']);
    // For a week from its start, or until somebody answers.
    expect(how(after([paid], 6 * 24 * 60))).toEqual(['mining_pool unseen']);
    expect(how(after([paid], 8 * 24 * 60))).toEqual([]);
    const [f] = found(after([paid], 5));
    expect(how({ ...after([paid], 5), expected: new Map([[f!.about[0]!, NOW]]) })).toEqual([]);
  });

  it('ends what the process list shows, and what one that went on had seen', () => {
    // It would have told that one again at once.
    const temp = program({ path: '/tmp/a', is: ['temp'], since: began });
    expect(how(after([temp], 5))).toEqual([]);
    const same = after([paid], 5);
    same.machines[0]!.report!.watch = { since: unix(ago(3)) };
    expect(how(same)).toEqual([]);
    const deed = after([escaped], 5, box);
    deed.machines[0]!.report!.watch = { since: unix(ago(3)) };
    expect(how(deed)).toEqual(['container_escape over']);
  });

  it('sees nothing again where only starts are seen', () => {
    const temp = program({ path: '/tmp/a', is: ['temp'], since: began });
    const look = after([temp], 5, { looked: { ...web1.looked, programs: 'started' } });
    expect(how(look)).toEqual(['run_from_tmp unseen']);
  });

  it('ends what the start of the machine ended, or the end of its container', () => {
    const later = (change: (r: StoredReport) => void, p = escaped) => {
      const look = after([p], 5, box);
      change(look.machines[0]!.report!);
      return found(look).map((f) => f.facts.ended ?? 'open');
    };
    const boot = unix(NOW) + 60;
    expect(later((r) => (r.watch = { since: boot + 60, boot }))).toEqual([
      new Date(boot * 1000).toISOString(),
    ]);
    expect(later((r) => (r.containers = []))).toEqual([
      ago(0).toISOString().replace('12:00', '12:05'),
    ]);
    expect(later((r) => (r.containers = [{ name: 'web', since: boot }]))).toEqual([
      new Date(boot * 1000).toISOString(),
    ]);
    expect(later(() => {})).toEqual(['open']);
    expect(later((r) => (r.watch = { since: boot + 60, boot }), paid)).toEqual([]);
  });

  it('says that a container stands still, also of what it no longer knows in it', () => {
    const look = after([escaped], 5, box);
    look.machines[0]!.report!.containers![0]!.paused = true;
    expect(found(look)).toMatchObject([{ unseen: true, facts: { paused: true } }]);
  });

  it('doesn’t call over what had no room in a full list', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      program({
        path: `/opt/${'abcdefghij'[i % 10]}${'klmnop'[Math.floor(i / 10)]}`,
        since: began,
      }),
    );
    const full = after([paid], 5);
    full.machines[0]!.report = { ...full.machines[0]!.report!, watch: { since: unix(ago(3)) } };
    expect(how(full)).toEqual([]);
    full.machines[0]!.report.programs = many;
    expect(how(full)).toEqual(['mining_pool unseen']);
  });
});

describe('what a program did', () => {
  const did = (what: string, file?: string) => ({
    did: [{ what, ...(file ? { file } : {}), at: min(3) }],
  });
  const login = { where: { kind: 'login' }, from: { user: 'ana', addr: '203.0.113.7' } };

  it('reading passwords is odd, but not of somebody who logged in as usual', () => {
    stays(on([program({ path: '/opt/k', ...did('read', 'shadow') })]), ['secrets_read odd']);
    stays(on([program({ path: '/usr/bin/cat', ...did('read', 'shadow'), ...login })]), []);
    stays(
      on([program({ path: '/usr/bin/cat', ...did('read', 'shadow'), where: { kind: 'login' } })]),
      [],
    );
  });

  it('a job that reads its own token does what it has one for', () => {
    const p = program({ path: '/bin/busybox', ...did('read', 'token') });
    stays(inPod([{ ...p, where: pod }]), ['secrets_read odd']);
    for (const kind of ['Job', 'CronJob'])
      stays(inPod([{ ...p, where: { ...pod, kind, name: 'nightly' } }]), []);
    // Not what else it may read.
    const key = program({ path: '/bin/busybox', ...did('read', 'ssh-key') });
    stays(inPod([{ ...key, where: { ...pod, kind: 'CronJob', name: 'nightly' } }]), [
      'secrets_read odd',
    ]);
  });

  it('"Yes, it’s ours" holds for the next time too, "it’s dealt with" doesn’t', () => {
    const read = (at: number) =>
      on([program({ path: '/opt/k', did: [{ what: 'read', file: 'shadow', at }] })]);
    const [f] = found(read(min(3)));
    const ours = new Map(covers(f!.about, 'ours').map((a) => [a, NOW]));
    const done = new Map(covers(f!.about, 'done').map((a) => [a, NOW]));
    expect(said({ ...read(min(3)), expected: ours })).toEqual([]);
    expect(said({ ...read(min(1)), expected: ours })).toEqual([]);
    expect(said({ ...read(min(3)), expected: done })).toEqual([]);
    expect(said({ ...read(min(1)), expected: done })).toEqual(['secrets_read odd']);
  });

  it('wiping the login logs is always told, others not in an ordinary login', () => {
    stays(on([program({ path: '/usr/bin/truncate', ...did('wipe', 'wtmp'), ...login })]), [
      'logs_wiped odd',
    ]);
    stays(on([program({ path: '/usr/bin/truncate', ...did('wipe', 'syslog'), ...login })]), []);
    stays(on([program({ path: '/usr/bin/truncate', ...did('wipe', 'syslog') })]), [
      'logs_wiped odd',
    ]);
  });

  it('says once that a login log was emptied, with who did it', () => {
    const changes = { wiped: [{ file: 'wtmp', at: min(2) }] };
    const wiped = [program({ path: '/usr/bin/truncate', ...did('wipe', 'wtmp'), ...login })];
    stays(on(wiped, {}, { changes }), ['logs_wiped odd']);
    // The next day the agent has forgotten the program, and the finding goes on alone.
    const look = aMinuteLater(on(wiped, {}, { changes }));
    const later = {
      ...look,
      now: new Date(NOW.getTime() + 2 * DAY),
      machines: on([], {}, { changes }).machines,
    };
    expect(said(later)).toEqual(['logs_wiped odd']);
    expect(said(on([], {}, { changes }))).toEqual(['login_log_emptied odd']);
  });

  it('attacking others is a break-in', () => {
    const scan = { did: [{ what: 'scan', port: 22, n: 80, at: min(3) }] };
    stays(on([program({ path: '/opt/k', ...scan })]), ['attacking_others break-in']);
    expect(found(on([program({ path: '/opt/k', ...scan })]))[0]!.facts).toMatchObject({
      port: 22,
      n: 80,
    });
  });

  it('stepping out of a container is a break-in, of one with full power odd', () => {
    const out = program({
      path: '/usr/bin/nsenter',
      where: { kind: 'container', name: 'web' },
      ...did('leave'),
    });
    const box = (over: object) => ({ containers: [{ name: 'web', image: 'nginx', ...over }] });
    stays(on([out], {}, box({})), ['container_escape break-in']);
    expect(said(on([out], {}, box({ privileged: true })))).toContain('container_escape odd');
    // One that is gone by now: nobody knows what it was allowed to do.
    stays(on([out], {}, box({ name: 'other' })), ['container_escape odd']);
    stays(inPod([{ ...out, where: pod }]), ['container_escape break-in']);
    const powerful = kube(
      { workloads: [{ namespace: 'shop', kind: 'Deployment', name: 'api', privileged: ['api'] }] },
      { workloads: inPod([]).workloads },
      { programs: [{ ...out, where: pod }] },
    );
    expect(said(powerful)).toEqual(['container_escape odd', 'container_privileged fix']);
    const system = { ...pod, namespace: 'kube-system' };
    expect(said(inPod([{ ...out, where: system }]))).toEqual([]);
  });

  it('a container that asks the cloud for its keys is odd, a machine isn’t', () => {
    const to = [{ addr: '169.254.169.254', port: 80, what: 'cloud', at: min(3) }];
    stays(inPod([program({ path: '/usr/bin/curl', where: pod, to })]), ['cloud_keys odd']);
    expect(said(on([program({ path: '/usr/bin/curl', to })]))).toEqual([]);
  });

  it('Tor is odd', () => {
    const to = [{ addr: OUT, port: 9001, what: 'tor', at: min(3) }];
    stays(on([program({ path: '/usr/bin/tor', to })]), ['tor odd']);
  });
});

describe('a container made through Docker’s open port', () => {
  const box = {
    name: 'relaxed_noyce',
    image: 'alpine',
    root: true,
    privileged: true,
    from: { addr: OUT, port: 2375 },
    since: min(9),
  };

  it('is a break-in, and isn’t to be made safer', () => {
    stays(on([], {}, { containers: [box] }), ['docker_api_open break-in']);
    expect(found(on([], {}, { containers: [{ ...box, paused: true }] }))).toMatchObject([
      { key: 'web-1 2375 relaxed_noyce', facts: { used: true, addr: OUT, paused: true } },
    ]);
  });

  it('is somebody’s own from a private address, or after they said so', () => {
    const own = { ...box, from: { addr: '10.0.0.4', port: 2375 } };
    const want = ['container_privileged fix', 'container_root fix'];
    expect(said(on([], {}, { containers: [own] }))).toEqual(want);
    const expected = new Map([['door web-1 198.51.0.0/16', NOW]]);
    expect(said(on([], { expected }, { containers: [box] }))).toEqual(want);
  });
});

describe('what an agent couldn’t look at', () => {
  const state = (looked: Record<string, string>, over: Partial<StoredReport> = {}) =>
    judge(servers({ looked: { ...web1.looked, ...looked }, ...over })).checks;

  it('without the kernel’s help the process list shows some of it', () => {
    const none = {
      reads: 'no-ebpf',
      wipes: 'no-ebpf',
      escapes: 'no-ebpf',
      pools: 'no-ebpf',
      tor: 'no-ebpf',
    };
    const rest: Record<string, string> = { ...web1.looked };
    delete rest.hidden;
    const got = judge(servers({ looked: { ...rest, ...none, programs: 'swept' } })).checks;
    const at = (why: string) => ({ state: 'blind', blind: [{ why, nodes: ['web-1'] }] });
    for (const code of ['run_from_tmp', 'run_memory_only', 'mining', 'fake_kernel_name'])
      expect(got[code], code).toMatchObject({ state: 'fine' });
    for (const code of [
      'reverse_shell',
      'server_shell',
      'attacking_others',
      'process_hidden',
      'tor',
      'secrets_read',
    ])
      expect(got[code], code).toMatchObject(at('no-ebpf'));
  });

  it('says so when more happened at once than the kernel tells', () => {
    const got = state({ programs: 'busy', reads: 'busy' });
    const busy = { state: 'blind', blind: [{ why: 'busy', nodes: ['web-1'] }] };
    expect(got.reverse_shell).toMatchObject(busy);
    expect(got.secrets_read).toMatchObject(busy);
    // What goes on is in the process list all the same, and a finding stays one.
    expect(got.run_from_tmp).toEqual({ state: 'fine' });
    const look = on([
      program({ path: '/usr/bin/dash', is: ['tied'], tied: { addr: OUT, port: 1 } }),
    ]);
    look.machines[0]!.report!.looked!.programs = 'busy';
    expect(judge(look).checks.reverse_shell).toMatchObject({ ...busy, state: 'found' });
  });

  it('says so of an old kernel, an old agent and an older backend', () => {
    expect(state({ programs: 'started' }).run_from_tmp).toMatchObject({
      blind: [{ why: 'started' }],
    });
    expect(state({ pools: 'no-names' }).mining_pool).toMatchObject({
      blind: [{ why: 'no-names' }],
    });
    expect(state({}, { v: 2 }).run_from_tmp).toMatchObject({ blind: [{ why: 'old-agent' }] });
    // The agent looked, but the backend before this one dropped what it saw.
    expect(state({}, { kept: undefined }).run_from_tmp).toMatchObject({
      blind: [{ why: 'waiting' }],
    });
  });

  it('doesn’t ask for containers where there are none', () => {
    const got = state({ containers: 'absent' });
    for (const code of ['exec_not_in_image', 'container_shell', 'cloud_keys', 'container_escape'])
      expect(got[code], code).toEqual({ state: 'none' });
  });
});

it('a name without what changes', () => {
  for (const [path, want] of [
    ['/tmp/go-build2839472/b001/exe/main', '/tmp/go-build*/b*/exe/main'],
    ['/tmp/tmp.Xy7ZabQwEr/run', '/tmp/tmp.*/run'],
    ['/tmp/.mount_CursorXy7Zab/usr/bin/cursor', '/tmp/.mount_*/usr/bin/cursor'],
    ['/usr/bin/python3.12', '/usr/bin/python*.*'],
    ['/run/x/0f3c9a1e-22aa-4b6b-9c1d-001122334455/tool', '/run/x/*/tool'],
    ['/tmp/.x', '/tmp/.x'],
    ['/tmp/MyProgram', '/tmp/MyProgram'],
    ['/home/***/tool', '/home/***/tool'],
  ])
    expect(shapeOf(path!), path).toBe(want);
});
