// SPDX-License-Identifier: AGPL-3.0-only
// The Security page while somebody is inside (SPEC §4.20, ADR-357), on answers the real backend
// gave: the attack takes the page's top, "Stop them" is ticked by what the agent sees and never by
// a press on Copy, and everybody reads it all while only an Owner or Admin answers.
import type { Cluster, SecurityAnswer, SecurityTries } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clock } from '@/lib/problem-words';
import { useAttackStore } from '@/stores/attack';
import { useAuthStore } from '@/stores/auth';
import { useToastStore } from '@/stores/toast';
import SecurityPage from '@/views/SecurityPage.vue';
import { mockFetch, problem, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';
import attack from './fixtures/security/attack.json';
import attackAfter from './fixtures/security/attack-after.json';
import attackKube from './fixtures/security/attack-kubernetes.json';
import servers from './fixtures/security/servers.json';

const ATTACK = attack as unknown as SecurityAnswer;
/** The same after four of its five steps. */
const AFTER = attackAfter as unknown as SecurityAnswer;
const KUBE = attackKube as unknown as SecurityAnswer;
const FLEET = servers as unknown as SecurityAnswer;
const NOW = Date.parse(ATTACK.lookedAt!) + 20_000;
const ID = '01a18f2a-22a8-7457-94af-5a66bca41e97';
const NONE: SecurityTries = {
  hours: Array(24).fill(0),
  total: 0,
  sure: true,
  nodes: [],
  latest: [],
};
const cluster = (kind: 'server' | 'kubernetes'): Cluster => ({
  id: ID,
  name: 'production',
  kind,
  status: 'active',
  nodeCount: 3,
  agentVersion: '1.34.0',
  firstSeenAt: '2026-11-01T00:00:00Z',
  lastSeenAt: '2027-01-05T00:00:00Z',
  createdAt: '2026-11-01T00:00:00Z',
  ingestFailure: null,
  updateAvailable: false,
});
/** A minute of CPU every 15 s: calm, then all of it. */
const cpu = {
  metric: 'host.cpu.utilization',
  unit: 'ratio',
  step: 15,
  series: [
    {
      labels: {},
      points: Array.from({ length: 80 }, (_, i) => {
        const t = Math.floor(NOW / 1000) - (79 - i) * 15;
        return [t, i < 20 ? 0.2 : 0.97];
      }),
    },
  ],
};

const STEPS = 'POST /api/v1/security/incident/steps';
const OURS = 'POST /api/v1/security/incident/ours';

interface Options {
  role?: 'owner' | 'admin' | 'viewer';
  demo?: boolean;
  more?: Routes;
}
async function open(
  answer: SecurityAnswer | SecurityAnswer[],
  { role = 'owner', demo = false, more = {} }: Options = {},
) {
  const answers = Array.isArray(answer) ? answer : null;
  const first = answers?.[0] ?? (answer as SecurityAnswer);
  const body = (a: SecurityAnswer) => ({ status: 200, body: a });
  let asked = 0;
  const { calls, fetchMock } = mockFetch({
    'GET /api/v1/clusters': {
      status: 200,
      body: { clusters: [cluster(first.side === 'servers' ? 'server' : 'kubernetes')] },
    },
    [`GET /api/v1/security/tries?cluster=${ID}`]: { status: 200, body: NONE },
    [`GET /api/v1/security/visits?cluster=${ID}`]: { status: 200, body: { lanes: [], hours: [] } },
    'POST /api/v1/query/range': { status: 200, body: cpu },
    ...more,
  });
  // The page's own answer: the last of them stays.
  const inner = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) !== `/api/v1/security?cluster=${ID}`) return inner(input, init);
    const at = answers ? Math.min(asked, answers.length - 1) : 0;
    asked++;
    return new Response(JSON.stringify(body(answers ? answers[at]! : first).body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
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
  return { w, calls, asked: () => asked };
}
type Page = Awaited<ReturnType<typeof open>>['w'];
const id = (name: string) => `[data-testid="${name}"]`;
const steps = (w: Page) =>
  w
    .findAll(id('attack-step'))
    .map((x) => `${x.attributes('data-done') === 'true' ? '✓ ' : ''}${x.get('button').text()}`);
const openStep = (w: Page) => w.get(id('attack-step-open'));
const posted = (calls: { method: string; path: string; body?: unknown }[], path: string) =>
  calls.filter((c) => `${c.method} ${c.path}` === path).map((c) => c.body);
/** What the page does every ten seconds after Copy, or every half minute. */
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
}
const change = (a: SecurityAnswer, over: (copy: SecurityAnswer) => void): SecurityAnswer => {
  const copy = structuredClone(a);
  over(copy);
  return copy;
};

