// SPDX-License-Identifier: AGPL-3.0-only
// The Security checks (SPEC §4.20, ADR-348): from what the agents reported to findings, and to
// what each check could and couldn't look at. A pure function of its input, the time included,
// so every rule is tested without a clock or a database. Nothing here guesses: a finding holds
// the facts it was made of, and what couldn't be looked at is never "fine".
import { checksOf, type SecurityCode, type SecurityFacts } from '@watchlog/security-words';
import { changes, cronJobs } from './changes.js';
import { isPublicAddress, networkOf } from './address.js';
import { imagePlace, machineryImage } from './expected.js';
import { lifetimeOf, onlyWithPro, releaseOf } from './holes.js';
import {
  iso,
  Judge,
  learnsUntil,
  partOf,
  systemic,
  usable,
  type Judged,
  type Look,
  type Machine,
  type StoredClusterReport,
  type StoredReport,
} from './judge.js';
import { logins } from './logins.js';
import { network } from './network.js';
import { programs } from './programs.js';
import type { ReportedContainer, ReportedDoor, ReportedPort } from './report.js';

export * from './judge.js';

type Grade = 'reached' | 'open' | 'private';

const DATABASES = new Set([
  'redis',
  'postgres',
  'mysql',
  'mongodb',
  'elasticsearch',
  'kafka',
  'rabbitmq',
  'memcached',
  'etcd',
]);

/** Whether a machine is on a public network: by its card, or because one did reach it. */
const isPublic = (m: Machine) =>
  !!m.report &&
  (m.report.public === 'card' ||
    m.report.public === 'card6' ||
    m.report.public === 'reached' ||
    m.visited.size > 0);

/** Whether a container was made by somebody from outside at this port (throughTheDoor). */
const wasUsed = (m: Machine, port: number) =>
  (m.report?.containers ?? []).some(
    (c) => c.from?.port === port && !!c.from.addr && isPublicAddress(c.from.addr),
  );

/**
 * How far a port reaches. `reached`: a public address did connect. `open`: it listens on a
 * public address, or on every address of a machine that has one or was reached, and the
 * machine's own firewall doesn't close it. A firewall in front of the machine can't be seen from
 * inside, so `open` is never "the internet reaches it".
 */
export function gradeOf(m: Machine, p: ReportedPort): Grade {
  if (p.bound === 'local') return 'private';
  if (m.visited.has(p.port) || wasUsed(m, p.port)) return 'reached';
  if (p.shut) return 'private';
  if (p.bound === 'public') return 'open';
  if (p.bound === 'all' && isPublic(m)) {
    // Only an IPv6 card: what listens on IPv4 alone isn't behind it.
    const only6 = m.report!.public === 'card6' && m.visited.size === 0;
    return only6 && !p.v6 ? 'private' : 'open';
  }
  return 'private';
}

/**
 * Who made a container through an open port: its finding knows it, also when the agent has
 * started again since and knows it no more.
 */
export function remembered(look: Look): Look {
  const made = [...look.open.values()].filter((f) => f.code === 'docker_api_open' && f.facts.used);
  if (made.length === 0) return look;
  const from = (node: string, c: ReportedContainer): ReportedContainer => {
    const by = made.find(
      ({ facts: f }) =>
        f.node === node && f.name === c.name && f.since === (c.since ? iso(c.since) : undefined),
    )?.facts;
    return c.from || !by ? c : { ...c, from: { addr: String(by.addr), port: Number(by.port) } };
  };
  return {
    ...look,
    machines: look.machines.map((m) =>
      m.report?.containers
        ? {
            ...m,
            report: { ...m.report, containers: m.report.containers.map((c) => from(m.node, c)) },
          }
        : m,
    ),
  };
}

