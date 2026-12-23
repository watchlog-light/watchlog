// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay, the story of one problem (1.17.0, ADR-310): the words of each step on both
// sides (ADR-124: a Server fleet's services, process groups and containers on their server; a
// Kubernetes cluster's workloads on their node), the timeline's marks at their real times, the
// numbered things found on the map, the spread curve, and the address's id.
import type { AllClusters, VitalsStory } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { counts } from '@watchlog/cause-words';
import { createI18n } from 'vue-i18n';
import en from '@/i18n/en.json';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { layoutVitals } from '@/lib/vitals-layout';
import {
  duration,
  reachedAt,
  rowOf,
  spaceMarks,
  spreadPath,
  stepWords,
  storyId,
  storyMarks,
  timeline,
} from '@/lib/vitals-story';

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  messages: { en },
  postTranslation: (text) => (typeof text === 'string' ? counts(text) : text),
});
const t = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined
    ? i18n.global.t(key, values ?? {})
    : i18n.global.t(key, values ?? {}, plural);
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 19, 14, 21);
const at = (m: number) => new Date(NOW - m * MIN).toISOString();
const FLEET = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'demo-docker',
  kind: 'server' as const,
};
const K8S = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'sample-cluster',
  kind: 'kubernetes' as const,
};
const unit = (name: string) => ({
  kind: 'unit' as const,
  name,
  namespace: 'demo-server',
  id: null,
  type: null,
  cluster: FLEET,
});

/** The design's story: orders.service, demo-load.service, nginx on demo-server. */
const FLEET_STORY: VitalsStory = {
  cluster: FLEET,
  from: at(19),
  to: null,
  now: new Date(NOW).toISOString(),
  things: [
    {
      n: 1,
      subject: unit('orders.service'),
      alertId: 'a1',
      title: 'orders.service is crash-looping on demo-server',
      severity: 'critical',
      since: at(18),
    },
    {
      n: 2,
      subject: unit('demo-load.service'),
      alertId: 'a2',
      title: 'demo-load.service cannot reach orders.service',
      severity: 'warning',
      since: at(14),
    },
    {
      n: 3,
      subject: {
        kind: 'application',
        name: 'demo-server/nginx.service',
        namespace: null,
        id: 'ngx',
        type: 'nginx',
        cluster: FLEET,
      },
      alertId: 'a3',
      title: 'Nginx upstream with no server answering',
      severity: 'critical',
      since: at(12),
    },
  ],
  steps: [
    {
      kind: 'change',
      at: at(19),
      thing: null,
      change: {
        name: 'orders.service',
        kind: null,
        step: { code: 'executable_changed', facts: {} },
        facts: {},
        before: 60,
      },
    },
    {
      kind: 'started',
      at: at(18),
      thing: 1,
      cause: {
        state: 'likely',
        headline: { code: 'restarts', facts: { name: 'orders.service', n: 6 } },
      },
    },
    {
      kind: 'reached',
      at: at(14),
      thing: 2,
      link: {
        code: 'calls',
        from: 2,
        to: 1,
        facts: {
          caller: 'demo-load.service',
          callee: 'orders.service',
          perMin: null,
          failedPct: 62,
        },
      },
    },
    {
      kind: 'reached',
      at: at(12),
      thing: 3,
      link: {
        code: 'routes',
        from: 3,
        to: 1,
        facts: { proxy: 'demo-server/nginx.service', host: 'shop.demo', target: 'orders.service' },
      },
    },
    {
      kind: 'now',
      at: new Date(NOW).toISOString(),
      thing: null,
      end: { count: 3, seconds: 18 * 60, clears: true },
    },
  ],
};
const words = (s: VitalsStory) => s.steps.map((x) => stepWords(t, s, x, clock));

