// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// Pro's part of the Security page (ADR-358): the replay runs through the attack and is live again
// at its end, the time line can be dragged with a pointer or the arrow keys, and an attack that is
// over is told as a list of its moments.
import type { SecurityAnswer, SecurityPast } from '@watchlog/api-types';
import type { AttackItem } from '@watchlog/security-words';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clock } from '@/lib/problem-words';
import { speaker } from '@/lib/security';
import { useAuthStore } from '@/stores/auth';
import SecurityPage from '@/views/SecurityPage.vue';
import { mockFetch, problem, USER, type Routes } from '../../../web/test/fetch-mock';
import { createPlugins } from '../../../web/test/helpers';
import attack from '../../../web/test/fixtures/security/attack.json';
import attackAfter from '../../../web/test/fixtures/security/attack-after.json';
import PastAttacks from './PastAttacks.vue';
import { lastedOf, REPLAY_MS, replayAt, stopsOf } from './replay';

const ATTACK = attack as unknown as SecurityAnswer;
const AFTER = attackAfter as unknown as SecurityAnswer;
const NOW = Date.parse(ATTACK.lookedAt!) + 20_000;
const ID = '01a18f2a-22a8-7457-94af-5a66bca41e97';
const MIN = 60_000;

describe('how a replay runs', () => {
  const window = { from: 0, to: 20 * MIN };
  const moments = [3 * MIN, 5 * MIN, 5 * MIN, 5 * MIN + 1000, 25 * MIN];
  const stops = stopsOf(window, moments);

  it('stops at its start, at each moment once, and at its end', () => {
    expect(stops).toEqual([0, 3 * MIN, 5 * MIN, 5 * MIN + 1000, 20 * MIN]);
    expect(stopsOf(window, [])).toEqual([0, 20 * MIN]);
  });

  it('only goes forward, and gives two moments in one second time to be seen', () => {
    const seen = Array.from({ length: 241 }, (_, i) => replayAt(stops, i / 240));
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(20 * MIN);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    // A second of the attack is an eighth of the replay: about a second and a half.
    const between = seen.filter((t) => t >= 5 * MIN && t < 5 * MIN + 1000).length;
    expect((between / 240) * REPLAY_MS).toBeGreaterThan(1000);
  });

  it('is right at once where there is nothing to run through', () => {
    expect(replayAt([], 0.5)).toBe(0);
    expect(replayAt([7], 0.5)).toBe(7);
    expect(replayAt([7, 7], 0.5)).toBe(7);
  });

  it('says how long they were inside: until the last of it stood still or was gone', () => {
    const items = AFTER.incident!.items as AttackItem[];
    const ms = lastedOf(AFTER.incident!.beganAt, items)!;
    expect(Math.round(ms / MIN)).toBe(22);
    // Nothing of it ended: no number is made up.
    expect(lastedOf(ATTACK.incident!.beganAt, ATTACK.incident!.items as AttackItem[])).toBeNull();
  });
});

const past: SecurityPast = {
  access: 'pro',
  days: 30,
  count: 1,
  attacks: [
    {
      id: 'p1',
      beganAt: AFTER.incident!.beganAt,
      openedAt: AFTER.incident!.openedAt,
      endedAt: new Date(NOW).toISOString(),
      how: 'done',
      items: AFTER.incident!.items,
      marks: {},
    } as never,
  ],
};

async function open(answer: SecurityAnswer, more: Routes = {}, demo = false) {
  const { calls } = mockFetch({
    'GET /api/v1/clusters': {
      status: 200,
      body: {
        clusters: [
          {
            id: ID,
            name: 'production',
            kind: 'server',
            status: 'active',
            nodeCount: 3,
            agentVersion: '1.34.0',
            firstSeenAt: '2026-11-01T00:00:00Z',
            lastSeenAt: '2027-01-05T00:00:00Z',
            createdAt: '2026-11-01T00:00:00Z',
            ingestFailure: null,
            updateAvailable: false,
          },
        ],
      },
    },
    [`GET /api/v1/security?cluster=${ID}`]: { status: 200, body: answer },
    [`GET /api/v1/security/tries?cluster=${ID}`]: problem(500, 'no'),
    [`GET /api/v1/security/visits?cluster=${ID}`]: { status: 200, body: { lanes: [], hours: [] } },
    [`GET /api/v1/security/past?cluster=${ID}`]: { status: 200, body: past },
    'POST /api/v1/query/range': {
      status: 200,
      body: { metric: 'host.cpu.utilization', unit: 'ratio', step: 15, series: [] },
    },
    ...more,
  });
  const { pinia, router, i18n } = await createPlugins('/security');
  const auth = useAuthStore();
  auth.user = USER;
  auth.demoMode = demo;
  auth.license = { pro: true, features: ['pro'], banners: [] } as never;
  const w = mount(SecurityPage, {
    global: { plugins: [pinia, router, i18n] },
    attachTo: document.body,
  });
  await flushPromises();
  await vi.dynamicImportSettled();
  await flushPromises();
  return { w, calls };
}
type Page = Awaited<ReturnType<typeof open>>['w'];
const id = (name: string) => `[data-testid="${name}"]`;
const shown = (w: Page) => w.findAll(id('attack-circle')).map((c) => c.text());

