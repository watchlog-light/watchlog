// SPDX-License-Identifier: AGPL-3.0-only
// The scenes' pure functions (SPEC §4.20, ADR-360). Nothing in them is invented: a door comes from
// a lane, a mark on the wall from a login with a time, a hexagon from a container or a pod that
// runs. What is open never reads like something closed, and green is only said where the checks
// could look.
import type { SecurityAnswer, SecurityLane, SecurityTries } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { ref } from 'vue';
import { useCardSize } from '@/composables/useCardSize';
import { createAppI18n } from '@/i18n';
import { clock } from '@/lib/problem-words';
import { rowsFor, speaker } from '@/lib/security';
import {
  hexagon,
  pictureOf,
  reachDetail,
  reachHead,
  reachOf,
  shortened,
  standsFor,
  type Runs,
} from '@/lib/securityReach';
import {
  atDoors,
  doorDetail,
  doorHead,
  doorsOf,
  firstDoor,
  loginDetail,
  marksOf,
  orbDetail,
  orbScene,
  placed,
  remembered,
  STANDS_OPEN,
  TABS,
  wallHead,
  wallOf,
  type Door,
  type Seen,
} from '@/lib/securityScenes';
import { CROWDED, DRAWN, DRAWN_KUBE, HUGE, OTHER_DOORS } from '../e2e/fixtures/security-drawn';
import { FLEET, KUBE, MIXED, type Scene } from '../e2e/fixtures/security';
import { runsOf } from '../e2e/fixtures/security-runs';

const t = createAppI18n().global.t as (k: string, v?: object, n?: number) => string;
const NOW = Date.parse('2027-01-05T15:22:26.000Z');
const s = speaker(t, NOW);
const answerOf = (x: Scene) => x.answer as unknown as SecurityAnswer;
const triesOf = (x: Scene) => x.tries as SecurityTries;
const seen = (x: Scene, before?: Door[]): Seen => ({
  tries: triesOf(x),
  visits: (x.visits ?? null) as Seen['visits'],
  ...(before ? { before } : {}),
});
const doorsAt = (x: Scene, before?: Door[]) => doorsOf(s, answerOf(x), seen(x, before));
const at = (doors: Door[], port: number | string) => doors.find((d) => d.port === String(port))!;
const side = (x: Scene, d: Door) => doorDetail(s, answerOf(x), d, rowsFor(answerOf(x)), triesOf(x));
const all = (...of: Scene[]) => of.flatMap((x) => doorsAt(x));

describe('the tabs', () => {
  it('stand in the order of the drawing, each area once', () => {
    expect(TABS).toEqual([
      'now',
      'ports',
      'logins',
      'containers',
      'programs',
      'changes',
      'network',
      'updates',
    ]);
  });

  it('take their size from the card, not from the window', () => {
    const size = (width: number) => {
      const el = ref({ clientWidth: width } as HTMLElement);
      return useCardSize(el);
    };
    expect(size(0).size.value).toBe('wide');
  });
});

