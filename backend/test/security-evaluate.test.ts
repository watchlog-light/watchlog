// SPDX-License-Identifier: AGPL-3.0-only
// The Security checks as a pure function (SPEC §4.20): for each check one look that must find it
// and an ordinary one that must stay quiet; what couldn't be looked at is never fine; what is
// new is learned first.
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '@watchlog/cause-words';
import {
  checksOf,
  rowsOf,
  sayLine,
  sayPhrase,
  templateOf,
  type SecurityCode,
} from '@watchlog/security-words';
import {
  judge,
  type Look,
  type Machine,
  type StoredReport,
} from '../src/modules/security/evaluate.js';
import { lanesOf } from '../src/modules/security/lanes.js';
import { readLists } from '../src/modules/security/lists/files.js';
import {
  aMinuteLater,
  ago,
  cluster1,
  DAY,
  kube,
  machine,
  NOW,
  servers,
  web1,
} from './security-looks.js';

/** A row's sentence, as the page says it. */
const dates = { at: (iso: string) => iso, date: (iso: string) => iso };
const render = (key: string, values: Record<string, unknown>) =>
  renderTemplate(templateOf(key)!, values as Record<string, string | number>);

const found = (look: Look) => [...new Set(judge(look).findings.map((f) => f.code))].sort();
/**
 * The codes a look finds, without "New open ports" (every port here is new to an empty memory):
 * the same on this round of the worker and on the next ones.
 */
const codes = (look: Look) => {
  const now = found(look);
  const next = aMinuteLater(look);
  expect(found(next), 'a minute later').toEqual(now);
  expect(found(aMinuteLater(next)), 'two minutes later').toEqual(now);
  return now.filter((c) => c !== 'port_new');
};
const facts = (look: Look, code: string) =>
  judge(look).findings.find((f) => f.code === code)?.facts;

const service = (name: string) => ({ kind: 'service', name });
const port = (p: number, kind: string, more: object = {}) => ({
  port: p,
  bound: 'all',
  kind,
  by: service(`${kind}.service`),
  ...more,
});
const withPort = (p: object) => ({ ports: [...web1.ports!, p] as StoredReport['ports'] });