export function judge(given: Look): Judged {
  const look = remembered(given);
  const j = new Judge(look);
  const untilCluster = learnsUntil(look, look.startedAt);
  // Nobody was there to ask: no node is known yet, or no server has sent anything for a week.
  // That isn't "nothing found".
  if (look.machines.length === 0)
    for (const code of checksOf(look.side))
      if (look.side === 'servers') j.blind(code, 'silent');
      else if (!OF_CLUSTER.has(code)) j.blind(code, 'waiting');
  for (const m of look.machines) {
    if (m.blind || !m.report || m.report.off) {
      const why = m.blind ?? (m.report?.off ? 'off' : 'waiting');
      for (const code of checksOf(look.side))
        if (look.side === 'servers' || !OF_CLUSTER.has(code)) j.blind(code, why, m.node);
      continue;
    }
    const own = learnsUntil(look, m.firstAt);
    const until = look.side === 'servers' && own > untilCluster ? own : untilCluster;
    ports(j, m, m.report, until);
    if (look.side === 'servers') containers(j, m, m.report, until);
    updates(j, m, m.report);
  }
  logins(j);
  changes(j);
  programs(j);
  network(j);
  if (look.side === 'kubernetes') cluster(j, untilCluster);
  return { findings: j.findings, checks: j.states(), seen: j.seen, sure: j.sure };
}

/** Checks of a cluster as a whole: a node that can't be looked at says nothing about them. */
const OF_CLUSTER = new Set<SecurityCode>([
  'service_db_public',
  'container_privileged',
  'container_docker_socket',
  'container_host_disk',
  'cluster_admin_new',
  'image_unknown_source',
  'pod_host_network',
]);

const PORT_CHECKS: SecurityCode[] = [
  'docker_api_open',
  'redis_open',
  'postgres_open',
  'mysql_open',
  'mongodb_open',
  'kafka_es_open',
  'admin_page_open',
  'port_new',
];

function ports(j: Judge, m: Machine, r: StoredReport, until: Date) {
  const { look } = j;
  const part = partOf(r, 'ports');
  if (!usable(part)) {
    for (const code of PORT_CHECKS) j.blind(code, part, m.node);
    j.blind('ssh_password', part, m.node);
    j.blind('ssh_root', part, m.node);
    j.blind('firewall_off', part, m.node);
  } else {
    const graded = (r.ports ?? [])
      .filter((p) => p.bound !== 'local')
      .map((p) => ({ p, grade: gradeOf(m, p) }));
    const exposed = graded.filter((x) => x.grade !== 'private');
    for (const p of r.ports ?? []) {
      const code =
        CHECK_OF_KIND[p.kind ?? ''] ?? (p.kind?.startsWith('admin:') ? 'admin_page_open' : null);
      if (code) j.looked(code);
    }
    const learning = j.learns('port_new', until);
    for (const { p, grade } of exposed) {
      openPort(j, m, p, grade);
      newPort(j, m, p, grade, learning);
    }
    ssh(j, m, r, graded);
    firewall(j, m, r, exposed);
  }
  if (look.side !== 'kubernetes') return;
  const k = partOf(r, 'kubelet');
  if (!usable(k)) {
    if (k !== 'absent') j.blind('kube_api_open', k, m.node);
  } else if (r.kubelet) {
    j.looked('kube_api_open');
    if (r.kubelet.anonymous || r.kubelet.readOnlyPort)
      j.found('kube_api_open', m.node, {
        node: m.node,
        anonymous: r.kubelet.anonymous,
        readOnly: r.kubelet.readOnlyPort,
      });
  }
}

const CHECK_OF_KIND: Record<string, SecurityCode> = {
  docker: 'docker_api_open',
  redis: 'redis_open',
  postgres: 'postgres_open',
  mysql: 'mysql_open',
  mongodb: 'mongodb_open',
  kafka: 'kafka_es_open',
  elasticsearch: 'kafka_es_open',
};

