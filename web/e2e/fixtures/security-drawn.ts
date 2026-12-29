// SPDX-License-Identifier: AGPL-3.0-only
// The approved drawing's own data (ADR-360), as answers of the backend, so that a script can lay
// the page beside the drawing and measure both; and two pages as crowded as real ones get.
import { FLEET, KUBE, type Scene } from './security';
import { NAMES, runsOn, type Machine } from './security-runs';

type Any = Record<string, unknown>;
const AT = '2027-01-05T14:26:00.000Z';
const SINCE = '2027-01-04T18:20:00.000Z';
let ids = 0;
const finding = (code: string, level: string, facts: Any, since = SINCE) => ({
  id: `drawn-${++ids}`,
  code,
  level,
  facts,
  since,
});
type Lane = Scene['answer']['lanes'][number];
const lane = (state: string, name: string, port: number, more: Any = {}): Lane => ({
  id: `${name}|${port}|${state}`,
  kind: '',
  name,
  port,
  state,
  reached: false,
  ...more,
});
/** The checks of `from`, as they are after these findings and no others. */
function checksOf(from: Scene, findings: { code: string }[], blind: Record<string, Any[]> = {}) {
  const found = new Set(findings.map((f) => f.code));
  return from.answer.checks.map(({ code, area }) => ({
    code,
    area,
    state: blind[code] ? 'blind' : found.has(code) ? 'found' : 'fine',
    ...(blind[code] ? { blind: blind[code] } : {}),
  }));
}
function page(
  from: Scene,
  nodes: string[],
  lanes: Lane[],
  findings: ReturnType<typeof finding>[],
  rest: Omit<Partial<Scene>, 'answer'>,
  blind: Record<string, Any[]> = {},
): Scene {
  return {
    answer: {
      ...from.answer,
      lookedAt: AT,
      machines: nodes.map((node) => ({ node, counts: true })),
      lanes,
      findings,
      checks: checksOf(from, findings, blind),
      ours: 0,
      past: 0,
      incident: null,
    } as unknown as Scene['answer'],
    tries: from.tries,
    ...rest,
  };
}

const HOURS = [
  148, 171, 160, 132, 190, 214, 236, 205, 251, 318, 402, 366, 295, 240, 187, 154, 139, 163, 121,
  175, 168, 142, 115, 121,
];
const tries = (node: string): Scene['tries'] => ({
  hours: HOURS,
  total: HOURS.reduce((a, b) => a + b, 0),
  sure: true,
  nodes: [{ node, total: 4813, hour: 121 }],
  latest: [
    { node, addr: '203.0.113.41', n: 38, at: '2027-01-05T14:25:12.000Z', names: ['root'] },
    { node, addr: '198.51.100.190', n: 12, at: '2027-01-05T14:20:40.000Z', names: ['admin'] },
    { node, addr: '192.0.2.77', n: 7, at: '2027-01-05T14:11:03.000Z', names: ['ubuntu'] },
  ],
});
const login = (node: string) =>
  finding('login_new_network', 'odd', {
    at: '2027-01-05T09:12:00.000Z',
    way: 'password',
    addr: '203.0.113.50',
    node,
    user: 'deploy',
  });

const homes = (counts: [string, number][], put: Record<string, Machine['runs']>): Machine[] =>
  counts.map(([node, n], h) => {
    const mine = put[node] ?? [];
    return {
      node,
      ...(node === 'control-plane' ? { controls: true as const } : {}),
      runs: [
        ...mine,
        ...Array.from(
          { length: n - mine.length },
          (_, c) => `${NAMES[(c + h * 5) % NAMES.length]}${h ? `-${h}` : ''}`,
        ),
      ],
    };
  });

