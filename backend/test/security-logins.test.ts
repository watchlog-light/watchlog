// SPDX-License-Identifier: AGPL-3.0-only
// Who got in, and what changed (SPEC §4.20, ADR-352 to ADR-354), as the pure judge weighs it: for
// each check one look that must find it and the ordinary one that must stay quiet; learning; what
// goes on for 7 days; what "Yes, it's ours" covers.
import { describe, expect, it } from 'vitest';
import type { SecurityCode } from '@watchlog/security-words';
import { networkOf } from '../src/modules/security/address.js';
import { judge, type Look, type Machine } from '../src/modules/security/evaluate.js';
import type { ReportedChanges, ReportedLogin } from '../src/modules/security/report.js';
import {
  aMinuteLater,
  ago,
  DAY,
  kube,
  machine,
  node1,
  NOW,
  quiet,
  servers,
  stored,
  web1,
} from './security-looks.js';

const HOUR = DAY / 24;
const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const before = (hours: number) => unix(new Date(NOW.getTime() - hours * HOUR));
const at = (seconds: number) => new Date(seconds * 1000).toISOString();

const HOME = '203.0.113.9';
const OFFICE = '198.51.100.20';
const KEY = 'SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g';
const login = (over: Partial<ReportedLogin> = {}): ReportedLogin => ({
  user: 'ana',
  addr: HOME,
  way: 'key',
  key: KEY,
  first: before(3),
  last: before(2),
  ...over,
});
const known = (...keys: string[]) =>
  new Map(keys.map((k) => [k, { firstSeen: ago(20), known: true }]));
/** ana logs in with a key, from the office. */
const usual = known('login ana 198.51.0.0/16', 'way ana key', 'root web-1', 'root node-1');

const logins = (its: ReportedLogin[], over: Partial<Look> = {}, m: Partial<Machine> = {}) =>
  servers({ logins: its }, { seen: usual, ...over }, m);
const changes = (its: ReportedChanges, over: Partial<Look> = {}, m: Partial<Machine> = {}) =>
  servers({ changes: its }, over, m);

const AREAS =
  /^(login_|ssh_key|user_|cron_|service_new|ld_|kernel_module|system_file|sshd|sudoers|security_|dns)/;
const codes = (look: Look) =>
  judge(look)
    .findings.filter((f) => AREAS.test(f.code))
    .map((f) => `${f.level} ${f.code} ${f.key}`)
    .sort();
/**
 * What a look finds in the two areas: "level code key". The worker looks again each minute, with
 * what it saw and found by then in the database: the same report must go on saying the same.
 */
const found = (look: Look) => {
  const now = codes(look);
  const next = aMinuteLater(look);
  expect(codes(next), 'a minute later').toEqual(now);
  expect(codes(aMinuteLater(next)), 'two minutes later').toEqual(now);
  return now;
};
const facts = (look: Look, code: SecurityCode) =>
  judge(look).findings.find((f) => f.code === code)?.facts;
const about = (look: Look, code: SecurityCode) =>
  judge(look).findings.find((f) => f.code === code)?.about;
/** The same look days later, with what was found stored. */
const later = (look: Look, days: number, over: Partial<Look> = {}): Look => ({
  ...look,
  now: new Date(look.now.getTime() + days * DAY),
  open: stored(look),
  ...over,
});
/** Every finding answered with "Yes, it's ours" now. */
const answered = (look: Look): ReadonlyMap<string, Date> =>
  new Map(judge(look).findings.flatMap((f) => f.about.map((a) => [a, look.now] as const)));

