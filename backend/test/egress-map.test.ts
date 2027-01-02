// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page's map (ADR-367, ADR-368): made from every row on the server, pure, with made-up
// data and a given "now". A fleet as large as a real one (160 destinations from 68 sources, and
// 900 one-off names) reads as a handful of names; 5,000 rows are one answer in no time; nothing
// new is ever hidden, neither in the "more" row nor behind a name people know.
import { describe, expect, it } from 'vitest';
import { classifyDestination, type SourceIdentity } from '../src/modules/egress/inventory.js';
import {
  buildMap,
  crossLeast,
  listRows,
  MAP_LEFT,
  MAP_RIGHT,
  newPlaces,
  QUESTIONS_MAX,
  weightOf,
  type EgressMap,
  type MapRow,
} from '../src/modules/egress/map.js';
import type { OneOff } from '../src/modules/egress/one-offs.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 9, 0, 0);
const DAY_WINDOW = {
  nowMs: NOW,
  fromMs: NOW - DAY,
  learnedMs: NOW - 30 * DAY,
  lookedBack: true,
};
const WEEK_WINDOW = { ...DAY_WINDOW, fromMs: NOW - 7 * DAY };

const compose = (service: string, project = 'shop'): SourceIdentity => ({
  compose_project: project,
  compose_service: service,
});
const container = (name: string, host = 'web-1'): SourceIdentity => ({ host, container: name });
const unit = (workload: string, kind = 'Service', host = 'web-1'): SourceIdentity => ({
  host,
  workload_kind: kind,
  workload,
});
const kube = (workload: string, kind = 'Deployment', namespace = 'shop'): SourceIdentity => ({
  namespace,
  workload_kind: kind,
  workload,
});
const ran = (image: string, agoMs: number, forMs: number): OneOff => ({
  image,
  oneOff: true,
  from: new Date(NOW - agoMs - forMs),
  to: new Date(NOW - agoMs),
});

/** A row as map-read.ts makes it: known for 20 days and through, unless it says otherwise. */
function row(
  source: SourceIdentity,
  destination: string,
  o: Partial<Omit<MapRow, 'firstSeen' | 'lastSeen'>> & { firstAgo?: number; lastAgo?: number } = {},
): MapRow {
  const { firstAgo = 20 * DAY, lastAgo = MIN, ...rest } = o;
  const connections = rest.connections ?? 10;
  const failed = rest.failed ?? 0;
  return {
    source,
    oneOff: null,
    destination,
    port: 443,
    cls: classifyDestination(destination === 'Internet' ? 'internet' : 'external', destination),
    firstSeen: new Date(NOW - firstAgo),
    before: false,
    lastSeen: new Date(NOW - lastAgo),
    mark: null,
    openAlert: null,
    sent: 1000,
    received: 1000,
    connections,
    failed,
    through: connections - failed,
    own: false,
    ownNetwork: false,
    ...rest,
  };
}
const never = { connections: 20, failed: 20, through: 0, sent: 0, received: 0 };
const mark = (kind: 'expected' | 'shut', id = 'm1', exact = true) => ({
  id,
  kind,
  exact,
  pattern: 'x',
});
const names = (m: EgressMap) => m.right.map((p) => p.name);
const place = (m: EgressMap, key: string) => m.right.find((p) => p.key === key)!;

