// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page in words and lines (ADR-367): the heading for every state, each box beside the
// map, the lines and who stays bright, the steps after "No" for everything that can connect, and
// what a screen reader is told. Servers and Kubernetes.
import type { EgressMap, EgressPlace } from '@watchlog/api-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  about,
  addressOf,
  appIcon,
  barsOf,
  dayOf,
  firstQuestion,
  headingOf,
  imageShort,
  layout,
  listed,
  nothingOf,
  panelOf,
  placeName,
  placeSub,
  sceneOf,
  sentencesOf,
  size,
  STOP_AT,
  strangerOf,
  type Pressed,
  type Speaker,
} from '@/lib/egressMap';
import { BUSY, EMPTY, FLEET, KUBE, mapOf, NOW, type Scene } from '../e2e/fixtures/egress';
import { createPlugins } from './helpers';

// Every time here is read in UTC.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'UTC';
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

let t: Speaker['t'];
beforeAll(async () => {
  const { i18n } = await createPlugins('/');
  const say = i18n.global.t as unknown as (...a: unknown[]) => string;
  t = (key, values, n) => (n === undefined ? say(key, values ?? {}) : say(key, values ?? {}, n));
});
const speaker = (scene: Scene, over: Partial<Speaker> = {}): Speaker => ({
  t,
  now: NOW,
  range: '24h',
  side: scene.kind === 'server' ? 'servers' : 'kubernetes',
  machines: scene.machines,
  ...over,
});
type Mark = 'expected' | 'shut';
const of = (scene: Scene, marks: Record<string, Mark> = {}, range: EgressMap['range'] = '24h') =>
  mapOf(scene, { marks: new Map(Object.entries(marks)) }, range);
const over = (m: EgressMap, x: Partial<EgressMap>): EgressMap => ({ ...m, ...x });
const place = (m: EgressMap, key: string, x: Partial<EgressPlace>): EgressMap => ({
  ...m,
  right: m.right.map((p) => (p.key === key ? { ...p, ...x } : p)),
});
const right = (id: string): Pressed => ({ side: 'right', id });
const left = (id: string): Pressed => ({ side: 'left', id });
const facts = (p: { facts: { k: string; v: string }[] }) => p.facts.map((f) => `${f.k}: ${f.v}`);

describe('numbers, days and names', () => {
  it('says sizes and counts as a person does', () => {
    expect([size(0), size(2.1e9), size(900e6), size(64e6)]).toEqual([
      '0 B',
      '2.1 GB',
      '0.9 GB',
      '64 MB',
    ]);
    expect([about(7), about(412), about(2137)]).toEqual(['7', '410', '2,100']);
  });

  it('says today, yesterday and a date, by the reader’s clock', () => {
    const s = speaker(FLEET);
    expect(dayOf(new Date(NOW - 3_600_000).toISOString(), s)).toBe('today');
    expect(dayOf(new Date(NOW - 30 * 3_600_000).toISOString(), s)).toBe('yesterday');
    expect(dayOf('2026-11-14T09:00:00Z', s)).toBe('14 Nov');
  });

  it('lists names up to three, and counts the others', () => {
    expect(listed(['a'], 1, t)).toBe('a');
    expect(listed(['a', 'b', 'c'], 3, t)).toBe('a, b and c');
    expect(listed(['a', 'b', 'c'], 9, t)).toBe('a, b and 7 more');
  });

  it('leaves out a port that says nothing, and keeps one that does', () => {
    expect(addressOf({ destination: 'api.stripe.com', port: 443 }, t)).toBe('api.stripe.com');
    expect(addressOf({ destination: 'mail.example', port: 587 }, t)).toBe('mail.example:587');
    expect(addressOf({ destination: '203.0.113.0/24', port: 443 }, t)).toBe(
      '203.0.113.0/24, port 443',
    );
  });

  it('shortens an image to what people call it', () => {
    expect(imageShort('docker.io/library/bash')).toBe('bash');
    expect(imageShort('sha256:0123456789ab')).toBe('0123456789ab');
  });
});