describe('logins', () => {
  it('from the network an account always uses: nothing; from another: odd', () => {
    expect(found(logins([login({ addr: OFFICE })]))).toEqual([]);
    const look = logins([login({ first: before(3), last: before(1) })]);
    expect(found(look)).toEqual(['odd login_new_network web-1 ana 203.0.0.0/16']);
    expect(facts(look, 'login_new_network')).toEqual({
      node: 'web-1',
      user: 'ana',
      addr: HOME,
      way: 'key',
      key: KEY,
      at: at(before(3)),
    });
    expect(judge(look).seen).toContainEqual({
      kind: 'login',
      key: 'ana 203.0.0.0/16',
      known: false,
    });
  });
  it('another address of the same provider, a tunnel on the machine itself, a new colleague in the office', () => {
    expect(found(logins([login({ addr: '198.51.7.7' })]))).toEqual([]);
    expect(found(logins([login({ addr: '127.0.0.1' }), login({ addr: '::1' })]))).toEqual([]);
    expect(found(logins([login({ user: 'eva', addr: OFFICE })]))).toEqual([]);
    // Someone new from a network nobody uses is worth a look.
    expect(found(logins([login({ user: 'eva' })]))).toEqual([
      'odd login_new_network web-1 eva 203.0.0.0/16',
    ]);
  });
  it('a new colleague who comes from the office first, and from somewhere else later', () => {
    const eva = (addr: string, hours: number) =>
      login({ user: 'eva', addr, first: before(hours), last: before(hours) });
    const first = logins([eva(OFFICE, 2)]);
    expect(found(first)).toEqual([]);
    const next = aMinuteLater(aMinuteLater(first));
    const both = [eva(OFFICE, 2), eva(HOME, 0)];
    const later = logins(both, { now: next.now, seen: next.seen, open: next.open });
    // Only the other network is news, on this look and on every next one.
    expect(found(later)).toEqual(['odd login_new_network web-1 eva 203.0.0.0/16']);
    // Both within one look: the same.
    expect(found(logins(both))).toEqual(['odd login_new_network web-1 eva 203.0.0.0/16']);
  });
  it('a network known on one server is known on the next', () => {
    const look = logins([login({ addr: OFFICE })]);
    look.machines.push(machine({ ...web1, logins: [login({ addr: OFFICE })] }, { node: 'web-2' }));
    expect(found(look)).toEqual([]);
  });
  it('root: a known network on a server it was on before is nothing', () => {
    const root = (addr: string, seen = usual) => logins([login({ user: 'root', addr })], { seen });
    const seen = new Map([...usual, ...known('login root 198.51.0.0/16')]);
    expect(found(root(OFFICE, seen))).toEqual([]);
    expect(found(root(HOME, seen))).toEqual(['odd login_root web-1 203.0.0.0/16']);
    seen.delete('root web-1');
    expect(found(root(OFFICE, seen))).toEqual(['odd login_root web-1 198.51.0.0/16']);
    expect(about(root(OFFICE, seen), 'login_root')).toEqual(['root web-1']);
    expect(about(root(HOME, seen), 'login_root')).toEqual([
      'login root 203.0.0.0/16',
      'root web-1',
    ]);
  });
  it('a password where a key is usual; not for an account that never had a key', () => {
    const password = login({ addr: OFFICE, way: 'password', key: undefined });
    expect(found(logins([password]))).toEqual(['odd login_password_unusual web-1 ana']);
    expect(found(logins([password], { seen: known('login ana 198.51.0.0/16') }))).toEqual([]);
    const both = new Map([...usual, ...known('way ana password')]);
    expect(found(logins([password], { seen: both }))).toEqual([]);
  });
  it('one login is one finding: a password from a new network says only that', () => {
    expect(found(logins([login({ way: 'password', key: undefined })]))).toEqual([
      'odd login_new_network web-1 ana 203.0.0.0/16',
    ]);
  });
});