describe('open ports, on servers', () => {
  const table: [SecurityCode, string, Partial<StoredReport>, string, Partial<StoredReport>][] = [
    [
      'docker_api_open',
      'no certificate asked',
      withPort(port(2375, 'docker', { login: 'none' })),
      'it asks for a certificate',
      withPort(port(2376, 'docker', { login: 'asks' })),
    ],
    [
      'redis_open',
      'no password',
      withPort(port(6379, 'redis', { login: 'none' })),
      'it asks',
      withPort(port(6379, 'redis', { login: 'asks' })),
    ],
    [
      'postgres_open',
      'open',
      withPort(port(5432, 'postgres')),
      'on the server itself only',
      withPort(port(5432, 'postgres', { bound: 'local' })),
    ],
    [
      'mysql_open',
      'open',
      withPort(port(3306, 'mysql')),
      'on a private network',
      withPort(port(3306, 'mysql', { bound: 'private' })),
    ],
    [
      'mongodb_open',
      'no login',
      withPort(port(27017, 'mongodb', { login: 'none' })),
      'it asks',
      withPort(port(27017, 'mongodb', { login: 'asks' })),
    ],
    [
      'kafka_es_open',
      'no login',
      withPort(port(9200, 'elasticsearch', { login: 'none' })),
      'closed by the firewall',
      withPort(port(9200, 'elasticsearch', { login: 'none', shut: true })),
    ],
    [
      'admin_page_open',
      'open',
      withPort(port(9000, 'admin:portainer')),
      'local',
      withPort(port(9000, 'admin:portainer', { bound: 'local' })),
    ],
    ['ssh_password', 'yes', { ssh: { ...web1.ssh!, password: 'yes' } }, 'keys only', {}],
    [
      'ssh_root',
      'yes',
      { ssh: { ...web1.ssh!, root: 'yes' } },
      'root with a key',
      { ssh: { ...web1.ssh!, root: 'keys' } },
    ],
    [
      'firewall_off',
      'off, with a port of its own open',
      { ...withPort(port(8000, '')), firewall: { on: false, tool: 'ufw' } },
      'off, with only SSH and a website',
      { ...withPort(port(443, 'web')), firewall: { on: false, tool: 'ufw' } },
    ],
  ];
  it.each(table)('%s: %s; quiet: %s', (code, _found, bad, _quiet, good) => {
    expect(codes(servers(bad))).toEqual([code]);
    expect(codes(servers(good))).toEqual([]);
  });

  it('says how far a port reaches, and never more', () => {
    const redis = withPort(port(6379, 'redis', { login: 'none' }));
    expect(facts(servers(redis), 'redis_open')).toMatchObject({ grade: 'open' });
    expect(facts(servers(redis, {}, { visited: new Set([6379]) }), 'redis_open')).toMatchObject({
      grade: 'reached',
    });
    // No public address, and nobody from outside was ever there: not a finding.
    expect(codes(servers({ ...redis, public: '' }))).toEqual([]);
    // Behind a provider's address: somebody did come in by one of its ports.
    expect(
      facts(servers({ ...redis, public: '' }, {}, { visited: new Set([22]) }), 'redis_open'),
    ).toMatchObject({ grade: 'open' });
    // Only an IPv6 address: what listens on IPv4 alone isn't behind it.
    expect(codes(servers({ ...redis, public: 'card6' }))).toEqual([]);
    expect(
      codes(
        servers({ ...withPort(port(6379, 'redis', { login: 'none', v6: true })), public: 'card6' }),
      ),
    ).toEqual(['redis_open']);
    // Not asked yet: nothing is claimed.
    expect(codes(servers(withPort(port(6379, 'redis'))))).toEqual([]);
  });

  it('SSH that strangers cannot reach may use passwords', () => {
    const ports = [{ port: 22, bound: 'private', kind: 'ssh' }];
    expect(codes(servers({ ports, ssh: { ...web1.ssh!, password: 'yes', root: 'yes' } }))).toEqual(
      [],
    );
  });

  it('the firewall step keeps SSH and the website and names what it closes', () => {
    const look = servers({
      ports: [
        ...web1.ports!,
        port(443, 'web'),
        port(8080, 'web'),
        port(5432, 'postgres'),
        port(9000, '', { by: { kind: 'container', name: 'app' } }),
      ],
      firewall: { on: false, tool: 'ufw' },
    });
    expect(facts(look, 'firewall_off')).toEqual({
      node: 'web-1',
      os: 'ubuntu',
      tool: 'ufw',
      keep: [22, 443, 8080],
      closes: [5432],
      docker: true,
    });
  });
});