describe('the doors', () => {
  it('no open port is drawn or read as a closed one', () => {
    const lane = (state: string, more: Partial<SecurityLane> = {}): SecurityLane =>
      ({
        id: state,
        kind: '',
        name: 'app',
        port: 3000,
        state,
        nodes: ['web-1'],
        ...more,
      }) as SecurityLane;
    const of = (...lanes: SecurityLane[]) =>
      doorsOf(s, { ...answerOf(OTHER_DOORS), lanes, findings: [] }, { tries: null, visits: null });
    const open = of(
      lane('open'),
      lane('open', { port: 3001, reached: true }),
      lane('open', { port: 22, kind: 'ssh' }),
      lane('open', { port: 8080, namespace: 'shop', type: 'NodePort', nodes: undefined }),
      lane('new', { port: 3002, why: 'port_new' }),
      lane('web', { port: 443, kind: 'web' }),
      lane('fix', { port: 6379, kind: 'redis', why: 'redis_open' }),
    ).filter((d) => d.lane);
    expect(open).toHaveLength(7);
    for (const d of [...open, ...all(DRAWN, DRAWN_KUBE, OTHER_DOORS, CROWDED, FLEET, KUBE, HUGE)]) {
      if (!d.lane || ['closed', 'key', 'login'].includes(d.lane.state)) continue;
      expect(STANDS_OPEN.has(d.kind), d.label).toBe(true);
      expect(d.turn, d.label).toBeGreaterThan(30);
      expect(`${d.label} ${d.came}`).not.toMatch(/\b(closed|shut)\b/);
    }
    const closed = of(lane('closed', { why: 'private' }), lane('key', { kind: 'ssh', port: 22 }));
    for (const d of closed.filter((x) => x.lane)) expect(d.turn).toBe(0);
  });

  it('nothing it isn’t sure of is said: open means open, whoever came', () => {
    const doors = doorsAt(OTHER_DOORS);
    expect(doors.map((d) => `${d.name} ${d.port} ${d.kind}: ${d.came}`)).toEqual([
      'Website 443 web: 78 visits now',
      'app 3000 new: is it yours?',
      'ghost-local 2368 open: visited from outside',
      'Website 80 web: 2 visits now',
      'SSH 28475 key: asks for a key',
      'db-1  blind: couldn’t look',
    ]);
    expect(doorHead(s, doors)).toBe('One new door');
    expect(firstDoor(doors)!.name).toBe('app');
    expect(side(OTHER_DOORS, at(doors, 2368))).toMatchObject({
      head: 'ghost-local is open, and visited from outside',
      say: 'WatchLog doesn’t know this program, so it can’t say whether it asks for a login.',
    });
  });

  it('as drawn: the website first, then what is to close, then what is closed', () => {
    const doors = doorsAt(DRAWN);
    expect(doors.map((d) => `${d.name}: ${d.came}`)).toEqual([
      'Website: 312 visits now',
      'Redis: visited from outside',
      'SSH: 121 tries this hour',
      'PostgreSQL: your network only',
      'Docker: behind the firewall',
      'Prometheus: the server only',
    ]);
    expect(doorHead(s, doors)).toBe('2 doors to close');
  });

  it('says what somebody could do there, as far as the finding proves it', () => {
    const doors = doorsAt(DRAWN);
    expect(side(DRAWN, at(doors, 6379))).toMatchObject({
      head: 'Redis lets everyone in',
      say: 'It has no password, and strangers already reached it. They can read and change everything in it.',
      ask: 'How to close it',
    });
    expect(side(DRAWN, at(doors, 6379)).rows).toContainEqual({ k: 'Password', x: 'none' });
    expect(side(DRAWN, at(doors, 22))).toMatchObject({
      head: 'SSH takes passwords',
      say: 'Strangers guess all day. With keys only, there is nothing left to guess.',
      ask: 'How to allow only keys',
    });
    const alone = structuredClone(DRAWN);
    alone.answer.lanes.find((l) => l.port === 6379)!.reached = false;
    alone.visits = {};
    expect(side(alone, at(doorsAt(alone), 6379)).say).toBe(
      'It has no password. Whoever reaches it can read and change everything in it.',
    );
    const kube = doorsAt(DRAWN_KUBE);
    expect(side(DRAWN_KUBE, at(kube, 5432))).toMatchObject({
      head: 'Your database is on the internet',
      say: 'The service postgres has a node port, so strangers reach it on every node.',
    });
    // Nobody saw a stranger there, and its address isn’t known to be a public one.
    const unseen = structuredClone(DRAWN_KUBE);
    unseen.answer.lanes.find((l) => l.port === 5432)!.reached = false;
    unseen.visits = {};
    expect(side(unseen, at(doorsAt(unseen), 5432)).head).toBe(
      'A Kubernetes service puts a database online',
    );
  });

  it('a door that was closed stays where it was, green, until the tab is left', () => {
    const before = remembered([], doorsAt(DRAWN));
    const next = structuredClone(DRAWN);
    next.answer.findings = next.answer.findings.filter((f) => f.code !== 'redis_open');
    const lane = next.answer.lanes.find((l) => l.port === 6379)!;
    Object.assign(lane, { state: 'closed', why: 'private', reached: false });
    const doors = doorsAt(next, before);
    expect(doors.map((d) => d.port)).toEqual(doorsAt(DRAWN).map((d) => d.port));
    expect(at(doors, 6379)).toMatchObject({ kind: 'done', came: 'closed now', turn: 0 });
    expect(side(next, at(doors, 6379))).toMatchObject({ head: 'Redis is closed now', good: true });
    // The next visit knows nothing of it.
    expect(at(doorsAt(next), 6379).kind).toBe('closed');
    // A machine nobody can look at now hasn’t closed anything.
    const gone = structuredClone(DRAWN);
    gone.answer.lanes = gone.answer.lanes.filter((l) => l.port !== 6379);
    const machines = gone.answer.machines as { node: string; blind?: string }[];
    machines.find((m) => m.node === 'web-2')!.blind = 'silent';
    expect(doorsAt(gone, before).some((d) => d.kind === 'done')).toBe(false);
  });

  it('a finding that a door shows isn’t a row below it as well', () => {
    const doors = doorsAt(DRAWN);
    const rows = rowsFor(answerOf(DRAWN));
    const shown = rows.filter((r) => atDoors(doors, r)).map((r) => r.code);
    expect(shown).toEqual(expect.arrayContaining(['redis_open', 'ssh_password']));
    expect(shown).not.toContain('reboot_pending');
  });
});