describe('the page while somebody is inside', () => {
  const writeText = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    vi.setSystemTime(NOW);
    // Polls are spread by a random part; here they come on time.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('the attack is the top of the page: where, how long, and what they do', async () => {
    const { w } = await open(ATTACK);
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside web-2');
    expect(w.get(id('attack-line')).text()).toBe(
      'For 17 min 20 s. They are using your CPU to mine coins.',
    );
    await pass(3000);
    expect(w.get(id('attack-line')).text()).toContain('For 17 min 23 s.');
    // Nothing else claims anything on top: no headline, and the tabs come below without the sphere.
    expect(w.find(id('security-headline')).exists()).toBe(false);
    expect(w.find('[data-testid="security-tab"][data-tab="now"]').exists()).toBe(false);
    expect(w.find('canvas').exists()).toBe(false);
    expect(w.findAll(id('security-tab')).length).toBeGreaterThan(0);
    expect(w.text()).not.toMatch(/nobody got in/i);
    expect(w.get(id('security-attack')).attributes('data-state')).toBe('inside');
    expect(useAttackStore().of(ID)).toBe(1);
  });

  it('draws every circle, each with its name, what it is and its state', async () => {
    const { w } = await open(ATTACK);
    const circles = w.findAll(id('attack-circle'));
    expect(circles.map((c) => c.text())).toEqual([
      '203.0.113.50the stranger',
      'Docker portopen, no password',
      'relaxed_noycetheir container',
      '/tmp/.xhidden program',
      'Mining poolgets the coins',
      'New SSH keylets them back in',
      'New cron jobruns a temporary file',
    ]);
    expect(circles.every((c) => c.element.tagName === 'BUTTON')).toBe(true);
    // Only what is open now moves.
    const lines = w.findAll(id('attack-line')).filter((x) => x.attributes('data-live'));
    expect(lines.filter((x) => x.attributes('data-live') === 'true')).toHaveLength(1);
    expect(w.get(id('attack-frame')).attributes('data-held')).toBe('true');
  });

  it('a circle says what is known of it, and leads to its step', async () => {
    const { w } = await open(ATTACK);
    const box = w.findAll(id('attack-circle'))[2]!;
    await box.trigger('click');
    expect(box.attributes('aria-pressed')).toBe('true');
    const facts = w.get(id('attack-facts'));
    expect(facts.get('h3').text()).toBe('relaxed_noyce');
    expect(facts.text()).toContain('Someone started a container from outside.');
    expect(facts.findAll(id('attack-fact')).map((r) => r.text())).toEqual([
      `Startedtoday at ${clock(ATTACK.incident!.beganAt)}`,
      'Imagealpine',
      'Can reachthe whole server',
    ]);
    await facts.get(id('attack-how')).trigger('click');
    await flushPromises();
    expect(w.find(id('attack-facts')).exists()).toBe(false);
    expect(openStep(w).text()).toContain('sudo docker pause');
    // The stranger has no step of their own: the way in is what can be closed.
    await w.findAll(id('attack-circle'))[0]!.trigger('click');
    await w.get(id('attack-how')).trigger('click');
    await flushPromises();
    expect(openStep(w).element.closest('[data-step]')!.getAttribute('data-step')).toMatch(/^close/);
    await w.findAll(id('attack-circle'))[0]!.trigger('click');
    await w.get(id('attack-back')).trigger('click');
    expect(w.find(id('attack-facts')).exists()).toBe(false);
  });

  it('"Stop them": Copy copies the command and waits; the tick comes from what the agent sees', async () => {
    const frozen = change(ATTACK, (a) => {
      const at = new Date(NOW + 15_000).toISOString();
      const theirs = ['mining', 'mining_pool', 'run_from_tmp', 'docker_api_open'];
      for (const i of a.incident!.items as { code: string; link: string; frozen?: string }[])
        if (i.link === 'sign' && theirs.includes(i.code)) i.frozen = at;
    });
    const { w, asked } = await open([ATTACK, ATTACK, frozen]);
    expect(steps(w)).toEqual([
      '1Freeze their container',
      "2Close Docker's port",
      '3Take their SSH key out',
      '4Take their cron job out',
      '5Move to a new server',
    ]);
    expect(w.get(id('attack-done')).text()).toBe('0 of 5 done');
    const command = openStep(w).get(id('attack-command')).text();
    expect(command).toBe("sudo docker pause 'relaxed_noyce'");
    await openStep(w).get(id('attack-copy')).trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(command);
    expect(w.get(id('attack-waiting')).text()).toBe('Copied. Waiting for web-2…');
    // Nothing is ticked by a press.
    expect(w.get(id('attack-done')).text()).toBe('0 of 5 done');
    // It asks about every ten seconds now, not every half minute.
    expect(asked()).toBe(1);
    await pass(10_100);
    expect(asked()).toBe(2);
    expect(w.get(id('attack-done')).text()).toBe('0 of 5 done');
    await pass(10_100);
    expect(asked()).toBe(3);
    expect(steps(w)[0]).toBe('✓ DoneFreeze their container');
    expect(w.get(id('attack-done')).text()).toBe('1 of 5 done');
    // It is said to a reader too, the next step is open, and the page stops asking so often.
    expect(w.get('[role="status"].sr-only').text()).toBe('Done: Freeze their container.');
    expect(openStep(w).element.closest('[data-step]')!.getAttribute('data-step')).toMatch(/^close/);
    // Back to every half minute.
    await pass(25_000);
    expect(asked()).toBe(4);
  });

  it('after five minutes without a tick it says so, and what still runs cannot be ticked', async () => {
    const { w } = await open(ATTACK);
    await openStep(w).get(id('attack-copy')).trigger('click');
    await flushPromises();
    await pass(4 * 60_000);
    expect(w.find(id('attack-late')).exists()).toBe(false);
    await pass(70_000);
    expect(w.get(id('attack-late')).text()).toBe(
      "We don't see it yet. Run the command again and read what it answers.",
    );
    // The agent sees their container run: nobody can say that it doesn't.
    expect(w.find(id('attack-mark')).exists()).toBe(false);
    expect(w.get(id('attack-no-mark')).text()).toBe("It is still there, so we can't tick it.");
  });

  it('a step nothing can see is said by a person, and can be taken back', async () => {
    const move = `move ${'web-2'}`;
    const moved = change(AFTER, (a) => {
      a.incident!.marks = { [move]: { at: new Date(NOW).toISOString() } } as never;
    });
    const { w, calls } = await open([AFTER, moved, AFTER], {
      more: { [STEPS]: { status: 204 } },
    });
    expect(
      steps(w)
        .slice(0, 4)
        .every((x) => x.startsWith('✓')),
    ).toBe(true);
    const button = openStep(w).get(id('attack-mark'));
    expect(button.text()).toBe('I moved it');
    await button.trigger('click');
    await flushPromises();
    expect(posted(calls, STEPS)).toEqual([{ cluster: ID, step: move, done: true }]);
    expect(w.get(id('attack-done')).text()).toBe('5 of 5 done');
    // All of it is done: nothing opens by itself, and the last can be taken back.
    await w.findAll(`${id('attack-step')} > button`)[4]!.trigger('click');
    await w.get(id('attack-unmark')).trigger('click');
    await flushPromises();
    expect(posted(calls, STEPS)[1]).toEqual({ cluster: ID, step: move, done: false });
  });

  it('a step that has changed meanwhile is refused with a word, and the page asks again', async () => {
    const { w, asked } = await open(AFTER, { more: { [STEPS]: problem(409, 'no') } });
    const before = asked();
    await openStep(w).get(id('attack-mark')).trigger('click');
    await flushPromises();
    expect(useToastStore().toasts.map((x) => [x.message, x.tone])).toEqual([
      ['That step has changed. Look at it again.', 'warning'],
    ]);
    expect(asked()).toBe(before + 1);
  });

  it('"It was us" ends it, and can be taken back', async () => {
    const undo = 'POST /api/v1/security/ours/undo';
    const { w, calls } = await open([ATTACK, FLEET, ATTACK], {
      more: { [OURS]: { status: 201, body: { ids: ['m1', 'm2'] } }, [undo]: { status: 204 } },
    });
    await w.get(id('attack-ours')).trigger('click');
    await flushPromises();
    expect(posted(calls, OURS)).toEqual([{ cluster: ID }]);
    expect(w.find(id('security-attack')).exists()).toBe(false);
    expect(w.find(id('security-headline')).exists()).toBe(true);
    expect(useAttackStore().of(ID)).toBe(0);
    const toast = useToastStore();
    expect(toast.toasts[0]!.message).toBe('Marked as yours. The alert is over.');
    toast.act(toast.toasts[0]!.id);
    await flushPromises();
    expect(posted(calls, undo)).toEqual([{ cluster: ID, ids: ['m1', 'm2'] }]);
    expect(w.find(id('security-attack')).exists()).toBe(true);
  });

  it('a viewer, and a visitor of the demo, copy the commands and answer nothing', async () => {
    for (const who of [{ role: 'viewer' as const }, { demo: true }]) {
      const { w } = await open(AFTER, who);
      expect(w.find(id('attack-ours')).exists()).toBe(false);
      expect(w.find(id('attack-mark')).exists()).toBe(false);
      expect(w.get(id('attack-no-mark')).text()).toBe('An Owner or Admin can say that it is done.');
      w.unmount();
      const { w: now } = await open(ATTACK, who);
      expect(now.find(id('attack-copy')).exists()).toBe(true);
      now.unmount();
    }
  });

  it('locked out: green, blue what stands still, and nothing beside the menu', async () => {
    const { w } = await open(AFTER);
    expect(w.get(id('attack-title')).text()).toBe('They are locked out of web-2');
    expect(w.get(id('attack-line')).text()).toBe(
      'Nothing of theirs is running. Now move to a new server.',
    );
    expect(w.get(id('attack-frame')).attributes('data-held')).toBe('false');
    expect(w.findAll(id('attack-circle')).map((c) => c.attributes('data-state'))).toEqual([
      'gone',
      'fixed',
      'frozen',
      'frozen',
      'gone',
      'fixed',
      'fixed',
    ]);
    expect(useAttackStore().of(ID)).toBe(0);
    // What stands still isn't running: its tiles say so, and lead to its circle.
    const tile = w.get('[data-testid="security-tab"][data-tab="programs"]');
    expect(tile.text()).toContain('Stopped');
    await tile.trigger('click');
    expect(w.get(id('security-still')).text()).toContain('What was theirs here stands still.');
    await w.get(`${id('security-still')} button`).trigger('click');
    await flushPromises();
    expect(w.get(`${id('attack-facts')} h3`).text()).toBe('/tmp/.x');
  });

  it('a tile shows its findings, and those of the attack lead to their circle', async () => {
    const { w } = await open(ATTACK);
    await w.get('[data-testid="security-tab"][data-tab="programs"]').trigger('click');
    const rows = w.findAll(id('security-row'));
    expect(rows.map((r) => r.attributes('data-row'))).toEqual(['mining', 'run_from_tmp']);
    await rows[0]!.get(id('security-show')).trigger('click');
    await flushPromises();
    expect(w.get(`${id('attack-facts')} h3`).text()).toBe('/tmp/.x');
    // A door they could have come through isn't their way in: it is a door to close, with its own
    // steps, and it leads to no circle in the attack.
    await w.get('[data-testid="security-tab"][data-tab="ports"]').trigger('click');
    await vi.dynamicImportSettled();
    await flushPromises();
    await w.get('[data-door="ssh_password"]').trigger('click');
    const side = w.get(id('scene-side'));
    expect(side.find(id('scene-show')).exists()).toBe(false);
    expect(side.get(id('scene-how')).text()).toBe('How to allow only keys');
  });

  it('what isn’t known to be theirs may be yours: one press, and it can be taken back', async () => {
    const ours = 'POST /api/v1/security/ours';
    const undo = 'POST /api/v1/security/ours/undo';
    const admin = KUBE.incident!.items.find((i) => i.code === 'cluster_admin_new')!;
    const less = change(KUBE, (a) => {
      a.incident!.items = a.incident!.items.filter((i) => i.id !== admin.id);
    });
    const { w, calls } = await open([KUBE, less, KUBE], {
      more: { [ours]: { status: 201, body: { ids: ['m1'] } }, [undo]: { status: 204 } },
    });
    const step = `[data-step="maybe ${admin.id}"]`;
    await w.get(`${step} > button`).trigger('click');
    // The agent sees that it is there, so nobody "did" it; that it is theirs, somebody can say.
    expect(w.find(id('attack-mark')).exists()).toBe(false);
    expect(w.find(id('attack-no-mark')).exists()).toBe(false);
    const mine = openStep(w).get<HTMLElement>(id('attack-mine'));
    expect(mine.text()).toBe("Yes, it's ours");
    mine.element.focus();
    await mine.trigger('click');
    await flushPromises();
    expect(posted(calls, ours)).toEqual([{ cluster: ID, findings: [admin.finding], how: 'ours' }]);
    expect(w.find(step).exists()).toBe(false);
    // Its button is gone, and the focus is at the step that is open now.
    expect(document.activeElement?.closest('[data-step]')).not.toBeNull();
    const toast = useToastStore();
    expect(toast.toasts[0]!.message).toBe('Marked as yours.');
    toast.act(toast.toasts[0]!.id);
    await flushPromises();
    expect(posted(calls, undo)).toEqual([{ cluster: ID, ids: ['m1'] }]);
    expect(w.find(step).exists()).toBe(true);
    // What is theirs has no such answer, and a viewer has none at all.
    expect(w.get('[data-step]').find(id('attack-mine')).exists()).toBe(false);
    w.unmount();
    const { w: viewer } = await open(KUBE, { role: 'viewer' });
    await viewer.get(`${step} > button`).trigger('click');
    expect(viewer.find(id('attack-mine')).exists()).toBe(false);
  });

  it('the keyboard stays where it was: no press leaves it at the top of the page', async () => {
    const move = 'move web-2';
    const moved = change(AFTER, (a) => {
      a.incident!.marks = { [move]: { at: new Date(NOW).toISOString() } } as never;
    });
    const { w } = await open([AFTER, moved, AFTER, FLEET], {
      more: {
        [STEPS]: [{ status: 204 }, { status: 204 }],
        [OURS]: { status: 201, body: { ids: [] } },
      },
    });
    const at = () => document.activeElement as HTMLElement;
    const press = async (sel: string) => {
      const el = w.get<HTMLElement>(sel);
      el.element.focus();
      await el.trigger('click');
      await flushPromises();
    };
    // From the facts back to their circle.
    await press(`${id('attack-circle')}[data-kind="box"]`);
    await press(id('attack-back'));
    expect(at().dataset.kind).toBe('box');
    // "I moved it" and "It isn't done yet": the step they are about.
    await press(id('attack-mark'));
    expect(at().closest<HTMLElement>('[data-step]')?.dataset.step).toBe(move);
    if (!w.find(id('attack-unmark')).exists()) await press(`[data-step="${move}"] > button`);
    await press(id('attack-unmark'));
    expect(at().closest<HTMLElement>('[data-step]')?.dataset.step).toBe(move);
    // "Not now" of the offer: the button that opened it.
    await press(id('attack-replay-offer'));
    await press(id('attack-offer-close'));
    expect(at().dataset.testid).toBe('attack-replay-offer');
    // "Show me" below: the facts it shows.
    await press('[data-testid="security-tab"][data-tab="programs"]');
    await press(`${id('security-still')} button`);
    expect(at().dataset.testid).toBe('attack-back');
    await press(id('attack-back'));
    // "It was us": what the page says now.
    await press(id('attack-ours'));
    expect(at().dataset.testid).toBe('security-headline');
  });

  it('what your team marked can be read and taken back while an attack is on', async () => {
    const checks = ATTACK.checks.map((c) => (c.code === 'ssh_key_new' ? { ...c, ours: 2 } : c));
    const { w } = await open({ ...ATTACK, checks, ours: 2 });
    // It stands on the tab it is about.
    await w.get('[data-testid="security-tab"][data-tab="programs"]').trigger('click');
    await flushPromises();
    expect(w.find(id('security-marked')).exists()).toBe(false);
    await w.get('[data-testid="security-tab"][data-tab="logins"]').trigger('click');
    await vi.dynamicImportSettled();
    await flushPromises();
    expect(w.get(id('security-marked')).text()).toContain('2 marked by your team');
  });

  it('a browser whose clock is behind shows the attack all the same', async () => {
    vi.setSystemTime(Date.parse(ATTACK.incident!.beganAt) - 40 * 60_000);
    const { w } = await open(ATTACK);
    expect(w.get(id('attack-line')).text()).toMatch(/^For 17 min/);
    expect(w.findAll(id('attack-marker'))).toHaveLength(5);
  });

  it('WatchLog doesn’t answer: what it shows is from then, and nothing stays green', async () => {
    const { w } = await open(AFTER);
    expect(w.get(id('attack-dot')).attributes('data-mood')).toBe('ok');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('no network')));
    await pass(45_000);
    expect(w.get(id('error-state')).text()).toContain(
      `This could not be refreshed. What you see is from today at ${clock(new Date(NOW).toISOString())}.`,
    );
    expect(w.get(id('attack-title')).text()).toBe('They are locked out of web-2');
    expect(w.get(id('attack-dot')).attributes('data-mood')).toBe('calm');
    expect(w.findAll(`${id('security-tab')}[data-mood="ok"]`)).toHaveLength(0);
  });

  it('a cluster: its own words, and what only came at the same time is asked, not said', async () => {
    const { w } = await open(KUBE);
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside production');
    expect(openStep(w).text()).toContain('Run this where you use kubectl');
    expect(w.get(id('attack-around')).text()).toBe(
      "At about the same time: New cluster admin, New CronJob. We don't know if it belongs to this.",
    );
    expect(steps(w)).toContain('3New cluster admin: is it yours?');
  });

  it('their CPU: the number, whose it is, and a marker for each moment', async () => {
    const { w, calls } = await open(ATTACK);
    const [asked] = posted(calls, 'POST /api/v1/query/range') as {
      metric: string;
      scope: object;
      from: number;
      to: number;
    }[];
    expect(asked).toMatchObject({ metric: 'host.cpu.utilization', scope: { host: 'web-2' } });
    expect(asked!.to - asked!.from).toBeLessThan(30 * 60);
    expect(w.get(id('attack-time')).text()).toContain('CPU of web-2');
    expect(w.get(id('attack-cpu')).text()).toBe('97%');
    expect(w.get(id('attack-cpu')).attributes('data-tone')).toBe('bad');
    const labels = w.findAll(id('attack-marker')).map((m) => m.attributes('aria-label')!);
    expect(labels.map((x) => x.replace(/^\d\d:/, ''))).toEqual([
      '05 They start a container',
      '07 It runs a hidden program',
      '07 It connects to a mining pool',
      '09 A new SSH key lets them back in',
      '10 A new cron job is made',
    ]);
    // Without Pro a marker leads to its circle.
    await w.findAll(id('attack-marker'))[3]!.trigger('click');
    expect(w.get(`${id('attack-facts')} h3`).text()).toBe('New SSH key');
    w.unmount();
    // No data, no number: the markers stand alone.
    const none = await open(ATTACK, { more: { 'POST /api/v1/query/range': problem(500, 'no') } });
    expect(none.w.find(id('attack-cpu')).exists()).toBe(false);
    expect(none.w.findAll(id('attack-marker'))).toHaveLength(5);
  });

  it('their server stopped answering: that is said on top, not hidden', async () => {
    const silent = change(ATTACK, (a) => {
      for (const m of a.machines) if (m.node === 'web-2') m.blind = 'silent';
    });
    const { w } = await open(silent);
    expect(w.get(id('attack-silent')).text()).toContain('web-2');
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside web-2');
  });

  it('without Pro: the replay is offered on a press, past attacks are a number', async () => {
    const { w, calls } = await open({ ...ATTACK, past: 2 });
    expect(w.find(id('attack-offer')).exists()).toBe(false);
    await w.get(id('attack-replay-offer')).trigger('click');
    // Its own installation: no price of WatchLog Cloud here.
    expect(w.get(id('attack-offer')).text()).not.toMatch(/\$/);
    await w.get(id('attack-offer-close')).trigger('click');
    expect(w.find(id('attack-offer')).exists()).toBe(false);
    expect(w.get(id('security-past-count')).text()).toBe('2 more attacks in the last 30 days');
    expect(w.find(id('attack-scrub')).exists()).toBe(false);
    expect(calls.some((c) => c.path.startsWith('/api/v1/security/past'))).toBe(false);
  });

  it('no past attack: nothing is offered', async () => {
    const { w } = await open(ATTACK);
    expect(w.find(id('security-past-locked')).exists()).toBe(false);
  });

  it('names from the attacker are text: no markup, no link, and no command', async () => {
    const evil = '<img src=x onerror=alert(1)>$(reboot)';
    const text = JSON.stringify(ATTACK)
      .replaceAll('relaxed_noyce', evil)
      .replaceAll('/tmp/.x', `/tmp/${evil}`);
    const { w } = await open(JSON.parse(text) as SecurityAnswer);
    for (const c of w.findAll(id('attack-circle'))) await c.trigger('click');
    for (const x of w.findAll(`${id('attack-step')} > button`)) {
      await x.trigger('click');
      const command = w.find(id('attack-command'));
      if (command.exists()) expect(command.text()).not.toContain('reboot');
    }
    for (const t of w.findAll(id('security-tab'))) await t.trigger('click');
    expect(w.find('img').exists()).toBe(false);
    expect(w.text()).toContain('<img src=x');
    expect(
      w
        .findAll('a')
        .map((a) => a.attributes('href'))
        .filter((h) => !h?.startsWith('https://watchlog.io/')),
    ).toEqual([]);
  });
});