describe('open ports, on Kubernetes', () => {
  it('what only its usual port tells is said as a guess, until the program answers', () => {
    const says = (look: Look) => {
      const [row] = rowsOf(judge(look).findings, { side: 'kubernetes', machines: 1 });
      return `${sayPhrase(row!.title, render, dates)}: ${sayLine(row!.line, render, dates)}`;
    };
    const mysql = { port: 3306, bound: 'all', kind: 'mysql', usual: true };
    expect(says(kube({}, {}, { ports: [mysql] }))).toBe(
      'MySQL faces the internet: On node-1. It is open to every network the firewall lets in. We know it only by its usual port.',
    );
    expect(facts(kube({}, {}, { ports: [mysql] }), 'mysql_open')).toMatchObject({ usual: true });
    const postgres = { port: 5432, bound: 'all', kind: 'postgres', login: 'other' };
    expect(says(kube({}, {}, { ports: [postgres] }))).toBe(
      'PostgreSQL faces the internet: On node-1. It is open to every network the firewall lets in.',
    );
    const own = door({ name: 'ledger', port: 3306, kind: 'mysql', type: 'NodePort', public: '' });
    expect(says(kube({ doors: [{ ...own, nodePort: 30306, usual: true }] }))).toBe(
      'A Kubernetes service puts a database online: ledger in the namespace shop. Port 30306 is open on every node. We know it only by its usual port.',
    );
  });
  const door = (over: object) => ({
    namespace: 'shop',
    name: 'redis',
    type: 'LoadBalancer',
    port: 6379,
    kind: 'redis',
    public: 'yes',
    to: [{ kind: 'StatefulSet', name: 'redis' }],
    ...over,
  });
  it('a database behind a public service; quiet: inside, limited or a website', () => {
    expect(codes(kube({ doors: [door({})] }))).toEqual(['service_db_public']);
    expect(codes(kube({ doors: [door({ public: 'no' })] }))).toEqual([]);
    expect(codes(kube({ doors: [door({ limited: true })] }))).toEqual([]);
    expect(codes(kube({ doors: [door({ kind: 'web', port: 443 })] }))).toEqual([]);
    // A port of the nodes counts when a node has a public address.
    const node = door({ type: 'NodePort', public: '', nodePort: 30379 });
    expect(codes(kube({ doors: [node] }))).toEqual(['service_db_public']);
    expect(codes(kube({ doors: [node] }, {}, { public: '' }))).toEqual([]);
  });
  it('Redis without a password is known by its Application, else it says it could not look', () => {
    const app = (noLogin: boolean) => ({
      applications: [{ namespace: 'shop', workload: 'redis', type: 'redis', noLogin }],
    });
    expect(codes(kube({ doors: [door({})] }, app(true)))).toEqual([
      'redis_open',
      'service_db_public',
    ]);
    expect(judge(kube({ doors: [door({})] }, app(false))).checks.redis_open).toEqual({
      state: 'fine',
    });
    expect(judge(kube({ doors: [door({})] })).checks.redis_open).toEqual({
      state: 'blind',
      blind: [{ why: 'no-collector', nodes: [] }],
    });
  });
  it('an admin page through an Ingress; quiet: behind a login', () => {
    const page = door({
      name: 'kibana',
      type: 'Ingress',
      port: 5601,
      kind: 'admin:kibana',
      public: '',
    });
    expect(codes(kube({ doors: [page] }))).toEqual(['admin_page_open']);
    expect(codes(kube({ doors: [{ ...page, guarded: true }] }))).toEqual([]);
  });
  it('a kubelet that answers strangers; quiet: one that asks', () => {
    expect(codes(kube({}, {}, { kubelet: { readOnlyPort: false, anonymous: true } }))).toEqual([
      'kube_api_open',
    ]);
    expect(codes(kube({}, {}, { kubelet: { readOnlyPort: true, anonymous: false } }))).toEqual([
      'kube_api_open',
    ]);
    expect(codes(kube({}))).toEqual([]);
  });
});

