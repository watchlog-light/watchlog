// SPDX-License-Identifier: AGPL-3.0-only
// The Security page (SPEC §4.20) on answers the real backend gave (test/fixtures/security): one
// sentence on top, the ports with their dots, who was turned away, the tiles, the findings with
// what helps and "Yes, it's ours", and where it couldn't look. It never says "All fine" of
// something nobody looked at, and "Nobody got in" only where every check that would see it looked
// everywhere and nothing waits for an answer. An attack is in security-attack.test.ts.
import type {
  Cluster,
  SecurityAnswer,
  SecurityOurs,
  SecurityTries,
  SecurityVisits,
} from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  answersOf,
  barsOf,
  dotsOf,
  headline,
  laneView,
  oursOf,
  restOf,
  rowsFor,
  speaker,
  tilesOf,
  triedOf,
  triedTitle,
  unseenOf,
  visitsOf,
} from '@/lib/security';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useToastStore } from '@/stores/toast';
import SecurityPage from '@/views/SecurityPage.vue';
import { mockFetch, problem, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';
import before from './fixtures/security/before.json';
import kubernetes from './fixtures/security/kubernetes.json';
import mixed from './fixtures/security/mixed.json';
import old from './fixtures/security/old.json';
import marked from './fixtures/security/ours.json';
import servers from './fixtures/security/servers.json';
import serversTries from './fixtures/security/servers-tries.json';
import signs from './fixtures/security/signs.json';
import signsTries from './fixtures/security/signs-tries.json';

const FLEET = servers as unknown as SecurityAnswer;
/** Somebody got in: a login after many wrong passwords, and what it left behind. */
const SIGNS = signs as unknown as SecurityAnswer;
/** The same in the seconds before the worker has made one attack of it. */
const NEW_SIGNS: SecurityAnswer = {
  ...SIGNS,
  incident: null,
  findings: SIGNS.findings.map((f) => ({ ...f, attack: undefined })),
};
const KUBE = kubernetes as unknown as SecurityAnswer;
const MIXED = mixed as unknown as SecurityAnswer;
/** Agents of 1.33: they look at logins and changes, not at programs. */
const BEFORE = before as unknown as SecurityAnswer;
const OLD = old as unknown as SecurityAnswer;
const TRIES = serversTries as unknown as SecurityTries;
const OURS = marked as unknown as SecurityOurs;
/** Nobody guesses, and it could be looked at. */
const NONE: SecurityTries = {
  hours: Array(24).fill(0),
  total: 0,
  sure: true,
  nodes: [],
  latest: [],
};
const NOW = Date.parse(FLEET.lookedAt!) + 20_000;

const t = createAppI18n().global.t as (k: string, v: object, n: number) => string;
const s = speaker(t, NOW);
/** A changed copy: nothing in it is the fixture's own. */
const change = (a: SecurityAnswer, over: Partial<SecurityAnswer>): SecurityAnswer =>
  structuredClone({ ...a, ...over });
/** The same answer with nothing found; a check that is blind somewhere says so, as the backend does. */
const clean = (a: SecurityAnswer) =>
  change(a, {
    findings: [],
    checks: a.checks.map((c) => ({
      ...c,
      state: c.blind ? ('blind' as const) : c.state === 'found' ? ('fine' as const) : c.state,
    })),
    lanes: a.lanes.filter((l) => l.state !== 'fix' && l.state !== 'new'),
  });
/** The same without what waits for an answer. */
const answered = (a: SecurityAnswer) => {
  const odd = new Set(a.findings.filter((f) => f.level === 'odd').map((f) => f.code));
  return change(a, {
    findings: a.findings.filter((f) => f.level !== 'odd'),
    checks: a.checks.map((c) => (odd.has(c.code) ? { ...c, state: 'fine' as const } : c)),
  });
};
const top = (a: SecurityAnswer, tries: SecurityTries | null = null) =>
  headline(s, a, rowsFor(a), tries);
/** Agents of 1.32: they look at what is open, and at nothing somebody who got in would leave. */
const OPEN_ONLY = change(BEFORE, {
  checks: BEFORE.checks.map((c) =>
    ['logins', 'changes', 'network'].includes(c.area)
      ? {
          ...c,
          state: 'blind' as const,
          blind: [{ why: 'old-agent', nodes: BEFORE.machines.map((m) => m.node) }],
        }
      : c,
  ),
});

describe('the sentence on top', () => {
  it('first what may be somebody’s who got in: until it is answered, nothing is claimed', () => {
    expect(top(FLEET, TRIES)).toEqual({
      title: '3 things to check',
      line: 'If they are yours, there is no sign of a break-in. 4,989 tries since yesterday. 7 things to fix.',
      note: '',
      mood: 'warn',
    });
    const one = change(answered(FLEET), {
      findings: FLEET.findings.filter((f) => f.code === 'ssh_key_new'),
    });
    expect(top(one, NONE)).toMatchObject({
      title: '1 thing to check',
      line: 'If it is yours, there is no sign of a break-in.',
      mood: 'warn',
    });
  });

  it('nobody got in: nothing waits for an answer, though there are doors to close', () => {
    const calm = answered(FLEET);
    expect(top(calm, { ...TRIES, sure: true })).toEqual({
      title: 'Nobody got in',
      line: '4,989 tries since yesterday. All turned away. 7 things to fix.',
      note: '',
      mood: 'ok',
    });
    // Whether they were all turned away isn't always known.
    expect(top(calm, TRIES).line).toBe('4,989 tries since yesterday. 7 things to fix.');
    expect(top(clean(FLEET), NONE)).toMatchObject({ line: 'Nothing to fix.', mood: 'ok' });
    expect(top(clean(FLEET)).line).toBe('Nothing to fix.');
  });

  it('after an attack: nobody is inside now, never that nobody got in', () => {
    const calm = { ...answered(FLEET), past: 1 };
    expect(top(calm, NONE)).toEqual({
      title: 'Nobody is inside now',
      line: '1 attack in the last 30 days. 7 things to fix.',
      note: '',
      mood: 'ok',
    });
    expect(top({ ...clean(FLEET), past: 2 }, TRIES).line).toBe(
      '2 attacks in the last 30 days. 4,989 tries since yesterday.',
    );
    // Where it couldn't look, or waits for an answer, it says that first and the number too.
    expect(top({ ...FLEET, past: 1 }, NONE)).toMatchObject({
      title: '3 things to check',
      line: 'If they are yours, there is no sign of a break-in. 1 attack in the last 30 days. 7 things to fix.',
    });
    expect(top({ ...MIXED, past: 1 })).toMatchObject({
      title: 'No sign of a break-in where we could look',
      line: '1 attack in the last 30 days. 3 things to fix.',
    });
  });

  it('says so when it is still learning, or couldn’t look everywhere', () => {
    const learning = clean(FLEET);
    learning.checks.find((c) => c.code === 'login_new_network')!.state = 'learning';
    expect(top(learning)).toMatchObject({ title: 'No sign of a break-in so far', mood: 'ok' });
    // What learns elsewhere says nothing about a break-in.
    const ports = clean(FLEET);
    ports.checks.find((c) => c.code === 'port_new')!.state = 'learning';
    expect(top(ports).title).toBe('Nobody got in');
    // Which servers, and what isn't looked at there.
    expect(top(MIXED)).toEqual({
      title: 'No sign of a break-in where we could look',
      line: '3 things to fix.',
      note: "We can't see everything on old-1 and old-2: Logins, Programs and 3 more.",
      mood: 'calm',
    });
    expect(top(KUBE)).toMatchObject({
      line: 'If they are yours, there is no sign of a break-in where we could look. 4 things to fix.',
      note: "We can't see everything on demo-control-plane and demo-worker: Logins.",
    });
    // Agents of 1.33 don't look at what runs.
    expect(top(BEFORE)).toMatchObject({
      title: 'No sign of a break-in where we could look',
      note: "We can't see everything on web-1 and web-2: Programs, Network and Containers.",
      mood: 'calm',
    });
  });

  it('a sign of a break-in stands before everything, with the way to it', () => {
    expect(top(NEW_SIGNS, signsTries as unknown as SecurityTries)).toEqual({
      title: '2 signs of a break-in',
      line: 'On web-1. Look at these before anything else.',
      note: '',
      mood: 'bad',
      row: 'login_after_guessing',
    });
    const one = change(SIGNS, {
      findings: SIGNS.findings.filter((f) => f.code !== 'cron_downloads'),
    });
    expect(top(one)).toMatchObject({
      title: '1 sign of a break-in',
      line: 'A login worked after many wrong ones. deploy on web-1.',
      row: 'login_after_guessing',
    });
  });

  it('agents that don’t look for a break-in: only what is open, and what helps', () => {
    expect(top(OPEN_ONLY)).toEqual({
      title: '4 things to fix',
      line: "We can't look for a break-in here yet. Their agents are too old for this. Update the agents.",
      note: '',
      mood: 'warn',
    });
    expect(top(clean(OPEN_ONLY))).toMatchObject({
      title: 'Nothing to fix where we could look',
      mood: 'calm',
    });
    expect(top(OLD)).toEqual({
      title: "We can't look yet",
      line: 'Their agents are too old for this. Update the agents.',
      note: '',
      mood: 'calm',
    });
  });

  it('says that nobody got in only where all of it was looked at, and never that anything is safe', () => {
    const says = (a: SecurityAnswer, tries: SecurityTries | null = null) => {
      const { title, line, note } = top(a, tries);
      return `${title} ${line} ${note}`;
    };
    for (const a of [FLEET, SIGNS, KUBE, MIXED, BEFORE, OPEN_ONLY, OLD, clean(MIXED), clean(KUBE)])
      for (const tries of [null, TRIES, { ...TRIES, sure: true }])
        expect(says(a, tries)).not.toMatch(/nobody|got in/i);
    // Each check that would see it counts: blind on one server, learning, or waiting for an answer.
    const calm = answered(FLEET);
    const hunts = calm.checks.filter(
      (c) =>
        ['logins', 'programs', 'network', 'changes'].includes(c.area) ||
        c.code === 'container_escape',
    );
    expect(hunts).toHaveLength(39);
    for (const { code } of hunts) {
      const blind = structuredClone(calm);
      blind.checks.find((c) => c.code === code)!.blind = [{ why: 'old-agent', nodes: ['web-1'] }];
      const learning = structuredClone(calm);
      learning.checks.find((c) => c.code === code)!.state = 'learning';
      for (const a of [blind, learning]) expect(says(a)).not.toMatch(/nobody|got in/i);
    }
    for (const a of [calm, clean(FLEET), FLEET, SIGNS, MIXED, BEFORE, OLD])
      expect(says(a, { ...TRIES, sure: true })).not.toMatch(/safe|secure|protected/i);
  });
});

describe('the tiles', () => {
  const tiles = (a: SecurityAnswer) =>
    tilesOf(s, a, rowsFor(a)).map((x) => `${x.name}: ${x.say} (${x.mood})`);
  it('say how many are to fix and to check', () => {
    expect(tiles(FLEET)).toEqual([
      'Open ports: 2 to fix, 1 to check (warn)',
      'Logins: 1 to fix, 2 to check (warn)',
      'Programs: All fine (ok)',
      'System changes: All fine (ok)',
      'Network: All fine (ok)',
      'Containers: 2 to fix (warn)',
      'Updates: 2 to fix (warn)',
    ]);
    expect(tiles(SIGNS).slice(1, 4)).toEqual([
      'Logins: 1 sign of a break-in, 1 to fix, 1 to check (bad)',
      'Programs: All fine (ok)',
      'System changes: 1 sign of a break-in, 1 to check (bad)',
    ]);
    expect(tiles(KUBE)).toEqual([
      'Open ports: 1 to fix (warn)',
      'Logins: Fine where we could look (calm)',
      'Programs: All fine (ok)',
      'System changes: 1 to check (warn)',
      'Network: All fine (ok)',
      'Containers: 2 to fix, 1 to check (warn)',
      'Updates: 1 to fix (warn)',
    ]);
  });
  it('are green only where every check could look at every server', () => {
    expect(tiles(clean(FLEET)).every((x) => x.endsWith('All fine (ok)'))).toBe(true);
    expect(tiles(clean(MIXED)).every((x) => x.endsWith('Fine where we could look (calm)'))).toBe(
      true,
    );
    expect(tiles(OLD).every((x) => x.endsWith("Couldn't look (calm)"))).toBe(true);
    expect(tiles(BEFORE).slice(1, 5)).toEqual([
      'Logins: All fine (ok)',
      "Programs: Couldn't look (calm)",
      'System changes: All fine (ok)',
      // Uploads and calls out are Egress's, which agents of 1.33 have.
      'Network: Fine where we could look (calm)',
    ]);
    const learning = clean(FLEET);
    learning.checks.find((c) => c.code === 'port_new')!.state = 'learning';
    expect(tiles(learning)[0]).toBe('Open ports: Fine so far (ok)');
  });
  it('nothing there isn’t "All fine", and neither is what somebody marked as theirs', () => {
    const none = clean(FLEET);
    for (const c of none.checks) if (c.area === 'containers') c.state = 'none';
    none.checks.find((c) => c.code === 'ssh_key_new')!.ours = 2;
    expect(tiles(none)).toEqual([
      'Open ports: All fine (ok)',
      'Logins: Fine, 2 marked as yours (ok)',
      'Programs: All fine (ok)',
      'System changes: All fine (ok)',
      'Network: All fine (ok)',
      'Containers: Nothing here to check (calm)',
      'Updates: All fine (ok)',
    ]);
    expect(restOf(s, none, 'logins').list.map((c) => c.state)).toContain('2 marked by your team');
    // They try, and only a key opens it: that isn't "None found".
    const guessing = (tries: SecurityTries | null) =>
      restOf(s, none, 'logins', tries).list.find((c) => c.code === 'login_guessing')!.state;
    expect(guessing(TRIES)).toBe('4,989 tries, nothing to fix');
    expect(guessing(NONE)).toBe('None found');
    expect(guessing(null)).toBe('None found');
  });
});

describe("where it couldn't look", () => {
  it('is one row for each reason: whole servers first, then single checks', () => {
    expect(unseenOf(s, MIXED).map((u) => [u.title, u.line])).toEqual([
      ["We can't look at old-1", 'Its agent is too old for this. Update the agent.'],
      [
        "We couldn't check: Servers without a firewall",
        "On web-1. An agent that runs in Docker can't ask systemd on this Linux. Install the agent as a service instead of a container.",
      ],
      // An agent of 1.32 looks at what it knows: only the newer checks are missing there.
      [
        "We couldn't check: Password guessing, Logins after many wrong passwords and 30 more",
        'On old-2. Its agent is too old for this. Update the agent.',
      ],
    ]);
    expect(unseenOf(s, KUBE).map((u) => [u.title, u.line])).toEqual([
      [
        "We couldn't check: Redis without a password",
        'We ask Redis through Applications in a cluster. Add Redis under Applications.',
      ],
      [
        "We couldn't check: New SSH keys",
        "On both nodes. The agent can't read every user's files there. On a node it runs with few rights, and homes on another machine's disk are left out. The rest is looked at.",
      ],
      [
        "We couldn't check: Kernel holes attackers use",
        'On both nodes. The kernel belongs to the machine underneath, not to this one. Only the machine underneath can tell.',
      ],
    ]);
    expect(unseenOf(s, OLD)[0]!.title).toBe("We can't look at any server");
    expect(unseenOf(s, KUBE, 'containers')).toEqual([]);
  });

  it('a check that could not look is never among those that found nothing', () => {
    for (const a of [MIXED, KUBE, OLD]) {
      const blind = a.checks.filter((c) => c.blind).map((c) => c.code);
      expect(blind.length).toBeGreaterThan(0);
      for (const c of restOf(s, a).list) expect(blind).not.toContain(c.code);
    }
    expect(restOf(s, FLEET).list.length + new Set(FLEET.findings.map((f) => f.code)).size).toBe(
      FLEET.checks.length,
    );
  });
});

describe('the lanes', () => {
  const lanes = (a: SecurityAnswer) =>
    a.lanes.map((l) => {
      const v = laneView(s, l, a);
      return `${v.name} | ${v.say} | ${v.icon} ${v.mood} | ${v.to} | ${v.toSay}`;
    });
  it('servers: the worst first, whom it leads to and who came', () => {
    expect(lanes(FLEET)).toEqual([
      'SSH 22 | accepts passwords | lock warn | All servers | visited from outside',
      'Redis 6379 | no password | door warn | cache-1 | no stranger seen',
      'preview 8443 | new | door warn | web-2 | no stranger seen',
      'Website 443 | open on purpose | door ok | web-1 | your visitors',
      'node-app 9090 | open | door calm | web-2 | no stranger seen',
      'Docker 2375 | closed | lock ok | web-2 | only the server itself',
      'PostgreSQL 5432 | closed | lock ok | web-1 | only the server itself',
    ]);
  });
  it('a cluster: its doors by their names, and the nodes’ own ports', () => {
    expect(lanes(KUBE)).toEqual([
      'redis 6379 | should be closed | door warn | redis | ',
      'ingress-nginx-controller 443 | open on purpose | door ok | ingress-nginx-controller | your visitors',
      'Ingress 443 | open on purpose | door ok | api and 1 more | your visitors',
      'etcd 2379 | closed | lock ok | demo-control-plane | only your own network',
      'etcd 2380 | closed | lock ok | demo-control-plane | only your own network',
      'API server 6443 | closed | lock ok | demo-control-plane | only your own network',
      'kubelet 10250 | closed | lock ok | Both nodes | only your own network',
    ]);
  });
  it('says "no stranger seen" only where every one of its servers counts who comes', () => {
    const a = change(FLEET, {
      machines: FLEET.machines.map((m) => (m.node === 'web-2' ? { node: 'web-2' } : m)),
    });
    for (const l of a.lanes) delete l.reached;
    expect(lanes(a)[0]).toBe('SSH 22 | accepts passwords | lock warn | All servers | ');
    expect(lanes(a)[1]).toContain('no stranger seen');
    a.lanes[1]!.reached = true;
    expect(lanes(a)[1]).toContain('visited from outside');
    const node = a.lanes[4]!;
    expect(laneView(s, node, a, new Set([node.id])).toSay).toBe('visited from outside');
  });
  it('SSH while somebody guesses: the lock holds, and nobody says that no stranger was seen', () => {
    const [ssh] = structuredClone(FLEET.lanes);
    delete ssh!.reached;
    const say = (tries: SecurityTries, lane = ssh!) => {
      const v = laneView(s, lane, FLEET, new Set(), tries);
      return `${v.say} | ${v.icon} ${v.mood} | ${v.toSay}`;
    };
    expect(say({ ...TRIES, sure: true })).toBe('being guessed | lock warn | all turned away');
    expect(say(TRIES)).toBe('being guessed | lock warn | ');
    // Not this hour, but since yesterday.
    const earlier = { ...TRIES, nodes: TRIES.nodes.map((n) => ({ ...n, hour: 0 })) };
    expect(say(earlier)).toBe('accepts passwords | lock warn | ');
    expect(say(NONE)).toBe('accepts passwords | lock warn | no stranger seen');
    // Where only a key opens it, guessing changes nothing.
    expect(say({ ...TRIES, sure: true }, { ...ssh!, state: 'key' })).toBe(
      'only with a key | lock ok | all turned away',
    );
  });
});

describe('who comes', () => {
  it('a dot for each connection, up to 40, spread over the half minute', () => {
    expect(dotsOf(undefined, 1)).toEqual([]);
    expect(dotsOf({ id: 'x', public: 0, private: 0 }, 1)).toEqual([]);
    const few = dotsOf({ id: 'x', public: 2, private: 1 }, 7);
    expect(few.map((d) => d.outside).sort()).toEqual([false, true, true]);
    expect(few.map((d) => d.delay)).toEqual([0, 10, 20]);
    expect(new Set(few.map((d) => d.key)).size).toBe(3);
    const many = dotsOf({ id: 'x', public: 9000, private: 3 }, 8);
    expect(many).toHaveLength(40);
    // The three of the own network are still there.
    expect(many.filter((d) => !d.outside)).toHaveLength(1);
    expect(many.every((d) => d.delay >= 0 && d.delay < 30)).toBe(true);
  });

  it('the busiest ports of an answer, and nothing about who it was', () => {
    const [ssh, , , web] = FLEET.lanes;
    const v: SecurityVisits = {
      lanes: [
        { id: ssh!.id, public: 1, private: 0 },
        { id: web!.id, public: 1204, private: 6 },
        { id: 'gone', public: 5, private: 0 },
      ],
      hours: [],
    };
    expect(visitsOf(s, FLEET, v, NOW).map((x) => `${x.name}: ${x.say}`)).toEqual([
      'Website 443: 1,204 from outside, 6 from your own network',
      'SSH 22: 1 connection from outside',
    ]);
  });

  it('who was turned away: the address, the names we may know, where, and how often', () => {
    expect(triedTitle(s, TRIES, NOW)).toBe('Turned away just now');
    expect(triedTitle(s, TRIES, NOW + 3 * 3_600_000)).toBe('Turned away since yesterday');
    expect(triedOf(s, TRIES).map((x) => `${x.name}: ${x.say}`)).toEqual([
      '203.0.113.41: Tried root and admin on web-1, 38 times',
      '198.51.100.190: Tried git on web-2, wrong password',
      '192.0.2.77: Tried postgres and other names on web-1, 21 times',
      '2001:db8:4f2::1d: Tried another name on web-1, 9 times',
      '203.0.113.200: Tried ubuntu, test and oracle on web-2, 4 times',
    ]);
    const quiet = { node: 'web-1', addr: '192.0.2.9', n: 1, at: TRIES.latest[0]!.at };
    const came = { ...quiet, names: [], other: false, password: false };
    expect(triedOf(s, { ...TRIES, latest: [came] })[0]!.say).toBe('Tried to log in on web-1');
  });

  it('an hour nobody counted leaves a gap, a quiet one a line', () => {
    const hours = [null, 0, 50, 100];
    const bars = barsOf(s, hours, NOW);
    expect(bars.map((b) => b.height)).toEqual([1.5, 45, 90]);
    expect(bars.map((b) => b.now)).toEqual([false, false, true]);
    expect(bars[0]!.x).toBeGreaterThan(250);
    expect(bars.at(-1)!.title).toMatch(/^\d\d:00: 100$/);
  });
});

describe('"Yes, it\u2019s ours"', () => {
  it('asks what fits: is it yours, or is it on purpose; a hole has no such answer', () => {
    const ask = (a: SecurityAnswer) =>
      Object.fromEntries(rowsFor(a).map((r) => [r.code, answersOf(r.findings)]));
    expect(ask(FLEET)).toMatchObject({
      login_new_network: { kind: 'ours', done: false },
      port_new: { kind: 'ours', done: false },
      redis_open: { kind: 'purpose', done: false },
      ssh_password: { kind: 'purpose', done: false },
      package_exploited: null,
      reboot_pending: null,
    });
    // A login that wasn't theirs can be over; a job is over when it is gone.
    expect(ask(SIGNS)).toMatchObject({
      login_after_guessing: { kind: 'ours', done: true },
      cron_downloads: { kind: 'ours', done: false },
    });
    expect(answersOf([])).toBeNull();
  });

  it('lists what was marked, where, by whom and when', () => {
    expect(oursOf(s, FLEET, OURS, NOW).map((x) => `${x.title}: ${x.line}`)).toEqual([
      'A new port is open: preview on web-2. Marked as yours by Ada Admin, 5 January.',
      'A login came from a new network: ana on web-2. Marked as yours by Ada Admin, 5 January.',
      'A container controls Docker: traefik on web-1. Marked as on purpose by Ada Admin, 5 January.',
    ]);
    const login = structuredClone(OURS.items).find((x) => x.code === 'login_new_network');
    const done = { ...login!, code: 'login_after_guessing', how: 'done' as const, by: null };
    expect(oursOf(s, FLEET, { total: 1, items: [done] }, NOW)[0]!.line).toContain(
      'Marked as dealt with, 5 January.',
    );
  });
});

describe('the page', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });
  const ID = '01a18f2a-22a8-7457-94af-5a66bca41e97';
  const cluster = (over: Partial<Cluster> = {}): Cluster => ({
    id: ID,
    name: 'production',
    kind: 'server',
    status: 'active',
    nodeCount: 3,
    agentVersion: '1.33.0',
    firstSeenAt: '2026-11-01T00:00:00Z',
    lastSeenAt: '2026-12-28T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z',
    ingestFailure: null,
    updateAvailable: false,
    ...over,
  });
  const visits = (web = 12): SecurityVisits => ({
    lanes: FLEET.lanes.map((l) => ({ id: l.id, public: l.state === 'web' ? web : 0, private: 0 })),
    hours: Array.from({ length: 24 }, (_, i) => (i < 4 ? null : i * 10)),
  });
  async function open(
    answer: SecurityAnswer | null,
    one = cluster(),
    seen = visits(),
    { tries = NONE, role = 'owner', demo = false, more = {} }: Options = {},
  ) {
    const { calls } = mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: answer ? [one] : [] } },
      [`GET /api/v1/security?cluster=${ID}`]: { status: 200, body: answer },
      [`GET /api/v1/security/visits?cluster=${ID}`]: { status: 200, body: seen },
      [`GET /api/v1/security/tries?cluster=${ID}`]: tries
        ? { status: 200, body: tries }
        : problem(500, 'no'),
      [`GET /api/v1/security/ours?cluster=${ID}`]: { status: 200, body: OURS },
      ...more,
    });
    const { pinia, router, i18n } = await createPlugins('/security');
    const auth = useAuthStore();
    auth.user = { ...USER, role };
    auth.demoMode = demo;
    const w = mount(SecurityPage, {
      global: { plugins: [pinia, router, i18n] },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();
    return { w, calls };
  }
  interface Options {
    tries?: SecurityTries | null;
    role?: 'owner' | 'admin' | 'viewer';
    demo?: boolean;
    more?: Routes;
  }
  const POST = 'POST /api/v1/security/ours';
  const answersIn = (calls: { method: string; path: string; body?: unknown }[]) =>
    calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body]);
  const rows = (w: Awaited<ReturnType<typeof open>>['w']) =>
    w.findAll('[data-testid="security-row"]').map((r) => r.attributes('data-row'));

  it('many ports: the first six, and the rest behind a press', async () => {
    const lanes = [...FLEET.lanes, { ...FLEET.lanes[4]!, id: 'more', name: 'more', port: 9091 }];
    const { w } = await open(change(FLEET, { lanes }));
    expect(w.findAll('[data-testid="security-lane"]')).toHaveLength(6);
    const all = w.get('[data-testid="security-lanes-all"]');
    expect(all.text()).toBe('Show all 8 ports');
    await all.trigger('click');
    expect(all.attributes('aria-expanded')).toBe('true');
    expect(w.findAll('[data-testid="security-lane"]')).toHaveLength(8);
  });

  it('one sentence, the ports, and the findings with the worst first', async () => {
    const { w } = await open(FLEET);
    expect(w.get('[data-testid="security-headline"]').text()).toBe('3 things to check');
    expect(w.get('[data-testid="security-top"]').attributes('data-mood')).toBe('warn');
    // Seven ports are all shown: no button to hide a single one.
    expect(w.findAll('[data-testid="security-lane"]')).toHaveLength(7);
    expect(w.find('[data-testid="security-lanes-all"]').exists()).toBe(false);
    expect(rows(w)).toEqual([
      'redis_open',
      'login_new_network',
      'ssh_key_new',
      'login_guessing',
      'ssh_password',
      'package_exploited',
      'port_new',
      'container_docker_socket',
      'reboot_pending',
      'container_root',
    ]);
    // Three things wait for an answer: nothing here says that nobody got in.
    expect(w.text()).not.toMatch(/nobody got in|someone is inside/i);
  });

  it('a tile shows its own findings, and all again when pressed again', async () => {
    const { w } = await open(FLEET);
    const updates = w.get('[data-area="updates"]');
    await updates.trigger('click');
    expect(updates.attributes('aria-pressed')).toBe('true');
    expect(rows(w)).toEqual(['package_exploited', 'reboot_pending']);
    await updates.trigger('click');
    expect(rows(w)).toHaveLength(10);
  });

  it('a sign the worker has made no attack of yet: red, and one press to what to do', async () => {
    const { w } = await open(NEW_SIGNS, cluster(), visits(), { tries: TRIES });
    expect(w.get('[data-testid="security-headline"]').text()).toBe('2 signs of a break-in');
    expect(w.get('[data-testid="security-top"]').attributes('data-mood')).toBe('bad');
    expect(rows(w).slice(0, 2)).toEqual(['login_after_guessing', 'cron_downloads:runs']);
    const row = w.get('[data-row="login_after_guessing"]');
    const into = vi.fn();
    row.element.scrollIntoView = into;
    // A tile is picked: the way from the top shows the row all the same.
    await w.get('[data-area="updates"]').trigger('click');
    await w.get('[data-testid="security-go"]').trigger('click');
    await flushPromises();
    const button = w.get('[data-row="login_after_guessing"] [data-testid="security-fix"]');
    expect(button.attributes('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(button.element);
  });

  it('"How to fix it" opens the steps; Copy copies the command as it stands', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { w } = await open(FLEET);
    const row = w.get('[data-row="redis_open"]');
    expect(row.text()).toContain('Redis has no password');
    expect(row.text()).toContain('On cache-1. It is open to every network the firewall lets in.');
    const button = row.get('[data-testid="security-fix"]');
    expect(button.text()).toBe('How to fix it');
    expect(button.attributes('aria-expanded')).toBe('false');
    await button.trigger('click');
    expect(button.attributes('aria-expanded')).toBe('true');
    expect(button.attributes('aria-controls')).toBe(row.get('.drop').attributes('id'));
    const command = row.get('[data-testid="security-command"]').text();
    expect(command).toContain('CONFIG SET requirepass');
    await row.get('[data-testid="security-copy"]').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(command);
    expect(row.get('[data-testid="security-copy"]').text()).toBe('Copied');
    // Only one is open at a time.
    await w.get('[data-row="ssh_password"] [data-testid="security-fix"]').trigger('click');
    expect(w.findAll('.drop')).toHaveLength(1);
    // Two Linux families, two ways: each under its own servers.
    expect(w.get('[data-row="ssh_password"]').text()).toContain('On web-1 and web-2');
    // What may be yours is to check, not to fix.
    expect(w.get('[data-row="port_new"] [data-testid="security-fix"]').text()).toBe(
      'How to check it',
    );
  });

  it('somebody was turned away: who, where and how often, and the hours in amber', async () => {
    const { w } = await open(FLEET, cluster(), visits(), { tries: TRIES });
    const feed = w.get('[data-testid="security-feed"]');
    expect(feed.get('h3').text()).toBe('Turned away just now');
    expect(feed.findAll('li')[0]!.text()).toContain('203.0.113.41');
    expect(feed.findAll('li')[0]!.text()).toContain('Tried root and admin on web-1, 38 times');
    expect(w.get('[data-testid="security-hours"]').text()).toContain('Tries this hour');
    expect(w.get('[data-testid="security-hour"]').text()).toBe('126');
  });

  it('the page stands without the tries: nothing is said about them', async () => {
    const { w } = await open(FLEET, cluster(), visits(), { tries: null });
    expect(w.get('[data-testid="security-line"]').text()).toBe(
      'If they are yours, there is no sign of a break-in. 7 things to fix.',
    );
    expect(w.get('[data-testid="security-feed"] h3').text()).toBe('Visitors just now');
    expect(w.find('[role="alert"]').exists()).toBe(false);
  });

  it('dots set off one after another, stop with Pause, and are gone when they arrived', async () => {
    const { w } = await open(FLEET);
    const dots = () => w.findAll('[data-testid="security-dot"]');
    await vi.advanceTimersByTimeAsync(250);
    expect(dots()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(dots().length).toBeGreaterThan(1);
    const n = dots().length;
    await dots()[0]!.trigger('animationend');
    expect(dots()).toHaveLength(n - 1);
    expect(w.get('[data-testid="security-feed"]').text()).toContain('12 connections from outside');
    const pause = w.get('[data-testid="security-pause"]');
    await pause.trigger('click');
    expect(pause.text()).toBe('Play');
    const still = dots().length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dots()).toHaveLength(still);
    expect(dots().every((d) => d.attributes('data-paused') === '')).toBe(true);
  });

  it('asks again every half minute: a fixed thing is gone, new visitors are on top', async () => {
    const { w, calls } = await open(FLEET);
    const asked = (path: string) => calls.filter((c) => c.path.startsWith(path)).length;
    expect([asked('/api/v1/security?'), asked('/api/v1/security/visits')]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(37_000);
    await flushPromises();
    expect([asked('/api/v1/security?'), asked('/api/v1/security/visits')]).toEqual([2, 2]);
    const feed = w.get('[data-testid="security-feed"]').findAll('li');
    expect(feed.length).toBe(2);
    expect(feed[0]!.text()).toMatch(/now|\d+ s ago/);
  });

  it('"Yes, it\u2019s ours" on the row: one press, the page asks again, and Undo takes it back', async () => {
    const key = FLEET.findings.find((f) => f.code === 'ssh_key_new')!;
    const { w, calls } = await open(FLEET, cluster(), visits(), {
      more: {
        [`GET /api/v1/security?cluster=${ID}`]: [
          { status: 200, body: FLEET },
          { status: 200, body: { ...answered(FLEET), ours: 1 } },
          { status: 200, body: FLEET },
        ],
        [POST]: { status: 201, body: { ids: ['e1'] } },
        [`${POST}/undo`]: { status: 204 },
      },
    });
    const button = w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]');
    expect(button.text()).toBe("Yes, it's ours");
    await button.trigger('click');
    await flushPromises();
    expect(answersIn(calls)).toEqual([
      ['/api/v1/security/ours', { cluster: ID, findings: [key.id], how: 'ours' }],
    ]);
    expect(rows(w)).not.toContain('ssh_key_new');
    // Nothing waits for an answer any more: green, and what was marked is counted.
    expect(w.get('[data-testid="security-headline"]').text()).toBe('Nobody got in');
    expect(w.get('[data-testid="security-marked"]').text()).toContain('1 marked by your team');
    // The pressed button is gone: the focus stays in the list.
    expect(document.activeElement).toBe(w.get('[data-testid="security-list"]').element);
    const toast = useToastStore();
    expect(toast.toasts.map((x) => x.message)).toEqual(['Marked as yours.']);
    toast.act(toast.toasts[0]!.id);
    await flushPromises();
    expect(answersIn(calls)[1]).toEqual([
      '/api/v1/security/ours/undo',
      { cluster: ID, ids: ['e1'] },
    ]);
    expect(rows(w)).toContain('ssh_key_new');
    expect(toast.toasts.map((x) => x.message)).toEqual(['Taken back. It is in the list again.']);
  });

  it('a sign of a break-in and a thing to fix are answered below their steps, not on the row', async () => {
    const { w, calls } = await open(NEW_SIGNS, cluster(), visits(), {
      more: { [POST]: { status: 201, body: { ids: ['e1'] } } },
    });
    const row = w.get('[data-row="login_after_guessing"]');
    expect(row.find('[data-testid="security-ours"]').exists()).toBe(false);
    await row.get('[data-testid="security-fix"]').trigger('click');
    const box = row.get('[data-testid="security-answers"]');
    expect(box.get('[data-testid="security-done"]').text()).toBe("It's dealt with");
    await box.get('[data-testid="security-done"]').trigger('click');
    await flushPromises();
    expect(answersIn(calls)[0]![1]).toMatchObject({ how: 'done' });
    await w.get('[data-row="ssh_password"] [data-testid="security-fix"]').trigger('click');
    const purpose = w.get('[data-row="ssh_password"] [data-testid="security-ours"]');
    // Two servers take passwords the same way: one answer for both.
    expect(purpose.text()).toBe("They're on purpose");
    // An update has no such answer.
    await w.get('[data-row="package_exploited"] [data-testid="security-fix"]').trigger('click');
    expect(w.find('[data-testid="security-answers"]').exists()).toBe(false);
  });

  it('a viewer, and a visitor of the demo, read it all and answer nothing', async () => {
    for (const who of [{ role: 'viewer' as const }, { demo: true }]) {
      const { w } = await open({ ...FLEET, ours: 3 }, cluster(), visits(), who);
      expect(rows(w)).toContain('ssh_key_new');
      await w.get('[data-row="ssh_password"] [data-testid="security-fix"]').trigger('click');
      expect(w.find('[data-testid="security-ours"]').exists()).toBe(false);
      const list = w.get('[data-testid="security-marked"]');
      (list.element as HTMLDetailsElement).open = true;
      await list.trigger('toggle');
      await flushPromises();
      expect(w.findAll('[data-testid="security-marked-item"]')).toHaveLength(3);
      expect(w.find('[data-testid="security-back"]').exists()).toBe(false);
      w.unmount();
    }
  });

  it('an answer that fails says so, and the row stays', async () => {
    for (const [status, message] of [
      [500, "That couldn't be saved. Try again."],
      [409, 'That is more than we can remember for one cluster. Take some back first.'],
    ] as const) {
      const { w } = await open(FLEET, cluster(), visits(), {
        more: { [POST]: problem(status, 'no') },
      });
      await w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]').trigger('click');
      await flushPromises();
      expect(useToastStore().toasts.map((x) => [x.message, x.tone])).toEqual([
        [message, 'warning'],
      ]);
      expect(rows(w)).toContain('ssh_key_new');
      const again = w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]');
      expect(again.attributes('disabled')).toBeUndefined();
      w.unmount();
    }
  });

  it('the list of what was marked: read when it is opened, and each can be taken back', async () => {
    const { w, calls } = await open({ ...FLEET, ours: 3 }, cluster(), visits(), {
      more: { [`${POST}/undo`]: { status: 204 } },
    });
    const list = w.get('[data-testid="security-marked"]');
    expect(calls.some((c) => c.path.startsWith('/api/v1/security/ours'))).toBe(false);
    (list.element as HTMLDetailsElement).open = true;
    await list.trigger('toggle');
    await flushPromises();
    const items = w.findAll('[data-testid="security-marked-item"]');
    expect(items).toHaveLength(3);
    const back = items[2]!.get('[data-testid="security-back"]');
    expect(back.attributes('aria-label')).toContain('traefik on web-1');
    await back.trigger('click');
    await flushPromises();
    expect(answersIn(calls)).toEqual([
      ['/api/v1/security/ours/undo', { cluster: ID, ids: [OURS.items[2]!.id] }],
    ]);
  });

  it('says where it could not look, with the update for old agents, and is not green', async () => {
    const { w } = await open(MIXED);
    const unseen = w.findAll('[data-testid="security-unseen"]');
    expect(unseen[0]!.text()).toContain("We can't look at old-1");
    expect(unseen[0]!.find('[data-testid="security-update"]').exists()).toBe(true);
    expect(w.get('[data-testid="security-top"]').attributes('data-mood')).toBe('calm');
    expect(w.text()).not.toContain('All fine');
  });

  it('nothing could be looked at: only that, why, and what helps', async () => {
    const { w } = await open(OLD);
    expect(w.get('[data-testid="security-headline"]').text()).toBe("We can't look yet");
    expect(w.find('[data-testid="security-update-top"]').exists()).toBe(true);
    expect(w.find('[data-testid="security-tile"]').exists()).toBe(false);
    expect(w.find('[data-testid="security-lanes"]').exists()).toBe(false);
  });

  it('older agents: what they can see is shown, and the update stands on top', async () => {
    for (const [answer, says] of [
      [OPEN_ONLY, "We can't look for a break-in here yet."],
      [BEFORE, '4 things to fix.'],
    ] as const) {
      const { w } = await open(answer);
      expect(w.get('[data-testid="security-line"]').text()).toContain(says);
      expect(w.find('[data-testid="security-update-top"]').exists()).toBe(true);
      expect(w.find('[data-testid="security-tile"]').exists()).toBe(true);
      w.unmount();
    }
  });

  it('no counting there: it says why, and shows no empty chart', async () => {
    const a = change(FLEET, { machines: FLEET.machines.map(({ node }) => ({ node })) });
    const { w } = await open(a, cluster(), { lanes: [], hours: Array(24).fill(null) });
    expect(w.get('[data-testid="security-feed"]').text()).toContain("We can't count visits here");
    expect(w.find('[data-testid="security-hours"]').exists()).toBe(false);
    expect(w.find('[data-testid="security-pause"]').exists()).toBe(false);
  });

  it('no agent ever reported: the same words as on the other pages', async () => {
    const empty = change(OLD, { machines: [], checks: [], lookedAt: null });
    const { w } = await open(empty, cluster({ firstSeenAt: null, status: 'pending' }));
    expect(w.get('[data-testid="security-waiting"]').text()).toContain(
      'Waiting for the first server',
    );
  });

  describe('another cluster is picked', () => {
    const OTHER = '01a18f2a-22a8-7457-94af-5a66bca41e98';
    const two = {
      'GET /api/v1/clusters': {
        status: 200,
        body: { clusters: [cluster(), cluster({ id: OTHER, name: 'staging' })] },
      },
      [`GET /api/v1/security/visits?cluster=${OTHER}`]: { status: 200, body: visits() },
      [`GET /api/v1/security/tries?cluster=${OTHER}`]: { status: 200, body: NONE },
    };
    const pick = async () => {
      useClustersStore().select(OTHER);
      await flushPromises();
    };
    // The browser remembers which one was picked.
    afterEach(() => localStorage.clear());

    it('nothing of the first one stays: the skeleton, and an error if the other can’t be had', async () => {
      const { w } = await open(answered(FLEET), cluster(), visits(), {
        more: { ...two, [`GET /api/v1/security?cluster=${OTHER}`]: problem(500, 'no') },
      });
      expect(w.get('[data-testid="security-headline"]').text()).toBe('Nobody got in');
      await pick();
      expect(w.text()).not.toContain('Nobody got in');
      expect(w.find('[data-testid="security-tile"]').exists()).toBe(false);
      expect(w.get('[data-testid="error-state"]').text()).toContain(
        'Security could not be loaded.',
      );
    });

    it('Undo is for the cluster the answer was given for', async () => {
      const undo = `${POST}/undo`;
      const { w, calls } = await open(FLEET, cluster(), visits(), {
        more: {
          ...two,
          [`GET /api/v1/security?cluster=${OTHER}`]: { status: 200, body: clean(FLEET) },
          [POST]: { status: 201, body: { ids: ['m1'] } },
          [undo]: { status: 204 },
        },
      });
      await w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]').trigger('click');
      await flushPromises();
      await pick();
      const toast = useToastStore();
      toast.act(toast.toasts[0]!.id);
      await flushPromises();
      expect(answersIn(calls).at(-1)).toEqual([
        '/api/v1/security/ours/undo',
        { cluster: ID, ids: ['m1'] },
      ]);
    });
  });

  it('WatchLog doesn’t answer: it says from when this is, and nothing here is green', async () => {
    const { w } = await open(answered(FLEET));
    const mood = () => w.get('[data-testid="security-top"]').attributes('data-mood');
    expect(mood()).toBe('ok');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('no network')));
    await vi.advanceTimersByTimeAsync(45_000);
    await flushPromises();
    expect(w.get('[data-testid="error-state"]').text()).toMatch(
      /This could not be refreshed\. What you see is from today at \d\d:\d\d\./,
    );
    expect(mood()).toBe('calm');
    expect(w.findAll('[data-testid="security-tile"][data-mood="ok"]')).toHaveLength(0);
  });

  it('no cluster at all', async () => {
    const { w } = await open(null);
    expect(w.text()).toContain('No cluster or servers yet');
  });

  it('names from the monitored side are text: no markup, no link', async () => {
    const evil = '<img src=x onerror=alert(1)><a href="https://evil.example">x</a>';
    const a = change(FLEET, {
      findings: FLEET.findings.map((f) => ({
        ...f,
        facts: { ...f.facts, ...(f.facts.name ? { name: evil } : {}) },
      })),
      lanes: FLEET.lanes.map((l) => ({ ...l, kind: '', name: evil })),
    });
    const { w } = await open(a);
    for (const b of w.findAll('[data-testid="security-fix"]')) await b.trigger('click');
    expect(w.find('img').exists()).toBe(false);
    expect(w.findAll('a').map((x) => x.attributes('href'))).toEqual([
      'https://watchlog.io/docs/security-checks/',
    ]);
    expect(w.text()).toContain('<img src=x');
  });
});