/** The facts of a port: which, how far it reaches, who holds it. */
const portFacts = (m: Machine, p: ReportedPort, grade: Grade): SecurityFacts => ({
  node: m.node,
  port: p.port,
  grade,
  ...(p.inside ? { inside: p.inside } : {}),
  ...(p.by ? { by: p.by.kind, name: p.by.name } : {}),
});

function openPort(j: Judge, m: Machine, p: ReportedPort, grade: Grade) {
  // `usual`: what it is was told by the port's number alone, and the page says so.
  const facts = { ...portFacts(m, p, grade), ...(p.usual ? { usual: true } : {}) };
  const key = `${m.node}:${p.port}`;
  const noLogin = p.login === 'none';
  switch (p.kind) {
    case 'docker':
      if (noLogin) j.found('docker_api_open', key, facts);
      break;
    case 'redis':
      if (noLogin) j.found('redis_open', key, facts);
      break;
    case 'postgres':
      j.found('postgres_open', key, { ...facts, ...(noLogin ? { login: 'none' } : {}) });
      break;
    case 'mysql':
      j.found('mysql_open', key, facts);
      break;
    case 'mongodb':
      if (noLogin) j.found('mongodb_open', key, facts);
      break;
    case 'kafka':
    case 'elasticsearch':
      if (noLogin) j.found('kafka_es_open', key, { ...facts, what: p.kind });
      break;
    default:
      if (p.kind?.startsWith('admin:')) j.found('admin_page_open', key, { ...facts, app: p.kind });
  }
}

function newPort(j: Judge, m: Machine, p: ReportedPort, grade: Grade, learning: boolean) {
  const owner = p.by?.name ?? p.kind ?? '';
  // A cluster's nodes come and go with the same ports; a server is one machine.
  const what = `${owner}:${p.port}`;
  const deployed =
    p.by?.kind === 'container' && j.look.deployed.has(`Container/${m.node}/${p.by.name}`);
  const key = j.look.side === 'servers' ? `${m.node} ${what}` : what;
  const renamed = !!p.by?.as && j.knows('port', `${m.node} ${p.by.as}:${p.port}`);
  const since = j.isNew('port', key, learning, deployed || renamed);
  if (since)
    j.found(
      'port_new',
      `${m.node} ${what}`,
      { ...portFacts(m, p, grade), since: since.toISOString() },
      { about: [`port ${key}`] },
    );
}

function ssh(j: Judge, m: Machine, r: StoredReport, graded: { p: ReportedPort; grade: Grade }[]) {
  const its = graded.filter((x) => x.p.port === r.ssh?.port || x.p.kind === 'ssh');
  const exposed = its.filter((x) => x.grade !== 'private');
  const part = partOf(r, 'ssh');
  if (part === 'absent') return;
  for (const code of ['ssh_password', 'ssh_root'] as const) {
    // Settings that can't be read only matter where SSH can be reached from outside.
    if (!usable(part)) {
      if (exposed.length > 0) j.blind(code, part, m.node);
      else j.looked(code);
      continue;
    }
    if (!r.ssh) continue;
    j.looked(code);
    const at = exposed.find((x) => x.grade === 'reached') ?? exposed[0];
    const value = code === 'ssh_password' ? r.ssh.password : r.ssh.root;
    if (!at || (value !== 'yes' && value !== 'some')) continue;
    j.found(code, m.node, {
      node: m.node,
      port: at.p.port,
      grade: at.grade,
      some: value === 'some',
      include: r.ssh.include,
      os: r.os?.id ?? '',
    });
  }
}

