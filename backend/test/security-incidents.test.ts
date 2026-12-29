// SPDX-License-Identifier: AGPL-3.0-only
// Someone is inside (SPEC §4.20, ADR-357): when an incident opens and what belongs to it, how it
// goes on from look to look, and when it is over. The worker's rounds are played in memory, on
// what the agents would report.
import { storyOf, type AttackItem } from '@watchlog/security-words';
import { describe, expect, it } from 'vitest';
import { judge, type Look, type StoredReport } from '../src/modules/security/evaluate.js';
import {
  follow,
  settled,
  type Followed,
  type Incident,
} from '../src/modules/security/incidents.js';
import type { OpenFinding } from '../src/modules/security/judge.js';
import type { Program } from '../src/modules/security/report.js';
import { aroundOf } from '../src/modules/security/task.js';
import { attackAt, STRANGER, theirs, type Times } from './security-attack.js';
import { kube, NOW, servers, web1 } from './security-looks.js';

const MIN = 60_000;
const at = (min: number) => new Date(NOW.getTime() + min * MIN);
const unix = (min: number) => Math.floor(at(min).getTime() / 1000);

/** Ports that were always there. */
const PORTS = [
  'web-1 ssh.service:22',
  'web-2 ssh.service:22',
  'web-9 ssh.service:22',
  'kubelet:10250',
].map((p) => [`port ${p}`, { firstSeen: new Date(0), known: true }] as const);

/** The worker, one look after the other. */
class Worker {
  incident: Incident | null = null;
  /** The last look at it, also when that ended it. */
  last: Followed | null = null;
  readonly past: Followed[] = [];
  readonly expected = new Map<string, Date>();
  private open = new Map<string, OpenFinding>();
  private readonly seen = new Map<string, { firstSeen: Date; known: boolean }>();

  constructor(readonly fleet: (min: number) => Look) {}

  look(min: number): Followed | null {
    const now = at(min);
    const base = this.fleet(min);
    const l: Look = {
      ...base,
      now,
      inside: this.incident?.openedAt ?? null,
      seen: new Map([...PORTS, ...base.seen, ...this.seen]),
      open: this.open,
      expected: this.expected,
      over: new Map(
        this.past.flatMap((p) =>
          p.end === 'ours'
            ? []
            : p.items
                .filter((i) => i.link === 'sign' || i.link === 'linked')
                .map((i) => [i.id, p.quietSince!] as const),
        ),
      ),
    };
    const judged = judge(l);
    for (const s of judged.seen) {
      const id = `${s.kind} ${s.key}`;
      const was = this.seen.get(id);
      this.seen.set(id, { firstSeen: was?.firstSeen ?? now, known: !!was?.known || s.known });
    }
    const its = judged.findings.map((f) => {
      const id = `${f.code} ${f.key}`;
      return [id, { ...f, firstSeen: this.open.get(id)?.firstSeen ?? now }] as const;
    });
    this.open = new Map(its);
    this.last = follow(this.incident, [...this.open.values()], aroundOf(l));
    if (this.last?.end) {
      this.past.push({ ...this.last, quietSince: now });
      for (const i of this.last.items) {
        const f = this.open.get(i.id);
        if (f && settled(f, now)) this.open.delete(i.id);
      }
    }
    this.incident = this.last?.end ? null : this.last;
    return this.last;
  }

  story() {
    return storyOf(this.last!.items, { side: 'servers', name: 'prod', marks: this.last!.marks });
  }
  /** What it is made of: "sign mining". */
  parts(link?: AttackItem['link']) {
    return this.last!.items.filter((i) => !link || i.link === link).map((i) => i.code);
  }
  mark(id: string, min: number) {
    this.incident!.marks = { ...this.incident!.marks, [id]: { at: at(min).toISOString() } };
  }
  answer(code: string) {
    for (const f of this.open.values())
      if (f.code === code) for (const a of f.about) this.expected.set(a, new Date());
  }
}

// ------------------------------------------------------------------ the drawing's attack

const { miner: x } = theirs(unix);
/** The fleet's one server, attacked. */
const attack =
  (t: Times = {}) =>
  (min: number): Look => {
    const its = attackAt(min, unix, t);
    const report = { ...its, ports: [...web1.ports!, ...its.ports!] };
    const quietNow = min >= (t.silent ?? Infinity);
    return servers(
      report,
      {},
      { node: 'web-2', ...(quietNow ? { blind: 'silent', report: null } : {}) },
    );
  };
/** Every minute from `from` to `to`. */
const run = (w: Worker, from: number, to: number) => {
  for (let m = from; m <= to; m++) w.look(m);
  return w;
};

