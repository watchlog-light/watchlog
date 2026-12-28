// SPDX-License-Identifier: AGPL-3.0-only
// Sample findings for the tests of this package's two readers: the backend (renderTemplate) and
// the dashboard (vue-i18n).
import { CHECKS } from '../index.js';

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
    on('reboot_pending', { node, reason: 'kernel', os: 'ubuntu' }),
    on('os_end_of_life', { node, id: 'ubuntu', name: 'Ubuntu 20.04', ended: '2025-05-31' }),
    on('os_end_of_life', { node, id: 'rhel', name: 'Red Hat 7', ended: '2024-06-30', paid: true }),
  ];
  return all.filter((f) => CHECKS[f.code].sides.includes(side));
}
