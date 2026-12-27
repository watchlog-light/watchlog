// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page's data (ADR-334), generated around a fixed clock: a cluster and a Server
// fleet with a problem of every group and a chart of every kind, and a quiet fleet with one
// question. The whole API is answered from here, so the page needs no backend.
import type { Page } from '@playwright/test';

export const NOW = Date.UTC(2026, 11, 25, 22, 52);
const E = NOW / 1000;
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
export const CLUSTER = {
  id: '01a191fb-b18c-75a0-be51-47fcaa9eadde',
  name: 'review-k8s',
  kind: 'kubernetes',
};
const RULE = '01a1c74f-028f-74f2-8692-f1b4c3e65d00';
const kube = (workload: string, kind = 'Deployment') => ({
  namespace: 'shop',
  workload,
  workload_kind: kind,
});
const pod = (workload: string) => ({
  kind: 'pod',
  ref: `shop/${workload}-1`,
  name: `${workload}-1`,
  platform: 'kubernetes',
  workload,
  workloadKind: 'Deployment',
});
const app = (name: string, type: string) => ({
  kind: 'application',
  ref: name,
  name,
  platform: 'kubernetes',
  type,
});
type Any = Record<string, unknown>;
const item = (id: string, minutes: number, key: string, name: string, over: Any = {}) => ({
  id: `alert:${id}`,
  row: `alert:${id}`,
  alertId: id,
  source: 'alert',
  severity: 'critical',
  type: 'other',
  class: 'broken',
  kind: 'workload',
  about: { name, where: 'shop', id: null, type: null },
  rule: { id: RULE, key, name: key },
  labels: kube(name),
  facts: {},
  title: `${name} needs a look`,
  why: null,
  since: iso(minutes),
  object: null,
  related: 0,
  causeChecked: 6,
  ...over,
});
const likely = (code: string, facts: Any, chain: [Any, string, Any?, number?][]) => ({
  causeState: 'likely',
  causeHeadline: { code, facts },
  likelyCause: {
    rule: code,
    code,
    facts: {},
    since: null,
    headline: { code, facts },
    subject: 'x',
  },
  causeChain: chain.map(([object, c, f, at], i) => ({
    object,
    source: 'kubernetes',
    code: c,
    facts: f ?? {},
    at: at === undefined ? null : iso(at),
    since: null,
    next: i < chain.length - 1 ? 'because' : null,
  })),
});

