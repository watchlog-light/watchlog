// SPDX-License-Identifier: AGPL-3.0-only
// Sample findings for the tests of this package's two readers: the backend (renderTemplate) and
// the dashboard (vue-i18n).
import { CHECKS } from '../index.js';

const PRINT = 'SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g';

const OUT = '198.51.100.9';
/** What programs do and whom they talk to, in every kind of place, as a break-in and as odd. */
function programs(side, node, name, since) {
  const box = { node, kind: 'container', name, project: name };
  const pod = { node, kind: 'Deployment', name, namespace: name, pod: name, container: name };
  const places =
    side === 'servers'
      ? [box, { node, kind: 'service', name: `${name}.service` }, { node, kind: 'login' }]
      : [pod, { node, kind: 'service', name: `${name}.service` }, { node, kind: 'system' }];
  const to = [
    { addr: OUT, port: 4444, open: true, at: since },
    { addr: OUT, port: 3333, what: 'pool', name: 'pool.example', at: since },
    { addr: OUT, port: 9001, what: 'tor', at: since },
  ];
  const both = (code, facts) =>
    places.flatMap((place) =>
      ['break-in', 'odd'].map((level) => ({ code, level, facts: { ...place, since, ...facts } })),
    );
  const its = { path: `/tmp/${name}`, to, signs: ['dot'], by: 'php-fpm8.3', at: since };
  const home = { ...its, path: `/home/***/${name}` };
  const shared = { ...its, path: '/usr/bin/perl', ended: since };
  const files = ['shadow', 'ssh-key', 'cloud', 'kube', 'token', 'x'];
  const egress = { destination: 'files.example', port: 443, since, n: 9, bytes: 734_003_200 };
  return [
    ...['run_from_tmp', 'run_deleted', 'exec_not_in_image', 'tor'].flatMap((c) => both(c, its)),
    ...both('run_deleted', { ...its, gone: true }),
    ...both('run_deleted', { ...home, gone: true }),
    ...both('run_from_tmp', { ...its, signs: ['shell'] }),
    ...both('run_from_tmp', { ...home, before: true, to: [] }),
    ...both('run_memory_only', { ...its, path: '' }),
    ...[
      ['pool', 'hot'],
      ['pool', 'miner'],
      ['miner', 'hot'],
    ].flatMap((signs) => both('mining', { ...its, signs, hot: true })),
    ...both('mining_pool', its),
    ...both('fake_kernel_name', shared),
    ...both('process_hidden', shared),
    ...both('server_shell', { ...its, path: '/usr/bin/dash' }),
    ...both('reverse_shell', { ...shared, tied: { addr: OUT, port: 4444 } }),
    ...both('reverse_shell', { ...its, tied: { addr: OUT, port: 4444, in: true } }),
    ...both('container_shell', its),
    ...both('container_shell', { ...its, used: true, from: { addr: OUT, port: 10250 } }),
    ...both('scan_tool', shared),
    ...files.flatMap((file) => both('secrets_read', { ...its, file })),
    ...['wtmp', 'journal'].flatMap((file) => both('logs_wiped', { ...its, file })),
    ...both('attacking_others', { ...its, port: 22, n: 80 }),
    ...both('cloud_keys', its),
    ...both('container_escape', its),
    ...['raw_ip', 'large_upload', 'database_calls_out'].flatMap((code) => [
      ...both(code, egress),
      // A Compose service is on no one server.
      { code, level: 'odd', facts: { kind: 'container', name, project: name, ...egress } },
    ]),
    {
      code: 'docker_api_open',
      level: 'break-in',
      facts: { ...box, port: 2375, addr: OUT, since, used: true },
    },
  ];
}