describe('what is new', () => {
  it('is decided by the exact name, whatever its place is called', () => {
    // A cloud everybody uses already, and one bucket in it nobody has used before.
    const m = buildMap(
      [
        row(compose('backup'), 'shop-backups.s3.eu-central-1.amazonaws.com'),
        row(compose('api'), 'stolen-data.s3.eu-central-1.amazonaws.com', {
          firstAgo: 2 * HOUR,
          sent: 2.1e9,
        }),
      ],
      DAY_WINDOW,
    );
    expect(names(m)).toEqual(['Amazon S3']);
    expect(m.right[0]!.state).toBe('new');
    expect(m.totals).toMatchObject({ places: 1, new: 1 });
    expect(m.questions).toHaveLength(1);
    expect(m.questions[0]).toMatchObject({
      destination: 'stolen-data.s3.eu-central-1.amazonaws.com',
      apps: ['api'],
      // The answer is for exactly this name, port and source: the cloud stays unanswered.
      items: [
        {
          destination: 'stolen-data.s3.eu-central-1.amazonaws.com',
          port: 443,
          sources: [{ composeProject: 'shop', composeService: 'api' }],
        },
      ],
    });
    // Its line is amber, the backup's isn't.
    expect(m.lines.map((l) => [l.from, l.state])).toEqual(
      expect.arrayContaining([
        ['compose:shop/api', 'new'],
        ['compose:shop/backup', 'known'],
      ]),
    );
  });

  it('says when not one try got through, by the handshakes and not by the failed tries', () => {
    const ask = (o: Parameters<typeof row>[2]) =>
      buildMap([row(compose('api'), '91.108.56.0/24', { firstAgo: HOUR, ...o })], DAY_WINDOW)
        .questions[0]!;
    // A container that ended at once left three tries without a result.
    expect(ask({ connections: 53, failed: 50, through: 0, sent: 0, received: 0 })).toMatchObject({
      reached: false,
      connections: 53,
    });
    expect(ask({ connections: 53, failed: 52, through: 1 }).reached).toBe(true);
    // An agent that doesn't say, and a place nobody tried in this range: nothing is claimed.
    expect(ask({ connections: 5, failed: 5, through: null, sent: 0, received: 0 }).reached).toBe(
      true,
    );
    expect(ask({ connections: 0, failed: 0, through: 0, sent: 0, received: 0 }).reached).toBe(true);
  });

  it('a name only: a new network of Telegram is still asked about', () => {
    const m = buildMap(
      [
        row(compose('bot'), 'api.telegram.org'),
        row(compose('api'), '91.108.56.0/24', { firstAgo: HOUR }),
      ],
      DAY_WINDOW,
    );
    expect(names(m)).toEqual(['Telegram']);
    expect(m.questions.map((q) => q.destination)).toEqual(['91.108.56.0/24']);
  });

  it('a name that only looks like a known one is a place of its own, and asked about first', () => {
    const m = buildMap(
      [
        row(compose('checkout'), 'api.stripe.com', { firstAgo: HOUR, sent: 5e8 }),
        row(compose('checkout'), 'api.stripe.com.evil.example', { firstAgo: HOUR, sent: 10 }),
        row(compose('checkout'), 'api-stripe.example', { firstAgo: HOUR, sent: 10 }),
      ],
      DAY_WINDOW,
    );
    expect(names(m).sort()).toEqual(['Stripe', 'api-stripe.example', 'evil.example']);
    expect(m.questions.map((q) => q.destination)).toEqual([
      'api-stripe.example',
      'api.stripe.com.evil.example',
      'api.stripe.com',
    ]);
  });

  it('ends with an answer, with the range, and is off while learning', () => {
    const rows = (over: Parameters<typeof row>[2]) => [row(compose('api'), 'new.example', over)];
    expect(newPlaces(rows({ firstAgo: HOUR }), DAY_WINDOW)).toBe(1);
    expect(newPlaces(rows({ firstAgo: HOUR, mark: mark('expected') }), DAY_WINDOW)).toBe(0);
    expect(newPlaces(rows({ firstAgo: HOUR, mark: mark('shut') }), DAY_WINDOW)).toBe(0);
    expect(newPlaces(rows({ firstAgo: 3 * DAY }), DAY_WINDOW)).toBe(0);
    expect(newPlaces(rows({ firstAgo: 3 * DAY }), WEEK_WINDOW)).toBe(1);
    expect(newPlaces(rows({ firstAgo: HOUR, before: true }), DAY_WINDOW)).toBe(0);
    const learning = { ...DAY_WINDOW, learnedMs: NOW + DAY };
    expect(newPlaces(rows({ firstAgo: HOUR }), learning)).toBe(0);
    expect(newPlaces(rows({ firstAgo: HOUR }), { ...DAY_WINDOW, lookedBack: false })).toBe(0);
    // Not for private networks and "Internet".
    expect(newPlaces([row(compose('a'), '10.0.3.0/24', { firstAgo: HOUR })], DAY_WINDOW)).toBe(0);
    expect(
      newPlaces([row(compose('a'), 'Internet', { firstAgo: HOUR, port: 0 })], DAY_WINDOW),
    ).toBe(0);
  });

  it("a one-off is as new as its image: a new name of the same image isn't, a new place is", () => {
    const at = (name: string, destination: string, firstEver: number, lastAgo: number) =>
      row(container(name), destination, {
        oneOff: ran('bash', lastAgo, 40_000),
        firstAgo: lastAgo + 40_000,
        lastAgo,
        joinedFirst: { first: new Date(NOW - firstEver), before: false },
      });
    const rows = [
      at('funny_feistel', 'known.example', 20 * DAY, HOUR),
      at('sad_curie', 'known.example', 20 * DAY, 2 * HOUR),
      at('old_gates', 'paste.example', 3 * HOUR, 3 * HOUR),
    ];
    const m = buildMap(rows, DAY_WINDOW);
    expect(m.left).toHaveLength(1);
    expect(m.left[0]).toMatchObject({
      id: 'one-off',
      kind: 'one_off',
      new: 1,
      runs: { count: 3, images: ['bash'], on: ['web-1'], longestMs: 40_000 },
    });
    expect(m.questions.map((q) => q.destination)).toEqual(['paste.example']);
    // Answered for the image, so the next run under another name is covered too.
    expect(m.questions[0]!.items[0]!.sources).toEqual([{ image: 'bash' }]);
  });
});

