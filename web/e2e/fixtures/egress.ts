// SPDX-License-Identifier: AGPL-3.0-only
// What the Egress page's browser tests are answered (ADR-367): the fleet, the busy fleet and the
// cluster the page was drawn with, one with a single server, one with nothing to show, and a
// server side that remembers "ours", "shut on purpose" and "undo" as the real one does.
import type { Page } from '@playwright/test';
import type {
  EgressApp,
  EgressList,
  EgressMap,
  EgressPlace,
  EgressQuestion,
  Gone,
} from '@watchlog/api-types';

export const NOW = Date.parse('2026-12-31T12:00:00Z');
export const CLUSTER = '01a18f2a-22a8-7457-94af-5a66bca41e97';
const DAY = 86_400_000;
type State = EgressPlace['state'];
type Source = NonNullable<EgressApp['page']>;

const kB = 1e3;
const MB = 1e6;
const GB = 1e9;
const NOV = '2026-11-14T09:00:00.000Z';

const source = (id: string): Source => {
  const [kind, rest] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
  if (kind === 'compose') {
    const [composeProject, composeService] = rest.split('/');
    return { composeProject, composeService };
  }
  if (kind === 'workload') {
    const [namespace, workloadKind, workload] = rest.split('/');
    return { namespace, workloadKind, workload };
  }
  if (kind === 'container') return { host: 'web-1', container: rest };
  return { host: 'web-1', workloadKind: 'Service', workload: `${rest}.service` };
};
const app = (
  id: string,
  name: string,
  where: string | null,
  over: Partial<EgressApp> = {},
): EgressApp => ({
  id,
  kind: 'app',
  name,
  where,
  hosts: null,
  page: ['updates', 'one-off', 'more'].includes(id) ? null : source(id),
  runs: null,
  places: [],
  count: 0,
  new: 0,
  apps: 1,
  ...over,
});

const FLEET_APPS: EgressApp[] = [
  app('compose:storefront/checkout', 'checkout', 'storefront'),
  app('compose:storefront/api', 'api', 'storefront'),
  app('compose:storefront/worker', 'worker', 'storefront'),
  app('container:backup', 'backup', 'web-1', { hosts: 1, schedule: '*-*-* 02:30:00' }),
  app('updates', 'System updates', null, { kind: 'updates', hosts: 3 }),
  app('agent', 'WatchLog agent', null, {
    kind: 'agent',
    hosts: 3,
    page: { host: 'web-1', workloadKind: 'Service', workload: 'watchlog-agent.service' },
  }),
  app('one-off', '', null, {
    kind: 'one_off',
    hosts: 1,
    runs: {
      count: 25,
      images: ['bash'],
      on: ['web-1'],
      last: new Date(NOW - 22 * 60_000).toISOString(),
      lastRun: { host: 'web-1', container: 'funny_feistel' },
      longestMs: 41_000,
    },
  }),
];
const KUBE_APPS: EgressApp[] = [
  app('workload:shop/Deployment/checkout', 'checkout', 'shop'),
  app('workload:shop/Deployment/api', 'api', 'shop'),
  app('workload:shop/Deployment/worker', 'worker', 'shop'),
  app('workload:shop/CronJob/backup', 'backup', 'shop', { schedule: '30 2 * * *' }),
  app('workload:cert-manager/Deployment/cert-manager', 'cert-manager', 'cert-manager'),
  app('workload:watchlog/DaemonSet/watchlog-agent', 'watchlog-agent', 'watchlog', {
    kind: 'agent',
  }),
];

interface Drawn {
  key: string;
  name: string;
  what: string | null;
  icon: string;
  from: string[];
  weight: number;
  since?: string;
  sent: number;
  received: number;
  connections: number;
  at: [string, number][];
  state?: State;
  kind?: string;
  failed?: number;
}
const place = (x: Drawn): EgressPlace => ({
  key: x.key,
  kind: x.kind ?? 'known',
  name: x.name,
  what: x.what,
  icon: x.icon,
  shared: false,
  port: x.at[0]?.[1] ?? null,
  state: x.state ?? 'known',
  since: x.since ?? NOV,
  before: false,
  sent: x.sent,
  received: x.received,
  connections: x.connections,
  failed: x.failed ?? (x.state === 'never' ? x.connections : 0),
  addresses: x.at.map(([destination, port]) => ({ destination, port })),
  addressCount: x.at.length,
  who: [],
  whoCount: 0,
  answers: null,
  items: null,
  alertId: null,
  places: 1,
  new: x.state === 'new' ? 1 : 0,
});