describe('new ports, images and admins', () => {
  const app = port(8080, 'web', { by: { kind: 'container', name: 'shop' } });
  const news = (look: Look) =>
    judge(look)
      .findings.filter((f) => f.level === 'odd')
      .map((f) => `${f.code} ${f.key}`);
  const seen = (key: string, days: number, known = false) =>
    new Map([[key, { firstSeen: ago(days), known }]]);
  const ssh: [string, { firstSeen: Date; known: boolean }] = [
    'port web-1 ssh.service:22',
    { firstSeen: ago(30), known: true },
  ];

  it('learns for 7 days, then says what is new, then knows it', () => {
    const look = (over: Partial<Look>) => servers(withPort(app), over);
    const learning = judge(look({ startedAt: ago(3) }));
    expect(learning.findings).toEqual([]);
    expect(learning.checks.port_new).toEqual({
      state: 'learning',
      until: new Date(ago(3).getTime() + 7 * DAY).toISOString(),
    });
    expect(learning.seen).toContainEqual({ kind: 'port', key: 'web-1 shop:8080', known: true });
    expect(news(look({ seen: new Map([ssh]) }))).toEqual(['port_new web-1 shop:8080']);
    expect(news(look({ seen: new Map([ssh, ...seen('port web-1 shop:8080', 6)]) }))).toEqual([
      'port_new web-1 shop:8080',
    ]);
    expect(news(look({ seen: new Map([ssh, ...seen('port web-1 shop:8080', 8)]) }))).toEqual([]);
    expect(news(look({ seen: new Map([ssh, ...seen('port web-1 shop:8080', 1, true)]) }))).toEqual(
      [],
    );
    // A deploy of that container explains it.
    expect(
      news(look({ seen: new Map([ssh]), deployed: new Set(['Container/web-1/shop']) })),
    ).toEqual([]);
  });
  it('knows a port by the name its service had before the agent was updated', () => {
    const smtp = port(25, 'smtp', {
      by: { kind: 'service', name: 'postfix.service', as: 'master' },
    });
    const look = (over: Partial<Look>) => servers(withPort(smtp), over);
    const old = seen('port web-1 master:25', 30, true);
    expect(news(look({ seen: new Map([ssh]) }))).toEqual(['port_new web-1 postfix.service:25']);
    expect(news(look({ seen: new Map([ssh, ...old]) }))).toEqual([]);
    expect(judge(look({ seen: new Map([ssh, ...old]) })).seen).toContainEqual({
      kind: 'port',
      key: 'web-1 postfix.service:25',
      known: true,
    });
    // One that was new under that name still is.
    expect(news(look({ seen: new Map([ssh, ...seen('port web-1 master:25', 2)]) }))).toEqual([
      'port_new web-1 postfix.service:25',
    ]);
  });
  it('with a learning time of 0, what the first minutes show is still where it starts', () => {
    const at = (minutes: number, seenBefore = new Map([ssh])) =>
      servers(withPort(app), {
        learningDays: 0,
        startedAt: new Date(NOW.getTime() - minutes * 60_000),
        seen: seenBefore,
      });
    expect(news(at(0))).toEqual([]);
    expect(news(at(9))).toEqual([]);
    expect(news(at(11))).toEqual(['port_new web-1 shop:8080']);
    // Seen in those minutes, it was learned.
    expect(judge(at(0)).seen).toContainEqual({ kind: 'port', key: 'web-1 shop:8080', known: true });
  });
  it('a server that joins learns by itself', () => {
    const look = servers(withPort(app));
    look.machines[0]!.firstAt = ago(2);
    expect(judge(look).findings).toEqual([]);
  });
  it('an image from a new place; quiet: one the organisation uses, and official ones', () => {
    const containers = (image: string) => ({ containers: [{ name: 'job', image }] });
    const known = { seen: new Map([ssh]) };
    expect(codes(servers(containers('ghcr.io/somebody/tool:1'), known))).toEqual([
      'image_unknown_source',
    ]);
    expect(
      codes(
        servers(containers('ghcr.io/somebody/tool:1'), {
          ...known,
          knownPlaces: new Set(['ghcr.io/somebody']),
        }),
      ),
    ).toEqual([]);
    expect(codes(servers(containers('nginx:1.29'), known))).toEqual([]);
    const w = (image: string) => ({
      workloads: [{ namespace: 'shop', kind: 'Deployment', name: 'x', images: [image] }],
    });
    expect(codes(kube({}, w('ghcr.io/somebody/tool:1')))).toEqual(['image_unknown_source']);
    expect(codes(kube({}, w('registry.k8s.io/pause:3.10')))).toEqual([]);
  });
  it('a new cluster admin; quiet: one known, and Kubernetes’ own', () => {
    const admins = (name: string, kind = 'User') => ({
      admins: [
        ...cluster1.admins!,
        { binding: 'x', createdAt: '2026-12-28T09:12:00Z', subjects: [{ kind, name }] },
      ],
    });
    expect(codes(kube(admins('eve')))).toEqual(['cluster_admin_new']);
    expect(codes(kube(admins('eve'), { seen: seen('admin  User /eve', 30, true) }))).toEqual([]);
    expect(codes(kube({}))).toEqual([]);
    // One hidden among the system's own accounts is new all the same.
    expect(
      news(
        kube({
          admins: [
            {
              binding: 'y',
              createdAt: '2026-12-28T09:12:00Z',
              subjects: [{ kind: 'ServiceAccount', namespace: 'kube-system', name: 'default' }],
            },
          ],
        }),
      ),
    ).toContain('cluster_admin_new  ServiceAccount kube-system/default');
    // Everybody an admin isn't "new": it is an open door, on the first day too.
    const anyone = kube(admins('system:anonymous'), { startedAt: ago(1) });
    expect(judge(anyone).findings).toMatchObject([
      { code: 'cluster_admin_new', level: 'fix', facts: { anyone: 'none' } },
    ]);
    expect(facts(kube(admins('system:authenticated', 'Group')), 'cluster_admin_new')).toMatchObject(
      { anyone: 'login' },
    );
  });
});

