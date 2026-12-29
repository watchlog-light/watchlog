// SPDX-License-Identifier: AGPL-3.0-only
// Looks for the tests of the Security checks: a server and a cluster where everything is as it
// should be, past their learning; each test changes what it is about.
import {
  judge,
  type Look,
  type Machine,
  type OpenFinding,
  type StoredClusterReport,
  type StoredReport,
  type StoredTries,
} from '../src/modules/security/evaluate.js';
import type { Lists } from '../src/modules/security/lists/types.js';

export const NOW = new Date('2026-12-28T12:00:00Z');
export const DAY = 86_400_000;
export const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

export const lists = {
  date: '2026-12-23',
  lifetimes: {
    // As the real list has them (backend/assets/security/lifetimes.json).
    ubuntu: {
      '24.04': { eol: '2029-05-31', extended: '2034-04-25' },
      '20.04': { eol: '2025-05-31', extended: '2030-04-23' },
    },
    debian: {
      '12': { eol: '2028-06-30', extended: '2033-06-30' },
      '10': { eol: '2024-06-30', extended: '2029-06-30' },
    },
    rhel: { '7': { eol: '2024-06-30', extended: '2028-06-30' } },
  },
  ubuntu: {
    'ubuntu:24.04': {
      kind: 'deb',
      packages: { openssl: [{ fixed: '3.0.13-0ubuntu3.9', cves: ['CVE-2026-1111'], pro: true }] },
    },
  },
  redhat: {},
  debian: {},
} as unknown as Lists;

export const web1: StoredReport = {
  v: 3,
  kept: 3,
  looked: {
    ports: 'ok',
    visits: 'ok',
    ssh: 'ok',
    firewall: 'ok',
    containers: 'ok',
    os: 'ok',
    kernel: 'ok',
    packages: 'ok',
    logins: 'ok',
    users: 'ok',
    admins: 'ok',
    keys: 'ok',
    cron: 'ok',
    units: 'ok',
    preload: 'ok',
    modules: 'ok',
    files: 'ok',
    sshd: 'ok',
    sudoers: 'ok',
    log: 'ok',
    guards: 'ok',
    dns: 'ok',
    programs: 'ok',
    reads: 'ok',
    wipes: 'ok',
    escapes: 'ok',
    pools: 'ok',
    tor: 'ok',
    hidden: 'ok',
  },
  public: 'card',
  ports: [
    { port: 22, bound: 'all', v6: true, kind: 'ssh', by: { kind: 'service', name: 'ssh.service' } },
  ],
  ssh: { port: 22, password: 'no', root: 'keys', include: true },
  firewall: { on: true, tool: 'ufw' },
  containers: [],
  os: { id: 'ubuntu', version: '24.04', name: 'Ubuntu 24.04.5 LTS', kernel: '6.8.0-142-generic' },
};
export const node1: StoredReport = {
  v: 3,
  kept: 3,
  looked: {
    ports: 'ok',
    visits: 'ok',
    ssh: 'ok',
    os: 'ok',
    kernel: 'ok',
    packages: 'ok',
    kubelet: 'ok',
    roots: 'ok',
    logins: 'ok',
    users: 'ok',
    admins: 'ok',
    keys: 'ok',
    cron: 'ok',
    units: 'ok',
    preload: 'ok',
    modules: 'ok',
    files: 'ok',
    sshd: 'ok',
    sudoers: 'ok',
    log: 'ok',
    guards: 'ok',
    dns: 'ok',
    programs: 'ok',
    reads: 'ok',
    wipes: 'ok',
    escapes: 'ok',
    pools: 'ok',
    tor: 'ok',
  },
  public: 'card',
  ports: [{ port: 10250, bound: 'all', kind: 'kubelet' }],
  ssh: { port: 22, password: 'no', root: 'keys', include: true },
  os: { id: 'debian', version: '12', name: 'Debian GNU/Linux 12 (bookworm)', kernel: '6.1.0-53' },
  kubelet: { readOnlyPort: false, anonymous: false },
  roots: [],
};
export const cluster1: StoredClusterReport = {
  v: 2,
  looked: { workloads: 'ok', doors: 'ok', admins: 'ok', cronjobs: 'ok' },
  workloads: [],
  doors: [],
  admins: [
    {
      binding: 'cluster-admin',
      createdAt: '2026-01-01T00:00:00Z',
      subjects: [{ kind: 'Group', name: 'system:masters' }],
    },
  ],
};

/** Nobody was turned away. */
export const quiet: StoredTries = {
  v: 1,
  looked: 'ok',
  hour: NOW.getTime() / 1000,
  hours: Array<number>(24).fill(0),
  who: [],
  others: 0,
};

export const machine = (report: StoredReport | null, over: Partial<Machine> = {}): Machine => ({
  node: 'web-1',
  blind: null,
  report,
  visited: new Set(),
  firstAt: ago(30),
  loginsAt: ago(30),
  changesAt: ago(30),
  programsAt: ago(30),
  flows: 'ok',
  tries: quiet,
  ...over,
});
export const servers = (
  report: Partial<StoredReport>,
  over: Partial<Look> = {},
  m: Partial<Machine> = {},
): Look => ({
  side: 'servers',
  now: NOW,
  machines: [machine({ ...web1, ...report }, m)],
  cluster: null,
  clusterBlind: null,
  workloads: [],
  applications: [],
  systemNamespaces: new Set(['kube-system']),
  own: new Set(['web-1/watchlog-agent']),
  lists,
  startedAt: ago(30),
  loginsAt: ago(30),
  changesAt: ago(30),
  programsAt: ago(30),
  learningDays: 7,
  seen: new Map(),
  knownPlaces: new Set(),
  deployed: new Set(),
  born: new Map(),
  outward: { rawIp: [], uploads: [], databases: [] },
  expected: new Map(),
  open: new Map(),
  inside: null,
  over: new Map(),
  ...over,
});
export const kube = (
  cluster: Partial<StoredClusterReport>,
  over: Partial<Look> = {},
  node: Partial<StoredReport> = {},
): Look => ({
  ...servers({}),
  side: 'kubernetes',
  machines: [machine({ ...node1, ...node }, { node: 'node-1' })],
  cluster: { ...cluster1, ...cluster },
  own: new Set(['watchlog/DaemonSet/watchlog-agent']),
  ...over,
});

/** What a look found, as it is stored in the database. */
export const stored = (look: Look, firstSeen = look.now): ReadonlyMap<string, OpenFinding> =>
  new Map(judge(look).findings.map((f) => [`${f.code} ${f.key}`, { ...f, firstSeen }]));

/**
 * The worker's next round on the same reports, with what it saw and found by now in the database:
 * it must go on saying the same.
 */
export function aMinuteLater(look: Look): Look {
  const seen = new Map(look.seen);
  for (const s of judge(look).seen) {
    const was = seen.get(`${s.kind} ${s.key}`);
    seen.set(`${s.kind} ${s.key}`, {
      firstSeen: was?.firstSeen ?? look.now,
      known: !!was?.known || s.known,
    });
  }
  const open = new Map(stored(look));
  for (const [key, f] of open)
    open.set(key, { ...f, firstSeen: look.open.get(key)?.firstSeen ?? look.now });
  return { ...look, now: new Date(look.now.getTime() + 60_000), seen, open };
}