/** Ports a firewall on the machine should leave open: SSH's, and a website's. */
function firewall(
  j: Judge,
  m: Machine,
  r: StoredReport,
  exposed: { p: ReportedPort; grade: Grade }[],
) {
  if (j.look.side !== 'servers') return;
  const usual = (p: ReportedPort) =>
    p.kind === 'ssh' || p.kind === 'web' || p.port === 22 || p.port === 80 || p.port === 443;
  const others = exposed.filter((x) => !usual(x.p));
  const part = partOf(r, 'firewall');
  // Without a public network, or with only SSH and a website open, there is nothing to say.
  if (others.length === 0) return j.looked('firewall_off');
  if (!usable(part) || !r.firewall)
    return j.blind('firewall_off', usable(part) ? 'waiting' : part, m.node);
  j.looked('firewall_off');
  if (r.firewall.on) return;
  const keep = exposed.filter((x) => usual(x.p)).map((x) => x.p.port);
  const native = others.filter((x) => x.p.by?.kind !== 'container').map((x) => x.p.port);
  j.found('firewall_off', m.node, {
    node: m.node,
    os: r.os?.id ?? '',
    tool: r.firewall.tool ?? '',
    keep: [...new Set(keep)].sort((a, b) => a - b),
    // What it would close: whoever needs one of these adds it. Docker's own ports pass it.
    closes: [...new Set(native)].sort((a, b) => a - b),
    docker: others.some((x) => x.p.by?.kind === 'container'),
  });
}