describe('an attack through an open port of Docker', () => {
  it('opens with the container and grows with what they do', () => {
    const w = new Worker(attack());
    expect(w.look(-1)).toBeNull();
    w.look(0);
    expect(w.last).toMatchObject({
      openedAt: at(0),
      changedAt: at(0),
      quietSince: null,
      end: null,
    });
    expect(w.parts('sign')).toEqual(['docker_api_open']);
    expect(w.parts('door')).toEqual(['docker_api_open']);
    run(w, 1, 6);
    expect(w.parts('sign').sort()).toEqual([
      'cron_downloads',
      'docker_api_open',
      'mining',
      'mining_pool',
      'run_from_tmp',
    ]);
    expect(w.parts('linked')).toEqual(['ssh_key_new']);
    expect(w.last).toMatchObject({ openedAt: at(0), changedAt: at(5), beganAt: at(0) });
    const s = w.story();
    expect(s.state).toBe('inside');
    expect(s.steps.map((x) => x.title.key)).toEqual([
      'do.freeze',
      'do.docker_port',
      'do.ssh_key_new',
      'do.cron_downloads',
      'do.move',
    ]);
    // Nothing new: no message.
    run(w, 7, 30);
    expect(w.last!.changedAt).toEqual(at(5));
  });

  it('ticks each step as the agent sees it, and is over with the last one', () => {
    const w = new Worker(attack({ frozen: 10, closed: 12, key: 14, job: 16 }));
    const done = () => w.story().steps.map((s) => s.done);
    run(w, -1, 9);
    expect(done()).toEqual([false, false, false, false, false]);
    w.look(10);
    expect(done()).toEqual([true, false, false, false, false]);
    expect(w.story()).toMatchObject({ state: 'was', done: 1 });
    // Their key is still there: they can come back.
    expect(w.last!.quietSince).toBeNull();
    run(w, 11, 16);
    expect(done()).toEqual([true, true, true, true, false]);
    expect(w.story()).toMatchObject({ state: 'out', done: 4 });
    expect(w.last).toMatchObject({ quietSince: at(16), end: null });

    w.mark(w.story().steps[4]!.id, 17);
    expect(w.look(17)).toMatchObject({ end: 'done' });
    // The container still stands there, frozen: that is no new attack.
    run(w, 18, 60);
    expect(w.last).toBeNull();
    expect(w.past).toHaveLength(1);
  });

  it('is a new one when they come back', () => {
    const w = new Worker(attack({ frozen: 10, closed: 12, key: 14, job: 16, unfrozen: 40 }));
    run(w, -1, 16);
    w.mark(w.story().steps[4]!.id, 17);
    run(w, 17, 39);
    expect(w.incident).toBeNull();
    w.look(40);
    expect(w.last).toMatchObject({ openedAt: at(40), changedAt: at(40), end: null });
    expect(w.parts('sign')).toContain('mining');
  });

  it('is over a day after the last of theirs was there', () => {
    const w = new Worker(attack({ removed: 10, closed: 12, key: 14, job: 16 }));
    run(w, -1, 16);
    expect(w.last).toMatchObject({ quietSince: at(16), end: null });
    expect(w.look(16 + 23 * 60)!.end).toBeNull();
    expect(w.look(16 + 24 * 60)!.end).toBe('quiet');
    expect(w.look(17 + 24 * 60)).toBeNull();
  });

  it('stays open as long as what they left is there, however long', () => {
    const w = new Worker(attack({ removed: 10, closed: 12, job: 16 }));
    run(w, -1, 16);
    for (const day of [1, 3, 8, 20]) {
      expect(w.look(day * 24 * 60)).toMatchObject({ quietSince: null, end: null });
      // An odd key is known after a week; not one that came with them.
      expect(w.story().steps.find((s) => s.title.key === 'do.ssh_key_new')!.done).toBe(false);
    }
    expect(w.story().text).toEqual({ key: 'story.back', values: { n: 1 } });
  });

  it('says that they are back when something runs again after an hour', () => {
    const w = new Worker(attack({ frozen: 10, closed: 12, key: 14, job: 16, unfrozen: 100 }));
    run(w, -1, 99);
    expect(w.last!.changedAt).toEqual(at(5));
    w.look(100);
    expect(w.last).toMatchObject({ quietSince: null, changedAt: at(100), openedAt: at(0) });
  });

  it('is over when somebody says that they left the server, and it is gone', () => {
    const w = new Worker(attack({ silent: 30 }));
    run(w, -1, 29);
    const [move] = w.story().steps.slice(-1);
    w.mark(move!.id, 30);
    expect(w.look(29)!.end).toBeNull();
    expect(w.look(30)!.end).toBe('done');
    expect(w.look(31)).toBeNull();
  });

  it('goes on while nobody hears from the server', () => {
    const w = new Worker(attack({ silent: 10 }));
    run(w, -1, 9);
    // The rows of a server that went silent stay open (task.ts, mayEnd); here they are gone.
    const before = w.incident!;
    const open = before.items.map((i) => ({ ...i, firstSeen: new Date(i.found) })) as never;
    const l = attack({ silent: 10 })(20);
    const after = follow(before, open, { ...aroundOf({ ...l, now: at(20) }) })!;
    expect(after.end).toBeNull();
    expect(storyOf(after.items, { side: 'servers', name: '' }).state).toBe('inside');
  });
});