const WATCHLOG: Drawn = {
  key: 'p:watchlog-monitoring',
  name: 'WatchLog',
  what: 'monitoring',
  icon: 'pulse',
  from: ['agent'],
  weight: 3,
  sent: 84 * MB,
  received: 9 * MB,
  connections: 5700,
  at: [['ingest.watchlog.io', 443]],
};
const USUAL: Drawn[] = [
  {
    key: 'p:stripe-payments',
    name: 'Stripe',
    what: 'payments',
    icon: 'card',
    from: ['checkout'],
    weight: 3,
    sent: 12 * MB,
    received: 48 * MB,
    connections: 2100,
    at: [
      ['api.stripe.com', 443],
      ['hooks.stripe.com', 443],
    ],
  },
  {
    key: 'p:google-sign-in',
    name: 'Google',
    what: 'sign_in',
    icon: 'key',
    from: ['api'],
    weight: 2,
    sent: 3 * MB,
    received: 9 * MB,
    connections: 640,
    at: [['oauth2.googleapis.com', 443]],
  },
  {
    key: 'p:telegram-messages',
    name: 'Telegram',
    what: 'messages',
    icon: 'msg',
    from: ['api', 'worker'],
    weight: 2,
    since: '2026-11-20T09:00:00.000Z',
    sent: 5 * MB,
    received: 2 * MB,
    connections: 900,
    at: [['api.telegram.org', 443]],
  },
  {
    key: 'p:postmark-email',
    name: 'Postmark',
    what: 'email',
    icon: 'mail',
    from: ['worker'],
    weight: 2,
    sent: 8 * MB,
    received: 1 * MB,
    connections: 410,
    at: [['smtp.postmarkapp.com', 587]],
  },
  {
    key: 'p:amazon-s3-storage',
    name: 'Amazon S3',
    what: 'storage',
    icon: 'store',
    from: ['api', 'backup'],
    weight: 4,
    sent: 2.3 * GB,
    received: 310 * MB,
    connections: 1800,
    at: [['s3.eu-central-1.amazonaws.com', 443]],
  },
];
const FLEET_PLACES: Drawn[] = [
  {
    key: 'p:github-code',
    name: 'GitHub',
    what: 'code',
    icon: 'code',
    from: ['checkout'],
    weight: 1,
    since: '2026-12-31T08:12:00.000Z',
    sent: 90 * kB,
    received: 4 * MB,
    connections: 12,
    at: [['api.github.com', 443]],
    state: 'new',
  },
  ...USUAL,
  {
    key: 'd:cdn-sync.example',
    kind: 'domain',
    name: 'cdn-sync.example',
    what: null,
    icon: 'q',
    from: ['backup'],
    weight: 3,
    since: '2026-12-30T23:14:00.000Z',
    sent: 2.1 * GB,
    received: 6 * MB,
    connections: 3,
    at: [['files.cdn-sync.example', 443]],
    state: 'new',
  },
  {
    key: 'p:ubuntu-updates',
    name: 'Ubuntu',
    what: 'updates',
    icon: 'up',
    from: ['updates'],
    weight: 2,
    sent: 1 * MB,
    received: 140 * MB,
    connections: 18,
    at: [
      ['archive.ubuntu.com', 80],
      ['security.ubuntu.com', 80],
    ],
  },
  WATCHLOG,
  {
    key: 'own:22',
    kind: 'own',
    name: '',
    what: null,
    icon: 'home',
    from: ['one-off'],
    weight: 1,
    since: '2026-12-30T08:00:00.000Z',
    sent: 0,
    received: 0,
    connections: 25,
    at: [['203.0.113.0/24', 22]],
    state: 'never',
  },
];
const KUBE_PLACES: Drawn[] = [
  ...USUAL,
  {
    key: 'p:lets-encrypt-certificates',
    name: 'Let’s Encrypt',
    what: 'certificates',
    icon: 'key',
    from: ['cert-manager'],
    weight: 1,
    sent: 40 * kB,
    received: 90 * kB,
    connections: 4,
    at: [['acme-v02.api.letsencrypt.org', 443]],
  },
  { ...WATCHLOG, from: ['watchlog-agent'] },
];
const MORE_PLACES: EgressPlace = {
  ...place({
    key: 'more',
    kind: 'more',
    name: '',
    what: null,
    icon: 'dots',
    from: [],
    weight: 1,
    sent: 31 * MB,
    received: 120 * MB,
    connections: 9000,
    at: [],
  }),
  places: 47,
};
const MORE_APPS = app('more', '', null, { kind: 'more', apps: 14, count: 31 });