describe('states', () => {
  it('never gets through: three tries or more, none through; else a share', () => {
    const state = (o: Parameters<typeof row>[2]) =>
      buildMap([row(compose('api'), 'ssh.example', o)], DAY_WINDOW).right[0]!.state;
    expect(state(never)).toBe('never');
    expect(state({ ...never, connections: 2, failed: 2 })).toBe('known');
    expect(state({ connections: 100, failed: 20 })).toBe('known');
    // Nobody counted the handshakes: nothing is said.
    expect(state({ ...never, through: null })).toBe('known');
    // One through is not "never".
    expect(state({ ...never, failed: 19, through: 1 })).toBe('known');
    // Each run of a one-off tries once, and they are counted together; two tries are still too few.
    const runs = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        row(container(`run_${i}`), '203.0.113.0/24', {
          ...never,
          connections: 1,
          failed: 1,
          port: 22,
          own: true,
          oneOff: ran('bash', i * HOUR, 5000),
        }),
      );
    for (const [n, want] of [
      [2, 'known'],
      [25, 'never'],
    ] as const) {
      const m = buildMap([row(compose('api'), 'api.stripe.com'), ...runs(n)], DAY_WINDOW);
      expect(m.right.find((p) => p.kind === 'own')!.state).toBe(want);
      expect(m.lines.find((l) => l.from === 'one-off')!.state).toBe(want);
      expect(m.totals.never).toBe(want === 'never' ? 1 : 0);
    }
  });

  it('one of its names gets through: the place is known, the line that fails is broken', () => {
    const m = buildMap(
      [
        row(compose('api'), 'a.cdn.example'),
        row(compose('probe'), 'b.cdn.example', { ...never, port: 22 }),
      ],
      DAY_WINDOW,
    );
    expect(m.right[0]!.state).toBe('known');
    expect(m.lines.map((l) => [l.from, l.state]).sort()).toEqual([
      ['compose:shop/api', 'known'],
      ['compose:shop/probe', 'never'],
    ]);
  });

  it('shut on purpose stays shut, tries or not; open again is amber with its alert', () => {
    const shut = { ...never, mark: mark('shut', 's1') };
    const one = (o: Parameters<typeof row>[2]) =>
      buildMap([row(compose('probe'), '203.0.113.0/24', { port: 22, ...o })], DAY_WINDOW).right[0]!;
    expect(one(shut)).toMatchObject({ state: 'shut', answers: { ids: ['s1'], kind: 'shut' } });
    expect(one({ ...shut, connections: 0, failed: 0, through: null }).state).toBe('shut');
    expect(one({ ...shut, connections: 1, failed: 0, through: 1, openAlert: 'a1' })).toMatchObject({
      state: 'open',
      alertId: 'a1',
    });
  });

  it('can be shut on purpose for exactly the rows that fail', () => {
    const m = buildMap(
      [
        row(compose('probe'), '203.0.113.0/24', { ...never, port: 22 }),
        row(compose('cron'), '203.0.113.0/24', { ...never, port: 22 }),
      ],
      DAY_WINDOW,
    );
    expect(m.right[0]!.items).toEqual([
      {
        destination: '203.0.113.0/24',
        port: 22,
        sources: [
          { composeProject: 'shop', composeService: 'probe' },
          { composeProject: 'shop', composeService: 'cron' },
        ],
      },
    ]);
  });

  it("an answer can be taken back where it was given; a wider mark can't", () => {
    const answers = (...marks: (MapRow['mark'] | null)[]) =>
      buildMap(
        marks.map((m, i) => row(compose(`s${i}`), 'ours.example', { mark: m })),
        DAY_WINDOW,
      ).right[0]!.answers;
    expect(answers(mark('expected', 'a'), mark('expected', 'b'))).toEqual({
      ids: ['a', 'b'],
      kind: 'expected',
    });
    expect(answers(mark('expected', 'a'), null)).toBeNull();
    expect(answers(mark('expected', 'a', false))).toBeNull();
    expect(answers(mark('expected', 'a'), mark('shut', 'b'))).toBeNull();
  });

  it('his own server is named by the port, the network alone as "one of your servers\' networks"', () => {
    const m = buildMap(
      [
        row(compose('probe'), '203.0.113.0/24', { ...never, port: 22, own: true }),
        row(compose('api'), '198.51.100.0/24', { ownNetwork: true }),
        row(compose('api'), '192.0.2.0/24'),
      ],
      DAY_WINDOW,
    );
    expect(m.right.map((p) => [p.kind, p.port]).sort()).toEqual([
      ['network', null],
      ['own', 22],
      ['own_network', 443],
    ]);
  });
});