const lock = item('lock', 17, 'postgres_blocking', 'postgres', {
  kind: 'application',
  about: { name: 'postgres', where: 'shop', id: 'pg', type: 'postgres' },
  labels: { service: 'pg' },
  ...likely(
    'app_lock_held',
    { app: 'postgres', holder: 'stock-sync', table: 'stock', name: 'postgres', seconds: 1010 },
    [
      [app('postgres', 'postgres'), 'lock_waits'],
      [pod('stock-sync'), 'holds_lock'],
    ],
  ),
});
const lockTwin = {
  ...lock,
  id: 'alert:lock2',
  alertId: 'lock2',
  title: 'Query runs long on postgres',
  since: iso(16),
};
const worker = item('worker', 8, 'k8s.container.oomkilled', 'payments-worker', {
  labels: { ...kube('payments-worker'), container: 'worker' },
  ...likely('oom_limit', { name: 'payments-worker-1', limitBytes: 268435456, n: 3 }, [
    [pod('payments-worker'), 'oom_killed_restarts', { container: 'worker' }, 8],
  ]),
});
const pricing = item('pricing', 7, 'k8s.pod.crashloop', 'pricing', {
  labels: { ...kube('pricing'), pod: 'pricing-1', container: 'app' },
  ...likely('bad_change_crash', { name: 'pricing-1', exitCode: 1 }, [
    [pod('pricing'), 'restarts_backoff', { n: 6 }],
    [
      { kind: 'change', ref: 'Deployment/shop/pricing', name: 'pricing', platform: 'kubernetes' },
      'changed_image',
      {},
      7,
    ],
  ]),
});
const analytics = item('analytics', 47, 'mongodb_collscan_rate', 'mongodb', {
  class: 'slower',
  severity: 'warning',
  kind: 'application',
  about: { name: 'mongodb', where: 'shop', id: 'mongo', type: 'mongodb' },
  labels: { service: 'mongo' },
  facts: { summary: '165', value: 165, unit: 'count' },
  causeState: 'possible',
  possibleCauses: [
    {
      rule: 'bad_change',
      code: 'bad_change',
      facts: {},
      since: null,
      where: { ...pod('analytics'), code: 'changed_image', facts: {} },
    },
  ],
});
const cert = item('cert', 60 * 24 * 3, 'cert.expiring', 'shop.example.com', {
  class: 'soon',
  severity: 'warning',
  kind: 'certificate',
  about: { name: 'shop.example.com', where: 'web-01', id: 'c1', type: null },
  labels: { node: 'web-01' },
  facts: {
    notAfter: new Date(NOW + 11 * 86_400_000).toISOString(),
    renewedBy: 'certbot.timer',
    certId: 'c1',
  },
});
const legacy = item('legacy', 60 * 24 * 48, 'k8s.pod.crashloop', 'legacy-importer', {
  labels: { ...kube('legacy-importer'), pod: 'legacy-importer-1', container: 'app' },
  ...likely('crash_exit_every', { name: 'legacy-importer-1', exitCode: 1, everyS: 315, n: 11 }, [
    [pod('legacy-importer'), 'restarts_backoff', { n: 11 }],
    [pod('legacy-importer'), 'exit_code', { exitCode: 1 }],
  ]),
});
const job = item('job', 60 * 24 * 9, 'job.failed', 'backup-database-to-object-storage.timer', {
  kind: 'job',
  severity: 'warning',
  about: { name: 'backup-database-to-object-storage.timer', where: 'web-01', id: 'j1', type: null },
  labels: { node: 'web-01', job: 'backup-database-to-object-storage.timer' },
  facts: { failedRuns: 9, exitCode: 2, lastGood: iso(60 * 24 * 10), jobKind: 'timer', jobId: 'j1' },
  causeState: 'none',
  causeHeadline: { code: 'none_found', facts: { name: 'backup', n: 6, found: 0 } },
});
const unit = (name: string) => ({
  kind: 'host',
  ref: 'web-01',
  name,
  platform: 'server',
  host: 'web-01',
});
/** What its last log line said (ADR-338): another service has its port. */
const port = item('port', 6, 'server.unit.failed', 'orders.service', {
  kind: 'service',
  about: { name: 'orders.service', where: 'web-01', id: null, type: null },
  labels: { host: 'web-01', unit: 'orders.service' },
  ...likely('port_in_use_by', { name: 'orders.service', port: 8080, owner: 'nginx.service' }, [
    [unit('orders.service'), 'exited_code', { exitCode: 1 }],
    [unit('orders.service'), 'said_port_in_use', { name: 'orders.service', port: 8080 }],
    [unit('nginx.service'), 'listens_on', { port: 8080 }],
  ]),
});
/** Nothing proven (ADR-338): where to look instead. */
const indexer = item('indexer', 9, 'server.unit.crashloop', 'search-indexer.service', {
  kind: 'service',
  about: { name: 'search-indexer.service', where: 'web-01', id: null, type: null },
  labels: { host: 'web-01', unit: 'search-indexer.service' },
  facts: { value: 5 },
  causeState: 'none',
  causeHeadline: { code: 'none_found', facts: { name: 'search-indexer', n: 6, found: 0 } },
});
const UNPROVEN = {
  subject: { kind: 'alert', ref: 'indexer', name: 'search-indexer.service', platform: 'server' },
  object: null,
  cluster: { ...CLUSTER, kind: 'server' },
  state: 'none',
  checkedAt: iso(0),
  symptomSince: iso(9),
  resolvedAt: null,
  window: { from: iso(69), to: iso(0) },
  headline: { code: 'none_found', facts: { name: 'search-indexer', n: 6, found: 0 } },
  causes: [],
  checks: [],
  flowsOff: null,
  around: {
    broke: [
      {
        alertId: 'redis',
        title: 'redis-session-store.service on web-01 keeps restarting',
        name: 'web-01/redis-session-store.service',
        rule: 'Service keeps restarting',
        at: iso(10),
      },
    ],
    change: null,
    hours: 6,
  },
};
const LAST_ERROR: Record<string, string> = {
  port: 'listen EADDRINUSE: address already in use :::8080',
  indexer:
    'json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0) in /var/lib/search-indexer/segments/2026-12-25/part-000417.json',
};
/** A failed unit nobody saw begin: it has a group and words of its own (ADR-336). */
const unseen = item('unseen', 0, 'systemd.failed', 'warehouse-stock-importer.service', {
  id: 'application:unseen',
  row: 'application:unseen',
  alertId: null,
  since: null,
  kind: 'service',
  about: { name: 'warehouse-stock-importer.service', where: 'web-01', id: null, type: null },
  labels: {
    host: 'web-01',
    workload_kind: 'Service',
    workload: 'warehouse-stock-importer.service',
  },
  causeState: 'none',
});
const question = (id: string, destination: string) =>
  item(id, 60 * 24 * 4, 'egress.raw_ip', 'prober', {
    row: 'alert:ask1',
    class: 'question',
    severity: 'warning',
    kind: 'container',
    about: { name: 'prober', where: 'watchlog', id: null, type: null },
    labels: {
      node: 'web-01',
      compose_project: 'watchlog',
      compose_service: 'prober',
      destination,
      port: '443',
    },
    facts: { destination, port: 443, connections: 20 },
  });