export interface Scene {
  kind: 'server' | 'kubernetes';
  machines: number;
  apps: EgressApp[];
  places: Drawn[];
  busy?: boolean;
  /** What the server says besides, over what is worked out here. */
  over?: Partial<EgressMap>;
  demo?: boolean;
  role?: 'owner' | 'viewer';
  listed?: number;
  /** Every read fails. */
  broken?: boolean;
}
export const FLEET: Scene = {
  kind: 'server',
  machines: 3,
  apps: FLEET_APPS,
  places: FLEET_PLACES,
};
export const BUSY: Scene = { ...FLEET, busy: true, listed: 160 };
export const KUBE: Scene = {
  kind: 'kubernetes',
  machines: 3,
  apps: KUBE_APPS,
  places: KUBE_PLACES,
};
export const EMPTY: Scene = { ...FLEET, apps: [], places: [], listed: 0 };

interface Marks {
  /** Place keys, and how each was answered. */
  marks: Map<string, 'expected' | 'shut'>;
}
const idOf = (key: string) =>
  `00000000-0000-4000-8000-${[...key]
    .reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1e12, 7)
    .toString()
    .padStart(12, '0')}`;

/** The map as the server would make it from a scene and its marks. */
export function mapOf(scene: Scene, { marks }: Marks, range: EgressMap['range']): EgressMap {
  const byName = new Map(
    scene.apps.map((a) => [a.kind === 'app' || a.kind === 'agent' ? a.name : a.id, a]),
  );
  const appOf = (n: string) => byName.get(n) ?? scene.apps.find((a) => a.id === n)!;
  const right = scene.places.map((x): EgressPlace => {
    const mark = marks.get(x.key);
    const p = place(x);
    const who = x.from.map((n) => appOf(n).name);
    const sources = x.from.map((n) => appOf(n).page ?? { image: 'bash' });
    const state: State = mark === 'shut' ? 'shut' : mark ? 'known' : p.state;
    return {
      ...p,
      state,
      new: state === 'new' ? 1 : 0,
      who,
      whoCount: who.length,
      answers: mark ? { ids: [idOf(x.key)], kind: mark } : null,
      items: state === 'never' ? p.addresses.map((a) => ({ ...a, sources })) : null,
    };
  });
  const lines: EgressMap['lines'] = scene.places.flatMap((x, i) =>
    x.from.map((n) => ({
      from: appOf(n).id,
      to: x.key,
      state: right[i]!.state,
      weight: x.weight,
    })),
  );
  const left = scene.apps.map((a): EgressApp => {
    const its = lines
      .filter((l) => l.from === a.id)
      .map((l) => {
        const p = right.find((y) => y.key === l.to)!;
        return { key: p.key, connections: p.connections, state: p.state };
      });
    return {
      ...a,
      places: its,
      count: its.length,
      new: its.filter((x) => x.state === 'new').length,
    };
  });
  const fresh = right.filter((p) => p.state === 'new');
  // The ones that look worst first: no known name, then the most sent.
  const questions = [...fresh]
    .sort((a, b) => Number(b.icon === 'q') - Number(a.icon === 'q') || b.sent - a.sent)
    .map((p): EgressQuestion => {
      const from = scene.places.find((x) => x.key === p.key)!.from.map(appOf);
      const a = p.addresses[0]!;
      return {
        place: p.key,
        destination: a.destination,
        port: a.port,
        app: from[0]!.id,
        apps: p.who,
        appCount: p.whoCount,
        first: p.since,
        others: [],
        sent: p.sent,
        received: p.received,
        connections: p.connections,
        reached: p.failed < p.connections,
        items: p.addresses.map((x) => ({ ...x, sources: from.map((f) => f.page!) })),
        source: from[0]!.page!,
      };
    });
  if (scene.busy) {
    left.push(MORE_APPS);
    right.push(MORE_PLACES);
    lines.push(
      { from: 'more', to: 'more', state: 'known', weight: 1 },
      { from: 'compose:storefront/api', to: 'more', state: 'known', weight: 1 },
    );
  }
  const first = questions[0]?.place;
  return {
    cluster: { id: CLUSTER, kind: scene.kind },
    range,
    left,
    right,
    lines,
    questions,
    totals: {
      places: scene.places.length + (scene.busy ? 47 : 0),
      apps: scene.apps.length + (scene.busy ? 14 : 0),
      new: fresh.length,
      never: right.filter((p) => p.state === 'never').length,
      addresses: scene.places.reduce((n, x) => n + x.at.length, 0),
      sent: 2.4 * GB,
      received: 600 * MB,
    },
    most: right.some((p) => p.key === 'p:amazon-s3-storage')
      ? { key: 'p:amazon-s3-storage', name: 'Amazon S3', sent: 2.3 * GB }
      : null,
    learning: {
      since: new Date(NOW - 47 * DAY).toISOString(),
      until: new Date(NOW - 40 * DAY).toISOString(),
      learning: false,
      day: 7,
      of: 7,
      firstSeenPending: false,
    },
    traffic: true,
    listed: scene.listed ?? scene.places.reduce((n, x) => n + x.at.length, 0),
    waiting: 0,
    question:
      first === 'd:cdn-sync.example'
        ? { updated: null, usual: { name: 'Amazon S3', perDay: 0.9 * GB } }
        : first === 'p:github-code'
          ? { updated: { at: '2026-12-31T08:06:00.000Z', kind: 'image', to: '2.4.0' } }
          : null,
    blind: { machines: [], all: false },
    ...scene.over,
  };
}