describe('who talks', () => {
  it('joins the agent and the system updates of every server, and gives each its page', () => {
    const m = buildMap(
      [
        row(unit('watchlog-agent.service'), 'ingest.watchlog.io'),
        row(container('watchlog-agent', 'web-2'), 'ingest.watchlog.io'),
        row(unit('apt-daily.service'), 'archive.ubuntu.com'),
        row(unit('unattended-upgrades', 'ProcessGroup', 'web-2'), 'security.ubuntu.com'),
        row(unit('nginx.service'), 'api.stripe.com'),
        row(unit('nginx.service', 'Service', 'web-2'), 'api.stripe.com'),
        row(unit('aptly.service'), 'repo.example'),
      ],
      DAY_WINDOW,
    );
    expect(m.left.map((a) => [a.id, a.kind, a.hosts]).sort()).toEqual([
      ['agent', 'agent', 2],
      ['service:aptly', 'app', 1],
      ['service:nginx', 'app', 2],
      ['updates', 'updates', 2],
    ]);
    const nginx = m.left.find((a) => a.name === 'nginx')!;
    expect(nginx.page).toMatchObject({ workloadKind: 'Service', workload: 'nginx.service' });
    expect(nginx.where).toBeNull();
    expect(m.left.find((a) => a.name === 'aptly')!.where).toBe('web-1');
  });

  it('Kubernetes: workloads by name and namespace, finished Jobs without a CronJob as one-offs', () => {
    const m = buildMap(
      [
        row(kube('checkout'), 'api.stripe.com'),
        row(kube('checkout', 'Deployment', 'staging'), 'api.stripe.com'),
        row(kube('migrate-1', 'Job'), 'db.example', {
          oneOff: ran('shop/migrate', HOUR, 90 * MIN),
        }),
        row(kube('nightly', 'CronJob'), 'db.example'),
      ],
      DAY_WINDOW,
    );
    expect(m.left.map((a) => a.id).sort()).toEqual([
      'one-off',
      'workload:shop/CronJob/nightly',
      'workload:shop/Deployment/checkout',
      'workload:staging/Deployment/checkout',
    ]);
    expect(m.left.find((a) => a.id === 'one-off')!.runs).toMatchObject({
      on: ['shop'],
      images: ['shop/migrate'],
    });
  });
});

// ------------------------------------------------------------------------------ large fleets

