// SPDX-License-Identifier: AGPL-3.0-only
// The Security page (SPEC §4.20) on answers the real backend gave to the lab's reports
// (test/fixtures/security): one sentence on top, the ports with their dots, the tiles, the
// findings with their fixes, and where it couldn't look. It never says "All fine" of something
// nobody looked at, and never that nobody got in: this version doesn't look for that.
import type { Cluster, SecurityAnswer, SecurityVisits } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  barsOf,
  dotsOf,
  headline,
  laneView,
  restOf,
  rowsFor,
  speaker,
  tilesOf,
  unseenOf,
  visitsOf,
} from '@/lib/security';
import { useAuthStore } from '@/stores/auth';
import SecurityPage from '@/views/SecurityPage.vue';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';
import kubernetes from './fixtures/security/kubernetes.json';
import mixed from './fixtures/security/mixed.json';
import old from './fixtures/security/old.json';
import servers from './fixtures/security/servers.json';

const FLEET = servers as unknown as SecurityAnswer;
const KUBE = kubernetes as unknown as SecurityAnswer;
const MIXED = mixed as unknown as SecurityAnswer;
const OLD = old as unknown as SecurityAnswer;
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
const top = (a: SecurityAnswer) => headline(s, a, rowsFor(a));

describe('the sentence on top', () => {
  it('counts what is to fix, and apart from it what only asks whether it is yours', () => {
    expect(top(FLEET)).toEqual({
      title: '6 things to fix, 1 to check',
      line: "WatchLog looks at open ports, containers and updates. It doesn't look for break-ins yet.",
      mood: 'warn',
    });
    const only = (level: string) =>
      change(FLEET, { findings: FLEET.findings.filter((f) => f.level === level).slice(0, 1) });
    expect(top(only('odd')).title).toBe('1 thing to check');
    expect(top(only('fix')).title).toBe('1 thing to fix');
  });

  it('is calm only when it could look, and never says that nobody got in', () => {
    expect(top(clean(FLEET))).toMatchObject({ title: 'Nothing to fix', mood: 'ok' });
    const learning = clean(FLEET);
    learning.checks[0]!.state = 'learning';
    expect(top(learning)).toMatchObject({ title: 'Nothing to fix so far', mood: 'ok' });
    expect(top(clean(MIXED))).toMatchObject({
      title: 'Nothing to fix where we could look',
      mood: 'calm',
    });
    expect(top(OLD)).toEqual({
      title: "We can't look yet",
      line: 'Their agents are older than Security. Update the agents.',
      mood: 'calm',
    });
    for (const a of [FLEET, KUBE, MIXED, OLD, clean(FLEET), clean(MIXED)])
      expect(`${top(a).title} ${top(a).line}`).not.toMatch(/nobody|got in|safe|secure/i);
  });
});

