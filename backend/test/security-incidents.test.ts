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
import { aroundOf, mayEnd } from '../src/modules/security/task.js';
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
    const its = new Map<string, OpenFinding>(
      judged.findings.map((f) => {
        const id = `${f.code} ${f.key}`;
        return [id, { ...f, firstSeen: this.open.get(id)?.firstSeen ?? now }];
      }),
    );
    // What couldn't be looked at stays open, as in the database (task.ts).
    for (const [id, f] of this.open)
      if (!its.has(id) && !mayEnd(f.facts, judged.checks[f.code]))
        its.set(id, { ...f, unseen: true });
    this.open = its;
    this.last = follow(this.incident, [...its.values()], aroundOf(l, judged.checks));
    if (this.last?.end) {
      this.past.push({ ...this.last, quietSince: now });
      for (const i of this.last.items) {
        const f = its.get(i.id);
        if (f && (i.over || settled(f, now))) its.delete(i.id);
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
    const { nodes } = this.story().steps.find((s) => s.id === id)!;
    const mark = { at: at(min).toISOString(), ...(nodes ? { nodes } : {}) };
    this.incident!.marks = { ...this.incident!.marks, [id]: mark };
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

  it('goes on while nobody hears from the server, and what is done there can be said', () => {
    const w = new Worker(attack({ silent: 10 }));
    run(w, -1, 9);
    expect(w.story().steps[0]).toMatchObject({ mark: false, text: [{ key: 'how.freeze_mining' }] });
    run(w, 10, 20);
    expect(w.last).toMatchObject({ end: null, quietSince: null });
    expect(w.story()).toMatchObject({ state: 'inside', done: 0 });
    // Nobody can see whether it still runs, so somebody has to say so.
    const [freeze] = w.story().steps;
    expect(freeze!.text.map((t) => t.key)).toEqual(['how.freeze_mining', 'how.unseen']);
    expect(freeze!.mark).toBe(true);
    w.mark(freeze!.id, 21);
    w.look(21);
    expect(w.story()).toMatchObject({ state: 'was', done: 1 });
  });

  it('takes back what somebody said when the server is heard of again and it still runs', () => {
    let silent = true;
    const w = new Worker((min) => attack(silent && min >= 10 ? { silent: 10 } : {})(min));
    run(w, -1, 12);
    w.mark(w.story().steps[0]!.id, 12);
    w.look(13);
    expect(w.story().done).toBe(1);
    silent = false;
    w.look(14);
    expect(w.story()).toMatchObject({ state: 'inside', done: 0 });
    expect(w.story().steps[0]!.mark).toBe(false);
  });

  it('is over a day after its server was given up, and only then', () => {
    const w = new Worker((min) => {
      const l = attack({ silent: 10 })(min);
      return min >= 7 * 24 * 60 ? { ...l, machines: [] } : l;
    });
    run(w, -1, 12);
    expect(w.look(7 * 24 * 60 - 1)).toMatchObject({ quietSince: null, end: null });
    // Nothing says that it stopped: it is red to the end.
    expect(w.look(7 * 24 * 60)).toMatchObject({ quietSince: at(7 * 24 * 60), end: null });
    expect(w.story()).toMatchObject({ state: 'inside', done: 0 });
    expect(w.look(8 * 24 * 60)!.end).toBe('quiet');
    expect(w.look(8 * 24 * 60 + 1)).toBeNull();
  });

  it('isn’t over because Security was turned off there, or an old agent is back', () => {
    for (const change of [
      { report: { v: 3, off: true, looked: {}, ports: [] } },
      { blind: 'old-agent', report: null },
      { report: { ...web1, v: 2 } },
    ]) {
      const w = new Worker((min) => {
        const l = attack()(min);
        const [m] = l.machines;
        return min >= 10 ? { ...l, machines: [{ ...m!, ...(change as object) }] } : l;
      });
      run(w, -1, 30);
      expect(w.last, JSON.stringify(change)).toMatchObject({ quietSince: null, end: null });
      expect(w.story()).toMatchObject({ state: 'inside' });
      expect(w.story().steps.find((s) => s.title.key === 'do.ssh_key_new')!.done).toBe(
        // That one is seen by an agent of the version before too.
        'v' in (change.report ?? {}) && (change.report as { v: number }).v === 2,
      );
    }
  });
});