describe('the heading is the answer', () => {
  const say = (m: EgressMap, s: Speaker) => {
    const h = headingOf(m, s);
    return [h.mood, h.title, h.line, ...(h.week ? [h.week] : [])];
  };

  it('new places, for a fleet, one server and a cluster', () => {
    expect(say(of(FLEET), speaker(FLEET))).toEqual([
      'ask',
      '2 new places since yesterday',
      'Your servers talk to 10 places. The others are the usual ones.',
    ]);
    expect(say(of(FLEET), speaker(FLEET, { machines: 1 }))[2]).toContain('Your server talks to');
    expect(say(of(FLEET, { 'p:github-code': 'expected' }), speaker(FLEET))[1]).toBe(
      'One new place since yesterday',
    );
    expect(say(of(FLEET, {}, '7d'), speaker(FLEET, { range: '7d' }))[1]).toBe(
      '2 new places in 7 days',
    );
  });

  it('nothing new; and what waits from the last 7 days', () => {
    const quiet = of(KUBE);
    expect(say(quiet, speaker(KUBE))).toEqual([
      'ok',
      'Nothing new',
      'Your cluster talks to 7 places, and you know them all.',
    ]);
    expect(say(over(quiet, { waiting: 3 }), speaker(KUBE))).toEqual([
      'ok',
      'Nothing new',
      'Your cluster talks to 7 places.',
      '3 from the last 7 days still wait for your answer.',
    ]);
    expect(say(of(KUBE, {}, '30d'), speaker(KUBE, { range: '30d' }))[1]).toBe(
      'Nothing new in 30 days',
    );
  });

  it('learning: the day, and that no message comes yet', () => {
    const m = of(FLEET);
    const learning = { ...m.learning, learning: true, day: 2 };
    expect(say(over(m, { learning }), speaker(FLEET))).toEqual([
      'calm',
      'Learning what is usual',
      'Day 2 of 7. No messages about new places yet.',
    ]);
    const first = { ...m.learning, firstSeenPending: true };
    expect(say(over(m, { learning: first }), speaker(FLEET))[2]).toBe(
      'No messages about new places yet.',
    );
    expect(firstQuestion(over(m, { learning }))).toBeNull();
    expect(panelOf(over(m, { learning }), null, false, speaker(FLEET)).id).toBe('learning');
  });

  it('something shut that is open again comes before everything else', () => {
    const m = place(of(FLEET), 'own:22', { state: 'open' });
    expect(say(m, speaker(FLEET))).toEqual([
      'bad',
      'Something shut is open again',
      'One-off containers got through to your server, SSH. You said that is shut on purpose.',
    ]);
  });

  it('knows an empty map from one that may not look', () => {
    expect(nothingOf(of(FLEET))).toBeNull();
    expect(nothingOf(of(EMPTY))).toBe('none');
    expect(nothingOf(over(of(EMPTY), { blind: { machines: ['web-1'], all: true } }))).toBe('blind');
  });
});