// ------------------------------------------------------------------ what opens one

const program = (p: Partial<Program>): Program =>
  ({ path: '/usr/bin/x', is: [], where: { kind: 'login' }, since: unix(0), ...p }) as Program;
const login = (l: object) =>
  ({ user: 'root', addr: STRANGER, way: 'key', first: unix(0), last: unix(0), ...l }) as never;
const wiped = (file: string, from: object, min = 3) =>
  program({
    path: '/usr/bin/truncate',
    from,
    did: [{ what: 'wipe', file, at: unix(min) }],
  } as never);
const one = (report: Partial<StoredReport>, min = 5) => new Worker(() => servers(report)).look(min);
const home = { user: 'root', addr: STRANGER };

describe('what opens an incident', () => {
  it('is no odd thing alone', () => {
    expect(one({ logins: [login({})] })).toBeNull();
    expect(one({ programs: [wiped('auth.log', { user: 'ana', addr: '192.0.2.4' })] })).toBeNull();
  });

  it('is a strange login that empties the login log, not another log', () => {
    const its = one({ logins: [login({})], programs: [wiped('auth.log', home)] })!;
    expect(its.items.map((i) => `${i.link} ${i.code}`)).toEqual([
      'sign logs_wiped',
      'linked login_root',
    ]);
    for (const other of ['btmp', 'syslog'])
      expect(one({ logins: [login({})], programs: [wiped(other, home)] })).toBeNull();
    // Before it, or of somebody else.
    expect(
      one({ logins: [login({ first: unix(4), last: unix(4) })], programs: [wiped('wtmp', home)] }),
    ).toBeNull();
    expect(
      one({
        logins: [login({})],
        programs: [wiped('wtmp', { user: 'ana', addr: '192.0.2.4' })],
      }),
    ).toBeNull();
  });

  it('is a strange login that leaves a service which runs a temporary file', () => {
    const unit = (how?: string) =>
      ({
        logins: [login({})],
        changes: {
          units: [
            { name: 'dbus-x.service', since: unix(3), by: { from: home }, ...(how ? { how } : {}) },
          ],
        },
      }) as never;
    expect(
      one(unit('temp'))!
        .items.map((i) => i.code)
        .sort(),
    ).toEqual(['login_root', 'service_new']);
    // An administrator away from home who installs something.
    expect(one(unit())).toBeNull();
  });

  it('is a password that was guessed, until it is changed', () => {
    const w = new Worker(() =>
      servers({ logins: [login({ user: 'test', way: 'password', wrong: 212 })] }),
    );
    w.look(1);
    expect(w.parts('sign')).toEqual(['login_after_guessing']);
    expect(w.story().state).toBe('got_in');
    w.look(48 * 60);
    expect(w.last).toMatchObject({ quietSince: null, end: null });
    w.mark(w.story().steps.find((s) => s.kind === 'close')!.id, 48 * 60);
    expect(w.look(48 * 60 + 1)).toMatchObject({ quietSince: at(48 * 60 + 1), end: null });
    expect(w.look(72 * 60 + 1)!.end).toBe('quiet');
  });

  it("doesn't say a password is changed because a week has passed", () => {
    const w = new Worker(() =>
      servers({ logins: [login({ user: 'test', way: 'password', wrong: 212 })] }),
    );
    w.look(1);
    w.look(8 * 24 * 60);
    expect(w.story().steps[0]!.done).toBe(false);
    expect(w.last!.quietSince).not.toBeNull();
  });
});