describe('a login after many wrong passwords', () => {
  const guessed = (over: Partial<ReportedLogin> = {}) =>
    login({ way: 'password', key: undefined, wrong: 214, last: before(1) + 7, ...over });
  it('from a stranger: a sign of a break-in, with when and how many', () => {
    const look = logins([guessed()]);
    expect(found(look)).toEqual([`break-in login_after_guessing web-1 ana ${HOME}`]);
    expect(facts(look, 'login_after_guessing')).toMatchObject({
      wrong: 214,
      at: at(before(1) + 7),
      way: 'password',
    });
    // Its network never becomes usual.
    expect(judge(look).seen.filter((s) => s.kind !== 'port')).toEqual([]);
  });
  it('somebody who forgot the password: ten wrong ones from the office, or nine from anywhere', () => {
    expect(found(logins([guessed({ addr: OFFICE, wrong: 12 })]))).toEqual([
      `odd login_after_guessing web-1 ana ${OFFICE}`,
    ]);
    expect(found(logins([guessed({ addr: '10.0.0.7', wrong: 12 })]))).toEqual([
      'odd login_after_guessing web-1 ana 10.0.0.7',
    ]);
    expect(found(logins([guessed({ addr: OFFICE, wrong: 9 })]))).toEqual([
      'odd login_password_unusual web-1 ana',
    ]);
    // With a key nothing was guessed.
    expect(found(logins([guessed({ addr: OFFICE, way: 'key' })]))).toEqual([]);
  });
  it('while it learns, only what no hand types: a hundred', () => {
    const fresh = { seen: new Map(), startedAt: ago(2), loginsAt: ago(2) };
    expect(found(logins([guessed({ wrong: 40 })], fresh))).toEqual([]);
    expect(found(logins([guessed({ wrong: 100 })], fresh))).toEqual([
      `break-in login_after_guessing web-1 ana ${HOME}`,
    ]);
  });
  it('the stranger logs in again: still the one finding', () => {
    const look = logins([guessed(), login({ first: before(0.5), last: before(0.2) })]);
    expect(found(look)).toEqual([`break-in login_after_guessing web-1 ana ${HOME}`]);
    // A day later the log no longer has the first one.
    const next = later(logins([guessed()]), 1);
    next.machines[0]!.report!.logins = [login({ first: before(-20), last: before(-21) })];
    expect(found(next)).toEqual([`break-in login_after_guessing web-1 ana ${HOME}`]);
  });
  it('"it wasn’t us, and it’s dealt with" covers that login, and what came before the answer', () => {
    const look = logins([guessed(), login({ user: 'ana', last: before(0.2) })]);
    const [first] = about(look, 'login_after_guessing')!;
    const expected = new Map([
      [first!, NOW],
      ['bad ana 203.0.0.0/16', NOW],
    ]);
    expect(found({ ...look, expected })).toEqual([]);
    expect(judge({ ...look, expected }).checks.login_after_guessing).toMatchObject({ ours: 1 });
    // They come back: new again.
    const back = { ...look, expected, now: new Date(NOW.getTime() + HOUR) };
    back.machines = [machine({ ...web1, logins: [guessed({ wrong: 300, last: before(-0.5) })] })];
    expect(found(back)).toEqual([`break-in login_after_guessing web-1 ana ${HOME}`]);
  });
});

describe('who is turned away', () => {
  const tried = (n: number) => ({ ...quiet, hours: [n, ...quiet.hours.slice(1)] });
  const open = { ssh: { ...web1.ssh!, password: 'yes' } };
  const look = (n: number, report: object, its: ReportedLogin[] = [], seen = usual) =>
    servers({ ...report, logins: its }, { seen }, { tries: tried(n) });
  it('is only worth a line where a password would let them in', () => {
    expect(found(look(4813, open))).toEqual(['fix login_guessing web-1']);
    expect(facts(look(4813, open), 'login_guessing')).toMatchObject({ n: 4813, none: true });
    expect(found(look(4813, {}))).toEqual([]);
    expect(found(look(19, open))).toEqual([]);
  });
  it('"none worked" isn’t said while a password login is somebody’s we don’t know', () => {
    const password = login({ way: 'password', key: undefined });
    expect(facts(look(100, open, [password]), 'login_guessing')).not.toHaveProperty('none');
    const seen = known('login ana 203.0.0.0/16', 'way ana password');
    expect(facts(look(100, open, [password], seen), 'login_guessing')).toHaveProperty('none');
    expect(
      facts(look(100, open, [{ ...password, wrong: 30 }], seen), 'login_guessing'),
    ).not.toHaveProperty('none');
  });
  it('an agent that hasn’t said, or can’t read the log, is never fine', () => {
    for (const [tries, why] of [
      [null, 'waiting'],
      [{ ...quiet, looked: 'no-log' }, 'no-log'],
    ] as const)
      expect(judge(servers({}, {}, { tries })).checks.login_guessing).toEqual({
        state: 'blind',
        blind: [{ why, nodes: ['web-1'] }],
      });
    expect(
      judge(servers({}, {}, { tries: { ...quiet, looked: 'absent' } })).checks.login_guessing,
    ).toEqual({ state: 'none' });
  });
});