describe('the box beside the map', () => {
  it('asks about the worst one first, with what is usual for it', () => {
    const p = panelOf(of(FLEET), null, false, speaker(FLEET));
    expect([p.kick, p.head, p.text]).toEqual([
      'Is this yours? 1 of 2',
      'files.cdn-sync.example',
      'backup began to send there yesterday at 23:14. Nothing else of yours talks to it, and 2.1 GB went out.',
    ]);
    expect(facts(p)).toEqual([
      'Sent: 2.1 GB',
      'Usual for backup: 0.9 GB, to Amazon S3',
      'Updated before it?: No',
    ]);
    expect(p.acts.map((a) => a.name)).toEqual(['Yes, it’s ours', 'No']);
    expect(p.close).toBe(false);
  });

  it('an update before it is the likely reason', () => {
    const m = of(FLEET, { 'd:cdn-sync.example': 'expected' });
    const p = panelOf(m, null, false, speaker(FLEET));
    expect([p.kick, p.head, p.text]).toEqual([
      'Is this yours?',
      'api.github.com',
      'checkout began to ask it today at 08:12, six minutes after you updated it to 2.4.0. Probably the update.',
    ]);
    expect(facts(p)).toContain('Updated before it?: Yes, 08:06');
  });

  it('a new place where no try got through says so, and not that something was sent', () => {
    const m = place(of(FLEET), 'd:cdn-sync.example', { connections: 117, failed: 117 });
    const q = m.questions[0]!;
    const shut = (x: Partial<typeof q>) =>
      panelOf(
        over(m, { questions: [{ ...q, sent: 0, received: 0, reached: false, ...x }] }),
        null,
        false,
        speaker(FLEET),
      );
    const tried = shut({ connections: 117, others: ['reverent_austin'] });
    expect(tried.text).toBe(
      'backup first tried to reach it yesterday at 23:14. reverent_austin tries it too. None of 117 tries got through.',
    );
    // The tries are the fact; "Sent 0 B" would say that something was sent.
    expect(facts(tried).slice(0, 2)).toEqual(['Tries today: 117', 'Got through: 0']);
    // 53 tries, 50 known to have failed, three without a result because
    // their container ended at once. The server knows from the handshakes that none got through.
    const unresolved = panelOf(
      over(place(of(FLEET), 'd:cdn-sync.example', { connections: 53, failed: 50 }), {
        questions: [{ ...q, sent: 0, received: 0, connections: 53, reached: false }],
      }),
      null,
      false,
      speaker(FLEET),
    );
    expect(unresolved.text).toMatch(/^backup first tried to reach it .* None of 53 tries got/);
    expect(facts(unresolved).join()).not.toMatch(/Sent|0 B/);
    expect(shut({ connections: 1 }).text).toBe(
      'backup first tried to reach it yesterday at 23:14. Nothing else of yours tries it. The one try didn’t get through.',
    );
    // One that got through is a connection.
    expect(
      panelOf(
        place(of(FLEET), 'd:cdn-sync.example', { connections: 117, failed: 116 }),
        null,
        false,
        speaker(FLEET),
      ).text,
    ).toMatch(/^backup began to send there/);
  });

  it('the network of his own server says its port, so that several rows are told apart', () => {
    const at = (port: number | null, state: EgressPlace['state']) => ({
      ...of(FLEET).right[0]!,
      kind: 'own_network',
      name: '',
      what: null,
      icon: 'home',
      answers: null,
      failed: 0,
      port,
      state,
    });
    const s = speaker(FLEET);
    expect([22, 443, 8084].map((p) => placeName(at(p, 'new'), s))).toEqual([
      'Your server’s network, SSH',
      'Your server’s network, web',
      'Your server’s network, port 8084',
    ]);
    expect(placeSub(at(22, 'known'), s)).toBe('where your server’s address is');
    expect(placeName(at(null, 'known'), s)).toBe('Your server’s network');
  });

  it('a place pressed: who, since when, sent and received, every address', () => {
    const p = panelOf(of(FLEET), right('p:amazon-s3-storage'), false, speaker(FLEET));
    expect(p.head).toBe('Amazon S3');
    expect(p.text).toMatch(/^.+ talk to it about .+ times a day, since 14 Nov\.$/);
    expect(p.facts[0]!.k).toBe('Sent today');
    expect(p.days).toBe('p:amazon-s3-storage');
  });

  it('a part that fails says how many, and keeps its bars', () => {
    const m = place(of(FLEET), 'p:postmark-email', { connections: 410, failed: 84 });
    const p = panelOf(m, right('p:postmark-email'), false, speaker(FLEET));
    expect([p.kick, p.tone]).toEqual(['1 in 5 tries fails', 'amber']);
    expect(facts(p)).toContain('Failed: 84 of 410');
  });

  it('never gets through: two answers; shut on purpose: one way back; open again: the alert', () => {
    const s = speaker(FLEET);
    const never = panelOf(of(FLEET), right('own:22'), false, s);
    expect([never.kick, never.head]).toEqual(['Never gets through', 'Port 22 of your own server']);
    expect(never.text).toBe(
      'One-off containers tried it 25 times today, and each time the way was shut. If you shut it, all is well.',
    );
    expect(facts(never)).toEqual(['Tries today: 25', 'Got through: 0', 'Address: 203.0.113.0/24']);
    expect(never.acts.map((a) => a.act)).toEqual(['shut', 'works']);

    const shut = panelOf(of(FLEET, { 'own:22': 'shut' }), right('own:22'), false, s);
    expect([shut.kick, shut.text]).toEqual([
      'Shut on purpose',
      'Good. We’ll tell you if one ever gets through.',
    ]);
    expect(shut.acts.map((a) => a.act)).toEqual(['undo']);

    const m = place(of(FLEET, { 'own:22': 'shut' }), 'own:22', { state: 'open', alertId: 'a1' });
    const open = panelOf(m, right('own:22'), false, s);
    expect([open.kick, open.tone]).toEqual(['Open again', 'red']);
    expect(open.acts.map((a) => a.act)).toEqual(['alert', 'undo']);
  });

  it('an app, the one-off containers, and the rest of each side', () => {
    const s = speaker(BUSY);
    const m = of(BUSY);
    const api = panelOf(m, left('compose:storefront/api'), false, s);
    expect([api.kick, api.head]).toEqual(['storefront', 'api']);
    expect(api.acts.map((a) => a.name)).toEqual(['Open api’s page']);
    const once = panelOf(m, left('one-off'), false, s);
    expect([once.kick, once.head]).toEqual(['Gone again', '25 one-off containers']);
    expect(facts(once)).toContain('Tried: your server, SSH');
    expect(once.acts.map((a) => a.name)).toEqual(['Show all 25']);
    expect(panelOf(m, right('more'), false, s).head).toBe('47 more places');
    expect(panelOf(m, left('more'), false, s).head).toBe('14 more services');
    // WatchLog's own agent on a server has no page; on Kubernetes it is a workload like any.
    expect(panelOf(m, left('agent'), false, s).acts).toEqual([]);
    expect(
      panelOf(of(KUBE), left('workload:watchlog/DaemonSet/watchlog-agent'), false, speaker(KUBE))
        .acts,
    ).toHaveLength(1);
  });

  it('all known: how many places, where most goes, learned from how long', () => {
    const p = panelOf(of(KUBE), null, false, speaker(KUBE));
    expect([p.kick, p.head]).toEqual(['All known', 'You know every place here']);
    expect(facts(p)).toEqual([
      'Places: 7',
      'Most sent to: Amazon S3, 2.3 GB',
      'Learned from: 47 days',
    ]);
  });

  it('what is pressed and no longer there falls back to the calm box', () => {
    expect(panelOf(of(KUBE), right('d:gone.example'), false, speaker(KUBE)).id).toBe('all');
  });
});