describe('what belongs to it', () => {
  const colleague = login({ user: 'ana', addr: '192.0.2.4', first: unix(-300), last: unix(-300) });
  it('leaves out a colleague who came from somewhere new', () => {
    const w = new Worker((min) => {
      const l = attack()(min);
      const m = l.machines[0]!;
      const seen = new Map([['login ana 198.18.0.0/16', { firstSeen: at(-99999), known: true }]]);
      return { ...l, seen, machines: [{ ...m, report: { ...m.report!, logins: [colleague] } }] };
    });
    run(w, -1, 6);
    expect(w.last!.items.some((i) => i.code.startsWith('login_'))).toBe(false);
  });

  it('asks about what came at the same time, and only there', () => {
    const w = new Worker((min) => {
      const l = attack()(min);
      const users = [{ id: 'u1', name: 'backup2', since: unix(3) }];
      const [m] = l.machines;
      const other = {
        ...m!,
        node: 'web-9',
        report: { ...web1, changes: { users } } as unknown as StoredReport,
      };
      const changes = { ...m!.report!.changes, users } as never;
      return { ...l, machines: [{ ...m!, report: { ...m!.report!, changes } }, other] };
    });
    run(w, -1, 6);
    expect(w.last!.items.filter((i) => i.link === 'time').map((i) => i.key)).toEqual(['web-2 u1']);
    expect(w.story().steps.find((s) => s.kind === 'maybe')!.title.key).toBe('do.maybe');
    // "Yes, it's ours": it goes, and the rest stays.
    w.answer('user_new');
    w.look(7);
    expect(w.parts('time')).toEqual([]);
    expect(w.last!.end).toBeNull();
  });

  it('names the doors that stand open when nobody knows how they came in', () => {
    const redis = { port: 6379, bound: 'all', kind: 'redis', login: 'none', v6: true };
    const w = new Worker((min) =>
      servers({
        ports: [...web1.ports!, redis] as StoredReport['ports'],
        programs: min >= 0 ? [{ ...x, where: { kind: 'process', name: 'x' } }] : [],
      }),
    );
    run(w, -1, 3);
    expect(w.parts('door')).toEqual(['redis_open']);
    expect(w.story().way).toEqual({ key: 'story.unknown_doors', values: { doors: 'Redis' } });
  });
});

describe('when somebody says that it was them', () => {
  it('is over, and stays over', () => {
    const w = new Worker(attack());
    run(w, -1, 6);
    for (const i of w.incident!.items) if (i.link !== 'door') w.answer(i.code);
    expect(w.look(7)).toMatchObject({ end: 'ours', quietSince: at(7) });
    expect(w.look(8)).toBeNull();
  });
});

describe('on a cluster', () => {
  const app = {
    kind: 'Deployment',
    namespace: 'shop',
    name: 'api',
    pod: 'api-7d9-x',
    container: 'api',
  };
  const shell = program({
    path: '/bin/busybox',
    is: ['server', 'tied'],
    by: 'node',
    where: app,
    tied: { addr: STRANGER, port: 4444 },
  } as never);
  const cluster =
    (offline = Infinity, back = Infinity) =>
    (min: number): Look =>
      kube(
        {
          cronJobs:
            min >= 5 ? [{ namespace: 'shop', name: 'fix', how: 'runs', createdAt: '' }] : [],
        },
        {
          workloads: [
            { namespace: 'shop', kind: 'Deployment', name: 'web', images: ['nginx'] },
            ...(min >= offline && min < back
              ? []
              : [{ namespace: 'shop', kind: 'Deployment', name: 'api', images: ['node:24'] }]),
          ],
        },
        { programs: min >= 0 && min < offline ? [{ ...shell, since: unix(0) }] : [] },
      );
  const story = (w: Worker) => storyOf(w.last!.items, { side: 'kubernetes', name: 'production' });

  it('is one app that started a shell for them, with what came at the same time', () => {
    const w = new Worker(cluster());
    run(w, -1, 6);
    expect(w.last!.items.map((i) => `${i.link} ${i.code}`).sort()).toEqual([
      'linked server_shell',
      'sign reverse_shell',
      'time cron_downloads',
    ]);
    expect(story(w)).toMatchObject({ state: 'inside', text: { key: 'story.typing' } });
  });

  it('sees the app taken offline, not a pod that was made anew', () => {
    const w = new Worker(cluster(10, 11));
    run(w, -1, 12);
    const step = () => story(w).steps.find((s) => s.id.startsWith('offline '))!;
    expect(step().done).toBe(false);
    const off = new Worker(cluster(10, 40));
    run(off, -1, 60);
    const done = story(off).steps.find((s) => s.id.startsWith('offline '))!;
    expect(done).toMatchObject({ done: true, how: 'seen', at: at(10).toISOString() });
  });
});