/** The drawing on Servers. */
export const DRAWN: Scene = page(
  FLEET,
  ['web-1', 'web-2', 'db-1', 'queue-1', 'build-1'],
  [
    lane('web', 'nginx', 443, { kind: 'web', nodes: ['web-1', 'web-2'], reached: true }),
    lane('fix', 'redis.service', 6379, {
      kind: 'redis',
      why: 'redis_open',
      nodes: ['web-2'],
      reached: true,
    }),
    lane('fix', '', 22, { kind: 'ssh', why: 'ssh_password', nodes: ['web-1'], reached: true }),
    lane('closed', 'postgresql.service', 5432, {
      kind: 'postgres',
      why: 'private',
      nodes: ['db-1'],
    }),
    lane('closed', 'docker.service', 2375, { kind: 'docker', why: 'shut', nodes: ['build-1'] }),
    lane('closed', 'Prometheus', 9090, { why: 'local', nodes: ['web-1'] }),
  ],
  [
    finding('redis_open', 'fix', {
      by: 'service',
      name: 'redis.service',
      node: 'web-2',
      port: 6379,
      grade: 'reached',
    }),
    finding('ssh_password', 'fix', {
      os: 'ubuntu',
      node: 'web-1',
      port: 22,
      some: false,
      grade: 'reached',
      include: true,
    }),
    login('web-1'),
    finding('container_privileged', 'fix', { node: 'web-2', name: 'backup', runtime: 'docker' }),
    finding('container_docker_socket', 'fix', {
      node: 'build-1',
      name: 'ci-runner',
      runtime: 'docker',
    }),
    finding('reboot_pending', 'fix', { os: 'ubuntu', node: 'web-2', reason: 'kernel' }),
  ],
  {
    tries: tries('web-1'),
    visits: {
      'nginx|443|web': { public: 312, private: 0 },
      'redis.service|6379|fix': { public: 1, private: 0 },
      '|22|fix': { public: 5, private: 0 },
    },
    runs: runsOn(
      'servers',
      homes(
        [
          ['web-1', 9],
          ['web-2', 14],
          ['db-1', 4],
          ['queue-1', 7],
          ['build-1', 11],
        ],
        {
          'web-2': [
            { name: 'backup', powers: ['privileged'], image: 'backup:2.4', service: 'backup' },
          ],
          'build-1': [
            { name: 'ci-runner', powers: ['socket'], image: 'runner:7', service: 'ci-runner' },
          ],
        },
      ),
      [
        ['backup', 'coupons-4'],
        ['backup', 'gateway-3'],
        ['mailer', 'cart'],
        ['mailer', 'checkout'],
      ],
    ),
  },
);

/** The drawing on Kubernetes. */
export const DRAWN_KUBE: Scene = page(
  KUBE,
  ['control-plane', 'worker-1', 'worker-2', 'worker-3', 'worker-4'],
  [
    lane('web', 'shop-web', 443, {
      kind: 'web',
      namespace: 'shop',
      type: 'LoadBalancer',
      to: [{ kind: 'Deployment', name: 'shop-web' }],
    }),
    lane('fix', 'postgres', 5432, {
      kind: 'postgres',
      why: 'service_db_public',
      namespace: 'shop',
      type: 'NodePort',
      nodePort: 30432,
      reached: true,
    }),
    lane('closed', '', 6443, { kind: 'kube-api', why: 'private', nodes: ['control-plane'] }),
    lane('closed', '', 10250, {
      kind: 'kubelet',
      why: 'private',
      nodes: ['control-plane', 'worker-1', 'worker-2', 'worker-3', 'worker-4'],
    }),
    lane('closed', '', 2379, { kind: 'etcd', why: 'private', nodes: ['control-plane'] }),
    lane('fix', 'grafana', 30090, {
      kind: 'admin:grafana',
      why: 'admin_page_open',
      namespace: 'monitoring',
      type: 'NodePort',
      nodePort: 30090,
    }),
  ],
  [
    finding('service_db_public', 'fix', {
      db: 'postgres',
      name: 'postgres',
      port: 5432,
      type: 'NodePort',
      public: '',
      nodePort: 30432,
      namespace: 'shop',
    }),
    finding('admin_page_open', 'fix', {
      app: 'admin:grafana',
      name: 'grafana',
      port: 30090,
      type: 'NodePort',
      nodePort: 30090,
      namespace: 'monitoring',
      grade: 'open',
    }),
    login('worker-1'),
    finding('container_privileged', 'fix', {
      kind: 'Deployment',
      name: 'log-shipper',
      namespace: 'ops',
      containers: ['log-shipper'],
    }),
    finding('container_host_disk', 'fix', {
      kind: 'Deployment',
      name: 'ci-runner',
      namespace: 'ci',
      containers: ['ci-runner'],
      folders: ['/etc'],
    }),
    finding('reboot_pending', 'fix', { os: 'ubuntu', node: 'worker-2', reason: 'kernel' }),
  ],
  {
    tries: tries('worker-1'),
    visits: {
      'shop-web|443|web': { public: 312, private: 0 },
      'postgres|5432|fix': { public: 1, private: 0 },
    },
    runs: runsOn(
      'kubernetes',
      homes(
        [
          ['control-plane', 9],
          ['worker-1', 17],
          ['worker-2', 19],
          ['worker-3', 14],
          ['worker-4', 11],
        ],
        {
          'worker-2': [
            { name: 'log-shipper', namespace: 'ops', kind: 'Deployment', powers: ['privileged'] },
          ],
          'worker-4': [
            { name: 'ci-runner', namespace: 'ci', kind: 'Deployment', powers: ['disk'] },
          ],
        },
      ),
      [
        ['log-shipper', 'metrics-3'],
        ['log-shipper', 'orders-1'],
      ],
    ),
  },
);