describe('the sphere', () => {
  it('sends a light only for a real connection', () => {
    const orb = (x: Scene) => orbScene(s, answerOf(x), doorsAt(x));
    const quiet = orb({ ...DRAWN, visits: {} });
    expect(quiet.lights).toEqual([]);
    const drawn = orb(DRAWN);
    expect(new Set(drawn.lights.map((l) => drawn.doors[l.hole]!.port))).toEqual(
      new Set(['443', '6379', '22']),
    );
    expect(drawn.scale).toBe(5);
    expect(orb(CROWDED).rest).toBe('8 more ports');
    expect(orb(HUGE).lights.length).toBeLessThan(80);
    expect(orb(HUGE).machines).toBe(5);
  });

  it('says where they went, and its button is something to do', () => {
    const now = (x: Scene, logins = 0) =>
      orbDetail(s, answerOf(x), doorsAt(x), {
        tries: triesOf(x),
        hours: [],
        logins,
        notOurs: null,
      });
    expect(now(DRAWN, 1)).toMatchObject({
      head: '318 visits right now',
      say: '312 to your website, 6 to other ports.',
      jump: 'Close 2 doors',
      jumpTo: 'ports',
    });
    expect(now(CROWDED).jump).toBe('Close 1 door');
    expect(now(OTHER_DOORS, 1).jump).toBe('Check one login');
    expect(now({ ...DRAWN, visits: {} }).head).toBe('Nobody is connecting right now');
  });
});

describe('the wall of logins', () => {
  it('uses its height, for six tries as for a hundred thousand', () => {
    for (const most of [6, 40, 313, 5000, 100_000]) {
      const hours = new Array<number | null>(24).fill(2);
      hours[5] = most;
      hours[6] = null;
      const wall = wallOf(s, hours, NOW);
      const top = Math.min(...wall.columns.map((c) => c.top));
      expect(top, String(most)).toBeGreaterThanOrEqual(-12);
      expect(top, String(most)).toBeLessThan(170);
      const dots = wall.columns.map((c) => (c.d.match(/M/g) ?? []).length);
      expect(Math.max(...dots)).toBeLessThanOrEqual(90);
      // One try among many is still seen; an hour nobody counted is a gap.
      expect(dots[0]).toBeGreaterThan(0);
      expect(wall.columns[6]).toMatchObject({ gap: true, d: '' });
    }
  });

  it('the last twelve hours where there is room for no more', () => {
    const wall = wallOf(s, new Array(24).fill(5), NOW, { shape: 'tall' });
    expect(wall.columns).toHaveLength(12);
    expect(wall.total).toBe(120);
    // Beside its side box on a tablet: every hour, two dots side by side.
    const mid = wallOf(s, triesOf(DRAWN).hours, NOW, { shape: 'mid' });
    expect(mid.columns).toHaveLength(24);
    expect(mid.perRow).toBe(2);
    expect(Math.min(...mid.columns.map((c) => c.top))).toBeGreaterThanOrEqual(-12);
    expect(mid.perRow * mid.step).toBeLessThan(mid.box);
  });

  it('"All turned away" only when everybody who got in is known', () => {
    const tries = triesOf(DRAWN);
    const wall = wallOf(s, tries.hours, NOW, { total: tries.total });
    expect(wallHead(s, wall, tries)).toBe('4,813 wrong. All turned away.');
    expect(wallHead(s, wall, { ...tries, sure: false })).toBe('4,813 wrong.');
    // A login that waits for an answer stands above it: nothing is said of all of them then.
    const marks = marksOf(s, answerOf(DRAWN), NOW);
    expect(wallHead(s, wall, tries, marks)).toBe('4,813 wrong. One to check.');
    const no = marks.map((m) => ({ ...m, kind: 'no' as const }));
    expect(wallHead(s, wall, tries, no)).toBe('4,813 wrong. One wasn’t yours.');
    const bad = marks.map((m) => ({ ...m, kind: 'bad' as const }));
    expect(wallHead(s, wall, tries, bad)).toBe('4,813 wrong. One got in.');
  });

  it('a mark only for a login with a time, on its hour, its line down to the dots', () => {
    const marks = marksOf(s, answerOf(FLEET), NOW);
    expect(marks.map((m) => m.finding.code)).toEqual(['login_new_network']);
    const tries = triesOf(DRAWN);
    const wall = wallOf(s, tries.hours, NOW);
    const [mark] = marksOf(s, answerOf(DRAWN), NOW);
    const [its] = placed([mark!], wall);
    const column = wall.columns.find((c) => c.i === mark!.hour)!;
    expect(column.hour).toBe(clock(Date.parse('2027-01-05T09:00:00Z')));
    expect(its!.stem).toContain(`V${(column.top - 4).toFixed(0)}`);
  });

  it('one that wasn’t yours is to be locked out first, whatever its name holds', () => {
    const a = structuredClone(answerOf(DRAWN));
    const login = a.findings.find((f) => f.code === 'login_new_network')!;
    const [mark] = marksOf(s, a, NOW, login.id);
    expect(mark!.kind).toBe('no');
    const detail = loginDetail(s, a, mark!);
    expect(detail).toMatchObject({ head: 'Lock deploy out first', undo: true });
    expect(detail.steps![0]!.cmd).toBe(
      "sudo usermod -e 1 'deploy' && sudo pkill -KILL -u 'deploy'",
    );
  });
});