describe('the words of each step', () => {
  it("a Server fleet's services: the change, where it started, each call and route, now", () => {
    const w = words(FLEET_STORY);
    expect(w.map((x) => x.kind)).toEqual([
      'Change',
      'Started here',
      'Reached',
      'Reached',
      'Still open',
    ]);
    expect(w[0]).toEqual({
      kind: 'Change',
      title: 'orders.service got a new version',
      why: 'Its executable changed on disk: a new release, 1 minute before the first alert. The first thing that moved.',
    });
    expect(w[1]!.title).toBe('orders.service is crash-looping on demo-server');
    expect(w[1]!.why).toMatch(/^Probable cause: .+\. Open the problem for the evidence\.$/);
    expect(w[2]!.why).toBe(
      'Linked because demo-load.service calls orders.service (service map); 62% of those calls failed.',
    );
    expect(w[3]!.why).toBe(
      'Linked because demo-server/nginx.service routes shop.demo to orders.service.',
    );
    expect(w[4]).toEqual({
      kind: 'Still open',
      title: '3 things affected for 18 minutes, still open',
      why: 'Fixing orders.service should clear the others. Open the problem for the evidence.',
    });
  });

  it('a process group inside its service; the same server; a server that runs it', () => {
    const s = structuredClone(FLEET_STORY);
    s.steps[2]!.link = {
      code: 'inside',
      from: 2,
      to: 1,
      facts: { group: 'api', unit: 'pm2-app.service' },
    };
    s.steps[3]!.link = {
      code: 'same_host',
      from: 3,
      to: 1,
      facts: { host: 'demo-server', thing: null },
    };
    const w = words(s);
    expect(w[2]!.why).toBe('Linked because the process group api runs inside pm2-app.service.');
    expect(w[3]!.why).toBe('Linked because it runs on the same server, demo-server.');
    s.steps[3]!.link!.facts = { host: 'demo-server', thing: 'orders.service' };
    expect(words(s)[3]!.why).toBe('Linked because orders.service runs on the server demo-server.');
  });

  it('a Kubernetes cluster: calls with their rate, the same node, a scale to 0', () => {
    const s = structuredClone(FLEET_STORY);
    s.cluster = K8S;
    s.steps[0]!.change = {
      name: 'api',
      kind: 'scale',
      step: null,
      facts: { from: 2, to: 0 },
      before: 300,
    };
    s.steps[2]!.link = {
      code: 'calls',
      from: 2,
      to: 1,
      facts: { caller: 'frontend', callee: 'api', perMin: 180.4, failedPct: null },
    };
    s.steps[3]!.link = {
      code: 'same_host',
      from: 3,
      to: 1,
      facts: { host: 'node-a', thing: null },
    };
    const w = words(s);
    expect(w[0]!.title).toBe('api was scaled from 2 to 0');
    expect(w[0]!.why).toBe(
      'The last change to it before the problem started, at 14:02: 5 minutes before the first alert.',
    );
    expect(w[2]!.why).toBe('Linked because frontend calls api (service map, 180 calls a minute).');
    expect(w[3]!.why).toBe('Linked because it runs on the same node, node-a.');
  });

  it('nothing linked: "Nothing else was affected"; resolved: "Resolved after"', () => {
    const alone: VitalsStory = {
      ...FLEET_STORY,
      things: FLEET_STORY.things.slice(0, 1),
      steps: [
        { kind: 'started', at: at(18), thing: 1, cause: null },
        {
          kind: 'now',
          at: new Date(NOW).toISOString(),
          thing: null,
          end: { count: 1, seconds: 18 * 60, clears: false },
        },
      ],
    };
    expect(words(alone)).toEqual([
      {
        kind: 'Started here',
        title: 'orders.service is crash-looping on demo-server',
        why: 'The first alert of this problem.',
      },
      {
        kind: 'Still open',
        title: 'Nothing else was affected',
        why: 'Open for 18 minutes, still open. Open the problem for the evidence.',
      },
    ]);
    const resolved = structuredClone(FLEET_STORY);
    resolved.to = at(2);
    resolved.steps[4] = {
      kind: 'resolved',
      at: at(2),
      thing: null,
      end: { count: 3, seconds: 16 * 60, clears: true },
    };
    expect(words(resolved)[4]).toEqual({
      kind: 'Resolved',
      title: 'Resolved after 16 minutes',
      why: '3 things were affected.',
    });
  });

  it('durations', () => {
    expect(duration(t, 40)).toBe('40 seconds');
    expect(duration(t, 60)).toBe('1 minute');
    expect(duration(t, 2 * 3600 + 5 * 60)).toBe('2 hours 5 minutes');
    expect(duration(t, 3600)).toBe('1 hour');
  });
});