describe('what changed on a machine: found when it is new, quiet when it explains itself', () => {
  const since = before(3);
  const S = at(since);
  const id = 'a1b2';
  // [code, what is there, the finding, its facts, ordinary twins]
  const table: [SecurityCode, ReportedChanges, string, object, ReportedChanges[]][] = [
    [
      'ssh_key_new',
      {
        keys: [
          {
            id,
            name: 'deploy',
            type: 'ED25519',
            print: KEY,
            line: 3,
            file: 'authorized_keys',
            since,
          },
        ],
      },
      'odd ssh_key_new web-1 a1b2',
      { user: 'deploy', type: 'ED25519', print: KEY, line: 3, file: 'authorized_keys', since: S },
      [{ keys: [{ id, type: 'ED25519', print: KEY, line: 3 }] }],
    ],
    [
      'user_new',
      { users: [{ id, name: 'eva', since }] },
      'odd user_new web-1 a1b2',
      { user: 'eva', since: S },
      [{ users: [{ id }] }, { users: [{ id, name: 'postgres', since, pkg: true }] }],
    ],
    [
      'user_admin',
      { admins: [{ id, name: 'eva', group: 'docker', since }] },
      'odd user_admin web-1 a1b2',
      { user: 'eva', group: 'docker', since: S },
      [{ admins: [{ id, group: 'sudo' }] }],
    ],
    [
      'cron_downloads',
      { jobs: [{ id, name: 'curl', source: '/etc/cron.d/x', how: 'runs', since }] },
      'break-in cron_downloads web-1 a1b2',
      { name: 'curl', file: '/etc/cron.d/x', how: 'runs', since: S },
      [{ jobs: [{ id, name: 'wget', source: '/etc/cron.d/geo', how: 'saves' }] }],
    ],
    [
      'service_new',
      { units: [{ name: 'shop.service', since }] },
      'odd service_new web-1 shop.service',
      { name: 'shop.service', since: S },
      [{ units: [{ name: 'shop.service' }] }],
    ],
    [
      'ld_preload',
      { preload: { id, file: '/usr/lib/x.so', since } },
      'break-in ld_preload web-1 a1b2',
      { file: '/usr/lib/x.so', since: S },
      [{}, { preload: { id, file: '/usr/lib/libjemalloc.so.2', known: true } }],
    ],
    [
      'kernel_module_new',
      { modules: [{ name: 'nvidia' }, { name: 'x', since }] },
      'odd kernel_module_new web-1 x',
      { name: 'x', since: S },
      [{ modules: [{ name: 'zfs' }] }],
    ],
    [
      'system_file_replaced',
      { files: [{ id, file: '/usr/bin/ps', package: 'procps', watched: true, since }] },
      'break-in system_file_replaced web-1 a1b2',
      { file: '/usr/bin/ps', package: 'procps', os: 'ubuntu', since: S },
      [{ files: [] }],
    ],
    [
      'sshd_config_changed',
      { ssh: { id, since, moved: ['permitrootlogin'] } },
      'odd sshd_config_changed web-1 a1b2',
      { moved: ['permitrootlogin'], os: 'ubuntu', since: S },
      [{ ssh: { id } }, { ssh: { id, since, pkg: true } }],
    ],
    [
      'sudoers_changed',
      { sudo: { id, n: 3, free: 1, since, was: { n: 2, free: 0 } } },
      'odd sudoers_changed web-1 a1b2',
      { n: 3, free: 1, was: { n: 2, free: 0 }, since: S },
      [{ sudo: { id, n: 3, free: 1 } }, { sudo: { id, n: 3, free: 1, since, pkg: true } }],
    ],
    [
      'login_log_emptied',
      { wiped: [{ file: 'auth.log', at: since }] },
      `odd login_log_emptied web-1 auth.log ${since}`,
      { file: 'auth.log', at: S },
      [{ wiped: [] }],
    ],
    [
      'security_service_stopped',
      { guards: { n: 1, stopped: [{ name: 'fail2ban', at: since }] } },
      'odd security_service_stopped web-1 fail2ban',
      { name: 'fail2ban', at: S },
      [{ guards: { n: 2, stopped: [] } }],
    ],
    [
      'dns_changed',
      { dns: { id, servers: ['203.0.113.0/24'], since } },
      'odd dns_changed web-1 a1b2',
      { servers: ['203.0.113.0/24'], since: S },
      [{ dns: { id, servers: ['Cloudflare'] } }, { dns: { id, servers: [], given: true, since } }],
    ],
  ];
  it.each(table)('%s', (code, there, expected, its, twins) => {
    const look = changes(there);
    expect(found(look)).toEqual([expected]);
    expect(facts(look, code)).toEqual({ node: 'web-1', ...its });
    for (const twin of twins) expect(found(changes(twin)), JSON.stringify(twin)).toEqual([]);
    // The same on a node of a cluster.
    const node = kube({}, {}, { changes: there });
    expect(found(node)).toEqual([expected.replace('web-1', 'node-1')]);
    // "Yes, it's ours" covers it, and it is counted.
    const said = { ...look, expected: answered(look) };
    expect(found(said)).toEqual([]);
    expect(judge(said).checks[code]).toMatchObject({ state: 'fine', ours: 1 });
    // While it learns, what comes is normal, unless it is a sign of a break-in by itself.
    const learning = found(changes(there, { changesAt: ago(3) }));
    const always = expected.startsWith('break-in') || /emptied|stopped/.test(code);
    expect(learning).toEqual(always ? [expected] : []);
    // And 7 days later it is known: not a sign of a break-in, which stays.
    const old = later(look, 7.5);
    expect(found(old)).toEqual(expected.startsWith('break-in') ? [expected] : []);
  });

  it('what is there at the first look is odd when it is a sign of a break-in, and has no time', () => {
    const there: ReportedChanges = {
      jobs: [{ id: 'j', name: 'x', source: 'user crontab', how: 'temp' }],
      admins: [{ id: 'a', group: 'uid0', name: 'toor', since: before(0.05) }],
      preload: { id: 'p', file: '/usr/lib/x.so' },
      files: [{ id: 'f', file: '/usr/bin/ps', package: 'procps' }],
    };
    const look = changes(there, {}, { changesAt: new Date(NOW.getTime() - 5 * 60_000) });
    expect(found(look)).toEqual([
      'odd cron_downloads web-1 j',
      'odd ld_preload web-1 p',
      'odd system_file_replaced web-1 f',
      'odd user_admin web-1 a',
    ]);
    for (const f of judge(look).findings)
      if (AREAS.test(f.code)) expect(f.facts.before, f.code).toBe(true);
    // It stays that way: nobody has said it is theirs.
    expect(found(later(look, 40))).toHaveLength(4);
  });

  it('a second root is a sign of a break-in; a new user who is an admin at once is one finding', () => {
    expect(found(changes({ admins: [{ id: 'a', group: 'uid0', name: 'toor', since }] }))).toEqual([
      'break-in user_admin web-1 a',
    ]);
    const both = changes({
      users: [{ id: 'u', name: 'eva', since }],
      admins: [{ id: 'a', group: 'sudo', name: 'eva', since }],
    });
    expect(found(both)).toEqual(['odd user_admin web-1 a']);
    expect(facts(both, 'user_admin')).toMatchObject({ user: 'eva', made: true });
    expect(found({ ...both, expected: answered(both) })).toEqual([]);
  });

  it('a break-in stays one when the agent forgets, and so does what is new', () => {
    const there: ReportedChanges = {
      jobs: [{ id: 'j', name: 'x', source: '/etc/cron.d/x', how: 'runs', since }],
      keys: [{ id: 'k', name: 'root', type: 'RSA', print: KEY, line: 1, root: true, since }],
    };
    const first = kube({}, {}, { changes: there });
    const lines = ['break-in cron_downloads node-1 j', 'odd ssh_key_new node-1 k'];
    expect(found(first)).toEqual(lines);
    // A new pod of the agent: nothing is new to it, and names aren't told.
    const next = later(first, 1);
    next.machines = [
      machine(
        {
          ...node1,
          changes: {
            jobs: [{ id: 'j', name: 'x', source: '/etc/cron.d/x', how: 'runs' }],
            keys: [{ id: 'k', type: 'RSA', print: KEY, line: 1, root: true }],
          },
        },
        { node: 'node-1' },
      ),
    ];
    expect(found(next)).toEqual(lines);
    expect(facts(next, 'ssh_key_new')).toEqual(facts(first, 'ssh_key_new'));
    // The key is taken out: gone. The job as well.
    next.machines = [machine({ ...node1, changes: { keys: [] } }, { node: 'node-1' })];
    expect(found(next)).toEqual([]);
  });

  it('a key, a service or a module that another server has for long is no news here', () => {
    const there: ReportedChanges = {
      keys: [{ id: 'k', name: 'ana', type: 'RSA', print: KEY, line: 1, since }],
      units: [{ name: 'shop.service', since }],
      modules: [{ name: 'zfs', since }],
    };
    const has: ReportedChanges = {
      keys: [{ id: 'z', type: 'RSA', print: KEY, line: 9 }],
      units: [{ name: 'shop.service' }],
      modules: [{ name: 'zfs' }],
    };
    const look = (other: ReportedChanges, changesAt = ago(30)) => {
      const l = changes(there);
      l.machines.push(machine({ ...web1, changes: other }, { node: 'web-2', changesAt }));
      return found(l).filter((f) => f.includes('web-1'));
    };
    expect(look(has)).toEqual([]);
    // One that has just been set up says nothing about how long.
    expect(look(has, ago(1))).toHaveLength(3);
    // On both since today: new on both.
    expect(look(there)).toHaveLength(3);
    // The same service that now runs what it downloads is another one.
    expect(look({ ...has, units: [{ name: 'shop.service', how: 'runs' }] })).toEqual([
      'odd service_new web-1 shop.service',
    ]);
  });
});