/** The list of a scene: what the map holds, one address after the other. */
export function listOf(scene: Scene, state: Marks, q: URLSearchParams): EgressList {
  const map = mapOf(scene, state, '24h');
  const rows = map.right
    .filter((p) => p.kind !== 'more')
    .flatMap((p) =>
      p.addresses.map((a, i) => ({
        destination: a.destination,
        port: a.port,
        class: a.destination.includes('/') ? ('public_network' as const) : ('name' as const),
        key: p.key,
        place: p.kind === 'known' ? p.name : null,
        who: p.who.filter(Boolean),
        whoCount: p.who.filter(Boolean).length,
        oneOff: p.who.includes('') ? { image: 'bash', runs: 25 } : null,
        since: p.since,
        before: false,
        lastSeen: new Date(NOW).toISOString(),
        sent: i ? 1 * MB : p.sent,
        received: i ? 2 * MB : p.received,
        connections: p.connections,
        failed: p.failed,
        state: p.state,
        expected: p.answers ? { pattern: a.destination, kind: p.answers.kind } : null,
        alertId: null,
      })),
    );
  const text = q.get('q')?.toLowerCase();
  const shown = rows.filter(
    (r) =>
      (!q.get('state') || r.state === q.get('state')) &&
      (!q.get('place') || r.key === q.get('place')) &&
      (!q.get('app') || map.lines.some((l) => l.from === q.get('app') && l.to === r.key)) &&
      (!q.get('image') || r.oneOff?.image === q.get('image')) &&
      (!q.get('service') || r.who.includes(q.get('service')!)) &&
      (!q.get('container') || r.who.includes(q.get('container')!)) &&
      (!q.get('workload') || r.who.includes(q.get('workload')!)) &&
      (!text ||
        [r.destination, r.place ?? '', ...r.who].some((w) => w.toLowerCase().includes(text))),
  );
  const names = (f: (a: EgressApp) => string | undefined) =>
    [...new Set(scene.apps.map(f).filter((x): x is string => !!x))].sort();
  return {
    rows: shown,
    total: scene.busy && shown.length === rows.length ? 160 : shown.length,
    truncated: false,
    choices: {
      namespaces: names((a) => a.page?.namespace),
      workloads: names((a) => a.page?.workload),
      hosts: scene.kind === 'server' ? ['db-1', 'web-1', 'web-2'] : [],
      projects: names((a) => a.page?.composeProject),
      containers: names((a) => a.page?.container),
    },
  };
}