const LONG = 'db-primary-eu-central-1a.internal.example-company.com';
/** One small server with the kinds of ports the first drawing lacked, as its owner sees them. */
export const OTHER_DOORS: Scene = page(
  FLEET,
  ['web-1', 'db-1'],
  [
    lane('web', 'nginx', 443, { kind: 'web', nodes: ['web-1'], reached: true }),
    lane('new', 'app', 3000, { why: 'port_new', nodes: ['web-1'] }),
    lane('open', 'ghost-local', 2368, { nodes: ['web-1'], reached: true }),
    lane('web', 'nginx', 80, { kind: 'web', nodes: ['web-1'], reached: true }),
    lane('key', '', 28475, { kind: 'ssh', nodes: ['web-1'], reached: true }),
  ],
  [
    finding(
      'port_new',
      'odd',
      {
        by: 'container',
        name: 'app',
        node: 'web-1',
        port: 3000,
        grade: 'open',
        since: '2027-01-05T09:22:00.000Z',
        inside: 3000,
      },
      '2027-01-05T09:22:00.000Z',
    ),
    login('web-1'),
  ],
  {
    tries: tries('web-1'),
    visits: {
      'nginx|443|web': { public: 78, private: 0 },
      'nginx|80|web': { public: 2, private: 0 },
      'ghost-local|2368|open': { public: 6, private: 0 },
    },
  },
  { port_new: [{ why: 'old-agent', nodes: ['db-1'] }] },
);