function containers(j: Judge, m: Machine, r: StoredReport, until: Date) {
  const codes = [
    'container_privileged',
    'container_docker_socket',
    'container_host_disk',
    'container_root',
    'pod_host_network',
  ] as const;
  const part = partOf(r, 'containers');
  if (part === 'absent') return;
  if (!usable(part)) {
    for (const code of [...codes, 'image_unknown_source'] as const) j.blind(code, part, m.node);
    return;
  }
  for (const code of codes) j.looked(code);
  const learning = j.learns('image_unknown_source', until);
  const roots = new Map<string, { name: string }[]>();
  for (const c of r.containers ?? []) {
    // Somebody else's container isn't to be made safer, it is to be stopped.
    if (throughTheDoor(j, m, c)) continue;
    const id = `${m.node}/${c.name}`;
    const place = imagePlace(c.image);
    if (place) {
      const since = j.isNew('image', place, learning, false);
      if (since)
        j.found(
          'image_unknown_source',
          `${id} ${place}`,
          {
            node: m.node,
            name: c.name,
            image: c.image,
            source: place,
            since: since.toISOString(),
          },
          { about: [`image ${place}`] },
        );
    }
    if (j.look.own.has(id)) continue;
    if (c.root) {
      const project = c.project || c.name;
      roots.set(project, [...(roots.get(project) ?? []), { name: c.name }]);
    }
    if (machineryImage(c.image)) continue;
    const facts = { node: m.node, name: c.name, ...(c.project ? { project: c.project } : {}) };
    if (c.privileged) j.found('container_privileged', id, facts);
    if (c.socket) j.found('container_docker_socket', id, { ...facts, runtime: c.socket });
    if (c.writes?.length) j.found('container_host_disk', id, { ...facts, folders: c.writes });
    if (c.hostNetwork) j.found('pod_host_network', id, facts);
  }
  for (const [project, its] of roots)
    j.found('container_root', `${m.node}/${project}`, {
      node: m.node,
      project,
      workloads: its.sort(byName).slice(0, 20),
      n: its.length,
    });
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/**
 * A container that was made while an outside address was at a port that takes orders from anyone:
 * the door was used. Nobody learns that; somebody can say that it was them, from that network.
 */
function throughTheDoor(j: Judge, m: Machine, c: ReportedContainer): boolean {
  const { addr, port } = c.from ?? {};
  if (!addr || !isPublicAddress(addr)) return false;
  return j.found(
    'docker_api_open',
    `${m.node} ${port ?? 0} ${c.name}`,
    {
      node: m.node,
      port,
      used: true,
      kind: 'container',
      name: c.name,
      ...(c.project ? { project: c.project } : {}),
      ...(c.image ? { image: c.image } : {}),
      addr,
      ...(c.since ? { since: iso(c.since) } : {}),
      ...(c.paused ? { paused: true } : {}),
    },
    { level: 'break-in', about: [`door ${m.node} ${networkOf(addr)}`] },
  );
}

function updates(j: Judge, m: Machine, r: StoredReport) {
  const { lists } = j.look;
  const os = r.os;
  const kernel = partOf(r, 'kernel');
  const packages = partOf(r, 'packages');
  if (usable(kernel)) j.looked('kernel_exploited');
  else j.blind('kernel_exploited', kernel, m.node);
  if (usable(packages)) j.looked('package_exploited');
  else j.blind('package_exploited', packages, m.node);
  const release = lists && os ? releaseOf(lists, os.id, os.version) : null;
  for (const h of r.holes ?? []) {
    j.found(
      h.kernel ? 'kernel_exploited' : 'package_exploited',
      `${m.node} ${h.kernel ? 'kernel' : h.package}`,
      {
        node: m.node,
        os: os?.id ?? '',
        package: h.package,
        names: h.names ?? [],
        installed: h.installed,
        fixed: h.fixed,
        cves: h.cves,
        pro: onlyWithPro(release, h.package, h.cves) && !os?.extended,
      },
    );
  }
  const osPart = partOf(r, 'os');
  if (!usable(osPart) || !os) {
    j.blind('reboot_pending', usable(osPart) ? 'waiting' : osPart, m.node);
    j.blind('os_end_of_life', usable(osPart) ? 'waiting' : osPart, m.node);
    return;
  }
  j.looked('reboot_pending');
  if (os.restart)
    j.found('reboot_pending', m.node, { node: m.node, reason: os.restart, os: os.id });
  const life = lists && lifetimeOf(lists, os.id, os.version, os.name);
  if (!life) {
    j.blind('os_end_of_life', 'no-dates', m.node);
    return;
  }
  j.looked('os_end_of_life');
  const today = j.look.now.toISOString().slice(0, 10);
  // Longer updates than everybody's are paid for: Ubuntu's are on or off, and the agent sees
  // which; whether somebody pays for others can't be seen. (Debian's `eol` holds its free LTS.)
  const longer = os.extended === true;
  const ended = longer ? (life.extended ?? life.eol) : life.eol;
  if (today <= ended) return;
  j.found('os_end_of_life', m.node, {
    node: m.node,
    id: os.id,
    name: os.name || `${os.id} ${os.version}`,
    ended,
    ...(!longer && os.id !== 'ubuntu' && life.extended && today <= life.extended
      ? { paid: true }
      : {}),
  });
}

/** What only the cluster as a whole tells: its Services, its pods' powers, its admins. */
function cluster(j: Judge, until: Date) {
  const { look } = j;
  const roots = nodeRoots(j);
  rootNamespaces(j, roots);
  images(j, until);
  const r = look.cluster;
  if (!r || r.off) {
    const why = r?.off ? 'off' : (look.clusterBlind ?? 'no-cluster-agent');
    for (const code of OF_CLUSTER) if (code !== 'image_unknown_source') j.blind(code, why);
    j.blind('cron_downloads', why);
    return;
  }
  powers(j, r);
  doors(j, r, until);
  admins(j, r, until);
  cronJobs(j, r);
}

type Root = { namespace: string; kind: string; name: string };

function nodeRoots(j: Judge): Root[] {
  const out = new Map<string, Root>();
  for (const m of j.look.machines) {
    if (m.blind || !m.report || m.report.off) continue;
    const part = partOf(m.report, 'roots');
    if (part === 'absent') continue;
    if (!usable(part)) {
      j.blind('container_root', part, m.node);
      continue;
    }
    j.looked('container_root');
    for (const c of m.report.roots ?? []) {
      const id = `${c.namespace}/${c.kind}/${c.workload}`;
      if (systemic(j.look, c.namespace) || j.look.own.has(id)) continue;
      out.set(id, { namespace: c.namespace, kind: c.kind, name: c.workload });
    }
  }
  return [...out.values()];
}

/** One finding for a namespace, never one for each container. */
function rootNamespaces(j: Judge, roots: Root[]) {
  const by = new Map<string, Root[]>();
  for (const r of roots) by.set(r.namespace, [...(by.get(r.namespace) ?? []), r]);
  for (const [namespace, its] of by)
    j.found('container_root', namespace, {
      namespace,
      workloads: its
        .sort(byName)
        .slice(0, 20)
        .map(({ kind, name }) => ({ kind, name })),
      n: its.length,
    });
}

function images(j: Judge, until: Date) {
  const { look } = j;
  if (look.workloads.length === 0) return;
  const learning = j.learns('image_unknown_source', until);
  for (const w of look.workloads) {
    for (const place of new Set(w.images.map(imagePlace))) {
      if (!place) continue;
      const since = j.isNew('image', place, learning);
      if (!since) continue;
      j.found(
        'image_unknown_source',
        `${w.namespace}/${w.kind}/${w.name} ${place}`,
        {
          namespace: w.namespace,
          kind: w.kind,
          name: w.name,
          source: place,
          since: since.toISOString(),
        },
        { about: [`image ${place}`] },
      );
    }
  }
}

function powers(j: Judge, r: StoredClusterReport) {
  const codes = [
    'container_privileged',
    'container_docker_socket',
    'container_host_disk',
    'pod_host_network',
  ] as const;
  const part = partOf(r, 'workloads');
  if (!usable(part)) {
    for (const code of codes) j.blind(code, part);
    return;
  }
  for (const code of codes) j.looked(code);
  const imagesOf = new Map(
    j.look.workloads.map((w) => [`${w.namespace}/${w.kind}/${w.name}`, w.images]),
  );
  for (const w of r.workloads ?? []) {
    const id = `${w.namespace}/${w.kind}/${w.name}`;
    if (systemic(j.look, w.namespace) || j.look.own.has(id)) continue;
    const its = imagesOf.get(id);
    if (its?.length && its.every(machineryImage)) continue;
    const facts = { namespace: w.namespace, kind: w.kind, name: w.name };
    if (w.privileged?.length)
      j.found('container_privileged', id, { ...facts, containers: w.privileged });
    if (w.socket) j.found('container_docker_socket', id, { ...facts, runtime: w.socket });
    if (w.writes?.length) j.found('container_host_disk', id, { ...facts, folders: w.writes });
    if (w.hostNetwork) j.found('pod_host_network', id, facts);
  }
}

/** Whether the internet can come in by a door: yes, open by a node's ports, or no. */
export function doorGrade(look: Look, d: ReportedDoor): 'yes' | 'open' | null {
  if (d.limited || d.guarded) return null;
  const nodes = look.machines.some(isPublic);
  if (d.public === 'yes') return 'yes';
  if (d.type === 'NodePort' || d.type === 'HostPort') return nodes ? 'open' : null;
  if (d.type === 'Ingress') {
    const front = (look.cluster?.doors ?? []).some((x) => x.public === 'yes' && !x.limited);
    return front || nodes ? 'open' : null;
  }
  return null;
}

const NO_LOGIN: Record<string, SecurityCode> = {
  redis: 'redis_open',
  mongodb: 'mongodb_open',
  kafka: 'kafka_es_open',
  elasticsearch: 'kafka_es_open',
  postgres: 'postgres_open',
};

function doors(j: Judge, r: StoredClusterReport, until: Date) {
  const part = partOf(r, 'doors');
  if (!usable(part)) {
    for (const code of ['service_db_public', 'admin_page_open', 'port_new'] as const)
      j.blind(code, part);
    return;
  }
  j.looked('service_db_public');
  const learning = j.learns('port_new', until);
  const { look } = j;
  for (const d of r.doors ?? []) {
    if (d.kind?.startsWith('admin:')) j.looked('admin_page_open');
    const way = doorGrade(look, d);
    if (!way) continue;
    const id = `${d.type} ${d.namespace}/${d.name}:${d.port}`;
    const facts: SecurityFacts = {
      namespace: d.namespace,
      name: d.name,
      type: d.type,
      port: d.port,
      ...(d.nodePort ? { nodePort: d.nodePort } : {}),
      public: way === 'yes' ? 'yes' : '',
    };
    const usual = d.usual ? { usual: true } : {};
    if (d.kind && DATABASES.has(d.kind)) {
      j.found('service_db_public', id, { ...facts, db: d.kind, ...usual });
      noLogin(j, d);
    } else if (d.kind?.startsWith('admin:')) {
      j.found('admin_page_open', id, { ...facts, app: d.kind, grade: 'open', ...usual });
    }
    if (systemic(look, d.namespace)) continue;
    const deployed = (d.to ?? []).some((w) =>
      look.deployed.has(`${w.kind}/${d.namespace}/${w.name}`),
    );
    const since = j.isNew('port', id, learning, deployed);
    if (since)
      j.found('port_new', id, { ...facts, since: since.toISOString() }, { about: [`port ${id}`] });
  }
}

/** A database behind a public door: whether it asks for a login is known by its Application. */
function noLogin(j: Judge, d: ReportedDoor) {
  const code = NO_LOGIN[d.kind ?? ''];
  if (!code) return;
  for (const w of d.to ?? []) {
    const app = j.look.applications.find(
      (a) => a.namespace === d.namespace && a.workload === w.name && a.type === d.kind,
    );
    if (!app) {
      if (code === 'redis_open') j.blind(code, 'no-collector');
      continue;
    }
    j.looked(code);
    if (app.noLogin)
      j.found(code, `${d.namespace}/${w.name}`, {
        namespace: d.namespace,
        kind: w.kind,
        name: w.name,
        port: d.port,
        ...(code === 'postgres_open' ? { login: 'none' } : {}),
        ...(code === 'kafka_es_open' ? { what: d.kind } : {}),
      });
  }
}

/** Groups whose members are everybody: a login isn't even asked for, or any one will do. */
const EVERYONE: Record<string, 'none' | 'login'> = {
  'system:anonymous': 'none',
  'system:unauthenticated': 'none',
  'system:authenticated': 'login',
  'system:serviceaccounts': 'login',
};

function admins(j: Judge, r: StoredClusterReport, until: Date) {
  const part = partOf(r, 'admins');
  if (!usable(part)) {
    j.blind('cluster_admin_new', part === 'denied' ? 'denied-admins' : part);
    return;
  }
  const learning = j.learns('cluster_admin_new', until);
  for (const b of r.admins ?? []) {
    for (const s of b.subjects ?? []) {
      // Kubernetes' own: every cluster has these two.
      if (
        s.kind === 'Group' &&
        (s.name === 'system:masters' || s.name === 'kubeadm:cluster-admins')
      )
        continue;
      const key = `${b.namespace ?? ''} ${s.kind} ${s.namespace ?? ''}/${s.name}`;
      const facts: SecurityFacts = {
        binding: b.binding,
        ...(b.namespace ? { namespace: b.namespace } : {}),
        subjects: [s],
      };
      const anyone = s.kind === 'ServiceAccount' || b.namespace ? undefined : EVERYONE[s.name];
      if (anyone) {
        j.found(
          'cluster_admin_new',
          key,
          { ...facts, anyone, createdAt: b.createdAt },
          { level: 'fix' },
        );
        continue;
      }
      const since = j.isNew('admin', key, learning);
      if (since)
        j.found(
          'cluster_admin_new',
          key,
          { ...facts, createdAt: since.toISOString() },
          { about: [`admin ${key}`] },
        );
    }
  }
}