/** A small generator with a seed: the same fleet every time. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return a / 4_294_967_296;
  };
}
const REAL = [
  'api.stripe.com',
  'github.com',
  'api.telegram.org',
  'archive.ubuntu.com',
  'security.ubuntu.com',
  'registry-1.docker.io',
  'auth.docker.io',
  'acme-v02.api.letsencrypt.org',
  'smtp.postmarkapp.com',
  'ingest.watchlog.io',
  'oauth2.googleapis.com',
  'logs.eu-central-1.amazonaws.com',
];

/** 160 destinations from 68 sources, like a real fleet, and the one-offs a script starts. */
function fleet(): MapRow[] {
  const next = random(7);
  const destinations = [
    ...REAL,
    ...Array.from({ length: 60 }, (_, i) => `node-${i}.zone${i % 30}.example`),
    ...Array.from({ length: 48 }, (_, i) => `shop-${i}.s3.eu-central-1.amazonaws.com`),
    ...Array.from({ length: 40 }, (_, i) => `198.51.${i}.0/24`),
  ];
  expect(destinations).toHaveLength(160);
  const sources = [
    ...['api', 'web', 'worker', 'redis', 'postgres', 'prober'].map((s) => compose(s)),
    ...Array.from({ length: 11 }, (_, i) => container(`tool-${i}`, `web-${1 + (i % 3)}`)),
    ...Array.from({ length: 51 }, (_, i) =>
      unit(`proc-${i % 17}`, 'ProcessGroup', `web-${1 + (i % 3)}`),
    ),
  ];
  expect(sources).toHaveLength(68);
  const rows = destinations.flatMap((d, i) =>
    Array.from({ length: 1 + (i % 3) }, (_, k) =>
      row(sources[(i * 7 + k * 13) % sources.length]!, d, {
        sent: Math.floor(next() ** 6 * 4e9),
        received: Math.floor(next() * 1e6),
      }),
    ),
  );
  for (let i = 0; i < 900; i++)
    rows.push(
      row(container(`random_name_${i}`, `web-${1 + (i % 2)}`), '203.0.113.0/24', {
        ...never,
        connections: 3,
        failed: 3,
        port: 22,
        own: true,
        oneOff: ran(i % 2 ? 'bash' : 'busybox', (i % 24) * HOUR, 5000),
        firstAgo: (i % 24) * HOUR + 5000,
        joinedFirst: { first: new Date(NOW - 20 * DAY), before: false },
      }),
    );
  return rows;
}

const crossings = (m: EgressMap, left: string[], right: string[]) => {
  const l = new Map(left.map((x, i) => [x, i]));
  const r = new Map(right.map((x, i) => [x, i]));
  let n = 0;
  for (const a of m.lines)
    for (const b of m.lines)
      if (
        (l.get(a.from)! - l.get(b.from)!) * (r.get(a.to)! - r.get(b.to)!) < 0 &&
        m.lines.indexOf(a) < m.lines.indexOf(b)
      )
        n++;
  return n;
};

describe('a large fleet', () => {
  it('160 destinations from 68 sources and 900 one-offs: a handful of names', () => {
    const rows = fleet();
    const m = buildMap(rows, DAY_WINDOW);
    expect(m.left).toHaveLength(MAP_LEFT);
    expect(m.right).toHaveLength(MAP_RIGHT);
    expect(m.left.at(-1)).toMatchObject({ kind: 'more' });
    expect(m.right.at(-1)).toMatchObject({ kind: 'more', icon: 'dots' });
    // The rows stand for everything: what is shown and what is in "more" is the whole.
    expect(m.right.reduce((n, p) => n + p.places, 0)).toBe(m.totals.places);
    expect(m.left.reduce((n, a) => n + a.apps, 0)).toBe(m.totals.apps);
    expect(m.right.reduce((n, p) => n + p.sent, 0)).toBe(m.totals.sent);
    // 48 buckets are one place, 900 containers one app.
    expect(m.right.filter((p) => p.name === 'Amazon S3')).toHaveLength(1);
    expect(place(m, m.right.find((p) => p.name === 'Amazon S3')!.key).addressCount).toBe(48);
    expect(m.left.find((a) => a.id === 'one-off')!.runs!.count).toBe(900);
    // What never gets through stays in sight, and nothing is made up as new.
    expect(m.right.some((p) => p.kind === 'own' && p.state === 'never')).toBe(true);
    expect(m.totals).toMatchObject({ new: 0, never: 1, addresses: 161 });
    expect(m.questions).toEqual([]);
    // Every line has both its ends.
    const ids = new Set(m.left.map((a) => a.id));
    const keys = new Set(m.right.map((p) => p.key));
    expect(m.lines.every((l) => ids.has(l.from) && keys.has(l.to))).toBe(true);
    // The lines cross less than in the order of their names.
    const l = m.left.map((a) => a.id);
    const r = m.right.map((p) => p.key);
    expect(crossings(m, l, r)).toBeLessThan(crossings(m, [...l].sort(), [...r].sort()));
  });

  it('keeps its order from one minute to the next, and whatever order the rows come in', () => {
    const rows = fleet();
    const a = buildMap(rows, DAY_WINDOW);
    const next = random(3);
    const later = rows
      .map((r) => (r.sent ? { ...r, sent: Math.floor(r.sent * 1.001) + 1 } : r))
      .map((r) => [next(), r] as const)
      .sort(([x], [y]) => x - y)
      .map(([, r]) => r);
    const shown = { left: a.left.map((x) => x.id), right: a.right.map((x) => x.key) };
    const b = buildMap(later, { ...DAY_WINDOW, nowMs: NOW + MIN, fromMs: NOW + MIN - DAY }, shown);
    expect(b.left.map((x) => x.id)).toEqual(a.left.map((x) => x.id));
    expect(b.right.map((x) => x.key)).toEqual(a.right.map((x) => x.key));
  });

  it('a new place is never inside the row of the others, unless more than 11 are new', () => {
    const fresh = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        row(container(`tool-${i}`), `new-${i}.zone.example${i}`, { firstAgo: HOUR, sent: 1 }),
      );
    const some = buildMap([...fleet(), ...fresh(10)], DAY_WINDOW);
    expect(some.right.filter((p) => p.kind !== 'more' && p.state === 'new')).toHaveLength(10);
    expect(some.right.at(-1)).toMatchObject({ kind: 'more', state: 'known', new: 0 });
    const many = buildMap([...fleet(), ...fresh(16)], DAY_WINDOW);
    expect(many.right.filter((p) => p.kind !== 'more' && p.state === 'new')).toHaveLength(10);
    expect(many.right.at(-1)).toMatchObject({ kind: 'more', state: 'new', new: 6 });
    expect(many.totals.new).toBe(16);
    expect(many.questions).toHaveLength(QUESTIONS_MAX);
    // Who talks to something new is in sight too, as far as there is room.
    expect(some.left.filter((a) => a.new > 0).length).toBe(MAP_LEFT);
  });

  it('5,000 rows are one answer in well under a second', () => {
    const next = random(11);
    const rows = Array.from({ length: 5000 }, (_, i) =>
      row(
        i % 4
          ? unit(`svc-${i % 400}`, 'Service', `h-${i % 60}`)
          : container(`c-${i}`, `h-${i % 60}`),
        `host-${i % 900}.zone-${i % 300}.example`,
        {
          sent: Math.floor(next() * 1e9),
          firstAgo: i % 50 === 0 ? HOUR : 20 * DAY,
          port: i % 7 ? 443 : 8443,
        },
      ),
    );
    const from = performance.now();
    const m = buildMap(rows, DAY_WINDOW);
    const list = listRows(rows, DAY_WINDOW);
    expect(performance.now() - from).toBeLessThan(1500);
    expect(m.left).toHaveLength(MAP_LEFT);
    expect(m.right).toHaveLength(MAP_RIGHT);
    expect(m.totals.places).toBe(300);
    expect(m.totals.addresses).toBe(list.length);
    expect(m.right.reduce((n, p) => n + p.new, 0)).toBe(m.totals.new);
    expect(m.totals.new).toBe(6);
  });
});

