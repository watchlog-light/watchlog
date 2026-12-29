// SPDX-License-Identifier: AGPL-3.0-only
// The attacks of the two approved drawings, as an incident remembers them: for the tests of the
// story, the page and the messages. Addresses are documentation ones, names are made up.

const day = '2026-12-09T';
export const STRANGER = '203.0.113.50';
const item = (code, key, level, link, at, facts, more = {}) => ({
  id: `${code} ${key}`,
  code,
  key,
  level,
  link,
  at: `${day}${at}Z`,
  found: `${day}${at.slice(0, 5)}:59.000Z`,
  facts,
  ...more,
});
const t = (at) => `${day}${at}Z`;

/** Docker's open port, a container that isn't yours, a miner, a key and a cron job. */
export function serverAttack() {
  const box = { node: 'web-2', kind: 'container', name: 'relaxed_noyce', image: 'alpine' };
  const by = { path: '/bin/busybox', where: { kind: 'container', name: 'relaxed_noyce' } };
  const program = {
    ...box,
    path: '/tmp/.x',
    since: t('02:44:02.000'),
    by: 'sh',
    root: true,
    hot: true,
    cpu: 97,
    to: [
      {
        addr: '198.51.100.7',
        port: 3333,
        name: 'pool.example',
        what: 'pool',
        open: true,
        at: t('02:44:20.000'),
      },
    ],
  };
  return [
    item('docker_api_open', 'web-2 2375 relaxed_noyce', 'break-in', 'sign', '02:41:46.000', {
      ...box,
      port: 2375,
      used: true,
      addr: STRANGER,
      since: t('02:41:46.000'),
    }),
    item('docker_api_open', 'web-2 2375', 'fix', 'door', '02:41:46.000', {
      node: 'web-2',
      port: 2375,
      grade: 'reached',
    }),
    item(
      'run_from_tmp',
      'web-2 container relaxed_noyce /tmp/.x',
      'break-in',
      'sign',
      '02:44:02.000',
      {
        ...program,
        signs: ['dot', 'pool'],
      },
    ),
    item('mining', 'web-2 container relaxed_noyce /tmp/.x', 'break-in', 'sign', '02:44:02.000', {
      ...program,
      signs: ['pool', 'hot'],
    }),
    item('ssh_key_new', 'web-2 k1', 'odd', 'linked', '02:46:05.000', {
      node: 'web-2',
      user: 'root',
      type: 'ED25519',
      print: 'SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g',
      line: 2,
      file: 'authorized_keys',
      root: true,
      since: t('02:46:05.000'),
      by,
    }),
    item('cron_downloads', 'web-2 j1', 'break-in', 'sign', '02:46:41.000', {
      node: 'web-2',
      name: 'syslogd',
      file: '/etc/cron.d',
      how: 'temp',
      since: t('02:46:41.000'),
      by,
    }),
  ];
}

/** An app that started a shell for them, a miner in a workload of their own, and what came with it. */
export function clusterAttack() {
  const app = {
    node: 'worker-2',
    kind: 'Deployment',
    namespace: 'shop',
    name: 'shop-api',
    pod: 'shop-api-5d9c7b6f4-x2k8p',
    container: 'api',
  };
  const theirs = {
    node: 'worker-2',
    kind: 'Deployment',
    namespace: 'shop',
    name: 'node-helper',
    pod: 'node-helper-7c4d9f8b5-q9w2e',
    container: 'main',
    made: t('02:43:10.000'),
  };
  const miner = {
    ...theirs,
    path: '/tmp/.x',
    since: t('02:44:02.000'),
    hot: true,
    cpu: 97,
    to: [
      {
        addr: '198.51.100.7',
        port: 3333,
        name: 'pool.example',
        what: 'pool',
        open: true,
        at: t('02:44:20.000'),
      },
      { addr: STRANGER, port: 8080, at: t('02:43:40.000') },
    ],
  };
  return [
    item(
      'server_shell',
      'worker-2 Deployment shop/shop-api node',
      'odd',
      'linked',
      '02:41:46.000',
      {
        ...app,
        path: '/bin/busybox',
        by: 'node',
        since: t('02:41:46.000'),
        ended: t('02:58:46.000'),
        at: t('02:41:46.000'),
      },
    ),
    item(
      'reverse_shell',
      `worker-2 Deployment shop/shop-api ${STRANGER}`,
      'break-in',
      'sign',
      '02:41:50.000',
      {
        ...app,
        path: '/bin/busybox',
        since: t('02:41:50.000'),
        at: t('02:41:50.000'),
        tied: { addr: STRANGER, port: 4444 },
      },
    ),
    item(
      'mining',
      'worker-2 Deployment shop/node-helper /tmp/.x',
      'break-in',
      'sign',
      '02:44:02.000',
      {
        ...miner,
        signs: ['pool', 'hot'],
      },
    ),
    item('cluster_admin_new', 'node-helper', 'odd', 'time', '02:46:05.000', {
      binding: 'node-helper',
      createdAt: t('02:46:05.000'),
      subjects: [{ kind: 'ServiceAccount', name: 'node-helper', namespace: 'shop' }],
    }),
    item('cron_downloads', 'shop/node-helper-check runs', 'odd', 'time', '02:46:41.000', {
      namespace: 'shop',
      name: 'node-helper-check',
      how: 'runs',
      since: t('02:46:41.000'),
    }),
  ];
}

/** Somebody guessed a password, and downloaded a program. */
export function guessedLogin() {
  const from = { user: 'test', addr: STRANGER };
  return [
    item('login_after_guessing', `web-1 test ${STRANGER}`, 'break-in', 'sign', '04:12:10.000', {
      node: 'web-1',
      user: 'test',
      addr: STRANGER,
      way: 'password',
      wrong: 212,
      at: t('04:12:10.000'),
    }),
    item('run_from_tmp', 'web-1 login /tmp/kdevtmp', 'break-in', 'sign', '04:14:02.000', {
      node: 'web-1',
      kind: 'login',
      path: '/tmp/kdevtmp',
      since: t('04:14:02.000'),
      from,
      signs: ['login'],
      to: [{ addr: '198.51.100.20', port: 443, open: true, at: t('04:14:03.000') }],
    }),
  ];
}