describe('“No”: three steps from Security’s own builder, for him to run', () => {
  it('the drawn one: a container on web-1', () => {
    const p = panelOf(of(FLEET), null, true, speaker(FLEET));
    expect([p.kick, p.head, p.text]).toEqual([
      'Not yours',
      'Stop backup, then look',
      'WatchLog only reads. These are for you to run on web-1.',
    ]);
    expect(p.steps).toHaveLength(3);
    expect(p.steps[0]!.cmd).toBe("sudo docker logs --tail 50 'backup'");
    expect(p.acts.map((a) => a.act)).toEqual(['security', 'yes']);
  });

  it('knows each kind of source by what the agent sent', () => {
    const q = of(FLEET).questions[0]!;
    const from = (source: object) => strangerOf({ ...q, source } as never);
    expect(from({ composeProject: 'p', composeService: 'api' })).toEqual({
      kind: 'compose',
      name: 'api',
      project: 'p',
    });
    expect(from({ host: 'h', workloadKind: 'Service', workload: 'x.service' }).kind).toBe(
      'service',
    );
    expect(from({ host: 'h', workloadKind: 'ProcessGroup', workload: 'x' }).kind).toBe('group');
    expect(from({ namespace: 'shop', workloadKind: 'Job', workload: 'j' })).toEqual({
      kind: 'workload',
      name: 'j',
      namespace: 'shop',
      workloadKind: 'Job',
    });
    expect(from({ namespace: 'shop', image: 'bash' })).toEqual({
      kind: 'image',
      name: 'bash',
      namespace: 'shop',
    });
  });
});