describe('a cluster’s CronJobs', () => {
  const job = (over: object = {}) => ({
    cronJobs: [
      {
        namespace: 'shop',
        name: 'geo',
        how: 'runs',
        createdAt: '2026-12-28T09:12:00Z',
        ...over,
      },
    ],
  });
  it('one that is new is odd, whatever it does; one that was there is not', () => {
    expect(found(kube(job()))).toEqual(['odd cron_downloads shop/geo runs']);
    expect(facts(kube(job()), 'cron_downloads')).toEqual({
      namespace: 'shop',
      name: 'geo',
      how: 'runs',
      since: NOW.toISOString(),
    });
    expect(found(kube(job(), { seen: known('cronjob shop/geo runs') }))).toEqual([]);
    expect(found(kube(job(), { changesAt: ago(2) }))).toEqual([]);
    expect(found(kube(job({ namespace: 'kube-system' })))).toEqual([]);
    // It used to save a file; now it runs it.
    expect(found(kube(job(), { seen: known('cronjob shop/geo saves') }))).toHaveLength(1);
  });
});

describe('what stays, and what could not be looked at', () => {
  it('a login stays for 7 days, or until it is answered, and learning starts it over', () => {
    const look = logins([login()]);
    const line = ['odd login_new_network web-1 ana 203.0.0.0/16'];
    const gone = (days: number, over: Partial<Look> = {}) => {
      const next = later(look, days, over);
      next.machines = [machine({ ...web1, logins: [] })];
      return found(next);
    };
    expect(gone(3)).toEqual(line);
    expect(gone(6.9)).toEqual(line);
    expect(gone(7)).toEqual([]);
    expect(gone(3, { expected: answered(look) })).toEqual([]);
    // Its server is gone from the fleet.
    const next = later(look, 1);
    next.machines = [machine({ ...web1 }, { node: 'web-9' })];
    expect(found(next)).toEqual([]);
    // It is silent: what was found is still there.
    next.machines = [machine(null, { blind: 'silent' })];
    expect(found(next)).toEqual(line);
  });
  it('learns for 7 days, each server on its own, a node for its first hour', () => {
    const its = [login()];
    expect(found(logins(its, { loginsAt: ago(6) }))).toEqual([]);
    expect(judge(logins(its, { loginsAt: ago(6) })).checks.login_new_network).toEqual({
      state: 'learning',
      until: new Date(ago(6).getTime() + 7 * DAY).toISOString(),
    });
    expect(found(logins(its, {}, { loginsAt: ago(6) }))).toEqual([]);
    const node = (loginsAt: Date) => {
      const l = kube({}, { seen: usual }, { logins: its });
      l.machines[0]!.loginsAt = loginsAt;
      return found(l);
    };
    expect(node(ago(1 / 48))).toEqual([]);
    expect(node(ago(1 / 12))).toEqual(['odd login_new_network node-1 ana 203.0.0.0/16']);
    // What is seen on a server that is new here isn't taught to the others.
    const seen = judge(logins(its, {}, { loginsAt: ago(1) })).seen;
    expect(seen).toContainEqual({ kind: 'login', key: 'ana 203.0.0.0/16', known: false });
  });
  it('an agent of 1.32.0 is too old for these, and the rest of its look counts', () => {
    const old = servers({ v: 1, looked: { ports: 'ok', ssh: 'ok' } });
    const { checks } = judge(old);
    for (const code of ['login_root', 'login_guessing', 'user_new', 'dns_changed'] as const)
      expect(checks[code], code).toEqual({
        state: 'blind',
        blind: [{ why: 'old-agent', nodes: ['web-1'] }],
      });
    expect(checks.ssh_password).toEqual({ state: 'fine' });
    expect(judge(kube({ v: 1, looked: {} })).checks.cron_downloads).toMatchObject({
      blind: [{ why: 'old-agent', nodes: [] }],
    });
  });
  it('homes that can’t be read are said, and what was read counts', () => {
    const look = changes(
      { keys: [{ id: 'k', name: 'root', type: 'RSA', print: KEY, line: 1, since: before(3) }] },
      {},
      {},
    );
    look.machines[0]!.report!.looked = { ...web1.looked, keys: 'partly' };
    expect(judge(look).checks.ssh_key_new).toEqual({
      state: 'found',
      blind: [{ why: 'partly', nodes: ['web-1'] }],
    });
    look.machines[0]!.report!.changes = {};
    expect(judge(look).checks.ssh_key_new!.state).toBe('blind');
  });
  it('no SSH there: nothing to look at', () => {
    const { checks } = judge(
      servers({ looked: { ...web1.looked, logins: 'absent', sshd: 'absent' } }),
    );
    expect(checks.login_after_guessing).toEqual({ state: 'none' });
    expect(checks.sshd_config_changed).toEqual({ state: 'none' });
  });
});