const QUESTIONS = [question('ask1', '8.8.8.0/24'), question('ask2', '9.9.9.0/24')];
export const BUSY = [
  port,
  indexer,
  lock,
  { ...lockTwin, row: lock.row },
  worker,
  pricing,
  analytics,
  cert,
  legacy,
  job,
  unseen,
  ...QUESTIONS,
];

const from = E - 3600;
const saw = (top: number) =>
  Array.from({ length: 61 }, (_, i) => [
    from + i * 60,
    i < 5
      ? top * (0.8 + i / 25)
      : i < 14
        ? 0
        : i < 34
          ? (top * (i - 14)) / 20
          : i < 43
            ? 0
            : (top * (i - 43)) / 20,
  ]);
const day = E - 86_400;
const line = (metric: string, unit: string, points: unknown, limit: number | null, f = from) => ({
  kind: 'line',
  from: f,
  to: E,
  metric,
  unit,
  points,
  bad: { op: '>', value: limit ?? 0 },
  limit,
});
const strip = (
  words: string,
  f: number,
  segments: [number, number, boolean][],
  crashes: number[] = [],
) => ({
  kind: 'strip',
  from: f,
  to: E,
  words,
  segments: segments.map(([a, b, on]) => ({ from: a, to: b, on })),
  crashes,
});
const CHARTS: Record<string, unknown> = {
  'alert:port': strip('running', from, [
    [from, E - 360, true],
    [E - 360, E, false],
  ]),
  'alert:indexer': strip(
    'running',
    from,
    [[from, E, true]],
    [E - 540, E - 420, E - 300, E - 180, E - 60],
  ),
  'alert:lock': line('postgres.blocked.longest', 'seconds', saw(1180), 60),
  'alert:worker': strip('running', from, [[from, E, true]], [E - 2280, E - 480]),
  'alert:pricing': strip('running', from, [
    [from, E - 420, true],
    [E - 420, E, false],
  ]),
  'alert:analytics': line(
    'mongodb.collscan.rate',
    'count',
    Array.from({ length: 97 }, (_, i) => [day + i * 900, 90 + 75 * Math.cos(i / 8)]),
    100,
    day,
  ),
  'alert:cert': { kind: 'validity', from: E - 79 * 86_400, to: E + 11 * 86_400, now: E },
  'alert:legacy': strip(
    'running',
    day,
    [[day, E, true]],
    Array.from({ length: 40 }, (_, i) => day + i * 2160),
  ),
  'alert:job': {
    kind: 'runs',
    runs: Array.from({ length: 14 }, (_, i) => ({
      at: E - (14 - i) * 86_400,
      result: i < 4 ? 'worked' : i === 9 ? 'missed' : 'failed',
    })),
  },
};
const cause = (over: Any) => ({
  key: 'k',
  rule: 'oom_limit',
  code: 'oom_limit',
  facts: {},
  headline: { code: 'oom_limit', facts: { name: 'invoice-renderer', limitBytes: 268435456, n: 4 } },
  subject: 'workload:shop/Deployment/invoice-renderer',
  name: 'invoice-renderer',
  count: 707,
  days: Array.from({ length: 30 }, (_, i) => (i > 20 || i % 5 === 0 ? 2 : 0)),
  lastAt: iso(98),
  solvedAt: iso(90),
  open: false,
  clusterId: CLUSTER.id,
  alertId: null,
  openAlertIds: [],
  labels: kube('invoice-renderer'),
  ruleKey: 'k8s.container.oomkilled',
  ...over,
});
const HISTORY = {
  access: 'pro',
  days: 30,
  recurring: 3,
  causes: [
    cause({
      key: 'lock',
      name: 'postgres',
      count: 1415,
      open: true,
      alertId: 'lock',
      openAlertIds: ['lock'],
      lastAt: iso(17),
    }),
    cause({}),
    cause({
      key: 'crash',
      code: 'crash_exit',
      rule: 'crash_exit',
      name: 'mailer',
      count: 12,
      headline: { code: 'crash_exit', facts: { name: 'mailer', exitCode: 137, n: 3 } },
      labels: kube('mailer'),
      solvedAt: iso(60 * 50),
      lastAt: iso(60 * 52),
    }),
  ],
};