describe('an agent that starts again', () => {
  /** From `restart` on it knows no more who made the container, nor the pool's name. */
  const forgetful =
    (restart: number, t: Times & { boot?: number } = {}) =>
    (min: number): Look => {
      const l = attack(t)(min);
      const m = l.machines[0]!;
      const r = m.report!;
      const watch = { since: unix(min >= restart ? restart : -9000), boot: unix(t.boot ?? -9000) };
      if (min < restart) return { ...l, machines: [{ ...m, report: { ...r, watch } }] };
      const report = {
        ...r,
        watch,
        containers: r.containers!.map((c) => ({ ...c, from: undefined })),
        programs:
          min >= (t.boot ?? Infinity)
            ? []
            : r.programs!.map((p) => ({
                ...p,
                to: p.to!.map((d) => ({ ...d, what: undefined, name: undefined })),
              })),
      };
      return { ...l, machines: [{ ...m, report }] };
    };

  it('ends nothing of theirs: the container is still theirs, and the pool still paid', () => {
    const w = new Worker(forgetful(10));
    run(w, -1, 9);
    const steps = w.story().steps.map((s) => s.id);
    const signs = w.parts('sign').sort();
    expect(signs).toContain('mining_pool');
    run(w, 10, 200);
    expect(w.parts('sign').sort()).toEqual(signs);
    expect(w.story()).toMatchObject({ state: 'inside', done: 0 });
    expect(w.story().steps.map((s) => s.id)).toEqual(steps);
    expect(w.last!.changedAt).toEqual(at(5));
  });

  it('sees the frozen container as before', () => {
    const w = new Worker(forgetful(10, { frozen: 20 }));
    run(w, -1, 20);
    expect(w.story()).toMatchObject({ state: 'was', done: 1 });
  });

  it('knows that a program ended with the machine it ran on', () => {
    const w = new Worker(forgetful(10, { boot: 10 }));
    run(w, -1, 11);
    const over = w.last!.items.filter((i) => i.over).map((i) => i.code);
    expect(over.sort()).toEqual(['mining', 'mining_pool', 'run_from_tmp']);
  });
});

describe('what somebody says about the last step', () => {
  const both = (t: { a?: Times; b?: Times }) => (min: number) => {
    const l = attack(t.a)(min);
    const [b] = attack(t.b)(min).machines;
    return { ...l, machines: [...l.machines, { ...b!, node: 'web-3' }] };
  };

  it('counts for the servers it named, not for one that went silent since', () => {
    const w = new Worker((min) =>
      min < 40 ? attack({ silent: 30 })(min) : both({ a: { silent: 30 }, b: { silent: 50 } })(min),
    );
    run(w, -1, 29);
    const move = w.story().steps.at(-1)!;
    expect(move).toMatchObject({ id: 'move web-2', nodes: ['web-2'] });
    // The first is left, but a second one is attacked before it goes silent.
    w.incident!.marks = { [move.id]: { at: at(39).toISOString(), nodes: ['web-2'] } };
    run(w, 40, 60);
    expect(w.last!.end).toBeNull();
    expect(w.story()).toMatchObject({ state: 'inside' });
    expect(w.last!.items.filter((i) => !i.over).map((i) => i.facts.node)).toContain('web-3');
    expect(w.last!.items.filter((i) => i.facts.node === 'web-2' && !i.over)).toEqual([]);
  });

  it('ends what is open only because that server is off, so that it doesn’t begin anew', () => {
    const w = new Worker(attack({ silent: 30 }));
    run(w, -1, 30);
    w.mark(w.story().steps.at(-1)!.id, 31);
    expect(w.look(31)!.end).toBe('done');
    run(w, 32, 90);
    expect(w.last).toBeNull();
    expect(w.past).toHaveLength(1);
  });
});