describe('"It’s on purpose"', () => {
  const redis = (login: string, name = 'redis') => ({
    ports: [
      { port: 6379, bound: 'all', kind: name, login, by: { kind: 'service', name: 'r.service' } },
    ],
  });
  it('covers that open door, not another one', () => {
    const look = servers(redis('none'), { seen: known('port web-1 r.service:6379') });
    const codes = (l: Look) => judge(l).findings.map((f) => f.code);
    expect(codes(look)).toEqual(['redis_open', 'firewall_off'].slice(0, 1));
    const expected = answered(look);
    expect([...expected.keys()]).toEqual(['fix redis_open web-1:6379']);
    expect(codes({ ...look, expected })).toEqual([]);
    expect(judge({ ...look, expected }).checks.redis_open).toEqual({ state: 'fine', ours: 1 });
    // PostgreSQL that faces the internet on purpose, and then lets anyone in.
    const pg = (login: string) =>
      servers(redis(login, 'postgres'), { seen: known('port web-1 r.service:6379') });
    const said = answered(pg('asks'));
    expect(codes({ ...pg('asks'), expected: said })).toEqual([]);
    expect(codes({ ...pg('none'), expected: said })).toEqual(['postgres_open']);
  });
  it('can’t be said of a missing update', () => {
    const look = servers({ os: { ...web1.os!, restart: 'kernel' } });
    expect(about(look, 'reboot_pending')).toEqual([]);
    expect(answered(look).has('')).toBe(false);
    const codes = judge({ ...look, expected: answered(look) }).findings.map((f) => f.code);
    expect(codes).toEqual(['reboot_pending']);
  });
});

it('a network is a /16, or a /32 of IPv6', () => {
  expect(networkOf('203.0.113.9')).toBe('203.0.0.0/16');
  expect(networkOf('::ffff:203.0.113.9')).toBe('203.0.0.0/16');
  expect(networkOf('2001:0db8:1::5')).toBe('2001:db8::/32');
});
