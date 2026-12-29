// SPDX-License-Identifier: AGPL-3.0-only
// The Security page (SPEC §4.20) on answers the real backend gave (test/fixtures/security): one
// sentence on top, the ports with their dots, who was turned away, the tiles, the findings with
// what helps and "Yes, it’s ours", and where it couldn’t look. It never says "All fine" of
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
  headline,
  oursOf,
  restOf,
  rowsFor,
  speaker,
  tilesOf,
  unseenOf,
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
import { runsOf } from '../e2e/fixtures/security-runs';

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
/** A changed copy: nothing in it is the fixture’s own. */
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
  headline(s, a, rowsFor(a), { tries });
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
  it('first what may be somebody’s who got in: nobody got in only if it is theirs', () => {
    expect(top(FLEET, TRIES)).toEqual({
      title: '3 things to check',
      line: 'If they’re yours, nobody got in. 7 things to fix.',
      note: '',
      mood: 'warn',
    });
    const one = change(answered(FLEET), {
      findings: FLEET.findings.filter((f) => f.code === 'ssh_key_new'),
    });
    expect(top(one, NONE)).toMatchObject({
      title: '1 thing to check',
      line: 'If it’s yours, nobody got in.',
      mood: 'warn',
    });
  });

  it('nobody got in: nothing waits for an answer, though there are doors to close', () => {
    const calm = answered(FLEET);
    expect(top(calm, { ...TRIES, sure: true })).toEqual({
      title: 'Nobody got in',
      line: '7 things to fix.',
      note: '',
      mood: 'ok',
    });
    // Who was turned away stands there when there is nothing to do; whether all were isn’t
    // always known.
    expect(top(clean(FLEET), { ...TRIES, sure: true }).line).toBe(
      '4,989 tries since yesterday. All turned away.',
    );
    expect(top(clean(FLEET), TRIES).line).toBe('4,989 tries since yesterday.');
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
    // Where it couldn’t look, or waits for an answer, it says that first and the number too.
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
    // Which servers, and what isn’t looked at there.
    expect(top(MIXED)).toEqual({
      title: 'No sign of a break-in where we could look',
      line: '3 things to fix.',
      note: 'We can’t see everything on old-1, old-2 and web-1: Open ports, Logins and 5 more.',
      mood: 'warn',
    });
    expect(top(KUBE)).toMatchObject({
      line: 'If they are yours, there is no sign of a break-in where we could look. 4 things to fix.',
      note: 'We can’t see everything on demo-control-plane and demo-worker: Open ports, Logins and Updates.',
    });
    // Agents of 1.33 don’t look at what runs.
    expect(top(BEFORE)).toMatchObject({
      title: 'No sign of a break-in where we could look',
      note: 'We can’t see everything on web-1 and web-2: Programs, Network and Containers.',
      mood: 'warn',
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
      line: 'We can’t look for a break-in here yet. Their agents are too old for this. Update the agents.',
      note: '',
      mood: 'warn',
    });
    expect(top(clean(OPEN_ONLY))).toMatchObject({
      title: 'Nothing to fix where we could look',
      mood: 'warn',
    });
    expect(top(OLD)).toEqual({
      title: 'We can’t look yet',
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
    for (const a of [SIGNS, KUBE, MIXED, BEFORE, OPEN_ONLY, OLD, clean(MIXED), clean(KUBE)])
      for (const tries of [null, TRIES, { ...TRIES, sure: true }])
        expect(says(a, tries)).not.toMatch(/nobody|got in/i);
    // While something waits for an answer it is only said with an "if", and not after an attack.
    expect(says(FLEET)).toMatch(/^3 things to check If they’re yours, nobody got in\./);
    expect(says({ ...FLEET, past: 1 })).not.toMatch(/nobody|got in/i);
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
      for (const a of [blind, learning]) {
        expect(says(a)).not.toMatch(/nobody|got in/i);
        const waits = { ...a, findings: FLEET.findings };
        expect(says(waits)).not.toMatch(/nobody|got in/i);
      }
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
      'Open ports: 1 to check, 2 to fix (warn)',
      'Logins: 2 to check, 1 to fix (warn)',
      'Programs: All fine (ok)',
      'System changes: All fine (ok)',
      'Network: All fine (ok)',
      'Containers: 2 to fix (warn)',
      'Updates: 2 to fix (warn)',
    ]);
    expect(tiles(SIGNS).slice(1, 4)).toEqual([
      'Logins: 1 sign of a break-in, 1 to check, 1 to fix (bad)',
      'Programs: All fine (ok)',
      'System changes: 1 sign of a break-in, 1 to check (bad)',
    ]);
    expect(tiles(KUBE)).toEqual([
      'Open ports: 1 to fix (warn)',
      'Logins: Fine where we could look (calm)',
      'Programs: All fine (ok)',
      'System changes: 1 to check (warn)',
      'Network: All fine (ok)',
      'Containers: 1 to check, 2 to fix (warn)',
      'Updates: 1 to fix (warn)',
    ]);
  });
  it('are green only where every check could look at every server', () => {
    expect(tiles(clean(FLEET)).every((x) => x.endsWith('All fine (ok)'))).toBe(true);
    expect(tiles(clean(MIXED)).every((x) => x.endsWith('Fine where we could look (calm)'))).toBe(
      true,
    );
    expect(tiles(OLD).every((x) => x.endsWith('Couldn’t look (calm)'))).toBe(true);
    expect(tiles(BEFORE).slice(1, 5)).toEqual([
      'Logins: All fine (ok)',
      'Programs: Couldn’t look (calm)',
      'System changes: All fine (ok)',
      // Uploads and calls out are Egress’s, which agents of 1.33 have.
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
    // They try, and only a key opens it: that isn’t "None found".
    const guessing = (tries: SecurityTries | null) =>
      restOf(s, none, 'logins', tries).list.find((c) => c.code === 'login_guessing')!.state;
    expect(guessing(TRIES)).toBe('4,989 tries, nothing to fix');
    expect(guessing(NONE)).toBe('None found');
    expect(guessing(null)).toBe('None found');
  });
});