describe('the timeline', () => {
  it('from a little before the first step to now, each mark at its real time', () => {
    const l = timeline(FLEET_STORY);
    expect(l.end).toBe(NOW);
    // 19 minutes of story; 8 % of it before, rounded down to the minute.
    expect(l.start).toBe(NOW - 21 * MIN);
    expect(l.pct[0]).toBeCloseTo((2 / 21) * 100, 0);
    expect(l.pct.at(-1)).toBe(100);
    expect([...l.pct].sort((a, b) => a - b)).toEqual(l.pct);
  });

  it('marks too close move apart in order, as little as it takes; too many fit evenly', () => {
    expect(spaceMarks([10, 12, 50, 100], 8)).toEqual([10, 18, 50, 100]);
    expect(spaceMarks([80, 95, 98, 100], 8)).toEqual([76, 84, 92, 100]);
    expect(spaceMarks([0, 1, 2], 60)).toEqual([0, 50, 100]);
    expect(spaceMarks([5, 40], 0)).toEqual([5, 40]);
  });

  it('each thing turns red on its own step', () => {
    expect([...reachedAt(FLEET_STORY)]).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });
});

describe('on the map', () => {
  /** The example org with orders.service and demo-load.service named in its fleet. */
  function withFleet(): AllClusters {
    const d = structuredClone(EXAMPLE);
    const c = d.clusters.find((x) => x.kind === 'server')!;
    const ref = { id: c.id, name: c.name, kind: c.kind };
    for (const name of ['orders.service', 'demo-load.service'])
      c.tiles.workloads.items.unshift({
        subject: { ...unit(name), cluster: ref },
        status: 'critical',
        problem: `${name} fails`,
        problemId: `${c.id}:alert:${name}`,
      });
    return d;
  }

  it('finds each numbered thing by its subject; what the map does not draw has no mark', () => {
    const d = withFleet();
    const c = d.clusters.find((x) => x.kind === 'server')!;
    const ref = { id: c.id, name: c.name, kind: c.kind };
    const s = structuredClone(FLEET_STORY);
    s.cluster = ref;
    for (const th of s.things) if (th.subject) th.subject = { ...th.subject, cluster: ref };
    const l = layoutVitals(d, {
      rootTitle: 'r',
      rootSub: 's',
      cellSub: () => null,
      category: (n) => n,
      more: (n) => `${n} more`,
    });
    const marks = storyMarks(s, l, d.problems);
    expect(marks.map((m) => m.n)).toEqual([1, 2]);
    expect(marks[0]!.key).toBe(`${c.id}|unit:demo-server/orders.service`);
    expect(marks.every((m) => m.cellId === c.id)).toBe(true);
  });

  it('the spread curve runs edge to edge, bowed to one side', () => {
    const d = spreadPath({ x: 0, y: 0, r: 10 }, { x: 100, y: 0, r: 10 });
    expect(d).toBe('M13 0 Q 50 20, 87 0');
  });
});

describe('the address', () => {
  const C = '00000000-0000-4000-8000-0000000000aa';
  const A = '00000000-0000-4000-8000-0000000000bb';
  const B = '00000000-0000-4000-8000-0000000000cc';
  it("the story's id: the row's own when it names an alert, else its first alert's", () => {
    const places = [{ cluster: { id: C } }];
    expect(storyId({ id: `${C}:alert:${A}`, alerts: [{ id: B }], places })).toBe(`${C}:alert:${A}`);
    expect(storyId({ id: `${C}:alert:a title`, alerts: [{ id: B }], places })).toBe(
      `${C}:alert:${B}`,
    );
  });
  it("an alert page's id finds the row that holds its alert", () => {
    const rows = [
      { id: `${C}:alert:${A}`, alerts: [{ id: A }] },
      { id: `${C}:alert:x`, alerts: [{ id: 'y' }, { id: B }] },
    ];
    expect(rowOf(rows, `${C}:alert:${A}`)).toBe(rows[0]);
    expect(rowOf(rows, `${C}:alert:${B}`)).toBe(rows[1]);
    expect(rowOf(rows, `${C}:alert:00000000-0000-4000-8000-0000000000dd`)).toBeNull();
  });
});