describe('the page with Pro', () => {
  /** What the browser would draw: one frame each 50 ms of the test's clock. */
  let frames: ((now: number) => void)[] = [];
  let still = false;
  async function run(ms: number) {
    for (let t = 0; t < ms; t += 50) {
      await vi.advanceTimersByTimeAsync(50);
      const due = frames;
      frames = [];
      for (const f of due) f(performance.now());
    }
    await flushPromises();
  }
  beforeEach(() => {
    frames = [];
    still = false;
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    vi.setSystemTime(NOW);
    vi.stubGlobal('requestAnimationFrame', (f: (now: number) => void) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: still && query.includes('reduce'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('"Replay the attack": from its first minute to now in twelve seconds, then live again', async () => {
    const { w } = await open(ATTACK);
    expect(w.find(id('attack-replay-offer')).exists()).toBe(false);
    const button = w.get(id('attack-replay'));
    expect(button.text()).toBe('Replay the attack');
    const all = shown(w);
    await button.trigger('click');
    expect(button.text()).toBe('Back to live');
    // Before it began, nothing of it is there; the steps stay those of now.
    await run(100);
    const hidden = () =>
      w.findAll(id('attack-circle')).filter((c) => c.attributes('aria-hidden') === 'true').length;
    expect(hidden()).toBeGreaterThan(0);
    expect(w.findAll(id('attack-step'))).toHaveLength(5);
    // Their server is neither red nor green yet.
    expect(w.get(id('attack-title')).text()).toBe('Before the attack');
    expect(w.get(id('attack-dot')).attributes('data-mood')).toBe('calm');
    expect(w.get(id('attack-frame')).attributes('data-held')).toBe('false');
    const titles = new Set<string>();
    for (let i = 0; i < 24; i++) {
      await run(500);
      titles.add(w.get(id('attack-title')).text());
    }
    expect([...titles]).toEqual(
      expect.arrayContaining([
        'They start a container',
        'It connects to a mining pool',
        'A new SSH key lets them back in',
        'A new cron job is made',
      ]),
    );
    await run(500);
    expect(button.text()).toBe('Replay the attack');
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside web-2');
    expect(shown(w)).toEqual(all);
    expect(hidden()).toBe(0);
  });

  it('"Back to live" ends it at once, and dragging takes over from it', async () => {
    const { w } = await open(ATTACK);
    const button = w.get(id('attack-replay'));
    await button.trigger('click');
    await run(3000);
    await button.trigger('click');
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside web-2');
    await button.trigger('click');
    await run(1000);
    expect(button.attributes('data-playing')).toBe('true');
    const scrub = w.get<HTMLInputElement>(id('attack-scrub'));
    scrub.element.value = '700';
    await scrub.trigger('input');
    expect(button.attributes('data-playing')).toBe('false');
    const at = w.get(id('attack-line')).text();
    await run(3000);
    // It stays where it was put.
    expect(w.get(id('attack-line')).text()).toBe(at);
    expect(at).toMatch(/^\d\d:\d\d$/);
  });

  it('with reduced motion it goes from moment to moment instead of running', async () => {
    still = true;
    const { w } = await open(ATTACK);
    await w.get(id('attack-replay')).trigger('click');
    expect(frames).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(w.get(id('attack-title')).text()).toBe('They start a container');
    await vi.advanceTimersByTimeAsync(1900);
    expect(w.get(id('attack-title')).text()).toBe('They start a container');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside web-2');
  });

  it('the time line is a slider: a moment has its time as words, and its right end is now', async () => {
    const { w } = await open(ATTACK);
    const scrub = w.get<HTMLInputElement>(id('attack-scrub'));
    expect(scrub.attributes('type')).toBe('range');
    expect(scrub.attributes('aria-label')).toBe('Go to a moment of the attack');
    expect(scrub.attributes('aria-valuetext')).toBe('now');
    // A marker goes to its moment.
    await w.findAll(id('attack-marker'))[0]!.trigger('click');
    expect(w.get(id('attack-title')).text()).toBe('They start a container');
    expect(w.get(id('attack-line')).text()).toBe(clock(ATTACK.incident!.beganAt));
    expect(scrub.attributes('aria-valuetext')).toBe(clock(ATTACK.incident!.beganAt));
    expect(w.find(id('attack-head')).exists()).toBe(true);
    scrub.element.value = '1000';
    await scrub.trigger('input');
    expect(w.find(id('attack-head')).exists()).toBe(false);
    expect(w.get(id('attack-title')).text()).toBe('Someone is inside web-2');
  });

  it('past attacks: what each was, for how long, and its moments one after the other', async () => {
    const { w, calls } = await open({ ...AFTER, past: 1 });
    expect(calls.filter((c) => c.path.startsWith('/api/v1/security/past'))).toHaveLength(1);
    const one = w.get(id('past-attack'));
    expect(one.get('h3').text()).toBe('Someone mined coins on web-2');
    expect(one.text()).toContain('Inside for 22 minutes.');
    expect(w.findAll(id('past-moment'))).toHaveLength(0);
    const button = one.get(id('past-open'));
    await button.trigger('click');
    expect(button.attributes('aria-expanded')).toBe('true');
    const moments = one.findAll(id('past-moment')).map((m) => m.text().replace(/^\d\d:\d\d/, ''));
    expect(moments[0]).toBe('They start a container');
    expect(moments).toContain('WatchLog tells you');
    expect(moments.at(-1)).toBe('It is over');
    expect(w.text()).toContain('Attacks are kept for 30 days after they end.');
  });

  it('names in a past attack are text, and an error can be asked again', async () => {
    const evil = JSON.parse(
      JSON.stringify(past).replaceAll('relaxed_noyce', '<img src=x onerror=alert(1)>'),
    ) as SecurityPast;
    const path = `GET /api/v1/security/past?cluster=${ID}`;
    const { w } = await open(
      { ...AFTER, past: 1 },
      { [path]: [problem(500, 'no'), { status: 200, body: evil }] },
    );
    expect(w.text()).toContain('The attacks could not be loaded.');
    await w.get(`${id('security-past')} [role="alert"] button`).trigger('click');
    await flushPromises();
    await w.get(id('past-open')).trigger('click');
    expect(w.find('img').exists()).toBe(false);
    expect(w.text()).toContain('<img src=x');
  });

  it('an answer about another cluster changes nothing here, not even one that failed', async () => {
    let fail: (why: Error) => void = () => undefined;
    const list = { status: 200, headers: { 'content-type': 'application/json' } };
    vi.stubGlobal('fetch', (path: string) =>
      path.endsWith('=one')
        ? new Promise((_, no) => (fail = no))
        : Promise.resolve(new Response(JSON.stringify(past), list)),
    );
    const { pinia, router, i18n } = await createPlugins('/security');
    const t = i18n.global.t as (k: string, v: object, n: number) => string;
    const w = mount(PastAttacks, {
      props: {
        cluster: { id: 'one', name: 'one' },
        side: 'servers',
        count: 1,
        s: speaker(t, NOW),
        now: NOW,
      },
      global: { plugins: [pinia, router, i18n] },
    });
    await w.setProps({ cluster: { id: 'two', name: 'two' } });
    await flushPromises();
    fail(new TypeError('no network'));
    await flushPromises();
    expect(w.findAll(id('past-attack'))).toHaveLength(1);
    expect(w.find(id('error-state')).exists()).toBe(false);
  });

  it('the demo shows them too', async () => {
    const { w } = await open({ ...AFTER, past: 1 }, {}, true);
    expect(w.find(id('attack-replay')).exists()).toBe(true);
    expect(w.find(id('security-past')).exists()).toBe(true);
  });
});