describe('the picture', () => {
  it('stands as high as its longer side, with both sides spread over it', () => {
    const at = layout(8, 11);
    expect(at.height).toBe(layout(11, 11).height);
    expect(at.left(0)).toBeGreaterThan(at.right(0));
    expect(at.left(7)).toBeLessThan(at.right(10));
  });

  it('a line that never gets through stops before its place and carries no light', () => {
    const scene = sceneOf(of(FLEET), null, speaker(FLEET));
    const never = scene.wires.find((w) => w.state === 'never')!;
    expect(never.light).toBe(0);
    expect(never.stop!.x).toBeGreaterThan(STOP_AT * 100 - 10);
    expect(never.stop!.x).toBeLessThan(80);
    expect(scene.wires.filter((w) => w.stop)).toHaveLength(1);
  });

  it('what is pressed keeps its own lines and neighbours bright', () => {
    const scene = sceneOf(of(FLEET), left('compose:storefront/api'), speaker(FLEET));
    for (const w of scene.wires)
      expect(w.opacity > 0.1).toBe(w.key.startsWith('compose:storefront/api '));
    const bright = scene.seats.filter((x) => x.fade === 1);
    expect(bright.filter((x) => x.side === 'left').map((x) => x.id)).toEqual([
      'compose:storefront/api',
    ]);
    expect(bright.find((x) => x.id === 'compose:storefront/api')!.pressed).toBe(true);
  });

  it('with nothing pressed, the place asked about stands out a little', () => {
    const scene = sceneOf(of(FLEET), null, speaker(FLEET));
    const focus = scene.seats.filter((x) => x.focus);
    expect(focus.map((x) => [x.id, x.tone, x.pressed])).toEqual([
      ['d:cdn-sync.example', 'new', false],
    ]);
  });

  it('keeps the whole map in sentences', () => {
    const lines = sentencesOf(of(FLEET), speaker(FLEET));
    expect(lines).toHaveLength(FLEET.apps.length);
    expect(lines.find((l) => l.startsWith('backup'))).toContain('cdn-sync.example (new yesterday)');
    expect(lines.at(-1)).toBe('One-off containers: Your server, SSH (never gets through).');
  });

  it('gives an app a picture by its name only', () => {
    const icon = (name: string, page: object | null = null) =>
      appIcon({ kind: 'app', name, page } as never);
    expect([icon('checkout'), icon('nightly-backup'), icon('orders-db'), icon('xyz')]).toEqual([
      'cart',
      'save',
      'cart',
      'box',
    ]);
    expect(icon('xyz', { host: 'web-1' })).toBe('srv');
  });

  it('draws the days against the highest', () => {
    const day = (bytes: number) => ({ to: '', bytes });
    expect(barsOf([day(50), day(100), day(0)])).toEqual([50, 100, 0]);
    expect(barsOf([day(0), day(0)])).toEqual([0, 0]);
  });
});