/** Answers the whole API for the page; `become` changes what the server says from then on. */
export async function mockEgress(
  page: Page,
  from: Scene,
  { ours = [] as string[], clock = true } = {},
): Promise<{ become: (scene: Scene) => void; sent: { path: string; body: unknown }[] }> {
  let scene = from;
  const state: Marks = { marks: new Map(ours.map((k) => [k, 'expected'])) };
  const sent: { path: string; body: unknown }[] = [];
  const cluster = {
    id: CLUSTER,
    name: from.kind === 'server' ? 'my-servers' : 'production',
    kind: from.kind,
    status: 'active',
    nodeCount: from.machines,
    agentVersion: '1.38.0',
    firstSeenAt: '2026-11-01T00:00:00Z',
    lastSeenAt: new Date(NOW).toISOString(),
    createdAt: '2026-11-01T00:00:00Z',
    ingestFailure: null,
    updateAvailable: false,
  };
  if (clock) await page.clock.install({ time: NOW });
  await page.route('**/api/v1/**', (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const said =
      route.request().method() === 'POST'
        ? (route.request().postDataJSON() as Record<string, unknown>)
        : {};
    const range = (url.searchParams.get('range') ?? '24h') as EgressMap['range'];
    if (scene.broken && at.startsWith('/egress'))
      return json({ type: 'about:blank', title: 'Bad Gateway', status: 502 }, 502);
    switch (at) {
      case '/setup':
        return json({ required: false, demoMode: !!scene.demo, smtp: true });
      case '/license/summary':
        return json({ pro: false, features: [], banners: [] });
      case '/me':
        return json({
          user: {
            id: 'u1',
            email: 'ada@example.com',
            name: 'Ada',
            locale: 'en',
            theme: 'system',
            role: scene.role ?? 'owner',
            org: { id: 'o1', name: 'Default', slug: 'default', plan: 'community' },
          },
        });
      case '/clusters':
        return json({ clusters: [cluster] });
      case '/egress/map':
        return json(mapOf(scene, state, range));
      case '/egress/new':
        return json({ new: mapOf(scene, state, '24h').totals.new });
      case '/egress/list':
        return json(listOf(scene, state, url.searchParams));
      case '/egress/place-days': {
        const name = scene.places.find((p) => p.key === url.searchParams.get('place'))?.name ?? '';
        return json({
          days: Array.from({ length: 14 }, (_, i) => ({
            to: new Date(NOW - (13 - i) * DAY).toISOString(),
            bytes: (52 + ((i * 37 + name.length * 13) % 48)) * MB,
          })),
        });
      }
      case '/query/range':
        return json({ unit: 'cores', series: [] });
      case '/egress/expected':
        if (route.request().method() === 'POST') return json({ expectation: {}, updated: 1 }, 201);
        return json({
          items: [...state.marks].map(([key, kind]) => {
            const p = scene.places.find((x) => x.key === key)!;
            return {
              id: idOf(key),
              pattern: p.at[0]![0],
              port: p.at[0]![1],
              kind,
              source: null,
              createdBy: 'Ada',
              createdAt: new Date(NOW).toISOString(),
              matches: p.at.length,
            };
          }),
        });
      case '/egress/answers': {
        sent.push({ path: at, body: said });
        const items = said.items as { destination: string }[];
        const keys = scene.places
          .filter((p) => p.at.some(([d]) => items.some((i) => i.destination === d)))
          .map((p) => p.key);
        for (const k of keys) state.marks.set(k, said.answer === 'shut' ? 'shut' : 'expected');
        return json({ ids: keys.map(idOf), alertsResolved: 0 }, 201);
      }
      case '/egress/answers/undo':
        sent.push({ path: at, body: said });
        for (const k of [...state.marks.keys()])
          if ((said.ids as string[]).includes(idOf(k))) state.marks.delete(k);
        return route.fulfill({ status: 204 });
      default:
        if (at.startsWith(`/clusters/${CLUSTER}/`)) {
          const rest = at.slice(`/clusters/${CLUSTER}`.length);
          const q = url.searchParams;
          const gone = rest === '/gone' && GONE[`${q.get('kind')}/${q.get('name')}`];
          if (gone) return json(gone);
          if (rest === '/docker/containers') return json({ containers: [] });
          if (rest === '/pods') return json({ pods: [POD] });
          if (rest === '/workloads') return json({ workloads: [], systemNamespaces: [] });
        }
        if (at.startsWith('/egress/expected/')) {
          for (const k of [...state.marks.keys()]) if (at.endsWith(idOf(k))) state.marks.delete(k);
          return route.fulfill({ status: 204 });
        }
        return json({ type: 'about:blank', title: 'Not Found', status: 404 }, 404);
    }
  });
  return { become: (to) => (scene = to), sent };
}