describe('the containers', () => {
  const runs = (x: Scene): Runs => {
    const r = x.runs ?? runsOf(x.answer as unknown as Parameters<typeof runsOf>[0]);
    return {
      looked: r.containers,
      pods: r.pods,
      containers: r.docker.map((c) => ({
        server: c.host,
        name: c.name,
        image: c.image,
        ...(c.composeService ? { service: c.composeService } : {}),
      })),
      map: r.map,
    } as unknown as Runs;
  };
  const reach = (x: Scene, had?: Set<string>) => reachOf(answerOf(x), runs(x), had);
  const named = (x: Scene, name: string) =>
    [...reach(x).cells.values()].find((c) => c.name === name)!;

  it('every pod and container that runs has its hexagon, inside its machine', () => {
    for (const x of [DRAWN, DRAWN_KUBE, FLEET, KUBE, CROWDED]) {
      const scene = reach(x);
      const count =
        answerOf(x).side === 'kubernetes' ? runs(x).pods!.length : runs(x).containers!.length;
      expect(scene.cells.size).toBe(count);
      expect(count).toBeGreaterThan(0);
      for (const shape of ['wide', 'mid', 'tall'] as const) {
        const pic = pictureOf(scene, shape);
        for (const h of pic.homes) {
          const xs = h.ring.split(' ').map((p) => Number(p.split(',')[0]));
          expect(Math.min(...xs)).toBeGreaterThanOrEqual(pic.left);
          expect(Math.max(...xs)).toBeLessThanOrEqual(pic.left + pic.width);
        }
        const drawn = pic.homes.reduce((n, h) => n + h.cells.length + (h.more?.n ?? 0), 0);
        const rest = pic.rest.reduce((n, h) => n + h.cells.length, 0);
        expect(drawn + rest).toBe(count);
        for (const h of pic.homes) {
          expect(h.name).not.toBe('');
          for (const c of h.cells) {
            expect(c.cell.name).not.toBe('');
            expect(Math.hypot(c.x - h.x, c.y - h.y)).toBeLessThan(110);
          }
        }
      }
    }
  });

  it('three hundred nodes with five thousand pods: seven are drawn, those with a risk first', () => {
    const scene = reach(HUGE);
    const pic = pictureOf(scene, 'wide');
    expect(scene.homes).toHaveLength(300);
    expect(pic.homes).toHaveLength(7);
    const risky = new Set(scene.risky.map((c) => c.home));
    expect(pic.homes.filter((h) => risky.has(h.home.name)).length).toBe(Math.min(7, risky.size));
  });

  it('the headline is how far somebody inside gets', () => {
    const say = (x: Scene, name: string) => reachHead(s, reach(x), named(x, name));
    expect(say(DRAWN, 'backup')).toBe('They would control all of web-2');
    expect(say(DRAWN_KUBE, 'log-shipper')).toBe('They would control all of worker-2');
    expect(say(DRAWN_KUBE, 'ci-runner')).toBe('They would control all of worker-4');
    // On a node that runs the cluster itself, all of the node is all of the cluster.
    const ruled = structuredClone(DRAWN_KUBE);
    ruled.runs!.containers.machines.find((m) => m.node === 'worker-4')!.controls = true;
    expect(say(ruled, 'ci-runner')).toBe('They would control everything');
    // The one that reaches farthest first, then the one with the strongest power.
    expect(reach(DRAWN_KUBE).risky.map((c) => c.name)).toEqual(['log-shipper', 'ci-runner']);
    expect(reach(ruled).risky.map((c) => c.name)).toEqual(['ci-runner', 'log-shipper']);
    const { ordinary } = reach(DRAWN);
    expect(reachHead(s, reach(DRAWN), ordinary!)).toBe('They would control one container');
  });

  it('green only where every check could look; a pod’s own rights are not known', () => {
    expect(reach(DRAWN).ordinary!.reach).toBe('one');
    const detail = (x: Scene) => {
      const scene = reach(x);
      return reachDetail(s, answerOf(x), scene, scene.ordinary!);
    };
    expect(detail(DRAWN).good).toBe(true);
    expect(detail(DRAWN_KUBE).good).toBeFalsy();
    expect(detail(DRAWN_KUBE).head).toContain('We found no extra power');
    const blind = [...reach(MIXED).cells.values()].filter((c) => c.home === 'old-1');
    expect(blind.length).toBeGreaterThan(0);
    for (const c of blind) expect(c.reach).toBe('unknown');
  });

  it('a power taken away is said once, then it is an ordinary one', () => {
    const before = named(DRAWN, 'backup');
    const next = structuredClone(DRAWN);
    next.answer.findings = next.answer.findings.filter((f) => f.code !== 'container_privileged');
    next.runs!.containers.items.find((i) => i.name === 'backup')!.powers = [];
    const scene = reach(next, new Set([before.key]));
    const cell = scene.cells.get(before.id)!;
    expect(cell).toMatchObject({ reach: 'one', lost: true });
    expect(reachDetail(s, answerOf(next), scene, cell).head).toBe('backup lost its extra power');
    expect(reach(next).cells.get(before.id)!.lost).toBeUndefined();
  });

  it('its image without registry and digest, and the command for its Compose service', () => {
    const x = runs(DRAWN);
    const own = x.containers!.find((c) => c.name === 'backup')!;
    Object.assign(own, {
      image: `registry.example.com:5000/team/backup:2.4@sha256:${'a'.repeat(64)}`,
      service: 'nightly',
    });
    const detail = (r: Runs) => {
      const scene = reachOf(answerOf(DRAWN), r);
      const cell = [...scene.cells.values()].find((c) => c.name === 'backup')!;
      return reachDetail(s, answerOf(DRAWN), scene, cell);
    };
    const d = detail(x);
    expect(d.rows.find((r) => r.k === 'Image')!.x).toBe('backup:2.4');
    expect(d.row!.fixes[0]!.steps.map((step) => step.cmd)).toEqual([
      "sudo docker compose up -d 'nightly'",
    ]);
    // Who it talks to: one by name, more by their number.
    expect(d.rows.at(-1)).toEqual({ k: 'Can also talk to', x: '2 containers' });
    // Started by hand: what to do in words, and no command that would do nothing.
    delete own.service;
    expect(detail(x).row!.fixes[0]!.steps.every((step) => !step.cmd)).toBe(true);
  });

  it('a finding about several is no row as well when each of them is drawn', () => {
    const several = structuredClone(DRAWN);
    const f = several.answer.findings.find((y) => y.code === 'container_privileged')!;
    const rowOf = (x: Scene) =>
      rowsFor(answerOf(x)).find((r) => r.findings.some((y) => y.code === 'container_privileged'))!;
    expect(standsFor(reach(several), rowOf(several))).toBe(true);
    // It names fewer than it is about: the rest are only said by the row.
    (f.facts as Record<string, unknown>).n = 40;
    expect(standsFor(reach(several), rowOf(several))).toBe(false);
  });

  it('a machine’s name stays inside its hexagon', () => {
    const names = (x: Scene, shape: 'wide' | 'tall') =>
      pictureOf(reach(x), shape).homes.map((h) => h.name);
    expect(names(DRAWN_KUBE, 'tall')).toContain('control-plane');
    for (const name of [...names(CROWDED, 'tall'), ...names(CROWDED, 'wide')])
      expect(name.length).toBeLessThanOrEqual(16);
  });

  it('a very long name keeps both its ends', () => {
    expect(shortened('web-1', 17)).toBe('web-1');
    const cut = shortened('customer-facing-production-services-worker-1', 17);
    expect(cut.length).toBeLessThanOrEqual(17);
    expect(cut).toMatch(/^customer.*….*worker-1$/);
  });

  it('no map, no lines', () => {
    const x = structuredClone(DRAWN);
    x.runs!.map.edges = [];
    expect([...reach(x).talks.values()].every((v) => !v.size)).toBe(true);
    expect(reach(DRAWN).talks.get(named(DRAWN, 'backup').key)!.size).toBe(2);
  });

  it('six corners', () => expect(hexagon(0, 0, 10).trim().split(/\s+/)).toHaveLength(6));
});