describe('the list', () => {
  it('one row per address and port, and one per image for the one-offs', () => {
    const list = listRows(
      [
        row(compose('api'), 'api.stripe.com', { sent: 5e6 }),
        row(compose('worker'), 'api.stripe.com', { sent: 1 }),
        row(compose('api'), 'api.stripe.com', { port: 8443 }),
        ...['one', 'two', 'three'].map((n) =>
          row(container(n), 'api.stripe.com', { oneOff: ran('bash', HOUR, 1000) }),
        ),
        row(container('four'), 'api.stripe.com', { oneOff: ran('curl', HOUR, 1000) }),
        row(compose('api'), '10.0.0.0/24', { port: 5432 }),
      ],
      DAY_WINDOW,
    );
    expect(list.map(({ row: r }) => [r.destination, r.port, r.who, r.oneOff])).toEqual(
      expect.arrayContaining([
        ['api.stripe.com', 443, ['api', 'worker'], null],
        ['api.stripe.com', 8443, ['api'], null],
        ['api.stripe.com', 443, [], { image: 'bash', runs: 3 }],
        ['api.stripe.com', 443, [], { image: 'curl', runs: 1 }],
        ['10.0.0.0/24', 5432, ['api'], null],
      ]),
    );
    expect(list).toHaveLength(5);
    expect(list.find(({ row: r }) => r.oneOff?.image === 'bash')!.words).toContain('two');
  });
});

describe('the lines', () => {
  it('are placed so that they cross least', () => {
    const o = crossLeast(
      ['a', 'b', 'c'],
      ['x', 'y', 'z'],
      [
        ['a', 'z'],
        ['b', 'y'],
        ['c', 'x'],
      ],
    );
    expect(o.left.map((l) => ({ a: 'z', b: 'y', c: 'x' })[l])).toEqual(o.right);
  });
  it('are as wide as what went through them', () => {
    expect([0, 5e5, 5e6, 5e7, 5e9].map(weightOf)).toEqual([1, 1, 2, 3, 4]);
  });
});