describe('the tiles', () => {
  const tiles = (a: SecurityAnswer) =>
    tilesOf(s, a, rowsFor(a)).map((x) => `${x.name}: ${x.say} (${x.mood})`);
  it('say how many are to fix and to check', () => {
    expect(tiles(FLEET)).toEqual([
      'Open ports: 2 to fix, 1 to check (warn)',
      'Containers: 2 to fix (warn)',
      'Updates: 2 to fix (warn)',
    ]);
    expect(tiles(KUBE)).toEqual([
      'Open ports: 1 to fix (warn)',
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
    const learning = clean(FLEET);
    learning.checks.find((c) => c.code === 'port_new')!.state = 'learning';
    expect(tiles(learning)[0]).toBe('Open ports: Fine so far (ok)');
  });
});

describe("where it couldn't look", () => {
  it('is one row for each reason: whole servers first, then single checks', () => {
    expect(unseenOf(s, MIXED).map((u) => [u.title, u.line])).toEqual([
      [
        "We can't look at old-1 and old-2",
        'Their agents are older than Security. Update the agents.',
      ],
      [
        "We couldn't check: Servers without a firewall",
        "On web-1. An agent that runs in Docker can't ask systemd on this Linux. Install the agent as a service instead of a container.",
      ],
    ]);
    expect(unseenOf(s, KUBE).map((u) => [u.title, u.line])).toEqual([
      [
        "We couldn't check: Redis without a password",
        'We ask Redis through Applications in a cluster. Add Redis under Applications.',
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
      'SSH 22 | accepts passwords | lock warn | All servers | no stranger seen',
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
    expect(lanes(a)[0]).toBe('SSH 22 | accepts passwords | lock warn | All servers | ');
    expect(lanes(a)[1]).toContain('no stranger seen');
    a.lanes[1]!.reached = true;
    expect(lanes(a)[1]).toContain('visited from outside');
    const node = a.lanes[4]!;
    expect(laneView(s, node, a, new Set([node.id])).toSay).toBe('visited from outside');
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

  it('an hour nobody counted leaves a gap, a quiet one a line', () => {
    const hours = [null, 0, 50, 100];
    const bars = barsOf(s, hours, NOW);
    expect(bars.map((b) => b.height)).toEqual([1.5, 45, 90]);
    expect(bars.map((b) => b.now)).toEqual([false, false, true]);
    expect(bars[0]!.x).toBeGreaterThan(250);
    expect(bars.at(-1)!.title).toMatch(/^\d\d:00: 100$/);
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
    agentVersion: '1.32.0',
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
  async function open(answer: SecurityAnswer | null, one = cluster(), seen = visits()) {
    const { calls } = mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: answer ? [one] : [] } },
      [`GET /api/v1/security?cluster=${ID}`]: { status: 200, body: answer },
      [`GET /api/v1/security/visits?cluster=${ID}`]: { status: 200, body: seen },
    });
    const { pinia, router, i18n } = await createPlugins('/security');
    useAuthStore().user = USER;
    const w = mount(SecurityPage, {
      global: { plugins: [pinia, router, i18n] },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();
    return { w, calls };
  }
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
    expect(w.get('[data-testid="security-headline"]').text()).toBe('6 things to fix, 1 to check');
    // Seven ports are all shown: no button to hide a single one.
    expect(w.findAll('[data-testid="security-lane"]')).toHaveLength(7);
    expect(w.find('[data-testid="security-lanes-all"]').exists()).toBe(false);
    expect(rows(w)).toEqual([
      'redis_open',
      'ssh_password',
      'package_exploited',
      'port_new',
      'container_docker_socket',
      'reboot_pending',
      'container_root',
    ]);
    // Nothing here speaks of break-ins found or not found.
    expect(w.text()).not.toMatch(/nobody got in|someone is inside/i);
  });

  it('a tile shows its own findings, and all again when pressed again', async () => {
    const { w } = await open(FLEET);
    const updates = w.get('[data-area="updates"]');
    await updates.trigger('click');
    expect(updates.attributes('aria-pressed')).toBe('true');
    expect(rows(w)).toEqual(['package_exploited', 'reboot_pending']);
    await updates.trigger('click');
    expect(rows(w)).toHaveLength(7);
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
    expect(w.get('[data-testid="security-visitors"]').text()).toContain(
      '12 connections from outside',
    );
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
    const feed = w.get('[data-testid="security-visitors"]').findAll('li');
    expect(feed.length).toBe(2);
    expect(feed[0]!.text()).toMatch(/now|\d+ s ago/);
  });

  it('says where it could not look, with the update for old agents, and is not green', async () => {
    const { w } = await open(MIXED);
    const unseen = w.findAll('[data-testid="security-unseen"]');
    expect(unseen[0]!.text()).toContain("We can't look at old-1 and old-2");
    expect(unseen[0]!.find('[data-testid="security-update"]').exists()).toBe(true);
    expect(w.text()).not.toContain('All fine');
  });

  it('nothing could be looked at: only that, why, and what helps', async () => {
    const { w } = await open(OLD);
    expect(w.get('[data-testid="security-headline"]').text()).toBe("We can't look yet");
    expect(w.find('[data-testid="security-update-top"]').exists()).toBe(true);
    expect(w.find('[data-testid="security-tile"]').exists()).toBe(false);
    expect(w.find('[data-testid="security-lanes"]').exists()).toBe(false);
  });

  it('no counting there: it says why, and shows no empty chart', async () => {
    const a = change(FLEET, { machines: FLEET.machines.map(({ node }) => ({ node })) });
    const { w } = await open(a, cluster(), { lanes: [], hours: Array(24).fill(null) });
    expect(w.get('[data-testid="security-visitors"]').text()).toContain(
      "We can't count visits here",
    );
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