/** Findings with every fact a check can have, one of each kind it makes, on a side. */
export function samples(side, name) {
  const node = side === 'servers' ? name : 'node-1';
  const door = { namespace: name, name, type: 'NodePort', port: 6379, nodePort: 30379, public: '' };
  const on = (code, facts) => ({
    code,
    level: CHECKS[code].level,
    facts,
  });
  // A server's port has an owner; of a cluster's node only the port itself is known.
  const port =
    side === 'servers'
      ? { node, port: 6379, inside: 6379, grade: 'open', by: 'container', name }
      : { node, port: 6379, grade: 'open' };
  const service =
    side === 'servers' ? { by: 'service', grade: 'reached', name: `${name}.service` } : {};
  // A database behind a public service: its workload, as the collector knows it.
  const app = { namespace: name, kind: 'StatefulSet', name, port: 6379 };
  const since = '2026-12-28T09:12:00.000Z';
  const thing =
    side === 'servers'
      ? { node, name, project: name }
      : { namespace: name, kind: 'Deployment', name };
  const all = [
    ...['docker_api_open', 'redis_open', 'mysql_open', 'mongodb_open'].flatMap((c) => [
      on(c, port),
      on(c, { ...port, ...service }),
    ]),
    on('postgres_open', port),
    // Only the port's number says what it is.
    on('mysql_open', { ...port, usual: true }),
    on('admin_page_open', { ...port, app: 'admin:kibana', usual: true }),
    on('service_db_public', { ...door, type: 'NodePort', db: 'redis', usual: true }),
    on('postgres_open', { ...port, login: 'none' }),
    on('postgres_open', { ...port, login: 'none', ...service }),
    on('postgres_open', { ...port, ...service }),
    on('kafka_es_open', { ...port, what: 'kafka' }),
    on('kafka_es_open', { ...port, what: 'elasticsearch' }),
    ...(side === 'servers'
      ? []
      : [
          on('redis_open', app),
          on('mongodb_open', app),
          on('postgres_open', { ...app, login: 'none' }),
          on('kafka_es_open', { ...app, what: 'kafka' }),
          on('kafka_es_open', { ...app, what: 'elasticsearch' }),
        ]),
    ...['ssh_password', 'ssh_root'].flatMap((c) =>
      [
        { some: false, include: true, os: 'ubuntu' },
        { some: true, include: true, os: 'rocky' },
        { some: false, include: false, os: 'x' },
      ].map((x) => on(c, { node, port: 22, grade: 'open', ...x })),
    ),
    on('admin_page_open', { ...port, app: 'admin:portainer' }),
    on('admin_page_open', { ...door, app: 'admin:kibana', grade: 'open' }),
    on('kube_api_open', { node, anonymous: true, readOnly: false }),
    ...['LoadBalancer', 'NodePort', 'HostPort', 'ExternalIP', 'Ingress'].map((type) =>
      on('service_db_public', { ...door, type, db: 'redis' }),
    ),
    on('port_new', { ...port, since }),
    on('port_new', { ...door, since }),
    on('firewall_off', {
      node,
      os: 'debian',
      tool: '',
      keep: [22],
      closes: [1, 2, 3, 4, 5, 6],
      docker: true,
    }),
    on('firewall_off', {
      node,
      os: 'rocky',
      tool: 'firewalld',
      keep: [22],
      closes: [5432],
      docker: false,
    }),
    on('firewall_off', { node, os: 'arch', tool: '', keep: [], closes: [], docker: false }),
    ...[
      { some: false, include: true, os: 'ubuntu', none: true },
      { some: true, include: true, os: 'rocky' },
    ].map((x) => on('login_guessing', { node, n: 4813, from: 97, ...x })),
    ...[
      'login_after_guessing',
      'login_new_network',
      'login_root',
      'login_password_unusual',
    ].flatMap((c) =>
      ['key', 'password', 'certificate'].map((way) =>
        on(c, {
          node,
          user: c === 'login_root' ? 'root' : name,
          addr: '203.0.113.9',
          way,
          ...(way === 'key' ? { key: PRINT } : {}),
          wrong: way === 'key' ? 1 : 2140,
          at: since,
        }),
      ),
    ),
    on('ssh_key_new', {
      node,
      user: name,
      type: 'ED25519',
      print: PRINT,
      line: 3,
      file: 'authorized_keys',
      since,
    }),
    on('ssh_key_new', { node, user: name, type: 'RSA', print: PRINT, line: 1, root: true, since }),
    on('user_new', { node, user: name, since }),
    on('user_admin', { node, user: name, group: 'sudo', since }),
    on('user_admin', { node, user: name, group: 'uid0', since }),
    on('user_admin', { node, user: name, group: 'uid0', before: true }),
    ...[
      '/etc/cron.d/x',
      `/etc/cron.d/${name}`,
      '/etc/cron.daily',
      '/etc/crontab',
      'user crontab',
    ].map((file) => on('cron_downloads', { node, name, file, how: 'runs', since })),
    on('cron_downloads', { node, name, file: '/etc/cron.hourly', how: 'temp', before: true }),
    ...(side === 'servers'
      ? []
      : [on('cron_downloads', { namespace: name, name, how: 'saves', since })]),
    ...[undefined, 'runs', 'temp', 'saves'].map((how) =>
      on('service_new', { node, name: `${name}.service`, ...(how ? { how } : {}), since }),
    ),
    on('ld_preload', { node, file: `/usr/lib/${name}.so`, since }),
    on('ld_preload', { node, file: `/usr/lib/${name}.so`, known: true, since }),
    on('ld_preload', { node, file: `/usr/lib/${name}.so`, before: true }),
    on('kernel_module_new', { node, name, since }),
    ...['ubuntu', 'rocky', 'x'].flatMap((os) => [
      on('system_file_replaced', { node, file: '/usr/bin/ps', package: 'procps', os, since }),
      on('system_file_replaced', { node, file: '/usr/bin/ps', package: name, os, before: true }),
    ]),
    on('sshd_config_changed', {
      node,
      moved: ['passwordauthentication', 'permitrootlogin'],
      os: 'debian',
      since,
    }),
    on('sshd_config_changed', { node, moved: [], os: 'rocky', since }),
    on('sudoers_changed', { node, n: 3, free: 1, was: { n: 2, free: 0 }, since }),
    on('sudoers_changed', { node, n: 3, free: 1, since }),
    ...['wtmp', 'auth.log', 'secure', 'journal'].map((file) =>
      on('login_log_emptied', { node, file, at: since }),
    ),
    ...['fail2ban', 'ufw', 'SELinux'].map((x) =>
      on('security_service_stopped', { node, name: x, at: since }),
    ),
    on('dns_changed', { node, servers: ['Cloudflare', '203.0.113.0/24'], since }),
    on('container_privileged', { ...thing, containers: [name] }),
    on('container_docker_socket', { ...thing, runtime: 'docker' }),
    on('container_host_disk', { ...thing, folders: ['/etc'] }),
    on('container_root', {
      ...(side === 'servers' ? { node, project: name } : { namespace: name }),
      n: 2,
      workloads: [
        { kind: 'Deployment', name },
        { kind: 'Pod', name: `${name}2` },
      ],
    }),
    on('cluster_admin_new', {
      binding: name,
      subjects: [{ kind: 'User', name }],
      createdAt: since,
    }),
    on('cluster_admin_new', {
      binding: name,
      namespace: name,
      subjects: [{ kind: 'User', name }],
      createdAt: since,
    }),
    on('cluster_admin_new', {
      binding: name,
      anyone: 'login',
      subjects: [{ kind: 'Group', name }],
      createdAt: since,
    }),
    ...['Deployment', 'DaemonSet', 'CronJob', 'Pod', 'Rollout'].map((kind) =>
      on('image_unknown_source', { ...thing, kind, source: name, since }),
    ),
    on('pod_host_network', thing),
    ...['ubuntu', 'rocky', 'x'].flatMap((os) => [
      on('kernel_exploited', {
        node,
        os,
        package: 'linux',
        names: [],
        installed: '1',
        fixed: '2',
        cves: ['CVE-2026-1'],
        pro: os === 'ubuntu',
      }),
      on('package_exploited', {
        node,
        os,
        package: 'openssl',
        names: ['libssl3'],
        installed: '1',
        fixed: '2',
        cves: ['CVE-2026-1', 'CVE-2026-2'],
        pro: false,
      }),
    ]),
    ...programs(side, node, name, since),
    on('reboot_pending', { node, reason: 'kernel', os: 'ubuntu' }),
    on('os_end_of_life', { node, id: 'ubuntu', name: 'Ubuntu 20.04', ended: '2025-05-31' }),
    on('os_end_of_life', { node, id: 'rhel', name: 'Red Hat 7', ended: '2024-06-30', paid: true }),
  ];
  return all.filter((f) => CHECKS[f.code].sides.includes(side));
}