describe('more than an incident holds', () => {
  const many = (min: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...x,
      path: `/tmp/.${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10)]}`,
      since: unix(6),
      to: undefined,
      hot: undefined,
      ...(min >= 8 ? { ended: unix(8) } : {}),
    })) as Program[];

  it('keeps how it began, what runs, and what they left', () => {
    const w = new Worker((min) => {
      const l = attack()(min);
      const m = l.machines[0]!;
      const programs = [...m.report!.programs!, ...(min >= 6 ? many(min, 90) : [])];
      const later = min >= 8 ? { ...x, path: '/tmp/.late', since: unix(8) } : null;
      const report = { ...m.report!, programs: [...programs, ...(later ? [later] : [])] };
      return { ...l, machines: [{ ...m, report }] };
    });
    run(w, -1, 5);
    const steps = w.story().steps.map((s) => s.id);
    run(w, 6, 20);
    expect(w.last!.items.length).toBe(60);
    expect(w.last!.beganAt).toEqual(at(0));
    const paths = w.last!.items.filter((i) => !i.over).map((i) => i.facts.path);
    expect(paths).toContain('/tmp/.x');
    expect(paths).toContain('/tmp/.late');
    expect(w.story().steps.map((s) => s.id)).toEqual(expect.arrayContaining(steps));
    // The same ones from look to look.
    const ids = w.last!.items.map((i) => i.id);
    w.look(21);
    expect(w.last!.items.map((i) => i.id)).toEqual(ids);
  });

  it('keeps at most twenty addresses of a program, the open ones and the pool first', () => {
    const w = new Worker((min) => {
      const l = attack()(min);
      const m = l.machines[0]!;
      const to = [
        ...(min === 2 ? x.to! : []),
        { addr: `198.18.0.${min + 1}`, port: 443, open: true, at: unix(min) },
      ];
      const programs = m.report!.programs!.map((p) => ({ ...p, to }));
      return { ...l, machines: [{ ...m, report: { ...m.report!, programs } }] };
    });
    run(w, -1, 60);
    const { to } = w.last!.items.find((i) => i.code === 'run_from_tmp')!.facts as {
      to: { addr: string; open?: boolean }[];
    };
    expect(to).toHaveLength(20);
    expect(to[0]).toMatchObject({ addr: '198.18.0.61', open: true });
    expect(to[1]).toMatchObject({ what: 'pool' });
    expect(to.at(-1)).toMatchObject({ addr: '198.18.0.43' });
  });
});

describe('long after it', () => {
  it('a container that still stands there frozen is no new attack, and one that runs is', () => {
    let gone = false;
    const w = new Worker((min) => {
      const l = attack({ frozen: 10, closed: 12, key: 14, job: 16, unfrozen: 40 * 24 * 60 })(min);
      return l;
    });
    run(w, -1, 16);
    w.mark(w.story().steps.at(-1)!.id, 17);
    run(w, 17, 18);
    expect(w.past).toHaveLength(1);
    // The attack is forgotten after 30 days; what still stands there isn't.
    for (let day = 1; day < 40; day++) {
      if (day > 30 && !gone) {
        w.past.length = 0;
        gone = true;
      }
      expect(w.look(day * 24 * 60), `day ${day}`).toBeNull();
    }
    expect(w.look(40 * 24 * 60)).toMatchObject({ end: null });
    expect(w.parts('sign')).toContain('docker_api_open');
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

  it('knows a program that came back in another pod: that one comes with the workload', () => {
    const miner = (pod: string, from: number) =>
      program({
        path: '/tmp/.x',
        is: ['temp', 'dot'],
        by: 'sh',
        since: unix(from),
        where: { ...app, pod },
        to: [{ addr: '198.51.100.7', port: 3333, what: 'pool', open: true, at: unix(from) }],
      } as never);
    const w = new Worker((min) =>
      kube({}, {}, { programs: min < 0 ? [] : [min < 5 ? miner('api-1', 0) : miner('api-2', 5)] }),
    );
    run(w, -1, 4);
    expect(story(w).steps[0]).toMatchObject({ id: 'pod shop/api-1', done: false });
    run(w, 5, 8);
    const { steps } = story(w);
    expect(steps[0]!.cmd).toMatch(/scale deployment 'api' --replicas=0$/);
    expect(steps.filter((s) => s.kind === 'stop')).toHaveLength(1);
  });
});