const at = (hhmm: string, days = 1) =>
  new Date(Date.parse(`2026-12-31T${hhmm}:00.000Z`) - (days - 1) * DAY - DAY).toISOString();
/** What is kept of things that are gone, by kind and name. */
export const GONE: Record<string, Gone> = {
  'container/funny_feistel': {
    name: 'funny_feistel',
    where: 'web-1',
    workloadKind: null,
    image: 'docker.io/library/bash:5',
    compose: null,
    owner: null,
    from: at('14:02'),
    to: new Date(Date.parse(at('14:02')) + 40_000).toISOString(),
    ranMs: 40_000,
    end: { how: 'exited', code: 1 },
    tried: {
      count: 1,
      places: [{ key: 'own:22', name: '203.0.113.0/24', kind: 'own', port: 22, through: false }],
    },
    alike: 24,
    onMap: { range: '24h', runs: 25 },
  },
  'pod/seed-orders-7xk2p': {
    name: 'seed-orders-7xk2p',
    where: 'shop',
    workloadKind: null,
    image: 'ghcr.io/example/seed:1.4.2',
    compose: null,
    owner: { kind: 'Job', name: 'seed-orders' },
    from: at('09:15', 3),
    to: at('09:27', 3),
    ranMs: 720_000,
    end: { how: 'finished', code: 0 },
    tried: null,
    alike: 0,
    onMap: null,
  },
  'workload/legacy-sync': {
    name: 'legacy-sync',
    where: 'shop',
    workloadKind: 'Deployment',
    image: 'ghcr.io/example/legacy-sync:0.9',
    compose: null,
    owner: null,
    from: at('08:00', 30),
    to: at('16:40', 2),
    ranMs: 28 * DAY,
    end: { how: 'deleted', code: null },
    tried: {
      count: 3,
      places: [
        {
          key: 'n:198.51.100.0/24',
          name: '198.51.100.0/24',
          kind: 'network',
          port: 8443,
          through: false,
        },
        { key: 'p:stripe-payments', name: 'Stripe', kind: 'known', port: 443, through: true },
        { key: 'p:postmark-email', name: 'Postmark', kind: 'known', port: 443, through: true },
      ],
    },
    alike: 0,
    onMap: null,
  },
  'workload/old-queue.service': {
    name: 'old-queue.service',
    where: 'web-1',
    workloadKind: 'Service',
    image: null,
    compose: null,
    owner: null,
    from: at('08:00', 20),
    to: at('11:30', 2),
    ranMs: null,
    end: { how: 'stopped', code: null },
    tried: {
      count: 1,
      places: [
        { key: 'p:postmark-email', name: 'Postmark', kind: 'known', port: 443, through: true },
      ],
    },
    alike: 0,
    onMap: null,
  },
};

/** Something that is still there, so the lists are not empty. */
const POD = {
  name: 'checkout-5d9c-x2x4z',
  namespace: 'shop',
  node: 'node-1',
  ip: '10.0.0.7',
  phase: 'Running',
  status: 'Running',
  workload: 'checkout',
  workloadKind: 'Deployment',
  readyContainers: 1,
  totalContainers: 1,
  restarts: 0,
  lastTermination: null,
  cpuCores: 0.02,
  cpuRequestCores: null,
  cpuLimitCores: null,
  memoryBytes: 80 * MB,
  memoryRequestBytes: null,
  memoryLimitBytes: null,
  createdAt: '2026-12-01T00:00:00Z',
};