describe('containers', () => {
  const c = (over: object) => ({ containers: [{ name: 'app', image: 'nginx', ...over }] });
  const w = (over: object) => ({
    workloads: [{ namespace: 'shop', kind: 'Deployment', name: 'app', ...over }],
  });
  const table: [SecurityCode, object, object][] = [
    ['container_privileged', { privileged: true }, { privileged: ['app'] }],
    ['container_docker_socket', { socket: 'docker' }, { socket: 'containerd' }],
    ['container_host_disk', { writes: ['/etc'] }, { writes: ['/etc'] }],
    ['pod_host_network', { hostNetwork: true }, { hostNetwork: true }],
  ];
  it.each(table)(
    '%s on both sides; quiet: an ordinary one, WatchLog’s agent, the system’s own',
    (code, server, cluster) => {
      expect(codes(servers(c(server)))).toEqual([code]);
      expect(codes(servers(c({})))).toEqual([]);
      expect(codes(servers(c({ ...server, name: 'watchlog-agent' })))).toEqual([]);
      expect(
        codes(servers(c({ ...server, image: 'gcr.io/cadvisor/cadvisor:v0.52' }))).filter(
          (x) => x === code,
        ),
      ).toEqual([]);
      expect(codes(kube(w(cluster)))).toEqual([code]);
      expect(codes(kube({}))).toEqual([]);
      expect(codes(kube(w({ ...cluster, namespace: 'kube-system' })))).toEqual([]);
      expect(
        codes(
          kube(w({ ...cluster, namespace: 'watchlog', kind: 'DaemonSet', name: 'watchlog-agent' })),
        ),
      ).toEqual([]);
    },
  );
  it('containers that run as root are one finding for a project or a namespace', () => {
    const all = ['web', 'api', 'worker'].map((name) => ({
      name,
      project: 'shop',
      image: 'nginx',
      root: true,
    }));
    const roots = (look: Look) => judge(look).findings.filter((x) => x.code !== 'port_new');
    const f = roots(servers({ containers: [...all, { name: 'db', image: 'postgres' }] }));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      code: 'container_root',
      key: 'web-1/shop',
      facts: { project: 'shop', n: 3 },
    });
    const root = (namespace: string, workload: string) => ({
      namespace,
      kind: 'Deployment',
      workload,
      container: 'c',
    });
    const k = roots(
      kube({}, {}, { roots: [root('shop', 'a'), root('shop', 'b'), root('kube-system', 'c')] }),
    );
    expect(k).toMatchObject([
      { code: 'container_root', key: 'shop', facts: { namespace: 'shop', n: 2 } },
    ]);
  });
});

describe('updates', () => {
  const hole = (over: object = {}) => ({
    holes: [
      {
        package: 'openssl',
        names: ['libssl3t64'],
        installed: '3.0.13-0ubuntu3.4',
        fixed: '3.0.13-0ubuntu3.9',
        cves: ['CVE-2026-1111'],
        ...over,
      },
    ],
  });
  it.each([
    ['servers', servers],
    ['kubernetes', (r: Partial<StoredReport>) => kube({}, {}, r)],
  ] as const)('on %s', (_side, look) => {
    expect(codes(look(hole()))).toEqual(['package_exploited']);
    expect(codes(look(hole({ package: 'linux', kernel: true })))).toEqual(['kernel_exploited']);
    expect(codes(look({ os: { ...web1.os!, restart: 'kernel' } }))).toEqual(['reboot_pending']);
    expect(codes(look({ os: { ...web1.os!, version: '20.04', name: 'Ubuntu 20.04' } }))).toEqual([
      'os_end_of_life',
    ]);
    expect(codes(look({}))).toEqual([]);
  });
  it('knows a fix that comes only with Ubuntu Pro', () => {
    expect(facts(servers(hole()), 'package_exploited')).toMatchObject({
      pro: true,
      names: ['libssl3t64'],
    });
    expect(
      facts(servers({ ...hole(), os: { ...web1.os!, extended: true } }), 'package_exploited'),
    ).toMatchObject({ pro: false });
  });
  it('longer updates that are on are not an end', () => {
    const os = (id: string, version: string, extended?: boolean) => ({
      os: { id, version, name: `${id} ${version}`, kernel: 'x', ...(extended ? { extended } : {}) },
    });
    expect(codes(servers(os('ubuntu', '20.04', true)))).toEqual([]);
    expect(codes(servers(os('debian', '12')))).toEqual([]);
    expect(facts(servers(os('debian', '10')), 'os_end_of_life')).toMatchObject({
      ended: '2024-06-30',
      paid: true,
    });
    expect(facts(servers(os('rhel', '7.9')), 'os_end_of_life')).toMatchObject({
      ended: '2024-06-30',
      paid: true,
    });
    expect(judge(servers(os('alpine', '3.22'))).checks.os_end_of_life).toEqual({
      state: 'blind',
      blind: [{ why: 'no-dates', nodes: ['web-1'] }],
    });
  });
  it.each([
    ['debian', '10', 'Debian GNU/Linux 10 (buster)', '2024-06-30'],
    ['ubuntu', '20.04', 'Ubuntu 20.04.6 LTS', '2025-05-31'],
    ['centos', '7', 'CentOS Linux 7 (Core)', '2024-06-30'],
    ['centos', '8', 'CentOS Stream 8', '2024-05-31'],
    ['debian', '13', 'Debian GNU/Linux 13 (trixie)', null],
    ['ubuntu', '24.04', 'Ubuntu 24.04.5 LTS', null],
    ['rocky', '9.9', 'Rocky Linux 9.9 (Blue Onyx)', null],
  ])('the dates we ship say of %s %s what is so', (id, version, name, ended) => {
    const real = servers({ os: { id, version, name, kernel: 'x' } }, { lists: readLists()! });
    const found = judge(real).findings.find((f) => f.code === 'os_end_of_life');
    expect(found?.facts.ended ?? null).toBe(ended);
  });
});