/** Long names, 13 ports, two websites, a port nobody knows, 40 containers, an agent too old. */
export const CROWDED: Scene = page(
  FLEET,
  [LONG, 'web-1', 'old-1'],
  [
    lane('web', 'nginx', 443, { kind: 'web', nodes: ['web-1'], reached: true }),
    lane('web', 'nginx', 80, { kind: 'web', nodes: ['web-1'], reached: true }),
    lane('fix', 'customer-facing-production-services-redis-1', 6379, {
      kind: 'redis',
      why: 'redis_open',
      nodes: [LONG],
    }),
    lane('new', 'relaxed_noyce-customer-facing-production-preview', 8443, {
      why: 'port_new',
      nodes: ['web-1'],
    }),
    lane('open', 'ghost-local-customer-facing-blog', 2368, { nodes: ['web-1'], reached: true }),
    lane('open', 'node-app.service', 9091, { nodes: [LONG] }),
    lane('login', '', 22, { kind: 'ssh', nodes: ['web-1'], reached: true }),
    lane('key', '', 28475, { kind: 'ssh', nodes: [LONG] }),
    lane('closed', 'postgresql@16-main.service', 5432, {
      kind: 'postgres',
      why: 'private',
      nodes: [LONG],
    }),
    lane('closed', 'docker.service', 2375, { kind: 'docker', why: 'local', nodes: ['web-1'] }),
    lane('closed', 'Prometheus', 9090, { why: 'local', nodes: ['web-1'] }),
    lane('closed', 'mysql.service', 3306, { kind: 'mysql', why: 'shut', nodes: [LONG] }),
    lane('closed', 'rabbitmq', 15672, { kind: 'rabbitmq', why: 'limited', nodes: [LONG] }),
  ],
  [
    finding('redis_open', 'fix', {
      by: 'container',
      name: 'customer-facing-production-services-redis-1',
      node: LONG,
      port: 6379,
      grade: 'open',
    }),
    finding('port_new', 'odd', {
      by: 'container',
      name: 'relaxed_noyce-customer-facing-production-preview',
      node: 'web-1',
      port: 8443,
      grade: 'open',
      since: '2027-01-05T09:22:00.000Z',
      inside: 443,
    }),
    finding('login_guessing', 'fix', {
      n: 4813,
      os: 'ubuntu',
      node: 'web-1',
      some: false,
      include: true,
    }),
    login('web-1'),
    finding('ssh_key_new', 'odd', {
      file: 'authorized_keys',
      line: 3,
      node: LONG,
      type: 'ED25519',
      user: 'customer-deployments',
      print: 'SHA256:nnnEEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g',
      since: '2027-01-05T09:22:00.000Z',
    }),
    finding('container_privileged', 'fix', {
      node: LONG,
      name: 'customer-facing-production-services-worker-1',
      runtime: 'docker',
    }),
    finding('container_root', 'fix', {
      n: 2,
      node: 'web-1',
      project: 'shop',
      workloads: [{ name: 'checkout-1' }, { name: 'search-1' }],
    }),
  ],
  {
    tries: { ...tries('web-1'), sure: false },
    visits: {
      'nginx|443|web': { public: 71, private: 3 },
      'nginx|80|web': { public: 6, private: 0 },
      'ghost-local-customer-facing-blog|2368|open': { public: 9, private: 0 },
      '|22|login': { public: 4, private: 0 },
    },
    runs: runsOn('servers', [
      {
        node: LONG,
        runs: [
          { name: 'customer-facing-production-services-worker-1', powers: ['privileged'] },
          ...NAMES.slice(0, 27),
        ],
      },
      {
        node: 'web-1',
        runs: [
          { name: 'checkout-1', powers: ['root'] },
          { name: 'search-1', powers: ['root'] },
          ...NAMES.slice(27, 37),
        ],
      },
      { node: 'old-1', blind: 'old-agent', runs: ['legacy-shop', 'legacy-db'] },
    ]),
  },
  Object.fromEntries(
    FLEET.answer.checks.map((c) => [c.code, [{ why: 'old-agent', nodes: ['old-1'] }]]),
  ),
);
CROWDED.answer.checks = CROWDED.answer.checks.map((c) =>
  CROWDED.answer.findings.some((f) => f.code === c.code) ? { ...c, state: 'found' } : c,
);
(CROWDED.answer.machines as Any[])[2] = { node: 'old-1', blind: 'old-agent' };

/** 200 ports, 100,000 tries, and 300 nodes with 5,000 pods. */
export const HUGE: Scene = page(
  KUBE,
  Array.from(
    { length: 300 },
    (_, i) => `ip-10-0-${i >> 4}-${i % 16}.eu-central-1.compute.internal`,
  ),
  Array.from({ length: 200 }, (_, i) =>
    lane(i % 9 ? 'closed' : 'open', `service-${i}`, 3000 + i, {
      nodes: [`ip-10-0-0-${i % 16}.eu-central-1.compute.internal`],
      ...(i % 9 ? { why: 'private' } : {}),
    }),
  ),
  [
    finding('container_privileged', 'fix', {
      kind: 'DaemonSet',
      name: 'log-shipper',
      namespace: 'ops',
      containers: ['log-shipper'],
    }),
  ],
  {
    tries: { ...tries('worker-1'), hours: HOURS.map((n) => n * 21), total: 101_073 },
    visits: Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [
        `service-${i}|${3000 + i}|${i % 9 ? 'closed' : 'open'}`,
        { public: i * 40, private: i },
      ]),
    ),
    runs: runsOn(
      'kubernetes',
      Array.from({ length: 300 }, (_, i) => ({
        node: `ip-10-0-${i >> 4}-${i % 16}.eu-central-1.compute.internal`,
        runs: [
          ...(i % 30
            ? []
            : [
                {
                  name: 'log-shipper',
                  namespace: 'ops',
                  kind: 'DaemonSet',
                  powers: ['privileged' as const],
                },
              ]),
          ...Array.from({ length: 16 + (i % 2) }, (_, j) => `${NAMES[j]}-${i}`),
        ],
      })),
    ),
  },
);