describe('where it couldn’t look', () => {
  it('is one row for each reason: whole servers first, then single checks', () => {
    expect(unseenOf(s, MIXED).map((u) => [u.title, u.line])).toEqual([
      ['We can’t look at old-1', 'Its agent is too old for this. Update the agent.'],
      [
        'We couldn’t look for: Servers without a firewall',
        'On web-1. An agent that runs in Docker can’t see the services of this Linux. Install the agent as a service instead of a container.',
      ],
      // An agent of 1.32 looks at what it knows: only the newer checks are missing there.
      [
        'We couldn’t look for: Password guessing, Logins after many wrong passwords and 30 more',
        'On old-2. Its agent is too old for this. Update the agent.',
      ],
    ]);
    expect(unseenOf(s, KUBE).map((u) => [u.title, u.line])).toEqual([
      [
        'We couldn’t look for: Redis without a password',
        'We ask Redis through Applications in a cluster. Add Redis under Applications.',
      ],
      [
        'We couldn’t look for: New SSH keys',
        'On both nodes. The agent can’t read every user’s files there. On a node it runs with few rights, and homes on another machine’s disk are left out. The rest is looked at.',
      ],
      [
        'We couldn’t look for: Kernel holes attackers use',
        'On both nodes. The kernel belongs to the machine underneath, not to this one. Only the machine underneath can tell.',
      ],
    ]);
    expect(unseenOf(s, OLD)[0]!.title).toBe('We can’t look at any server');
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

describe('"Yes, it’s ours"', () => {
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
    // A login that wasn’t theirs can be over; a job is over when it is gone.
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
    localStorage.clear();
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
    await vi.dynamicImportSettled();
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
  type W = Awaited<ReturnType<typeof open>>['w'];
  const tabs = (w: W) =>
    w.findAll('[data-testid="security-tab"]').map((t) => t.attributes('data-tab'));
  const openTab = async (w: W, tab: string) => {
    await w.get(`[data-testid="security-tab"][data-tab="${tab}"]`).trigger('click');
    await vi.dynamicImportSettled();
    await flushPromises();
  };
  const rows = (w: W) =>
    w.findAll('[data-testid="security-row"]').map((r) => r.attributes('data-row'));
  const doors = (w: W) => w.findAll('[data-testid="scene-door"]');
  const head = (w: W) => w.get('[data-testid="scene-side-head"]').text();

  it('the tiles are tabs: "Right now" first and open, then an area each', async () => {
    const { w } = await open(FLEET);
    expect(tabs(w)[0]).toBe('now');
    expect(tabs(w)).toEqual([
      ...['now', 'ports', 'logins', 'containers'],
      ...['programs', 'changes', 'network', 'updates'],
    ]);
    const now = w.get('[data-testid="security-tab"][data-tab="now"]');
    expect(now.attributes('aria-selected')).toBe('true');
    // The sphere and its side box stand on "Right now"; the old lanes and feed are gone.
    expect(w.get('[data-testid="security-panel"]').find('canvas').exists()).toBe(true);
    expect(w.find('[data-testid="scene-side"]').exists()).toBe(true);
    expect(w.find('[data-testid="security-lane"]').exists()).toBe(false);
    expect(w.find('[data-testid="security-feed"]').exists()).toBe(false);
    // Three things wait for an answer: that nobody got in is only said with an "if".
    expect(w.text()).not.toMatch(/(?<!If they’re yours, )nobody got in|someone is inside/i);
    // During an attack there is no "Right now" tab (the attack card is the sphere).
    expect(w.get('[data-testid="security-headline"]').text()).toBe('3 things to check');
    expect(w.get('[data-testid="security-top"]').attributes('data-mood')).toBe('warn');
  });

  it('ports: a door for each port, the worst first, and the rest behind a press', async () => {
    const lanes = [...FLEET.lanes, { ...FLEET.lanes[4]!, id: 'more', name: 'more', port: 9091 }];
    const { w } = await open(change(FLEET, { lanes }));
    await openTab(w, 'ports');
    expect(doors(w)).toHaveLength(6);
    const all = w.get('[data-testid="scene-doors-all"]');
    expect(all.text()).toContain('Show all 8');
    await all.trigger('click');
    await flushPromises();
    expect(doors(w)).toHaveLength(8);
    // The website first, as drawn, and right after it what is to close: that one is pressed.
    expect(doors(w).map((d) => d.attributes('data-kind'))).toEqual(
      expect.arrayContaining(['web', 'fix', 'new', 'open', 'closed']),
    );
    expect(doors(w)[0]!.attributes('data-kind')).toBe('web');
    expect(doors(w)[1]!.attributes('data-kind')).toBe('fix');
    expect(doors(w)[1]!.attributes('aria-pressed')).toBe('true');
  });

  it('ports: a door to close shows the command, and after Copy it waits for the agent', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { w } = await open(FLEET);
    await openTab(w, 'ports');
    await w.get('[data-door="redis_open"]').trigger('click');
    expect(head(w)).toBe('Redis lets everyone in');
    const side = w.get('[data-testid="scene-side"]');
    await side.get('[data-testid="scene-how"]').trigger('click');
    const command = side.get('[data-testid="security-command"]').text();
    expect(command).toContain('CONFIG SET requirepass');
    // No false tick: the door only waits until the next look says the finding is gone.
    expect(side.find('[data-testid="scene-waiting"]').exists()).toBe(false);
    await side.get('[data-testid="security-copy"]').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(command);
    expect(side.find('[data-testid="scene-waiting"]').exists()).toBe(true);
  });

  it('ports: a new port asks whether it is yours, not how to fix it', async () => {
    const { w } = await open(FLEET);
    await openTab(w, 'ports');
    await w.get('[data-door="port_new"]').trigger('click');
    const side = w.get('[data-testid="scene-side"]');
    expect(side.get('[data-testid="scene-ours"]').text()).toBe('Yes, it’s ours');
  });

  it('logins: the wall, a login to check with Yes/No, and a No turns the page red', async () => {
    const { w } = await open(FLEET, cluster(), visits(), { tries: TRIES });
    await openTab(w, 'logins');
    // login_new_network has a time, so it is a mark above the wall; the wall shows the tries.
    const mark = w.get('[data-testid="scene-mark"][data-mark="ask"]');
    expect(mark.attributes('aria-label')).toContain('ana');
    await mark.trigger('click');
    const side = w.get('[data-testid="scene-side"]');
    expect(side.get('[data-testid="scene-ours"]').text()).toBe('Yes, it’s ours');
    await side.get('[data-testid="scene-no"]').trigger('click');
    await flushPromises();
    expect(head(w)).toBe('Lock ana out first');
    const command = () => w.get('[data-testid="scene-side"] [data-testid="security-command"]');
    expect(command().text()).toBe("sudo usermod -e 1 'ana' && sudo pkill -KILL -u 'ana'");
    const top = () => w.get('[data-testid="security-headline"]').text();
    expect(top()).toBe('You said a login wasn’t yours');
    expect(w.get('[data-tab="logins"]').attributes('data-mood')).toBe('bad');
    // It outlives a reload, and "Undo my answer" takes it back.
    w.unmount();
    const { w: again } = await open(FLEET, cluster(), visits(), { tries: TRIES });
    expect(again.get('[data-testid="security-headline"]').text()).toBe(
      'You said a login wasn’t yours',
    );
    await openTab(again, 'logins');
    await again.get('[data-testid="scene-undo"]').trigger('click');
    await flushPromises();
    expect(again.get('[data-testid="security-headline"]').text()).toBe('3 things to check');
    expect(Object.keys(localStorage).join()).not.toContain('notours');
    // A login we only flagged (no time) and a login to limit are listed, not drawn as marks.
    expect(rows(again)).toContain('ssh_key_new');
    expect(rows(again)).toContain('login_guessing');
    expect(rows(again)).not.toContain('login_new_network');
  });

  /** What runs where, as the backend, the pods, the containers and the map answer it. */
  const running = (answer: SecurityAnswer): Routes => {
    const r = runsOf(answer as unknown as Parameters<typeof runsOf>[0]);
    return {
      [`GET /api/v1/security/containers?cluster=${ID}`]: { status: 200, body: r.containers },
      [`GET /api/v1/clusters/${ID}/pods`]: { status: 200, body: { pods: r.pods } },
      [`GET /api/v1/clusters/${ID}/docker/containers?range=300`]: {
        status: 200,
        body: { containers: r.docker },
      },
      [`GET /api/v1/clusters/${ID}/service-map`]: { status: 200, body: r.map },
    };
  };

  it('containers: a hexagon for each container, and how far somebody inside gets', async () => {
    const { w, calls } = await open(FLEET, cluster(), visits(), { more: running(FLEET) });
    // Nothing of it is loaded before the tab is opened.
    expect(calls.some((c) => c.path.includes('/containers'))).toBe(false);
    await openTab(w, 'containers');
    const cells = w.findAll('[data-testid="scene-cell"]');
    expect(cells.length).toBeGreaterThan(10);
    for (const c of cells) expect(c.attributes('aria-label')).toMatch(/\w/);
    const say = () => w.get('[data-testid="scene-reach-head"]').text();
    expect(say()).toBe('They would control all of web-1');
    expect(head(w)).toContain('traefik');
    await w.get('[data-testid="scene-chip-ordinary"]').trigger('click');
    expect(say()).toBe('They would control one container');
    // What the picture shows isn’t a row as well.
    expect(rows(w)).not.toContain('container_docker_socket');
  });

  it('containers of a cluster: pods inside their nodes, and what fits no pod is a row', async () => {
    const { w } = await open(KUBE, cluster({ kind: 'kubernetes' }), visits(), {
      more: running(KUBE),
    });
    await openTab(w, 'containers');
    expect(w.findAll('[data-testid="scene-home"]')).toHaveLength(KUBE.machines.length);
    expect(w.findAll('[data-testid="scene-cell"]').length).toBeGreaterThan(5);
    expect(rows(w)).toContain('cluster_admin_new:new');
  });

  it('containers: no scene without its hexagons, and words where they can’t be had', async () => {
    const { w } = await open(FLEET, cluster(), visits(), {
      more: {
        ...running(FLEET),
        [`GET /api/v1/security/containers?cluster=${ID}`]: problem(500, 'no'),
      },
    });
    await openTab(w, 'containers');
    expect(w.find('[data-testid="scene-reach"]').exists()).toBe(false);
    expect(w.find('[data-testid="scene-plain"]').exists()).toBe(true);
    // Then every finding is a row.
    expect(rows(w)).toContain('container_docker_socket');
  });

  it('no text on the page has the code of a check in it', async () => {
    const code = /\b[a-z]+(_[a-z0-9]+)+\b/;
    for (const [answer, kind] of [
      [FLEET, 'server'],
      [KUBE, 'kubernetes'],
      [MIXED, 'server'],
      [SIGNS, 'server'],
    ] as const) {
      const { w } = await open(answer, cluster({ kind }), visits(), {
        tries: TRIES,
        more: running(answer),
      });
      const codes = new Set(answer.checks.map((c) => c.code as string));
      for (const tab of tabs(w)) {
        await openTab(w, tab!);
        for (const how of w.findAll('[data-testid="scene-how"]')) await how.trigger('click');
        const said = [
          w.get('[data-testid="security-card"]').text(),
          ...w
            .findAll('[aria-label], [title]')
            .map((x) => `${x.attributes('aria-label') ?? ''} ${x.attributes('title') ?? ''}`),
        ].join('\n');
        for (const word of said.match(new RegExp(code, 'g')) ?? [])
          expect(codes).not.toContain(word);
      }
      w.unmount();
    }
  });

  it('a plain tab lists its findings with how to fix them', async () => {
    const { w } = await open(FLEET);
    await openTab(w, 'updates');
    expect(rows(w)).toEqual(['package_exploited', 'reboot_pending']);
    const row = w.get('[data-row="package_exploited"]');
    await row.get('[data-testid="security-fix"]').trigger('click');
    expect(row.find('[data-testid="security-command"]').exists()).toBe(true);
  });

  it('a sign of a break-in is listed on its tab even before the worker makes an attack', async () => {
    const { w } = await open(NEW_SIGNS, cluster(), visits(), { tries: TRIES });
    expect(w.get('[data-testid="security-headline"]').text()).toBe('2 signs of a break-in');
    expect(w.get('[data-testid="security-top"]').attributes('data-mood')).toBe('bad');
    // "What to do" leads to the sign on its own tab.
    await w.get('[data-testid="security-go"]').trigger('click');
    await flushPromises();
    expect(rows(w)).toContain('login_after_guessing');
  });

  it('"Yes, it’s ours" on a login: one press, the page asks again, and Undo takes it back', async () => {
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
    await openTab(w, 'logins');
    const button = w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]');
    expect(button.text()).toBe('Yes, it’s ours');
    await button.trigger('click');
    await flushPromises();
    expect(answersIn(calls)).toEqual([
      ['/api/v1/security/ours', { cluster: ID, findings: [key.id], how: 'ours' }],
    ]);
    expect(rows(w)).not.toContain('ssh_key_new');
    // Nothing waits for an answer any more: back to "Right now", green, and what was marked counted.
    expect(w.get('[data-testid="security-headline"]').text()).toBe('Nobody got in');
    const toast = useToastStore();
    expect(toast.toasts.map((x) => x.message)).toEqual(['Marked as yours.']);
    toast.act(toast.toasts[0]!.id);
    await flushPromises();
    expect(answersIn(calls)[1]).toEqual([
      '/api/v1/security/ours/undo',
      { cluster: ID, ids: ['e1'] },
    ]);
    expect(toast.toasts.map((x) => x.message)).toEqual(['Taken back. It is in the list again.']);
  });

  it('an answer that fails says so, and the finding stays', async () => {
    const { w } = await open(FLEET, cluster(), visits(), {
      more: { [POST]: problem(500, 'no') },
    });
    await openTab(w, 'logins');
    await w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]').trigger('click');
    await flushPromises();
    expect(useToastStore().toasts.map((x) => [x.message, x.tone])).toEqual([
      ['That couldn’t be saved. Try again.', 'warning'],
    ]);
    expect(rows(w)).toContain('ssh_key_new');
    const again = w.get('[data-row="ssh_key_new"] [data-testid="security-ours"]');
    expect(again.attributes('disabled')).toBeUndefined();
  });

  it('a viewer, and a visitor of the demo, read it all and answer nothing', async () => {
    for (const who of [{ role: 'viewer' as const }, { demo: true }]) {
      const { w } = await open({ ...FLEET, ours: 3 }, cluster(), visits(), who);
      await openTab(w, 'logins');
      expect(rows(w)).toContain('ssh_key_new');
      expect(w.find('[data-testid="scene-ours"]').exists()).toBe(false);
      expect(w.find('[data-row="ssh_key_new"] [data-testid="security-ours"]').exists()).toBe(false);
      w.unmount();
    }
  });

  it('says where it could not look, with the update for old agents, and is not green', async () => {
    const { w } = await open(MIXED);
    await openTab(w, 'programs');
    const unseen = w.findAll('[data-testid="security-unseen"]');
    expect(unseen[0]!.text()).toContain('We can’t look at old-1');
    expect(unseen[0]!.find('[data-testid="security-update"]').exists()).toBe(true);
    expect(w.get('[data-testid="security-top"]').attributes('data-mood')).toBe('warn');
    expect(w.text()).not.toContain('All fine');
  });

  it('nothing could be looked at: only that, why, and what helps — no tabs', async () => {
    const { w } = await open(OLD);
    expect(w.get('[data-testid="security-headline"]').text()).toBe('We can’t look yet');
    expect(w.find('[data-testid="security-update-top"]').exists()).toBe(true);
    expect(w.find('[data-testid="security-tab"]').exists()).toBe(false);
    expect(w.find('canvas').exists()).toBe(false);
  });

  it('older agents: what they can see is shown, and the update stands on top', async () => {
    for (const [answer, says] of [
      [OPEN_ONLY, 'We can’t look for a break-in here yet.'],
      [BEFORE, '4 things to fix.'],
    ] as const) {
      const { w } = await open(answer);
      expect(w.get('[data-testid="security-line"]').text()).toContain(says);
      expect(w.find('[data-testid="security-update-top"]').exists()).toBe(true);
      expect(w.find('[data-testid="security-tab"]').exists()).toBe(true);
      w.unmount();
    }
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
      await vi.dynamicImportSettled();
      await flushPromises();
    };
    afterEach(() => localStorage.clear());

    it('nothing of the first one stays: the skeleton, and an error if the other can’t be had', async () => {
      const { w } = await open(answered(FLEET), cluster(), visits(), {
        more: { ...two, [`GET /api/v1/security?cluster=${OTHER}`]: problem(500, 'no') },
      });
      expect(w.get('[data-testid="security-headline"]').text()).toBe('Nobody got in');
      await pick();
      expect(w.text()).not.toContain('Nobody got in');
      expect(w.find('[data-testid="security-tab"]').exists()).toBe(false);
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
      await openTab(w, 'logins');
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
    expect(w.findAll('[data-testid="security-tab"][data-mood="ok"]')).toHaveLength(0);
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
    // The ports tab draws a door per lane, with the attacker’s name as its label.
    await openTab(w, 'ports');
    await doors(w)[0]!.trigger('click');
    expect(w.find('img').exists()).toBe(false);
    expect(w.findAll('a').map((x) => x.attributes('href'))).toEqual([
      'https://watchlog.io/docs/security-checks/',
    ]);
    // The name is text, markup and all: never a tag or a link of the attacker’s.
    expect(w.text()).toContain('<img src=x');
  });
});