describe('what could not be looked at', () => {
  it('is never fine: a silent, an old or a turned-off agent makes every check of a server blind', () => {
    for (const [m, why] of [
      [{ blind: 'silent', report: null }, 'silent'],
      [{ blind: 'old-agent', report: null }, 'old-agent'],
      [{ report: { v: 1, off: true } }, 'off'],
    ] as [Partial<Machine>, string][]) {
      const { checks, findings } = judge(servers({}, {}, m));
      expect(findings).toEqual([]);
      expect(Object.keys(checks)).toEqual(checksOf('servers'));
      for (const c of Object.values(checks))
        expect(c).toEqual({ state: 'blind', blind: [{ why, nodes: ['web-1'] }] });
    }
  });
  it('and neither is a fleet or a cluster where nobody was there to ask', () => {
    const fleet = judge(servers({}, { machines: [] }));
    expect(Object.keys(fleet.checks)).toEqual(checksOf('servers'));
    for (const c of Object.values(fleet.checks))
      expect(c).toEqual({ state: 'blind', blind: [{ why: 'silent', nodes: [] }] });
    // Its nodes aren't known yet, but the cluster's own agent did look.
    const { checks } = judge(kube({}, { machines: [] }));
    expect(checks.package_exploited).toEqual({
      state: 'blind',
      blind: [{ why: 'waiting', nodes: [] }],
    });
    expect(checks.user_new).toMatchObject({ state: 'blind' });
    expect(checks.pod_host_network).toEqual({ state: 'fine' });
  });
  it('a cluster without its agent’s look says so for what only it can see', () => {
    const { checks } = judge(kube({}, { cluster: null, clusterBlind: 'no-cluster-agent' }));
    for (const code of ['service_db_public', 'container_privileged', 'cluster_admin_new'] as const)
      expect(checks[code]).toEqual({
        state: 'blind',
        blind: [{ why: 'no-cluster-agent', nodes: [] }],
      });
    expect(checks.ssh_password).toEqual({ state: 'fine' });
  });
  it('an older chart has no right to read role bindings', () => {
    const { checks } = judge(
      kube({ looked: { workloads: 'ok', doors: 'ok', admins: 'denied' }, admins: [] }),
    );
    expect(checks.cluster_admin_new).toEqual({
      state: 'blind',
      blind: [{ why: 'denied-admins', nodes: [] }],
    });
  });
  it.each([
    ['ssh', 'denied', 'ssh_password'],
    ['firewall', 'no-systemd', 'firewall_off'],
    ['containers', 'waiting', 'container_privileged'],
    ['kernel', 'live-patch', 'kernel_exploited'],
    ['packages', 'no-list', 'package_exploited'],
  ])('part %s: %s', (part, why, code) => {
    const { checks } = judge(
      servers({ ...withPort(port(8000, '')), looked: { ...web1.looked, [part]: why } }),
    );
    expect(checks[code]).toMatchObject({ state: 'blind', blind: [{ why, nodes: ['web-1'] }] });
  });
  it('nothing there is not "fine" either: a server without Docker', () => {
    const { checks } = judge(
      servers({ looked: { ...web1.looked, containers: 'absent' }, containers: null }),
    );
    expect(checks.container_privileged).toEqual({ state: 'none' });
    expect(checks.redis_open).toEqual({ state: 'none' });
    expect(checks.ssh_password).toEqual({ state: 'fine' });
  });
  it('a finding on one server and a blind one beside it are both said', () => {
    const look = servers({ ssh: { ...web1.ssh!, password: 'yes' } });
    look.machines.push(machine(null, { node: 'web-2', blind: 'silent' }));
    expect(judge(look).checks.ssh_password).toEqual({
      state: 'found',
      blind: [{ why: 'silent', nodes: ['web-2'] }],
    });
  });
});