/** Answers every call of the page; `items` is what is open. */
export async function mockProblems(page: Page, items: unknown[], user: Any = {}) {
  let open = items as { row: string; class: string }[];
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (route.request().method() === 'POST' && at === '/egress/expected') {
      open = open.filter((p) => p.class !== 'question');
      return json({ expectation: { id: 'e1' }, updated: false, alertResolved: true }, 201);
    }
    if (route.request().method() === 'DELETE') {
      open = items as typeof open;
      return route.fulfill({ status: 204 });
    }
    switch (at) {
      case '/setup':
        return json({ needsSetup: false, setupRequired: false });
      case '/me':
        return json({
          user: {
            id: 'u1',
            email: 'ada@example.com',
            name: 'Ada',
            locale: 'en',
            theme: 'system',
            role: 'owner',
            org: { id: 'o1', name: 'Default', slug: 'default', plan: 'community' },
            ...user,
          },
        });
      case '/clusters':
        return json({
          clusters: [{ ...CLUSTER, status: 'active', nodeCount: 3, lastSeenAt: iso(0) }],
        });
      case '/problems':
      case '/problems/all': {
        const rows = new Set(open.map((p) => p.row)).size;
        return json({
          cluster: CLUSTER,
          clusters: [CLUSTER],
          problems: {
            items: open,
            rows,
            questions: 1,
            critical: 5,
            warning: 3,
            types: [],
            silenced: 0,
            oldestSince: null,
          },
        });
      }
      case '/problems/charts':
        return json({
          charts: Object.fromEntries(
            url.searchParams
              .get('ids')!
              .split(',')
              .map((id) => [id, CHARTS[id] ?? null]),
          ),
        });
      case '/causes':
        return json(UNPROVEN);
      case '/cause-history':
        return json(HISTORY);
      case '/applications':
        return json({ applications: [] });
      default:
        return at.endsWith('/last-error')
          ? json({ line: LAST_ERROR[at.split('/')[2]!] ?? 'config not found', readAt: iso(0) })
          : json({ type: 'about:blank', title: 'Not Found', status: 404 }, 404);
    }
  });
}
export const QUIET = QUESTIONS;