describe('lanes', () => {
  const lanes = (look: Look) =>
    lanesOf(look, judge(look).findings).map(
      (l) =>
        `${l.kind || l.name}:${l.port} ${l.state}${l.why ? ` ${l.why}` : ''} ${(l.nodes ?? [l.type]).join(',')}`,
    );
  it('servers: findings first, equal ports together, closed ones last', () => {
    const report = {
      ...web1,
      ports: [
        ...web1.ports!,
        port(443, 'web'),
        port(6379, 'redis', { login: 'none' }),
        port(5432, 'postgres', { bound: 'local' }),
        { port: 53, bound: 'local' },
        port(3306, 'mysql', { shut: true }),
      ],
    };
    const look = servers(
      {},
      {
        seen: new Map(
          [22, 443, 6379].flatMap((p) =>
            ['ssh', 'web', 'redis'].map(
              (k) => [`port web-1 ${k}.service:${p}`, { firstSeen: ago(9), known: true }] as const,
            ),
          ),
        ),
      },
    );
    look.machines = [machine(report), machine({ ...web1 }, { node: 'web-2', firstAt: ago(1) })];
    expect(lanes(look)).toEqual([
      'redis:6379 fix redis_open web-1',
      'web:443 web web-1',
      'ssh:22 key web-1,web-2',
      'mysql:3306 closed shut web-1',
      'postgres:5432 closed local web-1',
    ]);
  });
  it('servers: a container that somebody made through a port says nothing of the port now', () => {
    const at = Math.floor(ago(0.01).getTime() / 1000);
    const theirs = {
      name: 'relaxed_noyce',
      image: 'alpine',
      from: { addr: '203.0.113.9', port: 2375 },
      since: at,
    };
    const report = (docker: object) => ({
      ...web1,
      ports: [
        ...web1.ports!,
        { port: 2375, bound: 'all' as const, by: service('dockerd'), ...docker },
      ],
      containers: [theirs],
    });
    const seen = new Map(
      ['port web-1 docker:2375', 'port web-1 dockerd:2375', 'port web-1 ssh.service:22'].map(
        (k) => [k, { firstSeen: ago(9), known: true }] as const,
      ),
    );
    const look = (docker: object) => {
      const l = servers({}, { seen });
      l.machines = [machine(report(docker))];
      return l;
    };
    const open = look({ kind: 'docker', login: 'none' });
    expect(judge(open).findings.filter((f) => f.code === 'docker_api_open')).toHaveLength(2);
    expect(lanes(open)[0]).toBe('docker:2375 fix docker_api_open web-1');
    // Nobody answers there any more, and their container is still there.
    const shut = look({});
    expect(judge(shut).findings.filter((f) => f.code === 'docker_api_open')).toHaveLength(1);
    expect(lanes(shut).find((l) => l.includes('2375'))).not.toContain('fix');
  });
  it('Kubernetes: the doors and the nodes’ own ports', () => {
    const look = kube(
      {
        doors: [
          {
            namespace: 'shop',
            name: 'redis',
            type: 'LoadBalancer',
            port: 6379,
            kind: 'redis',
            public: 'yes',
            to: [],
          },
          {
            namespace: 'ingress',
            name: 'nginx',
            type: 'LoadBalancer',
            port: 443,
            kind: 'web',
            public: 'yes',
            to: [],
          },
        ],
      },
      { startedAt: ago(1) },
    );
    expect(lanes(look)).toEqual([
      'redis:6379 fix service_db_public LoadBalancer',
      'web:443 web LoadBalancer',
      'kubelet:10250 login node-1',
    ]);
  });
});
